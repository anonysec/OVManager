// Package panel ports the remaining routers (Phase 4): health overview,
// panel settings, security summary, TLS management, updater, maintenance and
// the subscription page.
//
// Configuration mirrors backend config: process environment first, the
// panel's .env second (pydantic-settings precedence). The .env is read from
// OVM_APP_DIR — install.sh chdirs to APP_DIR before exec — falling back to the
// working directory.
package panel

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/anonysec/OVManager/internal/auth"
	"github.com/anonysec/OVManager/internal/config"
	"github.com/anonysec/OVManager/internal/crypto"
	"github.com/anonysec/OVManager/internal/node"
	"github.com/anonysec/OVManager/internal/telemetry"
	"github.com/anonysec/OVManager/internal/users"
)

// Handler serves the Phase 4 routes.
type Handler struct {
	Svc       *auth.Service
	startedAt time.Time

	// than process-global: observable behaviour is identical for the single
	// panel process, and it keeps tests hermetic.
	urlMu    sync.Mutex
	urlValue string
	urlAt    float64
	urlMod   int64

	// activeReq tracks in-flight requests so a database restore can wait for
	// them to complete before swapping the live pool.
	activeReq sync.WaitGroup
	// pendingBackup is used only by the backup worker.
	pendingBackup pendingDelivery
}

// TrackActive wraps a handler to track in-flight requests for the
// database restore drain. The restore path waits for activeReq to reach
// zero before closing the old pool, so in-flight requests see a live
// connection and don't hit "database is closed".
func (h *Handler) TrackActive(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The restore handler itself drains in-flight requests; counting it
		// would make the drain wait on itself for the full timeout.
		if strings.HasSuffix(r.URL.Path, "/maintenance/backup/restore") {
			next.ServeHTTP(w, r)
			return
		}
		h.activeReq.Add(1)
		defer h.activeReq.Done()
		next.ServeHTTP(w, r)
	})
}

// NewHandler builds the router over the shared auth service.
func NewHandler(svc *auth.Service) *Handler {
	return &Handler{Svc: svc, startedAt: time.Now()}
}

// Mount registers the Phase 4 routes relative to the caller's prefix (app
// includes every router under /api).
func (h *Handler) Mount(mux *http.ServeMux) {
	owner := h.Svc.RequireUser
	mux.HandleFunc("GET /health/overview", owner(h.healthOverview))
	mux.HandleFunc("GET /health/login-health", owner(h.loginHealth))
	mux.HandleFunc("GET /health/login-diagnostics/{username}", owner(h.loginDiagnostics))
	mux.HandleFunc("GET /health/setup", owner(h.healthSetup))
	mux.HandleFunc("GET /health/tls", owner(h.healthTLS))

	mux.HandleFunc("GET /settings", owner(h.getSettings))
	mux.HandleFunc("PUT /settings/timezone", owner(h.updateTimezone))
	mux.HandleFunc("PUT /settings/subscription", owner(h.updateSubscription))
	mux.HandleFunc("PUT /settings/domain", owner(h.updateDomain))
	mux.HandleFunc("PUT /settings/bot", owner(h.updateBotConfig))
	mux.HandleFunc("PUT /settings/urlpath", owner(h.updateURLPath))
	mux.HandleFunc("POST /settings/alerts/test", owner(h.testAlert))
	mux.HandleFunc("GET /settings/info", owner(h.serverInfo))

	// /server/* aliases for backwards compatibility with frontend / legacy router
	mux.HandleFunc("GET /server/settings", owner(h.getSettings))
	mux.HandleFunc("PUT /server/settings/timezone", owner(h.updateTimezone))
	mux.HandleFunc("PUT /server/settings/subscription", owner(h.updateSubscription))
	mux.HandleFunc("PUT /server/settings/domain", owner(h.updateDomain))
	mux.HandleFunc("PUT /server/settings/bot", owner(h.updateBotConfig))
	mux.HandleFunc("PUT /server/settings/urlpath", owner(h.updateURLPath))
	mux.HandleFunc("POST /server/settings/alerts/test", owner(h.testAlert))
	mux.HandleFunc("GET /server/info", owner(h.serverInfo))

	mux.HandleFunc("GET /security/summary", owner(h.securitySummary))

	mux.HandleFunc("GET /maintenance/backup/list", owner(h.backupList))
	mux.HandleFunc("GET /maintenance/backup/download", owner(h.backupDownload))
	mux.HandleFunc("DELETE /maintenance/backup", owner(h.backupDelete))
	mux.HandleFunc("POST /maintenance/backup", owner(h.backupCreate))
	mux.HandleFunc("POST /maintenance/backup/restore", owner(h.backupRestore))
	mux.HandleFunc("POST /maintenance/sync-limits", owner(h.syncLimits))
	mux.HandleFunc("POST /maintenance/sync-traffic", owner(h.syncTraffic))
	mux.HandleFunc("POST /maintenance/clean-stale", owner(h.cleanStale))
	mux.HandleFunc("POST /maintenance/restart", owner(h.restartPanel))
	mux.HandleFunc("POST /maintenance/cleanup/preview", owner(h.cleanupPreview))
	mux.HandleFunc("POST /maintenance/cleanup/run", owner(h.cleanupRun))
	mux.HandleFunc("POST /maintenance/usage/reset-all", owner(h.usageResetAll))
	mux.HandleFunc("POST /maintenance/usage/purge", owner(h.usagePurge))

	// Built-in ACME: the CLI/installer issues the first pair; this worker
	// renews it before expiry.
	h.startACMEWorker()

	mux.HandleFunc("GET /updater/status", owner(h.updateStatus))
	mux.HandleFunc("GET /updater/operation", owner(h.updateOperation))
	mux.HandleFunc("POST /updater/run", owner(h.runUpdate))

	// No in-process ACME (removed). Certificates arrive externally via
	// `ovmanager tls install <cert.pem> <key.pem>`; the panel only reads them
	// at startup.

	// Per-user traffic accounting: one goroutine polling active nodes and
	// accounting their cumulative-total deltas. Runs regardless of the Telegram
	// bot state.
	h.startTrafficWorker()

	// Live snapshot collector: one goroutine refreshing the connection/node
	// snapshot the subscription page, health checklist and SSE events read.
	// Idle cadence is enforced by the collector's own pollDue gate.
	h.startLiveWorker()

	// Per-node event streams: while a node streams, its changes reach the
	// snapshot instantly and the collector stands down; a node without the
	// endpoint keeps the polling path.
	h.startEventStreams()

	// Daily DB backup (replaces the ovmanager-backup timer).
	h.startBackupWorker()

	// Telegram management bot: long-poll worker; inactive until a bot
	// token + owner chat are configured (gated inside the poll loop).
	telemetry.TgAdminDeleteUser = func(db *sql.DB, userID int64) error {
		_, err := users.DeleteAccount(db, userID, false)
		return err
	}
	telemetry.TgAdminBackup = func() (string, error) {
		return CreateBackup(14, "telegram", dataDir())
	}
	telemetry.TgAdminListBackups = func() ([]telemetry.TgBackupInfo, error) {
		list, _ := ListStoredBackups(dataDir())
		out := make([]telemetry.TgBackupInfo, 0, len(list))
		for _, b := range list {
			out = append(out, telemetry.TgBackupInfo{Name: b.Name, Size: b.Size, Modified: b.Mtime})
		}
		return out, nil
	}
	telemetry.StartTelegramBot(h.Svc.DB)
}

// SubHandler routes any request under the current subscription path.
func (h *Handler) SubHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		prefix := "/" + strings.Trim(h.subscriptionPath(), "/") + "/"
		if !strings.HasPrefix(r.URL.Path, prefix) {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		rest := strings.TrimPrefix(r.URL.Path, prefix)
		if rest == "static/subscription.js" {
			h.subStaticJS(w, r)
			return
		}
		parts := strings.Split(rest, "/")
		if len(parts) >= 3 && parts[0] == "download" {
			r.SetPathValue("token", parts[1])
			r.SetPathValue("node_name", parts[2])
			h.subDownload(w, r)
			return
		}
		if len(parts) >= 1 && parts[0] != "" {
			r.SetPathValue("token", parts[0])
			h.subPage(w, r)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	})
}

// --- configuration (backend) ---

// appDir is where .env and frontend/ live.
func appDir() string {
	if d := os.Getenv("OVM_APP_DIR"); d != "" {
		return d
	}
	if wd, err := os.Getwd(); err == nil {
		return wd
	}
	return "."
}

// dataDir resolves DATA_DIR per call so tests can point it at a temp dir.
func dataDir() string {
	if d := os.Getenv("DataDir"); d != "" {
		return d
	}
	return node.DataDir
}

// envFileCache memoizes the last .env read (5s TTL, same cadence as the
// urlpath cache): the file is re-read at most every 5 seconds, keyed on the
// app dir so tests and callers swapping OVM_APP_DIR stay fresh.
var envFileCache = struct {
	mu     sync.Mutex
	dir    string
	at     time.Time
	values map[string]string
}{}

// invalidateEnvFileCache clears the .env cache so the next envFileValues call
// re-reads the file. Called after settings are written.
func invalidateEnvFileCache() {
	envFileCache.mu.Lock()
	defer envFileCache.mu.Unlock()
	envFileCache.values = nil
	envFileCache.dir = ""
}

// envFileValues reads the uncommented KEY=VALUE pairs from the panel's .env.
// The file is optional: an unreadable or missing one yields an empty map.
func envFileValues() map[string]string {
	dir := appDir()
	envFileCache.mu.Lock()
	defer envFileCache.mu.Unlock()
	if envFileCache.values != nil && envFileCache.dir == dir &&
		time.Since(envFileCache.at) < 5*time.Second {
		return envFileCache.values
	}
	values := config.ReadEnvFile(filepath.Join(dir, ".env"))
	envFileCache.dir, envFileCache.at, envFileCache.values = dir, time.Now(), values
	return values
}

// envOrFile is pydantic-settings precedence: a real environment variable wins
// over the .env line.
func envOrFile(key string) string {
	// .env wins so a user can force an option by editing the file, even when
	// the process environment carries a different value (PasarGuard-style).
	if v := strings.TrimSpace(envFileValues()[key]); v != "" {
		return v
	}
	if v := os.Getenv(key); v != "" {
		return v
	}
	return ""
}

// sslKeyPath / sslCertPath are tls_paths.key_path / cert_path.
func sslKeyPath() string {
	if v := envOrFile("TlsKeyFile"); v != "" {
		return v
	}
	return filepath.Join(dataDir(), "tls", "privkey.pem")
}

func sslCertPath() string {
	if v := envOrFile("TlsCertFile"); v != "" {
		return v
	}
	return filepath.Join(dataDir(), "tls", "fullchain.pem")
}

// SSLCertPath / SSLKeyPath are the exported forms used by cmd/main to decide
// binding and TLS mode.
func SSLCertPath() string { return sslCertPath() }
func SSLKeyPath() string  { return sslKeyPath() }

// subscriptionPath is the value the Settings page wrote; the env fallback
// keeps a fresh install working before the row exists.
func (h *Handler) subscriptionPath() string {
	if s := h.settings(); s != nil {
		if v := strings.Trim(s.strOr("subscription_path"), "/"); v != "" {
			return v
		}
	}
	return subscriptionPath()
}

func subscriptionPath() string {
	v := strings.Trim(envOrFile("SubscriptionPath"), "/")
	if v == "" {
		v = "sub"
	}
	if v == "api" || v == "assets" || v == "health" || v == "static" || v == "doc" || v == "openapi.json" {
		return "sub"
	}
	return v
}

func serverHost() string {
	if v := envOrFile("Host"); v != "" {
		return v
	}
	return "0.0.0.0"
}

func serverPort() int {
	if v := envOrFile("Port"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return 2096
}

// --- settings row (backend) ---

// settings is the single settings row as a column->value map. Column names
// come from the schema, not from user input, so building UPDATE statements
// from them is safe.
type settings map[string]any

func (s settings) str(key, def string) string {
	if v, ok := s[key].(string); ok && v != "" {
		return v
	}
	return def
}

// strOr is the raw DB value ("" for NULL).
func (s settings) strOr(key string) string {
	v, _ := s[key].(string)
	if key == "bot_token" && v != "" {
		if plain, err := crypto.DecryptSecret(v, dataDir()); err == nil {
			return plain
		}
	}
	return v
}

// nullStr is the raw DB value, None when NULL.
func (s settings) nullStr(key string) any {
	if v, ok := s[key].(string); ok && v != "" {
		return v
	}
	return nil
}

func (s settings) num(key string, def int) int {
	switch v := s[key].(type) {
	case int64:
		return int(v)
	case float64:
		return int(v)
	}
	return def
}

// numOrNull is the nullable-int accessor for ints.
func (s settings) numOrNull(key string) any {
	switch v := s[key].(type) {
	case int64:
		return v
	case float64:
		return int64(v)
	}
	return nil
}

func (s settings) boolean(key string, def bool) bool {
	switch v := s[key].(type) {
	case int64:
		return v != 0
	case bool:
		return v
	}
	return def
}

// intOr is the int accessor with default for the alert thresholds:
// an unparsable value falls back, it is not treated as absent.
func (s settings) intOr(key string, def int) int {
	switch v := s[key].(type) {
	case int64:
		return int(v)
	case float64:
		return int(v)
	case string:
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func (h *Handler) settings() settings {
	return readSettings(h.Svc.DB())
}

// readSettings loads the single settings row, creating it when absent
// (crud.get_settings).
func readSettings(db *sql.DB) settings {
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM Setting`).Scan(&count); err != nil {
		log.Printf("panel: count settings: %v", err)
	}
	if count == 0 {
		if _, err := db.Exec(`INSERT INTO Setting (port, protocol) VALUES (1194, 'tcp')`); err != nil {
			log.Printf("panel: create default settings: %v", err)
		}
	}
	rows, err := db.Query(`SELECT * FROM Setting ORDER BY id LIMIT 1`)
	if err != nil {
		return settings{}
	}
	defer rows.Close()
	if !rows.Next() {
		return settings{}
	}
	cols, err := rows.Columns()
	if err != nil {
		return settings{}
	}
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		return settings{}
	}
	out := settings{}
	for i, c := range cols {
		out[c] = vals[i]
	}
	return out
}

// setColumns writes each column on the settings row.
func setColumns(db *sql.DB, values map[string]any) error {
	if len(values) == 0 {
		return nil
	}
	// Whitelist of valid settings columns to prevent SQL injection via dynamic column names.
	// Derived from the mappedColumns in internal/db/migrate.go.
	validColumns := map[string]bool{
		"tunnel_address": true, "port": true, "protocol": true, "timezone": true,
		"bot_token": true, "bot_enabled": true, "default_days": true,
		"default_traffic_gb": true, "default_max_users": true, "owner_telegram_id": true,
		"notify_expiry": true, "notify_node_down": true,
		"alert_usage_enabled": true, "alert_usage_pct": true,
		"alert_cpu_enabled": true, "alert_cpu_pct": true,
		"alert_tls_source": true, "alert_tls_total": true, "log_muted_ips": true,
		"subscription_url_prefix": true,
		"subscription_path":       true, "sub_profile_title": true, "sub_support_url": true,
		"sub_announce": true, "sub_update_interval_hours": true, "urlpath": true,
		"auto_backup_enabled": true, "auto_backup_time": true, "auto_backup_keep": true,
		"offsite_backup_target": true, "telegram_backup_enabled": true,
		"ssl_cert_file": true, "ssl_key_file": true, "acme_domain": true,
		"acme_email": true, "cert_method": true, "panel_id": true, "panel_url": true,
		"panel_domain": true, "bot_owner_setup_complete": true,
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	for key, value := range values {
		if !validColumns[key] {
			_ = tx.Rollback()
			return fmt.Errorf("invalid settings column: %s", key)
		}
		if _, err := tx.Exec(`UPDATE Setting SET `+key+` = ? WHERE id = (SELECT MIN(id) FROM Setting)`, value); err != nil { // #nosec // key validated against allowlist above
			_ = tx.Rollback()
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		_ = tx.Rollback()
		return err
	}
	// Invalidate .env cache so subsequent envFileValues reads pick up the new values immediately.
	invalidateEnvFileCache()
	return nil
}

// --- HTTP helpers ---

func envelope(w http.ResponseWriter, success bool, msg string, data any) {
	auth.WriteJSON(w, http.StatusOK, auth.Response{Success: success, Msg: msg, Data: data})
}

func plain(w http.ResponseWriter, body any) {
	auth.WriteJSON(w, http.StatusOK, body)
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1024*1024)
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		auth.WriteJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"detail": []map[string]any{{
				"type": "json_invalid", "loc": []any{"body"}, "msg": "JSON decode error",
			}},
		})
		return false
	}
	return true
}

func (h *Handler) clientIP(r *http.Request) string {
	return auth.ClientIP(r)
}

// scheme only when X-Forwarded-Proto comes from a configured trusted proxy.
func baseURL(r *http.Request) string {
	scheme := "http"
	if externallySecure(r) {
		scheme = "https"
	}
	return scheme + "://" + r.Host + "/"
}

func externallySecure(r *http.Request) bool { return r.TLS != nil }

func intQuery(r *http.Request, key string, def int) int {
	if v := r.URL.Query().Get(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

// --- urlpath (backend) ---

const urlPathTTL = 5.0

// urlpath returns the current URL prefix, cached for 5s. Empty means root.
// URLPath returns the current (non-empty) URL prefix the panel is served under.
func (h *Handler) URLPath() string { return h.urlpath() }

func (h *Handler) urlFileMod() int64 {
	path := dbFilePath()
	var mod int64
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if info, err := os.Stat(path + suffix); err == nil {
			if m := info.ModTime().UnixNano(); m > mod {
				mod = m
			}
		}
	}
	return mod
}

func (h *Handler) invalidateURLPath() {
	h.urlMu.Lock()
	h.urlAt = 0
	h.urlMu.Unlock()
}

func (h *Handler) urlpath() string {
	now := float64(time.Now().UnixNano()) / 1e9
	mod := h.urlFileMod()
	h.urlMu.Lock()
	defer h.urlMu.Unlock()
	if h.urlAt != 0 && now-h.urlAt < urlPathTTL && h.urlMod == mod {
		return h.urlValue
	}
	value := ""
	if s := h.settings(); s != nil {
		value = strings.Trim(s.strOr("urlpath"), "/")
	}
	h.urlValue = value
	h.urlAt = now
	h.urlMod = mod
	return value
}

// setURLPath persists a new prefix. Reserved prefixes are refused here too, so
// no caller can shadow a live panel route.
func (h *Handler) setURLPath(value string) (string, error) {
	value = strings.Trim(value, "/")
	if reservedPrefixes(h.subscriptionPath())[strings.ToLower(value)] {
		return "", errReservedPrefix{value}
	}
	if err := setColumns(h.Svc.DB(), map[string]any{"urlpath": value}); err != nil {
		return "", errURLPathPersist{}
	}
	h.urlMu.Lock()
	h.urlValue = value
	h.urlAt = float64(time.Now().UnixNano()) / 1e9
	h.urlMod = h.urlFileMod()
	h.urlMu.Unlock()
	return value, nil
}

type errReservedPrefix struct{ value string }

func (e errReservedPrefix) Error() string {
	return "'" + e.value + "' is reserved and cannot be used as the panel URL path"
}

type errURLPathPersist struct{}

func (errURLPathPersist) Error() string { return "URLPATH could not be persisted" }

// reservedPrefixes are the first path segments the panel itself owns. Derived
// from the Go route table.
func reservedPrefixes(subPath string) map[string]bool {
	// "doc" and "openapi.json" are served at the site root (spaHandler), not
	// under the panel prefix, so they are not strictly shadowable. They stay
	// here as belt-and-braces: a panel URL path of "doc" would otherwise
	// collide with the root-level route that the embedded SPA also reads.
	reserved := map[string]bool{
		"api": true, "assets": true, "health": true, "static": true,
		"doc": true, "openapi.json": true,
	}
	reserved[strings.ToLower(strings.Trim(subPath, "/"))] = true
	for _, seg := range []string{
		"login", "logout", "refresh", "owner-claim", "users", "server", "nodes",
		"security", "maintenance", "tls", "https", "updater", "activity",
		"metrics", "notifications", "live", "fonts", "icons", "manifest.webmanifest", "sw.js",
	} {
		reserved[seg] = true
	}
	return reserved
}

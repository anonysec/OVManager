// Test scaffolding shared by the auth and users parity tests.
package tests

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/anonysec/OVManager/internal/auth"
	"github.com/anonysec/OVManager/internal/db"
	"github.com/anonysec/OVManager/internal/users"
)

// bcryptHash is a real bcrypt hash minted by the backend's
// against it from Go — this is the cross-implementation hash guard.
const (
	knownPassword = "correct-horse-battery"
	bcryptHash    = "$2b$12$8SlU4k4IX4m.tP5fJQuWdenXCdwIlWYz8gF4lpOuVorq83CxScpTm"
)

// testSchema mirrors the columns the ported code touches (backend).
const testSchema = `
CREATE TABLE Admin (id INTEGER PRIMARY KEY, username VARCHAR UNIQUE, password VARCHAR,
  is_owner BOOLEAN DEFAULT 0, role VARCHAR DEFAULT 'admin', telegram_id INTEGER);
CREATE TABLE Session (id INTEGER PRIMARY KEY, token_hash VARCHAR UNIQUE, username VARCHAR,
  role VARCHAR, created_at FLOAT, expires_at FLOAT, last_seen_at FLOAT,
  user_agent VARCHAR, ip VARCHAR);
CREATE TABLE User (id INTEGER PRIMARY KEY, uuid VARCHAR UNIQUE, sub_token VARCHAR DEFAULT '', name VARCHAR UNIQUE,
  total BIGINT, used BIGINT, last_node_usage BIGINT DEFAULT 0, node_usage VARCHAR DEFAULT '{}',
  max_logins INTEGER DEFAULT 1 NOT NULL, expiry_date DATE, is_active BOOLEAN DEFAULT 1,
  last_online DATETIME, tag VARCHAR, telegram_chat_id INTEGER, activation_token_hash VARCHAR(64),
  activation_token_expires_at REAL);
CREATE TABLE Setting (id INTEGER PRIMARY KEY, default_days INTEGER DEFAULT 30,
  default_traffic_gb INTEGER DEFAULT 100, default_max_users INTEGER DEFAULT 1,
  bot_token VARCHAR, bot_enabled BOOLEAN DEFAULT 0, owner_telegram_id INTEGER);
CREATE TABLE Node (id INTEGER PRIMARY KEY, name VARCHAR, address VARCHAR,
  status BOOLEAN DEFAULT 1, key VARCHAR, extra_ports VARCHAR DEFAULT '', settings TEXT DEFAULT '{}');
CREATE TABLE UserTrafficDaily (id INTEGER PRIMARY KEY, user_id INTEGER, day TEXT, bytes BIGINT);
CREATE TABLE UserNodeUsage (user_id INTEGER NOT NULL, node_id INTEGER NOT NULL, baseline INTEGER NOT NULL, epoch TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id, node_id));
CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, actor TEXT,
  action TEXT, target TEXT, detail TEXT, promoted BOOLEAN NOT NULL DEFAULT 0);
CREATE TABLE deleted_users (uuid TEXT PRIMARY KEY, snap_json TEXT NOT NULL, deleted_at REAL NOT NULL, expires_at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS idx_deleted_users_expires ON deleted_users(expires_at);
`

// newTestDB opens a throwaway SQLite file with the schema the ported code uses.
func newTestDB(t *testing.T) (*sql.DB, string) {
	t.Helper()
	dir := t.TempDir()
	conn, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := conn.Exec(testSchema); err != nil {
		t.Fatalf("schema: %v", err)
	}
	return conn, dir
}

// seedOwner inserts the single owner credential row (backend).
func seedOwner(t *testing.T, conn *sql.DB, username, hash string) {
	t.Helper()
	if _, err := conn.Exec(
		`INSERT INTO Admin (username, password, is_owner) VALUES (?, ?, 1)`, username, hash,
	); err != nil {
		t.Fatalf("seed owner: %v", err)
	}
}

// `api.include_router(prefix="/api", ...)`.
func newServer(t *testing.T, conn *sql.DB, dataDir string) *httptest.Server {
	t.Helper()
	svc := auth.NewService(conn, dataDir)
	inner := http.NewServeMux()
	svc.Mount(inner)
	users.NewHandler(svc).Mount(inner)
	root := http.NewServeMux()
	root.Handle("/api/", http.StripPrefix("/api", inner))
	srv := httptest.NewServer(root)
	t.Cleanup(srv.Close)
	return srv
}

// newHTTPServer wraps an already-built handler in a live test server.
func newHTTPServer(t *testing.T, handler http.Handler) string {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return srv.URL
}

// OAuth2PasswordRequestForm expects.
func postForm(t *testing.T, base, path string, form url.Values) *http.Response {
	t.Helper()
	res, err := http.Post(base+path, "application/x-www-form-urlencoded", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	return res
}

// doJSON performs a JSON request and returns the response plus decoded body.
func doJSON(t *testing.T, method, url, token string, body any) (*http.Response, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		reader = strings.NewReader(string(raw))
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	return res, decoded
}

// loginToken posts credentials and returns the raw session token from the
// HttpOnly cookie (access_token is no longer in the JSON body).
func loginToken(t *testing.T, base, username, password string) string {
	t.Helper()
	res := postForm(t, base, "/api/login", url.Values{"username": {username}, "password": {password}})
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d, want 200", res.StatusCode)
	}
	for _, c := range res.Cookies() {
		if c.Name == "ovm_session" {
			return c.Value
		}
	}
	t.Fatal("no ovm_session cookie")
	return ""
}

package node

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"log"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
	"github.com/anonysec/OVManager/internal/crypto"
	"github.com/anonysec/OVManager/internal/version"
)

// --- settings / crud helpers ---

// PanelIDFor resolves this panel's X-Panel-ID from settings, or "".
func PanelIDFor(db *sql.DB) string {
	if db == nil {
		return ""
	}
	var pid sql.NullString
	if err := db.QueryRow(`SELECT panel_id FROM Setting LIMIT 1`).Scan(&pid); err != nil {
		return ""
	}
	return pid.String
}

const nodeCols = `id, name, address, COALESCE(tunnel_address,''), protocol, ovpn_port, port,
	COALESCE(key,''), status, server_ca, country_code, latitude, longitude, COALESCE(extra_ports,''), COALESCE(settings,'{}')`

// dataDir resolves DATA_DIR per call so tests and callers swapping the
// environment stay fresh, falling back to the package default.
func dataDir() string {
	if d := strings.TrimSpace(os.Getenv("DataDir")); d != "" {
		return d
	}
	if DataDir != "" {
		return DataDir
	}
	return "data"
}

func scanNode(row interface{ Scan(...any) error }) (*Node, error) {
	n := &Node{}
	err := row.Scan(&n.ID, &n.Name, &n.Address, &n.TunnelAddress, &n.Protocol, &n.OVPNPort,
		&n.Port, &n.Key, &n.Status, &n.ServerCA, &n.CountryCode, &n.Latitude, &n.Longitude, &n.ExtraPorts, &n.Settings)
	if err != nil {
		return nil, err
	}
	if n.Key != "" {
		plain, err := crypto.DecryptSecret(n.Key, dataDir())
		if err != nil {
			return nil, fmt.Errorf("node %d (%s): %w", n.ID, n.Name, err)
		}
		n.Key = plain
	}
	return n, nil
}

// GetNodeByID loads one node row, or nil.
func GetNodeByID(db *sql.DB, id int64) *Node {
	n, err := scanNode(db.QueryRow(`SELECT `+nodeCols+` FROM Node WHERE id = ?`, id))
	if err != nil {
		return nil
	}
	return n
}

func getNodeByName(db *sql.DB, name string) *Node {
	n, err := scanNode(db.QueryRow(`SELECT `+nodeCols+` FROM Node WHERE name = ?`, name))
	if err != nil {
		return nil
	}
	return n
}

func getAllNodes(db *sql.DB) []*Node {
	rows, err := db.Query(`SELECT ` + nodeCols + ` FROM Node`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	return collectNodes(rows)
}

func getActiveNodes(db *sql.DB) []*Node {
	nodes, _ := getActiveNodesWithErr(db)
	return nodes
}

// GetActiveNodes returns the nodes the panel polls.
func GetActiveNodes(db *sql.DB) []*Node { return getActiveNodes(db) }

func getActiveNodesWithErr(db *sql.DB) ([]*Node, error) {
	rows, err := db.Query(`SELECT ` + nodeCols + ` FROM Node WHERE status = 1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return collectNodes(rows), nil
}

func collectNodes(rows *sql.Rows) []*Node {
	var out []*Node
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			// One bad row (typically a key encrypted with another secret.key)
			// must not hide the nodes that follow it.
			log.Printf("nodes: skipping unreadable node: %v", err)
			continue
		}
		out = append(out, n)
	}
	return out
}

// --- version compatibility (management.node_version_compat) ---

var versionRe = regexp.MustCompile(`^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?`)

func versionParts(v any) ([]int, bool) {
	s, ok := v.(string)
	if !ok || s == "" {
		return nil, false
	}
	m := versionRe.FindStringSubmatch(s)
	if m == nil {
		return nil, false
	}
	parts := make([]int, 3)
	for i := 0; i < 3; i++ {
		if m[i+1] != "" {
			parts[i], _ = strconv.Atoi(m[i+1])
		}
	}
	return parts, true
}

// minNodeMajor is the lowest node major version this panel supports.
const minNodeMajor = 1

// nodeVersionCompat2 judges a node's full status payload against this panel.
// Wraps nodeVersionCompat with the node's contract_version verdict so the
// SPA can show a plain-language notice on mismatch instead of an empty field.
func nodeVersionCompat2(info map[string]any) map[string]any {
	out := nodeVersionCompat(info["version"])
	out["node_contract_version"] = info["contract_version"]
	cv, ok := info["contract_version"].(float64)
	switch {
	case !ok:
		out["contract_verdict"] = "unknown"
		out["contract_notice"] = ""
	case int(cv) < ContractVersion:
		out["contract_verdict"] = "incompatible"
		out["contract_supported"] = false
		out["contract_notice"] = "This node speaks wire contract " + fmt.Sprint(int(cv)) + "; this panel requires contract " + fmt.Sprint(ContractVersion) + ". Update the node first — the panel will not trust it until the contract matches."
	case int(cv) > ContractVersion:
		out["contract_verdict"] = "incompatible"
		out["contract_supported"] = false
		out["contract_notice"] = "This node speaks a newer wire contract (" + fmt.Sprint(int(cv)) + ") than this panel (" + fmt.Sprint(ContractVersion) + "). Update the panel first."
	default:
		out["contract_verdict"] = "compatible"
		out["contract_notice"] = ""
	}
	return out
}

// nodeVersionCompat judges a node agent version against this panel.
// The wire contract, not the product version, must match; the banners
// below turn mismatch into plain advice an operator can act on.
func nodeVersionCompat(agentVersion any) map[string]any {
	agent, okA := versionParts(agentVersion)
	panel, okP := versionParts(version.Version)
	out := map[string]any{
		"agent_version":      agentVersion,
		"panel_version":      version.Version,
		"contract_version":   ContractVersion,
		"contract_supported": true,
	}
	if !okA || !okP {
		out["verdict"] = "unknown"
		return out
	}
	cmp := compareParts(agent, panel)
	switch {
	case agent[0] < minNodeMajor:
		out["verdict"] = "incompatible"
		out["notice"] = "This node is older than the panel's supported major version. Update the node before relying on it."
	case cmp > 0:
		out["verdict"] = "node-newer"
	default:
		out["verdict"] = "compatible"
		out["notice"] = ""
	}
	return out
}

func compareParts(a, b []int) int {
	for i := 0; i < 3; i++ {
		if a[i] != b[i] {
			if a[i] > b[i] {
				return 1
			}
			return -1
		}
	}
	return 0
}

// --- cert pin payload (management._cert_pin_payload) ---

// CertFingerprint returns the uppercase colon-separated SHA-256 fingerprint of a PEM certificate.
func CertFingerprint(pemStr string) string {
	if !isPEM(pemStr) {
		return ""
	}
	block, _ := pem.Decode([]byte(pemStr))
	if block == nil {
		return ""
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(cert.Raw)
	hexParts := make([]string, len(sum))
	for i, b := range sum {
		hexParts[i] = strings.ToUpper(hex.EncodeToString([]byte{b}))
	}
	return strings.Join(hexParts, ":")
}

func normalizeFingerprint(fp string) string {
	fp = strings.ReplaceAll(fp, ":", "")
	fp = strings.ReplaceAll(fp, " ", "")
	return strings.ToUpper(strings.TrimSpace(fp))
}

func certPinPayload(n *Node) map[string]any {
	out := map[string]any{"pinned": false, "fingerprint": nil, "expiry": nil, "issuer": nil, "match": nil}
	pinned := n.ServerCA.String
	if !isPEM(pinned) {
		return out
	}
	block, _ := pem.Decode([]byte(pinned))
	if block == nil {
		return out
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return out
	}
	out["pinned"] = true
	out["fingerprint"] = CertFingerprint(pinned)
	out["expiry"] = cert.NotAfter.UTC().Format(time.RFC3339)
	out["issuer"] = cert.Issuer.String()
	return out
}

// --- list / status ---

func listNodes(db *sql.DB) []map[string]any {
	nodes := getAllNodes(db)
	out := make([]map[string]any, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, map[string]any{
			"id":             n.ID,
			"name":           n.Name,
			"address":        n.Address,
			"tunnel_address": n.TunnelAddress,
			"protocol":       n.Protocol,
			"ovpn_port":      n.OVPNPort,
			"port":           n.Port,
			"status":         n.Status,
			"country_code":   n.CountryCode.String,
			"latitude":       nullFloat(n.Latitude),
			"longitude":      nullFloat(n.Longitude),
			"extra_ports":    n.ExtraPorts,
			"settings":       jsonObject(n.Settings),
		})
	}
	return out
}

// settingsMap turns the request object into the map the node client sends.
func settingsMap(raw json.RawMessage) map[string]any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil
	}
	return out
}

// jsonObject returns the stored settings as a JSON value rather than a string.
func jsonObject(raw string) any {
	if strings.TrimSpace(raw) == "" {
		return map[string]any{}
	}
	var out any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return map[string]any{}
	}
	return out
}

func nullFloat(v sql.NullFloat64) any {
	if !v.Valid {
		return nil
	}
	return v.Float64
}

// GetNodeStatus builds the node status payload, or nil for an unknown id.
func GetNodeStatus(db *sql.DB, nodeID int64) map[string]any {
	n := GetNodeByID(db, nodeID)
	if n == nil {
		return nil
	}
	pid := PanelIDFor(db)
	started := time.Now()

	type infoRes struct {
		info     map[string]any
		sessions *SessionsResponse
		config   map[string]any
		verified *bool
		mode     string
	}
	ch := make(chan infoRes, 1)
	go func() {
		infoC := NodeClient(n, pid)
		sessC := NodeClient(n, pid)
		infoCh := make(chan map[string]any, 1)
		sessCh := make(chan *SessionsResponse, 1)
		go func() { infoCh <- infoC.GetNodeInfo() }()
		info := <-infoCh
		go func() {
			s, _ := sessC.GetSessions("", 8, 0)
			sessCh <- s
		}()
		sessions := <-sessCh
		mode := infoC.TLSMode()
		if infoC.TLSVerified() == nil {
			mode = sessC.TLSMode()
		}
		verified := infoC.TLSVerified()
		if verified == nil {
			verified = sessC.TLSVerified()
		}
		config := infoC.GetConfig()
		ch <- infoRes{info: info, sessions: sessions, config: config, verified: verified, mode: mode}
	}()
	res := <-ch

	certPin := certPinPayload(n)
	if certPin["pinned"] == true {
		switch res.mode {
		case "verified":
			certPin["match"] = true
		case "unverified-self-signed":
			certPin["match"] = false
		}
	}

	var tlsVerified any
	if res.verified != nil {
		tlsVerified = *res.verified
	}
	latency := float64(time.Since(started).Microseconds()) / 1000.0
	latency = float64(int(latency*10+0.5)) / 10

	// Persist the advertised wire contract so "needs update" is one SQL
	// query instead of a live probe per node.
	if cv, ok := res.info["contract_version"].(float64); ok {
		if _, err := db.Exec(`UPDATE Node SET node_contract_version = ? WHERE id = ?`, int64(cv), n.ID); err != nil {
			log.Printf("node %d: save contract version: %v", n.ID, err)
		}
	}

	return map[string]any{
		"node": map[string]any{
			"id":          n.ID,
			"name":        n.Name,
			"address":     n.Address,
			"status":      n.Status,
			"extra_ports": n.ExtraPorts,
		},
		"node_info":           orEmpty(res.info),
		"config":              configPayload(res.config),
		"version_compat":      nodeVersionCompat2(orEmpty(res.info)),
		"session_diagnostics": sessionDiagnosticsMap(db, n.Name, res.sessions),
		"latency_ms":          latency,
		"reachable":           len(res.info) > 0,
		"tls_verified":        tlsVerified,
		"tls_mode":            res.mode,
		"cert_pin":            certPin,
	}
}

// configPayload picks the effective-config keys the drawer displays, so
// DNS/IPv6 are shown as the node runs them instead of blind defaults.
func configPayload(cfg map[string]any) map[string]any {
	out := map[string]any{}
	if cfg != nil {
		out["dns1"] = cfg["dns1"]
		out["dns2"] = cfg["dns2"]
		out["enable_ipv6"] = cfg["enable_ipv6"]
		out["ipv6_prefix"] = cfg["ipv6_prefix"]
	}
	return out
}

func orEmpty(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

func sessionDiagnosticsMap(db *sql.DB, nodeName string, s *SessionsResponse) map[string]any {
	if s == nil {
		return map[string]any{}
	}
	names, known := diagUserNameMaps(db)
	resolve := func(entries []SessionEntry) []map[string]any {
		out := make([]map[string]any, 0, len(entries))
		for _, e := range entries {
			out = append(out, map[string]any{
				"common_name":     e.CommonName,
				"username":        resolved(names, e.CommonName, nodeName, known),
				"cn":              e.CN,
				"peer":            e.Peer,
				"client_id":       e.ClientID,
				"trusted_ip":      e.TrustedIP,
				"trusted_port":    e.TrustedPort,
				"virtual_address": e.VirtualAddress,
				"bytes_received":  e.BytesReceived,
				"bytes_sent":      e.BytesSent,
				"platform":        e.Platform,
				"client":          e.Client,
				"ts":              e.TS,
				"action":          e.Action,
				"severity":        e.Severity,
				"reason":          e.Reason,
				"ongoing":         e.Ongoing,
			})
		}
		return out
	}
	return map[string]any{"live_sessions": resolve(s.LiveSessions), "stale_markers": resolve(s.StaleMarkers), "live_count": s.LiveCount, "stale_marker_count": s.StaleMarkerCount, "auth_errors": s.AuthErrors, "auth_errors_by_cn": s.AuthErrorsByCN, "rejects": s.Rejects, "policy_rejects": s.PolicyRejects, "warn_rejects": s.WarnRejects, "events": s.Events, "last_error": s.LastError}
}

// --- handlers request bodies ---

// NodeCreate is the public node input used by integrations such as the
// Telegram bot. It is the same shape as the panel's node create/update body.
type NodeCreate = nodeCreate

type nodeCreate struct {
	Name                string          `json:"name"`
	Address             string          `json:"address"`
	TunnelAddress       *string         `json:"tunnel_address"`
	Protocol            string          `json:"protocol"`
	OVPNPort            int             `json:"ovpn_port"`
	Port                int             `json:"port"`
	Key                 *string         `json:"key"`
	Cert                *string         `json:"cert"`
	ExpectedFingerprint *string         `json:"expected_fingerprint"`
	ConfirmFingerprint  *bool           `json:"confirm_fingerprint"`
	Status              *bool           `json:"status"`
	CountryCode         *string         `json:"country_code"`
	Settings            json.RawMessage `json:"settings"`
}

func (r nodeCreate) key() string {
	if r.Key == nil {
		return ""
	}
	return *r.Key
}

func (r nodeCreate) tunnel() string {
	if r.TunnelAddress == nil {
		return ""
	}
	return *r.TunnelAddress
}

func (r nodeCreate) protocol() string {
	switch strings.ToLower(strings.TrimSpace(r.Protocol)) {
	case "tcp":
		return "tcp"
	case "both":
		return "both"
	default:
		return "udp"
	}
}

// settingsJSON is the validated settings object stored on the row. An absent
// value becomes an empty object, never NULL.
func (r nodeCreate) settingsJSON() string {
	if len(r.Settings) == 0 || string(r.Settings) == "null" {
		return "{}"
	}
	return string(r.Settings)
}

// validateNodeSettings keeps the row to a bounded JSON object. Values are
// validated by the node; the panel only enforces shape and size.
func validateNodeSettings(raw json.RawMessage) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if len(raw) > 64<<10 {
		return fmt.Errorf("settings exceed 64 KiB")
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return fmt.Errorf("settings must be a JSON object")
	}
	compact, err := json.Marshal(obj)
	if err != nil {
		return fmt.Errorf("settings are not encodable")
	}
	if len(compact) > 64<<10 {
		return fmt.Errorf("settings exceed 64 KiB")
	}
	return nil
}

func validProtocol(p string) bool {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case "", "udp", "tcp", "both":
		return true
	}
	return false
}

func (r nodeCreate) ovpnPort() int {
	if r.OVPNPort == 0 {
		return 1194
	}
	return r.OVPNPort
}

func (r nodeCreate) port() int {
	if r.Port == 0 {
		return 2083
	}
	return r.Port
}

func (r nodeCreate) status() bool {
	if r.Status == nil {
		return true
	}
	return *r.Status
}

// --- management operations ---

// AddNodeHandler registers a new node. A node-side 409 surfaces the node's own
// phase): country_code comes from the manual override only.
func AddNodeHandler(req nodeCreate, db *sql.DB, requestMeta ...map[string]any) (bool, string) {
	serverCA := ""
	if req.Cert != nil && strings.TrimSpace(*req.Cert) != "" {
		serverCA = strings.TrimSpace(*req.Cert)
	} else {
		serverCA = FetchServerCert(req.Address, req.port(), 5*time.Second)
		if serverCA == "" {
			return false, "Could not fetch certificate from node."
		}
	}
	fp := CertFingerprint(serverCA)
	expectedFP := ""
	if req.ExpectedFingerprint != nil {
		expectedFP = strings.TrimSpace(*req.ExpectedFingerprint)
	}
	if expectedFP == "" {
		return false, fmt.Sprintf("Certificate fingerprint confirmation required before adding node (fingerprint: %s)", fp)
	}
	if normalizeFingerprint(expectedFP) != normalizeFingerprint(fp) {
		return false, fmt.Sprintf("Certificate fingerprint mismatch: expected %s, got %s", expectedFP, fp)
	}
	nr, err := NewClient(req.Address, req.port(), req.key(), serverCA, PanelIDFor(db), 0)
	if err != nil {
		return false, err.Error()
	}
	if !nr.CheckNode() {
		return false, nr.ConflictMsg()
	}
	configured := nr.UpdateConfig(UpdateConfigParams{
		TunnelAddress: req.tunnel(), Protocol: req.protocol(), OVPNPort: req.ovpnPort(),
	})
	if configured != true {
		return false, nr.ConflictMsg()
	}
	if _, err := createNode(db, req, serverCA); err != nil {
		return false, err.Error()
	}
	meta := map[string]any{"target": req.Name, "address": req.Address, "port": req.port()}
	if len(requestMeta) > 0 {
		for k, v := range requestMeta[0] {
			meta[k] = v
		}
	}
	audit.Record(db, "admin", "Node.Create", "info", fmt.Sprintf("Node added: %s (%s:%d)", req.Name, req.Address, req.port()), meta)
	return true, "Node added successfully"
}

// UpdateNodeHandler persists metadata first, then applies settings to the node.
func UpdateNodeHandler(nodeID int64, req nodeCreate, db *sql.DB) (bool, string) {
	existing := GetNodeByID(db, nodeID)
	if existing == nil {
		return false, "Node not found"
	}
	cert := ""
	if req.Cert != nil {
		cert = *req.Cert
	}
	apiKey := req.key()
	if apiKey == "" {
		apiKey = existing.Key
	}
	serverCA := cert
	if serverCA == "" {
		serverCA = existing.ServerCA.String
	}
	if err := updateNode(db, nodeID, req, cert, apiKey); err != nil {
		return false, err.Error()
	}
	nr, err := NewClient(req.Address, req.port(), apiKey, serverCA, PanelIDFor(db), 0)
	if err != nil {
		return false, err.Error()
	}
	if !nr.CheckNode() {
		if msg := nr.ConflictMsg(); msg != "" {
			return false, msg
		}
		return false, "Node unreachable — the panel saved the record but could not apply the settings. Configure after registration."
	}
	answer := nr.UpdateConfig(UpdateConfigParams{TunnelAddress: req.tunnel(), Protocol: req.protocol(), OVPNPort: req.ovpnPort(), Settings: settingsMap(req.Settings), ReturnEnvelope: true})
	env, _ := answer.(map[string]any)
	success, _ := env["success"].(bool)
	if !success {
		return true, "Node updated, but the new VPN settings could not be applied on the node."
	}
	msg := "Node updated successfully"
	if data, _ := env["data"].(map[string]any); data != nil && data["restart_required"] == true {
		msg += " OpenVPN restarted — clients are reconnecting."
	}
	return true, msg
}

// DeleteNodeHandler deletes the node row and drops its connection.
// It also cleans up the node's traffic baselines and push hashes from all users.
// The row is snapshotted to deleted_nodes so it can be restored within
// deletedNodeTTLSeconds (undo window, under 30 seconds).
func DeleteNodeHandler(nodeID int64, db *sql.DB, requestMeta ...map[string]any) bool {
	if db == nil {
		return false
	}
	res, err := db.Exec(`DELETE FROM Node WHERE id = ?`, nodeID)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return false
	}
	// Retire pending revocations and traffic baselines for a deliberately
	// removed node. Node ids are rowids and can be reused, so a stale
	// baseline would suppress or inflate billing on the next node with the
	// same id.
	if _, err := db.Exec(`DELETE FROM PendingUserRevocation WHERE node_id = ?`, nodeID); err != nil {
		log.Printf("node %d: drop pending revocations: %v", nodeID, err)
	}
	if _, err := db.Exec(`DELETE FROM UserNodeUsage WHERE node_id = ?`, nodeID); err != nil {
		log.Printf("node %d: drop usage baselines: %v", nodeID, err)
	}
	Forget(nodeID)

	// Clean up node's traffic baselines and push hashes from all users.
	nodeIDStr := strconv.FormatInt(nodeID, 10)
	jsonPath1 := "$.\"" + nodeIDStr + "\""
	jsonPath2 := "$.push_hash.\"" + nodeIDStr + "\""
	if _, err := db.Exec(
		"UPDATE User SET node_usage = json_remove(node_usage, ?) WHERE json_type(node_usage, ?) IS NOT NULL",
		jsonPath1, jsonPath1); err != nil {
		log.Printf("node %d: drop usage baselines from users: %v", nodeID, err)
	}
	if _, err := db.Exec(
		"UPDATE User SET node_usage = json_remove(node_usage, ?) WHERE json_type(node_usage, ?) IS NOT NULL",
		jsonPath2, jsonPath2); err != nil {
		log.Printf("node %d: drop push hashes from users: %v", nodeID, err)
	}

	meta := map[string]any{"node_id": nodeID}
	if len(requestMeta) > 0 {
		for k, v := range requestMeta[0] {
			meta[k] = v
		}
	}
	audit.Record(db, "admin", "Node.Delete", "warning", fmt.Sprintf("Node deleted (ID: %d)", nodeID), meta)

	return true
}

func createNode(db *sql.DB, req nodeCreate, serverCA string) (int64, error) {
	manual := ""
	if req.CountryCode != nil {
		manual = strings.ToUpper(strings.TrimSpace(*req.CountryCode))
	}
	var cc any
	var lat any
	var lon any
	if manual != "" {
		cc = manual
	}
	storedKey := req.key()
	if enc, err := crypto.EncryptSecret(storedKey, dataDir()); err == nil {
		storedKey = enc
	}
	res, err := db.Exec(
		`INSERT INTO Node (name, address, tunnel_address, protocol, ovpn_port, port, key, status, server_ca, country_code, latitude, longitude, settings)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		req.Name, req.Address, req.tunnel(), req.protocol(), req.ovpnPort(), req.port(),
		storedKey, req.status(), nullIfEmpty(serverCA), cc, lat, lon, req.settingsJSON(),
	)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func updateNode(db *sql.DB, id int64, req nodeCreate, cert, apiKey string) error {
	manual := ""
	if req.CountryCode != nil {
		manual = strings.ToUpper(strings.TrimSpace(*req.CountryCode))
	}
	storedKey := apiKey
	if enc, err := crypto.EncryptSecret(storedKey, dataDir()); err == nil {
		storedKey = enc
	}
	set := `name=?, address=?, tunnel_address=?, protocol=?, ovpn_port=?, port=?, status=?, key=?, settings=?`
	args := []any{req.Name, req.Address, req.tunnel(), req.protocol(), req.ovpnPort(), req.port(), req.status(), storedKey, req.settingsJSON()}
	if manual != "" {
		set += `, country_code=?, latitude=NULL, longitude=NULL`
		args = append(args, manual)
	}
	if cert != "" {
		set += `, server_ca=?`
		args = append(args, cert)
	}
	args = append(args, id)
	_, err := db.Exec(`UPDATE Node SET `+set+` WHERE id = ?`, args...)
	return err
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

var remoteLineRe = regexp.MustCompile(`(?i)^\s*remote\s+`)

// remotePlan is the address a profile dials: the node's tunnel address when
// one is configured, otherwise its public address. It deliberately ignores
// panel_domain: that setting is for subscription links, and using it here
// pointed every node's profile at the panel host.
func remotePlan(n *Node) (string, int) {
	domain := strings.TrimSpace(n.TunnelAddress)
	if domain == "" {
		domain = strings.TrimSpace(n.Address)
	}
	return domain, n.OVPNPort
}

// injectRemoteLines replaces the "auto" placeholder in a client template with
// the node's address. The node emits one <connection> block per protocol and
// port; profiles are never given another node's address.
func injectRemoteLines(content []byte, domain string, primaryPort int) []byte {
	if domain == "" || !isValidHostname(domain) || !isValidPort(primaryPort) {
		return content
	}
	text := string(content)
	if !utf8Valid(text) {
		return content
	}
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		if !remoteLineRe.MatchString(line) {
			continue
		}
		if strings.Contains(strings.TrimSpace(line), " auto ") {
			lines[i] = strings.Replace(line, " auto ", " "+domain+" ", 1)
		}
	}
	return []byte(strings.Join(lines, "\n"))
}

func utf8Valid(s string) bool {
	for _, r := range s {
		if r == '\uFFFD' {
			return false
		}
	}
	return true
}

// isValidHostname validates a hostname (domain name or IP address).
func isValidHostname(s string) bool {
	if len(s) == 0 || len(s) > 255 {
		return false
	}
	// Allow IP addresses
	if ip := net.ParseIP(s); ip != nil {
		return true
	}
	// Hostname validation: labels separated by dots, each label 1-63 chars,
	// alphanumeric plus hyphen, not starting/ending with hyphen.
	for _, label := range strings.Split(s, ".") {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		for i, r := range label {
			if (i == 0 || i == len(label)-1) && r == '-' {
				return false
			}
			if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-') {
				return false
			}
		}
	}
	return true
}

// isValidPort validates a port number.
func isValidPort(p int) bool {
	return p > 0 && p <= 65535
}

// pushDesiredPolicy sends the panel's current effective policy for one user
// to one node so a subsequently fetched profile cannot outlive it.
func pushDesiredPolicy(db *sql.DB, n *Node, pid string, userID int64) {
	var name string
	var maxLogins int
	var active int64
	var total sql.NullInt64
	var used sql.NullInt64
	var expiry sql.NullString
	if err := db.QueryRow(`SELECT name, COALESCE(max_logins,0), is_active, total, used, expiry_date FROM User WHERE id = ?`, userID).Scan(&name, &maxLogins, &active, &total, &used, &expiry); err != nil {
		return
	}
	var totalPtr *int64
	if total.Valid {
		v := total.Int64
		totalPtr = &v
	}
	usedVal := int64(0)
	if used.Valid {
		usedVal = used.Int64
	}
	expiryStr := ""
	if expiry.Valid {
		expiryStr = expiry.String
	}
	effective := active != 0 && AccessBlocked(expiryStr, totalPtr, usedVal, time.Now()) == ""
	c := NodeClient(n, pid)
	if !c.ApplyUserPolicy(strconv.FormatInt(userID, 10), name, maxLogins, effective) {
		log.Printf("node %d: sync user %s policy failed: %s", n.ID, name, c.ConflictMsg())
	}
}

// DownloadOVPNClient returns the rewritten .ovpn bytes for one user, or nil.
func DownloadOVPNClient(userID, nodeID int64, db *sql.DB) []byte {
	n := GetNodeByID(db, nodeID)
	if n == nil {
		return nil
	}
	// Send fresh desired policy before fetching the profile.
	pushDesiredPolicy(db, n, PanelIDFor(db), userID)
	domain, port := remotePlan(n)
	c := NodeClient(n, PanelIDFor(db))
	content := c.DownloadOVPNBytes(strconv.FormatInt(userID, 10))
	if content == nil {
		return nil
	}
	return injectRemoteLines(content, domain, port)
}

// DownloadAllOVPNClients returns a ZIP of every user's .ovpn, or nil.
func DownloadAllOVPNClients(nodeID int64, db *sql.DB) []byte {
	n := GetNodeByID(db, nodeID)
	if n == nil {
		return nil
	}
	domain, port := remotePlan(n)
	pid := PanelIDFor(db)
	c := NodeClient(n, pid)
	buf := &bytes.Buffer{}
	zw := zip.NewWriter(buf)
	for _, u := range allUsers(db) {
		// Policy first, as for single downloads: a bulk profile must not
		// outlive a deactivation the node has not yet acknowledged.
		pushDesiredPolicy(db, n, pid, u.id)
		// Skip anyone whose effective access is not granted: a bulk profile
		// must not include disabled, expired, or out-of-traffic users.
		if !userEffectivelyActive(db, u.id) {
			continue
		}
		raw := c.DownloadOVPNBytes(strconv.FormatInt(u.id, 10))
		if raw == nil {
			continue
		}
		entry := strings.NewReplacer("/", "_", `\`, "_", "..", "_").Replace(u.name) + ".ovpn"
		w, err := zw.Create(entry)
		if err != nil {
			continue
		}
		_, _ = w.Write(injectRemoteLines(raw, domain, port))
	}
	_ = zw.Close()
	return buf.Bytes()
}

type userRef struct {
	id   int64
	name string
}

// userEffectivelyActive applies the same predicate the policy loop uses:
// manual flag AND not (expired OR over quota).
func userEffectivelyActive(db *sql.DB, id int64) bool {
	var isActive int64
	var expiry sql.NullString
	var total, used sql.NullInt64
	err := db.QueryRow(`SELECT is_active, expiry_date, total, used FROM User WHERE id = ?`, id).
		Scan(&isActive, &expiry, &total, &used)
	if err != nil {
		return false
	}
	if isActive == 0 {
		return false
	}
	var totalPtr *int64
	if total.Valid {
		totalPtr = &total.Int64
	}
	var usedVal int64
	if used.Valid {
		usedVal = used.Int64
	}
	return AccessBlocked(expiry.String, totalPtr, usedVal, time.Now()) == ""
}

func allUsers(db *sql.DB) []userRef {
	rows, err := db.Query(`SELECT id, name FROM User`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []userRef
	for rows.Next() {
		var u userRef
		if err := rows.Scan(&u.id, &u.name); err != nil {
			return out
		}
		out = append(out, u)
	}
	return out
}

// --- HTTP handlers (backend) ---

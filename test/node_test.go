// Node parity tests: TLS pin accept/reject, fail-closed fallback, status
// shapes, unreachable semantics, fanout chunking and sync result shape.
package tests

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/anonysec/OVManager/internal/db"
	"github.com/anonysec/OVManager/internal/node"
	"github.com/anonysec/OVManager/internal/version"
)

const nodeSchema = `
CREATE TABLE Node (id INTEGER PRIMARY KEY, name VARCHAR, address VARCHAR,
  tunnel_address VARCHAR, protocol VARCHAR DEFAULT 'tcp', ovpn_port INTEGER DEFAULT 1194,
  port INTEGER DEFAULT 2083, key VARCHAR, status BOOLEAN DEFAULT 1, server_ca VARCHAR,
  country_code VARCHAR, latitude REAL, longitude REAL, extra_ports VARCHAR DEFAULT '', settings TEXT DEFAULT '{}');
CREATE TABLE Setting (id INTEGER PRIMARY KEY, panel_id VARCHAR, panel_domain VARCHAR);
CREATE TABLE User (id INTEGER PRIMARY KEY, uuid VARCHAR, name VARCHAR UNIQUE, total BIGINT,
  used BIGINT, last_node_usage BIGINT DEFAULT 0, node_usage VARCHAR DEFAULT '{}',
  max_logins INTEGER DEFAULT 1, expiry_date DATE, is_active BOOLEAN DEFAULT 1, tag VARCHAR);
`

// newNodeDB opens a throwaway SQLite with the node schema.
func newNodeDB(t *testing.T) *sql.DB {
	t.Helper()
	conn, err := db.Open(filepath.Join(t.TempDir(), "node.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := conn.Exec(nodeSchema); err != nil {
		t.Fatalf("schema: %v", err)
	}
	return conn
}

// hostPort splits an httptest URL into host and port.
func hostPort(t *testing.T, raw string) (string, int) {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse %s: %v", raw, err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatalf("port %s: %v", u.Port(), err)
	}
	return u.Hostname(), port
}

// certPEM renders a server's certificate as PEM, like the panel's stored pin.
func certPEM(t *testing.T, srv *httptest.Server) string {
	t.Helper()
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
}

// selfSignedPEM mints a fresh self-signed certificate PEM that cannot match any
// httptest server's shared certificate.
func selfSignedPEM(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "not-the-node"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

// syncHandler answers the two routes get_node_status fans out to.
func syncHandler(version string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/sync/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"msg":"ok","data":{"version":"` + version + `"}}`))
	})
	mux.HandleFunc("/sync/sessions", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"data":{"live_sessions":[],"stale_markers":[],"auth_errors":0}}`))
	})
	mux.HandleFunc("/sync/config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"data":{"dns1":"9.9.9.9","dns2":"8.8.8.8","enable_ipv6":true,"ipv6_prefix":"fd42::/64","extra_ports":[8443]}}`))
	})
	return mux
}

// TestNodePinAcceptsMatchingCert: a pin equal to the served cert is trusted.
func TestNodePinAcceptsMatchingCert(t *testing.T) {
	srv := httptest.NewTLSServer(syncHandler("1.6.0"))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	c, err := node.NewClient(host, port, "api-key", certPEM(t, srv), "", 1)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	if !c.CheckNode() {
		t.Fatalf("pinned client should reach the node")
	}
	if c.TLSMode() != "verified" {
		t.Errorf("tls_mode = %q, want verified", c.TLSMode())
	}
}

// TestNodePinRejectsMismatchedCert: a pin for a different cert fails closed.
func TestNodePinRejectsMismatchedCert(t *testing.T) {
	srv := httptest.NewTLSServer(syncHandler("1.6.0"))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	// httptest reuses one process-wide cert, so mint a genuinely different one.
	c, err := node.NewClient(host, port, "api-key", selfSignedPEM(t), "", 1)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	if c.CheckNode() {
		t.Fatalf("mismatched pin must be rejected")
	}
	if c.ConflictMsg() != "" {
		t.Errorf("conflict_msg = %q, want empty", c.ConflictMsg())
	}
}

// TestNodeUnpinnedSelfSignedFailsClosed: no pin and no trusted chain → fail.
func TestNodeUnpinnedSelfSignedFailsClosed(t *testing.T) {
	srv := httptest.NewTLSServer(syncHandler("1.6.0"))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	c, err := node.NewClient(host, port, "api-key", "", "", 1)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	if c.CheckNode() {
		t.Fatalf("unverified TLS must fail closed while fallback is off")
	}
}

// TestNodeConflictEnvelope: a 409 records the node's own message and returns a
// conflict envelope when the caller opted in.
func TestNodeConflictEnvelope(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"detail":"Node is paired with another panel."}`))
	}))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	c, err := node.NewClient(host, port, "api-key", certPEM(t, srv), "", 1)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	got := c.UpdateConfig(node.UpdateConfigParams{TunnelAddress: "", Protocol: "tcp", OVPNPort: 1194, ReturnEnvelope: true})
	env, ok := got.(map[string]any)
	if !ok {
		t.Fatalf("update_config = %#v, want conflict envelope", got)
	}
	if env["conflict"] != true || env["success"] != false {
		t.Errorf("envelope = %#v, want success=false conflict=true", env)
	}
	if env["msg"] != "Node is paired with another panel." {
		t.Errorf("msg = %v", env["msg"])
	}
	if c.ConflictMsg() != "Node is paired with another panel." {
		t.Errorf("conflict_msg = %q", c.ConflictMsg())
	}
}

// TestNodeStatusResolvesSessionUsername maps a session CN that is a user id
// to the display name while keeping the raw CN available.
func TestNodeStatusResolvesSessionUsername(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/sync/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"msg":"ok","data":{"version":"1.6.0","contract_version":5}}`))
	})
	mux.HandleFunc("/sync/sessions", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"data":{"live_sessions":[{"common_name":"42","peer":"203.0.113.7","trusted_ip":"203.0.113.7","trusted_port":"63341","bytes_received":1000,"bytes_sent":2500,"platform":"iOS","client":"OpenVPN Connect 3.7.4"},{"common_name":"amy","peer":"203.0.113.8","trusted_ip":"203.0.113.8","trusted_port":"63342","bytes_received":5,"bytes_sent":7}],"stale_markers":[],"auth_errors":0}}`))
	})
	srv := httptest.NewTLSServer(mux)
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	conn := newNodeDB(t)
	if _, err := conn.Exec(`INSERT INTO User (id, uuid, name, total, used, max_logins, is_active) VALUES (42, 'u-42', 'alice', 0, 0, 1, 1)`); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := conn.Exec(`INSERT INTO User (id, uuid, name, total, used, max_logins, is_active) VALUES (7, 'u-7', 'amy', 0, 0, 1, 1)`); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := conn.Exec(
		`INSERT INTO Node (id, name, address, tunnel_address, protocol, ovpn_port, port, key, status, server_ca)
		 VALUES (1, 'n1', ?, '', 'tcp', 1194, ?, 'k', 1, ?)`,
		host, port, certPEM(t, srv),
	); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	got := node.GetNodeStatus(conn, 1)
	diag, _ := got["session_diagnostics"].(map[string]any)
	live, _ := diag["live_sessions"].([]map[string]any)
	if len(live) != 2 {
		t.Fatalf("live sessions = %d, want 2", len(live))
	}
	if live[0]["username"] != "alice" || live[0]["common_name"] != "42" {
		t.Errorf("id session = %#v, want alice / 42", live[0])
	}
	if live[0]["trusted_ip"] != "203.0.113.7" || live[0]["trusted_port"] != "63341" {
		t.Errorf("id session address = %#v", live[0])
	}
	if live[0]["bytes_received"] != int64(1000) || live[0]["bytes_sent"] != int64(2500) {
		t.Errorf("id session bytes = %#v", live[0])
	}
	if live[0]["platform"] != "iOS" || live[0]["client"] != "OpenVPN Connect 3.7.4" {
		t.Errorf("id session device = %#v", live[0])
	}
	if live[1]["username"] != "amy" || live[1]["common_name"] != "amy" {
		t.Errorf("name session = %#v, want amy / amy", live[1])
	}
}

// TestNodeStatusShapeReachable checks the exact key set of get_node_status.
func TestNodeStatusShapeReachable(t *testing.T) {
	// The fake agent reports the panel's own version: a differing major is
	// legitimately "incompatible", so pinning the fixture to a literal would
	// re-break on every bump.
	srv := httptest.NewTLSServer(syncHandler(version.Version))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)

	conn := newNodeDB(t)
	if _, err := conn.Exec(
		`INSERT INTO Node (id, name, address, tunnel_address, protocol, ovpn_port, port, key, status, server_ca)
		 VALUES (1, 'n1', ?, '', 'tcp', 1194, ?, 'k', 1, ?)`,
		host, port, certPEM(t, srv),
	); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	got := node.GetNodeStatus(conn, 1)
	if got == nil {
		t.Fatalf("GetNodeStatus = nil, want payload")
	}
	for _, key := range []string{"node", "node_info", "config", "version_compat", "session_diagnostics", "latency_ms", "reachable", "tls_verified", "tls_mode", "cert_pin"} {
		if _, ok := got[key]; !ok {
			t.Errorf("payload missing key %q", key)
		}
	}
	if got["reachable"] != true {
		t.Errorf("reachable = %v, want true", got["reachable"])
	}
	if got["tls_mode"] != "verified" {
		t.Errorf("tls_mode = %v, want verified", got["tls_mode"])
	}
	cfg, _ := got["config"].(map[string]any)
	if cfg["dns1"] != "9.9.9.9" || cfg["dns2"] != "8.8.8.8" || cfg["enable_ipv6"] != true || cfg["ipv6_prefix"] != "fd42::/64" {
		t.Errorf("config = %#v, want effective DNS/IPv6 from the node", cfg)
	}
	info, _ := got["node_info"].(map[string]any)
	if info["version"] != version.Version {
		t.Errorf("node_info.version = %v", info["version"])
	}
	vcompat, _ := got["version_compat"].(map[string]any)
	if vcompat["verdict"] != "compatible" {
		t.Errorf("version_compat.verdict = %v, want compatible", vcompat["verdict"])
	}
	pin, _ := got["cert_pin"].(map[string]any)
	if pin["pinned"] != true || pin["match"] != true {
		t.Errorf("cert_pin = %#v, want pinned+match", pin)
	}
}

// TestNodeStatusUnreachable: an unreachable node still returns the full shape
// with reachable=false and empty node_info.
func TestNodeStatusUnreachable(t *testing.T) {
	conn := newNodeDB(t)
	// 127.0.0.1:1 is a closed port; no pin so it fails closed fast.
	if _, err := conn.Exec(
		`INSERT INTO Node (id, name, address, tunnel_address, protocol, ovpn_port, port, key, status)
		 VALUES (2, 'dead', '127.0.0.1', '', 'tcp', 1194, 1, 'k', 1)`,
	); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	got := node.GetNodeStatus(conn, 2)
	if got == nil {
		t.Fatalf("GetNodeStatus = nil, want payload for a known node")
	}
	if got["reachable"] != false {
		t.Errorf("reachable = %v, want false", got["reachable"])
	}
	if got["tls_verified"] != nil {
		t.Errorf("tls_verified = %v, want nil (never connected)", got["tls_verified"])
	}
	if got["tls_mode"] != "unknown" {
		t.Errorf("tls_mode = %v, want unknown", got["tls_mode"])
	}
	info, _ := got["node_info"].(map[string]any)
	if len(info) != 0 {
		t.Errorf("node_info = %#v, want empty", info)
	}
	if cfg, _ := got["config"].(map[string]any); len(cfg) != 0 {
		t.Errorf("config = %#v, want empty for an unreachable node", cfg)
	}
}

// TestNodeStatusMissing: an unknown id yields nil so the router can 404.
func TestNodeStatusMissing(t *testing.T) {
	conn := newNodeDB(t)
	if got := node.GetNodeStatus(conn, 99); got != nil {
		t.Fatalf("GetNodeStatus(99) = %#v, want nil", got)
	}
}

// TestUpdateConfigUnreachable: default (bool) mode returns false on failure.
func TestUpdateConfigUnreachable(t *testing.T) {
	c, err := node.NewClient("127.0.0.1", 1, "k", "", "", 5)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	if got := c.UpdateConfig(node.UpdateConfigParams{Protocol: "tcp", OVPNPort: 1194}); got != false {
		t.Fatalf("update_config = %#v, want false", got)
	}
}

// TestSyncAllUserLimitsEmptyShape pins the result keys for the no-node case.
func TestSyncAllUserLimitsEmptyShape(t *testing.T) {
	conn := newNodeDB(t)
	got := node.SyncAllUserLimits(conn)
	for _, key := range []string{"total", "success", "skipped", "applied", "results"} {
		if _, ok := got[key]; !ok {
			t.Errorf("result missing key %q: %#v", key, got)
		}
	}
	if got["total"] != 0 {
		t.Errorf("total = %v, want 0", got["total"])
	}
}

// TestPanelIDForMissingSettings returns empty rather than erroring.
func TestPanelIDForMissingSettings(t *testing.T) {
	conn := newNodeDB(t)
	if got := node.PanelIDFor(conn); got != "" {
		t.Errorf("PanelIDFor = %q, want empty", got)
	}
	if _, err := conn.Exec(`INSERT INTO Setting (id, panel_id) VALUES (1, 'pid-1')`); err != nil {
		t.Fatalf("insert settings: %v", err)
	}
	if got := node.PanelIDFor(conn); got != "pid-1" {
		t.Errorf("PanelIDFor = %q, want pid-1", got)
	}
}

package node

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestGetConfigReadsEffectiveConfig: GET /sync/config data reaches the
// caller as a map (the drawer reads effective DNS/IPv6 from it).
func TestGetConfigReadsEffectiveConfig(t *testing.T) {
	var gotMethod, gotPath string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath = r.Method, r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"msg":"ok","data":{"dns1":"9.9.9.9","dns2":"8.8.8.8","enable_ipv6":true,"ipv6_prefix":"fd42::/64"}}`))
	}))
	defer srv.Close()
	host, port := defect2HostPort(t, srv.URL)

	c, err := NewClient(host, port, "api-key", defect2CertPEM(t, srv), "", 1)
	if err != nil {
		t.Fatal(err)
	}
	cfg := c.GetConfig()
	if gotMethod != http.MethodGet || gotPath != "/sync/config" {
		t.Fatalf("request = %s %s, want GET /sync/config", gotMethod, gotPath)
	}
	if cfg["dns1"] != "9.9.9.9" || cfg["enable_ipv6"] != true || cfg["ipv6_prefix"] != "fd42::/64" {
		t.Fatalf("config = %v, want effective DNS/IPv6", cfg)
	}
}

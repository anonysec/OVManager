package node

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestPreviewSupportedGate: nodes older than 2.0.29 ignore the preview
// field and would apply the change for real, so the panel must never
// send it to them.
func TestPreviewSupportedGate(t *testing.T) {
	cases := []struct {
		version any
		want    bool
	}{
		{"2.0.28", false},
		{"2.0.29", true},
		{"v2.0.29", true},
		{"2.1.0", true},
		{"2.0.9", false},
		{nil, false},
		{"garbage", false},
		{"", false},
	}
	for _, tc := range cases {
		if got := previewSupported(tc.version); got != tc.want {
			t.Errorf("previewSupported(%v) = %v, want %v", tc.version, got, tc.want)
		}
	}
}

// TestUpdateConfigPreviewSendsPreviewFlag: the preview request reaches
// the node with preview=true and the node's classification envelope is
// returned to the caller unread.
func TestUpdateConfigPreviewSendsPreviewFlag(t *testing.T) {
	var gotBody map[string]any
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != http.MethodPost || r.URL.Path != "/sync/config" {
			t.Errorf("request = %s %s, want POST /sync/config", r.Method, r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &gotBody)
		_, _ = w.Write([]byte(`{"success":true,"msg":"Configuration preview","data":{"changed":true,"restart_required":true,"hot_reload":false,"live_sessions":7}}`))
	}))
	defer srv.Close()
	host, port := defect2HostPort(t, srv.URL)

	c, err := NewClient(host, port, "api-key", defect2CertPEM(t, srv), "", 1)
	if err != nil {
		t.Fatal(err)
	}
	answer := c.UpdateConfig(UpdateConfigParams{
		Protocol: "both", OVPNPort: 8443, ReturnEnvelope: true, Preview: true,
	})
	if gotBody["preview"] != true {
		t.Fatalf("request body preview = %v, want true (body %v)", gotBody["preview"], gotBody)
	}
	env, _ := answer.(map[string]any)
	if env["success"] != true {
		t.Fatalf("envelope success = %v, want true", env["success"])
	}
	data, _ := env["data"].(map[string]any)
	if data["restart_required"] != true || data["changed"] != true {
		t.Fatalf("preview data = %v, want changed+restart_required", data)
	}
	if data["live_sessions"] == nil {
		t.Fatalf("preview data has no live_sessions: %v", data)
	}
}

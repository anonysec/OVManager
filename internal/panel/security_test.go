package panel

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
)

func TestLegacySecurityLogParsing(t *testing.T) {
	line := "Oct 30 12:34:56 REJECT CN=alice limit=2 active_files=3 msg=maximum sessions"
	event := parseLogLine(line, "", time.UTC)
	for key, want := range map[string]any{
		"common_name": "alice", "limit": "2", "active": "3",
		"reason": "maximum sessions", "action": "max_logins", "severity": "policy",
	} {
		if event[key] != want {
			t.Errorf("%s = %v, want %v", key, event[key], want)
		}
	}
	if event["ts"] == float64(0) || event["time_local"] == nil {
		t.Errorf("timestamp was not parsed: %v", event)
	}
}

func TestOngoingUsersSkipsDeviceLimit(t *testing.T) {
	events := []map[string]any{
		{"user": "alice", "ongoing": true, "action": "max_logins"},
		{"user": "bob", "ongoing": true, "action": "takeover_failed"},
		{"user": "carol", "ongoing": false, "action": "disabled"},
	}
	got := ongoingUsers(events)
	if len(got) != 1 || got[0] != "bob" {
		t.Fatalf("ongoing users = %v, want [bob]", got)
	}
}

func TestPanelAuthEventsReadsFailedSignIns(t *testing.T) {
	t.Setenv(audit.PathEnv, filepath.Join(t.TempDir(), "audit.jsonl"))
	audit.Record(nil, "system", "Auth.LoginFailed", "warning", "Sign-in failed.",
		map[string]any{"target": "admin", "ip": "203.0.113.9", "reason": "invalid credentials"})
	audit.Record(nil, "system", "Auth.ClaimFailed", "warning", "Claim failed.",
		map[string]any{"target": "owner", "ip": "203.0.113.9", "reason": "invalid setup key"})
	audit.Record(nil, "admin", "Auth.Login", "info", "Signed in.",
		map[string]any{"target": "admin", "ip": "203.0.113.9"})

	count, rows, byIP := panelAuthEvents(8, time.UTC)
	if count != 2 || len(rows) != 2 {
		t.Fatalf("panel auth count=%d rows=%d, want 2/2", count, len(rows))
	}
	if len(byIP) != 1 || byIP[0]["ip"] != "203.0.113.9" || byIP[0]["count"] != 2 {
		t.Fatalf("by ip = %v", byIP)
	}
	for _, row := range rows {
		if row["action"] == "Auth.Login" {
			t.Fatal("successful sign-in leaked into panel auth failures")
		}
	}
}

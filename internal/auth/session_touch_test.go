package auth

import "testing"

func TestShortIdleTimeoutKeepsActiveSessionsAlive(t *testing.T) {
	s := NewService(nil, t.TempDir())
	s.IdleSeconds = 60
	raw, err := s.CreateSession("admin", "owner", "ua", "ip", 3600)
	if err != nil {
		t.Fatal(err)
	}
	th := tokenHash(raw)
	// Activity every 40s, each within the 60s idle timeout.
	for i := 0; i < 3; i++ {
		s.sessMu.Lock()
		e := s.sessions[th]
		e.lastSeen -= 40
		s.sessions[th] = e
		s.sessMu.Unlock()
		if _, ok := s.VerifySession(raw); !ok {
			t.Fatalf("request %d: active session was logged out", i)
		}
	}
}

func TestTouchDoesNotResurrectARevokedSession(t *testing.T) {
	s := NewService(nil, t.TempDir())
	raw, err := s.CreateSession("admin", "owner", "ua", "ip", 3600)
	if err != nil {
		t.Fatal(err)
	}
	th := tokenHash(raw)
	s.RevokeToken(raw)
	s.touch(th, nowSecs()) // a request that read the session before the revoke
	if _, ok := s.VerifySession(raw); ok {
		t.Fatal("revoked session came back")
	}
}

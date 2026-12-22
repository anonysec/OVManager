package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"log"
	"os"
	"strconv"
	"sync"
	"time"
)

// TokenBytes = 256 bits of entropy; only the SHA-256 digest is stored
// (auth/sessions).
const TokenBytes = 32

// touchThrottleSeconds throttles the sliding last_seen write.
const touchThrottleSeconds = 300

// Identity is the frontend-shaped identity dict returned by the backend layer.
type Identity struct {
	Username string
	Type     string
}

// Service holds the shared DB handle plus in-memory rate-limit state.
//
// The DB pointer sits behind dbmu: a restore swaps the live database in place
// (panel.activateDatabase), and an unguarded field would race every query
// against the swap. Read it through DB(); NewService/DBSwap are the only
// writers.
type sessionEntry struct {
	username  string
	role      string
	expiresAt float64
	lastSeen  float64
	userAgent string
	ip        string
}

type Service struct {
	dbmu sync.RWMutex
	db   *sql.DB

	DataDir string

	MaxSeconds  int
	IdleSeconds int

	mu       sync.Mutex
	attempts map[string][]float64 // login buckets
	failures map[string][]float64 // claim buckets
	idMu     sync.Mutex
	idCache  map[string]cachedIdentity

	sessMu   sync.RWMutex
	sessions map[string]sessionEntry // token_hash -> session
}

func NewService(db *sql.DB, dataDir string) *Service {
	s := &Service{
		db:          db,
		DataDir:     dataDir,
		MaxSeconds:  envInt("SessionTtlSeconds", 604800),
		IdleSeconds: envInt("SessionIdleSeconds", 1800),
		attempts:    map[string][]float64{},
		failures:    map[string][]float64{},
		idCache:     map[string]cachedIdentity{},
		sessions:    map[string]sessionEntry{},
	}
	go func() {
		t := time.NewTicker(time.Duration(cleanupInterval) * time.Second)
		defer t.Stop()
		for range t.C {
			s.pruneAttempts()
		}
	}()
	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for range t.C {
			s.PurgeExpired()
		}
	}()
	return s
}

// DB returns the live database handle (swap-safe).
func (s *Service) DB() *sql.DB {
	s.dbmu.RLock()
	defer s.dbmu.RUnlock()
	return s.db
}

// DBSwap atomically replaces the live database handle and returns the
// previous one (activateDatabase closes it after the swap settles).
func (s *Service) DBSwap(fresh *sql.DB) *sql.DB {
	s.dbmu.Lock()
	defer s.dbmu.Unlock()
	old := s.db
	s.db = fresh
	return old
}
func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func nowSecs() float64 { return float64(time.Now().UnixNano()) / 1e9 }

// tokenHash is the stored digest of a raw token.
func tokenHash(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// CreateSession issues a session and returns the RAW token. ttl of 0 uses the
// service default.
func (s *Service) CreateSession(username, role, userAgent, ip string, ttl int) (string, error) {
	if ttl == 0 {
		ttl = s.MaxSeconds
	}
	raw, err := newToken()
	if err != nil {
		return "", err
	}
	now := nowSecs()
	if len(userAgent) > 256 {
		userAgent = userAgent[:256]
	}
	if len(ip) > 64 {
		ip = ip[:64]
	}
	s.sessMu.Lock()
	s.sessions[tokenHash(raw)] = sessionEntry{
		username:  username,
		role:      role,
		expiresAt: now + float64(ttl),
		lastSeen:  now,
		userAgent: userAgent,
		ip:        ip,
	}
	s.sessMu.Unlock()
	return raw, nil
}

// newToken mirrors secrets.token_urlsafe(32): 32 random bytes, unpadded
// URL-safe base64 (43 chars).
func newToken() (string, error) {
	buf := make([]byte, TokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// VerifySession resolves a raw token to its identity, or false when
// invalid/expired. Sessions are in-process; RequireUser accepts any account
// still present in the session map.
func (s *Service) VerifySession(raw string) (Identity, bool) {
	var zero Identity
	if raw == "" {
		return zero, false
	}
	th := tokenHash(raw)
	ident, cached := s.cacheGet(th)
	s.sessMu.RLock()
	entry, ok := s.sessions[th]
	s.sessMu.RUnlock()
	if !ok {
		if cached {
			s.cacheDelete(th)
		}
		return zero, false
	}
	now := nowSecs()
	if now >= entry.expiresAt || now-entry.lastSeen > float64(s.IdleSeconds) {
		s.sessMu.Lock()
		delete(s.sessions, th)
		s.sessMu.Unlock()
		s.cacheDelete(th)
		return zero, false
	}
	if now-entry.lastSeen >= s.touchInterval() {
		s.touch(th, now)
	}
	if cached {
		return ident, true
	}
	ident = Identity{Username: entry.username, Type: entry.role}
	// Put the cache entry while the session is still known to exist: a
	// revoke that lands between the read and the put must not be undone by
	// a stale cache entry.
	s.sessMu.RLock()
	if _, still := s.sessions[th]; still {
		s.cachePut(th, ident)
	}
	s.sessMu.RUnlock()
	return ident, true
}

// touchInterval throttles lastSeen writes. It stays well below the idle
// timeout: a longer interval would log out users who are still active.
func (s *Service) touchInterval() float64 {
	return min(float64(touchThrottleSeconds), float64(s.IdleSeconds)/2)
}

// touch refreshes lastSeen on a session that still exists. It re-reads under
// the write lock so a concurrent revoke is never undone.
func (s *Service) touch(th string, now float64) {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	if e, ok := s.sessions[th]; ok {
		e.lastSeen = now
		s.sessions[th] = e
	}
}

const identityCacheTTLSeconds = 30
const identityCacheMaxEntries = 1024

type cachedIdentity struct {
	ident  Identity
	expiry float64
}

type ctxKey int

const identityCtxKey ctxKey = 0

func (s *Service) cacheGet(th string) (Identity, bool) {
	s.idMu.Lock()
	defer s.idMu.Unlock()
	e, ok := s.idCache[th]
	if !ok || nowSecs() >= e.expiry {
		if ok {
			delete(s.idCache, th)
		}
		return Identity{}, false
	}
	return e.ident, true
}

func (s *Service) cachePut(th string, ident Identity) {
	s.idMu.Lock()
	defer s.idMu.Unlock()
	if len(s.idCache) >= identityCacheMaxEntries {
		for k := range s.idCache {
			delete(s.idCache, k)
			break
		}
	}
	s.idCache[th] = cachedIdentity{ident: ident, expiry: nowSecs() + identityCacheTTLSeconds}
}

func (s *Service) cacheDelete(th string) {
	s.idMu.Lock()
	defer s.idMu.Unlock()
	delete(s.idCache, th)
}

func (s *Service) cacheDeleteUser(username string) {
	s.idMu.Lock()
	defer s.idMu.Unlock()
	for th, e := range s.idCache {
		if e.ident.Username == username {
			delete(s.idCache, th)
		}
	}
}

func (s *Service) RevokeToken(raw string) bool {
	if raw == "" {
		return false
	}
	th := tokenHash(raw)
	s.sessMu.Lock()
	_, ok := s.sessions[th]
	delete(s.sessions, th)
	s.cacheDelete(th)
	s.sessMu.Unlock()
	return ok
}

func (s *Service) RevokeUserSessions(username string) int {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	n := 0
	for th, e := range s.sessions {
		if e.username == username {
			delete(s.sessions, th)
			n++
		}
	}
	s.cacheDeleteUser(username)
	return n
}

// PurgeExpired deletes dead sessions (absolute cap OR idle timeout) and
// prunes the in-memory login buckets. Returns the total number of rows
// removed; the login_attempts table is left alone (see handler.go) and can
// be dropped in a later migration.
func (s *Service) PurgeExpired() int {
	total := 0
	now := nowSecs()
	s.sessMu.Lock()
	for th, e := range s.sessions {
		if now >= e.expiresAt || now-e.lastSeen > float64(s.IdleSeconds) {
			delete(s.sessions, th)
			total++
		}
	}
	s.sessMu.Unlock()
	s.pruneAttempts()
	return total
}

// Authenticate checks the panel's single administrator credential.
func (s *Service) Authenticate(username, password string) (Identity, bool) {
	var hash string
	var primary int64
	err := s.DB().QueryRow(`SELECT password, is_owner FROM Admin WHERE username = ?`, username).Scan(&hash, &primary)
	if err != nil || hash == "" || primary == 0 {
		_, _ = dummyVerify(password)
		return Identity{}, false
	}
	if !VerifyPassword(password, hash) {
		return Identity{}, false
	}
	if NeedsRehash(hash) {
		if fresh, err := HashPassword(password); err == nil {
			if _, err := s.DB().Exec(`UPDATE Admin SET password = ? WHERE username = ?`, fresh, username); err != nil {
				log.Printf("auth: upgrade password hash: %v", err)
			}
		}
	}
	return Identity{Username: username, Type: "admin"}, true
}

// bcryptWaste spends the same bcrypt time a real credential would so a
// missing/foreign row is not distinguishable by timing (auth _waste_verify).
func dummyVerify(password string) (bool, error) {
	return VerifyPassword(password, dummyBcryptHash), nil
}

// dummyBcryptHash is a valid $2b$12$ hash of an unknown random string; timing
// noise only, never a credential.
const dummyBcryptHash = "$2b$12$8SlU4k4IX4m.tP5fJQuWdenXCdwIlWYz8gF4lpOuVorq83CxScpTm"

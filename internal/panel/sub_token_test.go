// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package panel

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/anonysec/OVManager/internal/auth"
	"github.com/anonysec/OVManager/internal/db"
)

// The subscription URL must carry the separate sub_token, never the VPN
// identity (uuid). A request with the uuid must not resolve.
func TestSubscriptionUsesTokenNotUUID(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("DataDir", dataDir)
	dbPath := filepath.Join(dataDir, "app.db")
	t.Setenv("DbPath", dbPath)
	conn, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	const userUUID = "11111111-1111-4111-8111-111111111111"
	const token = "sub-token-0123456789abcdef"
	if _, err := conn.Exec(
		`INSERT INTO User (uuid, sub_token, name, expiry_date, is_active, max_logins, total, used)
		 VALUES (?, ?, 'alice', '2030-01-01', 1, 1, NULL, 0)`,
		userUUID, token,
	); err != nil {
		t.Fatal(err)
	}
	h := NewHandler(auth.NewService(conn, dataDir))

	get := func(path string) int {
		rec := httptest.NewRecorder()
		h.SubHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec.Code
	}
	if code := get("/sub/" + token); code != http.StatusOK {
		t.Fatalf("token sub page = %d, want 200", code)
	}
	if code := get("/sub/" + userUUID); code != http.StatusNotFound {
		t.Fatalf("uuid sub page = %d, want 404", code)
	}
}

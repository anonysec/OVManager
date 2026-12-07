// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package tests

import (
	"fmt"
	"net/http"
	"testing"
)

// One role, many accounts: any administrator can create/list/delete accounts,
// no account can delete itself, and a deleted account loses its session.
func TestAdminsCRUD(t *testing.T) {
	conn, dir := newTestDB(t)
	seedOwner(t, conn, "admin", bcryptHash)
	srv := newServer(t, conn, dir)
	token := loginToken(t, srv.URL, "admin", knownPassword)

	res, _ := doJSON(t, http.MethodPost, srv.URL+"/api/admins", token, map[string]any{
		"username": "ops", "password": "ops-password",
	})
	if res.StatusCode != http.StatusOK {
		t.Fatalf("create status = %d, want 200", res.StatusCode)
	}

	res, _ = doJSON(t, http.MethodPost, srv.URL+"/api/admins", token, map[string]any{
		"username": "ops", "password": "another-password",
	})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("duplicate create status = %d, want 409", res.StatusCode)
	}

	res, _ = doJSON(t, http.MethodPost, srv.URL+"/api/admins", token, map[string]any{
		"username": "short", "password": "short",
	})
	if res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("short password status = %d, want 422", res.StatusCode)
	}

	res, body := doJSON(t, http.MethodGet, srv.URL+"/api/admins", token, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d, want 200", res.StatusCode)
	}
	list, _ := body["data"].([]any)
	if len(list) != 2 {
		t.Fatalf("administrators = %v, want 2", body["data"])
	}
	var opsID float64
	for _, raw := range list {
		row, _ := raw.(map[string]any)
		if row["username"] == "ops" {
			opsID, _ = row["id"].(float64)
		}
	}
	if opsID == 0 {
		t.Fatalf("created administrator missing from %v", list)
	}

	opsToken := loginToken(t, srv.URL, "ops", "ops-password")
	res, _ = doJSON(t, http.MethodGet, srv.URL+"/api/admins", opsToken, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("second admin list status = %d, want 200", res.StatusCode)
	}

	res, _ = doJSON(t, http.MethodDelete, fmt.Sprintf("%s/api/admins/%d", srv.URL, int64(opsID)), opsToken, nil)
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("self delete status = %d, want 409", res.StatusCode)
	}

	res, _ = doJSON(t, http.MethodDelete, fmt.Sprintf("%s/api/admins/%d", srv.URL, int64(opsID)), token, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("delete status = %d, want 200", res.StatusCode)
	}

	res, _ = doJSON(t, http.MethodGet, srv.URL+"/api/admins", opsToken, nil)
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("deleted admin session status = %d, want 401", res.StatusCode)
	}
}

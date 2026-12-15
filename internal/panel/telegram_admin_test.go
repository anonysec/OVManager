// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package panel

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/anonysec/OVManager/internal/db"
)

func TestParseTelegramAdminIDs(t *testing.T) {
	got, err := parseTelegramAdminIDs("123, 456;789\n123")
	if err != nil {
		t.Fatal(err)
	}
	if want := []int64{123, 456, 789}; !reflect.DeepEqual(got, want) {
		t.Fatalf("ids = %v, want %v", got, want)
	}
	for _, bad := range []string{"abc", "0", "-5", "1,2,abc"} {
		if _, err := parseTelegramAdminIDs(bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}

func TestReplaceTelegramAdminIDs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	conn, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	if err := replaceTelegramAdminIDs(conn, []int64{123, 456}); err != nil {
		t.Fatal(err)
	}
	if got := telegramAdminIDsCSV(conn); got != "123,456" {
		t.Fatalf("csv = %q", got)
	}
	if err := replaceTelegramAdminIDs(conn, []int64{789}); err != nil {
		t.Fatal(err)
	}
	if got := telegramAdminIDsCSV(conn); got != "789" {
		t.Fatalf("csv after replace = %q", got)
	}
}

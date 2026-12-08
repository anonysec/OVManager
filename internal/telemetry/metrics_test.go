// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"path/filepath"
	"testing"

	"github.com/anonysec/OVManager/internal/db"
)

// TrafficStat.ts is the primary key. The insert used to sit inside the node
// loop with one shared timestamp, so a fleet kept only the first row; with no
// reachable node it wrote nothing at all.
func TestCollectMetricsWritesOneTrafficRow(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}

	CollectMetrics(conn)

	var rows int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM TrafficStat`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("TrafficStat rows = %d, want 1", rows)
	}
}

func TestHistoryAllIncludesRowsOlderThanThirtyDays(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	now := nowSecs()
	old := now - 40*24*3600
	if _, err := conn.Exec(`INSERT INTO TrafficStat (ts,total_used,active_connections) VALUES (?,?,?)`, old, 100, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(`INSERT INTO TrafficStat (ts,total_used,active_connections) VALUES (?,?,?)`, now-3600, 200, 2); err != nil {
		t.Fatal(err)
	}

	all := history(conn, 0)["traffic"].([]map[string]any)
	if len(all) != 2 {
		t.Fatalf("all traffic rows = %d, want 2", len(all))
	}
	day := history(conn, 24)["traffic"].([]map[string]any)
	if len(day) != 1 {
		t.Fatalf("24h traffic rows = %d, want 1", len(day))
	}
}

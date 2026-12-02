// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package tlsmon

import (
	"strconv"
	"testing"
	"time"
)

func TestRecordCountsBySource(t *testing.T) {
	mu.Lock()
	records = map[string]*record{}
	mu.Unlock()

	now := time.Unix(1_800_000_000, 0)
	recordAt("91.133.136.85", now)
	recordAt("91.133.136.85", now)
	recordAt("[2001:db8::1]", now)

	stats := snapshotAt(now)
	if stats.Total != 3 {
		t.Fatalf("total = %d, want 3", stats.Total)
	}
	if stats.Sources[0].IP != "91.133.136.85" || stats.Sources[0].Count != 2 {
		t.Fatalf("top source = %+v", stats.Sources[0])
	}
}

func TestWindowDropsStaleSources(t *testing.T) {
	mu.Lock()
	records = map[string]*record{}
	mu.Unlock()

	now := time.Unix(1_800_000_000, 0)
	recordAt("203.0.113.9", now.Add(-Window-time.Second))

	if stats := snapshotAt(now); stats.Total != 0 || len(stats.Sources) != 0 {
		t.Fatalf("stale source survived: %+v", stats)
	}
}

func TestRecordParsesHandshakeLinesOnly(t *testing.T) {
	mu.Lock()
	records = map[string]*record{}
	mu.Unlock()

	now := time.Now()
	recordAt("91.133.136.85", now)
	Record("2026/12/02 20:00:03 traffic: polled 1 node(s), failed 0")
	Record("2026/12/02 20:00:04 tls: failed to verify certificate")

	stats := Snapshot()
	if stats.Total != 1 || len(stats.Sources) != 1 || stats.Sources[0].IP != "91.133.136.85" {
		t.Fatalf("snapshot = %+v", stats)
	}
}

func TestMemoryIsBounded(t *testing.T) {
	mu.Lock()
	records = map[string]*record{}
	mu.Unlock()

	now := time.Unix(1_800_000_000, 0)
	for i := 0; i < maxSources+50; i++ {
		recordAt(strconv.Itoa(i)+".example", now.Add(time.Duration(i)*time.Millisecond))
	}
	mu.Lock()
	size := len(records)
	mu.Unlock()
	if size > maxSources {
		t.Fatalf("records grew to %d, cap %d", size, maxSources)
	}
}

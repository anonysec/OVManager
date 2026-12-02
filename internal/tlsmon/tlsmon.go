// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// Package tlsmon counts TLS handshake failures by source over a short window.
// It is fed by the HTTP server's error log and read by the dashboard so a
// probe burst becomes an alert instead of a wall of red log lines.
package tlsmon

import (
	"io"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// Window is the rolling period a burst is measured over.
	Window = 5 * time.Minute
	// maxSources bounds memory; a scan cannot grow the map without limit.
	maxSources = 256
	// maxReported caps the snapshot payload.
	maxReported = 10
)

// Source is one client address that failed the TLS handshake.
type Source struct {
	IP       string `json:"ip"`
	Count    int    `json:"count"`
	LastSeen int64  `json:"last_seen"`
}

// Stats is the dashboard-facing snapshot.
type Stats struct {
	WindowSeconds int      `json:"window_seconds"`
	Total         int      `json:"total"`
	Sources       []Source `json:"sources"`
}

type record struct {
	count int
	last  time.Time
}

var (
	mu      sync.Mutex
	records = map[string]*record{}
	ipRe    = regexp.MustCompile(`(?i)\bfrom\s+(\[[0-9a-fA-F:]+\]|[0-9a-fA-F:.]+):\d+`)
)

// Record counts one log line when it is a TLS handshake failure with a source.
func Record(line string) {
	if !strings.Contains(strings.ToLower(line), "tls handshake error") {
		return
	}
	m := ipRe.FindStringSubmatch(line)
	if len(m) < 2 {
		return
	}
	recordAt(m[1], time.Now())
}

func recordAt(ip string, now time.Time) {
	mu.Lock()
	defer mu.Unlock()

	if _, ok := records[ip]; !ok && len(records) >= maxSources {
		var oldestIP string
		var oldest time.Time
		for key, rec := range records {
			if oldestIP == "" || rec.last.Before(oldest) {
				oldestIP, oldest = key, rec.last
			}
		}
		delete(records, oldestIP)
	}
	rec, ok := records[ip]
	if !ok {
		rec = &record{}
		records[ip] = rec
	}
	rec.count++
	rec.last = now
}

// Snapshot returns the failures inside the window, busiest source first.
func Snapshot() Stats {
	return snapshotAt(time.Now())
}

func snapshotAt(now time.Time) Stats {
	mu.Lock()
	defer mu.Unlock()

	stats := Stats{WindowSeconds: int(Window.Seconds()), Sources: []Source{}}
	for ip, rec := range records {
		if now.Sub(rec.last) > Window {
			delete(records, ip)
			continue
		}
		stats.Total += rec.count
		stats.Sources = append(stats.Sources, Source{IP: ip, Count: rec.count, LastSeen: rec.last.Unix()})
	}
	sort.Slice(stats.Sources, func(i, j int) bool {
		if stats.Sources[i].Count != stats.Sources[j].Count {
			return stats.Sources[i].Count > stats.Sources[j].Count
		}
		return stats.Sources[i].LastSeen > stats.Sources[j].LastSeen
	})
	if len(stats.Sources) > maxReported {
		stats.Sources = stats.Sources[:maxReported]
	}
	return stats
}

// LogWriter tees the server error log into the counter.
var LogWriter io.Writer = sink{}

type sink struct{}

func (sink) Write(p []byte) (int, error) {
	Record(string(p))
	return len(p), nil
}

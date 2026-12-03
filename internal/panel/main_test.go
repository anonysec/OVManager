// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package panel

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/anonysec/OVManager/internal/audit"
)

// audit.Path caches its default once per process. Without a package-wide
// override, the first test that records an event can bind the live
// DataDir/audit.jsonl, and later t.Setenv calls cannot move it. Running the
// suite on an installed host then appends test events to the real trail.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "ovmanager-panel-test-")
	if err != nil {
		os.Exit(1)
	}
	os.Setenv("DataDir", dir)
	os.Setenv(audit.PathEnv, filepath.Join(dir, "audit.jsonl"))
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func TestAuditTrailStaysOutOfTheLiveDataDir(t *testing.T) {
	path := audit.Path()
	if strings.HasPrefix(path, "/var/lib/ovmanager") || strings.HasPrefix(path, "/var/log") {
		t.Fatalf("test audit trail points at a host path: %s", path)
	}
}

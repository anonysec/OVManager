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

// audit.Path caches its default once per process, so tests must bind a temp
// DataDir before the first event or they append to the live trail.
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

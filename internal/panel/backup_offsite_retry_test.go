package panel

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/anonysec/OVManager/internal/auth"
	"github.com/anonysec/OVManager/internal/db"
)

// TestBackupTickOffsiteFailureDoesNotStampDay: local success is not offsite
// success; a failed offsite copy must not record the day, so the next tick
// retries.
func TestBackupTickOffsiteFailureDoesNotStampDay(t *testing.T) {
	h, _ := newBackupTestHandler(t)
	setBackupSettings(t, h, 1, "00:00", "UTC")
	if _, err := h.Svc.DB().Exec(`INSERT INTO Setting (id, auto_backup_enabled, auto_backup_time, timezone, offsite_backup_target) VALUES (1, 1, '00:00', 'UTC', 'not-a-valid-target') ON CONFLICT(id) DO UPDATE SET offsite_backup_target = 'not-a-valid-target'`); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 6, 12, 0, 0, 0, time.UTC)
	h.backupTickAt(now)
	if got := lastSuccessDay(t, h); got != "" {
		t.Fatalf("offsite failure recorded day %q", got)
	}
}

// A broken remote must not rotate the backup history away: retries reuse the
// day's snapshot and back off.
func TestBackupTickOffsiteRetryReusesSnapshot(t *testing.T) {
	// A migrated database: the minimal schema of newBackupTestHandler fails
	// snapshot verification and would never reach the offsite copy.
	dir := t.TempDir()
	t.Setenv("DataDir", dir)
	t.Setenv("DbPath", filepath.Join(dir, "app.db"))
	conn, err := db.Open(filepath.Join(dir, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	h := NewHandler(auth.NewService(conn, dir))
	if _, err := conn.Exec(`UPDATE Setting SET auto_backup_enabled = 1, auto_backup_time = '00:00', offsite_backup_target = 'not-a-valid-target', auto_backup_keep = 3`); err != nil {
		t.Fatal(err)
	}
	count := func() int {
		m, err := filepath.Glob(filepath.Join(backupDir(), "ovmanager-auto-*.db"))
		if err != nil {
			t.Fatal(err)
		}
		return len(m)
	}
	start := time.Date(2026, 11, 6, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 180; i++ {
		h.backupTickAt(start.Add(time.Duration(i) * time.Minute))
	}
	if got := count(); got != 1 {
		t.Fatalf("auto backups after 3h of failures = %d, want 1", got)
	}
	// Attempts at 0, 5, 15, 35, 75 and 135 minutes.
	if got := h.pendingBackup.failures; got != 6 {
		t.Fatalf("delivery attempts = %d, want 6", got)
	}
	if _, err := h.Svc.DB().Exec(`UPDATE Setting SET offsite_backup_target = ''`); err != nil {
		t.Fatal(err)
	}
	h.backupTickAt(start.Add(181 * time.Minute))
	if got := count(); got != 1 {
		t.Fatalf("auto backups after recovery = %d, want 1", got)
	}
}

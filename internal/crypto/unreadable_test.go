package crypto

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestUnreadableSecrets(t *testing.T) {
	t.Setenv("SecretKey", "")
	origin, other := t.TempDir(), t.TempDir()
	enc, err := EncryptSecret("node-key", origin)
	if err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(t.TempDir(), "backup.db")
	conn, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Exec(`CREATE TABLE Setting (bot_token TEXT); CREATE TABLE Node (key TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(`INSERT INTO Node VALUES (?)`, enc); err != nil {
		t.Fatal(err)
	}
	check := func(dir string, want int) {
		t.Helper()
		got, err := UnreadableSecrets(dbPath, dir)
		if err != nil || got != want {
			t.Fatalf("UnreadableSecrets = %d, %v; want %d", got, err, want)
		}
	}
	check(origin, 0)
	check(other, 1) // no key on this host
	if _, err := os.Stat(filepath.Join(other, keyFile)); !os.IsNotExist(err) {
		t.Fatal("the check created a key")
	}
	if _, err := GetOrCreateSecretKey(other); err != nil {
		t.Fatal(err)
	}
	check(other, 1) // a different key
}

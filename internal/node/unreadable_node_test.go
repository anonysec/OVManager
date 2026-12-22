package node

import "testing"

// A node whose key cannot be decrypted is skipped, not allowed to hide the
// nodes after it, and keeps its pending revocations.
func TestUnreadableNodeDoesNotHideOthersOrDropRevocations(t *testing.T) {
	t.Setenv("SecretKey", "0000000000000000000000000000000000000000000000000000000000000001")
	conn := newRevocationDB(t)
	if _, err := conn.Exec(`INSERT INTO Node (id, name, address, port, key, status) VALUES
		(1, 'broken', 'a', 1, 'enc:v2:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 1),
		(2, 'healthy', 'b', 2, 'plain', 1)`); err != nil {
		t.Fatal(err)
	}
	nodes := getActiveNodes(conn)
	if len(nodes) != 1 || nodes[0].ID != 2 {
		t.Fatalf("active nodes = %v, want only node 2", nodes)
	}

	revocationTried = map[revocationKey]uint64{}
	seedJob(t, conn, 1, 7)
	res := ProcessPendingRevocations(conn, 20)
	if res.Acknowledged != 0 || res.Failed != 1 {
		t.Fatalf("result = %+v, want one failure", res)
	}
	if jobCount(t, conn, 1, 7) != 1 {
		t.Fatal("revocation for an unreadable node was dropped")
	}
}

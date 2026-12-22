// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package node

import (
	"cmp"
	"database/sql"
	"log"
	"slices"
	"strconv"
	"sync"
)

// RevocationResult summarizes one ProcessPendingRevocations pass.
type RevocationResult struct {
	Attempted    int
	Acknowledged int
	Failed       int

	FailedNodes []string
	Failures    []string
}

var revocationPassMu sync.Mutex

type revocationKey struct{ nodeID, userID int64 }

// revocationTried records when each job was last attempted in this process.
// Guarded by revocationPassMu.
var (
	revocationTried = map[revocationKey]uint64{}
	revocationSeq   uint64
)

type revocationJob struct {
	revocationKey
	tried uint64
	rank  int // position within the node's own queue
}

func ProcessPendingRevocations(db *sql.DB, limit int) RevocationResult {
	res := RevocationResult{
		FailedNodes: []string{},
		Failures:    []string{},
	}
	if db == nil {
		return res
	}
	if !revocationPassMu.TryLock() {
		return res
	}
	defer revocationPassMu.Unlock()

	if limit <= 0 {
		limit = 20
	}

	var hasTable int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='PendingUserRevocation'`).Scan(&hasTable); err != nil || hasTable == 0 {
		return res
	}
	// If the table does not exist yet, there is nothing to retry.
	jobs, err := pendingRevocations(db, limit)
	if err != nil {
		log.Printf("revocations: query failed: %v", err)
		return res
	}

	res.Attempted = len(jobs)
	pid := PanelIDFor(db)
	for _, j := range jobs {
		revocationSeq++
		revocationTried[j.revocationKey] = revocationSeq
		n := GetNodeByID(db, j.nodeID)
		if n == nil {
			// Only a deleted node makes a job stale. A node that exists but
			// cannot be read (e.g. wrong secret.key) keeps its revocation.
			var exists int
			if err := db.QueryRow(`SELECT COUNT(*) FROM Node WHERE id = ?`, j.nodeID).Scan(&exists); err != nil || exists > 0 {
				res.Failed++
				res.Failures = append(res.Failures, "node "+strconv.FormatInt(j.nodeID, 10)+":"+strconv.FormatInt(j.userID, 10))
				if _, err := db.Exec(`UPDATE PendingUserRevocation SET last_error = ? WHERE node_id = ? AND user_id = ?`, "node record could not be read", j.nodeID, j.userID); err != nil {
					log.Printf("revocations: record failure: %v", err)
				}
				continue
			}
			if _, err := db.Exec(`DELETE FROM PendingUserRevocation WHERE node_id = ? AND user_id = ?`, j.nodeID, j.userID); err != nil {
				log.Printf("revocations: drop stale marker: %v", err)
			}
			res.Acknowledged++
			continue
		}
		c := NodeClient(n, pid)
		ok := c.DeleteUser(strconv.FormatInt(j.userID, 10))
		if ok {
			if _, err := db.Exec(`DELETE FROM PendingUserRevocation WHERE node_id = ? AND user_id = ?`, j.nodeID, j.userID); err != nil {
				log.Printf("revocations: drop acknowledged marker: %v", err)
			}
			res.Acknowledged++
			continue
		}
		msg := "node did not acknowledge deletion"
		if cm := c.ConflictMsg(); cm != "" {
			msg = cm
		}
		if _, err := db.Exec(`UPDATE PendingUserRevocation SET last_error = ? WHERE node_id = ? AND user_id = ?`, msg, j.nodeID, j.userID); err != nil {
			log.Printf("revocations: record failure: %v", err)
		}
		res.Failed++
		res.FailedNodes = append(res.FailedNodes, n.Name)
		res.Failures = append(res.Failures, n.Name+":"+strconv.FormatInt(j.userID, 10))
	}

	return res
}

// pendingRevocations picks the next jobs: least recently attempted first, and
// round-robin across nodes among equals. Failed jobs stay in the table, so
// taking simply the oldest rows would let one dead node starve all others.
func pendingRevocations(db *sql.DB, limit int) ([]revocationJob, error) {
	rows, err := db.Query(`SELECT node_id, user_id FROM PendingUserRevocation ORDER BY created_at, node_id, user_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var jobs []revocationJob
	ranks := map[int64]int{}
	for rows.Next() {
		var j revocationJob
		if err := rows.Scan(&j.nodeID, &j.userID); err != nil {
			return nil, err
		}
		j.tried = revocationTried[j.revocationKey]
		if j.tried == 0 {
			j.rank = ranks[j.nodeID]
			ranks[j.nodeID]++
		}
		jobs = append(jobs, j)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortStableFunc(jobs, func(a, b revocationJob) int {
		return cmp.Or(cmp.Compare(a.tried, b.tried), cmp.Compare(a.rank, b.rank))
	})
	return jobs[:min(limit, len(jobs))], nil
}

# Review fixes: report for the reviewing agent

Branch `arena/df482f51-ovmanager`, base `8caa38b` (`main`, v2.1.2). One commit per review item.

## How to review

1. `git fetch origin && git log --reverse 8caa38b..origin/arena/df482f51-ovmanager`
2. For each commit below: `git show <hash>`, check it against **Problem** and **Change**, run **Verify** at that commit, and read **Watch** before accepting.
3. After accepting 5 and 15, apply their patches with `git am` and delete `workflow-patches/`; that needs a token with the `workflow` scope. To take only some, cherry-pick in this order and re-test; several touch the same files.
4. Do not accept on this report alone. Re-run the tests with the real dependencies (see below).

Suggested accept rule: the diff does only what is described, `go test ./...` passes at that commit, and you agree with anything marked **Decision**.

## What was and was not tested

- The sandbox could not download `modernc.org/sqlite` and some other modules. Go tests ran with a **temporary stand-in SQLite driver** (`mattn/go-sqlite3`, adjusted to behave like the real one) and mirrored modules. `go.mod` and `go.sum` are unchanged.
- Each of the 15 commits: `go test ./...`, `go vet`, `go build` and installer tests passed, **except** `TestURLPathCacheNoticesExternalDBChange`, which failed the same way before any change. It should pass with the real driver; confirm that.
- Final code: `gofmt`, `staticcheck`, `deadcode`, contract and version checks were clean. Frontend `npm run verify` passed.
- `go test -race` on the final code found no data races.
- Commits 5 and 15 only add patch files, because the pushing token may not edit `.github/workflows`. Commit hashes and tests are otherwise as listed: the code is identical to what was tested.
- **Not run:** `gosec`, `govulncheck`, Playwright, interoperability tests, the installer on a real host, the GitHub workflows.

## Commits

### 1. `a3c8021` fix(backup): reuse today's snapshot and back off when delivery fails

- **Priority:** High
- **Problem:** A failing offsite/Telegram upload retried every minute; each retry made a new backup and pruned to `auto_backup_keep`, evicting all older ones. A snapshot read error also counted as success.
- **Change:** Reuse today's snapshot; back off 5, 10, 20, 40, then 60 min; changing the target retries at once. Node archives are taken only with a new snapshot.
- **Files:** `internal/panel/backup_offsite_retry_test.go`, `internal/panel/backup_worker.go`, `internal/panel/panel.go`
- **Verify:** `go test ./internal/panel -run BackupTick`
- **Watch:** Retry state is in memory, so a restart makes one new snapshot. The older test `TestBackupTickOffsiteFailureDoesNotStampDay` never reaches the offsite copy (its minimal DB fails verification); it is left unchanged, and the new test uses a migrated DB.

### 2. `880aae3` fix(node): stop one dead node from starving user revocations

- **Priority:** High
- **Problem:** The 20 oldest revocation jobs were taken each pass and failures stayed first, so one dead node blocked all newer revocations.
- **Change:** Least recently attempted first, round-robin across nodes.
- **Files:** `internal/node/revocations.go`, `internal/node/revocations_test.go`
- **Verify:** `go test ./internal/node -run Revocation`
- **Watch:** Attempt order is in memory and resets on restart. Calls are still sequential, so slow nodes still make a pass slow.

### 3. `452c3c2` fix(node): skip unreadable nodes instead of truncating the node list

- **Priority:** High
- **Problem:** One undecryptable node key ended the node scan early. The revocation worker also treated such a node as deleted and dropped its job.
- **Change:** Skip and log only the bad row; keep its revocation and record a failure.
- **Files:** `internal/node/management.go`, `internal/node/revocations.go`, `internal/node/unreadable_node_test.go`
- **Verify:** `go test ./internal/node -run Unreadable`
- **Watch:** The bad node is still absent from node lists; only the log says why.

### 4. `2bc8438` fix(restore): warn when a backup's secrets cannot be read here

- **Priority:** High
- **Problem:** Backups exclude `secret.key`; restoring elsewhere silently left node keys and the bot token unreadable.
- **Change:** Restore counts unreadable values and adds a warning to its result, event and log. Backup wiki page says to save the key.
- **Files:** `.github/docs/wiki/backup.html`, `internal/crypto/secret.go`, `internal/crypto/unreadable_test.go`, `internal/panel/maintenance.go`, `internal/panel/restore_test.go`
- **Verify:** `go test ./internal/crypto ./internal/panel -run 'Unreadable|WarnsAbout'`
- **Watch:** **Decision for the owner:** it warns and continues, so users can be recovered if the key is lost. Change to refusing if you prefer. I did not check how the web UI displays the message.

### 5. `b2481e3` ci: run the test/ suite on pull requests (patch)

- **Priority:** High
- **Problem:** CI never ran `test/` on pull requests.
- **Change:** Added `./test/...` to the CI test step. **Delivered as a patch:** `git am workflow-patches/05-ci-run-test-dir.patch`.
- **Files:** `workflow-patches/05-ci-run-test-dir.patch`
- **Verify:** Open a PR and check the Go job's Test step.
- **Watch:** `test/` took about 4.5 min under `-race` here, so expect a slower job.

### 6. `b94a78c` fix(auth): don't revive revoked sessions or expire active ones

- **Priority:** Medium
- **Problem:** Refreshing `lastSeen` could re-add a just-revoked session. With `SessionIdleSeconds` under 300, active users were logged out.
- **Change:** Re-read under the write lock; write interval is min(300 s, half the idle timeout).
- **Files:** `internal/auth/session.go`, `internal/auth/session_touch_test.go`
- **Verify:** `go test ./internal/auth -run 'IdleTimeout|Resurrect'`
- **Watch:** None known.

### 7. `1b230a1` fix(install): keep a copy when purging, then install fresh

- **Priority:** Medium
- **Problem:** Answering yes to purge ran `rm -rf` on the data, then an update that expects that data.
- **Change:** Stop the service, move data and `.env` to `*.purged-<time>`, run a fresh install.
- **Files:** `install.sh`, `test/installer/test_install.py`
- **Verify:** `python3 -m unittest discover -s test/installer`
- **Watch:** Old data (including secrets) stays on disk until deleted by hand. `-y` / no-TTY reruns still upgrade without asking; that is intentional and unchanged. Not run on a real host.

### 8. `96ce15b` fix(install): stop offering PostgreSQL and MySQL

- **Priority:** Medium
- **Problem:** The installer offered PostgreSQL and MySQL; the panel only uses SQLite.
- **Change:** Removed the wizard question; other engines via `--database` or `OVM_DB_TYPE` now fail.
- **Files:** `install.sh`, `test/installer/test_install.py`
- **Verify:** `python3 -m unittest discover -s test/installer`
- **Watch:** Scripts that passed `--database postgres` now stop with an error. `OVM_DATABASE_URL` is no longer read.

### 9. `6b003b3` fix(install): use the .env keys the panel reads; ship uninstall

- **Priority:** Medium
- **Problem:** Summary read `URLPATH` instead of `BasePath`; `--build` wrote keys the panel ignores; `ovmanager.sh uninstall` had no `install.sh` to call.
- **Change:** Use `Port`, `BasePath`, `Host`, `DataDir`, `OwnerUsername`; copy `install.sh` next to `ovmanager.sh`.
- **Files:** `install.sh`, `test/installer/test_install.py`
- **Verify:** `python3 -m unittest discover -s test/installer`
- **Watch:** **Not changed:** web-UI update still asks you to run a host command. The service is deliberately unprivileged and says so; my review overstated this as a bug. Existing `--build` installs keep their old `.env`.

### 10. `22165ad` fix(accounting): honour the usage-reset marker after the first pass

- **Priority:** Medium
- **Problem:** The reset marker was ignored once `UserNodeUsage` had rows, so traffic from before a reset could still be billed.
- **Change:** The marker overrides table rows, which are replaced. Also removes an unused transaction path and a comment promising retries.
- **Files:** `internal/node/traffic.go`, `internal/node/traffic_test.go`
- **Verify:** `go test ./internal/node -run 'Reseed|Traffic'`
- **Watch:** Intended billing change: nothing from before a reset is charged.

### 11. `ee73657` fix(users): audit, bound and serialize user extension

- **Priority:** Medium
- **Problem:** Extend had no audit record or upper limits, and concurrent requests overwrote each other.
- **Change:** One atomic `UPDATE`; limits of 36500 days and 1 PiB; `User.Extend` audit row and UI label.
- **Files:** `internal/users/handler.go`, `test/users_test.go`, `web/src/utils/auditLabels.ts`
- **Verify:** `go test ./test -run UsersExtend`
- **Watch:** The Telegram bot's extend path is unchanged. Extending still does not re-enable a disabled user.

### 12. `32fdc4d` fix(sub): treat a zero quota as unlimited and report DB errors

- **Priority:** Low
- **Problem:** Total `0` meant unlimited in policy but exhausted on subscription/download; DB errors showed as 404; expiry used local time.
- **Change:** `0` is unlimited; DB errors return 500; dates compare in UTC.
- **Files:** `internal/node/routes.go`, `internal/panel/sub.go`, `internal/panel/sub_token_test.go`
- **Verify:** `go test ./internal/panel -run Subscription`
- **Watch:** The download-route change has no dedicated test.

### 13. `a2c2ac6` build: make 'make verify' check what it claims without editing files

- **Priority:** Low
- **Problem:** `make verify` skipped lint, edited files and ignored `web/package.json`; docs said it matched CI.
- **Change:** `verify` is read-only and includes lint; `setup` installs pinned lint tools; guide corrected.
- **Files:** `.github/CONTRIBUTING.md`, `Makefile`
- **Verify:** `make setup && make verify`
- **Watch:** `make verify` now needs `$(go env GOPATH)/bin` on `PATH`. `make setup` itself was not run here.

### 14. `85da19d` docs: fix the frontend README and stale env var names

- **Priority:** Low
- **Problem:** Frontend README and two env var names were wrong.
- **Change:** Corrected. (The false retry comment was fixed in commit 10.)
- **Files:** `internal/crypto/secret.go`, `internal/db/config.go`, `web/README.md`
- **Verify:** Read the diff.
- **Watch:** Comments and text only.

### 15. `7463f8b` ci(release): per-version notes, one run per tag (patch)

- **Priority:** Low
- **Problem:** Release notes were the whole changelog; the workflow could run twice per release.
- **Change:** Publish only the tag's section; trigger on tag push or manual dispatch. **Delivered as a patch:** `git am workflow-patches/15-release-notes.patch`.
- **Files:** `workflow-patches/15-release-notes.patch`
- **Verify:** Check on the next tag. The `awk` extraction was tried locally for 2.1.2.
- **Watch:** A tag with no `## <version>` section now fails. Publishing a release for an already existing tag no longer triggers. Workflow not executed.

This report is its own final commit and can be dropped before merging.

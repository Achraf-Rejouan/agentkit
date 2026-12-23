# M1 test matrix (spec §15.2)

Maps every bullet of §15.2 **Log and integrity**, **Lock** and **Snapshots** to
the test file and `it(...)` name that covers it. Final M1 matrix: 68 ✅,
0 ⚠, 0 ❌ (no missing rows; `doctor` reporting is explicitly outside M1).
Status legend: ✅ covered, ⚠ partial (exists but needs work), ❌ missing.

## Log and integrity

| §15.2 bullet | Status | Coverage (file › test) |
|---|---|---|
| Canonicalization vectors: key order, escapes, unicode, rejected floats, property round-trip | ✅ | `test/schema/canonicalize.test.ts` › `sorts object keys…`, `escapes strings…`, `preserves Unicode…`; `test/schema/properties.test.ts` › `is idempotent after JSON round-trip`, `is invariant to object key insertion order`, `keeps hash stability…`, `rejects any forbidden value…` |
| For every prefix length of a valid log, recovery yields a chain-valid log ending at the last full line | ✅ | `test/store/log-append.test.ts` › `for every prefix length of a valid log, recovery yields a chain-valid log ending at the last full line` |
| NUL-padded tail | ✅ | `test/store/log-append.test.ts` › `classifies an all-NUL tail as nul-tail and a mixed tail as torn-tail`, `classifies a NUL-only file with no newline as nul-tail with lastValidSeq -1` |
| Complete-invalid last line quarantined (never truncated) | ✅ | `test/store/log-append.test.ts` › `quarantines via ledger first, preserves original bytes, and writes a linked replacement`, `quarantines a complete bad-schema last line as well`, `refuses to quarantine a corrupt ledger into itself…`; `test/store/repair.test.ts` › `preserves original bytes…`, `does not modify a stream or ledger when the only anomaly is a checkpoint mismatch` |
| Two processes racing to recover | ✅ | `test/store/log-chaos.test.ts` › `two processes racing to recover a torn tail produce one recovery record and a valid chain` |
| Concurrent appenders to one stream | ✅ | `test/store/log-chaos.test.ts` › `concurrent appenders to one stream never fork and produce one contiguous chain` |
| `kill -9` mid-write | ✅ | `test/store/log-chaos.test.ts` › `recovers after a writer is killed with SIGKILL mid-write, taking over the dead lock and recording lock.stolen` |
| Disk-full simulation | ✅ | `test/store/log-append.test.ts` › `releases the lock after ENOSPC without a partial write…`, `recovers a partial write left by ENOSPC on the next append` |
| Clock moving backwards | ✅ | `test/store/log-append.test.ts` › `creates canonical chained records, releases the lock, verifies, and accepts backward clocks` (ts 2026-02 → 2026-01 → 2024) |
| Line over cap spills to blob | ✅ | `test/store/record-blob.test.ts` › `keeps a line of exactly 3800 bytes inline and spills a 3801-byte line to a blob` |
| Blob written before record | ✅ | `test/store/record-blob.test.ts` › `writes and renames the blob into place before the record line is appended`, `does not append a record when the blob write fails, and leaves the stream usable` |
| Canonical line/record build, hash, parse, bad-schema/bad-hash | ✅ | `test/store/record-blob.test.ts` › `canonical log record and line (spec §6.2…)` block (9 tests) |
| Checkpoint ordering: fsync stream → append ledger → fsync ledger, no nested locks | ✅ | `test/store/ledger-verify.test.ts` › `fsyncs the stream before appending to the ledger and fsyncs the ledger after, holding no stream lock` |
| Verify: all anomaly kinds (fork/broken-link/bad-hash/bad-schema/seq-gap/checkpoint-mismatch/checkpoint-truncated) | ✅ | `test/store/ledger-verify.test.ts` › `reports bad-hash, bad-schema, broken-link, and seq-gap at the first failing line`, `detects an early fork…`, `reports checkpoint mismatch and duplicate checkpoints…`, `reports checkpoint-truncated…` |
| First-anomaly rule (early fork rejects recent valid chain) | ✅ | `test/store/ledger-verify.test.ts` › `detects an early fork and rejects the later valid chain (fork wins over recent records)` |
| Pending tail → `prefix-only`, no anomaly | ✅ | `test/store/ledger-verify.test.ts` › `verifies an empty stream and reports a pending tail as prefix-only`, `ignores a pending tail of the ledger without declaring an anomaly` |
| Ledger anomaly → `chain-only`, later checkpoints ignored | ✅ | `test/store/ledger-verify.test.ts` › `sets anchor chain-only and ignores later checkpoints after a ledger anomaly` |
| Cache: flipped byte invalidates | ✅ | `test/store/verify-cache.test.ts` › `invalidates the cache when a byte in the cached prefix is flipped and never writes a cache after a chain anomaly` |
| Cache: `verifierVersion` bump | ✅ | `test/store/verify-cache.test.ts` › `ignores a cache with a different verifierVersion and rewrites it with the current version` |
| Cache: replaced file (fileId) | ✅ | `test/store/verify-cache.test.ts` › `invalidates the cache when the stream file is replaced (fileId changes) even with identical bytes` |
| Cache: append during verify not read past snapshot length | ✅ | `test/store/verify-cache.test.ts` › `does not read past the snapshot length when a record is appended during verification` |
| No cache written after a chain anomaly | ✅ | `test/store/verify-cache.test.ts` › `invalidates the cache when a byte in the cached prefix is flipped and never writes a cache after a chain anomaly` |
| Checkpoint-after-cache (a) correct checkpoint in prefix + instrumented parser counts | ✅ | `test/store/verify-cache.test.ts` › `writes cache from chain validity only, and a checkpoint added inside the cached prefix parses only checkpoint lines` |
| (b) wrong head in prefix → mismatch, trustedThroughSeq = seq−1, cache stays usable | ✅ | `test/store/verify-cache.test.ts` › `reports checkpoint-mismatch inside a valid cached prefix and keeps the cache usable` |
| (c) modified byte in prefix → digest mismatch → full walk reports chain anomaly | ✅ | `test/store/verify-cache.test.ts` › `invalidates the cache when a byte in the cached prefix is flipped…` (full walk, no resume) |
| (d) checkpoint beyond stream end → `checkpoint-truncated` | ✅ | `test/store/ledger-verify.test.ts` › `reports checkpoint-truncated for a checkpoint beyond the stream end` |
| (e) checkpoint in suffix checked inline | ✅ | `test/store/verify-cache.test.ts` › `checks a checkpoint in the suffix inline and parses only the suffix record`, `checks a wrong checkpoint in the suffix inline…` |
| (f) hundreds of checkpoints, one wrong in the middle | ✅ | `test/store/verify-cache.test.ts` › `parses hundreds of checkpoint lines with one wrong in the middle` (200 lines) |
| (g) two ledger entries for one seq, different heads → mismatch | ✅ | `test/store/ledger-verify.test.ts` › `reports checkpoint mismatch and duplicate checkpoints for one seq` |
| (h) cache written after checkpoint mismatch (chain-valid) | ✅ | `test/store/verify-cache.test.ts` › `writes the cache after a checkpoint mismatch when no chain anomaly exists` |
| Warm/cold equivalence property test (seeded) | ✅ | `test/store/verify-cache.test.ts` › `warm/cold equivalence property test…` › `returns the same StreamVerification for random streams, checkpoints and mutations` |
| Repair: original bytes preserved | ✅ | `test/store/repair.test.ts` › `preserves original bytes, renames the stream, writes a linked replacement, and is idempotent` |
| Repair: crash at each step completed idempotently | ✅ | `test/store/repair.test.ts` › `completes idempotently after a crash following the ledger entry but before the rename`, `…after a crash between the rename and creating the replacement`, `recovers a torn or empty replacement segment after a crash` |
| Repair: replacement links match ledger | ✅ | `test/store/repair.test.ts` › `preserves original bytes…` (ledger `stream.quarantined` + `stream.continued` previous), `repairs a second corruption…` |
| Nothing deletes a quarantined file | ✅ | asserted in `test/store/repair.test.ts` › `preserves original bytes…` (byte-equality after repair), `…crash following the ledger entry…` |
| Fork reports `branchHeads` = the two records sharing the seq | ✅ | `test/store/repair.test.ts` › `records forkSeq and branchHeads in stream.quarantined for a forked stream`; `test/store/ledger-verify.test.ts` › fork test (branchHeads[0]=A head, [1]=B1) |
| `log prune` writes `stream.pruned` first | ✅ | `test/store/prune.test.ts` › `appends stream.pruned to the ledger before removing an expired stream…`, `uses the 30-day default retention…`, `removes blobs unreferenced…`, `reports a ledger-referenced stream… stream-missing`, `never touches quarantined .corrupt files and is idempotent`, `prunes raw captures older than 24 hours` |
| Instrumented-parser count (b) "records at or after seq are not reusable" | ✅ | `test/store/verify-cache.test.ts` › `reports checkpoint-mismatch inside a valid cached prefix and keeps the cache usable` (trustedThroughSeq = seq−1, cache stays usable), `checks a checkpoint in the suffix inline and parses only the suffix record`, `checks a wrong checkpoint in the suffix inline with resumedFromSeq at the suffix start`, `parses hundreds of checkpoint lines with one wrong in the middle`, `writes the cache after a checkpoint mismatch when no chain anomaly exists` |
| `Sha256Hasher.copy()` has its own test | ✅ | `test/schema/hash.test.ts` › `sha256Hasher.copy() forks an independent state…` (row stale, now covered) |

## Lock

| §15.2 bullet | Status | Coverage |
|---|---|---|
| Owner record atomic with lock and mutex; crash between temp dir and rename leaves neither | ✅ | `test/store/lock-mechanics.test.ts` › `creates P and M from complete temp directories with 0700/0600 and no leftovers after release`, `a crash between temp creation and rename leaves neither P nor M; GC removes old leftovers only` |
| Leftover temp/stale/released/forced dirs GC'd | ✅ | same two tests above |
| Exactly one contender acquires under heavy contention | ✅ | `test/store/lock-stress.test.ts` › `never trips the mutual-exclusion oracle under 8 contending processes with random kills` |
| Ownership verified after acquisition (§6.4.3 step 6) | ✅ | `test/store/lock-mechanics.test.ts` › `verifies lock ownership after acquisition via inode + nonce and rejects replaced lock` |
| Release is verify → rename → verify → delete | ✅ | `test/store/lock-mechanics.test.ts` › `creates P and M…no leftovers after release`, `refuses to touch a replaced lock at release and reports lock-lost` |
| Filesystem probe passes on CI fs; shim rename-onto-nonempty / inode change ⇒ `lock-fs-error`, no critical section, `doctor` reports unavailable (T-LOCK-12) | ✅ | `test/store/probe.test.ts` › `aborts every acquisition with lock-fs-error…`, `T-LOCK-12: a cached failure keeps aborting…`; `doctor` reporting is outside M1 (M3/M4 §14 command; M1 store aborts every acquisition correctly) |
| Live same-host owner never stolen, even backdated `createdAt`; fails `lock-held` after timeout; stream not forked | ✅ | `test/store/lock-mechanics.test.ts` › `T-LOCK-5: never steals from a live same-host owner even with a backdated createdAt`; no-fork assertion in `test/store/lock-interleavings.test.ts` `expectNoFork` (M1-01 closed) |
| `kill -9` owner → `dead`, takeover with `lock.stolen {reason:'owner-dead'}` and no host/PID | ✅ | `test/store/log-append.test.ts` › `appends lock.stolen owner-dead without host or PID…`; `test/store/log-chaos.test.ts` › SIGKILL test |
| Linux mismatched (bootId, startTicks) → `pid-reused` | ✅ | `test/store/liveness.test.ts` › `Linux: equal (bootId, startTicks) is live; differing is pid-reused`; `test/store/lock-mechanics.test.ts` › `classifies pid-reused on Linux…` |
| Unreadable/odd `/proc` → `ambiguous` | ✅ | `test/store/liveness.test.ts` › `returns ambiguous when identity cannot be read…`, `classifies kill errors as ambiguous` |
| macOS: no input yields `pid-reused`; injected identity reader on both platforms | ✅ | `test/store/liveness.test.ts` › `macOS never yields pid-reused: matching within 5s is live, differing or unreadable is ambiguous` (+ grid) |
| `EPERM` from `kill(pid,0)` = live; zombie = live | ✅ | `test/store/liveness.test.ts` › `treats EPERM/existing pid as existing…`, `a real zombie process counts as live (spec §15.2)` |
| Foreign host/pidNs, missing/invalid owner, undeterminable identity, re-entrancy fail without stealing | ✅ | `test/store/liveness.test.ts` › `returns foreign…`, `classifies own pid as live`; `test/store/lock-mechanics.test.ts` › `fails without stealing for foreign host, foreign pidNs, missing/invalid owner, and ambiguous identity`, `rejects re-entrancy and two lock names per process` |
| Dead/pid-reused/foreign/ambiguous mutex never taken over (`lock-mutex-blocked`) | ✅ | `test/store/lock-mechanics.test.ts` › `never takes over a dead, foreign, ambiguous or reused mutex`, `times out waiting for a live mutex owner with lock-held` |
| `log unlock` requires TTY and records `lock.stolen {reason:'forced'}` | ✅ | CLI `test/cli/log-cli.test.ts` › `refuses without a TTY…`, `with a TTY: prints owner records, asks confirmation, declines without changes`, `with a TTY and confirmation: renames lock and mutex to *.forced-<nonce> and appends lock.stolen {reason: forced}`, `unlocks the ledger lock with the _ledger name`; library `test/store/log-append.test.ts` › `writes lock.stolen forced…` |
| No-two-locks (names) invariant | ✅ | `test/store/lock-mechanics.test.ts` › `rejects re-entrancy and two lock names per process` |
| Hooks unreachable from CLI/env | ✅ | `test/store/lock-mechanics.test.ts` › `references LockHooks only in src/store/lock.ts and never reads env vars for hooks` |
| Mutual-exclusion oracle; T-LOCK-1…12 with per-scenario assertions | ✅ | `test/store/lock-interleavings.test.ts` › T-LOCK-1…11 (T-LOCK-12 in `probe.test.ts`) |
| After each scenario `verifyStream` shows no fork (T-LOCK-11 too) | ✅ | `test/store/lock-interleavings.test.ts` › `expectNoFork` called at the end of T-LOCK-1/2/3/4/6/7/8/10/11 and per pause point in T-LOCK-9; negative control `the no-fork assertion detects a real fork…` (fork = duplicate seq, §6.8) proves the assertions are not vacuous (M1-01 closed) |
| Stress: ≥8 processes, random delays, random `kill -9` over many iterations, no fork | ✅ | `test/store/lock-stress.test.ts` › 8 procs × 16 rounds (≥102 counted rounds), seeded kills at the `afterMutexAcquired` barrier (holding M → forced unlock + `lock-mutex-blocked`), at the `critical` notify (inside the section; stale oracle markers from killed holders are removed, not tripped) and at the idle barrier; oracle 0 trips, `verifyStream` no fork, lock reusable after |

## Snapshots (Phase E)

| §15.2 bullet | Status | Coverage |
|---|---|---|
| Sentinel scripts (clean filter, `core.fsmonitor`, hooks) never run during any agentkit Git call | ✅ | `test/store/git.test.ts` › `runs every allowed subcommand without firing filters, fsmonitor or hooks` |
| Git helper rejects non-whitelisted subcommands | ✅ | `test/store/git.test.ts` › `rejects forbidden subcommands before spawning any process` |
| `GIT_INDEX_FILE` never reaches checks | ✅ | `test/store/git.test.ts` › `scrubs inherited GIT_* variables and sets the required hardening env` |
| Exec bit, symlink, CRLF changes alter identity; untracked included; ignored excluded; deleted tracked omitted; unborn HEAD; linked worktrees equal identity; SHA-256 repo | ✅ | `test/store/snapshot.test.ts` › identity describe (9 tests): untracked/ignored selection, exec bit, symlink, CRLF, deleted, unborn HEAD, linked worktrees, sha256, unmerged |
| Editing `.agentkit/config.yml` changes identity; XDG state never does | ✅ | `snapshot.test.ts` › `editing .agentkit/config.yml changes identity; XDG state never does` + `core.fileMode=false pins tracked modes…`; evidence-invalidation consequence = M2 |
| File edited mid-snapshot → retry then `unstable`; rename-over caught; touch-only accepted; same-size same-mtime rewrite pinned as known undetected | ✅ | `snapshot.test.ts` › consistency describe (6 tests): unstable after 3 passes, single-edit retry, rename-over via inode, touch accepted, pinned same-size/same-mtime undetected, racyFiles ≥ 1 |
| Unmerged entries set `conflicted`; `index-tree` fails with `unmerged`; sparse flag; submodule/nested-repo coverage labels | ✅ | `snapshot.test.ts` › unmerged/conflict tests, `sparse checkouts are labelled`, `nested repositories are labelled…gitlink-only`, `in-progress operations are flagged` |
| Pre-commit: inherited `GIT_INDEX_FILE`; partial staging reported `differs` | ✅ | `snapshot.test.ts` › `inherits GIT_INDEX_FILE from the environment` + `index-tree reflects the staged tree and stagedMatchesWorktree flags differences` (env threading via explicit `indexFile` — `buildEnv` strips `GIT_*`) |
| Ignore-rule changes: no-match leaves identity unchanged, evidence reused with changed `ignoreDigest`; match changes identity | ✅ | `snapshot.test.ts` › `an ignore pattern matching nothing…` (info/exclude + XDG excludes) and `an ignore pattern matching a file changes identity`; evidence-reuse half = M2 |

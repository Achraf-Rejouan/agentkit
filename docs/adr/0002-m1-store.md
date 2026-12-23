# ADR-0002: M1 store foundations, locking, log and snapshots

- **Status:** Proposed (in progress)
- **Date:** 2026-12-22
- **Deciders:** maintainer
- **Scope:** `PROJECT_SPEC.md` §6, §7, §15.2, §17 (M1); pre-approved M1 decisions
  D1–D9.

## Context

M1 implements the store layer: state paths, hardened Git helper, filesystem
seams and tracing, the liveness-based lock protocol with mutex serialization and
filesystem probe, append/recovery/quarantine, ledger and checkpoints, prefix
cache verification, repair/prune, and tree snapshots.

## Decisions

### D1 — Crypto gateway

- `src/schema/hash.ts` remains the only file importing `node:crypto`.
- Added exports: `createSha256Hasher()` (streaming, one-shot equivalence tested
  against `sha256sum` constants), `sha256Bytes()` / `sha256Hex()`,
  `hashBytesHex('sha1' | 'sha256', bytes)` for Git blob oids, and
  `randomBytes()` / `randomHex()` for salts and nonces.
- `.dependency-cruiser.cjs` restricts `src/store` to `src/schema`, `src/store`,
  and Node built-in modules (`dependencyTypesNot: ['core']` plus pathNot), with
  explicit rules forbidding `node:crypto` from store and from any `src/` file
  other than `src/schema/hash.ts`. Negative fixture tests cover store importing
  `node:crypto` and store importing `pipeline`.

### D2 — Injectable seams

- `FsOps` (`src/store/fsops.ts`) is the subset of synchronous `fs` used by
  locks, log, blobs and manifests; default is `realFsOps`.
- `TracingFsOps` wraps any `FsOps` and records mutating operations per process
  (`mkdir`, `rename`, `rm`, `removeFile`, mutating `open`, `write`,
  `writeFile`, `ftruncate`, `chmod`). A sink file can be supplied for child
  process traces.
- Future test seams: injected clock + sleep, process-liveness reader,
  process-identity reader, and test-only `LockHooks` (Phase B). `LockHooks` are
  an explicit optional parameter only; production code never passes them and no
  environment variable or CLI flag enables them. A test asserts no `src/`
  reference exists outside `src/store/lock*`.

### D3 — Child-process tests

- Child processes use `child_process.fork` with an IPC barrier protocol: the
  child announces a named hook point and waits for a `resume` message.
- Choice for running TypeScript children: compile the child entries and `src`
  to a test build directory in Vitest global setup (no `tsx` or new tooling).
- Every child is tracked and killed in `afterEach` even on failure. Tests use
  no sleep-based synchronization; code under test uses an injected sleep seam.

### D4 — Byte-level I/O

- Streams, logs and blobs operate on `Buffer`s and byte offsets; newline scan is
  for `0x0A`; files are streamed in chunks, never decoded whole to a string.

### D5 — Git

- All Git commands go through `src/store/git.ts` using only the §7.2 whitelist:
  `rev-parse`, `ls-files`, `update-index --index-info`, `write-tree --missing-ok`,
  `diff-tree --name-only`, `config --get`.
- Rejected before spawning; inherited `GIT_*` stripped; `GIT_INDEX_FILE` only
  via explicit option; `-c core.fsmonitor=false` and additionally
  `-c core.hooksPath=/dev/null` (needed so `update-index` cannot run a
  repository `post-index-change` hook, per the §15.2 sentinel requirement);
  `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`,
  `GIT_CONFIG_NOSYSTEM=1`; timeout on every call.

### D6 — Windows unsupported

- `assertSupportedPlatform` throws `UnsupportedPlatformError` early with a
  clear Windows message; other non-Linux/macOS platforms also fail early.

### D7 — Serial lock/chaos suites

- Lock and chaos tests run in a separate Vitest project/config serially with
  raised timeouts (applied in Phase B).

### D8 — Unlock confirmation

- `log unlock` reads confirmation with `node:readline` on a TTY; no
  `@clack/prompts` in M1.

### D9 — Benchmarks

- Benchmarks are recorded in `docs/benchmarks.md` and are not gating.

### Additional implementation decisions

- **State root:** on macOS `~/Library/Application Support/agentkit` (XDG
  ignored for compatibility with §6.1); on Linux
  `$XDG_STATE_HOME/agentkit` when absolute, otherwise
  `~/.local/state/agentkit`.
- **Permissions:** every created directory is `0700` and every state file is
  `0600`, applied with explicit `chmod`/`fchmod` after creation so the umask
  cannot weaken them. Salt is 32 raw random bytes, exclusive creation (`wx`),
  never overwritten.
- **Blob path:** `blobs/<first two hex digits of hash>/<full sha256:... hash>`.
- **Git helper:** adds `-c core.hooksPath=/dev/null` in addition to
  `core.fsmonitor=false`; on macOS `/dev/null` disables hook lookup.
- **Test isolation:** Vitest `setupFiles` creates a per-worker temp root under
  `/tmp/opencode`, points `HOME`, `XDG_STATE_HOME`, `GIT_CONFIG_GLOBAL`,
  `GIT_CONFIG_NOSYSTEM=1`, sets test git identity env, and removes inherited
  `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`. An isolation test asserts this.
- **Git update-index format:** `--index-info -z` input is
  `<mode> <oid>\t<path>\0`, confirmed by test against `git mktree`.
- **Phase B locking (`src/store/lock.ts`, `process.ts`, `probe.ts`, `flags.ts`):**
  - `ownerLiveness` implements the §6.4.2 table top-to-bottom. Linux identity
    is `/proc/sys/kernel/random/boot_id` + field 22 of `/proc/<pid>/stat`
    (parsed after the last `)`); macOS uses `ps -o lstart= -p <pid>` with
    `LC_ALL=C`, confirming `live` within 5 s and otherwise `ambiguous`
    (**macOS never returns `pid-reused`**). Unsupported platforms return
    `ambiguous`; `kill(pid, 0)` `ESRCH` is `dead`, `EPERM` counts as existing.
  - Acquisition always takes `M` via temp-dir + rename, even for an unlocked
    path. Steps 1–7 are implemented verbatim: S1 double `lstat` + owner bytes,
    S2 revalidation (M ownership, P inode, owner-bytes digest, liveness),
    S3 rename to stale, S4 identity/nonce verification with restore-and-abort
    and `lock-takeover-conflict` flag, creation under M, post-acquisition
    ownership verification (`lock-ownership-unverified` without touching P),
    and M release. `M` is never taken over: dead/pid-reused/foreign/ambiguous
    owners fail (`lock-mutex-blocked` / `lock-held-foreign`).
  - Release verifies, renames to `*.released-*`, verifies the moved instance,
    deletes best-effort, and never takes `M`. Pre-write fence returns
    `lock-lost`; post-write size/ownership failure returns `lock-violation`.
    Failure flags for `lock-takeover-conflict`, `lock-lost`, `lock-violation`
    are appended to `<state>/store-failures.jsonl` (0600) for `doctor`.
  - Filesystem probe runs once per state root and caches `fs-probe.json` for
    24 h; any failure aborts every acquisition with `lock-fs-error` and message
    `mutual exclusion is not available on this filesystem`.
  - Test seam: `LockHooks` exists only in `src/store/lock.ts`; source scan test
    asserts no other `src/` reference and no `process.env` hook selection.
    Child workers use fork + IPC barrier (`test/children/lock-worker.ts`),
    per-process `TracingFsOps` JSONL traces, injectable liveness readers, and
    the exclusive-marker oracle. `vitest.config.ts` defines separate `unit` and
    serial `lock` projects (lock group runs after unit, `fileParallelism:false`,
    `maxWorkers:1`, 30 s timeouts).
  - Verification run: 54 lock-project tests (including T-LOCK-1…12, liveness,
    probe, 8-process seeded-kill stress) passed **20/20** consecutive runs on
    Linux with no flakes. Seven mutation checks (S4 bypass, step-6 bypass,
    release R1 bypass, probe bypass, post-write size bypass, two-lock bypass,
    age-based steal injection) were each caught by the corresponding test and
    reverted.
  - macOS CI verification (`51045878896`, `7825dc0`): Ubuntu + macOS green.
    T-LOCK-9 raises child lock timeouts to 8 s and races every awaited hook
    against child settlement so failures report the pause point and worker
    outcome instead of only a hook timeout.
  - macOS CI stress finding (E5): under 8 contending workers a contender can
    snapshot a live owner, observe `kill(pid, 0) = exists`, and then the owner
    exits normally after releasing its lock before the `ps` identity read. Per
    §6.4.2 the missing identity is `ambiguous` (never `live` or `dead`), so the
    contender aborts cleanly with `lock-ambiguous` and enters no critical
    section. The stress worker records `lock-held`/`lock-ambiguous` as clean
    acquisition failures and continues the next iteration; any other failure
    code still fails the test, and the oracle must remain at 0 trips. This is
    the documented macOS liveness limit, not a weakened classification.
  - Phase C/F follow-ups are recorded in `docs/UNRESOLVED.md` (M1-01
    `verifyStream` no-fork assertions; M1-02 `lock.stolen` record appends;
    M1-03 TTY `log unlock`).

### Phase C/D decisions (log, verify, repair, prune)

- **Record-data schemas in the schema layer:** zod schemas for record `data`
  (`KNOWN_RECORD_TYPES`, `validateRecordTypeData`) live in
  `src/schema/records.ts`; `src/store/record.ts` re-exports them. The store
  never imports zod directly (depcheck rule
  `store-may-import-only-schema-store-and-node-builtins`).
- **Blob spill threshold:** a canonical line over 3800 UTF-8 bytes (record
  JSON + `\n`) stores its payload in `blobs/<aa>/<hash>`; the blob is written
  and renamed into place **before** the record line is appended, and a failed
  blob write appends no record (stream stays usable). Exactly 3800 bytes
  stays inline.
- **Quarantine on append is spec-mandated, not a §6.9 conflict:** §6.8 step
  4 and §6.9's final sentence require a complete-but-invalid last line found
  during append to quarantine (ledger entry first, original bytes preserved
  as `.corrupt-<ts>`, linked replacement segment); §6.9's "explicit command
  only" scopes the `log repair` command, not this append-time path.
- **Record ordering on recovery/takeover:** `log.recovered` is appended
  before `lock.stolen`, and `lock.stolen` before the originally requested
  record (chaos order: `event, log.recovered, lock.stolen, event`).
- **Checkpoint ordering (no nested locks):** fsync stream → append ledger →
  fsync ledger, with the stream lock released before the ledger append
  (§6.7 lock ordering); verified by an fs-order trace test.
- **Probe cache seam:** `ensureFilesystemProbe({force})` bypasses the 24 h
  cache so Phase F `init`/`doctor` can run a fresh probe; `acquireLock` uses
  the cache.
- **`store-failures.jsonl` (not in §6.1 — see UNRESOLVED M1-06):**
  best-effort JSONL `{at, kind, name[, detail]}` at the state root, 0600,
  `name` a bare stream basename. Invariant (pinned in T-LOCK-2): never
  contains hostnames, PIDs or filesystem paths — same privacy rule as
  `lock.stolen` (§6.4.3 step 8). Written best-effort; a failed flag write
  never turns into a crash.
- **Pending tail → `prefix-only`:** a partial last line (torn/NUL tail) is
  not an anomaly; verification reports `state: 'prefix-only'` with the
  trusted prefix. An all-NUL tail classifies `nul-tail`, a mixed tail
  `torn-tail`, both recovery-safe.
- **`-1` sentinels:** `lastValidSeq = -1` for an empty/NUL-only file;
  `trustedThroughSeq = -1` when the first anomaly is at seq 0 (spec §6.8
  step 5: `atSeq − 1`, no clamping).
- **`verifyStream` fails closed on ENOENT:** a missing stream file throws
  (`missingAsEmpty` is used only for the ledger, where an absent ledger is a
  valid empty chain) — never reported as a verified empty stream.
- **Anomaly selection:** earliest `atSeq` wins; on equal `atSeq` the reported
  kind priority is chain anomaly > `checkpoint-mismatch` >
  `checkpoint-truncated` (spec §6.8 step 5 defines the combination via
  `min`; the tie priority is draft-defined).
- **`branchHeads = [prevHash, recordHash]`:** the last trusted record's hash
  and the offending record's hash at the fork seq.
- **`recordCount` = valid records walked** (not lines read).
- **Cache rules:** written only when no *chain* anomaly exists (even after a
  checkpoint mismatch, §6.8 step 6), guarded by `fileId` +
  `verifierVersion` + `byteLength`; a warm cache must equal a cold walk
  (property test).
- **Retention/prune (§6.10):** `stream.pruned` is appended to the ledger
  **before** removing the stream; stream and ledger locks are never held
  together; blob GC keeps `$blob` hashes referenced by remaining stream
  files; raw captures TTL 24 h; `.corrupt-*` files exempt; a ledger-known
  stream with no file and no `stream.pruned` reports `stream-missing`
  (informational). Implemented in `src/store/prune.ts`.

### Phase E decisions (snapshots, §7)

1. **`src/store/snapshot.ts` is read-only re: the subject repo.** The
   `worktree-raw` tree is built through a temporary index in `os.tmpdir()`
   (fresh nonce name, removed in `finally`), fed by `update-index -z
   --index-info` with Node-computed blob oids — no blobs are written, only
   small tree objects (§7.3 step 5). Nothing in the snapshot path writes into
   `.git/` or the worktree.
2. **Verification comparison excludes `ctime` (step 6), includes it (step 3).**
   §7.3 step 3 (in-read) compares device, inode, size, mtime, ctime as
   written. Step 6 (between passes) compares device, inode, size, mtime and
   mode class but **not** ctime: §15.2 pins a same-size/same-mtime rewrite
   between passes as a *known undetected* limitation, and ctime cannot be
   restored from userspace — including it would make the pinned limitation
   unobservable (its test would fail). A touch (mtime only, same inode/mode/
   content) is accepted; a rename-over is caught via the inode change; mode
   changes are caught via the mode class.
3. **Racy window:** mtime **or** ctime within 2 s of snapshot start ⇒ racy ⇒
   always re-read during verification (§7.3 step 4). Retries: ≤ 2, 50 ms
   apart, synchronous (`Atomics.wait`) — `takeSnapshot` stays a synchronous
   API; `hooks.afterPass` is a test-only seam (D2) invoked between the
   identity build and the verification pass of each attempt.
4. **`GIT_INDEX_FILE` threading.** `git.ts` `buildEnv` strips *all* inherited
   `GIT_*` (§7.2 allowlist discipline); `takeSnapshot` therefore maps
   `options.indexFile ?? process.env.GIT_INDEX_FILE` (hook context — the
   caller, Phase F CLI, decides whether a hook context exists) into an
   explicit `indexFile` option on **every** index-reading call (`ls-files -s`,
   `ls-files -o`, `ls-files -v`, `write-tree`), never relying on ambient env
   propagation. `GIT_INDEX_FILE` never reaches non-index commands.
5. **Symlinks are never `open()`ed** (open would follow the link and fail on
   dangling targets): the blob is the link target bytes read via
   `readlink`, guarded by `lstat` before/after (mode `120000`).
6. **Unmerged pre-check:** stage > 0 entries in `ls-files -s` ⇒
   `flags.conflicted = true`; `index-tree` throws `SnapshotError {kind:
   'unmerged'}` before building (§7.4). `worktree-raw` proceeds, hashing
   unmerged paths from working-tree content (§7.3 step 3).
7. **Coverage labels:** nested repos = untracked entries ending in `/` from
   `ls-files -o` (git's own output); `submodules: 'gitlink-only'` when any
   index entry has mode `160000` (pointer oid only, no recursion); `sparse`
   = `core.sparseCheckout = true` **or** any `ls-files -v` tag `S`
   (skip-worktree). The `moved` marker of §7.4 prose is implemented as the
   purely additive optional field `coverage.moved?: string[]` (sorted
   tracked gitlink paths whose hardened `git -C <path> rev-parse HEAD`
   differs from the index oid or cannot be resolved; omitted when none;
   nested untracked repos stay in `nestedRepos` only). Proposed spec erratum
   M1-08 — identity never depends on `moved`.
8. **`ignoreDigest`** = `hash()` of a canonical object
   `{exclude, excludesFile, gitignores}`: blob digest of
   `<commonDir>/info/exclude` (or `absent`), blob digest of
   `core.excludesFile` if configured else `$XDG_CONFIG_HOME/git/ignore`
   (else `~/.config/git/ignore`), and the sorted `[path, index-oid]` pairs
   of tracked `.gitignore` files. Diagnostic only — reuse never depends on it
   (§7.4).
9. **`stagedMatchesWorktree`** is computed only for `index-tree`: every
   tracked path's index blob oid must equal the raw worktree blob oid
   (exact, no filters) ⇒ `true`, else `'differs'`. No path list (type gap:
   UNRESOLVED M1-10).
10. **`core.fileMode=false`** ⇒ tracked mode taken from the index entry;
    untracked files always stat-derived (§7.3 step 3 wording: "index mode for
    tracked files"). Unmerged/special-file/partialPaths semantics: UNRESOLVED
    M1-09.
11. **Identity kinds stay distinct:** `worktree-raw` (selected-set tree,
    includes untracked, excludes ignored/missing) vs `index-tree` (staged
    tree); comparison across kinds is meaningless (§7.1). Empty selection ⇒
    the empty-tree oid `4b825dc…`.

### Phase F decisions (CLI, benchmarks, wrap-up)

1. **Commander exact dependency:** `commander@15.1.0` (runtime dependency,
   exact pin via `.npmrc save-exact=true`; published 2026-11-07, well past
   pnpm's 24 h `minimumReleaseAge` default, no exclusions) is the only new
   dependency added for M1 (spec §14 / §16). `pnpm-lock.yaml` committed.
2. **CLI entry:** `src/cli.ts` compiles to `dist/cli.js` (`tsconfig.build.json`
   `rootDir: src`), exposed as `package.json` `bin.agentkit`. Commander defines
   `agentkit log verify [streams...]`, `repair <stream>`, `prune`, and
   `unlock <name>`.
3. **Exit codes (§14):** `0` ok/satisfied; `10` unsatisfied/anomaly (corrupt or
   truncated ledger/stream, or `unlock` refused/declined); `20` unverified
   (verified prefix only: `prefix-only`); `125` internal error (not a git repo,
   unexpected exception, CLI usage error). `verify` prints the ledger line and
   one line per stream; ledger-referenced streams with no file are reported
   informationally (`<name>: stream-missing` / `pruned`) without failing.
4. **`log unlock` TTY flow:** refuses with exit 10 unless stdin and stdout are
   both TTYs (before any repo/state access); prints the lock and mutex
   `owner.json` records (human-facing; the `lock.stolen` record later written
   still carries no host/PID), asks a `node:readline` `[y/N]` confirmation,
   leaves everything untouched on decline (exit 10), and on confirm calls
   `forceUnlock` (renames both to `*.forced-<nonce>`), then
   `appendForcedLockStolen` (acquires normally and appends
   `lock.stolen {reason:'forced'}`). `_ledger` targets the ledger lock.
5. **CLI wrappers:** `repair` reuses `repairStream` (`repaired=false
   idempotent=true` on a healthy re-run); `prune` reuses `pruneStreams`; the
   lock timeout is `CLI_LOCK_TIMEOUT_MS` (5 s, §6.4).
6. **Integration tests:** `test/cli/log-cli.test.ts` builds `dist/cli.js` in
   `beforeAll` and spawns the built CLI in isolated temp repos/state dirs
   (14 tests): verify healthy/corrupt/prefix-only/missing/named, repair
   quarantine + byte preservation + idempotence + healthy, prune expiry +
   `stream.pruned`, unlock non-TTY refusal, decline under `script` PTY PTY
   confirmation (owner records printed, nothing changed), confirm under PTY
   (lock/mutex renamed `*.forced-*`, forced record appended with no host/PID),
   ledger unlock, non-repo exit 125, and real `appendRecord` stream verified.

## Consequences

Finalized in Phase F: lock/log/verification/snapshot/CLI details above,
benchmarks in `docs/benchmarks.md`.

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

## Consequences

Will be finalized in Phase F with lock, log, verification, snapshot and CLI
details.

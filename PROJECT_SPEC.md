# PROJECT_SPEC.md

**Working title:** `agentkit` (placeholder; availability of the name is unverified)
**Spec version:** 1.0 — V1 architecture frozen
**Audience:** the maintainer and any AI coding agent implementing the project.
**Revision 1.6 (errata):** (1) §6.4.2, §18.1 limitation 12, Appendix A — `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included; the macOS `ps` identity check only confirms liveness (`live`) and never yields `pid-reused`; a macOS owner whose PID was reused or whose identity is unreadable/different is `ambiguous`, is never taken over automatically and needs `log unlock`. (2) §12.3 — at `commit.pre`, an `unverified` verify result blocks the commit (verify CLI exit 20; Git pre-commit hook denies); a verify-module crash, timeout or invalid output contributes `unverified` and denies the commit (`verify-unavailable`). Carried over from Revision 1.5:

**Revision 1.5 (amendment + errata):** (1) §2, §11.6, §17 — the first adapter is **OpenCode**, using the V2 plugin API observed on v2.6.6 and v2.7.0, not Claude Code; Claude Code moves to a later adapter. The M3 install scope subscribes to post-tool, idle and session-start only; pre-tool enforcement arrives in M4. (2) §17.1 U2 — for OpenCode, "blocked" at completion means a bounded re-prompt (completion-strength feedback); the Git pre-commit gate is the hard backstop. (3) §18.2 E2 — resolved by the recorder results: the OpenCode plugin cannot enforce a hard block at completion, so completions use bounded feedback-retry. (4) §7.4 — `SnapshotMeta.stagedMatchesWorktree` carries the differing path list as `true | { differs: string[] /* ≤ 20 */ }` (M1-10 erratum). (5) §7.2 — the hardened Git helper whitelist adds `cat-file blob <oid>` with strict 40/64 lowercase hex oid validation before spawning (M4-01 erratum). (6) §2, §11.6, §17 — the OpenCode-first amendment is clarified after M4's live canary: v2.7.0 is confirmed for the M4 pre-tool block signal, M3 edit/completion observations remain v2.6.6-only, the M4 install scope adds pre-tool enforcement, and completion strength is `feedback` (M4-04/M3-01 erratum). Carried over from Revision 1.4:

**Revision 1.4 (errata):** (1) §7.2 — the hardened Git helper always passes `-c core.hooksPath=/dev/null` as well as `-c core.fsmonitor=false`, because `git update-index` runs `post-index-change` hooks (which the sentinel test proved can fire) unless `core.hooksPath` is redirected; (2) §6.1 — the state layout gains `store-failures.jsonl` at `<stateRoot>`, written 0600 best-effort, with the privacy invariant that entries never contain hostnames, PIDs or filesystem paths and `name` is a bare stream basename (mirroring §6.4.3 step 8 for `lock.stolen`); (3) §7.4 — `SnapshotMeta.coverage` gains the optional field `moved?: string[]` (omitted when empty), the home for the `moved` marker the §7.4 prose already required. M1-09 (`partialPaths` membership) and M1-10 (`'differs'` path list) remain documented under-specifications with no spec edit. Carried over from Revision 1.3:

**Revision 1.3 (final amendment before freeze):** (1) the lock mutex now serializes **every** creation and takeover of the lock path, not only takeovers, so an ordinary acquisition can no longer interleave with the takeover steps S2–S4; the protocol also revalidates the exact lock instance before takeover, verifies what was moved, verifies ownership after acquisition and around every append and release, runs a filesystem probe and **aborts every acquisition when the required filesystem semantics cannot be established**, and states which guarantees are conditional on which assumptions (§6.4); macOS never yields `pid-reused` in V1 (experiment E5); (2) milestones M2 and M4 acceptance criteria are corrected so that M2 does not require Guard behavior (§17); (3) carried over: checkpoint verification inside the prefix cache (§6.8) and unresolved-event fallback classification (§11.4). Design documents only: nothing here has been implemented or tested.

This document is the single source of truth for V1. Requirements use MUST / SHOULD / MAY in the RFC 2119 sense. Items under "Open experiments" (§18) are the only ones allowed to change during implementation; everything else changes only by an explicit, written spec amendment.

---

## 1. Overview

### 1.1 Purpose

`agentkit` is an engineering layer around existing AI coding agents. It does not write code. It (a) verifies what an agent changed, using deterministic checks and recorded evidence, (b) enforces a small set of policies on what an agent may do, and (c) keeps a local, tamper-evident record of what it saw and decided.

### 1.2 Goals

- **G1** Be useful in the maintainer's daily AI-assisted development.
- **G2** Be a serious engineering learning project: event-driven design, crash-safe storage, evidence and trust modelling, adapters over unlike systems, honest security boundaries.
- **G3** Be a clean open-source project others can use, read and extend.
- **G4** Work offline. Core behaviour never needs a network or an LLM.
- **G5** Be honest: every promise is bounded by what the implementation can actually guarantee (§13).

### 1.3 Non-goals (V1)

Not a coding agent. No skills marketplace or skill management, no configuration sync, no token/context optimizer, no TUI or GUI, no daemon, no database, no plugin API, no LLM-based review, no event bus, no multi-agent orchestration, no sandboxing of agents or checks, no non-Git projects, no Windows support, no telemetry, no network access in core paths.

---

## 2. Scope of V1

| Area | V1 |
|---|---|
| Platforms | Linux and macOS. Windows is unsupported (not promised). |
| Repositories | Git repositories only. |
| Agents | OpenCode (Milestone 3; V2 plugin API observed on v2.6.6/v2.7.0, M4 pre-tool canary verified on v2.7.0); Claude Code moved to a later adapter; one second agent chosen by experiment (Milestone 5); Git `pre-commit` hook. |
| Check runners | Explicitly configured commands. `init` suggests Node and JVM (Maven/Gradle) checks. |
| Interfaces | CLI plus library. Interactive prompts only (no TUI). |
| Storage | Files only: JSONL streams, content-addressed blobs, small JSON caches. |

Post-V1 backlog (do not build): skills lock/scan, config drift/sync, context optimization, static HTML report, SARIF/CI mode, OpenTelemetry export, TUI, check sandboxing, warm daemon, GUI.

---

## 3. Principles

1. **Deterministic first.** Core behaviour is deterministic code. LLMs are never required.
2. **Offline by default.** No network access unless a feature explicitly opts in and is logged.
3. **Unknown is high risk.** Unknown agents, events, tools or unparseable payloads are treated as high risk.
4. **Errors are never passes.** A check that could not run is `error`, never `passed` or `skipped`.
5. **Claims are bounded.** Evidence states which tree, command and declared context were checked, not that code is correct.
6. **No secrets in logs.** Persist allowlisted projections only (§13.5).
7. **State derives from the log.** No mutable counters that can diverge from the record.
8. **Boundaries are enforced mechanically** (dependency rules checked in CI).
9. **Simple functions before subsystems.** No abstraction without two concrete users or a stated testing need.
10. **Fail direction is explicit** for every module (§12.3).
11. **Never silently skip a requirement.** Unimplemented behaviour must fail loudly or be recorded as unresolved.

---

## 4. Architecture

### 4.1 Layers

```
 Entry points:   Agent hooks │ Git hooks │ CLI
                     │            │         │
              ┌──────▼─────┐      │         │
              │  Adapters  │      │         │
              └──────┬─────┘      │         │
                     ▼            ▼         ▼
              ┌───────────────────────────────────┐
              │   Pipeline (composition root)     │  parse → risk → plan → trust
              │                                   │  → modules → merge → report → log → respond
              └───────┬───────────────┬───────────┘
                      ▼               ▼
                  verify            guard           (domain modules; never import each other)
                      └───────┬───────┘
                              ▼
                  Store (I/O: log, blobs, cache, locks, git helper)
                              ▼
                  Schema (pure types, Zod, canonical JSON, hashing)
```

### 4.2 Dependency rules (enforced in CI by dependency-cruiser)

| Layer | May import |
|---|---|
| `schema` | nothing (no I/O, no Node APIs except `crypto` for hashing) |
| `store` | `schema` |
| `adapters` | `schema` (static `fallback` data modules only; no `store`, no modules) |
| `modules/verify` | `schema`, `store` |
| `modules/guard` | `schema`, `store` |
| `pipeline` | everything above |
| `cli`, `hook` (entry) | everything |

`verify` and `guard` MUST NOT import each other. They exchange information only as data through the pipeline or typed queries on the store.

### 4.3 Module interface

```ts
interface Module {
  id: 'verify' | 'guard';
  handles: EventKind[];
  run(ev: NormalizedEvent, env: ModuleEnv): Promise<Contribution>;
}
interface ModuleEnv {
  repo: RepoContext; store: StoreApi; trust: TrustDecision; plan: EnforcementPlan;
  policy: EffectivePolicy; signal: AbortSignal; now(): Date;
}
interface Contribution {
  findings: Finding[]; verdict?: Verdict; report?: ReportFragment[];
  evidence?: CheckEvidence[]; gate?: GateResult;
}
```

There is no event bus. In a one-shot process the pipeline calls modules sequentially. Cross-module needs are met by reading typed records from the store or by data the pipeline passes in (e.g. `TrustDecision`).

### 4.4 Hook event flow

1. `hook` bootstrap parses static arguments and resolves event class **and confidence** (§11.4). An `unresolved` classification stops here: deny, main is never loaded. Otherwise it reads stdin (≤ 16 MB).
2. Load config and effective policy. Failure → failure policy (§12.3).
3. `adapter.parse(raw)` → `NormalizedEvent` or `unsupported | malformed`.
4. `riskHint(event)` (§12.1).
5. Planner computes or loads `EnforcementPlan` (§12.2).
6. `guard.decideTrust(subjects)` → `TrustDecision` (pure data; no prompting).
7. Run `guard` then `verify` modules for the event kind.
8. Merge contributions (§12.4), render report (§12.5).
9. Append log records (decision, evidence, gate); checkpoint at turn end / commit (§6.7).
10. `adapter.respond(decision, report)` → native output; process exits.

The log append (step 9) happens **before** the response is written.

### 4.5 Git and CLI flows

The Git `pre-commit` hook invokes the same hook entry (`--agent git --event commit.pre --class gate`). `agentkit verify` runs the same pipeline with `origin: 'manual'`. Pre-commit uses the commit tier of checks and records both `worktree-raw` and `index-tree` identities (§7).

---

## 5. Core data model (`schema`)

### 5.1 Primitives and canonical JSON

```ts
type Hash = `sha256:${string}`;                 // lowercase hex
type JsonValue = null | boolean | string | number /* safe integer only */
               | JsonValue[] | { [k: string]: JsonValue };
type AgentId = string;                           // opaque; adapters define values
type Risk = 'low' | 'normal' | 'high';
type Verdict = 'allow' | 'warn' | 'ask' | 'deny';   // precedence: deny > ask > warn > allow
type EventKind = 'session.start' | 'prompt.submit' | 'tool.pre' | 'tool.post'
               | 'file.edited' | 'turn.end' | 'session.end' | 'commit.pre' | 'manual';
```

**Canonical JSON** (used for every hash): a strict subset of RFC 8785.
- Object keys sorted by UTF-16 code unit; no whitespace; strings as `JSON.stringify` would emit.
- Only strings, booleans, null, arrays, objects and **safe integers**. Reject floats, NaN, ±Infinity, `-0`, `undefined`, bigint, Date, functions.
- Timestamps are ISO-8601 strings; binary data is hex.
- No Unicode normalization.

`hash(x) = "sha256:" + hex(sha256(utf8(canonical(x))))`. A single `canonicalize()` implementation (~30 lines, with property tests) MUST be the only path used for hashing.

### 5.2 Normalized event

```ts
interface NormalizedEvent {
  v: 1; id: string; ts: string;
  agent: { id: AgentId; version?: string };
  session: string; subagent?: string;
  kind: EventKind; origin: 'hook' | 'git' | 'manual';
  continuation?: boolean;                 // agent already continuing after a previous gate block
  tool?: { name: string; class: 'shell'|'edit'|'write'|'read'|'search'|'network'|'mcp'|'other' };
  command?: { redacted: string; digest: Hash };   // shell only; ≤ 300 chars redacted
  paths?: string[]; pathsCount?: number;          // repo-relative; ≤ 50 listed
  result?: { exitCode?: number; ok?: boolean };   // tool.post
  cwd: string;                                    // repo-relative
  repoId: string;
  payload: PayloadRef;                            // §13.5; raw payload not stored by default
}
interface PayloadRef { sha256: Hash; bytes: number; shape: Hash }  // shape = hash of key/type structure
```

### 5.3 Findings and decisions

```ts
interface Finding {
  id: string; class: 'prevent' | 'detect' | 'verify';
  severity: 'info' | 'low' | 'medium' | 'high';
  message: string; path?: string; rule?: string;
}
type DegradedCause = 'crash' | 'timeout' | 'invalid' | 'unparseable' | 'size-cap'
                   | 'hook-entry-failure' | 'unresolved-event';
interface Decision {
  verdict: Verdict; findings: Finding[]; risk: Risk;
  guard: 'evaluated' | 'degraded'; degradedCause?: DegradedCause;
  degradations: { from: Verdict; to: Verdict; reason: string }[];  // e.g. ask→deny
  flags: ('guard-degraded' | 'audit-unavailable' | 'unverified' | 'report-degraded')[];
}
```

---

## 6. Storage and integrity (`store`)

### 6.1 Layout

State lives **outside** the repository, never inside the worktree.

```
$XDG_STATE_HOME/agentkit/            (default ~/.local/state/agentkit; macOS: ~/Library/Application Support/agentkit)
  degraded.log                       best-effort plain text, written by the bootstrap only
  trust/_trust.jsonl                 user-level trust stream (+ lock)
  repos/<repoId>/
    salt                             32 random bytes, mode 0600
    streams/<session>.jsonl          chained event streams (segments: <session>~<n>.jsonl)
    ledger/_ledger.jsonl             per-repo chained ledger
    blobs/<aa>/<hash>                content-addressed blobs
    cache/verified-prefix/<stream>.json
    raw/                             opt-in raw payload capture (TTL, 0600)
    store-failures.jsonl             best-effort failure flags ({at, kind, name[, detail]}), 0600
```

`store-failures.jsonl` holds one JSON object per line (`{at, kind, name[, detail]}`, best-effort) so `doctor` can report store failures; its entries never contain hostnames, PIDs or filesystem paths (the same privacy invariant as `lock.stolen`, §6.4.3 step 8), and `name` is a bare stream basename. The invariant is pinned by `T-LOCK-2`.

`repoId` = first 16 hex of `sha256(realpath(git common dir))`. Linked worktrees share a store. Moving a repository changes its `repoId`; cache, evidence and trust approvals reset (documented consequence). Directories are created 0700, files 0600. Committed configuration (`.agentkit/config.yml`) is the only agentkit file inside a repository.

### 6.2 Log record

```ts
interface LogRecord {
  v: 1; stream: string; seq: number; ts: string;
  prev: Hash | 'genesis';              // genesis at seq 0
  type: string; data: JsonValue;
  hash: Hash;                          // hash of canonical record without `hash`
}
```

- Each line is the canonical JSON of the full record, terminated by `\n`.
- Verification parses the line, removes `hash`, re-canonicalizes, recomputes. File key order never matters.
- **Spill rule:** if the canonical line would exceed **3800 bytes**, `data` is replaced by `{ "$blob": Hash, "bytes": n }` and the blob is written (and renamed into place) **before** the record is appended. Orphan blobs are harmless and garbage-collected with their streams.
- Schemas SHOULD cap lists (≤ 50 entries plus `count` and digest) so spills are rare.
- Record types: `stream.open`, `stream.continued`, `log.recovered`, `lock.stolen`, `event`, `decision`, `check.result`, `gate.result`, `stream.end`. Ledger types: `checkpoint`, `stream.quarantined`, `stream.pruned`. Trust type: `trust.record`.
- Unknown `v` or unknown record schema → `record-invalid`.

### 6.3 Streams and segments

One stream per session. `streamFor(session)` resolves, under the stream lock, to the highest non-corrupt segment `<session>[~n]`. The ledger is a stream named `_ledger` (per repo) and trust is `_trust` (user level); both use the same writer.

### 6.4 Locking

Hand-written (budget ~200 lines including the mutex protocol and the filesystem probe); do not use a library that relies on mtime heartbeats. The state directory MUST be on a local filesystem within a single PID namespace (`doctor` warns on network filesystems, best effort).

**Portability statement (read first).** POSIX provides no compare-and-rename: a path-based `rename` cannot be made conditional on "the directory at this path is still the instance I inspected". Linux `renameat2` and macOS `renamex_np` do not provide that either, and Node does not expose them. This protocol therefore does **not** claim to be race-free against an owner that is misclassified as dead. It guarantees mutual exclusion **under three stated assumptions** (§6.4.6), **detects** violations after the fact where it cannot prevent them, **aborts rather than guesses** whenever ownership cannot be established, and **aborts every acquisition** when the filesystem probe (§6.4.3 step 0) shows that the semantics it needs are not available. Where the invariant cannot be established, the tool does not claim mutual exclusion; it fails the acquisition.

#### 6.4.1 Objects and identity

- **Lock instance:** directory `<name>.lock/` (`P`) containing `owner.json`. An instance is identified by its directory identity `(dev, ino)` (`lstat` in bigint mode) **and** the `nonce` in `owner.json`. Two inspections denote the same instance only if both match.
- **Lock mutex:** directory `<name>.mutex/` (`M`) with its own `owner.json`, created with the same temp-directory + `rename` scheme. **`M` serializes every operation that creates or takes over `P` on behalf of a contender: ordinary acquisition and takeover alike.** It is held for milliseconds, never during a critical section, and never while waiting for `P`; it is never taken over automatically. A holder releases its own verified instance of `P` without `M` (release only ever removes the releaser's own, verified instance). The rule "never hold two locks" counts lock *names* (stream, ledger, trust); `M` belongs to the protocol of one name.
- **Private names:** `<name>.lock.tmp-<nonce>`, `<name>.lock.stale-<nonce>`, `<name>.lock.released-<nonce>`, `<name>.mutex.tmp-<nonce>`, `<name>.mutex.released-<nonce>`, `*.forced-<nonce>`. Leftover temp, stale, released and forced directories older than 60 s are removed lazily (they are not locks).
- A lock or mutex directory is **never** created empty and never deleted in place: creation is temp-directory + `rename`, and release is `rename` followed by deletion, so no process can observe one without `owner.json` except through external interference (which classifies as `ambiguous`).

```ts
type ProcIdentity =
  | { kind: 'linux';  bootId: string; startTicks: string }  // /proc/sys/kernel/random/boot_id + field 22 of /proc/<pid>/stat
  | { kind: 'darwin'; startMs: number };                     // recorded as Date.now() - process.uptime()*1000; EXPERIMENTAL (E5)
interface LockOwner {
  pid: number; host: string; pidNs?: string;                 // pidNs = readlink /proc/self/ns/pid (Linux)
  identity: ProcIdentity | null; createdAt: string; nonce: string;   // createdAt is diagnostic only
}
type OwnerLiveness = 'live' | 'dead' | 'pid-reused' | 'foreign' | 'ambiguous';
interface LockInstance { dev: bigint; ino: bigint; nonce: string; ownerBytesDigest: Hash }
type LockFailure = 'lock-held' | 'lock-held-foreign' | 'lock-ambiguous' | 'lock-reentrant'
                 | 'lock-mutex-blocked' | 'lock-takeover-conflict' | 'lock-ownership-unverified'
                 | 'lock-fs-error';                           // acquisition failures: no critical section entered
type LockViolation = 'lock-violation' | 'lock-lost';          // post-hoc detections (a writer may already have run)
```

#### 6.4.2 Liveness classification (`ownerLiveness`)

**Age is never a criterion.** `createdAt` is diagnostic only (`doctor` reports locks whose live owner has held them for more than 60 s). The same classification applies to owners of `P` and of `M`. Evaluated top to bottom:

| Condition | Result | Action |
|---|---|---|
| `owner.json` missing, unparseable or schema-invalid | `ambiguous` | **fail** (`lock-ambiguous`; for `M`: `lock-mutex-blocked`) |
| `host` differs, or `pidNs` differs (when either is present) | `foreign` | **fail** (`lock-held-foreign`); never steal |
| owner `pid` equals our own pid (re-entrancy) | `live` | **fail** (`lock-reentrant`; a bug) |
| `kill(pid, 0)` → `ESRCH` | `dead` | `P`: takeover (§6.4.4). `M`: **fail** (`lock-mutex-blocked`; `M` is never taken over) |
| pid exists (`kill` succeeds or `EPERM`; zombies count as existing) and its identity cannot be read, is of an unexpected format, or the owner's identity is null or of another kind | `ambiguous` | **fail** |
| Linux: identity read and `(bootId, startTicks)` equal | `live` | wait, then **fail** (`lock-held`) after the timeout |
| Linux: identity read and `(bootId, startTicks)` differ | `pid-reused` | `P`: takeover. `M`: **fail** (`lock-mutex-blocked`) |
| macOS: `ps -o lstart= -p <pid>` (`LC_ALL=C`) readable and within 5 s of the recorded start time | `live` | wait, then **fail** |
| macOS: readable but differing by any amount, or unreadable | `ambiguous` | **fail** (**macOS never yields `pid-reused` in V1**) |

Identity is read from `/proc` on Linux; on macOS with `ps`, spawned only on the contended path. Unsupported platforms yield `ambiguous`. `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included. The macOS identity check is an **experiment** (E5): it may only *confirm* liveness (matching within 5 s → `live`; differing or unreadable → `ambiguous`) and never yields `pid-reused`. A macOS owner whose PID was reused or whose identity cannot be read is therefore `ambiguous` and needs `log unlock`; it is never taken over automatically. Acquisition timeout in hook context: 250 ms with jitter (CLI commands: 5 s); while waiting, a contender re-inspects about every 10–50 ms.

#### 6.4.3 Acquire (every acquisition, including takeover)

0. **Filesystem probe** (run by `init` and `doctor`, and on the first acquisition per state directory, cached for 24 h in the store): in a scratch directory under the state directory, verify that (a) `rename` of a directory onto a **non-empty** directory fails with `ENOTEMPTY`/`EEXIST`; (b) a directory keeps its `(dev, ino)` across `rename`; (c) `mkdir` of an existing directory fails with `EEXIST`; (d) `lstat` after `rename` reflects the new state immediately. Any failure → **abort every acquisition** with `lock-fs-error`; `doctor` reports "mutual exclusion is not available on this filesystem". The probe cannot prove atomicity under concurrency; it rules out filesystems that visibly lack the semantics.
1. Create `T = <name>.lock.tmp-<nonce>/` containing `owner.json`; record `myIno = lstat(T).ino`. `T` is created **once** per acquisition attempt, kept while waiting or taking over, reused by every later `rename(T, P)`, and removed on any abort.
2. **Take `M`:** create `<name>.mutex.tmp-<nonce>/owner.json` (once per attempt; reused across retries) and `rename` it to `M`. Success → step 3. `ENOTEMPTY`/`EEXIST` → classify `M`'s owner (§6.4.2): `live` → wait and retry step 2 until the timeout, then fail `lock-held`; `foreign` → fail `lock-held-foreign`; `dead`, `pid-reused` or `ambiguous` → fail `lock-mutex-blocked` (**`M` is never taken over automatically**; `log unlock` is the remedy). Any other error → abort `lock-fs-error`.
3. **S1 — inspect `P` while holding `M`:** `s1 = lstat(P)`; read `owner.json`; `s2 = lstat(P)`; require `s1` and `s2` to agree on `(dev, ino)` (otherwise repeat). Then:
   - `ENOENT` (no lock) → step 5.
   - present: capture `inst = {dev, ino, nonce, ownerBytesDigest}` and classify. `live` → **release `M`**, wait (10–50 ms with jitter) and return to step 2 until the timeout, then fail `lock-held` (or `lock-reentrant`). `foreign` or `ambiguous` → release `M` and fail. `dead` or `pid-reused` → step 4.
4. **Takeover (S2–S4), still holding `M`:**
   - **S2 — revalidate immediately before takeover.** Verify that we still own `M` (identity + nonce). `lstat(P)` must exist with `(dev, ino) = inst.(dev, ino)`; the bytes of `P/owner.json` must hash to `inst.ownerBytesDigest` (hence the same nonce); `ownerLiveness` re-run now must still give `dead`/`pid-reused`. Any difference → release `M` and return to step 2 **without taking anything over**.
   - **S3 — move the instance:** `rename(P, <name>.lock.stale-<nonce2>)`. `ENOENT` → go to step 5. Other errors → release `M` and abort `lock-fs-error`.
   - **S4 — verify what was moved:** `lstat(stale)` must have identity `inst.(dev, ino)` and its `owner.json` must carry `inst.nonce`. If not (we moved an instance we did not inspect; possible only if an assumption in §6.4.6 was violated or a non-conforming process interfered): attempt `rename(stale, P)` (succeeds only if `P` is absent), flag `lock-takeover-conflict` (store failure; `doctor` flag; stderr message), release `M` and **abort acquisition**. The critical section is never entered.
5. **Create `P`:** verify that we still own `M`, then `rename(T, P)`. Success → step 6. `ENOTEMPTY`/`EEXIST` (a lock appeared without `M`: a non-conforming process) → release `M` and return to step 2.
6. **Verify ownership after acquisition (mandatory before the critical section):** `lstat(P)` must have the identity of `T` (`myIno`), `P/owner.json` must carry our nonce, and a second `lstat(P)` must agree. Otherwise **abort** with `lock-ownership-unverified`, release `M`, and do **not** rename or remove `P` (it is not ours).
7. **Release `M`** (verify identity + nonce, `rename` to `<name>.mutex.released-<nonce>`, delete). If verification fails (someone forced the mutex), report `lock-lost` for `M` and continue; `P` is already verified ours.
8. Enter the critical section. If step 4 ran, append `lock.stolen {reason: 'owner-dead' | 'pid-reused', ownerAgeMs}` to the protected stream or ledger (no host or PID) and remove the stale directory lazily.

#### 6.4.4 Why ordinary acquisition cannot interleave with S2–S4

Ordinary acquisition and takeover are the same procedure: both create `P` only while holding `M`. While a contender is between S2 and S4 (or between S3 and step 5, when `P` is briefly absent) it holds `M`, so no other conforming process can create, take over or replace `P`; it waits at step 2 and reports the mutex as busy. The only process that can remove or replace `P` in that window is the owner releasing its own verified instance (not a conforming third party) or a non-conforming process, both of which S2, S4 and step 6 detect. Consequently, even when liveness is misclassified (assumption A1 below), a **third party's** newly acquired lock cannot be renamed away by a contender; only the misclassified owner can be overlapped, and its fences detect that (§6.4.5).

#### 6.4.5 Release and fencing

- **Release:** (R1) verify ownership as in step 6; if the lock is not ours, do not touch `P` and report `lock-lost`. (R2) `rename(P, <name>.lock.released-<nonce>)`, then verify the moved directory has our identity and nonce; if it does not, attempt `rename(released, P)` if `P` is absent and report `lock-violation`. (R3) Delete the released directory (best effort). Release does not take `M`.
- **Fencing during the critical section** (also §6.5): immediately before the append `write`, re-verify ownership (identity + nonce); on failure do **not** write and report `lock-lost`. After the write, `fstat` the file: the size must equal `size0 + bytes written`, and ownership must still verify. Any failure means writers may have overlapped: report `lock-violation` (store failure; the stream is flagged for `verify`; the chain will show any fork). These checks **narrow and detect**; they do not make the window zero.
- `agentkit log unlock <name>` is the only way to clear a `foreign` or `ambiguous` lock, a stuck mutex, or a hung live holder (after the human stops it). It requires a TTY, prints the owner records of the lock and the mutex, asks for confirmation, renames both to `*.forced-<nonce>`, then acquires normally and appends `lock.stolen {reason: 'forced'}`.
- **A process MUST NOT hold two locks (names) at once.**

#### 6.4.6 Invariant, assumptions and limits

**Invariant:** two writers never occupy the same stream's critical section simultaneously.

It holds **provided**:
- **(A1) Sound liveness of `P` owners.** `dead` and `pid-reused` are never reported for a live owner. `ESRCH` is sound in a single PID namespace (zombies count as alive); Linux `pid-reused` relies on exact kernel-provided `(bootId, startTicks)`; macOS never yields `pid-reused` (§6.4.2).
- **(A2) Serialization.** Every creation and takeover of `P`, and every forced unlock, is serialized by `M`; `M` is never taken over automatically; releases are performed only by the verified owner of the instance.
- **(A3) Filesystem semantics.** The filesystem provides atomic directory `rename` that fails onto a non-empty target, and consistent `lstat`/read after `rename` (local POSIX filesystems do; the probe rules out filesystems that visibly do not; network and exotic filesystems are unsupported).

Under these assumptions there is at most one live instance of `P` at any time, created under `M`, taken over only after revalidation under `M`, and removed only by its verified owner or by a takeover of a dead owner's instance. A contender can never rename or remove a newly acquired lock of another process.

**Limits (stated, not hidden):**
- If (A1) fails, a live owner can be overlapped by a contender that takes over its still-held instance (S2 and S4 cannot detect it, because the instance matches what was inspected). The protocol cannot prevent that; the owner's pre-write fence (it does not write once ownership is lost), the post-write size check, `lock-lost`/`lock-violation` reporting and chain verification **detect** it. Because acquisitions are serialized by `M`, a *third party's* lock is not exposed to this failure.
- If `M` is held by a process that dies, **all** acquisitions of that lock name fail with `lock-mutex-blocked` until `log unlock` (hooks degrade to `audit-unavailable`; verdicts are unchanged). The `M` window is milliseconds; this trades availability for the stronger invariant.
- A zombie owner is treated as live until reaped. A crashed owner on macOS (or a Linux owner whose `/proc` identity is unreadable) needs `log unlock`.
- The post-write size check is detection, not prevention.
- On a filesystem where the probe fails, there is **no** mutual exclusion and the tool does not pretend otherwise: every acquisition aborts.

### 6.5 Append algorithm

1. Resolve stream, acquire stream lock (acquisition failure is a store failure; §6.4, §12.3).
2. Read the tail: find the last `\n` scanning backwards.
3. If bytes follow the last newline → **tail recovery** (§6.6).
4. Parse and verify only the last line (own hash, `seq`); derive `prev`, `seq+1`. If the last complete line is invalid → **quarantine** (§6.9), not truncation.
5. Build the record; apply spill rule. Immediately before writing, re-verify lock ownership (§6.4.5; on failure do not write) and record `size0 = fstat(fd).size`. `writeSync` the full line in one call (handle short writes). After the write, `fstat` size must equal `size0` plus the bytes written, and ownership must still verify; otherwise report `lock-violation` (a possibly overlapping writer).
6. Release the lock (verify, rename, verify, delete; §6.4.5). Do not `fsync` per event.

### 6.6 Tail recovery (crash-safe)

Only under the stream lock, so a live appender cannot be mistaken for a torn write.
1. Bytes after the last `\n` (including NUL-filled tails) are a torn tail.
2. `ftruncate` to the offset after the last newline; `fsync` the file.
3. Append `log.recovered` with `{discardedBytes, lastValidSeq, cause: 'torn-tail' | 'nul-tail'}`. Never store the discarded content or a hash of it.
4. Crash between truncate and the recovery record is acceptable (a torn tail was never durable); recovery is idempotent.

### 6.7 Ledger and checkpoints

- A checkpoint `{stream, seq, head}` is appended to the ledger at: `turn.end`, `commit.pre` gate, `doctor`, and `stream.end`.
- **Ordering:** `fsync` the stream file first, then append to the ledger, then `fsync` the ledger. (Never the reverse: the ledger must not promise records the stream could lose.) No nested locks: finish and release the stream lock before taking the ledger lock.
- The ledger is itself a chained stream. Its tail truncation is undetectable in V1 (nothing above it). An optional manual anchor (`doctor --print-anchor`) prints the ledger head for external recording; building anything on it is post-V1.

### 6.8 Verification and ancestry

**Rule:** a record is trusted only if (a) the whole chain below it is verified **and** (b) no trusted ledger checkpoint contradicts it.

Two independent facts are computed, then combined:
- **(A) Chain validity** of the stream bytes: a property of the file contents alone. It is the **only** thing the `VerifiedPrefix` cache records.
- **(B) Agreement with trusted ledger checkpoints:** recomputed on every verification from the current ledger and **never cached**. A checkpoint added after the cache was built is therefore always checked.

`verifyLedger()` runs first, in full (the ledger is small). Its trusted prefix yields `cps`: the map `seq → head` of trusted checkpoint entries for this stream. If several entries exist for one `seq`, every one of them must match the stream; any disagreement fails the check below.

`verifyStream(stream)`:
1. Open the file; `fstat` → `size`; `limit` = offset just after the last `\n` within `size`. Bytes beyond `limit` are a pending tail: never read, never trusted.
2. **Choose the resume point.** If a cache entry exists with equal `fileId` and `verifierVersion` and `byteLength ≤ limit`, do a **prefix pass** over bytes `[0, byteLength)`: stream them once, feeding a SHA-256 hasher, counting newlines, and capturing the raw bytes of every line whose 0-based index `k` is a key of `cps` with `k ≤ cache.seq`. (Line index equals `seq`: the earlier full verification established consecutive `seq` values from 0, and every line is a record.) No other line is parsed.
   - If the final digest differs from `prefixSha256`, discard the cache and do a **full walk** from genesis (step 3 from the start).
   - Otherwise the prefix is byte-identical to content whose chain was fully verified, so (A) holds for `[0, cache.seq]`. Check **every** captured checkpoint line: parse it, recompute its hash, require `seq == k` and `hash == cps[k]`. A failure is anomaly `checkpoint-mismatch` at `k`. Continue the walk at `cache.seq + 1` with `prev = cache.head` and the same hasher.
3. **Walk** records from the resume point to `limit`: parse each line; require the next `seq`, `prev` equal to the previous hash, a valid recomputed hash and a valid schema; feed the bytes to the hasher; when `seq ∈ cps`, compare its hash with `cps[seq]` inline (mismatch → `checkpoint-mismatch`). The **first chain anomaly** (`fork` = duplicate `seq`, `broken-link`, `bad-hash`, `bad-schema`, `seq-gap`) stops the walk.
4. If the walk reached `limit` with no chain anomaly, let `lastSeq` be its final `seq`. Every checkpoint with `seq > lastSeq` is `checkpoint-truncated` (state `truncated`; not reusable in the default profile).
5. **Combine:** `trustedThroughSeq` = (earliest anomaly `atSeq`) − 1 over chain and checkpoint anomalies (for `checkpoint-truncated`: `lastSeq`). All later records are untrusted regardless of later validity.
6. **Cache write:** if (A) held through `limit` (no *chain* anomaly), write `VerifiedPrefix {seq: lastSeq, head, byteLength: limit, prefixSha256: <hasher digest>}` via temp file + rename, **even when (B) reported a checkpoint anomaly**, because the cache states only chain validity. Never write it after a chain anomaly.
7. Ledger entries after the **ledger's own** first anomaly are not in `cps`; the stream is then `anchor: 'chain-only'` (strict profile refuses it; `doctor` flags it).

Cost with a warm cache: one streaming read of the prefix (hashing only) plus parsing `|checkpoint lines inside the prefix| + |suffix records|` lines. A warm cache MUST yield exactly the same `StreamVerification` as a cold full walk (apart from `resumedFromSeq`); this equivalence is a mandatory property test (§15.2).

```ts
interface StreamVerification {
  stream: string;
  state: 'verified' | 'prefix-only' | 'truncated' | 'corrupt';
  trustedThroughSeq: number; recordCount: number;
  anomaly?: { kind: 'fork'|'broken-link'|'bad-hash'|'bad-schema'|'seq-gap'
                  | 'checkpoint-mismatch'|'checkpoint-truncated';
              atSeq: number; byteOffset: number; branchHeads?: [Hash, Hash] };
  anchor: 'ledger-checkpoint' | 'chain-only';
  resumedFromSeq?: number;
}
// Records chain validity ONLY. Never records checkpoint outcomes; checkpoints are re-checked on every verification.
interface VerifiedPrefix {
  stream: string; fileId: string; seq: number; head: Hash;
  byteLength: number; prefixSha256: Hash; verifierVersion: number; verifiedAt: string;
}
```

The verifier is read-only and never repairs. A gate considers candidate streams for the repo newest-first (cap 5); each MUST verify before any of its records is used. An unverifiable stream is skipped with a recorded reason. The ledger is verified in full each time (it is small); if it grows beyond 50 MB, ledger rotation becomes an experiment (§18).

### 6.9 Quarantine and repair (explicit command only)

`agentkit log repair <stream>`, idempotent and safe to re-run after a crash at any step:
1. Append `stream.quarantined {stream, file, lastTrustedSeq, lastTrustedHead, reason, forkSeq?, branchHeads?, replacement}` to the ledger **first**.
2. Rename the stream file byte-for-byte to `<id>.corrupt-<ts>`. Corrupt files are exempt from pruning.
3. The replacement segment `<session>~<n>` starts with `stream.continued {previous: {file, lastTrustedSeq, lastTrustedHead, reason}}` (created lazily from the ledger entry if missing).

No code path deletes or rewrites a quarantined file. A complete but invalid last line found during append triggers quarantine, never truncation.

### 6.10 Retention

Streams: 30 days by default; pruning removes whole streams and first appends `stream.pruned` to the ledger. Raw captures: 24 hours. Blobs unreferenced by retained streams are removed. A missing stream without a `stream.pruned` entry is reported as `stream-missing` (informational).

---

## 7. Tree identity and snapshots (`store`)

### 7.1 Identity kinds

```ts
interface TreeIdentity { kind: 'worktree-raw' | 'index-tree'; algo: 'sha1' | 'sha256'; oid: string }
```

| Kind | Includes | Excludes |
|---|---|---|
| `worktree-raw` | Every selected path: path bytes, mode class (`100644`, `100755`, `120000`), raw content oid. Regular files and symlink targets are hashed. Gitlinks (`160000`) record the index oid. Committed config and agent config files are included. | `.git`; ignored untracked files; contents of submodules and nested repos; missing files; special files (FIFO, socket); anything outside the root |
| `index-tree` | Stage-0 index entries (path, mode, oid, gitlink oid) from `git write-tree` on the effective index | Unstaged and untracked content. Fails with `unmerged` if any entry is unmerged. |

The identity has **no tool-specific exclusions**. Selected set = index paths (all stages) ∪ untracked non-ignored paths, minus missing and special files. A file `worktree-raw` is built from raw bytes with no filters or normalization; its oid will not equal `HEAD^{tree}` under autocrlf or filters, and identities of different kinds are never compared.

### 7.2 Hardened Git helper (single entry point)

All Git invocations go through one helper in `store`:
- Allowed subcommands (whitelist enforced in code): `rev-parse`, `ls-files`, `update-index --index-info`, `write-tree --missing-ok`, `diff-tree --name-only`, `config --get`, `cat-file blob <oid>` (only the `blob` object type with a single object id: exactly 40 or 64 lowercase hex characters, validated before spawning; `--batch`, `--batch-check`, `--filters`, `--textconv`, `-p`, `-t` and non-blob/tree/commit/tag objects are refused; all other §7.2 hardening applies).
- Always `-c core.fsmonitor=false -c core.hooksPath=/dev/null`; env `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`. (`core.hooksPath=/dev/null` is required because `git update-index` runs `post-index-change` hooks unless `core.hooksPath` is redirected; the sentinel script proved those hooks can fire.)
- Strip all inherited `GIT_*` variables except an explicit allowlist: `GIT_INDEX_FILE`, only in Git-hook context.
- **Never** run `git add`, `git status`, `git diff`, `git diff-files`, `ls-files -m`, `checkout-index` or anything that can invoke clean filters or an fsmonitor hook. (A repository's `.git/config` and `.gitattributes` are writable by the agent; both can execute programs.)
- `GIT_INDEX_FILE` MUST NOT leak into child check processes.
- Every call has a timeout.

### 7.3 Algorithm

1. `rev-parse` for toplevel, common dir, git dir, object format (`sha1`/`sha256`).
2. `L1`: `ls-files -z -s` (tracked, with stages) ∪ `ls-files -z -o --exclude-standard` (untracked).
3. For each regular file: `lstat`; open; `fstat`; read fully; `fstat`; `lstat` again. Compare device, inode, size, mtime, ctime; retry the file up to twice on change. Blob oid = `algo("blob <len>\0" + bytes)` computed in Node. Symlinks: mode `120000`, blob of the link target. Executable bit from `stat` (index mode for tracked files if `core.fileMode` is false). Unmerged paths are hashed once from the working-tree content.
4. Mark files whose mtime/ctime is within 2 s of snapshot start as **racy**.
5. Build the tree: feed entries to a temporary index with `update-index --index-info -z`, then `write-tree --missing-ok`. No blobs are written; only small tree objects.
6. **Verification pass:** re-enumerate (`L2`), require `L1 = L2` (paths and modes), `lstat` all files, re-read changed or racy files and compare **content digests**. A touched mtime with identical content is accepted.
7. If a real change is found, retry the whole snapshot (≤ 2 retries, 50 ms apart); then mark `unstable`.

### 7.4 Metadata

```ts
interface Consistency { state: 'stable'|'unstable'; passes: number; retries: number;
                        racyFiles: number; changedPaths: string[] /* ≤ 20 */ }
interface SnapshotMeta {
  selection: { ignoreDigest?: Hash; trackedCount: number; untrackedCount: number };
  coverage: { submodules: 'none'|'gitlink-only'; nestedRepos: string[];
              partialPaths: string[] /* ≤ 20 */; sparse: boolean;
              moved?: string[] /* omitted when empty */ };
  flags: { conflicted: boolean; operation?: 'merge'|'rebase'|'cherry-pick'|'bisect' };
  consistency: Consistency;
  stagedMatchesWorktree?: true | { differs: string[] /* ≤ 20 */ };
}
interface TreeSnapshot { identity: TreeIdentity; meta: SnapshotMeta }
```

- **Content identity** = `identity.oid`. **Selection metadata** = `ignoreDigest` (diagnostic only; digest of `.git/info/exclude`, the global excludes file and tracked `.gitignore` oids). **Completeness** = coverage + flags + consistency. Reuse depends on identity equality plus completeness; never on `ignoreDigest`.
- Submodules: record gitlink oids only (`gitlink-only`), plus `moved?: string[]` (omitted when empty): the sorted tracked gitlink paths (mode `160000`) whose hardened `git -C <path> rev-parse HEAD` differs from the index gitlink oid **or cannot be resolved** (missing/corrupt submodule gitdir, `rev-parse` failure). Recursion is out of scope. Nested untracked repos stay in `nestedRepos` only (no index entry ⇒ no comparison); "Nested repos are treated the same" means gitlink-oid-only, no recursion. Moving the submodule HEAD does **not** change `identity.oid` (the gitlink pointer oid from the index, §7.1/§7.3 step 5); `moved` is a coverage label only. Default policy: warn; strict profile: fail — that warn/fail policy belongs to §12 profiles.
- Unmerged entries set `flags.conflicted`; the gate never reports `satisfied` for a conflicted tree; `index-tree` fails with `unmerged`. In-progress operations are detected from gitdir files (`MERGE_HEAD`, `rebase-merge/`, `CHERRY_PICK_HEAD`, `BISECT_LOG`).
- Sparse checkouts and skip-worktree entries are unsupported: `coverage.sparse = true`, never read as deletions.
- Pre-commit: subject kind `index-tree` from the inherited `GIT_INDEX_FILE`. `stagedMatchesWorktree` is `true` only if every tracked path's index blob oid equals its raw worktree oid (exact), otherwise `'differs'` (unstaged edits **or** filter/eol normalization) with the path list; the report warns that checks ran on the working tree.
- Ignored inputs a check depends on (e.g. `.env.test`) are declared as `extraInputs` (§8.1), not added to identity.

### 7.5 Guarantees and limits

"Stable" means no change was *observed*, not that the tree was frozen. Not detected: atomic changes between passes that restore size/mtime/ctime, writes after a file's last read, network-filesystem attribute caching, memory-mapped writers that skip timestamps, ignored files. Evidence-grade snapshots are taken only where the agent is paused (blocking hooks), at pre-commit, or on manual runs.

---

## 8. Execution context, evidence and validity

### 8.1 Execution parts and `execKey`

```ts
interface ExecParts {
  runnerSchema: number;      // agentkit runner semantics; bump only on semantic change
  definition: Hash;          // digest of canonical CheckDefinition (argv template, cwd, flags, env declarations,
                             //   resolved script bodies for package-manager script invocations)
  cwd: string;               // repo-relative, POSIX
  toolchain: Hash;           // digest of versions of the tools the check DECLARES
  env: Hash;                 // digest of HMAC'd env.affects values + env.requires presence booleans
  extraInputs: Hash;         // HMAC'd digests of declared extra input files
  platform: string;          // e.g. "linux-x64"
}
interface ExecutionContext {
  execKey: Hash;             // hash(ExecParts)
  parts: ExecParts;
  declaredToolchain: Record<string, string>;   // name → first --version line, ≤ 80 chars, redacted
  probed?: Record<string, string>;             // debug only; NOT keyed
}
```

| Field | In `execKey` | Role |
|---|---|---|
| `runnerSchema`, `definition`, `cwd`, `toolchain`, `env`, `extraInputs`, `platform` | yes | execution compatibility |
| `probed`, timeout, concurrency, label, profile, volatile TTL, session, agent | no | cosmetic or acceptability |

- Only tools a check **declares** enter its `toolchain` (runners supply defaults, e.g. `node`+`pnpm`, `java`+`mvn`), so upgrading `mvn` cannot invalidate a `tsc` check. An undeclared dependency is invisible (documented limitation).
- Fingerprints are **store-local** (HMAC with the store salt). Linked worktrees share a store and therefore evidence; separate clones share nothing. Cross-clone sharing is not a goal.
- Secret-named variables (key, token, secret, password, credential, auth) are rejected in `env.affects`; credential-like values trigger a warning to use `requires` instead.

### 8.2 Evidence

```ts
interface CheckEvidence {
  v: 1; id: string; checkId: string; attempt: number;
  status: 'passed' | 'failed' | 'skipped' | 'error';
  reason?: 'not-applicable'|'policy'|'budget'|'tool-missing'|'timeout'|'crash'|'tree-unstable';
  treeBefore: TreeSnapshot; treeAfter: TreeSnapshot;
  stable: boolean;            // identities equal AND both snapshots consistency 'stable'
  mutatedTree: boolean;
  exec: ExecutionContext;
  selection?: { method: 'native-related'|'convention'|'module'|'full'; paths: string[] /* ≤ 50 */; count: number };
  startedAt: string; durationMs: number; exitCode?: number; signal?: string;
  output?: { sha256: Hash; bytes: number; truncated: boolean };
  flaky?: boolean; volatile?: boolean;
}
```

Evidence applies to `treeBefore`. Verifiers (read-only checks) require `treeBefore == treeAfter` and both stable. **Fixers** (`mutates: true`, e.g. formatters) never satisfy a requirement; their records are for audit, and a read-only verifier run afterwards produces evidence.

### 8.3 Validity: three layers

- **Integrity:** the record is trustworthy as a record (chain, fork, corruption, schema; §6.8).
- **Compatibility:** the result applies to this subject: tree identity equality and `execKey` equality.
- **Acceptability:** the result is good enough *now*, split into **quality** (policy-independent defects of the evidence) and **policy** (current requirements).

```ts
type IntegrityFailure = 'log-forked' | 'log-corrupt' | 'log-truncated' | 'record-invalid';
type QualityFailure   = 'unstable-snapshot' | 'unmerged-paths' | 'no-verdict';   // no-verdict = error|skipped
type PolicyFailure    = 'failed' | 'missing' | 'insufficient-coverage' | 'partial-tree'
                      | 'sparse-checkout' | 'volatile-expired';
interface ReuseVerdict {
  integrity: { ok: true; anchor: 'ledger-checkpoint' | 'chain-only' }
           | { ok: false; reason: IntegrityFailure };
  compatibility: { ok: true }
               | { ok: false; reason: 'stale-tree' | 'exec-mismatch'; parts?: (keyof ExecParts)[] };
  acceptability: { ok: true }
               | { ok: false; category: 'quality' | 'policy'; reason: QualityFailure | PolicyFailure };
}
interface Requirement { checkId: string; minCoverage: 'related'|'module'|'full'; allowPartialTree: boolean }
interface GateResult {
  subject: TreeSnapshot; policyDigest: Hash; requirementsDigest: Hash;
  items: Record<string, ReuseVerdict & { evidenceId?: string }>;
  verdict: 'satisfied' | 'unsatisfied' | 'unverified';
}
```

Evaluation order: integrity → compatibility → quality → policy; report the first failure and keep all layer results. **Gate verdict:** `unsatisfied` if any requirement is `failed`; otherwise `unverified` if any requirement is not acceptable; otherwise `satisfied`.

- Reusable results are `passed` or `failed` only, from verified, stable runs. `error` and `skipped` are never reused. A fresh `failed` is reused (this is what stops loops).
- Coverage rank: `related < module < full`. A `related` result never satisfies a `full` requirement.
- Checks declared `volatile` (depending on external state) expire after 10 minutes by default.
- **Policy changes recompute the gate; they do not re-run checks.** Each stored `GateResult` records the `policyDigest` (over requirements, profile and built-in ruleset version, computed by the pipeline from `EffectivePolicy`).

---

## 9. Verification engine (`modules/verify`)

### 9.1 Configuration (committed, `.agentkit/config.yml`, validated with Zod)

```yaml
version: 1
profile: default            # default | strict
checks:
  typecheck:
    run: [pnpm, exec, tsc, --noEmit]
    cwd: .
    on: [stop, commit]       # tiers: edit | stop | commit
    mutates: false
    tools: [node, pnpm]
    env: { affects: [NODE_ENV], requires: [], pass: [] }
    inputs: []               # extraInputs (ignored files the check depends on)
    when: { paths: ["**/*.ts"] }
    timeoutMs: 120000
    volatile: false
  unit:
    run: [pnpm, test]
    on: [stop, commit]
requirements:
  completion:
    - { check: typecheck, minCoverage: full }
    - { check: unit, minCoverage: related }
protected:
  paths: []                  # additions to the built-in protected set
```

- **Only checks listed in config run.** `init` may *suggest* checks from manifests (Node `package.json` scripts, Maven/Gradle wrappers); the maintainer reviews and commits them. Nothing is discovered and executed at runtime.
- Trust subject = digest of the **resolved check set** (each check's `definition` digest, including resolved script bodies for `npm|pnpm|yarn run <script>` forms). Makefile targets and similar indirection are trusted by invocation only.

### 9.2 Runner

- Spawn without a shell (`argv` array), process group, hard timeout, output captured with a cap (default 1 MB; stored as a blob, with a redacted capped excerpt for reports).
- Environment: **allowlist** (`PATH`, `HOME`, `LANG`, `TZ`, `CI`, plus declared `pass`, `affects`, `requires`). `GIT_*` variables are removed.
- Snapshot before and after (§7); `mutatedTree` set if a read-only check changed the tree (also emitted as a finding).
- Statuses: `passed`, `failed`, `skipped` (with reason: `not-applicable`|`policy`|`budget`), `error` (`tool-missing`|`timeout`|`crash`|`tree-unstable`). `error` is never collapsed into `skipped` or `passed`.
- Process concurrency ≤ half the cores; an in-flight lock per (check, execKey) prevents duplicate concurrent runs.

### 9.3 Tiers and selection

- `edit`: cheap per-file checks (format-check, lint) on the edited paths, after tool use.
- `stop`: the completion gate at turn end.
- `commit`: the pre-commit gate.

Test selection layers: (1) the stack's native "related tests" command where available (verify specific flags at implementation time); (2) convention maps (source ↔ adjacent test; JVM `src/main` ↔ `src/test` by package); (3) module/workspace level; (4) full suite. Evidence records which method was used.

### 9.4 Loop control (derived from the log, no mutable counters)

- Respect `event.continuation`.
- Block at most `maxBlocks` (default 2) times per (session, subject tree) for the same unsatisfied requirement set; afterwards allow with an `UNVERIFIED`/`UNRESOLVED` label.
- Identical failing results on an unchanged tree are reused, not re-run.
- A failed test is re-run once to detect flakiness; differing results mark `flaky: true` and do not block.
- Environment failures (tool missing, service down) are `error`, report non-blocking, and are labelled `unverified`.

### 9.5 Reports to the agent

Short, structured, ≤ 2000 characters by default. Failure excerpts are redacted, ANSI-stripped, truncated (≤ 40 lines) and presented as quoted, untrusted data. Reports never change verdicts. Content from files and tool output is treated as potentially prompt-injecting.

---

## 10. Guard, policy and trust (`modules/guard`)

### 10.1 Rules

```ts
interface Rule {
  id: string; class: 'prevent' | 'detect' | 'verify';
  appliesTo: EventKind[]; evaluate(ctx: RuleContext): Finding | null;
}
```

Matchers are exact tokens, globs and parsed shell-word structure. **No user-supplied regular expressions.** Built-in patterns MUST be linear-time, anchored, and fuzz-tested with size caps. Inputs over 64 KB of command text are `high` risk and denied.

Built-in V1 rules (all configurable by profile):
- **Protected paths** (prevent): agent and hook configs (`.claude/`, `.cursor/`, `.codex/`, `.gemini/`, `opencode.json`), `.git/config`, `.git/hooks/`, `.agentkit/` policy files, the state directory, plus configured additions.
- **Dangerous commands** (prevent): recursive deletes outside scratch paths, force-push, hard reset (ask), pipe-to-shell downloads, privilege escalation, `--no-verify` / `git commit -n`, bulk permission changes.
- **Sensitive reads** (prevent): credential directories and secret files (ask or deny by profile).
- **Tamper detection** (detect, at `session.start`, `turn.end`, `doctor`): agent hook configs and committed project hook configs compared against their approved digest (trust subject `agent-config`).
- **Shortcut detection** (detect, at `turn.end` and `commit.pre`): in the diff, added skips/disables (`.skip(`, `xit(`, `@Disabled`, `@Ignore`, `pytest.mark.skip`, `|| true`, `--passWithNoTests`, `eslint-disable`, `@ts-ignore`, `@ts-nocheck`), deleted or emptied test files, net-removed assertions in test files, and weakened check configuration. Findings are `warn` by default.

### 10.2 Trust

Schema defines types; store persists; guard owns decisions; the CLI owns prompting; the pipeline passes the resulting data to `verify`.

```ts
type TrustSubject =
  | { kind: 'check-set';    repoId: string; digest: Hash }                // resolved check definitions
  | { kind: 'agent-config'; agent: AgentId; path: string; digest: Hash }
  | { kind: 'skill';        id: string; digest: Hash };                    // reserved for post-V1
interface TrustRecord { v: 1; subject: TrustSubject; decision: 'approved' | 'revoked'; at: string;
                        via: 'tty-prompt' | 'cli-flag' }
type TrustDecision =
  | { state: 'trusted'; recordSeq: number }
  | { state: 'untrusted'; reason: 'first-seen' | 'changed' | 'revoked'; previous?: Hash };
```

- Trust-on-first-use per (subject, digest). Any change → `untrusted: changed`. Approvals of old digests never apply to new ones.
- Non-interactive contexts (hooks) never prompt and never run untrusted repo-defined commands: `verify` runs only built-in checks, so requirements end `unverified` until a human approves. Guard returns `needs-approval` plus a descriptor; the CLI prompts on a real TTY and appends the record.
- Trust records live in the user-level `_trust` stream. Tampering with that file is detected by the chain.
- Limitation: a same-user agent that obtains a TTY could approve for itself; TTY-only approval reduces, not removes, this.

### 10.3 `doctor`

Reports: hook installation per agent and scope; configured vs verified block signals (§12.6); trust states; hook config digests; launch wrapper status; Node path validity; store permissions; log integrity (`verifyStream` for recent streams and the ledger); lock state (live holders beyond 60 s, `foreign` or `ambiguous` locks, stuck lock mutexes, the filesystem probe result, recorded `lock-takeover-conflict` / `lock-violation` / `lock-lost` events, leftover temporary lock directories); state-directory filesystem warning; unresolved-event invocations recorded in `degraded.log`; degraded-decision counts; raw-capture directory ignore status; `--live` runs the live canary (explicit consent; may consume agent usage).

---

## 11. Adapters, hook entry and fallback

### 11.1 Responsibilities

Adapters own: wire format parse/serialize; config locations and merge semantics; idempotent install/uninstall with backups; capability declaration; translating a `Decision` into native output; static fallback data. Adapters make **no decisions**. Core/pipeline own event semantics, policy, checks, evidence, report content, loop control, trust.

### 11.2 Contract

```ts
type Effect = 'block'|'ask'|'rewrite'|'inject-context'|'feedback-retry'|'notify-only';
interface EventSupport {
  kind: EventKind; native: string; effects: Effect[]; sync: boolean;
  failMode: 'open'|'closed'|'configurable';
  confidence: 'documented'|'observed'|'assumed';
}
interface AdapterCapabilities {
  agent: AgentId; versionRange: string; events: EventSupport[];
  trust: 'none'|'fingerprint'|'review'|'managed';
  configScopes: ('project'|'user'|'managed')[];
  hookTimeoutBehavior: 'blocking'|'non-blocking'|'unknown';
  runsViaShell: boolean;
}
type RuntimeBinding =
  | { kind: 'process-hook';
      parse(raw: unknown, c: ParseCtx): ParseResult;
      respond(d: Decision, c: ParseCtx): { stdout?: string; stderr?: string; exitCode: number } }
  | { kind: 'in-process-plugin'; render(opts: PluginOpts): GeneratedFile[] };
type ParseResult = { ok: true; event: NormalizedEvent } | { ok: false; reason: 'unsupported' | 'malformed' };
interface Adapter {
  id: AgentId;
  capabilities(env: AdapterEnv): Promise<AdapterCapabilities>;
  plan(op: 'install'|'uninstall', o: Opts): Promise<ChangePlan>;     // pure; produces a diff preview
  apply(p: ChangePlan): Promise<ApplyResult>;                          // idempotent, backups
  probe(env: AdapterEnv): Promise<ProbeResult>;                        // doctor / canary
  binding: RuntimeBinding;
  fallback: AdapterFallback;                                           // static data (§11.4)
}
```

- `parse` never throws. Unknown fields are preserved under a namespaced `ext`. Agent and version detection happens at install/`doctor` (`--version` probe) and is stored.
- Default install scope is **user**. Project-scope hook configs are repo-controlled; if used they get an `agent-config` trust record.
- Hook commands use **absolute paths** (node executable and bootstrap) and bake the static arguments.
- Where the agent runs hooks through a shell (`runsViaShell`, verified by canary), gate-class commands are wrapped: `… || exit <blockExit>`; completion and observe: `… || exit 0`. A launch failure caught by this wrapper carries no classification, so it always blocks gate events; the low-risk exception exists only inside the running bootstrap (§11.4).
- In-process plugin agents (e.g. OpenCode) get a generated plugin file that calls the library or spawns the CLI. Do not pretend `parse`/`respond` apply to them.

### 11.3 Intents and enforcement planning

Portable **intents** (e.g. "require typecheck before done") map to agent-specific enforcement points by a **pure function in `pipeline`**:

```ts
type Strength = 'blocking' | 'feedback' | 'advisory' | 'post-hoc' | 'none';   // ordered strongest→weakest
interface EnforcementPoint { kind: EventKind | 'ci'; native?: string; strength: Strength; verified: boolean }
interface PlannedIntent { intent: string; chosen?: EnforcementPoint; alternatives: EnforcementPoint[];
                          effective: Strength; gaps: string[] }
interface EnforcementPlan { agent: AgentId; capsHash: Hash; intents: PlannedIntent[] }
declare function plan(intents: Intent[], caps: AdapterCapabilities): EnforcementPlan;
```

The plan is recomputed when the capabilities hash or agent version changes. Reports state weaker enforcement explicitly (for example: "require-typecheck: post-hoc only (pre-commit); the agent can finish with failing types"). Completion evidence records the enforcement point that triggered the gate and whether it was verified. `ask` degradation is recorded in `Decision.degradations` (default `ask → deny` for high risk).

### 11.4 Hook bootstrap and static fallback

The bootstrap is a small dependency-free CommonJS file (conservative syntax), generated at build time with the static fallback data of every adapter bundled in.

```ts
type EventClass = 'gate' | 'completion' | 'observe';
type Confidence = 'recognized' | 'unresolved';
interface FallbackEvent { class: EventClass; tool: boolean }   // tool: the event carries a tool call
interface AdapterFallback {
  agent: AgentId;
  events: Record<string, FallbackEvent>;               // native event → built-in classification
  block: { exitCode: number | null; stderr: boolean; json?: JsonValue };
  toolNamePath?: string[]; lowRiskTools: string[];     // meaningful only for events with tool: true
  wrapper: 'posix-exit2-on-failure' | 'none';
}
interface ClassResolution {
  class: EventClass; confidence: Confidence; tool: boolean;
  source: 'table' | 'table+strict-arg' | 'unresolved';
}
type ToolPeek = { ok: true; tool: string } | { ok: false };
interface FallbackDecision {
  verdict: 'allow' | 'deny'; guard: 'degraded';
  degradedCause: 'hook-entry-failure' | 'unresolved-event';
  confidence: Confidence; class: EventClass;
  reason: 'recognized-low-risk-tool' | 'unknown-tool' | 'peek-failed' | 'non-tool-gate-event'
        | 'unresolved-event' | 'unknown-agent' | 'completion-unverified' | 'observe';
}
declare function resolveClass(argv: string[], table: Record<AgentId, AdapterFallback>): ClassResolution;
declare function fallbackDecision(res: ClassResolution, peek?: ToolPeek): FallbackDecision;
```

**Classification (`resolveClass`)** from `--agent X --event Y [--class Z]`:
1. Arguments are parsed strictly. A missing, duplicated or unknown flag, or an invalid value → `unresolved`.
2. An agent not in the built-in table → `unresolved`.
3. An event not in that agent's table → `unresolved`.
4. For an `unresolved` result the class is `gate` and **all arguments, including `--class`, are ignored**.
5. Otherwise `recognized`: class and `tool` come from the table. `--class` may only **raise** strictness (`gate` > `completion` > `observe`); `observe` is possible only if the table says so.

There are no fallback configuration files; the table is compiled into the bundle.

**Behavior.**
- **`unresolved`:** the bootstrap **never loads or runs the main bundle**. It drains and discards stdin (bounded) without parsing it, performs **no tool-name peek and no low-risk exception**, and denies: with the agent's configured block signal if the agent is known (unknown event), or with a universal `stderr` message plus exit 2, labelled unverified, if the agent is unknown. Cause `unresolved-event`; reason `unresolved-event` or `unknown-agent`.
- **`recognized`:** run main. If main initialization, the adapter, the pipeline or config loading fails, produce the fallback by class:
  - `gate`, `tool: true`: a bounded stdin peek (≤ 16 MB; larger → deny) reads the tool name via `toolNamePath`. Only an exact string match against `lowRiskTools` is allowed (degraded, reason `recognized-low-risk-tool`). A failed peek, non-JSON, a missing or non-string name, or any other tool → deny (`peek-failed` / `unknown-tool`).
  - `gate`, `tool: false` (session or prompt gates, `commit.pre`): deny (`non-tool-gate-event`); there is no low-risk notion.
  - `completion`: allow, labelled UNVERIFIED (`completion-unverified`).
  - `observe`: allow (`observe`).

The classification confidence is carried in `FallbackDecision` and written, with class, cause and reason, in the best-effort `degraded.log` line (agent and event strings taken from arguments are sanitized and truncated to 64 characters). The bootstrap installs `uncaughtException` / `unhandledRejection` handlers and loads main lazily inside try/catch; a `degraded.log` write failure never affects the decision.

**Launch failure.** If the hook command cannot start at all and no shell wrapper applies, the agent decides, and most agents fail open. A launch failure caught by the shell wrapper (§11.2) carries no classification, so it always blocks gate events, including reads. `doctor` states both facts plainly.

### 11.5 Testing adapters

- Fixtures per (agent, version range, event kind): sanitized real payloads, expected normalized event, expected native response for each verdict. Field names are taken from recorded fixtures; this spec does not hardcode them.
- A shared contract suite runs identical behavior scenarios against every adapter through a fake hook harness.
- A manual/optional-CI **live canary**: a real agent plus a trivial prompt proving the hook fires and a deny prevents execution; results feed `BlockStatus` and the generated compatibility matrix.
- Runtime shape drift is detected via `PayloadRef.shape` and logged.

### 11.6 V1 agent notes

- **OpenCode (first adapter, Milestone 3; full hook path in M4):** uses the V2 plugin API observed on v2.6.6 and v2.7.0 (M3 edit/completion observations are v2.6.6-only; the M4 live canary verified pre-tool blocking on v2.7.0). The M3 install scope subscribes to post-tool edit feedback, idle completion and session-start observe; the M4 install scope adds pre-tool enforcement (`tool.execute.before`, deny throws a short `Error`, launch failure fails closed for the gate class). Completion strength is `feedback` (bounded re-prompt, not a hard block); the Git pre-commit gate is the hard backstop. Capabilities must carry `confidence` honestly.
- **Claude Code (later adapter):** gate (pre-tool), edit feedback (post-tool), completion (stop), session start. Blocking signal is configured as exit code 2 and stays `configured-only` until the live canary verifies it on the installed version. Not the M3 adapter.
- **Second agent:** chosen at Milestone 5 by experiment among the remaining candidates (for example Cursor), using recorded fixtures; capabilities must carry `confidence` honestly. Experiment E2 is resolved by the recorder results (see §18.2).

---

## 12. Pipeline policies

### 12.1 Risk classification

`riskHint(event): Risk` is a pure function in `pipeline`, independent of `guard`:
- `high`: shell/process execution; network, MCP or unknown tool classes; writes/edits to protected paths or outside the repo or with unknown paths; reads of sensitive paths; command text > 64 KB; any unparseable event.
- `normal`: other write/edit tools.
- `low`: known read-only tools (per adapter's static map).

**Unknown risk is high risk.**

### 12.2 Planner

See §11.3. Pure, deterministic, testable without agents. Failure → effective strength `none` plus a gap note.

### 12.3 Failure policy (module owner and deterministic outcome)

```ts
type Outcome = 'crash' | 'timeout' | 'invalid';
declare function failureOutcome(f: { module: 'guard'|'verify'|'report'|'store'|'planner'; kind: Outcome },
                                risk: Risk, profile: Profile): { decision?: Decision; flags: Decision['flags'] };
```

| Failure | Detected by | Owner of outcome | Outcome |
|---|---|---|---|
| Guard crash / timeout / invalid output | pipeline wrapper | pipeline | high → **deny** (`guard-unavailable`); normal → allow, degraded flag (strict: deny); low → allow, logged |
| Check crash or timeout | verify (subprocess) | verify | `error` status |
| Verify module crash | pipeline wrapper | pipeline | contributes `unverified`; at `commit.pre` it denies the commit (`verify-unavailable`) |
| Report render failure | pipeline | pipeline | fixed plain-text fallback; verdict unchanged; `report-degraded` |
| Log append or lock-acquisition failure (`lock-held`, `lock-held-foreign`, `lock-ambiguous`, `lock-reentrant`, `lock-mutex-blocked`, `lock-takeover-conflict`, `lock-ownership-unverified`, `lock-fs-error`) or post-hoc `lock-violation` / `lock-lost` | store | pipeline | verdict unchanged; `audit-unavailable`; violations also flag the stream for `verify` and `doctor` |
| Evidence write failure | store | pipeline | gate `unverified` |
| Planner failure | pipeline | pipeline | effective `none` plus gap |
| Parse failure | adapter (`ok: false`) | pipeline | `riskHint = high` → deny on gate events |
| Adapter `respond` crash / uncaught error / init failure (recognized event) | hook entry | bootstrap | static fallback by event class and confidence (§11.4) |
| Unresolved event classification (unknown agent, unknown event, malformed or missing arguments) | bootstrap | bootstrap | **deny** without loading main and without any low-risk exception (§11.4) |
| Trust store unreadable | guard | guard | `untrusted` → built-in read-only checks only |
| Future Skills mutation failure | skills (post-V1) | skills | fail-closed: atomic stage-and-rename, lockfile last; scan failure → "unscanned" blocks unless explicitly overridden |

At `commit.pre`, an `unverified` verify result blocks the commit (the verify CLI exits 20 for `unverified`, e.g. `agentkit verify --tier commit`; the Git pre-commit hook denies). A verify-module crash, timeout or invalid output contributes `unverified` and denies the commit (`verify-unavailable`).

Guard MUST be bounded by construction: no user regexes, input size caps, hooks installed with a timeout below the agent's default, and the pipeline sets a deadline (~80% of the hook timeout). A JavaScript timer cannot interrupt synchronous code; worker-thread isolation is an experiment (§18), not a V1 guarantee.

### 12.4 Merge

Contributions merge with precedence `deny > ask > warn > allow`. If `ask` is unsupported by the agent, it degrades per profile (default: `deny` for high risk, `warn` otherwise) and the degradation is recorded.

### 12.5 Report distinctions (reports, logs, `doctor`)

Every decision is labelled as exactly one of: **evaluated: allowed**, **evaluated: denied**, **degraded: allowed (Guard unavailable)**, **degraded: denied (Guard unavailable)**, plus evaluated `warn`/`ask`.

### 12.6 Configured vs verified blocking

```ts
type EnforcementTruth = 'verified' | 'configured-only' | 'stale' | 'unknown';
interface BlockStatus { exitCode: number | null; truth: EnforcementTruth;
                        verifiedAgentVersion?: string; verifiedAt?: string }
```

`verified` requires a live canary showing a denied action did not execute on the installed agent version; an agent version change makes it `stale`. `doctor` prints one row per agent and event class.

### 12.7 Default-profile guarantees when Guard is unavailable

Guaranteed: high-risk events are denied **if** the event reached our hook and the agent honors the block signal for that event; every degraded decision is labelled and logged (or the logging failure is itself flagged). Not guaranteed: completeness of the risk classifier (an edit that is harmful but touches no protected path counts as `normal`), that the agent honors the block, that the hook ran, or protection against indirect execution.

---

## 13. Security model and privacy

### 13.1 Capabilities

| Capability | Meaning | Honest guarantee |
|---|---|---|
| Prevention | Action stopped before it happens | Only for actions routed through a supported blocking hook that actually runs and is honored |
| Detection | Problem found afterwards | Only changes visible in the tree or log at a checkpoint |
| Verification | A fact confirmed now | Specific facts: hooks fire (canary), config digests match, check X passed on tree T |
| Audit | Record of what the tool saw and decided | Faithful to events received; tamper-evident against accidents and naive edits |

### 13.2 What agentkit promises

1. If a hook runs and the agent honors the block signal, matching deterministic rules produce the documented verdict; fail-open/closed behavior is documented per agent and event class.
2. Evidence states exactly which tree, command and declared context were checked.
3. `doctor` reports `unknown` for anything it cannot verify.
4. No network traffic and no telemetry by default.
5. Repo-defined commands never run without a local trust approval of their resolved definitions.
6. An `error` is never reported as a pass.
7. Logs are local, 0600/0700, and tamper-evident against accidental and naive modification.

### 13.3 What agentkit refuses to promise

Containment of a malicious or prompt-injected agent; protection from same-user file, environment or process access (including the agent reading the salt, logs or trust store); coverage of indirect execution (scripts, `npm run`, `make`, `bash -c`, shell expansion); that hooks run or that the agent honors blocks; log completeness or non-repudiation; mutual exclusion of log writers if lock-owner liveness is misclassified (§6.4.6); complete secret redaction; code correctness; sandboxing of agents **or of checks**.

### 13.4 Threat model summary

| Threat | V1 stance |
|---|---|
| Malicious or compromised skills | Out of V1 (post-V1 lockfile and scan) |
| Prompt injection via reports | Reports are truncated, sanitized and quoted as untrusted |
| Config tampering | Prevent (protected paths, best effort) + detect (digest vs approval) |
| Hook bypass / hook not firing | Verify (canary), `doctor`; cannot prevent |
| Malicious repository configuration | Trust gating of resolved check set; hardened Git helper; env allowlist |
| Agent-written code executed by the gate | **Not mitigated.** Checks run project code, including code the agent just wrote, with the user's OS permissions, possibly outside the agent's own sandbox. Trust covers which commands run, not what they do. Top documented limitation. |
| Log tampering by a same-user adversary | Not prevented; chain gives evidence of accidental or partial edits only |
| Secret leakage via logs | Allowlist projections; never-store list; best-effort redaction |

### 13.5 Privacy

**Never stored in the default log or evidence:** absolute paths, usernames, hostnames; environment values (other than HMAC digests of declared `affects` variables); raw `argv` beyond the committed template; file contents; prompts, transcript contents and transcript paths; raw stdout/stderr (only sizes, hashes, and a redacted, capped excerpt in the TTL'd blob store); URLs with credentials or query strings; remote URLs; MCP server arguments; commands checked by guard other than a redacted form (≤ 300 chars) plus a keyed digest; secrets in any form. Transient lock owner files (`owner.json`) in the state directory necessarily contain host and PID; they are neither log nor evidence and are never copied into either.

**Payloads.** Default: an allowlist projection plus `PayloadRef {sha256, bytes, shape}`. Raw capture is opt-in per session into `raw/` (0600, TTL 24 h, never inside the chain, `init` ensures it is not under version control). Fixtures come from deliberate recording in a scratch repo followed by a sanitize pass and human review; they are never copied from production logs. Replay runs at the normalized-event level with the recorded policy and config digests.

**Redaction** is best-effort: authorization headers, `--password`, `token=`, URLs with credentials, env assignments, private-key headers, well-known token formats. Use an existing rule set where practical. Redaction regressions are tested against a synthetic-secret corpus.

**Environment digest threat model.** The salt (32 random bytes, 0600, store-local) keys an HMAC-SHA256 over `name\0value`. It protects against someone holding only the logs (no precomputed table, no cross-store correlation). It does **not** protect against anyone who can read both logs and salt (offline brute force of low-entropy values; a `cp -r` of the store defeats it), equality leakage within a store (intended), or inference of change history. The salt never appears in logs, reports or diagnostics exports. `affects` is for configuration values, never credentials.

---

## 14. CLI

| Command | Purpose |
|---|---|
| `init` | detect agents; suggest checks; preview diff (pure plan); apply; install Git hook; initialize store |
| `doctor [--live] [--print-anchor]` | §10.3 |
| `verify [--tier edit\|stop\|commit]` | run the pipeline manually; print gate result |
| `hook` | internal entry (bootstrap) |
| `evidence show\|list` | inspect evidence and why it is or is not reusable |
| `log verify\|repair\|prune\|unlock` | §6 (`unlock` requires a TTY and clears a lock and any stuck lock mutex) |
| `trust list\|approve\|revoke` | §10.2 (approve requires a TTY) |
| `policy test` | evaluate rules against recorded/normalized events |
| `fixture record\|sanitize` | §13.5 |
| `uninstall` | remove hooks idempotently, leaving user-authored hooks untouched |

CLI exit codes: `0` ok/satisfied; `10` unsatisfied; `20` unverified; `125` internal error.

---

## 15. Testing strategy

Vitest throughout. Deterministic tests; no network. Tests that touch the filesystem or Git use temporary directories and a temporary `HOME`/`XDG_STATE_HOME`; **no test may modify real agent configuration or the user's repositories.**

### 15.1 Test layers

1. Unit and property tests (canonicalization, chain, verification, planner, failure table, reuse rules).
2. Chaos/crash tests for the store (concurrency, `kill -9`, torn writes).
3. Integration tests with real temporary Git repositories (snapshots, pre-commit).
4. Adapter contract and fixture tests.
5. Security tests (sentinel scripts, secret canaries, obfuscation corpus).
6. Optional live canary (manual; not in default CI).

### 15.2 Mandatory test groups

**Log and integrity**
- Canonicalization vectors: key order, escapes, unicode, rejected floats, property tests for round-trip.
- For every prefix length of a valid log, recovery yields a chain-valid log ending at the last full line.
- NUL-padded tail; complete-invalid last line quarantined (never truncated); two processes racing to recover.
- Concurrent appenders to one stream; `kill -9` mid-write; disk-full simulation; clock moving backwards; line over cap spills to blob; blob written before record.
- **Lock mechanics and filesystem probe:** the owner record is created atomically with the lock and with the mutex (a crash between temp-directory creation and `rename` leaves neither; leftover temp, stale, released and forced directories are garbage-collected); exactly one contender acquires under heavy contention; ownership is verified after acquisition (§6.4.3 step 6); release is verify → rename → verify → delete; **filesystem probe:** passes on the CI filesystems, and with an injected filesystem shim where `rename` onto a non-empty directory succeeds, or the inode changes across `rename`, every acquisition aborts with `lock-fs-error`, no critical section is ever entered, and `doctor` reports that mutual exclusion is unavailable (**T-LOCK-12**).
- **Lock liveness classification (real child processes):** a lock held by a **live** same-host process is **never stolen**, even with `createdAt` backdated far beyond any age; the contender fails with `lock-held` after its timeout and the stream is not forked. An owner killed with `kill -9` is classified `dead` and taken over, with `lock.stolen {reason: 'owner-dead'}` and no host or PID in the record. Linux: a live PID with a mismatched `(bootId, startTicks)` is `pid-reused`; an unreadable or oddly formatted `/proc` entry is `ambiguous`. **macOS: no input may produce `pid-reused`** (identity matching → `live`; differing or unreadable → `ambiguous`), tested with an injected identity reader on both platforms. `EPERM` from `kill(pid, 0)` counts as live; a zombie counts as live. Foreign host, foreign `pidNs`, missing/unparseable/invalid `owner.json`, undeterminable identity, and same-process re-entrancy all **fail without stealing**. A mutex whose owner is dead, `pid-reused`, foreign or ambiguous is **never** taken over (`lock-mutex-blocked`). `log unlock` requires a TTY and records `lock.stolen {reason: 'forced'}`. No-two-locks (names) invariant.
- **Deterministic lock interleavings.** Real child processes coordinated through test-only `LockHooks` (`afterMutexAcquired`, `onMutexBusy`, `afterInspect`, `afterRevalidate`, `afterStealRename`, `afterStealVerify`, `afterAcquireRename`, `beforeAppendWrite`, `beforeRelease`) and a barrier protocol (files or IPC); the hooks are unreachable from the CLI, the hook entry and environment variables. A test-only filesystem-operation trace records every mutating operation per process. All scenarios use the **mutual-exclusion oracle**: entering a critical section creates an exclusive marker file (`O_EXCL`); any `EEXIST` fails the test **except in T-LOCK-11, where it is the expected observation**; after each scenario `verifyStream` must show **no fork** (T-LOCK-11 asserts this for its specific interleaving).
  - **T-LOCK-1 (non-conforming interference after inspection).** A contender classifies lock L1 as `dead` while holding `M` and is paused at `afterInspect`. The harness, acting as a non-conforming process (direct filesystem operations, no `M`), removes L1 and installs L2 owned by a live process B. The contender resumes: S2 revalidation fails on the different instance, it **never renames L2**, releases `M`, and ends with `lock-held` after its timeout. Assert L2's `(dev, ino)` and nonce are unchanged throughout and B is never interrupted.
  - **T-LOCK-2 (non-conforming swap between S2 and S3).** The contender is paused at `afterRevalidate`; the harness swaps in a live L2. S3 moves L2, S4 detects the mismatch, restores L2 (path absent), aborts with `lock-takeover-conflict` and never enters the critical section. Assert the conflict is reported (store failure plus `doctor` flag), and that B's next ownership verification either passes after the restoration or reports `lock-lost`, never silently.
  - **T-LOCK-3 (two contenders on one dead lock).** The first is paused at `afterRevalidate` holding `M`; the second reports `onMutexBusy` and performs **no** mutating filesystem operation on `P` or `M` while waiting. After resumption exactly one enters the critical section at a time and both complete or fail cleanly.
  - **T-LOCK-4 (mutex holder dies).** A contender is killed (`kill -9`) while holding `M`: the next contender, **even with `P` absent**, fails with `lock-mutex-blocked` and takes nothing over; after `log unlock` (simulated TTY) acquisition works.
  - **T-LOCK-5.** A live owner with a backdated `createdAt` is never taken over; the instance identity is unchanged afterwards.
  - **T-LOCK-6.** The owner is paused at `beforeRelease` and the harness replaces `P` with another instance: release verification refuses to touch it and reports `lock-lost`.
  - **T-LOCK-7.** After a successful acquisition `rename` the harness replaces `P`: the acquirer aborts with `lock-ownership-unverified` and does not enter the critical section.
  - **T-LOCK-8.** The post-write fence detects a concurrently appended record (size mismatch) and reports `lock-violation`.
  - **T-LOCK-9 (ordinary acquisition racing S2–S4).** For each pause point `p` in {`afterInspect`, `afterRevalidate`, `afterStealRename`, `afterStealVerify`}: a stealer A takes over a dead lock and is paused at `p`, holding `M`. A conforming ordinary acquirer C is then started. Wait until C reports `onMutexBusy`. Assert, from the operation trace and the filesystem: C performed **no** rename or removal on `P` or `M`; `P` is exactly as A left it (present and dead before S3; **absent** after S3, so C could not create it); C has not entered the critical section. Resume A: A enters (or aborts per the scenario) first, C enters only after A releases. The oracle never trips and `verifyStream` shows no fork.
  - **T-LOCK-10 (release and reacquire racing S2–S4, under injected misclassification).** The test injects a liveness result of `dead` for a live owner B (an (A1) failure). A is paused at `afterRevalidate` holding `M`. B then releases conformingly, and a conforming acquirer C starts: C is blocked on `M` and cannot create `P`. A resumes: S3 gets `ENOENT`, so A creates a fresh lock under `M` (step 5) and becomes the only holder, while C, still blocked on `M`, acquires only after A releases `M` and then sees A's live lock and waits. A never renames C's lock because C could not create it, and C never renames A's. The oracle never trips.
  - **T-LOCK-11 (pins the documented limitation).** Same injected (A1) failure, but B is still inside its critical section, paused at `beforeAppendWrite`. A takes over (identity matches; S2 and S4 pass) and enters the critical section. B resumes: its pre-write fence reports `lock-lost` and B does **not** write. Assert that the oracle trips exactly once (the overlap exists), B reports the violation, and no record from B is appended, so the stream has no fork in this interleaving. This test documents that mutual exclusion is conditional on (A1) and that the failure is detected, not prevented.
  - **Stress (supplementary, non-deterministic):** at least 8 processes, random delays and random `kill -9` over many iterations; the oracle never trips and no stream forks. Report flakiness honestly.
- Fork detection with early fork followed by a valid recent chain → recent records rejected.
- Truncation vs checkpoint; checkpoint mismatch; ledger anomaly → `chain-only`; later checkpoints ignored.
- Prefix cache: one flipped byte in the cached prefix invalidates it; `verifierVersion` bump; replaced file; append during verify not read past snapshot length; no cache is written after a chain anomaly.
- **Checkpoint added after the cache was built:** (a) a correct checkpoint inside the cached prefix is accepted with `anchor: 'ledger-checkpoint'`, and an instrumented parser shows only `|checkpoint lines in the prefix| + |suffix records|` lines were parsed; (b) a checkpoint with the wrong `head` inside the cached prefix yields `checkpoint-mismatch` with `trustedThroughSeq = seq − 1` although the cache is valid, the cache stays usable on the next call, and records at or after `seq` are not reusable; (c) the same with a modified byte in the prefix → digest mismatch → full walk reports the chain anomaly; (d) a checkpoint beyond the stream end → `checkpoint-truncated`; (e) a checkpoint in the suffix is checked inline; (f) hundreds of checkpoints with one wrong in the middle; (g) two ledger entries for one `seq` with different heads → `checkpoint-mismatch`; (h) the cache is written (chain-valid) after a checkpoint mismatch.
- **Warm/cold equivalence (property test):** for randomly generated streams, checkpoint sets and mutations (byte flips, truncations, appended records, added checkpoints), `verifyStream` with a warm cache returns the same `StreamVerification` as with a cold cache, ignoring `resumedFromSeq`.
- Repair: original bytes preserved; crash at each step completed idempotently; replacement links match ledger.

**Snapshots**
- Sentinel scripts configured as clean filter, `core.fsmonitor`, hooks must never run during any agentkit Git call; Git helper rejects non-whitelisted subcommands; `GIT_INDEX_FILE` never reaches checks.
- Exec bit, symlink, CRLF changes alter identity; untracked included; ignored excluded; deleted tracked omitted; unborn HEAD; linked worktrees equal identity for equal content; SHA-256 repo.
- Editing `.agentkit/config.yml` changes identity; state in XDG never does.
- File edited mid-snapshot → retry then `unstable`; rename-over caught; touch-only accepted; same-size same-mtime rewrite pinned as a **known undetected limitation**.
- Unmerged entries set `conflicted`; `index-tree` fails with `unmerged`; sparse flag; submodule and nested-repo coverage labels.
- Pre-commit: inherited `GIT_INDEX_FILE`; partial staging reported `differs`.
- Ignore-rule changes: pattern matching nothing leaves identity unchanged and evidence reused with changed `ignoreDigest`; pattern matching a file changes identity.

**Context and privacy**
- A canary secret planted in env, argv and command output never appears in any store file (grep the entire store).
- No absolute path, username or hostname in any log line.
- Fingerprints: linked worktrees equal; clones without `affects` equal but stores separate; clones with `affects` differ; wrong-salt dictionary guess fails; declared-tool upgrade flips the key; undeclared does not (documented); `mvn` upgrade does not invalidate a `tsc` check; agentkit release bump without `runnerSchema` bump does not invalidate.
- Secret-looking name in `affects` rejected; credential-like value warns; salt absent from diagnostics export.

**Validity and gate**
- Each keyed factor flips reuse; each non-keyed factor does not (timeout, label, unrelated env var, repo location, session id, policy change).
- Policy change recomputes the gate without re-running checks; `error`/`skipped` never reused; fresh `failed` reused; `related` fails a `full` requirement; fixer never satisfies; unstable snapshot fails **quality**, forked log fails **integrity**; reasons reported in order; gate verdict derivation.

**Trust and guard**
- Digest change → `untrusted: changed`; old approval never covers a new digest; tampered trust file detected; hooks never prompt or run untrusted commands; resolved script-body change re-triggers approval.
- Rule corpus: command-obfuscation cases (`r""m -rf`, `$(echo rm)`, `bash -c`, heredocs, `find -delete`, `git -c alias.x=…`), config edits via `sed -i`/`tee`/scripts, symlink to protected path, 1 MB command denied within a time bound, built-in pattern fuzz with size caps.
- Shortcut detection corpus (skips, disables, removed assertions, deleted tests, weakened config).

**Failure, fallback and planning**
- Table-driven test over every module × failure kind × risk × profile.
- Guard crash: `Read` allowed (degraded), `Bash rm -rf` denied; invalid output never salvaged.
- Bootstrap classification, **unresolved** (unknown agent, unknown event, missing/duplicate/unknown flags or values): denied **without loading or running main** (a sentinel main module proves it), regardless of arguments (`--class observe|completion` ignored) and with **no low-risk exception**: an unknown event carrying a `Read` tool is denied; an unknown agent carrying a `Read` tool is denied (universal stderr + exit 2, labelled unverified); an unknown tool on an unknown event is denied.
- Bootstrap fallback, **recognized**: a recognized gate event with a tool event carrying `Read` (listed in `lowRiskTools`) follows the documented degraded low-risk allow when main fails; an unknown tool name, a missing or non-string tool name, non-JSON stdin, a recognized non-tool gate event, and a payload over 16 MB are denied; recognized completion → allow UNVERIFIED; recognized observe → allow; `--class` can only raise strictness; `resolveClass` source is `table` or `table+strict-arg`; the fallback decision and the `degraded.log` line carry `confidence`, `class`, `cause` and `reason`.
- Bootstrap robustness: syntax error in the main bundle; missing node path via wrapper (launch failure blocks gate events with no low-risk exception); 20 MB payload denied; `degraded.log` failure never changes the decision.
- Labels: all four provenance labels render in report and `doctor`; agent version change flips `verified` to `stale`; degraded decisions always logged or flagged.
- Planner: golden plans per fixture capability set; effective ≤ best available; unsupported `ask` recorded as degradation; unknown agent → `none` + gap; version change invalidates plan.
- Pipeline: module throw/hang/garbage injection preserves the table guarantees; report failure leaves verdict identical.

**Adapters**
- Fixture parse/respond per event and verdict; unknown fields preserved; malformed never throws; extra/missing fields in a newer-version payload; stdout pollution; hook timeout; duplicate global+project hook config; install on a config with user hooks and uninstall that leaves them intact; fail-open path actually failing open is detected by `doctor`.

### 15.3 Quality gates in CI

TypeScript strict; ESLint; dependency-cruiser layer rules; all tests; build of the bootstrap bundle with a check that it has no imports beyond Node built-ins; Linux and macOS runners.

---

## 16. Repository and tooling

Single package with enforced internal boundaries. Split into multiple packages only when a boundary has proven stable and an external consumer needs it.

```
repo/
  src/
    schema/          # types, Zod, canonicalize, hash. No I/O.
    store/           # log, ledger, verify, blobs, cache, locks, git helper, snapshot, salt
    pipeline/        # composition root; riskHint; planner; failureOutcome; merge; report
    modules/
      verify/        # config, runner, selection, evidence, reuse, gate, loop control
      guard/         # rules, trust decisions, tamper + shortcut detection, doctor probes
    adapters/
      claude-code/   # capabilities, plan/apply, binding, fallback.ts, fixtures
      <second>/
      git/           # pre-commit binding
    hook/            # bootstrap.cjs source (dependency-free) + build script
    cli/             # Commander bindings, prompts (@clack/prompts)
  fixtures/          # sanitized recorded payloads per agent version
  test/
    contract/  chaos/  security/  integration/
  docs/
    adr/  threat-model.md  compat-matrix.md (generated)  UNRESOLVED.md
  .dependency-cruiser.cjs
  PROJECT_SPEC.md
```

Tooling: TypeScript (strict), Node.js LTS (≥ 20; pin via `engines` and `.nvmrc`, confirm the current LTS at project start), pnpm, Zod, Vitest, `yaml`, Commander, `@clack/prompts`, esbuild (bundles main and the dependency-free bootstrap), dependency-cruiser, ESLint. Runtime dependencies stay minimal; every added dependency requires a one-line justification in an ADR.

---

## 17. Milestones and acceptance criteria

Each milestone is complete only when its tests pass in CI, the dependency rules pass, and its acceptance criteria are demonstrated by an automated test.

**M0 Foundation.** Repo, tooling, CI, dependency rules, `schema` (types, Zod, `canonicalize`, `hash`), config schema, ADR template.
*Accept:* canonicalization and hashing tests pass; `schema` has no I/O imports; CI green on Linux and macOS.

**M1 Store.** Streams, liveness-based lock with a mutex serializing every acquisition, fencing and a filesystem probe (§6.4), append, tail recovery, quarantine, ledger, `verifyStream` with prefix cache and selective checkpoint verification, blobs and spill, salt, hardened Git helper, snapshot (`worktree-raw`, `index-tree`), consistency, `log verify|repair|unlock`.
*Accept:* all log/integrity and snapshot tests in §15.2 pass, including chaos tests, sentinel tests and the deterministic lock interleavings T-LOCK-1 … T-LOCK-12 with the mutual-exclusion oracle (T-LOCK-11 pins the documented limitation).

**M2 Verification engine (standalone).** Config loading, runner, statuses, `ExecParts`/`execKey`, evidence, reuse and gate evaluation, loop-control derivation, trust types and storage, `init` (check suggestion + diff preview), `verify`, `evidence show`, Git pre-commit integration.
*Accept:* use case **U7** (§17.1) passes on two real sample repositories (one Node/TS, one JVM or another stack); `verify` and `evidence show` demonstrate which checks ran, were skipped, errored or are stale, and why a result is or is not reusable (the report content of U3, without agent hooks); all evidence, reuse, snapshot, gate, context/privacy and pre-commit tests in §15.2 pass; a config-edit invalidation test passes (editing committed config changes tree identity and invalidates evidence). **Guard behavior (U4, U5, U6) is not required in M2**; only trust decisions for the resolved check set are implemented there.

**M3 Hook path and first adapter (OpenCode).** Recorded fixtures (V2 plugin API observed on v2.6.6/v2.7.0; M3 edit/completion fixtures observed on v2.6.6), adapter, bootstrap and static fallback, pipeline, planner, `riskHint`, failure policy, report, `init`/`doctor` for the adapter, post-tool edit feedback, idle completion feedback-retry with loop control (`completion` strength `feedback`) and session-start observe. M3 install scope is post-tool, idle and session-start only; M4 install scope adds pre-tool enforcement. The Git pre-commit gate is the hard backstop.
*Accept:* U1, U2 and U3 pass via the fake hook harness; bootstrap tests pass; a manual run with the real OpenCode agent demonstrates edit feedback and a bounded completion re-prompt (the Git pre-commit gate remains the hard backstop).

**M4 Guard v1.** Rules, protected paths, dangerous commands, tamper detection, shortcut detection, trust-on-first-use with TTY approval, pre-tool enforcement installed in the OpenCode plugin (`tool.execute.before`), degraded provenance labels, `doctor` truth states.
*Accept:* **U4, U5 and U6** pass. Tests cover protected paths, dangerous commands, sensitive reads, trust approval (TTY-only; a changed digest becomes `untrusted`; a tampered trust store is detected), tamper detection of agent and hook configuration, shortcut detection, and degraded provenance labels and `doctor` truth states; rule corpora and the failure-table tests pass; the live canary verifies at least the configured block signal for the first agent (observed on OpenCode v2.7.0; pre-tool strength is `configured` until verified, then `blocking`, and becomes `stale` on agent version change).

**M5 Second agent and compatibility matrix.** Choose by experiment (§18); adapter, fixtures, contract suite; generated matrix; live canary harness.
*Accept:* contract suite passes for both adapters; matrix generated from test output.

**M6 Hardening and release.** Threat model and limitations documentation, README, packaging, licence choice (MIT or Apache-2.0), security review checklist, performance benchmarks.
*Accept:* all §15.2 groups green; documented performance numbers; `doctor` clean on a fresh install.

### 17.1 End-to-end use cases (the MVP must support)

- **U1** After an edit, the agent receives lint/type errors for that file and fixes them.
- **U2** The agent tries to finish with failing checks and is blocked; after repeated failure on an unchanged tree it receives an `unresolved` status instead of looping. For OpenCode in M3, "blocked" at completion means a bounded re-prompt (completion-strength feedback); the Git pre-commit gate is the hard backstop.
- **U3** The final report shows which checks ran, were skipped, errored or are stale; "all tests pass" can be compared against evidence.
- **U4** A weakened test (`it.skip`, removed assertion, `|| true`) is flagged from the diff.
- **U5** Forbidden operations (recursive deletes, force-push, edits to hook/config files, reads of secret files) are denied or sent to approval.
- **U6** `doctor` after an agent upgrade reports hooks present, firing (canary), configured-vs-verified blocking and any config drift.
- **U7** A human commit runs the same checks offline, reusing cached evidence where valid.

**Milestone mapping:** U7 → M2. U1, U2, U3 → M3 (M2 already demonstrates the report content of U3 through `verify` and `evidence show`, without agent hooks). U4, U5, U6 → M4.

---

## 18. Known limitations and open experiments

### 18.1 Known limitations (documented to users)

1. Checks execute project code (including agent-written code) with the user's permissions, unsandboxed.
2. A same-user adversary can rewrite logs, the ledger, the salt and the trust store; integrity features give evidence of accidents and naive edits only.
3. Prevention covers only hooked actions; indirect execution and unhooked tools are not covered.
4. Evidence is a bounded claim about a tree, a command and declared context, not correctness; undeclared tools, environment variables and installed dependency state are invisible.
5. Snapshots are best-effort consistent, not atomic; specific undetected cases are listed in §7.5.
6. Submodule and nested-repo contents, ignored files and sparse checkouts are outside identity.
7. Redaction is best-effort; digests of low-entropy declared variables are guessable by anyone holding the salt.
8. If the hook command cannot start and no shell wrapper applies, most agents fail open.
9. Moving a repository resets its store, cache and trust approvals.
10. Linux and macOS only; Git repositories only.
11. Ledger tail truncation is undetectable.
12. Lock acquisition fails rather than stealing when ownership is live, foreign or ambiguous. A hung live holder degrades hooks to `audit-unavailable` until it is stopped (`log unlock` for foreign or ambiguous locks). The state directory must be on a local filesystem and a single PID namespace.
    - POSIX provides no compare-and-rename, so mutual exclusion is **conditional** on sound liveness classification, a mutex serializing every creation and takeover of the lock path, and local rename semantics (§6.4.6). If liveness is misclassified, a live owner can be overlapped by a contender and the overlap can only be detected (pre-write fence, size fence, ownership checks, chain verification), not prevented; a third party's newly acquired lock is protected because it can only be created under the mutex.
    - Every acquisition goes through the lock mutex. If a process dies while holding it (a millisecond window), **all** acquisitions of that lock name fail with `lock-mutex-blocked` until `log unlock`; hooks degrade to `audit-unavailable` and verdicts are unchanged.
    - If the filesystem probe fails, no mutual exclusion is available and every acquisition aborts.
    - Zombie owners count as live. `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included (`P`: takeover; `M`: `lock-mutex-blocked`, never taken over). On macOS, a reused PID or an unreadable/unparseable `ps` identity is `ambiguous` and is never taken over automatically: it needs `log unlock`. Linux owners with an unreadable `/proc` identity are likewise `ambiguous`.
13. A completion event that the bootstrap cannot classify (for example after an agent upgrade without re-running `init`) is denied on every invocation; agents with a block cap eventually proceed. `doctor` reports unresolved invocations.
14. A launch failure caught only by the shell wrapper has no classification and always blocks gate events, including reads.

### 18.2 Open experiments (the only decisions allowed to change)

| # | Experiment | Decides |
|---|---|---|
| E1 | Hook cold-start latency on modest hardware | Whether the hook entry stays in Node or becomes a small compiled binary |
| E2 | **Resolved by recorder results:** an OpenCode plugin cannot enforce a hard block at completion; completions use bounded feedback-retry and the Git pre-commit gate is the hard backstop (Cursor not selected for M3) | Closed; second adapter remains M5 |
| E3 | Codex/Gemini behavior per version (events, `ask` degradation, timeouts) | Post-V1 adapters |
| E4 | Snapshot cost on the largest repo | Whether a persistent stat cache is added |
| E5 | Reliability of the macOS `ps`-based process identity (recorded start time vs `ps lstart`), lock acquisition timeouts (250 ms hook / 5 s CLI), and contention under many parallel subagents | Whether macOS may ever produce `pid-reused` (requires a spec amendment backed by test results; until then it only confirms `live`, otherwise `ambiguous`); timeout tuning |
| E6 | Scoped freshness (`scopeDigest`) vs whole-tree identity cache-hit rates | Whether scoping is added |
| E7 | Hook-timeout behavior per agent version (blocking or non-blocking) | Guard budget and deadline |
| E8 | Installed-dependency state (e.g. lockfile-adjacent install files) as `extraInputs` | Execution-key coverage |
| E9 | Worker-thread isolation cost vs sync-hang risk in Guard | Whether Guard runs in a terminable worker |
| E10 | Report size vs agent fix rate | Default report budget |
| E11 | `runsViaShell` and the exit-wrapper per agent | Wrapper availability |
| E12 | Ledger growth and rotation | Rotation design if the ledger exceeds 50 MB |
| E13 | Default "deny unparseable gate events" tolerability across agent updates | Whether `onUnparseable` default stays `deny` |
| E14 | Check sandboxing feasibility | Post-V1 mitigation for limitation 1 |

---

## Appendix A — Frozen decisions

- Single package, layered `schema → store → modules/pipeline → cli/hook`, dependency rules enforced; no event bus; `verify`/`guard` never import each other.
- State outside the worktree in the XDG state directory; per-repo store keyed by `repoId`; per-repo ledger; user-level trust stream.
- Chained JSONL streams (per session, segments on quarantine), strict canonical JSON, spill rule, hand-written lock with atomic rename creation, liveness-based (never age-based) a mutex serializing every creation and takeover of the lock path, takeover only for `dead`/`pid-reused` owners with exact-instance revalidation, post-move verification, ownership verification after acquisition and around append and release, acquisition failure when ownership is live, foreign or ambiguous or cannot be established, a filesystem probe that aborts all acquisitions when the semantics are missing, `ESRCH` means `dead` on every platform and no `pid-reused` on macOS in V1, and a mutual-exclusion guarantee stated as conditional on §6.4.6, no two locks at once, tail truncation under lock, quarantine for complete-invalid lines, explicit idempotent repair, no HMAC on the log.
- Ancestry: first-anomaly-ends-trust; verification from genesis or via a byte-prefix-digest cache that records chain validity only, with every trusted ledger checkpoint re-checked on each verification (selectively inside a cached prefix); ledger checkpoints are contradiction detectors; the ledger is verified in full; candidate streams capped at 5.
- Tree identity: filter-free plumbing, raw-bytes tree, kinds `worktree-raw` / `index-tree`, hardened Git helper with subcommand whitelist, two-pass consistency, `ignoreDigest` as metadata, gitlink-only submodule coverage, no tool-specific exclusions.
- Execution key from `ExecParts` with declared toolchain, store-local HMAC fingerprints, no cross-clone sharing.
- Validity: integrity / compatibility / acceptability (quality + policy), fixed evaluation order, gate verdict derivation, fixers never satisfy requirements, policy changes recompute gates without re-running checks.
- Trust: schema types, store persistence, guard decisions, CLI prompting, pipeline passes data; subject = resolved check set; TTY-only approval.
- Pipeline: pure `riskHint`, pure planner, `failureOutcome` table, bootstrap class resolution with confidence (unresolved classification denies without running main or any low-risk exception) and static fallback for recognized events, shell exit wrapper where verified, provenance labels, configured-vs-verified block truth.
- Privacy: never-store list, allowlist projections, opt-in TTL'd raw capture, deliberate fixture recording.
- Checks: only configured checks run; discovery is init-time suggestion only.

## Appendix B — Glossary

**Gate:** a decision point that can block (pre-tool, turn end, commit). **Evidence:** a recorded check result bound to a tree snapshot and execution context. **Subject tree:** the tree a completion claim is evaluated against. **Degraded:** a decision produced without a successful Guard evaluation. **Fixer / verifier:** a mutating vs read-only check. **Store:** the I/O layer. **Intent:** a portable requirement mapped to an agent-specific enforcement point.

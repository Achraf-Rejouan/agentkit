# ADR-0007: M4 audit fixes (T1–T7)

- **Status:** Accepted (audit-fixes round on `m4-fixes`)
- **Date:** 2026-12-31
- **Milestone:** M4 follow-up audit
- **Deciders:** maintainer instruction, agent implementation

## Context

The M4 audit identified privacy, trust-location, matcher-bounding, snapshot
carrier, capability-confidence, errata and backlog gaps. `PROJECT_SPEC.md`
remains frozen; spec errata are recorded only in `docs/SPEC_ERRATA.md`.

## Decisions

### T1 — Adapter unknown fields and excerpt path sanitization (§13.5, §11.2)

- Adapters may preserve unknown wire fields under the namespaced in-memory
  `NormalizedEvent.ext` (§11.2), but `ext` is **never persisted**: the pipeline
  strips it from the event immediately before the hook log append. Raw
  unknown fields (including prompt-like text) therefore never reach logs,
  evidence, blobs or reports.
- Stored check-output excerpts are path-sanitized before blob persistence:
  the repo root becomes repo-relative, the home directory becomes `~`, and
  any other absolute path becomes `<abs>`. Secret/ANSI redaction still runs
  before the capped excerpt is written.
- Pinned by whole-store canary greps in
  `test/security/privacy-persistence.test.ts` and unit tests in
  `test/schema/redact.test.ts` / `test/verify/runner.test.ts`.

### T2 — User-level trust stream location (§6.1, §10.2)

- The `_trust` stream lives at `layout.trustStreamPath`
  (`<state>/trust/_trust.jsonl`) with its own lock base `trust/_trust` and
  chain-only verification (`verifyTrustStream`, no per-repo ledger
  checkpoints, no cache). Appends use `appendUserTrustRecord` under that
  lock. `check-set` subjects keep `repoId`, so one user store serves all
  repos while repo A's approval never trusts repo B.
- No migration: a legacy per-repo `_trust` stream is ignored. Existing
  approvals become untrusted and must be re-approved (`agentkit trust
  approve` for check-sets, `agentkit trust agent-config approve` for agent
  config).
- `doctor` reports `location=<trustStreamPath>` and inspects the `_trust`
  lock.
- Pinned by `test/verify/trust.test.ts`, `test/modules/guard/trust.test.ts`,
  `test/cli/doctor.test.ts`, `test/cli/trust-agent-config.test.ts`.

### T3 — Bounded glob matching and config caps (§10.1)

- `matchGlob`/`matchParts` in `src/modules/guard/patterns.ts` is iterative
  dynamic programming over path and pattern segments: O(path length ×
  pattern length) time, O(pattern segments) memory. The previous recursive
  `**` matcher was exponential on adversarial patterns.
- Config validation caps every `protected.paths` and `checks.*.when.paths`
  glob at ≤ 256 characters and ≤ 4 `**` occurrences, with clear
  `ConfigError` messages via the Zod schema.
- Pinned by adversarial time-bound, equivalence-corpus and cap tests in
  `test/modules/guard/corpus.test.ts` and `test/config/config.test.ts`.

### T4 — Staged vs worktree path list (E4 / M1-10, §7.4)

- `SnapshotMeta.stagedMatchesWorktree` is `true | { differs: string[] }`,
  schema-capped at 20 sorted paths. `computeStagedMatchesWorktree` collects
  every tracked path whose raw worktree oid differs from the index oid
  (unstaged edits, deletions, unmerged/gitlink entries, symlinks, filters/eol)
  and sorts/truncates to 20.
- Commit-tier verification uses the `index-tree` subject from the inherited
  `GIT_INDEX_FILE` (CLI `verify --tier commit` and hook `commit.pre`), and the
  runner records matching index-tree evidence snapshots. When the working
  tree differs, the verify report carries
  `staged-worktree: differs (checks ran on the working tree) paths=...` in
  both CLI and hook reports.
- `evidence show|list` uses the matching subject kind: index-tree evidence is
  fresh only while the worktree still matches the index cleanly, otherwise
  it falls back to worktree-raw and reports `stale-tree`.
- Pinned by schema, snapshot cap/exact-path, report, CLI and pre-commit
  integration tests.

### T5 — OpenCode 2.7.0 capability confidence (§11.2, §11.5, §15.2)

- `opencodeCapabilities` marks exactly the three hooks recorded on OpenCode
  `2.7.0` in `docs/M3-manual-acceptance.md` as `observed`: pre-tool block
  (`tool.execute.before`, live canary), edit feedback (`tool.execute.after`,
  U1), completion feedback-retry (`experimental.idle`, U2). `2.6.6` keeps its
  three recorder-backed `observed` hooks; `session.created` and all
  unrecorded versions stay `assumed` (`versionRange=*` for unrecorded).
- `EnforcementPoint` gains an additive optional `confidence`; the planner
  carries each event's confidence into chosen/alternative points per version.
- `doctor` builds its enforcement plan line from the detected installed
  version and prints `version=...` plus `confidence=observed|assumed` for each
  planned intent.
- Pinned by adapter, planner and doctor per-version tests (2.6.6/2.7.0
  observed hooks; unrecorded version 2.7.1 all assumed). Mutations T5-M1
  (treat all versions observed) and T5-M2 (mark unobserved `session.created`
  observed) both caught.

### T6 — Errata E7/E8 (docs only for spec) and explicit tests

- Errata E7 (`docs/SPEC_ERRATA.md`) fixes the macOS liveness prose in §6.4.2,
  §18.1 limitation 12 and Appendix A: `ESRCH` means `dead` on every platform;
  macOS identity only confirms `live` and never yields `pid-reused`; a reused
  PID or unreadable identity is `ambiguous` and needs `log unlock`.
- Errata E8 notes in §12.3 that at `commit.pre` an `unverified` result blocks
  the commit (verify CLI exit 20) and a verify-module crash contributes
  `unverified` and denies (`verify-unavailable`).
- `PROJECT_SPEC.md` was not edited; both entries are marked **Proposed**.
- Explicit tests: `test/store/liveness.test.ts` E7/T6 darwin `ESRCH` → `dead`
  via injected readers (runs on Linux, no identity read) and
  `test/pipeline/pipeline.test.ts` E8/T6 verify-module crash at `commit.pre`
  denies the commit.

### T7 — Backlog documentation only

- Added post-V1 backlog item `M4-FIX-PM-SCRIPTS`: one-level inspection of
  package-manager script bodies in Guard (e.g. npm/pnpm/yarn script bodies
  beyond the configured check-set trust digest).
- Added won't-fix `M4-FIX-TRUST-TTY`: trust-append TTY enforcement stays in
  the CLI, not the library, because the same-user adversary limitation makes
  library-side TTY enforcement ineffective.
- Docs only (`docs/agent/TASKS.md`); no code or tests changed.

## Open sections

None (T1–T7 complete; E7/E8 remain proposed errata for the frozen spec).

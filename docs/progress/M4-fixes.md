# M4 fixes (audit follow-up) — progress

Branch: `m4-fixes` (from `main` @ `2c2f62c`). Scope: T1–T7 audit fixes,
test-first from spec text, mutations, six Linux gates, docs; no merge/tag.

## Tasks

- [x] T1 Privacy: adapter unknown fields/ext never persisted; excerpt path sanitization
- [x] T2 Trust location: user-level `layout.trustStreamPath`, no migration
- [x] T3 Bounded glob matching + config caps
- [x] T4 Staged vs worktree path-list carrier (`true | { differs: string[] }`)
- [x] T5 Capabilities on OpenCode 2.7.0 (observed only where observed)
- [x] T6 Errata E7/E8 (docs only for spec) + explicit tests
- [x] T7 Backlog docs
- [x] GATE: six Linux commands, mutation table, SSOT, push `m4-fixes`

## T1 — Privacy (§13.5, §11.2)

- Pipeline log boundary strips `ext` from the persisted event; adapter parse
  still preserves unknown wire fields in memory (§11.2) but they never reach
  any store file (whole-store grep canaries for unknown field + prompt-like
  text). Decision: ADR-0007 T1.
- Excerpt blob path sanitizer (`sanitizePrivatePaths` in
  `src/schema/redact.ts`, wired into `buildExcerpt`): repo root →
  repo-relative, home dir → `~`, other absolute paths → `<abs>`, with
  stack-trace paths covered; applied before blob persistence and report
  quoting.
- Tests: `test/security/privacy-persistence.test.ts`,
  `test/schema/redact.test.ts`, `test/verify/runner.test.ts`.
- Mutations (isolated, restored): T1-M1 persist ext (remove log strip) —
  caught by 2 tests; T1-M2 skip `<abs>` rewrite — caught by 2 tests; T1-M3
  skip repo-relative rewrite — caught by 3 tests.

## T2 — Trust location (§6.1, §10.2)

- Trust read/write/verification moved from per-repo `streamPath(repoId,
  '_trust')` to user-level `layout.trustStreamPath` with lock base
  `layout.trustBase` (`trust/_trust`) and chain-only `verifyTrustStream`.
  `appendUserTrustRecord` in `src/store/log.ts`; `subject.repoId` remains
  the isolation key for check-sets.
- No migration: legacy per-repo `_trust` is ignored and must be re-approved
  (ADR-0007 T2, README "Trust storage").
- `doctor` reports `trust: ... location=<path>` and inspects the `_trust`
  lock/leftovers.
- Tests: `test/verify/trust.test.ts` (isolation, legacy ignored, tamper,
  repo-subject), `test/modules/guard/trust.test.ts`,
  `test/cli/doctor.test.ts`, `test/cli/trust-agent-config.test.ts`.
- Mutation (isolated, restored): T2-M1 read legacy per-repo trust location —
  caught by 7 tests in `test/verify/trust.test.ts`.

## T3 — Bounded glob matching + config caps (§10.1)

- `matchParts` replaced recursive `**` matching with iterative DP over
  path/pattern segments (O(path length × pattern length) time, O(pattern
  segments) memory).
- `configSchema` caps `protected.paths` and `checks.*.when.paths` globs at
  ≤256 chars and ≤4 `**` occurrences with clear messages surfaced through
  `ConfigError`.
- Tests: `test/modules/guard/corpus.test.ts` (normal-pattern equivalence
  corpus, adversarial bounded-time), `test/config/config.test.ts` (caps,
  boundaries, `ConfigError` surfacing).
- Mutations (isolated, restored): T3-M1 remove caps — caught by 5 tests;
  T3-M2 restore recursive matcher — caught by adversarial time-bound test.

## T4 — Staged vs worktree path list (E4 / M1-10, §7.4)

- Schema/type now `stagedMatchesWorktree?: true | { differs: string[] }`
  (`src/schema/snapshots.ts`, `src/store/snapshot.ts`); snapshot computes
  sorted exact differing paths capped at 20.
- Commit-tier paths (CLI `verify --tier commit`, hook `commit.pre`) use an
  index-tree subject and matching evidence snapshots; report adds
  `staged-worktree: differs (checks ran on the working tree) paths=...`.
  `evidence show|list` evaluates index-tree evidence only while the worktree
  still matches the index, preserving pre-commit freshness/staleness.
- Tests: `test/schema/types.test.ts`, `test/store/snapshot.test.ts`
  (exact/sorted/cap 20), `test/verify/report.test.ts`,
  `test/cli/verify-cli.test.ts`, `test/integration/pre-commit.test.ts`.
- Mutations (isolated, restored): T4-M1 remove path-list cap — caught by
  snapshot cap test; T4-M2 suppress report warning line — caught by report and
  CLI tests.

## T5 — OpenCode 2.7.0 capability confidence (§11.2, §11.5, §15.2)

- Recorded the exact v2.7.0 observations in `docs/M3-manual-acceptance.md`
  (pre-tool block via live canary, edit feedback U1, completion
  feedback-retry U2) and marked only those three `observed` for `2.7.0` in
  `src/adapters/opencode/capabilities.ts`; `2.6.6` keeps its observed set,
  `session.created` and unrecorded versions stay `assumed`.
- Planner points now carry additive `confidence`; `doctor` prints the
  detected version and per-intent confidence (`version=...`,
  `confidence=observed|assumed`) via the planner.
- Tests: `test/adapters/opencode.test.ts` (2.6.6/2.7.0 observed set, 2.7.1
  and others assumed), `test/pipeline/planner.test.ts` (per-version
  confidence), `test/cli/doctor.test.ts` (doctor line per version).
- Mutations (isolated, restored): T5-M1 mark all versions observed — caught
  by 3 tests; T5-M2 mark unobserved `session.created` observed — caught by 3
  tests.

## T6 — Errata E7/E8 + explicit tests (§6.4.2, §18.1, Appendix A, §12.3)

- Added `docs/SPEC_ERRATA.md` E7 with exact current/replacement text for
  §6.4.2 paragraph after table, §18.1 limitation 12 bullet and Appendix A lock
  bullet: ESRCH means dead on every platform; macOS identity confirms only
  `live`/`ambiguous`, never `pid-reused`; reused-PID/unreadable identity stays
  `ambiguous` and needs `log unlock`.
- Added E8 with §12.3 failure-table row and post-table note: at `commit.pre`
  an unverified result blocks the commit (verify CLI exit 20) and a
  verify-module crash/timeout/invalid output contributes `unverified` and
  denies (`verify-unavailable`). Spec file untouched; entries marked Proposed.
- Explicit tests: `test/store/liveness.test.ts` E7/T6 (darwin ESRCH is dead
  via injected readers, runs on Linux, identity reader not called);
  `test/pipeline/pipeline.test.ts` E8/T6 (verify module failures deny at
  `commit.pre`).
- Mutations (isolated, restored): T6-M1 darwin ESRCH → ambiguous — caught by
  liveness tests; T6-M2 remove `commit.pre` deny override — caught by E8/T6.

## GATE — Linux six commands, mutations, docs, push

- Environment: Linux `7.3.11-arch1-2`, Node `v26.15.1`, pnpm `v12.30.1`;
  test fixtures isolated to `/tmp/opencode` temp HOME/XDG/state/repos.
- Observed six commands (exit 0): `pnpm install --frozen-lockfile` (lockfile
  up to date), `pnpm typecheck`, `pnpm lint`, `pnpm depcheck` (86 modules / 423
  dependencies, no violations), `pnpm test` (**77 test files / 603 tests
  passed**), `pnpm build`.
- Mutation table (isolated source mutation + targeted test, restored after
  each; 12/12 caught):

| ID | Mutation | Caught by |
|---|---|---|
| T1-M1 | Persist adapter `ext` in log | privacy tests (2) |
| T1-M2 | Skip `<abs>` path rewrite | sanitizer tests (2) |
| T1-M3 | Skip repo-relative path rewrite | sanitizer tests (3) |
| T2-M1 | Read legacy per-repo trust stream | trust tests (7) |
| T3-M1 | Remove glob length/`**` caps | config tests (5) |
| T3-M2 | Restore recursive glob matcher | adversarial timing test |
| T4-M1 | Remove 20-path `differs` cap | snapshot cap test |
| T4-M2 | Suppress staged-worktree report warning | report + CLI tests |
| T5-M1 | Mark all agent versions observed | adapter/planner/doctor tests (3) |
| T5-M2 | Mark unobserved `session.created` observed | adapter/planner/doctor tests (3) |
| T6-M1 | Classify darwin `ESRCH` as ambiguous | liveness tests (2) |
| T6-M2 | Remove `commit.pre` verify-failure deny override | E8/T6 pipeline test |

- Docs/SSOT updated: test matrix, `docs/UNRESOLVED.md`, `docs/adr/0007-m4-fixes.md`,
  `docs/agent/{VALIDATION,CURRENT_STATE,TASKS,DECISIONS,SESSION_HANDOFF,CHANGELOG}.md`.
- Branch `m4-fixes` pushed to `origin/m4-fixes`; no merge or tag performed.

# Current State

Last updated: 2026-12-29

## Repository / Branch

- **Branch:** `m3-hook`
- **HEAD:** `49379cc` (`docs(m3): record Phase C commit in progress log`)
- **Base:** `main` @ `c811e75` (tag `m2`); tags in repository: `m0`, `m1`,
  `m2`, `spec-v1.3`
- **Working tree:** dirty. Uncommitted work includes M3 Phase D/E
  implementation, tests, and documentation updates (see "Uncommitted work"
  below) plus the initial SSOT files (`docs/agent/`, `AGENTS.md`,
  `ARCHITECTURE.md`). Nothing has been committed or pushed.

## Milestone State

| Milestone | State | Evidence |
|---|---|---|
| M0 Foundation | Complete (tag `m0`) | `docs/progress/M1.md` baseline; ADR-0001 |
| M1 Store | Complete (tag `m1`) | `docs/progress/M1.md`, `docs/adr/0002` |
| M2 Verification engine | Complete (tag `m2` @ `c811e75`; manual acceptance pending per README) | `docs/progress/M2.md`, `docs/adr/0004` |
| M3 Hook path + OpenCode adapter | Phases 0/A/B/C committed; Phases D/E implemented in working tree, tests and docs updated; manual real-agent acceptance pending | `docs/progress/M3.md`, `docs/adr/0005-m3-opencode-first.md`, matrix all rows `done` |

## M3 Implementation Summary (working tree)

- OpenCode adapter install/uninstall/probe: `src/adapters/opencode/index.ts`
  and `plugin.ts`; user/project scopes under `<root>/plugins/agentkit.js`;
  marker-managed updates, `.bak` backup, idempotence, refusal for existing
  unmarked files, user content preserved on uninstall; generated plugin is
  self-contained ESM with absolute paths and no disable switches.
- OpenCode V2 plugin behavior: `tool.execute.after` edit/write feedback only;
  `experimental.idle` + `session.idle` completion feedback-retry with
  `maxBlocks=2` and `continuation:true`; `session.created` observe; no
  `execute.before` subscription (Guard arrives in M4); stdout pollution and
  launch/timeout fail-open handled.
- Doctor: `src/modules/doctor.ts`; reports honest pre-tool enforcement
  `not installed (Guard arrives in M4)`, install/digest/probe per scope,
  truth rows `configured-only`/`unknown` (never `verified` without live
  canary), store/log/lock/trust health, `degraded.log` counts, paths, flags.
- CLI wiring: `init --agent opencode [--scope user|project] [--apply]`,
  `uninstall --agent opencode [--scope]`, `doctor` (`--live`/`--print-anchor`
  reserved in M3), `bench hook [--runs N]`, `hook` entry.
- Testing: added adapter install/plugin tests, doctor tests, shared adapter
  contract test, integration U1/U2/U3 tests, bench smoke test, and updated
  pre-commit integration for M3-R-4. All M3 matrix rows are `done`; none
  `MISSING`.
- Bench (Linux, Node v26.15.1, n=10): fallback p50 35.85 ms / p95 37.61 ms;
  full pipeline p50 139.35 ms / p95 142.08 ms (recorded in
  `docs/benchmarks.md`).

## Uncommitted Work

Modified tracked files (M3 Phase D/E/docs):
`docs/UNRESOLVED.md`, `docs/adr/0005-m3-opencode-first.md`,
`docs/benchmarks.md`, `docs/progress/M3-test-matrix.md`,
`docs/progress/M3.md`, `src/adapters/opencode/parse.ts`, `src/cli.ts`,
`test/integration/pre-commit.test.ts`.

Untracked files (M3 Phase D/E):
`src/adapters/opencode/index.ts`, `src/adapters/opencode/plugin.ts`,
`src/bench/hook.ts`, `src/modules/doctor.ts`,
`test/adapters/install.test.ts`, `test/adapters/opencode-plugin.test.ts`,
`test/cli/bench.test.ts`, `test/cli/doctor.test.ts`,
`test/contract/adapter-contract.test.ts`, `test/helpers/plugin-harness.ts`,
`test/integration/m3-u1.test.ts`, `test/integration/m3-u2.test.ts`,
`test/integration/m3-u3.test.ts`.

Untracked SSOT files:
`docs/agent/` (this directory) and `AGENTS.md`, `ARCHITECTURE.md`.

## Verification Snapshot

See `docs/agent/VALIDATION.md` for the dated command log. Latest full Linux
run on this working tree: see the final entry there (all six commands
green, 62 test files / 512 tests passed before the SSOT docs were added; the
SSOT docs add no tests). Re-run before claiming current results.

## Constraints / Active Deferred Items

- `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` are frozen and must
  never be edited.
- M3 completion gate is soft (`feedback-retry`); git pre-commit remains the
  hard backstop.
- Guard, pre-tool enforcement, live canary (`doctor --live`) and additional
  agents are M4/M5 scope (see `docs/UNRESOLVED.md` M3-01/M3-02/M3-03).
- No commit or push has been made for Phase D/E or the SSOT files; do not
  commit/push unless the user explicitly asks.

## Next Action

1. Address user review/requested changes for M3 Phase D/E + SSOT docs.
2. If explicitly authorized: commit the M3 work in logical Phase D/E/docs
   commits on `m3-hook` (do not merge/tag/rebase/amend/push unless asked).
3. Maintainer manual acceptance with real OpenCode remains open (M3-03).

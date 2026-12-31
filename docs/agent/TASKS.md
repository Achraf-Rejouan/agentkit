# Tasks

Last updated: 2026-12-31

Status values: `todo` | `in-progress` | `blocked` | `done`.

Agents: claim a task before editing by setting owner/worktree/branch and
moving it to `in-progress`. Use separate Git worktrees for parallel coding.
Do not edit files listed under another active task's scope.

## Active Tasks and File Ownership

Currently **one task is claimed**: `M6` release readiness on `m6-release` in
the repo root. M4.1 (audit fixes T1–T7 + spec errata Revision 1.6) is merged
to `main` and tagged `m4.1`.

| Task ID | Status | Owner | Worktree / branch | Scope / files | Notes |
|---|---|---|---|---|---|
| `M6` | in-progress | current session | `m6-release` / repo root | `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, `package.json`, `docs/threat-model.md`, `docs/limitations.md`, `docs/compat-matrix.md`, `docs/name-availability.md`, `docs/agent/**`, `docs/progress/M6.md`, tests | M6-lite release readiness: docs, MIT license, 0.1.0 version, packaging + tarball install test, compat matrix, name check, final consistency pass; no merge/tag/push to main |
| `M4` | done | current session | `m4-guard` / repo root | `src/modules/guard/**`, `src/modules/doctor*.ts`, `src/pipeline/**`, `src/hook/**`, `src/adapters/opencode/**`, `src/schema/**`, `src/store/git.ts`, `src/cli.ts`, `docs/adr/0006-m4-guard.md`, `docs/progress/M4*`, `docs/M4-manual-acceptance.md`, `docs/SPEC_ERRATA.md`, tests | Guard v1 per D1–D7; matrix all `done`; 19/19 mutations caught (12 original + 7 follow-up); real canary verified OpenCode 2.7.0; commits `504fc21`, `a1ea238`, `45d5342`, `4ea56ef`, `1afe425` + follow-up docs commit on `m4-guard` |
| `M4-HARDEN` | done | current session | `m4-guard` / repo root | `src/store/git.ts`, `test/store/git.test.ts`, `test/integration/m4-u4.test.ts`, `test/modules/guard/shortcuts.test.ts`, `docs/SPEC_ERRATA.md`, docs | Cat-file oid 40/64 pre-spawn validation and option/non-blob/oid refusal; whole-store shortcut privacy grep; 7/7 follow-up mutations caught; errata consolidated; 76 files / 580 tests green (`1afe425`) |
| `M4-FIXES` | done | current session | `m4-fixes` / repo root | T1–T7: `src/adapters/opencode/**`, `src/schema/**`, `src/pipeline/**`, `src/modules/**`, `src/store/**`, `src/cli.ts`, tests, `docs/**` | Audit-fixes round complete: T1–T7 done (privacy, trust location, bounded glob, staged/worktree path list, 2.7.0 capability confidence, errata E7/E8 + tests, backlog docs; ADR-0007 T1–T7); six Linux gates green (77 files / 603 tests); 12/12 audit mutations caught; `m4-fixes` pushed, no merge/tag |

## Backlog / Follow-ups

| Task ID | Status | Owner | Scope | Notes / acceptance |
|---|---|---|---|---|
| `M4-MERGE` | done | current session | merge `m4-guard` into `main`, tag `m4`, push `main --tags` | CI `1da1d8a` success; ff-only merge `main` @ `51e7d64`, tag `m4` pushed, `origin/main` pushed |
| `M4-ERRATUM` | done | current session | apply spec errata in `docs/SPEC_ERRATA.md` | User explicitly authorized editing the two frozen spec files; E1–E3 Revision 1.4, E4–E6 applied in Revision 1.5 (`docs: spec errata rev 1.5`); M1-10 code follow-up remains |
| `M1-10-CONFORM` | done | current session | implement `stagedMatchesWorktree: true | { differs: string[] }` (≤ 20) in schema/snapshot/report/tests | Closed by M4-FIXES T4: schema/snapshot/report/CLI/pre-commit tests + mutations caught (ADR-0007 T4) |
| `M4-FIX-PM-SCRIPTS` | todo | unassigned | Guard one-level inspection of package-manager script bodies (post-V1) | Post-V1 backlog; recorded by M4-FIXES T7 |
| `M4-FIX-TRUST-TTY` | won't-fix | unassigned | Trust-append TTY enforcement in library | Same-user limitation; CLI enforces TTY, library does not and will not; recorded by M4-FIXES T7 |
| `M3-MANUAL` | done | 2026-12-30 docs session | real OpenCode with generated plugin | Observed on OpenCode `v2.7.0` with scripted local mock provider: U1 edit feedback + U2 bounded completion re-prompt; `docs/M3-manual-acceptance.md`; M3-03 closed; capability table updated for observed v2.7.0 hooks and M4-04 closed by M4-FIXES T5 |

## Completed Tasks (Reference)

| Task ID | Summary | Evidence |
|---|---|---|
| `M3-D` | OpenCode adapter end to end (D1–D10) | `docs/progress/M3.md` Phase D; ADR-0005; tag `m3` |
| `M3-E` | Benchmark E1 + docs wrap-up | `docs/progress/M3.md` Phase E; `docs/benchmarks.md` |
| `M3-MANUAL` | Real OpenCode `v2.7.0` manual acceptance (scripted local mock provider) | `docs/M3-manual-acceptance.md`; `docs/agent/VALIDATION.md` 2026-12-30 entry |
| `SSOT-1` | Tool-agnostic SSOT docs | `AGENTS.md`, `ARCHITECTURE.md`, `docs/agent/**` |
| `M4` | Guard v1 (rules, trust/tamper, shortcuts, pre-tool enforcement, live canary, truth, `policy test`) | `docs/progress/M4.md`; `docs/adr/0006-m4-guard.md`; `docs/progress/M4-test-matrix.md` (all `done`, no `MISSING`); `docs/M4-manual-acceptance.md`; `docs/SPEC_ERRATA.md`; commits `504fc21`, `a1ea238`, `45d5342`, `4ea56ef`, `1afe425` + docs commit |
| `M4-HARDEN` | Pre-acceptance hardening (cat-file oid validation/options, whole-store shortcut privacy, H1–H7 mutations, SPEC_ERRATA consolidation) | `docs/progress/M4.md`; `src/store/git.ts`; `test/store/git.test.ts`; `test/integration/m4-u4.test.ts`; `docs/SPEC_ERRATA.md`; commit `1afe425` |

## How to Add a Task

Use `docs/agent/templates/task.md`; include ID, status, owner, worktree/branch,
scope files, acceptance checks, and notes. Update this file on every status
change and remove or reassign file ownership when the task completes.

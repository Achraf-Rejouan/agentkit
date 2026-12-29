# Tasks

Last updated: 2026-12-29

Status values: `todo` | `in-progress` | `blocked` | `done`.

Agents: claim a task before editing by setting owner/worktree/branch and
moving it to `in-progress`. Use separate Git worktrees for parallel coding.
Do not edit files listed under another active task's scope.

## Active Tasks and File Ownership

Currently **no task is claimed by another active worktree**. The working tree
on `m3-hook` contains uncommitted M3 Phase D/E and SSOT changes; treat them as
owned by the current session until reviewed/handed off.

| Task ID | Status | Owner | Worktree / branch | Scope / files | Notes |
|---|---|---|---|---|---|
| `M3-D` | done (working tree, uncommitted) | current session | `m3-hook` / repo root | `src/adapters/opencode/{index,plugin,parse}.ts`, `src/modules/doctor.ts`, `src/cli.ts`, matching tests | OpenCode install/uninstall/plugin/doctor; waiting user review/commit authorization |
| `M3-E` | done (working tree, uncommitted) | current session | `m3-hook` / repo root | `src/bench/hook.ts`, `docs/benchmarks.md`, `test/cli/bench.test.ts`, M3 docs/matrix | E1 bench recorded; all matrix rows `done`; waiting user review/commit authorization |
| `SSOT-1` | done (working tree, uncommitted) | current session | `m3-hook` / repo root | `docs/agent/**`, `AGENTS.md`, `ARCHITECTURE.md` | Tool-agnostic file-based SSOT docs; no product features/refactors |

## Backlog / Follow-ups

| Task ID | Status | Owner | Scope | Notes / acceptance |
|---|---|---|---|---|
| `M3-COMMIT` | todo (blocked on user permission) | unassigned | M3 Phase D/E + docs + SSOT | Do not commit/push unless user explicitly requests; then commit logical phases on `m3-hook` without merge/tag/rebase/amend/force-push |
| `M3-MANUAL` | todo | maintainer | real OpenCode with generated plugin | M3 acceptance manual run: edit feedback + completion gate block against scratch repo/temp HOME/XDG; see `docs/UNRESOLVED.md` M3-03 |
| `M4` | todo (future milestone) | unassigned | Guard, pre-tool enforcement, live canary | Read `PROJECT_SPEC.md` §17 M4 and plan only after M3 acceptance; update ADRs/matrix first |

## Completed Tasks (Reference)

| Task ID | Summary | Evidence |
|---|---|---|
| `M3-D` | OpenCode adapter end-to-end (D1–D10) | `docs/progress/M3.md` Phase D; `docs/adr/0005-m3-opencode-first.md`; tests in `test/adapters/`, `test/cli/doctor.test.ts`, `test/contract/`, `test/integration/m3-u{1,2,3}.test.ts` |
| `M3-E` | Benchmark E1 + docs wrap-up | `docs/progress/M3.md` Phase E; `docs/benchmarks.md`; `test/cli/bench.test.ts`; matrix all `done` |
| `SSOT-1` | Tool-agnostic SSOT docs | `AGENTS.md`, `ARCHITECTURE.md`, `docs/agent/**` |

## How to Add a Task

Use `docs/agent/templates/task.md`; include ID, status, owner, worktree/branch,
scope files, acceptance checks, and notes. Update this file on every status
change and remove or reassign file ownership when the task completes.

# Tasks

Last updated: 2026-12-30

Status values: `todo` | `in-progress` | `blocked` | `done`.

Agents: claim a task before editing by setting owner/worktree/branch and
moving it to `in-progress`. Use separate Git worktrees for parallel coding.
Do not edit files listed under another active task's scope.

## Active Tasks and File Ownership

Currently **no task is claimed by another active worktree**. M4 is complete on
branch `m4-guard` (repo root) and remains unmerged per instructions.

| Task ID | Status | Owner | Worktree / branch | Scope / files | Notes |
|---|---|---|---|---|---|
| `M4` | done | current session | `m4-guard` / repo root | `src/modules/guard/**`, `src/modules/doctor*.ts`, `src/pipeline/**`, `src/hook/**`, `src/adapters/opencode/**`, `src/schema/**`, `src/store/git.ts`, `src/cli.ts`, `docs/adr/0006-m4-guard.md`, `docs/progress/M4*`, `docs/M4-manual-acceptance.md`, tests | Guard v1 per D1–D7; matrix all `done`; 12/12 mutations caught; real canary verified OpenCode 2.7.0; commits `504fc21`, `a1ea238`, `45d5342` + final metadata commit on `m4-guard` |

## Backlog / Follow-ups

| Task ID | Status | Owner | Scope | Notes / acceptance |
|---|---|---|---|---|
| `M4-MERGE` | todo (blocked on user request) | unassigned | merge `m4-guard` into `main` | Do not merge/tag/push unless user explicitly requests; final M4 report lists merge commands |
| `M4-ERRATUM` | todo | maintainer | apply proposed §7.2 erratum (M4-01) | `cat-file blob <oid>` additive to hardened Git helper whitelist; frozen spec not edited by agents |
| `M3-MANUAL` | todo | maintainer | real OpenCode with generated plugin | M3 manual acceptance (edit feedback + completion re-prompt) still separate; v2.7.0 pre-tool canary verified by M4, edit/completion observations remain v2.6.6-only (M4-04) |

## Completed Tasks (Reference)

| Task ID | Summary | Evidence |
|---|---|---|
| `M3-D` | OpenCode adapter end to end (D1–D10) | `docs/progress/M3.md` Phase D; ADR-0005; tag `m3` |
| `M3-E` | Benchmark E1 + docs wrap-up | `docs/progress/M3.md` Phase E; `docs/benchmarks.md` |
| `SSOT-1` | Tool-agnostic SSOT docs | `AGENTS.md`, `ARCHITECTURE.md`, `docs/agent/**` |
| `M4` | Guard v1 (rules, trust/tamper, shortcuts, pre-tool enforcement, live canary, truth, `policy test`) | `docs/progress/M4.md`; `docs/adr/0006-m4-guard.md`; `docs/progress/M4-test-matrix.md` (all `done`, no `MISSING`); `docs/M4-manual-acceptance.md`; commits `504fc21`, `a1ea238`, `45d5342` + metadata commit |

## How to Add a Task

Use `docs/agent/templates/task.md`; include ID, status, owner, worktree/branch,
scope files, acceptance checks, and notes. Update this file on every status
change and remove or reassign file ownership when the task completes.

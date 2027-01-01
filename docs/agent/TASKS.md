# Tasks

Last updated: 2027-01-01

Status values: `todo` | `in-progress` | `blocked` | `done`.

Agents: claim a task before editing by setting owner/worktree/branch and
moving it to `in-progress`. Use separate Git worktrees for parallel coding.
Do not edit files listed under another active task's scope.

## Active Tasks and File Ownership

Currently **no active task**; `M6` is complete on `m6-release` (repo root) and
is awaiting maintainer merge/tag. M4.1 (audit fixes T1–T7 + spec errata
Revision 1.6) is merged to `main` and tagged `m4.1`.

| Task ID | Status | Owner | Worktree / branch | Scope / files | Notes |
|---|---|---|---|---|---|
| `M6` | done | current session | `m6-release` / repo root | `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, `package.json`, `src/version.ts`, `src/cli.ts`, `docs/threat-model.md`, `docs/limitations.md`, `docs/compat-matrix.md`, `docs/name-availability.md`, `scripts/generate-compat-matrix.mjs`, `test/cli/version.test.ts`, `test/release/**`, `docs/agent/**`, `docs/progress/M6.md`, `docs/adr/0008-m6-release.md` | M6-lite release readiness complete: docs, MIT license, 0.1.0 version, packaging + tarball install test, compat matrix, name check (no rename), consistency pass; six Linux gates green (80 files / 608 tests); committed `a1c648e`, `0287b92` + final docs commit; pushed `origin/m6-release`; no merge/tag to `main` |
| `M4-FIXES` | done | current session | `m4-fixes` / repo root | T1–T7 scope; merged to `main` and tagged `m4.1` | Audit-fixes round merged (`ebdf479`, tag `m4.1`) after M4 report |
| `M4` | done | current session | `m4-guard` / repo root | Guard v1 scope | Guard v1 complete; merged/tagged `m4` |
| `M4-HARDEN` | done | current session | `m4-guard` / repo root | Cat-file/shortcut hardening | Hardening complete; 19/19 mutations caught |

## Backlog / Follow-ups

| Task ID | Status | Owner | Scope | Notes / acceptance |
|---|---|---|---|---|
| `M6-MERGE` | todo | maintainer | merge `m6-release` into `main`, tag `v0.1.0`, push `main --tags` | Not performed from `m6-release`. Exact commands: `git switch main && git merge --ff-only m6-release && git tag -a v0.1.0 -m "agentkit 0.1.0" && git push origin main --tags`. Public npm publish remains blocked by existing `agentkit` placeholder (`docs/name-availability.md`). |
| `M4-FIX-PM-SCRIPTS` | todo | unassigned | Guard one-level inspection of package-manager script bodies (post-V1) | Post-V1 backlog; recorded by M4-FIXES T7 |
| `M4-FIX-TRUST-TTY` | won't-fix | unassigned | Trust-append TTY enforcement in library | Same-user limitation; CLI enforces TTY, library does not and will not; recorded by M4-FIXES T7 |
| `M1-09` | open | unassigned | `partialPaths` membership semantics in `docs/UNRESOLVED.md` | Implemented per draft; spec under-specified |
| `M2-01` | open | unassigned | Non-`full` selection methods (M2-01 deferred) | Non-blocking; see `docs/UNRESOLVED.md` |
| `M2-02` | open | unassigned | Standalone loop-control consumer beyond hook pipeline | Non-blocking; see `docs/UNRESOLVED.md` |

## Completed Tasks (Reference)

| Task ID | Summary | Evidence |
|---|---|---|
| `M3-D` | OpenCode adapter end to end (D1–D10) | `docs/progress/M3.md` Phase D; ADR-0005; tag `m3` |
| `M3-E` | Benchmark E1 + docs wrap-up | `docs/progress/M3.md` Phase E; `docs/benchmarks.md` |
| `M3-MANUAL` | Real OpenCode `v2.7.0` manual acceptance (scripted local mock provider) | `docs/M3-manual-acceptance.md`; `docs/agent/VALIDATION.md` 2026-12-30 entry |
| `SSOT-1` | Tool-agnostic SSOT docs | `AGENTS.md`, `ARCHITECTURE.md`, `docs/agent/**` |
| `M4` | Guard v1 (rules, trust/tamper, shortcuts, pre-tool enforcement, live canary, truth, `policy test`) | `docs/progress/M4.md`; `docs/adr/0006-m4-guard.md`; `docs/M4-manual-acceptance.md`; `docs/SPEC_ERRATA.md`; tag `m4` |
| `M4-HARDEN` | Pre-acceptance hardening (cat-file oid/options, whole-store shortcut privacy, H1–H7 mutations, SPEC_ERRATA consolidation) | `docs/progress/M4.md`; `docs/SPEC_ERRATA.md`; `1afe425` |
| `M4-FIXES` | Audit fixes T1–T7 and errata E7/E8 Revision 1.6 | `docs/adr/0007-m4-fixes.md`; `docs/progress/M4-fixes.md`; `docs/SPEC_ERRATA.md`; `tags m4.1` |
| `M6` | M6-lite release readiness 0.1.0 | `docs/progress/M6.md`; ADR-0008; `docs/agent/VALIDATION.md` 2027-01-01 entry; commits `a1c648e`, `0287b92` + docs commit |

## How to Add a Task

Use `docs/agent/templates/task.md`; include ID, status, owner, worktree/branch,
scope files, acceptance checks, and notes. Update this file on every status
change and remove or reassign file ownership when the task completes.

# Session Handoff

- **Date / agent:** 2026-12-30 / OpenCode (M4 Guard v1 + pre-acceptance hardening session)
- **Branch / HEAD:** `m4-guard`; implementation `504fc21`, tests `a1ea238`,
  docs `45d5342`/`4ea56ef`, hardening code/tests `1afe425`, plus follow-up
  hardening docs commit on top (run `git log --oneline -6` for exact HEAD).
  Branch pushed to `origin/m4-guard`.
- **Worktree:** repo root `/home/achraf_rejouan/Downloads/Projects/agentkit`
- **Working tree state:** clean after follow-up docs commit; no merge/tag/push
  to `main`. `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md`
  untouched.
- **Assigned task ID / status:** `M4` / `M4-HARDEN` — done on `m4-guard`; M4
  report ready.

## Completed This Session

- Implemented M4 Guard v1 per ADR-0006 D1–D7: shell parser/bounded rules,
  profiles and degraded decisions, policy test, agent-config trust/tamper,
  shortcut detection, hardened `cat-file blob`, TTY-only approval CLI,
  OpenCode pre-tool subscription, planner/doctor configured-vs-verified truth,
  persisted BlockStatus, consented isolated live canary and doctor
  provenance/truth/anchor output.
- Added tests: `test/modules/guard/*`, `test/cli/policy-test.test.ts`,
  `test/cli/trust-agent-config.test.ts`, `test/cli/doctor-live.test.ts`,
  `test/integration/m4-u4/u5/u6.test.ts`, plus extensions to adapter/doctor/
  planner/git/hook tests. Test matrix all rows `done`, no `MISSING`.
- Pre-acceptance hardening (`1afe425`):
  - `src/store/git.ts` cat-file oid validated as exactly 40 or 64 lowercase
    hex **before spawning**; leading `-`, whitespace/NUL, `--batch`,
    `--batch-check`, `--filters`, `--textconv`, `-p`, `-t`, extra args and
    tree/commit/tag oids refused; clean-filter/textconv sentinels never run.
  - `test/store/git.test.ts` adds pre-spawn fake-git sentinel, non-blob oid,
    filter/textconv and validation tests (76 files / 580 tests final).
  - `test/integration/m4-u4.test.ts` recursively greps the whole state store
    after the U4 run for secret test contents and added lines (no persistence
    in logs, evidence, reports, cache, blobs, trust or flags).
  - `docs/SPEC_ERRATA.md` consolidates every proposed spec erratum (M1-05,
    M1-06, M1-08, M1-10, M4-01, M4-04/M3-01 OpenCode-first §11.6 + §17 M3/M4)
    with exact section/current/replacement text; frozen spec untouched.
- Ran required mutations in isolated copies and restored each: 19/19 caught
  (original M1–M12 + follow-up H1–H7: unparseable allow, 64 KB cap removal,
  pre-tool crash allow, plugin gate fail-open, missing ask degradation,
  shortcut store leak, swapped/collapsed provenance labels in report + doctor).
- Ran a real consented canary in an isolated `/tmp` scratch repo with temp
  HOME/XDG/state/config against installed OpenCode v2.7.0:
  `live canary: verified agent=opencode version=2.7.0 marker=absent
  denialText=yes exitCode=0`; doctor then reported `truth=verified;
  blocking=blocking` (`docs/M4-manual-acceptance.md`).
- Updated ADR-0006 implementation notes, M4 progress/matrix/manual acceptance,
  `docs/UNRESOLVED.md` (M3-02/M4-02/M4-03 closed; M4-04 added; M4-01 erratum),
  `docs/SPEC_ERRATA.md`, and SSOT docs (`CURRENT_STATE`, `TASKS`,
  `CHANGELOG`, `DECISIONS`, `VALIDATION`, `ARCHITECTURE`).
- Pushed `m4-guard` to `origin/m4-guard`; no merge/tag/push to `main`.

## Verification Actually Run

See `docs/agent/VALIDATION.md` 2026-12-30 entries. Linux 7.3.11-arch1-2, Node
v26.15.1, pnpm v12.30.1: install, typecheck, lint, depcheck (86 modules / 421
dependencies), test (76 files / 580 tests passed), build all exit 0;
benchmark non-gating p50 35.88 ms bootstrap / 145.60 ms pipeline. Mutations 19
planned / 19 run / 19 caught. Real canary verified 2.7.0. No real agent
configs/repos touched.

## Next Action

1. User review and final M4 report acceptance.
2. If user explicitly requests: merge `m4-guard` into `main` using the
   commands in the final report (do not push/tag `main` unless asked).
3. Optional maintainer follow-ups: apply errata in `docs/SPEC_ERRATA.md`
   (user-owned), M3 manual acceptance on v2.7.0 (`M3-03`), review M4-04
   confidence boundary.

## Blockers / Open Questions / Risks

- `docs/SPEC_ERRATA.md` entries are proposals only; `PROJECT_SPEC.md` stays
  frozen.
- M4-04: v2.7.0 pre-tool canary verified; edit/completion capabilities remain
  recorder-observed only on v2.6.6 until M3 manual acceptance is repeated on
  v2.7.0.
- M3-03 M3 maintainer manual acceptance remains separate.
- M1-10 `stagedMatchesWorktree` path-list erratum remains open for maintainer.

## Files Touched / Ownership Notes

- Implementation: `src/modules/guard/**`, `src/modules/doctor-canary.ts`,
  `src/modules/doctor.ts`, `src/schema/{truth,events,adapters,index}.ts`,
  `src/pipeline/{pipeline,planner,truth}.ts`, `src/hook/main.ts`,
  `src/adapters/opencode/{plugin,capabilities}.ts`, `src/cli.ts`,
  `src/store/git.ts`.
- Tests: `test/modules/guard/**`, `test/cli/{policy-test,trust-agent-config,
  doctor-live}.test.ts`, `test/integration/m4-u{4,5,6}.test.ts`, updated
  adapter/doctor/planner/git/hook tests, shortcut/whole-store assertions.
- Docs: `docs/adr/0006-m4-guard.md`, `docs/progress/M4*.md`,
  `docs/M4-manual-acceptance.md`, `docs/SPEC_ERRATA.md`,
  `docs/UNRESOLVED.md`, `docs/agent/{CURRENT_STATE,TASKS,DECISIONS,CHANGELOG,
  SESSION_HANDOFF,VALIDATION}.md`, `ARCHITECTURE.md`.
- No uncommitted work remains after final follow-up docs commit; no other
  worktree was active.

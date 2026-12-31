# Session Handoff

- **Date / agent:** 2026-12-30/31 / OpenCode (M4 Guard v1, M3 manual acceptance, spec errata rev 1.5)
- **Branch / HEAD:** `main` @ `51e7d64` (tag `m4`), fast-forwarded from
  `m4-guard` and pushed to `origin/main`; tags `m0`–`m4` and `spec-v1.3`.
  M4 implementation `504fc21`, tests `a1ea238`, docs `45d5342`/`4ea56ef`,
  hardening code/tests `1afe425`, errata consolidation `1da1d8a`, M3 manual
  acceptance docs `7c81982`, spec errata `51e7d64` (`docs: spec errata rev 1.5`).
- **Worktree:** repo root `/home/achraf_rejouan/Downloads/Projects/agentkit`
- **Working tree state:** clean; `main` pushed with tags. `gh run list
  --branch m4-guard --limit 3` showed the latest `m4-guard` CI run (`1da1d8a`)
  completed `success`; merge was `--ff-only`.
- **Assigned task ID / status:** `M3-MANUAL`, `M4-ERRATUM`, `M4-MERGE` done.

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
    after the U4 run for secret test contents and added lines.
  - `docs/SPEC_ERRATA.md` consolidates every proposed spec erratum E1–E6.
- Ran required mutations in isolated copies and restored each: 19/19 caught
  (original M1–M12 + follow-up H1–H7).
- Ran M3 manual acceptance on real OpenCode v2.7.0 in an isolated `/tmp`
  scratch with isolated HOME/XDG/state/data and a scripted local
  OpenAI-compatible mock LLM provider:
  - U1: edit feedback contained `[agentkit]` / `edit-checks-failed` after the
    bad edit; model fixed `notes.md` to `good content`; `turn.end` passed via
    reused lint evidence; exit 0.
  - U2: bounded completion re-prompt capped at 3 attempts (deny, deny, allow
    with `flags: [unverified]`, `loop-cap`, gate unsatisfied); no fourth request;
    exit 0.
  - `doctor --live`: printed plan and consent message, exit 0.
  - `doctor --live --yes` with local scripted provider config:
    `live canary: verified agent=opencode version=2.7.0 marker=absent denialText=yes exitCode=0`;
    BlockStatus persisted `truth=verified`, `verifiedAgentVersion=2.7.0`,
    `exitCode=2`; subsequent `doctor` reported verified blocking and `flags: none`.
  - Full evidence recorded in `docs/M3-manual-acceptance.md` and the
    2026-12-30 entry in `docs/agent/VALIDATION.md`; M3-03 closed.
- Applied frozen-spec errata E4/E5/E6 from `docs/SPEC_ERRATA.md` into
  `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` (Revision 1.5
  amendment + errata) with explicit user authorization.

## Verification Actually Run

See `docs/agent/VALIDATION.md` 2026-12-30 entries. Linux 7.3.11-arch1-2, Node
v26.15.1, pnpm v12.30.1: install, typecheck, lint, depcheck (86 modules / 421
dependencies), test (76 files / 580 tests passed), build all exit 0;
benchmark non-gating p50 35.88 ms bootstrap / 145.60 ms pipeline. Mutations 19
planned / 19 run / 19 caught. Real M4 canary verified 2.7.0; M3 manual
acceptance on real OpenCode 2.7.0 recorded. No real agent configs/repos touched.

## Next Action

- No pending instructed work. Follow-ups: implement M1-10 `stagedMatchesWorktree`
  path-list carrier conformance; optionally refresh v2.7.0 capability fixtures
  for M4-04; monitor CI on `main` at `51e7d64`.

## Blockers / Open Questions / Risks

- `M4-04`: pre-tool verified and M3 manual edit/completion observed on v2.7.0
  (scripted local provider), but committed recorder fixtures and the code
  capability table remain conservatively `v2.6.6`-only.
- `M3-01`: recorder evidence gaps (`file.edited` omitted, `session.start`
  assumed, v2.6.6-only observed capabilities) remain documented.
- `M1-09`: `partialPaths` membership semantics remain under-specified.
- E4/E5/E6 applied in Revision 1.5; E1–E3 were already applied in Revision 1.4.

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
  `docs/M4-manual-acceptance.md`, `docs/M3-manual-acceptance.md`,
  `docs/SPEC_ERRATA.md`, `docs/UNRESOLVED.md`, `docs/agent/*`, `ARCHITECTURE.md`,
  `PROJECT_SPEC.md`, `MASTER_IMPLEMENTATION_PROMPT.md` (explicit user-authorized
  errata application only).

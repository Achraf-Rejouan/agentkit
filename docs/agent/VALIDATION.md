# Validation Log

Only append commands that were actually run, with date, environment and
observed result. Never write "passed" from memory. Use
`docs/agent/templates/validation-entry.md` for new entries.

Linux is the only gating platform. All tests and fixtures must use temporary
HOME/XDG directories; never touch real agent configs or real repositories.

## 2026-12-29 — M3 Phase D/E + SSOT working tree (`m3-hook` @ `49379cc` + uncommitted changes)

- **Environment:** Linux `7.3.9-arch1-1`, Node `v26.15.1`, pnpm via
  `~/.npm-global/bin`; isolated temp `HOME`/`XDG_STATE_HOME`/`XDG_CONFIG_HOME`
  in tests.
- **Commands run** (final validation after SSOT docs, 2026-12-29):
  - `pnpm install --frozen-lockfile` — green: `Already up to date`, lockfile
    up to date, supply-chain policies pass (`pnpm v12.30.1`).
  - `pnpm typecheck` — green (`tsc --project tsconfig.json --noEmit`).
  - `pnpm lint` — green (`eslint src test`).
  - `pnpm depcheck` — green (`dependency-cruiser`: no violations, 75 modules,
    353 dependencies).
  - `pnpm test` — **62 test files passed, 512 tests passed** (vitest run).
  - `pnpm build` — green (`tsc --project tsconfig.build.json && node
    scripts/build-hook.mjs`).
- **Benchmark (non-gating):** `node dist/cli.js bench hook --runs 10` —
  `bootstrap fallback: p50=35.85ms p95=37.61ms mean=36.02ms`;
  `full pipeline: p50=139.35ms p95=142.08ms mean=139.74ms`.
- **Notes:** M3 matrix all rows `done`; no `MISSING`. Tests cover install/
  uninstall refusal/backup/idempotence, generated plugin behavior, doctor
  truth/diagnostics, shared adapter contract, integration U1/U2/U3, M3-R-4
  pre-commit/bootstrap, and bench smoke. SSOT docs add no tests and no
  product behavior. No commit or push performed.

## Prior Validation Reference

- M1/M2 six-command baselines and phase logs: `docs/progress/M1.md`,
  `docs/progress/M2.md`, `docs/progress/M3.md`; M3 Phase A–C committed
  history is in git on `m3-hook`.

## 2026-12-30 — M4 Guard v1 (`m4-guard` @ `a1ea238`, docs-only changes after gate)

- **Environment:** Linux `7.3.11-arch1-2`, Node `v26.15.1`, pnpm `v12.30.1`
  via `~/.npm-global/bin`; isolated temp `HOME`/`XDG_STATE_HOME`/
  `XDG_CONFIG_HOME`/`XDG_DATA_HOME` and scratch repos in tests/canary.
- **Commands run** (final gate after implementation `504fc21` and tests
  `a1ea238`; subsequent changes were docs-only):
  - `pnpm install --frozen-lockfile` — exit 0: lockfile up to date,
    supply-chain policies pass.
  - `pnpm typecheck` — exit 0 (`tsc --project tsconfig.json --noEmit`).
  - `pnpm lint` — exit 0 (`eslint src test`).
  - `pnpm depcheck` — exit 0 (`dependency-cruiser`: no violations, 86 modules,
    421 dependencies cruised).
  - `pnpm test` — exit 0: **76 test files passed, 576 tests passed**
    (vitest run, Linux; harmless pre-existing `fatal: ambiguous argument
    'HEAD'` noise from empty-temp-repo tests).
  - `pnpm build` — exit 0 (`tsc --project tsconfig.build.json && node
    scripts/build-hook.mjs`).
- **Benchmark (non-gating):** `node dist/cli.js bench hook --runs 10` —
  `bootstrap fallback: p50=35.88ms p95=39.26ms mean=36.23ms`;
  `full pipeline: p50=145.6ms p95=148.02ms mean=145.52ms`.
- **Mutations:** 12/12 caught (isolated source mutation + targeted test run,
  restored after each; details in `docs/progress/M4.md`). Earlier first pass
  had M5/M6 re-run explicitly with exit 1 failure evidence; no mutation
  survived and no mutation left in tree.
- **Real live canary (isolated `/tmp` scratch repo, temp HOME/XDG/state/
  config, installed OpenCode v2.7.0):**
  `live canary: verified agent=opencode version=2.7.0 marker=absent
  denialText=yes exitCode=0`; doctor reported
  `pre-tool enforcement: installed (tool.execute.before; truth=verified;
  blocking=blocking)` and `verified: block signal verified on opencode 2.7.0
  (live canary)`; BlockStatus verifiedAt `2026-12-30T16:26:55.264Z`.
- **Notes:** M4 test matrix all rows `done`, no `MISSING`; no dependency
  added; `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` untouched; no
  real configs/repos modified; no merge/tag/push to `main`. Docs-only changes
  after the gate: M4 progress/matrix/manual acceptance, ADR-0006 notes,
  UNRESOLVED, SSOT state/tasks/handoff/changelog/decisions, ARCHITECTURE.

## 2026-12-30 — M4 follow-up hardening (`m4-guard` @ `1afe425` + docs-only changes)

- **Environment:** Linux `7.3.11-arch1-2`, Node `v26.15.1`, pnpm `v12.30.1`
  via `~/.npm-global/bin`; tests use isolated temp HOME/XDG/state and
  scratch repos. No real configs or repositories touched.
- **Commands run** (final gate after hardening code/tests `1afe425`; remaining
  changes are docs/SSOT/errata only):
  - `pnpm install --frozen-lockfile` — exit 0: lockfile up to date,
    supply-chain policies pass.
  - `pnpm typecheck` — exit 0 (`tsc --project tsconfig.json --noEmit`).
  - `pnpm lint` — exit 0 (`eslint src test`).
  - `pnpm depcheck` — exit 0 (`dependency-cruiser`: no violations, 86 modules,
    421 dependencies cruised).
  - `pnpm test` — exit 0: **76 test files passed, 580 tests passed**
    (vitest run; harmless pre-existing `fatal: ambiguous argument 'HEAD'`
    noise from empty-temp-repo tests).
  - `pnpm build` — exit 0 (`tsc --project tsconfig.build.json && node
    scripts/build-hook.mjs`).
- **Hardening mutations:** 7/7 follow-up caught (H1–H7, isolated source
  mutation + targeted named test run, restored after each; log
  `/tmp/opencode/m4-hardening-mutations.log`), on top of the previous 12/12
  (M1–M12). Total **19 planned / 19 run / 19 caught**:
  - H1 unparseable shell text treated as normal risk → caught by
    `rules.test.ts › denies unparseable and oversized commands`
    (`expected 'allow' to be 'deny'`).
  - H2 64 KB cap removed → caught by
    `corpus.test.ts › fast-path denies >64KB without parsing`.
  - H3 guard crash on shell tool allows pre-tool → caught by
    `failure.test.ts › stub guard crash/timeout/garbage ... › crash`
    (and timeout/garbage cases).
  - H4 generated plugin fails open on bootstrap launch failure → caught by
    `opencode-plugin.test.ts › execute.before denies ... fails closed on
    launch failure/timeout/malformed (M4-LBL-8)` (`promise resolved
    "undefined" instead of rejecting`).
  - H5 ask degradation dropped from `Decision.degradations` → caught by
    `decision.test.ts › sensitive read ask degrades to deny with recorded
    degradation and needsApproval` (`expected [] to deeply equal [...]`).
  - H6 shortcut detection stores added lines → caught by
    `integration/m4-u4.test.ts › flags added skip, removed assertion and
    || true, stores no file contents` whole-state-store recursive grep
    (`not to contain 'UNIQUE_U4_TEST_BODY_SECRET_7c4d'`).
  - H7 provenance labels swapped/collapsed in report + doctor → caught by
    `report.test.ts › exact labels` and `doctor.test.ts › doctor sections
    ...` / `› labels and degraded logging`.
- **Cat-file hardening tests:** `test/store/git.test.ts` now validates oid as
  exactly 40 or 64 lowercase hex before spawn (fake-git sentinel confirms
  invalid short/long/uppercase/nonhex/`-`/whitespace/NUL/`HEAD:a` never
  spawn), refuses `--batch`/`--batch-check`/`--filters`/`--textconv`/`-p`/`-t`
  and non-blob/malformed forms before spawn, refuses tree/commit/tag oids,
  and proves a configured clean filter/textconv sentinel is never run via
  `cat-file blob`.
- **Docs:** `docs/SPEC_ERRATA.md` consolidates proposed errata E1–E6;
  `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` untouched.

## 2026-12-30 — M3 manual acceptance on OpenCode v2.7.0 + live canary

- **Environment:** Linux `7.3.11-arch1-2`, Node `v26.15.1`, installed OpenCode
  `v2.7.0`; fresh throwaway scratch base `/tmp/agentkit-m3-manual-9EQeba` with
  isolated `HOME`, `XDG_STATE_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and two
  scratch git repos (`repo-u1`, `repo-u2`). No real configs or repositories
  touched.
- **Setup actually observed:** in `repo-u1`,
  `node dist/cli.js init --agent opencode --scope project --apply` installed the
  managed project-scope plugin at `.opencode/plugins/agentkit.js` (9227 bytes,
  markers present). Each check set was trusted through the real TTY prompt
  (`trust approve`). Because OpenCode's isolated default free model reported
  `Free usage limit reached`, a local scripted OpenAI-compatible mock LLM on
  `127.0.0.1` was used for OpenCode's provider (same scripted/mock-model
  methodology as M3 Phase 0). The run used the current `m4-guard` build's
  generated plugin (which also contains M4 pre-tool enforcement).
- **U1 (edit feedback fixes file):** `repo-u1` `notes.md` = `seed\n`; trusted
  check `lint` (`node -e` exits 0 only if `notes.md` contains `good`) on
  `[edit, stop, commit]`, completion requirement `{check: lint, minCoverage: full}`;
  prompt `Edit notes.md as requested and finish.` with scripted edits
  `seed` -> `bad content` -> `good content`. After the first real edit, the
  model-visible tool output contained:
  - `Edited notes.md (1 replacement)` followed by `[agentkit]`,
    `evaluated: warn risk=normal`,
    `finding medium verify [edit-checks-failed] edit checks unsatisfied`,
    `verify report`, `gate: verdict=unsatisfied`,
    `check lint: source=ran status=failed reason=policy:failed`.
  - After the fixing edit: plain `Edited notes.md (1 replacement)` (no
    `[agentkit]` failure feedback); final model reply
    `U1_EDIT_DONE good content`; file on disk ended `good content`.
  - Stream: `tool.pre` allow, `tool.post` warn/edit-checks-failed, second
    `tool.post` allow, `turn.end` allow with
    `check lint: source=reused status=passed`; exit 0.
- **U2 (bounded completion re-prompt):** `repo-u2` `notes.md` =
  `unchanged\n`; trusted check `failing` (`node -e process.exit(1)`) on
  `[edit, stop, commit]`, completion requirement full; prompt
  `Attempt completion and stop.`; scripted model always replied
  `U2_FAILED_ATTEMPT_n`. Real OpenCode v2.7.0 attempted 3 total
  (`U2_FAILED_ATTEMPT_1`, `_2`, `_3`), no fourth request. Re-prompt 1
  model-visible text: `evaluated: denied risk=low`,
  `finding high verify [completion-gate] completion checks not satisfied`,
  `verify report`, `gate: verdict=unsatisfied`,
  `check failing: source=ran status=failed reason=policy:failed`; re-prompt 2
  had `check failing: source=reused status=failed reason=policy:failed` (same
  `evaluated: denied ... completion-gate`). Stream: 3 `turn.end` events with
  `continuation` None/true/true; decisions verdicts deny, deny, allow with
  flags `['unverified']` on the third; third report starts
  `evaluated: allowed risk=low UNVERIFIED`, includes
  `finding medium verify [loop-cap] completion gate not satisfied; allowing with UNVERIFIED`
  and gate verdict unsatisfied (`check failing: source=reused status=failed`).
  Exit 0.
- **Doctor/live canary (from `repo-u1`, isolated env):**
  - `node dist/cli.js doctor --live` — exit 0; printed `live canary plan:`
    with `isolated scratch=yes home=yes state=yes config=yes` and
    `live canary: consent required; re-run with --live --yes`.
  - `node dist/cli.js doctor --live --yes` (with `OPENCODE_CONFIG` pointing at
    the local scripted provider config) — exit 0; printed
    `live canary: verified agent=opencode version=2.7.0 marker=absent denialText=yes exitCode=0`,
    `pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)`,
    `agent=opencode class=gate truth=verified exitCode=2 verifiedAgentVersion=2.7.0 verifiedAt=2026-12-30T17:02:46.306Z`,
    `verified: block signal verified on opencode 2.7.0 (live canary)`,
    `flags: none`.
  - Model-visible canary tool result:
    `{"error":{"type":"unknown","message":"agentkit: denied: denied"},"content":[]}`;
    scratch marker absent (canary scratch removed by doctor). Persisted
    `$XDG_STATE_HOME/agentkit/block-status/opencode.json`:
    `{"exitCode":2,"truth":"verified","verifiedAgentVersion":"2.7.0","verifiedAt":"2026-12-30T17:02:46.306Z"}`.
  - Subsequent `node dist/cli.js doctor` — exit 0; persisted truth still
    `pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)`,
    gate row verified, `verified: block signal verified on opencode 2.7.0 (live canary)`,
    `flags: none`.
- **Mock-provider transparency:** an earlier `doctor --live --yes` rerun
  without the local scripted provider (default free model) got
  `live canary: not verified reason=no-denial-text marker=absent denialText=no`
  because OpenCode reported `Free usage limit reached`; the local
  scripted-provider run above is the verified one.
- **Notes / scope:** This confirms M3 edit feedback and bounded completion
  re-prompt on real OpenCode `v2.7.0`, plus the M4 pre-tool live canary on
  `v2.7.0`; details in `docs/M3-manual-acceptance.md`. No six-command gate was
  run for this change because it is docs/acceptance-recording only; the
  automated M3/M4 six-command gates in the entries above remain unchanged.
  Committed recorder fixtures and code capability confidence remain
  conservatively `v2.6.6`-only (`M3-01`/`M4-04`).

## 2026-12-31 — M4 audit fixes T1–T7 (`m4-fixes` @ `c603a66` + final docs commit)

- **Environment:** Linux `7.3.11-arch1-2`, Node `v26.15.1`, pnpm `v12.30.1`,
  isolated temp `HOME`/`XDG_STATE_HOME`/`XDG_CONFIG_HOME` and `/tmp/opencode`
  fixture roots; no real agent configs or repositories touched.
- **Commands run** (observed 2026-12-31, all exit 0):
  - `pnpm install --frozen-lockfile` — green (`Lockfile is up to date`,
    supply-chain policies pass; no new dependencies).
  - `pnpm typecheck` — green (`tsc --project tsconfig.json --noEmit`).
  - `pnpm lint` — green (`eslint src test`).
  - `pnpm depcheck` — green (`no dependency violations found (86 modules, 423
    dependencies cruised)`).
  - `pnpm test` — **77 test files passed, 603 tests passed** (includes lock
    project; 0 skipped).
  - `pnpm build` — green (`tsc --project tsconfig.build.json && node
    scripts/build-hook.mjs`).
- **Mutations (audit fixes):** 12 planned / 12 run / 12 caught, each run as an
  isolated source mutation with targeted tests, then restored:
  T1-M1 persist `ext` (2 failed), T1-M2 skip `<abs>` (2), T1-M3 skip
  repo-relative (3), T2-M1 legacy trust read (7), T3-M1 remove glob caps (5),
  T3-M2 recursive matcher (adversarial timing), T4-M1 remove 20-path cap (1),
  T4-M2 suppress staged-worktree warning (2), T5-M1 all versions observed (3),
  T5-M2 `session.created` observed (3), T6-M1 darwin `ESRCH` ambiguous (2),
  T6-M2 remove `commit.pre` deny override (1). Historical M4 remains 19/19.
- **Notes:** `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` were not
  edited; E7/E8 are recorded as **Proposed** in `docs/SPEC_ERRATA.md`.
  `docs/progress/M4-test-matrix.md` has audit rows T1–T6 all `done` and
  `MISSING: none`. Branch `m4-fixes` pushed to `origin/m4-fixes`; no merge or
  tag performed.

## 2027-01-01 — M6-lite release readiness (`m6-release` @ `0287b92` + final docs commit)

- **Environment:** Linux, Node `v26.15.1`, pnpm `v12.30.1`, npm `v12.2.3`;
  isolated temp `HOME`/`XDG_STATE_HOME`/`XDG_CONFIG_HOME`/`XDG_DATA_HOME` and
  `/tmp/opencode` fixture roots; no real agent configs or repositories touched.
- **Commands run** (observed 2027-01-01, all exit 0):
  - `pnpm install --frozen-lockfile` — green (`Lockfile is up to date`,
    supply-chain policies pass; no new dependencies).
  - `pnpm typecheck` — green (`tsc --project tsconfig.json --noEmit`).
  - `pnpm lint` — green (`eslint src test`; removed one unused test import
    after first run).
  - `pnpm depcheck` — green (`no dependency violations found (87 modules, 424
    dependencies cruised)`).
  - `pnpm test` — **80 test files passed, 608 tests passed** (includes lock
    project; 0 skipped; new `version`, `release/packaging`,
    `release/compat-matrix` tests green).
  - `pnpm build` — green (`tsc --project tsconfig.build.json && node
    scripts/build-hook.mjs`).
- **Pack dry-run leak check:** `npm pack --dry-run --json` with temp `HOME`:
  `agentkit-0.1.0.tgz`, 392383 bytes packed / 2033542 unpacked; file list
  contains only `package.json`, `LICENSE`, `README.md`, `CHANGELOG.md`,
  `SECURITY.md`, `dist/**`, `docs/{threat-model,limitations,compat-matrix}.md`.
  No fixtures, `raw-local`, `.test-build`, `.opencode`, `.agentkit`, state/
  trust/raw, `docs/progress`, tests, source, scripts, node_modules or `.git`.
- **Tarball install test:** `test/release/packaging.test.ts` packed the
  tarball then installed it offline into a temp prefix using local tarballs of
  `commander`/`yaml`/`zod` (`tar --hard-dereference`) and a temp pnpm store;
  ran `agentkit --version` (`0.1.0`), `init`, `init --agent opencode --scope
  project --apply`, and `doctor` in a temp Git repo with fake `opencode`
  `2.7.0`: `flags: none`, ledger verified, filesystem probe ok, trust
  `state=untrusted reason=first-seen`, trust path under temp
  `$XDG_STATE_HOME/agentkit/trust/_trust.jsonl`, `agent=opencode
  version=2.7.0`, `confidence=observed`.
- **Negative/consistency controls:** manifest test includes decoy leak files
  under `fixtures/opencode/raw-local`, `.test-build`, `.opencode`, `.agentkit`,
  `state`, `repos`, `trust`, `raw`; compat test verifies unrecorded `2.7.1`
  rows are all `assumed` and recorded `2.6.6`/`2.7.0` rows match
  `opencodeCapabilities` exactly; version test compares CLI output with
  `package.json`. No mutation suite was applicable/required for M6-lite docs/
  packaging changes.
- **Spec/docs consistency:** `PROJECT_SPEC.md`/`MASTER_IMPLEMENTATION_PROMPT.md`
  untouched (Revision 1.6, E7/E8 already applied); docs-only fixes recorded in
  `docs/progress/M6.md` (UNRESOLVED/DECISIONS E7/E8 status, SSOT title,
  M4-manual acceptance stale notes, ARCHITECTURE scope, no active per-repo
  trust references). Release docs/ADR-0008/tests committed in `0287b92`;
  branch `m6-release` pushed; no merge/tag/push to `main`.

## 2027-01-01 — README restyle + pre-tag checks (`m6-release` @ `6aaa29a`)

- **Commands rerun** (all exit 0): `pnpm install --frozen-lockfile`,
  `pnpm typecheck`, `pnpm lint`, `pnpm depcheck` (87 modules / 424 deps),
  `pnpm test` (**80 files / 608 tests passed**), `pnpm build`.
- **Pack dry-run** after README restyle: `agentkit-0.1.0.tgz`, 395907 bytes
  packed / 2045885 unpacked; 87 files, non-`dist/` entries only
  `package.json`, `LICENSE`, `README.md`, `CHANGELOG.md`, `SECURITY.md`,
  `docs/{threat-model,limitations,compat-matrix}.md`, `docs/banner.svg`,
  `docs/line.svg`; no fixtures/raw-local/state/progress/`.opencode` leaks.
- **README quickstart followed literally** in isolated temp repo/HOME/XDG/
  state/prefix after `npm pack` + `npm install -g --prefix "$HOME/pfx"
  agentkit-0.1.0.tgz`: `agentkit --version` = `0.1.0`; sample `package.json`
  caused `init --apply` to write `.agentkit/config.yml`, install pre-commit,
  init store; `init --agent opencode --scope project --apply` installed
  `.opencode/plugins/agentkit.js`; TTY `trust approve` and
  `trust agent-config approve` recorded trust; `doctor` printed trusted
  check-set/config digests, user-level trust location, `configured-only`
  pre-tool status with `flags: agent-not-found`; `doctor --live` printed the
  consent plan and `consent required` (no `opencode` binary on PATH, so
  `--live --yes` was not run). No real HOME/config/repo touched.
- **Pre-tag checks:** `git diff main --stat -- PROJECT_SPEC.md
  MASTER_IMPLEMENTATION_PROMPT.md` empty; personal-email grep
  `gmail|@hotmail|@outlook` found nothing; LICENSE copyright and package
  `author` are `Achraf-Rejouan`; SECURITY uses GitHub private vulnerability
  reporting, no email.

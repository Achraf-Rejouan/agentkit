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

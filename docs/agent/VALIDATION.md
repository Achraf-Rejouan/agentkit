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

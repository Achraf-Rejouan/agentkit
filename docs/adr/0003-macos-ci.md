# ADR-0003: macOS CI is permanently non-gating

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** maintainer
- **Scope:** `.github/workflows/ci.yml`; narrows `PROJECT_SPEC.md` §2/§15.3
  ("Linux and macOS") to **"Linux gating; macOS best-effort, untested in CI,
  known macOS-only flake M1-04"** (proposed spec erratum, recorded here — the
  spec file is frozen and not edited).

## Context

`PROJECT_SPEC.md` §2 lists Linux and macOS as supported platforms and §15.3
treats CI on both as expected. On this repository's GitHub Actions setup the
`macos-latest` arm64 runner was repeatedly capacity-cancelled ("job was not
acquired by Runner … after multiple attempts"; 0 steps executed) — e.g. runs
`51279031123`, `51279457783`, `51288658532` — blocking pushes for up to
15 minutes with no signal. The one macOS run that did execute surfaced the
documented macOS-only `log-chaos` `lock-ambiguous` flake (`M1-04`, `M1-07`),
not a Linux-reproducible defect.

The maintainer's instruction (2026-12-23) is that macOS CI is permanently
non-gating: "forget about the macOS ci forever".

## Decision

1. **Ubuntu gates every change.** `.github/workflows/ci.yml` runs the six
   commands (`pnpm install --frozen-lockfile`, `typecheck`, `lint`, `depcheck`,
   `test`, `build`) on `ubuntu-latest` for every `push` and `pull_request`.
2. **The macOS job runs only on `workflow_dispatch`.** It uses the same
   steps and is kept intact for occasional manual best-effort runs.
3. **No macOS code, test or assertion is deleted or weakened.** The darwin
   liveness implementation (`process.ts` injected readers), the darwin
   classification table, the macOS-conditional tests and the new
   `darwin liveness safety — never pid-reused` test all remain; the injected
   readers make them run on Linux, so darwin *logic* stays covered by the
   Ubuntu gate even though the *platform* is not tested in CI.
4. **Recorded narrowing.** Gating is Linux only. macOS remains a supported
   target in the product sense, but is **best-effort, untested in CI**, with
   known macOS-only flake class `M1-04`/`M1-07` (`lock-ambiguous` under
   `kill -9` stress). Any future macOS regression would not be gated.

## Consequences

- Red CI on a push/pull request now means a Linux failure; macOS job
  presence/absence is not a merge signal.
- Real-process macOS behavior (filesystem semantics, `ps` liveness, zombies,
  lock contention timing) is verified only by manual `workflow_dispatch` or a
  local macOS run.
- `docs/UNRESOLVED.md` M1-04 and M1-07 remain open as documented residual
  macOS risks; this ADR explains why they do not gate.
- `PROJECT_SPEC.md` §2/§15.3 text is unchanged; the effective policy is the
  one stated here.

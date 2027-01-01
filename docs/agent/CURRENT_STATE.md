# Current State

Last updated: 2027-01-01

## Repository / Branch

- **Branch:** `m6-release` from `main` @ `ebdf479` (tag `m4.1`); commits
  `a1c648e` (claim M6 + plan), `0287b92` (M6-lite release implementation,
  docs, tests, ADR-0008), `6aaa29a` (README restyle/assets/quickstart), plus
  final SSOT/validation/progress docs commit.
  Pushed to `origin/m6-release` only; **no merge/tag/push to `main`**.
- **Main:** `main` @ `ebdf479` (tag `m4.1`), pushed. Earlier tags: `m0`,
  `m1`, `m2`, `m3`, `m4`.
- **Working tree:** clean on `m6-release` after final docs commit.
- **Release version:** `0.1.0` (`package.json` + `src/version.ts`).

## Milestone State

| Milestone | State | Evidence |
|---|---|---|
| M0 Foundation | Complete (tag `m0`) | `docs/progress/M1.md` baseline; ADR-0001 |
| M1 Store | Complete (tag `m1`) | `docs/progress/M1.md`, ADR-0002 |
| M2 Verification engine | Complete (tag `m2`) | `docs/progress/M2.md`, ADR-0004 |
| M3 Hook path + OpenCode adapter | Complete (tag `m3`); manual acceptance observed on OpenCode `2.6.6`/`2.7.0` | `docs/progress/M3.md`, ADR-0005, `docs/M3-manual-acceptance.md` |
| M4 Guard v1 | Complete (tag `m4`) | `docs/progress/M4.md`, ADR-0006, `docs/M4-manual-acceptance.md` |
| M4 audit fixes T1–T7 + errata Revision 1.6 | Complete, merged to `main` and tagged `m4.1` (`ebdf479`) | `docs/adr/0007-m4-fixes.md`, `docs/progress/M4-fixes.md`, `docs/SPEC_ERRATA.md` |
| M6-lite release readiness (0.1.0) | Complete on `m6-release`, pushed; awaiting maintainer ff merge + tag `v0.1.0` | `docs/progress/M6.md`, ADR-0008, release docs/tests |

## M6 Release Summary

- Package metadata: `version` `0.1.0`, MIT `license`, `author`
  `Achraf-Rejouan`, repository/homepage/bugs, removed `private`, `bin.agentkit`
  = `dist/cli.js`, `prepack` = `npm run build`, strict `files` allowlist
  (`dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`,
  `docs/threat-model.md`, `docs/limitations.md`, `docs/compat-matrix.md`,
  `docs/banner.svg`, `docs/line.svg`).
- `src/version.ts` exports `VERSION = '0.1.0'`; `agentkit --version` prints it
  (test compares against `package.json`).
- Release docs: rewritten `README.md` restyled with centered banner/badges,
  feature table, what-runs-when table and friendlier quickstart (sample
  manifest + temp HOME note), covering what it is/is not, tarball install,
  5-minute OpenCode quickstart, verification/Stop-gate bounded re-prompt, trust
  user-level + pre-m4.1 approvals repeated, uninstall, honest limitations,
  `lock-mutex-blocked`/TTY-only `log unlock`, troubleshooting; quickstart
  verified literally in temp repo/HOME/XDG/prefix; MIT `LICENSE`;
  root `CHANGELOG.md`; `SECURITY.md`; `docs/threat-model.md`;
  `docs/limitations.md`; generated `docs/compat-matrix.md` (OpenCode
  `2.6.6`/`2.7.0` observed vs assumed, `2.7.1` all assumed);
  `docs/name-availability.md` (npm `agentkit` taken by 0.0.0 placeholder,
  GitHub owner taken; no rename performed).
- Packaging tests: tarball manifest leak/decoys test, temp-prefix offline
  tarball install + temp repo `--version`/`init`/`doctor` clean (`flags: none`)
  test, compat matrix source-consistency test.
- Consistency fixes (docs only): E7/E8 Applied status in `UNRESOLVED.md`/
  `DECISIONS.md`; SSOT title in `docs/agent/README.md`; stale M4 open-item
  notes in `docs/M4-manual-acceptance.md`; `ARCHITECTURE.md` scope/errata/
  OpenCode versions; no active per-repo trust references.

## Verification Snapshot

See `docs/agent/VALIDATION.md` (2027-01-01 M6 entry). On `m6-release` with
working tree at `0287b92` + final docs: Linux, Node `v26.15.1`, pnpm
`v12.30.1`: `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`,
`pnpm depcheck` (87 modules / 424 dependencies, no violations), `pnpm test`
(**80 files / 608 tests passed**), `pnpm build` — all exit 0.
`npm pack --dry-run --json` in temp HOME after README restyle:
`agentkit-0.1.0.tgz` 395907 bytes (2045885 unpacked), includes
`docs/banner.svg`/`docs/line.svg`, no forbidden leaks. No new dependencies.
Pre-tag checks: spec diff vs `main` empty; personal-email grep empty;
quickstart followed in isolated temp repo/HOME/XDG/prefix.

## Constraints / Active Deferred Items

- `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` were **not edited**
  in M6 (frozen at Revision 1.6, E1–E8 applied).
- No merge, tag, push to `main`, or npm registry publish performed from
  `m6-release`; `docs/name-availability.md` records names only. Next step is
  maintainer fast-forward merge + tag `v0.1.0` (see handoff/final report).
- Open product items from `docs/UNRESOLVED.md`: M1-09 (`partialPaths`
  membership) open; M2-01 (selection `full` only) and M2-02 (loop consumer
  wired in hook pipeline; CLI one-shot) non-blocking open. E7/E8 applied in
  Revision 1.6; M4-04/M1-10/M3-* closed. Backlog `M4-FIX-PM-SCRIPTS` open
  (post-V1); `M4-FIX-TRUST-TTY` won't-fix.
- Tests remain isolated to temp HOME/XDG/state/repos; no real agent configs or
  repositories touched.

## Next Action

Maintainer review of `m6-release` (pushed to `origin/m6-release`); then exact
commands in `docs/agent/SESSION_HANDOFF.md` / final report to fast-forward
`main`, tag `v0.1.0`, and push.

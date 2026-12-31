# Session Handoff

- **Date / agent:** 2026-12-31 / OpenCode (M4 audit-fixes round T1–T7)
- **Branch / HEAD:** `m4-fixes` from `main` @ `2c2f62c`; commits `0576e1c`
  (claim/T7 backlog), `ae3879a` (T1), `b063971` (T2), `0fc1be1` (state docs),
  `9e7511c` (T3), `e6c45f9` (T4), `b3c93a4` (T5), `c603a66` (T6), plus final
  gate/SSOT docs commit; pushed to `origin/m4-fixes` (no merge/tag).
- **Worktree:** repo root `/home/achraf_rejouan/Downloads/Projects/agentkit`
- **Working tree state:** clean on `m4-fixes` after final docs commit.
- **Assigned task ID / status:** `M4-FIXES` done (T1–T7 complete).

## Completed This Session

- T1 privacy: strip adapter `ext` at log boundary; sanitize stored excerpt
  paths (repo-relative, `~`, `<abs>`); whole-store privacy canaries.
- T2 trust: user-level `layout.trustStreamPath` with own lock and chain
  verification; no migration; legacy approvals untrusted; doctor location.
- T3 glob: iterative DP matcher O(path × pattern); config caps ≤256 chars and
  ≤4 `**` with clear `ConfigError`.
- T4 staged/worktree: `stagedMatchesWorktree?: true | { differs: string[] }`
  (sorted, ≤20); commit-tier uses index-tree subject; report warns
  `staged-worktree: differs (checks ran on the working tree) paths=...`.
- T5 capabilities: OpenCode `2.7.0` observed only for recorded pre-tool block
  (live canary), U1 edit feedback, U2 completion feedback-retry; `2.6.6`
  retained; `session.created` and unrecorded versions assumed; doctor/planner
  show per-version confidence; `docs/M3-manual-acceptance.md` records matrix.
- T6 errata: E7 (macOS liveness prose: ESRCH dead every platform; macOS
  identity only confirms `live`, never `pid-reused`; reused/unreadable
  `ambiguous` needs `log unlock`) and E8 (§12.3 commit.pre unverified blocks /
  verify crash denies) added as **Proposed** to `docs/SPEC_ERRATA.md` with
  exact current/replacement text; explicit darwin-ESRCH and commit.pre
  verify-crash tests.
- T7 backlog docs: `M4-FIX-PM-SCRIPTS` (post-V1 package-manager script-body
  inspection) and `M4-FIX-TRUST-TTY` (won't-fix library-side TTY; same-user).

## Verification Actually Run

- 2026-12-31 six Linux commands (exit 0; details in
  `docs/agent/VALIDATION.md`): `pnpm install --frozen-lockfile`,
  `pnpm typecheck`, `pnpm lint`, `pnpm depcheck` (86 modules / 423 deps),
  `pnpm test` (**77 files / 603 tests passed**), `pnpm build`.
- Mutations: audit fixes **12 planned / 12 run / 12 caught** (T1-M1..T6-M2,
  each isolated and restored); historical M4 19/19 remains.
- Test matrix audit rows T1–T6 all `done`, `MISSING: none`.

## Next Action

1. Maintainer review of branch `m4-fixes` (pushed to `origin/m4-fixes`).
2. When approved, fast-forward `main` and push/tag per final report commands;
   no merge/tag was performed here.

## Blockers / Open Questions / Risks

- E7/E8 remain **Proposed** errata; frozen `PROJECT_SPEC.md` untouched.
- `M1-09` (`partialPaths` membership) remains open; M1-10/M4-04/M3-01 closed.
- No new dependencies; all tests isolated to temp HOME/XDG/state/repos.

## Files Touched / Ownership Notes

- Code: `src/adapters/opencode/capabilities.ts`, `src/schema/{adapters,config,snapshots,redact}.ts`,
  `src/store/{snapshot,log,paths,process,trust}.ts` (trust/store files per T1–T4),
  `src/modules/{doctor,guard/patterns,verify/report,verify/gate}.ts`,
  `src/pipeline/{planner,pipeline,report,verify-module}.ts`, `src/cli.ts`.
- Tests: `test/security/privacy-persistence.test.ts`, `test/schema/{redact,types}.test.ts`,
  `test/store/{snapshot,liveness}.test.ts`, `test/verify/{trust,runner,report}.test.ts`,
  `test/modules/guard/{corpus,trust}.test.ts`, `test/config/config.test.ts`,
  `test/cli/{doctor,verify-cli,trust-agent-config}.test.ts`,
  `test/integration/pre-commit.test.ts`, `test/adapters/opencode.test.ts`,
  `test/pipeline/{planner,pipeline}.test.ts`.
- Docs: `docs/adr/0007-m4-fixes.md`, `docs/progress/{M4-fixes,M4-test-matrix}.md`,
  `docs/SPEC_ERRATA.md`, `docs/UNRESOLVED.md`, `docs/M3-manual-acceptance.md`,
  `ARCHITECTURE.md`, `docs/agent/*`.

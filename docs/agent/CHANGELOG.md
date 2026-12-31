# Changelog

Human-readable history for agents and maintainers. Detailed phase evidence is
in `docs/progress/M*.md`, test matrices, ADRs, and Git history.

## Unreleased (branch `m4-fixes` from `main` @ `2c2f62c`, commits `0576e1c`..`c603a66` + final docs commit)

### M4 audit fixes (T1–T7)

- T1 privacy: adapter unknown fields/`ext` never persisted; stored excerpts
  sanitize repo root to repo-relative, home to `~`, other absolute paths to
  `<abs>`.
- T2 trust location: user-level `layout.trustStreamPath` with own lock/chain
  verification; no migration; legacy per-repo approvals untrusted; doctor
  reports location.
- T3 bounded glob: iterative DP matcher plus config caps (≤256 chars, ≤4 `**`)
  with clear `ConfigError` messages.
- T4 staged vs worktree: `stagedMatchesWorktree?: true | { differs: string[] }`
  (sorted, capped at 20); commit-tier uses index-tree subject and warns when
  checks ran on a differing working tree.
- T5 capabilities: OpenCode `2.7.0` marks exactly the recorded observed hooks
  (`tool.execute.before`, `tool.execute.after`, `experimental.idle`) observed;
  `2.6.6` retained; `session.created` and unrecorded versions assumed;
  doctor/planner show per-version confidence.
- T6 errata: E7 macOS ESRCH/macOS-identity prose and E8 `commit.pre` failure
  note recorded as **Proposed** in `docs/SPEC_ERRATA.md` (spec untouched) with
  explicit darwin-ESRCH and commit.pre verify-crash deny tests.
- T7 backlog docs: post-V1 package-manager script-body inspection; won't-fix
  library-side trust-append TTY enforcement.
- Gate: six Linux commands green, 77 files / 603 tests, audit mutations 12/12
  caught (historical M4 19/19); branch `m4-fixes` pushed, no merge/tag.

## Unreleased (branch `m4-guard`, commits `504fc21`, `a1ea238`, `45d5342`, `4ea56ef`, `1afe425` + follow-up docs commit)

### M4 Guard v1

- Added Guard module (`src/modules/guard/`): bounded shell-word parser, exact/
  glob built-in rules for protected paths, dangerous commands, sensitive
  reads, default/strict profiles, degraded ask records, `policy test`,
  agent-config trust/tamper detection, diff shortcut detection (warn default,
  no contents stored), persisted BlockStatus.
- Added TTY-only `agentkit trust agent-config list|approve|revoke`; changed
  digests become `untrusted: changed`, tampered `_trust` stream detected;
  hardened Git helper gains `cat-file blob <oid>` (erratum M4-01).
- Added OpenCode `tool.execute.before` pre-tool gate with short thrown deny
  reason and fail-closed launch failures; planner/doctor report pre-tool
  `configured` until a matching verified BlockStatus makes it `blocking`.
- Added consented `doctor --live [--yes]` isolated canary and `--print-anchor`;
  doctor reports provenance labels, configured-vs-verified truth rows, stale
  after agent upgrade, agent-config drift, and verified block signal.
- Added tests for every §15.2 "Trust and guard" row and labels/truth rows,
  U4/U5/U6 integration, real canary fake harness; 12/12 required mutations
  caught; 76 files / 576 tests passed. Real canary verified on OpenCode
  v2.7.0. See `docs/progress/M4.md`, `docs/adr/0006-m4-guard.md`,
  `docs/M4-manual-acceptance.md`.
- Pre-acceptance hardening (`1afe425`): `cat-file blob <oid>` validates oid
  as exactly 40 or 64 lowercase hex before spawning, refuses leading `-`,
  whitespace/NUL, `--batch`/`--batch-check`/`--filters`/`--textconv`/`-p`/`-t`,
  extra args, non-blob forms and tree/commit/tag oids; clean-filter/textconv
  sentinels never run. Whole-state-store grep in U4 proves shortcut detection
  never stores file contents or added lines in logs, evidence, reports or any
  other record. Added `docs/SPEC_ERRATA.md` (E1–E6) consolidating proposed
  spec errata with exact section/current/replacement text; frozen spec
  untouched. Follow-up mutations H1–H7 7/7 caught; combined 19/19;
  76 files / 580 tests passed.

## Released / merged

- **M4 Guard v1 (tag `m4` @ `51e7d64` on `main`)** — merged fast-forward from
  `m4-guard` and pushed with spec errata Revision 1.5 and M3 manual acceptance
  docs.

## Unreleased (working tree on `m3-hook`, uncommitted)

### Spec errata Revision 1.5 (E4–E6)

- Applied maintainer-authorized spec errata from `docs/SPEC_ERRATA.md` to
  `PROJECT_SPEC.md` and aligned `MASTER_IMPLEMENTATION_PROMPT.md`: §7.4
  `stagedMatchesWorktree?: true | { differs: string[] /* ≤ 20 */ }` (M1-10,
  implementation follow-up tracked), §7.2 `cat-file blob <oid>` whitelist with
  strict 40/64 lowercase-hex pre-spawn validation (M4-01, already implemented),
  and OpenCode-first clarification for v2.6.6/v2.7.0, M4 pre-tool scope and
  `feedback` completion strength (M4-04/M3-01). Header updated to Revision 1.5
  amendment + errata.

### M3 manual acceptance on OpenCode v2.7.0

- Recorded real OpenCode v2.7.0 manual acceptance in isolated `/tmp` scratch
  with a scripted local OpenAI-compatible mock provider: U1 edit feedback
  (`[agentkit]`/`edit-checks-failed`) fixed the file; U2 bounded completion
  re-prompt capped at 3 attempts (deny, deny, allow `UNVERIFIED`/`loop-cap`);
  `doctor --live` plan and `doctor --live --yes` live canary verified the
  pre-tool block signal on v2.7.0 (`marker=absent denialText=yes`), persisting
  verified BlockStatus and `doctor` blocking truth. Details:
  `docs/M3-manual-acceptance.md`, `docs/agent/VALIDATION.md`. `M3-03` closed;
  fixtures/code capability confidence remain conservatively v2.6.6-only
  (`M3-01`/`M4-04`).

### M3 Phase D — OpenCode adapter end to end

- Added OpenCode adapter install/uninstall/probe with marker-managed plugin
  files at `<configRoot>/plugins/agentkit.js` (user and project scopes),
  backups on update, idempotence, refusal to overwrite unmarked user files,
  and user-content-preserving uninstall.
- Added generated self-contained OpenCode V2 plugin: post-tool edit/write
  feedback, completion feedback-retry with `maxBlocks=2` and continuation
  flag, `experimental.idle` + `session.idle` backstop, `session.created`
  observe; no pre-tool subscription (Guard M4); stdout-pollution and
  launch/timeout fail-open.
- Added `agentkit init --agent opencode [--scope] [--apply]`, `uninstall
  --agent opencode`, and `doctor` with install/digest/probe, truth table
  (`configured-only`/`unknown`, no live canary), store/log/lock/trust health,
  `degraded.log` counts, and honest pre-tool enforcement status.
- Added adapter contract test, plugin behavior tests, doctor tests and
  integration tests for U1/U2/U3 and M3-R-4; updated M3 matrix to all `done`.

### M3 Phase E — Benchmark and wrap-up

- Added `agentkit bench hook [--runs N]` (Linux-only, non-gating) measuring
  bootstrap fallback and full pipeline p50/p95; recorded results in
  `docs/benchmarks.md`.
- Updated `docs/progress/M3.md`, `docs/progress/M3-test-matrix.md`,
  `docs/adr/0005-m3-opencode-first.md`, `docs/UNRESOLVED.md`.

### SSOT documentation system

- Added `AGENTS.md`, `ARCHITECTURE.md`, and `docs/agent/` (README current
  state, tasks, decisions, changelog, session handoff, validation log,
  templates). Tool-agnostic, file-based, no daemon; supported agents:
  OpenCode, Codex, Antigravity, GitHub Copilot.
- No product features/refactors/architecture changes outside M3; no new
  dependencies.

## Prior milestones

- **M2 (tag `m2` @ `c811e75`)** — standalone verification engine: config,
  runner, evidence/reuse/gate, trust, init/verify/evidence/trust/uninstall
  CLI, Git pre-commit integration. See `docs/progress/M2.md`.
- **M1 (tag `m1`)** — local store: streams, locks/mutex/liveness, ledger,
  blobs, snapshots, verify/repair/unlock. See `docs/progress/M1.md`.
- **M0 (tag `m0`)** — foundation: schema/canonicalization/hash, tooling, CI,
  ADR template. See `docs/adr/0001-m0-foundation.md`.

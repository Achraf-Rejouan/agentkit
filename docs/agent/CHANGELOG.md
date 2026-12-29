# Changelog

Human-readable history for agents and maintainers. Detailed phase evidence is
in `docs/progress/M*.md`, test matrices, ADRs, and Git history.

## Unreleased (working tree on `m3-hook`, uncommitted)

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

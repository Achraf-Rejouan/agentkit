# Decisions Index

Authoritative architecture and milestone decisions are the ADRs under
`docs/adr/`. This file is only an index and operational guidance; if it
conflicts with an ADR, the ADR wins. Open issues, spec errata and deferred
scope are tracked in `docs/UNRESOLVED.md`.

## ADR Index

| ADR | Title | Status | Scope |
|---|---|---|---|
| `0000` | ADR template | Template | Format for new decisions |
| `0001` | M0 foundation | Accepted/complete | Tooling, schema, CI (Linux gating) |
| `0002` | M1 store | Accepted/complete | Streams, locks, blobs, snapshots, verify/repair |
| `0003` | macOS CI non-gating | Accepted | Linux-only gating; macOS manual/non-gating |
| `0004` | M2 verification engine | Accepted/complete | Config, runner, evidence, reuse, gate, trust, pre-commit |
| `0005` | M3 OpenCode-first hook path | Accepted; implementation notes Phases A–E appended | Adapter, bootstrap, pipeline, plugin, doctor, bench |

ADR-0005 D1–D10 summarize M3 decisions: OpenCode first; no
`tool.execute.before` in M3; one self-contained `in-process-plugin` with
absolute Node/bootstrap paths; completion feedback-retry (`maxBlocks=2`,
continuation flag, UNVERIFIED at cap); edit feedback via
`tool.execute.after`; contract types in `src/schema/adapters.ts`;
dependency-free CJS bootstrap with static fallback; `init --agent opencode`
/`uninstall`/`doctor`; E1 `agentkit bench hook`.

## SSOT Decisions (current working tree)

- **SSOT-01 — File-based, tool-agnostic SSOT.** Use Markdown files in
  `docs/agent/`, plus root `AGENTS.md` and `ARCHITECTURE.md`; no daemon,
  service, database, or agent-specific hidden state. Supported collaboration
  agents are OpenCode, Codex, Antigravity, and GitHub Copilot; all follow the
  same read/claim/work/handoff workflow and use separate Git worktrees for
  parallel coding.
- **SSOT-02 — Authority split.** `PROJECT_SPEC.md` (requirements) and
  `MASTER_IMPLEMENTATION_PROMPT.md` (process) are frozen and read-only.
  ADRs hold decisions; `src/`/`test/` hold implementation truth; `docs/agent/`
  holds current state, tasks, handoff, validation and changelog. Report
  discrepancies rather than silently rewriting sources.
- **SSOT-03 — No scope expansion.** The SSOT addition is documentation and
  workflow only; it introduces no product features, dependencies, refactors,
  or architecture changes outside M3.

## Open / Deferred Decisions

See `docs/UNRESOLVED.md` for full text:

- `M2-01` selection method `full` only in M2/M3 (non-blocking open).
- `M2-02` loop control consumer wired in M3 hook pipeline; standalone CLI is
  still one-shot.
- `M3-01` OpenCode recorder gaps: no `file.edited`; `session.created` assumed;
  2.6.6-only `observed` capabilities.
- `M3-02` `doctor --live` / `--print-anchor` reserved until M4 live canary.
- `M3-03` manual real-OpenCode acceptance pending; plugin discovery observed
  in temp probe only.

## Adding a Decision

Create a new numbered ADR from `docs/adr/0000-template.md`, add a row here
and in any relevant progress doc, and mention it in
`docs/agent/CURRENT_STATE.md` / `docs/agent/SESSION_HANDOFF.md` when it affects
current work. Never edit `PROJECT_SPEC.md` or `MASTER_IMPLEMENTATION_PROMPT.md`
to record an implementation decision.

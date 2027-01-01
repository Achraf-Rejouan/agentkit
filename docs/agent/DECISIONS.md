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
| `0006` | M4 Guard v1 | Accepted; implementation notes Phases A–D appended | Rules/parser, trust/tamper/shortcuts, pre-tool plugin, live canary, truth, `policy test` |
| `0007` | M4 audit fixes (T1–T7) | Accepted (complete) | T1 privacy, T2 trust location, T3 bounded glob, T4 snapshot carrier, T5 capabilities confidence, T6 errata E7/E8 + tests, T7 backlog |
| `0008` | M6-lite release readiness | Accepted (complete) | MIT license, version 0.1.0, packaging allowlist/prepack, release docs, compat matrix, name report (no rename) |

ADR-0005 D1–D10 summarize M3 decisions: OpenCode first; no
`tool.execute.before` in M3; one self-contained `in-process-plugin` with
absolute Node/bootstrap paths; completion feedback-retry (`maxBlocks=2`,
continuation flag, UNVERIFIED at cap); edit feedback via
`tool.execute.after`; contract types in `src/schema/adapters.ts`;
dependency-free CJS bootstrap with static fallback; `init --agent opencode`
/`uninstall`/`doctor`; E1 `agentkit bench hook`.

ADR-0006 D1–D7 summarize M4 Guard decisions: bounded exact/glob/shell parser
(no user regex, >64 KB deny); protected paths/dangerous commands/sensitive
reads with default/strict profiles and degraded ask records; hardened Git
helper adds only `cat-file blob <oid>` (oid exactly 40 or 64 lowercase hex,
validated before spawn; no options/filters/textconv; blob only); agent-config
tamper subjects;
diff shortcut warnings without contents; OpenCode pre-tool `execute.before`
throwing short deny errors; planner/doctor `configured` vs `verified`
BlockStatus and version staleness; isolated consented live canary;
`policy test` and four provenance labels.

## SSOT Decisions (current working tree)

- **SSOT-01 — File-based, tool-agnostic SSOT.** Use Markdown files in
  `docs/agent/`, plus root `AGENTS.md` and `ARCHITECTURE.md`; no daemon,
  service, database, or agent-specific hidden state. Supported collaboration
  agents are OpenCode, Codex, Antigravity, and GitHub Copilot; all follow the
  same read/claim/work/handoff workflow and use separate Git worktrees for
  parallel coding. The old `.agentkit/` SSOT naming is retired; `.agentkit/`
  contains only the committed repository configuration `.agentkit/config.yml`.
- **SSOT-02 — Authority split.** `PROJECT_SPEC.md` (requirements) and
  `MASTER_IMPLEMENTATION_PROMPT.md` (process) are frozen and read-only except
  for explicit maintainer-authorized errata (Revision 1.4 E1–E3; Revision 1.5
  E4–E6). ADRs hold decisions; `src/`/`test/` hold implementation truth;
  `docs/agent/` holds current state, tasks, handoff, validation and changelog.
  Report discrepancies rather than silently rewriting sources.
- **SSOT-03 — No scope expansion.** The SSOT addition is documentation and
  workflow only; it introduces no product features, dependencies, refactors,
  or architecture changes outside M3.

## Open / Deferred Decisions

See `docs/UNRESOLVED.md` for full text:

- `M2-01` selection method `full` only in M2/M3 (non-blocking open).
- `M2-02` loop control consumer wired in M3 hook pipeline; standalone CLI is
  still one-shot.
- `M3-01` closed by T5: OpenCode recorder gaps documented (`file.edited`
  omitted, `session.created` assumed); `2.6.6` and `2.7.0` observed for exactly
  the three recorded hooks.
- `M3-02` closed in M4: `doctor --live` / `--print-anchor` implemented.
- `M3-03` closed: real OpenCode v2.7.0 manual acceptance observed edit
  feedback and bounded completion re-prompt (scripted local provider;
  `docs/M3-manual-acceptance.md`).
- `M4-01` closed: §7.2 `cat-file blob <oid>` whitelist erratum E5 applied in
  Revision 1.5; implementation/tests already validated pre-spawn 40/64
  lowercase-hex oid and refused options/filters/textconv/tree/commit/tag.
- `M4-02` closed: additive schema fields documented/implemented.
- `M4-03` closed/observed: real canary verified OpenCode v2.7.0.
- `M4-04` closed by T5: pre-tool verified and M3 manual acceptance recorded
  on v2.7.0; code capability table marks those three hooks observed for
  `2.6.6`/`2.7.0` with per-version doctor/planner confidence. E6 wording
  applied in Revision 1.5.
- `M1-10` closed by T4: E4 applied in Revision 1.5 and implementation/tests
  now emit/accept `true | { differs: string[] }` (≤20 sorted paths).
  `M1-05`/`M1-06`/`M1-08` are applied errata (E1–E3, Revision 1.4).
- E7/E8 are **applied** errata in `docs/SPEC_ERRATA.md` and `PROJECT_SPEC.md`
  Revision 1.6 (`M4-FIX-E7`/`M4-FIX-E8`); implementation/tests conform.
  `M1-09` remains open (and `M2-01`/`M2-02` remain non-blocking open).

## Adding a Decision

Create a new numbered ADR from `docs/adr/0000-template.md`, add a row here
and in any relevant progress doc, and mention it in
`docs/agent/CURRENT_STATE.md` / `docs/agent/SESSION_HANDOFF.md` when it affects
current work. Never edit `PROJECT_SPEC.md` or `MASTER_IMPLEMENTATION_PROMPT.md`
to record an implementation decision.

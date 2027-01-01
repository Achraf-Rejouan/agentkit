# Changelog

All notable user-visible changes to agentkit. The project follows semantic
versioning while pre-1.0: `0.x` releases may change behavior or storage
layout; breaking changes are called out in the release notes. Detailed
milestone evidence lives in `docs/progress/` and ADRs live in `docs/adr/`.

## 0.1.0 — 2026-12-31

First public release candidate of agentkit, a local, offline-first
verification and policy layer around coding agents (OpenCode first). Linux is
the only gating platform; macOS is untested and non-gating; Windows is not
supported. Node.js 26.x is required.

### Added

- **Local store and evidence ledger** (`src/store`): per-repo chained JSONL
  streams, ledger checkpoints, atomic snapshot metadata, content-addressed
  blobs (opt-in, TTL'd raw capture), explicit verify/repair/prune, and
  hand-written lock/mutex mechanics with liveness-based classification,
  filesystem probe, TTY-only `log unlock`, and `log verify|repair|prune`.
- **Verification engine** (`src/modules/verify`): committed
  `.agentkit/config.yml`, suggested Node/JVM checks from `init`, check-set
  trust approval (TTY-only), evidence reuse, gate verdicts, commit-tier
  verification, and a hard Git `pre-commit` backstop.
- **OpenCode adapter and hook path**: generated self-contained OpenCode V2
  plugin, dependency-free CJS bootstrap with static fallback, edit feedback
  via `tool.execute.after`, bounded completion feedback-retry via
  `experimental.idle` (not a hard block), session observe, and `doctor`
  reporting with honest configured-vs-verified truth.
- **Guard v1**: bounded shell-word/glob rules for protected paths, dangerous
  commands, sensitive reads, agent/hook config tamper detection (TTY-only
  `trust agent-config approve|revoke|list`), diff shortcut warnings without
  storing file contents, `policy test`, OpenCode `tool.execute.before`
  pre-tool gate, and consented live canary `doctor --live [--yes]`.
- **README quickstart**: friendlier release README with banner/badges,
  what-runs-when table and a sample-manifest quickstart; banner/line SVG
  assets ship with the package.
- **Release packaging**: `agentkit --version` reports `0.1.0`, MIT `LICENSE`,
  `package.json` `files` allowlist and `prepack` build, root
  `CHANGELOG.md`, `SECURITY.md`, `README.md`, `docs/threat-model.md`,
  `docs/limitations.md`, `docs/compat-matrix.md`, and a packed-tarball
  install test.
- **Capability honesty**: OpenCode `2.6.6` and `2.7.0` mark only recorded
  hooks (`tool.execute.before`, `tool.execute.after`, `experimental.idle`)
  as `observed`; `session.created` and unrecorded versions are `assumed`.
  Pre-tool blocking becomes `blocking` only after a matching live canary
  records a verified BlockStatus, and becomes `stale` after an agent upgrade.

### Changed

- Trust approvals are stored at the **user level** in
  `<stateRoot>/agentkit/trust/_trust.jsonl` (for example
  `$XDG_STATE_HOME/agentkit/trust/_trust.jsonl`). Approvals written before
  `m4.1` to the old per-repo location are ignored and must be repeated with
  `agentkit trust approve` and `agentkit trust agent-config approve`.
- Staged-vs-worktree snapshot metadata reports exact differing paths
  (`stagedMatchesWorktree: true | { differs: string[] }`, capped at 20).
- `docs/agent/` is the tool-agnostic Markdown SSOT (the old `.agentkit`
  SSOT naming is retired; `.agentkit/config.yml` remains the repository
  configuration path).

### Fixed / hardened

- Unknown adapter fields (`ext`) and raw excerpts are never persisted;
  excerpt paths are sanitized to repo-relative, `~`, or `<abs>`.
- Glob matching is iterative DP with config caps (≤256 chars, ≤4 `**`).
- `cat-file blob <oid>` accepts only 40/64 lowercase hex oids and refuses
  options, filters, textconv, non-blob objects and extra arguments.
- Spec errata E1–E8 applied (Revision 1.6); see `docs/SPEC_ERRATA.md`.

### Known limitations

Checks run project code (including agent-written code) with the user's OS
permissions and are not sandboxed; same-user adversaries are not prevented;
prevention covers only hooked actions; logs and redaction are tamper-evident
and best-effort, not non-repudiation. See `docs/limitations.md` and
`docs/threat-model.md`.

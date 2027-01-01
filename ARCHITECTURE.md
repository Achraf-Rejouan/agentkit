# Architecture

AgentKit is a local, offline-first engineering layer around AI coding agents:
it verifies what agents change, enforces a small policy surface, and keeps a
tamper-evident local record. The design is **tool-agnostic**; agent-specific
behavior lives behind adapters. There is no server, daemon, or cloud service.

This file describes the stable architecture. Requirements live in
`PROJECT_SPEC.md` (never edited by agents), applied errata are consolidated in
`docs/SPEC_ERRATA.md`, decisions live in `docs/adr/` (with index in
`docs/agent/DECISIONS.md`), and current work lives in
`docs/agent/CURRENT_STATE.md` and `docs/agent/TASKS.md`. User-facing release
docs are `README.md`, `docs/threat-model.md`, `docs/limitations.md`,
`docs/compat-matrix.md`, `SECURITY.md`, `CHANGELOG.md`, and `LICENSE`.

## Layers and Dependency Boundaries

Dependencies point inward/downward; `src/schema` has no I/O imports and
adapters do not make policy decisions.

```
CLI (src/cli.ts)
  ├─ modules/verify   verification engine (config, runner, reuse, gate, trust, init/hook)
  ├─ modules/guard    bounded rules, shell parser, trust/tamper, shortcuts, policy test
  ├─ modules/doctor   installation/health reporting and consented live canary
  ├─ pipeline         deterministic hook decision composition
  ├─ hook             dependency-free bootstrap + static fallback + main wiring
  ├─ adapters         pluggable agent adapters (OpenCode, git; future agents)
  ├─ bench            non-gating benchmarks
  └─ store            logs, locks, blobs, snapshots, paths, verify, repair
        └─ schema     pure types, Zod schemas, canonicalization, hash, redaction
```

Key rules enforced by `depcheck` and tests:

- `src/schema` is pure: no filesystem/process/network I/O.
- `src/store` owns all durable state and locking; other layers use its APIs.
- `src/pipeline` is deterministic and injectable; production M4 wires the
  Guard module (`src/modules/guard/module.ts`) at `tool.pre`/`tool.post`,
  `session.start`/`turn.end` and `commit.pre`.
- Adapters own config locations, parse/respond, capabilities, static
  fallback, and plugin generation. They never decide policy.
- The dependency-free bootstrap (`dist/hook-bootstrap.cjs`) must require only
  Node built-ins; it bundles the static fallback table and lazily loads
  `dist/hook-main.cjs` only for recognized classifications.

## Data Flow

### Verification (`agentkit verify` / `init` / `trust` / `evidence`)

1. `.agentkit/config.yml` is loaded and resolved (`modules/verify/config.ts`);
   check-set trust is decided from the verified `_trust` stream
   (`modules/verify/trust.ts`).
2. A tree snapshot is taken (`store/snapshot.ts`); evidence is selected from
   verified streams (`modules/verify/evidence.ts`).
3. `verifyGate` runs only eligible, non-reusable checks through the runner
   (`modules/verify/runner.ts`), appends `check.result` records, computes the
   pure gate (`modules/verify/gate.ts`), and appends `gate.result`.
4. Reuse is evaluated in fixed layers: integrity → compatibility → quality →
   policy (`modules/verify/reuse.ts`). Untrusted check sets run zero checks
   (`spec §10.2`).
5. Reports (`modules/verify/report.ts`) show ran/reused/not-run sources,
   statuses, first failure reasons, and fresh/stale evidence dispositions.
6. The Git pre-commit hook is a one-shot hard backstop (`verify --tier
   commit`), installed between marker comments with absolute Node/CLI paths.

### Hook path (`agentkit hook` / generated plugin)

1. An adapter generates/installs a binding. For OpenCode `2.6.6`/`2.7.0` the
   binding is one self-contained ESM plugin (`src/adapters/opencode/plugin.ts`)
   with absolute Node and bootstrap paths and no environment disable switches.
2. The plugin spawns `dist/hook-bootstrap.cjs` without a shell. The bootstrap
   strictly classifies `--agent/--event [--class]` (`hook/fallback-core.ts`):
   - unresolved → deny without loading main (no low-risk exception);
   - recognized → lazily load main; any failure falls back by class from the
     bundled static fallback table and logs to `degraded.log`.
3. `hook/main.ts` parses the payload through the adapter, loads config and
   trust, runs `pipeline.ts` (risk hint, planner, verify module, merge,
   report), appends event/decision records before responding, and maps the
   decision to the adapter's native response.
4. OpenCode M4 plugin subscriptions: `tool.execute.before` (pre-tool Guard
   gate; deny throws `Error(short reason)`, launch failure fails closed for
   the gate class), `tool.execute.after` (edit/write feedback appended to
   tool result), `experimental.idle` plus `session.idle` backstop (completion
   feedback-retry with `maxBlocks=2` and `continuation:true`), and
   `session.created` observe.
5. Completion loop control is derived from verified stream gate records (not
   mutable counters); the plugin cap and loop cap agree at 2. Git pre-commit
   remains the hard backstop.

### Installed OpenCode adapter (M4)

- Managed plugin path: `<configRoot>/plugins/agentkit.js`, where user root is
  `<XDG_CONFIG_HOME>/opencode` (or `<HOME>/.config/opencode`) and project
  root is `<repo>/.opencode`. Default scope is `user`.
- Marker-managed updates preserve user content outside markers, create a
  `.bak` backup on update, are idempotent, and refuse to modify any existing
  file without markers (including empty files). Uninstall removes only the
  marker block or managed file.
- `agentkit doctor` reports installation per scope, digest, probe, truth
  rows (`configured-only`/`unknown`, `verified` only with a matching
  persisted BlockStatus, `stale` after agent version change), store/log/
  lock/trust health, agent-config tamper state, `degraded.log` counts,
  provenance labels and honest pre-tool enforcement status (`installed
  (tool.execute.before; truth=...; blocking=...)` or `not installed`).
- `agentkit doctor --live --yes` runs the consented isolated canary
  (`src/modules/doctor-canary.ts`) in a fresh `/tmp` scratch repo with a
  project-scope plugin and temp HOME/XDG/state/config; marker absent AND
  denial text records `verified`, while marker present records
  `configured-only` + `commandRan` and fails prominently.

## Durable State and Invariants

- State root: XDG state (`$XDG_STATE_HOME/agentkit`, fallback
  `~/.local/state/agentkit`); per-repo directory keyed by repoId; streams are
  append-only JSONL with hash chains, ledger checkpoints, per-stream locks and
  mutexes (`src/store`).
- Permissions: store/salt files are owner-only; logs never contain hostnames,
  PIDs, or filesystem paths where prohibited by spec.
- `degraded.log` is best effort and never changes a decision.
- Reports are ≤2000 chars, ANSI-stripped/redacted, excerpt output ≤40 lines,
  and never change verdicts.
- Trust is explicit: non-interactive runs never prompt; an untrusted check
  set runs no repository-defined checks.
- Every mutation is testable in an isolated temp `HOME`/XDG fixture; tests
  must never touch real agent configs or real repositories.

## Adapter Model

An adapter supplies:

- `capabilities(env)`: honest `observed` / `assumed` / `documented`
  confidence; OpenCode `2.6.6` and `2.7.0` mark exactly the recorded
  `tool.execute.before`, `tool.execute.after` and `experimental.idle` hooks
  as `observed`, assume `session.created`, omit `file.edited`, and keep every
  unrecorded version `assumed`. M4 declares `tool.pre`
  (`tool.execute.before`, block/fail-closed) but marks it `verified` only
  with a matching persisted BlockStatus; otherwise the planner reports
  `configured`. The planner carries per-version `confidence` and `doctor`
  prints it for the detected version.
- `parse(raw, ctx)` / `respond(decision, ctx)`: pure wire normalization and
  native response mapping; malformed input never throws.
- static `fallback`: event classes, block exit code, low-risk tool list, and
  tool-name path bundled into the bootstrap.
- `plan`/`apply`/`probe`/`binding`/`fallback` for install, uninstall,
  doctor, and plugin generation.

The shared adapter contract is tested in `test/contract/adapter-contract.test.ts`;
future agents should satisfy the same contract rather than adding
agent-specific branches to the pipeline or store.

## Current Scope (0.1.0 / M6-lite)

The `0.1.0` release candidate ships M0–M4 plus audit fixes T1–T7 and M6-lite
release readiness: MIT `LICENSE`, `agentkit --version` from `package.json`
(`src/version.ts`), `package.json` `files` allowlist + `prepack` build, a
packed-tarball install test, release docs (`README.md`, `CHANGELOG.md`,
`SECURITY.md`, `docs/threat-model.md`, `docs/limitations.md`,
`docs/compat-matrix.md`), and a point-in-time name availability report
(`docs/name-availability.md`, no rename). OpenCode is the only adapter and
Linux is the only gating platform (see ADR-0008). The SSOT documentation
system (`docs/agent/`, `AGENTS.md`, `ARCHITECTURE.md`) is file-based Markdown
with no daemon and is tool-agnostic.

# ADR-0007: M4 audit fixes (T1–T7)

- **Status:** Accepted (audit-fixes round on `m4-fixes`)
- **Date:** 2026-12-31
- **Milestone:** M4 follow-up audit
- **Deciders:** maintainer instruction, agent implementation

## Context

The M4 audit identified privacy, trust-location, matcher-bounding, snapshot
carrier, capability-confidence, errata and backlog gaps. `PROJECT_SPEC.md`
remains frozen; spec errata are recorded only in `docs/SPEC_ERRATA.md`.

## Decisions

### T1 — Adapter unknown fields and excerpt path sanitization (§13.5, §11.2)

- Adapters may preserve unknown wire fields under the namespaced in-memory
  `NormalizedEvent.ext` (§11.2), but `ext` is **never persisted**: the pipeline
  strips it from the event immediately before the hook log append. Raw
  unknown fields (including prompt-like text) therefore never reach logs,
  evidence, blobs or reports.
- Stored check-output excerpts are path-sanitized before blob persistence:
  the repo root becomes repo-relative, the home directory becomes `~`, and
  any other absolute path becomes `<abs>`. Secret/ANSI redaction still runs
  before the capped excerpt is written.
- Pinned by whole-store canary greps in
  `test/security/privacy-persistence.test.ts` and unit tests in
  `test/schema/redact.test.ts` / `test/verify/runner.test.ts`.

### T2 — User-level trust stream location (§6.1, §10.2)

- The `_trust` stream lives at `layout.trustStreamPath`
  (`<state>/trust/_trust.jsonl`) with its own lock base `trust/_trust` and
  chain-only verification (`verifyTrustStream`, no per-repo ledger
  checkpoints, no cache). Appends use `appendUserTrustRecord` under that
  lock. `check-set` subjects keep `repoId`, so one user store serves all
  repos while repo A's approval never trusts repo B.
- No migration: a legacy per-repo `_trust` stream is ignored. Existing
  approvals become untrusted and must be re-approved (`agentkit trust
  approve` for check-sets, `agentkit trust agent-config approve` for agent
  config).
- `doctor` reports `location=<trustStreamPath>` and inspects the `_trust`
  lock.
- Pinned by `test/verify/trust.test.ts`, `test/modules/guard/trust.test.ts`,
  `test/cli/doctor.test.ts`, `test/cli/trust-agent-config.test.ts`.

### T3 — Bounded glob matching and config caps (§10.1)

- `matchGlob`/`matchParts` in `src/modules/guard/patterns.ts` is iterative
  dynamic programming over path and pattern segments: O(path length ×
  pattern length) time, O(pattern segments) memory. The previous recursive
  `**` matcher was exponential on adversarial patterns.
- Config validation caps every `protected.paths` and `checks.*.when.paths`
  glob at ≤ 256 characters and ≤ 4 `**` occurrences, with clear
  `ConfigError` messages via the Zod schema.
- Pinned by adversarial time-bound, equivalence-corpus and cap tests in
  `test/modules/guard/corpus.test.ts` and `test/config/config.test.ts`.

## Open sections

T4–T7 decisions are appended below as those tasks land.

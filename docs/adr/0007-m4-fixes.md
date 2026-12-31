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

## Open sections

T2–T7 decisions are appended below as those tasks land.

# M4 fixes (audit follow-up) — progress

Branch: `m4-fixes` (from `main` @ `2c2f62c`). Scope: T1–T7 audit fixes,
test-first from spec text, mutations, six Linux gates, docs; no merge/tag.

## Tasks

- [x] T1 Privacy: adapter unknown fields/ext never persisted; excerpt path sanitization
- [ ] T2 Trust location: user-level `layout.trustStreamPath`, no migration
- [ ] T3 Bounded glob matching + config caps
- [ ] T4 Staged vs worktree path-list carrier (`true | { differs: string[] }`)
- [ ] T5 Capabilities on OpenCode 2.7.0 (observed only where observed)
- [ ] T6 Errata E7/E8 (docs only for spec) + explicit tests
- [ ] T7 Backlog docs
- [ ] GATE: six Linux commands, mutation table, SSOT, push `m4-fixes`

## T1 — Privacy (§13.5, §11.2)

- Pipeline log boundary strips `ext` from the persisted event; adapter parse
  still preserves unknown wire fields in memory (§11.2) but they never reach
  any store file (whole-store grep canaries for unknown field + prompt-like
  text). Decision: ADR-0007 T1.
- Excerpt blob path sanitizer (`sanitizePrivatePaths` in
  `src/schema/redact.ts`, wired into `buildExcerpt`): repo root →
  repo-relative, home dir → `~`, other absolute paths → `<abs>`, with
  stack-trace paths covered; applied before blob persistence and report
  quoting.
- Tests: `test/security/privacy-persistence.test.ts`,
  `test/schema/redact.test.ts`, `test/verify/runner.test.ts`.
- Mutations (isolated, restored): T1-M1 persist ext (remove log strip) —
  caught by 2 tests; T1-M2 skip `<abs>` rewrite — caught by 2 tests; T1-M3
  skip repo-relative rewrite — caught by 3 tests.

# M2 test matrix — §15.2 groups "Context and privacy", "Validity and gate", trust parts of "Trust and guard"

Every bullet of the three required §15.2 groups is mapped to a planned test
(or explicitly noted MISSING — **none may remain at the end of M2**). IDs are
`M2-<group>-<n>`. Test names are the target `file › test name`; they may be
split further during implementation, never dropped.

Required-test additions from MASTER §4 M2 are appended (U7, U3 report content,
config-edit invalidation, canary grep).

## Context and privacy (§15.2 lines 1001–1004)

| ID | Spec bullet (verbatim core) | Planned test(s) | Status |
|---|---|---|---|
| M2-CP-1 | A canary secret planted in env, argv and command output never appears in any store file (grep the entire store) | `test/security/canary-privacy.test.ts › env, argv and output canary never appears in any store file (grep whole store)` | **done** (Phase B: real `runChecks` run, ghp_-shaped output canary redacted from excerpt, whole-store grep green) |
| M2-CP-2 | No absolute path, username or hostname in any log line | `test/security/canary-privacy.test.ts › no absolute path, username or hostname in any log line after verify` + `test/security/canary-privacy.test.ts › evidence records carry repo-relative cwd only` | **done** (Phase A) |
| M2-CP-3a | Fingerprints: linked worktrees equal | `test/verify/exec-key.test.ts › linked worktrees produce equal execKey` | **done** (Phase A) |
| M2-CP-3b | clones without `affects` equal but stores separate | `test/verify/exec-key.test.ts › clones without affects share execKey but not store` | **done** (Phase A) |
| M2-CP-3c | clones with `affects` differ | `test/verify/exec-key.test.ts › clones with differing affects produce different execKey` | **done** (Phase A) |
| M2-CP-3d | wrong-salt dictionary guess fails | `test/verify/exec-key.test.ts › HMAC with a different salt never reproduces the digest (dictionary guess fails)` | **done** (Phase A) |
| M2-CP-3e | declared-tool upgrade flips the key; undeclared does not (documented); `mvn` upgrade does not invalidate a `tsc` check | `test/verify/exec-key.test.ts › declared tool version bump flips execKey` + `› undeclared tool bump leaves execKey unchanged` + `› mvn upgrade does not invalidate a tsc check` | **done** (Phase A) |
| M2-CP-3f | agentkit release bump without `runnerSchema` bump does not invalidate | `test/verify/exec-key.test.ts › release version change without runnerSchema bump keeps execKey` | **done** (Phase A) |
| M2-CP-4a | Secret-looking name in `affects` rejected | `test/verify/config.test.ts › secret-named env.affects entry is rejected` | **done** (Phase A) |
| M2-CP-4b | credential-like value warns | `test/verify/config.test.ts › credential-like env.affects value warns to use requires` | **done** (Phase A) |
| M2-CP-4c | salt absent from diagnostics export | `test/verify/exec-key.test.ts › diagnostics output never contains the salt` | **done** (Phase A) |
| M2-CP-5 | Redaction regressions tested against a synthetic-secret corpus (§13.5, ADR-0004 D2) | `test/schema/redact.test.ts › synthetic-secret corpus, benign passthrough, idempotency, linear-time` | **done** (Phase A) |

## Validity and gate (§15.2 lines 1007–1008)

| ID | Spec bullet (verbatim core) | Planned test(s) | Status |
|---|---|---|---|
| M2-VG-1a | Each keyed factor flips reuse | `test/verify/reuse.test.ts › each ExecParts factor change flips reuse (runnerSchema, definition, cwd, toolchain, env, extraInputs, platform — table-driven)` | **done** (Phase A execKey + Phase C `reuse.test.ts` reuse-level) |
| M2-VG-1b | each non-keyed factor does not (timeout, label, unrelated env var, repo location, session id, policy change) | `test/verify/reuse.test.ts › each non-keyed factor leaves reuse intact (timeout, label, unrelated env var, repo location, session id, policy change — table-driven)` | **done** (Phase A execKey + Phase C `reuse.test.ts` reuse-level) |
| M2-VG-2a | Policy change recomputes the gate without re-running checks | `test/verify/gate.test.ts › policy change recomputes gate; runner invoked 0 times` | **done** (Phase C) |
| M2-VG-2b | `error`/`skipped` never reused | `test/verify/reuse.test.ts › error evidence is never reused` + `› skipped evidence is never reused` | **done** (Phase C) |
| M2-VG-2c | fresh `failed` reused | `test/verify/reuse.test.ts › fresh failed result is reused (loop stop)` | **done** (Phase C) |
| M2-VG-2d | `related` fails a `full` requirement | `test/verify/gate.test.ts › related coverage does not satisfy a full requirement` | **done** (Phase C) |
| M2-VG-2e | fixer never satisfies | `test/verify/gate.test.ts › fixer (mutates:true) evidence never satisfies a requirement` | **done** (Phase C) |
| M2-VG-2f | unstable snapshot fails **quality**, forked log fails **integrity** | `test/verify/reuse.test.ts › unstable snapshot fails acceptability/quality` + `› forked log fails integrity` | **done** (Phase C) |
| M2-VG-2g | reasons reported in order (integrity → compatibility → quality → policy) | `test/verify/reuse.test.ts › first failure reported in fixed layer order with all layer results kept` | **done** (Phase C) |
| M2-VG-2h | gate verdict derivation (failed⇒unsatisfied; else not-acceptable⇒unverified; else satisfied) | `test/verify/gate.test.ts › verdict derivation table (unsatisfied, unverified, satisfied)` | **done** (Phase C) |
| M2-VG-2i | coverage rank `related < module < full` (§8.3) | `test/verify/gate.test.ts › coverage rank ordering: module satisfies related, full satisfies module` | **done** (Phase C) |
| M2-VG-2j | volatile TTL expiry (§8.3, default 10 min) | `test/verify/reuse.test.ts › volatile evidence expires after TTL → volatile-expired` | **done** (Phase C) |
| M2-VG-2k | partial/sparse/unmerged → policy failures (§8.3) | `test/verify/reuse.test.ts › partial-tree, sparse-checkout, unmerged-paths fail policy` | **done** (Phase C) |
| M2-VG-2l | loop control from verified streams (§9.4) | `test/verify/loop.test.ts › maxBlocks derived from log; identical failing results reused; flaky re-run once` | **done** (Phase C) |

## Trust parts of "Trust and guard" (§15.2 line 1011, trust clauses only)

| ID | Spec bullet (verbatim core) | Planned test(s) | Status |
|---|---|---|---|
| M2-T-1a | Digest change → `untrusted: changed` | `test/verify/trust.test.ts › check-set digest change yields untrusted: changed` | planned |
| M2-T-1b | old approval never covers a new digest | `test/verify/trust.test.ts › approval of an old digest never applies to the new digest` | planned |
| M2-T-1c | tampered trust file detected | `test/verify/trust.test.ts › tampered _trust stream fails chain verification (decideTrust refuses)` | planned |
| M2-T-1d | hooks never prompt or run untrusted commands | `test/verify/trust.test.ts › non-interactive verify never prompts; untrusted check set runs built-ins only` (prompt-path TTY coverage via `trust approve` tests) | planned |
| M2-T-1e | resolved script-body change re-triggers approval | `test/verify/trust.test.ts › edited package.json script body changes check-set digest → re-approval required` | planned |

## MASTER §4 M2 required additions

| ID | Requirement | Planned test(s) | Status |
|---|---|---|---|
| M2-R-1 | config-edit invalidation (editing committed config changes tree identity and invalidates evidence) | `test/integration/config-edit-invalidation.test.ts › editing .agentkit/config.yml changes identity and evidence is not reusable` | planned |
| M2-R-2 | end-to-end U7 on two real sample repos (Node/TS + JVM), offline, evidence reuse | `test/integration/u7-node.test.ts › first commit runs checks, second reuses evidence spawning nothing` + `test/integration/u7-jvm.test.ts › same on JVM fixture repo` | planned |
| M2-R-3 | U3 report content via `verify`/`evidence show` (ran/skipped/errored/stale + why reusable or not) | `test/cli/verify-cli.test.ts › report lists ran, skipped, errored, stale with reasons` + `test/cli/evidence-cli.test.ts › evidence show explains each reuse verdict` | planned |
| M2-R-4 | canary-secret grep over the whole store after a run | folded into M2-CP-1 (same test greps the entire store after a full `verify` run) | planned |
| M2-R-5 | pre-commit integration (§17 M2: Git pre-commit integration) | `test/integration/pre-commit.test.ts › hook blocks on unsatisfied exit 10, passes on satisfied, untrusted exits 20` | planned |
| M2-R-6 | evidence show/list, trust list/approve/revoke CLI (§14) | `test/cli/trust-cli.test.ts › approve requires TTY; list shows states; revoke flips to untrusted` | planned |

**MISSING: none** (checked at M2 Phase E finalization; this line must stay true).

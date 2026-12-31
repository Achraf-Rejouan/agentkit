# M4 test matrix — §15.2 "Trust and guard" + labels/truth + U4/U5/U6

Every bullet of §15.2 "Trust and guard" and the remaining labels/failure tests
is mapped to a test. No row is `MISSING` at the end of M4. Tests were written
from the spec text first, phase by phase.

## "Trust and guard" (§15.2)

| ID | Spec bullet (core) | Planned test(s) | Status |
|---|---|---|---|
| M4-TG-1 | Digest change → `untrusted: changed`; old approval never covers a new digest; tampered trust file detected | `test/modules/guard/trust.test.ts › first-seen is untrusted; unchanged approval is trusted; changed digest is untrusted: changed; old approval never covers new digest` + `› detects a tampered trust stream instead of trusting forged records` + existing `test/verify/trust.test.ts` + `test/cli/trust-cli.test.ts` | done |
| M4-TG-2 | Hooks never prompt or run untrusted commands; resolved script-body change re-triggers approval | `test/modules/guard/trust.test.ts › hooks only read decisions and never prompt or invoke a terminal` + existing `test/verify/trust.test.ts` | done |
| M4-TG-3 | Rule corpus: command obfuscation (`r""m -rf`, `$(echo rm)`, `bash -c`, heredocs, `find -delete`, `git -c alias.x=…`), config edits via `sed -i`/`tee`/scripts, symlink to protected path | `test/modules/guard/corpus.test.ts › denies every corpus case` + `› denies config edits via sed -i, tee, cp/mv, scripts and inline interpreters` + `› denies direct and indirect symlink writes` | done |
| M4-TG-4 | Rule corpus: 1 MB command denied within a time bound | `test/modules/guard/corpus.test.ts › fast-path denies >64KB without parsing` | done |
| M4-TG-5 | Rule corpus: built-in pattern fuzz with size caps | `test/modules/guard/corpus.test.ts › parser and rules never throw and stay bounded on fuzzed inputs` + `› linear-time built-in shortcut patterns and glob matcher handle large inputs` | done |
| M4-TG-6 | Shortcut detection corpus (skips, disables, removed assertions, deleted tests, weakened config) | `test/modules/guard/shortcuts.test.ts › shortcut detection corpus warns by default and never stores contents` + `› flags deleted test files, emptied test files, net-removed assertions and weakened check config` | done |
| M4-TG-7 | Protected paths, dangerous commands, sensitive reads per §10.1 and profiles | `test/modules/guard/rules.test.ts › denies edit/write tool events targeting protected agent/hook/config paths` + `› denies force-push, pipe-to-shell, privilege escalation, hook bypass and bulk chmod` + `› read/edit of sensitive paths asks by default and denies in strict` | done |
| M4-TG-8 | Tamper detection of agent and hook configuration | `test/modules/guard/tamper.test.ts › first-seen is skipped; changed plugin/config digest is found at session.start, turn.end and doctor` + `› detects changed git hook configuration and tracked project config` | done |
| M4-TG-9 | Trust approval is TTY-only; changed digest becomes untrusted; tampered trust store detected | `test/cli/trust-agent-config.test.ts › approval requires TTY; changed digest becomes untrusted; tampered store detected` | done |
| M4-TG-10 | Agent-config trust subjects and digests never store absolute paths or contents | `test/modules/guard/tamper.test.ts › subjects use relative labels and content digests only (no absolute paths or contents)` | done |

## Failure, labels and truth (§15.2)

| ID | Spec bullet (core) | Planned test(s) | Status |
|---|---|---|---|
| M4-LBL-1 | All four provenance labels render in reports and `doctor` | `test/pipeline/report.test.ts` + `test/modules/guard/decision.test.ts › evaluated allowed/denied and degraded allowed/denied render exactly` + `test/cli/doctor.test.ts` | done |
| M4-LBL-2 | Guard crash: Read allowed degraded, Bash rm -rf denied; invalid output never salvaged | existing `test/pipeline/failure.test.ts` | done |
| M4-LBL-3 | Agent version change flips `verified` to `stale`; `doctor` truth states | `test/modules/guard/live-canary.test.ts › verified status is stale on agent version change (M4-LBL-3)` + `test/cli/doctor-live.test.ts › --live --yes verifies, records BlockStatus, then becomes stale after agent upgrade` + `test/integration/m4-u6.test.ts` | done |
| M4-LBL-4 | Degraded decisions always logged or flagged; ask degradation recorded | `test/modules/guard/decision.test.ts › sensitive read ask degrades to deny with recorded degradation and needsApproval` + existing `test/cli/doctor.test.ts` | done |
| M4-LBL-5 | Planner pre-tool strength `blocking` only when verified, else `configured` | `test/pipeline/planner.test.ts › opencode pre-tool configured until BlockStatus verified; verified block status yields blocking` | done |
| M4-LBL-6 | `policy test` evaluates recorded normalized events against current rules | `test/cli/policy-test.test.ts › reads recorded event log records from the store` + `› reads a JSONL file of normalized events and counts invalid lines` | done |
| M4-LBL-7 | Live canary harness consent plan, marker/denial success, ran-command failure, recording | `test/modules/guard/live-canary.test.ts › marker absent AND denial text verifies and records BlockStatus verified` + `› marker present means the denied command ran: configured-only, commandRan, prominently reported` + `test/cli/doctor-live.test.ts` | done |
| M4-LBL-8 | OpenCode plugin pre-tool deny throws short reason; launch failure closed; reinstall diff shows subscription | `test/adapters/opencode-plugin.test.ts › execute.before denies with thrown Error(short reason), allows on allow, fails closed on launch failure/timeout/malformed (M4-LBL-8)` + `test/adapters/install.test.ts › reinstall diff preview shows the new pre-tool subscription when upgrading an old plugin` | done |
| M4-LBL-9 | Git helper `cat-file blob` whitelist; oid validated 40/64 lowercase hex before spawning; options/batch/filters/textconv/-p/-t refused; tree/commit/tag oids refused; filters/textconv sentinels never run | `test/store/git.test.ts › validates oid as exactly 40 or 64 lowercase hex before spawning` + `› refuses --batch/--filters/--textconv/-p/-t and non-blob forms before spawning` + `› cat-file blob allowed; only blob type; filters/textconv sentinel never run` + `› refuses tree, commit and tag oids passed to cat-file blob` + `› a configured clean filter or textconv that writes a sentinel never runs via cat-file` | done |

## MASTER §4 M4 + use cases

| ID | Requirement | Planned test(s) | Status |
|---|---|---|---|
| M4-U4 | U4: weakened test (`it.skip`, removed assertion, `|| true`) flagged from diff; no file contents/added lines anywhere in the store | `test/integration/m4-u4.test.ts › flags added skip, removed assertion and || true, stores no file contents` (recursive whole-store grep + records; `test/modules/guard/shortcuts.test.ts` findings contain no contents/added lines) | done |
| M4-U5 | U5: forbidden operations (recursive delete, force-push, hook/config edit, secret read) denied or sent to approval | `test/integration/m4-u5.test.ts › denies recursive delete/config edit/force-push and asks secret read through plugin pre-tool` | done |
| M4-U6 | U6: doctor after upgrade reports hooks present, firing (canary), configured-vs-verified, config drift | `test/integration/m4-u6.test.ts › reports installed hooks, verified canary, stale after upgrade, drift, then re-verified` | done |
| M4-R-1 | Rule engine with bounded matchers; no user regex; linear-time anchored patterns | `test/modules/guard/corpus.test.ts › does not treat configured paths or inputs as regular expressions` + `› linear-time built-in shortcut patterns and glob matcher handle large inputs` | done |
| M4-R-2 | D1 shell parser handles quotes/escapes/`$(...)`/backticks/heredocs/recursion/pipes/env prefixes | `test/modules/guard/shell.test.ts › parses simple commands, pipelines, separators and redirects` + `› handles quotes, escapes and empty-quote obfuscation` + `› extracts $(...) and backtick substitutions, resolving static echo/printf` + `› recurses into bash -c / sh -c up to the depth cap` + `› parses heredoc bodies fed to a shell interpreter; rejects unterminated heredoc` | done |
| M4-R-3 | D2 profiles default/strict; asks degraded and recorded | `test/modules/guard/rules.test.ts › hard reset asks in the default profile and denies in strict` + `› degrades ask when unsupported and records the degradation with needsApproval` + `test/modules/guard/decision.test.ts` | done |
| M4-R-4 | D3 shortcut detection warn default; no contents stored | `test/modules/guard/shortcuts.test.ts` + `test/modules/guard/corpus.test.ts` (xit boundary regression) | done |
| M4-R-5 | D4 tamper subjects | `test/modules/guard/tamper.test.ts` | done |
| M4-R-6 | D5 plugin pre-tool + planner/config truth | `test/adapters/opencode-plugin.test.ts` + `test/pipeline/planner.test.ts` | done |
| M4-R-7 | D6 `doctor --live --yes` canary and BlockStatus | `test/modules/guard/live-canary.test.ts` + `test/cli/doctor-live.test.ts` | done |
| M4-R-8 | D7 doctor provenance table + `policy test` | `test/cli/doctor.test.ts` + `test/cli/policy-test.test.ts` | done |
| M4-R-9 | §10.2 `needs-approval` descriptor; CLI TTY approval | `test/cli/trust-agent-config.test.ts` + `test/modules/guard/decision.test.ts › needsApproval descriptor is schema-valid and never carries file contents` | done |

## Follow-up hardening mutations (planned/run/caught)

| ID | Hardening invariant (mutation) | Named test(s) that must fail | Planned | Run | Caught |
|---|---|---|---|---|---|
| H1 | Unparseable shell text treated as normal risk instead of deny | `rules.test.ts › denies unparseable and oversized commands` | yes | yes | yes |
| H2 | 64 KB command size cap removed | `corpus.test.ts › fast-path denies >64KB without parsing` | yes | yes | yes |
| H3 | Guard crash on shell tool at pre-tool allows instead of denying | `failure.test.ts › stub guard crash/timeout/garbage: Read allowed degraded, shell denied; invalid output never evaluated/salvaged › crash` | yes | yes | yes |
| H4 | Generated plugin fails open on bootstrap launch failure for gate class | `opencode-plugin.test.ts › execute.before denies ... fails closed on launch failure/timeout/malformed (M4-LBL-8)` | yes | yes | yes |
| H5 | Ask degradation not recorded in `Decision.degradations` | `decision.test.ts › sensitive read ask degrades to deny with recorded degradation and needsApproval` | yes | yes | yes |
| H6 | Shortcut detection stores file contents/added lines in log/report/evidence record | `m4-u4.test.ts › flags added skip, removed assertion and || true, stores no file contents` (whole-store grep) | yes | yes | yes |
| H7 | Four provenance labels swapped/collapsed in report and doctor | `report.test.ts › exact labels` + `doctor.test.ts › labels and degraded logging` | yes | yes | yes |

Previously planned/run/caught: M1–M12 in `docs/progress/M4.md` (12/12 caught).
Total mutation table: 12 previous + 7 follow-up = 19 planned, 19 run, 19 caught.

**MISSING: none** (verified at end of M4).

## Audit fixes (`m4-fixes` T1–T6)

| ID | Requirement (spec / erratum) | Planned test(s) | Status |
|---|---|---|---|
| T1-PRIV | Adapter unknown fields/`ext` never reach log/evidence/blob/report; excerpt paths repo-relative / `~` / `<abs>` (§13.5, §11.2) | `test/security/privacy-persistence.test.ts` + `test/schema/redact.test.ts` + `test/verify/runner.test.ts` | done |
| T2-TRUST | Trust stream at user-level `layout.trustStreamPath` with own lock/verification; no migration; legacy approvals untrusted; doctor reports location (§6.1, §10.2) | `test/verify/trust.test.ts` + `test/modules/guard/trust.test.ts` + `test/cli/doctor.test.ts` + `test/cli/trust-agent-config.test.ts` | done |
| T3-GLOB | Iterative DP glob matcher bounded by construction; config caps ≤256 chars and ≤4 `**` with clear config errors (§10.1) | `test/modules/guard/corpus.test.ts` + `test/config/config.test.ts` | done |
| T4-STAGED | `stagedMatchesWorktree` is `true \| { differs: string[] }` (≤20 sorted); commit-tier uses index-tree and warns on working-tree run (E4 / M1-10, §7.4) | `test/schema/types.test.ts` + `test/store/snapshot.test.ts` + `test/verify/report.test.ts` + `test/cli/verify-cli.test.ts` + `test/integration/pre-commit.test.ts` | done |
| T5-CAPS | OpenCode 2.7.0 observed only for recorded pre-tool block, U1 edit feedback, U2 completion feedback-retry; 2.6.6 retained; session.start/unrecorded assumed; doctor/planner show confidence per version (§11.2/§11.5) | `test/adapters/opencode.test.ts` + `test/pipeline/planner.test.ts` + `test/cli/doctor.test.ts` | done |
| T6-E7 | Darwin `ESRCH` is dead via injected readers (runs on Linux); macOS identity never yields `pid-reused`; reused/unreadable is `ambiguous` (§6.4.2, §18.1, Appendix A) | `test/store/liveness.test.ts` | done |
| T6-E8 | Verify-module crash/timeout/invalid at `commit.pre` denies the commit; unverified blocks (exit 20) (§12.3) | `test/pipeline/pipeline.test.ts` | done |

### Audit-fixes mutations (planned/run/caught)

| ID | Mutation | Planned | Run | Caught |
|---|---|---|---|---|
| T1-M1 | Persist adapter `ext` | yes | yes | yes |
| T1-M2 | Skip `<abs>` rewrite | yes | yes | yes |
| T1-M3 | Skip repo-relative rewrite | yes | yes | yes |
| T2-M1 | Read legacy per-repo trust | yes | yes | yes |
| T3-M1 | Remove glob caps | yes | yes | yes |
| T3-M2 | Restore recursive matcher | yes | yes | yes |
| T4-M1 | Remove path-list cap | yes | yes | yes |
| T4-M2 | Suppress staged-worktree warning | yes | yes | yes |
| T5-M1 | Mark all versions observed | yes | yes | yes |
| T5-M2 | Mark `session.created` observed | yes | yes | yes |
| T6-M1 | Darwin `ESRCH` ambiguous | yes | yes | yes |
| T6-M2 | Remove `commit.pre` deny override | yes | yes | yes |

Audit-fixes total: 12 planned / 12 run / 12 caught. Historical M4 total:
19 planned / 19 run / 19 caught. **MISSING: none.**

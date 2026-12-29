# M3 test matrix — §15.2 "Failure, fallback and planning" + "Adapters" + U1/U2/U3

Every bullet of the two required §15.2 groups is mapped to a test (or marked
MISSING until implemented — **none may remain at the end of M3**), plus the
MASTER §4 M3 required tests and use cases U1, U2, U3.

Mapped tests are named as `file › test`; phases A–E fill statuses.

## "Failure, fallback and planning" (§15.2 lines 1015–1023)

| ID | Spec bullet (verbatim core) | Planned test(s) | Status |
|---|---|---|---|
| M3-FFP-1 | Table-driven test over every module × failure kind × risk × profile | `test/pipeline/failure.test.ts › failureOutcome table: module × kind × risk × profile` | done |
| M3-FFP-2 | Guard crash: `Read` allowed (degraded), `Bash rm -rf` denied; invalid output never salvaged | `test/pipeline/failure.test.ts › stub guard crash/timeout/garbage: Read allowed degraded, shell denied; invalid output never evaluated/salvaged` + `› production wiring has empty Guard slot and nothing labelled evaluated` | done |
| M3-FFP-3 | Bootstrap classification unresolved (unknown agent/event, missing/duplicate/unknown flags or values): deny without loading/running main (sentinel proves it), args ignored (`--class observe\|completion`), no low-risk exception; unknown event carrying `Read` denied; unknown agent carrying `Read` denied (universal stderr + exit 2, labelled unverified); unknown tool on unknown event denied | `test/hook/bootstrap.test.ts › unresolved classifications deny without loading main (sentinel)` + `› unknown event with Read denied; --class observe ignored` + `› unknown agent with Read denied via universal stderr exit 2` + `› malformed/missing/duplicate/unknown flags and values deny` | done |
| M3-FFP-4 | Bootstrap fallback recognized: gate tool event carrying `Read` (lowRiskTools) follows documented degraded low-risk allow when main fails; unknown tool, missing/non-string tool, non-JSON stdin, non-tool gate, >16 MB payload denied; completion allow UNVERIFIED; observe allow; `--class` only raises strictness; source `table`/`table+strict-arg`; decision + `degraded.log` line carry confidence, class, cause, reason | `test/hook/bootstrap.test.ts › recognized low-risk gate event allows degraded` + `› unknown/missing/non-string tool, non-JSON, non-tool gate, over-16MB deny` + `› completion allows UNVERIFIED and observe allows` + `› --class only raises strictness; source table+strict-arg` + `› fallback decision and degraded.log carry confidence/class/cause/reason` | done |
| M3-FFP-5 | Bootstrap robustness: syntax error in main bundle; missing node path via wrapper (launch failure blocks gate events, no low-risk exception); 20 MB payload denied; `degraded.log` failure never changes decision | `test/hook/bootstrap.test.ts › syntax error main bundle falls back by class` + `› missing node path wrapper launch failure blocks gate including Read` + `› unknown/missing/non-string tool, non-JSON, non-tool gate, over-16MB deny` + `› degraded.log write failure leaves decision unchanged` | done |
| M3-FFP-6 | Labels: all four provenance labels render in report and `doctor`; agent version change flips `verified` to `stale`; degraded decisions always logged or flagged | `test/pipeline/report.test.ts › four provenance labels render (evaluated/degraded × allowed/denied)` + `test/pipeline/truth.test.ts › verified with matching version; agent version change flips verified to stale` + `test/cli/doctor.test.ts › labels and degraded logging` | done |
| M3-FFP-7 | Planner: golden plans per fixture capability set; effective ≤ best available; unsupported `ask` recorded as degradation; unknown agent → `none` + gap; version change invalidates plan | `test/pipeline/planner.test.ts › golden plans per capability fixture; effective never above best available` + `› unsupported ask recorded as degradation` + `› unknown agent none plus gap; version change invalidates plan via capsHash` | done |
| M3-FFP-8 | Pipeline: module throw/hang/garbage injection preserves table guarantees; report failure leaves verdict identical | `test/pipeline/pipeline.test.ts › module throw/hang/garbage injection preserves verdict table` + `› report failure leaves verdict identical with report-degraded` | done |
| M3-FFP-9 | Merge precedence `deny > ask > warn > allow`; log-before-respond ordering; deadline ~80% hook timeout | `test/pipeline/pipeline.test.ts › merge precedence deny>ask>warn>allow` + `› append happens before respond (trace)` + `› deadline is 80% of hook timeout (stub hang)` | done |
| M3-FFP-10 | `riskHint(event)` pure; unknown = high; protected/sensitive/outside paths; shell/network/MCP; command >64KB; unparseable | `test/pipeline/risk.test.ts › riskHint table: high/normal/low + unknown high` | done |

## "Adapters" (§15.2 line 1026)

| ID | Spec bullet (verbatim core) | Planned test(s) | Status |
|---|---|---|---|
| M3-AD-1 | Fixture parse/respond per event and verdict | `test/adapters/opencode.test.ts › parse each recorded fixture per event kind; respond per verdict (allow/ask/deny)` | done |
| M3-AD-2 | Unknown fields preserved | `test/adapters/opencode.test.ts › unknown fields preserved under ext` | done |
| M3-AD-3 | Malformed never throws | `test/adapters/opencode.test.ts › malformed payloads never throw` | done |
| M3-AD-4 | Extra/missing fields in a newer-version payload | `test/adapters/opencode.test.ts › newer-version payload with extra or missing fields parses safely` | done |
| M3-AD-5 | Stdout pollution | `test/hook/bootstrap.test.ts › stdout pollution never changes structured fallback/decision output` + `test/adapters/opencode-plugin.test.ts › plugin ignores polluted child stdout beyond JSON protocol` | done |
| M3-AD-6 | Hook timeout | `test/hook/bootstrap.test.ts › cold start / deadline handling on hung main or plugin child` + `test/adapters/opencode-plugin.test.ts › cold start / deadline handling on hung main or plugin child` | done |
| M3-AD-7 | Duplicate global+project hook config | `test/adapters/install.test.ts › duplicate global+project plugin config or user hook content is never clobbered (merge/refuse semantics)` | done |
| M3-AD-8 | Install on a config with user hooks and uninstall leaves them intact | `test/adapters/install.test.ts › install with user content and uninstall leaves user content intact` | done |
| M3-AD-9 | Fail-open path actually failing open is detected by `doctor` | `test/cli/doctor.test.ts › missing plugin / fail-open launch failure reported configured-only and flagged` | done |
| M3-AD-10 | Capabilities with honest `confidence` derived from probes | `test/adapters/opencode.test.ts › capabilities: observed only for recorder-proved events, everything else assumed; pre-tool not installed (Guard M4)` | done |
| M3-AD-11 | Shared contract suite runs identical scenarios through a fake hook harness | `test/contract/adapter-contract.test.ts › shared contract suite via fake hook harness` | done |
| M3-AD-12 | Fixture sanitize (redact paths/usernames/hostnames/session+call ids, drop contents/outputs, refuse on leak, summary) | `test/cli/fixture-sanitize.test.ts › sanitize replaces identities/ids, drops contents/outputs, refuses on leak, prints summary` | done |
| M3-AD-13 | `init --agent opencode [--scope user\|project] [--apply]` pure plan/diff, backup, idempotent, never overwrites user file | `test/adapters/install.test.ts › init plan is pure diff preview; apply writes markers+backup; idempotent; refuses user-authored file` | done |
| M3-AD-14 | Uninstall removes only agentkit content | `test/adapters/install.test.ts › uninstall removes only marker block/plugin, leaves user hooks intact` | done |
| M3-AD-15 | Generated plugin self-contained plain JS, absolute node/bootstrap paths, no imports beyond built-ins/OpenCode, no env switches | `test/adapters/install.test.ts › render emits one self-contained plain-JS plugin with absolute paths and no disable switches` | done |
| M3-AD-16 | `doctor` (no `--live`): install state per scope, plugin digest, node path validity, store perms, log/ledger verify, lock state, probe, trust states, degraded.log counts, configured-vs-verified truth table (`configured-only`/`unknown` until M4 canary) | `test/cli/doctor.test.ts › doctor sections and all-configured-only/unknown truth table without canary` | done |
| M3-AD-17 | Edit-tier feedback on `tool.execute.after` for edit/write tools, appended short report where recorder shows possible | `test/adapters/opencode-plugin.test.ts › edit tier feedback on tool.execute.after appends short redacted report` | done |
| M3-AD-18 | Completion gate feedback-retry: maxBlocks re-prompts, continuation flag, unresolved UNVERIFIED, no re-prompt beyond cap | `test/adapters/opencode-plugin.test.ts › completion gate re-prompts ≤maxBlocks; continuation set; UNVERIFIED at cap` | done |
| M3-AD-19 | Bootstrap bundle dependency-free CJS with all adapters' fallback data; built-ins-only check | `test/hook/bundle.test.ts › dist/hook-bootstrap.cjs requires only Node built-ins and bundles fallback table` | done |

## MASTER §4 M3 required additions + U1/U2/U3

| ID | Requirement | Planned test(s) | Status |
|---|---|---|---|
| M3-U1 | U1: after an edit the agent receives lint/type errors and fixes them | `test/integration/m3-u1.test.ts › fake hook harness: edit through generated plugin → real bootstrap → edit-tier feedback` | done |
| M3-U2 | U2: finish with failing checks blocked; repeated failure on unchanged tree → `unresolved` UNVERIFIED instead of looping | `test/integration/m3-u2.test.ts › two re-prompts then unresolved UNVERIFIED; plugin cap and loop control agree` | done |
| M3-U3 | U3: final report distinguishes ran/skipped/errored/stale; untrusted check set ⇒ unverified, no checks run | `test/integration/m3-u3.test.ts › final report ran/skipped/errored/stale distinction + untrusted zero checks run` | done |
| M3-R-1 | `doctor` reports pre-tool enforcement "not installed (Guard arrives in M4)"; planner/doctor honesty | `test/adapters/opencode.test.ts › capabilities: observed only for recorder-proved events, everything else assumed; pre-tool not installed (Guard M4)` + `test/cli/doctor.test.ts › doctor sections and all-configured-only/unknown truth table without canary` | done |
| M3-R-2 | E1 benchmark `agentkit bench hook` (or script): bootstrap cold start + full pipeline p50/p95 recorded `docs/benchmarks.md`, non-gating | `test/cli/bench.test.ts › bench hook smoke prints p50/p95` + `docs/benchmarks.md` | done |
| M3-R-3 | Real OpenCode recorder (Phase 0) + sanitized fixtures (Phase A) | `scripts/opencode-recorder/plugin.js`, `docs/M3-recording.md`, `test/cli/fixture-sanitize.test.ts`, committed fixtures | done |
| M3-R-4 | Edit-tier check tier selection (`tier: edit`), trust gating in hook pipeline; git pre-commit stays hard backstop (M3 bootstrap for `--agent git`) | `test/integration/pre-commit.test.ts › M3-R-4: edit-tier selection + trust gating in hook pipeline; git pre-commit bootstrap stays hard backstop` + `test/adapters/opencode-plugin.test.ts` | done |

**MISSING: none** (must remain true at the end of M3 — checked each phase).

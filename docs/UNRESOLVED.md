# UNRESOLVED

Approved M0 issues and decisions. Items marked resolved are closed for M0;
follow-ups are non-blocking unless stated.

## M0-01 — Schema import allowlist

- **Sources:** `PROJECT_SPEC.md` §4.2, §16; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 and “Done when”.
- **Classification:** Approved decision (resolved).
- **Status:** Closed for M0.
- **Decision:** `src/schema` may import only local schema modules, `zod`, and `node:crypto`; only `src/schema/hash.ts` may import `node:crypto`. Enforced by dependency-cruiser and a negative fixture test.

## M0-02 — Spec-undefined types and function-bearing contracts

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 item 6; `PROJECT_SPEC.md` §7.4, §8, §11.2–§11.3.
- **Classification:** Approved scope decision (deferred).
- **Status:** **Closed in M3 Phase A** (`src/schema/adapters.ts`, exported through `src/schema/index.ts`; addition of `ext` on `NormalizedEvent` and `computePayloadRef` in `src/schema/payload.ts`). Serializable shapes are Zod schemas (`GeneratedFile`, `Intent`, `PluginOpts`, `ChangePlan`, `ApplyResult`, `ProbeResult`, `Opts`); function-bearing contracts (`Adapter`, `RuntimeBinding`, `ParseCtx`, `AdapterEnv`) are TS-only. `resolveClass`/`fallbackDecision` remain pure functions in `src/hook` per §11.4. No schema-import violations (`depcheck` green).
- **Decision:** Types the spec never defines (`ParseCtx`, `AdapterEnv`, `Opts`, `ChangePlan`, `ApplyResult`, `ProbeResult`, `PluginOpts`, `GeneratedFile`, `Intent`) and the function-bearing `Adapter`/`RuntimeBinding`/`plan` contracts that depend on them are defined minimally now in `src/schema`, not widened beyond M3 needs; §7 types referenced by §8 (`TreeIdentity`, `SnapshotMeta`, `TreeSnapshot`, `Consistency`) were already included.

## M0-03 — `allowPartialTree` in `Requirement` vs config YAML

- **Sources:** `PROJECT_SPEC.md` §8.3, §9.1.
- **Classification:** Genuine spec ambiguity, resolved by approval.
- **Status:** **Closed** — default applied in M2 (`resolveConfig`: `allowPartialTree ?? false`, `src/modules/verify/config.ts`), pinned by `test/verify/config.test.ts` (default `false`, explicit `true` preserved).
- **Decision:** Preserve the §8.3 `Requirement` type with required `allowPartialTree: boolean`. In the separate §9.1 configuration representation, completion entries have required `check` and `minCoverage`, plus optional `allowPartialTree?: boolean`. M0 assigned no default; M2 resolves the optional YAML field to `false` when absent (fail-closed for partial trees: a requirement without the flag never accepts `partial-tree`).

## M0-04 — Property tests without a specified library

- **Sources:** `PROJECT_SPEC.md` §5.1, §15.1–§15.2; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 “Required tests”.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** Use a dependency-free deterministic seeded PRNG harness with a fixed default seed printed on failure. No property-testing dependency is added.

## M0-05 — Build script and CI bootstrap build

- **Sources:** `PROJECT_SPEC.md` §15.3, §17 (M0/M3); `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0.
- **Classification:** Approved decision (resolved).
- **Status:** Closed for M0; bootstrap build deferred to M3.
- **Decision:** `build` is plain `tsc --project tsconfig.build.json`; CI runs it. No bootstrap bundle is created in M0.

## M0-06 — GitHub Actions SHA pinning

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R8; M0 CI decision.
- **Classification:** Supply-chain follow-up.
- **Status:** Open follow-up; non-blocking for M0.
- **Decision:** Use verified version tags `actions/checkout@v7.0.1`, `pnpm/action-setup@v6.1.1`, `actions/setup-node@v7.2.0` in M0. Record SHA pinning as follow-up work before later releases.

## M0-07 — Node `engines` narrowing

- **Sources:** `PROJECT_SPEC.md` §16.
- **Classification:** Approved deviation, documented in ADR-0001.
- **Status:** Closed for M0.
- **Decision:** Pin Node `26.15.1` (verified current LTS “Lithium”) and set `engines.node` to `>=26 <27`, narrowing the spec's `>=20`.

## M0-08 — Explicit Vite peer dependency

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R8; `PROJECT_SPEC.md` §15, §16.
- **Classification:** Implementation detail, approved.
- **Status:** Closed for M0.
- **Decision:** Add `vite@8.4.4` as an explicit exact devDependency because `vitest@5.1.2` declares a non-optional peer; record the one-line justification in ADR-0001.

## M0-09 — `depcheck` script name

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 items 2 and 4.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** `depcheck` wraps dependency-cruiser only; the npm package named `depcheck` is not installed.

## M0-10 — `UNRESOLVED.md` initialization

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R2, R9, §4 M0 item 2.
- **Classification:** Documentation decision (resolved).
- **Status:** Closed for M0.
- **Decision:** Initialize with a header plus the approved M0 issues, each recording ID, sources, classification, status, and decision.

## M0-11 — Canonicalization API, errors and depth cap

- **Sources:** `PROJECT_SPEC.md` §5.1; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 “Required tests”.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** Export `canonicalize(value: unknown): string`, throwing `CanonicalizationError` with stable `code` and value-free `path`; never include the offending value in messages or fields. Reject invalid numbers/values, non-plain objects, Date, sparse arrays, symbol keys, accessors, cycles, and depth exceeding the recorded cap of 512. Handle own `"__proto__"` safely. Expected hash constants are computed independently and recorded in tests.


## M1-01 — `verifyStream` no-fork assertions in lock interleavings (Phase C)

- **Sources:** `PROJECT_SPEC.md` §15.2 (lock interleavings, after each scenario `verifyStream` shows no fork); `MASTER_IMPLEMENTATION_PROMPT.md` §4 M1.
- **Classification:** In-progress cross-phase dependency.
- **Status:** **Closed** (commit `d9b9529`). Phase B had the todo because `verifyStream` did not exist yet; Phase C/D landed it.
- **Decision:** Replaced the todo with `expectNoFork(fx, label)` — asserts `state=verified`, no anomaly, `recordCount=1`, `trustedThroughSeq=0` on the fixture-seeded stream — called at the end of T-LOCK-1/2/3/4/6/7/8/10/11 and per pause point inside T-LOCK-9. A negative control (`the no-fork assertion detects a real fork…`) appends a duplicate-seq record and asserts `state=corrupt`, `kind=fork`, `atSeq=0`, `branchHeads` length 2, `trustedThroughSeq=-1` (§6.8 steps 3–5), proving the assertions are not vacuous. The stress test additionally asserts `verifyStream` no fork and a reusable lock after the run.

## M1-02 — `lock.stolen` record appends (Phase C)

- **Sources:** `PROJECT_SPEC.md` §6.4.3 step 8, §15.2 (takeover records carry no host or PID).
- **Classification:** In-progress cross-phase dependency.
- **Status:** **Closed** (Phase C record writer landed). Tests: `test/store/log-append.test.ts` › `appends lock.stolen owner-dead without host or PID before the requested record on takeover` (order: `lock.stolen` before the requested record) and `writes lock.stolen forced after forceUnlock clears lock and mutex`; `test/store/record-blob.test.ts` asserts the `lock.stolen` data schema **rejects** a `pid` field; `test/store/log-chaos.test.ts` asserts the SIGKILL takeover records `lock.stolen`.
- **Decision:** `acquireLock` returns `handle.takeover {reason: 'owner-dead' | 'pid-reused', ownerAgeMs}` and `forceUnlock` returns `lockRecordData: {reason: 'forced'}`; `buildLockStolenData` strips host/PID; the Phase C `appendRecord` path appends `lock.stolen` before the requested record on takeover.

## M1-03 — `log unlock` TTY CLI (Phase F)

- **Sources:** `PROJECT_SPEC.md` §6.4.5; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M1 tasks 3 and 7.
- **Classification:** In-progress CLI dependency.
- **Status:** **Closed** (Phase F). `src/cli.ts` (`dist/cli.js`) wires `agentkit log unlock <name>`; tests in `test/cli/log-cli.test.ts`: non-TTY refusal (exit 10, lock/mutex untouched, no forced record), PTY decline under `script` (owner records printed, untouched, exit 10), PTY confirm (lock and mutex renamed `*.forced-<nonce>`, `lock.stolen {reason:'forced'}` appended, no host/PID in record), and `_ledger` unlock.
- **Decision:** `log unlock` requires a stdin+stdout TTY, prints lock/mutex owner records, asks a `node:readline` confirmation, calls `forceUnlock` (renames both to `*.forced-<nonce>`), then acquires normally via `appendForcedLockStolen` and appends `lock.stolen {reason: 'forced'}`; decline/refusal exits 10 without changes.

## M1-04 — T-LOCK-9 macOS hook timeout (residual flake risk)

- **Sources:** `PROJECT_SPEC.md` §15.2 (T-LOCK-9); CI run `51043196019` (macOS), "Timed out waiting for hook \"critical\" (15.7 s)".
- **Classification:** Suspected platform flake; diagnostic hardening, test not weakened.
- **Status:** Waived for M1 (macOS CI permanently non-gating per ADR-0003; residual risk is macOS-only; Linux deterministic and green).
- **Decision:** Hypothesis was an unreaped (zombie) killed child classified `lock-ambiguous` on macOS. Verified: `spawnDeadPid` already does `forceKill(pid)` **and awaits `waitForExit()`** (the child's `exit` event reaps it) before any contender starts, so the harness cannot leave a zombie. Hardened diagnostics instead of weakening assertions: `waitForHook` timeout messages now include `alive`/`exitCode`/`signal` and stderr; `waitHookOrResult` gives the child a 750 ms grace to settle and appends its result, so a timeout reports the worker's actual `lock failure` code (e.g. `lock-ambiguous`, `lock-held`) when present. If the macOS timeout recurs, the report will carry the failure code and pause point. No test assertion was relaxed.

## M1-05 — Proposed spec erratum: §7.2 must require `-c core.hooksPath=/dev/null`

- **Sources:** `PROJECT_SPEC.md` §7.2; sentinel-script test (Phase A) showed `update-index` ran post-index-change in the sentinel test.
- **Classification:** Proposed spec erratum (user will apply to the spec).
- **Status:** **Applied** — `PROJECT_SPEC.md` Revision 1.4 (§7.2) and the master-prompt invariants. Consolidated as E1 in `docs/SPEC_ERRATA.md`.
- **Decision:** §7.2 must also require passing `-c core.hooksPath=/dev/null`, because `git update-index` runs `post-index-change` hooks (which the sentinel proved can fire) unless `core.hooksPath` is redirected. Until the spec text is amended, the implementation and tests already pass `-c core.hooksPath=/dev/null`.

## M1-06 — Proposed spec erratum: §6.1 layout lacks `store-failures.jsonl`

- **Sources:** `PROJECT_SPEC.md` §6.1 (state layout); `src/store/flags.ts` (`<stateRoot>/store-failures.jsonl`).
- **Classification:** Proposed spec erratum (user will apply to the spec).
- **Status:** **Applied** — `PROJECT_SPEC.md` Revision 1.4 (§6.1 layout + privacy invariant) and the master-prompt invariants. Implementation and tests already write the file 0600 at the state root. Consolidated as E2 in `docs/SPEC_ERRATA.md`.
- **Decision:** The Phase B/C failure-flag file (`{at, kind, name[, detail]}`, best-effort, one JSON object per line) is written at `<stateRoot>/store-failures.jsonl` so `doctor` can report it, but §6.1 does not list it. Proposed erratum: add it to the §6.1 layout with the privacy invariant that entries never contain hostnames, PIDs or filesystem paths (mirroring §6.4.3 step 8 for `lock.stolen`); `name` is a bare stream basename. The invariant is pinned by assertions in `test/store/lock-interleavings.test.ts` › T-LOCK-2.

## M1-07 — macOS `log-chaos` `lock-ambiguous` recurrence (run 51279031123)

- **Sources:** `PROJECT_SPEC.md` §15.2 (chaos tests with real processes); CI run `51279031123` (macos-latest).
- **Classification:** Suspected platform flake (same family as the `da5bb42` macOS `lock-ambiguous` race recorded in the Phase B gate evidence); test not weakened.
- **Status:** Waived for M1 (macOS CI permanently non-gating per ADR-0003; macOS-only `lock-ambiguous` flake). Linux: 40/40 lock+chaos runs green, 0 flakes. macOS run `51279031123`: 257 passed / 2 failed / 1 skipped — `log-chaos.test.ts` › `concurrent appenders…` and `two processes racing to recover a torn tail…`, both `AssertionError: lock acquisition failed: lock-ambiguous`. Waived per user instruction ("forget about the macOS ci"); Ubuntu CI green.
- **Decision:** No assertion was relaxed. Root cause not yet isolated (macOS liveness/`ps` identity timing under concurrent `kill -9` stress is the working hypothesis, cf. M1-04 and experiment E5). Revisit when a macOS runner is reliably available; the failure mode is a *safe* one (acquisition aborts with `lock-ambiguous` rather than risking a fork).

## M1-08 — §7.4 submodule `moved` marker has no home in `SnapshotMeta`

- **Sources:** `PROJECT_SPEC.md` §7.4 (type sketch: `coverage: { submodules: 'none'|'gitlink-only'; … }`) vs §7.4 prose: "Submodules: record gitlink oids only (`gitlink-only`), **plus `moved`** if `git -C sub rev-parse HEAD` (hardened) differs from the index entry… Nested repos are treated the same."
- **Classification:** Spec internal inconsistency (prose requires a marker; the frozen type has no field for it). Additionally, "differs from the index entry" is undefined for nested repos (no index entry exists) and the accompanying policy (`warn` default / `fail` strict) belongs to profiles not present in M1.
- **Status:** **Implemented in M1 per user ruling (2026-12-23)** — the proposal is purely additive (optional field). **Proposed spec erratum (user applies to §7.4 type sketch):** `coverage.moved?: string[]` (omitted when empty), sorted tracked gitlink paths (mode `160000`) whose hardened `git -C <path> rev-parse HEAD` differs from the index gitlink oid **or cannot be resolved** (missing/corrupt submodule gitdir, `rev-parse` failure). Nested untracked repos stay in `nestedRepos` only (no index entry ⇒ no comparison); "Nested repos are treated the same" read as gitlink-oid-only, no recursion. Moving the submodule HEAD does **not** change `identity.oid` (gitlink pointer oid from the index, §7.1/§7.3 step 5); `moved` is a coverage label. The `rev-parse` call is whitelisted + hardened (`GIT_*` stripped, no `indexFile` passed). The "warn default / fail strict" policy belongs to §12 profiles (M2+, not in M1).
- **Tests:** `test/store/snapshot.test.ts` › `coverage.moved — submodule HEAD label` (moved after submodule commit with identity unchanged, clears on return to recorded gitlink; unresolvable gitdir reported; nested repo never in `moved`).
- **Outstanding:** **Applied** — `PROJECT_SPEC.md` Revision 1.4 (§7.4 type sketch + prose) and the master-prompt invariants. Profile (warn/fail) policy remains M2. Consolidated as E3 in `docs/SPEC_ERRATA.md`.

## M1-09 — `partialPaths` membership semantics undefined

- **Sources:** `PROJECT_SPEC.md` §7.4 type sketch: `partialPaths: string[] /* ≤ 20 */` — the only definition; §7.1/§7.3 never say which paths belong in it.
- **Classification:** Spec under-specification (cap is given, membership is not).
- **Status:** Open (implemented per draft, documented here). Draft semantics: a *selected* path that could not contribute to identity — special files (FIFO/socket/device, excluded by §7.1) and files that vanished or were unreadable between enumeration and read — listed up to 20 entries, sorted, purely as a coverage label. It never changes `identity.oid`.
- **Decision:** If the intended semantics differ (e.g. only special files, or also unreadable tracked files as a `partial-tree` signal per `PolicyFailure = 'partial-tree'`), the type comment should say so. No assertion weakening: tests cover sparse/nested/gitlink labels; `partialPaths` has no dedicated test while its membership is undefined.

## M1-10 — `stagedMatchesWorktree: 'differs'` has no home for the path list

- **Sources:** `PROJECT_SPEC.md` §7.4 type: `stagedMatchesWorktree?: true | 'differs'`; §7.4 prose: "…otherwise `'differs'` (unstaged edits **or** filter/eol normalization) **with the path list**"; §15.2 row 991: "partial staging reported `differs`".
- **Classification:** Spec internal inconsistency (prose requires a path list; the union type cannot carry one).
- **Status:** **Spec erratum applied in Revision 1.5** (`docs: spec errata rev 1.5`); implementation follow-up open. M1 implemented the pre-errata type exactly: `true | 'differs'`, no paths; tests assert `differs` for an unstaged edit and `true` after staging (§15.2 row 991). Current code (`src/schema/snapshots.ts`, `src/store/snapshot.ts`) still emits/accepts `true | 'differs'` and must be updated to `true | { differs: string[] }` (≤ 20 sorted paths) to conform.
- **Decision:** Spec now specifies `stagedMatchesWorktree?: true | { differs: string[] /* ≤ 20 */ }` (E4 in `docs/SPEC_ERRATA.md`). Follow-up: compute and report the differing path list, update schema/tests, and keep `differs` meaning partial staging or filter/eol normalization. No capability/claim of conformance until that follow-up lands.


## M2-01 — Selection method `full` only in M2

- **Sources:** `PROJECT_SPEC.md` §8.1 (`selection.method` in evidence), §8.3 (coverage `related < module < full`), §9 (selection); ADR-0004 D4.
- **Classification:** Approved scope decision (deferred to M3).
- **Status:** Open, non-blocking for M2.
- **Decision:** M2 evidence always records `selection: { method: 'full', paths: [], count: 0 }` (runner, `src/modules/verify/runner.ts`). The §8.3 coverage-rank logic is fully implemented and tested (`related < module < full`; selection methods `native-related`/`convention` rank as `related`) against synthetic evidence (`test/verify/gate.test.ts`, `test/verify/reuse.test.ts`), but nothing in M2 *produces* a non-`full` selection: per-file/module change selection belongs to M3's planner and native related-tests commands. Unblocks: M3 selection implementation; no schema change needed (`selection.method` is already a free enum in evidence).

## M2-02 — Loop control is derived and tested but not wired into the standalone CLI

- **Sources:** `PROJECT_SPEC.md` §9.4 (loop control), §17 M2 ("loop-control derivation"); ADR-0004 D10.
- **Classification:** Scope note (implemented as specified; consumer arrives with M3).
- **Status:** Open, non-blocking for M2.
- **Decision:** `deriveLoopState`/`unsatisfiedSetOf` (`src/modules/verify/loop.ts`) count prior `gate.result` records per (session, subject oid, unsatisfied set) with `maxBlocks` (default 2) and `continuation` handling, pinned by `test/verify/loop.test.ts` (VG-2l, incl. identical-failure reuse and flaky re-run-once). The standalone `agentkit verify` CLI prints the gate and exits 0/10/20 but does not itself block commits on block-count: loop control exists to gate an *agent's* Stop/continue loop, whose consumer is the M3 pipeline (`event.continuation`). The pre-commit hook is a one-shot gate (§14 exit codes), not a loop. Unblocks: M3 pipeline wiring; no M2 test is skipped — every §15.2 "Validity and gate" row is green.

## M3-01 — Recorder evidence gaps (honest confidence)

- **Sources:** `PROJECT_SPEC.md` §11.2, §11.5, §12.6; ADR-0005 D2; Phase 0 probe results P1–P4 (`docs/progress/M3.md`).
- **Classification:** Observed limitation / honest confidence.
- **Status:** Open (documented; no test skip). P4 probe found **no** `file.edited` or `filesystem.changed` event in the real OpenCode v2.6.6 stream, and `session.created` was not observed either; `session.experimental.idle` (hook) was the working completion-trigger signal, with `session.idle` present in the event schema/subscribe list. P1 (`execute.before` throwing blocks), P2 (idle re-prompt), P3 (`tool.execute.after` output feedback) all passed and are `observed`. Note (2026-12-30): manual acceptance on real OpenCode `v2.7.0` (scripted local mock provider) also observed the edit feedback (`tool.execute.after`) and completion re-prompt (`experimental.idle`) hooks; see `docs/M3-manual-acceptance.md`. This manual observation does not change the conservative capability confidence below.
- **Decision:** OpenCode capabilities mark `tool.post` (`tool.execute.after`) and `turn.end` (`experimental.idle`) `observed` **only** for version `2.6.6`; `session.start` (`session.created`) is `assumed`; `file.edited` is omitted; every other version is `assumed` with versionRange `*`. Pre-tool enforcement is not subscribed in M3 and `doctor` says "not installed (Guard arrives in M4)". The generated plugin still subscribes `session.idle` as a completion event backstop and `session.created` observe as assumed; `doctor` reports configured-only/unknown truth until the M4 live canary. Capability confidence stays conservatively `v2.6.6`-only in code until recorder fixtures/capability matrix are refreshed (`M4-04`).


## M3-02 — `doctor --live` / `--print-anchor` reserved until M4

- **Sources:** PROJECT_SPEC §10.3, §17 M4; ADR-0005 D9; `docs/progress/M3.md` Phase D/E.
- **Classification:** Deferred scope (live canary is M4).
- **Status:** **Closed in M4** (2026-12-30). `doctor --live` now prints the consent plan (exit 0) and `--live --yes` runs the isolated canary, recording BlockStatus; `doctor --print-anchor` prints the ledger head via `verifyStreamDetailed`; the generated plugin subscribes `tool.execute.before` and doctor reports `pre-tool enforcement: installed (tool.execute.before; truth=...; blocking=...)`. M3 tests remain green with the M4 semantics (`test/cli/doctor.test.ts` updated for M4; `test/cli/doctor-live.test.ts` covers plan/canary/truth/anchor).
- **Decision:** Implemented in M4 alongside Guard (ADR-0006 D5–D7); no M3 test row was skipped or weakened in coverage (M3-FFP-6/M3-AD-9/M3-AD-16 still assert honest configured-only/unknown->verified states).

## M3-03 — Real OpenCode manual acceptance and plugin discovery observation

- **Sources:** PROJECT_SPEC §17 M3 acceptance ("a manual run with the real agent demonstrates feedback and a gate block"); ADR-0005 D9; `docs/progress/M3.md` Phase 0/D.
- **Classification:** Manual acceptance step / recorded observation.
- **Status:** **Closed** — manual acceptance performed on real OpenCode `v2.7.0` (Linux, Node `v26.15.1`) with a scripted local OpenAI-compatible mock provider on `127.0.0.1` in an isolated `/tmp` scratch (`HOME`/XDG/repos). Observed edit feedback on U1 (`[agentkit]` `edit-checks-failed` after the first edit; plain output after the fixing edit; `lint` passed via reuse at `turn.end`) and bounded completion re-prompt on U2 (3 attempts, no fourth request; two denied re-prompts then allowed with `UNVERIFIED`/`loop-cap`; exit 0). Details: `docs/M3-manual-acceptance.md`; validation entry in `docs/agent/VALIDATION.md`. Discovery was verified with a temp HOME/XDG probe on OpenCode v2.6.6: both `plugin/` and `plugins/` roots are read; managed path is `<root>/plugins/agentkit.js`. No real `~/.config/opencode` or repository config was modified. Conservative note: committed recorder fixtures and the code capability confidence remain `v2.6.6`-only (`M3-01`/`M4-04`); the mock-provider assumption was required because the isolated default free model reported `Free usage limit reached`.
- **Decision:** Keep automated tests isolated to temp HOME/XDG and generated plugins; do not depend on a real `opencode` binary in tests. The maintainer manual run has been recorded in `docs/M3-manual-acceptance.md`. `file.edited` remains omitted per M3-01.

## M4-01 — Proposed spec erratum: §7.2 whitelist gains `cat-file blob <oid>`

- **Sources:** `PROJECT_SPEC.md` §7.2 (hardened Git helper whitelist); M4 D3.
- **Classification:** Proposed spec erratum (user applies to the spec).
- **Status:** **Closed** — spec erratum applied in Revision 1.5 (`docs: spec errata rev 1.5`); implementation and tests already use the hardened whitelist entry (E5 in `docs/SPEC_ERRATA.md`).
- **Decision:** Add `cat-file blob <oid>` to the helper whitelist solely for reading known blob content (shortcut diff/content inspection without invoking filters, textconv or batch tricks). The helper validates `cat-file` with exactly `blob` and a single object id argument that must be exactly 40 or 64 lowercase hex characters **before spawning**; leading `-`, whitespace/NUL, `--batch`/`--batch-check`/`--filters`/`--textconv`/`-p`/`-t`, extra arguments and non-blob (tree/commit/tag) oids are refused. All hardening remains (`-c core.fsmonitor=false -c core.hooksPath=/dev/null`, stripped `GIT_*`, timeout). Tests prove invalid oids never spawn, tree/commit/tag oids fail, and configured clean-filter/textconv sentinels never run.

## M4-02 — Additive schema fields required by D5/D6 (implementation note)

- **Sources:** M4 D5/D6; `PROJECT_SPEC.md` §11.2–§11.3, §12.6.
- **Classification:** Approved decision implementation note (additive, non-breaking).
- **Status:** **Closed** — documented in ADR-0006 and implemented in M4 (`src/schema/adapters.ts`, `src/schema/events.ts`, `src/schema/truth.ts`, `src/pipeline/planner.ts`).
- **Decision:** `Strength` gains `configured` (ordered below `blocking`, above `feedback`) so pre-tool enforcement reports `configured` until the live canary verifies the block signal for the installed OpenCode version; `EventSupport.verified?: boolean` is additive and drives the planner (and is covered by `capsHash`). `AgentEnv` may carry a `BlockStatus` for capabilities. `Decision` may carry additive optional `needsApproval` descriptors for §10.2; `BlockStatus` gains optional `commandRan?: boolean` and `reason?: string` for honest failed-canary states. No existing field was removed or narrowed.

## M4-03 — Live canary on installed OpenCode requires explicit consent

- **Sources:** M4 D6; `MASTER_IMPLEMENTATION_PROMPT.md` R6; `PROJECT_SPEC.md` §10.3, §11.5, §12.6.
- **Classification:** Environment dependency (non-blocking when explicit consent is absent).
- **Status:** **Observed / closed for M4** (2026-12-30). `doctor --live` prints the plan and exits 0 without `--yes`; automated tests use a fake `opencode` harness in isolated temp HOME/XDG/state/repo. A real consented `doctor --live --yes` run was performed against installed OpenCode v2.7.0 in a throwaway `/tmp` scratch repo with isolated HOME/XDG/state/config: `live canary: verified agent=opencode version=2.7.0 marker=absent denialText=yes exitCode=0`; BlockStatus recorded `{truth: verified, exitCode: 2, verifiedAgentVersion: 2.7.0, verifiedAt: 2026-12-30T16:26:55.264Z}`, and doctor reported `pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)`. Details: `docs/M4-manual-acceptance.md` §4. The scratch directory was removed and no real config/repo was touched.

## M4-04 — OpenCode v2.7.0 acceptance recorded; capability table remains v2.6.6-only

- **Sources:** `PROJECT_SPEC.md` Revision 1.5 §2/§11/§17 (v2.7.0 only if confirmed by acceptance), §11.2, §12.6; M4 real canary (M4-03); M3 manual acceptance (`docs/M3-manual-acceptance.md`).
- **Classification:** Observed limitation / honest confidence.
- **Status:** Open (documented; no test skip). The M4 live canary verified the pre-tool block signal on the installed OpenCode `v2.7.0` (marker absent + denial text; doctor `truth=verified; blocking=blocking`). In addition, real OpenCode `v2.7.0` manual acceptance (scripted local OpenAI-compatible mock provider) is now recorded for edit feedback (`tool.execute.after`) and bounded completion re-prompt (`experimental.idle`) in `docs/M3-manual-acceptance.md`; the recorder evidence/fixtures for those hooks remain v2.6.6-only, and the code capability table still marks them `observed` only for v2.6.6. Spec wording changes E6 are applied in Revision 1.5 (`docs: spec errata rev 1.5`).
- **Decision:** Keep `opencodeCapabilities` confidence `observed` only for v2.6.6 for edit/completion events unless/until fixtures and the capability matrix are refreshed for v2.7.0, while pre-tool truth is version-checked via BlockStatus (`verified` only for the exact verified version, `stale` after upgrade). The v2.7.0 manual edit/completion observation is recorded as acceptance evidence only; no M3/M4 test assertion claims v2.7.0 observed edit/completion capability from the code table.

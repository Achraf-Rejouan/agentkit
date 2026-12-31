# Spec errata (consolidated)

`PROJECT_SPEC.md` is frozen and is edited only with explicit maintainer
authorization. This file collects every erratum from `docs/UNRESOLVED.md` with
the exact section, the exact pre-application text in `PROJECT_SPEC.md`, and the
exact replacement text applied by the maintainer.

Revision 1.4 applied the M1-05, M1-06 and M1-08 changes (E1–E3). Revision 1.5
applied the M1-10, M4-01 and M4-04/M3-01 changes (E4–E6). Revision 1.6 applied
the M4-FIX-E7 and M4-FIX-E8 changes (E7–E8; `docs: spec errata rev 1.6`).
Entries are kept for a complete audit trail and marked **applied**.

## E1 — M1-05: §7.2 `core.hooksPath=/dev/null`

- **UNRESOLVED id:** `M1-05`
- **Section:** `§7.2 Hardened Git helper (single entry point)`
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.4; no further change needed.
- **Exact current text** (Revision 1.4, line 448):

```md
- Always `-c core.fsmonitor=false -c core.hooksPath=/dev/null`; env `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`. (`core.hooksPath=/dev/null` is required because `git update-index` runs `post-index-change` hooks unless `core.hooksPath` is redirected; the sentinel script proved those hooks can fire.)
```

- **Exact replacement text** (already present; identical to current):

```md
- Always `-c core.fsmonitor=false -c core.hooksPath=/dev/null`; env `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`. (`core.hooksPath=/dev/null` is required because `git update-index` runs `post-index-change` hooks unless `core.hooksPath` is redirected; the sentinel script proved those hooks can fire.)
```

## E2 — M1-06: §6.1 `store-failures.jsonl`

- **UNRESOLVED id:** `M1-06`
- **Section:** `§6.1 Layout`
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.4; no further change needed.
- **Exact current text** (Revision 1.4, lines 215-229):

````md
```
$XDG_STATE_HOME/agentkit/            (default ~/.local/state/agentkit; macOS: ~/Library/Application Support/agentkit)
  degraded.log                       best-effort plain text, written by the bootstrap only
  trust/_trust.jsonl                 user-level trust stream (+ lock)
  repos/<repoId>/
    salt                             32 random bytes, mode 0600
    streams/<session>.jsonl          chained event streams (segments: <session>~<n>.jsonl)
    ledger/_ledger.jsonl             per-repo chained ledger
    blobs/<aa>/<hash>                content-addressed blobs
    cache/verified-prefix/<stream>.json
    raw/                             opt-in raw payload capture (TTL, 0600)
    store-failures.jsonl             best-effort failure flags ({at, kind, name[, detail]}), 0600
```

`store-failures.jsonl` holds one JSON object per line (`{at, kind, name[, detail]}`, best-effort) so `doctor` can report store failures; its entries never contain hostnames, PIDs or filesystem paths (the same privacy invariant as `lock.stolen`, §6.4.3 step 8), and `name` is a bare stream basename. The invariant is pinned by `T-LOCK-2`.
````

- **Exact replacement text** (already present; identical to current):

````md
```
$XDG_STATE_HOME/agentkit/            (default ~/.local/state/agentkit; macOS: ~/Library/Application Support/agentkit)
  degraded.log                       best-effort plain text, written by the bootstrap only
  trust/_trust.jsonl                 user-level trust stream (+ lock)
  repos/<repoId>/
    salt                             32 random bytes, mode 0600
    streams/<session>.jsonl          chained event streams (segments: <session>~<n>.jsonl)
    ledger/_ledger.jsonl             per-repo chained ledger
    blobs/<aa>/<hash>                content-addressed blobs
    cache/verified-prefix/<stream>.json
    raw/                             opt-in raw payload capture (TTL, 0600)
    store-failures.jsonl             best-effort failure flags ({at, kind, name[, detail]}), 0600
```

`store-failures.jsonl` holds one JSON object per line (`{at, kind, name[, detail]}`, best-effort) so `doctor` can report store failures; its entries never contain hostnames, PIDs or filesystem paths (the same privacy invariant as `lock.stolen`, §6.4.3 step 8), and `name` is a bare stream basename. The invariant is pinned by `T-LOCK-2`.
````

## E3 — M1-08: §7.4 `coverage.moved`

- **UNRESOLVED id:** `M1-08`
- **Section:** `§7.4 Metadata`
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.4; no further change needed.
- **Exact current text** (Revision 1.4, lines 471-473 and 482):

```md
  coverage: { submodules: 'none'|'gitlink-only'; nestedRepos: string[];
              partialPaths: string[] /* ≤ 20 */; sparse: boolean;
              moved?: string[] /* omitted when empty */ };
```

```md
- Submodules: record gitlink oids only (`gitlink-only`), plus `moved?: string[]` (omitted when empty): the sorted tracked gitlink paths (mode `160000`) whose hardened `git -C <path> rev-parse HEAD` differs from the index gitlink oid **or cannot be resolved** (missing/corrupt submodule gitdir, `rev-parse` failure). Recursion is out of scope. Nested untracked repos stay in `nestedRepos` only (no index entry ⇒ no comparison); "Nested repos are treated the same" means gitlink-oid-only, no recursion. Moving the submodule HEAD does **not** change `identity.oid` (the gitlink pointer oid from the index, §7.1/§7.3 step 5); `moved` is a coverage label only. Default policy: warn; strict profile: fail — that warn/fail policy belongs to §12 profiles.
```

- **Exact replacement text** (already present; identical to current):

```md
  coverage: { submodules: 'none'|'gitlink-only'; nestedRepos: string[];
              partialPaths: string[] /* ≤ 20 */; sparse: boolean;
              moved?: string[] /* omitted when empty */ };
```

```md
- Submodules: record gitlink oids only (`gitlink-only`), plus `moved?: string[]` (omitted when empty): the sorted tracked gitlink paths (mode `160000`) whose hardened `git -C <path> rev-parse HEAD` differs from the index gitlink oid **or cannot be resolved** (missing/corrupt submodule gitdir, `rev-parse` failure). Recursion is out of scope. Nested untracked repos stay in `nestedRepos` only (no index entry ⇒ no comparison); "Nested repos are treated the same" means gitlink-oid-only, no recursion. Moving the submodule HEAD does **not** change `identity.oid` (the gitlink pointer oid from the index, §7.1/§7.3 step 5); `moved` is a coverage label only. Default policy: warn; strict profile: fail — that warn/fail policy belongs to §12 profiles.
```

## E4 — M1-10: §7.4 `stagedMatchesWorktree` path-list carrier

- **UNRESOLVED id:** `M1-10`
- **Section:** `§7.4 Metadata`
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.5 (`docs: spec errata rev 1.5`) and implemented in `m4-fixes` T4 (`docs/adr/0007-m4-fixes.md`).
- **Exact current text** (Revision 1.4, line 476):

```md
  stagedMatchesWorktree?: true | 'differs';
```

- **Exact replacement text**:

```md
  stagedMatchesWorktree?: true | { differs: string[] /* ≤ 20 */ };
```

The existing prose at line 485 ("otherwise `'differs'` (unstaged edits **or** filter/eol normalization) with the path list") needs no change once this type is applied.

## E5 — M4-01: §7.2 hardened Git helper `cat-file blob <oid>`

- **UNRESOLVED id:** `M4-01`
- **Section:** `§7.2 Hardened Git helper (single entry point)`
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.5 (`docs: spec errata rev 1.5`); implementation and tests already matched (`m4-guard`).
- **Exact current text** (Revision 1.5, line 447):

```md
- Allowed subcommands (whitelist enforced in code): `rev-parse`, `ls-files`, `update-index --index-info`, `write-tree --missing-ok`, `diff-tree --name-only`, `config --get`.
```

- **Exact replacement text**:

```md
- Allowed subcommands (whitelist enforced in code): `rev-parse`, `ls-files`, `update-index --index-info`, `write-tree --missing-ok`, `diff-tree --name-only`, `config --get`, `cat-file blob <oid>` (only the `blob` object type with a single object id: exactly 40 or 64 lowercase hex characters, validated before spawning; `--batch`, `--batch-check`, `--filters`, `--textconv`, `-p`, `-t` and non-blob/tree/commit/tag objects are refused; all other §7.2 hardening applies).
```

## E6 — M4-04 / M3-01: OpenCode-first amendment (§11.6 and §17 M3/M4 notes)

- **UNRESOLVED id:** `M4-04` (with `M3-01`; clarifies Revision 1.5 after the M4 real canary)
- **Sections:** `§11.6 V1 agent notes`; `§17 Milestones` M3 and M4 blocks; related `§2 Scope of V1` row.
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.5 (`docs: spec errata rev 1.5`). M4 verified the pre-tool block signal on installed OpenCode v2.7.0; M3 manual acceptance on v2.7.0 is recorded in `docs/M3-manual-acceptance.md`, while committed fixtures/code capability confidence remain conservatively v2.6.6-only (`M3-01` / `M4-04`).

### E6.1 §11.6 V1 agent notes

- **Exact current text** (Revision 1.5, line 813):

```md
- **OpenCode (first adapter, Milestone 3):** uses the V2 plugin API observed on v2.6.6 (v2.7.0 only if confirmed by M3 acceptance). The M3 install scope subscribes to post-tool edit feedback, idle completion and session-start observe only; pre-tool enforcement arrives in M4. Completion "blocking" is a bounded re-prompt (completion-strength feedback); the Git pre-commit gate is the hard backstop. Capabilities must carry `confidence` honestly.
```

- **Exact replacement text**:

```md
- **OpenCode (first adapter, Milestone 3; full hook path in M4):** uses the V2 plugin API observed on v2.6.6 and v2.7.0 (M3 edit/completion observations are v2.6.6-only; the M4 live canary verified pre-tool blocking on v2.7.0). The M3 install scope subscribes to post-tool edit feedback, idle completion and session-start observe; the M4 install scope adds pre-tool enforcement (`tool.execute.before`, deny throws a short `Error`, launch failure fails closed for the gate class). Completion strength is `feedback` (bounded re-prompt, not a hard block); the Git pre-commit gate is the hard backstop. Capabilities must carry `confidence` honestly.
```

### E6.2 §17 M3 milestone note

- **Exact current text** (Revision 1.5, lines 1082-1083):

```md
**M3 Hook path and first adapter (OpenCode).** Recorded fixtures (V2 plugin API observed on v2.6.6; v2.7.0 only if confirmed by acceptance), adapter, bootstrap and static fallback, pipeline, planner, `riskHint`, failure policy, report, `init`/`doctor` for the adapter, post-tool edit feedback, idle completion feedback-retry with loop control and session-start observe. M3 install scope is post-tool, idle and session-start only; pre-tool enforcement arrives in M4.
*Accept:* U1, U2 and U3 pass via the fake hook harness; bootstrap tests pass; a manual run with the real OpenCode agent demonstrates edit feedback and a bounded completion re-prompt (the Git pre-commit gate remains the hard backstop).
```

- **Exact replacement text**:

```md
**M3 Hook path and first adapter (OpenCode).** Recorded fixtures (V2 plugin API observed on v2.6.6/v2.7.0; M3 edit/completion fixtures observed on v2.6.6), adapter, bootstrap and static fallback, pipeline, planner, `riskHint`, failure policy, report, `init`/`doctor` for the adapter, post-tool edit feedback, idle completion feedback-retry with loop control (`completion` strength `feedback`) and session-start observe. M3 install scope is post-tool, idle and session-start only; M4 install scope adds pre-tool enforcement. The Git pre-commit gate is the hard backstop.
*Accept:* U1, U2 and U3 pass via the fake hook harness; bootstrap tests pass; a manual run with the real OpenCode agent demonstrates edit feedback and a bounded completion re-prompt (the Git pre-commit gate remains the hard backstop).
```

### E6.3 §17 M4 milestone note

- **Exact current text** (Revision 1.5, lines 1085-1086):

```md
**M4 Guard v1.** Rules, protected paths, dangerous commands, tamper detection, shortcut detection, trust-on-first-use with TTY approval, degraded provenance labels, `doctor` truth states.
*Accept:* **U4, U5 and U6** pass. Tests cover protected paths, dangerous commands, sensitive reads, trust approval (TTY-only; a changed digest becomes `untrusted`; a tampered trust store is detected), tamper detection of agent and hook configuration, shortcut detection, and degraded provenance labels and `doctor` truth states; rule corpora and the failure-table tests pass; the live canary verifies at least the configured block signal for the first agent.
```

- **Exact replacement text**:

```md
**M4 Guard v1.** Rules, protected paths, dangerous commands, tamper detection, shortcut detection, trust-on-first-use with TTY approval, pre-tool enforcement installed in the OpenCode plugin (`tool.execute.before`), degraded provenance labels, `doctor` truth states.
*Accept:* **U4, U5 and U6** pass. Tests cover protected paths, dangerous commands, sensitive reads, trust approval (TTY-only; a changed digest becomes `untrusted`; a tampered trust store is detected), tamper detection of agent and hook configuration, shortcut detection, and degraded provenance labels and `doctor` truth states; rule corpora and the failure-table tests pass; the live canary verifies at least the configured block signal for the first agent (observed on OpenCode v2.7.0; pre-tool strength is `configured` until verified, then `blocking`, and becomes `stale` on agent version change).
```

### E6.4 Related §2 Scope row

- **Exact current text** (Revision 1.5, line 42):

```md
| Agents | OpenCode (Milestone 3, V2 plugin API observed on v2.6.6; v2.7.0 only if confirmed); Claude Code moved to a later adapter; one second agent chosen by experiment (Milestone 5); Git `pre-commit` hook. |
```

- **Exact replacement text**:

```md
| Agents | OpenCode (Milestone 3; V2 plugin API observed on v2.6.6/v2.7.0, M4 pre-tool canary verified on v2.7.0); Claude Code moved to a later adapter; one second agent chosen by experiment (Milestone 5); Git `pre-commit` hook. |
```

## E7 — macOS liveness prose vs ESRCH-dead (§6.4.2, §18.1 limitation 12, Appendix A)

- **UNRESOLVED id:** `M4-FIX-E7` (audit T6)
- **Sections:** `§6.4.2 Liveness classification` paragraph after table; `§18.1 Known limitations` limitation 12 final bullet; `Appendix A — Frozen decisions` lock bullet.
- **Classification:** Spec prose inconsistency (the §6.4.2 table, §6.4.6 (A1) and the implementation already treat `ESRCH` as `dead` on every platform).
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.6 (`docs: spec errata rev 1.6`); implementation and tests already followed E7 (`src/store/process.ts`; `test/store/liveness.test.ts` E7/T6 test, which runs on Linux via injected readers).
- **Resolution:** `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included (`P`: takeover; `M`: fail `lock-mutex-blocked`, never taken over). The macOS `ps` identity check (E5 experiment) only confirms liveness (`live`) or reports `ambiguous` when the PID was reused or the identity differs/unreadable; it never yields `pid-reused`. A macOS owner with a reused PID or unreadable identity is `ambiguous`, is never taken over automatically, and needs `log unlock`.

### E7.1 §6.4.2 paragraph after the liveness table

- **Exact current text** (Revision 1.5, line 300):

```md
Identity is read from `/proc` on Linux; on macOS with `ps`, spawned only on the contended path. Unsupported platforms yield `ambiguous`. The macOS strategy is an **experiment** (E5): it may only *confirm* liveness, never declare an owner dead. A crashed macOS owner therefore needs `log unlock`. Acquisition timeout in hook context: 250 ms with jitter (CLI commands: 5 s); while waiting, a contender re-inspects about every 10–50 ms.
```

- **Exact replacement text**:

```md
Identity is read from `/proc` on Linux; on macOS with `ps`, spawned only on the contended path. Unsupported platforms yield `ambiguous`. `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included. The macOS identity check is an **experiment** (E5): it may only *confirm* liveness (matching within 5 s → `live`; differing or unreadable → `ambiguous`) and never yields `pid-reused`. A macOS owner whose PID was reused or whose identity cannot be read is therefore `ambiguous` and needs `log unlock`; it is never taken over automatically. Acquisition timeout in hook context: 250 ms with jitter (CLI commands: 5 s); while waiting, a contender re-inspects about every 10–50 ms.
```

### E7.2 §18.1 limitation 12 final bullet

- **Exact current text** (Revision 1.5, line 1127):

```md
    - Zombie owners count as live. On macOS an owner that crashed (PID reused or not) is never taken over automatically: it needs `log unlock`. Linux owners with an unreadable `/proc` identity are likewise `ambiguous`.
```

- **Exact replacement text**:

```md
    - Zombie owners count as live. `kill(pid, 0)` returning `ESRCH` means the owner is `dead` on every platform, macOS included (`P`: takeover; `M`: `lock-mutex-blocked`, never taken over). On macOS, a reused PID or an unreadable/unparseable `ps` identity is `ambiguous` and is never taken over automatically: it needs `log unlock`. Linux owners with an unreadable `/proc` identity are likewise `ambiguous`.
```

### E7.3 Appendix A lock bullet

- **Exact current text** (Revision 1.5, line 1156):

```md
- Chained JSONL streams (per session, segments on quarantine), strict canonical JSON, spill rule, hand-written lock with atomic rename creation, liveness-based (never age-based) a mutex serializing every creation and takeover of the lock path, takeover only for `dead`/`pid-reused` owners with exact-instance revalidation, post-move verification, ownership verification after acquisition and around append and release, acquisition failure when ownership is live, foreign or ambiguous or cannot be established, a filesystem probe that aborts all acquisitions when the semantics are missing, no `pid-reused` on macOS in V1, and a mutual-exclusion guarantee stated as conditional on §6.4.6, no two locks at once, tail truncation under lock, quarantine for complete-invalid lines, explicit idempotent repair, no HMAC on the log.
```

- **Exact replacement text**:

```md
- Chained JSONL streams (per session, segments on quarantine), strict canonical JSON, spill rule, hand-written lock with atomic rename creation, liveness-based (never age-based) a mutex serializing every creation and takeover of the lock path, takeover only for `dead`/`pid-reused` owners with exact-instance revalidation, post-move verification, ownership verification after acquisition and around append and release, acquisition failure when ownership is live, foreign or ambiguous or cannot be established, a filesystem probe that aborts all acquisitions when the semantics are missing, `ESRCH` means `dead` on every platform and no `pid-reused` on macOS in V1, and a mutual-exclusion guarantee stated as conditional on §6.4.6, no two locks at once, tail truncation under lock, quarantine for complete-invalid lines, explicit idempotent repair, no HMAC on the log.
```

## E8 — §12.3 commit.pre failure direction (unverified blocks; verify crash denies)

- **UNRESOLVED id:** `M4-FIX-E8` (audit T6)
- **Section:** `§12.3 Failure policy (module owner and deterministic outcome)`
- **Classification:** Failure-policy clarification note.
- **Status:** **Applied** in `PROJECT_SPEC.md` Revision 1.6 (`docs: spec errata rev 1.6`); implementation and tests already followed E8 (`src/pipeline/pipeline.ts`; `test/pipeline/pipeline.test.ts` E8/T6 test).
- **Resolution:** At `commit.pre`, an `unverified` verify result blocks the commit (the verify CLI exits 20 for `unverified`, e.g. `agentkit verify --tier commit`; the Git pre-commit hook denies). A verify-module crash, timeout or invalid output contributes `unverified` and denies the commit (`verify-unavailable`).

### E8.1 Failure table row

- **Exact current text** (Revision 1.5, line 846):

```md
| Verify module crash | pipeline wrapper | pipeline | contributes `unverified` |
```

- **Exact replacement text**:

```md
| Verify module crash | pipeline wrapper | pipeline | contributes `unverified`; at `commit.pre` it denies the commit (`verify-unavailable`) |
```

### E8.2 Note after the §12.3 failure table

- **Exact current text** (Revision 1.5): *(no such note; the table has no paragraph after it before §12.4)*

- **Exact replacement text**:

```md
At `commit.pre`, an `unverified` verify result blocks the commit (the verify CLI exits 20 for `unverified`, e.g. `agentkit verify --tier commit`; the Git pre-commit hook denies). A verify-module crash, timeout or invalid output contributes `unverified` and denies the commit (`verify-unavailable`).
```

## Implementation notes (not spec errata)

`M4-02` (closed) documents additive schema fields already implemented without
changing existing spec fields (`Strength.configured`, `EventSupport.verified`,
`AgentEnv.blockStatus`, `Decision.needsApproval`, `BlockStatus.commandRan` /
`reason`). It is recorded in `docs/UNRESOLVED.md` and `docs/adr/0006-m4-guard.md`.

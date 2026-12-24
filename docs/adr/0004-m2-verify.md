# ADR-0004: M2 verification engine (standalone)

- **Status:** Accepted
- **Date:** 2026-12-23
- **Milestone:** M2 (PROJECT_SPEC §8, §9, §10.2, §13.5, §14, §15.2 "Context and
  privacy" + "Validity and gate" + trust parts of "Trust and guard", §17 M2;
  MASTER §4 M2)
- **Deciders:** maintainer (pre-approved D1–D9), agent (implementation notes)

## Context

M1 shipped the store (streams, locks, verifyStream, snapshots, blobs, salt,
CLI `log *`). M2 builds the standalone verification engine on top: config
loading, execution context/execKey, runner, evidence, reuse/gate, loop
control, trust decisions for the resolved check set, and the `init` / `verify`
/ `evidence` / `trust` CLI with Git pre-commit integration. Spec is frozen
(Revision 1.4); deviations go to `docs/UNRESOLVED.md`.

## Dependency justification (one line, §16)

- **`yaml` 2.9.1 (exact)** — parses the committed `.agentkit/config.yml`
  (§9.1); published 2026-09-11, satisfies the 24h release-age policy. This is
  the only new runtime dependency in M2.

## Decisions

### D1 — Engine defaults are applied by `verify`, not by the schema

The Zod schema (M0) stays exactly as frozen; defaults are layered when the
pipeline builds effective check definitions: `cwd: "."`, `on: [stop, commit]`,
`mutates: false`, `volatile: false`, `timeoutMs: 120000`, `maxBlocks: 2`,
volatile TTL 10 minutes (§8.3, §9.1). Rationale: no schema change needed for
M2; defaults are runner semantics, not wire format.

### D2 — Pure redactor lives in `src/schema`, tested against a synthetic-secret corpus

`redact(text)` is a pure function in `src/schema` (no I/O): authorization
headers, `--password`, `token=`, URLs with credentials, env assignments,
private-key headers, well-known token formats (§13.5). Regression tests run a
synthetic-secret corpus. Used by runner excerpts, reports and diagnostics.

### D3 — Runner process and output model

- Spawn **without a shell** (argv array), child in its own process group;
  hard timeout kills the whole group (SIGTERM, then SIGKILL).
- Environment **allowlist**: `PATH`, `HOME`, `LANG`, `TZ`, `CI`, plus the
  check's declared `pass`, `affects`, `requires` (§9.2). All `GIT_*` removed.
- Output cap default 1 MB → stored as blob; report excerpt ≤ 40 lines,
  redacted, ANSI-stripped (§9.5).
- `mutates: true` fixers never satisfy a requirement (§8.2); evidence is
  audit-only and a read-only verifier run afterwards produces evidence.
- In-flight lock per `(check, execKey)`; concurrency ≤ half the cores.
- Statuses exactly per §9.2: `passed|failed|skipped|error` with the fixed
  reason unions; `error` is never collapsed into `skipped` or `passed`.

### D4 — Test selection method `full` only in M2

Evidence records `selection.method`; M2 always uses `full` (no schema
change). Coverage-rank logic (`related < module < full`, §8.3) is fully
implemented and tested; per-file/module selection methods are deferred to M3
(native related-tests command, convention maps). → UNRESOLVED M2-01.

### D5 — Toolchain probing

Declared tools only: probe `<tool> --version`, take the first line, cap
80 chars, redact (§8.1 `declaredToolchain`). `probed` is debug-only and NOT
keyed. Defaults (node+pnpm for Node, java+mvn for JVM) are only *suggested*
by `init`; nothing is discovered and executed at runtime (§9.1). An
undeclared tool is invisible to `toolchain` (documented limitation §18.1).

### D6 — Pre-commit hook wiring

The M2 hook is a marker-comment-wrapped line calling
`agentkit verify --tier commit` directly (M3's bootstrap replaces it later).
Install: idempotent (marker detection), refuses unsafe chaining (existing
hook without marker → refuse, never clobber), hooks dir from
`git rev-parse --git-path hooks`, diff preview before write. The pre-commit
snapshot inherits `GIT_INDEX_FILE` and reports both identity kinds
(`stagedMatchesWorktree`, §7.4) — M1's indexFile threading already covers
this. Exit codes: 0 satisfied / 10 unsatisfied / 20 unverified (§14).

### D7 — Trust: user-level `_trust` stream, check-set digest

`decideTrust` for `{kind:'check-set'}` only (M2 scope per §17). Records are
appended to the user-level `_trust` stream through the M1 writer (chain
integrity ⇒ tamper detection). Check-set digest = digest over the sorted
`definition` digests of the resolved check set, including resolved script
bodies for `npm|pnpm|yarn run <script>` (§9.1). TOFU per (subject, digest);
any change → `untrusted: changed`; approval requires a real TTY
(`trust approve`); non-interactive `verify` never prompts and runs only
built-ins when untrusted (§10.2). `agent-config`/`skill` subjects are M4+.

### D8 — Evidence and gate records live in the session stream

Evidence records and `GateResult`s are appended to the repo's session stream
via the M1 writer. The gate reads only verifyStream-accepted evidence:
candidate streams are the ≤5 newest, each verified with `verifyStream`, and
only records at `seq ≤ trustedThroughSeq` are eligible (§6.8 integrity layer
first, §8.3). Evidence applies to `treeBefore`; verifiers require
`treeBefore == treeAfter` and both snapshots `stable`.

### D9 — `init` detection and pure plan

`init` detects Node (`package.json` scripts: lint/typecheck/test) and JVM
(`pom.xml`, `gradlew`, `build.gradle`) and suggests check definitions; the
diff preview is a **pure plan** (no writes until apply), then apply writes
`.agentkit/config.yml`, installs the pre-commit hook (D6) and initializes the
store. Only checks listed in config run (§9.1).

### D10 — Loop control is derived from stored `gate.result` records

`deriveLoopState` counts prior `gate.result` records **in the session
stream** with verdict `unsatisfied`, the same subject tree oid and the same
sorted unsatisfied checkId set; `maxBlocks` default 2 (§9.4). No mutable
counters exist. `event.continuation === false` on the session ⇒ never block
(label `UNRESOLVED`); reaching `maxBlocks` ⇒ allow with label `UNVERIFIED`.

### D11 — Flakiness re-run mechanics

A `failed` evidence with `attempt === 1` triggers exactly one re-run
(attempt 2) **after** the in-flight claim is released. If status or exitCode
differs, both attempts are stored with `flaky: true` (the flag is written
into the record — append happens after the flaky pass). Identical results
are stored as two attempts, not flaky.

### D12 — Digests

`requirementsDigest = hash(normalized requirements)`; `policyDigest =
hash({ profile, ruleset: BUILTIN_RULESET_VERSION (=1), requirements })`
(§8.3: requirements, profile, built-in ruleset version). M1 has no
`EffectivePolicy` type yet (guard/policy expansion is M3); the effective
inputs available to the M2 gate are the config's requirements + profile.

### D13 — Layer ownership of each failure

`unstable-snapshot` and `no-verdict` come from the evidence (§8.3 quality);
`unmerged-paths` comes from the subject snapshot (`meta.flags.conflicted`);
`partial-tree` and `sparse-checkout` come from the subject coverage
(`allowPartialTree` overrides only `partial-tree`; sparse always fails);
`volatile-expired` is policy, evaluated last. Within acceptability, quality
is evaluated before policy (first failure wins the single field).

### D14 — Integrity mapping (verification → §8.3 reason)

`fork` ⇒ `log-forked`; `bad-hash`/`bad-schema`/`checkpoint-mismatch` ⇒
`log-corrupt`; `broken-link`/`seq-gap`/`checkpoint-truncated` ⇒
`log-truncated`; verification state `corrupt`/`truncated` without an anomaly
⇒ same as corrupt/truncated; a record failing schema validation ⇒
`record-invalid` (its `checkId` is salvaged for attribution).

### D15 — Flaky evidence never blocks

Flaky candidates are excluded from selection: the gate sees no reusable
result ⇒ policy `missing` ⇒ `unverified` (never `unsatisfied`), which is
"do not block" (§9.4).

### D16 — Missing candidate shape

No candidate ⇒ `integrity { ok, anchor: 'chain-only' }`, compatibility ok,
acceptability policy `missing` — first failure is policy `missing`.

### D17 — Fixers never satisfy at the gate

A requirement whose current check has `mutates: true` treats every candidate
as missing (§8.2 audit-only); `verifyGate` still runs fixers for audit
evidence.

### D18 — Expired volatile evidence is re-run

`isReusable` rejects volatile evidence older than the TTL (default 10 min),
so `verifyGate` re-runs expired volatile checks instead of reusing them.

### D19 — Fresh evidence trust and ordering

Evidence appended by the current `verifyGate` call is trusted (written
through the verified writer; anchor `chain-only`) and prepended to the
candidate list so a stable newest-first sort prefers it on equal timestamps.

### D20 — CLI surface and session naming (Phase D)

M2 CLI adds `init [--apply]`, `verify --tier`, `evidence list|show`,
`trust list|approve|revoke`, `uninstall` (§14). `verify` uses a fixed
session stream `verify` per repo (one stream keeps loop/gate history
coherent and within the ≤5-newest-stream candidate window). Exit codes stay
0/10/20/125.

### D21 — Trust gating inside `verify`

`verify` computes the check-set digest and calls `decideTrust` before
running: untrusted ⇒ it builds the gate from the same requirements with an
empty check set, so every requirement is `missing` → `unverified` → exit 20
and **zero** repo-defined commands run (§10.2). The report prints
`trust: untrusted (<reason>)`. Approving requires a real TTY (prompt via
`askConfirmation`, `via: 'tty-prompt'`); `revoke` appends without a TTY
(`via: 'cli-flag'`) because revocation only reduces trust (fail-closed).

### D22 — Report source semantics

`VerifyReportItem.source` is `reused` (stored evidence accepted), `ran`
(fresh evidence appended by this call — tier-filtered checks never appear
here), or `not-run` (nothing eligible: tier filter or trust gate). Status
comes from the selected candidate; `reason` is `category:reason` from the
gate item.

### D23 — Hooks directory query

`init`/`uninstall` resolve the hooks dir with a raw
`git rev-parse --git-path hooks` (spec §14/D6 wording). The M1 hardened
store helper always passes `-c core.hooksPath=/dev/null` (agentkit git calls
must never run hooks) which makes `--git-path` report `/dev/null`;
`rev-parse` itself executes nothing, so the raw query is safe and honors a
user-configured `core.hooksPath`.

### D24 — `init` plan/apply split

`planInit` is pure (no writes): suggestions from manifests
(`package.json` scripts lint/typecheck/test/build with lockfile-derived
package manager; `pom.xml`/`gradle` → mvn/gradle test), config content (only
when absent — an existing config is never overwritten), the hook plan and
store-init flag, all rendered as a preview. `applyInit` performs exactly the
previewed steps; `--apply` is required to write.

### D25 — U7 sample repositories run offline

The Node/TS fixture checks with `node --test` (built-in runner) and the JVM
fixture with `java src/Main.java` (JDK single-file launch) — no package
downloads, no network (§15 determinism). Both demonstrate: run → reuse
(zero new `check.result` records) → pre-commit hook gates a real commit →
post-commit verify reuses the hook's evidence.

## Privacy invariants (§13.5, pinned by tests)

Never stored: absolute paths, usernames, hostnames, env values (only HMAC
digests of declared `affects`), raw argv beyond the committed template, file
contents, raw stdout/stderr (only sizes/hashes + redacted capped excerpt in
TTL'd blobs), secrets in any form. `ExecParts.cwd` is repo-relative POSIX.
Fingerprints are store-local HMAC with the repo salt; the salt never appears
in logs, reports or diagnostics.

## Consequences

- M2 acceptance: U7 on two sample repos, U3 report content via
  `verify`/`evidence show`, all §15.2 "Context and privacy" + "Validity and
  gate" + trust tests, config-edit invalidation, canary grep (§17).
- Guard rules, U4–U6, hook bootstrap and adapters remain out of scope (M3/M4).
- Open items: `docs/UNRESOLVED.md` (M2-01 selection method deferral; others
  added as discovered).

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

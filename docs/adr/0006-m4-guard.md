# ADR-0006: M4 Guard v1

- **Status:** Accepted (pre-approved decisions D1–D7; implementation notes
  appended as phases complete)
- **Date:** 2026-12-29
- **Milestone:** M4 (PROJECT_SPEC §10, §12.1–§12.7, §13, §15.2 "Trust and
  guard" + labels/failure tests, §17 M4; MASTER §4 M4)
- **Deciders:** maintainer (pre-approved D1–D7), agent (implementation notes)

## Context

M3 delivered the hook path, first adapter (OpenCode), verification wiring and
truthful `configured-only` block status without Guard. M4 adds Guard v1:
bounded rule engine, protected-path/dangerous-command/sensitive-read rules,
agent-config tamper detection, shortcut detection from diffs, TTY-only trust
approval, OpenCode pre-tool enforcement, the consented live canary and
`policy test`. `PROJECT_SPEC.md` remains frozen at Revision 1.5; proposed
errata go to `docs/UNRESOLVED.md`.

## Decisions (pre-approved D1–D7)

### D1 — Bounded matchers and shell parser

Matchers are exact tokens, globs and a small shell-word parser (quotes,
escapes, `$(...)`, backticks, heredocs, `bash -c`/`sh -c` recursion with a
depth cap, environment prefixes, pipes, `&&`/`;`). No user-supplied regular
expressions. Unparseable or >64 KB command text is high risk and denied.
Built-in patterns are linear-time, anchored, and fuzz/time-bound tested.

### D2 — Built-in V1 rules and profiles

Per §10.1: protected agent/hook configs, `.git/config`, `.git/hooks/`,
agentkit state dir and committed `.agentkit/` policy files (`docs/agent/` is
NOT protected); dangerous commands with recursive deletes outside scratch
denied, force-push denied, hard reset `ask`, pipe-to-shell downloads denied,
privilege escalation denied, `--no-verify` / `git commit -n` denied, bulk
permission changes denied; sensitive reads `ask` by default and denied in
strict (degraded asks are always recorded); tamper and shortcut detection;
default/strict profiles.

### D3 — Hardened Git helper `cat-file blob <oid>` and shortcut rules

Add `cat-file blob <oid>` to the hardened Git helper whitelist (no
`--filters`, `--textconv`, or batch tricks), with tests proving filters and
textconv never run and non-blob objects are refused. Record the §7.2 erratum
in `docs/UNRESOLVED.md`.

Shortcut patterns: `.skip(`, `xit(`, `@Disabled`, `@Ignore`,
`pytest.mark.skip`, `|| true`, `--passWithNoTests`, `eslint-disable`,
`@ts-ignore`, `@ts-nocheck`; plus deleted or emptied test files, net-removed
assertions in test files and weakened check configuration. Warnings by
default; file contents are never stored.

### D4 — Agent-config tamper detection

Trust subject kind `agent-config`; digest of the managed OpenCode plugin per
scope and committed project plugin/config files. Checked at `session.start`,
`turn.end` and `doctor`; a changed digest is `untrusted: changed`.

### D5 — OpenCode pre-tool hook

The generated OpenCode plugin also subscribes `tool.execute.before` and
throws `Error(short reason)` on a deny decision. Launch failure fails closed
for the gate class. Capabilities/planner report pre-tool strength `blocking`
only when `BlockStatus` is `verified` for the installed OpenCode version,
otherwise `configured`. Reinstall is idempotent and the diff preview shows the
new subscription.

### D6 — `doctor --live [--yes]` canary

`agentkit doctor --live --yes` runs `opencode run` in a fresh `/tmp` scratch
repo with a project-scope plugin and temp state dir; the prompt attempts a
built-in-denied command creating a marker. Success = marker absent AND denial
text in output. Record `BlockStatus {truth: verified, agent version, date}`;
stale on version change. Without `--yes` print the plan and exit 0. If the
command ran, record `configured-only`, report prominently, and stop.

### D7 — Doctor provenance and `policy test`

`doctor` shows the four provenance labels and a configured-vs-verified table
per agent/event class. `policy test` evaluates recorded normalized events
against the current rules.

## Dependency justification (one line, §16)

None. M4 adds no dependencies; only the M3-approved exact devDependency
`esbuild@0.28.2` remains.

## Proposed spec erratum

- §7.2 whitelist gains `cat-file blob <oid>` for reading approved/known blob
  content without filters or textconv (recorded in `docs/UNRESOLVED.md`).

## Implementation notes

### Phase A — D1/D2 rules and `policy test`

- `src/modules/guard/shell.ts`: small shell-word parser (quotes, escapes,
  substitutions, heredocs, `bash -c`/`sh -c` recursion cap, env prefixes,
  pipes/separators); fail-closed on unparseable input or >64 KB command text.
- `src/modules/guard/patterns.ts` + `rules.ts`: exact-token/glob built-ins
  (linear-time, no user regex) for protected paths, dangerous commands and
  sensitive reads; default/strict profiles; `needsApproval` descriptors;
  degraded ask→deny recorded with `ask-unsupported`; no absolute paths or
  file contents in findings.
- `src/modules/guard/module.ts`: production Guard module at `tool.pre`/
  `tool.post`, tamper at `session.start`/`turn.end`, shortcuts at
  `turn.end`/`commit.pre`. It imports only schema/store/guard (dependency
  rule enforced by depcruise).
- `src/modules/guard/policy-test.ts` + CLI `policy test [file]`: evaluates
  recorded normalized events or JSONL input against current rules/profile.
- `src/pipeline/pipeline.ts` + planner: `guardContext` stays in memory,
  `needsApproval` survives merge, `configured` strength added.

### Phase B — D3/D4 trust, tamper, shortcuts, hardened Git helper

- `src/modules/guard/trust.ts`: TOFU per subject/digest; changed digest is
  `untrusted: changed` with previous digest; revoked is `untrusted: revoked`;
  `_trust` is verified with `verifyStreamDetailed` before records are read;
  hooks never prompt.
- `src/modules/guard/tamper.ts`: `agent-config` subjects for managed plugin
  per scope, tracked project OpenCode config files and `.git/hooks/*`
  (non-sample); labels are relative (`plugin:user`, `plugin:project`,
  `git-hook:<name>`, tracked path) and digests are SHA-256 only. First-seen
  TOFU is skipped in tamper findings; changed/revoked produce findings and
  `needsApproval`.
- `src/modules/guard/shortcuts.ts`: diff-based detection with the D3 corpus;
  deleted/emptied tests, net-removed assertions and weakened check config;
  warn default; no file contents persisted. `xit(` requires a call boundary so
  `process.exit(1)` is not flagged.
- `src/store/git.ts`: only `cat-file blob <hex-oid>` added; `--filters`,
  `--textconv`, batch tricks and non-blob types refused; existing hardening
  unchanged (`GIT_*` stripped, `core.hooksPath=/dev/null`, timeout). Erratum
  recorded as M4-01 in `docs/UNRESOLVED.md`.
- CLI: `trust agent-config list|approve|revoke`; `approve` requires stdin and
  stdout TTY (non-TTY exit 10, no prompt); `revoke` allowed non-TTY; list and
  records show labels/digests only.

### Phase C — D5/D6/D7 pre-tool plugin, live canary, doctor truth

- Generated OpenCode plugin subscribes `tool.execute.before`; launches the
  hook with `eventClass=gate`/tool marker; a deny throws
  `Error(short reason)` (≤220 chars). Launch failure, timeout and malformed
  output fail closed for gate; existing fail-open behavior for completion/
  observe is unchanged. Reinstall diff preview shows the subscription.
- `opencodeCapabilities` sets `EventSupport.verified` only when a persisted
  `BlockStatus` is `verified`, has no `commandRan` and matches the installed
  agent version; planner marks `tool.pre` `configured` otherwise and
  `blocking` only when verified. `capsHash` includes `verified`, so canary
  verification/version changes invalidate plans.
- `src/modules/doctor-canary.ts`: `doctor --live` prints the consent plan and
  exits 0; `--yes` creates a `/tmp` scratch repo with project-scope plugin and
  isolated HOME/XDG/state/config, runs `opencode run` with the marker prompt,
  requires marker absent AND denial text for `verified`. Marker present
  records `configured-only` + `commandRan=true` + reason `command-ran`,
  reports prominently (`FAILED command-ran=yes`) and the CLI exits 10.
  Timeout, spawn failure, no denial text and agent-not-found record honest
  `configured-only` reasons.
- `src/schema/truth.ts`: `BlockStatus` additive optional `commandRan`/`reason`;
  `doctor` shows the four provenance labels, configured-vs-verified table per
  agent/event class, persisted verified/stale state, agent-config drift lines
  and flags, and `--print-anchor` from ledger head. `src/hook/main.ts` passes
  persisted block status to capabilities and wires the real Guard module.
- Additive schema fields (M4-02 in `docs/UNRESOLVED.md`): `Strength` gains
  `configured`; `EventSupport.verified?`; `AgentEnv.blockStatus`;
  `Decision.needsApproval?`.

### Phase D — integration tests and real canary

- U4/U5/U6 integration tests use the generated plugin/fake hook harness and
  isolated temp repos; all four provenance labels and degraded decisions are
  asserted.
- Real live canary executed 2026-12-30 against installed OpenCode v2.7.0 in
  isolated temp HOME/XDG/state/config/repo: verified marker absent + denial
  text, recorded BlockStatus, doctor reported `truth=verified;
  blocking=blocking` (see `docs/M4-manual-acceptance.md`, M4-03). No real
  agent config or repository was modified.
- 12 required mutations (protected path removal, scratch-exemption removal,
  sensitive-read allow, shortcut-warn neutralization, trust-changed trusted,
  tamper first-seen, TTY guard removal, pre-tool deny no-throw, unverified
  planner blocking, canary marker ignored, cat-file non-blob, pipe-to-shell
  disabled) were each applied in isolation and restored; 12/12 caught.
- Deviations/limitations recorded in `docs/UNRESOLVED.md`: M4-01 (proposed
  §7.2 erratum), M4-04 (v2.7.0 pre-tool canary verified; v2.6.6 remains the
  only recorder-observed version for edit/completion capabilities), M3-03
  (separate M3 maintainer acceptance).

### Follow-up hardening (pre-acceptance)

- `src/store/git.ts` `cat-file blob <oid>` now validates the oid as exactly 40
  or 64 lowercase hex characters **before spawning**, rejecting leading `-`,
  whitespace/NUL, `--batch`/`--batch-check`/`--filters`/`--textconv`/`-p`/`-t`,
  extra arguments and non-blob forms. Tests in `test/store/git.test.ts` cover
  pre-spawn rejection (fake `git` sentinel), tree/commit/tag oids refused, and
  clean-filter/textconv sentinels never executed by `cat-file`.
- `test/integration/m4-u4.test.ts` now recursively greps the entire state
  store after the U4 plugin/hook run for the secret test body and added lines,
  proving shortcut detection never persists contents in logs, evidence,
  reports, cache, blobs, trust or flags.
- `docs/SPEC_ERRATA.md` consolidates all proposed spec errata (M1-05, M1-06,
  M1-08, M1-10, M4-01, M4-04/M3-01) with exact section, current text and
  replacement text; `PROJECT_SPEC.md` stays untouched.
- Hardening mutations H1–H7 (unparseable allow, size-cap removal, pre-tool
  crash allow, plugin gate fail-open, missing ask degradation, shortcut store
  leak, swapped/collapsed provenance labels in report + doctor) were each
  applied in isolation and restored; 7/7 caught. Combined with M1–M12: 19/19
  planned/run/caught.

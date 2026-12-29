# ADR-0005: M3 hook path and first adapter (OpenCode)

- **Status:** Accepted (pre-approved decisions D1–D10; implementation notes
  appended as phases complete)
- **Date:** 2026-12-25
- **Milestone:** M3 (PROJECT_SPEC §4.4, §5.2, §9.3–§9.5, §10.3, §11, §12,
  §15.2 "Failure, fallback and planning" + "Adapters", §17 M3; MASTER §4 M3)
- **Deciders:** maintainer (pre-approved D1–D10), agent (implementation notes)

## Context

M2 shipped the standalone verification engine and Git pre-commit hook. M3
adds the hook path and the first agent adapter. The spec §11.6/§17 text names
Claude Code, but the maintainer's pre-approved rulings choose OpenCode first
(the agent used daily) and adjust M3 scope: M3 installs post-tool edit
feedback, the completion gate and session observe, but **not** pre-tool
enforcement (Guard arrives in M4). The proposed spec amendment is recorded in
`docs/UNRESOLVED.md`; `PROJECT_SPEC.md` is frozen and not edited.

## Dependency justification (one line, §16)

- **`esbuild` 0.28.2 (exact, devDependency)** — bundles the dependency-free
  CommonJS hook bootstrap (with every adapter's static fallback data) and the
  main entry; published 2026-08-08, satisfies the 24-hour release-age policy.
  This is the only new dependency in M3.

## Decisions (pre-approved D1–D10)

### D1 — First adapter is OpenCode

The first adapter is OpenCode. Rationale: it is the agent used daily; E2
evidence (third-party sources) says `tool.execute.before` can block by
throwing and `session.idle` can only soft re-prompt. The proposed spec
amendment to §11.6 and the M3 adapter notes is recorded in
`docs/UNRESOLVED.md` for the maintainer to apply.

### D2 — M3 install does not subscribe `tool.execute.before`

Guard is M4. M3 subscribes to `tool.execute.after` (edit-tier feedback),
`session.idle` (completion gate), `session.created` (observe) and
`file.edited` if the recorder shows it carries paths. Capabilities, planner
output and `doctor` state plainly that pre-tool enforcement is "not installed
(Guard arrives in M4)".

### D3 — Binding kind `in-process-plugin`, one self-contained generated plugin

`render()` generates ONE self-contained plain-JS plugin file (no imports other
than Node built-ins and what OpenCode provides) with absolute paths to the
node executable and the hook bootstrap baked in. For each event the plugin
spawns the bootstrap WITHOUT a shell (argv `--agent opencode --event
<native-event> [--class ...]`), writes the event JSON to stdin, reads its
stdout/exit code, and maps the result: for gate-class events exit code 2 ⇒
throw `Error(reason)`; launch failure ⇒ fail closed for gate class, fail open
for completion/observe (per §11.4). `wrapper: 'none'`.

### D4 — Completion gate is feedback-retry

On `session.idle` the plugin asks agentkit for the turn.end decision; if the
gate is unsatisfied it re-prompts the session via the OpenCode client with
the report. Hard rules independent of agentkit: at most `maxBlocks` (default
2) re-prompts per user turn tracked in plugin memory; never re-prompt on a
`session.idle` caused by the plugin's own re-prompt beyond that cap; set
`event.continuation=true` on events following a plugin-initiated re-prompt.
Effect: feedback-retry, strength `'feedback'`, confidence from the recorder
probes. If the recorder shows the plugin cannot re-prompt, implement the
completion gate as notify-only and record the gap honestly (planner and
doctor must say so). The git pre-commit gate remains the hard backstop.

### D5 — Edit-tier feedback

On `tool.execute.after` for edit/write tools run the edit-tier checks (§9.3
tier `edit`) on the edited paths and append the short report to the tool
output if the recorder shows that is possible; otherwise record the gap.

### D6 — Spec-undefined types defined in `src/schema`

Types the spec leaves undefined (`ParseCtx`, `AdapterEnv`, `Opts`,
`ChangePlan`, `ApplyResult`, `ProbeResult`, `PluginOpts`, `GeneratedFile`,
`Intent`) are defined now in `src/schema` (Zod where serializable, TS-only
otherwise), minimal, closing M0-02. They are not widened beyond what M3 needs.

### D7 — Guard slot is injectable; production M3 has no Guard

Guard does not exist yet: the pipeline treats the Guard slot as an injectable
module. Failure-table tests use a stub guard that crashes, times out, or
returns garbage. In production M3 wiring the Guard slot is empty and no
pre-tool event is subscribed, so nothing is ever labelled `'evaluated'` by a
Guard that does not exist.

### D8 — Dependency-free CommonJS bootstrap bundle

The bootstrap is dependency-free CommonJS, built with esbuild into
`dist/hook-bootstrap.cjs` together with the static fallback data of every
adapter. A CI-run test inspects the bundle and fails if it requires anything
except Node built-ins. The main bundle is built separately and loaded lazily.

### D9 — `init --agent opencode` and `doctor`

`agentkit init --agent opencode [--scope user|project] [--apply]`: pure plan
with a diff preview first; apply is idempotent, writes between marker
comments, keeps a backup, and never overwrites a user-authored file;
`uninstall` removes only agentkit content. Default scope is user; plugin
location comes from recorder findings and OpenCode docs (verified, not
guessed). `doctor` (no `--live`): installation state per scope, plugin file
digest vs expected, node path validity, store permissions, log and ledger
verification of recent streams, lock state, probe result, trust states,
`degraded.log` counts, and the configured-vs-verified block truth table
(everything `configured-only`/`unknown` until the M4 canary).

### D10 — Experiment E1 benchmark

Add `agentkit bench hook` (or a script) measuring bootstrap cold start (node
startup + classification + fallback path + a full pipeline run) p50/p95;
record results in `docs/benchmarks.md`; not gating.

## Implementation notes

(Filled in Phases A–E; any deviation is recorded in `docs/UNRESOLVED.md`.)

### Phase 0 — environment note (OpenCode V2 API)

The installed OpenCode is v2.6.6 (`@opencode/cli` 2.6.6), whose plugin API is
V2: a default-exported object with `id` and `setup(ctx)`, tool interception via
`ctx.tool.hook("execute.before" | "execute.after")`, event stream via
`ctx.event.subscribe()` (events carry `data`, not `properties`; `session.idle`
and `file.edited`/`filesystem.changed` exist in the schema; the subscribe list
has `session.idle` and `filesystem.changed`), and `ctx.session.prompt` for
re-prompts. The pre-approved hints and D3/D4 described the V1 hook names
(`tool.execute.before/after`, `session.idle` via catch-all `event` hook).
The Phase 0 recorder implements both V2 (`id`+`setup`) and V1 (`server()`)
entrypoints; recorder probes P1–P4 will settle the exact semantics before the
production adapter in Phase D. This changes adapter API shape, not the D2–D5
semantics (no pre-tool subscription in M3; edit-tier feedback after edit/write
tool calls; completion gate feedback-retry with hard `maxBlocks` re-prompt cap,
continuation flag, and honest notify-only fallback if re-prompt is impossible).

### Phase 0 — probe results (real OpenCode v2.6.6, scripted mock LLM)

Recorded in `fixtures/opencode/raw-local/session.jsonl` (local-only, gitignored;
sanitized copies committed in Phase A); transcript notes the run used a
scripted mock model.

- **P1 PASS** — `ctx.tool.hook("execute.before")` throwing `Error` blocks the
  tool call; model-visible error shape
  `{"error":{"type":"unknown","message":"..."},"content":[]}`. (Not
  subscribed in M3 per D2; Guard M4.)
- **P2 PASS** — `ctx.session.prompt({sessionID, text})` during the idle hook
  re-prompts the model; D4 feedback-retry stays in force. `experimental.idle`
  session hook is the working idle signal; recorder caps one re-prompt across
  both hook and event sources.
- **P3 PASS** — `tool.execute.after` returning output appended to
  `result.output` / `content` is visible to the model for `edit` and `write`;
  edit-tier feedback appends to tool output.
- **P4 ABSENT** — no `file.edited` or `filesystem.changed` event appeared in
  the recorded stream; `session.created` also unobserved. D2's observe event
  and `file.edited` are therefore NOT declared `observed`: capabilities use
  `assumed`/`documented` honestly and `doctor` says configured-only.

Observed V2 wire shapes: `tool.execute.before` input `{tool, info, codemode,
sessionID, agent, messageID, id, input:{path|command,...}}`;
`tool.execute.after` adds `status:"completed"` and
`result:{output, content:[{type:'text',text}], metadata}`; tools observed
`read`, `write`, `edit`, `shell`; `experimental.idle` input
`{sessionID, background:[]}`; events carry `{id, created, type, durable,
location:{directory}, data}`. Event handler subscription uses
`ctx.event.subscribe({signal})` async iterator.

### Phase A — contract, fixtures, parse/respond

- Spec-undefined contract types defined in `src/schema/adapters.ts` (Zod
  serialisable shapes + TS-only function contracts; `NormalizedEvent.ext`
  preserves adapter-unknown fields; `computePayloadRef` stores only hash/bytes/
  shape). Closes M0-02.
- `agentkit fixture sanitize` (`src/pipeline/sanitize.ts`) deterministically
  replaces repository/home/temp paths, usernames, hostnames and
  session/message/event/call/shell IDs; drops file contents, commands, tool
  outputs/patches/descriptions/user prompts; refuses (exit 10, no output
  written) if a sensitive value or secret pattern survives. Committed
  fixtures live in `fixtures/opencode/v2.6.6/` (`recording.sanitized.jsonl`,
  per-event `payloads/*.json`, `cases.json` with expected normalized events
  and allow/ask/deny responses). Raw recording stays gitignored.
- OpenCode parse/respond helpers live in `src/adapters/opencode/parse.ts`;
  parse handles recorded `tool.execute.before/after` payloads and the
  `experimental.idle` hook, maps paths to repo-relative/placeholder form,
  extracts redacted command + digest, never throws (hostile input returns
  malformed/unsupported), and tolerates newer extra/missing fields
  (`ext.opencode`). Respond maps deny → exit 2 + JSON verdict stdout, other
  verdicts → exit 0.
- The in-process-plugin binding remains `render(opts)` (Phase D); parse/respond
  are hook-protocol helpers for the spawned CLI, not a `process-hook` claim.

### Phase B — Bootstrap and static fallback

- Pure classification/fallback lives in `src/hook/fallback-core.ts` (bundle
  input) and is re-exported conceptually by the bootstrap; the esbuild CJS
  bundle `dist/hook-bootstrap.cjs` requires only `node:module`, `node:fs`,
  `node:os`, `node:path` (verified by test) and bundles every adapter's static
  fallback table. `hook-main.cjs` is loaded lazily via `createRequire` only for
  recognized classifications; any throw/invalid response falls back by class.
- Unresolved classification (unknown agent/event, missing/duplicate/unknown
  flags, invalid values, positional args) denies without loading main and
  ignores `--class`, with no low-risk exception; known-agent unresolved uses the
  adapter block exit code, unknown agent universal exit 2 + stderr.
- Recognized fallback: gate tool event peeks `tool` up to 16 MB; exact match
  in `lowRiskTools` (`read` for OpenCode) allows degraded, otherwise deny;
  non-tool gate denies; completion allows UNVERIFIED; observe allows. Decision
  JSON and `degraded.log` (best effort, sanitized/truncated fields ≤64) carry
  confidence/class/cause/reason.
- Shell-wrapper helper (`src/hook/wrapper.ts`) appends `|| exit <block>` for
  gate commands and `|| exit 0` for completion/observe where an adapter uses
  shell hooks; OpenCode (`wrapper: 'none'`) handles launch failure in-plugin.

### Phase C — pipeline and hook main

- Pipeline lives in `src/pipeline/` (pure `riskHint`, `plan`, `failureOutcome`,
  report provenance/labels, `truth`, merge, composition) with an empty Guard
  slot in production M3; a stub Guard is injectable for tests and only a valid
  contribution is labelled `evaluated`. Guard crashes/timeouts/garbage follow
  §12.3 (high deny `guard-unavailable`, normal/low degraded allow, strict
  normal deny); invalid output is never partially salvaged.
- `verify-module.ts` bridges the M2 engine into the hook path: edit-tier
  feedback on `tool.post` (warn + short report), stop-tier completion gate
  with log-derived loop control (block ≤2, cap/continuation labels
  UNVERIFIED/UNRESOLVED), commit-tier hard backstop, trust gating (untrusted
  runs zero repo checks).
- `src/hook/main.ts` parses via the OpenCode helper / git commit payload,
  routes parse failures to high-risk gate denial (non-gate labelled
  UNVERIFIED), appends `event` + `decision` records before responding, and
  maps decisions to OpenCode JSON (exit 2 deny, report in JSON for the in-
  process plugin) or git exit 1/0 output. `agentkit hook` runs the bootstrap
  in-process without changing strict flag handling.
- Pickup notes for Phase D: the generated plugin parses single-line JSON from
  the hook child (stdout pollution ignored), uses `report` for edit feedback
  and idle re-prompt, and must keep completion `maxBlocks` in sync with the
  log-derived loop cap (2).

### Phase D — OpenCode adapter install/uninstall/plugin/doctor

- **Discovery probe (temp HOME/XDG only, no real config/repo):** OpenCode
  v2.6.6 V2 plugin discovery reads both `plugin/` and `plugins/` under the
  user config root `<XDG_CONFIG_HOME>/opencode` (fallback
  `<HOME>/.config/opencode`) and project root `<repo>/.opencode`. Chosen
  managed target: `<root>/plugins/agentkit.js`; user scope default, project
  scope opt-in; both scopes are independent and neither clobbers the other
  or sibling files.
- **Generated plugin (`src/adapters/opencode/plugin.ts`, D3–D5):** one
  self-contained plain-JS ESM default export `{ id: 'agentkit', setup(ctx) }`
  wrapped in `// agentkit plugin begin (managed by agentkit; do not edit)` /
  `// agentkit plugin end` markers. Absolute `NODE_PATH` and `BOOTSTRAP_PATH`
  are baked in; only `node:child_process` is imported; no env-var disable
  switch. Spawns without a shell using `--agent opencode --event <native>`;
  ignores polluted stdout and selects the last JSON line with a string
  `verdict`; launch failure/timeout is fail-open for edit/observe/completion.
  Subscribes `tool.execute.after` (edit/write only; non-allow report appended
  to `result.output`/`result.content`), `experimental.idle` and `session.idle`
  backstop (`ctx.session.prompt` re-prompts at most `MAX_BLOCKS` default 2,
  sets `continuation:true` on events after a re-prompt, resets on non-deny),
  and `session.created` observe; never subscribes `execute.before`.
- **Install/uninstall (`src/adapters/opencode/index.ts`, D9):** pure
  `plan` diff preview (`+ create`, `~ update`, `= already`, `! refuse`),
  `apply` writes managed block (mode 0644), preserves user content outside
  markers, writes `${target}.bak` on update, is idempotent, and refuses any
  existing target without markers (including empty files) without writing or
  backing up. Uninstall removes only the marker block or managed file; user
  files/sibling plugins remain. `probe` runs `opencode --version` (no shell);
  binding is `in-process-plugin`; exported `pluginContentDigest` is sha256.
- **Doctor (`src/modules/doctor.ts`, M3-AD-16):** emits the honest line
  `pre-tool enforcement: not installed (Guard arrives in M4)`, enforcement
  plan (`edit-feedback=feedback`, `completion-gate=feedback-retry`), launch
  failure semantics, all four exact provenance labels, per-scope install
  line with path/present/markers/digest/matches, probe version, truth-table
  rows (`configured-only` when installed, `unknown` otherwise, block exit
  codes, never `verified` without live canary), store permissions, ledger/
  log verification, active locks and leftovers, store failure flags,
  filesystem probe, `degraded.log` counts, raw capture location, node/
  bootstrap path validity, and flags. `--live` and `--print-anchor` are
  accepted but reported as not run/printed in M3.
- **Event normalization:** `parse.ts` preserves optional `continuation`
  boolean on hook/event-stream events as a known field.

### Phase E — Benchmark E1 and wrap-up

- `src/bench/hook.ts` + `agentkit bench hook [--runs N]` (D10, Linux-only,
  non-gating) measures bootstrap fallback cold start and full pipeline p50/
  p95/mean in an isolated temp repo/state. Recorded in `docs/benchmarks.md`
  (`n=10`, Node v26.15.1, Linux 7.3.9): fallback p50 35.85 ms / p95 37.61 ms;
  full pipeline p50 139.35 ms / p95 142.08 ms. `test/cli/bench.test.ts` smoke
  checks output shape. No new dependency; only `esbuild@0.28.2` exact.
- **Deviation/limitation:** no live canary or `file.edited` subscription; M3
  completion gate is soft feedback-retry while git pre-commit remains the
  hard backstop. No functional deviation from D1–D10.

## Consequences

- M3 acceptance: U1, U2 and U3 pass via the fake hook harness; bootstrap tests
  pass; a manual run with the real agent demonstrates feedback and a gate
  block; `doctor` reports `configured-only` until the M4 live canary.
- Guard behavior (U4–U6), live canary and second agent remain M4/M5.
- Known limitation: completion gate is soft (`feedback-retry`); the git
  pre-commit gate is the hard backstop.

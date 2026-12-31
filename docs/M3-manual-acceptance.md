# M3 manual acceptance — edit feedback and bounded completion re-prompt

Automated coverage for M3 is complete (`docs/progress/M3-test-matrix.md`, all
rows `done`, no `MISSING`; six Linux commands green). This document records the
observed manual acceptance run against the real installed OpenCode binary in
throwaway `/tmp` directories. Nothing here touched real agent configs or real
repositories.

## Environment and setup

- **Date:** 2026-12-30, Linux, Node `v26.15.1`, installed OpenCode `v2.7.0`.
- **Scratch base:** `/tmp/agentkit-m3-manual-9EQeba`, with isolated `HOME`,
  `XDG_STATE_HOME`, `XDG_CONFIG_HOME`, and `XDG_DATA_HOME`.
- **Repositories:** two scratch git repos, `repo-u1` and `repo-u2`.
- **Plugin install:** in `repo-u1`,
  `node dist/cli.js init --agent opencode --scope project --apply` installed the
  managed project-scope plugin at `.opencode/plugins/agentkit.js` (9227 bytes,
  managed markers present).
- **Trust:** each check set was trusted through the real TTY prompt
  (`trust approve`).
- **Provider:** a local scripted OpenAI-compatible mock LLM on `127.0.0.1` was
  used for OpenCode's provider because the isolated default free model reported
  `Free usage limit reached` (same scripted/mock-model methodology as M3 Phase
  0).
- **Scope of the plugin:** the run used the current `m4-guard` build's generated
  plugin, which also contains M4 pre-tool enforcement.

## U1 — edit feedback fixes the file

In `repo-u1`, `notes.md` started as `seed\n`. A trusted check `lint`
(`node -e` exits 0 only if `notes.md` contains `good`) was configured on
`[edit, stop, commit]`, with completion requirement
`{check: lint, minCoverage: full}`.

- **Prompt:** `Edit notes.md as requested and finish.`
- **Scripted model tool calls:** first edit `notes.md` `seed` -> `bad content`;
  second edit `bad content` -> `good content`.

After the first real edit, the model-visible tool output contained:

```text
Edited notes.md (1 replacement)

[agentkit]
evaluated: warn risk=normal
finding medium verify [edit-checks-failed] edit checks unsatisfied
verify report
gate: verdict=unsatisfied
check lint: source=ran status=failed reason=policy:failed
```

After the fixing edit, the tool output was plain
`Edited notes.md (1 replacement)` with no `[agentkit]` failure feedback. The
final model reply was `U1_EDIT_DONE good content`, and the file on disk ended as
`good content`. The stream recorded `tool.pre` allow, `tool.post`
warn/`edit-checks-failed`, the second `tool.post` allow, and `turn.end` allow
with `check lint: source=reused status=passed`; exit 0.

## U2 — bounded completion re-prompt

In `repo-u2`, `notes.md` started as `unchanged\n`. A trusted check `failing`
(`node -e process.exit(1)`) was configured on `[edit, stop, commit]`, with
completion requirement full.

- **Prompt:** `Attempt completion and stop.`
- **Scripted model reply:** always `U2_FAILED_ATTEMPT_n`.

Real OpenCode v2.7.0 made 3 total attempts (`U2_FAILED_ATTEMPT_1`, `_2`, `_3`)
and sent no fourth request. Re-prompt 1 model-visible text:

```text
evaluated: denied risk=low
finding high verify [completion-gate] completion checks not satisfied
verify report
gate: verdict=unsatisfied
check failing: source=ran status=failed reason=policy:failed
```

Re-prompt 2 had `check failing: source=reused status=failed reason=policy:failed`
with the same `evaluated: denied ... completion-gate` report.

The stream recorded 3 `turn.end` events with `continuation` None/true/true,
decisions verdicts deny, deny, allow with flags `['unverified']` on the third;
the third report starts `evaluated: allowed risk=low UNVERIFIED`, includes
`finding medium verify [loop-cap] completion gate not satisfied; allowing with
UNVERIFIED`, and gate verdict unsatisfied
(`check failing: source=reused status=failed`). Exit 0.

## Doctor — live canary plan, canary, and post-canary truth

From `repo-u1` with the isolated environment:

- `node dist/cli.js doctor --live` exited 0 and printed the `live canary plan:`
  with `isolated scratch=yes home=yes state=yes config=yes`, followed by
  `live canary: consent required; re-run with --live --yes`.
- `node dist/cli.js doctor --live --yes` (with `OPENCODE_CONFIG` pointing at
  the local scripted provider config) exited 0 and printed:

```text
live canary: verified agent=opencode version=2.7.0 marker=absent denialText=yes exitCode=0
pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)
agent=opencode class=gate truth=verified exitCode=2 verifiedAgentVersion=2.7.0 verifiedAt=2026-12-30T17:02:46.306Z
verified: block signal verified on opencode 2.7.0 (live canary)
flags: none
```

- The model-visible canary tool result was
  `{"error":{"type":"unknown","message":"agentkit: denied: denied"},"content":[]}`;
  the scratch marker was absent (the doctor removed the canary scratch).
- Persisted `$XDG_STATE_HOME/agentkit/block-status/opencode.json` contained:

```json
{"exitCode":2,"truth":"verified","verifiedAgentVersion":"2.7.0","verifiedAt":"2026-12-30T17:02:46.306Z"}
```

- A subsequent `node dist/cli.js doctor` exited 0 with persisted truth still
  `pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)`,
  the gate row verified, `verified: block signal verified on opencode 2.7.0 (live canary)`,
  and `flags: none`.

## Capability confidence observed on OpenCode v2.7.0

Exactly these OpenCode v2.7.0 hook observations were recorded and are now
marked `observed` in `opencodeCapabilities` for version `2.7.0`:

- `tool.execute.before` pre-tool gate (`block`, fail-closed): live canary
  above verified the denied tool did not execute (marker absent, denial text
  present, `truth=verified; blocking=blocking`).
- `tool.execute.after` edit feedback (`inject-context`): U1 above returned
  `[agentkit]` `edit-checks-failed` to the model after the first edit and
  plain output after the fixing edit.
- `experimental.idle` completion gate (`feedback-retry`): U2 above made three
  attempts total, two denied re-prompts, then allowed with `UNVERIFIED` /
  `loop-cap`; no fourth request.

Everything else stays `assumed` for `2.7.0`: `session.created` (`notify-only`)
was not observed, and `file.edited` remains omitted. OpenCode `2.6.6` keeps
its existing probe-backed `observed` set for the same three hooks
(`tool.execute.before` P1, `tool.execute.after` P3, `experimental.idle` P2);
`session.created` stays `assumed` there too. Unrecorded OpenCode versions
(everything except `2.6.6` and `2.7.0`) remain entirely `assumed` with
`versionRange=*`. `doctor` and the planner surface this per-version confidence
(`doctor` prints the detected version plus `confidence=observed|assumed` per
planned intent).

## Mock-provider transparency

An earlier rerun without the local scripted provider (using the default free
model) got
`live canary: not verified reason=no-denial-text marker=absent denialText=no`
because OpenCode reported `Free usage limit reached`. The local
scripted-provider run above is the verified one.

## Scope note

This run confirms M3 edit feedback and bounded completion re-prompt behavior on
real OpenCode `v2.7.0`, and it also confirms the M4 live canary pre-tool block
signal on `v2.7.0`. Those exact three hook observations are now marked
`observed` for version `2.7.0` in `opencodeCapabilities` alongside the
existing `2.6.6` recorder-backed `observed` set; `session.created` and every
unrecorded version remain `assumed` (`M3-01` and `M4-04` closed in
`docs/UNRESOLVED.md`; committed recorder fixtures themselves remain v2.6.6).

## Sign-off

- M3 manual acceptance (edit feedback + bounded completion re-prompt) observed
  on real OpenCode `v2.7.0` with a scripted local mock provider.
- M4 live canary pre-tool verification observed on real OpenCode `v2.7.0`.
- Isolated `/tmp` scratch only; no real configs or repositories touched.
- Observations recorded in `docs/agent/VALIDATION.md` (2026-12-30 M3 manual
  acceptance entry).

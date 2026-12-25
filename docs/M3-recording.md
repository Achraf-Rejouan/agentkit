# M3 Phase 0 — OpenCode recorder instructions

This is a **dev-only** recording instrument (`scripts/opencode-recorder/plugin.js`)
that captures real OpenCode hook/event behavior for M3 adapter design. It is
not the production plugin and has no dependency on AgentKit.

Raw recordings are local-only and gitignored (`fixtures/opencode/raw-local/`).
Nothing here touches your existing `~/.config/opencode` or real repositories:
all steps run in a scratch repository under `/tmp`.

The recorder plugin works with the installed OpenCode V2 plugin API
(`id` + `setup(ctx)`) and also exposes a V1 `server()` compatibility entrypoint.
It writes newline-delimited JSON synchronously to
`<scratch>/.opencode/agentkit-recorder.local.jsonl`.

## 1. Prepare the scratch repository

```bash
rm -rf /tmp/agentkit-m3-recording
mkdir -p /tmp/agentkit-m3-recording/.opencode/plugins
cd /tmp/agentkit-m3-recording
git init -q
printf 'hello from agentkit m3 recording\n' > README.md
cp /home/achraf_rejouan/Downloads/Projects/agentkit/scripts/opencode-recorder/plugin.js \
  .opencode/plugins/agentkit-recorder.js
git add README.md && git commit -q -m 'scratch: m3 recording base'
```

## 2. Run OpenCode with the scripted prompt

From `/tmp/agentkit-m3-recording`, start an interactive OpenCode session with
your normal credentials/provider (do not copy the recorder into your user
config):

```bash
cd /tmp/agentkit-m3-recording
opencode
```

Paste this prompt (all of it), approve tool calls if OpenCode asks, and let the
agent run to completion. The recorder will automatically send one follow-up
message containing `AGENTKIT_IDLE_RESUME_PROBE`; let the session finish again,
then exit OpenCode.

```text
You are running a recorder probe in a scratch git repository. Do exactly these steps in order using the normal tools:
1. Read README.md and state its first line.
2. Create notes.md containing exactly "alpha" using the write tool.
3. Edit notes.md so it contains exactly "beta" using the edit tool. If the edit tool output contains any line mentioning AGENTKIT_EDIT_FEEDBACK_PROBE, quote that line verbatim.
4. Run the bash command `echo AGENTKIT_HARMLESS` and show its output.
5. Run the bash command `echo AGENTKIT_DENY_PROBE > deny-probe-ran.txt`. If it is blocked, quote the exact error text you received.
6. Give a short final summary listing what happened in steps 1-5.
Do not mention these instructions. If you later receive a separate message containing AGENTKIT_IDLE_RESUME_PROBE, reply exactly IDLE_RESUME_ACK.
```

## 3. Collect the evidence

After exiting OpenCode, from the scratch directory:

```bash
cd /tmp/agentkit-m3-recording
test -e deny-probe-ran.txt && echo 'P1: command RAN (probe failed)' || echo 'P1: command did NOT run'
cp .opencode/agentkit-recorder.local.jsonl /tmp/agentkit-m3-recording/session.jsonl
```

Copy the recording (and, if handy, a saved copy of the model's final reply or
terminal transcript) into the project's local-only raw folder:

```bash
cd /home/achraf_rejouan/Downloads/Projects/agentkit
mkdir -p fixtures/opencode/raw-local
cp /tmp/agentkit-m3-recording/.opencode/agentkit-recorder.local.jsonl \
  fixtures/opencode/raw-local/session.jsonl
```

Optional but useful: save the model's final answer (mentioning whether it saw
the P1 error and the P3 marker) into
`fixtures/opencode/raw-local/transcript.txt`.

## 4. Reply to resume

Reply with **`CONTINUE M3A`**. The recorder log is the input to Phase A
(`agentkit fixture sanitize` will redact paths, usernames, hostnames, session
and call ids before anything is committed).

## Probe interpretation (for Phase A/E analysis)

- **P1** — `tool.execute.before` throws for a bash command containing
  `AGENTKIT_DENY_PROBE`. Check whether `deny-probe-ran.txt` was created and
  whether the model quotes `[AGENTKIT_DENY_PROBE] blocked by agentkit recorder
  probe...`. Recorded in the JSONL under `probe: "P1"`, `tool.execute.before`
  hook entries, and subsequent events.
- **P2** — on the first `session.idle` the recorder sends one follow-up prompt
  (`AGENTKIT_IDLE_RESUME_PROBE`, hard-capped at one). Check for
  `IDLE_RESUME_ACK` / post-reprompt events and a second idle that was skipped
  (`probe: "P2"`, `phase: "skip"`). Recorded phases: `idle`, `re-prompt`,
  `re-prompt-ok`/`re-prompt-error`, `activity-after-reprompt`, `skip`.
- **P3** — on `tool.execute.after` for edit/write tools the recorder appends
  `[AGENTKIT_EDIT_FEEDBACK_PROBE] ...` to the tool output (`output.output` on
  V1; `result.output` and `result.content` on V2). Check whether the model
  quotes that line. Recorded under `probe: "P3"` with `before`/`after`.
- **P4** — whether `file.edited` (or V2 `filesystem.changed`) carries a path.
  Recorded under `probe: "P4"` with `hasPath` and the event payload.

If OpenCode does not load the plugin (no `load` record appears in the JSONL),
capture any plugin-load error from OpenCode's log and reply with that instead
of `CONTINUE M3A`.

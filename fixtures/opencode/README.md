# OpenCode fixtures

`v2.6.6/` contains sanitized fixtures from a deliberate recording run against
the real installed OpenCode **v2.6.6** (V2 plugin API) in a scratch repository
with a scripted mock model (see `docs/progress/M3.md`, Phase 0).

- `recording.sanitized.jsonl` — full sanitized recorder output (shapes and
  placeholders only: no file contents, no tool outputs, no absolute paths,
  usernames, hostnames, session/message/event/call ids).
- `payloads/*.json` — one sanitized raw hook payload per event kind.
- `cases.json` — expected normalized event and expected native responses
  (`allow`/`ask`/`deny`) per payload.

Raw recordings stay gitignored under `fixtures/opencode/raw-local/`.
Regenerate with `agentkit fixture sanitize <raw.jsonl> --output <file>`.

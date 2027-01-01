# Compatibility matrix

Generated from the OpenCode capability records in
`src/adapters/opencode/capabilities.ts` (`opencodeCapabilities`) for
OpenCode `2.6.6` and `2.7.0`, plus one unrecorded version (`2.7.1`) to show
the all-`assumed` fallback. Regenerate after building with:

```sh
pnpm build && node scripts/generate-compat-matrix.mjs > docs/compat-matrix.md
```

`observed` means the hook behavior was recorded on that exact OpenCode
version (probe or acceptance evidence); `assumed` means it was not observed
on that version. Confidence is not a promise that the agent honors a block:
pre-tool enforcement is only `verified` after a matching live canary records
a `BlockStatus` for the installed version, and becomes `stale` after an
agent upgrade. `session.created` (`session.start`) is assumed on every
version because it was never observed. See `docs/M3-manual-acceptance.md`
and `docs/M4-manual-acceptance.md` for the recorded runs.

| Agent | Version | Event kind | Native hook | Effects | Sync | Fail mode | Confidence |
|---|---|---|---|---|---|---|---|
| opencode | 2.6.6 | tool.pre | tool.execute.before | block | yes | closed | observed |
| opencode | 2.6.6 | tool.post | tool.execute.after | inject-context | yes | open | observed |
| opencode | 2.6.6 | turn.end | experimental.idle | feedback-retry | no | open | observed |
| opencode | 2.6.6 | session.start | session.created | notify-only | no | open | assumed |
| opencode | 2.7.0 | tool.pre | tool.execute.before | block | yes | closed | observed |
| opencode | 2.7.0 | tool.post | tool.execute.after | inject-context | yes | open | observed |
| opencode | 2.7.0 | turn.end | experimental.idle | feedback-retry | no | open | observed |
| opencode | 2.7.0 | session.start | session.created | notify-only | no | open | assumed |
| opencode | 2.7.1 (unrecorded example) | tool.pre | tool.execute.before | block | yes | closed | assumed |
| opencode | 2.7.1 (unrecorded example) | tool.post | tool.execute.after | inject-context | yes | open | assumed |
| opencode | 2.7.1 (unrecorded example) | turn.end | experimental.idle | feedback-retry | no | open | assumed |
| opencode | 2.7.1 (unrecorded example) | session.start | session.created | notify-only | no | open | assumed |

- **2.6.6**: recorded probe/acceptance evidence.
- **2.7.0**: recorded manual acceptance + M4 live canary.
- **2.7.1 (unrecorded example)**: any unrecorded version.

Adapter facts for these versions: `trust=fingerprint`;
`configScopes=user, project`; `hookTimeoutBehavior=unknown`;
`runsViaShell=false`; `file.edited` is omitted (not supported).
Every other OpenCode version returns `versionRange=*` and `assumed` for all
hooks (planner/doctor surface the per-version confidence).

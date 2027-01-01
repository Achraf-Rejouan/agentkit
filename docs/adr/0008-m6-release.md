# ADR-0008: M6-lite release readiness (0.1.0)

- **Status:** Accepted (complete on `m6-release`)
- **Date:** 2027-01-01
- **Milestone:** M6-lite (release readiness; no spec edits)
- **Deciders:** maintainer instruction, agent implementation

## Context

The 0.1.0 release candidate needs user-facing documentation, a license, a
real version, a non-leaking npm package, a tarball installation check, a
per-version OpenCode compatibility matrix, and a name-availability report.
`PROJECT_SPEC.md` is frozen at Revision 1.6 and must not be edited. Linux is
the only gating platform.

## Decisions

### D1 — Name stays `agentkit`; availability recorded only

A point-in-time check (2026-12-31) showed npm `agentkit` is held by an
unrelated `0.0.0` placeholder and GitHub top-level `agentkit` is an existing
organization, while `Achraf-Rejouan/agentkit` is the current repository. Per
instruction, **no rename** is performed; `docs/name-availability.md` records
the observations and alternatives. The release is installable from the packed
tarball; registry publishing is out of scope.

### D2 — Version source and CLI reporting

`package.json` `version` is `0.1.0`. `src/version.ts` exports `VERSION =
'0.1.0'` and `src/cli.ts` passes it to Commander's `.version(VERSION)`; a test
asserts `agentkit --version` equals `package.json` `version`.

### D3 — Package metadata and allowlist

Remove `private: true`; add MIT `license`, `description`, `author`
(`Achraf-Rejouan`), repository/homepage/bugs URLs, and a `prepack` script that
runs the local build so the tarball is self-contained. `files` is a strict
allowlist: `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`,
`docs/threat-model.md`, `docs/limitations.md`, `docs/compat-matrix.md`,
`docs/banner.svg`, `docs/line.svg`. Tests,
fixtures, `.test-build`, `.opencode`, `.agentkit`, state dirs and
`docs/progress/` are excluded. `bin.agentkit` remains `dist/cli.js`.

### D4 — Packed-tarball install test

`test/release/packaging.test.ts` stages the package with decoys, runs
`npm pack --json`, asserts required files are present and no forbidden
prefix/raw-local paths leak, installs the tarball into a temp prefix offline
using local tarballs of the three runtime dependencies (packed with
`--hard-dereference` so hardlink entries do not become broken symlinks in the
pnpm virtual store), then runs `agentkit --version`, `init`, `init --agent
opencode --scope project --apply`, and `doctor` in a temp Git repo with temp
HOME/XDG/state and a fake `opencode` 2.7.0 shim, expecting `flags: none` and
the user-level trust path. No network, no real user state.

### D5 — Release documentation set

- `README.md`: what agentkit is/is not, install, 5-minute OpenCode quickstart,
  verification and bounded completion Stop-gate behavior, uninstall, honest
  limitations, troubleshooting (`lock-mutex-blocked` + TTY-only `agentkit log
  unlock`), and user-level trust with pre-`m4.1` approvals required to be
  repeated.
- `docs/threat-model.md` and `docs/limitations.md`: faithful summaries of
  `PROJECT_SPEC.md` §13 and §18 (Revision 1.6) without overclaiming.
- `SECURITY.md`: private reporting path, supported versions (`0.1.x`), in/out
  of scope tied to documented non-guarantees.
- Root `CHANGELOG.md` for `0.1.0`; MIT `LICENSE` with copyright
  `Achraf-Rejouan` (2026). `docs/agent/CHANGELOG.md` remains the contributor
  history.

### D6 — Compatibility matrix generation

`scripts/generate-compat-matrix.mjs` consumes compiled
`opencodeCapabilities` records and emits `docs/compat-matrix.md` for `2.6.6`
and `2.7.0` (observed vs assumed) plus unrecorded `2.7.1` (all assumed).
`test/release/compat-matrix.test.ts` compares every table row against the
source records and checks observed hooks are exactly `tool.pre`, `tool.post`,
`turn.end`.

### D7 — Consistency pass and no spec edits

Errata E7/E8 are already applied in Revision 1.6. Docs-only consistency
updates reconcile stale open-item notes (`M4-04`, `M1-10`, E7/E8), retire the
old `.agentkit/` SSOT title in `docs/agent/README.md`, and keep
`.agentkit/config.yml` as the only repository config path. Trust remains
user-level (`<stateRoot>/agentkit/trust/_trust.jsonl`); legacy per-repo
approvals are ignored and must be repeated.

## Consequences

- The tarball is installable and self-contained for Node 26.x, with no
  dev/fixture/state leakage.
- `agentkit --version` and the changelog agree at `0.1.0`; a future version
  bump must update `package.json` and `src/version.ts` together (pinned by
  `test/cli/version.test.ts`).
- Publishing unscoped `agentkit` to npm remains blocked by the existing
  placeholder; renaming or scoping is a future maintainer decision, not part
  of this release.
- Tests still use temp HOME/XDG/state; no new dependencies were added.

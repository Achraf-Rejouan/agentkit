# agentkit

Agentkit is a local, offline-first verification and policy layer around AI
coding agents (OpenCode first). It verifies what an agent changes, evaluates a
small set of Guard rules, and keeps a tamper-evident local record in your user
state directory. There is no server, cloud service, or telemetry by default.

## What agentkit is — and is not

**It is:**

- A CLI (`agentkit`) plus a generated OpenCode plugin and a Git `pre-commit`
  hook that run checks configured in the committed `.agentkit/config.yml`.
- A local record of snapshots, check evidence, gate decisions and Guard
  decisions in chained JSONL streams with a per-repo ledger.
- A Guard layer with bounded rules for protected paths, dangerous commands and
  sensitive reads, agent/hook config tamper detection, diff shortcut warnings,
  and an OpenCode `tool.execute.before` pre-tool gate.
- Truthful about confidence: `doctor` distinguishes `configured-only`,
  `verified`, `stale` and `unknown`, and marks OpenCode hook capabilities as
  `observed` only for recorded versions (`2.6.6`, `2.7.0`).

**It is not:**

- A sandbox or containment boundary. Checks run project code — including code
  the agent just wrote — with your OS permissions, unsandboxed.
- A hard completion blocker for OpenCode. The completion gate is a bounded
  feedback re-prompt (at most 2 blocks, then allows with
  `UNVERIFIED`/`loop-cap`); the Git `pre-commit` hook is the hard backstop.
- A code-correctness oracle, a complete secret redactor, or protection against
  a same-user adversary.
- Cross-platform or multi-agent yet: Linux is the only gating platform, macOS
  is untested and non-gating, Windows is unsupported; OpenCode is the only
  adapter.

## Requirements

- **Linux** is the only gating platform. macOS is untested/non-gating; Windows
  is unsupported.
- **Node.js 26.x** (`.nvmrc` pins `26.15.1`).
- **Git** repositories only.
- **OpenCode** `2.6.6` or `2.7.0` for the agent integration (other versions
  run with all-capability confidence `assumed`).
- `pnpm` only if you build from source.

## Install

The npm name `agentkit` is currently occupied by an unrelated placeholder, so
this release is installed from a packed tarball rather than the npm registry
(see the name availability report `docs/name-availability.md` in the source
repository). From a source checkout:

```sh
pnpm install --frozen-lockfile
pnpm build
npm pack                                  # produces agentkit-0.1.0.tgz
npm install -g ./agentkit-0.1.0.tgz
agentkit --version                        # 0.1.0
```

You can also install into a prefix without touching global npm state:

```sh
npm install --prefix "$HOME/.local" ./agentkit-0.1.0.tgz
"$HOME/.local/node_modules/.bin/agentkit" --version
```

## 5-minute OpenCode quickstart

Run these inside the Git repository you want agentkit to verify. Use isolated
temporary `HOME`/`XDG_*` directories if you are trying agentkit out.

```sh
agentkit init                              # preview only; writes nothing
agentkit init --apply                      # writes .agentkit/config.yml, installs pre-commit hook, initializes store
agentkit init --agent opencode --scope project --apply
agentkit trust approve                     # real TTY prompt: approve the current check-set digest
agentkit trust agent-config list           # inspect hook/plugin config digests (optional)
agentkit trust agent-config approve git-hook:pre-commit
agentkit trust agent-config approve plugin:project
agentkit doctor                            # installation, store, trust, truthful block status, flags
agentkit doctor --live                     # prints the isolated canary plan; runs nothing
agentkit doctor --live --yes               # consented live canary against installed `opencode`
```

Notes:

- `init` never overwrites an existing `.agentkit/config.yml`; review and commit
  it. Only checks listed there ever run. Any change to the check set changes
  its digest and requires a fresh `agentkit trust approve`.
- `trust approve` and `trust agent-config approve` require a real TTY; they
  refuse non-interactively (exit 10). `trust agent-config approve` is optional
  but records your approval of the installed hook/plugin config digests, so
  later drift is flagged instead of just first-seen.
- `doctor --live --yes` needs `opencode` on `PATH`, uses an isolated scratch
  repo with temp `HOME`/`XDG` dirs, and may consume model/provider usage. It
  records a verified `BlockStatus` only when the canary proves the denied tool
  did not execute. Without it, pre-tool enforcement stays `configured-only`;
  after an OpenCode upgrade it becomes `stale` until re-verified.
- **Trust approvals are stored at the user level**, not per repo:
  `${XDG_STATE_HOME:-$HOME/.local/state}/agentkit/trust/_trust.jsonl`
  (`<stateRoot>/agentkit/trust/_trust.jsonl`). There is no migration from the
  old per-repo `_trust` location: **approvals from before `m4.1` must be
  repeated** with `agentkit trust approve` and
  `agentkit trust agent-config approve`.

## Verification and Stop-gate behavior

`.agentkit/config.yml` defines checks (`run`, `on`, `tools`, `inputs`, …) and
completion requirements. `agentkit verify [--tier edit|stop|commit]` and the
hook pipeline run only configured checks after the check-set is trusted:

- **Edit feedback** (`tool.execute.after`): after an edit/write, checks for
  the edit tier run and failures are returned to the model as `[agentkit]`
  feedback appended to the tool output. This is feedback, not a hard block.
- **Stop/completion gate** (`experimental.idle`): at turn end, unsatisfied
  completion requirements produce a bounded feedback re-prompt (`maxBlocks=2`).
  After the cap, agentkit allows the turn with `UNVERIFIED`/`loop-cap`
  findings. **The OpenCode completion gate is not a hard block** — it is a
  bounded re-prompt.
- **Commit gate** (`pre-commit` hook): `agentkit verify --tier commit` is the
  hard backstop. A failed check exits `10` (unsatisfied) and an unverified
  check set exits `20` (unverified); both deny the commit, as does a
  verify-module crash. This is a one-shot hook, not a loop.
- **Pre-tool Gate** (`tool.execute.before`, Guard v1): when installed, Guard
  evaluates bounded rules (protected paths, dangerous commands, sensitive
  reads, config tamper) before a tool runs. `doctor` reports
  `configured-only` until a matching live canary verifies the block signal on
  the installed OpenCode version, then `blocking`, and `stale` after an agent
  upgrade.
- Exit codes: `0` satisfied/ok, `10` unsatisfied/refused, `20` unverified,
  `125` internal error.

See [`docs/compat-matrix.md`](docs/compat-matrix.md) for per-version OpenCode
hook confidence.

## Uninstall

```sh
agentkit uninstall --agent opencode --scope project   # remove project plugin
agentkit uninstall --agent opencode --scope user      # if you installed at user scope
agentkit uninstall                                    # remove agentkit block from pre-commit; user hooks stay
```

`uninstall` is idempotent and leaves user-authored hooks/plugins untouched.
Remove `.agentkit/config.yml` yourself if you no longer want the repository
configuration. User-level state (logs, evidence, cached blobs, trust
approvals) lives under `${XDG_STATE_HOME:-$HOME/.local/state}/agentkit`;
delete that directory only if you want to discard the local record and trust:

```sh
rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/agentkit"
npm uninstall -g agentkit
```

## Honest limitations

- **Checks run project code unsandboxed**, including code the agent just
  wrote, with your OS permissions. Trust covers *which commands run*, not what
  they do. This is the top limitation.
- **A same-user adversary is not prevented.** Logs, ledger, salt and trust
  store can be rewritten by the same user; integrity is evidence against
  accidents and naive edits, not non-repudiation. A same-user process that
  obtains a TTY could approve trust for itself.
- **Prevention is partial.** Only actions routed through a hook that runs and
  is honored are covered; indirect execution (scripts, `make`, `bash -c`,
  shell expansion) and unhooked tools are not. A hook launch failure is
  fail-open for completion/observe unless a shell wrapper applies, and most
  agents fail open when the plugin is missing.
- **Completion is advisory.** OpenCode completion is bounded feedback
  (`maxBlocks=2`), not a hard block; rely on the Git `pre-commit` hook as the
  hard gate.
- **Evidence is bounded.** A pass is a claim about a specific tree, command
  and declared context, not correctness; undeclared tools, environment and
  installed dependency state are invisible. Snapshots are best-effort
  consistent, not atomic.
- **Redaction is best-effort**, and low-entropy declared environment values
  are guessable by anyone holding the store's salt.
- **Platform scope.** Linux is gating; macOS is untested with a non-gating CI
  job and known lock flakes; Windows is unsupported. The state directory must
  be on a local filesystem in a single PID namespace.

Full lists: [`docs/limitations.md`](docs/limitations.md) and
[`docs/threat-model.md`](docs/threat-model.md).

## Troubleshooting

### `lock-mutex-blocked` or a stuck lock

Every lock acquisition and takeover is serialized by a short-lived lock mutex.
If a process dies while holding that mutex, or a lock/mutex owner is
`ambiguous`/`foreign`, acquisition fails with `lock-mutex-blocked` (or the
related lock failure code). Hooks degrade to `audit-unavailable` (verdicts
unchanged) and `doctor` reports per-lock flags in the form `<name>:stuck-lock-mutex`,
`<name>:lock-live-held`/`<name>:lock-dead`/`<name>:lock-foreign`/
`<name>:lock-ambiguous` (and top-level flag aliases) for the affected lock
name (`_ledger`, `_trust/_trust`, or a stream name).

The only remedy is the TTY-only `agentkit log unlock`:

```sh
agentkit doctor                       # find the flagged lock name, e.g. `_ledger`
agentkit log unlock _ledger           # real TTY; prints owner records and asks to confirm
```

`log unlock` refuses without a TTY (exit 10). On confirmation it renames the
lock and any stuck mutex to `*.forced-<nonce>`, then appends a
`lock.stolen {reason: 'forced'}` record — no host or PID is stored. For a
**live** hung holder, stop that process first; agentkit never steals a live
lock automatically. The state directory must be on a local filesystem and in
a single PID namespace, and a failed filesystem probe blocks acquisitions by
design.

### Trust flags after installing or upgrading

- `trust: ... state=untrusted reason=first-seen` — run `agentkit trust approve`
  in a real TTY.
- `trust: ... reason=changed` or `trust-*` flags — the check set changed;
  review `.agentkit/config.yml` and re-approve.
- `agent-config ... reason=first-seen|changed` — inspect with
  `agentkit trust agent-config list`, then approve/revoke as appropriate.
- Approvals made before `m4.1` lived in per-repo trust streams and are
  intentionally ignored; repeat the approvals.

## Documentation

- [`docs/threat-model.md`](docs/threat-model.md) — capabilities, promises,
  non-promises, threat table and privacy.
- [`docs/limitations.md`](docs/limitations.md) — known limitations and open
  experiments derived from the specification.
- [`docs/compat-matrix.md`](docs/compat-matrix.md) — OpenCode compatibility
  and observed-vs-assumed confidence.
- [`SECURITY.md`](SECURITY.md) — how to report vulnerabilities and scope.
- [`CHANGELOG.md`](CHANGELOG.md) and [`LICENSE`](LICENSE) (MIT).
- `docs/name-availability.md` (source repository) — point-in-time
  npm/GitHub name report (no rename performed).
- [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`docs/agent/`](docs/agent/) — design
  and tool-agnostic working SSOT. Specification: `PROJECT_SPEC.md` Revision
  1.6 with errata in [`docs/SPEC_ERRATA.md`](docs/SPEC_ERRATA.md).

## Development

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm depcheck
pnpm test
pnpm build
```

Linux-only non-gating benchmark: `pnpm build && node dist/cli.js bench hook
--runs 10` (recorded in [`docs/benchmarks.md`](docs/benchmarks.md)). Tests run
in isolated temp `HOME`/`XDG`/state fixtures and never touch real agent
configs or repositories.

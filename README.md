<div align="center">

<a href="#install"><img src="docs/banner.svg" width="100%" alt="agentkit: local verification and policy for AI coding agents."></a>

**Local verification and policy for AI coding agents.**<br>
Checks what an agent changed, guards risky actions, and keeps a tamper-evident local record — offline, with no account.

[![Version](https://img.shields.io/badge/version-0.1.0-c8501e)](CHANGELOG.md)
[![License](https://img.shields.io/github/license/Achraf-Rejouan/agentkit?color=0a7d3b)](LICENSE)
[![Build](https://github.com/Achraf-Rejouan/agentkit/actions/workflows/ci.yml/badge.svg)](https://github.com/Achraf-Rejouan/agentkit/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-26.x-2370cd)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-Linux%20gating-8957e5)](docs/limitations.md)
[![Stars](https://img.shields.io/github/stars/Achraf-Rejouan/agentkit?style=flat&color=8957e5)](https://github.com/Achraf-Rejouan/agentkit/stargazers)

[**Install**](#install) &nbsp;&middot;&nbsp; [**Features**](#features) &nbsp;&middot;&nbsp; [**Quickstart**](#5-minute-opencode-quickstart) &nbsp;&middot;&nbsp; [**Verification**](#verification-and-the-stop-gate) &nbsp;&middot;&nbsp; [**Uninstall**](#uninstall) &nbsp;&middot;&nbsp; [**Troubleshooting**](#troubleshooting) &nbsp;&middot;&nbsp; [**Security**](#contact-and-security)

</div>

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Install

No public npm release yet: the unscoped name is taken by an unrelated placeholder, so the `0.1.0` release is installed from the packed tarball. See [`docs/name-availability.md`](docs/name-availability.md) for the point-in-time check (no rename was performed).

| Your computer | Status | Get agentkit |
| :--- | :--- | :--- |
| **Linux** | Gating platform | Build from source and install the tarball below |
| **macOS** | Experimental, untested, non-gating | Same tarball; try it in a temp `HOME` first |
| **Windows** | Not supported | Use Linux (WSL is untested) |

### From a source checkout

```sh
git clone https://github.com/Achraf-Rejouan/agentkit
cd agentkit
pnpm install --frozen-lockfile
pnpm build
npm pack                                  # produces agentkit-0.1.0.tgz
npm install -g ./agentkit-0.1.0.tgz
agentkit --version                        # 0.1.0
```

> [!NOTE]
> You need **Node.js 26.x** (`.nvmrc` pins `26.15.1`) and Git. `pnpm` is only needed to build from source. Repositories must be Git repositories.

You can install into a prefix without touching global npm state:

```sh
npm install --prefix "$HOME/.local" ./agentkit-0.1.0.tgz
"$HOME/.local/node_modules/.bin/agentkit" --version
```

> [!TIP]
> The OpenCode integration is recorded against OpenCode `2.6.6` and `2.7.0`; other versions run with every hook marked `assumed`. See [`docs/compat-matrix.md`](docs/compat-matrix.md).

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## What runs, and when

Agentkit wraps your normal coding loop instead of replacing it. Configure checks once in `.agentkit/config.yml`; then every hook and gate uses that same committed file.

| Moment | What agentkit does | Hard block? |
| :--- | :--- | :--- |
| **Edit or write** (`tool.execute.after`) | Runs edit-tier checks and appends `[agentkit]` failure feedback to the tool output | No — feedback to the model |
| **Turn end** (`experimental.idle`) | Re-prompts unsatisfied completion requirements (max 2), then allows with `UNVERIFIED`/`loop-cap` | No — bounded re-prompt |
| **`git commit`** (`pre-commit`) | Runs `agentkit verify --tier commit` | **Yes** — exit `10`/`20` denies the commit |
| **Before a tool** (`tool.execute.before`) | Guard v1 rules for protected paths, dangerous commands, sensitive reads and config tampering | **Yes** once a matching live canary verifies the block signal; before that `configured-only` |

- **The Git `pre-commit` hook is the hard backstop.** A failed check exits `10` (unsatisfied), an unverified check set exits `20` (unverified), and both deny the commit.
- **The OpenCode completion gate is not a hard block.** It is a bounded feedback re-prompt; after the cap agentkit allows the turn with `UNVERIFIED`/`loop-cap` findings.
- **`doctor` tells the truth about confidence.** It reports `configured-only`, `verified`, `stale` and `unknown`, and only marks OpenCode hooks `observed` for recorded versions (`2.6.6`, `2.7.0`).

<details>
<summary><b>How confidence and block status work</b></summary>
<br>

- `observed` means the hook behavior was recorded on that exact OpenCode version. `assumed` means it was not observed there.
- Pre-tool enforcement is `configured-only` until a matching `doctor --live --yes` canary records a verified `BlockStatus` proving the denied tool did not run. It becomes `blocking` after that, and `stale` after an OpenCode upgrade.
- `session.created` (`session.start`) is `assumed` on every version because it was never observed; `file.edited` is omitted.
- Exit codes: `0` satisfied/ok, `10` unsatisfied/refused, `20` unverified, `125` internal error.

See [`docs/compat-matrix.md`](docs/compat-matrix.md) for the full per-version table.

</details>

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Features

<table>
<tr>
<td width="50%" valign="top">
<b>Local evidence ledger</b><br>
Checks, snapshots, gate decisions and Guard decisions are appended to chained JSONL streams with a per-repo ledger under your user state directory. No server, cloud service or telemetry by default.
</td>
<td width="50%" valign="top">
<b>Check-set trust</b><br>
Repository-defined checks never run until you approve their exact resolved digest. Approvals are TTY-only and live at the <b>user level</b>; changing the check set requires a fresh approval.
</td>
</tr>
<tr>
<td valign="top">
<b>Guard v1</b><br>
Bounded shell-word and glob rules for protected paths, dangerous commands, sensitive reads and agent/hook config tamper detection. Diff shortcut warnings never store file contents.
</td>
<td valign="top">
<b>OpenCode + Git hooks</b><br>
A generated self-contained OpenCode plugin handles edit feedback, completion feedback-retry, session observe and pre-tool enforcement. A Git <code>pre-commit</code> hook is the hard commit gate.
</td>
</tr>
<tr>
<td valign="top">
<b>Truthful <code>doctor</code></b><br>
Reports installation, store health, lock state, trust digests and flags, with honest configured-vs-verified rows. It never claims a verified block without a matching canary record.
</td>
<td valign="top">
<b>Private by design</b><br>
Logs and state are owner-only (<code>0600</code>/<code>0700</code>). Raw prompts, transcripts, file contents and secrets are never stored by default; raw output capture is opt-in and TTL'd.
</td>
</tr>
</table>

**And also**

- **`agentkit verify [--tier edit|stop|commit]`** — run the verification pipeline manually and print the gate result
- **`agentkit evidence list|show <checkId>`** — inspect stored evidence and why it is or is not reusable
- **`agentkit policy test [file]`** — re-evaluate recorded or supplied normalized events against current Guard rules
- **`agentkit trust list|approve|revoke`** and **`trust agent-config list|approve|revoke`** — inspect and manage check-set and config approvals
- **`agentkit log verify|repair|prune|unlock`** — verify or repair local streams, prune expired data, and clear stuck locks with a TTY
- **`agentkit doctor --print-anchor`** — print the ledger head for external recording
- **`agentkit fixture record|sanitize`** and **`agentkit bench hook --runs 10`** — deliberate fixture recording and the Linux-only non-gating benchmark

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## 5-minute OpenCode quickstart

Run this inside the Git repository you want agentkit to verify. For a clean scratch repo, start with a tiny manifest so `init` has checks to suggest:

```sh
mkdir -p /tmp/agentkit-demo && cd /tmp/agentkit-demo
git init -q -b main
printf '{"name":"agentkit-demo","scripts":{"test":"node -e \\"process.exit(0)\\""}}\n' > package.json
git add . && git commit -qm "initial"
```

To try agentkit without touching your real user state, point `HOME` and the XDG directories at temporary folders first (and `unset` / close the shell afterwards):

```sh
export HOME=$(mktemp -d)
export XDG_STATE_HOME=$(mktemp -d)
export XDG_CONFIG_HOME=$(mktemp -d)
export XDG_DATA_HOME=$(mktemp -d)
```

Then run the quickstart:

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

> [!IMPORTANT]
> **Trust approvals are stored at the user level**, not per repo:
> `${XDG_STATE_HOME:-$HOME/.local/state}/agentkit/trust/_trust.jsonl`
> (`<stateRoot>/agentkit/trust/_trust.jsonl`). There is no migration from the old per-repo `_trust` location: **approvals from before `m4.1` must be repeated** with `agentkit trust approve` and `agentkit trust agent-config approve`.

Notes:

- `init` only writes `.agentkit/config.yml` when it detects a manifest (Node/JVM); if none is found it writes no config and installs only the hook/store. If a config already exists, `init` never overwrites it. Review and commit the config; only checks listed there ever run. Any change to the check set changes its digest and requires a fresh `agentkit trust approve`.
- `trust approve` and `trust agent-config approve` require a real TTY; they refuse non-interactively (exit `10`). `trust agent-config approve` is optional, but recording your approval of the installed hook/plugin config digests means later drift is flagged instead of only first-seen.
- `doctor --live --yes` needs `opencode` on `PATH`, uses an isolated scratch repo with temp `HOME`/`XDG` dirs, and may consume model/provider usage. It records a verified `BlockStatus` only when the canary proves the denied tool did not execute. Without it, pre-tool enforcement stays `configured-only`; after an OpenCode upgrade it becomes `stale` until re-verified.
- If `doctor` reports `agent-not-found` or `plugin-not-installed`, install OpenCode and run the `init --agent opencode --scope project --apply` step again.

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Verification and the Stop gate

`.agentkit/config.yml` defines checks (`run`, `on`, `tools`, `inputs`, …) and completion requirements. `agentkit verify [--tier edit|stop|commit]` and the hook pipeline run only configured checks after the check-set is trusted:

- **Edit feedback** (`tool.execute.after`): after an edit/write, checks for the edit tier run and failures are returned to the model as `[agentkit]` feedback appended to the tool output. This is feedback, not a hard block.
- **Stop/completion gate** (`experimental.idle`): at turn end, unsatisfied completion requirements produce a bounded feedback re-prompt (`maxBlocks=2`). After the cap, agentkit allows the turn with `UNVERIFIED`/`loop-cap` findings. **The OpenCode completion gate is not a hard block** — it is a bounded re-prompt.
- **Commit gate** (`pre-commit` hook): `agentkit verify --tier commit` is the hard backstop. A failed check exits `10` (unsatisfied) and an unverified check set exits `20` (unverified); both deny the commit, as does a verify-module crash. This is a one-shot hook, not a loop.
- **Pre-tool Gate** (`tool.execute.before`, Guard v1): when installed, Guard evaluates bounded rules (protected paths, dangerous commands, sensitive reads, config tamper) before a tool runs. `doctor` reports `configured-only` until a matching live canary verifies the block signal on the installed OpenCode version, then `blocking`, and `stale` after an agent upgrade.

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Uninstall

```sh
agentkit uninstall --agent opencode --scope project   # remove project plugin
agentkit uninstall --agent opencode --scope user      # if you installed at user scope
agentkit uninstall                                    # remove agentkit block from pre-commit; user hooks stay
```

`uninstall` is idempotent and leaves user-authored hooks/plugins untouched. Remove `.agentkit/config.yml` yourself if you no longer want the repository configuration. User-level state (logs, evidence, cached blobs, trust approvals) lives under `${XDG_STATE_HOME:-$HOME/.local/state}/agentkit`; delete that directory only if you want to discard the local record and trust:

```sh
rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/agentkit"
npm uninstall -g agentkit
```

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Honest limitations

> [!WARNING]
> **Checks run project code unsandboxed**, including code the agent just wrote, with your OS permissions. Trust covers *which commands run*, not what they do. This is the top limitation.

- **A same-user adversary is not prevented.** Logs, ledger, salt and trust store can be rewritten by the same user; integrity is evidence against accidents and naive edits, not non-repudiation. A same-user process that obtains a TTY could approve trust for itself.
- **Prevention is partial.** Only actions routed through a hook that runs and is honored are covered; indirect execution (scripts, `make`, `bash -c`, shell expansion) and unhooked tools are not. A hook launch failure is fail-open for completion/observe unless a shell wrapper applies, and most agents fail open when the plugin is missing.
- **Completion is advisory.** OpenCode completion is bounded feedback (`maxBlocks=2`), not a hard block; rely on the Git `pre-commit` hook as the hard gate.
- **Evidence is bounded.** A pass is a claim about a specific tree, command and declared context, not correctness; undeclared tools, environment and installed dependency state are invisible. Snapshots are best-effort consistent, not atomic.
- **Redaction is best-effort**, and low-entropy declared environment values are guessable by anyone holding the store's salt.
- **Platform scope.** Linux is gating; macOS is untested with a non-gating CI job and known lock flakes; Windows is unsupported. The state directory must be on a local filesystem in a single PID namespace.

Full lists: [`docs/limitations.md`](docs/limitations.md) and [`docs/threat-model.md`](docs/threat-model.md).

## Privacy

There is no account, no advertising, no telemetry and no network traffic by default. Everything agentkit writes stays under `${XDG_STATE_HOME:-$HOME/.local/state}/agentkit` (`<stateRoot>/agentkit`) with owner-only permissions. Raw prompts, transcripts, file contents and secrets are never stored by default; redaction is best-effort, and raw capture is opt-in per session with a 24h TTL. The store salt never appears in logs, reports or exports. See [`docs/threat-model.md`](docs/threat-model.md) for the exact never-store list and environment-digest limits.

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Troubleshooting

### `lock-mutex-blocked` or a stuck lock

Every lock acquisition and takeover is serialized by a short-lived lock mutex. If a process dies while holding that mutex, or a lock/mutex owner is `ambiguous`/`foreign`, acquisition fails with `lock-mutex-blocked` (or the related lock failure code). Hooks degrade to `audit-unavailable` (verdicts unchanged) and `doctor` reports per-lock flags in the form `<name>:stuck-lock-mutex`, `<name>:lock-live-held`/`<name>:lock-dead`/`<name>:lock-foreign`/`<name>:lock-ambiguous` (and top-level flag aliases) for the affected lock name (`_ledger`, `_trust/_trust`, or a stream name).

The only remedy is the TTY-only `agentkit log unlock`:

```sh
agentkit doctor                       # find the flagged lock name, e.g. `_ledger`
agentkit log unlock _ledger           # real TTY; prints owner records and asks to confirm
```

`log unlock` refuses without a TTY (exit `10`). On confirmation it renames the lock and any stuck mutex to `*.forced-<nonce>`, then appends a `lock.stolen {reason: 'forced'}` record — no host or PID is stored. For a **live** hung holder, stop that process first; agentkit never steals a live lock automatically. The state directory must be on a local filesystem and in a single PID namespace, and a failed filesystem probe blocks acquisitions by design.

### Trust flags after installing or upgrading

- `trust: ... state=untrusted reason=first-seen` — run `agentkit trust approve` in a real TTY.
- `trust: ... reason=changed` or `trust-*` flags — the check set changed; review `.agentkit/config.yml` and re-approve.
- `agent-config ... reason=first-seen|changed` — inspect with `agentkit trust agent-config list`, then approve/revoke as appropriate.
- Approvals made before `m4.1` lived in per-repo trust streams and are intentionally ignored; repeat the approvals.

<p align="center"><img src="docs/line.svg" width="100%" height="4" alt=""></p>

## Contact and security

[![Open an issue](https://img.shields.io/badge/GitHub-Open_an_issue-c8501e?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Achraf-Rejouan/agentkit/issues/new/choose)
[![Security policy](https://img.shields.io/badge/GitHub-Security_policy-0a7d3b?style=for-the-badge&logo=github&logoColor=white)](SECURITY.md)

A question or an idea? Open a [GitHub issue](https://github.com/Achraf-Rejouan/agentkit/issues/new/choose). Please report suspected security problems **privately** through GitHub vulnerability reporting as described in [`SECURITY.md`](SECURITY.md) — do not open a public issue with exploit details or secrets, and do not post personal contact details.

## Build from source

With Node.js 26.x and pnpm:

```sh
git clone https://github.com/Achraf-Rejouan/agentkit
cd agentkit
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm depcheck
pnpm test
pnpm build
```

Linux-only non-gating benchmark: `pnpm build && node dist/cli.js bench hook --runs 10` (recorded in [`docs/benchmarks.md`](docs/benchmarks.md)). Tests run in isolated temp `HOME`/`XDG`/state fixtures and never touch real agent configs or repositories.

## Documentation

- [`docs/threat-model.md`](docs/threat-model.md) — capabilities, promises, non-promises, threat table and privacy.
- [`docs/limitations.md`](docs/limitations.md) — known limitations and open experiments derived from the specification.
- [`docs/compat-matrix.md`](docs/compat-matrix.md) — OpenCode compatibility and observed-vs-assumed confidence.
- [`SECURITY.md`](SECURITY.md) — how to report vulnerabilities and scope.
- [`CHANGELOG.md`](CHANGELOG.md) and [`LICENSE`](LICENSE) (MIT).
- [`docs/name-availability.md`](docs/name-availability.md) — point-in-time npm/GitHub name report (no rename performed).
- [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`docs/agent/`](docs/agent/) — design and tool-agnostic working SSOT. Specification: `PROJECT_SPEC.md` Revision 1.6 with errata in [`docs/SPEC_ERRATA.md`](docs/SPEC_ERRATA.md).

## Contributing

Issues and pull requests are welcome. Start with [`AGENTS.md`](AGENTS.md) and [`ARCHITECTURE.md`](ARCHITECTURE.md); [`docs/agent/`](docs/agent/) records current state, tasks, decisions and validation. Keep changes scope-tight, add tests for behavior changes, and run the six Linux gates above before claiming completion. Report security problems [privately](SECURITY.md).

## License

[MIT](LICENSE). Release packages include the licenses of their dependencies. Built with [Node.js](https://nodejs.org), [Commander](https://github.com/tj/commander.js), [YAML](https://eemeli.org/yaml/) and [Zod](https://zod.dev).

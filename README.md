# agentkit

Local, offline-first engineering layer around AI coding agents that verifies
what agents change, enforces a small set of policies, and keeps a
tamper-evident local record. Working title; the name availability is
unverified. The frozen specification is [`PROJECT_SPEC.md`](PROJECT_SPEC.md).

## Platform support

- **Linux is the only gating platform.** CI runs the six commands
  (`install`, `typecheck`, `lint`, `depcheck`, `test`, `build`) on Ubuntu for
  every push and pull request (ADR-0003).
- **macOS is untested.** The macOS job runs only on manual
  `workflow_dispatch`, is permanently non-gating, and is known to flake
  (`lock-ambiguous` under concurrent `kill -9` stress, M1-04/M1-07). The
  `ps`-based macOS liveness identity is an experiment (E5): it may only
  confirm `live`, never `pid-reused`. Do not treat macOS as supported until
  it has a reliable runner and a green run.
- Windows is not supported.

## Status

- **M0 (foundation)** and **M1 (store)** are complete; M1 is tagged `m1`.
- **M2 (standalone verification engine)** is complete on `m2-verify` (six commands green, all §15.2 M2 test rows automated; pending user acceptance — see `docs/progress/M2.md`).

## Trust storage

Trust approvals live in the user-level `_trust` stream at
`$XDG_STATE_HOME/agentkit/trust/_trust.jsonl` (or the platform equivalent
under `Library/Application Support/agentkit` on macOS), with its own lock.
There is no migration from earlier per-repo `_trust` locations: existing
approvals are ignored and must be re-approved with `agentkit trust approve`
(check-sets, TTY required) or `agentkit trust agent-config approve`
(agent/hook config, TTY required).

## Development

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm depcheck && pnpm test && pnpm build
```

Node 26.x (`.nvmrc`), pnpm pinned via `packageManager`. Benchmarks live in
[`docs/benchmarks.md`](docs/benchmarks.md) (Linux only, non-gating).

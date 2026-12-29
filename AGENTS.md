# Agent Guide

This repository uses a **tool-agnostic, file-based single source of truth
(SSOT)**. Any supported coding agent can resume work from these files without
conversation history. There is no daemon or service: everything is Markdown
in Git.

## Read This First

Before changing anything, read in this order:

1. `AGENTS.md` (this file) — rules and collaboration contract.
2. `docs/agent/CURRENT_STATE.md` — verified current state, branch, and gates.
3. `docs/agent/TASKS.md` — active tasks, owners, and file ownership.
4. `ARCHITECTURE.md` — architectural boundaries and data flow.
5. `docs/agent/DECISIONS.md` and the relevant ADR under `docs/adr/`.
6. `docs/agent/SESSION_HANDOFF.md` — where the last session stopped.
7. `docs/agent/VALIDATION.md` — last observed validation evidence.
8. Run `git status --short` and inspect existing changes before editing.

For milestone requirements, `PROJECT_SPEC.md` is authoritative and
`MASTER_IMPLEMENTATION_PROMPT.md` is the process reference. **Never edit
either file.** Implementation truth lives in `src/` and `test/`; history and
progress live in `docs/progress/` and `docs/agent/CHANGELOG.md`.

## Multi-Agent Collaboration

Supported agents for this repository's collaboration workflow:

- **OpenCode**
- **Codex**
- **Antigravity**
- **GitHub Copilot**

Use the same file-based SSOT regardless of which agent is running. Do not
assume tool-specific state or hidden memory.

### Pre-task checklist

1. Read `AGENTS.md`, `docs/agent/CURRENT_STATE.md`, `docs/agent/TASKS.md`,
   `ARCHITECTURE.md`, relevant architecture decisions (`docs/agent/DECISIONS.md`
   and `docs/adr/`), `docs/agent/SESSION_HANDOFF.md`, and the latest
   `docs/agent/VALIDATION.md`.
2. Run `git status --short` and inspect existing uncommitted changes. Treat
   uncommitted work as someone else's work unless the task says otherwise.
3. Identify the task assigned to you in `docs/agent/TASKS.md` (or create/claim
   one using `docs/agent/templates/task.md`). Record the task ID, owner, branch,
   and worktree/branch scope before editing.
4. Avoid editing files owned by other active tasks. If a file is shared or
   ownership is unclear, record a blocker in `docs/agent/TASKS.md` rather than
   overwriting another agent's changes.
5. For parallel coding, use **separate Git worktrees** (not the same working
   tree): for example `git worktree add ../agentkit-<task> -b <task-branch>`.
   Keep each task's uncommitted work isolated in its own worktree.

### As you work

- Keep scope aligned with the assigned task; do not refactor or add
  architecture changes outside it.
- Record material progress or blockers in `docs/agent/TASKS.md`.
- Record decisions in `docs/adr/` and update `docs/agent/DECISIONS.md`; never
  silently change the architecture.
- Preserve existing documentation and uncommitted work. Do not delete or
  overwrite files you do not own.
- Never claim completion or passing tests unless you ran the relevant
  commands and recorded the result in `docs/agent/VALIDATION.md`.

### When you stop or hand off

- Update `docs/agent/TASKS.md` (task status, remaining work, blockers).
- Update `docs/agent/SESSION_HANDOFF.md` using
  `docs/agent/templates/session-handoff.md`: branch, HEAD, dirty files,
  completed work, verified commands, next action, open questions.
- Update `docs/agent/CURRENT_STATE.md` if the branch, gates, milestone state,
  or uncommitted-work summary materially changed.
- Add a `docs/agent/CHANGELOG.md` entry for user-visible or milestone changes.

### Restrictions

- Do **not** edit `PROJECT_SPEC.md` or `MASTER_IMPLEMENTATION_PROMPT.md`.
- Do **not** merge, tag, rebase, amend, force-push, or commit/push unless the
  user explicitly asks. Leave changes in the working tree or worktree.
- Verify in isolated temp `HOME`/`XDG_STATE_HOME`/`XDG_CONFIG_HOME`; never
  touch real agent configs (`~/.config/opencode`, etc.) or real repositories.
- Linux is the only gating platform; macOS is non-gating and Windows is
  unsupported. No silent test skips.
- The only dependency approved for M3 is `esbuild@0.28.2` (exact
  devDependency); do not add dependencies without a recorded decision.

## Commands and Completion Gate

Use Node 26.x and pnpm (if pnpm is not on `PATH`, prepend the local install
path used by your environment). The six required Linux commands are:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm depcheck
pnpm test
pnpm build
```

A task is not complete until the relevant commands pass, the test matrix and
progress docs are updated when applicable, and the observed results are in
`docs/agent/VALIDATION.md`. Never report "done" from memory or an earlier run.

Linux-only benchmark (non-gating):

```sh
pnpm build
node dist/cli.js bench hook --runs 10
```

## Architecture in One Paragraph

AgentKit is a local, offline-first verification and policy layer around coding
agents. `src/schema` defines pure data contracts; `src/store` owns the
append-only logs, locks, blobs, snapshots, and verified streams;
`src/modules/verify` is the verification engine (config, runner, evidence,
reuse, gate, trust, init/hook); `src/pipeline` composes deterministic hook
decisions; `src/hook` provides the dependency-free CJS bootstrap, static
fallback, and main entry; `src/adapters` holds pluggable agent adapters; and
`src/cli.ts` wires the CLI. The architecture is tool-agnostic: adapters are
the only agent-specific boundary. See `ARCHITECTURE.md` for details.

## Communication

Use clear file paths. State what was verified and how; distinguish clearly
between observed results, assumptions, and unverified plans. Record blockers
in the files above so the next agent does not depend on chat history.

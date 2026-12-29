# AgentKit SSOT (.agentkit)

This directory is the repository's tool-agnostic, file-based single source of
truth for working agents. It is plain Markdown, versioned in Git, and has no
daemon, service, or hidden state. Supported agents are OpenCode, Codex,
Antigravity, and GitHub Copilot; all use the same files.

## Authoritative Files and Read Order

| File | Authority / purpose | Read when |
|---|---|---|
| `AGENTS.md` (repo root) | Agent contract, pre-task checklist, collaboration rules, hard restrictions | Always first |
| `docs/agent/CURRENT_STATE.md` | Verified snapshot: branch, HEAD, working-tree state, milestone status, gate status | Always second |
| `docs/agent/TASKS.md` | Active/completed tasks, current owners, file ownership and blockers | Always third |
| `ARCHITECTURE.md` (repo root) | Stable architecture, layers, data flow, invariants | Before design/implementation |
| `docs/agent/DECISIONS.md` | Decision index and pointers to authoritative ADRs | Before choosing/reversing design |
| `docs/adr/*.md` | Authoritative decision records (ADR-0005 is current M3) | For decisions in scope |
| `docs/agent/SESSION_HANDOFF.md` | Last session's stopping point and next action | When resuming or stopping |
| `docs/agent/VALIDATION.md` | Dated record of commands actually run and their results | Before claiming completion |
| `docs/agent/CHANGELOG.md` | Human-readable milestone/feature history | When reviewing changes |
| `docs/agent/templates/` | Templates for tasks, handoffs, validation entries | When creating new entries |
| `docs/progress/` | Per-milestone progress and test matrices | When working a milestone |
| `docs/UNRESOLVED.md` | Open issues, spec errata, waivers, deferred scope | When encountering gaps |
| `docs/benchmarks.md` | Recorded Linux-only non-gating benchmarks | When reporting performance |
| `PROJECT_SPEC.md` | Frozen requirements (read-only; never edit) | For requirement truth |
| `MASTER_IMPLEMENTATION_PROMPT.md` | Process reference (read-only; never edit) | For milestone process |

`src/` and `test/` are the implementation truth. If the SSOT disagrees with
the code or a freshly run command, report the discrepancy in
`docs/agent/TASKS.md` and fix the SSOT; do not silently rewrite the spec.

## Update Rules (No Hidden State)

- **Every session start:** read the files above, run `git status --short`,
  inspect uncommitted changes. Claim or identify the task in `TASKS.md`.
- **During work:** record material progress/blockers in `TASKS.md`; add an ADR
  for architecture decisions and update `DECISIONS.md`; do not edit files
  owned by other active tasks.
- **Before stopping:** update `TASKS.md`, `SESSION_HANDOFF.md`, and
  `CURRENT_STATE.md` if state/branch/gates changed; update `VALIDATION.md`
  only with commands actually run; add a `CHANGELOG.md` entry for user-visible
  or milestone changes.
- **Parallel agents:** use separate Git worktrees per task/branch, never the
  same working tree. Record task/branch/worktree in `TASKS.md`.
- **No false completion:** "done" requires passing relevant gates, updated
  tests/docs, and a validation log entry.
- **No commits/pushes** unless the user explicitly requests them.

## Intentional Non-Duplication

This SSOT does not restate the full `PROJECT_SPEC.md`, the ADR details, or
milestone test matrices. It points to them, records current operational
state, and captures agent workflow rules so a new session can resume without
conversation history.

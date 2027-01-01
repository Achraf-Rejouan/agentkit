# Known limitations

This document faithfully lists the known limitations from
`PROJECT_SPEC.md` §18.1 (Revision 1.6) and the open experiments from §18.2.
Nothing here is softened: these are properties of the `0.1.0` design.

## Known limitations

1. **Checks execute project code unsandboxed.** They run including
   agent-written code with the user's permissions. Trust covers which commands
   run, not what they do. This is the top limitation.
2. **A same-user adversary can rewrite everything.** Logs, ledger, salt and
   trust store are user-writable; integrity features give evidence of
   accidents and naive edits only, not non-repudiation. A same-user agent that
   obtains a TTY could approve trust for itself.
3. **Prevention covers only hooked actions.** Indirect execution and unhooked
   tools are not covered; hook commands that cannot start fail open unless a
   shell wrapper applies.
4. **Evidence is a bounded claim.** It is about a tree, a command and declared
   context, not correctness; undeclared tools, environment variables and
   installed dependency state are invisible.
5. **Snapshots are best-effort consistent, not atomic.** Specific undetected
   cases are listed in specification §7.5.
6. **Some content is outside identity.** Submodule and nested-repo contents,
   ignored files and sparse checkouts are outside identity.
7. **Redaction is best-effort.** Low-entropy declared environment variable
   digests are guessable by anyone holding the store's salt.
8. **Hook launch failures can fail open.** If the hook command cannot start
   and no shell wrapper applies, most agents (including OpenCode plugin
   launches) fail open; `doctor` states this.
9. **Moving a repository resets its store, cache and trust approvals** because
   the store is keyed by the repository identity.
10. **Platform scope:** Linux and macOS only, Git repositories only. Linux is
    the only gating platform; macOS testing is manual/non-gating and known to
    flake; Windows is unsupported.
11. **Ledger tail truncation is undetectable.**
12. **Lock acquisition fails rather than stealing** when ownership is live,
    foreign or ambiguous. Details:
    - POSIX has no compare-and-rename, so mutual exclusion is conditional on
      sound liveness classification, the mutex serializing every creation and
      takeover of the lock path, and local rename semantics. Misclassified
      liveness can allow overlap that is detected but not prevented.
    - Every acquisition goes through the lock mutex. If a process dies while
      holding it (a millisecond window), all acquisitions of that lock name
      fail with `lock-mutex-blocked` until `agentkit log unlock`. Hooks
      degrade to `audit-unavailable` and verdicts are unchanged.
    - If the filesystem probe fails, no mutual exclusion is available and
      every acquisition aborts.
    - Zombie owners count as live. `kill(pid, 0)` returning `ESRCH` means the
      owner is `dead` on every platform, macOS included (`P`: takeover; `M`:
      `lock-mutex-blocked`, never taken over). On macOS, a reused PID or an
      unreadable/unparseable `ps` identity is `ambiguous`, is never taken over
      automatically, and needs `log unlock`. Linux owners with an unreadable
      `/proc` identity are likewise `ambiguous`.
    - The state directory must be on a local filesystem and a single PID
      namespace. A hung live holder degrades hooks to `audit-unavailable`
      until it is stopped (`log unlock` for foreign or ambiguous locks).
13. **Unclassified completion events are denied on every invocation.** For
    example after an agent upgrade without re-running `init`, the bootstrap
    cannot classify the event; agents with a block cap eventually proceed, and
    `doctor` reports unresolved invocations.
14. **Wrapper-only launch failures always block gate events**, including
    reads, because the failure has no classification; the low-risk exception
    exists only inside the running bootstrap.

## Additional release facts

- **OpenCode completion gate is not a hard block.** It is a bounded
  feedback-retry (`maxBlocks=2`, then allows with `UNVERIFIED`/`loop-cap`);
  the Git `pre-commit` hook is the hard backstop. See
  [`docs/compat-matrix.md`](compat-matrix.md).
- **Capability confidence is version-specific.** Only recorded hooks on
  OpenCode `2.6.6` and `2.7.0` are `observed`; `session.created` and
  unrecorded versions are `assumed`. `file.edited` is omitted. Pre-tool
  enforcement is `configured-only` until a matching live canary records a
  verified `BlockStatus`, then `blocking`, and becomes `stale` after an agent
  version change.
- **Trust approvals are user-level and were not migrated.** Approvals from
  before `m4.1` in the old per-repo `_trust` location are ignored and must be
  repeated (`agentkit trust approve`, `agentkit trust agent-config approve`).
- **Permission implication:** commit gates deny `unverified` results as well
  as failed checks (specification §12.3 / errata E8).

## Open experiments (specification §18.2)

These are the open questions allowed to change decisions; they are not settled
guarantees:

| # | Experiment | Decides |
|---|---|---|
| E1 | Hook cold-start latency on modest hardware | Whether the hook entry stays in Node or becomes a small compiled binary |
| E2 | **Closed:** OpenCode cannot enforce a hard block at completion; bounded feedback-retry plus Git pre-commit backstop; Cursor not selected for M3 | — |
| E3 | Codex/Gemini behavior per version (events, `ask` degradation, timeouts) | Post-V1 adapters |
| E4 | Snapshot cost on the largest repo | Whether a persistent stat cache is added |
| E5 | Reliability of the macOS `ps`-based process identity, lock timeouts and contention | Whether macOS may ever produce `pid-reused` (requires a spec amendment); timeout tuning |
| E6 | Scoped freshness vs whole-tree cache-hit rates | Whether scoping is added |
| E7 | Hook-timeout behavior per agent version | Guard budget and deadline |
| E8 | Installed-dependency state as `extraInputs` | Execution-key coverage |
| E9 | Worker-thread isolation cost vs sync-hang risk in Guard | Whether Guard runs in a terminable worker |
| E10 | Report size vs agent fix rate | Default report budget |
| E11 | `runsViaShell` and the exit-wrapper per agent | Wrapper availability |
| E12 | Ledger growth and rotation | Rotation design if the ledger exceeds 50 MB |
| E13 | Default deny for unparseable gate events across agent updates | Whether `onUnparseable` default stays `deny` |
| E14 | Check sandboxing feasibility | Post-V1 mitigation for limitation 1 |

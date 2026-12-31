# Current State

Last updated: 2026-12-31

## Repository / Branch

- **Branch:** `m4-fixes` from `main` @ `2c2f62c`; audit-fixes round T1–T7
  complete and pushed to `origin/m4-fixes` (`0576e1c` claim/T7 backlog,
  `ae3879a` T1 privacy, `b063971` T2 trust location, `0fc1be1` state docs,
  `9e7511c` T3 bounded glob, `e6c45f9` T4 staged/worktree path list,
  `b3c93a4` T5 v2.7.0 capability confidence, `c603a66` T6 errata E7/E8 +
  tests, plus final gate/SSOT docs commit).
- **Main:** `main` @ `2c2f62c` (tag `m4` @ `51e7d64`), pushed.
- **Base:** `main` previously @ `10fe3f4` (tag `m3`)
- **M4 commits merged into `main`:** `504fc21` (Guard v1 implementation),
  `a1ea238` (M4 tests), `45d5342` (M4 docs/manual acceptance/SSOT), `4ea56ef`
  (final M4 hashes), `1afe425` (pre-acceptance hardening code/tests), `1da1d8a`
  (errata consolidation), `7c81982` (M3 manual acceptance docs), `51e7d64`
  (`docs: spec errata rev 1.5`, tag `m4`).
- **Working tree:** clean on `m4-fixes`; T1–T7 committed, six Linux gates
  green, audit mutations 12/12 caught. No merge/tag performed for `m4-fixes`
  (branch pushed only).

## Milestone State

| Milestone | State | Evidence |
|---|---|---|
| M0 Foundation | Complete (tag `m0`) | `docs/progress/M1.md` baseline; ADR-0001 |
| M1 Store | Complete (tag `m1`) | `docs/progress/M1.md`, `docs/adr/0002` |
| M2 Verification engine | Complete (tag `m2`) | `docs/progress/M2.md`, `docs/adr/0004` |
| M3 Hook path + OpenCode adapter | Complete (tag `m3` @ `10fe3f4`); manual acceptance observed on real OpenCode `v2.7.0` (scripted local mock provider) | `docs/progress/M3.md`, ADR-0005; matrix all `done`; `docs/M3-manual-acceptance.md` |
| M4 Guard v1 | Complete, merged to `main` and tagged `m4` (`51e7d64`) | `docs/progress/M4.md`, `docs/adr/0006-m4-guard.md`, `docs/progress/M4-test-matrix.md`, `docs/M4-manual-acceptance.md`, `docs/SPEC_ERRATA.md` |
| M4 audit fixes T1–T7 | Complete on branch `m4-fixes`, pushed; not merged/tagged | `docs/adr/0007-m4-fixes.md`, `docs/progress/M4-fixes.md`, `docs/progress/M4-test-matrix.md` (audit rows `done`) |

## M4 Implementation Summary

- Guard modules under `src/modules/guard/`: small shell-word parser (64 KB
  cap, fail-closed), exact/glob linear-time built-in rules for protected
  paths, dangerous commands and sensitive reads, default/strict profiles,
  decision/degradation helpers, `policy test`, trust decisions, tamper
  subjects, diff shortcut detection (warn default, no file contents), and
  persisted BlockStatus.
- Agent-config trust: `trust agent-config list|approve|revoke`; approval is
  real-TTY-only (non-TTY exit 10), changed digest becomes `untrusted:
  changed`, tampered `_trust` chain detected; hooks never prompt.
- OpenCode pre-tool: generated plugin subscribes `tool.execute.before`, deny
  throws a short `Error`, launch failure/timeout/malformed fails closed for
  gate; planner reports pre-tool `blocking` only with matching verified
  BlockStatus, else `configured`; reinstall preview shows the subscription.
- Live canary: `doctor --live` prints consent plan and exits 0; `--live --yes`
  runs `opencode run` in an isolated `/tmp` scratch repo with project plugin
  and temp HOME/XDG/state/config. Verified requires marker absent AND denial
  text; marker present records `configured-only` + `commandRan` and fails
  prominently (exit 10). Real canary observed on installed OpenCode v2.7.0:
  `verified ... marker=absent denialText=yes exitCode=0`; doctor then reported
  `truth=verified; blocking=blocking`.
- Doctor/truth: four provenance labels, configured-vs-verified rows per
  agent/event class, stale after version change, agent-config drift lines/
  flags, `--print-anchor` from ledger head.
- Hardened Git helper adds only `cat-file blob <oid>`: oid validated as
  exactly 40 or 64 lowercase hex before spawning; leading `-`, whitespace/NUL,
  `--batch`/`--batch-check`/`--filters`/`--textconv`/`-p`/`-t`, extra args,
  non-blob commands and tree/commit/tag oids refused; clean-filter/textconv
  sentinels never run via `cat-file`.
- Follow-up hardening: whole-store recursive grep in U4 proves shortcut
  detection never stores file contents or added lines in logs, evidence,
  reports or any state record. `docs/SPEC_ERRATA.md` consolidates all
  spec errata E1–E6 with exact section/current/replacement text. Revision 1.4
  applied E1–E3; Revision 1.5 applied E4–E6 (`PROJECT_SPEC.md` and
  `MASTER_IMPLEMENTATION_PROMPT.md` amended with explicit user authorization).
- Additive schema fields per M4-02 (`Strength.configured`,
  `EventSupport.verified`, `AgentEnv.blockStatus`, `Decision.needsApproval`,
  `BlockStatus.commandRan`/`reason`).

## Verification Snapshot

See `docs/agent/VALIDATION.md` (2026-12-31 M4 audit fixes entry; 2026-12-30
entries for M4/M3). Observed on `m4-fixes` at `c603a66` (+ final docs commit):
Linux `7.3.11-arch1-2`, Node `v26.15.1`, pnpm `v12.30.1`:
`pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`,
`pnpm depcheck` (86 modules / 423 dependencies, no violations),
`pnpm test` (**77 files / 603 tests passed**), `pnpm build` — all exit 0.
Mutations: audit fixes **12 planned / 12 run / 12 caught** (T1-M1..T6-M2);
historical M4 **19/19** (12 M1–M12 + 7 H1–H7). Real OpenCode v2.7.0 manual
acceptance and canary recorded (2026-12-30); E7/E8 proposed errata not applied.

## Constraints / Active Deferred Items

- `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` were edited only for
  the explicitly authorized Revision 1.5 errata (`docs: spec errata rev 1.5`);
  E4–E6 applied, E1–E3 carried from Revision 1.4.
- `m4-guard` merged to `main` (fast-forward to `51e7d64`), tag `m4` created and
  pushed; `m4-fixes` pushed to `origin/m4-fixes` only (not merged or tagged).
- Open items: `docs/UNRESOLVED.md` M1-09 (`partialPaths` semantics) remains
  open; M4-FIX-E7/E8 are **proposed** spec errata (E7/E8 in
  `docs/SPEC_ERRATA.md`, spec frozen/untouched; implementation/tests conform).
  M1-10 closed by T4; M4-04 and M3-01 closed by T5: OpenCode `2.6.6`/`2.7.0`
  mark exactly the three recorded hooks observed; `session.created` and
  unrecorded versions stay assumed. M3-03, M4-01, M4-03 closed.
- Backlog: `M4-FIX-PM-SCRIPTS` todo (post-V1 package-manager script-body
  inspection); `M4-FIX-TRUST-TTY` won't-fix (library-side trust-append TTY;
  same-user limitation).
- Tests remain isolated to temp HOME/XDG/state/repos; no new dependencies.

## Next Action

- `m4-fixes` is ready for maintainer review and ff-only merge into `main`;
  no merge or tag was performed in this session. See final report for exact
  commands.

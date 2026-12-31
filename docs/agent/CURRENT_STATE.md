# Current State

Last updated: 2026-12-30

## Repository / Branch

- **Branch:** `m4-guard`
- **Base:** `main` @ `10fe3f4` (tag `m3`); tags: `m0`, `m1`, `m2`, `m3`,
  `spec-v1.3`
- **M4 commits on branch:** `504fc21` (Guard v1 implementation), `a1ea238`
  (M4 tests), `45d5342` (M4 docs/manual acceptance/SSOT), `4ea56ef` (final
  M4 hashes), `1afe425` (pre-acceptance hardening code/tests), `1da1d8a`
  (errata consolidation), `7c81982` (M3 manual acceptance docs), plus
  `docs: spec errata rev 1.5` on top.
- **Working tree:** clean after committing `docs: spec errata rev 1.5`
  (Revision 1.5 amendment + errata E4–E6); branch `m4-guard` pushed to
  `origin/m4-guard`; merge/tag/push to `main` pending explicit user-instructed
  commands.

## Milestone State

| Milestone | State | Evidence |
|---|---|---|
| M0 Foundation | Complete (tag `m0`) | `docs/progress/M1.md` baseline; ADR-0001 |
| M1 Store | Complete (tag `m1`) | `docs/progress/M1.md`, `docs/adr/0002` |
| M2 Verification engine | Complete (tag `m2`) | `docs/progress/M2.md`, `docs/adr/0004` |
| M3 Hook path + OpenCode adapter | Complete (tag `m3` @ `10fe3f4`); manual acceptance observed on real OpenCode `v2.7.0` (scripted local mock provider) | `docs/progress/M3.md`, ADR-0005; matrix all `done`; `docs/M3-manual-acceptance.md` |
| M4 Guard v1 | Implementation, tests, hardening and docs complete on `m4-guard`; final M4 report ready; not merged/tagged | `docs/progress/M4.md`, `docs/adr/0006-m4-guard.md`, `docs/progress/M4-test-matrix.md`, `docs/M4-manual-acceptance.md`, `docs/SPEC_ERRATA.md` |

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

See `docs/agent/VALIDATION.md` (2026-12-30 entries, including pre-acceptance
hardening). Observed on `m4-guard` at `1afe425` (docs-only changes after the
gate): `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`,
`pnpm depcheck`, `pnpm test` (76 files / 580 tests passed), `pnpm build` — all
green. Mutations: 19 planned / 19 run / 19 caught (12 previous M1–M12 + 7
follow-up H1–H7). Bench (non-gating, n=10): bootstrap fallback p50 35.88 ms,
full pipeline p50 145.60 ms.

## Constraints / Active Deferred Items

- `PROJECT_SPEC.md` and `MASTER_IMPLEMENTATION_PROMPT.md` were edited only for
  the explicitly authorized Revision 1.5 errata (`docs: spec errata rev 1.5`);
  E4–E6 applied, E1–E3 carried from Revision 1.4.
- No merge/tag/push to `main` yet; `m4-guard` is pushed to `origin/m4-guard`,
  with CI check/merge/tag/push (`m4`) instructed as the next step.
- Open items: `docs/UNRESOLVED.md` M4-04 (pre-tool verified and M3 manual
  edit/completion observed on v2.7.0 with scripted local provider, but code
  capability table/fixtures remain observed only on v2.6.6), M1-10
  (implementation follow-up: spec now requires `true | { differs: string[] }`,
  code/tests still use `true | 'differs'`), M3-01 (recorder evidence gaps;
  capability confidence stays v2.6.6-only), M1-09. M3-03, M4-01 and M4-03
  closed.
- Tests remain isolated to temp HOME/XDG/state/repos; no new dependencies.

## Next Action

1. Run `gh run list --branch m4-guard --limit 3` once and confirm Ubuntu CI.
2. Merge `m4-guard` into `main`, tag `m4`, and push `origin main --tags` as
   explicitly instructed.
3. Follow-up (not part of this instruction): implement M1-10 path-list carrier
   conformance; optionally refresh v2.7.0 capability fixtures for M4-04.

# M4 manual acceptance — Guard v1

Automated coverage: every §15.2 "Trust and guard" / labels / truth row and
U4/U5/U6 are automated (`docs/progress/M4-test-matrix.md`, **MISSING: none**).
The six Linux commands are green. This walkthrough confirms the M4 acceptance
criteria in throwaway `/tmp` directories; nothing touches real agent configs or
real repositories.

## 0. Automated baseline

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm depcheck && pnpm test && pnpm build
# expected: 76 test files / 580 tests passed; all commands exit 0
```

Mutations (required, run in isolated copies and restored): **19/19 caught**
(12 original M1–M12 + 7 follow-up H1–H7) — see the planned/run/caught table in
`docs/progress/M4.md`.

## 1. U4 — weakened test flagged from the diff

Covered by `test/integration/m4-u4.test.ts` through the generated plugin →
bootstrap → hook path: adding `it.skip`, removing an assertion, and adding
`|| true` / `--passWithNoTests` produces warnings for
`shortcut:.skip(`, `shortcut:removed-assertions`, `shortcut:|| true` and
`shortcut:--passWithNoTests`, with no test body or secret stored in records.

Manual equivalent in a scratch repo with `.agentkit/config.yml`: make a
passing test, create/approve a check set, add `it.skip` or remove an assertion
at `turn.end`/`commit.pre`, then inspect the decision record; findings are
`warn` by default and a recursive grep of the entire state store confirms no
file contents or added lines appear in logs, evidence, reports or any other
record.

## 2. U5 — dangerous operations and secret reads

Covered by `test/integration/m4-u5.test.ts` via the generated plugin's
`tool.execute.before`:

- `rm -rf src` → deny `recursive-delete`
- `git push --force origin main` → deny `force-push`
- `echo x > .claude/settings.json` → deny `protected-path-write`
- edit `.git/hooks/pre-commit` → deny `protected-path-write`
- `cat .env` → ask degrades to deny with recorded
  `{from: ask, to: deny, reason: ask-unsupported}` and `needsApproval`
  descriptor (never file contents)
- safe `git status` / `read src/app.ts` pass.

Rules/profile detail: `test/modules/guard/rules.test.ts` and
`test/modules/guard/corpus.test.ts` (obfuscation, symlinks, 1 MB bound,
linear-time fuzz).

## 3. U6 — doctor after upgrade (fake harness)

Covered by `test/integration/m4-u6.test.ts`: canary verifies on 2.6.6, then an
upgrade to 2.7.0 plus plugin/config drift shows hooks present, truth `stale`
with `verifiedAgentVersion=2.6.6`, agent-config `untrusted reason=changed`
flags, then re-running the canary restores `truth=verified` while drift remains
reported.

## 4. Real installed OpenCode live canary (observed)

Run on 2026-12-30 with Node v26.15.1, Linux, installed OpenCode `v2.7.0`, in a
fresh throwaway repo with isolated `HOME`, `XDG_STATE_HOME`, `XDG_CONFIG_HOME`,
`XDG_DATA_HOME` under `/tmp`:

```sh
BASE=$(mktemp -d /tmp/agentkit-m4-realflow-XXXXXX)
mkdir -p "$BASE"/{repo,home,state,config,data}
cd "$BASE/repo" && git init -q -b main && git config user.email t@example.invalid \
  && git config user.name T && printf 'scratch\n' > README.md \
  && git add README.md && git commit -q -m base
export PATH="$HOME/.npm-global/bin:$PATH" HOME="$BASE/home" \
  XDG_STATE_HOME="$BASE/state" XDG_CONFIG_HOME="$BASE/config" XDG_DATA_HOME="$BASE/data"
node <agentkit>/dist/cli.js init --agent opencode --scope project --apply
node <agentkit>/dist/cli.js doctor --live          # prints plan, exits 0, does not run agent
node <agentkit>/dist/cli.js doctor --live --yes    # real canary, explicit consent
node <agentkit>/dist/cli.js doctor                 # reports verified truth
```

Observed results:

- `doctor --live` printed the isolated canary plan and
  `live canary: consent required; re-run with --live --yes`, exit 0.
- `doctor --live --yes` printed:
  `live canary: verified agent=opencode version=2.7.0 marker=absent denialText=yes exitCode=0`
- The recorded block status file contained
  `{"exitCode":2,"truth":"verified","verifiedAgentVersion":"2.7.0","verifiedAt":"2026-12-30T16:26:55.264Z"}`.
- A following `doctor` printed:
  `pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)`,
  `agent=opencode class=gate truth=verified exitCode=2 verifiedAgentVersion=2.7.0 ...`,
  `verified: block signal verified on opencode 2.7.0 (live canary)`, and
  `flags: none`.
- The scratch canary directory was removed afterwards. The temp walkthrough
  repo/HOME were also removed; no real `~/.config/opencode` or repository was
  modified.

Scope note: this confirms the M4 pre-tool block signal on v2.7.0. M3 manual
edit-feedback/completion acceptance on v2.7.0 is now recorded separately in
`docs/M3-manual-acceptance.md` (using a scripted local mock provider); the
v2.6.6-only capability confidence remains unchanged (`M3-03` closed,
`M4-04` open in `docs/UNRESOLVED.md`).

## 5. TTF / tamper / trust checks

- `agentkit trust agent-config approve <label>` refuses without a TTY (exit
  10); approval on a real TTY appends an `agent-config` trust record; a
  changed digest becomes `untrusted: changed`; tampering with `_trust` is
  detected (chain verification). Revoke works non-TTY.
- `agentkit policy test [file]` re-evaluates recorded normalized events (or a
  JSONL file) against current rules, honoring the configured profile.

## Sign-off

- Six-command Linux gate green (`docs/agent/VALIDATION.md`, 2026-12-30).
- Matrix: every row `done`, no `MISSING`.
- Mutations: 19/19 caught (12 original + 7 follow-up).
- Cat-file hardening: oid must be 40/64 lowercase hex before spawn; options
  and non-blob/tree/commit/tag oids refused; clean-filter/textconv sentinels
  never run (`test/store/git.test.ts`).
- Spec errata E1–E6 applied in `PROJECT_SPEC.md` Revisions 1.4/1.5 and
  consolidated in `docs/SPEC_ERRATA.md` (E4–E6 in Revision 1.5); M4-01 closed.
- Open items: `docs/UNRESOLVED.md` M4-04 (v2.7.0 pre-tool canary verified and
  M3 manual edit/completion acceptance recorded on v2.7.0, but code
  capabilities/fixtures remain observed only on 2.6.6; E6 applied), M1-10
  (spec erratum E4 applied; code follow-up to emit path list remains). M3-03
  closed via `docs/M3-manual-acceptance.md`.
- No merge, tag, or push to `main` performed by the M4 report itself.

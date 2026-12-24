# M2 manual acceptance — standalone verification engine

Automated coverage: every §15.2 M2 test row is automated (see
`docs/progress/M2-test-matrix.md`, **MISSING: none**) and the six commands are
green on Linux. This walkthrough lets a human confirm the milestone's
"Done when" (MASTER §4 M2, spec §17) in a throwaway repository. Nothing here
touches your real configuration or repositories; everything happens under
`/tmp`.

## 0. Automated baseline

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm depcheck && pnpm test && pnpm build
# expected: 437 passed / 0 todo / 43 files; all commands exit 0
```

## 1. Fresh sample repo + init (pure plan, then apply)

```sh
REPO=$(mktemp -d /tmp/agentkit-m2-XXXX)/repo
mkdir -p "$REPO" && cd "$REPO" && git init -q -b main
cat > package.json <<'JSON'
{ "name": "sample", "scripts": { "test": "node --test test/app.test.mjs" } }
JSON
mkdir -p test && cat > test/app.test.mjs <<'JS'
import { test } from 'node:test';
import assert from 'node:assert/strict';
test('ok', () => assert.equal(1 + 1, 2));
JS
git add -A && git commit -q -m init

node <agentkit>/.test-build/src/cli.js init          # preview only — writes nothing
node <agentkit>/.test-build/src/cli.js init --apply  # writes config? (no: suggestions), installs hook, inits store
```

Expected: the plan lists the suggested `test` check from `package.json`
(Node detection), `+ install pre-commit hook`, `+ initialize store`;
`--apply` prints `init applied: config=… hook=install store=initialized`.
Re-running prints `hook=already` and changes nothing.

## 2. Trust (TOFU, TTY-only approval)

```sh
node <agentkit>/.test-build/src/cli.js trust list      # decision: untrusted (first-seen)
node <agentkit>/.test-build/src/cli.js verify          # exit 20, runs NOTHING (§10.2)
node <agentkit>/.test-build/src/cli.js trust approve   # refuses without a TTY (exit 10)
script -qec 'node <agentkit>/.test-build/src/cli.js trust approve' /dev/null   # real TTY → y
node <agentkit>/.test-build/src/cli.js trust list      # decision: trusted (recordSeq=…)
```

Edit `.agentkit/config.yml` (change the `test` run) and run `trust list`
again → `untrusted (changed previous=…)`; the old approval never covers the
new digest. `trust revoke` (no TTY needed — revocation only reduces trust)
flips back to `untrusted (revoked)`.

## 3. verify: run → reuse → invalidate (U7 + U3 report)

```sh
CLI="node <agentkit>/.test-build/src/cli.js"
$CLI trust approve >/dev/null 2>&1 || true   # re-approve after your config edit
$CLI verify --tier commit    # gate: verdict=satisfied ; check test: source=ran status=passed  → exit 0
$CLI verify --tier commit    # check test: source=reused (no new check.result records)        → exit 0
$CLI evidence list           # disposition=fresh, reusable
echo '// touched' >> test/app.test.mjs
$CLI evidence list           # disposition=stale reason=compatibility:stale-tree
$CLI verify --tier commit    # re-runs (stale), satisfied again
```

For the report content of U3: a check with `on: [edit]` run at
`--tier commit` reports `source=not-run reason=policy:missing`; a failing
check reports `status=failed reason=policy:failed` (exit 10); a check whose
binary is missing reports `status=error reason=quality:no-verdict`.

## 4. Pre-commit hook

```sh
git add -A && git commit -m 'lands'    # hook runs `agentkit verify --tier commit`
# with an untrusted check set the commit is blocked (exit 20, nothing ran);
# with a failing check it is blocked (exit 10, verdict=unsatisfied);
# with passing checks it lands (verdict=satisfied).
node <agentkit>/.test-build/src/cli.js uninstall    # removes only the agentkit block
```

A pre-existing user hook without the agentkit marker is **refused**, never
clobbered (ADR-0004 D6).

## 5. Privacy spot-check (§13.5)

```sh
grep -RIlE '/home/|/Users/|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+' \
  "${XDG_STATE_HOME:-$HOME/.local/state}/agentkit" || echo 'no paths/usernames/emails in store'
```

Expected: `no paths/usernames/emails in store` (the automated equivalent is
M2-CP-1/CP-2, which greps the whole store after a full run with a planted
secret canary).

## 6. Second sample repo (JVM)

Same flow with a JVM fixture: `src/Main.java` plus
`checks: { java: { run: [java, src/Main.java], tools: [java] } }` — first
`verify` runs (`source=ran`), second reuses (`source=reused`), hook gates a
real commit. Automated as `test/integration/u7-jvm.test.ts` (the Node/TS
counterpart is `u7-node.test.ts`); both run fully offline.

---

Acceptance sign-off: all six commands green, every matrix row **done**,
mutations caught (Phase A 5/5, B 5/5, C 9/9, D 5/5), UNRESOLVED entries
listed in `docs/UNRESOLVED.md` (M2-01, M2-02 — both non-blocking and
documented). No merge, tag or push to `main` is performed by the M2 report.

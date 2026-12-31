import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  countCheckResults,
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

const ONLY_PASS = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const WITH_TIER_SKIP = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
  edit-only:
    run: [node, -e, process.exit(0)]
    tools: [node]
    on: [edit]
requirements:
  completion:
    - { check: ok, minCoverage: full }
    - { check: edit-only, minCoverage: full }
`;

const WITH_FAILURES = `version: 1
checks:
  bad:
    run: [node, -e, process.exit(1)]
    tools: [node]
  boom:
    run: [definitely-missing-binary-xyz]
requirements:
  completion:
    - { check: bad, minCoverage: full }
    - { check: boom, minCoverage: full }
`;

async function approve(fx: CliFixture): Promise<void> {
  const config = loadConfig(fx.repoDir);
  await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
    v: 1,
    subject: {
      kind: 'check-set',
      repoId: fx.repoId,
      digest: checkSetDigest(config.checks),
    },
    decision: 'approved',
    at: '2026-12-24T10:00:00.000Z',
    via: 'tty-prompt',
  });
}

describe('agentkit verify (spec §14, §10.2; M2-R-3 report content)', () => {
  it('M2-R-3: untrusted verify runs nothing and exits 20 (§10.2 non-interactive)', () => {
    const fx = makeCliFixture('verify-cli-untrusted-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    const result = runCli(fx, ['verify', '--tier', 'commit']);
    expect(result.status).toBe(20);
    expect(result.stdout).toContain('trust: untrusted (first-seen)');
    expect(result.stdout).toContain('gate: verdict=unverified');
    expect(result.stdout).toContain('check ok: source=not-run');
    expect(result.stdout).toContain('reason=policy:missing');
    expect(countCheckResults(fx)).toBe(0); // nothing ran (§10.2)
  });

  it('M2-R-3: a satisfied gate exits 0 and reports the check that ran', async () => {
    const fx = makeCliFixture('verify-cli-ok-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    await approve(fx);
    const result = runCli(fx, ['verify', '--tier', 'commit']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('gate: verdict=satisfied');
    expect(result.stdout).toContain('check ok: source=ran status=passed');
    expect(countCheckResults(fx)).toBe(1);
  }, 60_000);

  it('M1-10: verify --tier commit reports staged/worktree differences with exact paths', async () => {
    const fx = makeCliFixture('verify-cli-staged-', {
      files: { '.agentkit/config.yml': ONLY_PASS, 'a.txt': 'one\n', 'b.txt': 'two\n' },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);
    writeFileSync(path.join(fx.repoDir, 'b.txt'), 'two worktree\n');
    writeFileSync(path.join(fx.repoDir, 'a.txt'), 'one worktree\n');
    const result = runCli(fx, ['verify', '--tier', 'commit']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('staged-worktree: differs');
    expect(result.stdout).toContain('working tree');
    expect(result.stdout).toContain('paths=a.txt,b.txt');
  }, 60_000);

  it('M2-R-3: a tier-skipped check is reported as not-run with reason', async () => {
    const fx = makeCliFixture('verify-cli-skip-', {
      files: { '.agentkit/config.yml': WITH_TIER_SKIP },
    });
    await approve(fx);
    const result = runCli(fx, ['verify', '--tier', 'commit']);
    // `edit-only` never runs at commit → requirement missing ⇒ unverified.
    expect(result.status).toBe(20);
    expect(result.stdout).toContain('check edit-only: source=not-run');
    expect(result.stdout).toContain('reason=policy:missing');
    expect(result.stdout).toContain('check ok: source=ran status=passed');
  }, 60_000);

  it('M2-R-3: errored and failed checks report status and reasons (exit 10 on failure)', async () => {
    const fx = makeCliFixture('verify-cli-fail-', {
      files: { '.agentkit/config.yml': WITH_FAILURES },
    });
    await approve(fx);
    const result = runCli(fx, ['verify', '--tier', 'stop']);
    expect(result.status).toBe(10); // policy failed wins ⇒ unsatisfied
    expect(result.stdout).toContain('gate: verdict=unsatisfied');
    expect(result.stdout).toContain('check bad: source=ran status=failed');
    expect(result.stdout).toContain('reason=policy:failed');
    expect(result.stdout).toContain('check boom: source=ran status=error');
    expect(result.stdout).toContain('reason=quality:no-verdict');
  }, 60_000);

  it('a second run on an unchanged tree reuses evidence (source=reused, no new records)', async () => {
    const fx = makeCliFixture('verify-cli-reuse-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);

    const first = runCli(fx, ['verify', '--tier', 'commit']);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('source=ran');
    const afterFirst = countCheckResults(fx);
    expect(afterFirst).toBe(1);

    const second = runCli(fx, ['verify', '--tier', 'commit']);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('source=reused');
    expect(second.stdout).toContain('gate: verdict=satisfied');
    expect(countCheckResults(fx)).toBe(afterFirst); // reused: no new evidence
  }, 60_000);
});

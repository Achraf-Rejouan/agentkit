import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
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

describe('agentkit evidence show|list (spec §14, §17 U3; M2-R-3/M2-R-6)', () => {
  it('M2-R-3: evidence show explains a fresh reusable result', async () => {
    const fx = makeCliFixture('evidence-cli-fresh-', {
      files: { '.agentkit/config.yml': CONFIG, 'src/a.ts': 'export const a = 1;\n' },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);
    expect(runCli(fx, ['verify', '--tier', 'commit']).status).toBe(0);

    const list = runCli(fx, ['evidence', 'list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('ok:');
    expect(list.stdout).toContain('disposition=fresh');
    expect(list.stdout).toContain('reusable');
    expect(list.stdout).toContain('status=passed');

    const show = runCli(fx, ['evidence', 'show', 'ok']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('disposition=fresh');
  }, 60_000);

  it('M2-R-3: stale evidence is reported with the reason it is not reusable', async () => {
    const fx = makeCliFixture('evidence-cli-stale-', {
      files: { '.agentkit/config.yml': CONFIG, 'src/a.ts': 'export const a = 1;\n' },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);
    expect(runCli(fx, ['verify', '--tier', 'commit']).status).toBe(0);

    // Edit a tracked file: prior evidence no longer applies (§8.3 stale-tree).
    appendFileSync(`${fx.repoDir}/src/a.ts`, 'export const b = 2;\n');
    const show = runCli(fx, ['evidence', 'show', 'ok']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('disposition=stale');
    expect(show.stdout).toContain('reason=compatibility:stale-tree');
  }, 60_000);

  it('evidence show without a check id errors; unknown check reports nothing', async () => {
    const fx = makeCliFixture('evidence-cli-args-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    expect(runCli(fx, ['evidence', 'show']).status).toBe(125);
    const unknown = runCli(fx, ['evidence', 'show', 'nope']);
    expect(unknown.status).toBe(10);
    expect(unknown.stderr).toContain('no evidence for check nope');
    // No evidence at all → friendly line, not a crash.
    const list = runCli(fx, ['evidence', 'list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('evidence: none');
  }, 60_000);
});

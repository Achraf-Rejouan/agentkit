import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  countCheckResults,
  git,
  makeAgentkitShim,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

/**
 * U7 end-to-end on a real Node/TS sample repository (spec §17.1, §17 M2;
 * offline): the first run executes the checks, the second reuses evidence
 * spawning nothing, and the pre-commit hook gates a real commit.
 */

const CONFIG = `version: 1
checks:
  test:
    run: [node, --test, test/app.test.mjs]
    tools: [node]
requirements:
  completion:
    - { check: test, minCoverage: full }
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

describe('U7 on a Node/TS sample repo (spec §17.1, §17 M2; M2-R-2)', () => {
  it('first verify runs the checks, second reuses evidence spawning nothing, hook commits', async () => {
    const fx = makeCliFixture('u7-node-', {
      files: {
        'package.json': JSON.stringify(
          {
            name: 'sample-node',
            version: '1.0.0',
            scripts: { test: 'node --test test/app.test.mjs' },
          },
          null,
          2,
        ),
        'tsconfig.json': JSON.stringify(
          { compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext' } },
          null,
          2,
        ),
        'src/app.ts':
          'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
        'test/app.test.mjs':
          "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n",
        '.agentkit/config.yml': CONFIG,
      },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);

    // Run 1: checks execute.
    const first = runCli(fx, ['verify', '--tier', 'commit']);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('gate: verdict=satisfied');
    expect(first.stdout).toContain('check test: source=ran status=passed');
    const afterFirst = countCheckResults(fx);
    expect(afterFirst).toBe(1);

    // Run 2: unchanged tree → evidence reused, nothing new appended.
    const second = runCli(fx, ['verify', '--tier', 'commit']);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('check test: source=reused');
    expect(countCheckResults(fx)).toBe(afterFirst);

    // The pre-commit hook gates a real commit on this sample repo (offline).
    expect(runCli(fx, ['init', '--apply']).status).toBe(0);
    const shim = makeAgentkitShim();
    appendFileSync(path.join(fx.repoDir, 'src', 'app.ts'), 'export const VERSION = 1;\n');
    git(fx, ['add', '-A']);
    const commit = spawnSync('git', ['commit', '-m', 'add version'], {
      cwd: fx.repoDir,
      env: { ...fx.env, PATH: `${shim}${path.delimiter}${fx.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${commit.stdout ?? ''}${commit.stderr ?? ''}`;
    expect(commit.status).toBe(0);
    expect(output).toContain('verdict=satisfied');
    expect(git(fx, ['log', '--oneline'])).toContain('add version');

    // The tree changed for the commit → the hook re-ran the check once;
    // a verify right after reuses the hook's evidence (no new records).
    const afterHook = countCheckResults(fx);
    expect(afterHook).toBe(afterFirst + 1);
    const third = runCli(fx, ['verify', '--tier', 'commit']);
    expect(third.status).toBe(0);
    expect(third.stdout).toContain('check test: source=reused');
    expect(countCheckResults(fx)).toBe(afterHook);
  }, 300_000);
});

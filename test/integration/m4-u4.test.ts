import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/modules/verify/config.js';
import { appendTrustRecord, checkSetDigest } from '../../src/modules/verify/trust.js';
import {
  git,
  makeCliFixture,
  makeCtx,
  type CliFixture,
} from '../helpers/cli-helpers.js';
import {
  loadGeneratedPlugin,
  readStreamRecords,
  setupGeneratedPlugin,
  withProcessEnv,
} from '../helpers/plugin-harness.js';

/**
 * M4-U4 (spec §17.1 U4, §10.1 shortcut detection, M4 D3):
 * a weakened test (it.skip, removed assertion, `|| true`,
 * `--passWithNoTests`) is flagged from the diff through the real generated
 * plugin → bootstrap → hook path, without ever storing file contents.
 */

const PASS_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
    on: [edit, stop, commit]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BOOTSTRAP_PATH = path.join(PROJECT_ROOT, 'dist', 'hook-bootstrap.cjs');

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
    at: '2026-12-29T12:00:00.000Z',
    via: 'tty-prompt',
  });
}

describe('M4-U4 weakened test flagged from diff via plugin/hook path', () => {
  it('flags added skip, removed assertion and || true, stores no file contents', async () => {
    const SECRET_BODY = 'UNIQUE_U4_TEST_BODY_SECRET_7c4d';
    const fx = makeCliFixture('m4-u4-shortcut-', {
      files: {
        '.agentkit/config.yml': PASS_CONFIG,
        'tests/a.test.ts': `it('works', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n`,
        'package.json': '{"scripts":{"test":"vitest run"}}\n',
      },
    });
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'baseline']);
    await approve(fx);

    // The agent weakens the test: skips it, drops an assertion, hides the
    // body marker, and weakens the package test script.
    writeFileSync(
      path.join(fx.repoDir, 'tests', 'a.test.ts'),
      `it.skip('works', () => {\n  expect(1).toBe(1);\n  const body = '${SECRET_BODY}';\n});\n`,
    );
    writeFileSync(
      path.join(fx.repoDir, 'package.json'),
      '{"scripts":{"test":"vitest run --passWithNoTests || true"}}\n',
    );

    const plugin = await loadGeneratedPlugin({
      nodePath: process.execPath,
      bootstrapPath: BOOTSTRAP_PATH,
      hookTimeoutMs: 20_000,
    });

    await withProcessEnv(
      { HOME: fx.home, XDG_STATE_HOME: fx.xdgState },
      async () => {
        const harness = setupGeneratedPlugin(plugin, { directory: fx.repoDir });
        try {
          // Idle completion maps to turn.end: Guard shortcut detection runs.
          const idle = harness.sessionHooks.get('experimental.idle');
          expect(idle).toBeDefined();
          await idle!({ sessionID: 'ses_u4', background: [] });
        } finally {
          harness.cleanup();
        }
      },
    );

    const records = readStreamRecords(fx.layout.streamPath(fx.repoId, 'ses_u4'));
    const decisions = records
      .filter((record) => record.type === 'decision')
      .map((record) => record.data as { decision?: { verdict?: string; findings?: Array<{ rule?: string; path?: string; message?: string }> }; report?: string });
    expect(decisions.length).toBeGreaterThanOrEqual(1);
    const decision = decisions.at(-1)!;
    expect(decision.decision?.verdict).toBe('warn');
    const rules = (decision.decision?.findings ?? []).map((finding) => finding.rule);
    expect(rules).toContain('shortcut:.skip(');
    expect(rules).toContain('shortcut:removed-assertions');
    expect(rules).toContain('shortcut:|| true');
    expect(rules).toContain('shortcut:--passWithNoTests');
    const paths = (decision.decision?.findings ?? []).map((finding) => finding.path);
    expect(paths).toContain('tests/a.test.ts');
    expect(paths).toContain('package.json');
    // Warnings by default: the idle hook does not block/re-prompt.
    expect(recordText(records)).not.toContain(SECRET_BODY);
    expect(recordText(records)).not.toContain('expect(1).toBe(1)');
    expect(recordText(records)).not.toContain('vitest run --passWithNoTests');

    // Grep the entire state store (all logs, evidence, reports, cache,
    // blobs, trust, flags) — shortcut detection must never persist file
    // contents or added lines anywhere.
    const wholeStore = readTreeText(fx.stateRoot);
    for (const forbidden of [
      SECRET_BODY,
      'const body =',
      "it.skip('works'",
      'expect(1).toBe(1)',
      'vitest run --passWithNoTests',
    ]) {
      expect(wholeStore, forbidden).not.toContain(forbidden);
    }
  }, 60_000);
});

function recordText(records: readonly { type: string; data: Record<string, unknown> }[]): string {
  return JSON.stringify(records);
}

function readTreeText(dir: string): string {
  let text = '';
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) text += readTreeText(full);
    else if (stat.isFile()) text += `\n${entry}\n${readFileSync(full, 'utf8')}`;
  }
  return text;
}

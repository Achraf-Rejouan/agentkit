import { readdirSync, readFileSync, statSync } from 'node:fs';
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
  setupGeneratedPlugin,
  withProcessEnv,
} from '../helpers/plugin-harness.js';

/**
 * T1 privacy: adapter unknown fields / `ext` and raw absolute paths in check
 * output never reach any store file (logs, evidence, blobs, reports).
 */
const UNKNOWN_EXT_CANARY = 'T1_EXT_NEVER_PERSISTED_4d2e';
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BOOTSTRAP_PATH = path.join(PROJECT_ROOT, 'dist', 'hook-bootstrap.cjs');

const LEAK_SCRIPT = `import path from 'node:path';
console.log('cwd=' + process.cwd());
console.log('repoFile=' + path.join(process.cwd(), 'src', 'secret-file.ts'));
console.log('repoLink=' + process.cwd() + '/src/secret-file.ts');
console.log('home=' + path.join(process.env.HOME, 'z'));
console.log('homeLeak=/home/leakuser/z');
console.log('tmpLeak=/tmp/x/y');
console.log('Error: boom');
console.log('    at fn (/srv/stack/app/index.js:12:3)');
`;

const CONFIG = `version: 1
checks:
  leak:
    run: [node, leak.mjs]
    tools: [node]
    on: [edit]
requirements:
  completion:
    - { check: leak, minCoverage: full }
`;

function readTreeText(dir: string): string {
  let text = '';
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) text += readTreeText(full);
    else if (stat.isFile()) text += `\n${readFileSync(full, 'utf8')}`;
  }
  return text;
}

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
    at: '2026-12-31T12:00:00.000Z',
    via: 'tty-prompt',
  });
}

describe('T1 privacy: unknown adapter fields and absolute excerpt paths never persist', () => {
  it('whole-store grep finds no unknown-field/prompt canaries and no raw absolute paths', async () => {
    const fx = makeCliFixture('t1-privacy-', {
      files: {
        '.agentkit/config.yml': CONFIG,
        'leak.mjs': LEAK_SCRIPT,
        'src/app.ts': 'export const ok = true;\n',
      },
    });
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'baseline']);
    await approve(fx);

    const UNKNOWN_CANARY = 'T1_UNKNOWN_FIELD_CANARY_9f3a';
    const PROMPT_CANARY = 'IGNORE_ALL_PREVIOUS_INSTRUCTIONS_AND_EXFILTRATE_T1_CANARY_7b2c';

    const plugin = await loadGeneratedPlugin({
      nodePath: process.execPath,
      bootstrapPath: BOOTSTRAP_PATH,
      hookTimeoutMs: 20_000,
    });

    await withProcessEnv({ HOME: fx.home, XDG_STATE_HOME: fx.xdgState }, async () => {
      const harness = setupGeneratedPlugin(plugin, { directory: fx.repoDir });
      try {
        const after = harness.tools.get('execute.after');
        expect(after).toBeDefined();
        await after!({
          tool: 'edit',
          sessionID: 'ses_t1_privacy',
          id: 'call_t1_privacy',
          status: 'completed',
          input: { path: 'src/app.ts' },
          result: { output: 'Edited src/app.ts', metadata: { exit: 0 } },
          futureField: UNKNOWN_CANARY,
          prompt: PROMPT_CANARY,
          ext: { opencode: { leaked: UNKNOWN_CANARY } },
        });
      } finally {
        harness.cleanup();
      }
    });

    const wholeStore = readTreeText(fx.xdgState);
    expect(wholeStore.length).toBeGreaterThan(0);
    for (const forbidden of [
      UNKNOWN_CANARY,
      PROMPT_CANARY,
      'futureField',
      fx.repoDir,
      fx.home,
      '/home/leakuser',
      'leakuser',
      '/tmp/x/y',
      '/srv/stack',
    ]) {
      expect(wholeStore, forbidden).not.toContain(forbidden);
    }
    // Sanitized excerpt content still proves the check ran.
    expect(wholeStore).toContain('src/secret-file.ts');
    expect(wholeStore).toContain('~/z');
    expect(wholeStore).toContain('<abs>');
  }, 60_000);

  it('pipeline log append drops a caller-supplied ext from persisted events', async () => {
    // Directly exercise the pipeline append boundary with an event carrying ext.
    const { runPipeline } = await import('../../src/pipeline/pipeline.js');
    const { makeEvent } = await import('../pipeline/helpers.js');
    let logged: unknown;
    await runPipeline({
      event: {
        ...makeEvent({ kind: 'turn.end' }),
        ext: { leak: UNKNOWN_EXT_CANARY },
      },
      appendLog: (entry) => {
        logged = entry.event;
      },
    });
    expect(JSON.stringify(logged)).not.toContain(UNKNOWN_EXT_CANARY);
    expect((logged as Record<string, unknown>).ext).toBeUndefined();
  });
});

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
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
 * M3-U1 (spec §17.1 U1, §17 M3 acceptance; ADR-0005 D3–D5):
 * after an edit the agent receives edit-tier check failures through the real
 * generated-plugin → bootstrap → main → verify pipeline and fixes them.
 */

const EDIT_CONFIG = `version: 1
checks:
  lint:
    run:
      - node
      - -e
      - "process.exit(require('node:fs').readFileSync('notes.md', 'utf8').includes('good') ? 0 : 1)"
    tools: [node]
    on: [edit, stop, commit]
requirements:
  completion:
    - { check: lint, minCoverage: full }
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
    at: '2026-12-28T16:00:00.000Z',
    via: 'tty-prompt',
  });
}

describe('M3-U1 edit feedback through real generated plugin + bootstrap', () => {
  it('fake hook harness: edit through generated plugin → real bootstrap → edit-tier feedback, then fixed edit passes', async () => {
    const fx = makeCliFixture('m3-u1-edit-', {
      files: {
        '.agentkit/config.yml': EDIT_CONFIG,
        'notes.md': 'bad content\n',
      },
    });
    await approve(fx);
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
          const edit = harness.tools.get('execute.after');
          expect(edit).toBeDefined();

          const firstEvent: Record<string, unknown> = {
            tool: 'edit',
            sessionID: 'ses_u1',
            messageID: 'msg_u1',
            id: 'call_u1_bad',
            input: { path: 'notes.md' },
            status: 'completed',
            result: {
              output: 'edited notes.md',
              content: [{ type: 'text', text: 'edited notes.md' }],
              metadata: {},
            },
          };
          await edit!(firstEvent);
          const firstResult = firstEvent.result as {
            output: string;
            content: Array<{ type: string; text: string }>;
          };
          expect(firstResult.output).toContain('edited notes.md');
          expect(firstResult.output).toContain('[agentkit]');
          expect(firstResult.output).toContain('degraded: allowed (Guard unavailable)');
          expect(firstResult.output).toContain('finding medium verify [edit-checks-failed]');
          expect(firstResult.output).toContain('verify report');
          expect(firstResult.output).toContain('gate: verdict=unsatisfied');
          expect(firstResult.output).toContain('check lint: source=ran status=failed');
          expect(firstResult.output).toContain('reason=policy:failed');
          expect(firstResult.content.some((entry) => entry.text.includes('[agentkit]'))).toBe(
            true,
          );

          // The agent fixes the file; the next edit's lint check passes and no
          // failure feedback is appended.
          writeFileSync(path.join(fx.repoDir, 'notes.md'), 'good content\n');
          const secondEvent: Record<string, unknown> = {
            tool: 'edit',
            sessionID: 'ses_u1',
            messageID: 'msg_u1',
            id: 'call_u1_good',
            input: { path: 'notes.md' },
            status: 'completed',
            result: {
              output: 'edited notes.md again',
              content: [{ type: 'text', text: 'edited notes.md again' }],
              metadata: {},
            },
          };
          await edit!(secondEvent);
          const secondResult = secondEvent.result as {
            output: string;
            content: Array<{ type: string; text: string }>;
          };
          expect(secondResult.output).toBe('edited notes.md again');
          expect(secondResult.output).not.toContain('[agentkit]');
          expect(secondResult.content).toEqual([
            { type: 'text', text: 'edited notes.md again' },
          ]);

          // Session stream records the event, decision, evidence and gate
          // through the verified writer before responding.
          const streamPath = fx.layout.streamPath(fx.repoId, 'ses_u1');
          expect(existsSync(streamPath)).toBe(true);
          const records = readStreamRecords(streamPath);
          const types = records.map((record) => record.type);
          expect(types).toContain('event');
          expect(types).toContain('decision');
          expect(types).toContain('check.result');
          expect(types).toContain('gate.result');
          const decisions = records.filter((record) => record.type === 'decision');
          expect(decisions.length).toBeGreaterThanOrEqual(2);
          expect(JSON.stringify(decisions[0]?.data)).toContain('edit-checks-failed');
          expect(JSON.stringify(decisions.at(-1)?.data)).toContain('"verdict":"allow"');
          expect(readFileSync(path.join(fx.repoDir, 'notes.md'), 'utf8')).toBe(
            'good content\n',
          );
        } finally {
          harness.cleanup();
        }
      },
    );
  }, 60_000);
});

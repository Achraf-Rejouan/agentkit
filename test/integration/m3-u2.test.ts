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
 * M3-U2 (spec §17.1 U2, §9.4, §17 M3 acceptance; ADR-0005 D4/D5):
 * completion checks fail repeatedly on an unchanged tree: the plugin
 * re-prompts at most twice (continuation flag set), then the loop control
 * returns allow UNVERIFIED instead of looping forever; plugin cap and loop
 * cap agree.
 */

const FAIL_CONFIG = `version: 1
checks:
  failing:
    run: [node, -e, process.exit(1)]
    tools: [node]
    on: [edit, stop, commit]
requirements:
  completion:
    - { check: failing, minCoverage: full }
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

describe('M3-U2 completion loop cap through real generated plugin + bootstrap', () => {
  it('two re-prompts then unresolved UNVERIFIED; plugin cap and loop control agree', async () => {
    const fx = makeCliFixture('m3-u2-loop-', {
      files: {
        '.agentkit/config.yml': FAIL_CONFIG,
        'notes.md': 'unchanged\n',
      },
    });
    await approve(fx);
    const plugin = await loadGeneratedPlugin({
      nodePath: process.execPath,
      bootstrapPath: BOOTSTRAP_PATH,
      hookTimeoutMs: 20_000,
      maxBlocks: 2,
    });

    await withProcessEnv(
      { HOME: fx.home, XDG_STATE_HOME: fx.xdgState },
      async () => {
        const harness = setupGeneratedPlugin(plugin, { directory: fx.repoDir });
        try {
          const idle = harness.sessionHooks.get('experimental.idle');
          expect(idle).toBeDefined();

          // First completion: hook denies unsatisfied → prompt #1.
          await idle!({ sessionID: 'ses_u2', background: [] });
          expect(harness.prompts).toHaveLength(1);
          expect(harness.prompts[0]?.sessionID).toBe('ses_u2');
          expect(harness.prompts[0]?.text).toContain('verdict=unsatisfied');
          expect(harness.prompts[0]?.text).toContain('check failing: source=ran status=failed');
          expect(harness.prompts[0]?.text).toContain('reason=policy:failed');

          // Second completion on the unchanged tree: still denied → prompt #2.
          await idle!({ sessionID: 'ses_u2', background: [] });
          expect(harness.prompts).toHaveLength(2);

          // Third completion: hook loop control allows with UNVERIFIED and the
          // plugin does not re-prompt beyond its maxBlocks cap.
          await idle!({ sessionID: 'ses_u2', background: [] });
          expect(harness.prompts).toHaveLength(2);
          expect(harness.prompts.every((prompt) => prompt.sessionID === 'ses_u2')).toBe(
            true,
          );

          const records = readStreamRecords(
            fx.layout.streamPath(fx.repoId, 'ses_u2'),
          );
          const decisions = records
            .filter((record) => record.type === 'decision')
            .map(
              (record) =>
                record.data as {
                  decision?: { verdict?: string; flags?: string[] };
                  report?: string;
                },
            );
          expect(decisions.length).toBe(3);
          expect(decisions[0]?.decision?.verdict).toBe('deny');
          expect(decisions[1]?.decision?.verdict).toBe('deny');
          expect(decisions[2]?.decision?.verdict).toBe('allow');
          expect(decisions[2]?.decision?.flags).toContain('unverified');
          expect(decisions[2]?.report).toContain('UNVERIFIED');
          expect(decisions[2]?.report).toContain('verdict=unsatisfied');

          // Events after each plugin re-prompt carry continuation:true; the
          // first invocation does not.
          const events = records
            .filter((record) => record.type === 'event')
            .map((record) => record.data as { continuation?: boolean });
          expect(events.length).toBe(3);
          expect(events[0]?.continuation).toBeUndefined();
          expect(events[1]?.continuation).toBe(true);
          expect(events[2]?.continuation).toBe(true);

          // Plugin cap equals loop-control cap: both remain at 2 blocks.
          const gateRecords = records.filter(
            (record) => record.type === 'gate.result',
          );
          expect(gateRecords.length).toBeGreaterThanOrEqual(3);
        } finally {
          harness.cleanup();
        }
      },
    );
  }, 60_000);
});

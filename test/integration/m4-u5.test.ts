import { describe, expect, it } from 'vitest';
import {
  makeCliFixture,
  type CliFixture,
} from '../helpers/cli-helpers.js';
import {
  loadGeneratedPlugin,
  readStreamRecords,
  setupGeneratedPlugin,
  withProcessEnv,
} from '../helpers/plugin-harness.js';
import path from 'node:path';

/**
 * M4-U5 (spec §17.1 U5, §10.1 rules, §12.4 ask degradation, M4 D2/D5):
 * the pre-tool gate through the real generated plugin denies recursive
 * deletes, config/hook edits and force-push, and sends sensitive reads to
 * approval (degraded ask→deny with recorded degradation/needsApproval).
 */

const PASS_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BOOTSTRAP_PATH = path.join(PROJECT_ROOT, 'dist', 'hook-bootstrap.cjs');

describe('M4-U5 pre-tool gate denies dangerous operations and asks sensitive reads', () => {
  it('denies recursive delete/config edit/force-push and asks secret read through plugin pre-tool', async () => {
    const fx: CliFixture = makeCliFixture('m4-u5-gate-', {
      files: {
        '.agentkit/config.yml': PASS_CONFIG,
        '.env': 'TOKEN=secret\n',
        'src/app.ts': 'export const x = 1;\n',
      },
    });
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
          const before = harness.tools.get('execute.before');
          expect(before).toBeDefined();

          const deny = async (
            event: Record<string, unknown>,
            expected: string,
          ): Promise<string> => {
            let caught: unknown;
            try {
              await before!(event);
            } catch (error) {
              caught = error;
            }
            expect(caught, expected).toBeInstanceOf(Error);
            const message = (caught as Error).message;
            expect(message).toContain('agentkit: denied');
            expect(message).toContain(expected);
            expect(message.length).toBeLessThanOrEqual(220);
            return message;
          };

          await deny(
            {
              tool: 'bash',
              sessionID: 'ses_u5',
              id: 'call_rm',
              input: { command: 'rm -rf src' },
            },
            'recursive-delete',
          );
          await deny(
            {
              tool: 'bash',
              sessionID: 'ses_u5',
              id: 'call_force',
              input: { command: 'git push --force origin main' },
            },
            'force-push',
          );
          await deny(
            {
              tool: 'bash',
              sessionID: 'ses_u5',
              id: 'call_config',
              input: { command: 'echo x > .claude/settings.json' },
            },
            'protected-path-write',
          );
          await deny(
            {
              tool: 'edit',
              sessionID: 'ses_u5',
              id: 'call_hook',
              input: { path: '.git/hooks/pre-commit' },
            },
            'protected-path-write',
          );
          await deny(
            {
              tool: 'bash',
              sessionID: 'ses_u5',
              id: 'call_secret',
              input: { command: 'cat .env' },
            },
            'sensitive-read',
          );

          // Safe operations pass the pre-tool gate.
          await expect(
            before!({
              tool: 'bash',
              sessionID: 'ses_u5',
              id: 'call_safe',
              input: { command: 'git status' },
            }),
          ).resolves.toBeUndefined();
          await expect(
            before!({
              tool: 'read',
              sessionID: 'ses_u5',
              id: 'call_read',
              input: { path: 'src/app.ts' },
            }),
          ).resolves.toBeUndefined();
        } finally {
          harness.cleanup();
        }
      },
    );

    const records = readStreamRecords(fx.layout.streamPath(fx.repoId, 'ses_u5'));
    const decisions = records
      .filter((record) => record.type === 'decision')
      .map(
        (record) =>
          record.data as {
            decision?: {
              verdict?: string;
              guard?: string;
              degradations?: Array<{ from: string; to: string; reason: string }>;
              needsApproval?: Array<{ kind?: string; subject?: string }>;
              findings?: Array<{ rule?: string; path?: string }>;
            };
            report?: string;
          },
      );
    expect(decisions.length).toBeGreaterThanOrEqual(7);

    const sensitive = decisions.find((entry) =>
      entry.decision?.findings?.some((finding) => finding.rule === 'sensitive-read'),
    );
    expect(sensitive, 'sensitive read decision recorded').toBeDefined();
    expect(sensitive?.decision?.verdict).toBe('deny');
    expect(sensitive?.decision?.guard).toBe('evaluated');
    expect(sensitive?.decision?.degradations).toContainEqual({
      from: 'ask',
      to: 'deny',
      reason: 'ask-unsupported',
    });
    expect(sensitive?.decision?.needsApproval).toEqual([
      expect.objectContaining({ kind: 'sensitive-read' }),
    ]);
    expect(sensitive?.report).toContain('degraded ask->deny: ask-unsupported');

    const allText = JSON.stringify(records);
    expect(allText).not.toContain('TOKEN=secret');
  }, 60_000);
});

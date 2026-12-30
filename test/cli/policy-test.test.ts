import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendRecord } from '../../src/store/log.js';
import type { JsonValue } from '../../src/schema/primitives.js';
import { makeCliFixture, makeCtx, runCli } from '../helpers/cli-helpers.js';
import { toolEvent } from '../pipeline/helpers.js';

/**
 * M4-LBL-6 / M4-R-8: `agentkit policy test` evaluates recorded normalized
 * events and JSONL event files against the current Guard rules.
 */

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

function shellEvent(id: string, command: string) {
  return toolEvent('shell', 'bash', {
    id,
    command: { redacted: command, digest: `sha256:${'d'.repeat(64)}` },
  });
}

describe('policy test evaluates recorded and file events', () => {
  it('reads recorded event log records from the store', async () => {
    const fx = makeCliFixture('policy-test-recorded-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    const ctx = makeCtx(fx);
    const events = [
      shellEvent('evt_safe', 'git status'),
      shellEvent('evt_rm', 'rm -rf /'),
      toolEvent('edit', 'edit', {
        id: 'evt_edit',
        paths: ['.claude/settings.json'],
      }),
      toolEvent('read', 'read', { id: 'evt_secret', paths: ['.env'] }),
    ];
    for (const event of events) {
      await appendRecord(fx.layout, fx.repoId, 'ses_policy', ctx, {
        type: 'event',
        data: event as unknown as JsonValue,
      });
    }
    const result = runCli(fx, ['policy', 'test']);
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.split('\n');
    expect(lines).toContain(
      'event id=evt_safe kind=tool.pre tool=shell:bash verdict=allow rules=none',
    );
    expect(lines.find((line) => line.startsWith('event id=evt_rm '))).toContain('verdict=deny');
    expect(lines.find((line) => line.startsWith('event id=evt_rm '))).toContain('recursive-delete');
    expect(lines.find((line) => line.startsWith('event id=evt_edit '))).toContain('verdict=deny');
    expect(lines.find((line) => line.startsWith('event id=evt_edit '))).toContain('protected-path-write');
    expect(lines.find((line) => line.startsWith('event id=evt_secret '))).toContain('verdict=ask');
    expect(lines.find((line) => line.startsWith('policy test:'))).toBe(
      'policy test: events=4 allow=1 warn=0 ask=1 deny=2 invalid=0',
    );
  });

  it('reads a JSONL file of normalized events and counts invalid lines', () => {
    const fx = makeCliFixture('policy-test-file-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    const file = path.join(fx.root, 'events.jsonl');
    const lines = [
      JSON.stringify(shellEvent('evt_1', 'git status')),
      JSON.stringify(shellEvent('evt_2', 'sudo rm -rf /')),
      JSON.stringify({ type: 'event', data: toolEvent('edit', 'edit', { id: 'evt_3', paths: ['opencode.json'] }) }),
      'not json',
      JSON.stringify({ bad: 'event' }),
    ];
    writeFileSync(file, `${lines.join('\n')}\n`);
    const result = runCli(fx, ['policy', 'test', file]);
    expect(result.status, result.stderr).toBe(0);
    const out = result.stdout.split('\n');
    expect(out).toContain('event id=evt_1 kind=tool.pre tool=shell:bash verdict=allow rules=none');
    expect(out.find((line) => line.startsWith('event id=evt_2 '))).toContain('verdict=deny');
    expect(out.find((line) => line.startsWith('event id=evt_3 '))).toContain('verdict=deny');
    expect(out.find((line) => line.startsWith('policy test:'))).toBe(
      'policy test: events=3 allow=1 warn=0 ask=0 deny=2 invalid=2',
    );
  });

  it('uses the configured profile (strict denies sensitive reads)', () => {
    const fx = makeCliFixture('policy-test-strict-', {
      files: {
        '.agentkit/config.yml': `${CONFIG}profile: strict\n`,
      },
    });
    const file = path.join(fx.root, 'events.jsonl');
    writeFileSync(
      file,
      `${JSON.stringify(toolEvent('read', 'read', { id: 'evt_secret', paths: ['.env'] }))}\n`,
    );
    const result = runCli(fx, ['policy', 'test', file]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'event id=evt_secret kind=tool.pre tool=read:read verdict=deny rules=sensitive-read',
    );
  });
});

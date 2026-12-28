import { describe, expect, it } from 'vitest';
import { COMMAND_SIZE_LIMIT, riskHint } from '../../src/pipeline/risk.js';
import type { NormalizedEvent } from '../../src/schema/events.js';
import { makeEvent, toolEvent } from './helpers.js';

/**
 * M3-FFP-10 (spec §12.1): pure riskHint(event); unknown = high; protected/
 * sensitive/outside paths; shell/network/MCP; command > 64KB; unparseable.
 */
describe('riskHint table: high/normal/low + unknown high', () => {
  const table: Array<[string, NormalizedEvent, 'low' | 'normal' | 'high']> = [
    ['shell execution', toolEvent('shell', 'shell'), 'high'],
    ['network tool', toolEvent('network', 'webfetch'), 'high'],
    ['mcp tool', toolEvent('mcp', 'mcp__server__tool'), 'high'],
    ['unknown other tool', toolEvent('other', 'mystery'), 'high'],
    ['read normal path', toolEvent('read', 'read', { paths: ['src/a.ts'] }), 'low'],
    ['search normal path', toolEvent('search', 'grep', { paths: ['src'] }), 'low'],
    ['read .env', toolEvent('read', 'read', { paths: ['.env'] }), 'high'],
    ['read nested .env.local', toolEvent('read', 'read', { paths: ['config/.env.local'] }), 'high'],
    ['read secrets dir', toolEvent('read', 'read', { paths: ['secrets/prod.json'] }), 'high'],
    ['read private key', toolEvent('read', 'read', { paths: ['certs/server.pem'] }), 'high'],
    ['read id_rsa', toolEvent('read', 'read', { paths: ['keys/id_rsa'] }), 'high'],
    ['write normal path', toolEvent('write', 'write', { paths: ['src/a.ts'] }), 'normal'],
    ['edit normal path', toolEvent('edit', 'edit', { paths: ['src/a.ts'] }), 'normal'],
    ['edit protected config', toolEvent('edit', 'edit', { paths: ['.agentkit/config.yml'] }), 'high'],
    ['write protected opencode', toolEvent('write', 'write', { paths: ['.opencode/plugins/x.js'] }), 'high'],
    ['write protected git', toolEvent('write', 'write', { paths: ['.git/config'] }), 'high'],
    ['write outside parent', toolEvent('write', 'write', { paths: ['../outside.ts'] }), 'high'],
    ['edit absolute path', toolEvent('edit', 'edit', { paths: ['/etc/hosts'] }), 'high'],
    ['write home path', toolEvent('write', 'write', { paths: ['~/.zshrc'] }), 'high'],
    ['write unknown paths (none)', toolEvent('write', 'write'), 'high'],
    ['edit empty paths', toolEvent('edit', 'edit', { paths: [] }), 'high'],
    ['non-tool turn end', makeEvent({ kind: 'turn.end', tool: undefined }), 'low'],
    ['tool.pre with no tool', makeEvent({ kind: 'tool.pre', tool: undefined }), 'high'],
    [
      'oversized command via ext',
      toolEvent('shell', 'shell', {
        command: { redacted: 'echo x', digest: `sha256:${'3'.repeat(64)}` },
        ext: { opencode: { commandBytes: COMMAND_SIZE_LIMIT + 1 } },
      }),
      'high',
    ],
    [
      'oversized shell payload',
      toolEvent('shell', 'shell', {
        payload: { sha256: `sha256:${'0'.repeat(64)}`, bytes: COMMAND_SIZE_LIMIT + 1, shape: `sha256:${'1'.repeat(64)}` },
      }),
      'high',
    ],
  ];

  it('every row maps as specified', () => {
    for (const [name, event, expected] of table) {
      const copy = JSON.parse(JSON.stringify(event)) as NormalizedEvent;
      expect(riskHint(event), name).toBe(expected);
      expect(event, `${name} must not be mutated`).toEqual(copy);
    }
    // Custom protected paths from config.
    expect(
      riskHint(toolEvent('edit', 'edit', { paths: ['generated/lock.json'] }), {
        protectedPaths: ['generated/**'],
      }),
    ).toBe('high');
  });

  it('unparseable events are high; pure and never throws', () => {
    const hostile: unknown[] = [
      null,
      undefined,
      42,
      'nope',
      [],
      {},
      { v: 1, kind: 'tool.pre' },
      { ...toolEvent('read', 'read'), tool: { name: 'read', class: 'weird' } },
      new Proxy({}, { ownKeys: () => { throw new Error('boom'); } }),
    ];
    for (const raw of hostile) {
      let result: unknown;
      expect(() => {
        result = riskHint(raw as NormalizedEvent);
      }).not.toThrow();
      expect(result).toBe('high');
    }
  });
});

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../helpers/harness.js';
import { makeCliFixture, runCli } from '../helpers/cli-helpers.js';

/**
 * M3-AD-12 (spec §11.5, §13.5, §14 `fixture sanitize`, §15.2 "Adapters"):
 * redacts paths/usernames/hostnames/identities, drops file contents and tool
 * outputs, refuses on leak, prints summary; committed fixtures are clean.
 */
describe('fixture sanitize', () => {
  it('sanitize replaces identities/ids, drops contents/outputs, refuses on leak, prints summary', () => {
    const fx = makeCliFixture('sanitize-cli-');
    const scratch = path.join(fx.root, 'scratch-repo');
    const raw = path.join(fx.root, 'raw.jsonl');
    const outDir = path.join(fx.root, 'out');
    const out = path.join(outDir, 'clean.jsonl');
    const rows = [
      {
        ts: '2026-12-28T16:00:00.000Z',
        kind: 'load',
        runtime: 'v2',
        file: path.join(scratch, '.opencode', 'recorder.jsonl'),
        cwd: scratch,
      },
      {
        kind: 'hook',
        hook: 'tool.execute.after',
        input: {
          tool: 'edit',
          sessionID: 'ses_secret_123456',
          messageID: 'msg_secret_123456',
          id: 'call_edit_9',
          agent: 'build',
          input: {
            path: path.join(scratch, 'src', 'file.ts'),
            oldString: 'const secretOld = 1',
            newString: 'const secretNew = 2',
          },
          status: 'completed',
          result: {
            output: 'TOOL OUTPUT LEAK TEXT',
            content: [{ type: 'text', text: 'TOOL OUTPUT LEAK TEXT' }],
            metadata: { files: [{ file: 'src/file.ts', patch: 'PATCH LEAK' }] },
          },
        },
        unknownFutureField: { keepShape: true },
      },
      {
        kind: 'hook',
        hook: 'tool.execute.before',
        input: {
          tool: 'shell',
          sessionID: 'ses_secret_123456',
          messageID: 'msg_secret_123456',
          id: 'call_shell_9',
          input: { command: 'cat /home/alice/secret && echo "TOOL OUTPUT LEAK TEXT"' },
        },
      },
      {
        kind: 'event',
        type: 'session.text.ended',
        event: {
          id: 'evt_secret_123456',
          type: 'session.text.ended',
          location: { directory: scratch },
          data: { sessionID: 'ses_secret_123456', text: 'ASSISTANT TEXT LEAK' },
        },
      },
    ];
    writeFileSync(raw, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);

    const result = runCli(fx, ['fixture', 'sanitize', raw, '--output', out]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('sanitize: records=4');
    expect(result.stdout).toContain('records=4');
    expect(result.stdout).toMatch(/redacted=\d+/);
    expect(result.stdout).toMatch(/dropped=\d+/);
    expect(result.stdout).toContain(`output=${out}`);
    expect(existsSync(out)).toBe(true);

    const text = readFileSync(out, 'utf8');
    // No identities, usernames, hostnames or absolute paths survive.
    for (const leaked of [
      'ses_secret_123456',
      'msg_secret_123456',
      'evt_secret_123456',
      'call_edit_9',
      'call_shell_9',
      '/home/alice',
      scratch,
      'alice',
    ]) {
      expect(text).not.toContain(leaked);
    }
    expect(text).toContain('ses_placeholder_1');
    expect(text).toContain('msg_placeholder_1');
    expect(text).toContain('evt_placeholder_1');
    expect(text).toContain('call_placeholder_1');
    expect(text).toContain('src/file.ts');
    // File contents, patches, commands and tool outputs are dropped.
    for (const dropped of [
      'const secretOld = 1',
      'const secretNew = 2',
      'TOOL OUTPUT LEAK TEXT',
      'PATCH LEAK',
      'ASSISTANT TEXT LEAK',
      'cat /home/alice/secret',
    ]) {
      expect(text).not.toContain(dropped);
    }
    expect(text).toContain('<dropped:oldString>');
    expect(text).toContain('<dropped:content>');
    expect(text).toContain('<command>');
    // Shapes/keys remain.
    expect(text).toContain('"unknownFutureField":{"keepShape":true}');

    // Leak refusal: a secret pattern in a kept field aborts with no output file.
    const leaky = path.join(fx.root, 'leaky.jsonl');
    const leakOut = path.join(outDir, 'leak.jsonl');
    writeFileSync(
      leaky,
      `${JSON.stringify({ kind: 'event', data: { note: 'api_key=super-secret-value' } })}\n`,
    );
    const refused = runCli(fx, ['fixture', 'sanitize', leaky, '--output', leakOut]);
    expect(refused.status).toBe(10);
    expect(refused.stderr).toContain('refusing');
    expect(refused.stderr).not.toContain('super-secret-value');
    expect(existsSync(leakOut)).toBe(false);
  });

  it('committed sanitized fixtures carry shapes/placeholders only', () => {
    const root = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'opencode', 'v2.6.6');
    const recording = readFileSync(path.join(root, 'recording.sanitized.jsonl'), 'utf8');
    expect(recording.trim().split('\n').length).toBeGreaterThan(50);
    for (const forbidden of [
      'alpha',
      'beta',
      'AGENTKIT_HARMLESS',
      'IDLE_RESUME_ACK',
      '/tmp/',
      '/home/',
      'agentkit-m3-recording',
    ]) {
      expect(recording).not.toContain(forbidden);
    }
    const cases = JSON.parse(readFileSync(path.join(root, 'cases.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(Object.keys(cases)).toEqual(
      expect.arrayContaining([
        'tool-before-read',
        'tool-after-read',
        'tool-after-write',
        'tool-after-edit',
        'tool-before-shell',
        'tool-after-shell',
        'idle',
      ]),
    );
    expect(makeTempDir('sanitize-fixture-')).toBeTruthy();
  });
});

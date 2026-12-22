import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('test environment isolation', () => {
  it('points HOME, XDG state and git config at per-run temp locations', () => {
    const root = process.env.AGENTKIT_TEST_ROOT;
    expect(root).toBeTruthy();
    expect(root?.startsWith('/tmp/opencode/agentkit-test-')).toBe(true);

    expect(process.env.HOME).toBe(path.join(root!, 'home'));
    expect(process.env.HOME!.startsWith('/tmp/opencode/agentkit-test-')).toBe(true);
    expect(process.env.XDG_STATE_HOME).toBe(path.join(root!, 'xdg-state'));
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(path.join(root!, 'gitconfig'));
    expect(process.env.GIT_CONFIG_NOSYSTEM).toBe('1');
    expect(existsSync(process.env.GIT_CONFIG_GLOBAL!)).toBe(true);

    const name = execFileSync('git', ['config', '--global', 'user.name'], {
      encoding: 'utf8',
    }).trim();
    expect(name).toBe('AgentKit Test');

    // Writing to HOME lands in the temp directory, never the real home.
    writeFileSync(path.join(process.env.HOME!, 'probe.txt'), 'isolated');
    expect(readFileSync(path.join(root!, 'home', 'probe.txt'), 'utf8')).toBe('isolated');

    // A fresh temp directory created with mkdtemp stays under the run root.
    const created = mkdtempSync(path.join(root!, 'probe-'));
    expect(created.startsWith(root!)).toBe(true);
  });
});

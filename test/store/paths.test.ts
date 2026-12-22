import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  UnsupportedPlatformError,
  assertSupportedPlatform,
  computeRepoId,
  createLayout,
  createSalt,
  ensureDir0700,
  ensureRepoDirs,
  resolveStateRoot,
  writeFile0600,
} from '../../src/store/paths.js';

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, prefix));
}

function modeOf(file: string): number {
  return statSync(file).mode & 0o777;
}

describe('state directory resolution', () => {
  it('uses XDG_STATE_HOME on Linux when absolute', () => {
    expect(
      resolveStateRoot({
        platform: 'linux',
        env: { XDG_STATE_HOME: '/tmp/xdg-state', HOME: '/home/x' },
      }),
    ).toBe('/tmp/xdg-state/agentkit');
  });

  it('falls back to ~/.local/state on Linux', () => {
    expect(resolveStateRoot({ platform: 'linux', env: { HOME: '/home/x' } })).toBe(
      '/home/x/.local/state/agentkit',
    );
    expect(
      resolveStateRoot({
        platform: 'linux',
        env: { HOME: '/home/x', XDG_STATE_HOME: 'relative/path' },
      }),
    ).toBe('/home/x/.local/state/agentkit');
  });

  it('uses ~/Library/Application Support on macOS', () => {
    expect(
      resolveStateRoot({
        platform: 'darwin',
        env: { HOME: '/Users/x', XDG_STATE_HOME: '/tmp/ignored' },
      }),
    ).toBe('/Users/x/Library/Application Support/agentkit');
  });

  it('fails early on Windows and unsupported platforms', () => {
    expect(() => assertSupportedPlatform('win32')).toThrow(UnsupportedPlatformError);
    expect(() => assertSupportedPlatform('win32')).toThrow(/does not support Windows/);
    expect(() =>
      resolveStateRoot({ platform: 'win32', env: { HOME: 'C:\\Users\\x' } }),
    ).toThrow(/Windows/);
    expect(() => assertSupportedPlatform('freebsd')).toThrow(/does not support platform/);
  });
});

describe('store layout and permissions', () => {
  it('creates the spec §6.1 layout with 0700 dirs and 0600 files regardless of umask', () => {
    const root = tempDir('layout-');
    const layout = createLayout(path.join(root, 'state', 'agentkit'));
    const repoId = '0123456789abcdef';
    const previousUmask = process.umask(0o777);
    try {
      ensureRepoDirs(layout, repoId);
      writeFile0600(layout.ledgerPath(repoId), 'line\n');
    } finally {
      process.umask(previousUmask);
    }

    const dirs = [
      layout.stateRoot,
      layout.reposDir,
      layout.repoDir(repoId),
      layout.streamsDir(repoId),
      layout.ledgerDir(repoId),
      layout.blobsDir(repoId),
      layout.cacheDir(repoId),
      layout.verifiedPrefixDir(repoId),
      layout.rawDir(repoId),
    ];
    for (const dir of dirs) {
      expect(existsSync(dir)).toBe(true);
      expect(modeOf(dir)).toBe(0o700);
    }
    expect(modeOf(layout.ledgerPath(repoId))).toBe(0o600);
    expect(readFileSync(layout.ledgerPath(repoId), 'utf8')).toBe('line\n');

    // ensureDir0700 also repairs an existing directory with wrong mode.
    mkdirSync(path.join(root, 'wrong'), { mode: 0o755 });
    ensureDir0700(path.join(root, 'wrong'));
    expect(modeOf(path.join(root, 'wrong'))).toBe(0o700);
  });

  it('derives the layout paths from spec §6.1', () => {
    const layout = createLayout('/state/agentkit');
    const repoId = 'abcdef0123456789';
    expect(layout.degradedLog).toBe('/state/agentkit/degraded.log');
    expect(layout.trustStreamPath).toBe('/state/agentkit/trust/_trust.jsonl');
    expect(layout.saltPath(repoId)).toBe(`/state/agentkit/repos/${repoId}/salt`);
    expect(layout.streamPath(repoId, 'sess')).toBe(
      `/state/agentkit/repos/${repoId}/streams/sess.jsonl`,
    );
    expect(layout.streamSegmentPath(repoId, 'sess', 2)).toBe(
      `/state/agentkit/repos/${repoId}/streams/sess~2.jsonl`,
    );
    expect(layout.ledgerPath(repoId)).toBe(
      `/state/agentkit/repos/${repoId}/ledger/_ledger.jsonl`,
    );
    expect(layout.blobPath(repoId, `sha256:${'ab'.repeat(32)}`)).toBe(
      `/state/agentkit/repos/${repoId}/blobs/ab/sha256:${'ab'.repeat(32)}`,
    );
    expect(layout.verifiedPrefixPath(repoId, 'sess')).toBe(
      `/state/agentkit/repos/${repoId}/cache/verified-prefix/sess.json`,
    );
    expect(layout.rawDir(repoId)).toBe(`/state/agentkit/repos/${repoId}/raw`);
  });

  it('rejects invalid repoIds and unsafe stream names', () => {
    const layout = createLayout('/state/agentkit');
    expect(() => layout.repoDir('../bad')).toThrow(/repoId/);
    expect(() => layout.streamPath('0123456789abcdef', '../escape')).toThrow(/stream/);
    expect(() => layout.streamPath('0123456789abcdef', 'a/b')).toThrow(/stream/);
  });

  it('creates the salt as 32 random bytes, 0600, and never overwrites it', () => {
    const root = tempDir('salt-');
    const layout = createLayout(path.join(root, 'state', 'agentkit'));
    const repoId = 'aaaaaaaaaaaaaaaa';
    const previousUmask = process.umask(0o777);
    let first: Buffer;
    try {
      first = createSalt(layout, repoId);
    } finally {
      process.umask(previousUmask);
    }
    expect(first).toHaveLength(32);
    expect(modeOf(layout.saltPath(repoId))).toBe(0o600);

    writeFileSync(layout.saltPath(repoId), 'do-not-overwrite');
    const second = createSalt(layout, repoId);
    expect(second.toString()).toBe('do-not-overwrite');
    expect(readFileSync(layout.saltPath(repoId), 'utf8')).toBe('do-not-overwrite');
  });

  it('computes repoId from realpath of the git common dir; linked worktrees share it', () => {
    const root = tempDir('worktree-');
    const repo = path.join(root, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(path.join(repo, 'file.txt'), 'one\n');
    execFileSync('git', ['add', 'file.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });
    const worktree = path.join(root, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'other', worktree], { cwd: repo });

    const mainCommon = path.join(repo, '.git');
    const wtCommon = path.join(worktree, '.git');
    const mainReal = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    const wtReal = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: worktree,
      encoding: 'utf8',
    }).trim();

    const expected = createHash('sha256')
      .update(
        execFileSync('realpath', [path.resolve(repo, mainReal)], { encoding: 'utf8' }).trim(),
      )
      .digest('hex')
      .slice(0, 16);
    expect(computeRepoId(path.resolve(repo, mainReal))).toBe(expected);
    expect(computeRepoId(path.resolve(worktree, wtReal))).toBe(expected);
    expect(mainCommon).not.toBe(wtCommon);
  });
});

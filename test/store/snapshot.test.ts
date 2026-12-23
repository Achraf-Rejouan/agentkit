import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SnapshotError, takeSnapshot } from '../../src/store/snapshot.js';

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, prefix));
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/** Fresh repo with one committed file; returns its root. */
function makeRepo(prefix = 'snapshot-'): string {
  const root = tempDir(prefix);
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  git(repo, ['add', 'a.txt']);
  git(repo, ['commit', '-q', '-m', 'init']);
  return repo;
}

function oid(repo: string, kind: 'worktree-raw' | 'index-tree' = 'worktree-raw'): string {
  return takeSnapshot(repo, { kind }).identity.oid;
}

describe('tree snapshot identity (spec §7.1, §7.3; §15.2 snapshots)', () => {
  it('includes untracked files and excludes ignored files (§7.1 selected set)', () => {
    const repo = makeRepo('snapshot-selection-');
    writeFileSync(path.join(repo, '.gitignore'), 'ignored.log\n');
    git(repo, ['add', '.gitignore']);
    git(repo, ['commit', '-q', '-m', 'ignore']);
    const baseline = takeSnapshot(repo);
    expect(baseline.meta.selection.untrackedCount).toBe(0);

    writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
    const withUntracked = takeSnapshot(repo);
    expect(withUntracked.identity.oid).not.toBe(baseline.identity.oid);
    expect(withUntracked.meta.selection.untrackedCount).toBe(1);

    writeFileSync(path.join(repo, 'ignored.log'), 'noise\n');
    const withIgnored = takeSnapshot(repo);
    expect(withIgnored.identity.oid).toBe(withUntracked.identity.oid);
    expect(withIgnored.meta.selection.untrackedCount).toBe(1);
  });

  it('an executable-bit change alters identity (§7.1 mode class 100644/100755)', () => {
    const repo = makeRepo('snapshot-exec-');
    const before = oid(repo);
    chmodSync(path.join(repo, 'a.txt'), 0o755);
    expect(oid(repo)).not.toBe(before);
    chmodSync(path.join(repo, 'a.txt'), 0o644);
    expect(oid(repo)).toBe(before);
  });

  it('symlinks are hashed as their target bytes with mode 120000 (§7.1, §7.3 step 3)', () => {
    const repo = makeRepo('snapshot-symlink-');
    const before = oid(repo);
    symlinkSync('a.txt', path.join(repo, 'link'));
    const withLink = oid(repo);
    expect(withLink).not.toBe(before);
    unlinkSync(path.join(repo, 'link'));
    symlinkSync('missing-target', path.join(repo, 'link'));
    expect(oid(repo)).not.toBe(withLink);
    expect(oid(repo)).not.toBe(before);
  });

  it('CRLF content changes identity — raw bytes, no filters (§7.1)', () => {
    const repo = makeRepo('snapshot-crlf-');
    const file = path.join(repo, 'crlf.txt');
    writeFileSync(file, 'x\n');
    git(repo, ['add', 'crlf.txt']);
    git(repo, ['commit', '-q', '-m', 'crlf']);
    const lf = oid(repo);
    writeFileSync(file, 'x\r\n');
    const crlf = oid(repo);
    expect(crlf).not.toBe(lf);
    writeFileSync(file, 'x\n');
    expect(oid(repo)).toBe(lf);
  });

  it('a deleted tracked file is omitted and alters identity (§7.1 excludes missing files)', () => {
    const repo = makeRepo('snapshot-deleted-');
    const before = oid(repo);
    unlinkSync(path.join(repo, 'a.txt'));
    const after = oid(repo);
    expect(after).not.toBe(before);
    // The deleted path is no longer part of the selected set: restoring the
    // identical file returns exactly the original identity.
    writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
    expect(oid(repo)).toBe(before);
  });

  it('snapshots an unborn HEAD for both identity kinds (§15.2)', () => {
    const root = tempDir('snapshot-unborn-');
    const repo = path.join(root, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(repo, 'staged.txt'), 'planned\n');
    git(repo, ['add', 'staged.txt']);

    const raw = takeSnapshot(repo, { kind: 'worktree-raw' });
    expect(raw.identity.kind).toBe('worktree-raw');
    expect(raw.identity.algo).toBe('sha1');
    expect(raw.identity.oid).toMatch(/^[0-9a-f]{40}$/);

    const index = takeSnapshot(repo, { kind: 'index-tree' });
    expect(index.identity.kind).toBe('index-tree');
    // Staged content differs from nothing: not the empty tree.
    expect(index.identity.oid).not.toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(index.identity.oid).toMatch(/^[0-9a-f]{40}$/);

    unlinkSync(path.join(repo, 'staged.txt'));
    git(repo, ['reset', '-q', '--mixed']);
    const empty = takeSnapshot(repo, { kind: 'index-tree' });
    expect(empty.identity.oid).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  });

  it('linked worktrees have equal identity for equal content (§15.2)', () => {
    const root = tempDir('snapshot-worktree-');
    const repo = path.join(root, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-m', 'init']);
    const linked = path.join(root, 'linked');
    git(repo, ['worktree', 'add', '-q', '--detach', linked, 'main']);

    const primary = takeSnapshot(repo);
    const secondary = takeSnapshot(linked);
    expect(secondary.identity.oid).toBe(primary.identity.oid);
    expect(secondary.identity.algo).toBe(primary.identity.algo);

    // Divergence in one worktree must not be visible in the other.
    writeFileSync(path.join(linked, 'a.txt'), 'changed\n');
    expect(takeSnapshot(linked).identity.oid).not.toBe(primary.identity.oid);
    expect(takeSnapshot(repo).identity.oid).toBe(primary.identity.oid);
    rmSync(linked, { recursive: true, force: true });
  });

  it('SHA-256 repositories report algo sha256 with 64-hex oids (§15.2)', () => {
    const root = tempDir('snapshot-sha256-');
    const repo = path.join(root, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main', '--object-format=sha256']);
    writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-m', 'init']);

    const raw = takeSnapshot(repo, { kind: 'worktree-raw' });
    expect(raw.identity.algo).toBe('sha256');
    expect(raw.identity.oid).toMatch(/^[0-9a-f]{64}$/);

    const index = takeSnapshot(repo, { kind: 'index-tree' });
    expect(index.identity.algo).toBe('sha256');
    expect(index.identity.oid).toMatch(/^[0-9a-f]{64}$/);
    // Cross-kind comparison is meaningless (§7.1): kinds stay distinct.
    expect(index.identity.kind).not.toBe(raw.identity.kind);
  });

  it('SnapshotError reports the unmerged kind for index-tree on a conflicted index (§7.4)', () => {
    const repo = makeRepo('snapshot-unmerged-');
    git(repo, ['checkout', '-q', '-b', 'side']);
    writeFileSync(path.join(repo, 'a.txt'), 'side\n');
    git(repo, ['commit', '-q', '-am', 'side']);
    git(repo, ['checkout', '-q', 'main']);
    writeFileSync(path.join(repo, 'a.txt'), 'main\n');
    git(repo, ['commit', '-q', '-am', 'main']);
    expect(() => git(repo, ['merge', 'side'])).toThrow();

    const raw = takeSnapshot(repo, { kind: 'worktree-raw' });
    expect(raw.meta.flags.conflicted).toBe(true);

    let error: unknown;
    try {
      takeSnapshot(repo, { kind: 'index-tree' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SnapshotError);
    expect((error as SnapshotError).kind).toBe('unmerged');
  });
});

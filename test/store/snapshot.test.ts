import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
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

describe('snapshot consistency, retries and limits (spec §7.3 steps 4–7, §7.5; §15.2)', () => {
  /** Backdate a file's mtime so it is outside the 2 s racy window. */
  function backdate(file: string, seconds = 60): void {
    const past = new Date(Date.now() - seconds * 1000);
    utimesSync(file, past, past);
  }

  it('a file edited on every pass is retried twice and then reported unstable (§7.3 step 7)', () => {
    const repo = makeRepo('snapshot-unstable-');
    const file = path.join(repo, 'a.txt');
    backdate(file);
    const snapshot = takeSnapshot(repo, {
      hooks: {
        afterPass: (attempt) => {
          writeFileSync(file, `changed ${attempt}\n`);
        },
      },
    });
    expect(snapshot.meta.consistency.state).toBe('unstable');
    expect(snapshot.meta.consistency.passes).toBe(3);
    expect(snapshot.meta.consistency.retries).toBe(2);
    expect(snapshot.meta.consistency.changedPaths).toContain('a.txt');
    expect(snapshot.meta.consistency.changedPaths.length).toBeLessThanOrEqual(20);
  });

  it('a single mid-snapshot edit is caught by the retry and the snapshot ends stable (§7.3 step 7)', () => {
    const repo = makeRepo('snapshot-retry-once-');
    const file = path.join(repo, 'a.txt');
    backdate(file);
    const snapshot = takeSnapshot(repo, {
      hooks: {
        afterPass: (attempt) => {
          if (attempt === 0) {
            writeFileSync(file, 'edited once\n');
          }
        },
      },
    });
    expect(snapshot.meta.consistency.state).toBe('stable');
    expect(snapshot.meta.consistency.passes).toBe(2);
    expect(snapshot.meta.consistency.retries).toBe(1);
    expect(snapshot.meta.consistency.changedPaths).toEqual([]);
  });

  it('a rename-over between passes is caught via the inode change (§15.2)', () => {
    const repo = makeRepo('snapshot-rename-over-');
    const file = path.join(repo, 'a.txt');
    const other = path.join(repo, 'other.tmp');
    backdate(file);
    const snapshot = takeSnapshot(repo, {
      hooks: {
        afterPass: (attempt) => {
          if (attempt === 0) {
            writeFileSync(other, 'replacement\n');
            // rename(2) over the target swaps the inode even for equal sizes.
            renameSync(other, file);
          }
        },
      },
    });
    // Caught: the retry ran (an undetected change would leave retries at 0).
    expect(snapshot.meta.consistency.retries).toBeGreaterThanOrEqual(1);
    expect(snapshot.meta.consistency.state).toBe('stable');
    expect(snapshot.meta.consistency.passes).toBe(snapshot.meta.consistency.retries + 1);
  });

  it('a touch-only change (mtime, identical content) is accepted without a retry (§7.3 step 6)', () => {
    const repo = makeRepo('snapshot-touch-');
    const file = path.join(repo, 'a.txt');
    backdate(file);
    const snapshot = takeSnapshot(repo, {
      hooks: {
        afterPass: (attempt) => {
          if (attempt === 0) {
            const future = new Date(Date.now() + 5_000);
            utimesSync(file, future, future);
          }
        },
      },
    });
    expect(snapshot.meta.consistency.state).toBe('stable');
    expect(snapshot.meta.consistency.retries).toBe(0);
    expect(snapshot.meta.consistency.passes).toBe(1);
    expect(snapshot.meta.consistency.changedPaths).toEqual([]);
  });

  it('pinned known-undetected limitation: a same-size same-mtime rewrite between passes goes undetected (§7.5, §15.2)', async () => {
    const repo = makeRepo('snapshot-undetected-');
    const file = path.join(repo, 'a.txt'); // 'hello\n' — 6 bytes
    const past = new Date(Date.now() - 60_000);
    utimesSync(file, past, past);
    // Let the ctime from backdating age past the 2 s racy window; the racy
    // re-read is what would otherwise catch the rewrite (§7.3 step 4).
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    const before = takeSnapshot(repo);
    expect(before.meta.consistency.state).toBe('stable');
    expect(before.meta.consistency.racyFiles).toBe(0);

    const snapshot = takeSnapshot(repo, {
      hooks: {
        afterPass: (attempt) => {
          if (attempt === 0) {
            // Same byte length (6), content restored to the exact original mtime.
            writeFileSync(file, 'world\n');
            utimesSync(file, past, past);
          }
        },
      },
    });
    // The limitation is pinned, not hidden: verification reports stable and the
    // identity still reflects the pre-rewrite bytes (§7.5 "not detected").
    expect(snapshot.meta.consistency.state).toBe('stable');
    expect(snapshot.meta.consistency.retries).toBe(0);
    expect(snapshot.identity.oid).toBe(before.identity.oid);
  });

  it('files with fresh timestamps are marked racy and re-verified (§7.3 step 4)', () => {
    const repo = makeRepo('snapshot-racy-');
    const snapshot = takeSnapshot(repo);
    expect(snapshot.meta.consistency.state).toBe('stable');
    expect(snapshot.meta.consistency.racyFiles).toBeGreaterThanOrEqual(1);
  });
});

describe('index identity semantics (spec §7.4; §15.2 rows 990–991)', () => {
  it('index-tree reflects the staged tree and stagedMatchesWorktree flags differences (§7.4)', () => {
    const repo = makeRepo('snapshot-staged-');
    const staged = takeSnapshot(repo, { kind: 'index-tree' });
    expect(staged.identity.kind).toBe('index-tree');
    expect(staged.meta.stagedMatchesWorktree).toBe(true);
    // The index identity equals the HEAD tree for a clean checkout (the
    // identity is the staged tree; §7.1 kinds stay distinct from worktree-raw).
    expect(takeSnapshot(repo, { kind: 'index-tree' }).identity.oid).toBe(staged.identity.oid);

    writeFileSync(path.join(repo, 'a.txt'), 'worktree edit\n');
    const dirty = takeSnapshot(repo, { kind: 'index-tree' });
    // The index is unchanged by a worktree edit: identity stable…
    expect(dirty.identity.oid).toBe(staged.identity.oid);
    // …but the flag records that staged content no longer matches the worktree.
    expect(dirty.meta.stagedMatchesWorktree).toEqual({ differs: ['a.txt'] });

    git(repo, ['add', 'a.txt']);
    expect(takeSnapshot(repo, { kind: 'index-tree' }).meta.stagedMatchesWorktree).toBe(true);
    expect(takeSnapshot(repo, { kind: 'index-tree' }).identity.oid).not.toBe(staged.identity.oid);
  });

  it('M1-10: stagedMatchesWorktree reports sorted exact paths capped at 20 (§7.4)', () => {
    const repo = makeRepo('snapshot-staged-paths-');
    const files: Record<string, string> = {};
    for (let i = 0; i < 25; i += 1) {
      files[`p${String(i).padStart(2, '0')}.txt`] = `staged ${i}\n`;
    }
    for (const [rel, content] of Object.entries(files)) {
      writeFileSync(path.join(repo, rel), content);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'many files']);

    // Modify all 25 tracked files in the worktree without staging them.
    for (const rel of Object.keys(files)) {
      writeFileSync(path.join(repo, rel), `worktree ${rel}\n`);
    }
    const capped = takeSnapshot(repo, { kind: 'index-tree' });
    const expected = Object.keys(files).sort().slice(0, 20);
    expect(capped.meta.stagedMatchesWorktree).toEqual({ differs: expected });

    // Exact paths across edit and deletion, sorted; staging clears them again.
    const repo2 = makeRepo('snapshot-staged-exact-');
    writeFileSync(path.join(repo2, 'b.txt'), 'b staged\n');
    writeFileSync(path.join(repo2, 'a.txt'), 'a staged\n');
    git(repo2, ['add', '-A']);
    git(repo2, ['commit', '-q', '-m', 'two files']);
    writeFileSync(path.join(repo2, 'b.txt'), 'b edit\n');
    rmSync(path.join(repo2, 'a.txt'));
    const exact = takeSnapshot(repo2, { kind: 'index-tree' });
    expect(exact.meta.stagedMatchesWorktree).toEqual({ differs: ['a.txt', 'b.txt'] });
  });

  it('an unmerged index makes index-tree fail while worktree-raw still succeeds (§7.4)', () => {
    const repo = makeRepo('snapshot-conflict2-');
    git(repo, ['checkout', '-q', '-b', 'side']);
    writeFileSync(path.join(repo, 'a.txt'), 'side\n');
    git(repo, ['commit', '-q', '-am', 'side']);
    git(repo, ['checkout', '-q', 'main']);
    writeFileSync(path.join(repo, 'a.txt'), 'main\n');
    git(repo, ['commit', '-q', '-am', 'main']);
    expect(() => git(repo, ['merge', 'side'])).toThrow();

    const raw = takeSnapshot(repo, { kind: 'worktree-raw' });
    expect(raw.meta.flags.conflicted).toBe(true);

    let caught: unknown;
    try {
      takeSnapshot(repo, { kind: 'index-tree' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SnapshotError);
    expect((caught as SnapshotError).kind).toBe('unmerged');

    // Completing the merge clears the conflict: index-tree succeeds again.
    writeFileSync(path.join(repo, 'a.txt'), 'resolved\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-am', 'merge']);
    expect(takeSnapshot(repo, { kind: 'index-tree' }).meta.flags.conflicted).toBe(false);
  });

  it('sparse checkouts are labelled in coverage (§7.4)', () => {
    const repo = makeRepo('snapshot-sparse-');
    git(repo, ['sparse-checkout', 'set', '--no-cone', 'a.txt']);
    try {
      const snap = takeSnapshot(repo);
      expect(snap.meta.coverage.sparse).toBe(true);
      expect(snap.identity.oid).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      git(repo, ['sparse-checkout', 'disable']);
    }
    expect(takeSnapshot(repo).meta.coverage.sparse).toBe(false);
  });

  it('nested repositories are labelled as coverage (§7.4); gitlinks are gitlink-only (§7.1)', () => {
    const repo = makeRepo('snapshot-nested-');
    const nested = path.join(repo, 'nested');
    mkdirSync(nested);
    git(nested, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(nested, 'x.txt'), 'x\n');
    const snap = takeSnapshot(repo);
    expect(snap.meta.coverage.nestedRepos).toContain('nested');
    expect(snap.meta.coverage.submodules).toBe('none');
    expect(snap.identity.oid).toMatch(/^[0-9a-f]{40}$/);

    // A gitlink is recorded gitlink-only (the pointer oid, not the contents).
    const sub = path.join(repo, 'sub');
    mkdirSync(sub);
    git(sub, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(sub, 'inner.txt'), 'inner\n');
    git(sub, ['add', 'inner.txt']);
    git(sub, ['commit', '-q', '-m', 'sub']);
    git(repo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', './sub', 'sub']);
    const withSub = takeSnapshot(repo);
    expect(withSub.meta.coverage.submodules).toBe('gitlink-only');
    expect(withSub.identity.oid).not.toBe(snap.identity.oid);
  });

  it('in-progress operations are flagged from git-dir state (§7.4)', () => {
    const repo = makeRepo('snapshot-operation-');
    expect(takeSnapshot(repo).meta.flags.operation).toBeUndefined();

    git(repo, ['checkout', '-q', '-b', 'side']);
    writeFileSync(path.join(repo, 'a.txt'), 'side\n');
    git(repo, ['commit', '-q', '-am', 'side']);
    git(repo, ['checkout', '-q', 'main']);
    writeFileSync(path.join(repo, 'a.txt'), 'main\n');
    git(repo, ['commit', '-q', '-am', 'main']);
    expect(() => git(repo, ['merge', 'side'])).toThrow();
    try {
      expect(takeSnapshot(repo).meta.flags.operation).toBe('merge');
      // The worktree identity still resolves during the operation (§7.3).
      expect(takeSnapshot(repo).identity.oid).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      git(repo, ['merge', '--abort']);
    }
    expect(takeSnapshot(repo).meta.flags.operation).toBeUndefined();
  });

  it('inherits GIT_INDEX_FILE from the environment (pre-commit context, §7.4)', () => {
    const repo = makeRepo('snapshot-indexfile-');
    // The real index still holds the committed content; only the inherited
    // index receives the edit — exactly what a pre-commit hook's env implies.
    writeFileSync(path.join(repo, 'a.txt'), 'worktree edit\n');
    const inherited = path.join(repo, '.staged-index');
    execFileSync('git', ['update-index', '--add', 'a.txt'], {
      cwd: repo,
      env: { ...process.env, GIT_INDEX_FILE: inherited },
    });

    const previous = process.env.GIT_INDEX_FILE;
    process.env.GIT_INDEX_FILE = inherited;
    try {
      const snap = takeSnapshot(repo, { kind: 'index-tree' });
      // The inherited index holds the staged edit: distinct from the real index.
      const realIndex = takeSnapshot(repo, {
        kind: 'index-tree',
        indexFile: path.join(repo, '.git', 'index'),
      });
      expect(snap.identity.oid).not.toBe(realIndex.identity.oid);
      expect(snap.meta.stagedMatchesWorktree).toBe(true);
      // The worktree-raw identity is unaffected by index inheritance.
      expect(takeSnapshot(repo, { kind: 'worktree-raw' }).identity.oid).toMatch(
        /^[0-9a-f]{40}$/,
      );
    } finally {
      if (previous === undefined) {
        delete process.env.GIT_INDEX_FILE;
      } else {
        process.env.GIT_INDEX_FILE = previous;
      }
    }
    rmSync(inherited, { force: true });
  });
});

describe('configuration and ignore-rule identity (spec §15.2 rows 988, 992)', () => {
  it('editing .agentkit/config.yml changes identity; XDG state never does (row 988)', () => {
    const repo = makeRepo('snapshot-config-');
    mkdirSync(path.join(repo, '.agentkit'));
    const config = path.join(repo, '.agentkit', 'config.yml');
    writeFileSync(config, 'version: 1\n');
    const baseline = takeSnapshot(repo);
    expect(baseline.identity.oid).toMatch(/^[0-9a-f]{40}$/);

    // The committed configuration participates in the selected set.
    writeFileSync(config, 'version: 2\n');
    const edited = takeSnapshot(repo);
    expect(edited.identity.oid).not.toBe(baseline.identity.oid);
    expect(edited.meta.selection.ignoreDigest).toEqual(baseline.meta.selection.ignoreDigest);

    // AgentKit state living in XDG is outside the repository: never identity.
    const stateFile = path.join(process.env.XDG_STATE_HOME!, 'agentkit', 'state.json');
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, '{"seq":1}\n');
    const withXdgState = takeSnapshot(repo);
    expect(withXdgState.identity.oid).toBe(edited.identity.oid);
    expect(withXdgState.meta.selection.ignoreDigest).toEqual(
      edited.meta.selection.ignoreDigest,
    );
    writeFileSync(stateFile, '{"seq":2}\n');
    expect(takeSnapshot(repo).identity.oid).toBe(edited.identity.oid);
  });

  it('core.fileMode=false pins tracked modes to the index (row 988 config identity)', () => {
    const repo = makeRepo('snapshot-filemode-');
    const file = path.join(repo, 'a.txt');
    const committed = takeSnapshot(repo).identity.oid;

    git(repo, ['config', 'core.fileMode', 'false']);
    chmodSync(file, 0o755);
    // The mode is taken from the index, not from stat: identity unchanged.
    expect(takeSnapshot(repo).identity.oid).toBe(committed);

    git(repo, ['config', 'core.fileMode', 'true']);
    // With fileMode honoured, the same chmod alters identity.
    expect(takeSnapshot(repo).identity.oid).not.toBe(committed);
    chmodSync(file, 0o644);
    expect(takeSnapshot(repo).identity.oid).toBe(committed);
  });

  it('an ignore pattern matching nothing changes ignoreDigest but not identity (row 992)', () => {
    const repo = makeRepo('snapshot-ignore-noop-');
    const baseline = takeSnapshot(repo);

    appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'nomatch-*.xyz\n');
    const noop = takeSnapshot(repo);
    expect(noop.identity.oid).toBe(baseline.identity.oid);
    expect(noop.meta.selection.ignoreDigest).not.toEqual(baseline.meta.selection.ignoreDigest);

    // The same for the XDG global excludes file (core.excludesFile default).
    const xdgIgnore = path.join(process.env.XDG_CONFIG_HOME!, 'git', 'ignore');
    mkdirSync(path.dirname(xdgIgnore), { recursive: true });
    writeFileSync(xdgIgnore, 'alsonomatch-*.abc\n');
    const noopGlobal = takeSnapshot(repo);
    expect(noopGlobal.identity.oid).toBe(baseline.identity.oid);
    expect(noopGlobal.meta.selection.ignoreDigest).not.toEqual(
      noop.meta.selection.ignoreDigest,
    );
  });

  it('an ignore pattern matching a file changes identity (row 992)', () => {
    const repo = makeRepo('snapshot-ignore-match-');
    writeFileSync(path.join(repo, 'data.txt'), 'payload\n');
    const baseline = takeSnapshot(repo);
    expect(baseline.meta.selection.untrackedCount).toBe(1);

    // The XDG global excludes file hides the untracked file: leaves the set.
    const xdgIgnore = path.join(process.env.XDG_CONFIG_HOME!, 'git', 'ignore');
    mkdirSync(path.dirname(xdgIgnore), { recursive: true });
    writeFileSync(xdgIgnore, 'data.txt\n');
    const hidden = takeSnapshot(repo);
    expect(hidden.identity.oid).not.toBe(baseline.identity.oid);
    expect(hidden.meta.selection.untrackedCount).toBe(0);
    expect(hidden.meta.selection.ignoreDigest).not.toEqual(baseline.meta.selection.ignoreDigest);

    // .git/info/exclude hiding an already-visible file behaves identically.
    rmSync(xdgIgnore);
    appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'data.txt\n');
    const hiddenLocal = takeSnapshot(repo);
    expect(hiddenLocal.identity.oid).not.toBe(baseline.identity.oid);
    expect(hiddenLocal.meta.selection.untrackedCount).toBe(0);
    expect(hiddenLocal.identity.oid).toBe(hidden.identity.oid);
  });
});

describe('coverage.moved — submodule HEAD label (spec §7.4 prose; proposed erratum M1-08)', () => {
  function repoWithSubmodule(prefix: string): { repo: string; subDir: string } {
    const repo = makeRepo(prefix);
    const ext = path.join(path.dirname(repo), 'ext');
    mkdirSync(ext);
    git(ext, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(ext, 'inner.txt'), 'v1\n');
    git(ext, ['add', 'inner.txt']);
    git(ext, ['commit', '-q', '-m', 'v1']);
    git(repo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', ext, 'sub']);
    git(repo, ['commit', '-q', '-m', 'add submodule']);
    return { repo, subDir: path.join(repo, 'sub') };
  }

  it('reports moved when the submodule HEAD differs from the index gitlink, without changing identity', () => {
    const { repo, subDir } = repoWithSubmodule('snapshot-moved-');
    const clean = takeSnapshot(repo);
    expect(clean.meta.coverage.submodules).toBe('gitlink-only');
    expect(clean.meta.coverage.moved).toBeUndefined();

    writeFileSync(path.join(subDir, 'inner.txt'), 'v2\n');
    git(subDir, ['commit', '-q', '-am', 'v2']);
    const movedRaw = takeSnapshot(repo);
    expect(movedRaw.meta.coverage.moved).toEqual(['sub']);
    // Gitlink pointer only: the moved checkout is a coverage label, not identity.
    expect(movedRaw.identity.oid).toBe(clean.identity.oid);
    expect(takeSnapshot(repo, { kind: 'index-tree' }).meta.coverage.moved).toEqual(['sub']);

    // Returning the submodule HEAD to the recorded gitlink clears moved.
    git(subDir, ['checkout', '-q', 'HEAD~1']);
    expect(takeSnapshot(repo).meta.coverage.moved).toBeUndefined();
  });

  it('reports moved when the submodule HEAD cannot be resolved (unreadable metadata)', () => {
    const { repo, subDir } = repoWithSubmodule('snapshot-moved-unresolve-');
    // Corrupt the submodule gitdir pointer: rev-parse cannot resolve HEAD.
    writeFileSync(path.join(subDir, '.git'), 'gitdir: /nonexistent/submodule-gitdir\n');
    const snap = takeSnapshot(repo);
    expect(snap.meta.coverage.moved).toEqual(['sub']);
  });

  it('nested untracked repositories are listed in nestedRepos, never in moved', () => {
    const repo = makeRepo('snapshot-nested-moved-');
    const nested = path.join(repo, 'nested');
    mkdirSync(nested);
    git(nested, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(nested, 'x.txt'), 'x\n');
    git(nested, ['add', 'x.txt']);
    git(nested, ['commit', '-q', '-m', 'x']);
    const snap = takeSnapshot(repo);
    expect(snap.meta.coverage.nestedRepos).toContain('nested');
    expect(snap.meta.coverage.moved).toBeUndefined();
  });
});

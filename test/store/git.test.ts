import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GitCommandRejectedError,
  GitError,
  runGit,
  runGitText,
  validateGitArgs,
} from '../../src/store/git.js';

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, prefix));
}

function makeRepo(): string {
  const root = tempDir('git-helper-');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  execFileSync('git', ['add', 'a.txt'], { cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });
  return repo;
}

describe('hardened Git helper whitelist', () => {
  it.each([
    ['add', '.'],
    ['status'],
    ['diff'],
    ['diff-files'],
    ['ls-files', '-m'],
    ['ls-files', '-ms'],
    ['ls-files', '--modified'],
    ['checkout-index', '-a'],
    ['update-index', 'a.txt'],
    ['write-tree'],
    ['diff-tree', 'HEAD'],
    ['config', 'user.name'],
    ['stash', 'list'],
  ])('rejects %j', (...args: string[]) => {
    expect(() => validateGitArgs(args)).toThrow(GitCommandRejectedError);
  });

  it('rejects forbidden subcommands before spawning any process', () => {
    const root = tempDir('git-sentinel-');
    const fakeBin = path.join(root, 'bin');
    mkdirSync(fakeBin);
    const marker = path.join(root, 'spawned');
    const fakeGit = path.join(fakeBin, 'git');
    writeFileSync(fakeGit, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
    chmodSync(fakeGit, 0o755);

    for (const args of [['add', '.'], ['status'], ['diff'], ['diff-files'], ['ls-files', '-m']]) {
      expect(() =>
        runGit(args, { cwd: root, env: { ...process.env, PATH: fakeBin } }),
      ).toThrow(GitCommandRejectedError);
    }
    expect(existsSync(marker)).toBe(false);
  });
});

describe('hardened Git helper cat-file blob whitelist (M4-LBL-9 / D3)', () => {
  it('validates oid as exactly 40 or 64 lowercase hex before spawning', () => {
    expect(() => validateGitArgs(['cat-file', 'blob', 'a'.repeat(40)])).not.toThrow();
    expect(() => validateGitArgs(['cat-file', 'blob', 'b'.repeat(64)])).not.toThrow();

    const root = tempDir('git-catfile-oid-spawn-');
    const fakeBin = path.join(root, 'bin');
    mkdirSync(fakeBin);
    const marker = path.join(root, 'spawned');
    const fakeGit = path.join(fakeBin, 'git');
    writeFileSync(fakeGit, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
    chmodSync(fakeGit, 0o755);
    const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` };

    const invalidOids = [
      '',
      'a'.repeat(39),
      'a'.repeat(41),
      'a'.repeat(63),
      'a'.repeat(65),
      'a'.repeat(4),
      'A'.repeat(40),
      'g'.repeat(40),
      `-${'a'.repeat(39)}`,
      '--batch',
      '-p',
      '-t',
      ` ${'a'.repeat(40)}`,
      `${'a'.repeat(40)} `,
      `${'a'.repeat(40)}\n`,
      `${'a'.repeat(40)}\0`,
      `\0${'a'.repeat(40)}`,
      'HEAD:a.txt',
    ];
    for (const oid of invalidOids) {
      expect(
        () => runGit(['cat-file', 'blob', oid], { cwd: root, env }),
        JSON.stringify(oid),
      ).toThrow(GitCommandRejectedError);
      expect(existsSync(marker), JSON.stringify(oid)).toBe(false);
    }
  });

  it('refuses --batch/--filters/--textconv/-p/-t and non-blob forms before spawning', () => {
    const root = tempDir('git-catfile-option-spawn-');
    const fakeBin = path.join(root, 'bin');
    mkdirSync(fakeBin);
    const marker = path.join(root, 'spawned');
    const fakeGit = path.join(fakeBin, 'git');
    writeFileSync(fakeGit, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
    chmodSync(fakeGit, 0o755);
    const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` };
    const oid = 'a'.repeat(40);
    const refused: string[][] = [
      ['cat-file', '--batch', oid],
      ['cat-file', 'blob', '--batch'],
      ['cat-file', 'blob', oid, '--batch'],
      ['cat-file', '--batch-check', oid],
      ['cat-file', 'blob', '--filters'],
      ['cat-file', 'blob', oid, '--filters'],
      ['cat-file', 'blob', '--textconv'],
      ['cat-file', 'blob', oid, '--textconv'],
      ['cat-file', '-p', oid],
      ['cat-file', 'blob', oid, '-p'],
      ['cat-file', '-t', oid],
      ['cat-file', 'blob', oid, '-t'],
      ['cat-file', 'blob', 'blob'],
      ['cat-file', 'commit', oid],
      ['cat-file', 'tree', oid],
      ['cat-file', 'tag', oid],
      ['cat-file', 'blob'],
      ['cat-file', 'blob', oid, 'extra'],
    ];
    for (const args of refused) {
      expect(() => validateGitArgs(args), JSON.stringify(args)).toThrow(GitCommandRejectedError);
      expect(
        () => runGit(args, { cwd: root, env }),
        JSON.stringify(args),
      ).toThrow(GitCommandRejectedError);
      expect(existsSync(marker), JSON.stringify(args)).toBe(false);
    }
  });

  it('cat-file blob allowed; only blob type; filters/textconv sentinel never run', () => {
    const repo = makeRepo();
    const blob = runGitText(['rev-parse', 'HEAD:a.txt'], { cwd: repo });
    expect(blob).toMatch(/^[0-9a-f]{40}$/);
    const tree = runGitText(['rev-parse', 'HEAD^{tree}'], { cwd: repo });
    expect(runGit(['cat-file', 'blob', blob], { cwd: repo }).stdout.toString('utf8')).toBe('hello\n');

    for (const args of [
      ['cat-file', 'commit', blob],
      ['cat-file', 'tree', tree],
      ['cat-file', 'tag', blob],
      ['cat-file', 'blob', '--filters'],
      ['cat-file', 'blob', blob, '--filters'],
      ['cat-file', 'blob', blob, '--textconv'],
      ['cat-file', 'blob', '--batch'],
      ['cat-file', 'blob'],
      ['cat-file', 'blob', blob, 'extra'],
      ['cat-file', 'blob', 'HEAD:a.txt'],
      ['cat-file', 'blob', blob.toUpperCase()],
    ]) {
      expect(() => validateGitArgs(args), JSON.stringify(args)).toThrow(GitCommandRejectedError);
    }

    const root = tempDir('git-catfile-sentinel-');
    const sentinel = path.join(root, 'sentinel');
    const script = path.join(root, 'sentinel.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${sentinel}'\ncat\n`, { mode: 0o755 });
    chmodSync(script, 0o755);
    writeFileSync(path.join(repo, '.gitattributes'), '* filter=evil diff=evil\n');
    execFileSync('git', ['config', 'filter.evil.smudge', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.clean', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.process', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'diff.evil.textconv', `${script}`], { cwd: repo });
    const out = runGit(['cat-file', 'blob', blob], { cwd: repo }).stdout.toString('utf8');
    expect(out).toBe('hello\n');
    expect(existsSync(sentinel)).toBe(false);
  });

  it('refuses tree, commit and tag oids passed to cat-file blob', () => {
    const repo = makeRepo();
    const commit = runGitText(['rev-parse', 'HEAD'], { cwd: repo });
    const tree = runGitText(['rev-parse', 'HEAD^{tree}'], { cwd: repo });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'tag', '-a', 'v1', '-m', 'tag'],
      { cwd: repo },
    );
    const tag = runGitText(['rev-parse', 'v1'], { cwd: repo });
    for (const oid of [tree, commit, tag]) {
      expect(oid, oid).toMatch(/^[0-9a-f]{40}$/);
      expect(() => runGit(['cat-file', 'blob', oid], { cwd: repo }), oid).toThrow(GitError);
    }
  });

  it('a configured clean filter or textconv that writes a sentinel never runs via cat-file', () => {
    const repo = makeRepo();
    const blob = runGitText(['rev-parse', 'HEAD:a.txt'], { cwd: repo });
    const root = tempDir('git-catfile-filter-clean-');
    const sentinel = path.join(root, 'sentinel-clean');
    const clean = path.join(root, 'clean.sh');
    const textconv = path.join(root, 'textconv.sh');
    writeFileSync(clean, `#!/bin/sh\ntouch '${sentinel}'\ncat\n`, { mode: 0o755 });
    writeFileSync(textconv, `#!/bin/sh\ntouch '${sentinel}'\ncat "$1"\n`, { mode: 0o755 });
    chmodSync(clean, 0o755);
    chmodSync(textconv, 0o755);
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=evil diff=evil\n');
    execFileSync('git', ['config', 'filter.evil.clean', clean], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.smudge', clean], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.process', clean], { cwd: repo });
    execFileSync('git', ['config', 'diff.evil.textconv', textconv], { cwd: repo });
    expect(runGit(['cat-file', 'blob', blob], { cwd: repo }).stdout.toString('utf8')).toBe('hello\n');
    expect(existsSync(sentinel)).toBe(false);
  });
});

describe('hardened Git helper environment', () => {
  it('scrubs inherited GIT_* variables and sets the required hardening env', () => {
    const repo = makeRepo();
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const root = tempDir('git-env-');
    const fakeBin = path.join(root, 'bin');
    mkdirSync(fakeBin);
    const capture = path.join(root, 'capture.json');
    const wrapper = path.join(fakeBin, 'git');
    writeFileSync(
      wrapper,
      `#!/usr/bin/env node
const fs = require('node:fs');
const cp = require('node:child_process');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ args, env: process.env }));
const r = cp.spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit', env: process.env });
process.exit(r.status ?? 1);
`,
      { mode: 0o755 },
    );
    chmodSync(wrapper, 0o755);

    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      GIT_DIR: '/should/be/stripped',
      GIT_WORK_TREE: '/should/be/stripped',
      GIT_INDEX_FILE: '/inherited/index',
      GIT_CONFIG_GLOBAL: '/inherited/config',
      GIT_CONFIG_COUNT: '1',
      GIT_OBJECT_DIRECTORY: '/inherited/objects',
    };
    runGit(['rev-parse', '--show-toplevel'], { cwd: repo, env });
    const first = JSON.parse(readFileSync(capture, 'utf8')) as {
      args: string[];
      env: Record<string, string>;
    };
    expect(first.args.slice(0, 4)).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
    ]);
    expect(first.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(first.env.LC_ALL).toBe('C');
    expect(first.env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(first.env.GIT_CONFIG_NOSYSTEM).toBe('1');
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_CONFIG_GLOBAL',
      'GIT_CONFIG_COUNT',
      'GIT_OBJECT_DIRECTORY',
    ]) {
      expect(first.env[key]).toBeUndefined();
    }

    const indexFile = path.join(root, 'explicit.index');
    runGit(['rev-parse', '--show-toplevel'], { cwd: repo, env, indexFile });
    const second = JSON.parse(readFileSync(capture, 'utf8')) as {
      env: Record<string, string>;
    };
    expect(second.env.GIT_INDEX_FILE).toBe(indexFile);
  });

  it('enforces a timeout', () => {
    const root = tempDir('git-timeout-');
    const fakeBin = path.join(root, 'bin');
    mkdirSync(fakeBin);
    const wrapper = path.join(fakeBin, 'git');
    writeFileSync(wrapper, '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
    chmodSync(wrapper, 0o755);
    const started = Date.now();
    expect(() =>
      runGit(['rev-parse', '--show-toplevel'], {
        cwd: root,
        timeoutMs: 100,
        env: { ...process.env, PATH: fakeBin },
      }),
    ).toThrow(GitError);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('hardened Git helper sentinel scripts', () => {
  it('runs every allowed subcommand without firing filters, fsmonitor or hooks', () => {
    const repo = makeRepo();
    const root = tempDir('git-sentinel-scripts-');
    const sentinel = path.join(root, 'sentinel');
    const script = path.join(root, 'sentinel.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${sentinel}'\ncat\n`, { mode: 0o755 });
    chmodSync(script, 0o755);

    writeFileSync(path.join(repo, '.gitattributes'), '* filter=evil\n');
    execFileSync('git', ['config', 'filter.evil.clean', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.smudge', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'filter.evil.process', `${script}`], { cwd: repo });
    execFileSync('git', ['config', 'core.fsmonitor', script], { cwd: repo });
    for (const hook of [
      'pre-commit',
      'post-commit',
      'pre-auto-gc',
      'reference-transaction',
      'post-checkout',
      'post-index-change',
    ]) {
      const hookPath = path.join(repo, '.git', 'hooks', hook);
      writeFileSync(hookPath, `#!/bin/sh\ntouch '${sentinel}'\n`, { mode: 0o755 });
      chmodSync(hookPath, 0o755);
    }

    const indexFile = path.join(root, 'tmp.index');
    const blobOid = createHash('sha1').update('hello\n').digest('hex');
    runGit(['rev-parse', '--show-toplevel'], { cwd: repo });
    runGit(['rev-parse', '--git-common-dir'], { cwd: repo });
    runGit(['rev-parse', '--git-dir'], { cwd: repo });
    runGit(['rev-parse', '--show-object-format'], { cwd: repo });
    runGit(['ls-files', '-z', '-s'], { cwd: repo });
    runGit(['ls-files', '-z', '-o', '--exclude-standard'], { cwd: repo });
    runGit(['config', '--get', 'core.fsmonitor'], { cwd: repo });
    runGit(['update-index', '-z', '--index-info'], {
      cwd: repo,
      indexFile,
      input: `100644 ${blobOid}\ta.txt\0`,
    });
    const tree = runGitText(['write-tree', '--missing-ok'], { cwd: repo, indexFile });
    expect(tree).toMatch(/^[0-9a-f]{40}$/);
    runGit(['diff-tree', '--name-only', 'HEAD'], { cwd: repo });

    expect(existsSync(sentinel)).toBe(false);
  });

  it('confirms update-index --index-info -z input format', () => {
    const repo = makeRepo();
    const root = tempDir('git-index-info-');
    const indexFile = path.join(root, 'tmp.index');
    const blobA = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      encoding: 'utf8',
      input: 'A\n',
    }).trim();
    const blobB = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      encoding: 'utf8',
      input: 'B\n',
    }).trim();
    runGit(['update-index', '-z', '--index-info'], {
      cwd: repo,
      indexFile,
      input: `100644 ${blobA}\ta.txt\0` + `100755 ${blobB}\tb.sh\0`,
    });
    const tree = runGitText(['write-tree', '--missing-ok'], { cwd: repo, indexFile });
    const expectedTree = execFileSync('git', ['mktree'], {
      cwd: repo,
      encoding: 'utf8',
      input: `100644 blob ${blobA}\ta.txt\n100755 blob ${blobB}\tb.sh\n`,
    }).trim();
    expect(tree).toBe(expectedTree);
  });
});

import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  HOOK_BEGIN_MARKER,
  HOOK_END_MARKER,
} from '../../src/modules/verify/hook.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  cliPath,
  countCheckResults,
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

const PASS_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const FAIL_CONFIG = `version: 1
checks:
  bad:
    run: [node, -e, process.exit(1)]
    tools: [node]
requirements:
  completion:
    - { check: bad, minCoverage: full }
`;

const EDIT_TIER_CONFIG = `version: 1
checks:
  edit-only:
    run: [node, -e, process.exit(1)]
    tools: [node]
    on: [edit]
requirements:
  completion:
    - { check: edit-only, minCoverage: full }
`;

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BOOTSTRAP_PATH = path.join(PROJECT_ROOT, 'dist', 'hook-bootstrap.cjs');

function hookPath(fx: CliFixture): string {
  return path.join(fx.repoDir, '.git', 'hooks', 'pre-commit');
}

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
    at: '2026-12-24T10:00:00.000Z',
    via: 'tty-prompt',
  });
}

/** One `git commit` attempt: the hook runs with baked absolute paths, no PATH shim. */
function commit(
  fx: CliFixture,
  message: string,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', ['commit', '-m', message], {
    cwd: fx.repoDir,
    env: fx.env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

describe('git pre-commit integration (spec §14 init/uninstall, §17 M2; M2-R-5)', () => {
  it('M2-R-5: hook blocks an untrusted repo (exit 20) without running checks', () => {
    const fx = makeCliFixture('precommit-untrusted-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'one\n' },
    });
    expect(runCli(fx, ['init', '--apply']).status).toBe(0);
    expect(existsSync(hookPath(fx))).toBe(true);
    const hook = readFileSync(hookPath(fx), 'utf8');
    expect(hook).toContain(HOOK_BEGIN_MARKER);
    expect(hook).toContain(HOOK_END_MARKER);
    expect(hook).toContain(process.execPath);
    expect(hook).toContain(cliPath);

    git(fx, ['add', '-A']);
    const attempt = commit(fx, 'should not land');
    expect(attempt.status).not.toBe(0);
    expect(attempt.stdout + attempt.stderr).toContain('untrusted (first-seen)');
    expect(attempt.stdout + attempt.stderr).toContain('verdict=unverified');
    // Commit did not land.
    expect(() => git(fx, ['rev-parse', 'HEAD'])).toThrow();
    // Nothing was executed (§10.2).
    expect(git(fx, ['status', '--porcelain'])).toContain('a.txt');
  }, 120_000);

  it('M2-R-5: hook blocks on unsatisfied (exit 10) and passes on satisfied (exit 0)', async () => {
    const fx = makeCliFixture('precommit-gate-', {
      files: { '.agentkit/config.yml': FAIL_CONFIG, 'a.txt': 'one\n' },
    });
    expect(runCli(fx, ['init', '--apply']).status).toBe(0);
    await approve(fx);

    git(fx, ['add', '-A']);
    const blocked = commit(fx, 'failing checks');
    expect(blocked.status).not.toBe(0);
    expect(blocked.stdout + blocked.stderr).toContain('verdict=unsatisfied');
    expect(blocked.stdout + blocked.stderr).toContain('status=failed');
    expect(() => git(fx, ['rev-parse', 'HEAD'])).toThrow();

    // Make the check pass: rewrite config to a passing check (trust re-approved).
    writeFileSync(
      path.join(fx.repoDir, '.agentkit', 'config.yml'),
      PASS_CONFIG,
    );
    await approve(fx);
    git(fx, ['add', '-A']);
    const landed = commit(fx, 'passing checks');
    expect(landed.status).toBe(0);
    expect(landed.stdout + landed.stderr).toContain('verdict=satisfied');
    expect(git(fx, ['log', '--oneline'])).toContain('passing checks');
  }, 180_000);

  it('M1-10: commit.pre reports staged vs worktree differences and exact paths', async () => {
    const fx = makeCliFixture('precommit-staged-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'one\n', 'b.txt': 'two\n' },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    // Unstaged edits after staging make the working tree differ from the index.
    writeFileSync(path.join(fx.repoDir, 'b.txt'), 'two worktree\n');
    writeFileSync(path.join(fx.repoDir, 'a.txt'), 'one worktree\n');
    const result = spawnSync(
      process.execPath,
      [
        BOOTSTRAP_PATH,
        '--agent',
        'git',
        '--event',
        'commit.pre',
        '--class',
        'gate',
      ],
      { cwd: fx.repoDir, env: fx.env, encoding: 'utf8' },
    );
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    expect(result.status).toBe(0);
    expect(output).toContain('staged-worktree: differs');
    expect(output).toContain('working tree');
    expect(output).toContain('paths=a.txt,b.txt');
  }, 120_000);

  it('M2-R-5: init is idempotent, refuses user hooks, uninstall removes only ours (D6)', () => {
    const fx = makeCliFixture('precommit-idem-', {
      files: { '.agentkit/config.yml': PASS_CONFIG },
    });
    expect(runCli(fx, ['init', '--apply']).status).toBe(0);
    const first = readFileSync(hookPath(fx), 'utf8');
    expect(first).toContain(HOOK_BEGIN_MARKER);
    expect(first).toContain(HOOK_END_MARKER);

    // Second apply: already installed, config untouched.
    const again = runCli(fx, ['init', '--apply']);
    expect(again.stdout).toContain('hook=already');
    expect(readFileSync(hookPath(fx), 'utf8')).toBe(first);

    // User-authored hook without our marker → refuse (never clobber).
    writeFileSync(hookPath(fx), '#!/bin/sh\necho user\n', { mode: 0o755 });
    const refused = runCli(fx, ['init', '--apply']);
    expect(refused.stdout).toContain('hook=refuse');
    expect(readFileSync(hookPath(fx), 'utf8')).toBe('#!/bin/sh\necho user\n');

    // Uninstall leaves a user hook alone and removes ours.
    const uninstallUser = runCli(fx, ['uninstall']);
    expect(uninstallUser.stdout).toContain('hook=absent');
    expect(readFileSync(hookPath(fx), 'utf8')).toBe('#!/bin/sh\necho user\n');

    // Put our marker block back (init refuses to touch a user hook, by
    // design), then uninstall removes exactly the agentkit block.
    writeFileSync(
      hookPath(fx),
      `#!/bin/sh\n${HOOK_BEGIN_MARKER}\nexec '/usr/bin/node' '/opt/cli.js' verify --tier commit\n${HOOK_END_MARKER}\n`,
      { mode: 0o755 },
    );
    const removed = runCli(fx, ['uninstall']);
    expect(removed.stdout).toContain('hook=remove');
    const after = readFileSync(hookPath(fx), 'utf8');
    expect(after).toContain('#!/bin/sh');
    expect(after).not.toContain(HOOK_BEGIN_MARKER);
    expect(after).not.toContain(HOOK_END_MARKER);
    expect(after).not.toContain('verify --tier commit');
  }, 120_000);

  it('M3-R-4: edit-tier selection + trust gating in hook pipeline; git pre-commit bootstrap stays hard backstop', async () => {
    const fx = makeCliFixture('precommit-m3-r4-', {
      files: {
        '.agentkit/config.yml': EDIT_TIER_CONFIG,
        'notes.md': 'x\n',
      },
    });
    const editInput = JSON.stringify({
      tool: 'edit',
      sessionID: 'ses_m3_r4',
      id: 'call_m3_r4',
      input: { path: 'notes.md' },
      status: 'completed',
      result: { output: 'edited', content: [], metadata: {} },
    });
    const hookArgs = [
      'hook',
      '--agent',
      'opencode',
      '--event',
      'tool.execute.after',
      '--class',
      'observe',
    ];

    // Untrusted check set: edit tier does not run repo-defined checks.
    const untrustedHook = runCli(fx, hookArgs, { input: editInput });
    expect(untrustedHook.status).toBe(0);
    const untrustedJson = JSON.parse(untrustedHook.stdout.trim()) as {
      verdict: string;
      report: string;
    };
    expect(untrustedJson.verdict).toBe('warn');
    expect(untrustedJson.report).toContain('UNVERIFIED');
    expect(untrustedJson.report).toContain('untrusted (first-seen)');
    expect(untrustedJson.report).toContain('check edit-only: source=not-run');
    expect(countCheckResults(fx)).toBe(0);

    // Trusted: the edit tier selects the `on: [edit]` check and reports its
    // failed result through the edit feedback path.
    await approve(fx);
    const trustedHook = runCli(fx, hookArgs, { input: editInput });
    expect(trustedHook.status).toBe(0);
    const trustedJson = JSON.parse(trustedHook.stdout.trim()) as {
      verdict: string;
      report: string;
    };
    expect(trustedJson.verdict).toBe('warn');
    expect(trustedJson.report).toContain('edit-checks-failed');
    expect(trustedJson.report).toContain(
      'check edit-only: source=ran status=failed',
    );
    expect(countCheckResults(fx)).toBeGreaterThan(0);

    // Git bootstrap (`--agent git --event commit.pre`) is a hard backstop on
    // an untrusted repo: block exit 1, unverified, no checks run.
    const untrustedRepo = makeCliFixture('precommit-m3-r4-git-untrusted-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'x\n' },
    });
    const gitUntrusted = spawnSync(
      process.execPath,
      [
        BOOTSTRAP_PATH,
        '--agent',
        'git',
        '--event',
        'commit.pre',
        '--class',
        'gate',
      ],
      { cwd: untrustedRepo.repoDir, env: untrustedRepo.env, encoding: 'utf8' },
    );
    expect(gitUntrusted.status).toBe(1);
    expect(gitUntrusted.stdout).toContain('untrusted (first-seen)');
    expect(gitUntrusted.stdout).toContain('verdict=unverified');
    expect(gitUntrusted.stderr).toContain('agentkit: blocked');
    expect(countCheckResults(untrustedRepo)).toBe(0);

    // A satisfied trusted repo passes through the same bootstrap path.
    const passingRepo = makeCliFixture('precommit-m3-r4-git-pass-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'x\n' },
    });
    await approve(passingRepo);
    const gitPass = spawnSync(
      process.execPath,
      [
        BOOTSTRAP_PATH,
        '--agent',
        'git',
        '--event',
        'commit.pre',
        '--class',
        'gate',
      ],
      { cwd: passingRepo.repoDir, env: passingRepo.env, encoding: 'utf8' },
    );
    expect(gitPass.status).toBe(0);
    expect(gitPass.stdout).toContain('verdict=satisfied');
    expect(gitPass.stdout).toContain('check ok: source=ran status=passed');
  }, 120_000);
});

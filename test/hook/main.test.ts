import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/modules/verify/config.js';
import { appendTrustRecord, checkSetDigest } from '../../src/modules/verify/trust.js';
import { makeCliFixture, makeCtx, runCli, type CliFixture } from '../helpers/cli-helpers.js';

/**
 * Hook main wiring (spec §4.4, §11.4, §12, §17 M3): `agentkit hook` runs the
 * bootstrap in-process and main parses → plans → verifies → logs → responds.
 * Exercises edit feedback, completion loop control, parse failure and the git
 * commit gate through the real CLI path.
 */

const FAIL_EDIT_CONFIG = `version: 1
checks:
  editcheck:
    run: [node, -e, process.exit(1)]
    tools: [node]
    on: [edit, stop, commit]
requirements:
  completion:
    - { check: editcheck, minCoverage: full }
`;

const PASS_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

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
    at: '2026-12-28T16:00:00.000Z',
    via: 'tty-prompt',
  });
}

function editPayload(path = 'notes.md'): string {
  return JSON.stringify({
    tool: 'edit',
    sessionID: 'ses_hook_1',
    messageID: 'msg_hook_1',
    id: 'call_hook_1',
    input: { path },
    status: 'completed',
    result: { output: 'edited', content: [], metadata: {} },
  });
}

describe('hook main wiring via `agentkit hook`', () => {
  it('edit-tier tool.execute.after returns a short warn report with failed check status', async () => {
    const fx = makeCliFixture('hook-main-edit-', {
      files: { '.agentkit/config.yml': FAIL_EDIT_CONFIG, 'notes.md': 'x\n' },
    });
    await approve(fx);
    const result = runCli(
      fx,
      ['hook', '--agent', 'opencode', '--event', 'tool.execute.after', '--class', 'observe'],
      { input: editPayload() },
    );
    expect(result.status).toBe(0);
    const response = JSON.parse(result.stdout.trim()) as {
      verdict: string;
      guard: string;
      report: string;
    };
    expect(response.verdict).toBe('warn');
    expect(response.guard).toBe('evaluated');
    expect(response.report).toContain('evaluated: warn');
    expect(response.report).toContain('verdict=unsatisfied');
    expect(response.report).toContain('status=failed');
    expect(response.report.length).toBeLessThanOrEqual(2000);
    // The event and decision were appended to the session stream.
    const stream = fx.layout.streamPath(fx.repoId, 'ses_hook_1');
    const text = await import('node:fs').then((fs) => fs.readFileSync(stream, 'utf8'));
    expect(text).toContain('"type":"event"');
    expect(text).toContain('"type":"decision"');
  }, 60_000);

  it('completion gate blocks twice then allows with UNVERIFIED (loop cap)', async () => {
    const fx = makeCliFixture('hook-main-stop-', {
      files: { '.agentkit/config.yml': FAIL_EDIT_CONFIG, 'notes.md': 'x\n' },
    });
    await approve(fx);
    const input = JSON.stringify({ sessionID: 'ses_stop_1', background: [] });
    const args = [
      'hook',
      '--agent',
      'opencode',
      '--event',
      'session.experimental.idle',
      '--class',
      'completion',
    ];
    const first = runCli(fx, args, { input });
    expect(first.status).toBe(2);
    expect(JSON.parse(first.stdout.trim())).toMatchObject({ verdict: 'deny' });
    expect(first.stdout).toContain('verdict=unsatisfied');

    const second = runCli(fx, args, { input });
    expect(second.status).toBe(2);
    expect(JSON.parse(second.stdout.trim())).toMatchObject({ verdict: 'deny' });

    const third = runCli(fx, args, { input });
    expect(third.status).toBe(0);
    const thirdJson = JSON.parse(third.stdout.trim()) as { verdict: string; report: string };
    expect(thirdJson.verdict).toBe('allow');
    expect(thirdJson.report).toContain('UNVERIFIED');
    expect(thirdJson.report).toContain('status=failed');
  }, 90_000);

  it('untrusted repo at completion allows UNVERIFIED and runs no checks', async () => {
    const fx = makeCliFixture('hook-main-untrusted-', {
      files: { '.agentkit/config.yml': FAIL_EDIT_CONFIG, 'notes.md': 'x\n' },
    });
    const result = runCli(
      fx,
      [
        'hook',
        '--agent',
        'opencode',
        '--event',
        'session.experimental.idle',
        '--class',
        'completion',
      ],
      { input: JSON.stringify({ sessionID: 'ses_untrusted', background: [] }) },
    );
    expect(result.status).toBe(0);
    const response = JSON.parse(result.stdout.trim()) as { verdict: string; report: string };
    expect(response.verdict).toBe('allow');
    expect(response.report).toContain('UNVERIFIED');
    expect(response.report).toContain('untrusted (first-seen)');
    expect(response.report).toContain('source=not-run');
  }, 60_000);

  it('malformed gate payload denies high risk with parse-failure cause', () => {
    const fx = makeCliFixture('hook-main-parse-', {
      files: { '.agentkit/config.yml': PASS_CONFIG },
    });
    const result = runCli(
      fx,
      ['hook', '--agent', 'opencode', '--event', 'tool.execute.before', '--class', 'gate'],
      { input: JSON.stringify({ nonsense: true }) },
    );
    expect(result.status).toBe(2);
    const response = JSON.parse(result.stdout.trim()) as { verdict: string; report: string };
    expect(response.verdict).toBe('deny');
    expect(response.report).toContain('parse-failure');
    expect(response.report).toContain('evaluated: denied');
    expect(response.report).toContain('tool-missing');
  }, 60_000);

  it('git commit.pre denies untrusted and unsatisfied, allows satisfied', async () => {
    const untrusted = makeCliFixture('hook-main-git-untrusted-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'x\n' },
    });
    const blocked = runCli(
      untrusted,
      ['hook', '--agent', 'git', '--event', 'commit.pre', '--class', 'gate'],
      { input: '' },
    );
    expect(blocked.status).toBe(1);
    expect(blocked.stdout).toContain('untrusted (first-seen)');
    expect(blocked.stdout).toContain('verdict=unverified');

    const failing = makeCliFixture('hook-main-git-fail-', {
      files: { '.agentkit/config.yml': FAIL_EDIT_CONFIG, 'a.txt': 'x\n' },
    });
    await approve(failing);
    const unsatisfied = runCli(
      failing,
      ['hook', '--agent', 'git', '--event', 'commit.pre', '--class', 'gate'],
      { input: '' },
    );
    expect(unsatisfied.status).toBe(1);
    expect(unsatisfied.stdout).toContain('verdict=unsatisfied');
    expect(unsatisfied.stdout).toContain('status=failed');

    const passing = makeCliFixture('hook-main-git-pass-', {
      files: { '.agentkit/config.yml': PASS_CONFIG, 'a.txt': 'x\n' },
    });
    await approve(passing);
    const allowed = runCli(
      passing,
      ['hook', '--agent', 'git', '--event', 'commit.pre', '--class', 'gate'],
      { input: '' },
    );
    expect(allowed.status).toBe(0);
    expect(allowed.stdout).toContain('verdict=satisfied');
  }, 90_000);
});

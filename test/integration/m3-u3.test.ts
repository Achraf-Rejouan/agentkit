import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/modules/verify/config.js';
import { runChecks } from '../../src/modules/verify/runner.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import { createSalt } from '../../src/store/paths.js';
import {
  countCheckResults,
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

/**
 * M3-U3 (spec §17.1 U3, §17 M3 acceptance; M2-R-3 report content extended
 * through the hook/verify integration): the final report distinguishes
 * checks that ran, were skipped (tier/policy), errored or are stale; an
 * untrusted check set yields unverified and runs zero checks (spec §10.2).
 */

const REPORT_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
  bad:
    run: [node, -e, process.exit(1)]
    tools: [node]
  boom:
    run: [definitely-missing-binary-xyz]
  edit-only:
    run: [node, -e, process.exit(0)]
    tools: [node]
    on: [edit]
  skip-policy:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
    - { check: bad, minCoverage: full }
    - { check: boom, minCoverage: full }
    - { check: edit-only, minCoverage: full }
    - { check: skip-policy, minCoverage: full }
`;

const UNTRUSTED_CONFIG = `version: 1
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

describe('M3-U3 final report and untrusted zero checks', () => {
  it('final report ran/skipped/errored/stale distinction + untrusted zero checks run', async () => {
    const fx = makeCliFixture('m3-u3-report-', {
      files: {
        '.agentkit/config.yml': REPORT_CONFIG,
        'src/a.ts': 'export const a = 1;\n',
      },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);

    // Final hook report at completion shows ran/passed, ran/failed,
    // ran/error, and tier-skipped (not-run) checks with reasons.
    const hook = runCli(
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
      { input: JSON.stringify({ sessionID: 'ses_u3', background: [] }) },
    );
    expect(hook.status).toBe(2);
    const response = JSON.parse(hook.stdout.trim()) as {
      verdict: string;
      report: string;
    };
    expect(response.verdict).toBe('deny');
    expect(response.report).toContain('verify report');
    expect(response.report).toContain('gate: verdict=unsatisfied');
    expect(response.report).toContain('check ok: source=ran status=passed');
    expect(response.report).toContain(
      'check bad: source=ran status=failed reason=policy:failed',
    );
    expect(response.report).toContain(
      'check boom: source=ran status=error reason=quality:no-verdict',
    );
    expect(response.report).toContain(
      'check edit-only: source=not-run reason=policy:missing',
    );
    expect(response.report).toContain('check skip-policy: source=ran status=passed');
    expect(response.report).not.toContain('truth=verified');

    // Verify CLI prints the same report distinctions.
    const verify = runCli(fx, ['verify', '--tier', 'stop']);
    expect(verify.status).toBe(10);
    expect(verify.stdout).toContain('check ok: source=reused status=passed');
    expect(verify.stdout).toContain(
      'check bad: source=reused status=failed reason=policy:failed',
    );
    expect(verify.stdout).toContain(
      'check boom: source=ran status=error reason=quality:no-verdict',
    );
    expect(verify.stdout).toContain(
      'check edit-only: source=not-run reason=policy:missing',
    );

    // Record a policy-skipped evidence record through the real runner (the
    // untrusted/forced-skip path) and confirm the report shows skipped.
    const config = loadConfig(fx.repoDir);
    const skipCheck = config.checks.find((check) => check.id === 'skip-policy');
    expect(skipCheck).toBeDefined();
    await runChecks({
      checks: [skipCheck!],
      salt: createSalt(fx.layout, fx.repoId),
      repoRoot: fx.repoDir,
      layout: fx.layout,
      repoId: fx.repoId,
      lockCtx: makeCtx(fx),
      session: 'ses_u3_skip',
      tier: 'stop',
      forcedSkip: 'policy',
    });
    const skippedShow = runCli(fx, ['evidence', 'show', 'skip-policy']);
    expect(skippedShow.status).toBe(0);
    expect(skippedShow.stdout).toContain('status=skipped');
    expect(skippedShow.stdout).toContain('disposition=stale');
    expect(skippedShow.stdout).toContain('reason=quality:no-verdict');

    // Stale evidence after an edit is reported with its reuse failure.
    expect(countCheckResults(fx)).toBeGreaterThan(0);
    appendFileSync(`${fx.repoDir}/src/a.ts`, 'export const b = 2;\n');
    const staleShow = runCli(fx, ['evidence', 'show', 'ok']);
    expect(staleShow.status).toBe(0);
    expect(staleShow.stdout).toContain('status=passed');
    expect(staleShow.stdout).toContain('disposition=stale');
    expect(staleShow.stdout).toContain('reason=compatibility:stale-tree');

    // Untrusted check set: verdict unverified, zero checks run, and no
    // check.result records exist anywhere in the store.
    const untrusted = makeCliFixture('m3-u3-untrusted-', {
      files: {
        '.agentkit/config.yml': UNTRUSTED_CONFIG,
        'src/a.ts': 'export const a = 1;\n',
      },
    });
    const untrustedVerify = runCli(untrusted, ['verify', '--tier', 'commit']);
    expect(untrustedVerify.status).toBe(20);
    expect(untrustedVerify.stdout).toContain('trust: untrusted (first-seen)');
    expect(untrustedVerify.stdout).toContain('gate: verdict=unverified');
    expect(untrustedVerify.stdout).toContain('check ok: source=not-run');
    expect(untrustedVerify.stdout).toContain('reason=policy:missing');
    expect(countCheckResults(untrusted)).toBe(0);

    const untrustedHook = runCli(
      untrusted,
      [
        'hook',
        '--agent',
        'opencode',
        '--event',
        'session.experimental.idle',
        '--class',
        'completion',
      ],
      { input: JSON.stringify({ sessionID: 'ses_u3_untrusted', background: [] }) },
    );
    expect(untrustedHook.status).toBe(0);
    const untrustedResponse = JSON.parse(untrustedHook.stdout.trim()) as {
      verdict: string;
      report: string;
    };
    expect(untrustedResponse.verdict).toBe('allow');
    expect(untrustedResponse.report).toContain('UNVERIFIED');
    expect(untrustedResponse.report).toContain('trust: untrusted (first-seen)');
    expect(untrustedResponse.report).toContain('check ok: source=not-run');
    expect(countCheckResults(untrusted)).toBe(0);
  }, 120_000);
});

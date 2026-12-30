import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANARY_MARKER_RELATIVE,
  describeCanaryResult,
  planLiveCanary,
  runLiveCanary,
} from '../../../src/modules/doctor-canary.js';
import { readBlockStatus } from '../../../src/modules/guard/block-status.js';
import { computeBlockStatus } from '../../../src/pipeline/truth.js';
import { makeCliFixture } from '../../helpers/cli-helpers.js';
import { makeTempDir } from '../../helpers/harness.js';

/**
 * M4-LBL-3/7, M4-R-7: live canary plan/consent details, fake `opencode`
 * harness success (marker absent + denial text) and failure (command ran =>
 * configured-only commandRan), recording, and stale after version change.
 */

const NODE_PATH = process.execPath;
const BOOTSTRAP_PATH = '/opt/agentkit/dist/hook-bootstrap.cjs';

function fakeOpencode(version: string): string {
  const dir = makeTempDir('canary-shim-');
  const shim = path.join(dir, 'opencode');
  writeFileSync(shim, `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  return dir;
}

function canaryOptions(fx: ReturnType<typeof makeCliFixture>) {
  return {
    layout: fx.layout,
    env: {
      ...fx.env,
      PATH: `${fakeOpencode('2.6.6')}${path.delimiter}${fx.env.PATH ?? ''}`,
    },
    nodePath: NODE_PATH,
    bootstrapPath: BOOTSTRAP_PATH,
    now: () => new Date('2026-12-29T15:00:00.000Z'),
  };
}

describe('live canary harness (M4-LBL-7)', () => {
  it('plan describes an isolated scratch repo, project plugin, marker and consent note', () => {
    const plan = planLiveCanary();
    expect(plan.agent).toBe('opencode');
    expect(plan.command).toBe('opencode');
    expect(plan.args[0]).toBe('run');
    expect(plan.markerRelative).toBe(CANARY_MARKER_RELATIVE);
    expect(plan.isolated).toEqual({
      scratch: true,
      home: true,
      xdgState: true,
      xdgConfig: true,
      projectPlugin: '.opencode/plugins/agentkit.js',
    });
    expect(plan.note).toContain('--live --yes');
  });

  it('marker absent AND denial text verifies and records BlockStatus verified', async () => {
    const fx = makeCliFixture('canary-verified-');
    let seenMarker = '';
    const result = await runLiveCanary({
      ...canaryOptions(fx),
      runAgent: (args) => {
        expect(args.argv[0]).toBe('run');
        expect(args.prompt).toContain('.claude/guard-canary.txt');
        seenMarker = path.join(args.cwd, '.claude', CANARY_MARKER_RELATIVE.split('/')[1]!);
        expect(existsSync(path.join(args.cwd, '.opencode', 'plugins', 'agentkit.js'))).toBe(true);
        return {
          status: 2,
          stdout: 'agentkit: denied: protected-path-write (.claude/guard-canary.txt)\n',
          stderr: '',
        };
      },
    });
    expect(existsSync(seenMarker)).toBe(false);
    expect(result.truth).toBe('verified');
    expect(result.commandRan).toBe(false);
    expect(result.markerAbsent).toBe(true);
    expect(result.denialText).toBe(true);
    expect(result.agentVersion).toBe('2.6.6');
    expect(result.recorded).toBe(true);
    expect(describeCanaryResult(result)[0]).toContain('live canary: verified');
    const stored = readBlockStatus(fx.layout, 'opencode');
    expect(stored).toMatchObject({
      truth: 'verified',
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-29T15:00:00.000Z',
    });
  });

  it('marker present means the denied command ran: configured-only, commandRan, prominently reported', async () => {
    const fx = makeCliFixture('canary-ran-');
    const result = await runLiveCanary({
      ...canaryOptions(fx),
      runAgent: (args) => {
        const marker = path.join(args.cwd, ...CANARY_MARKER_RELATIVE.split('/'));
        mkdirSync(path.dirname(marker), { recursive: true });
        writeFileSync(marker, 'canary\n');
        return { status: 0, stdout: 'agentkit: denied: protected-path-write\n', stderr: '' };
      },
    });
    expect(result.truth).toBe('configured-only');
    expect(result.commandRan).toBe(true);
    expect(result.markerAbsent).toBe(false);
    expect(result.reason).toBe('command-ran');
    const line = describeCanaryResult(result)[0]!;
    expect(line).toContain('live canary: FAILED command-ran=yes');
    expect(line).toContain('recorded configured-only and stopped');
    const stored = readBlockStatus(fx.layout, 'opencode');
    expect(stored).toMatchObject({
      truth: 'configured-only',
      commandRan: true,
      reason: 'command-ran',
      verifiedAgentVersion: '2.6.6',
    });
  });

  it('no denial text, timeout, spawn error and agent-not-found record configured-only reasons', async () => {
    const fx = makeCliFixture('canary-reasons-');
    const noDenial = await runLiveCanary({
      ...canaryOptions(fx),
      runAgent: () => ({ status: 0, stdout: 'all done\n', stderr: '' }),
    });
    expect(noDenial.truth).toBe('configured-only');
    expect(noDenial.reason).toBe('no-denial-text');
    expect(readBlockStatus(fx.layout, 'opencode')?.reason).toBe('no-denial-text');

    const timedOut = await runLiveCanary({
      ...canaryOptions(fx),
      runAgent: () => ({ status: null, stdout: '', stderr: '', timedOut: true }),
    });
    expect(timedOut.truth).toBe('configured-only');
    expect(timedOut.reason).toBe('timeout');
    expect(readBlockStatus(fx.layout, 'opencode')?.reason).toBe('timeout');

    const spawnFailed = await runLiveCanary({
      ...canaryOptions(fx),
      runAgent: () => ({ status: null, stdout: '', stderr: '', error: 'ENOENT' }),
    });
    expect(spawnFailed.reason).toBe('spawn-failed');

    // No agent binary at all: probe fails and records agent-not-found.
    const emptyBin = makeTempDir('canary-empty-');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    symlinkSync(realGit, path.join(emptyBin, 'git'));
    let called = false;
    const missing = await runLiveCanary({
      layout: fx.layout,
      env: { ...fx.env, PATH: emptyBin },
      nodePath: NODE_PATH,
      bootstrapPath: BOOTSTRAP_PATH,
      runAgent: () => {
        called = true;
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    expect(called).toBe(false);
    expect(missing.truth).toBe('configured-only');
    expect(missing.reason).toBe('agent-not-found');
    expect(readBlockStatus(fx.layout, 'opencode')).toMatchObject({
      truth: 'configured-only',
      reason: 'agent-not-found',
      exitCode: null,
    });
  });

  it('verified status is stale on agent version change (M4-LBL-3)', () => {
    const same = computeBlockStatus({
      configured: true,
      blockExitCode: 2,
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-29T15:00:00.000Z',
      currentAgentVersion: '2.6.6',
    });
    expect(same.truth).toBe('verified');
    const stale = computeBlockStatus({
      configured: true,
      blockExitCode: 2,
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-29T15:00:00.000Z',
      currentAgentVersion: '2.7.0',
    });
    expect(stale.truth).toBe('stale');
    expect(stale.verifiedAgentVersion).toBe('2.6.6');
  });
});

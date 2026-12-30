import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readBlockStatus } from '../../src/modules/guard/block-status.js';
import { makeCliFixture, runCli } from '../helpers/cli-helpers.js';
import { makeTempDir } from '../helpers/harness.js';

/**
 * M4-LBL-3/7, M4-R-7: `doctor --live` consent plan, `--live --yes` canary
 * verification through a fake `opencode` binary, stale after upgrade, failed
 * canary when the marker ran, and `--print-anchor` ledger head.
 */

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

function fakeOpencode(options: { version: string; behavior: 'deny' | 'run' }): string {
  const dir = makeTempDir('doctor-live-shim-');
  const shim = path.join(dir, 'opencode');
  const behavior =
    options.behavior === 'deny'
      ? `printf 'agentkit: denied: protected-path-write (.claude/guard-canary.txt)\\n'\nexit 0`
      : `mkdir -p .claude\necho canary > .claude/guard-canary.txt\nprintf 'agentkit: denied: protected-path-write\\n'\nexit 0`;
  writeFileSync(
    shim,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${options.version}"; exit 0; fi\n${behavior}\n`,
    { mode: 0o755 },
  );
  return dir;
}

function fixture(prefix: string) {
  const fx = makeCliFixture(prefix, { files: { '.agentkit/config.yml': CONFIG } });
  fx.env.XDG_CONFIG_HOME = path.join(fx.root, 'xdg-config');
  const init = runCli(fx, ['init', '--agent', 'opencode', '--scope', 'project', '--apply']);
  expect(init.status, init.stderr).toBe(0);
  return fx;
}

function gateRow(stdout: string): string {
  const row = stdout
    .split('\n')
    .find((line) => line.startsWith('  agent=opencode ') && line.includes('class=gate '));
  expect(row, `missing gate row in:\n${stdout}`).toBeDefined();
  return row!;
}

describe('agentkit doctor live canary (M4-LBL-3/7, M4-R-7)', () => {
  it('without --yes prints the plan and exits 0 without running or recording', () => {
    const fx = fixture('doctor-live-plan-');
    const shim = fakeOpencode({ version: '2.6.6', behavior: 'deny' });
    const result = runCli(fx, ['doctor', '--live'], { pathPrepend: shim });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('live canary plan:');
    expect(result.stdout).toContain('agent=opencode command=opencode');
    expect(result.stdout).toContain('scratch=yes home=yes state=yes config=yes');
    expect(result.stdout).toContain('consent required; re-run with --live --yes');
    expect(readBlockStatus(fx.layout, 'opencode')).toBeUndefined();
  });

  it('--live --yes verifies, records BlockStatus, then becomes stale after agent upgrade', () => {
    const fx = fixture('doctor-live-verified-');
    const shim = fakeOpencode({ version: '2.6.6', behavior: 'deny' });
    const verified = runCli(fx, ['doctor', '--live', '--yes'], { pathPrepend: shim });
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain('live canary: verified agent=opencode version=2.6.6');
    expect(verified.stdout).toContain('pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)');
    expect(gateRow(verified.stdout)).toContain('truth=verified');
    expect(gateRow(verified.stdout)).toContain('exitCode=2');
    expect(verified.stdout).toContain('verified: block signal verified on opencode 2.6.6');
    expect(readBlockStatus(fx.layout, 'opencode')).toMatchObject({
      truth: 'verified',
      verifiedAgentVersion: '2.6.6',
    });

    // Installed agent upgraded: doctor reports stale and plans configured-only.
    const upgradedShim = fakeOpencode({ version: '2.7.0', behavior: 'deny' });
    const stale = runCli(fx, ['doctor'], { pathPrepend: upgradedShim });
    expect(stale.status, stale.stderr).toBe(0);
    expect(gateRow(stale.stdout)).toContain('truth=stale');
    expect(gateRow(stale.stdout)).toContain('verifiedAgentVersion=2.6.6');
    expect(stale.stdout).toContain('stale: block signal verified on 2.6.6 but installed agent is 2.7.0');
    expect(stale.stdout).toContain('pre-tool enforcement: installed (tool.execute.before; truth=stale; blocking=configured)');
  });

  it('a canary where the denied command ran fails prominently, records commandRan and stops', () => {
    const fx = fixture('doctor-live-ran-');
    const shim = fakeOpencode({ version: '2.6.6', behavior: 'run' });
    const result = runCli(fx, ['doctor', '--live', '--yes'], { pathPrepend: shim });
    expect(result.status).toBe(10);
    expect(result.stdout).toContain('live canary: FAILED command-ran=yes');
    expect(result.stdout).toContain('recorded configured-only and stopped');
    const stored = readBlockStatus(fx.layout, 'opencode');
    expect(stored).toMatchObject({
      truth: 'configured-only',
      commandRan: true,
      reason: 'command-ran',
    });
    // Subsequent plain doctor shows the failed canary state, never verified.
    const doctor = runCli(fx, ['doctor'], { pathPrepend: shim });
    expect(doctor.status).toBe(0);
    expect(gateRow(doctor.stdout)).toContain('truth=configured-only');
    expect(gateRow(doctor.stdout)).toContain('commandRan=yes');
    expect(doctor.stdout).toContain('live canary FAILED — the denied command ran');
  });

  it('--print-anchor prints the ledger head for external recording', () => {
    const fx = fixture('doctor-anchor-');
    const result = runCli(fx, ['doctor', '--print-anchor']);
    expect(result.status, result.stderr).toBe(0);
    const line = result.stdout.split('\n').find((candidate) => candidate.startsWith('anchor: '));
    expect(line).toBeDefined();
    expect(line).toMatch(/^anchor: ledger head=(?:sha256:[0-9a-f]{64}|none) state=\S+ trustedThroughSeq=-?\d+$/);
  });
});

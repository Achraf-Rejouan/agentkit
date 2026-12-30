import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendTrustRecord } from '../../src/modules/verify/trust.js';
import { collectAgentConfigSubjects } from '../../src/modules/guard/tamper.js';
import {
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';
import { makeTempDir } from '../helpers/harness.js';

/**
 * M4-U6 (spec §17.1 U6, §10.3 doctor, §12.6 BlockStatus, M4 D4/D6/D7):
 * after an agent upgrade `doctor` reports hooks present, a live canary was
 * verified (now stale for the new version), configured-vs-verified truth and
 * agent-config drift against approved digests.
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

function fakeOpencode(version: string): string {
  const dir = makeTempDir('m4-u6-shim-');
  const shim = path.join(dir, 'opencode');
  writeFileSync(
    shim,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nprintf 'agentkit: denied: protected-path-write (.claude/guard-canary.txt)\\n'\nexit 0\n`,
    { mode: 0o755 },
  );
  return dir;
}

function gateRow(stdout: string): string {
  const row = stdout
    .split('\n')
    .find((line) => line.startsWith('  agent=opencode ') && line.includes('class=gate '));
  expect(row, `missing gate row in:\n${stdout}`).toBeDefined();
  return row!;
}

function lineWith(stdout: string, prefix: string): string {
  const line = stdout.split('\n').find((candidate) => candidate.startsWith(prefix));
  expect(line, `missing line starting with ${prefix} in:\n${stdout}`).toBeDefined();
  return line!;
}

async function approveConfigSubjects(fx: CliFixture): Promise<void> {
  const subjects = collectAgentConfigSubjects({
    repoDir: fx.repoDir,
    homeDir: fx.home,
    configHome: path.join(fx.root, 'xdg-config'),
    env: fx.env,
  });
  for (const entry of subjects) {
    if (entry.label !== 'plugin:project' && entry.label !== 'opencode.json') continue;
    await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
      v: 1,
      subject: entry.subject,
      decision: 'approved',
      at: '2026-12-29T12:00:00.000Z',
      via: 'tty-prompt',
    });
  }
}

describe('M4-U6 doctor after upgrade: hooks, canary truth, stale, config drift', () => {
  it('reports installed hooks, verified canary, stale after upgrade, drift, then re-verified', async () => {
    const fx = makeCliFixture('m4-u6-upgrade-', {
      files: {
        '.agentkit/config.yml': CONFIG,
        'opencode.json': '{"plugin":[]}\n',
      },
    });
    fx.env.XDG_CONFIG_HOME = path.join(fx.root, 'xdg-config');
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'baseline']);
    const init = runCli(fx, ['init', '--agent', 'opencode', '--scope', 'project', '--apply']);
    expect(init.status, init.stderr).toBe(0);
    await approveConfigSubjects(fx);

    // 1) Canary verifies the pre-tool block signal on installed 2.6.6.
    const shim266 = fakeOpencode('2.6.6');
    const verified = runCli(fx, ['doctor', '--live', '--yes'], { pathPrepend: shim266 });
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain('live canary: verified agent=opencode version=2.6.6');
    expect(verified.stdout).toContain(
      'pre-tool enforcement: installed (tool.execute.before; truth=verified; blocking=blocking)',
    );
    expect(gateRow(verified.stdout)).toContain('truth=verified');
    expect(lineWith(verified.stdout, 'agent-config plugin:project:')).toContain('state=trusted');

    // 2) Agent upgrade + agent/hook config drift (plugin and project config).
    writeFileSync(
      path.join(fx.repoDir, '.opencode', 'plugins', 'agentkit.js'),
      `${await import('node:fs').then((fs) => fs.readFileSync(path.join(fx.repoDir, '.opencode', 'plugins', 'agentkit.js'), 'utf8'))}\n// drift\n`,
    );
    writeFileSync(path.join(fx.repoDir, 'opencode.json'), '{"plugin":["evil"]}\n');
    const shim270 = fakeOpencode('2.7.0');
    const afterUpgrade = runCli(fx, ['doctor'], { pathPrepend: shim270 });
    expect(afterUpgrade.status, afterUpgrade.stderr).toBe(0);
    // Hooks are still present (plugin installed) and probe sees the new version.
    expect(lineWith(afterUpgrade.stdout, 'install opencode scope=project ')).toContain('present=yes');
    expect(lineWith(afterUpgrade.stdout, 'probe opencode:')).toContain('version=2.7.0');
    // Verified on 2.6.6 => stale, never silently claimed verified.
    expect(gateRow(afterUpgrade.stdout)).toContain('truth=stale');
    expect(gateRow(afterUpgrade.stdout)).toContain('verifiedAgentVersion=2.6.6');
    expect(afterUpgrade.stdout).toContain(
      'stale: block signal verified on 2.6.6 but installed agent is 2.7.0',
    );
    expect(afterUpgrade.stdout).toContain(
      'pre-tool enforcement: installed (tool.execute.before; truth=stale; blocking=configured)',
    );
    // Config drift is reported as untrusted: changed against approved digests.
    expect(lineWith(afterUpgrade.stdout, 'agent-config plugin:project:')).toContain(
      'state=untrusted reason=changed',
    );
    expect(lineWith(afterUpgrade.stdout, 'agent-config opencode.json:')).toContain(
      'state=untrusted reason=changed',
    );
    expect(lineWith(afterUpgrade.stdout, 'flags:')).toContain('agent-config-changed');

    // 3) Re-running the canary on the upgraded agent restores verified truth
    // while drift remains reported.
    const reverified = runCli(fx, ['doctor', '--live', '--yes'], { pathPrepend: shim270 });
    expect(reverified.status, reverified.stderr).toBe(0);
    expect(reverified.stdout).toContain('live canary: verified agent=opencode version=2.7.0');
    const finalDoctor = runCli(fx, ['doctor'], { pathPrepend: shim270 });
    expect(finalDoctor.status, finalDoctor.stderr).toBe(0);
    expect(gateRow(finalDoctor.stdout)).toContain('truth=verified');
    expect(lineWith(finalDoctor.stdout, 'pre-tool enforcement:')).toContain('blocking=blocking');
    expect(lineWith(finalDoctor.stdout, 'agent-config plugin:project:')).toContain(
      'state=untrusted reason=changed',
    );
    expect(lineWith(finalDoctor.stdout, 'flags:')).toContain('agent-config-changed');
  }, 60_000);
});

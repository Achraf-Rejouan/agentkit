import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectDoctorLines } from '../../src/modules/doctor.js';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  git,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';
import { makeTempDir } from '../helpers/harness.js';

/**
 * M3-AD-9/16, M3-FFP-6, M3-R-1 (spec §10.3, §12.6, §15.2 "Adapters";
 * ADR-0005 D9): doctor installation per scope, digest, probe, truth table
 * without a live canary, labels, degraded.log counts, store/log/lock/trust
 * health, and M4 pre-tool enforcement reported as installed but configured
 * until verified by the live canary.
 */

const ONLY_PASS = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const CHANGED_CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
  added:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BOOTSTRAP_PATH = path.join(PROJECT_ROOT, 'dist', 'hook-bootstrap.cjs');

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

function fakeOpencodeShim(version = '2.6.6'): string {
  const dir = makeTempDir('doctor-shim-');
  const shim = path.join(dir, 'opencode');
  writeFileSync(shim, `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  return dir;
}

function lineWith(lines: readonly string[], prefix: string): string {
  const line = lines.find((candidate) => candidate.startsWith(prefix));
  expect(line, `missing line starting with ${prefix}`).toBeDefined();
  return line!;
}

describe('agentkit doctor (M3-AD-9/16, M3-FFP-6, M3-R-1)', () => {
  it('doctor shows capability confidence per installed OpenCode version (2.6.6/2.7.0 observed, unrecorded assumed)', async () => {
    const fx = makeCliFixture('doctor-version-confidence-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    fx.env.XDG_CONFIG_HOME = path.join(fx.root, 'xdg-config');
    for (const version of ['2.6.6', '2.7.0']) {
      const result = runCli(fx, ['doctor'], {
        pathPrepend: fakeOpencodeShim(version),
      });
      expect(result.status, result.stderr).toBe(0);
      const line = lineWith(result.stdout.split('\n'), 'enforcement plan:');
      expect(line).toContain(`version=${version}`);
      expect(line).toContain('pre-tool-gate=configured (block, confidence=observed)');
      expect(line).toContain('edit-feedback=feedback (inject-context, confidence=observed)');
      expect(line).toContain(
        'completion-gate=feedback-retry (soft; git pre-commit is the hard backstop, confidence=observed)',
      );
      expect(line).toContain('session-observe=notify-only (confidence=assumed)');
    }
    const unrecorded = runCli(fx, ['doctor'], {
      pathPrepend: fakeOpencodeShim('2.7.1'),
    });
    expect(unrecorded.status, unrecorded.stderr).toBe(0);
    const line = lineWith(unrecorded.stdout.split('\n'), 'enforcement plan:');
    expect(line).toContain('version=2.7.1');
    expect(line).not.toContain('confidence=observed');
    expect(line).toContain('pre-tool-gate=configured (block, confidence=assumed)');
    expect(line).toContain('edit-feedback=feedback (inject-context, confidence=assumed)');
    expect(line).toContain('session-observe=notify-only (confidence=assumed)');
  });

  it('doctor sections and all-configured-only/unknown truth table without canary', async () => {
    const fx = makeCliFixture('doctor-sections-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    fx.env.XDG_CONFIG_HOME = path.join(fx.root, 'xdg-config');
    const shimDir = fakeOpencodeShim('2.6.6');
    const result = runCli(fx, ['doctor'], { pathPrepend: shimDir });
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.split('\n');

    expect(lines).toContain('doctor:');
    expect(lines).toContain('pre-tool enforcement: not installed (plugin missing)');
    expect(lineWith(lines, 'enforcement plan:')).toContain(
      'edit-feedback=feedback',
    );
    expect(lineWith(lines, 'enforcement plan:')).toContain('completion-gate=feedback-retry');
    expect(lineWith(lines, 'launch failure:')).toContain('plugin spawn failures');
    expect(lineWith(lines, 'launch failure:')).toContain('if the plugin is missing the agent decides');

    // Four exact provenance labels.
    expect(lines).toContain('labels:');
    expect(lines).toContain('  evaluated: allowed');
    expect(lines).toContain('  evaluated: denied');
    expect(lines).toContain('  degraded: allowed (Guard unavailable)');
    expect(lines).toContain('  degraded: denied (Guard unavailable)');

    // Installation state per scope, digest vs expected; plugin absent.
    const userInstall = lineWith(lines, 'install opencode scope=user ');
    const projectInstall = lineWith(lines, 'install opencode scope=project ');
    for (const line of [userInstall, projectInstall]) {
      expect(line).toContain('action=install');
      expect(line).toContain('present=no');
      expect(line).toContain('markers=no');
      expect(line).toContain('pluginDigest=none');
      expect(line).toMatch(/expectedDigest=sha256:[0-9a-f]{64}/);
      expect(line).toContain('matches=no');
    }
    expect(userInstall).toContain(
      path.join(fx.root, 'xdg-config', 'opencode', 'plugins', 'agentkit.js'),
    );
    expect(projectInstall).toContain(
      path.join(fx.repoDir, '.opencode', 'plugins', 'agentkit.js'),
    );

    // Probe result from the temp shim.
    expect(lineWith(lines, 'probe opencode:')).toBe(
      'probe opencode: installed=yes ok=yes version=2.6.6',
    );

    // Truth table: configured-vs-verified, all unknown without plugin/canary.
    expect(lineWith(lines, 'truth table')).toContain('configured-vs-verified');
    for (const eventClass of ['gate', 'completion', 'observe']) {
      const row = lineWith(lines, '  agent=opencode ');
      void row;
      const match = lines.find(
        (line) => line.startsWith('  agent=opencode ') && line.includes(`class=${eventClass} `),
      );
      expect(match, eventClass).toBeDefined();
      expect(match).toContain('truth=unknown');
      expect(match).toContain('exitCode=none');
    }
    expect(result.stdout).not.toContain('truth=verified');

    // Store health, logs, trust, locks, probe, degraded.log, paths.
    expect(lineWith(lines, 'store permissions:')).toContain('ok=yes');
    expect(lineWith(lines, 'ledger:')).toContain('state=verified');
    expect(lineWith(lines, 'logs:')).toBe('logs: no streams');
    expect(lineWith(lines, 'trust:')).toContain('state=untrusted reason=first-seen');
    expect(lineWith(lines, 'trust:')).toContain('records=0');
    expect(lines).toContain('locks: none active');
    expect(lines).toContain('lock leftovers: none');
    expect(lines).toContain('store failure flags: none');
    expect(lineWith(lines, 'filesystem probe:')).toContain('ok=yes');
    expect(lineWith(lines, 'degraded.log:')).toBe(
      'degraded.log: lines=0 unresolved=0 hookEntryFailure=0 storeFailure=0 allowed=0 denied=0 malformed=0',
    );
    expect(lineWith(lines, 'raw capture:')).toContain('underRepo=no');
    expect(lineWith(lines, 'node path:')).toContain('valid=yes');
    expect(lineWith(lines, 'bootstrap path:')).toContain('valid=yes');
    expect(lineWith(lines, 'configured-only:')).toContain('plugin not installed');
    expect(lineWith(lines, 'flags:')).toContain('plugin-not-installed');
    expect(lineWith(lines, 'flags:')).toContain('launch-failure-fail-open');

    // Install project plugin: truth becomes configured-only with block signal
    // exit codes, digest matches, and no live verification is claimed.
    const init = runCli(fx, ['init', '--agent', 'opencode', '--scope', 'project', '--apply']);
    expect(init.status, init.stderr).toBe(0);
    const installed = runCli(fx, ['doctor'], { pathPrepend: shimDir });
    expect(installed.status).toBe(0);
    const installedLines = installed.stdout.split('\n');
    const projectLine = lineWith(installedLines, 'install opencode scope=project ');
    expect(projectLine).toContain('action=already');
    expect(projectLine).toContain('present=yes');
    expect(projectLine).toContain('markers=yes');
    expect(projectLine).toContain('matches=yes');
    const gateRow = installedLines.find(
      (line) => line.startsWith('  agent=opencode ') && line.includes('class=gate '),
    );
    const completionRow = installedLines.find(
      (line) => line.startsWith('  agent=opencode ') && line.includes('class=completion '),
    );
    const observeRow = installedLines.find(
      (line) => line.startsWith('  agent=opencode ') && line.includes('class=observe '),
    );
    expect(gateRow).toContain('truth=configured-only');
    expect(gateRow).toContain('exitCode=2');
    expect(completionRow).toContain('truth=configured-only');
    expect(completionRow).toContain('exitCode=2');
    expect(observeRow).toContain('truth=configured-only');
    expect(observeRow).toContain('exitCode=0');
    expect(lineWith(installedLines, 'configured-only:')).toContain(
      'no verified block signal (run `agentkit doctor --live --yes`)',
    );
    expect(lineWith(installedLines, 'flags:')).toBe('flags: none');

    // Outdated plugin content: digest mismatch is flagged (still configured).
    const pluginTarget = path.join(
      fx.repoDir,
      '.opencode',
      'plugins',
      'agentkit.js',
    );
    const pluginText = readFileSync(pluginTarget, 'utf8');
    writeFileSync(pluginTarget, pluginText.replace(process.execPath, '/stale/node'));
    const outdated = runCli(fx, ['doctor'], { pathPrepend: shimDir });
    const outdatedLines = outdated.stdout.split('\n');
    expect(lineWith(outdatedLines, 'install opencode scope=project ')).toContain(
      'action=update',
    );
    expect(lineWith(outdatedLines, 'install opencode scope=project ')).toContain('matches=no');
    expect(lineWith(outdatedLines, 'flags:')).toContain('plugin-outdated-project');
    expect(outdated.stdout).not.toContain('truth=verified');

    // A user-authored plugin file without markers is refused and flagged.
    writeFileSync(pluginTarget, 'export default { user: true };\n');
    const userAuthored = runCli(fx, ['doctor'], { pathPrepend: shimDir });
    const userLines = userAuthored.stdout.split('\n');
    expect(lineWith(userLines, 'install opencode scope=project ')).toContain('action=refuse');
    expect(lineWith(userLines, 'install opencode scope=project ')).toContain('markers=no');
    expect(lineWith(userLines, 'flags:')).toContain('user-authored-plugin-project');

    // --live without --yes prints the plan and exits 0; --print-anchor still works.
    const flagsCli = runCli(fx, ['doctor', '--live'], {
      pathPrepend: shimDir,
    });
    expect(flagsCli.status).toBe(0);
    expect(flagsCli.stdout).toContain('live canary plan:');
    expect(flagsCli.stdout).toContain('consent required; re-run with --live --yes');
    const anchorCli = runCli(fx, ['doctor', '--print-anchor'], {
      pathPrepend: shimDir,
    });
    expect(anchorCli.status).toBe(0);
    expect(anchorCli.stdout).toMatch(/anchor: ledger head=(?:sha256:[0-9a-f]{64}|none) /);
  }, 60_000);

  it('missing plugin / fail-open launch failure reported configured-only and flagged', async () => {
    const fx = makeCliFixture('doctor-missing-plugin-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    // Empty PATH: the probe cannot find an `opencode` binary at all.
    const emptyBin = makeTempDir('doctor-empty-path-');
    const lines = await collectDoctorLines({
      repoDir: fx.repoDir,
      repoId: fx.repoId,
      layout: fx.layout,
      nodePath: process.execPath,
      bootstrapPath: BOOTSTRAP_PATH,
      env: {
        HOME: fx.home,
        XDG_STATE_HOME: fx.xdgState,
        XDG_CONFIG_HOME: path.join(fx.root, 'xdg-config'),
        PATH: emptyBin,
      },
      platform: process.platform,
    });
    expect(lineWith(lines, 'probe opencode:')).toContain('installed=no ok=no');
    for (const eventClass of ['gate', 'completion', 'observe']) {
      const row = lines.find(
        (line) => line.startsWith('  agent=opencode ') && line.includes(`class=${eventClass} `),
      );
      expect(row, eventClass).toContain('truth=unknown');
      expect(row, eventClass).toContain('exitCode=none');
      expect(row, eventClass).not.toContain('configured-only');
    }
    const flags = lineWith(lines, 'flags:');
    expect(flags).toContain('plugin-not-installed');
    expect(flags).toContain('launch-failure-fail-open');
    expect(flags).toContain('agent-not-found');
    expect(lineWith(lines, 'configured-only:')).toContain('plugin not installed');
    expect(lines).toContain('pre-tool enforcement: not installed (plugin missing)');
  });

  it('labels and degraded logging', async () => {
    const fx = makeCliFixture('doctor-labels-degraded-', {
      files: { '.agentkit/config.yml': ONLY_PASS },
    });
    // Real bootstrap fallback writes a degraded.log line (unresolved event).
    const boot = spawnSync(
      process.execPath,
      [
        BOOTSTRAP_PATH,
        '--agent',
        'opencode',
        '--event',
        'not.recorded',
        '--class',
        'observe',
      ],
      {
        cwd: fx.repoDir,
        env: fx.env,
        input: '{"tool":"read"}',
        encoding: 'utf8',
      },
    );
    expect(boot.status).toBe(2);
    expect(existsSync(fx.layout.degradedLog)).toBe(true);

    // Add hook-entry failure (recognized fallback allow), store failure and a
    // malformed line; doctor reports all counts and flags.
    appendFileSync(
      fx.layout.degradedLog,
      `${JSON.stringify({
        at: '2026-12-28T16:00:00.000Z',
        agent: 'opencode',
        event: 'session.experimental.idle',
        confidence: 'recognized',
        class: 'completion',
        cause: 'hook-entry-failure',
        reason: 'completion-unverified',
        verdict: 'allow',
      })}\n`,
    );
    appendFileSync(
      fx.layout.degradedLog,
      `${JSON.stringify({
        at: '2026-12-28T16:00:01.000Z',
        agent: 'opencode',
        event: 'tool.execute.after',
        cause: 'store-failure',
        verdict: 'deny',
      })}\n`,
    );
    appendFileSync(fx.layout.degradedLog, 'not-json\n');

    const result = runCli(fx, ['doctor'], { pathPrepend: fakeOpencodeShim('2.6.6') });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('  evaluated: allowed\n');
    expect(result.stdout).toContain('  evaluated: denied\n');
    expect(result.stdout).toContain('  degraded: allowed (Guard unavailable)\n');
    expect(result.stdout).toContain('  degraded: denied (Guard unavailable)\n');
    expect(result.stdout).toContain(
      'degraded.log: lines=4 unresolved=1 hookEntryFailure=1 storeFailure=1 allowed=1 denied=2 malformed=1',
    );
    const flags = lineWith(result.stdout.split('\n'), 'flags:');
    expect(flags).toContain('degraded-unresolved-invocations');
    expect(flags).toContain('launch-failure-fail-open-observed');
    expect(flags).toContain('degraded-store-failures');
    // Still no verified claim without a live canary.
    expect(result.stdout).not.toContain('truth=verified');
  }, 60_000);

  it('doctor reports store permissions, ledger/stream integrity, locks, trust states and failures', async () => {
    const fx = makeCliFixture('doctor-store-health-', {
      files: { '.agentkit/config.yml': ONLY_PASS, 'a.txt': 'one\n' },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    expect(runCli(fx, ['verify', '--tier', 'commit']).status).toBe(0);

    const shim = fakeOpencodeShim('2.6.6');
    const healthy = runCli(fx, ['doctor'], { pathPrepend: shim });
    expect(healthy.status).toBe(0);
    const healthyLines = healthy.stdout.split('\n');
    expect(lineWith(healthyLines, 'store permissions:')).toContain('ok=yes');
    expect(lineWith(healthyLines, 'store permissions:')).toContain('salt=0600');
    expect(lineWith(healthyLines, 'ledger:')).toContain('state=verified');
    expect(lineWith(healthyLines, 'log verify:')).toContain('state=verified');
    expect(lineWith(healthyLines, 'trust:')).toContain('state=trusted');
    expect(lineWith(healthyLines, 'trust:')).toContain('records=1');
    expect(lineWith(healthyLines, 'trust:')).toContain(`location=${fx.layout.trustStreamPath}`);
    expect(lineWith(healthyLines, 'flags:')).toBe(
      'flags: plugin-not-installed,launch-failure-fail-open',
    );

    // Digest change → untrusted: changed with a flag, old approval not reused.
    writeFileSync(path.join(fx.repoDir, '.agentkit', 'config.yml'), CHANGED_CONFIG);
    const changed = runCli(fx, ['doctor'], { pathPrepend: shim });
    expect(changed.status).toBe(0);
    const changedLines = changed.stdout.split('\n');
    expect(lineWith(changedLines, 'trust:')).toContain('state=untrusted reason=changed');
    expect(lineWith(changedLines, 'flags:')).toContain('trust-changed');

    // Tampered trust stream → tampered-or-unreadable + trust-integrity.
    const trustPath = fx.layout.trustStreamPath;
    const trustText = readFileSync(trustPath, 'utf8');
    writeFileSync(trustPath, trustText.replace('"approved"', '"revoked"'));
    const tampered = runCli(fx, ['doctor'], { pathPrepend: shim });
    const tamperedLines = tampered.stdout.split('\n');
    expect(lineWith(tamperedLines, 'trust:')).toContain('state=tampered-or-unreadable');
    expect(lineWith(tamperedLines, 'flags:')).toContain('trust-integrity');

    // Corrupt stream, invalid lock owner, stuck mutex, leftover temp dir,
    // store-failure flags and overly permissive store dir.
    const streamPath = fx.layout.streamPath(fx.repoId, 'verify');
    appendFileSync(streamPath, 'CORRUPT STREAM LINE\n');
    const base = fx.layout.streamBase(fx.repoId, 'verify');
    mkdirSync(`${base}.lock`, { recursive: true });
    writeFileSync(path.join(`${base}.lock`, 'owner.json'), 'not-owner-json');
    mkdirSync(`${base}.mutex`, { recursive: true });
    writeFileSync(path.join(`${base}.mutex`, 'owner.json'), 'not-owner-json');
    mkdirSync(path.join(fx.layout.streamsDir(fx.repoId), 'verify.lock.tmp-dead'), {
      recursive: true,
    });
    writeFileSync(
      path.join(fx.stateRoot, 'store-failures.jsonl'),
      `${JSON.stringify({
        at: '2026-12-28T16:00:00.000Z',
        kind: 'lock-violation',
        name: 'verify',
      })}\n`,
    );
    chmodSync(fx.layout.stateRoot, 0o755);

    const broken = runCli(fx, ['doctor'], { pathPrepend: shim });
    expect(broken.status).toBe(0);
    const brokenLines = broken.stdout.split('\n');
    expect(lineWith(brokenLines, 'store permissions:')).toContain('ok=no');
    expect(lineWith(brokenLines, 'log verify:')).toContain('state=corrupt');
    expect(lineWith(brokenLines, 'lock verify:')).toContain('owner=invalid');
    expect(lineWith(brokenLines, 'lock verify:')).toContain('mutex=present owner=invalid');
    expect(lineWith(brokenLines, 'lock leftovers:')).toContain('count=1');
    expect(lineWith(brokenLines, 'store failure flags:')).toContain('kinds=lock-violation');
    expect(lineWith(brokenLines, 'store failure flags:')).toContain('violations=yes');
    const flags = lineWith(brokenLines, 'flags:');
    expect(flags).toContain('store-permissions');
    expect(flags).toContain('log-integrity-verify');
    expect(flags).toContain('verify:lock-invalid-owner');
    expect(flags).toContain('verify:stuck-lock-mutex');
    expect(flags).toContain('leftover-lock-temp-dirs');
    expect(flags).toContain('store-failure-flags');
    expect(flags).toContain('lock-violation');
  }, 90_000);
});

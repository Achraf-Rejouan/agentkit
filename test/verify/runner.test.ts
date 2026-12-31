import { describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  buildChildEnv,
  buildExcerpt,
  claimFileFor,
  OUTPUT_CAP_BYTES,
  runChecks,
  type SpawnFn,
  type SpawnOutcome,
  type SpawnRequest,
} from '../../src/modules/verify/runner.js';
import { resolveConfig, type ResolvedCheck } from '../../src/modules/verify/config.js';
import { buildExecContext } from '../../src/modules/verify/exec-context.js';
import { createSalt } from '../../src/store/paths.js';
import { takeSnapshot, type TreeSnapshot } from '../../src/store/snapshot.js';
import { checkEvidenceSchema, type CheckEvidence } from '../../src/schema/execution.js';
import { hash } from '../../src/schema/hash.js';
import { makeLogFixture, type LogFixture } from '../helpers/log-helpers.js';
import { makeTempRepo } from '../helpers/harness.js';

interface RunnerFixture extends LogFixture {
  repoRoot: string;
  salt: Buffer;
}

function makeRunnerFixture(prefix: string): RunnerFixture {
  const fx = makeLogFixture(prefix);
  const repoRoot = makeTempRepo(`${prefix}repo-`, {
    files: {
      'src/a.ts': 'export const a = 1;\n',
      'README.md': '# fixture\n',
    },
  });
  const salt = createSalt(fx.layout, fx.repoId);
  return { ...fx, repoRoot, salt };
}

function makeChecks(repoRoot: string, config: Record<string, unknown>): ResolvedCheck[] {
  return resolveConfig({ version: 1, ...config }, { repoDir: repoRoot }).checks;
}

interface RunOverrides {
  tier?: 'edit' | 'stop' | 'commit';
  changedPaths?: string[];
  forcedSkip?: 'policy' | 'budget';
  spawn?: SpawnFn;
  probe?: (tool: string) => string | undefined;
  snapshot?: (repoRoot: string) => TreeSnapshot;
  attempt?: number;
  maxConcurrent?: number;
  env?: Record<string, string | undefined>;
}

function run(
  fx: RunnerFixture,
  checks: ResolvedCheck[],
  overrides: RunOverrides = {},
): Promise<CheckEvidence[]> {
  return runChecks({
    checks,
    salt: fx.salt,
    repoRoot: fx.repoRoot,
    layout: fx.layout,
    repoId: fx.repoId,
    lockCtx: fx.ctx,
    session: 'session',
    env: process.env,
    ...overrides,
  });
}

interface FakeCall {
  request: SpawnRequest;
  startedAt: number;
  endedAt: number;
}

function fakeSpawn(
  impl: (request: SpawnRequest) => Partial<SpawnOutcome> | Promise<Partial<SpawnOutcome>>,
): { fn: SpawnFn; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fn: SpawnFn = async (request) => {
    const startedAt = Date.now();
    const partial = await impl(request);
    const endedAt = Date.now();
    calls.push({ request, startedAt, endedAt });
    return {
      exitCode: 0,
      signal: null,
      output: Buffer.alloc(0),
      totalBytes: 0,
      truncated: false,
      ...partial,
    };
  };
  return { fn, calls };
}

function readEvidenceRecords(fx: RunnerFixture): Array<{ type: string; data: CheckEvidence }> {
  const file = fx.layout.streamPath(fx.repoId, 'session');
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { type: string; data: CheckEvidence });
}

function grepStore(root: string): string {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        chunks.push(readFileSync(full, 'utf8'));
      }
    }
  };
  walk(root);
  return chunks.join('\n');
}

function unstableVariant(snapshot: TreeSnapshot): TreeSnapshot {
  return {
    ...snapshot,
    meta: {
      ...snapshot.meta,
      consistency: { ...snapshot.meta.consistency, state: 'unstable' as const },
    },
  };
}

describe('runner (spec §9.2, §8.2)', () => {
  it('runs a check and records passed evidence with stable identical trees', async () => {
    const fx = makeRunnerFixture('run-pass-');
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    const [evidence] = await run(fx, checks);

    expect(evidence).toBeDefined();
    expect(evidence!.status).toBe('passed');
    expect(evidence!.exitCode).toBe(0);
    expect(evidence!.stable).toBe(true);
    expect(evidence!.mutatedTree).toBe(false);
    expect(evidence!.treeBefore.identity).toEqual(evidence!.treeAfter.identity);
    expect(evidence!.selection).toEqual({ method: 'full', paths: [], count: 0 });
    expect(evidence!.attempt).toBe(1);
    expect(evidence!.durationMs).toBeGreaterThanOrEqual(0);
    expect(checkEvidenceSchema.safeParse(evidence).success).toBe(true);

    const records = readEvidenceRecords(fx);
    expect(records).toHaveLength(1);
    expect(records[0]!.type).toBe('check.result');
    expect(records[0]!.data).toEqual(evidence);
  });

  it('records a failing check as failed with its exit code — never passed or error', async () => {
    const fx = makeRunnerFixture('run-fail-');
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(3)'] } },
    });

    const [evidence] = await run(fx, checks);

    expect(evidence!.status).toBe('failed');
    expect(evidence!.exitCode).toBe(3);
    expect(evidence!.reason).toBeUndefined();
    expect(evidence!.stable).toBe(true);
  });

  it('a timeout is error/timeout — never skipped or passed (spec §9.2)', async () => {
    const fx = makeRunnerFixture('run-timeout-');
    const checks = makeChecks(fx.repoRoot, {
      checks: {
        t: { run: ['node', '-e', 'setTimeout(() => {}, 30000)'], timeoutMs: 400 },
      },
    });

    const started = Date.now();
    const [evidence] = await run(fx, checks);
    const elapsed = Date.now() - started;

    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('timeout');
    expect(elapsed).toBeLessThan(10000);
    expect(evidence!.durationMs).toBeLessThan(10000);
  }, 20000);

  it('a timeout kills the whole process group (grandchild dies too)', async () => {
    const fx = makeRunnerFixture('run-group-');
    const pidFile = path.join(fx.root, 'grandchild.pid');
    const script = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setTimeout(() => {}, 30000);',
    ].join('');
    const checks = makeChecks(fx.repoRoot, {
      checks: {
        t: { run: ['node', '-e', script], timeoutMs: 1500 },
      },
    });

    const [evidence] = await run(fx, checks);
    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('timeout');

    // The grandchild pid file must exist (child started) and the grandchild
    // must be dead: only a group kill achieves this.
    const deadline = Date.now() + 3000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(existsSync(pidFile)).toBe(true);
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    expect(Number.isInteger(grandchild)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    let alive = true;
    try {
      process.kill(grandchild, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  }, 20000);

  it('a missing binary is error/tool-missing', async () => {
    const fx = makeRunnerFixture('run-enotfound-');
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['agentkit-nonexistent-binary-xyz', '--version'] } },
    });

    const [evidence] = await run(fx, checks);
    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('tool-missing');
    expect(evidence!.exitCode).toBeUndefined();
  });

  it('killed by an external signal is error/crash — never passed', async () => {
    const fx = makeRunnerFixture('run-crash-');
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', "process.kill(process.pid, 'SIGKILL')"] } },
    });

    const [evidence] = await run(fx, checks);
    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('crash');
    expect(evidence!.signal).toBe('SIGKILL');
    expect(evidence!.exitCode).toBeUndefined();
  });

  it('an unstable tree before the run means no spawn and error/tree-unstable', async () => {
    const fx = makeRunnerFixture('run-unstable-before-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });
    const unstableSnapshot = unstableVariant(takeSnapshot(fx.repoRoot));

    const [evidence] = await run(fx, checks, {
      spawn: fn,
      snapshot: () => unstableSnapshot,
    });

    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('tree-unstable');
    expect(calls).toHaveLength(0);
  });

  it('an unstable tree after the run downgrades exit 0 to error/tree-unstable', async () => {
    const fx = makeRunnerFixture('run-unstable-after-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });
    const real = takeSnapshot(fx.repoRoot);
    const unstableSnapshot = unstableVariant(real);
    let snapshotCalls = 0;

    const [evidence] = await run(fx, checks, {
      spawn: fn,
      snapshot: () => {
        snapshotCalls += 1;
        return snapshotCalls === 1 ? real : unstableSnapshot;
      },
    });

    expect(calls).toHaveLength(1);
    expect(evidence!.status).toBe('error');
    expect(evidence!.reason).toBe('tree-unstable');
  });

  it('a read-only check that changed the tree sets mutatedTree and stable=false', async () => {
    const fx = makeRunnerFixture('run-mutated-');
    const { fn } = fakeSpawn(() => {
      writeFileSync(path.join(fx.repoRoot, 'scratch.txt'), 'written by check\n');
      return { exitCode: 0 };
    });
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });

    expect(evidence!.status).toBe('passed');
    expect(evidence!.mutatedTree).toBe(true);
    expect(evidence!.stable).toBe(false);
    expect(evidence!.treeBefore.identity.oid).not.toBe(evidence!.treeAfter.identity.oid);
  });

  it('a fixer (mutates:true) runs and records audit evidence', async () => {
    const fx = makeRunnerFixture('run-fixer-');
    const { fn, calls } = fakeSpawn(() => {
      writeFileSync(path.join(fx.repoRoot, 'formatted.ts'), 'export {};\n');
      return { exitCode: 0 };
    });
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'], mutates: true } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });

    expect(calls).toHaveLength(1);
    expect(evidence!.status).toBe('passed');
    expect(evidence!.mutatedTree).toBe(true);
    expect(readEvidenceRecords(fx)).toHaveLength(1);
    // Whether a fixer can satisfy a requirement is decided by the gate (Phase C).
  });

  it('a failing fixer (mutates:true) is failed — never passed (spec §8.2)', async () => {
    const fx = makeRunnerFixture('run-fixer-fail-');
    const { fn } = fakeSpawn(() => ({ exitCode: 2 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'], mutates: true } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });

    expect(evidence!.status).toBe('failed');
    expect(evidence!.exitCode).toBe(2);
    expect(evidence!.mutatedTree).toBe(false);
  });
});

describe('runner environment allowlist (spec §9.2, §13.5)', () => {
  it('passes only PATH/HOME/LANG/TZ/CI plus declared pass/affects/requires; GIT_* never', () => {
    const repoRoot = '/tmp/unused';
    const check = makeChecks(repoRoot, {
      checks: {
        t: {
          run: ['pnpm', 'test'],
          env: { affects: ['NODE_ENV'], requires: ['JAVA_HOME'], pass: ['MY_PASS', 'GIT_DIR'] },
        },
      },
    })[0]!;
    const source = {
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'C',
      TZ: 'UTC',
      CI: 'true',
      NODE_ENV: 'test',
      JAVA_HOME: '/opt/jdk',
      MY_PASS: 'value',
      GIT_DIR: '/tmp/gitdir',
      GIT_CONFIG_GLOBAL: '/tmp/gitconfig',
      UNDECLARED_SECRET: 'canary-value',
      AWS_SECRET_ACCESS_KEY: 'nope',
    };

    const env = buildChildEnv(check, source);

    expect(Object.keys(env).sort()).toEqual([
      'CI',
      'HOME',
      'JAVA_HOME',
      'LANG',
      'MY_PASS',
      'NODE_ENV',
      'PATH',
      'TZ',
    ]);
    expect(env.NODE_ENV).toBe('test');
    expect(env.JAVA_HOME).toBe('/opt/jdk');
    expect(Object.keys(env).some((key) => key.startsWith('GIT_'))).toBe(false);
    expect(env.UNDECLARED_SECRET).toBeUndefined();
  });

  it('an undeclared canary in the source env never reaches the child or any store file', async () => {
    const fx = makeRunnerFixture('run-env-canary-');
    const canary = 'canary-env-declared-none-7c4e';
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    await run(fx, checks, {
      spawn: fn,
      env: { ...process.env, AGENTKIT_TEST_CANARY: canary },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.env.AGENTKIT_TEST_CANARY).toBeUndefined();
    expect(grepStore(fx.stateRoot)).not.toContain(canary);
  });
});

describe('runner output handling (spec §9.2, §9.5, §13.5)', () => {
  it('caps output at 1 MB, stores a redacted ANSI-stripped ≤40-line excerpt blob, and keeps raw output out of the record', async () => {
    const fx = makeRunnerFixture('run-output-');
    const secret = 'ghp_outputCanary9a3f7c1e5b2d0a6';
    const lines: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      lines.push(`\u001b[31mline ${i} token=${secret}\u001b[0m`);
    }
    const realOutput = Buffer.from(lines.join('\n'), 'utf8');
    const huge = Buffer.concat([realOutput, Buffer.alloc(OUTPUT_CAP_BYTES, 0x61)]);

    const { fn } = fakeSpawn(() => ({
      exitCode: 1,
      output: huge.subarray(0, OUTPUT_CAP_BYTES),
      totalBytes: huge.length,
      truncated: true,
    }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(1)'] } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });

    expect(evidence!.status).toBe('failed');
    expect(evidence!.output).toBeDefined();
    expect(evidence!.output!.truncated).toBe(true);
    expect(evidence!.output!.bytes).toBe(huge.length);

    // The blob referenced by the digest is the excerpt: ≤40 lines, no ANSI,
    // redacted secrets.
    const blobText = JSON.parse(
      readFileSync(
      fx.layout.blobPath(fx.repoId, evidence!.output!.sha256 as `sha256:${string}`),
      'utf8',
    ),
    ) as string;
    expect(blobText.split('\n').length).toBeLessThanOrEqual(40);
    expect(blobText).not.toContain('\u001b[');
    expect(blobText).not.toContain(secret);
    expect(blobText).toContain('[REDACTED');
    expect(evidence!.output!.sha256).toBe(hash(blobText));

    // The record itself never carries output bytes or the secret.
    const raw = readFileSync(fx.layout.streamPath(fx.repoId, 'session'), 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw.length).toBeLessThan(OUTPUT_CAP_BYTES);
  });

  it('sanitizes excerpt paths before writing the blob (repo-relative, ~, <abs>)', () => {
    const repoRoot = '/workspace/app';
    const homeDir = '/home/alice';
    const excerpt = buildExcerpt(
      `cwd=${repoRoot}\nfile=${repoRoot}/src/a.ts\nhome=${homeDir}/z\ntmp=/tmp/x/y\nstack at fn (/opt/tools/x.js:1:2)`,
      { repoRoot, homeDir },
    );
    expect(excerpt).toContain('cwd=.');
    expect(excerpt).toContain('file=src/a.ts');
    expect(excerpt).toContain('home=~/z');
    expect(excerpt).not.toContain(repoRoot);
    expect(excerpt).not.toContain(homeDir);
    expect(excerpt).not.toContain('/tmp/x/y');
    expect(excerpt).not.toContain('/opt/tools/x.js');
    expect(excerpt).toContain('<abs>');
  });

  it('an empty output still records a digest of the empty excerpt', async () => {
    const fx = makeRunnerFixture('run-output-empty-');
    const { fn } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });
    expect(evidence!.output).toEqual({ sha256: hash(''), bytes: 0, truncated: false });
    expect(
      existsSync(
        fx.layout.blobPath(fx.repoId, evidence!.output!.sha256 as `sha256:${string}`),
      ),
    ).toBe(true);
  });
});

describe('runner selection, tiers and skip reasons (spec §9.1, §9.3)', () => {
  it('when.paths with no matching changed path → skipped/not-applicable, nothing spawned', async () => {
    const fx = makeRunnerFixture('run-when-no-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: {
        t: {
          run: ['node', '-e', 'process.exit(0)'],
          on: ['edit'],
          when: { paths: ['**/*.ts'] },
        },
      },
    });

    const [evidence] = await run(fx, checks, {
      spawn: fn,
      tier: 'edit',
      changedPaths: ['README.md'],
    });

    expect(evidence!.status).toBe('skipped');
    expect(evidence!.reason).toBe('not-applicable');
    expect(calls).toHaveLength(0);
    expect(readEvidenceRecords(fx)).toHaveLength(1);
  });

  it('when.paths with a matching changed path runs the check', async () => {
    const fx = makeRunnerFixture('run-when-yes-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: {
        t: {
          run: ['node', '-e', 'process.exit(0)'],
          on: ['edit'],
          when: { paths: ['**/*.ts'] },
        },
      },
    });

    const [evidence] = await run(fx, checks, {
      spawn: fn,
      tier: 'edit',
      changedPaths: ['src/a.ts'],
    });

    expect(calls).toHaveLength(1);
    expect(evidence!.status).toBe('passed');
  });

  it('a check not on the current tier produces no evidence and spawns nothing', async () => {
    const fx = makeRunnerFixture('run-tier-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'], on: ['commit'] } },
    });

    const evidence = await run(fx, checks, { spawn: fn, tier: 'stop' });

    expect(evidence).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(readEvidenceRecords(fx)).toHaveLength(0);
  });

  it('a forced policy skip (untrusted check set) records skipped/policy without spawning', async () => {
    const fx = makeRunnerFixture('run-policy-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn, forcedSkip: 'policy' });

    expect(calls).toHaveLength(0);
    expect(evidence!.status).toBe('skipped');
    expect(evidence!.reason).toBe('policy');
  });

  it('volatile checks mark their evidence volatile (spec §8.3)', async () => {
    const fx = makeRunnerFixture('run-volatile-');
    const { fn } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'], volatile: true } },
    });

    const [evidence] = await run(fx, checks, { spawn: fn });
    expect(evidence!.volatile).toBe(true);
  });
});

describe('in-flight lock and concurrency (spec §9.2)', () => {
  it('concurrent duplicate runs of the same (check, execKey) never overlap', async () => {
    const fx = makeRunnerFixture('run-inflight-');
    const { fn, calls } = fakeSpawn(
      () =>
        new Promise<Partial<SpawnOutcome>>((resolve) =>
          setTimeout(() => resolve({ exitCode: 0 }), 150),
        ),
    );
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });

    const results = await Promise.all([
      run(fx, checks, { spawn: fn }),
      run(fx, checks, { spawn: fn }),
    ]);

    expect(results[0]).toHaveLength(1);
    expect(results[1]).toHaveLength(1);
    expect(calls).toHaveLength(2);
    // No overlap: the second spawn starts only after the first finished.
    const [first, second] = [...calls].sort((a, b) => a.startedAt - b.startedAt);
    expect(second!.startedAt).toBeGreaterThanOrEqual(first!.endedAt);
    expect(readEvidenceRecords(fx)).toHaveLength(2);
  });

  it('a stale in-flight claim with a dead owner is taken over', async () => {
    const fx = makeRunnerFixture('run-inflight-stale-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
    });
    const execKey = buildExecContext({
      check: checks[0]!,
      salt: fx.salt,
      repoDir: fx.repoRoot,
      env: {},
      probe: () => undefined,
    }).context.execKey;

    // Dead owner: spawn a process and let it exit, then reuse its pid.
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const deadPid = dead.pid ?? 999999;

    const claimFile = claimFileFor(fx.layout, fx.repoId, checks[0]!.id, execKey);
    mkdirSync(path.dirname(claimFile), { recursive: true, mode: 0o700 });
    writeFileSync(
      claimFile,
      JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString(), nonce: 'stale' }),
      { mode: 0o600 },
    );

    const [evidence] = await run(fx, checks, { spawn: fn });
    expect(evidence!.status).toBe('passed');
    expect(calls).toHaveLength(1);
    expect(existsSync(claimFile)).toBe(false);
  });

  it('waiting on a fresh foreign claim times out as error/timeout without spawning', async () => {
    const fx = makeRunnerFixture('run-inflight-wait-');
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const checks = makeChecks(fx.repoRoot, {
      checks: { t: { run: ['node', '-e', 'process.exit(0)'], timeoutMs: 300 } },
    });
    const execKey = buildExecContext({
      check: checks[0]!,
      salt: fx.salt,
      repoDir: fx.repoRoot,
      env: {},
      probe: () => undefined,
    }).context.execKey;

    const claimFile = claimFileFor(fx.layout, fx.repoId, checks[0]!.id, execKey);
    mkdirSync(path.dirname(claimFile), { recursive: true, mode: 0o700 });
    writeFileSync(
      claimFile,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce: 'other' }),
      { mode: 0o600 },
    );

    try {
      const [evidence] = await run(fx, checks, { spawn: fn });
      expect(evidence!.status).toBe('error');
      expect(evidence!.reason).toBe('timeout');
      expect(calls).toHaveLength(0);
    } finally {
      rmSync(claimFile, { force: true });
    }
  }, 10000);

  it('process concurrency never exceeds half the cores', async () => {
    const fx = makeRunnerFixture('run-concurrency-');
    let active = 0;
    let maxActive = 0;
    const { fn } = fakeSpawn(
      () =>
        new Promise<Partial<SpawnOutcome>>((resolve) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          setTimeout(() => {
            active -= 1;
            resolve({ exitCode: 0 });
          }, 40);
        }),
    );
    const config: Record<string, unknown> = { checks: {} };
    for (let i = 0; i < 6; i += 1) {
      (config.checks as Record<string, unknown>)[`c${i}`] = {
        run: ['node', '-e', 'process.exit(0)'],
      };
    }
    const checks = makeChecks(fx.repoRoot, config);

    const evidence = await run(fx, checks, { spawn: fn });

    expect(evidence).toHaveLength(6);
    expect(evidence.every((item) => item.status === 'passed')).toBe(true);
    const cap = Math.max(1, Math.floor(os.cpus().length / 2));
    expect(maxActive).toBeLessThanOrEqual(cap);
    expect(maxActive).toBeGreaterThanOrEqual(1);
  }, 15000);
});

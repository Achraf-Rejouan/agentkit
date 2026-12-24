import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildExecContext,
  describeExecContext,
  RUNNER_SCHEMA,
} from '../../src/modules/verify/exec-context.js';
import { resolveConfig, type ResolvedCheck } from '../../src/modules/verify/config.js';
import {
  createLayout,
  createSalt,
  ensureRepoDirs,
  type StoreLayout,
} from '../../src/store/paths.js';
import { executionContextSchema, execPartsSchema } from '../../src/schema/execution.js';
import { makeTempDir } from '../helpers/harness.js';

interface Store {
  repoDir: string;
  layout: StoreLayout;
  repoId: string;
  salt: Buffer;
}

function makeStore(prefix: string): Store {
  const root = makeTempDir(prefix);
  const repoDir = path.join(root, 'repo');
  mkdirSync(path.join(repoDir, '.agentkit'), { recursive: true });
  const layout = createLayout(path.join(root, 'state'));
  const repoId = '0123456789abcdef';
  ensureRepoDirs(layout, repoId);
  const salt = createSalt(layout, repoId);
  return { repoDir, layout, repoId, salt };
}

function checkFrom(
  store: Store,
  config: Record<string, unknown>,
): ResolvedCheck {
  return resolveConfig({ version: 1, ...config }, { repoDir: store.repoDir }).checks[0]!;
}

const defaultProbe = (tool: string): string | undefined =>
  tool === 'node' ? 'v26.0.0' : tool === 'pnpm' ? '9.0.0' : undefined;

describe('execKey / ExecParts (spec §8.1, §15.2 Context and privacy)', () => {
  it('linked worktrees (same store salt, repo-relative cwd) produce equal execKey', () => {
    const store = makeStore('ek-worktree-');
    const otherWorktree = path.join(makeTempDir('ek-worktree-b-'), 'worktree');
    mkdirSync(otherWorktree, { recursive: true });
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'exec', 'tsc', '--noEmit'], tools: ['node', 'pnpm'] } },
    });

    const a = buildExecContext({ check, salt: store.salt, repoDir: store.repoDir, probe: defaultProbe });
    const b = buildExecContext({ check, salt: store.salt, repoDir: otherWorktree, probe: defaultProbe });

    expect(b.context.execKey).toBe(a.context.execKey);
    expect(b.context.parts.cwd).toBe(a.context.parts.cwd);
  });

  it('clones without affects are key-equal while their stores stay separate (M2-CP-3b)', () => {
    const one = makeStore('ek-clone-a-');
    const two = makeStore('ek-clone-b-');
    expect(Buffer.compare(one.salt, two.salt)).not.toBe(0);

    const config = { checks: { t: { run: ['pnpm', 'test'], tools: ['node'] } } };
    const a = buildExecContext({
      check: checkFrom(one, config),
      salt: one.salt,
      repoDir: one.repoDir,
      probe: defaultProbe,
    });
    const b = buildExecContext({
      check: checkFrom(two, config),
      salt: two.salt,
      repoDir: two.repoDir,
      probe: defaultProbe,
    });

    expect(b.context.execKey).toBe(a.context.execKey);
    expect(one.layout.repoDir(one.repoId)).not.toBe(two.layout.repoDir(two.repoId));
  });

  it('clones with affects differ (same value, different store salt) (M2-CP-3c)', () => {
    const one = makeStore('ek-af-a-');
    const two = makeStore('ek-af-b-');
    const config = {
      checks: {
        t: {
          run: ['pnpm', 'test'],
          env: { affects: ['NODE_ENV'] },
        },
      },
    };
    const env = { NODE_ENV: 'production' };
    const a = buildExecContext({
      check: checkFrom(one, config),
      salt: one.salt,
      repoDir: one.repoDir,
      env,
      probe: defaultProbe,
    });
    const b = buildExecContext({
      check: checkFrom(two, config),
      salt: two.salt,
      repoDir: two.repoDir,
      env,
      probe: defaultProbe,
    });

    expect(b.context.execKey).not.toBe(a.context.execKey);
  });

  it('a wrong-salt dictionary guess never reproduces the affects digest (M2-CP-3d)', () => {
    const store = makeStore('ek-salt-');
    const other = makeStore('ek-salt-other-');
    const config = {
      checks: { t: { run: ['pnpm', 'test'], env: { affects: ['NODE_ENV'] } } },
    };
    const check = checkFrom(store, config);
    const env = { NODE_ENV: 'production' };
    const built = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env,
      probe: defaultProbe,
    });

    // Attacker holding only the logs tries to confirm a guessed value with a
    // different (or no) salt: the keyed digest never matches.
    const guessWithWrongSalt = buildExecContext({
      check,
      salt: other.salt,
      repoDir: store.repoDir,
      env,
      probe: defaultProbe,
    });
    expect(guessWithWrongSalt.context.parts.env).not.toBe(built.context.parts.env);

    // The raw value never appears in the keyed digest.
    expect(built.context.parts.env).not.toContain('production');
    expect(JSON.stringify(built.context)).not.toContain('production');
  });

  it('declared tool upgrade flips the key; undeclared tools and mvn upgrades do not (M2-CP-3e)', () => {
    const store = makeStore('ek-tools-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'exec', 'tsc', '--noEmit'], tools: ['node', 'pnpm'] } },
    });

    const oldNode = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: (tool) => (tool === 'node' ? 'v20.11.0' : tool === 'pnpm' ? '9.0.0' : undefined),
    });
    const newNode = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: (tool) => (tool === 'node' ? 'v22.2.0' : tool === 'pnpm' ? '9.0.0' : undefined),
    });
    expect(newNode.context.execKey).not.toBe(oldNode.context.execKey);

    // Undeclared tool version (probed, debug only, NOT keyed).
    const mvnBefore = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: defaultProbe,
      probed: { mvn: '3.8.8' },
    });
    const mvnAfter = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: defaultProbe,
      probed: { mvn: '3.9.9' },
    });
    expect(mvnAfter.context.execKey).toBe(mvnBefore.context.execKey);
    expect(mvnAfter.context.probed).toEqual({ mvn: '3.9.9' });

    // A tsc check does not declare mvn: an mvn upgrade never invalidates it.
    expect(mvnAfter.context.declaredToolchain.mvn).toBeUndefined();
  });

  it('an agentkit release bump without a runnerSchema bump does not invalidate (M2-CP-3f)', () => {
    const store = makeStore('ek-release-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'test'], tools: ['node'] } },
    });
    const first = buildExecContext({ check, salt: store.salt, repoDir: store.repoDir, probe: defaultProbe });
    const second = buildExecContext({ check, salt: store.salt, repoDir: store.repoDir, probe: defaultProbe });

    expect(RUNNER_SCHEMA).toBe(1);
    // ExecParts is exactly the seven spec fields — no release/version input exists.
    expect(Object.keys(first.context.parts).sort()).toEqual([
      'cwd',
      'definition',
      'env',
      'extraInputs',
      'platform',
      'runnerSchema',
      'toolchain',
    ]);
    expect(execPartsSchema.safeParse({ ...first.context.parts, release: '9.9.9' }).success).toBe(
      false,
    );
    expect(second.context.execKey).toBe(first.context.execKey);
  });

  it('each keyed factor changes execKey and each non-keyed factor does not (§8.1 table)', () => {
    const store = makeStore('ek-factors-');
    mkdirSync(store.repoDir, { recursive: true });
    writeFileSync(path.join(store.repoDir, 'tsconfig.json'), '{"files":[]}\n');

    const base = {
      checks: {
        t: {
          run: ['pnpm', 'exec', 'tsc', '--noEmit'],
          tools: ['node'],
          inputs: ['tsconfig.json'],
          env: { affects: ['NODE_ENV'] },
        },
      },
    };
    const baseCheck = checkFrom(store, base);
    const build = (overrides: {
      check?: ResolvedCheck;
      env?: Record<string, string | undefined>;
      platform?: string;
      repoDir?: string;
      salt?: Buffer;
    } = {}) =>
      buildExecContext({
        check: overrides.check ?? baseCheck,
        salt: overrides.salt ?? store.salt,
        repoDir: overrides.repoDir ?? store.repoDir,
        env: overrides.env ?? {},
        platform: overrides.platform,
        probe: defaultProbe,
      }).context.execKey;

    const baseline = build();

    // Keyed factors: each flip.
    expect(build({ check: checkFrom(store, { checks: { t: { ...base.checks.t, run: ['pnpm', 'test'] } } }) })).not.toBe(baseline);
    expect(build({ check: checkFrom(store, { checks: { t: { ...base.checks.t, cwd: 'src' } } }) })).not.toBe(baseline);
    expect(build({ env: { NODE_ENV: 'test' } })).not.toBe(
      build({ env: { NODE_ENV: 'production' } }),
    );
    expect(build({ platform: 'darwin-arm64' })).not.toBe(baseline);
    const otherStore = makeStore('ek-factors-input-');
    writeFileSync(path.join(otherStore.repoDir, 'tsconfig.json'), '{"files":["a.ts"]}\n');
    expect(
      build({ repoDir: otherStore.repoDir, salt: otherStore.salt }),
    ).not.toBe(baseline);

    // runnerSchema is keyed.
    expect(
      buildExecContext({
        check: baseCheck,
        salt: store.salt,
        repoDir: store.repoDir,
        env: {},
        probe: defaultProbe,
        runnerSchema: 2,
      }).context.execKey,
    ).not.toBe(baseline);

    // Non-keyed factors: timeout, label/session (no such input), unrelated env
    // var, declared-but-unkeyed pass var, repo location, policy (requirements).
    const withTimeout = checkFrom(store, {
      checks: { t: { ...base.checks.t, timeoutMs: 5000 } },
    });
    expect(build({ check: withTimeout })).toBe(baseline);

    expect(build({ env: { UNRELATED: 'value' } })).toBe(baseline);
    expect(build({ env: { CI: 'true' } })).toBe(baseline); // pass-list style, not keyed

    const elsewhere = path.join(makeTempDir('ek-factors-loc-'), 'repo');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, 'tsconfig.json'), '{"files":[]}\n');
    const otherLayoutStore: Store = { ...store, repoDir: elsewhere };
    expect(
      buildExecContext({
        check: baseCheck,
        salt: store.salt,
        repoDir: otherLayoutStore.repoDir,
        env: {},
        probe: defaultProbe,
      }).context.execKey,
    ).toBe(baseline);

    // Policy change (requirements) never enters the check's execKey.
    const policyA = resolveConfig(
      {
        version: 1,
        checks: base.checks,
        requirements: { completion: [{ check: 't', minCoverage: 'full' }] },
      },
      { repoDir: store.repoDir },
    ).checks[0]!;
    expect(build({ check: policyA })).toBe(baseline);
  });

  it('declaredToolchain captures the first --version line, capped at 80 chars and redacted', () => {
    const store = makeStore('ek-probe-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'test'], tools: ['node', 'phantom', 'ghost'] } },
    });
    const built = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: (tool) => {
        if (tool === 'node') {
          return `v26.0.0\nLong detail line\n`;
        }
        if (tool === 'phantom') {
          return `tool 1.0 (built by ${os.userInfo().username}@${os.hostname()})\nsecond line`;
        }
        return undefined;
      },
    });

    expect(built.context.declaredToolchain.node).toBe('v26.0.0');
    expect(built.context.declaredToolchain.phantom).toContain('~');
    expect(built.context.declaredToolchain.phantom!.length).toBeLessThanOrEqual(80);
    expect(built.context.declaredToolchain.phantom).not.toContain(os.hostname());
    expect(built.context.declaredToolchain.phantom).not.toContain(os.userInfo().username);
    // Missing declared tool → stable marker, still keyed.
    expect(built.context.declaredToolchain.ghost).toBe('missing');
  });

  it('warns on credential-like affects values without echoing the value (M2-CP-4b)', () => {
    const store = makeStore('ek-cred-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'test'], env: { affects: ['DEPLOY_URL'] } } },
    });
    const credential = 'ghp_a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8';
    const built = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env: { DEPLOY_URL: credential },
      probe: defaultProbe,
    });

    expect(built.warnings.some((w) => w.includes('DEPLOY_URL'))).toBe(true);
    expect(built.warnings.join('\n')).not.toContain(credential);
    expect(JSON.stringify(built.context)).not.toContain(credential);

    const benign = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env: { DEPLOY_URL: 'https://example.test/api' },
      probe: defaultProbe,
    });
    expect(benign.warnings).toEqual([]);
  });

  it('requires presence is keyed as a boolean and missing requires never match present ones', () => {
    const store = makeStore('ek-requires-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'test'], env: { requires: ['JAVA_HOME'] } } },
    });
    const present = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env: { JAVA_HOME: '/opt/jdk' },
      probe: defaultProbe,
    });
    const absent = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env: {},
      probe: defaultProbe,
    });
    expect(present.context.execKey).not.toBe(absent.context.execKey);
    // Presence only — the value itself is never keyed or stored.
    expect(JSON.stringify(present.context)).not.toContain('/opt/jdk');
  });

  it('diagnostics export contains hashes and toolchain only, never the salt (M2-CP-4c)', () => {
    const store = makeStore('ek-diag-');
    const check = checkFrom(store, {
      checks: { t: { run: ['pnpm', 'test'], tools: ['node'], env: { affects: ['NODE_ENV'] } } },
    });
    const built = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      env: { NODE_ENV: 'production' },
      probe: defaultProbe,
    });

    const diagnostics = describeExecContext(built.context);
    expect(diagnostics).not.toContain(store.salt.toString('hex'));
    expect(diagnostics).not.toContain('production');
    expect(diagnostics).toContain(built.context.execKey);

    const parsed = executionContextSchema.safeParse(JSON.parse(diagnostics));
    expect(parsed.success).toBe(true);
  });

  it('never stores raw argv beyond the committed template or absolute paths', () => {
    const store = makeStore('ek-argv-');
    const secretArg = 'process.env.SECRET_CANARY';
    const check = checkFrom(store, {
      checks: { t: { run: ['node', '-e', secretArg], cwd: 'src', tools: ['node'] } },
    });
    const built = buildExecContext({
      check,
      salt: store.salt,
      repoDir: store.repoDir,
      probe: defaultProbe,
    });

    const serialized = JSON.stringify(built.context);
    expect(serialized).not.toContain(secretArg);
    expect(serialized).not.toContain('node -e');
    expect(built.context.parts.cwd).toBe('src');
    expect(built.context.parts.cwd.startsWith('/')).toBe(false);
    expect(serialized).not.toContain(store.repoDir);
    expect(executionContextSchema.safeParse(built.context).success).toBe(true);
  });
});

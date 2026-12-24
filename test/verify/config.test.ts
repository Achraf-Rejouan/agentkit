import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ConfigError,
  loadConfig,
  resolveConfig,
} from '../../src/modules/verify/config.js';
import { makeTempDir } from '../helpers/harness.js';

interface RepoFixture {
  repoDir: string;
}

function makeRepo(
  prefix: string,
  options: { config?: string; packageJson?: Record<string, unknown> } = {},
): RepoFixture {
  const repoDir = path.join(makeTempDir(prefix), 'repo');
  mkdirSync(path.join(repoDir, '.agentkit'), { recursive: true });
  if (options.config !== undefined) {
    writeFileSync(path.join(repoDir, '.agentkit', 'config.yml'), options.config, {
      mode: 0o600,
    });
  }
  if (options.packageJson !== undefined) {
    writeFileSync(
      path.join(repoDir, 'package.json'),
      `${JSON.stringify(options.packageJson, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  return { repoDir };
}

const minimalYaml = [
  'version: 1',
  'checks:',
  '  unit:',
  '    run: [pnpm, test]',
  '',
].join('\n');

describe('config loader (spec §9.1, ADR-0004 D1)', () => {
  it('applies engine defaults at resolve time without changing the frozen schema', () => {
    const fx = makeRepo('cfg-defaults-', { config: minimalYaml });
    const resolved = loadConfig(fx.repoDir);

    expect(resolved.version).toBe(1);
    expect(resolved.profile).toBe('default');
    expect(resolved.checks).toHaveLength(1);
    const check = resolved.checks[0]!;
    expect(check.id).toBe('unit');
    expect(check.run).toEqual(['pnpm', 'test']);
    expect(check.cwd).toBe('.');
    expect(check.on).toEqual(['stop', 'commit']);
    expect(check.mutates).toBe(false);
    expect(check.volatile).toBe(false);
    expect(check.timeoutMs).toBe(120000);
    expect(check.tools).toEqual([]);
    expect(check.env).toEqual({ affects: [], requires: [], pass: [] });
    expect(check.inputs).toEqual([]);
    expect(check.definition).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(resolved.requirements).toEqual([]);
    expect(resolved.protectedPaths).toEqual([]);
  });

  it('rejects invalid YAML with ConfigError', () => {
    const fx = makeRepo('cfg-badyaml-', { config: 'version: 1\nchecks: [\n' });
    expect(() => loadConfig(fx.repoDir)).toThrow(ConfigError);
  });

  it('rejects schema violations (unknown key, wrong version) with ConfigError naming the path', () => {
    const unknownKey = makeRepo('cfg-unknown-', {
      config: 'version: 1\nchecks: {}\nnope: true\n',
    });
    try {
      loadConfig(unknownKey.repoDir);
      expect.unreachable('expected ConfigError');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain('nope');
    }

    const badVersion = makeRepo('cfg-version-', { config: 'version: 2\n' });
    expect(() => loadConfig(badVersion.repoDir)).toThrow(ConfigError);
  });

  it('rejects a missing config file (only checks listed in config run)', () => {
    const fx = makeRepo('cfg-missing-');
    expect(() => loadConfig(fx.repoDir)).toThrow(ConfigError);
  });

  it('rejects an absolute or repo-escaping cwd', () => {
    const absolute = makeRepo('cfg-absolute-', {
      config: 'version: 1\nchecks:\n  t:\n    run: [pnpm, test]\n    cwd: /etc\n',
    });
    expect(() => loadConfig(absolute.repoDir)).toThrow(ConfigError);

    const escaping = makeRepo('cfg-escape-', {
      config: 'version: 1\nchecks:\n  t:\n    run: [pnpm, test]\n    cwd: ../elsewhere\n',
    });
    expect(() => loadConfig(escaping.repoDir)).toThrow(ConfigError);
  });

  it('rejects secret-named env.affects entries (spec §8.1, M2-CP-4a)', () => {
    const fx = makeRepo('cfg-secret-affects-', {
      config: [
        'version: 1',
        'checks:',
        '  t:',
        '    run: [pnpm, test]',
        '    env: { affects: [MY_TOKEN] }',
        '',
      ].join('\n'),
    });
    try {
      loadConfig(fx.repoDir);
      expect.unreachable('expected ConfigError');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain('secret-named');
    }
  });

  it('normalizes ./src style cwd to repo-relative POSIX', () => {
    const fx = makeRepo('cfg-cwd-', {
      config: 'version: 1\nchecks:\n  t:\n    run: [pnpm, test]\n    cwd: ./src/\n',
    });
    const check = loadConfig(fx.repoDir).checks[0]!;
    expect(check.cwd).toBe('src');
  });

  it('defaults requirements allowPartialTree to false and keeps declared values', () => {
    const fx = makeRepo('cfg-reqs-', {
      config: [
        'version: 1',
        'checks:',
        '  t:',
        '    run: [pnpm, test]',
        'requirements:',
        '  completion:',
        '    - { check: t, minCoverage: full }',
        '    - { check: t, minCoverage: related, allowPartialTree: true }',
        '',
      ].join('\n'),
    });
    const resolved = loadConfig(fx.repoDir);
    expect(resolved.requirements).toEqual([
      { checkId: 't', minCoverage: 'full', allowPartialTree: false },
      { checkId: 't', minCoverage: 'related', allowPartialTree: true },
    ]);
  });
});

describe('CheckDefinition resolution and definition digest (spec §8.1, §9.1)', () => {
  function resolveWithScripts(
    run: string[],
    scripts: Record<string, string>,
  ): ReturnType<typeof resolveConfig> {
    const fx = makeRepo('cfg-script-', {
      config: `version: 1\nchecks:\n  t:\n    run: [${run.join(', ')}]\n`,
      packageJson: { name: 'fixture', scripts },
    });
    return resolveConfig(
      { version: 1, checks: { t: { run } } },
      { repoDir: fx.repoDir },
    );
  }

  it('resolves pnpm run <script> bodies and flips the digest when the body changes', () => {
    const before = resolveWithScripts(['pnpm', 'run', 'typecheck'], {
      typecheck: 'tsc --noEmit',
    }).checks[0]!;
    const same = resolveWithScripts(['pnpm', 'run', 'typecheck'], {
      typecheck: 'tsc --noEmit',
    }).checks[0]!;
    const after = resolveWithScripts(['pnpm', 'run', 'typecheck'], {
      typecheck: 'tsc --noEmit -p tsconfig.build.json',
    }).checks[0]!;

    expect(before.definition).toBe(same.definition);
    expect(after.definition).not.toBe(before.definition);
  });

  it('resolves npm run, npm lifecycle shortcuts and pnpm/yarn shorthands', () => {
    const scripts = { test: 'vitest run', lint: 'eslint src' };
    const forms = [
      ['npm', 'run', 'test'],
      ['npm', 'test'],
      ['pnpm', 'run', 'test'],
      ['pnpm', 'test'],
      ['yarn', 'run', 'test'],
      ['yarn', 'test'],
    ];

    for (const run of forms) {
      const withBody = resolveWithScripts(run, scripts).checks[0]!;
      const otherBody = resolveWithScripts(run, { ...scripts, test: 'jest' }).checks[0]!;
      const noScript = resolveWithScripts(run, { lint: scripts.lint }).checks[0]!;
      // The resolved script body is keyed for every supported form.
      expect(withBody.definition, run.join(' ')).not.toBe(otherBody.definition);
      expect(withBody.definition, run.join(' ')).not.toBe(noScript.definition);
    }
  });

  it('records an unresolved script body as null and keeps digests distinct per script', () => {
    const missing = resolveWithScripts(['pnpm', 'run', 'nope'], { test: 'x' })
      .checks[0]!;
    const other = resolveWithScripts(['pnpm', 'run', 'test'], { test: 'x' }).checks[0]!;
    expect(missing.definition).not.toBe(other.definition);

    const noManifest = resolveConfig(
      { version: 1, checks: { t: { run: ['pnpm', 'run', 'test'] } } },
      { repoDir: makeTempDir('cfg-nomanifest-') },
    ).checks[0]!;
    expect(noManifest.definition).not.toBe(other.definition);
  });

  it('excludes timeoutMs from the definition digest (timeout is non-keyed, §8.1 table)', () => {
    const fx = makeRepo('cfg-timeout-', { config: minimalYaml });
    const base = { version: 1 as const, checks: { t: { run: ['pnpm', 'test'] } } };
    const fast = resolveConfig(
      { ...base, checks: { t: { ...base.checks.t, timeoutMs: 5000 } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    const slow = resolveConfig(
      { ...base, checks: { t: { ...base.checks.t, timeoutMs: 900000 } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    expect(fast.definition).toBe(slow.definition);
  });

  it('flips the definition digest when the argv template, cwd or env declarations change', () => {
    const fx = makeRepo('cfg-flip-', { config: minimalYaml });
    const base = { version: 1 as const };
    const a = resolveConfig(
      { ...base, checks: { t: { run: ['pnpm', 'test'] } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    const b = resolveConfig(
      { ...base, checks: { t: { run: ['pnpm', 'test', '--runInBand'] } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    const c = resolveConfig(
      { ...base, checks: { t: { run: ['pnpm', 'test'], cwd: 'src' } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    const d = resolveConfig(
      { ...base, checks: { t: { run: ['pnpm', 'test'], env: { pass: ['CI'] } } } },
      { repoDir: fx.repoDir },
    ).checks[0]!;

    expect(new Set([a.definition, b.definition, c.definition, d.definition]).size).toBe(4);
  });

  it('sorts declaration lists so order does not change the digest (canonical form)', () => {
    const fx = makeRepo('cfg-sort-', { config: minimalYaml });
    const base = { version: 1 as const };
    const one = resolveConfig(
      {
        ...base,
        checks: { t: { run: ['pnpm', 'test'], tools: ['node', 'pnpm'] } },
      },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    const two = resolveConfig(
      {
        ...base,
        checks: { t: { run: ['pnpm', 'test'], tools: ['pnpm', 'node'] } },
      },
      { repoDir: fx.repoDir },
    ).checks[0]!;
    expect(one.definition).toBe(two.definition);
  });
});

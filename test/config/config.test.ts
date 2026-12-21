import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/schema/index.js';

const minimalConfig = {
  version: 1,
  checks: {
    unit: { run: ['pnpm', 'test'] },
  },
};

describe('config schema (spec §9.1)', () => {
  it('accepts the documented configuration and preserves optional fields without defaults', () => {
    const config = {
      version: 1,
      profile: 'strict',
      checks: {
        typecheck: {
          run: ['pnpm', 'exec', 'tsc', '--noEmit'],
          cwd: '.',
          on: ['stop', 'commit'],
          mutates: false,
          tools: ['node', 'pnpm'],
          env: {
            affects: ['NODE_ENV'],
            requires: ['AWS_SECRET_ACCESS_KEY'],
            pass: ['CI'],
          },
          inputs: ['tsconfig.json'],
          when: { paths: ['**/*.ts'] },
          timeoutMs: 120000,
          volatile: false,
        },
        unit: {
          run: ['pnpm', 'test'],
          on: ['stop', 'commit'],
        },
      },
      requirements: {
        completion: [
          { check: 'typecheck', minCoverage: 'full' },
          { check: 'unit', minCoverage: 'related', allowPartialTree: true },
        ],
      },
      protected: {
        paths: ['.github/workflows/**'],
      },
    };

    expect(configSchema.parse(config)).toEqual(config);
  });

  it('accepts a minimal config and assigns no defaults', () => {
    expect(configSchema.parse(minimalConfig)).toEqual(minimalConfig);
    expect(configSchema.parse({ version: 1 })).toEqual({ version: 1 });
  });

  it('supports optional allowPartialTree on completion entries without assigning a default', () => {
    const config = {
      version: 1,
      requirements: {
        completion: [
          { check: 'typecheck', minCoverage: 'full' },
          { check: 'unit', minCoverage: 'module', allowPartialTree: false },
        ],
      },
    };
    const parsed = configSchema.parse(config);

    expect(parsed).toEqual(config);
    expect(parsed.requirements?.completion?.[0]).not.toHaveProperty(
      'allowPartialTree',
    );
  });

  it.each([
    ['missing version', { checks: { unit: { run: ['true'] } } }],
    ['wrong version', { version: 2 }],
    ['unknown top-level key', { version: 1, extra: true }],
    ['unknown profile', { version: 1, profile: 'relaxed' }],
    ['unknown checks value', { version: 1, checks: [] }],
    ['empty check id', { version: 1, checks: { '': { run: ['true'] } } }],
    ['missing check run', { version: 1, checks: { unit: {} } }],
    ['empty check run', { version: 1, checks: { unit: { run: [] } } }],
    ['empty argv entry', { version: 1, checks: { unit: { run: [''] } } }],
    ['non-string argv entry', { version: 1, checks: { unit: { run: [1] } } }],
    [
      'unknown check field',
      { version: 1, checks: { unit: { run: ['true'], shell: true } } },
    ],
    [
      'unknown tier',
      { version: 1, checks: { unit: { run: ['true'], on: ['push'] } } },
    ],
    [
      'unknown env field',
      {
        version: 1,
        checks: { unit: { run: ['true'], env: { inherit: ['HOME'] } } },
      },
    ],
    [
      'unknown when field',
      {
        version: 1,
        checks: { unit: { run: ['true'], when: { files: ['*.ts'] } } },
      },
    ],
    [
      'zero timeout',
      { version: 1, checks: { unit: { run: ['true'], timeoutMs: 0 } } },
    ],
    [
      'negative timeout',
      { version: 1, checks: { unit: { run: ['true'], timeoutMs: -1 } } },
    ],
    [
      'fractional timeout',
      { version: 1, checks: { unit: { run: ['true'], timeoutMs: 1.5 } } },
    ],
    [
      'wrong volatile type',
      { version: 1, checks: { unit: { run: ['true'], volatile: 'no' } } },
    ],
    [
      'unknown requirements field',
      {
        version: 1,
        requirements: { completion: [], other: [] },
      },
    ],
    [
      'completion missing check',
      { version: 1, requirements: { completion: [{ minCoverage: 'full' }] } },
    ],
    [
      'completion missing minCoverage',
      { version: 1, requirements: { completion: [{ check: 'unit' }] } },
    ],
    [
      'invalid minCoverage',
      {
        version: 1,
        requirements: { completion: [{ check: 'unit', minCoverage: 'some' }] },
      },
    ],
    [
      'non-boolean allowPartialTree',
      {
        version: 1,
        requirements: {
          completion: [
            { check: 'unit', minCoverage: 'full', allowPartialTree: 'yes' },
          ],
        },
      },
    ],
    [
      'unknown completion field',
      {
        version: 1,
        requirements: {
          completion: [{ check: 'unit', minCoverage: 'full', extra: true }],
        },
      },
    ],
    [
      'unknown protected field',
      { version: 1, protected: { paths: [], extra: true } },
    ],
    [
      'non-string protected path',
      { version: 1, protected: { paths: [1] } },
    ],
  ])('rejects invalid config: %s', (_label, config) => {
    const result = configSchema.safeParse(config);
    expect(result.success).toBe(false);
  });

  it.each([
    'API_KEY',
    'github_token',
    'clientSecret',
    'db_password',
    'credentialStore',
    'AUTH_HEADER',
    'my-ToKeN-value',
  ])('rejects secret-named env.affects variable %s', (name) => {
    const config = {
      version: 1,
      checks: {
        unit: {
          run: ['true'],
          env: { affects: ['NODE_ENV', name] },
        },
      },
    };

    try {
      configSchema.parse(config);
      throw new Error('expected configSchema to reject secret-named variable');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      const issues = (error as { issues?: unknown }).issues;
      expect(Array.isArray(issues)).toBe(true);
      const serialized = JSON.stringify(issues);
      expect(serialized).not.toContain(name);
    }
  });

  it('rejects unknown fields inside nested env and direct rough output checks', () => {
    const result = configSchema.safeParse({
      version: 1,
      checks: {
        unit: {
          run: ['true'],
          env: { affects: [], requires: [], pass: [], extra: [] },
        },
      },
    });
    expect(result.success).toBe(false);
  });
});

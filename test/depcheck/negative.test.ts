import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const fixtureRoot = fileURLToPath(new URL('../fixtures/depcheck-violation', import.meta.url));
const depcruiseBin = fileURLToPath(
  new URL('../../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url),
);
const configPath = `${projectRoot}/.dependency-cruiser.cjs`;

function runFixture(root: string) {
  return spawnSync(
    process.execPath,
    [depcruiseBin, 'src', '--config', configPath],
    { cwd: root, encoding: 'utf8' },
  );
}

describe('dependency-cruiser negative fixture', () => {
  it('fails on the named verify/guard boundary rule', () => {
    const result = runFixture(fixtureRoot);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain('verify-must-not-import-guard');
  });

  it('fails on the named schema allowlist rule', () => {
    const schemaFixtureRoot = fileURLToPath(
      new URL('../fixtures/depcheck-schema-import', import.meta.url),
    );
    const result = runFixture(schemaFixtureRoot);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'schema-may-import-only-schema-zod-and-crypto',
    );
  });

  it('fails on the named crypto restriction rule outside hash.ts', () => {
    const cryptoFixtureRoot = fileURLToPath(
      new URL('../fixtures/depcheck-crypto-boundary', import.meta.url),
    );
    const result = runFixture(cryptoFixtureRoot);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'crypto-may-import-only-from-hash',
    );
  });

  it('fails when store imports node:crypto', () => {
    const root = fileURLToPath(new URL('../fixtures/depcheck-store-crypto', import.meta.url));
    const result = runFixture(root);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('store-must-not-import-crypto');
  });

  it('fails when store imports pipeline', () => {
    const root = fileURLToPath(new URL('../fixtures/depcheck-store-pipeline', import.meta.url));
    const result = runFixture(root);
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'store-may-import-only-schema-store-and-node-builtins',
    );
  });
});

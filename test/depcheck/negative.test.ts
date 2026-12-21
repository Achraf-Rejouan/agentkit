import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const fixtureRoot = fileURLToPath(new URL('../fixtures/depcheck-violation', import.meta.url));
const depcruiseBin = fileURLToPath(
  new URL('../../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url),
);
const configPath = `${projectRoot}/.dependency-cruiser.cjs`;

describe('dependency-cruiser negative fixture', () => {
  it('fails on the named verify/guard boundary rule', () => {
    const result = spawnSync(
      process.execPath,
      [depcruiseBin, 'src', '--config', configPath],
      { cwd: fixtureRoot, encoding: 'utf8' },
    );

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain('verify-must-not-import-guard');
  });
});

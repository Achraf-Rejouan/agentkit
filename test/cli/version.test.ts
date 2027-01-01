import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeCliFixture, runCli } from '../helpers/cli-helpers.js';

const projectRoot = path.resolve(import.meta.dirname, '..', '..');

describe('agentkit --version', () => {
  it('reports the package version (0.1.0)', () => {
    const pkg = JSON.parse(
      readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
    ) as { version: string };
    expect(pkg.version).toBe('0.1.0');
    const fx = makeCliFixture('cli-version-');
    const result = runCli(fx, ['--version']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(pkg.version);
    expect(result.stderr).toBe('');
  });
});

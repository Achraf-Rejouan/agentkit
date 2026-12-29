import { describe, expect, it } from 'vitest';
import {
  makeCliFixture,
  runCli,
} from '../helpers/cli-helpers.js';

/**
 * M3-R-2 / E1 (ADR-0005 D10, spec §17 M3): `agentkit bench hook` is a
 * non-gating Linux-only benchmark measuring bootstrap fallback and full
 * pipeline cold starts; it prints p50/p95 numbers (recorded in
 * docs/benchmarks.md).
 */

describe('agentkit bench hook (M3-R-2 / E1)', () => {
  it('bench hook smoke prints p50/p95', () => {
    const fx = makeCliFixture('bench-hook-');
    const result = runCli(fx, ['bench', 'hook', '--runs', '2']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^bench hook \(n=2\):/m);
    expect(result.stdout).toMatch(
      /^ {2}bootstrap fallback: p50=\d+(?:\.\d+)?ms p95=\d+(?:\.\d+)?ms mean=\d+(?:\.\d+)?ms$/m,
    );
    expect(result.stdout).toMatch(
      /^ {2}full pipeline: p50=\d+(?:\.\d+)?ms p95=\d+(?:\.\d+)?ms mean=\d+(?:\.\d+)?ms$/m,
    );
  }, 60_000);

  it('bench hook rejects invalid --runs values', () => {
    const fx = makeCliFixture('bench-invalid-');
    const result = runCli(fx, ['bench', 'hook', '--runs', '0']);
    expect(result.status).toBe(125);
    expect(result.stderr).toContain('invalid --runs value');
  }, 60_000);
});

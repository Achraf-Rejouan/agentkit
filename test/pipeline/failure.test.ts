import { describe, expect, it } from 'vitest';
import {
  failureOutcome,
  type FailureKind,
  type FailureModule,
  type Profile,
} from '../../src/pipeline/failure.js';
import { runPipeline } from '../../src/pipeline/pipeline.js';
import type { Contribution, HookModule } from '../../src/pipeline/pipeline.js';
import type { Risk } from '../../src/schema/primitives.js';
import { toolEvent } from './helpers.js';

/**
 * M3-FFP-1 (spec §12.3): table-driven test over every module × failure kind
 * × risk × profile.
 * M3-FFP-2: Guard crash/timeout/garbage; invalid output never salvaged;
 * production M3 wiring has empty Guard slot and nothing labelled evaluated.
 */
describe('failureOutcome table: module × kind × risk × profile', () => {
  const modules: FailureModule[] = ['guard', 'verify', 'report', 'store', 'planner'];
  const kinds: FailureKind[] = ['crash', 'timeout', 'invalid'];
  const risks: Risk[] = ['low', 'normal', 'high'];
  const profiles: Profile[] = ['default', 'strict'];

  it('covers every combination deterministically', () => {
    let cases = 0;
    for (const module of modules) {
      for (const kind of kinds) {
        for (const risk of risks) {
          for (const profile of profiles) {
            const result = failureOutcome({ module, kind }, risk, profile);
            cases += 1;
            switch (module) {
              case 'guard': {
                const shouldDeny =
                  risk === 'high' || (risk === 'normal' && profile === 'strict');
                expect(result.flags).toEqual(['guard-degraded']);
                expect(result.decision).toMatchObject({
                  verdict: shouldDeny ? 'deny' : 'allow',
                  risk,
                  guard: 'degraded',
                  degradedCause: kind,
                  flags: ['guard-degraded'],
                });
                expect(result.decision?.findings[0]).toMatchObject({
                  rule: 'guard-unavailable',
                  severity: risk === 'high' ? 'high' : 'medium',
                });
                break;
              }
              case 'verify':
                expect(result).toEqual({ flags: ['unverified'] });
                break;
              case 'report':
                expect(result).toEqual({ flags: ['report-degraded'] });
                break;
              case 'store':
                expect(result).toEqual({ flags: ['audit-unavailable'] });
                break;
              case 'planner':
                expect(result).toEqual({ flags: [] });
                break;
            }
            expect(failureOutcome({ module, kind }, risk, profile)).toEqual(result);
          }
        }
      }
    }
    expect(cases).toBe(90);
  });
});

describe('stub guard crash/timeout/garbage: Read allowed degraded, shell denied; invalid output never evaluated/salvaged', () => {
  const stub = (run: HookModule['run']): HookModule => ({ id: 'guard', run });

  it('crash', async () => {
    const guard = stub(() => {
      throw new Error('boom');
    });
    const read = await runPipeline({
      event: toolEvent('read', 'read'),
      guard,
      policy: { hookTimeoutMs: 500 },
    });
    expect(read.decision.verdict).toBe('allow');
    expect(read.decision.guard).toBe('degraded');
    expect(read.decision.degradedCause).toBe('crash');
    expect(read.decision.flags).toContain('guard-degraded');

    const shell = await runPipeline({
      event: toolEvent('shell', 'shell', {
        command: { redacted: 'rm -rf /', digest: `sha256:${'2'.repeat(64)}` },
      }),
      guard,
      policy: { hookTimeoutMs: 500 },
    });
    expect(shell.decision.verdict).toBe('deny');
    expect(shell.decision.guard).toBe('degraded');
    expect(shell.report).toContain('degraded: denied (Guard unavailable)');
  });

  it('timeout', async () => {
    const guard = stub(() => new Promise<Contribution>(() => {}));
    const read = await runPipeline({
      event: toolEvent('read', 'read'),
      guard,
      policy: { hookTimeoutMs: 50 },
    });
    expect(read.decision.verdict).toBe('allow');
    expect(read.decision.degradedCause).toBe('timeout');
    expect(read.moduleFailures).toEqual([{ module: 'guard', kind: 'timeout' }]);

    const shell = await runPipeline({
      event: toolEvent('shell', 'shell', {
        command: { redacted: 'rm -rf /', digest: `sha256:${'2'.repeat(64)}` },
      }),
      guard,
      policy: { hookTimeoutMs: 50 },
    });
    expect(shell.decision.verdict).toBe('deny');
    expect(shell.decision.degradedCause).toBe('timeout');
  });

  it('garbage/invalid output is never salvaged', async () => {
    const garbage: unknown[] = [
      null,
      undefined,
      'deny',
      42,
      [],
      { verdict: 'maybe' },
      { verdict: 'deny', findings: 'not-array' },
      { verdict: 'allow', flags: ['bogus-flag'] },
      { surprise: true },
      { verdict: 'deny', findings: [{ id: 1 }] },
    ];
    for (const output of garbage) {
      const guard = { id: 'guard' as const, run: () => output as Contribution };
      const high = await runPipeline({
        event: toolEvent('shell', 'shell'),
        guard,
        policy: { hookTimeoutMs: 500 },
      });
      expect(high.decision.verdict, JSON.stringify(output)).toBe('deny');
      expect(high.decision.guard).toBe('degraded');
      expect(high.decision.degradedCause).toBe('invalid');
      expect(high.decision.findings.map((f) => f.rule)).toEqual(['guard-unavailable']);

      const low = await runPipeline({
        event: toolEvent('read', 'read'),
        guard,
        policy: { hookTimeoutMs: 500 },
      });
      expect(low.decision.verdict).toBe('allow');
      expect(low.decision.degradedCause).toBe('invalid');
      expect(low.decision.findings.map((f) => f.rule)).toEqual(['guard-unavailable']);
    }
  });

  it('production wiring has empty Guard slot and nothing labelled evaluated', async () => {
    const verify: HookModule = {
      id: 'verify',
      run: () => ({ verdict: 'allow' }),
    };
    const read = await runPipeline({
      event: toolEvent('read', 'read'),
      verify,
      policy: { hookTimeoutMs: 500 },
    });
    expect(read.decision.guard).toBe('degraded');
    expect(read.decision.flags).toContain('guard-degraded');
    expect(read.report).toContain('degraded: allowed (Guard unavailable)');
    expect(read.report).not.toContain('evaluated:');

    // High-risk with empty Guard slot denies degraded (spec §12.7).
    const high = await runPipeline({
      event: toolEvent('shell', 'shell'),
      verify,
      policy: { hookTimeoutMs: 500 },
    });
    expect(high.decision.verdict).toBe('deny');
    expect(high.decision.guard).toBe('degraded');
    expect(high.report).toContain('degraded: denied (Guard unavailable)');

    // Strict profile denies normal risk when Guard is absent.
    const strictNormal = await runPipeline({
      event: toolEvent('edit', 'edit', { paths: ['src/a.ts'] }),
      verify,
      policy: { hookTimeoutMs: 500, profile: 'strict' },
    });
    expect(strictNormal.decision.verdict).toBe('deny');
    expect(strictNormal.decision.guard).toBe('degraded');

    // A valid stub guard is labelled evaluated.
    const evaluated = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => ({ verdict: 'allow' }) },
      verify,
      policy: { hookTimeoutMs: 500 },
    });
    expect(evaluated.decision.guard).toBe('evaluated');
    expect(evaluated.report).toContain('evaluated: allowed');
    expect(evaluated.decision.flags).not.toContain('guard-degraded');
  });
});

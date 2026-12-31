import { describe, expect, it } from 'vitest';
import { mergeContributions, strongestVerdict } from '../../src/pipeline/merge.js';
import {
  pipelineDeadlineMs,
  runPipeline,
  type Contribution,
  type HookModule,
} from '../../src/pipeline/pipeline.js';
import type { Verdict } from '../../src/schema/primitives.js';
import { makeEvent, toolEvent } from './helpers.js';

/**
 * M3-FFP-8 (spec §12.3, §15.2): module throw/hang/garbage injection preserves
 * the failure-policy verdict table; report failure leaves verdict identical.
 * M3-FFP-9: merge precedence deny > ask > warn > allow; log-before-respond
 * ordering; deadline ~80% of hook timeout.
 */
describe('module throw/hang/garbage injection preserves verdict table', () => {
  const failures: Array<[string, HookModule['run']]> = [
    [
      'throw',
      () => {
        throw new Error('module exploded');
      },
    ],
    ['hang', () => new Promise<Contribution>(() => {})],
    ['garbage', () => 'not-a-contribution' as unknown as Contribution],
    ['null', () => null as unknown as Contribution],
    ['bad-verdict', () => ({ verdict: 'explode' }) as unknown as Contribution],
  ];

  it('guard failures follow the table (high deny, low/normal allow degraded)', async () => {
    for (const [name, run] of failures) {
      const high = await runPipeline({
        event: toolEvent('shell', 'shell'),
        guard: { id: 'guard', run },
        policy: { hookTimeoutMs: 60 },
      });
      expect(high.decision.verdict, `guard ${name} high`).toBe('deny');
      expect(high.decision.guard, `guard ${name} high`).toBe('degraded');
      expect(high.decision.flags).toContain('guard-degraded');
      expect(high.moduleFailures[0]?.module).toBe('guard');

      const normal = await runPipeline({
        event: toolEvent('edit', 'edit', { paths: ['src/a.ts'] }),
        guard: { id: 'guard', run },
        policy: { hookTimeoutMs: 60 },
      });
      expect(normal.decision.verdict, `guard ${name} normal`).toBe('allow');
      expect(normal.decision.guard).toBe('degraded');
    }
  });

  it('verify module failures contribute unverified without changing verdict', async () => {
    for (const [name, run] of failures) {
      const result = await runPipeline({
        event: toolEvent('read', 'read', { kind: 'tool.post' }),
        guard: { id: 'guard', run: () => ({ verdict: 'allow' }) },
        verify: { id: 'verify', run },
        policy: { hookTimeoutMs: 60 },
      });
      expect(result.decision.verdict, `verify ${name}`).toBe('allow');
      expect(result.decision.flags, `verify ${name}`).toContain('unverified');
      expect(result.decision.guard).toBe('evaluated');
      expect(result.decision.findings.some((f) => f.rule === 'verify-unavailable')).toBe(true);
    }
  });

  it('E8/T6: verify-module crash at commit.pre denies the commit', async () => {
    for (const [name, run] of failures) {
      const result = await runPipeline({
        event: makeEvent({ kind: 'commit.pre' }),
        guard: { id: 'guard', run: () => ({ verdict: 'allow' }) },
        verify: { id: 'verify', run },
        policy: { hookTimeoutMs: 60 },
      });
      expect(result.decision.verdict, `verify ${name} commit.pre`).toBe('deny');
      expect(result.decision.flags, `verify ${name} commit.pre`).toContain('unverified');
      expect(
        result.decision.findings.some((finding) => finding.rule === 'verify-unavailable'),
        `verify ${name} commit.pre`,
      ).toBe(true);
      expect(result.moduleFailures[0]?.module, `verify ${name} commit.pre`).toBe('verify');
    }
  });

  it('report failure leaves verdict identical with report-degraded fallback', async () => {
    for (const verdict of ['allow', 'deny'] as const) {
      const result = await runPipeline({
        event: toolEvent('read', 'read'),
        guard: { id: 'guard', run: () => ({ verdict }) },
        policy: { hookTimeoutMs: 500 },
        renderReport: () => {
          throw new Error('render blew up');
        },
      });
      expect(result.decision.verdict).toBe(verdict);
      expect(result.reportFailed).toBe(true);
      expect(result.decision.flags).toContain('report-degraded');
      expect(result.report).toContain(
        verdict === 'allow' ? 'evaluated: allowed' : 'evaluated: denied',
      );
      expect(result.report).not.toContain('render blew up');
    }
  });

  it('planner failure yields effective none plus gap and unchanged verdict', async () => {
    const result = await runPipeline({
      event: toolEvent('read', 'read'),
      intents: [{ id: 'edit', kind: 'edit-feedback' }],
      guard: { id: 'guard', run: () => ({ verdict: 'allow' }) },
      planner: () => {
        throw new Error('planner exploded');
      },
      policy: { hookTimeoutMs: 500 },
    });
    expect(result.plannerFailed).toBe(true);
    expect(result.plan.intents[0]).toMatchObject({
      intent: 'edit',
      effective: 'none',
      gaps: ['planner failure'],
    });
    expect(result.decision.verdict).toBe('allow');
  });

  it('store append failure keeps verdict and adds audit-unavailable', async () => {
    const result = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => ({ verdict: 'deny' }) },
      policy: { hookTimeoutMs: 500 },
      appendLog: () => {
        throw new Error('lock held');
      },
    });
    expect(result.decision.verdict).toBe('deny');
    expect(result.decision.flags).toContain('audit-unavailable');
    expect(result.report).toContain('audit-unavailable');
  });
});

describe('merge precedence deny>ask>warn>allow', () => {
  it('strongest verdict wins for all permutations', () => {
    const all: Verdict[] = ['allow', 'warn', 'ask', 'deny'];
    for (const a of all) {
      for (const b of all) {
        for (const c of all) {
          const expected = all[Math.max(all.indexOf(a), all.indexOf(b), all.indexOf(c))]!;
          expect(strongestVerdict([a, b, c])).toBe(expected);
          expect(
            mergeContributions([{ verdict: a }, { verdict: b }, { verdict: c }]).verdict,
          ).toBe(expected);
        }
      }
    }
    const merged = mergeContributions([
      { verdict: 'warn', flags: ['unverified'] },
      { verdict: 'ask', flags: ['guard-degraded'] },
      { verdict: 'allow' },
    ]);
    expect(merged.verdict).toBe('ask');
    expect(merged.flags).toEqual(['guard-degraded', 'unverified']);
  });

  it('ask degrades per profile/risk and records the degradation', async () => {
    const result = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => ({ verdict: 'ask' }) },
      policy: { hookTimeoutMs: 500 },
    });
    expect(result.decision.verdict).toBe('warn');
    expect(result.decision.degradations).toEqual([
      { from: 'ask', to: 'warn', reason: 'ask-unsupported' },
    ]);
    const supported = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => ({ verdict: 'ask' }) },
      policy: { hookTimeoutMs: 500, supportsAsk: true },
    });
    expect(supported.decision.verdict).toBe('ask');
    expect(supported.decision.degradations).toEqual([]);
  });
});

describe('append happens before respond (trace)', () => {
  it('awaits log append before invoking respond', async () => {
    const trace: string[] = [];
    let respondSawLog = false;
    const result = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => ({ verdict: 'allow' }) },
      policy: { hookTimeoutMs: 500 },
      trace,
      appendLog: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        trace.push('append-done');
      },
      respond: () => {
        respondSawLog = trace.includes('append-done');
        trace.push('respond');
        return { exitCode: 0, stdout: '{"verdict":"allow"}\n' };
      },
    });
    expect(respondSawLog).toBe(true);
    expect(trace.indexOf('log')).toBeLessThan(trace.indexOf('respond'));
    expect(trace.indexOf('append-done')).toBeLessThan(trace.indexOf('respond'));
    expect(trace.at(-1)).toBe('respond');
    expect(result.response).toEqual({ exitCode: 0, stdout: '{"verdict":"allow"}\n' });
  });
});

describe('deadline is 80% of hook timeout (stub hang)', () => {
  it('sets deadline ~80% and returns promptly when a module hangs', async () => {
    expect(pipelineDeadlineMs(100)).toBe(80);
    expect(pipelineDeadlineMs(1000)).toBe(800);
    expect(pipelineDeadlineMs(10_000)).toBe(8000);

    const started = Date.now();
    const result = await runPipeline({
      event: toolEvent('read', 'read'),
      guard: { id: 'guard', run: () => new Promise<Contribution>(() => {}) },
      policy: { hookTimeoutMs: 120 },
    });
    const elapsed = Date.now() - started;
    expect(result.deadlineMs).toBe(96);
    expect(result.moduleFailures).toEqual([{ module: 'guard', kind: 'timeout' }]);
    expect(elapsed).toBeGreaterThanOrEqual(70);
    expect(elapsed).toBeLessThan(1000);
    expect(result.decision.verdict).toBe('allow');
    expect(result.decision.degradedCause).toBe('timeout');
  });
});

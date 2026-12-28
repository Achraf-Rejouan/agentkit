import { describe, expect, it } from 'vitest';
import type { Decision } from '../../src/schema/events.js';
import {
  fixedFallbackReport,
  provenanceLabel,
  quoteUntrusted,
  renderReport,
  REPORT_MAX_CHARS,
} from '../../src/pipeline/report.js';

/**
 * M3-FFP-6 (spec §12.5, §9.5): labels: all four provenance labels render in
 * report and doctor; degraded decisions always logged or flagged; reports are
 * short, redacted, ANSI-stripped and quote untrusted excerpts.
 */
function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    verdict: 'allow',
    findings: [],
    risk: 'low',
    guard: 'evaluated',
    degradations: [],
    flags: [],
    ...overrides,
  };
}

describe('four provenance labels render (evaluated/degraded × allowed/denied)', () => {
  it('exact labels', () => {
    expect(provenanceLabel(decision({ verdict: 'allow', guard: 'evaluated' }))).toBe(
      'evaluated: allowed',
    );
    expect(provenanceLabel(decision({ verdict: 'deny', guard: 'evaluated' }))).toBe(
      'evaluated: denied',
    );
    expect(provenanceLabel(decision({ verdict: 'allow', guard: 'degraded' }))).toBe(
      'degraded: allowed (Guard unavailable)',
    );
    expect(provenanceLabel(decision({ verdict: 'deny', guard: 'degraded' }))).toBe(
      'degraded: denied (Guard unavailable)',
    );
    expect(provenanceLabel(decision({ verdict: 'warn', guard: 'evaluated' }))).toBe(
      'evaluated: warn',
    );
    expect(provenanceLabel(decision({ verdict: 'ask', guard: 'evaluated' }))).toBe(
      'evaluated: ask',
    );

    for (const guard of ['evaluated', 'degraded'] as const) {
      for (const verdict of ['allow', 'deny'] as const) {
        const report = renderReport(decision({ guard, verdict }));
        expect(report.split('\n')[0]).toContain(provenanceLabel({ guard, verdict }));
        expect(fixedFallbackReport(decision({ guard, verdict })).split('\n')[0]).toContain(
          provenanceLabel({ guard, verdict }),
        );
      }
    }
  });

  it('degraded decisions are flagged in the report', () => {
    const report = renderReport(
      decision({ verdict: 'allow', guard: 'degraded', flags: ['guard-degraded'] }),
    );
    expect(report).toContain('flags: guard-degraded');
    const fixed = fixedFallbackReport(
      decision({ verdict: 'deny', guard: 'degraded', flags: ['guard-degraded'] }),
    );
    expect(fixed).toContain('guard-degraded');
  });

  it('reports are short, ANSI-stripped, redacted, quoted and capped at 2000 chars', () => {
    const long = Array.from({ length: 80 }, (_, i) => `line ${i} \u001b[31mapi_key=supersecret\u001b[0m`).join(
      '\n',
    );
    const quoted = quoteUntrusted(long);
    expect(quoted).toHaveLength(40);
    expect(quoted[0]).toContain('| ');
    expect(quoted[0]).not.toContain('\u001b[');
    expect(quoted[0]).not.toContain('supersecret');
    expect(quoted.join('\n')).not.toContain('api_key=supersecret');

    const huge = renderReport(
      decision({
        findings: Array.from({ length: 100 }, (_, i) => ({
          id: `f${i}`,
          class: 'prevent' as const,
          severity: 'low' as const,
          message: 'x'.repeat(100),
        })),
      }),
      { excerpts: [long] },
    );
    expect(huge.length).toBeLessThanOrEqual(REPORT_MAX_CHARS);
    expect(huge).toContain('…(truncated)');
    expect(fixedFallbackReport(decision()).length).toBeLessThanOrEqual(REPORT_MAX_CHARS);
  });

  it('renders verify report and labels', () => {
    const text = renderReport(
      decision({ verdict: 'deny', risk: 'normal' }),
      {
        label: 'UNVERIFIED',
        verifyReport: {
          verdict: 'unsatisfied',
          trust: 'untrusted (first-seen)',
          items: [
            { checkId: 'lint', source: 'ran', status: 'failed', reason: 'policy:failed' },
            { checkId: 'typecheck', source: 'not-run' },
          ],
        },
      },
    );
    expect(text).toContain('UNVERIFIED');
    expect(text).toContain('verify: verdict=unsatisfied');
    expect(text).toContain('trust: untrusted (first-seen)');
    expect(text).toContain('check lint: source=ran status=failed reason=policy:failed');
    expect(text).toContain('check typecheck: source=not-run');
  });
});

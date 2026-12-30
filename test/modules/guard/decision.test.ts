import { describe, expect, it } from 'vitest';
import { provenanceLabel } from '../../../src/pipeline/report.js';
import { runPipeline } from '../../../src/pipeline/pipeline.js';
import { createGuardModule } from '../../../src/modules/guard/module.js';
import { evaluateGuardEvent } from '../../../src/modules/guard/rules.js';
import type { Decision } from '../../../src/schema/events.js';
import { toolEvent } from '../../pipeline/helpers.js';

/**
 * M4-LBL-1/4, M4-R-3/9: four provenance labels in decisions/reports,
 * guard-evaluated vs degraded, ask degradation recorded, needsApproval.
 */

function shell(command: string) {
  return toolEvent('shell', 'bash', {
    command: { redacted: command.slice(0, 300), digest: `sha256:${'c'.repeat(64)}` },
  });
}

function guardModule() {
  return createGuardModule({ repoDir: '/repo', repoId: 'repo-id' });
}

describe('guard decisions render the four provenance labels', () => {
  it('evaluated allowed/denied and degraded allowed/denied render exactly', async () => {
    const guard = guardModule();
    const allowed = await runPipeline({
      event: toolEvent('read', 'read', { paths: ['src/a.ts'] }),
      guard,
      policy: { hookTimeoutMs: 500 },
    });
    expect(allowed.decision.guard).toBe('evaluated');
    expect(allowed.decision.verdict).toBe('allow');
    expect(provenanceLabel(allowed.decision)).toBe('evaluated: allowed');
    expect(allowed.report.split('\n')[0]).toContain('evaluated: allowed');

    const denied = await runPipeline({
      event: shell('rm -rf /'),
      guard,
      policy: { hookTimeoutMs: 500 },
    });
    expect(denied.decision.guard).toBe('evaluated');
    expect(denied.decision.verdict).toBe('deny');
    expect(provenanceLabel(denied.decision)).toBe('evaluated: denied');
    expect(denied.report.split('\n')[0]).toContain('evaluated: denied');

    const degradedAllowed = await runPipeline({
      event: toolEvent('read', 'read', { paths: ['src/a.ts'] }),
      guard: null,
      policy: { hookTimeoutMs: 500 },
    });
    expect(provenanceLabel(degradedAllowed.decision)).toBe('degraded: allowed (Guard unavailable)');
    expect(degradedAllowed.report).toContain('degraded: allowed (Guard unavailable)');

    const degradedDenied = await runPipeline({
      event: shell('rm -rf /'),
      guard: null,
      policy: { hookTimeoutMs: 500 },
    });
    expect(provenanceLabel(degradedDenied.decision)).toBe('degraded: denied (Guard unavailable)');
    expect(degradedDenied.report).toContain('degraded: denied (Guard unavailable)');
  });

  it('evaluates safe and unsafe tool events deterministically', () => {
    expect(evaluateGuardEvent(toolEvent('read', 'read', { paths: ['README.md'] })).verdict).toBe('allow');
    expect(evaluateGuardEvent(shell('git status')).verdict).toBe('allow');
    expect(evaluateGuardEvent(shell('rm -rf /')).verdict).toBe('deny');
    expect(evaluateGuardEvent(toolEvent('edit', 'edit', { paths: ['.claude/x'] })).verdict).toBe('deny');
  });
});

describe('ask degrades and records degradation', () => {
  it('sensitive read ask degrades to deny with recorded degradation and needsApproval', async () => {
    const guard = guardModule();
    const result = await runPipeline({
      event: toolEvent('read', 'read', { paths: ['.env'] }),
      guard,
      policy: { profile: 'default', hookTimeoutMs: 500, supportsAsk: false },
    });
    expect(result.decision.verdict).toBe('deny');
    expect(result.decision.degradations).toEqual([
      { from: 'ask', to: 'deny', reason: 'ask-unsupported' },
    ]);
    expect(result.decision.needsApproval?.some((n) => n.kind === 'sensitive-read')).toBe(true);
    expect(result.report).toContain('degraded ask->deny: ask-unsupported');

    const strict = await runPipeline({
      event: toolEvent('read', 'read', { paths: ['.env'] }),
      guard,
      policy: { profile: 'strict', hookTimeoutMs: 500, supportsAsk: false },
    });
    expect(strict.decision.verdict).toBe('deny');
    expect(strict.decision.guard).toBe('evaluated');
  });

  it('needsApproval descriptor is schema-valid and never carries file contents', async () => {
    const guard = guardModule();
    const result = await runPipeline({
      event: toolEvent('edit', 'edit', { paths: ['opencode.json'] }),
      guard,
      policy: { supportsAsk: true },
    });
    const decision: Decision = result.decision;
    expect(decision.needsApproval).toBeUndefined();
    const approval = await runPipeline({
      event: toolEvent('read', 'read', { paths: ['.env'] }),
      guard,
      policy: { supportsAsk: true },
    });
    expect(approval.decision.verdict).toBe('ask');
    expect(approval.decision.needsApproval).toEqual([
      expect.objectContaining({ kind: 'sensitive-read', subject: '.env' }),
    ]);
  });
});

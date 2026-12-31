import { describe, expect, it } from 'vitest';
import type {
  AdapterCapabilities,
  EventSupport,
  Intent,
} from '../../src/schema/adapters.js';
import { opencodeCapabilities } from '../../src/adapters/opencode/capabilities.js';
import {
  capsHash,
  degradeAsk,
  failedPlan,
  plan,
  STRENGTH_ORDER,
  STRENGTH_RANK,
} from '../../src/pipeline/planner.js';
import { capsBase } from './helpers.js';

/**
 * M3-FFP-7 (spec §11.3, §12.2): golden plans per fixture capability set;
 * effective ≤ best available; unsupported ask recorded as degradation;
 * unknown agent → none + gap; version change invalidates plan.
 */

const INTS: Intent[] = [
  { id: 'pre', kind: 'pre-tool-gate' },
  { id: 'edit', kind: 'edit-feedback' },
  { id: 'done', kind: 'completion-gate' },
  { id: 'commit', kind: 'commit-gate' },
  { id: 'observe', kind: 'session-observe' },
];

function caps(events: EventSupport[], overrides: Partial<AdapterCapabilities> = {}): AdapterCapabilities {
  return {
    ...capsBase(),
    events,
    ...overrides,
  } as AdapterCapabilities;
}

describe('golden plans per capability fixture; effective never above best available', () => {
  it('golden plan for the recorded OpenCode v2.6.6 capability set', async () => {
    const opencode = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.6.6',
    });
    const planned = plan(INTS, opencode);
    expect(planned.agent).toBe('opencode');
    expect(planned.capsHash).toBe(capsHash(opencode));

    // M4: OpenCode has a pre-tool hook, but without a verified BlockStatus
    // for the installed version it is honestly planned as `configured`.
    const byId = Object.fromEntries(planned.intents.map((i) => [i.intent, i]));
    expect(byId.pre).toMatchObject({
      effective: 'configured',
      chosen: {
        kind: 'tool.pre',
        native: 'tool.execute.before',
        strength: 'configured',
        verified: false,
      },
      gaps: ['configured only (tool.pre)'],
    });
    expect(byId.edit).toMatchObject({
      effective: 'feedback',
      chosen: {
        kind: 'tool.post',
        native: 'tool.execute.after',
        strength: 'feedback',
        verified: false,
      },
      gaps: ['feedback only (tool.post)'],
    });
    expect(byId.done).toMatchObject({
      effective: 'feedback',
      chosen: {
        kind: 'turn.end',
        native: 'experimental.idle',
        strength: 'feedback',
        verified: false,
      },
      gaps: ['feedback only (turn.end)'],
    });
    expect(byId.done?.alternatives).toEqual([{ kind: 'ci', strength: 'post-hoc', verified: false }]);
    expect(byId.commit).toMatchObject({
      effective: 'post-hoc',
      chosen: { kind: 'ci', strength: 'post-hoc', verified: false },
      gaps: ['post-hoc only (ci); the agent may finish without enforcement'],
    });
    expect(byId.observe).toMatchObject({
      effective: 'advisory',
      chosen: {
        kind: 'session.start',
        native: 'session.created',
        strength: 'advisory',
        verified: false,
      },
      gaps: ['advisory only (session.start)'],
    });

    // Deterministic.
    expect(plan(INTS, opencode)).toEqual(planned);
    // Every intent's effective strength is ≤ the best candidate alternative.
    for (const intent of planned.intents) {
      const candidates = [
        ...(intent.chosen !== undefined ? [intent.chosen] : []),
        ...intent.alternatives,
      ];
      const best = Math.max(0, ...candidates.map((c) => STRENGTH_RANK[c.strength]));
      expect(STRENGTH_RANK[intent.effective]).toBeLessThanOrEqual(best);
    }
  });

  it('golden plan for a blocking fixture (all capabilities available)', () => {
    const full = caps([
      {
        kind: 'tool.pre',
        native: 'pre-tool',
        effects: ['block'],
        sync: true,
        failMode: 'closed',
        confidence: 'observed',
        verified: true,
      },
      {
        kind: 'tool.post',
        native: 'post-tool',
        effects: ['inject-context'],
        sync: true,
        failMode: 'open',
        confidence: 'observed',
      },
      {
        kind: 'turn.end',
        native: 'stop',
        effects: ['block'],
        sync: true,
        failMode: 'closed',
        confidence: 'observed',
      },
      {
        kind: 'commit.pre',
        native: 'pre-commit',
        effects: ['block'],
        sync: true,
        failMode: 'closed',
        confidence: 'documented',
      },
      {
        kind: 'session.start',
        native: 'start',
        effects: ['notify-only'],
        sync: false,
        failMode: 'open',
        confidence: 'assumed',
      },
    ]);
    const planned = plan(INTS, full);
    const byId = Object.fromEntries(planned.intents.map((i) => [i.intent, i]));
    expect(byId.pre).toMatchObject({ effective: 'blocking', gaps: [] });
    expect(byId.edit).toMatchObject({ effective: 'feedback', gaps: ['feedback only (tool.post)'] });
    expect(byId.done).toMatchObject({ effective: 'blocking', gaps: [] });
    expect(byId.commit).toMatchObject({ effective: 'blocking', gaps: [] });
    expect(byId.observe).toMatchObject({ effective: 'advisory', gaps: ['advisory only (session.start)'] });
    for (const intent of planned.intents) {
      expect(STRENGTH_ORDER).toContain(intent.effective);
      expect(intent.alternatives.every((alt) => STRENGTH_RANK[alt.strength] <= STRENGTH_RANK[intent.effective])).toBe(true);
    }
  });

  it('unsupported ask is recorded as degradation', () => {
    expect(degradeAsk('ask', { supportsAsk: false, risk: 'high', profile: 'default' })).toEqual({
      verdict: 'deny',
      degradation: { from: 'ask', to: 'deny', reason: 'ask-unsupported' },
    });
    expect(degradeAsk('ask', { supportsAsk: false, risk: 'normal', profile: 'default' })).toEqual({
      verdict: 'warn',
      degradation: { from: 'ask', to: 'warn', reason: 'ask-unsupported' },
    });
    expect(degradeAsk('ask', { supportsAsk: false, risk: 'low', profile: 'strict' })).toEqual({
      verdict: 'deny',
      degradation: { from: 'ask', to: 'deny', reason: 'ask-unsupported' },
    });
    expect(degradeAsk('ask', { supportsAsk: true, risk: 'high', profile: 'default' })).toEqual({
      verdict: 'ask',
    });
    expect(degradeAsk('allow', { supportsAsk: false, risk: 'high', profile: 'default' })).toEqual({
      verdict: 'allow',
    });
  });

  it('unknown agent yields none plus gap; version change invalidates plan via capsHash', async () => {
    const unknown = plan(INTS, caps([], { agent: 'unknown' }));
    expect(unknown.agent).toBe('unknown');
    for (const intent of unknown.intents) {
      expect(intent.effective).toBe('none');
      expect(intent.chosen).toBeUndefined();
      expect(intent.gaps.join(' ')).toContain('unknown agent');
    }
    const noEvents = plan(INTS, caps([], { agent: 'claude-code' }));
    expect(noEvents.intents.every((i) => i.effective === 'none')).toBe(true);

    const observed = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.6.6',
    });
    const assumed = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.7.1',
    });
    expect(capsHash(observed)).not.toBe(capsHash(assumed));
    expect(plan(INTS, observed).capsHash).not.toBe(plan(INTS, assumed).capsHash);

    // A capability effect change also invalidates the hash/plan.
    const changed = {
      ...observed,
      events: observed.events.map((e) =>
        e.kind === 'tool.post' ? { ...e, effects: ['feedback-retry' as const] } : e,
      ),
    };
    expect(capsHash(changed)).not.toBe(capsHash(observed));
    expect(plan(INTS, changed).capsHash).not.toBe(plan(INTS, observed).capsHash);

    // Planner failure helper: effective none + gap.
    const failed = failedPlan([{ id: 'edit', kind: 'edit-feedback' }], 'opencode');
    expect(failed.intents[0]).toMatchObject({ effective: 'none', gaps: ['planner failure'] });
  });
  it('planner exposes per-version confidence (2.6.6/2.7.0 observed hooks; unrecorded assumed)', async () => {
    const env = {
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux' as const,
    };
    for (const version of ['2.6.6', '2.7.0']) {
      const caps = await opencodeCapabilities({ ...env, agentVersion: version });
      const planned = plan(INTS, caps);
      const byId = Object.fromEntries(planned.intents.map((i) => [i.intent, i]));
      expect(byId.pre?.chosen?.confidence, version).toBe('observed');
      expect(byId.edit?.chosen?.confidence, version).toBe('observed');
      expect(byId.done?.chosen?.confidence, version).toBe('observed');
      expect(byId.observe?.chosen?.confidence, version).toBe('assumed');
    }
    const unrecorded = await opencodeCapabilities({ ...env, agentVersion: '2.7.1' });
    const plannedUnrecorded = plan(INTS, unrecorded);
    for (const id of ['pre', 'edit', 'done', 'observe']) {
      const chosen = plannedUnrecorded.intents.find((i) => i.intent === id)?.chosen;
      expect(chosen?.confidence, id).toBe('assumed');
    }
  });

  it('opencode pre-tool configured until BlockStatus verified; verified block status yields blocking', async () => {
    const unverified = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.6.6',
      blockStatus: {
        exitCode: 2,
        truth: 'configured-only',
        verifiedAgentVersion: '2.6.6',
      },
    });
    expect(unverified.events.find((e) => e.kind === 'tool.pre')?.verified).not.toBe(true);
    expect(plan(INTS, unverified).intents.find((i) => i.intent === 'pre')).toMatchObject({
      effective: 'configured',
      gaps: ['configured only (tool.pre)'],
    });

    const verified = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.6.6',
      blockStatus: {
        exitCode: 2,
        truth: 'verified',
        verifiedAgentVersion: '2.6.6',
        verifiedAt: '2026-12-29T00:00:00.000Z',
      },
    });
    expect(verified.events.find((e) => e.kind === 'tool.pre')?.verified).toBe(true);
    expect(capsHash(verified)).not.toBe(capsHash(unverified));
    expect(plan(INTS, verified).intents.find((i) => i.intent === 'pre')).toMatchObject({
      effective: 'blocking',
      chosen: {
        kind: 'tool.pre',
        native: 'tool.execute.before',
        strength: 'blocking',
        verified: true,
      },
      gaps: [],
    });

    // A verified status for a different agent version does not count.
    const stale = await opencodeCapabilities({
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: '2.7.0',
      blockStatus: {
        exitCode: 2,
        truth: 'verified',
        verifiedAgentVersion: '2.6.6',
      },
    });
    expect(stale.events.find((e) => e.kind === 'tool.pre')?.verified).not.toBe(true);
    expect(plan(INTS, stale).intents.find((i) => i.intent === 'pre')?.effective).toBe('configured');
  });
});

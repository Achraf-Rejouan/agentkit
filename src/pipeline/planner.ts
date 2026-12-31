import { hash, type Hash } from '../schema/hash.js';
import type {
  AdapterCapabilities,
  EnforcementPlan,
  EnforcementPoint,
  EventSupport,
  Intent,
  PlannedIntent,
  Strength,
} from '../schema/adapters.js';
import type { Risk, Verdict } from '../schema/primitives.js';

/**
 * Pure, deterministic enforcement planner (spec §11.3, §12.2, §12.4).
 * Maps portable intents onto the adapter's declared enforcement points.
 * A planner failure yields `none` plus a gap; unknown agents yield `none`.
 */

export const STRENGTH_ORDER: readonly Strength[] = [
  'blocking',
  'configured',
  'feedback',
  'advisory',
  'post-hoc',
  'none',
];

export const STRENGTH_RANK: Record<Strength, number> = {
  blocking: 5,
  configured: 4,
  feedback: 3,
  advisory: 2,
  'post-hoc': 1,
  none: 0,
};

export function strengthForEffects(effects: readonly string[]): Strength {
  if (effects.includes('block') || effects.includes('rewrite')) return 'blocking';
  if (effects.includes('feedback-retry') || effects.includes('inject-context')) return 'feedback';
  if (effects.includes('ask') || effects.includes('notify-only')) return 'advisory';
  return 'none';
}

/** Stable digest over capabilities; changes whenever an agent version changes. */
export function capsHash(caps: AdapterCapabilities): Hash {
  const sortedEvents = [...(caps.events ?? [])]
    .map((event) => ({
      kind: event.kind,
      native: event.native,
      effects: [...event.effects].sort(),
      sync: event.sync,
      failMode: event.failMode,
      confidence: event.confidence,
      verified: event.verified === true,
    }))
    .sort((a, b) =>
      a.kind === b.kind
        ? a.native.localeCompare(b.native)
        : a.kind.localeCompare(b.kind),
    );
  return hash({
    v: 1,
    agent: caps.agent,
    versionRange: caps.versionRange,
    trust: caps.trust,
    configScopes: [...caps.configScopes].sort(),
    hookTimeoutBehavior: caps.hookTimeoutBehavior,
    runsViaShell: caps.runsViaShell,
    events: sortedEvents,
  });
}

function pointForEvent(
  event: EventSupport,
  strengthOverride?: Strength,
): EnforcementPoint {
  const base = strengthOverride ?? strengthForEffects(event.effects);
  // M4 D5: a blocking-capable pre-tool hook is only `blocking` when a live
  // canary verified the block signal for the installed agent version;
  // otherwise it is honestly `configured`.
  if (event.kind === 'tool.pre' && base === 'blocking' && event.verified !== true) {
    return {
      kind: event.kind,
      native: event.native,
      strength: 'configured',
      verified: false,
      confidence: event.confidence,
    };
  }
  return {
    kind: event.kind,
    native: event.native,
    strength: base,
    verified: base === 'blocking' && event.verified === true,
    confidence: event.confidence,
  };
}

function candidatePoints(kind: Intent['kind'], caps: AdapterCapabilities): EnforcementPoint[] {
  const events = caps.events ?? [];
  const points: EnforcementPoint[] = [];
  const byKind = (eventKind: EventSupport['kind']): EventSupport[] =>
    events.filter((event) => event.kind === eventKind);

  switch (kind) {
    case 'pre-tool-gate':
      for (const event of byKind('tool.pre')) points.push(pointForEvent(event));
      break;
    case 'edit-feedback':
      for (const event of [...byKind('tool.post'), ...byKind('file.edited')]) {
        points.push(pointForEvent(event));
      }
      break;
    case 'completion-gate':
      for (const event of byKind('turn.end')) points.push(pointForEvent(event));
      // Pre-commit is the post-hoc backstop when the agent cannot block at
      // turn end (spec §11.3 example).
      points.push({ kind: 'ci', strength: 'post-hoc', verified: false });
      break;
    case 'commit-gate':
      for (const event of byKind('commit.pre')) {
        points.push(pointForEvent(event, strengthForEffects(event.effects)));
      }
      points.push({ kind: 'ci', strength: 'post-hoc', verified: false });
      break;
    case 'session-observe':
      for (const event of [
        ...byKind('session.start'),
        ...byKind('session.end'),
        ...byKind('prompt.submit'),
      ]) {
        points.push(pointForEvent(event));
      }
      break;
    default:
      break;
  }
  return points;
}

function comparePoints(a: EnforcementPoint, b: EnforcementPoint): number {
  const rank = STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength];
  if (rank !== 0) return rank;
  const kind = String(a.kind).localeCompare(String(b.kind));
  if (kind !== 0) return kind;
  return (a.native ?? '').localeCompare(b.native ?? '');
}

function planOne(intent: Intent, caps: AdapterCapabilities): PlannedIntent {
  try {
    const points = candidatePoints(intent.kind, caps).sort(comparePoints);
    if (points.length === 0) {
      return {
        intent: intent.id,
        alternatives: [],
        effective: 'none',
        gaps: [`no ${intent.kind} enforcement point for agent ${caps.agent}`],
      };
    }
    const chosen = points[0]!;
    const alternatives = points.slice(1);
    const gaps: string[] = [];
    if (chosen.strength === 'post-hoc') {
      gaps.push(
        `post-hoc only (${String(chosen.kind)}); the agent may finish without enforcement`,
      );
    } else if (chosen.strength !== 'blocking') {
      gaps.push(`${chosen.strength} only (${String(chosen.kind)})`);
    }
    return {
      intent: intent.id,
      chosen,
      alternatives,
      effective: chosen.strength,
      gaps,
    };
  } catch {
    return {
      intent: intent.id,
      alternatives: [],
      effective: 'none',
      gaps: ['planner failure'],
    };
  }
}

/** Pure deterministic plan (spec §11.3). Never throws. */
export function plan(intents: readonly Intent[], caps: AdapterCapabilities): EnforcementPlan {
  try {
    const agent = typeof caps?.agent === 'string' ? caps.agent : 'unknown';
    const unknown =
      agent === '' ||
      agent === 'unknown' ||
      !Array.isArray(caps?.events) ||
      caps.events.length === 0;
    const planned: PlannedIntent[] = intents.map((intent) =>
      unknown
        ? {
            intent: intent.id,
            alternatives: [],
            effective: 'none',
            gaps: [`unknown agent ${agent}: no enforcement plan`],
          }
        : planOne(intent, caps),
    );
    return {
      agent,
      capsHash: safeCapsHash(caps),
      intents: planned,
    };
  } catch {
    return {
      agent: 'unknown',
      capsHash: hash({ v: 1, agent: 'unknown', failure: true }),
      intents: intents.map((intent) => ({
        intent: intent.id,
        alternatives: [],
        effective: 'none',
        gaps: ['planner failure'],
      })),
    };
  }
}

function safeCapsHash(caps: AdapterCapabilities): Hash {
  try {
    return capsHash(caps);
  } catch {
    return hash({ v: 1, agent: 'unknown', failure: true });
  }
}

/** Plan to use when the planner itself failed (effective none + gap). */
export function failedPlan(intents: readonly Intent[], agent: string): EnforcementPlan {
  return {
    agent,
    capsHash: hash({ v: 1, agent, failure: true }),
    intents: intents.map((intent) => ({
      intent: intent.id,
      alternatives: [],
      effective: 'none',
      gaps: ['planner failure'],
    })),
  };
}

export interface AskDegradation {
  verdict: Verdict;
  degradation?: { from: Verdict; to: Verdict; reason: string };
}

/**
 * Ask degradation (spec §12.4, §11.3): hooks are non-interactive, so an
 * unsupported `ask` degrades per profile — default `deny` for high risk,
 * `warn` otherwise; strict denies. The degradation is recorded.
 */
export function degradeAsk(
  verdict: Verdict,
  options: { supportsAsk: boolean; risk: Risk; profile: 'default' | 'strict' },
): AskDegradation {
  if (verdict !== 'ask' || options.supportsAsk) {
    return { verdict };
  }
  const to: Verdict =
    options.profile === 'strict' || options.risk === 'high' ? 'deny' : 'warn';
  return {
    verdict: to,
    degradation: { from: 'ask', to, reason: 'ask-unsupported' },
  };
}

import type {
  AdapterFallback,
  ClassResolution,
  EventClass,
  FallbackDecision,
  ToolPeek,
} from '../schema/adapters.js';
import { opencodeFallback } from '../adapters/opencode/fallback.js';
import { gitFallback } from '../adapters/git/fallback.js';

/** Static fallback table bundled into the dependency-free bootstrap (§11.4). */
export const BUILTIN_FALLBACK_TABLE: Record<string, AdapterFallback> = {
  opencode: opencodeFallback,
  git: gitFallback,
};

const CLASS_RANK: Record<EventClass, number> = {
  observe: 0,
  completion: 1,
  gate: 2,
};

function unresolved(reason: 'unknown-agent' | 'unresolved-event'): ClassResolution {
  return {
    class: 'gate',
    confidence: 'unresolved',
    tool: false,
    source: 'unresolved',
    reason,
  };
}

/**
 * Strict classification of `--agent X --event Y [--class Z]` (§11.4).
 * A missing, duplicated or unknown flag, an invalid value or positional
 * argument makes the resolution `unresolved` (reason kept additively for
 * `fallbackDecision`). For unresolved results the class is `gate`, all
 * arguments including `--class` are ignored, no low-risk exception applies.
 */
export function resolveClass(
  argv: readonly string[],
  table: Record<string, AdapterFallback> = BUILTIN_FALLBACK_TABLE,
): ClassResolution {
  const flags = new Map<string, string>();
  let syntaxError = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token !== '--agent' && token !== '--event' && token !== '--class') {
      syntaxError = true;
      break;
    }
    if (flags.has(token)) {
      syntaxError = true;
      break;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      syntaxError = true;
      break;
    }
    flags.set(token, value);
    index += 1;
  }

  const agent = flags.get('--agent');
  const event = flags.get('--event');
  const fallback = agent !== undefined && Object.hasOwn(table, agent) ? table[agent] : undefined;

  if (syntaxError || agent === undefined || event === undefined) {
    return unresolved(fallback === undefined ? 'unknown-agent' : 'unresolved-event');
  }
  if (fallback === undefined) {
    // Agent not in the built-in table: universal stderr + exit 2.
    return unresolved('unknown-agent');
  }
  const requestedClass = flags.get('--class');
  if (
    requestedClass !== undefined &&
    requestedClass !== 'gate' &&
    requestedClass !== 'completion' &&
    requestedClass !== 'observe'
  ) {
    return unresolved('unresolved-event');
  }
  if (!Object.hasOwn(fallback.events, event)) {
    return unresolved('unresolved-event');
  }
  const entry = fallback.events[event]!;
  let eventClass: EventClass = entry.class;
  let source: ClassResolution['source'] = 'table';
  if (requestedClass !== undefined && CLASS_RANK[requestedClass] > CLASS_RANK[eventClass]) {
    eventClass = requestedClass;
    source = 'table+strict-arg';
  }
  return {
    class: eventClass,
    confidence: 'recognized',
    tool: entry.tool,
    source,
    lowRiskTools: [...fallback.lowRiskTools],
  };
}

/** Read the tool name from a parsed payload via the adapter's `toolNamePath`. */
export function peekToolName(payload: unknown, toolNamePath?: readonly string[]): ToolPeek {
  if (toolNamePath === undefined || toolNamePath.length === 0) {
    return { ok: false };
  }
  let current: unknown = payload;
  for (const segment of toolNamePath) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      return { ok: false };
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment)) {
      return { ok: false };
    }
    current = record[segment];
  }
  return typeof current === 'string' ? { ok: true, tool: current } : { ok: false };
}

/**
 * Deterministic static fallback decision (§11.4, §12.3) from a resolution
 * and optional tool peek. Pure; no I/O.
 */
export function fallbackDecision(res: ClassResolution, peek?: ToolPeek): FallbackDecision {
  if (res.confidence === 'unresolved') {
    return {
      verdict: 'deny',
      guard: 'degraded',
      degradedCause: 'unresolved-event',
      confidence: 'unresolved',
      class: 'gate',
      reason: res.reason === 'unknown-agent' ? 'unknown-agent' : 'unresolved-event',
    };
  }
  const base = {
    guard: 'degraded' as const,
    degradedCause: 'hook-entry-failure' as const,
    confidence: 'recognized' as const,
    class: res.class,
  };
  if (res.class === 'gate') {
    if (!res.tool) {
      return { ...base, verdict: 'deny', reason: 'non-tool-gate-event' };
    }
    if (peek === undefined || !peek.ok) {
      return { ...base, verdict: 'deny', reason: 'peek-failed' };
    }
    if ((res.lowRiskTools ?? []).includes(peek.tool)) {
      return { ...base, verdict: 'allow', reason: 'recognized-low-risk-tool' };
    }
    return { ...base, verdict: 'deny', reason: 'unknown-tool' };
  }
  if (res.class === 'completion') {
    return { ...base, verdict: 'allow', reason: 'completion-unverified' };
  }
  return { ...base, verdict: 'allow', reason: 'observe' };
}

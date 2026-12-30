import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizedEventSchema, type NormalizedEvent } from '../../schema/events.js';
import type { Verdict } from '../../schema/primitives.js';
import type { StoreLayout } from '../../store/paths.js';
import { evaluateGuardEvent, type GuardContext } from './rules.js';

/**
 * `agentkit policy test` evaluation (spec §10, §14, M4 D7): replays recorded
 * or file-provided normalized events against the current built-in Guard rules.
 * Pure validation uses the frozen schema; never executes commands or stores
 * contents. Invalid lines are counted, not guessed.
 */

export interface PolicyParseResult {
  events: NormalizedEvent[];
  invalid: number;
}

export interface PolicyRow {
  id: string;
  kind: string;
  tool: string;
  verdict: Verdict;
  rules: string[];
}

function asEvent(value: unknown): unknown {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (obj.type === 'event' && typeof obj.data === 'object' && obj.data !== null) {
      return obj.data;
    }
  }
  return value;
}

/** Parse JSONL of normalized events or `{type:'event', data}` log records. */
export function parsePolicyEventLines(text: string): PolicyParseResult {
  const events: NormalizedEvent[] = [];
  let invalid = 0;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      invalid += 1;
      continue;
    }
    const candidate = asEvent(parsed);
    const validated = normalizedEventSchema.safeParse(candidate);
    if (!validated.success) {
      invalid += 1;
      continue;
    }
    events.push(validated.data);
  }
  return { events, invalid };
}

/** Read `event` records from every session stream in the store. */
export function readRecordedPolicyEvents(layout: StoreLayout, repoId: string): PolicyParseResult {
  const dir = layout.streamsDir(repoId);
  if (!existsSync(dir)) return { events: [], invalid: 0 };
  const events: NormalizedEvent[] = [];
  let invalid = 0;
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort();
  } catch {
    return { events: [], invalid: 0 };
  }
  for (const name of names) {
    if (name === '_ledger.jsonl' || name === '_trust.jsonl') continue;
    let text: string;
    try {
      text = readFileSync(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line) as unknown;
      } catch {
        invalid += 1;
        continue;
      }
      const record = parsed as Record<string, unknown>;
      if (record.type !== 'event') continue;
      const validated = normalizedEventSchema.safeParse(record.data);
      if (!validated.success) {
        invalid += 1;
        continue;
      }
      events.push(validated.data);
    }
  }
  return { events, invalid };
}

export function evaluateRecordedEvents(
  events: readonly NormalizedEvent[],
  ctx: GuardContext = {},
): PolicyRow[] {
  const rows: PolicyRow[] = [];
  for (const event of events) {
    const evaluation = evaluateGuardEvent(event, ctx);
    const tool =
      event.tool === undefined ? 'none' : `${event.tool.class}:${event.tool.name}`;
    const rules = [...new Set(evaluation.findings.map((finding) => finding.rule ?? finding.id))].sort();
    rows.push({
      id: event.id,
      kind: event.kind,
      tool,
      verdict: evaluation.verdict,
      rules,
    });
  }
  return rows;
}

export function formatPolicyRows(
  rows: readonly PolicyRow[],
  invalid: number,
): string[] {
  const counts: Record<Verdict, number> = { allow: 0, warn: 0, ask: 0, deny: 0 };
  const lines: string[] = [];
  for (const row of rows) {
    counts[row.verdict] += 1;
    lines.push(
      `event id=${row.id} kind=${row.kind} tool=${row.tool} verdict=${row.verdict} rules=${row.rules.length === 0 ? 'none' : row.rules.join(',')}`,
    );
  }
  lines.push(
    `policy test: events=${rows.length} allow=${counts.allow} warn=${counts.warn} ask=${counts.ask} deny=${counts.deny} invalid=${invalid}`,
  );
  return lines;
}

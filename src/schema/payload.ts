import { canonicalize } from './canonicalize.js';
import { hash } from './hash.js';
import type { PayloadRef } from './events.js';
import type { JsonValue } from './primitives.js';

/**
 * Privacy-preserving payload projection (spec §5.2, §13.5): only the hash,
 * byte length and a shape digest of the raw payload are stored, never the raw
 * payload itself. Pure and total (never throws on hostile input).
 */

const MAX_DEPTH = 64;

export function jsonSafe(value: unknown, depth = 0, seen = new WeakSet<object>()): JsonValue {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value as JsonValue;
  if (kind === 'number') {
    return Number.isFinite(value as number) && !Object.is(value, -0)
      ? (value as number)
      : null;
  }
  if (kind === 'bigint') return String(value);
  if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return null;
  if (depth >= MAX_DEPTH) return '<max-depth>';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) {
    if (seen.has(value)) return '<circular>';
    seen.add(value);
    const out = value.map((entry) => jsonSafe(entry, depth + 1, seen));
    seen.delete(value);
    return out;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '<circular>';
    seen.add(value);
    const out: { [key: string]: JsonValue } = {};
    let keys: string[];
    try {
      keys = Object.keys(value as object).sort();
    } catch {
      keys = [];
    }
    for (const key of keys) {
      let entry: unknown;
      try {
        entry = (value as Record<string, unknown>)[key];
      } catch {
        entry = '<unreadable>';
      }
      out[key] = jsonSafe(entry, depth + 1, seen);
    }
    seen.delete(value);
    return out;
  }
  return null;
}

function shapeOf(value: JsonValue, depth = 0): JsonValue {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return 'array';
    const shapes = new Set<string>();
    for (const entry of value.slice(0, 50)) {
      shapes.add(JSON.stringify(shapeOf(entry, depth + 1)));
    }
    return { type: 'array', items: [...shapes].sort() };
  }
  if (depth >= MAX_DEPTH) return 'object';
  const fields: { [key: string]: JsonValue } = {};
  for (const key of Object.keys(value).sort()) {
    fields[key] = shapeOf(value[key]!, depth + 1);
  }
  return { type: 'object', fields };
}

export function computePayloadRef(raw: unknown): PayloadRef {
  const safe = jsonSafe(raw);
  const canonical = canonicalize(safe);
  const bytes = new TextEncoder().encode(canonical).length;
  return {
    sha256: hash(safe),
    bytes,
    shape: hash(shapeOf(safe)),
  };
}

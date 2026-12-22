import { z } from 'zod';
import { canonicalize } from '../schema/canonicalize.js';
import { hash, type Hash } from '../schema/hash.js';
import { hashSchema, jsonValueSchema, safeIntegerSchema } from '../schema/primitives.js';
import { logRecordSchema, type LogRecord } from '../schema/records.js';

export type ParsedLineFailure = 'bad-schema' | 'bad-hash';
export type ParsedLogLine =
  | { ok: true; record: LogRecord }
  | { ok: false; reason: ParsedLineFailure };

export type RecordType = LogRecord['type'];

const nonNegInt = z.number().refine((v) => Number.isSafeInteger(v) && v >= 0);
const hashOrGenesis = z.union([hashSchema, z.literal('genesis')]);

const recordDataSchemas: Record<string, z.ZodType> = {
  'stream.open': jsonValueSchema,
  'stream.continued': z.strictObject({
    previous: z.strictObject({
      file: z.string(),
      lastTrustedSeq: safeIntegerSchema,
      lastTrustedHead: hashOrGenesis,
      reason: z.string(),
    }),
  }),
  'log.recovered': z.strictObject({
    discardedBytes: nonNegInt,
    lastValidSeq: safeIntegerSchema,
    cause: z.enum(['torn-tail', 'nul-tail']),
  }),
  'lock.stolen': z.strictObject({
    reason: z.enum(['owner-dead', 'pid-reused', 'forced']),
    ownerAgeMs: nonNegInt.optional(),
  }),
  event: jsonValueSchema,
  decision: jsonValueSchema,
  'check.result': jsonValueSchema,
  'gate.result': jsonValueSchema,
  'stream.end': jsonValueSchema,
  checkpoint: z.strictObject({
    stream: z.string(),
    seq: nonNegInt,
    head: hashSchema,
  }),
  'stream.quarantined': z.strictObject({
    stream: z.string(),
    file: z.string(),
    lastTrustedSeq: safeIntegerSchema,
    lastTrustedHead: hashOrGenesis,
    reason: z.string(),
    forkSeq: nonNegInt.optional(),
    branchHeads: z.tuple([hashSchema, hashSchema]).optional(),
    replacement: z.string(),
  }),
  'stream.pruned': jsonValueSchema,
  'trust.record': jsonValueSchema,
};

export const KNOWN_RECORD_TYPES = Object.keys(recordDataSchemas);

export function validateRecordTypeData(type: string, data: unknown): boolean {
  const schema = recordDataSchemas[type];
  if (schema === undefined) {
    return false;
  }
  return schema.safeParse(data).success;
}

export interface RecordInput {
  stream: string;
  seq: number;
  ts: string;
  prev: Hash | 'genesis';
  type: RecordType;
  data: unknown;
}

export type NewRecordInput = Omit<RecordInput, 'seq' | 'prev'>;

export function recordHash(record: Omit<LogRecord, 'hash'>): Hash {
  return hash(record);
}

export function buildLogRecord(input: RecordInput): LogRecord {
  if (!validateRecordTypeData(input.type, input.data)) {
    throw new Error(`Invalid data for record type "${input.type}"`);
  }
  const withoutHash = {
    v: 1 as const,
    stream: input.stream,
    seq: input.seq,
    ts: input.ts,
    prev: input.prev,
    type: input.type,
    data: input.data,
  };
  const full = { ...withoutHash, hash: hash(withoutHash) };
  return logRecordSchema.parse(full);
}

export function serializeLogLine(record: LogRecord): Buffer {
  return Buffer.from(`${canonicalize(record)}\n`, 'utf8');
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function parseLogLine(input: Uint8Array): ParsedLogLine {
  let bytes = input;
  if (bytes.length > 0 && bytes[bytes.length - 1] === 0x0a) {
    bytes = bytes.subarray(0, bytes.length - 1);
  }
  let parsed: unknown;
  try {
    const text = utf8.decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'bad-schema' };
  }
  const schemaResult = logRecordSchema.safeParse(parsed);
  if (!schemaResult.success) {
    return { ok: false, reason: 'bad-schema' };
  }
  const record = schemaResult.data;
  if (!validateRecordTypeData(record.type, record.data)) {
    return { ok: false, reason: 'bad-schema' };
  }
  const { hash: storedHash, ...withoutHash } = record;
  if (hash(withoutHash) !== storedHash) {
    return { ok: false, reason: 'bad-hash' };
  }
  return { ok: true, record };
}

export function lineLength(record: LogRecord): number {
  return Buffer.byteLength(canonicalize(record), 'utf8') + 1;
}

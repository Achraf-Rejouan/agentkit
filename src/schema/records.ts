import { z } from 'zod';
import {
  hashSchema,
  jsonValueSchema,
  nonNegativeIntegerSchema,
  safeIntegerSchema,
  timestampSchema,
} from './primitives.js';

export const logRecordSchema = z.strictObject({
  v: z.literal(1),
  stream: z.string(),
  seq: nonNegativeIntegerSchema,
  ts: timestampSchema,
  prev: z.union([hashSchema, z.literal('genesis')]),
  type: z.string(),
  data: jsonValueSchema,
  hash: hashSchema,
});

export type LogRecord = z.infer<typeof logRecordSchema>;

const hashOrGenesisSchema = z.union([hashSchema, z.literal('genesis')]);

const recordDataSchemas: Record<string, z.ZodType> = {
  'stream.open': jsonValueSchema,
  'stream.continued': z.strictObject({
    previous: z.strictObject({
      file: z.string(),
      lastTrustedSeq: safeIntegerSchema,
      lastTrustedHead: hashOrGenesisSchema,
      reason: z.string(),
    }),
  }),
  'log.recovered': z.strictObject({
    discardedBytes: nonNegativeIntegerSchema,
    lastValidSeq: safeIntegerSchema,
    cause: z.enum(['torn-tail', 'nul-tail']),
  }),
  'lock.stolen': z.strictObject({
    reason: z.enum(['owner-dead', 'pid-reused', 'forced']),
    ownerAgeMs: nonNegativeIntegerSchema.optional(),
  }),
  event: jsonValueSchema,
  decision: jsonValueSchema,
  'check.result': jsonValueSchema,
  'gate.result': jsonValueSchema,
  'stream.end': jsonValueSchema,
  checkpoint: z.strictObject({
    stream: z.string(),
    seq: nonNegativeIntegerSchema,
    head: hashSchema,
  }),
  'stream.quarantined': z.strictObject({
    stream: z.string(),
    file: z.string(),
    lastTrustedSeq: safeIntegerSchema,
    lastTrustedHead: hashOrGenesisSchema,
    reason: z.string(),
    forkSeq: nonNegativeIntegerSchema.optional(),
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

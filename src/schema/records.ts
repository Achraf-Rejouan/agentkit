import { z } from 'zod';
import {
  hashSchema,
  jsonValueSchema,
  nonNegativeIntegerSchema,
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

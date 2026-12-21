import { z } from 'zod';
import {
  hashSchema,
  nonNegativeIntegerSchema,
  timestampSchema,
} from './primitives.js';

export const trustSubjectSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('check-set'),
    repoId: z.string(),
    digest: hashSchema,
  }),
  z.strictObject({
    kind: z.literal('agent-config'),
    agent: z.string(),
    path: z.string(),
    digest: hashSchema,
  }),
  z.strictObject({
    kind: z.literal('skill'),
    id: z.string(),
    digest: hashSchema,
  }),
]);

export const trustRecordSchema = z.strictObject({
  v: z.literal(1),
  subject: trustSubjectSchema,
  decision: z.enum(['approved', 'revoked']),
  at: timestampSchema,
  via: z.enum(['tty-prompt', 'cli-flag']),
});

export const trustDecisionSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('trusted'),
    recordSeq: nonNegativeIntegerSchema,
  }),
  z.strictObject({
    state: z.literal('untrusted'),
    reason: z.enum(['first-seen', 'changed', 'revoked']),
    previous: hashSchema.optional(),
  }),
]);

export type TrustSubject = z.infer<typeof trustSubjectSchema>;
export type TrustRecord = z.infer<typeof trustRecordSchema>;
export type TrustDecision = z.infer<typeof trustDecisionSchema>;

import { z } from 'zod';
import { jsonValueSchema } from './primitives.js';
import {
  eventKindSchema,
  hashSchema,
  nonNegativeIntegerSchema,
  riskSchema,
  safeIntegerSchema,
  timestampSchema,
  verdictSchema,
} from './primitives.js';

export const payloadRefSchema = z.strictObject({
  sha256: hashSchema,
  bytes: nonNegativeIntegerSchema,
  shape: hashSchema,
});

export const normalizedEventSchema = z.strictObject({
  v: z.literal(1),
  id: z.string(),
  ts: timestampSchema,
  agent: z.strictObject({
    id: z.string(),
    version: z.string().optional(),
  }),
  session: z.string(),
  subagent: z.string().optional(),
  kind: eventKindSchema,
  origin: z.enum(['hook', 'git', 'manual']),
  continuation: z.boolean().optional(),
  tool: z
    .strictObject({
      name: z.string(),
      class: z.enum([
        'shell',
        'edit',
        'write',
        'read',
        'search',
        'network',
        'mcp',
        'other',
      ]),
    })
    .optional(),
  command: z
    .strictObject({
      redacted: z.string().max(300),
      digest: hashSchema,
    })
    .optional(),
  paths: z.array(z.string()).max(50).optional(),
  pathsCount: nonNegativeIntegerSchema.optional(),
  result: z
    .strictObject({
      exitCode: safeIntegerSchema.optional(),
      ok: z.boolean().optional(),
    })
    .optional(),
  cwd: z.string(),
  repoId: z.string(),
  payload: payloadRefSchema,
  /**
   * In-memory adapter extension slot; stripped before persistence (§13.5).
   * Adapters must not place raw unknown payload fields here.
   */
  ext: z.record(z.string(), jsonValueSchema).optional(),
});

export type PayloadRef = z.infer<typeof payloadRefSchema>;
export type NormalizedEvent = z.infer<typeof normalizedEventSchema>;

export const degradedCauseSchema = z.enum([
  'crash',
  'timeout',
  'invalid',
  'unparseable',
  'size-cap',
  'hook-entry-failure',
  'unresolved-event',
]);

export const findingSchema = z.strictObject({
  id: z.string(),
  class: z.enum(['prevent', 'detect', 'verify']),
  severity: z.enum(['info', 'low', 'medium', 'high']),
  message: z.string(),
  path: z.string().optional(),
  rule: z.string().optional(),
});

export const needsApprovalSchema = z.strictObject({
  kind: z.enum(['agent-config', 'sensitive-read', 'ask']),
  /** Stable non-absolute label/digest descriptor; never file contents. */
  subject: z.string(),
  digest: hashSchema.optional(),
  message: z.string(),
});

export const decisionSchema = z.strictObject({
  verdict: verdictSchema,
  findings: z.array(findingSchema),
  risk: riskSchema,
  guard: z.enum(['evaluated', 'degraded']),
  degradedCause: degradedCauseSchema.optional(),
  degradations: z.array(
    z.strictObject({
      from: verdictSchema,
      to: verdictSchema,
      reason: z.string(),
    }),
  ),
  flags: z.array(
    z.enum([
      'guard-degraded',
      'audit-unavailable',
      'unverified',
      'report-degraded',
    ]),
  ),
  /** Additive M4 field (spec §10.2): descriptors for TTY approval. */
  needsApproval: z.array(needsApprovalSchema).optional(),
});

export type NeedsApproval = z.infer<typeof needsApprovalSchema>;

export type DegradedCause = z.infer<typeof degradedCauseSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type Decision = z.infer<typeof decisionSchema>;

import { z } from 'zod';
import { normalizedEventSchema } from './events.js';
import {
  eventKindSchema,
  hashSchema,
  jsonValueSchema,
  safeIntegerSchema,
} from './primitives.js';

export const effectSchema = z.enum([
  'block',
  'ask',
  'rewrite',
  'inject-context',
  'feedback-retry',
  'notify-only',
]);

export const eventSupportSchema = z.strictObject({
  kind: eventKindSchema,
  native: z.string(),
  effects: z.array(effectSchema),
  sync: z.boolean(),
  failMode: z.enum(['open', 'closed', 'configurable']),
  confidence: z.enum(['documented', 'observed', 'assumed']),
});

export const adapterCapabilitiesSchema = z.strictObject({
  agent: z.string(),
  versionRange: z.string(),
  events: z.array(eventSupportSchema),
  trust: z.enum(['none', 'fingerprint', 'review', 'managed']),
  configScopes: z.array(z.enum(['project', 'user', 'managed'])),
  hookTimeoutBehavior: z.enum(['blocking', 'non-blocking', 'unknown']),
  runsViaShell: z.boolean(),
});

export const parseResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    event: normalizedEventSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(['unsupported', 'malformed']),
  }),
]);

export const eventClassSchema = z.enum(['gate', 'completion', 'observe']);
export const confidenceSchema = z.enum(['recognized', 'unresolved']);

export const fallbackEventSchema = z.strictObject({
  class: eventClassSchema,
  tool: z.boolean(),
});

export const adapterFallbackSchema = z.strictObject({
  agent: z.string(),
  events: z.record(z.string(), fallbackEventSchema),
  block: z.strictObject({
    exitCode: safeIntegerSchema.nullable(),
    stderr: z.boolean(),
    json: jsonValueSchema.optional(),
  }),
  toolNamePath: z.array(z.string()).optional(),
  lowRiskTools: z.array(z.string()),
  wrapper: z.enum(['posix-exit2-on-failure', 'none']),
});

export const classResolutionSchema = z.strictObject({
  class: eventClassSchema,
  confidence: confidenceSchema,
  tool: z.boolean(),
  source: z.enum(['table', 'table+strict-arg', 'unresolved']),
});

export const toolPeekSchema = z.union([
  z.strictObject({ ok: z.literal(true), tool: z.string() }),
  z.strictObject({ ok: z.literal(false) }),
]);

export const fallbackDecisionSchema = z.strictObject({
  verdict: z.enum(['allow', 'deny']),
  guard: z.literal('degraded'),
  degradedCause: z.enum(['hook-entry-failure', 'unresolved-event']),
  confidence: confidenceSchema,
  class: eventClassSchema,
  reason: z.enum([
    'recognized-low-risk-tool',
    'unknown-tool',
    'peek-failed',
    'non-tool-gate-event',
    'unresolved-event',
    'unknown-agent',
    'completion-unverified',
    'observe',
  ]),
});

export const strengthSchema = z.enum([
  'blocking',
  'feedback',
  'advisory',
  'post-hoc',
  'none',
]);

export const enforcementPointSchema = z.strictObject({
  kind: z.union([eventKindSchema, z.literal('ci')]),
  native: z.string().optional(),
  strength: strengthSchema,
  verified: z.boolean(),
});

export const plannedIntentSchema = z.strictObject({
  intent: z.string(),
  chosen: enforcementPointSchema.optional(),
  alternatives: z.array(enforcementPointSchema),
  effective: strengthSchema,
  gaps: z.array(z.string()),
});

export const enforcementPlanSchema = z.strictObject({
  agent: z.string(),
  capsHash: hashSchema,
  intents: z.array(plannedIntentSchema),
});

export type Effect = z.infer<typeof effectSchema>;
export type EventSupport = z.infer<typeof eventSupportSchema>;
export type AdapterCapabilities = z.infer<typeof adapterCapabilitiesSchema>;
export type ParseResult = z.infer<typeof parseResultSchema>;
export type EventClass = z.infer<typeof eventClassSchema>;
export type Confidence = z.infer<typeof confidenceSchema>;
export type FallbackEvent = z.infer<typeof fallbackEventSchema>;
export type AdapterFallback = z.infer<typeof adapterFallbackSchema>;
export type ClassResolution = z.infer<typeof classResolutionSchema>;
export type ToolPeek = z.infer<typeof toolPeekSchema>;
export type FallbackDecision = z.infer<typeof fallbackDecisionSchema>;
export type Strength = z.infer<typeof strengthSchema>;
export type EnforcementPoint = z.infer<typeof enforcementPointSchema>;
export type PlannedIntent = z.infer<typeof plannedIntentSchema>;
export type EnforcementPlan = z.infer<typeof enforcementPlanSchema>;

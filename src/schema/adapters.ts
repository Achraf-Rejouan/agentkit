import { z } from 'zod';
import { normalizedEventSchema, type Decision } from './events.js';
import {
  eventKindSchema,
  hashSchema,
  jsonValueSchema,
  safeIntegerSchema,
  type AgentId,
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
  /**
   * Additive M4 field (D5): true only when a live canary verified the block
   * signal for this event on the installed agent version. Absent/false means
   * a blocking-capable event is planned as `configured`, never `blocking`.
   */
  verified: z.boolean().optional(),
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
  /**
   * Additive M3 implementation field: keeps the unresolved reason
   * (`unknown-agent` vs `unresolved-event`) alongside the §11.4 resolution
   * so `fallbackDecision(res)` can report the exact reason without I/O.
   * Omitted for recognized resolutions and older serialized values.
   */
  reason: z.enum(['unknown-agent', 'unresolved-event']).optional(),
  /** Additive M3 field: low-risk tool names for the resolved adapter (needed by the pure two-argument `fallbackDecision`). */
  lowRiskTools: z.array(z.string()).optional(),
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
  'configured',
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
  /** Additive M4-fixes field: event support confidence for this version. */
  confidence: z.enum(['documented', 'observed', 'assumed']).optional(),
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

// ---------------------------------------------------------------------------
// Adapter contract types (spec §11.2–§11.3; ADR-0005 D6 closes M0-02).
// Serialisable shapes are Zod schemas; function-bearing contracts are TS-only.

export const generatedFileSchema = z.strictObject({
  /** Path relative to the adapter config root (or absolute when noted). */
  path: z.string().min(1),
  content: z.string(),
  mode: safeIntegerSchema.optional(),
});
export type GeneratedFile = z.infer<typeof generatedFileSchema>;

export const intentKindSchema = z.enum([
  'pre-tool-gate',
  'edit-feedback',
  'completion-gate',
  'commit-gate',
  'session-observe',
]);

export const intentSchema = z.strictObject({
  id: z.string().min(1),
  kind: intentKindSchema,
  checkId: z.string().optional(),
});
export type Intent = z.infer<typeof intentSchema>;
export type IntentKind = z.infer<typeof intentKindSchema>;

export const pluginOptsSchema = z.strictObject({
  nodePath: z.string().min(1),
  bootstrapPath: z.string().min(1),
  hookTimeoutMs: safeIntegerSchema.optional(),
  maxBlocks: safeIntegerSchema.optional(),
  agentVersion: z.string().optional(),
});
export type PluginOpts = z.infer<typeof pluginOptsSchema>;

export const planActionSchema = z.enum([
  'install',
  'update',
  'already',
  'remove',
  'absent',
  'refuse',
]);
export type PlanAction = z.infer<typeof planActionSchema>;

export const plannedFileSchema = z.strictObject({
  path: z.string(),
  action: z.enum(['create', 'update', 'remove', 'unchanged', 'refuse']),
  before: z.string().optional(),
  after: z.string().optional(),
  mode: safeIntegerSchema.optional(),
});
export type PlannedFile = z.infer<typeof plannedFileSchema>;

export const changePlanSchema = z.strictObject({
  agent: z.string(),
  op: z.enum(['install', 'uninstall']),
  scope: z.enum(['user', 'project']),
  action: planActionSchema,
  preview: z.string(),
  files: z.array(plannedFileSchema),
});
export type ChangePlan = z.infer<typeof changePlanSchema>;

export const applyResultSchema = z.strictObject({
  action: planActionSchema,
  written: z.array(z.string()),
  removed: z.array(z.string()),
  backups: z.array(z.string()),
  skipped: z.array(z.string()),
});
export type ApplyResult = z.infer<typeof applyResultSchema>;

export const probeResultSchema = z.strictObject({
  agent: z.string(),
  installed: z.boolean(),
  ok: z.boolean(),
  version: z.string().optional(),
  detail: z.string().optional(),
});
export type ProbeResult = z.infer<typeof probeResultSchema>;

export const optsSchema = z.strictObject({
  scope: z.enum(['user', 'project']),
  homeDir: z.string(),
  repoDir: z.string().optional(),
  configHome: z.string().optional(),
  nodePath: z.string(),
  bootstrapPath: z.string(),
});
export type Opts = z.infer<typeof optsSchema>;

/** Context passed to adapter parse/respond helpers (TS-only, injectable time). */
export interface ParseCtx {
  agent: { id: AgentId; version?: string };
  repoDir: string;
  repoId: string;
  defaultSession: string;
  now: () => Date;
}

/** Environment passed to adapter capabilities/plan/probe (TS-only). */
export interface AdapterEnv {
  homeDir: string;
  repoDir?: string;
  configHome?: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  agentVersion?: string;
  /** Additive M4 field (D5/D6): latest recorded block status for the agent. */
  blockStatus?: import('./truth.js').BlockStatus;
  now?: () => Date;
}

export interface HookResponse {
  stdout?: string;
  stderr?: string;
  exitCode: number;
}

export type RuntimeBinding =
  | {
      kind: 'process-hook';
      parse(raw: unknown, c: ParseCtx): ParseResult;
      respond(d: Decision, c: ParseCtx): HookResponse;
    }
  | { kind: 'in-process-plugin'; render(opts: PluginOpts): GeneratedFile[] };

export interface Adapter {
  id: AgentId;
  capabilities(env: AdapterEnv): Promise<AdapterCapabilities>;
  /** Pure plan with a diff preview (no writes). */
  plan(op: 'install' | 'uninstall', o: Opts): Promise<ChangePlan>;
  /** Idempotent apply with backups. */
  apply(p: ChangePlan): Promise<ApplyResult>;
  /** doctor / canary probe. */
  probe(env: AdapterEnv): Promise<ProbeResult>;
  binding: RuntimeBinding;
  fallback: AdapterFallback;
}

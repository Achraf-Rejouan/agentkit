export { CANONICAL_MAX_DEPTH, CanonicalizationError, canonicalize } from './canonicalize.js';
export type { CanonicalizationErrorCode } from './canonicalize.js';
export {
  createSha256Hasher,
  hash,
  hashBytesHex,
  randomBytes,
  randomHex,
  sha256Bytes,
  sha256Hex,
} from './hash.js';
export type { Hash, Sha256Hasher } from './hash.js';

export {
  eventKindSchema,
  hashSchema,
  jsonValueSchema,
  nonNegativeIntegerSchema,
  riskSchema,
  safeIntegerSchema,
  timestampSchema,
  verdictSchema,
} from './primitives.js';
export type {
  AgentId,
  EventKind,
  JsonValue,
  Risk,
  Verdict,
} from './primitives.js';

export {
  decisionSchema,
  degradedCauseSchema,
  findingSchema,
  needsApprovalSchema,
  normalizedEventSchema,
  payloadRefSchema,
} from './events.js';
export type {
  Decision,
  DegradedCause,
  Finding,
  NeedsApproval,
  NormalizedEvent,
  PayloadRef,
} from './events.js';

export {
  blockStatusSchema,
  enforcementTruthSchema,
} from './truth.js';
export type { BlockStatus, EnforcementTruth } from './truth.js';

export { logRecordSchema } from './records.js';
export type { LogRecord } from './records.js';

export {
  consistencySchema,
  snapshotMetaSchema,
  treeIdentitySchema,
  treeSnapshotSchema,
} from './snapshots.js';
export type {
  Consistency,
  SnapshotMeta,
  TreeIdentity,
  TreeSnapshot,
} from './snapshots.js';

export {
  checkEvidenceSchema,
  execPartKeySchema,
  execPartsSchema,
  executionContextSchema,
  gateItemSchema,
  gateResultSchema,
  integrityFailureSchema,
  policyFailureSchema,
  qualityFailureSchema,
  requirementSchema,
  reuseVerdictSchema,
} from './execution.js';
export type {
  CheckEvidence,
  ExecParts,
  ExecutionContext,
  GateResult,
  IntegrityFailure,
  PolicyFailure,
  QualityFailure,
  Requirement,
  ReuseVerdict,
} from './execution.js';

export { trustDecisionSchema, trustRecordSchema, trustSubjectSchema } from './trust.js';
export type { TrustDecision, TrustRecord, TrustSubject } from './trust.js';

export {
  adapterCapabilitiesSchema,
  adapterFallbackSchema,
  applyResultSchema,
  changePlanSchema,
  classResolutionSchema,
  confidenceSchema,
  effectSchema,
  enforcementPlanSchema,
  enforcementPointSchema,
  eventClassSchema,
  eventSupportSchema,
  fallbackDecisionSchema,
  fallbackEventSchema,
  generatedFileSchema,
  intentKindSchema,
  intentSchema,
  optsSchema,
  parseResultSchema,
  planActionSchema,
  plannedFileSchema,
  plannedIntentSchema,
  pluginOptsSchema,
  probeResultSchema,
  strengthSchema,
  toolPeekSchema,
} from './adapters.js';
export type {
  Adapter,
  AdapterCapabilities,
  AdapterEnv,
  AdapterFallback,
  ApplyResult,
  ChangePlan,
  ClassResolution,
  Confidence,
  Effect,
  EnforcementPlan,
  EnforcementPoint,
  EventClass,
  EventSupport,
  FallbackDecision,
  FallbackEvent,
  GeneratedFile,
  HookResponse,
  Intent,
  IntentKind,
  ParseCtx,
  ParseResult,
  PlanAction,
  PlannedFile,
  PlannedIntent,
  PluginOpts,
  ProbeResult,
  RuntimeBinding,
  Strength,
  ToolPeek,
  Opts,
} from './adapters.js';
export { computePayloadRef, jsonSafe } from './payload.js';

export {
  checkSchema,
  completionRequirementSchema,
  configSchema,
} from './config.js';
export type {
  AgentkitConfig,
  CheckConfig,
  CompletionRequirement,
} from './config.js';

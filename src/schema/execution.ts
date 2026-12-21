import { z } from 'zod';
import {
  hashSchema,
  nonNegativeIntegerSchema,
  safeIntegerSchema,
  timestampSchema,
} from './primitives.js';
import { treeSnapshotSchema } from './snapshots.js';

export const execPartsSchema = z.strictObject({
  runnerSchema: safeIntegerSchema,
  definition: hashSchema,
  cwd: z.string(),
  toolchain: hashSchema,
  env: hashSchema,
  extraInputs: hashSchema,
  platform: z.string(),
});

export const executionContextSchema = z.strictObject({
  execKey: hashSchema,
  parts: execPartsSchema,
  declaredToolchain: z.record(z.string(), z.string().max(80)),
  probed: z.record(z.string(), z.string()).optional(),
});

export const checkEvidenceSchema = z.strictObject({
  v: z.literal(1),
  id: z.string(),
  checkId: z.string(),
  attempt: nonNegativeIntegerSchema,
  status: z.enum(['passed', 'failed', 'skipped', 'error']),
  reason: z
    .enum([
      'not-applicable',
      'policy',
      'budget',
      'tool-missing',
      'timeout',
      'crash',
      'tree-unstable',
    ])
    .optional(),
  treeBefore: treeSnapshotSchema,
  treeAfter: treeSnapshotSchema,
  stable: z.boolean(),
  mutatedTree: z.boolean(),
  exec: executionContextSchema,
  selection: z
    .strictObject({
      method: z.enum(['native-related', 'convention', 'module', 'full']),
      paths: z.array(z.string()).max(50),
      count: nonNegativeIntegerSchema,
    })
    .optional(),
  startedAt: timestampSchema,
  durationMs: nonNegativeIntegerSchema,
  exitCode: safeIntegerSchema.optional(),
  signal: z.string().optional(),
  output: z
    .strictObject({
      sha256: hashSchema,
      bytes: nonNegativeIntegerSchema,
      truncated: z.boolean(),
    })
    .optional(),
  flaky: z.boolean().optional(),
  volatile: z.boolean().optional(),
});

export const integrityFailureSchema = z.enum([
  'log-forked',
  'log-corrupt',
  'log-truncated',
  'record-invalid',
]);
export const qualityFailureSchema = z.enum([
  'unstable-snapshot',
  'unmerged-paths',
  'no-verdict',
]);
export const policyFailureSchema = z.enum([
  'failed',
  'missing',
  'insufficient-coverage',
  'partial-tree',
  'sparse-checkout',
  'volatile-expired',
]);

export const execPartKeySchema = z.enum([
  'runnerSchema',
  'definition',
  'cwd',
  'toolchain',
  'env',
  'extraInputs',
  'platform',
]);

const integrityVerdictSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    anchor: z.enum(['ledger-checkpoint', 'chain-only']),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: integrityFailureSchema,
  }),
]);

const compatibilityVerdictSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(['stale-tree', 'exec-mismatch']),
    parts: z.array(execPartKeySchema).optional(),
  }),
]);

const acceptabilityVerdictSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    category: z.enum(['quality', 'policy']),
    reason: z.enum([
      'unstable-snapshot',
      'unmerged-paths',
      'no-verdict',
      'failed',
      'missing',
      'insufficient-coverage',
      'partial-tree',
      'sparse-checkout',
      'volatile-expired',
    ]),
  }),
]);

export const reuseVerdictSchema = z.strictObject({
  integrity: integrityVerdictSchema,
  compatibility: compatibilityVerdictSchema,
  acceptability: acceptabilityVerdictSchema,
});

export const gateItemSchema = z.strictObject({
  integrity: integrityVerdictSchema,
  compatibility: compatibilityVerdictSchema,
  acceptability: acceptabilityVerdictSchema,
  evidenceId: z.string().optional(),
});

export const requirementSchema = z.strictObject({
  checkId: z.string(),
  minCoverage: z.enum(['related', 'module', 'full']),
  allowPartialTree: z.boolean(),
});

export const gateResultSchema = z.strictObject({
  subject: treeSnapshotSchema,
  policyDigest: hashSchema,
  requirementsDigest: hashSchema,
  items: z.record(z.string(), gateItemSchema),
  verdict: z.enum(['satisfied', 'unsatisfied', 'unverified']),
});

export type ExecParts = z.infer<typeof execPartsSchema>;
export type ExecutionContext = z.infer<typeof executionContextSchema>;
export type CheckEvidence = z.infer<typeof checkEvidenceSchema>;
export type IntegrityFailure = z.infer<typeof integrityFailureSchema>;
export type QualityFailure = z.infer<typeof qualityFailureSchema>;
export type PolicyFailure = z.infer<typeof policyFailureSchema>;
export type ReuseVerdict = z.infer<typeof reuseVerdictSchema>;
export type Requirement = z.infer<typeof requirementSchema>;
export type GateResult = z.infer<typeof gateResultSchema>;

import { z } from 'zod';

/**
 * Configured-vs-verified blocking truth (spec §10.3, §12.6; M4 D6).
 * Types live in schema so adapters and guard can reference them without
 * importing pipeline. The computation stays pure in pipeline/truth.ts.
 */

export const enforcementTruthSchema = z.enum([
  'verified',
  'configured-only',
  'stale',
  'unknown',
]);
export type EnforcementTruth = z.infer<typeof enforcementTruthSchema>;

export const blockStatusSchema = z.strictObject({
  exitCode: z.number().int().nullable(),
  truth: enforcementTruthSchema,
  verifiedAgentVersion: z.string().optional(),
  verifiedAt: z.string().optional(),
  /** Additive M4 field: true when a live canary observed the denied action run. */
  commandRan: z.boolean().optional(),
  /** Additive M4 field: stable non-secret reason when not verified. */
  reason: z.string().optional(),
});
export type BlockStatus = z.infer<typeof blockStatusSchema>;

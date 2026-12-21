import { z } from 'zod';
import { safeIntegerSchema } from './primitives.js';

const SECRET_NAME_PATTERN = /key|token|secret|password|credential|auth/i;

const runSchema = z.array(z.string().min(1)).min(1);

const envAffectsSchema = z.array(z.string()).superRefine((names, ctx) => {
  names.forEach((name, index) => {
    if (SECRET_NAME_PATTERN.test(name)) {
      ctx.addIssue({
        code: 'custom',
        message: 'secret-named variables are not allowed in env.affects',
        path: [index],
      });
    }
  });
});

const checkEnvSchema = z.strictObject({
  affects: envAffectsSchema.optional(),
  requires: z.array(z.string()).optional(),
  pass: z.array(z.string()).optional(),
});

export const checkSchema = z.strictObject({
  run: runSchema,
  cwd: z.string().optional(),
  on: z.array(z.enum(['edit', 'stop', 'commit'])).optional(),
  mutates: z.boolean().optional(),
  tools: z.array(z.string()).optional(),
  env: checkEnvSchema.optional(),
  inputs: z.array(z.string()).optional(),
  when: z
    .strictObject({
      paths: z.array(z.string()).optional(),
    })
    .optional(),
  timeoutMs: safeIntegerSchema
    .refine((value) => value > 0, 'Expected a positive timeout')
    .optional(),
  volatile: z.boolean().optional(),
});

export const completionRequirementSchema = z.strictObject({
  check: z.string(),
  minCoverage: z.enum(['related', 'module', 'full']),
  allowPartialTree: z.boolean().optional(),
});

export const configSchema = z.strictObject({
  version: z.literal(1),
  profile: z.enum(['default', 'strict']).optional(),
  checks: z.record(z.string().min(1), checkSchema).optional(),
  requirements: z
    .strictObject({
      completion: z.array(completionRequirementSchema).optional(),
    })
    .optional(),
  protected: z
    .strictObject({
      paths: z.array(z.string()).optional(),
    })
    .optional(),
});

export type CheckConfig = z.infer<typeof checkSchema>;
export type CompletionRequirement = z.infer<typeof completionRequirementSchema>;
export type AgentkitConfig = z.infer<typeof configSchema>;

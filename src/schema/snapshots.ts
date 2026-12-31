import { z } from 'zod';
import { hashSchema, nonNegativeIntegerSchema } from './primitives.js';

export const treeIdentitySchema = z.strictObject({
  kind: z.enum(['worktree-raw', 'index-tree']),
  algo: z.enum(['sha1', 'sha256']),
  oid: z.string(),
});

export const consistencySchema = z.strictObject({
  state: z.enum(['stable', 'unstable']),
  passes: nonNegativeIntegerSchema,
  retries: nonNegativeIntegerSchema,
  racyFiles: nonNegativeIntegerSchema,
  changedPaths: z.array(z.string()).max(20),
});

export const snapshotMetaSchema = z.strictObject({
  selection: z.strictObject({
    ignoreDigest: hashSchema.optional(),
    trackedCount: nonNegativeIntegerSchema,
    untrackedCount: nonNegativeIntegerSchema,
  }),
  coverage: z.strictObject({
    submodules: z.enum(['none', 'gitlink-only']),
    nestedRepos: z.array(z.string()),
    partialPaths: z.array(z.string()).max(20),
    sparse: z.boolean(),
  }),
  flags: z.strictObject({
    conflicted: z.boolean(),
    operation: z
      .enum(['merge', 'rebase', 'cherry-pick', 'bisect'])
      .optional(),
  }),
  consistency: consistencySchema,
  stagedMatchesWorktree: z
    .union([
      z.literal(true),
      z.strictObject({ differs: z.array(z.string()).max(20) }),
    ])
    .optional(),
});

export const treeSnapshotSchema = z.strictObject({
  identity: treeIdentitySchema,
  meta: snapshotMetaSchema,
});

export type TreeIdentity = z.infer<typeof treeIdentitySchema>;
export type Consistency = z.infer<typeof consistencySchema>;
export type SnapshotMeta = z.infer<typeof snapshotMetaSchema>;
export type TreeSnapshot = z.infer<typeof treeSnapshotSchema>;

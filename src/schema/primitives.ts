import { z } from 'zod';
import { canonicalize } from './canonicalize.js';

export type Hash = `sha256:${string}`;
export type JsonValue =
  | null
  | boolean
  | string
  | number
  | JsonValue[]
  | { [key: string]: JsonValue };
export type AgentId = string;
export type Risk = 'low' | 'normal' | 'high';
export type Verdict = 'allow' | 'warn' | 'ask' | 'deny';
export type EventKind =
  | 'session.start'
  | 'prompt.submit'
  | 'tool.pre'
  | 'tool.post'
  | 'file.edited'
  | 'turn.end'
  | 'session.end'
  | 'commit.pre'
  | 'manual';

export const hashSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, 'Expected a lowercase sha256 hash');

export const jsonValueSchema = z.custom<JsonValue>(
  (value) => {
    try {
      canonicalize(value);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Expected a canonical JSON value' },
);

export const safeIntegerSchema = z
  .number()
  .refine(
    (value) => Number.isSafeInteger(value) && !Object.is(value, -0),
    'Expected a safe integer',
  );

export const nonNegativeIntegerSchema = safeIntegerSchema.refine(
  (value) => value >= 0,
  'Expected a non-negative integer',
);

export const timestampSchema = z.iso.datetime({ offset: true });

export const riskSchema = z.enum(['low', 'normal', 'high']);
export const verdictSchema = z.enum(['allow', 'warn', 'ask', 'deny']);
export const eventKindSchema = z.enum([
  'session.start',
  'prompt.submit',
  'tool.pre',
  'tool.post',
  'file.edited',
  'turn.end',
  'session.end',
  'commit.pre',
  'manual',
]);

import { createHash } from 'node:crypto';
import { canonicalize } from './canonicalize.js';

export type Hash = `sha256:${string}`;

export function hash(value: unknown): Hash {
  const digest = createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

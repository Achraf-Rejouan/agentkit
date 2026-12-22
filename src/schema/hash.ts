import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';
import { canonicalize } from './canonicalize.js';

export type Hash = `sha256:${string}`;

export function hash(value: unknown): Hash {
  const digest = createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

export interface Sha256Hasher {
  update(chunk: Uint8Array | string): Sha256Hasher;
  digest(): Hash;
}

export function createSha256Hasher(): Sha256Hasher {
  const inner = createHash('sha256');
  let finalized = false;
  const hasher: Sha256Hasher = {
    update(chunk) {
      if (finalized) {
        throw new Error('sha256 hasher already finalized');
      }
      if (typeof chunk === 'string') {
        inner.update(chunk, 'utf8');
      } else {
        inner.update(chunk);
      }
      return hasher;
    },
    digest() {
      if (finalized) {
        throw new Error('sha256 hasher already finalized');
      }
      finalized = true;
      return `sha256:${inner.digest('hex')}`;
    },
  };
  return hasher;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function sha256Bytes(bytes: Uint8Array): Hash {
  return `sha256:${sha256Hex(bytes)}`;
}

export function hashBytesHex(algo: 'sha1' | 'sha256', bytes: Uint8Array): string {
  return createHash(algo).update(bytes).digest('hex');
}

export function randomBytes(size: number): Buffer {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new RangeError('randomBytes size must be a non-negative integer');
  }
  return nodeRandomBytes(size);
}

export function randomHex(byteCount: number): string {
  return randomBytes(byteCount).toString('hex');
}

import path from 'node:path';
import { canonicalize } from '../schema/canonicalize.js';
import { hash, randomHex, type Hash } from '../schema/hash.js';
import type { JsonValue } from '../schema/primitives.js';
import { realFsOps, type FsOps } from './fsops.js';
import type { StoreLayout } from './paths.js';

export const SPILL_THRESHOLD_BYTES = 3800;

export interface BlobRef {
  $blob: Hash;
  bytes: number;
}

export interface BlobWriteResult extends BlobRef {
  path: string;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function ensureDir(fs: FsOps, dir: string): void {
  try {
    fs.lstat(dir);
    return;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      throw error;
    }
  }
  const parent = path.dirname(dir);
  if (parent !== dir) {
    ensureDir(fs, parent);
  }
  try {
    fs.mkdir(dir, 0o700);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      throw error;
    }
  }
  fs.chmod(dir, 0o700);
}

export function blobPayload(data: JsonValue): { bytes: number; buffer: Buffer } {
  const text = canonicalize(data);
  return { bytes: Buffer.byteLength(text, 'utf8'), buffer: Buffer.from(text, 'utf8') };
}

export function writeBlob(
  layout: StoreLayout,
  repoId: string,
  data: JsonValue,
  fs: FsOps = realFsOps,
): BlobWriteResult {
  const digest = hash(data);
  const payload = blobPayload(data);
  const target = layout.blobPath(repoId, digest);
  ensureDir(fs, path.dirname(target));
  const temp = `${target}.tmp-${randomHex(8)}`;
  try {
    fs.writeFile(temp, payload.buffer, 0o600);
    fs.chmod(temp, 0o600);
    fs.rename(temp, target);
  } catch (error) {
    try {
      fs.removeFile(temp);
    } catch {
      // ignore cleanup failure; original error is more important
    }
    throw error;
  }
  return { $blob: digest, bytes: payload.bytes, path: target };
}

export function readBlob(
  layout: StoreLayout,
  repoId: string,
  digest: Hash,
  fs: FsOps = realFsOps,
): JsonValue {
  const raw = fs.readFile(layout.blobPath(repoId, digest));
  const text = raw.toString('utf8');
  return JSON.parse(text) as JsonValue;
}

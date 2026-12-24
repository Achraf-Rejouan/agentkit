import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomHex } from '../../schema/hash.js';
import type { StoreLayout } from '../../store/paths.js';

/**
 * In-flight lock per (check, execKey) (spec §9.2): an O_EXCL claim file in
 * the repo's store directory prevents two processes from running the same
 * check concurrently. Stale claims (dead owner, or older than the check's
 * own timeout plus a grace period) are taken over. Claim files are not M1
 * stream locks, so many checks may hold claims at once.
 */

export class InflightTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InflightTimeoutError';
  }
}

interface Claim {
  pid: number;
  startedAt: string;
  nonce: string;
}

/** Deterministic claim path for one (check, execKey) pair. */
export function claimFileFor(
  layout: StoreLayout,
  repoId: string,
  checkId: string,
  execKey: string,
): string {
  const safeId = checkId.replace(/[^A-Za-z0-9._-]/g, '_');
  const key = execKey.replace(/[^A-Za-z0-9]/g, '');
  return path.join(layout.repoDir(repoId), 'inflight', `${safeId}-${key}.claim`);
}

function readClaim(file: string): Claim | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Claim>;
    if (typeof parsed.pid === 'number' && typeof parsed.nonce === 'string') {
      return { pid: parsed.pid, startedAt: String(parsed.startedAt ?? ''), nonce: parsed.nonce };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isStale(file: string, claim: Claim | undefined, maxAgeMs: number): boolean {
  const age =
    claim !== undefined && Number.isFinite(Date.parse(claim.startedAt))
      ? Date.now() - Date.parse(claim.startedAt)
      : Date.now() - statMtime(file);
  if (age > maxAgeMs) {
    return true;
  }
  if (claim === undefined) {
    return false; // Unreadable but fresh: wait for the writer (or the age cap).
  }
  try {
    process.kill(claim.pid, 0);
    return false;
  } catch (error) {
    // EPERM means the process exists but is not ours → alive.
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
}

function statMtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return Date.now();
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface InflightOptions<T> {
  file: string;
  /** A claim older than this (or whose owner is dead) is taken over. */
  maxAgeMs: number;
  /** How long to wait for a live foreign claim before giving up. */
  timeoutMs: number;
  run: () => Promise<T>;
}

/** Acquire the claim, run, release (only if we still own it). */
export async function withInflightClaim<T>(options: InflightOptions<T>): Promise<T> {
  const { file, maxAgeMs, timeoutMs, run } = options;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const nonce = randomHex(16);
  const claim: Claim = { pid: process.pid, startedAt: new Date().toISOString(), nonce };
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    if (Date.now() >= deadline) {
      throw new InflightTimeoutError(`in-flight wait timed out: ${path.basename(file)}`);
    }
    try {
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify(claim));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
      const existing = readClaim(file);
      if (isStale(file, existing, maxAgeMs)) {
        try {
          unlinkSync(file);
        } catch {
          // Raced with another taker; loop and retry the create.
        }
        continue;
      }
      await sleep(50);
    }
  }

  try {
    return await run();
  } finally {
    const current = readClaim(file);
    if (current?.nonce === nonce) {
      try {
        unlinkSync(file);
      } catch {
        // Already gone (e.g. GC); nothing to release.
      }
    }
  }
}

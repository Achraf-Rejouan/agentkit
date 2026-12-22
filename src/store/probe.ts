import path from 'node:path';
import { randomHex } from '../schema/hash.js';
import type { FsOps } from './fsops.js';
import { ensureDir0700 } from './paths.js';

export interface FilesystemProbeResult {
  ok: boolean;
  checkedAt: string;
  checkedAtMs: number;
  message: string;
}

export const PROBE_MESSAGE_FAIL =
  'mutual exclusion is not available on this filesystem';
export const PROBE_MESSAGE_OK = 'mutual exclusion filesystem semantics verified';

const PROBE_TTL_MS = 24 * 60 * 60 * 1000;

function cachePath(stateRoot: string): string {
  return path.join(stateRoot, 'fs-probe.json');
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function readCache(stateRoot: string, fs: FsOps): FilesystemProbeResult | null {
  try {
    const raw = fs.readFile(path.join(stateRoot, 'fs-probe.json'));
    const parsed = JSON.parse(raw.toString('utf8')) as Partial<FilesystemProbeResult>;
    if (
      typeof parsed.ok === 'boolean' &&
      typeof parsed.checkedAtMs === 'number' &&
      Number.isFinite(parsed.checkedAtMs) &&
      typeof parsed.checkedAt === 'string' &&
      typeof parsed.message === 'string'
    ) {
      return {
        ok: parsed.ok,
        checkedAt: parsed.checkedAt,
        checkedAtMs: parsed.checkedAtMs,
        message: parsed.message,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeCache(stateRoot: string, fs: FsOps, result: FilesystemProbeResult): void {
  try {
    const target = cachePath(stateRoot);
    fs.writeFile(target, JSON.stringify(result), 0o600);
    fs.chmod(target, 0o600);
  } catch {
    // Cache write failure only means the probe runs again next time.
  }
}

function lstatOrNull(fs: FsOps, target: string) {
  try {
    return fs.lstat(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export function runFilesystemProbe(
  stateRoot: string,
  fs: FsOps,
  now: Date = new Date(),
): FilesystemProbeResult {
  const checkedAtMs = now.getTime();
  const checkedAt = now.toISOString();
  const scratch = path.join(stateRoot, `.fs-probe-${randomHex(8)}`);
  let ok = true;
  try {
    ensureDir0700(stateRoot);
    fs.mkdir(scratch, 0o700);
    fs.chmod(scratch, 0o700);

    // (a) rename of a directory onto a non-empty directory fails with ENOTEMPTY/EEXIST.
    const dirA = path.join(scratch, 'a');
    const dirB = path.join(scratch, 'b');
    fs.mkdir(dirA, 0o700);
    fs.mkdir(dirB, 0o700);
    fs.writeFile(path.join(dirB, 'keep'), 'occupied', 0o600);
    const beforeA = fs.lstat(dirA);
    let renameOntoNonEmptyFailed = false;
    try {
      fs.rename(dirA, dirB);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOTEMPTY' || code === 'EEXIST') {
        renameOntoNonEmptyFailed = true;
      }
    }
    if (!renameOntoNonEmptyFailed) {
      ok = false;
    }
    const afterA = lstatOrNull(fs, dirA);
    if (afterA === null || afterA.dev !== beforeA.dev || afterA.ino !== beforeA.ino) {
      ok = false;
    }

    // (b) directory keeps (dev, ino) across rename.
    // (d) lstat after rename reflects the new state immediately.
    const dirC = path.join(scratch, 'c');
    const dirD = path.join(scratch, 'd');
    fs.mkdir(dirC, 0o700);
    const beforeC = fs.lstat(dirC);
    fs.rename(dirC, dirD);
    const afterD = lstatOrNull(fs, dirD);
    const goneC = lstatOrNull(fs, dirC);
    if (
      afterD === null ||
      afterD.dev !== beforeC.dev ||
      afterD.ino !== beforeC.ino ||
      goneC !== null
    ) {
      ok = false;
    }

    // (c) mkdir of an existing directory fails with EEXIST.
    let mkdirExistingFailed = false;
    try {
      fs.mkdir(dirD, 0o700);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        mkdirExistingFailed = true;
      }
    }
    if (!mkdirExistingFailed) {
      ok = false;
    }
  } catch {
    ok = false;
  } finally {
    try {
      fs.rm(scratch, { recursive: true, force: true });
    } catch {
      // Scratch cleanup is best effort; probe result already determined.
    }
  }
  return {
    ok,
    checkedAt,
    checkedAtMs,
    message: ok ? PROBE_MESSAGE_OK : PROBE_MESSAGE_FAIL,
  };
}

export function ensureFilesystemProbe(params: {
  stateRoot: string;
  fs: FsOps;
  now: Date;
  force?: boolean;
}): FilesystemProbeResult {
  const { stateRoot, fs, now } = params;
  if (params.force !== true) {
    const cached = readCache(stateRoot, fs);
    if (cached !== null) {
      const age = now.getTime() - cached.checkedAtMs;
      if (age >= 0 && age < PROBE_TTL_MS) {
        return cached;
      }
    }
  }
  const result = runFilesystemProbe(stateRoot, fs, now);
  writeCache(stateRoot, fs, result);
  return result;
}

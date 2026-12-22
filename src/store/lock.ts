import path from 'node:path';
import { randomHex, sha256Bytes, type Hash } from '../schema/hash.js';
import { recordStoreFailure } from './flags.js';
import type { FsOps } from './fsops.js';
import { ensureFilesystemProbe } from './probe.js';
import {
  ownerLiveness,
  parseLockOwner,
  serializeLockOwner,
  type LockOwner,
  type OwnerLiveness,
  type ProcIdentity,
  type SysReaders,
} from './process.js';

export type LockFailure =
  | 'lock-held'
  | 'lock-held-foreign'
  | 'lock-ambiguous'
  | 'lock-reentrant'
  | 'lock-mutex-blocked'
  | 'lock-takeover-conflict'
  | 'lock-ownership-unverified'
  | 'lock-fs-error';

export type LockViolation = 'lock-violation' | 'lock-lost';

export interface LockInstance {
  dev: bigint;
  ino: bigint;
  nonce: string;
  ownerBytesDigest: Hash;
}

export const HOOK_LOCK_TIMEOUT_MS = 250;
export const CLI_LOCK_TIMEOUT_MS = 5000;
const LEFTOVER_MAX_AGE_MS = 60_000;

export class LockAcquisitionError extends Error {
  readonly code: LockFailure;
  readonly failure: LockFailure;
  constructor(failure: LockFailure, detail?: string) {
    super(detail === undefined ? `lock acquisition failed: ${failure}` : `lock acquisition failed: ${failure}: ${detail}`);
    this.name = 'LockAcquisitionError';
    this.code = failure;
    this.failure = failure;
  }
}

export class TwoLocksError extends Error {
  readonly code = 'lock-two-names';
  constructor() {
    super('a process must not hold two lock names at once');
    this.name = 'TwoLocksError';
  }
}

export interface LockHookContext {
  base: string;
  pid: number;
  nonce: string;
  instance?: LockInstance;
  owner?: LockOwner;
  liveness?: OwnerLiveness;
  stalePath?: string;
  takeover?: LockTakeover;
  handle?: LockHandle;
}

export interface LockHooks {
  afterMutexAcquired?(ctx: LockHookContext): void | Promise<void>;
  onMutexBusy?(ctx: LockHookContext): void | Promise<void>;
  afterInspect?(ctx: LockHookContext): void | Promise<void>;
  afterRevalidate?(ctx: LockHookContext): void | Promise<void>;
  afterStealRename?(ctx: LockHookContext): void | Promise<void>;
  afterStealVerify?(ctx: LockHookContext): void | Promise<void>;
  afterAcquireRename?(ctx: LockHookContext): void | Promise<void>;
  beforeAppendWrite?(ctx: LockHookContext): void | Promise<void>;
  beforeRelease?(ctx: LockHookContext): void | Promise<void>;
}

export interface LockContext {
  stateRoot: string;
  fs: FsOps;
  readers: SysReaders;
  timeoutMs: number;
  hooks?: LockHooks;
}

export interface LockTakeover {
  reason: 'owner-dead' | 'pid-reused';
  ownerAgeMs: number;
}

export interface LockHandle {
  base: string;
  lockPath: string;
  owner: LockOwner;
  instance: LockInstance;
  takeover?: LockTakeover;
  mutexLockLost?: boolean;
  key: string;
}

export interface LockPaths {
  base: string;
  lockPath: string;
  mutexPath: string;
  tmpLock(nonce: string): string;
  staleLock(nonce: string): string;
  releasedLock(nonce: string): string;
  tmpMutex(nonce: string): string;
  releasedMutex(nonce: string): string;
  forcedLock(nonce: string): string;
  forcedMutex(nonce: string): string;
}

export function lockPaths(base: string): LockPaths {
  return {
    base,
    lockPath: `${base}.lock`,
    mutexPath: `${base}.mutex`,
    tmpLock: (nonce) => `${base}.lock.tmp-${nonce}`,
    staleLock: (nonce) => `${base}.lock.stale-${nonce}`,
    releasedLock: (nonce) => `${base}.lock.released-${nonce}`,
    tmpMutex: (nonce) => `${base}.mutex.tmp-${nonce}`,
    releasedMutex: (nonce) => `${base}.mutex.released-${nonce}`,
    forcedLock: (nonce) => `${base}.lock.forced-${nonce}`,
    forcedMutex: (nonce) => `${base}.mutex.forced-${nonce}`,
  };
}

export function buildLockStolenData(
  takeover: LockTakeover | { reason: 'forced' },
): { reason: 'owner-dead' | 'pid-reused' | 'forced'; ownerAgeMs?: number } {
  if (takeover.reason === 'forced') {
    return { reason: 'forced' };
  }
  return { reason: takeover.reason, ownerAgeMs: takeover.ownerAgeMs };
}

const heldLockKeys = new Set<string>();

export function resetHeldLocksForTests(): void {
  heldLockKeys.clear();
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function sameInstance(
  stats: { dev: bigint; ino: bigint },
  instance: { dev: bigint; ino: bigint },
): boolean {
  return stats.dev === instance.dev && stats.ino === instance.ino;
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

function writeAll(fs: FsOps, file: string, data: Buffer, flags: string, mode: number): void {
  const fd = fs.open(file, flags, mode);
  try {
    fs.chmod(file, mode);
    let offset = 0;
    while (offset < data.length) {
      const written = fs.write(fd, data, offset, data.length - offset, null);
      if (written <= 0) {
        throw new Error('short write');
      }
      offset += written;
    }
  } finally {
    fs.close(fd);
  }
}

function createOwnerDir(
  fs: FsOps,
  dir: string,
  readers: SysReaders,
  nonce: string,
  createdAt: string,
): { owner: LockOwner; ownerBytes: Buffer; stats: { dev: bigint; ino: bigint } } {
  const self = readers.self();
  const pidNs = self.pidNs ?? readers.pidNs();
  const identity: ProcIdentity | null = readers.ownIdentity();
  const ownerInput: {
    pid: number;
    host: string;
    pidNs?: string;
    identity: ProcIdentity | null;
    createdAt: string;
    nonce: string;
  } = {
    pid: self.pid,
    host: self.host,
    identity,
    createdAt,
    nonce,
  };
  if (pidNs !== undefined) {
    ownerInput.pidNs = pidNs;
  }
  const ownerBytes = serializeLockOwner(ownerInput);
  const owner = parseLockOwner(ownerBytes);
  if (owner === null) {
    throw new Error('internal: serialized owner failed validation');
  }
  fs.mkdir(dir, 0o700);
  fs.chmod(dir, 0o700);
  writeAll(fs, path.join(dir, 'owner.json'), ownerBytes, 'wx', 0o600);
  const stats = fs.lstat(dir);
  return { owner, ownerBytes, stats };
}

function readOwnerBytes(fs: FsOps, dir: string): Buffer | null {
  try {
    return fs.readFile(path.join(dir, 'owner.json'));
  } catch {
    return null;
  }
}

function readOwnerAt(fs: FsOps, dir: string): { owner: LockOwner; bytes: Buffer; digest: Hash } | null {
  const bytes = readOwnerBytes(fs, dir);
  if (bytes === null) {
    return null;
  }
  const owner = parseLockOwner(bytes);
  if (owner === null) {
    return null;
  }
  return { owner, bytes, digest: sha256Bytes(bytes) };
}

function verifyInstance(
  fs: FsOps,
  dir: string,
  expected: { dev: bigint; ino: bigint; nonce: string; ownerBytesDigest?: Hash },
): boolean {
  const first = lstatOrNull(fs, dir);
  if (first === null || !sameInstance(first, expected)) {
    return false;
  }
  const ownerBytes = readOwnerBytes(fs, dir);
  if (ownerBytes === null) {
    return false;
  }
  const owner = parseLockOwner(ownerBytes);
  if (owner === null || owner.nonce !== expected.nonce) {
    return false;
  }
  if (expected.ownerBytesDigest !== undefined) {
    if (sha256Bytes(ownerBytes) !== expected.ownerBytesDigest) {
      return false;
    }
  }
  const second = lstatOrNull(fs, dir);
  if (second === null || !sameInstance(second, first)) {
    return false;
  }
  return true;
}

function inspectLockPath(
  fs: FsOps,
  lockPath: string,
): { state: 'absent' } | { state: 'changed' } | { state: 'present'; stats: { dev: bigint; ino: bigint }; ownerBytes: Buffer; owner: LockOwner; instance: LockInstance } | { state: 'ambiguous' } {
  const s1 = lstatOrNull(fs, lockPath);
  if (s1 === null) {
    return { state: 'absent' };
  }
  const ownerBytes = readOwnerBytes(fs, lockPath);
  const s2 = lstatOrNull(fs, lockPath);
  if (s2 === null) {
    return { state: 'changed' };
  }
  if (!sameInstance(s1, s2)) {
    return { state: 'changed' };
  }
  if (ownerBytes === null) {
    return { state: 'ambiguous' };
  }
  const owner = parseLockOwner(ownerBytes);
  if (owner === null) {
    return { state: 'ambiguous' };
  }
  return {
    state: 'present',
    stats: { dev: s1.dev, ino: s1.ino },
    ownerBytes,
    owner,
    instance: {
      dev: s1.dev,
      ino: s1.ino,
      nonce: owner.nonce,
      ownerBytesDigest: sha256Bytes(ownerBytes),
    },
  };
}

interface MutexMeta {
  dev: bigint;
  ino: bigint;
  nonce: string;
  ownerBytesDigest: Hash;
}

function releaseMutexInstance(
  fs: FsOps,
  paths: LockPaths,
  meta: MutexMeta,
): 'released' | 'lock-lost' | 'lock-violation' {
  const expected = {
    dev: meta.dev,
    ino: meta.ino,
    nonce: meta.nonce,
    ownerBytesDigest: meta.ownerBytesDigest,
  };
  if (!verifyInstance(fs, paths.mutexPath, expected)) {
    return 'lock-lost';
  }
  const released = paths.releasedMutex(meta.nonce);
  try {
    fs.rename(paths.mutexPath, released);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return 'lock-lost';
    }
    return 'lock-lost';
  }
  const moved = lstatOrNull(fs, released);
  if (moved === null || !verifyInstance(fs, released, expected)) {
    // Attempt to restore if the lock path is absent.
    if (lstatOrNull(fs, paths.mutexPath) === null) {
      try {
        fs.rename(released, paths.mutexPath);
      } catch {
        // ignore restore failure; violation is reported
      }
    }
    return 'lock-violation';
  }
  try {
    fs.rm(released, { recursive: true, force: true });
  } catch {
    // best effort delete; GC removes leftover released dirs
  }
  return 'released';
}

function jitterDelay(): number {
  return 10 + Math.floor(Math.random() * 41);
}

async function waitForRetry(
  ctx: LockContext,
  started: number,
  failure: LockFailure,
): Promise<void> {
  const elapsed = ctx.readers.now().getTime() - started;
  if (elapsed >= ctx.timeoutMs) {
    throw new LockAcquisitionError(failure);
  }
  const remaining = ctx.timeoutMs - elapsed;
  const delay = Math.min(jitterDelay(), Math.max(1, remaining));
  await ctx.readers.sleep(delay);
  if (ctx.readers.now().getTime() - started >= ctx.timeoutMs) {
    throw new LockAcquisitionError(failure);
  }
}

function cleanupDirBestEffort(fs: FsOps, dir: string | undefined): void {
  if (dir === undefined) {
    return;
  }
  try {
    fs.rm(dir, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

function cleanupAttempt(
  fs: FsOps,
  tempLock: string | undefined,
  tempMutex: string | undefined,
): void {
  cleanupDirBestEffort(fs, tempLock);
  cleanupDirBestEffort(fs, tempMutex);
}

export function gcLeftoverLockDirs(ctx: LockContext, base: string, nowMs?: number): string[] {
  const parent = path.dirname(base);
  const name = path.basename(base);
  const prefixes = [
    `${name}.lock.tmp-`,
    `${name}.lock.stale-`,
    `${name}.lock.released-`,
    `${name}.lock.forced-`,
    `${name}.mutex.tmp-`,
    `${name}.mutex.released-`,
    `${name}.mutex.forced-`,
  ];
  const now = nowMs ?? ctx.readers.now().getTime();
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = ctx.fs.readdir(parent);
  } catch {
    return removed;
  }
  for (const entry of entries) {
    if (!prefixes.some((prefix) => entry.startsWith(prefix))) {
      continue;
    }
    const target = path.join(parent, entry);
    try {
      const stats = ctx.fs.lstat(target);
      const mtimeMs = Number(stats.mtimeMs);
      if (now - mtimeMs > LEFTOVER_MAX_AGE_MS) {
        ctx.fs.rm(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {
      // A racing GC or disappearance is harmless.
    }
  }
  return removed;
}

interface MutexAcquisitionState {
  tempPath: string | undefined;
  nonce: string | undefined;
  meta: MutexMeta | undefined;
  held: boolean;
}

export async function acquireLock(base: string, ctx: LockContext): Promise<LockHandle> {
  const key = path.resolve(base);
  if (heldLockKeys.has(key)) {
    throw new LockAcquisitionError('lock-reentrant');
  }
  if (heldLockKeys.size > 0) {
    throw new TwoLocksError();
  }
  const probe = ensureFilesystemProbe({
    stateRoot: ctx.stateRoot,
    fs: ctx.fs,
    now: ctx.readers.now(),
  });
  if (!probe.ok) {
    throw new LockAcquisitionError('lock-fs-error', probe.message);
  }
  gcLeftoverLockDirs(ctx, base);

  const paths = lockPaths(base);
  const started = ctx.readers.now().getTime();
  const nonce = randomHex(16);
  const createdAt = ctx.readers.now().toISOString();
  let tempLock: string | undefined = paths.tmpLock(nonce);
  let lockMeta: { dev: bigint; ino: bigint; nonce: string; ownerBytesDigest: Hash } | undefined;
  let lockOwner: LockOwner | undefined;
  const mutex: MutexAcquisitionState = {
    tempPath: undefined,
    nonce: undefined,
    meta: undefined,
    held: false,
  };
  let takeover: LockTakeover | undefined;
  const hooks = ctx.hooks;

  const releaseHeldMutex = (): 'released' | 'lock-lost' | 'lock-violation' => {
    if (!mutex.held || mutex.meta === undefined) {
      return 'released';
    }
    const result = releaseMutexInstance(ctx.fs, paths, mutex.meta);
    mutex.held = false;
    if (result !== 'released') {
      recordStoreFailure(
        ctx.stateRoot,
        'lock-lost',
        path.basename(base),
        ctx.readers.now().toISOString(),
      );
    }
    return result;
  };

  try {
    const createdLock = createOwnerDir(ctx.fs, tempLock, ctx.readers, nonce, createdAt);
    lockOwner = createdLock.owner;
    lockMeta = {
      dev: createdLock.stats.dev,
      ino: createdLock.stats.ino,
      nonce,
      ownerBytesDigest: sha256Bytes(createdLock.ownerBytes),
    };

    for (;;) {
      if (ctx.readers.now().getTime() - started >= ctx.timeoutMs && !mutex.held) {
        throw new LockAcquisitionError('lock-held');
      }
      // Step 2: take M.
      let acquiredMutex = false;
      while (!acquiredMutex) {
        if (mutex.tempPath === undefined) {
          mutex.nonce = randomHex(16);
          mutex.tempPath = paths.tmpMutex(mutex.nonce);
          createOwnerDir(
            ctx.fs,
            mutex.tempPath,
            ctx.readers,
            mutex.nonce,
            ctx.readers.now().toISOString(),
          );
        }
        if (mutex.nonce === undefined) {
          throw new LockAcquisitionError('lock-fs-error', 'mutex temp nonce missing');
        }
        const mutexTempNonce = mutex.nonce;
        const tempStats = ctx.fs.lstat(mutex.tempPath);
        const tempOwnerBytes = readOwnerBytes(ctx.fs, mutex.tempPath);
        if (tempOwnerBytes === null) {
          throw new LockAcquisitionError('lock-fs-error', 'mutex temp owner missing');
        }
        try {
          ctx.fs.rename(mutex.tempPath, paths.mutexPath);
          mutex.meta = {
            dev: tempStats.dev,
            ino: tempStats.ino,
            nonce: mutexTempNonce,
            ownerBytesDigest: sha256Bytes(tempOwnerBytes),
          };
          mutex.held = true;
          mutex.tempPath = undefined;
          acquiredMutex = true;
        } catch (error) {
          const code = errorCode(error);
          if (code !== 'EEXIST' && code !== 'ENOTEMPTY') {
            throw new LockAcquisitionError('lock-fs-error', `mutex rename: ${String(code)}`);
          }
          await hooks?.onMutexBusy?.({
            base,
            pid: ctx.readers.self().pid,
            nonce,
          });
          const inspected = inspectLockPath(ctx.fs, paths.mutexPath);
          if (inspected.state === 'absent' || inspected.state === 'changed') {
            continue;
          }
          if (inspected.state === 'ambiguous') {
            throw new LockAcquisitionError('lock-mutex-blocked');
          }
          const self = ctx.readers.self();
          const liveness = ownerLiveness(inspected.owner, ctx.readers);
          if (liveness === 'live') {
            if (inspected.owner.pid === self.pid) {
              throw new LockAcquisitionError('lock-reentrant');
            }
            await waitForRetry(ctx, started, 'lock-held');
            continue;
          }
          if (liveness === 'foreign') {
            throw new LockAcquisitionError('lock-held-foreign');
          }
          // dead, pid-reused or ambiguous: M is never taken over automatically.
          throw new LockAcquisitionError('lock-mutex-blocked');
        }
      }
      await hooks?.afterMutexAcquired?.({
        base,
        pid: ctx.readers.self().pid,
        nonce,
      });

      // Step 3: S1 inspect P while holding M.
      let action: 'create' | 'retry' = 'retry';
      for (;;) {
        const inspected = inspectLockPath(ctx.fs, paths.lockPath);
        if (inspected.state === 'absent') {
          action = 'create';
          break;
        }
        if (inspected.state === 'changed') {
          if (ctx.readers.now().getTime() - started >= ctx.timeoutMs) {
            throw new LockAcquisitionError('lock-held');
          }
          continue;
        }
        if (inspected.state === 'ambiguous') {
          releaseHeldMutex();
          throw new LockAcquisitionError('lock-ambiguous');
        }
        const liveness = ownerLiveness(inspected.owner, ctx.readers);
        await hooks?.afterInspect?.({
          base,
          pid: ctx.readers.self().pid,
          nonce,
          instance: inspected.instance,
          owner: inspected.owner,
          liveness,
        });
        const self = ctx.readers.self();
        if (liveness === 'live') {
          const selfReentrant = inspected.owner.pid === self.pid;
          releaseHeldMutex();
          if (selfReentrant) {
            throw new LockAcquisitionError('lock-reentrant');
          }
          await waitForRetry(ctx, started, 'lock-held');
          action = 'retry';
          break;
        }
        if (liveness === 'foreign') {
          releaseHeldMutex();
          throw new LockAcquisitionError('lock-held-foreign');
        }
        if (liveness === 'ambiguous') {
          releaseHeldMutex();
          throw new LockAcquisitionError('lock-ambiguous');
        }
        // dead or pid-reused -> step 4 (takeover, still holding M).
        const instance = inspected.instance;
        const originalOwner = inspected.owner;

        // S2: revalidate immediately before takeover.
        const mutexStillOurs =
          mutex.meta !== undefined &&
          verifyInstance(ctx.fs, paths.mutexPath, mutex.meta);
        if (!mutexStillOurs) {
          mutex.held = false;
          recordStoreFailure(
            ctx.stateRoot,
            'lock-lost',
            path.basename(base),
            ctx.readers.now().toISOString(),
          );
          action = 'retry';
          break;
        }
        const pNow = lstatOrNull(ctx.fs, paths.lockPath);
        if (pNow === null || !sameInstance(pNow, instance)) {
          releaseHeldMutex();
          action = 'retry';
          break;
        }
        const ownerBytesNow = readOwnerBytes(ctx.fs, paths.lockPath);
        if (
          ownerBytesNow === null ||
          sha256Bytes(ownerBytesNow) !== instance.ownerBytesDigest
        ) {
          releaseHeldMutex();
          action = 'retry';
          break;
        }
        const ownerNow = parseLockOwner(ownerBytesNow);
        if (ownerNow === null) {
          releaseHeldMutex();
          action = 'retry';
          break;
        }
        const livenessNow = ownerLiveness(ownerNow, ctx.readers);
        if (livenessNow !== 'dead' && livenessNow !== 'pid-reused') {
          releaseHeldMutex();
          action = 'retry';
          break;
        }
        await hooks?.afterRevalidate?.({
          base,
          pid: ctx.readers.self().pid,
          nonce,
          instance,
          owner: originalOwner,
          liveness: livenessNow,
        });

        // S3: move the instance.
        const staleNonce = randomHex(16);
        const stalePath = paths.staleLock(staleNonce);
        try {
          ctx.fs.rename(paths.lockPath, stalePath);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') {
            action = 'create';
            break;
          }
          releaseHeldMutex();
          throw new LockAcquisitionError('lock-fs-error', `takeover rename: ${String(code)}`);
        }
        await hooks?.afterStealRename?.({
          base,
          pid: ctx.readers.self().pid,
          nonce,
          instance,
          owner: originalOwner,
          liveness: livenessNow,
          stalePath,
        });

        // S4: verify what was moved.
        const staleStats = lstatOrNull(ctx.fs, stalePath);
        const staleOwnerBytes = staleStats === null ? null : readOwnerBytes(ctx.fs, stalePath);
        const staleOwner = staleOwnerBytes === null ? null : parseLockOwner(staleOwnerBytes);
        const movedCorrectly =
          staleStats !== null &&
          sameInstance(staleStats, instance) &&
          staleOwner !== null &&
          staleOwner.nonce === instance.nonce;
        if (!movedCorrectly) {
          // Attempt to restore the moved instance if P is absent.
          if (lstatOrNull(ctx.fs, paths.lockPath) === null) {
            try {
              ctx.fs.rename(stalePath, paths.lockPath);
            } catch {
              // ignore: P is not absent or restore failed
            }
          }
          recordStoreFailure(
            ctx.stateRoot,
            'lock-takeover-conflict',
            path.basename(base),
            ctx.readers.now().toISOString(),
          );
          releaseHeldMutex();
          throw new LockAcquisitionError('lock-takeover-conflict');
        }
        await hooks?.afterStealVerify?.({
          base,
          pid: ctx.readers.self().pid,
          nonce,
          instance,
          owner: originalOwner,
          liveness: livenessNow,
          stalePath,
        });

        const ageMs = Math.max(
          0,
          ctx.readers.now().getTime() - Date.parse(originalOwner.createdAt),
        );
        takeover = {
          reason: livenessNow === 'pid-reused' ? 'pid-reused' : 'owner-dead',
          ownerAgeMs: ageMs,
        };
        action = 'create';
        break;
      }

      if (action === 'retry') {
        continue;
      }

      // Step 5: create P under M.
      if (
        mutex.meta === undefined ||
        !verifyInstance(ctx.fs, paths.mutexPath, mutex.meta)
      ) {
        mutex.held = false;
        throw new LockAcquisitionError('lock-ownership-unverified');
      }
      if (tempLock === undefined || lockMeta === undefined || lockOwner === undefined) {
        throw new LockAcquisitionError('lock-fs-error', 'missing temp lock');
      }
      try {
        ctx.fs.rename(tempLock, paths.lockPath);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'EEXIST' || code === 'ENOTEMPTY') {
          releaseHeldMutex();
          continue;
        }
        releaseHeldMutex();
        throw new LockAcquisitionError('lock-fs-error', `lock rename: ${String(code)}`);
      }
      tempLock = undefined;
      const acquiredInstance: LockInstance = {
        dev: lockMeta.dev,
        ino: lockMeta.ino,
        nonce: lockMeta.nonce,
        ownerBytesDigest: lockMeta.ownerBytesDigest,
      };
      await hooks?.afterAcquireRename?.({
        base,
        pid: ctx.readers.self().pid,
        nonce,
        instance: acquiredInstance,
        owner: lockOwner,
        takeover,
      });

      // Step 6: verify ownership after acquisition.
      const ownershipOk = verifyInstance(ctx.fs, paths.lockPath, {
        dev: lockMeta.dev,
        ino: lockMeta.ino,
        nonce: lockMeta.nonce,
        ownerBytesDigest: lockMeta.ownerBytesDigest,
      });
      if (!ownershipOk) {
        releaseHeldMutex();
        throw new LockAcquisitionError('lock-ownership-unverified');
      }

      // Step 7: release M.
      const mutexRelease = releaseHeldMutex();
      const mutexLockLost = mutexRelease !== 'released';

      const handle: LockHandle = {
        base,
        lockPath: paths.lockPath,
        owner: lockOwner,
        instance: acquiredInstance,
        key,
      };
      if (takeover !== undefined) {
        handle.takeover = takeover;
      }
      if (mutexLockLost) {
        handle.mutexLockLost = true;
      }
      heldLockKeys.add(key);
      return handle;
    }
  } catch (error) {
    releaseHeldMutex();
    cleanupAttempt(ctx.fs, tempLock, mutex.tempPath);
    if (error instanceof LockAcquisitionError || error instanceof TwoLocksError) {
      throw error;
    }
    throw new LockAcquisitionError('lock-fs-error', error instanceof Error ? error.message : undefined);
  }
}

export interface ReleaseResult {
  released: boolean;
  violation?: LockViolation;
}

export async function releaseLock(
  handle: LockHandle,
  ctx: Pick<LockContext, 'fs' | 'readers' | 'hooks'> & { stateRoot?: string },
): Promise<ReleaseResult> {
  const paths = lockPaths(handle.base);
  try {
    await ctx.hooks?.beforeRelease?.({
      base: handle.base,
      pid: ctx.readers.self().pid,
      nonce: handle.owner.nonce,
      instance: handle.instance,
      owner: handle.owner,
      handle,
    });
    const expected = {
      dev: handle.instance.dev,
      ino: handle.instance.ino,
      nonce: handle.instance.nonce,
      ownerBytesDigest: handle.instance.ownerBytesDigest,
    };
    if (!verifyInstance(ctx.fs, paths.lockPath, expected)) {
      return { released: false, violation: 'lock-lost' };
    }
    const releasedPath = paths.releasedLock(handle.owner.nonce);
    try {
      ctx.fs.rename(paths.lockPath, releasedPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return { released: false, violation: 'lock-lost' };
      }
      return { released: false, violation: 'lock-lost' };
    }
    if (!verifyInstance(ctx.fs, releasedPath, expected)) {
      if (lstatOrNull(ctx.fs, paths.lockPath) === null) {
        try {
          ctx.fs.rename(releasedPath, paths.lockPath);
        } catch {
          // ignore restore failure
        }
      }
      return { released: false, violation: 'lock-violation' };
    }
    try {
      ctx.fs.rm(releasedPath, { recursive: true, force: true });
    } catch {
      // best effort delete; leftover GC cleans it
    }
    return { released: true };
  } finally {
    heldLockKeys.delete(handle.key);
  }
}

export function verifyLockOwnership(handle: LockHandle, fs: FsOps): boolean {
  return verifyInstance(fs, handle.lockPath, {
    dev: handle.instance.dev,
    ino: handle.instance.ino,
    nonce: handle.instance.nonce,
    ownerBytesDigest: handle.instance.ownerBytesDigest,
  });
}

export interface FenceBeginResult {
  ok: boolean;
  violation?: 'lock-lost';
}

export interface FenceFinishResult {
  ok: boolean;
  violation?: 'lock-violation';
}

export async function beginAppendFence(
  handle: LockHandle,
  ctx: Pick<LockContext, 'fs' | 'readers' | 'hooks'> & { stateRoot?: string; base?: string },
): Promise<FenceBeginResult> {
  await ctx.hooks?.beforeAppendWrite?.({
    base: handle.base,
    pid: ctx.readers.self().pid,
    nonce: handle.owner.nonce,
    instance: handle.instance,
    owner: handle.owner,
    handle,
  });
  if (!verifyLockOwnership(handle, ctx.fs)) {
    return { ok: false, violation: 'lock-lost' };
  }
  return { ok: true };
}

export function finishAppendFence(
  handle: LockHandle,
  ctx: { fs: FsOps; stateRoot?: string },
  fd: number,
  size0: bigint,
  bytesWritten: number,
): FenceFinishResult {
  const after = ctx.fs.fstat(fd);
  if (after.size !== size0 + BigInt(bytesWritten)) {
    return { ok: false, violation: 'lock-violation' };
  }
  if (!verifyLockOwnership(handle, ctx.fs)) {
    return { ok: false, violation: 'lock-violation' };
  }
  return { ok: true };
}

export interface ForceUnlockResult {
  forcedLock?: string;
  forcedMutex?: string;
  lockOwner: LockOwner | null;
  mutexOwner: LockOwner | null;
  lockRecordData: { reason: 'forced' };
}

export async function forceUnlock(base: string, ctx: LockContext): Promise<ForceUnlockResult> {
  const paths = lockPaths(base);
  const nonce = randomHex(16);
  const lockOwner = (() => {
    const info = readOwnerAt(ctx.fs, paths.lockPath);
    return info?.owner ?? null;
  })();
  const mutexOwner = (() => {
    const info = readOwnerAt(ctx.fs, paths.mutexPath);
    return info?.owner ?? null;
  })();
  const result: ForceUnlockResult = {
    lockOwner,
    mutexOwner,
    lockRecordData: { reason: 'forced' },
  };
  for (const [source, target, key] of [
    [paths.lockPath, paths.forcedLock(nonce), 'forcedLock'] as const,
    [paths.mutexPath, paths.forcedMutex(nonce), 'forcedMutex'] as const,
  ]) {
    if (lstatOrNull(ctx.fs, source) === null) {
      continue;
    }
    try {
      ctx.fs.rename(source, target);
      result[key] = target;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw new LockAcquisitionError('lock-fs-error', `forced rename: ${String(errorCode(error))}`);
      }
    }
  }
  return result;
}

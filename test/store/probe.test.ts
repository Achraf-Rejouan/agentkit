import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TracingFsOps, realFsOps, type FsOps } from '../../src/store/fsops.js';
import { LockAcquisitionError, acquireLock, resetHeldLocksForTests } from '../../src/store/lock.js';
import {
  PROBE_MESSAGE_FAIL,
  PROBE_MESSAGE_OK,
  ensureFilesystemProbe,
  runFilesystemProbe,
} from '../../src/store/probe.js';
import { makeLockFixture } from '../helpers/lock-helpers.js';

function failingShim(kind: 'rename-succeeds' | 'inode-changes' | 'mkdir-no-eexist' | 'stale-lstat'): FsOps {
  if (kind === 'rename-succeeds') {
    return {
      ...realFsOps,
      rename: (oldPath, newPath) => {
        try {
          const dest = realFsOps.lstat(newPath);
          if (dest.isDirectory() && realFsOps.readdir(newPath).length > 0) {
            realFsOps.rm(newPath, { recursive: true, force: true });
          }
        } catch {
          // dest absent
        }
        realFsOps.rename(oldPath, newPath);
      },
    };
  }
  if (kind === 'inode-changes') {
    const changed = new Map<string, bigint>();
    return {
      ...realFsOps,
      lstat: (target) => {
        const stats = realFsOps.lstat(target);
        const ino = changed.get(target);
        if (ino === undefined) {
          return stats;
        }
        return { ...stats, ino };
      },
      rename: (oldPath, newPath) => {
        const before = realFsOps.lstat(oldPath);
        realFsOps.rename(oldPath, newPath);
        changed.set(newPath, before.ino + 1n);
      },
    };
  }
  if (kind === 'mkdir-no-eexist') {
    return {
      ...realFsOps,
      mkdir: (target, mode) => {
        if (existsSync(target)) {
          return;
        }
        realFsOps.mkdir(target, mode);
      },
    };
  }
  const hidden = new Set<string>();
  return {
    ...realFsOps,
    lstat: (target) => {
      if (hidden.has(target)) {
        const error = new Error('ENOENT injected') as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      }
      return realFsOps.lstat(target);
    },
    rename: (oldPath, newPath) => {
      realFsOps.rename(oldPath, newPath);
      hidden.add(newPath);
    },
  };
}

describe('filesystem probe (spec §6.4.3 step 0, T-LOCK-12)', () => {
  it('passes on the CI filesystem and reports the success message', () => {
    const fx = makeLockFixture('probe-pass-');
    const result = runFilesystemProbe(fx.stateRoot, realFsOps, new Date('2026-01-01T00:00:00.000Z'));
    expect(result.ok).toBe(true);
    expect(result.message).toBe(PROBE_MESSAGE_OK);
    expect(result.checkedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it.each([
    ['rename onto non-empty succeeds', 'rename-succeeds'],
    ['inode changes across rename', 'inode-changes'],
    ['mkdir on existing does not fail EEXIST', 'mkdir-no-eexist'],
    ['lstat does not reflect rename immediately', 'stale-lstat'],
  ] as const)('fails when %s', (_label, kind) => {
    const fx = makeLockFixture(`probe-fail-${kind}-`);
    const result = runFilesystemProbe(fx.stateRoot, failingShim(kind), new Date('2026-01-01T00:00:00.000Z'));
    expect(result.ok).toBe(false);
    expect(result.message).toBe(PROBE_MESSAGE_FAIL);
  });

  it('caches the result for 24h and reruns after expiry', () => {
    const fx = makeLockFixture('probe-cache-');
    const t0 = new Date('2026-01-01T00:00:00.000Z');
    const first = ensureFilesystemProbe({ stateRoot: fx.stateRoot, fs: realFsOps, now: t0 });
    expect(first.ok).toBe(true);
    const cachePath = path.join(fx.stateRoot, 'fs-probe.json');
    expect(existsSync(cachePath)).toBe(true);
    expect(JSON.parse(readFileSync(cachePath, 'utf8')).checkedAt).toBe(t0.toISOString());
    const t1 = new Date(t0.getTime() + 23 * 60 * 60 * 1000);
    const cached = ensureFilesystemProbe({ stateRoot: fx.stateRoot, fs: realFsOps, now: t1 });
    expect(cached.checkedAt).toBe(t0.toISOString());
    const t2 = new Date(t0.getTime() + 24 * 60 * 60 * 1000 + 1);
    const refreshed = ensureFilesystemProbe({ stateRoot: fx.stateRoot, fs: realFsOps, now: t2 });
    expect(refreshed.checkedAt).toBe(t2.toISOString());
  });

  it('aborts every acquisition with lock-fs-error and enters no critical section when the probe fails', async () => {
    const fx = makeLockFixture('probe-abort-');
    const tracing = new TracingFsOps(failingShim('inode-changes'));
    const ctx = { ...fx.ctx, fs: tracing, timeoutMs: 100 };
    let error: unknown;
    try {
      await acquireLock(fx.base, ctx);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LockAcquisitionError);
    expect((error as LockAcquisitionError).failure).toBe('lock-fs-error');
    expect(error instanceof LockAcquisitionError && error.message).toContain(PROBE_MESSAGE_FAIL);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    expect(tracing.entries.some((entry) => entry.paths.some((p) => p === fx.paths.lockPath || p === fx.paths.mutexPath))).toBe(false);
  });

  it('T-LOCK-12: a cached failure keeps aborting acquisitions; a fresh state root works with real semantics', async () => {
    const fx = makeLockFixture('probe-cached-fail-');
    const failed = ensureFilesystemProbe({
      stateRoot: fx.stateRoot,
      fs: failingShim('rename-succeeds'),
      now: new Date(),
    });
    expect(failed.ok).toBe(false);
    // Now use real fs: cached failure must still abort.
    let error: unknown;
    try {
      await acquireLock(fx.base, { ...fx.ctx, fs: realFsOps, timeoutMs: 100 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LockAcquisitionError);
    expect((error as LockAcquisitionError).failure).toBe('lock-fs-error');
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    // Fresh state root with real fs passes and acquires.
    const fx2 = makeLockFixture('probe-fresh-ok-');
    const handle = await acquireLock(fx2.base, { ...fx2.ctx, timeoutMs: 100 });
    expect(handle.owner.pid).toBe(process.pid);
    resetHeldLocksForTests();
  });
});

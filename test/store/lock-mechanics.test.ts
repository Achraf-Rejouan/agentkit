import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TracingFsOps, realFsOps } from '../../src/store/fsops.js';
import { readStoreFailureFlags } from '../../src/store/flags.js';
import {
  CLI_LOCK_TIMEOUT_MS,
  HOOK_LOCK_TIMEOUT_MS,
  LockAcquisitionError,
  TwoLocksError,
  acquireLock,
  beginAppendFence,
  finishAppendFence,
  forceUnlock,
  gcLeftoverLockDirs,
  lockPaths,
  releaseLock,
  resetHeldLocksForTests,
  verifyLockOwnership,
  type LockHandle,
} from '../../src/store/lock.js';
import { createRealReaders } from '../../src/store/process.js';
import {
  ChildPool,
  forceKill,
  makeTempDir,
  makeTempRepo,
} from '../helpers/harness.js';
import {
  makeLockFixture,
  makeOwnerForPid,
  readOwnerFile,
  writeRawLockDir,
} from '../helpers/lock-helpers.js';

const pools: ChildPool[] = [];
function newPool(): ChildPool {
  const pool = new ChildPool();
  pools.push(pool);
  return pool;
}

const handles: Array<{ handle: LockHandle; ctx: Parameters<typeof releaseLock>[1] }> = [];

afterEach(async () => {
  for (const item of handles.splice(0)) {
    await releaseLock(item.handle, item.ctx);
  }
  for (const pool of pools.splice(0)) {
    await pool.killAll();
  }
  resetHeldLocksForTests();
});

async function expectFailure(promise: Promise<unknown>, code: string): Promise<LockAcquisitionError> {
  let captured: unknown;
  try {
    await promise;
  } catch (error) {
    captured = error;
  }
  expect(captured).toBeInstanceOf(LockAcquisitionError);
  expect((captured as LockAcquisitionError).failure).toBe(code);
  return captured as LockAcquisitionError;
}

describe('LockHooks are unreachable outside the store test seam (spec §15.2, D2)', () => {
  it('references LockHooks only in src/store/lock.ts and never reads env vars for hooks', () => {
    const root = path.join(process.cwd(), 'src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          files.push(path.relative(process.cwd(), full));
        }
      }
    };
    walk(root);
    const referencing = files.filter((file) => {
      const text = readFileSync(path.join(process.cwd(), file), 'utf8');
      return /LockHooks|LockHookContext/.test(text);
    });
    expect(referencing).toEqual(['src/store/lock.ts']);
    expect(readFileSync(path.join(process.cwd(), 'src/store/lock.ts'), 'utf8')).not.toMatch(/process\.env/);
  });
});

describe('lock path names and constants (spec §6.4.1, §6.4.2)', () => {
  it('uses the spec private names and timeouts', () => {
    const paths = lockPaths('/state/streams/s');
    expect(paths.lockPath).toBe('/state/streams/s.lock');
    expect(paths.mutexPath).toBe('/state/streams/s.mutex');
    expect(paths.tmpLock('n')).toBe('/state/streams/s.lock.tmp-n');
    expect(paths.staleLock('n')).toBe('/state/streams/s.lock.stale-n');
    expect(paths.releasedLock('n')).toBe('/state/streams/s.lock.released-n');
    expect(paths.tmpMutex('n')).toBe('/state/streams/s.mutex.tmp-n');
    expect(paths.releasedMutex('n')).toBe('/state/streams/s.mutex.released-n');
    expect(paths.forcedLock('n')).toBe('/state/streams/s.lock.forced-n');
    expect(paths.forcedMutex('n')).toBe('/state/streams/s.mutex.forced-n');
    expect(HOOK_LOCK_TIMEOUT_MS).toBe(250);
    expect(CLI_LOCK_TIMEOUT_MS).toBe(5000);
  });
});

describe('atomic owner records and permissions', () => {
  it('creates P and M from complete temp directories with 0700/0600 and no leftovers after release', async () => {
    const tracing = new TracingFsOps(realFsOps);
    const fx = makeLockFixture('lock-atomic-', { fs: tracing });
    const seen: Array<{ mutexExists: boolean; lockExists: boolean; tempLockExists: boolean }> = [];
    const handle = await acquireLock(fx.base, {
      ...fx.ctx,
      hooks: {
        afterMutexAcquired: () => {
          const entries = readdirSync(path.dirname(fx.base));
          seen.push({
            mutexExists: existsSync(fx.paths.mutexPath),
            lockExists: existsSync(fx.paths.lockPath),
            tempLockExists: entries.some((e) => e.startsWith('session.lock.tmp-')),
          });
        },
      },
    });
    handles.push({ handle, ctx: fx.ctx });
    expect(seen).toEqual([{ mutexExists: true, lockExists: false, tempLockExists: true }]);
    const lockStat = lstatSync(fx.paths.lockPath);
    expect(lockStat.mode & 0o777).toBe(0o700);
    const ownerPath = path.join(fx.paths.lockPath, 'owner.json');
    const ownerStat = lstatSync(ownerPath);
    expect(ownerStat.mode & 0o777).toBe(0o600);
    const owner = readOwnerFile(fx.paths.lockPath);
    expect(owner.pid).toBe(process.pid);
    expect(owner.host).toBe(createRealReaders().self().host);
    expect(owner.nonce).toBe(handle.owner.nonce);
    expect(owner.identity).not.toBeNull();
    expect(readdirSync(path.dirname(fx.base)).filter((e) => e.includes('.tmp-') || e.includes('.released-'))).toEqual([]);

    const start = tracing.entries.length;
    const release = await releaseLock(handle, fx.ctx);
    expect(release).toEqual({ released: true });
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(readdirSync(path.dirname(fx.base)).filter((e) => e.includes('.released-'))).toEqual([]);
    const releaseOps = tracing.entries.slice(start).filter((e) => e.paths.some((p) => p.includes('session')));
    expect(releaseOps.some((e) => e.op === 'rename' && e.paths[0] === fx.paths.lockPath && e.paths[1]!.startsWith(fx.paths.lockPath + '.released-'))).toBe(true);
    expect(releaseOps.some((e) => e.op === 'rm' && e.paths[0]!.startsWith(fx.paths.lockPath + '.released-'))).toBe(true);
    expect(releaseOps.some((e) => e.paths.some((p) => p === fx.paths.mutexPath))).toBe(false);
  });

  it('rejects re-entrancy and two lock names per process', async () => {
    const fx1 = makeLockFixture('lock-two-1-', { baseName: 'one' });
    const fx2 = makeLockFixture('lock-two-2-', { baseName: 'two' });
    const handle = await acquireLock(fx1.base, fx1.ctx);
    handles.push({ handle, ctx: fx1.ctx });
    await expectFailure(acquireLock(fx1.base, fx1.ctx), 'lock-reentrant');
    let two: unknown;
    try {
      await acquireLock(fx2.base, fx2.ctx);
    } catch (error) {
      two = error;
    }
    expect(two).toBeInstanceOf(TwoLocksError);
    expect((two as TwoLocksError).code).toBe('lock-two-names');
    await releaseLock(handle, fx1.ctx);
    handles.length = 0;
    const second = await acquireLock(fx2.base, fx2.ctx);
    handles.push({ handle: second, ctx: fx2.ctx });
    expect((await releaseLock(second, fx2.ctx)).released).toBe(true);
    handles.length = 0;
  });

  it('a crash between temp creation and rename leaves neither P nor M; GC removes old leftovers only', async () => {
    const fx = makeLockFixture('lock-gc-');
    const parent = path.dirname(fx.base);
    const old = new Date(Date.now() - 120_000);
    const prefixes = ['tmp-', 'stale-', 'released-', 'forced-'];
    const oldDirs: string[] = [];
    for (const p of prefixes) {
      const lockLeft = path.join(parent, `session.lock.${p}old`);
      mkdirSync(lockLeft);
      writeFileSync(path.join(lockLeft, 'owner.json'), '{}');
      oldDirs.push(lockLeft);
    }
    for (const p of ['tmp-', 'released-', 'forced-']) {
      const mutexLeft = path.join(parent, `session.mutex.${p}old`);
      mkdirSync(mutexLeft);
      oldDirs.push(mutexLeft);
    }
    const fresh = path.join(parent, 'session.lock.tmp-fresh');
    mkdirSync(fresh);
    for (const dir of oldDirs) {
      utimesSync(dir, old, old);
    }
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    const removed = gcLeftoverLockDirs(fx.ctx, fx.base);
    expect(removed.sort()).toEqual(oldDirs.sort());
    for (const dir of oldDirs) {
      expect(existsSync(dir)).toBe(false);
    }
    expect(existsSync(fresh)).toBe(true);
    const handle = await acquireLock(fx.base, fx.ctx);
    handles.push({ handle, ctx: fx.ctx });
    await releaseLock(handle, fx.ctx);
    handles.length = 0;
  });

  it('forceUnlock renames P and M to forced dirs and captures their owners', async () => {
    const fx = makeLockFixture('lock-force-');
    const ownerBytes = makeOwnerForPid({ pid: process.pid, nonce: 'locked' }).bytes;
    writeRawLockDir(fx.paths.lockPath, ownerBytes);
    writeRawLockDir(fx.paths.mutexPath, ownerBytes);
    const result = await forceUnlock(fx.base, fx.ctx);
    expect(result.lockOwner?.nonce).toBe('locked');
    expect(result.mutexOwner?.nonce).toBe('locked');
    expect(result.lockRecordData).toEqual({ reason: 'forced' });
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    expect(result.forcedLock !== undefined && existsSync(result.forcedLock)).toBe(true);
    expect(result.forcedMutex !== undefined && existsSync(result.forcedMutex)).toBe(true);
    const handle = await acquireLock(fx.base, fx.ctx);
    handles.push({ handle, ctx: fx.ctx });
    await releaseLock(handle, fx.ctx);
    handles.length = 0;
  });
});

describe('ownerLiveness acquisition failures (spec §6.4.2, §6.4.3)', () => {
  it('T-LOCK-5: never steals from a live same-host owner even with a backdated createdAt', async () => {
    const pool = newPool();
    const holder = pool.spawn('hang');
    await holder.waitForHook('forever');
    const fx = makeLockFixture('lock-live-', { timeoutMs: 200 });
    const info = makeOwnerForPid({
      pid: holder.child.pid!,
      nonce: 'live-owner',
      createdAt: '2000-01-01T00:00:00.000Z',
    });
    writeRawLockDir(fx.paths.lockPath, info.bytes);
    const before = realFsOps.lstat(fx.paths.lockPath);
    await expectFailure(acquireLock(fx.base, fx.ctx), 'lock-held');
    const after = realFsOps.lstat(fx.paths.lockPath);
    expect(after.dev).toBe(before.dev);
    expect(after.ino).toBe(before.ino);
    expect(readOwnerFile(fx.paths.lockPath).nonce).toBe('live-owner');
    expect(readFileSync(path.join(fx.paths.lockPath, 'owner.json'))).toEqual(info.bytes);
    expect(readdirSync(path.dirname(fx.base)).filter((e) => e.includes('.stale-'))).toEqual([]);
  });

  it('fails without stealing for foreign host, foreign pidNs, missing/invalid owner, and ambiguous identity', async () => {
    const pool = newPool();
    const live = pool.spawn('hang');
    await live.waitForHook('forever');
    const cases: Array<{ name: string; code: string; setup: (dir: string) => void }> = [
      {
        name: 'foreign host',
        code: 'lock-held-foreign',
        setup: (dir) => writeRawLockDir(dir, makeOwnerForPid({ pid: 123, host: 'other-host', nonce: 'n' }).bytes),
      },
      {
        name: 'foreign pidNs',
        code: 'lock-held-foreign',
        setup: (dir) => writeRawLockDir(dir, makeOwnerForPid({ pid: 123, pidNs: 'pid:[999]', nonce: 'n' }).bytes),
      },
      {
        name: 'missing owner.json',
        code: 'lock-ambiguous',
        setup: (dir) => mkdirSync(dir, { mode: 0o700 }),
      },
      {
        name: 'unparseable owner.json',
        code: 'lock-ambiguous',
        setup: (dir) => writeRawLockDir(dir, Buffer.from('{not json')),
      },
      {
        name: 'schema-invalid owner.json',
        code: 'lock-ambiguous',
        setup: (dir) => writeRawLockDir(dir, Buffer.from(JSON.stringify({ pid: 1 }))),
      },
      {
        name: 'null identity with live pid',
        code: 'lock-ambiguous',
        setup: (dir) => writeRawLockDir(dir, makeOwnerForPid({ pid: live.child.pid!, identity: null, nonce: 'n' }).bytes),
      },
    ];
    for (const c of cases) {
      const fx = makeLockFixture(`lock-fail-${c.name.replace(/\W+/g, '-')}-`, { timeoutMs: 100 });
      c.setup(fx.paths.lockPath);
      const before = realFsOps.lstat(fx.paths.lockPath);
      await expectFailure(acquireLock(fx.base, fx.ctx), c.code);
      const after = realFsOps.lstat(fx.paths.lockPath);
      expect(after.ino, c.name).toBe(before.ino);
      expect(existsSync(fx.paths.mutexPath)).toBe(false);
    }
  });

  it('classifies pid-reused on Linux via injected readers and takes over the lock', async () => {
    const fx = makeLockFixture('lock-reused-');
    const owner = makeOwnerForPid({
      pid: process.pid,
      nonce: 'reused',
      identity: { kind: 'linux', bootId: 'old-boot', startTicks: '1' },
    });
    writeRawLockDir(fx.paths.lockPath, owner.bytes);
    const real = createRealReaders();
    const self = real.self();
    const readers = {
      ...real,
      self: () => ({ ...self, pid: 424242 }),
      platform: () => 'linux' as const,
      kill0: () => 'exists' as const,
      readIdentity: () => ({ kind: 'linux' as const, bootId: 'new-boot', startTicks: '2' }),
    };
    const handle = await acquireLock(fx.base, { ...fx.ctx, readers });
    handles.push({ handle, ctx: { ...fx.ctx, readers } });
    expect(handle.takeover?.reason).toBe('pid-reused');
    expect(handle.takeover?.ownerAgeMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(handle.takeover)).not.toContain(String(process.pid));
    expect(readStoreFailureFlags(fx.stateRoot)).toEqual([]);
  });

  it('never takes over a dead, foreign, ambiguous or reused mutex', async () => {
    const pool = newPool();
    const dead = pool.spawn('hang');
    await dead.waitForHook('forever');
    const deadPid = dead.child.pid!;
    forceKill(deadPid);
    await dead.waitForExit();
    for (const [label, code, make] of [
      ['dead', 'lock-mutex-blocked', () => makeOwnerForPid({ pid: deadPid, nonce: 'm' }).bytes],
      ['foreign', 'lock-held-foreign', () => makeOwnerForPid({ pid: process.pid, host: 'far', nonce: 'm' }).bytes],
      ['ambiguous', 'lock-mutex-blocked', () => Buffer.from('not-json')],
    ] as const) {
      const fx = makeLockFixture(`lock-mutex-${label}-`, { timeoutMs: 100 });
      writeRawLockDir(fx.paths.mutexPath, make());
      await expectFailure(acquireLock(fx.base, fx.ctx), code);
      expect(existsSync(fx.paths.lockPath), label).toBe(false);
      expect(existsSync(fx.paths.mutexPath), label).toBe(true);
    }
    // pid-reused mutex
    const fx = makeLockFixture('lock-mutex-reused-');
    const info = makeOwnerForPid({
      pid: process.pid,
      nonce: 'm',
      identity: { kind: 'linux', bootId: 'old', startTicks: '1' },
    });
    writeRawLockDir(fx.paths.mutexPath, info.bytes);
    const real = createRealReaders();
    const self = real.self();
    const readers = {
      ...real,
      self: () => ({ ...self, pid: 424242 }),
      platform: () => 'linux' as const,
      kill0: () => 'exists' as const,
      readIdentity: () => ({ kind: 'linux' as const, bootId: 'new', startTicks: '2' }),
    };
    await expectFailure(acquireLock(fx.base, { ...fx.ctx, readers }), 'lock-mutex-blocked');
    expect(existsSync(fx.paths.lockPath)).toBe(false);
  });

  it('times out waiting for a live mutex owner with lock-held', async () => {
    const pool = newPool();
    const holder = pool.spawn('hang');
    await holder.waitForHook('forever');
    const fx = makeLockFixture('lock-mutex-live-', { timeoutMs: 180 });
    writeRawLockDir(
      fx.paths.mutexPath,
      makeOwnerForPid({ pid: holder.child.pid!, nonce: 'm' }).bytes,
    );
    const started = Date.now();
    await expectFailure(acquireLock(fx.base, fx.ctx), 'lock-held');
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(true);
  });
});

describe('release verification and fencing (spec §6.4.5)', () => {
  it('refuses to touch a replaced lock at release and reports lock-lost', async () => {
    const fx = makeLockFixture('lock-release-lost-');
    const handle = await acquireLock(fx.base, fx.ctx);
    handles.push({ handle, ctx: fx.ctx });
    const replacement = makeOwnerForPid({ pid: process.pid, nonce: 'replacement' });
    writeRawLockDir(fx.paths.lockPath, replacement.bytes);
    const before = realFsOps.lstat(fx.paths.lockPath);
    const result = await releaseLock(handle, fx.ctx);
    expect(result).toEqual({ released: false, violation: 'lock-lost' });
    const after = realFsOps.lstat(fx.paths.lockPath);
    expect(after.ino).toBe(before.ino);
    expect(readOwnerFile(fx.paths.lockPath).nonce).toBe('replacement');
    handles.length = 0;
    resetHeldLocksForTests();
  });

  it('T-LOCK-8: pre-write fence reports lock-lost and post-write size mismatch or ownership loss reports lock-violation', async () => {
    const fx = makeLockFixture('lock-fence-');
    const handle = await acquireLock(fx.base, fx.ctx);
    handles.push({ handle, ctx: fx.ctx });
    const streamFile = path.join(fx.stateRoot, 'stream.jsonl');
    writeFileSync(streamFile, '', { mode: 0o600 });
    const fd = realFsOps.open(streamFile, 'a', 0o600);
    try {
      const size0 = realFsOps.fstat(fd).size;
      const data = Buffer.from('{"a":1}\n');
      const written = realFsOps.write(fd, data, 0, data.length, null);
      expect(finishAppendFence(handle, { fs: realFsOps }, fd, size0, written)).toEqual({ ok: true });
      const size1 = realFsOps.fstat(fd).size;
      realFsOps.write(fd, Buffer.from('x'), 0, 1, null);
      expect(finishAppendFence(handle, { fs: realFsOps }, fd, size1, 0)).toEqual({
        ok: false,
        violation: 'lock-violation',
      });
    } finally {
      realFsOps.close(fd);
    }
    // Post-write ownership loss -> lock-violation.
    const before = verifyLockOwnership(handle, realFsOps);
    expect(before).toBe(true);
    const stream2 = path.join(fx.stateRoot, 'stream2.jsonl');
    writeFileSync(stream2, '', { mode: 0o600 });
    const fd2 = realFsOps.open(stream2, 'a', 0o600);
    try {
      const size0 = realFsOps.fstat(fd2).size;
      const written = realFsOps.write(fd2, Buffer.from('ok\n'), 0, 3, null);
      writeRawLockDir(fx.paths.lockPath, makeOwnerForPid({ pid: process.pid, nonce: 'other' }).bytes);
      expect(finishAppendFence(handle, { fs: realFsOps }, fd2, size0, written)).toEqual({
        ok: false,
        violation: 'lock-violation',
      });
    } finally {
      realFsOps.close(fd2);
    }
    // Pre-write ownership loss -> lock-lost.
    const fence = await beginAppendFence(handle, { ...fx.ctx });
    expect(fence).toEqual({ ok: false, violation: 'lock-lost' });
    handles.length = 0;
    resetHeldLocksForTests();
  });

  it('verifies lock ownership after acquisition via inode + nonce and rejects replaced lock', async () => {
    const fx = makeLockFixture('lock-verify-');
    const handle = await acquireLock(fx.base, fx.ctx);
    handles.push({ handle, ctx: fx.ctx });
    expect(verifyLockOwnership(handle, realFsOps)).toBe(true);
    writeRawLockDir(fx.paths.lockPath, makeOwnerForPid({ pid: process.pid, nonce: 'swapped' }).bytes);
    expect(verifyLockOwnership(handle, realFsOps)).toBe(false);
    handles.length = 0;
    resetHeldLocksForTests();
  });

  it('works with a temporary git repository path in the state layout', async () => {
    const repo = makeTempRepo('lock-repo-', { files: { 'a.txt': 'x' } });
    expect(existsSync(path.join(repo, '.git'))).toBe(true);
    const root = makeTempDir('lock-repo-state-');
    const stateRoot = path.join(root, 'state');
    const streams = path.join(stateRoot, 'streams');
    mkdirSync(streams, { recursive: true, mode: 0o700 });
    const base = path.join(streams, 'private-session');
    const real = createRealReaders();
    const ctx = { stateRoot, fs: realFsOps, readers: real, timeoutMs: 500 };
    const handle = await acquireLock(base, ctx);
    handles.push({ handle, ctx });
    expect((await releaseLock(handle, ctx)).released).toBe(true);
    handles.length = 0;
  });
});

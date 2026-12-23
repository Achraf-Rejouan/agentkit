import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readTrace, realFsOps } from '../../src/store/fsops.js';
import { readStoreFailureFlags } from '../../src/store/flags.js';
import {
  acquireLock,
  forceUnlock,
  releaseLock,
  resetHeldLocksForTests,
  verifyLockOwnership,
  type LockHandle,
} from '../../src/store/lock.js';
import { parseLockOwner, type LockOwner } from '../../src/store/process.js';
import { buildLogRecord, serializeLogLine } from '../../src/store/record.js';
import { verifyStream } from '../../src/store/verify.js';
import { ChildPool, forceKill, readOracleTrips } from '../helpers/harness.js';
import { lockWorkerResult, makeLockFixture, makeOwnerForPid, readOwnerFile, writeRawLockDir } from '../helpers/lock-helpers.js';

const pools: ChildPool[] = [];
afterEach(async () => {
  for (const pool of pools.splice(0)) {
    await pool.killAll();
  }
  resetHeldLocksForTests();
});

function pool(): ChildPool {
  const p = new ChildPool();
  pools.push(p);
  return p;
}

async function spawnDeadPid(p: ChildPool): Promise<number> {
  const holder = p.spawn('hang');
  await holder.waitForHook('forever');
  const pid = holder.child.pid!;
  forceKill(pid);
  await holder.waitForExit();
  return pid;
}

function spawnWorker(
  p: ChildPool,
  fx: ReturnType<typeof makeLockFixture>,
  args: {
    timeoutMs: number;
    options?: Record<string, unknown>;
  },
) {
  return p.spawn('lock-worker', [
    fx.base,
    fx.stateRoot,
    String(args.timeoutMs),
    JSON.stringify(args.options ?? {}),
  ]);
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function handleForOwner(base: string, owner: LockOwner, dev: bigint, ino: bigint): LockHandle {
  const bytes = readFileSync(path.join(`${base}.lock`, 'owner.json'));
  return {
    base,
    lockPath: `${base}.lock`,
    owner,
    instance: {
      dev,
      ino,
      nonce: owner.nonce,
      ownerBytesDigest: `sha256:${sha256Hex(bytes)}`,
    },
    key: path.resolve(base),
  };
}

function mutatingOpsOn(traceFile: string, targets: string[]): unknown[] {
  return readTrace(traceFile).filter((entry) =>
    entry.paths.some((p) => targets.includes(p)),
  );
}

async function waitHookOrResult<T>(
  handle: ReturnType<ChildPool['spawn']>,
  name: string,
  label: string,
  timeoutMs = 10_000,
): Promise<T> {
  const hookPromise = handle.waitForHook(name, timeoutMs).then(
    (data) => ({ kind: 'hook' as const, data }),
    (error: unknown) => ({ kind: 'hook-error' as const, error }),
  );
  const resultPromise = handle.result.then((res) => ({ kind: 'result' as const, res }));
  const outcome = await Promise.race([hookPromise, resultPromise]);
  if (outcome.kind === 'result') {
    throw new Error(
      `${label}: child settled before hook "${name}": ${JSON.stringify(outcome.res)} stderr=${handle.stderr()}`,
    );
  }
  if (outcome.kind === 'hook-error') {
    // Give the child a moment to settle so the failure includes its lock
    // failure code (e.g. lock-ambiguous) instead of only the hook timeout.
    const grace = await Promise.race([
      handle.result.then((res) => ({ settled: true as const, res })),
      new Promise<{ settled: false }>((resolve) =>
        setTimeout(() => resolve({ settled: false }), 750),
      ),
    ]);
    const base = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    if (grace.settled) {
      throw new Error(`${label}: ${base}; settled=${JSON.stringify(grace.res)}`);
    }
    throw new Error(`${label}: ${base}`);
  }
  return outcome.data as T;
}

/**
 * Spec §15.2: after each T-LOCK scenario `verifyStream` must show no fork.
 * The fixture seeds a valid single-record stream before the scenario, so any
 * corruption, fork or truncation caused by the interleaving fails here.
 */
function expectNoFork(fx: ReturnType<typeof makeLockFixture>, label: string): void {
  const verification = verifyStream(fx.layout, fx.repoId, fx.stream, { skipCache: true });
  expect(verification.state, `${label}: verifyStream state after the scenario`).toBe('verified');
  expect(verification.anomaly, `${label}: verifyStream anomaly after the scenario`).toBeUndefined();
  expect(verification.recordCount, `${label}: recordCount`).toBe(1);
  expect(verification.trustedThroughSeq, `${label}: trustedThroughSeq`).toBe(0);
}

describe('deterministic lock interleavings (spec §15.2 T-LOCK-1 … T-LOCK-12)', () => {
  it('T-LOCK-1: non-conforming interference after inspection is not renamed', async () => {
    const p = pool();
    const deadPid = await spawnDeadPid(p);
    const liveB = p.spawn('hang');
    await liveB.waitForHook('forever');
    const fx = makeLockFixture('tlock1-', { timeoutMs: 700 });
    const l1 = makeOwnerForPid({ pid: deadPid, nonce: 'L1' });
    writeRawLockDir(fx.paths.lockPath, l1.bytes);
    const traceFile = path.join(fx.root, 'a-trace.jsonl');
    const a = spawnWorker(p, fx, {
      timeoutMs: 700,
      options: { hooks: ['afterInspect'], traceFile },
    });
    const hook = (await a.waitForHook('afterInspect')) as { liveness: string };
    expect(hook.liveness).toBe('dead');
    const l2 = makeOwnerForPid({ pid: liveB.child.pid!, nonce: 'L2' });
    writeRawLockDir(fx.paths.lockPath, l2.bytes);
    const l2Stat = realFsOps.lstat(fx.paths.lockPath);
    await a.resume();
    const result = await a.result;
    expect(result.ok && lockWorkerResult(result.value).outcome).toBe('failed');
    if (result.ok) {
      expect(lockWorkerResult(result.value).failure).toBe('lock-held');
    }
    const after = realFsOps.lstat(fx.paths.lockPath);
    expect(after.dev).toBe(l2Stat.dev);
    expect(after.ino).toBe(l2Stat.ino);
    expect(readFileSync(path.join(fx.paths.lockPath, 'owner.json'))).toEqual(l2.bytes);
    expect(() => process.kill(liveB.child.pid!, 0)).not.toThrow();
    // A never renamed or removed L2.
    const renames = readTrace(traceFile).filter((e) => e.op === 'rename');
    expect(renames.some((e) => e.paths[0] === fx.paths.lockPath || e.paths[1]?.includes('.lock.stale-'))).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    expect(readOracleTrips(path.join(fx.root, 'oracle'))).toBe(0);
    expectNoFork(fx, 'T-LOCK-1');
  });

  it('T-LOCK-2: non-conforming swap between S2 and S3 is restored and flagged', async () => {
    const p = pool();
    const deadPid = await spawnDeadPid(p);
    const liveB = p.spawn('hang');
    await liveB.waitForHook('forever');
    const fx = makeLockFixture('tlock2-', { timeoutMs: 3000 });
    writeRawLockDir(
      fx.paths.lockPath,
      makeOwnerForPid({ pid: deadPid, nonce: 'L1' }).bytes,
    );
    const traceFile = path.join(fx.root, 'a-trace.jsonl');
    const a = spawnWorker(p, fx, {
      timeoutMs: 3000,
      options: { hooks: ['afterRevalidate'], traceFile },
    });
    await a.waitForHook('afterRevalidate');
    const l2 = makeOwnerForPid({ pid: liveB.child.pid!, nonce: 'L2' });
    writeRawLockDir(fx.paths.lockPath, l2.bytes);
    const l2Stat = realFsOps.lstat(fx.paths.lockPath);
    await a.resume();
    const result = await a.result;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(lockWorkerResult(result.value).outcome).toBe('failed');
      expect(lockWorkerResult(result.value).failure).toBe('lock-takeover-conflict');
    }
    const restored = realFsOps.lstat(fx.paths.lockPath);
    expect(restored.dev).toBe(l2Stat.dev);
    expect(restored.ino).toBe(l2Stat.ino);
    expect(readFileSync(path.join(fx.paths.lockPath, 'owner.json'))).toEqual(l2.bytes);
    const owner = parseLockOwner(l2.bytes)!;
    expect(verifyLockOwnership(handleForOwner(fx.base, owner, l2Stat.dev, l2Stat.ino), realFsOps)).toBe(true);
    const flags = readStoreFailureFlags(fx.stateRoot);
    expect(flags.some((f) => f.kind === 'lock-takeover-conflict' && f.name === 'session')).toBe(true);
    // Privacy invariant: the diagnostic flag file never carries hostnames,
    // PIDs or filesystem paths (mirrors §6.4.3's no-host/no-PID rule for
    // `lock.stolen`); `name` is a bare stream basename.
    const rawFlags = readFileSync(path.join(fx.stateRoot, 'store-failures.jsonl'), 'utf8');
    expect(rawFlags).not.toMatch(/"pid"|"host"/);
    expect(rawFlags).not.toContain(fx.stateRoot);
    expect(rawFlags).not.toContain(fx.root);
    for (const flag of flags) {
      expect(flag.name).not.toContain('/');
      expect(flag.name).not.toContain(path.sep);
    }
    // Critical section never entered and M released.
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    expect(readOracleTrips(path.join(fx.root, 'oracle'))).toBe(0);
    const trace = readTrace(traceFile);
    expect(trace.some((e) => e.op === 'rename' && e.paths[0] === fx.paths.lockPath && e.paths[1]?.includes('.lock.stale-'))).toBe(true);
    expect(trace.some((e) => e.op === 'rename' && e.paths[1] === fx.paths.lockPath && e.paths[0]?.includes('.lock.stale-'))).toBe(true);
    expectNoFork(fx, 'T-LOCK-2');
  });

  it('T-LOCK-3: a second contender waits on M without mutating P or M and both complete cleanly', async () => {
    const p = pool();
    const deadPid = await spawnDeadPid(p);
    const fx = makeLockFixture('tlock3-', { timeoutMs: 4000 });
    const oracleDir = path.join(fx.root, 'oracle');
    writeRawLockDir(
      fx.paths.lockPath,
      makeOwnerForPid({ pid: deadPid, nonce: 'L1' }).bytes,
    );
    const l1Stat = realFsOps.lstat(fx.paths.lockPath);
    const a = spawnWorker(p, fx, {
      timeoutMs: 4000,
      options: { hooks: ['afterRevalidate'], oracleDir, oracleSection: 'stream' },
    });
    await a.waitForHook('afterRevalidate');
    expect(existsSync(fx.paths.mutexPath)).toBe(true);
    const cTrace = path.join(fx.root, 'c-trace.jsonl');
    const c = spawnWorker(p, fx, {
      timeoutMs: 4000,
      options: { hooks: ['onMutexBusy'], oracleDir, oracleSection: 'stream', traceFile: cTrace },
    });
    const busy = (await c.waitForHook('onMutexBusy')) as { hook?: string };
    void busy;
    expect(mutatingOpsOn(cTrace, [fx.paths.lockPath, fx.paths.mutexPath])).toEqual([]);
    const stillL1 = realFsOps.lstat(fx.paths.lockPath);
    expect(stillL1.ino).toBe(l1Stat.ino);
    expect(existsSync(fx.paths.mutexPath)).toBe(true);
    expect(readOracleTrips(oracleDir)).toBe(0);

    await a.resume();
    const aCritical = (await a.waitForHook('critical')) as { tripped: boolean };
    expect(aCritical.tripped).toBe(false);
    await c.resume();
    await a.resume();
    const cCritical = (await c.waitForHook('critical')) as { tripped: boolean };
    expect(cCritical.tripped).toBe(false);
    await c.resume();
    const [aRes, cRes] = await Promise.all([a.result, c.result]);
    expect(aRes.ok && cRes.ok).toBe(true);
    if (aRes.ok && cRes.ok) {
      expect(lockWorkerResult(aRes.value).outcome).toBe('acquired');
      expect(lockWorkerResult(cRes.value).outcome).toBe('acquired');
      expect(lockWorkerResult(cRes.value).handle?.owner.pid).not.toBe(
        lockWorkerResult(aRes.value).handle?.owner.pid,
      );
    }
    expect(readOracleTrips(oracleDir)).toBe(0);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expectNoFork(fx, 'T-LOCK-3');
  });

  it('T-LOCK-4: a killed mutex holder blocks acquisitions until forced unlock', async () => {
    const p = pool();
    const fx = makeLockFixture('tlock4-', { timeoutMs: 400 });
    const a = spawnWorker(p, fx, {
      timeoutMs: 3000,
      options: { hooks: ['afterMutexAcquired'], traceFile: path.join(fx.root, 'a.jsonl') },
    });
    await a.waitForHook('afterMutexAcquired');
    const aPid = a.child.pid!;
    a.kill('SIGKILL');
    await a.waitForExit();
    expect(existsSync(fx.paths.mutexPath)).toBe(true);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    const mutexStat = realFsOps.lstat(fx.paths.mutexPath);

    const b = spawnWorker(p, fx, { timeoutMs: 400 });
    const bRes = await b.result;
    expect(bRes.ok).toBe(true);
    if (bRes.ok) {
      expect(lockWorkerResult(bRes.value).outcome).toBe('failed');
      expect(lockWorkerResult(bRes.value).failure).toBe('lock-mutex-blocked');
    }
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(realFsOps.lstat(fx.paths.mutexPath).ino).toBe(mutexStat.ino);

    // Stand-in for `log unlock` until the TTY CLI lands (Phase F): forced unlock then acquire.
    const forced = await forceUnlock(fx.base, fx.ctx);
    expect(forced.lockOwner).toBeNull();
    expect(forced.mutexOwner?.pid).toBe(aPid);
    expect(forced.lockRecordData).toEqual({ reason: 'forced' });
    const c = spawnWorker(p, fx, { timeoutMs: 1500 });
    const cCritical = (await c.waitForHook('critical')) as { tripped: boolean };
    expect(cCritical.tripped).toBe(false);
    await c.resume();
    const cRes = await c.result;
    expect(cRes.ok).toBe(true);
    if (cRes.ok) {
      expect(lockWorkerResult(cRes.value).outcome).toBe('acquired');
    }
    expect(readOracleTrips(path.join(fx.root, 'oracle'))).toBe(0);
    expectNoFork(fx, 'T-LOCK-4');
  });

  it('T-LOCK-6: release refuses a replaced lock at beforeRelease and reports lock-lost', async () => {
    const p = pool();
    const fx = makeLockFixture('tlock6-', { timeoutMs: 3000 });
    const a = spawnWorker(p, fx, {
      timeoutMs: 3000,
      options: { hooks: ['beforeRelease'], mode: 'hold' },
    });
    await a.waitForHook('acquired');
    await a.resume();
    await a.waitForHook('beforeRelease');
    const replacement = makeOwnerForPid({ pid: process.pid, nonce: 'replacement' });
    writeRawLockDir(fx.paths.lockPath, replacement.bytes);
    const before = realFsOps.lstat(fx.paths.lockPath);
    await a.resume();
    const res = await a.result;
    expect(res.ok).toBe(true);
    if (res.ok) {
      const value = lockWorkerResult(res.value);
      expect(value.outcome).toBe('acquired');
      expect(value.release).toEqual({ released: false, violation: 'lock-lost' });
    }
    const after = realFsOps.lstat(fx.paths.lockPath);
    expect(after.ino).toBe(before.ino);
    expect(readFileSync(path.join(fx.paths.lockPath, 'owner.json'))).toEqual(replacement.bytes);
    expectNoFork(fx, 'T-LOCK-6');
  });

  it('T-LOCK-7: replacement after the acquisition rename aborts with lock-ownership-unverified', async () => {
    const p = pool();
    const fx = makeLockFixture('tlock7-', { timeoutMs: 3000 });
    const traceFile = path.join(fx.root, 'a.jsonl');
    const a = spawnWorker(p, fx, {
      timeoutMs: 3000,
      options: { hooks: ['afterAcquireRename'], traceFile, oracleDir: path.join(fx.root, 'oracle') },
    });
    await a.waitForHook('afterAcquireRename');
    const replacement = makeOwnerForPid({ pid: process.pid, nonce: 'replacement' });
    writeRawLockDir(fx.paths.lockPath, replacement.bytes);
    const before = realFsOps.lstat(fx.paths.lockPath);
    await a.resume();
    const res = await a.result;
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(lockWorkerResult(res.value).outcome).toBe('failed');
      expect(lockWorkerResult(res.value).failure).toBe('lock-ownership-unverified');
    }
    const after = realFsOps.lstat(fx.paths.lockPath);
    expect(after.ino).toBe(before.ino);
    expect(readFileSync(path.join(fx.paths.lockPath, 'owner.json'))).toEqual(replacement.bytes);
    expect(existsSync(fx.paths.mutexPath)).toBe(false);
    expect(readOracleTrips(path.join(fx.root, 'oracle'))).toBe(0);
    const touchingP = readTrace(traceFile).filter((e) => e.paths.includes(fx.paths.lockPath));
    expect(touchingP.some((e) => e.op === 'rm')).toBe(false);
    expectNoFork(fx, 'T-LOCK-7');
  });

  it('T-LOCK-9: an ordinary acquirer cannot interleave with any takeover step S2–S4', async () => {
    for (const pausePoint of ['afterInspect', 'afterRevalidate', 'afterStealRename', 'afterStealVerify'] as const) {
      const p = pool();
      const deadPid = await spawnDeadPid(p);
      const fx = makeLockFixture(`tlock9-${pausePoint}-`, { timeoutMs: 8000 });
      const oracleDir = path.join(fx.root, 'oracle');
      writeRawLockDir(fx.paths.lockPath, makeOwnerForPid({ pid: deadPid, nonce: 'L1' }).bytes);
      const l1Stat = realFsOps.lstat(fx.paths.lockPath);
      const a = spawnWorker(p, fx, {
        timeoutMs: 8000,
        options: { hooks: [pausePoint], oracleDir, oracleSection: 'stream' },
      });
      await waitHookOrResult(a, pausePoint, `${pausePoint}: A wait`);
      const beforeS3 = pausePoint === 'afterInspect' || pausePoint === 'afterRevalidate';
      if (beforeS3) {
        const stat = realFsOps.lstat(fx.paths.lockPath);
        expect(stat.ino).toBe(l1Stat.ino);
      } else {
        expect(existsSync(fx.paths.lockPath)).toBe(false);
      }
      const cTrace = path.join(fx.root, 'c-trace.jsonl');
      const c = spawnWorker(p, fx, {
        timeoutMs: 8000,
        options: { hooks: ['onMutexBusy'], oracleDir, oracleSection: 'stream', traceFile: cTrace },
      });
      await waitHookOrResult(c, 'onMutexBusy', `${pausePoint}: C wait`);
      expect(mutatingOpsOn(cTrace, [fx.paths.lockPath, fx.paths.mutexPath])).toEqual([]);
      if (beforeS3) {
        const stat = realFsOps.lstat(fx.paths.lockPath);
        expect(stat.ino).toBe(l1Stat.ino);
      } else {
        expect(existsSync(fx.paths.lockPath)).toBe(false);
      }
      expect(readOracleTrips(oracleDir)).toBe(0);

      await a.resume();
      const aCritical = await waitHookOrResult<{ tripped: boolean }>(
        a,
        'critical',
        `${pausePoint}: A critical`,
      );
      expect(aCritical.tripped).toBe(false);
      expect(existsSync(fx.paths.lockPath)).toBe(true);
      await c.resume();
      // C is now waiting on A's live lock; it must not enter before A releases.
      const cSettledEarly = await Promise.race([
        c.result.then((res) => ({ kind: 'settled' as const, res })),
        new Promise<{ kind: 'pending' }>((resolve) => setTimeout(() => resolve({ kind: 'pending' }), 80)),
      ]);
      expect(
        cSettledEarly,
        `${pausePoint}: C completed while A held the critical section`,
      ).toEqual({ kind: 'pending' });
      expect(readOracleTrips(oracleDir)).toBe(0);
      await a.resume();
      const cCritical = await waitHookOrResult<{ tripped: boolean }>(
        c,
        'critical',
        `${pausePoint}: C critical`,
      );
      expect(cCritical.tripped).toBe(false);
      await c.resume();
      const [aRes, cRes] = await Promise.all([a.result, c.result]);
      expect(aRes.ok && cRes.ok).toBe(true);
      if (aRes.ok && cRes.ok) {
        const av = lockWorkerResult(aRes.value);
        const cv = lockWorkerResult(cRes.value);
        expect(av.outcome).toBe('acquired');
        expect(cv.outcome).toBe('acquired');
        expect(av.handle?.takeover?.reason).toBe('owner-dead');
        expect(av.handle?.owner.pid).toBe(a.child.pid);
        expect(cv.handle?.owner.pid).toBe(c.child.pid);
      }
      expect(readOracleTrips(oracleDir)).toBe(0);
      expectNoFork(fx, `T-LOCK-9 ${pausePoint}`);
    }
  });

  it('T-LOCK-10: release and reacquire racing S2–S4 under injected misclassification', async () => {
    const p = pool();
    const fx = makeLockFixture('tlock10-', { timeoutMs: 5000 });
    const oracleDir = path.join(fx.root, 'oracle');
    const b = spawnWorker(p, fx, {
      timeoutMs: 5000,
      options: { mode: 'hold', oracleDir, oracleSection: 'stream' },
    });
    const bAcquired = (await b.waitForHook('acquired')) as { pid: number; handle: { owner: { nonce: string } } };
    const bPid = bAcquired.pid;
    const aTrace = path.join(fx.root, 'a-trace.jsonl');
    const a = spawnWorker(p, fx, {
      timeoutMs: 5000,
      options: {
        hooks: ['afterRevalidate'],
        oracleDir,
        oracleSection: 'stream',
        forceDeadPid: bPid,
        traceFile: aTrace,
      },
    });
    const revalidate = (await a.waitForHook('afterRevalidate')) as { liveness: string };
    expect(revalidate.liveness).toBe('dead');
    // B releases conformingly while A is paused after S2.
    await b.resume();
    const bRes = await b.result;
    expect(bRes.ok).toBe(true);
    if (bRes.ok) {
      expect(lockWorkerResult(bRes.value).release).toEqual({ released: true });
    }
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    const cTrace = path.join(fx.root, 'c-trace.jsonl');
    const c = spawnWorker(p, fx, {
      timeoutMs: 5000,
      options: { hooks: ['onMutexBusy'], oracleDir, oracleSection: 'stream', traceFile: cTrace },
    });
    await c.waitForHook('onMutexBusy');
    expect(mutatingOpsOn(cTrace, [fx.paths.lockPath, fx.paths.mutexPath])).toEqual([]);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expect(existsSync(fx.paths.mutexPath)).toBe(true);

    await a.resume();
    const aCritical = (await a.waitForHook('critical')) as { tripped: boolean; handle?: { nonce: string } };
    expect(aCritical.tripped).toBe(false);
    const aOwner = readOwnerFile(fx.paths.lockPath);
    expect(aOwner.pid).toBe(a.child.pid!);
    await c.resume();
    const cSettledEarly = await Promise.race([
      c.result.then(() => 'settled' as const),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(cSettledEarly).toBe('pending');
    expect(readOracleTrips(oracleDir)).toBe(0);
    await a.resume();
    const cCritical = (await c.waitForHook('critical')) as { tripped: boolean };
    expect(cCritical.tripped).toBe(false);
    await c.resume();
    const [aRes, cRes] = await Promise.all([a.result, c.result]);
    expect(aRes.ok && cRes.ok).toBe(true);
    if (aRes.ok && cRes.ok) {
      const av = lockWorkerResult(aRes.value);
      const cv = lockWorkerResult(cRes.value);
      expect(av.outcome).toBe('acquired');
      expect(cv.outcome).toBe('acquired');
      expect(av.handle?.owner.pid).toBe(a.child.pid);
      expect(cv.handle?.owner.pid).toBe(c.child.pid);
      expect(av.handle?.takeover ?? null).toBeNull();
      // A never renamed C's lock (C could not create one until A released M).
      expect(readTrace(aTrace).some((e) => e.op === 'rename' && e.paths[1]?.includes('.lock.stale-'))).toBe(false);
      expect(readTrace(cTrace).some((e) => e.op === 'rename' && e.paths[1]?.includes('.lock.stale-'))).toBe(false);
    }
    expect(readOracleTrips(oracleDir)).toBe(0);
    expectNoFork(fx, 'T-LOCK-10');
  });

  it('T-LOCK-11: pins the documented limitation — overlap occurs once but the pre-write fence stops B', async () => {
    const p = pool();
    const fx = makeLockFixture('tlock11-', { timeoutMs: 5000 });
    const oracleDir = path.join(fx.root, 'oracle');
    const b = spawnWorker(p, fx, {
      timeoutMs: 5000,
      options: {
        mode: 'holder-fence',
        hooks: ['beforeAppendWrite'],
        oracleDir,
        oracleSection: 'stream',
      },
    });
    await b.waitForHook('beforeAppendWrite');
    const bOwner = readOwnerFile(fx.paths.lockPath);
    expect(bOwner.pid).toBe(b.child.pid!);

    const a = spawnWorker(p, fx, {
      timeoutMs: 3000,
      options: {
        oracleDir,
        oracleSection: 'stream',
        forceDeadPid: b.child.pid!,
      },
    });
    const aCritical = (await a.waitForHook('critical')) as { tripped: boolean };
    expect(aCritical.tripped).toBe(true);
    expect(readOracleTrips(oracleDir)).toBe(1);

    await b.resume();
    const bRes = await b.result;
    expect(bRes.ok).toBe(true);
    if (bRes.ok) {
      const bv = lockWorkerResult(bRes.value);
      expect(bv.wrote).toBe(false);
      expect(bv.fence).toEqual({ ok: false, violation: 'lock-lost' });
      expect(bv.release).toEqual({ released: false, violation: 'lock-lost' });
    }
    const fenceFile = path.join(fx.stateRoot, 'fence-output.txt');
    expect(!existsSync(fenceFile) || statSync(fenceFile).size === 0).toBe(true);

    await a.resume();
    const aRes = await a.result;
    expect(aRes.ok).toBe(true);
    if (aRes.ok) {
      const av = lockWorkerResult(aRes.value);
      expect(av.outcome).toBe('acquired');
      expect(av.handle?.takeover?.reason).toBe('owner-dead');
      expect(av.handle?.owner.pid).toBe(a.child.pid);
    }
    expect(readOracleTrips(oracleDir)).toBe(1);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    expectNoFork(fx, 'T-LOCK-11');
  });

  it('the no-fork assertion detects a real fork (negative control for the T-LOCK-1..11 verifyStream checks)', () => {
    const fx = makeLockFixture('tlock-fork-');
    expectNoFork(fx, 'seeded fixture');
    // Spec §6.8: fork = duplicate seq. Append a divergent record that shares
    // seq 0 with the seed; the verifier must report the fork, proving the
    // per-scenario assertions above are not vacuous.
    const divergent = buildLogRecord({
      stream: fx.stream,
      seq: 0,
      ts: new Date(Date.now() + 1000).toISOString(),
      prev: 'genesis',
      type: 'event',
      data: { divergent: true },
    });
    appendFileSync(fx.streamFile, serializeLogLine(divergent));
    const verification = verifyStream(fx.layout, fx.repoId, fx.stream, { skipCache: true });
    expect(verification.state).toBe('corrupt');
    expect(verification.anomaly?.kind).toBe('fork');
    expect(verification.anomaly?.atSeq).toBe(0);
    expect(verification.anomaly?.branchHeads).toHaveLength(2);
    expect(verification.trustedThroughSeq).toBe(-1);
  });

  it('T-LOCK-8: the post-write fence detects a concurrent append (size mismatch)', async () => {
    const fx = makeLockFixture('tlock8-');
    const handle = await acquireLock(fx.base, fx.ctx);
    try {
      const file = path.join(fx.stateRoot, 'stream.jsonl');
      writeFileSync(file, '{"n":0}\n', { mode: 0o600 });
      const fd = realFsOps.open(file, 'a', 0o600);
      try {
        const size0 = realFsOps.fstat(fd).size;
        const bytes = Buffer.from('{"n":1}\n');
        const written = realFsOps.write(fd, bytes, 0, bytes.length, null);
        // Non-conforming concurrent appender overlaps after our write.
        realFsOps.write(fd, Buffer.from('{"n":2}\n'), 0, 8, null);
        const { finishAppendFence } = await import('../../src/store/lock.js');
        expect(finishAppendFence(handle, { fs: realFsOps }, fd, size0, written)).toEqual({
          ok: false,
          violation: 'lock-violation',
        });
      } finally {
        realFsOps.close(fd);
      }
    } finally {
      await releaseLock(handle, fx.ctx);
      resetHeldLocksForTests();
    }
    expectNoFork(fx, 'T-LOCK-8');
  });
});

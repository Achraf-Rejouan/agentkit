import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock, forceUnlock, releaseLock, resetHeldLocksForTests } from '../../src/store/lock.js';
import { verifyStream } from '../../src/store/verify.js';
import { ChildPool, readOracleTrips } from '../helpers/harness.js';
import { lockWorkerResult, makeLockFixture, readOwnerFile } from '../helpers/lock-helpers.js';

const pools: ChildPool[] = [];
afterEach(async () => {
  for (const pool of pools.splice(0)) {
    await pool.killAll();
  }
  resetHeldLocksForTests();
});

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Persistent listener for one notify/barrier hook of a worker. Unlike
 * `waitForHook` there is no FIFO waiter bookkeeping, so occurrences that are
 * skipped (e.g. a `critical` notify on a failed acquisition) cannot
 * desynchronize later waits.
 */
function hookWatcher(handle: ReturnType<ChildPool['spawn']>, name: string) {
  const buffered: unknown[] = [];
  const waiters: Array<{ resolve: (data: unknown) => void; timer: NodeJS.Timeout }> = [];
  const unsubscribe = handle.onHook(name, (data) => {
    const waiter = waiters.shift();
    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      waiter.resolve(data);
    } else {
      buffered.push(data);
    }
  });
  return {
    /** Drop notifies from rounds we were not yet watching for. */
    clear(): void {
      buffered.length = 0;
    },
    next(timeoutMs = 15_000): Promise<unknown> {
      const hit = buffered.shift();
      if (hit !== undefined) {
        return Promise.resolve(hit);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timed out waiting for hook "${name}"`)),
          timeoutMs,
        );
        waiters.push({ resolve, timer });
      });
    },
    /** Abandon a pending `next()` without leaving an armed rejection timer. */
    cancel(): void {
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        clearTimeout(waiter.timer);
      }
    },
    unsubscribe,
  };
}

/**
 * SIGKILL a worker. If it died still holding the mutex M (killed between the
 * M rename and step 7 of acquisition), stand in for `log unlock` (spec §6.4.5;
 * the TTY CLI lands in Phase F): a dead mutex owner is never taken over
 * automatically (spec §6.4.3), so survivors would fail `lock-mutex-blocked`
 * forever. While the dead M persists nobody can acquire P (M gates P
 * acquisition), so any live P holder is waited out first — forcing must never
 * rename a live worker's lock.
 *
 * A worker killed holding only P (the `critical` notify fires after step 7
 * released M) is left alone: its dead P is taken over by the next acquirer
 * (spec §6.4.3 `owner-dead`), which is exactly the takeover-under-stress
 * coverage this test exists for.
 */
async function killWorker(
  handle: ReturnType<ChildPool['spawn']>,
  fx: ReturnType<typeof makeLockFixture>,
): Promise<boolean> {
  const killedPid = handle.child.pid!;
  handle.kill('SIGKILL');
  await handle.waitForExit();
  if (!existsSync(fx.paths.mutexPath)) {
    return false;
  }
  let ownerPid: number;
  try {
    ownerPid = readOwnerFile(fx.paths.mutexPath).pid;
  } catch {
    return false; // M vanished between the check and the read
  }
  if (ownerPid !== killedPid) {
    return false; // a live worker holds M; never force a live owner here
  }
  // Wait out any live P holder (bounded: holders are not paused in stress
  // mode). A dead P (from an earlier inside-kill) is safe to force as well.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!existsSync(fx.paths.lockPath)) {
      break;
    }
    let lockPid: number;
    try {
      lockPid = readOwnerFile(fx.paths.lockPath).pid;
    } catch {
      break; // vanished or unreadable: nothing live to protect
    }
    if (lockPid === killedPid || !pidAlive(lockPid)) {
      break;
    }
    await sleep(20);
  }
  if (existsSync(fx.paths.lockPath)) {
    try {
      const lockPid = readOwnerFile(fx.paths.lockPath).pid;
      if (lockPid !== killedPid && pidAlive(lockPid)) {
        throw new Error(`live lock holder ${lockPid} did not release while forcing the mutex`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('did not release')) {
        throw error;
      }
      // vanished or unreadable: safe to proceed
    }
  }
  const forced = await forceUnlock(fx.base, fx.ctx);
  expect(forced.mutexOwner?.pid).toBe(killedPid);
  return true;
}

describe('lock stress (spec §15.2 supplementary, 8 processes, ≥100 rounds, seeded random kill -9)', () => {
  it('never trips the mutual-exclusion oracle under 8 contending processes with random kills, including while holding M and inside the critical section', async () => {
    const p = new ChildPool();
    pools.push(p);
    const fx = makeLockFixture('stress-', { timeoutMs: 10_000 });
    const oracleDir = path.join(fx.root, 'oracle');
    mkdirSync(oracleDir, { recursive: true, mode: 0o700 });
    const iterations = 16;
    const workerCount = 8;
    const rng = seededRandom(0x51a7e55);

    // Seeded kill plan: three victims from eight workers.
    //  - `mutex`: SIGKILL at the `afterMutexAcquired` barrier while holding M
    //    (spec §6.4.3: dead M is never taken over; survivors report
    //    `lock-mutex-blocked` until the forced unlock);
    //  - `inside`: SIGKILL at the `critical` notify while holding P inside
    //    the critical section (the stale oracle marker must not trip);
    //  - `idle`: SIGKILL at the idle barrier after releasing everything.
    const victimIndices = new Set<number>();
    while (victimIndices.size < 3) {
      victimIndices.add(Math.floor(rng() * workerCount));
    }
    const victims = [...victimIndices];
    const killMode = new Map<number, 'mutex' | 'inside' | 'idle'>();
    killMode.set(victims[0]!, 'mutex');
    killMode.set(victims[1]!, 'inside');
    killMode.set(victims[2]!, 'idle');
    // The inside/idle victims kill late (round ≥10) so that even without the
    // mutex victim's rounds the run always exceeds 100 rounds:
    // 5 survivors ×16 + inside ≥11 + idle ≥11 = ≥102.
    const killIteration = new Map<number, number>();
    for (const idx of victims) {
      const mode = killMode.get(idx);
      if (mode === 'inside' || mode === 'idle') {
        killIteration.set(idx, 10 + Math.floor(rng() * (iterations - 10)));
      }
    }

    const workers = Array.from({ length: workerCount }, (_, idx) => {
      const mode = killMode.get(idx);
      const handle = p.spawn('lock-worker', [
        fx.base,
        fx.stateRoot,
        '10000',
        JSON.stringify({
          mode: 'stress',
          iterations,
          oracleDir,
          oracleSection: 'stream',
          ...(mode === 'mutex' ? { hooks: ['afterMutexAcquired'] } : {}),
        }),
      ]);
      return { idx, handle, mode };
    });

    const survivors: number[] = [];
    let totalAcquired = 0;
    let totalRounds = 0;
    let forcedUnlocks = 0;
    const allCleanFailures: string[] = [];
    await Promise.all(
      workers.map(async ({ idx, handle, mode }) => {
        const insideWatcher = mode === 'inside' ? hookWatcher(handle, 'critical') : null;
        const mutexWatcher = mode === 'mutex' ? hookWatcher(handle, 'afterMutexAcquired') : null;
        try {
          const startIteration = killIteration.get(idx);
          for (let iteration = 0; iteration < iterations; iteration += 1) {
            const wantsInsideKill =
              mode === 'inside' && startIteration !== undefined && iteration >= startIteration;
            if (wantsInsideKill && iteration === startIteration) {
              insideWatcher?.clear(); // discard notifies from before the kill window
            }
            const idlePromise = handle.waitForHook('idle', 15_000);
            idlePromise.catch(() => undefined);
            const watch = mutexWatcher ?? (wantsInsideKill ? insideWatcher : null);
            const watchPromise = watch !== null ? watch.next() : null;
            if (watchPromise !== null) {
              watchPromise.catch(() => undefined);
            }
            const outcome = await Promise.race([
              idlePromise.then((value) => ({ kind: 'idle' as const, value })),
              ...(watchPromise !== null
                ? [watchPromise.then((value) => ({ kind: 'watched' as const, value }))]
                : []),
              handle.result.then((value) => ({ kind: 'result' as const, value })),
            ]);
            if (outcome.kind === 'result') {
              throw new Error(
                `stress worker ${idx} exited before idle at iteration ${iteration}: ${JSON.stringify(outcome.value)}`,
              );
            }
            if (outcome.kind === 'watched') {
              // `mutex`: killed while holding M (paused at the barrier).
              // `inside`: killed holding P inside the critical section; the
              // round was an acquisition, so it counts.
              if (mode === 'inside') {
                totalRounds += 1;
              }
              if (await killWorker(handle, fx)) {
                forcedUnlocks += 1;
              }
              insideWatcher?.unsubscribe();
              mutexWatcher?.unsubscribe();
              return;
            }
            watch?.cancel(); // idle won: no watched hook fired this round
            const idle = outcome.value as { iteration: number; pid: number; failed?: string };
            expect(idle.iteration, `worker ${idx} iteration`).toBe(iteration);
            totalRounds += 1;
            const plannedIdleKill = mode === 'idle' && iteration === startIteration;
            const insideFallbackKill = mode === 'inside' && iteration === iterations - 1;
            if (plannedIdleKill || insideFallbackKill) {
              if (await killWorker(handle, fx)) {
                forcedUnlocks += 1;
              }
              insideWatcher?.unsubscribe();
              mutexWatcher?.unsubscribe();
              return;
            }
            await handle.resume();
          }
          // Completed all rounds: only survivors can get here (every planned
          // victim is killed inside the loop).
          const result = await handle.result;
          expect(result.ok, `stress worker ${idx} finished cleanly`).toBe(true);
          if (result.ok) {
            const value = lockWorkerResult(result.value);
            expect(value.trippedCount).toBe(0);
            expect(value.outcome).toBe('stress');
            totalAcquired += value.acquiredCount ?? 0;
            allCleanFailures.push(...(value.cleanFailures ?? []));
            survivors.push(idx);
          }
          insideWatcher?.unsubscribe();
          mutexWatcher?.unsubscribe();
        } catch (error) {
          insideWatcher?.unsubscribe();
          mutexWatcher?.unsubscribe();
          throw error;
        }
      }),
    );

    expect(survivors).toHaveLength(workerCount - victimIndices.size);
    // Every survivor ran all 16 rounds; the inside/idle victims ran ≥11
    // (killed at round ≥10 or later); the mutex victim contributes ≥0.
    // 5×16 + 11 + 11 = 102 ≥ 100 rounds of lock contention.
    expect(totalRounds).toBeGreaterThanOrEqual(100);
    expect(totalAcquired).toBeGreaterThan(0);
    // The mutex victim is killed at a barrier while holding M, so the forced
    // unlock (spec §6.4.3/§6.4.5 stand-in) always runs at least once.
    expect(forcedUnlocks).toBeGreaterThanOrEqual(1);
    expect(
      allCleanFailures.every((code) =>
        ['lock-held', 'lock-ambiguous', 'lock-mutex-blocked'].includes(code),
      ),
      `unexpected clean failure in ${JSON.stringify(allCleanFailures)}`,
    ).toBe(true);
    expect(readOracleTrips(oracleDir)).toBe(0);
    // The lock is free after stress and still usable (any dead-P leftover
    // from an inside-kill is taken over here, spec §6.4.3 `owner-dead`).
    const handle = await acquireLock(fx.base, { ...fx.ctx, timeoutMs: 2000 });
    expect((await releaseLock(handle, fx.ctx)).released).toBe(true);
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    resetHeldLocksForTests();
    // Spec §15.2 stress: no stream forks. The seeded stream is untouched by
    // the lock-only workers and must still verify end-to-end.
    const verification = verifyStream(fx.layout, fx.repoId, fx.stream, { skipCache: true });
    expect(verification.state).toBe('verified');
    expect(verification.anomaly).toBeUndefined();
    expect(verification.recordCount).toBe(1);
  }, 60_000);
});

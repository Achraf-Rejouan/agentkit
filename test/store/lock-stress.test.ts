import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock, releaseLock, resetHeldLocksForTests } from '../../src/store/lock.js';
import { ChildPool, readOracleTrips } from '../helpers/harness.js';
import { lockWorkerResult, makeLockFixture } from '../helpers/lock-helpers.js';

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

describe('lock stress (spec §15.2 supplementary, 8 processes, seeded random kill -9)', () => {
  it('never trips the mutual-exclusion oracle under 8 contending processes with random kills', async () => {
    const p = new ChildPool();
    pools.push(p);
    const fx = makeLockFixture('stress-', { timeoutMs: 10_000 });
    mkdirSync(fx.paths.lockPath, { recursive: true });
    rmSync(fx.paths.lockPath, { recursive: true, force: true });
    const oracleDir = path.join(fx.root, 'oracle');
    mkdirSync(oracleDir, { recursive: true, mode: 0o700 });
    const iterations = 6;
    const workerCount = 8;
    const rng = seededRandom(0x51a7e55);
    const victimIndices = new Set<number>();
    victimIndices.add(Math.floor(rng() * workerCount));
    let second = Math.floor(rng() * workerCount);
    while (victimIndices.has(second)) {
      second = (second + 1) % workerCount;
    }
    victimIndices.add(second);
    const killAt = new Map<number, number>();
    for (const idx of victimIndices) {
      killAt.set(idx, Math.floor(rng() * iterations));
    }
    const workers = Array.from({ length: workerCount }, (_, idx) => {
      const handle = p.spawn('lock-worker', [
        fx.base,
        fx.stateRoot,
        '10000',
        JSON.stringify({
          mode: 'stress',
          iterations,
          oracleDir,
          oracleSection: 'stream',
        }),
      ]);
      return { idx, handle };
    });
    const survivors: number[] = [];
    let totalAcquired = 0;
    const allCleanFailures: string[] = [];
    await Promise.all(
      workers.map(async ({ idx, handle }) => {
        const killIteration = killAt.get(idx);
        for (let iteration = 0; iteration < iterations; iteration += 1) {
          const idlePromise = handle.waitForHook('idle', 15_000);
          idlePromise.catch(() => undefined);
          const outcome = await Promise.race([
            idlePromise.then((value) => ({ kind: 'idle' as const, value })),
            handle.result.then((value) => ({ kind: 'result' as const, value })),
          ]);
          if (outcome.kind === 'result') {
            throw new Error(
              `stress worker ${idx} exited before idle at iteration ${iteration}: ${JSON.stringify(outcome.value)}`,
            );
          }
          const idle = outcome.value as { iteration: number; pid: number };
          expect(idle.iteration, `worker ${idx} iteration`).toBe(iteration);
          if (killIteration === iteration) {
            handle.kill('SIGKILL');
            await handle.waitForExit();
            return;
          }
          await handle.resume();
        }
        const result = await handle.result;
        expect(result.ok).toBe(true);
        if (result.ok) {
          const value = lockWorkerResult(result.value);
          expect(value.trippedCount).toBe(0);
          expect(value.outcome).toBe('stress');
          totalAcquired += value.acquiredCount ?? 0;
          allCleanFailures.push(...(value.cleanFailures ?? []));
          survivors.push(idx);
        }
      }),
    );
    expect(survivors).toHaveLength(workerCount - victimIndices.size);
    expect(totalAcquired).toBeGreaterThan(0);
    expect(allCleanFailures.every((code) => code === 'lock-held' || code === 'lock-ambiguous')).toBe(true);
    expect(readOracleTrips(oracleDir)).toBe(0);
    // Lock is free after stress and still usable.
    expect(existsSync(fx.paths.lockPath)).toBe(false);
    const handle = await acquireLock(fx.base, { ...fx.ctx, timeoutMs: 2000 });
    expect((await releaseLock(handle, fx.ctx)).released).toBe(true);
    resetHeldLocksForTests();
  }, 30_000);


});

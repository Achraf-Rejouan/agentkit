import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { lockPaths, resetHeldLocksForTests } from '../../src/store/lock.js';
import { appendRecord } from '../../src/store/log.js';
import { ensureFilesystemProbe } from '../../src/store/probe.js';
import { parseLogLine } from '../../src/store/record.js';
import { verifyStream } from '../../src/store/verify.js';
import { ChildPool } from '../helpers/harness.js';
import {
  buildChain,
  makeLogFixture,
  serializeRecords,
  writeRaw,
  type LogFixture,
} from '../helpers/log-helpers.js';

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

function warmProbe(fx: LogFixture): void {
  const probe = ensureFilesystemProbe({
    stateRoot: fx.stateRoot,
    fs: fx.ctx.fs,
    now: new Date(),
  });
  expect(probe.ok).toBe(true);
}

function parseStream(file: string) {
  const text = readFileSync(file, 'utf8');
  expect(text.endsWith('\n')).toBe(true);
  return text
    .slice(0, -1)
    .split('\n')
    .map((line) => {
      const parsed = parseLogLine(Buffer.from(`${line}\n`, 'utf8'));
      if (!parsed.ok) {
        throw new Error(`invalid line: ${parsed.reason}`);
      }
      return parsed.record;
    });
}

function spawnLog(
  p: ChildPool,
  fx: LogFixture,
  options: Record<string, unknown>,
) {
  return p.spawn('log-worker', [
    fx.stateRoot,
    JSON.stringify({
      repoId: fx.repoId,
      timeoutMs: 15_000,
      ...options,
    }),
  ]);
}

describe('log chaos with real processes (spec §15.2)', () => {
  it('concurrent appenders to one stream never fork and produce one contiguous chain', async () => {
    const fx = makeLogFixture('chaos-concurrent-');
    warmProbe(fx);
    const p = pool();
    const workerCount = 6;
    const perWorker = 5;
    const workers = Array.from({ length: workerCount }, (_, workerId) =>
      spawnLog(p, fx, {
        stream: 'session',
        mode: 'concurrent',
        count: perWorker,
        workerId,
        waitForStart: true,
      }),
    );
    await Promise.all(workers.map((w) => w.waitForHook('ready', 15_000)));
    for (const w of workers) {
      await w.resume();
    }
    const results = await Promise.all(workers.map((w) => w.result));
    const reportedSeqs: number[] = [];
    for (const result of results) {
      expect(result.ok, result.ok ? '' : result.message).toBe(true);
      if (result.ok) {
        const value = result.value as { results: Array<{ seq: number }> };
        reportedSeqs.push(...value.results.map((r) => r.seq));
      }
    }
    expect(reportedSeqs).toHaveLength(workerCount * perWorker);
    expect([...reportedSeqs].sort((a, b) => a - b)).toEqual(
      Array.from({ length: workerCount * perWorker }, (_, i) => i),
    );
    const file = fx.layout.streamPath(fx.repoId, 'session');
    const records = parseStream(file);
    expect(records).toHaveLength(workerCount * perWorker);
    let prev: Hash | 'genesis' = 'genesis';
    const seen = new Set<string>();
    records.forEach((record, index) => {
      expect(record.seq).toBe(index);
      expect(record.prev).toBe(prev);
      prev = record.hash as Hash;
      const data = record.data as { worker: number; i: number };
      seen.add(`${data.worker}:${data.i}`);
    });
    expect(seen.size).toBe(workerCount * perWorker);
    const verification = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(verification).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: workerCount * perWorker - 1,
      recordCount: workerCount * perWorker,
      anchor: 'chain-only',
    });
    expect(existsSync(lockPaths(fx.layout.streamBase(fx.repoId, 'session')).lockPath)).toBe(
      false,
    );
  }, 30_000);

  it('two processes racing to recover a torn tail produce one recovery record and a valid chain', async () => {
    const fx = makeLogFixture('chaos-recovery-race-');
    warmProbe(fx);
    const seed = buildChain('race', [{ data: { seed: 0 } }, { data: { seed: 1 } }]);
    const torn = Buffer.from('{"torn":', 'utf8');
    const file = writeRawToFile(fx, 'race', Buffer.concat([serializeRecords(seed), torn]));
    void file;
    const p = pool();
    const workers = [0, 1].map((workerId) =>
      spawnLog(p, fx, {
        stream: 'race',
        mode: 'append',
        workerId,
        waitForStart: true,
      }),
    );
    await Promise.all(workers.map((w) => w.waitForHook('ready', 15_000)));
    for (const w of workers) {
      await w.resume();
    }
    const results = await Promise.all(workers.map((w) => w.result));
    for (const result of results) {
      expect(result.ok, result.ok ? '' : result.message).toBe(true);
    }
    const streamFile = fx.layout.streamPath(fx.repoId, 'race');
    const records = parseStream(streamFile);
    expect(records).toHaveLength(5);
    expect(records.map((r) => r.type)).toEqual([
      'event',
      'event',
      'log.recovered',
      'event',
      'event',
    ]);
    const recoveries = records.filter((r) => r.type === 'log.recovered');
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]!.data).toEqual({
      discardedBytes: torn.length,
      lastValidSeq: 1,
      cause: 'torn-tail',
    });
    records.forEach((record, index) => {
      expect(record.seq).toBe(index);
      if (index > 0) {
        expect(record.prev).toBe(records[index - 1]!.hash);
      }
    });
    const workersSeen = records
      .filter((r) => r.type === 'event' && (r.data as { seed?: number }).seed === undefined)
      .map((r) => (r.data as { worker: number }).worker)
      .sort();
    expect(workersSeen).toEqual([0, 1]);
    const verification = verifyStream(fx.layout, fx.repoId, 'race', { skipCache: true });
    expect(verification.state).toBe('verified');
    expect(verification.recordCount).toBe(5);
    expect(verification.anomaly).toBeUndefined();
  }, 30_000);

  it('recovers after a writer is killed with SIGKILL mid-write, taking over the dead lock and recording lock.stolen', async () => {
    const fx = makeLogFixture('chaos-kill-');
    warmProbe(fx);
    const seed = await appendRecord(fx.layout, fx.repoId, 'crash', fx.ctx, {
      type: 'event',
      data: { seed: true },
    });
    const p = pool();
    const worker = spawnLog(p, fx, {
      stream: 'crash',
      mode: 'hold-partial',
    });
    const partial = (await worker.waitForHook('partial', 15_000)) as {
      pid: number;
      bytes: number;
    };
    expect(partial.bytes).toBeGreaterThan(0);
    worker.kill('SIGKILL');
    await worker.waitForExit(5_000);
    const base = fx.layout.streamBase(fx.repoId, 'crash');
    const paths = lockPaths(base);
    expect(existsSync(paths.lockPath)).toBe(true);
    expect(existsSync(paths.mutexPath)).toBe(false);
    const result = await appendRecord(fx.layout, fx.repoId, 'crash', fx.ctx, {
      type: 'event',
      data: { afterCrash: true },
    });
    expect(result.stolenRecord?.type).toBe('lock.stolen');
    expect(JSON.stringify(result.stolenRecord)).not.toContain('"pid"');
    expect(JSON.stringify(result.stolenRecord)).not.toContain('"host"');
    const records = parseStream(seed.file);
    expect(records.map((r) => r.type)).toEqual([
      'event',
      'log.recovered',
      'lock.stolen',
      'event',
    ]);
    expect(records[1]!.data).toEqual({
      discardedBytes: partial.bytes,
      lastValidSeq: 0,
      cause: 'torn-tail',
    });
    expect((records[2]!.data as { reason: string }).reason).toBe('owner-dead');
    expect(records[3]).toEqual(result.record);
    records.forEach((record, index) => {
      expect(record.seq).toBe(index);
      if (index > 0) {
        expect(record.prev).toBe(records[index - 1]!.hash);
      }
    });
    const verification = verifyStream(fx.layout, fx.repoId, 'crash', { skipCache: true });
    expect(verification.state).toBe('verified');
    expect(verification.recordCount).toBe(4);
    expect(verification.anomaly).toBeUndefined();
    expect(existsSync(paths.lockPath)).toBe(false);
    void path;
  }, 30_000);
});

function writeRawToFile(fx: LogFixture, stream: string, bytes: Buffer): string {
  const file = fx.layout.streamPath(fx.repoId, stream);
  writeRaw(file, bytes);
  return file;
}

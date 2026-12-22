import { realFsOps } from '../../src/store/fsops.js';
import { acquireLock } from '../../src/store/lock.js';
import { appendRecord } from '../../src/store/log.js';
import { createLayout, ensureRepoDirs } from '../../src/store/paths.js';
import { createRealReaders } from '../../src/store/process.js';
import { barrierPoint, runChild } from './barrier.js';

interface LogWorkerOptions {
  repoId: string;
  stream: string;
  mode: 'append' | 'concurrent' | 'hold-partial';
  count?: number;
  workerId?: number;
  waitForStart?: boolean;
  timeoutMs?: number;
}

function writeAll(fd: number, bytes: Buffer): number {
  let written = 0;
  while (written < bytes.length) {
    const n = realFsOps.write(fd, bytes, written, bytes.length - written, null);
    if (n <= 0) {
      throw new Error('short write');
    }
    written += n;
  }
  return written;
}

runChild(async () => {
  const stateRoot = process.argv[2]!;
  const options = JSON.parse(process.argv[3] ?? '{}') as LogWorkerOptions;
  const layout = createLayout(stateRoot);
  const repoId = options.repoId;
  const stream = options.stream;
  ensureRepoDirs(layout, repoId);
  const ctx = {
    stateRoot,
    fs: realFsOps,
    readers: createRealReaders(),
    timeoutMs: options.timeoutMs ?? 15_000,
  };

  if (options.mode === 'hold-partial') {
    const base = layout.streamBase(repoId, stream);
    await acquireLock(base, ctx);
    const file = layout.streamPath(repoId, stream);
    const fd = realFsOps.open(file, 'a+', 0o600);
    let written: number;
    try {
      const partial = Buffer.from(`{"v":1,"stream":"${stream}","partial":true`, 'utf8');
      written = writeAll(fd, partial);
    } finally {
      realFsOps.close(fd);
    }
    await barrierPoint('partial', { pid: process.pid, bytes: written });
    return { pid: process.pid };
  }

  if (options.waitForStart === true) {
    await barrierPoint('ready', { pid: process.pid });
  }

  if (options.mode === 'append') {
    const result = await appendRecord(layout, repoId, stream, ctx, {
      type: 'event',
      data: { worker: options.workerId ?? 0, i: 0 },
    });
    return {
      pid: process.pid,
      seq: result.record.seq,
      hash: result.record.hash,
      type: result.record.type,
      recovered: result.recovered?.record.seq ?? null,
      stolen: result.stolenRecord?.seq ?? null,
    };
  }

  const count = options.count ?? 1;
  const results: Array<{ seq: number; hash: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const result = await appendRecord(layout, repoId, stream, ctx, {
      type: 'event',
      data: { worker: options.workerId ?? 0, i },
    });
    results.push({ seq: result.record.seq, hash: result.record.hash });
  }
  return { pid: process.pid, results };
});

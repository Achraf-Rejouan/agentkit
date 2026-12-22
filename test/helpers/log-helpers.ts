import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Hash } from '../../src/schema/hash.js';
import type { JsonValue } from '../../src/schema/primitives.js';
import { realFsOps, type FsOps } from '../../src/store/fsops.js';
import type { LockContext } from '../../src/store/lock.js';
import { LEDGER_STREAM } from '../../src/store/log.js';
import { ensureRepoDirs, createLayout, type StoreLayout } from '../../src/store/paths.js';
import { createRealReaders, type SysReaders } from '../../src/store/process.js';
import { buildLogRecord, serializeLogLine } from '../../src/store/record.js';
import type { LogRecord } from '../../src/schema/records.js';
import { makeTempDir } from './harness.js';

export const TEST_REPO_ID = '0123456789abcdef';

export interface LogFixture {
  root: string;
  stateRoot: string;
  layout: StoreLayout;
  repoId: string;
  ctx: LockContext;
}

export function makeLogFixture(
  prefix: string,
  options: {
    fs?: FsOps;
    readers?: SysReaders;
    timeoutMs?: number;
    repoId?: string;
  } = {},
): LogFixture {
  const root = makeTempDir(prefix);
  const stateRoot = path.join(root, 'state');
  const layout = createLayout(stateRoot);
  const repoId = options.repoId ?? TEST_REPO_ID;
  ensureRepoDirs(layout, repoId);
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const ctx: LockContext = {
    stateRoot,
    fs: options.fs ?? realFsOps,
    readers: options.readers ?? createRealReaders(),
    timeoutMs: options.timeoutMs ?? 2000,
  };
  return { root, stateRoot, layout, repoId, ctx };
}

export function fixedReaders(now: () => Date, base: SysReaders = createRealReaders()): SysReaders {
  return { ...base, now };
}

export function steppingClock(startMs: number, stepMs = 1000): SysReaders {
  let current = startMs;
  const base = createRealReaders();
  return {
    ...base,
    now: () => {
      const value = new Date(current);
      current += stepMs;
      return value;
    },
  };
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export interface ChainSpec {
  type?: LogRecord['type'];
  data?: JsonValue;
  ts?: string;
}

export function buildChain(
  stream: string,
  specs: ChainSpec[],
  options: { startSeq?: number; prev?: Hash | 'genesis'; startTsMs?: number } = {},
): LogRecord[] {
  let seq = options.startSeq ?? 0;
  let prev: Hash | 'genesis' = options.prev ?? 'genesis';
  let tsMs = options.startTsMs ?? Date.parse('2026-01-01T00:00:00.000Z');
  const records: LogRecord[] = [];
  for (const spec of specs) {
    const record = buildLogRecord({
      stream,
      seq,
      ts: spec.ts ?? iso(tsMs),
      prev,
      type: spec.type ?? 'event',
      data: spec.data ?? { seq },
    });
    records.push(record);
    prev = record.hash as Hash;
    seq += 1;
    tsMs += 1000;
  }
  return records;
}

export function serializeRecords(records: LogRecord[]): Buffer {
  return Buffer.concat(records.map((record) => serializeLogLine(record)));
}

export function writeRaw(file: string, bytes: Buffer | string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, bytes, { mode: 0o600 });
}

export function writeStream(
  fx: LogFixture,
  stream: string,
  records: LogRecord[],
  fileName?: string,
): string {
  const dir = fx.layout.streamsDir(fx.repoId);
  const file = path.join(dir, fileName ?? `${stream}.jsonl`);
  writeRaw(file, serializeRecords(records));
  return file;
}

export function buildLedgerChain(
  entries: Array<{ stream: string; seq: number; head: Hash }>,
  startSeq = 0,
): LogRecord[] {
  return buildChain(
    LEDGER_STREAM,
    entries.map((entry) => ({
      type: 'checkpoint' as const,
      data: { stream: entry.stream, seq: entry.seq, head: entry.head },
    })),
    { startSeq },
  );
}

export function writeLedger(fx: LogFixture, records: LogRecord[]): string {
  const file = fx.layout.ledgerPath(fx.repoId);
  writeRaw(file, serializeRecords(records));
  return file;
}

export function dirtyDirs(fx: LogFixture): string[] {
  const dir = fx.layout.repoDir(fx.repoId);
  return [dir, fx.layout.streamsDir(fx.repoId), fx.layout.ledgerDir(fx.repoId)];
}

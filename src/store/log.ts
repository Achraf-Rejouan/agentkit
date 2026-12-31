import { readdirSync } from 'node:fs';
import path from 'node:path';
import { canonicalize } from '../schema/canonicalize.js';
import type { LogRecord } from '../schema/records.js';
import type { Hash } from '../schema/hash.js';
import type { JsonValue } from '../schema/primitives.js';
import { SPILL_THRESHOLD_BYTES, writeBlob } from './blob.js';
import { realFsOps, type FsOps } from './fsops.js';
import {
  acquireLock,
  beginAppendFence,
  buildLockStolenData,
  finishAppendFence,
  releaseLock,
  type LockContext,
  type LockHandle,
} from './lock.js';
import { recordStoreFailure } from './flags.js';
import { ensureRepoDirs, ensureStateDirs, type StoreLayout } from './paths.js';
import {
  buildLogRecord,
  parseLogLine,
  serializeLogLine,
  type RecordType,
} from './record.js';

export const LEDGER_STREAM = '_ledger';
export const TRUST_STREAM = '_trust';

export class QuarantineRequiredError extends Error {
  readonly reason: string;
  readonly file: string;
  constructor(reason: string, file: string) {
    super(`stream requires quarantine: ${reason}`);
    this.name = 'QuarantineRequiredError';
    this.reason = reason;
    this.file = file;
  }
}

export class LedgerCorruptError extends Error {
  constructor() {
    super('ledger last line is invalid and cannot be quarantined into itself');
    this.name = 'LedgerCorruptError';
  }
}

export class AppendFenceError extends Error {
  readonly violation: 'lock-lost' | 'lock-violation';
  constructor(violation: 'lock-lost' | 'lock-violation') {
    super(`append fence failed: ${violation}`);
    this.name = 'AppendFenceError';
    this.violation = violation;
  }
}

export interface AppendInput {
  type: RecordType;
  data: JsonValue;
  ts?: string;
}

export interface AppendTarget {
  file: string;
  stream: string;
  layout?: StoreLayout;
  repoId?: string;
}

export interface RecoveryInfo {
  discardedBytes: number;
  lastValidSeq: number;
  cause: 'torn-tail' | 'nul-tail';
  record: LogRecord;
}

export interface AppendResult {
  record: LogRecord;
  file: string;
  recovered?: RecoveryInfo;
  stolenRecord?: LogRecord;
  quarantined?: { file: string; replacement: string; lastTrustedSeq: number };
  violation?: 'lock-violation';
}

export interface StreamSegment {
  segment: number;
  file: string;
  fileName: string;
}

export function listStreamSegments(
  layout: StoreLayout,
  repoId: string,
  session: string,
): StreamSegment[] {
  const dir = layout.streamsDir(repoId);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const baseName = `${session}.jsonl`;
  const result: StreamSegment[] = [];
  for (const name of names) {
    if (name === baseName) {
      result.push({ segment: 0, file: path.join(dir, name), fileName: name });
      continue;
    }
    if (!name.startsWith(`${session}~`) || !name.endsWith('.jsonl')) {
      continue;
    }
    const middle = name.slice(session.length + 1, -'.jsonl'.length);
    if (!/^[1-9][0-9]*$/.test(middle)) {
      continue;
    }
    result.push({
      segment: Number(middle),
      file: path.join(dir, name),
      fileName: name,
    });
  }
  result.sort((a, b) => a.segment - b.segment);
  return result;
}

export function resolveActiveStream(
  layout: StoreLayout,
  repoId: string,
  session: string,
): StreamSegment {
  const segments = listStreamSegments(layout, repoId, session);
  const highest = segments[segments.length - 1];
  if (highest !== undefined) {
    return highest;
  }
  const base = layout.streamBase(repoId, session);
  return { segment: 0, file: `${base}.jsonl`, fileName: path.basename(`${base}.jsonl`) };
}

function readRange(fs: FsOps, fd: number, start: number, end: number): Buffer {
  if (end <= start) {
    return Buffer.alloc(0);
  }
  const out = Buffer.alloc(end - start);
  let read = 0;
  while (read < out.length) {
    const n = fs.read(fd, out, read, out.length - read, start + read);
    if (n <= 0) {
      throw new Error('unexpected EOF while reading log');
    }
    read += n;
  }
  return out;
}

function findLastNewline(fs: FsOps, fd: number, before: number): number {
  const chunk = Buffer.alloc(4096);
  let end = before;
  while (end > 0) {
    const start = Math.max(0, end - chunk.length);
    const len = end - start;
    const n = fs.read(fd, chunk, 0, len, start);
    if (n <= 0) {
      break;
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      if (chunk[i] === 0x0a) {
        return start + i;
      }
    }
    end = start;
  }
  return -1;
}

function rangeAllZero(fs: FsOps, fd: number, start: number, end: number): boolean {
  const chunk = Buffer.alloc(4096);
  let pos = start;
  while (pos < end) {
    const len = Math.min(chunk.length, end - pos);
    const n = fs.read(fd, chunk, 0, len, pos);
    if (n <= 0) {
      return false;
    }
    for (let i = 0; i < n; i += 1) {
      if (chunk[i] !== 0) {
        return false;
      }
    }
    pos += n;
  }
  return true;
}

interface TailState {
  limit: number;
  tailLen: number;
  lastSeq: number;
  prev: Hash | 'genesis';
  cause?: 'torn-tail' | 'nul-tail';
  invalid?: string;
}

function inspectTail(fs: FsOps, fd: number, size: number): TailState {
  if (size === 0) {
    return { limit: 0, tailLen: 0, lastSeq: -1, prev: 'genesis' };
  }
  const lastLf = findLastNewline(fs, fd, size);
  const limit = lastLf + 1;
  const tailLen = size - limit;
  let lastSeq = -1;
  let prev: Hash | 'genesis' = 'genesis';
  if (limit > 0) {
    const prevLf = findLastNewline(fs, fd, limit - 1);
    const lineStart = prevLf + 1;
    const line = readRange(fs, fd, lineStart, limit);
    const parsed = parseLogLine(line);
    if (!parsed.ok) {
      return {
        limit,
        tailLen,
        lastSeq: -1,
        prev: 'genesis',
        ...(tailLen > 0
          ? { cause: rangeAllZero(fs, fd, limit, size) ? 'nul-tail' : 'torn-tail' }
          : {}),
        invalid: parsed.reason,
      };
    }
    lastSeq = parsed.record.seq;
    prev = parsed.record.hash as Hash;
  }
  if (tailLen > 0) {
    return {
      limit,
      tailLen,
      lastSeq,
      prev,
      cause: rangeAllZero(fs, fd, limit, size) ? 'nul-tail' : 'torn-tail',
    };
  }
  return { limit, tailLen, lastSeq, prev };
}

function writeAll(fs: FsOps, fd: number, bytes: Buffer): number {
  let written = 0;
  while (written < bytes.length) {
    const n = fs.write(fd, bytes, written, bytes.length - written, null);
    if (n <= 0) {
      throw new Error('short write');
    }
    written += n;
  }
  return written;
}

function prepareRecord(
  target: AppendTarget,
  seq: number,
  prev: Hash | 'genesis',
  ts: string,
  input: AppendInput,
  fs: FsOps,
): { record: LogRecord; line: Buffer } {
  const full = buildLogRecord({
    stream: target.stream,
    seq,
    ts,
    prev,
    type: input.type,
    data: input.data,
  });
  const fullLine = serializeLogLine(full);
  if (fullLine.length <= SPILL_THRESHOLD_BYTES) {
    return { record: full, line: fullLine };
  }
  if (target.layout === undefined || target.repoId === undefined) {
    throw new Error('blob store context is required for spilled records');
  }
  const ref = writeBlob(target.layout, target.repoId, input.data, fs);
  const spilled = buildLogRecord({
    stream: target.stream,
    seq,
    ts,
    prev,
    type: input.type,
    data: { $blob: ref.$blob, bytes: ref.bytes },
  });
  return { record: spilled, line: serializeLogLine(spilled) };
}

interface WriteOutcome {
  record: LogRecord;
  violation?: 'lock-violation';
}

async function writeRecordBytes(
  handle: LockHandle,
  ctx: Pick<LockContext, 'fs' | 'readers' | 'hooks' | 'stateRoot'>,
  fd: number,
  record: LogRecord,
  line: Buffer,
): Promise<WriteOutcome> {
  const begin = await beginAppendFence(handle, ctx);
  if (!begin.ok) {
    recordStoreFailure(
      ctx.stateRoot ?? path.dirname(handle.base),
      'lock-lost',
      path.basename(handle.base),
      ctx.readers.now().toISOString(),
    );
    throw new AppendFenceError('lock-lost');
  }
  const size0 = ctx.fs.fstat(fd).size;
  const written = writeAll(ctx.fs, fd, line);
  const finish = finishAppendFence(handle, { fs: ctx.fs, stateRoot: ctx.stateRoot }, fd, size0, written);
  if (!finish.ok) {
    recordStoreFailure(
      ctx.stateRoot ?? path.dirname(handle.base),
      'lock-violation',
      path.basename(handle.base),
      ctx.readers.now().toISOString(),
    );
    return { record, violation: 'lock-violation' };
  }
  return { record };
}

export interface UnderLockOptions {
  allowQuarantineSignal?: boolean;
}

export async function appendRecordUnderLock(
  handle: LockHandle,
  ctx: Pick<LockContext, 'fs' | 'readers' | 'hooks' | 'stateRoot'>,
  target: AppendTarget,
  input: AppendInput,
): Promise<{ result: AppendResult; quarantineReason?: string }> {
  const fs = ctx.fs;
  let fd: number;
  try {
    fd = fs.open(target.file, 'a+', 0o600);
  } catch (error) {
    throw error;
  }
  try {
    fs.chmod(target.file, 0o600);
    const size = fs.fstat(fd).size;
    const sizeNum = Number(size);
    const tail = inspectTail(fs, fd, sizeNum);
    if (tail.invalid !== undefined) {
      if (target.stream === LEDGER_STREAM) {
        throw new LedgerCorruptError();
      }
      throw new QuarantineRequiredError(tail.invalid, target.file);
    }
    let seq = tail.lastSeq + 1;
    let prev: Hash | 'genesis' = tail.prev;
    let recovered: RecoveryInfo | undefined;
    if (tail.tailLen > 0) {
      fs.ftruncate(fd, tail.limit);
      fs.fsync(fd);
      const cause = tail.cause ?? 'torn-tail';
      const ts = ctx.readers.now().toISOString();
      const recInput: AppendInput = {
        type: 'log.recovered',
        data: {
          discardedBytes: tail.tailLen,
          lastValidSeq: tail.lastSeq,
          cause,
        },
        ts,
      };
      const prep = prepareRecord(target, seq, prev, ts, recInput, fs);
      const outcome = await writeRecordBytes(handle, ctx, fd, prep.record, prep.line);
      recovered = {
        discardedBytes: tail.tailLen,
        lastValidSeq: tail.lastSeq,
        cause,
        record: outcome.record,
      };
      seq += 1;
      prev = outcome.record.hash as Hash;
      if (outcome.violation !== undefined) {
        return {
          result: {
            record: outcome.record,
            file: target.file,
            recovered,
            violation: outcome.violation,
          },
        };
      }
    }
    const ts = input.ts ?? ctx.readers.now().toISOString();
    const prep = prepareRecord(target, seq, prev, ts, input, fs);
    const outcome = await writeRecordBytes(handle, ctx, fd, prep.record, prep.line);
    const result: AppendResult = { record: outcome.record, file: target.file };
    if (recovered !== undefined) {
      result.recovered = recovered;
    }
    if (outcome.violation !== undefined) {
      result.violation = outcome.violation;
    }
    return { result };
  } finally {
    try {
      fs.close(fd);
    } catch {
      // ignore close failure after an error
    }
  }
}

export async function fsyncFile(file: string, fs: FsOps = realFsOps): Promise<void> {
  const fd = fs.open(file, 'r');
  try {
    fs.fsync(fd);
  } finally {
    fs.close(fd);
  }
}

export interface HighLevelAppendOptions {
  ts?: string;
}

export async function appendRecord(
  layout: StoreLayout,
  repoId: string,
  session: string,
  ctx: LockContext,
  input: AppendInput,
  options: HighLevelAppendOptions = {},
): Promise<AppendResult> {
  if (session === LEDGER_STREAM) {
    // Ledger appends use the same algorithm but never auto-quarantine into themselves.
    return appendRecordAt(layout, repoId, session, layout.ledgerBase(repoId), layout.ledgerPath(repoId), ctx, input, options);
  }
  ensureRepoDirs(layout, repoId);
  const base = layout.streamBase(repoId, session);
  let lastQuarantined: AppendResult['quarantined'];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const handle = await acquireLock(base, ctx);
    try {
      const active = resolveActiveStream(layout, repoId, session);
      const target: AppendTarget = { file: active.file, stream: session, layout, repoId };
      let stolenRecord: LogRecord | undefined;
      try {
        if (handle.takeover !== undefined) {
          const stolen = await appendRecordUnderLock(
            handle,
            ctx,
            target,
            { type: 'lock.stolen', data: buildLockStolenData(handle.takeover) },
          );
          stolenRecord = stolen.result.record;
        }
        const appended = await appendRecordUnderLock(handle, ctx, target, {
          ...input,
          ...(options.ts !== undefined ? { ts: options.ts } : {}),
        });
        const release = await releaseLock(handle, ctx);
        if (!release.released && release.violation !== undefined) {
          recordStoreFailure(layout.stateRoot, release.violation, session, ctx.readers.now().toISOString());
        }
        const result: AppendResult = {
          record: appended.result.record,
          file: active.file,
        };
        if (appended.result.recovered !== undefined) {
          result.recovered = appended.result.recovered;
        }
        if (stolenRecord !== undefined) {
          result.stolenRecord = stolenRecord;
        }
        if (appended.result.violation !== undefined) {
          result.violation = appended.result.violation;
        }
        if (lastQuarantined !== undefined) {
          result.quarantined = lastQuarantined;
        }
        return result;
      } catch (error) {
        await releaseLock(handle, ctx);
        if (error instanceof QuarantineRequiredError) {
          const { repairStream } = await import('./repair.js');
          const repaired = await repairStream(layout, repoId, session, ctx, {
            reason: error.reason,
          });
          lastQuarantined = {
            file: repaired.file,
            replacement: repaired.replacement,
            lastTrustedSeq: repaired.lastTrustedSeq,
          };
          continue;
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof QuarantineRequiredError) {
        continue;
      }
      throw error;
    }
  }
  throw new Error('append failed after repeated quarantine attempts');
}

async function appendRecordAt(
  layout: StoreLayout,
  repoId: string,
  stream: string,
  base: string,
  file: string,
  ctx: LockContext,
  input: AppendInput,
  options: HighLevelAppendOptions,
): Promise<AppendResult> {
  ensureRepoDirs(layout, repoId);
  const handle = await acquireLock(base, ctx);
  try {
    const target: AppendTarget = { file, stream, layout, repoId };
    let stolenRecord: LogRecord | undefined;
    if (handle.takeover !== undefined) {
      const stolen = await appendRecordUnderLock(handle, ctx, target, {
        type: 'lock.stolen',
        data: buildLockStolenData(handle.takeover),
      });
      stolenRecord = stolen.result.record;
    }
    const appended = await appendRecordUnderLock(handle, ctx, target, {
      ...input,
      ...(options.ts !== undefined ? { ts: options.ts } : {}),
    });
    const release = await releaseLock(handle, ctx);
    if (!release.released && release.violation !== undefined) {
      recordStoreFailure(layout.stateRoot, release.violation, stream, ctx.readers.now().toISOString());
    }
    const result: AppendResult = { record: appended.result.record, file };
    if (appended.result.recovered !== undefined) {
      result.recovered = appended.result.recovered;
    }
    if (stolenRecord !== undefined) {
      result.stolenRecord = stolenRecord;
    }
    if (appended.result.violation !== undefined) {
      result.violation = appended.result.violation;
    }
    return result;
  } catch (error) {
    await releaseLock(handle, ctx);
    throw error;
  }
}


/**
 * Append a record to the user-level `_trust` stream (spec §6.1): its own
 * lock base `trust/_trust`, chain-only verification, shared across repos.
 */
export async function appendUserTrustRecord(
  layout: StoreLayout,
  ctx: LockContext,
  input: AppendInput,
): Promise<AppendResult> {
  ensureStateDirs(layout);
  const handle = await acquireLock(layout.trustBase, ctx);
  try {
    const target: AppendTarget = { file: layout.trustStreamPath, stream: TRUST_STREAM };
    let stolenRecord: LogRecord | undefined;
    if (handle.takeover !== undefined) {
      const stolen = await appendRecordUnderLock(handle, ctx, target, {
        type: 'lock.stolen',
        data: buildLockStolenData(handle.takeover),
      });
      stolenRecord = stolen.result.record;
    }
    const appended = await appendRecordUnderLock(handle, ctx, target, input);
    const release = await releaseLock(handle, ctx);
    if (!release.released && release.violation !== undefined) {
      recordStoreFailure(layout.stateRoot, release.violation, TRUST_STREAM, ctx.readers.now().toISOString());
    }
    const result: AppendResult = { record: appended.result.record, file: layout.trustStreamPath };
    if (appended.result.recovered !== undefined) {
      result.recovered = appended.result.recovered;
    }
    if (stolenRecord !== undefined) {
      result.stolenRecord = stolenRecord;
    }
    if (appended.result.violation !== undefined) {
      result.violation = appended.result.violation;
    }
    return result;
  } catch (error) {
    await releaseLock(handle, ctx);
    throw error;
  }
}

export async function appendForcedLockStolen(
  layout: StoreLayout,
  repoId: string,
  session: string,
  ctx: LockContext,
): Promise<AppendResult> {
  ensureRepoDirs(layout, repoId);
  const isLedger = session === LEDGER_STREAM;
  const base = isLedger ? layout.ledgerBase(repoId) : layout.streamBase(repoId, session);
  const handle = await acquireLock(base, ctx);
  try {
    const file = isLedger
      ? layout.ledgerPath(repoId)
      : resolveActiveStream(layout, repoId, session).file;
    const target: AppendTarget = { file, stream: session, layout, repoId };
    const appended = await appendRecordUnderLock(handle, ctx, target, {
      type: 'lock.stolen',
      data: { reason: 'forced' },
    });
    const release = await releaseLock(handle, ctx);
    if (!release.released && release.violation !== undefined) {
      recordStoreFailure(layout.stateRoot, release.violation, session, ctx.readers.now().toISOString());
    }
    const result: AppendResult = { record: appended.result.record, file };
    if (appended.result.recovered !== undefined) {
      result.recovered = appended.result.recovered;
    }
    if (appended.result.violation !== undefined) {
      result.violation = appended.result.violation;
    }
    return result;
  } catch (error) {
    await releaseLock(handle, ctx);
    throw error;
  }
}

export async function appendToSegment(
  layout: StoreLayout,
  repoId: string,
  session: string,
  fileName: string,
  ctx: LockContext,
  input: AppendInput,
): Promise<AppendResult> {
  ensureRepoDirs(layout, repoId);
  const base = layout.streamBase(repoId, session);
  const file = path.join(layout.streamsDir(repoId), fileName);
  const handle = await acquireLock(base, ctx);
  try {
    const target: AppendTarget = { file, stream: session, layout, repoId };
    const appended = await appendRecordUnderLock(handle, ctx, target, input);
    await releaseLock(handle, ctx);
    return { record: appended.result.record, file };
  } catch (error) {
    await releaseLock(handle, ctx);
    throw error;
  }
}

export function canonicalDataBytes(data: JsonValue): Buffer {
  return Buffer.from(canonicalize(data), 'utf8');
}

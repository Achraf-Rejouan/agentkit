import path from 'node:path';
import { randomHex, type Hash } from '../schema/hash.js';
import type { FsOps } from './fsops.js';
import type { LockContext } from './lock.js';
import {
  LEDGER_STREAM,
  appendRecord,
  appendToSegment,
  resolveActiveStream,
} from './log.js';
import { ensureRepoDirs, type StoreLayout } from './paths.js';
import { parseLogLine } from './record.js';
import {
  verifyLedger,
  verifyStreamDetailed,
  type QuarantineLedgerEntry,
} from './verify.js';

export interface RepairOptions {
  reason?: string;
}

export interface RepairResult {
  repaired: boolean;
  idempotent?: boolean;
  file: string;
  replacement: string;
  lastTrustedSeq: number;
  lastTrustedHead: Hash | 'genesis';
  reason: string;
  corruptFile?: string;
  ledgerSeq?: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function exists(fs: FsOps, target: string): boolean {
  try {
    fs.lstat(target);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

function nextReplacementName(session: string, currentFileName: string): string {
  if (currentFileName === `${session}.jsonl`) {
    return `${session}~1.jsonl`;
  }
  const prefix = `${session}~`;
  if (currentFileName.startsWith(prefix) && currentFileName.endsWith('.jsonl')) {
    const middle = currentFileName.slice(prefix.length, -'.jsonl'.length);
    if (/^[1-9][0-9]*$/.test(middle)) {
      return `${session}~${Number(middle) + 1}.jsonl`;
    }
  }
  return `${session}~1.jsonl`;
}

function entryMatchesPrevious(
  record: unknown,
  entry: QuarantineLedgerEntry,
): boolean {
  if (typeof record !== 'object' || record === null) {
    return false;
  }
  const r = record as {
    type?: string;
    seq?: number;
    data?: { previous?: Record<string, unknown> };
  };
  if (r.type !== 'stream.continued' || r.seq !== 0) {
    return false;
  }
  const previous = r.data?.previous;
  if (previous === undefined) {
    return false;
  }
  return (
    previous.file === entry.file &&
    previous.lastTrustedSeq === entry.lastTrustedSeq &&
    previous.lastTrustedHead === entry.lastTrustedHead &&
    previous.reason === entry.reason
  );
}

function replacementInitialized(
  file: string,
  entry: QuarantineLedgerEntry,
  fs: FsOps,
): boolean {
  if (!exists(fs, file)) {
    return false;
  }
  let bytes: Buffer;
  try {
    bytes = fs.readFile(file);
  } catch {
    return false;
  }
  if (bytes.length === 0) {
    return false;
  }
  const firstLf = bytes.indexOf(0x0a);
  if (firstLf < 0) {
    return false;
  }
  const parsed = parseLogLine(bytes.subarray(0, firstLf + 1));
  if (!parsed.ok) {
    return false;
  }
  return entryMatchesPrevious(parsed.record, entry);
}

async function ensureReplacement(
  layout: StoreLayout,
  repoId: string,
  session: string,
  entry: QuarantineLedgerEntry,
  ctx: LockContext,
): Promise<void> {
  const dir = layout.streamsDir(repoId);
  const file = path.join(dir, entry.replacement);
  if (replacementInitialized(file, entry, ctx.fs)) {
    return;
  }
  if (exists(ctx.fs, file)) {
    const bytes = ctx.fs.readFile(file);
    if (bytes.length > 0 && bytes.indexOf(0x0a) < 0) {
      const fd = ctx.fs.open(file, 'r+', 0o600);
      try {
        ctx.fs.ftruncate(fd, 0);
        ctx.fs.fsync(fd);
      } finally {
        ctx.fs.close(fd);
      }
    } else if (bytes.length > 0) {
      throw new Error(`replacement segment ${entry.replacement} does not start with the recorded stream.continued record`);
    }
  }
  await appendToSegment(layout, repoId, session, entry.replacement, ctx, {
    type: 'stream.continued',
    data: {
      previous: {
        file: entry.file,
        lastTrustedSeq: entry.lastTrustedSeq,
        lastTrustedHead: entry.lastTrustedHead,
        reason: entry.reason,
      },
    },
  });
}

function corruptTarget(layout: StoreLayout, repoId: string, session: string, ctx: LockContext): string {
  const dir = layout.streamsDir(repoId);
  const timestamp = ctx.readers.now().toISOString().replace(/[:.]/g, '-');
  let candidate = path.join(dir, `${session}.corrupt-${timestamp}`);
  if (exists(ctx.fs, candidate)) {
    candidate = `${candidate}-${randomHex(4)}`;
  }
  return candidate;
}

function renameOriginalIfExists(
  layout: StoreLayout,
  repoId: string,
  session: string,
  fileName: string,
  ctx: LockContext,
): string | undefined {
  const dir = layout.streamsDir(repoId);
  const file = path.join(dir, fileName);
  if (!exists(ctx.fs, file)) {
    return undefined;
  }
  const target = corruptTarget(layout, repoId, session, ctx);
  ctx.fs.rename(file, target);
  return target;
}

export async function repairStream(
  layout: StoreLayout,
  repoId: string,
  session: string,
  ctx: LockContext,
  options: RepairOptions = {},
): Promise<RepairResult> {
  ensureRepoDirs(layout, repoId);
  const active = resolveActiveStream(layout, repoId, session);
  const ledger = verifyLedger(layout, repoId, { fs: ctx.fs });
  let lastEntry: QuarantineLedgerEntry | undefined;
  for (let i = ledger.quarantines.length - 1; i >= 0; i -= 1) {
    const candidate = ledger.quarantines[i]!;
    if (candidate.stream === session) {
      lastEntry = candidate;
      break;
    }
  }
  const dir = layout.streamsDir(repoId);

  if (lastEntry !== undefined && lastEntry.replacement === active.fileName) {
    const file = path.join(dir, active.fileName);
    if (!replacementInitialized(file, lastEntry, ctx.fs)) {
      renameOriginalIfExists(layout, repoId, session, lastEntry.file, ctx);
      await ensureReplacement(layout, repoId, session, lastEntry, ctx);
      return {
        repaired: true,
        idempotent: true,
        file: lastEntry.file,
        replacement: lastEntry.replacement,
        lastTrustedSeq: lastEntry.lastTrustedSeq,
        lastTrustedHead: lastEntry.lastTrustedHead,
        reason: lastEntry.reason,
        ledgerSeq: lastEntry.ledgerSeq,
      };
    }
    const detail = verifyStreamDetailed(layout, repoId, session, { fs: ctx.fs });
    if (detail.verification.anomaly === undefined) {
      return {
        repaired: false,
        idempotent: true,
        file: lastEntry.file,
        replacement: lastEntry.replacement,
        lastTrustedSeq: lastEntry.lastTrustedSeq,
        lastTrustedHead: lastEntry.lastTrustedHead,
        reason: lastEntry.reason,
        ledgerSeq: lastEntry.ledgerSeq,
      };
    }
  } else if (lastEntry !== undefined && lastEntry.file === active.fileName) {
    const corruptFile = renameOriginalIfExists(layout, repoId, session, lastEntry.file, ctx);
    await ensureReplacement(layout, repoId, session, lastEntry, ctx);
    const result: RepairResult = {
      repaired: true,
      idempotent: true,
      file: lastEntry.file,
      replacement: lastEntry.replacement,
      lastTrustedSeq: lastEntry.lastTrustedSeq,
      lastTrustedHead: lastEntry.lastTrustedHead,
      reason: lastEntry.reason,
      ledgerSeq: lastEntry.ledgerSeq,
    };
    if (corruptFile !== undefined) {
      result.corruptFile = corruptFile;
    }
    return result;
  }

  const detail = verifyStreamDetailed(layout, repoId, session, { fs: ctx.fs });
  const anomaly = detail.verification.anomaly;
  if (anomaly === undefined) {
    return {
      repaired: false,
      file: active.fileName,
      replacement: active.fileName,
      lastTrustedSeq: detail.verification.trustedThroughSeq,
      lastTrustedHead: detail.trustedHead ?? 'genesis',
      reason: options.reason ?? 'healthy',
    };
  }
  const chainKinds = new Set(['fork', 'broken-link', 'bad-hash', 'bad-schema', 'seq-gap']);
  if (!chainKinds.has(anomaly.kind)) {
    return {
      repaired: false,
      file: active.fileName,
      replacement: active.fileName,
      lastTrustedSeq: detail.verification.trustedThroughSeq,
      lastTrustedHead: detail.trustedHead ?? 'genesis',
      reason: anomaly.kind,
    };
  }
  const reason = options.reason ?? anomaly.kind;
  const lastTrustedSeq = detail.verification.trustedThroughSeq;
  const lastTrustedHead: Hash | 'genesis' = detail.trustedHead ?? 'genesis';
  const replacement = nextReplacementName(session, active.fileName);
  const data: {
    stream: string;
    file: string;
    lastTrustedSeq: number;
    lastTrustedHead: Hash | 'genesis';
    reason: string;
    forkSeq?: number;
    branchHeads?: [Hash, Hash];
    replacement: string;
  } = {
    stream: session,
    file: active.fileName,
    lastTrustedSeq,
    lastTrustedHead,
    reason,
    replacement,
  };
  if (anomaly.kind === 'fork') {
    data.forkSeq = anomaly.atSeq;
  }
  if (anomaly.branchHeads !== undefined) {
    data.branchHeads = anomaly.branchHeads;
  }
  const appended = await appendRecord(layout, repoId, LEDGER_STREAM, ctx, {
    type: 'stream.quarantined',
    data,
  });
  const entry: QuarantineLedgerEntry = {
    ledgerSeq: appended.record.seq,
    stream: session,
    file: active.fileName,
    lastTrustedSeq,
    lastTrustedHead,
    reason,
    replacement,
  };
  if (data.forkSeq !== undefined) {
    entry.forkSeq = data.forkSeq;
  }
  if (data.branchHeads !== undefined) {
    entry.branchHeads = data.branchHeads;
  }
  const corruptFile = renameOriginalIfExists(layout, repoId, session, active.fileName, ctx);
  await ensureReplacement(layout, repoId, session, entry, ctx);
  const result: RepairResult = {
    repaired: true,
    file: active.fileName,
    replacement,
    lastTrustedSeq,
    lastTrustedHead,
    reason,
    ledgerSeq: entry.ledgerSeq,
  };
  if (corruptFile !== undefined) {
    result.corruptFile = corruptFile;
  }
  return result;
}

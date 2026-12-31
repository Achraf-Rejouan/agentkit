import { canonicalize } from '../schema/canonicalize.js';
import { createSha256Hasher, randomHex, type Hash } from '../schema/hash.js';
import type { LogRecord } from '../schema/records.js';
import { realFsOps, type FsOps } from './fsops.js';
import { LEDGER_STREAM, TRUST_STREAM, resolveActiveStream } from './log.js';
import type { StoreLayout } from './paths.js';
import { parseLogLine } from './record.js';

export const VERIFIER_VERSION = 1;
const CHUNK_SIZE = 64 * 1024;

export type ChainAnomalyKind = 'fork' | 'broken-link' | 'bad-hash' | 'bad-schema' | 'seq-gap';
export type AnomalyKind = ChainAnomalyKind | 'checkpoint-mismatch' | 'checkpoint-truncated';

export interface VerificationAnomaly {
  kind: AnomalyKind;
  atSeq: number;
  byteOffset: number;
  branchHeads?: [Hash, Hash];
}

export interface StreamVerification {
  stream: string;
  state: 'verified' | 'prefix-only' | 'truncated' | 'corrupt';
  trustedThroughSeq: number;
  recordCount: number;
  anomaly?: VerificationAnomaly;
  anchor: 'ledger-checkpoint' | 'chain-only';
  resumedFromSeq?: number;
}

export interface VerifiedPrefix {
  stream: string;
  fileId: string;
  seq: number;
  head: Hash;
  byteLength: number;
  prefixSha256: Hash;
  verifierVersion: number;
  verifiedAt: string;
}

export interface ParseLineEvent {
  index: number;
  kind: 'prefix-checkpoint' | 'suffix';
  byteOffset: number;
  bytes: Buffer;
}

export interface VerifyOptions {
  fs?: FsOps;
  now?: Date;
  skipCache?: boolean;
  onParseLine?: (event: ParseLineEvent) => void;
}

export interface LedgerCheckpoint {
  stream: string;
  seq: number;
  head: Hash;
  ledgerSeq: number;
}

export interface QuarantineLedgerEntry {
  ledgerSeq: number;
  stream: string;
  file: string;
  lastTrustedSeq: number;
  lastTrustedHead: Hash | 'genesis';
  reason: string;
  forkSeq?: number;
  branchHeads?: [Hash, Hash];
  replacement: string;
}

export interface LedgerVerification {
  verification: StreamVerification;
  entries: LedgerCheckpoint[];
  checkpoints: Map<string, Map<number, Hash[]>>;
  quarantines: QuarantineLedgerEntry[];
  hasAnomaly: boolean;
}

interface CandidateAnomaly extends VerificationAnomaly {
  trustSeq?: number;
}

interface CoreResult {
  verification: StreamVerification;
  trustedHead: Hash | null;
  records: LogRecord[];
}

interface CoreParams {
  layout: StoreLayout;
  repoId: string;
  stream: string;
  file: string;
  cps: Map<number, Hash[]>;
  anchor: 'ledger-checkpoint' | 'chain-only';
  options: VerifyOptions;
  useCache: boolean;
  writeCache: boolean;
  collectRecords: boolean;
  collectHeads: boolean;
  missingAsEmpty: boolean;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function findLastNewline(fs: FsOps, fd: number, size: number): number {
  const chunk = Buffer.alloc(CHUNK_SIZE);
  let end = size;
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

function readCacheFile(
  layout: StoreLayout,
  repoId: string,
  stream: string,
  fs: FsOps,
): VerifiedPrefix | null {
  let raw: Buffer;
  try {
    raw = fs.readFile(layout.verifiedPrefixPath(repoId, stream));
  } catch {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const v = value as Record<string, unknown>;
  if (
    v.stream !== stream ||
    typeof v.fileId !== 'string' ||
    typeof v.seq !== 'number' ||
    !Number.isSafeInteger(v.seq) ||
    v.seq < 0 ||
    typeof v.head !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(v.head) ||
    typeof v.byteLength !== 'number' ||
    !Number.isSafeInteger(v.byteLength) ||
    v.byteLength <= 0 ||
    typeof v.prefixSha256 !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(v.prefixSha256) ||
    typeof v.verifierVersion !== 'number' ||
    typeof v.verifiedAt !== 'string'
  ) {
    return null;
  }
  return {
    stream: v.stream,
    fileId: v.fileId,
    seq: v.seq,
    head: v.head as Hash,
    byteLength: v.byteLength,
    prefixSha256: v.prefixSha256 as Hash,
    verifierVersion: v.verifierVersion,
    verifiedAt: v.verifiedAt,
  };
}

function writeCacheFile(
  layout: StoreLayout,
  repoId: string,
  cache: VerifiedPrefix,
  fs: FsOps,
): void {
  try {
    const dir = layout.verifiedPrefixDir(repoId);
    try {
      fs.lstat(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        fs.mkdir(dir, 0o700);
        fs.chmod(dir, 0o700);
      }
    }
    const target = layout.verifiedPrefixPath(repoId, cache.stream);
    const temp = `${target}.tmp-${randomHex(8)}`;
    fs.writeFile(temp, canonicalize(cache), 0o600);
    fs.chmod(temp, 0o600);
    fs.rename(temp, target);
  } catch {
    // Cache writes are best effort; verification result is already known.
  }
}

interface CapturedLine {
  index: number;
  byteOffset: number;
  bytes: Buffer;
}

function prefixPass(
  fs: FsOps,
  fd: number,
  byteLength: number,
  cacheSeq: number,
  cps: Map<number, Hash[]>,
  hasher: ReturnType<typeof createSha256Hasher>,
): { captured: CapturedLine[]; lineCount: number } {
  const chunk = Buffer.alloc(CHUNK_SIZE);
  const captured: CapturedLine[] = [];
  let pos = 0;
  let lineIndex = 0;
  let lineStart = 0;
  let capturing = cps.has(0) && 0 <= cacheSeq;
  let parts: Buffer[] = [];
  while (pos < byteLength) {
    const want = Math.min(chunk.length, byteLength - pos);
    const n = fs.read(fd, chunk, 0, want, pos);
    if (n <= 0) {
      throw new Error('unexpected EOF during prefix verification');
    }
    const slice = chunk.subarray(0, n);
    hasher.update(slice);
    let segStart = 0;
    for (let i = 0; i < n; i += 1) {
      if (slice[i] !== 0x0a) {
        continue;
      }
      const segment = Buffer.from(slice.subarray(segStart, i + 1));
      if (capturing) {
        parts.push(segment);
        captured.push({
          index: lineIndex,
          byteOffset: lineStart,
          bytes: Buffer.concat(parts),
        });
        parts = [];
      }
      lineIndex += 1;
      lineStart = pos + i + 1;
      capturing = cps.has(lineIndex) && lineIndex <= cacheSeq;
      if (capturing) {
        parts = [];
      }
      segStart = i + 1;
    }
    if (capturing && segStart < n) {
      parts.push(Buffer.from(slice.subarray(segStart, n)));
    }
    pos += n;
  }
  return { captured, lineCount: lineIndex };
}

function walkLines(
  fs: FsOps,
  fd: number,
  startPos: number,
  limit: number,
  onLine: (bytes: Buffer, byteOffset: number) => boolean,
): void {
  const chunk = Buffer.alloc(CHUNK_SIZE);
  let pos = startPos;
  let lineStart = startPos;
  let parts: Buffer[] = [];
  while (pos < limit) {
    const want = Math.min(chunk.length, limit - pos);
    const n = fs.read(fd, chunk, 0, want, pos);
    if (n <= 0) {
      throw new Error('unexpected EOF during verification');
    }
    let segStart = 0;
    for (let i = 0; i < n; i += 1) {
      if (chunk[i] !== 0x0a) {
        continue;
      }
      const segment = Buffer.from(chunk.subarray(segStart, i + 1));
      parts.push(segment);
      const line = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
      const stop = onLine(line, lineStart);
      if (stop) {
        return;
      }
      parts = [];
      lineStart = pos + i + 1;
      segStart = i + 1;
    }
    if (segStart < n) {
      parts.push(Buffer.from(chunk.subarray(segStart, n)));
    }
    pos += n;
  }
}

function isChainKind(kind: AnomalyKind): kind is ChainAnomalyKind {
  return (
    kind === 'fork' ||
    kind === 'broken-link' ||
    kind === 'bad-hash' ||
    kind === 'bad-schema' ||
    kind === 'seq-gap'
  );
}

function coreVerify(params: CoreParams): CoreResult {
  const fs = params.options.fs ?? realFsOps;
  const now = params.options.now ?? new Date();
  const { layout, repoId, stream, file, cps, options } = params;

  let fd: number;
  try {
    fd = fs.open(file, 'r', 0o600);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' && params.missingAsEmpty) {
      return {
        verification: {
          stream,
          state: 'verified',
          trustedThroughSeq: -1,
          recordCount: 0,
          anchor: params.anchor,
        },
        trustedHead: null,
        records: [],
      };
    }
    throw error;
  }

  try {
    const stats = fs.fstat(fd);
    const size = Number(stats.size);
    const lastLf = size > 0 ? findLastNewline(fs, fd, size) : -1;
    const limit = lastLf + 1;
    const pendingTail = limit < size;
    const fileId = `${stats.dev.toString()}:${stats.ino.toString()}`;

    let hasher = createSha256Hasher();
    let startPos = 0;
    let expectedSeq = 0;
    let prevHash: Hash | null = null;
    let lastHash: Hash | null = null;
    let validCount = 0;
    const headBySeq = new Map<number, Hash>();
    let resumedFromSeq: number | undefined;
    const candidates: CandidateAnomaly[] = [];

    const cache =
      params.useCache && options.skipCache !== true
        ? readCacheFile(layout, repoId, stream, fs)
        : null;
    let cacheUsable =
      cache !== null &&
      cache.fileId === fileId &&
      cache.verifierVersion === VERIFIER_VERSION &&
      cache.byteLength <= limit &&
      cache.byteLength > 0 &&
      cache.seq >= 0;

    if (cacheUsable && cache !== null) {
      const prefixHasher = hasher;
      const prefix = prefixPass(fs, fd, cache.byteLength, cache.seq, cps, prefixHasher);
      const prefixDigest = prefixHasher.copy().digest();
      if (prefixDigest === cache.prefixSha256 && prefix.lineCount === cache.seq + 1) {
        hasher = prefixHasher;
        startPos = cache.byteLength;
        expectedSeq = cache.seq + 1;
        prevHash = cache.head;
        lastHash = cache.head;
        validCount = cache.seq + 1;
        headBySeq.set(cache.seq, cache.head);
        resumedFromSeq = cache.seq + 1;
        for (const captured of prefix.captured) {
          options.onParseLine?.({
            index: captured.index,
            kind: 'prefix-checkpoint',
            byteOffset: captured.byteOffset,
            bytes: captured.bytes,
          });
          const parsed = parseLogLine(captured.bytes);
          const heads = cps.get(captured.index);
          const matches =
            parsed.ok &&
            heads !== undefined &&
            parsed.record.seq === captured.index &&
            heads.every((head) => head === (parsed.record.hash as Hash));
          if (!matches) {
            candidates.push({
              kind: 'checkpoint-mismatch',
              atSeq: captured.index,
              byteOffset: captured.byteOffset,
            });
          }
        }
      } else {
        cacheUsable = false;
      }
    }
    void cacheUsable;

    if (resumedFromSeq === undefined) {
      hasher = createSha256Hasher();
      startPos = 0;
      expectedSeq = 0;
      prevHash = null;
      lastHash = null;
      validCount = 0;
    }

    let reachedEnd = true;
    const records: LogRecord[] = [];
    walkLines(fs, fd, startPos, limit, (lineBytes, byteOffset) => {
      const lineIndex = expectedSeq;
      options.onParseLine?.({
        index: lineIndex,
        kind: 'suffix',
        byteOffset,
        bytes: lineBytes,
      });
      hasher.update(lineBytes);
      const parsed = parseLogLine(lineBytes);
      if (!parsed.ok) {
        candidates.push({
          kind: parsed.reason,
          atSeq: expectedSeq,
          byteOffset,
        });
        reachedEnd = false;
        return true;
      }
      const record = parsed.record;
      const recordHash = record.hash as Hash;
      if (record.seq < expectedSeq) {
        const branchHeads: [Hash, Hash] =
          prevHash !== null ? [prevHash, recordHash] : [recordHash, recordHash];
        candidates.push({
          kind: 'fork',
          atSeq: record.seq,
          byteOffset,
          branchHeads,
        });
        reachedEnd = false;
        return true;
      }
      if (record.seq > expectedSeq) {
        candidates.push({
          kind: 'seq-gap',
          atSeq: expectedSeq,
          byteOffset,
        });
        reachedEnd = false;
        return true;
      }
      const linkOk =
        expectedSeq === 0
          ? record.prev === 'genesis'
          : prevHash !== null && record.prev === prevHash;
      if (!linkOk) {
        candidates.push({
          kind: 'broken-link',
          atSeq: expectedSeq,
          byteOffset,
        });
        reachedEnd = false;
        return true;
      }
      validCount += 1;
      prevHash = recordHash;
      lastHash = recordHash;
      if (params.collectHeads) {
        headBySeq.set(record.seq, recordHash);
      }
      expectedSeq = record.seq + 1;
      if (params.collectRecords) {
        records.push(record);
      }
      const heads = cps.get(record.seq);
      if (heads !== undefined && !heads.every((head) => head === recordHash)) {
        candidates.push({
          kind: 'checkpoint-mismatch',
          atSeq: record.seq,
          byteOffset,
        });
      }
      return false;
    });

    const lastSeq = reachedEnd ? expectedSeq - 1 : validCount - 1;
    if (reachedEnd) {
      let earliestTruncated: number | undefined;
      for (const seq of cps.keys()) {
        if (seq > lastSeq && (earliestTruncated === undefined || seq < earliestTruncated)) {
          earliestTruncated = seq;
        }
      }
      if (earliestTruncated !== undefined) {
        candidates.push({
          kind: 'checkpoint-truncated',
          atSeq: earliestTruncated,
          byteOffset: limit,
        });
      }
    }

    let trustedThroughSeq = lastSeq;
    for (const candidate of candidates) {
      if (candidate.kind === 'checkpoint-truncated') {
        trustedThroughSeq = Math.min(trustedThroughSeq, lastSeq);
      } else {
        trustedThroughSeq = Math.min(trustedThroughSeq, candidate.atSeq - 1);
      }
    }

    const hasChainAnomaly = candidates.some((c) => isChainKind(c.kind));
    const hasCheckpointMismatch = candidates.some((c) => c.kind === 'checkpoint-mismatch');
    const hasTruncated = candidates.some((c) => c.kind === 'checkpoint-truncated');

    const priority = (kind: AnomalyKind): number => {
      if (isChainKind(kind)) {
        return 0;
      }
      if (kind === 'checkpoint-mismatch') {
        return 1;
      }
      return 2;
    };
    candidates.sort((a, b) => {
      if (a.atSeq !== b.atSeq) {
        return a.atSeq - b.atSeq;
      }
      if (priority(a.kind) !== priority(b.kind)) {
        return priority(a.kind) - priority(b.kind);
      }
      return a.byteOffset - b.byteOffset;
    });
    const chosen = candidates[0];

    let state: StreamVerification['state'];
    if (hasChainAnomaly || hasCheckpointMismatch) {
      state = 'corrupt';
    } else if (hasTruncated) {
      state = 'truncated';
    } else if (pendingTail) {
      state = 'prefix-only';
    } else {
      state = 'verified';
    }

    if (!hasChainAnomaly && params.writeCache && lastSeq >= 0 && lastHash !== null) {
      const digest = hasher.digest();
      const cacheEntry: VerifiedPrefix = {
        stream,
        fileId,
        seq: lastSeq,
        head: lastHash,
        byteLength: limit,
        prefixSha256: digest,
        verifierVersion: VERIFIER_VERSION,
        verifiedAt: now.toISOString(),
      };
      writeCacheFile(layout, repoId, cacheEntry, fs);
    } else if (!hasChainAnomaly) {
      // Consume hasher state consistently even when no cache write is needed.
      hasher.digest();
    }

    const verification: StreamVerification = {
      stream,
      state,
      trustedThroughSeq,
      recordCount: validCount,
      anchor: params.anchor,
    };
    if (chosen !== undefined) {
      const anomaly: VerificationAnomaly = {
        kind: chosen.kind,
        atSeq: chosen.atSeq,
        byteOffset: chosen.byteOffset,
      };
      if (chosen.branchHeads !== undefined) {
        anomaly.branchHeads = chosen.branchHeads;
      }
      verification.anomaly = anomaly;
    }
    if (resumedFromSeq !== undefined) {
      verification.resumedFromSeq = resumedFromSeq;
    }
    let trustedHead: Hash | null = lastHash;
    if (params.collectHeads) {
      trustedHead = trustedThroughSeq >= 0 ? headBySeq.get(trustedThroughSeq) ?? null : null;
    }
    return {
      verification,
      trustedHead,
      records,
    };
  } finally {
    fs.close(fd);
  }
}

export function verifyLedger(
  layout: StoreLayout,
  repoId: string,
  options: VerifyOptions = {},
): LedgerVerification {
  const result = coreVerify({
    layout,
    repoId,
    stream: LEDGER_STREAM,
    file: layout.ledgerPath(repoId),
    cps: new Map(),
    anchor: 'chain-only',
    options,
    useCache: false,
    writeCache: false,
    collectRecords: true,
    collectHeads: false,
    missingAsEmpty: true,
  });
  const trustedThroughSeq = result.verification.trustedThroughSeq;
  const entries: LedgerCheckpoint[] = [];
  const checkpoints = new Map<string, Map<number, Hash[]>>();
  const quarantines: QuarantineLedgerEntry[] = [];
  for (const record of result.records) {
    if (record.seq > trustedThroughSeq) {
      continue;
    }
    if (record.type === 'checkpoint') {
      const data = record.data as { stream: string; seq: number; head: Hash };
      entries.push({ stream: data.stream, seq: data.seq, head: data.head, ledgerSeq: record.seq });
      let bySeq = checkpoints.get(data.stream);
      if (bySeq === undefined) {
        bySeq = new Map();
        checkpoints.set(data.stream, bySeq);
      }
      const heads = bySeq.get(data.seq) ?? [];
      heads.push(data.head);
      bySeq.set(data.seq, heads);
    } else if (record.type === 'stream.quarantined') {
      const data = record.data as {
        stream: string;
        file: string;
        lastTrustedSeq: number;
        lastTrustedHead: Hash | 'genesis';
        reason: string;
        forkSeq?: number;
        branchHeads?: [Hash, Hash];
        replacement: string;
      };
      const entry: QuarantineLedgerEntry = {
        ledgerSeq: record.seq,
        stream: data.stream,
        file: data.file,
        lastTrustedSeq: data.lastTrustedSeq,
        lastTrustedHead: data.lastTrustedHead,
        reason: data.reason,
        replacement: data.replacement,
      };
      if (data.forkSeq !== undefined) {
        entry.forkSeq = data.forkSeq;
      }
      if (data.branchHeads !== undefined) {
        entry.branchHeads = data.branchHeads;
      }
      quarantines.push(entry);
    }
  }
  return {
    verification: result.verification,
    entries,
    checkpoints,
    quarantines,
    hasAnomaly: result.verification.anomaly !== undefined,
  };
}

export interface DetailedStreamVerification {
  verification: StreamVerification;
  trustedHead: Hash | null;
  file: string;
}

export function verifyStreamDetailed(
  layout: StoreLayout,
  repoId: string,
  stream: string,
  options: VerifyOptions = {},
): DetailedStreamVerification {
  if (stream === LEDGER_STREAM) {
    const result = coreVerify({
      layout,
      repoId,
      stream: LEDGER_STREAM,
      file: layout.ledgerPath(repoId),
      cps: new Map(),
      anchor: 'chain-only',
      options,
      useCache: false,
      writeCache: false,
      collectRecords: false,
      collectHeads: true,
      missingAsEmpty: true,
    });
    return { verification: result.verification, trustedHead: result.trustedHead, file: layout.ledgerPath(repoId) };
  }
  const ledger = verifyLedger(layout, repoId, {
    ...(options.fs !== undefined ? { fs: options.fs } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const active = resolveActiveStream(layout, repoId, stream);
  const cps = ledger.checkpoints.get(stream) ?? new Map<number, Hash[]>();
  const anchor: StreamVerification['anchor'] =
    !ledger.hasAnomaly && cps.size > 0 ? 'ledger-checkpoint' : 'chain-only';
  const result = coreVerify({
    layout,
    repoId,
    stream,
    file: active.file,
    cps,
    anchor,
    options: { ...options, skipCache: true },
    useCache: false,
    writeCache: false,
    collectRecords: false,
    collectHeads: true,
    missingAsEmpty: false,
  });
  return {
    verification: result.verification,
    trustedHead: result.trustedHead,
    file: active.file,
  };
}

export function verifyStream(
  layout: StoreLayout,
  repoId: string,
  stream: string,
  options: VerifyOptions = {},
): StreamVerification {
  if (stream === LEDGER_STREAM) {
    return verifyLedger(layout, repoId, options).verification;
  }
  const ledger = verifyLedger(layout, repoId, {
    ...(options.fs !== undefined ? { fs: options.fs } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const active = resolveActiveStream(layout, repoId, stream);
  const cps = ledger.checkpoints.get(stream) ?? new Map<number, Hash[]>();
  const anchor: StreamVerification['anchor'] =
    !ledger.hasAnomaly && cps.size > 0 ? 'ledger-checkpoint' : 'chain-only';
  const result = coreVerify({
    layout,
    repoId,
    stream,
    file: active.file,
    cps,
    anchor,
    options,
    useCache: true,
    writeCache: true,
    collectRecords: false,
    collectHeads: false,
    missingAsEmpty: false,
  });
  return result.verification;
}

/**
 * Verify the user-level `_trust` stream (spec §6.1, §10.2): chain-only (no
 * per-repo ledger checkpoints), no cache, missing file is an empty verified
 * stream. Tampering is reported as an anomaly/corrupt state by the caller.
 */
export function verifyTrustStream(
  layout: StoreLayout,
  options: VerifyOptions = {},
): DetailedStreamVerification {
  const result = coreVerify({
    layout,
    repoId: '',
    stream: TRUST_STREAM,
    file: layout.trustStreamPath,
    cps: new Map(),
    anchor: 'chain-only',
    options: { ...options, skipCache: true },
    useCache: false,
    writeCache: false,
    collectRecords: false,
    collectHeads: true,
    missingAsEmpty: true,
  });
  return {
    verification: result.verification,
    trustedHead: result.trustedHead,
    file: layout.trustStreamPath,
  };
}

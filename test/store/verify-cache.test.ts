import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { realFsOps, type FsOps } from '../../src/store/fsops.js';
import { parseLogLine, serializeLogLine } from '../../src/store/record.js';
import { VERIFIER_VERSION, verifyStream, type ParseLineEvent, type VerifiedPrefix } from '../../src/store/verify.js';
import {
  buildChain,
  buildLedgerChain,
  makeLogFixture,
  serializeRecords,
  writeLedger,
  writeRaw,
  writeStream,
} from '../helpers/log-helpers.js';

const WRONG_HASH = `sha256:${'f'.repeat(64)}` as Hash;

function sha256(bytes: Buffer): Hash {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function readCache(file: string): VerifiedPrefix {
  return JSON.parse(readFileSync(file, 'utf8')) as VerifiedPrefix;
}

function lineOffsets(bytes: Buffer): number[] {
  const offsets: number[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0a) {
      offsets.push(start);
      start = i + 1;
    }
  }
  return offsets;
}

function stripResume(result: ReturnType<typeof verifyStream>) {
  const { resumedFromSeq: _resumed, ...rest } = result;
  void _resumed;
  return rest;
}

describe('verified-prefix cache and selective checkpoint verification (spec §6.8, §15.2)', () => {
  it('writes cache from chain validity only, and a checkpoint added inside the cached prefix parses only checkpoint lines', () => {
    const fx = makeLogFixture('cache-prefix-');
    const records = buildChain(
      'session',
      Array.from({ length: 6 }, (_, i) => ({ data: { n: i } })),
    );
    const file = writeStream(fx, 'session', records);
    const bytes = readFileSync(file);
    const cold = verifyStream(fx.layout, fx.repoId, 'session');
    expect(cold).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 5,
      recordCount: 6,
      anchor: 'chain-only',
    });
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    const cache = readCache(cacheFile);
    const stat = realFsOps.stat(file);
    expect(cache).toMatchObject({
      stream: 'session',
      fileId: `${stat.dev.toString()}:${stat.ino.toString()}`,
      seq: 5,
      head: records[5]!.hash,
      byteLength: bytes.length,
      prefixSha256: sha256(bytes),
      verifierVersion: VERIFIER_VERSION,
    });
    expect(Number.isNaN(Date.parse(cache.verifiedAt))).toBe(false);
    expect(realFsOps.lstat(cacheFile).mode & 0o777n).toBe(0o600n);
    expect(realFsOps.lstat(path.dirname(cacheFile)).mode & 0o777n).toBe(0o700n);

    const offsets = lineOffsets(bytes);
    writeLedger(
      fx,
      buildLedgerChain([{ stream: 'session', seq: 2, head: records[2]!.hash as Hash }]),
    );
    const parsed: ParseLineEvent[] = [];
    const warm = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(warm).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 5,
      recordCount: 6,
      anchor: 'ledger-checkpoint',
      resumedFromSeq: 6,
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      index: 2,
      kind: 'prefix-checkpoint',
      byteOffset: offsets[2],
    });
    expect(parsed[0]!.bytes.equals(serializeLogLine(records[2]!))).toBe(true);
    expect(parsed[0]!.bytes.equals(bytes.subarray(offsets[2]!, offsets[3]!))).toBe(true);
  });

  it('reports checkpoint-mismatch inside a valid cached prefix and keeps the cache usable', () => {
    const fx = makeLogFixture('cache-prefix-wrong-');
    const records = buildChain(
      'session',
      Array.from({ length: 6 }, (_, i) => ({ data: { n: i } })),
    );
    const file = writeStream(fx, 'session', records);
    verifyStream(fx.layout, fx.repoId, 'session');
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    const beforeCache = readCache(cacheFile);
    writeLedger(
      fx,
      buildLedgerChain([{ stream: 'session', seq: 2, head: WRONG_HASH }]),
    );
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result).toEqual({
      stream: 'session',
      state: 'corrupt',
      trustedThroughSeq: 1,
      recordCount: 6,
      anomaly: {
        kind: 'checkpoint-mismatch',
        atSeq: 2,
        byteOffset: lineOffsets(readFileSync(file))[2],
      },
      anchor: 'ledger-checkpoint',
      resumedFromSeq: 6,
    });
    expect(parsed).toHaveLength(1);
    expect(readCache(cacheFile).prefixSha256).toBe(beforeCache.prefixSha256);
    const second = verifyStream(fx.layout, fx.repoId, 'session');
    expect(second).toEqual(result);
    expect(second.resumedFromSeq).toBe(6);
  });

  it('writes the cache after a checkpoint mismatch when no chain anomaly exists', () => {
    const fx = makeLogFixture('cache-after-mismatch-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', records);
    writeLedger(fx, buildLedgerChain([{ stream: 'session', seq: 1, head: WRONG_HASH }]));
    expect(existsSync(fx.layout.verifiedPrefixPath(fx.repoId, 'session'))).toBe(false);
    const first = verifyStream(fx.layout, fx.repoId, 'session');
    expect(first).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: { kind: 'checkpoint-mismatch', atSeq: 1 },
    });
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    expect(existsSync(cacheFile)).toBe(true);
    expect(readCache(cacheFile)).toMatchObject({
      seq: 1,
      head: records[1]!.hash,
      byteLength: readFileSync(file).length,
      prefixSha256: sha256(readFileSync(file)),
    });
    const next = verifyStream(fx.layout, fx.repoId, 'session');
    expect(next).toEqual({ ...first, resumedFromSeq: 2 });
  });

  it('invalidates the cache when a byte in the cached prefix is flipped and never writes a cache after a chain anomaly', () => {
    const fx = makeLogFixture('cache-flip-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    const file = writeStream(fx, 'session', records);
    verifyStream(fx.layout, fx.repoId, 'session');
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    const oldCache = readCache(cacheFile);
    const bytes = readFileSync(file);
    const offsets = lineOffsets(bytes);
    const secondLine = bytes.subarray(offsets[1]!, offsets[2]!);
    const nIndex = secondLine.indexOf('"n":1');
    expect(nIndex).toBeGreaterThanOrEqual(0);
    const target = offsets[1]! + nIndex + '"n":'.length;
    const flipped = Buffer.from(bytes);
    flipped[target] = 0x32;
    writeFileSync(file, flipped);
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result.state).toBe('corrupt');
    expect(result.resumedFromSeq).toBeUndefined();
    expect(result.trustedThroughSeq).toBe(0);
    expect(result.anomaly).toMatchObject({
      kind: 'bad-hash',
      atSeq: 1,
      byteOffset: offsets[1],
    });
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.every((event) => event.kind === 'suffix')).toBe(true);
    expect(parsed[0]!.index).toBe(0);
    expect(readCache(cacheFile).prefixSha256).toBe(oldCache.prefixSha256);
    expect(readCache(cacheFile).prefixSha256).not.toBe(sha256(flipped));
    const again = verifyStream(fx.layout, fx.repoId, 'session');
    expect(again.resumedFromSeq).toBeUndefined();
    expect(again.state).toBe('corrupt');
  });

  it('ignores a cache with a different verifierVersion and rewrites it with the current version', () => {
    const fx = makeLogFixture('cache-version-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', records);
    verifyStream(fx.layout, fx.repoId, 'session');
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    const cache = readCache(cacheFile);
    writeRaw(cacheFile, `${JSON.stringify({ ...cache, verifierVersion: VERIFIER_VERSION + 1 })}\n`);
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result.resumedFromSeq).toBeUndefined();
    expect(result.state).toBe('verified');
    expect(parsed.map((e) => e.kind)).toEqual(['suffix', 'suffix']);
    expect(readCache(cacheFile).verifierVersion).toBe(VERIFIER_VERSION);
    expect(verifyStream(fx.layout, fx.repoId, 'session').resumedFromSeq).toBe(2);
    expect(readFileSync(file).length).toBe(serializeRecords(records).length);
  });

  it('invalidates the cache when the stream file is replaced (fileId changes) even with identical bytes', () => {
    const fx = makeLogFixture('cache-replaced-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', records);
    verifyStream(fx.layout, fx.repoId, 'session');
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    const oldCache = readCache(cacheFile);
    const replacement = `${file}.new`;
    writeRaw(replacement, serializeRecords(records));
    renameSync(replacement, file);
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result.resumedFromSeq).toBeUndefined();
    expect(result.state).toBe('verified');
    expect(parsed.map((e) => e.kind)).toEqual(['suffix', 'suffix']);
    const newCache = readCache(cacheFile);
    expect(newCache.fileId).not.toBe(oldCache.fileId);
    expect(newCache.fileId).toBe(
      `${realFsOps.stat(file).dev.toString()}:${realFsOps.stat(file).ino.toString()}`,
    );
    expect(verifyStream(fx.layout, fx.repoId, 'session').resumedFromSeq).toBe(2);
  });

  it('does not read past the snapshot length when a record is appended during verification', () => {
    const fx = makeLogFixture('cache-concurrent-append-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    const file = writeStream(fx, 'session', records);
    const snapshotBytes = readFileSync(file);
    const extra = buildChain('session', [{ data: { n: 3 } }], {
      startSeq: 3,
      prev: records[2]!.hash as Hash,
    })[0]!;
    const fdPaths = new Map<number, string>();
    const seen = new Set<number>();
    let appended = false;
    const fs: FsOps = {
      ...realFsOps,
      open: (target, flags, mode) => {
        const fd = realFsOps.open(target, flags, mode);
        fdPaths.set(fd, target);
        return fd;
      },
      close: (fd) => {
        fdPaths.delete(fd);
        realFsOps.close(fd);
      },
      read: (fd, buffer, offset, length, position) => {
        const n = realFsOps.read(fd, buffer, offset, length, position);
        if (fdPaths.get(fd) === file && !seen.has(fd)) {
          seen.add(fd);
          if (!appended) {
            appended = true;
            appendFileSync(file, serializeLogLine(extra));
          }
        }
        return n;
      },
    };
    const result = verifyStream(fx.layout, fx.repoId, 'session', { fs });
    expect(result).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 2,
      recordCount: 3,
      anchor: 'chain-only',
    });
    const cache = readCache(fx.layout.verifiedPrefixPath(fx.repoId, 'session'));
    expect(cache.byteLength).toBe(snapshotBytes.length);
    expect(cache.seq).toBe(2);
    expect(readFileSync(file).length).toBeGreaterThan(snapshotBytes.length);
    const next = verifyStream(fx.layout, fx.repoId, 'session');
    expect(next).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 3,
      recordCount: 4,
      anchor: 'chain-only',
      resumedFromSeq: 3,
    });
  });

  it('checks a checkpoint in the suffix inline and parses only the suffix record', () => {
    const fx = makeLogFixture('cache-suffix-');
    const firstTwo = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', firstTwo);
    verifyStream(fx.layout, fx.repoId, 'session');
    const third = buildChain('session', [{ data: { n: 2 } }], {
      startSeq: 2,
      prev: firstTwo[1]!.hash as Hash,
    })[0]!;
    writeRaw(file, serializeRecords([...firstTwo, third]));
    writeLedger(fx, buildLedgerChain([{ stream: 'session', seq: 2, head: third.hash as Hash }]));
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result).toEqual({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 2,
      recordCount: 3,
      anchor: 'ledger-checkpoint',
      resumedFromSeq: 2,
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ index: 2, kind: 'suffix' });
    expect(parsed[0]!.bytes.equals(serializeLogLine(third))).toBe(true);

  });

  it('checks a wrong checkpoint in the suffix inline with resumedFromSeq at the suffix start', () => {
    const fx = makeLogFixture('cache-suffix-wrong-');
    const firstTwo = buildChain('s2', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 's2', firstTwo);
    verifyStream(fx.layout, fx.repoId, 's2');
    const third = buildChain('s2', [{ data: { n: 2 } }], {
      startSeq: 2,
      prev: firstTwo[1]!.hash as Hash,
    })[0]!;
    writeRaw(file, serializeRecords([...firstTwo, third]));
    writeLedger(fx, buildLedgerChain([{ stream: 's2', seq: 2, head: WRONG_HASH }]));
    const parsed: ParseLineEvent[] = [];
    const mismatch = verifyStream(fx.layout, fx.repoId, 's2', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(mismatch).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 1,
      anomaly: { kind: 'checkpoint-mismatch', atSeq: 2 },
      resumedFromSeq: 2,
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ index: 2, kind: 'suffix' });
  });

  it('parses hundreds of checkpoint lines with one wrong in the middle', () => {
    const fx = makeLogFixture('cache-many-cps-');
    const count = 200;
    const records = buildChain(
      'session',
      Array.from({ length: count }, (_, i) => ({ data: { n: i } })),
    );
    const file = writeStream(fx, 'session', records);
    verifyStream(fx.layout, fx.repoId, 'session');
    const wrongAt = 137;
    writeLedger(
      fx,
      buildLedgerChain(
        records.map((record, seq) => ({
          stream: 'session',
          seq,
          head: (seq === wrongAt ? WRONG_HASH : record.hash) as Hash,
        })),
      ),
    );
    const parsed: ParseLineEvent[] = [];
    const result = verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    expect(result).toMatchObject({
      stream: 'session',
      state: 'corrupt',
      trustedThroughSeq: wrongAt - 1,
      anchor: 'ledger-checkpoint',
      anomaly: { kind: 'checkpoint-mismatch', atSeq: wrongAt },
      resumedFromSeq: count,
    });
    expect(parsed).toHaveLength(count);
    expect(parsed.every((e) => e.kind === 'prefix-checkpoint')).toBe(true);
    expect(parsed.map((e) => e.index)).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(parsed[wrongAt]!.byteOffset).toBe(lineOffsets(readFileSync(file))[wrongAt]);
  });

  it('ignores malformed or oversized cache files and rewrites a valid one', () => {
    const fx = makeLogFixture('cache-malformed-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', records);
    const cacheFile = fx.layout.verifiedPrefixPath(fx.repoId, 'session');
    writeRaw(cacheFile, 'not json');
    expect(verifyStream(fx.layout, fx.repoId, 'session').resumedFromSeq).toBeUndefined();
    expect(existsSync(cacheFile)).toBe(true);
    const cache = readCache(cacheFile);
    writeRaw(cacheFile, JSON.stringify({ ...cache, byteLength: readFileSync(file).length + 100 }));
    expect(verifyStream(fx.layout, fx.repoId, 'session').resumedFromSeq).toBeUndefined();
    expect(readCache(cacheFile).byteLength).toBe(readFileSync(file).length);
    expect(verifyStream(fx.layout, fx.repoId, 'session').resumedFromSeq).toBe(2);
  });
});

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomHash(rng: () => number): Hash {
  let hex = '';
  for (let i = 0; i < 64; i += 1) {
    hex += Math.floor(rng() * 16).toString(16);
  }
  return `sha256:${hex}`;
}

describe('instrumented parser scope (spec §6.8)', () => {
  it('verifyStream reports only stream lines to onParseLine, never ledger lines', () => {
    const fx = makeLogFixture('parse-scope-');
    const stream = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    writeStream(fx, 'session', stream);
    // A ledger with more records than the stream must not leak parse events.
    writeLedger(
      fx,
      buildLedgerChain([
        { stream: 'session', seq: 0, head: stream[0]!.hash as Hash },
        { stream: 'other', seq: 7, head: WRONG_HASH },
        { stream: 'other2', seq: 8, head: WRONG_HASH },
      ]),
    );
    const parsed: ParseLineEvent[] = [];
    verifyStream(fx.layout, fx.repoId, 'session', {
      onParseLine: (event) => parsed.push(event),
    });
    const bytes = readFileSync(fx.layout.streamPath(fx.repoId, 'session'));
    const offsets = lineOffsets(bytes);
    for (const event of parsed) {
      expect(event.byteOffset).toBeLessThan(bytes.length);
      expect(offsets).toContain(event.byteOffset);
      expect(bytes.subarray(event.byteOffset, event.byteOffset + event.bytes.length).equals(event.bytes)).toBe(true);
    }
    expect(parsed.map((e) => e.index)).toEqual([0, 1]);
  });

  it('verifyStream on the ledger stream itself reports only ledger lines', () => {
    const fx = makeLogFixture('parse-scope-ledger-');
    const stream = buildChain('session', [{ data: { n: 0 } }]);
    writeStream(fx, 'session', stream);
    writeLedger(
      fx,
      buildLedgerChain([{ stream: 'session', seq: 0, head: stream[0]!.hash as Hash }]),
    );
    const parsed: ParseLineEvent[] = [];
    verifyStream(fx.layout, fx.repoId, '_ledger', {
      onParseLine: (event) => parsed.push(event),
    });
    const ledgerBytes = readFileSync(fx.layout.ledgerPath(fx.repoId));
    const offsets = lineOffsets(ledgerBytes);
    expect(parsed.map((e) => e.byteOffset)).toEqual(offsets);
    expect(parsed.every((e) => e.kind === 'suffix' || e.kind === 'prefix-checkpoint')).toBe(true);
  });
});

describe('warm/cold equivalence property test (spec §6.8, §15.2)', () => {
  it('returns the same StreamVerification for random streams, checkpoints and mutations', () => {
    const fx = makeLogFixture('cache-property-');
    const rng = seededRng(0xc0ffee);
    const iterations = 70;
    let warmUses = 0;
    for (let i = 0; i < iterations; i += 1) {
      const stream = `s${i}`;
      const count = Math.floor(rng() * 8);
      const specs = Array.from({ length: count }, (_, idx) => ({
        data: { n: idx, r: Math.floor(rng() * 1_000_000), s: 'x'.repeat(Math.floor(rng() * 20)) },
      }));
      const records = buildChain(stream, specs);
      const file = writeStream(fx, stream, records);
      // Seed the cache from a clean verification of the initial stream.
      verifyStream(fx.layout, fx.repoId, stream);
      let currentRecords = records;
      const mutation = Math.floor(rng() * 8);
      const bytesBefore = readFileSync(file);
      if (mutation === 1 && bytesBefore.length > 0) {
        // Flip one byte in the prefix (may or may not keep schema valid).
        const pos = Math.floor(rng() * bytesBefore.length);
        const mutated = Buffer.from(bytesBefore);
        mutated[pos] = (mutated[pos]! + 1) & 0xff;
        writeFileSync(file, mutated);
      } else if (mutation === 2) {
        // Truncate at a random byte.
        const cut = Math.floor(rng() * (bytesBefore.length + 1));
        writeFileSync(file, bytesBefore.subarray(0, cut));
      } else if (mutation === 3) {
        // Append a valid extension.
        const extraCount = 1 + Math.floor(rng() * 3);
        const extra = buildChain(
          stream,
          Array.from({ length: extraCount }, (_, idx) => ({ data: { appended: idx } })),
          {
            startSeq: count,
            prev:
              count === 0
                ? 'genesis'
                : (records[count - 1]!.hash as Hash),
          },
        );
        currentRecords = [...records, ...extra];
        writeRaw(file, serializeRecords(currentRecords));
      } else if (mutation === 4) {
        // Add a pending tail.
        writeRaw(file, Buffer.concat([bytesBefore, Buffer.from('{"torn":')]));
      } else if (mutation === 5) {
        // Replace the file at a new inode with identical bytes.
        const replacement = `${file}.replace-${i}`;
        writeRaw(replacement, bytesBefore);
        renameSync(replacement, file);
      }
      // Build random checkpoints, including duplicates, wrong heads and beyond-end seqs.
      const entries: Array<{ stream: string; seq: number; head: Hash }> = [];
      const cpCount = Math.floor(rng() * 6);
      for (let c = 0; c < cpCount; c += 1) {
        const seq = Math.floor(rng() * (count + 3));
        const record = currentRecords[seq];
        const correct = record !== undefined && rng() < 0.7;
        entries.push({
          stream,
          seq,
          head: correct ? (record!.hash as Hash) : randomHash(rng),
        });
      }
      if (rng() < 0.3 && entries.length > 0) {
        entries.push({ ...entries[0]! });
      }
      if (entries.length === 0) {
        writeLedger(fx, buildLedgerChain([]));
      } else {
        writeLedger(fx, buildLedgerChain(entries));
      }
      const warm = verifyStream(fx.layout, fx.repoId, stream);
      if (warm.resumedFromSeq !== undefined) {
        warmUses += 1;
      }
      const cold = verifyStream(fx.layout, fx.repoId, stream, { skipCache: true });
      expect(cold.resumedFromSeq).toBeUndefined();
      expect(stripResume(warm), `iteration ${i}`).toEqual(cold);
    }
    expect(warmUses).toBeGreaterThan(0);
    expect(parseLogLine(Buffer.from('{}\n'))).toEqual({ ok: false, reason: 'bad-schema' });
  });
});

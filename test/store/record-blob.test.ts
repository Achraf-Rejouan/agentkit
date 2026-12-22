import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalize } from '../../src/schema/canonicalize.js';
import type { Hash } from '../../src/schema/hash.js';
import { hash } from '../../src/schema/hash.js';
import { realFsOps, TracingFsOps, type FsOps } from '../../src/store/fsops.js';
import { readBlob, SPILL_THRESHOLD_BYTES, writeBlob } from '../../src/store/blob.js';
import { appendRecord } from '../../src/store/log.js';
import {
  buildLogRecord,
  KNOWN_RECORD_TYPES,
  lineLength,
  parseLogLine,
  recordHash,
  serializeLogLine,
  validateRecordTypeData,
} from '../../src/store/record.js';
import { makeLogFixture } from '../helpers/log-helpers.js';

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('canonical log record and line (spec §6.2, §15.2)', () => {
  const baseInput = {
    stream: 'session',
    seq: 0,
    ts: '2026-01-01T00:00:00.000Z',
    prev: 'genesis' as const,
    type: 'event' as const,
    data: { b: 2, a: 1, nested: [true, null, 'x'] },
  };

  it('hashes the canonical record without hash and serializes canonical JSON + newline', () => {
    const record = buildLogRecord(baseInput);
    const withoutHash = { ...record } as Record<string, unknown>;
    delete withoutHash.hash;
    expect(recordHash(withoutHash as Omit<typeof record, 'hash'>)).toBe(hash(withoutHash));
    const line = serializeLogLine(record);
    expect(line.toString('utf8')).toBe(`${canonicalize(record)}\n`);
    expect(line[line.length - 1]).toBe(0x0a);
    expect(line.toString('utf8')).not.toContain('\n' + '}');
    expect(record.data).toEqual({ b: 2, a: 1, nested: [true, null, 'x'] });
  });

  it('independent SHA-256 over canonical record without hash matches stored hash', () => {
    const record = buildLogRecord(baseInput);
    const { hash: stored, ...without } = record;
    const digest = createHash('sha256').update(canonicalize(without), 'utf8').digest('hex');
    expect(stored).toBe(`sha256:${digest}`);
  });

  it('parses round-trip lines with or without the trailing newline', () => {
    const record = buildLogRecord(baseInput);
    const line = serializeLogLine(record);
    expect(parseLogLine(line)).toEqual({ ok: true, record });
    expect(parseLogLine(line.subarray(0, line.length - 1))).toEqual({ ok: true, record });
  });

  it('file key order never matters for verification', () => {
    const record = buildLogRecord(baseInput);
    const reordered = {
      hash: record.hash,
      data: { nested: [true, null, 'x'], a: 1, b: 2 },
      type: record.type,
      prev: record.prev,
      ts: record.ts,
      seq: record.seq,
      stream: record.stream,
      v: record.v,
    };
    const line = Buffer.from(`${JSON.stringify(reordered)}\n`, 'utf8');
    expect(parseLogLine(line)).toEqual({ ok: true, record });
  });

  it('reports bad-schema for malformed JSON, unknown v, missing/extra fields, and unknown types', () => {
    const record = buildLogRecord(baseInput);
    const good = record as unknown as Record<string, unknown>;
    expect(parseLogLine(Buffer.from('not json\n'))).toEqual({ ok: false, reason: 'bad-schema' });
    expect(parseLogLine(Buffer.from(`${JSON.stringify({ ...good, v: 2 })}\n`))).toEqual({
      ok: false,
      reason: 'bad-schema',
    });
    expect(parseLogLine(Buffer.from(`${JSON.stringify({ ...good, extra: true })}\n`))).toEqual({
      ok: false,
      reason: 'bad-schema',
    });
    const { type: _type, ...missingType } = good;
    void _type;
    expect(parseLogLine(Buffer.from(`${JSON.stringify(missingType)}\n`))).toEqual({
      ok: false,
      reason: 'bad-schema',
    });
    const withoutHash = {
      v: 1,
      stream: 'session',
      seq: 0,
      ts: '2026-01-01T00:00:00.000Z',
      prev: 'genesis',
      type: 'bogus',
      data: {},
    };
    const unknownType = { ...withoutHash, hash: hash(withoutHash) };
    expect(parseLogLine(Buffer.from(`${JSON.stringify(unknownType)}\n`))).toEqual({
      ok: false,
      reason: 'bad-schema',
    });
    expect(parseLogLine(Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]))).toEqual({
      ok: false,
      reason: 'bad-schema',
    });
  });

  it('reports bad-hash when the computed hash differs, including a flipped hash nibble', () => {
    const record = buildLogRecord(baseInput);
    const withBadHash = { ...record, hash: `sha256:${'0'.repeat(64)}` as Hash };
    expect(parseLogLine(serializeLogLine(withBadHash))).toEqual({
      ok: false,
      reason: 'bad-hash',
    });
    const flippedHash = `${record.hash.slice(0, -1)}${record.hash.endsWith('0') ? '1' : '0'}` as Hash;
    expect(parseLogLine(serializeLogLine({ ...record, hash: flippedHash }))).toEqual({
      ok: false,
      reason: 'bad-hash',
    });
  });

  it('validates per-type data schemas for the specified record types', () => {
    for (const type of [
      'stream.open',
      'event',
      'decision',
      'check.result',
      'gate.result',
      'stream.end',
      'stream.pruned',
      'trust.record',
    ]) {
      expect(KNOWN_RECORD_TYPES).toContain(type);
      expect(validateRecordTypeData(type, {})).toBe(true);
    }
    expect(validateRecordTypeData('log.recovered', { discardedBytes: 3, lastValidSeq: 1, cause: 'torn-tail' })).toBe(true);
    expect(validateRecordTypeData('log.recovered', { discardedBytes: -1, lastValidSeq: 1, cause: 'torn-tail' })).toBe(false);
    expect(validateRecordTypeData('log.recovered', { discardedBytes: 3, lastValidSeq: 1, cause: 'x' })).toBe(false);
    expect(validateRecordTypeData('lock.stolen', { reason: 'owner-dead', ownerAgeMs: 5 })).toBe(true);
    expect(validateRecordTypeData('lock.stolen', { reason: 'owner-dead', ownerAgeMs: 5, pid: 1 })).toBe(false);
    expect(validateRecordTypeData('lock.stolen', { reason: 'pid-reused' })).toBe(true);
    expect(validateRecordTypeData('lock.stolen', { reason: 'forced' })).toBe(true);
    expect(validateRecordTypeData('lock.stolen', { reason: 'wrong' })).toBe(false);
    expect(
      validateRecordTypeData('stream.continued', {
        previous: { file: 's.jsonl', lastTrustedSeq: 1, lastTrustedHead: 'genesis', reason: 'bad-hash' },
      }),
    ).toBe(true);
    expect(validateRecordTypeData('checkpoint', { stream: 's', seq: 1, head: `sha256:${'a'.repeat(64)}` })).toBe(true);
    expect(validateRecordTypeData('checkpoint', { stream: 's', seq: 1, head: 'nope' })).toBe(false);
    expect(
      validateRecordTypeData('stream.quarantined', {
        stream: 's',
        file: 's.jsonl',
        lastTrustedSeq: 1,
        lastTrustedHead: 'genesis',
        reason: 'bad-hash',
        replacement: 's~1.jsonl',
      }),
    ).toBe(true);
    expect(validateRecordTypeData('stream.quarantined', { stream: 's' })).toBe(false);
  });

  it('buildLogRecord rejects invalid data for a known type', () => {
    expect(() => buildLogRecord({ ...baseInput, type: 'lock.stolen', data: { reason: 'bad' } })).toThrow();
  });

  it('lineLength counts UTF-8 bytes plus the newline without decoding', () => {
    const record = buildLogRecord({ ...baseInput, data: { text: 'héllo-🙂' } });
    const line = serializeLogLine(record);
    expect(lineLength(record)).toBe(line.length);
    expect(lineLength(record)).toBe(Buffer.byteLength(canonicalize(record), 'utf8') + 1);
  });
});

describe('content-addressed blob store and spill rule (spec §6.1, §6.2)', () => {
  it('writes canonical JSON at blobs/<aa>/<sha256:...> with 0700 dirs and 0600 file', () => {
    const fx = makeLogFixture('blob-write-');
    const data = { b: [1, 2], a: 'héllo' };
    const ref = writeBlob(fx.layout, fx.repoId, data);
    expect(ref.$blob).toBe(hash(data));
    expect(ref.bytes).toBe(Buffer.byteLength(canonicalize(data), 'utf8'));
    const target = fx.layout.blobPath(fx.repoId, ref.$blob);
    expect(ref.path).toBe(target);
    const hex = ref.$blob.slice('sha256:'.length);
    expect(target).toBe(path.join(fx.layout.blobsDir(fx.repoId), hex.slice(0, 2), `sha256:${hex}`));
    expect(readFileSync(target, 'utf8')).toBe(canonicalize(data));
    expect(lstatSync(target).mode & 0o777).toBe(0o600);
    expect(lstatSync(path.dirname(target)).mode & 0o777).toBe(0o700);
    expect(lstatSync(fx.layout.blobsDir(fx.repoId)).mode & 0o777).toBe(0o700);
    expect(readBlob(fx.layout, fx.repoId, ref.$blob)).toEqual(data);
    expect(readFileSync(target).toString('utf8')).toBe(canonicalize(data));
  });

  it('keeps a line of exactly 3800 bytes inline and spills a 3801-byte line to a blob', async () => {
    const fx = makeLogFixture('blob-spill-');
    const ctx = fx.ctx;
    // Find the string length whose canonical line is exactly the threshold.
    let boundaryLen = -1;
    for (let len = 3000; len < 3800; len += 1) {
      const probe = buildLogRecord({
        stream: 'session',
        seq: 0,
        ts: '2026-01-01T00:00:00.000Z',
        prev: 'genesis',
        type: 'event',
        data: { pad: 'a'.repeat(len) },
      });
      if (lineLength(probe) === SPILL_THRESHOLD_BYTES) {
        boundaryLen = len;
        break;
      }
    }
    expect(boundaryLen).toBeGreaterThan(0);
    expect(SPILL_THRESHOLD_BYTES).toBe(3800);

    const inlineData = { pad: 'a'.repeat(boundaryLen) };
    const inline = await appendRecord(fx.layout, fx.repoId, 'session', ctx, {
      type: 'event',
      data: inlineData,
    });
    expect(inline.record.data).toEqual(inlineData);
    expect(lineLength(inline.record)).toBe(3800);
    const inlineBytes = readFileSync(inline.file);
    expect(inlineBytes.length).toBe(3800);
    expect(inlineBytes[inlineBytes.length - 1]).toBe(0x0a);

    const bigData = { pad: 'b'.repeat(boundaryLen + 1) };
    const expectedHash = hash(bigData);
    const spilled = await appendRecord(fx.layout, fx.repoId, 'session', ctx, {
      type: 'event',
      data: bigData,
    });
    const storedData = spilled.record.data as { $blob: Hash; bytes: number };
    expect(storedData.$blob).toBe(expectedHash);
    expect(storedData.bytes).toBe(Buffer.byteLength(canonicalize(bigData), 'utf8'));
    expect(lineLength(spilled.record)).toBeLessThan(SPILL_THRESHOLD_BYTES);
    const blobFile = fx.layout.blobPath(fx.repoId, expectedHash);
    expect(existsSync(blobFile)).toBe(true);
    expect(readFileSync(blobFile, 'utf8')).toBe(canonicalize(bigData));
    expect(readBlob(fx.layout, fx.repoId, expectedHash)).toEqual(bigData);
  });

  it('writes and renames the blob into place before the record line is appended', async () => {
    const fx = makeLogFixture('blob-order-');
    const tracing = new TracingFsOps(realFsOps);
    const ctx = { ...fx.ctx, fs: tracing };
    const data = { pad: 'z'.repeat(5000) };
    const blobHash = hash(data);
    const blobTarget = fx.layout.blobPath(fx.repoId, blobHash);
    const result = await appendRecord(fx.layout, fx.repoId, 'session', ctx, {
      type: 'event',
      data,
    });
    const ops = tracing.entries;
    const blobRename = ops.findIndex((e) => e.op === 'rename' && e.paths[1] === blobTarget);
    expect(blobRename).toBeGreaterThanOrEqual(0);
    const firstWriteAfter = ops.findIndex((e, i) => i > blobRename && e.op === 'write');
    expect(firstWriteAfter).toBeGreaterThan(blobRename);
    const streamWrite = ops[firstWriteAfter]!;
    expect(streamWrite.detail?.length).toBe(lineLength(result.record));
    const tempPrefix = `${blobTarget}.tmp-`;
    expect(ops.some((e) => e.paths.some((p) => p.startsWith(tempPrefix)) && e.op === 'rename')).toBe(true);
    for (const entry of ops) {
      if (entry.op === 'rename' && entry.paths[1] === blobTarget) {
        expect(entry.paths[0]).toContain('.tmp-');
      }
    }
  });

  it('does not append a record when the blob write fails, and leaves the stream usable', async () => {
    const fx = makeLogFixture('blob-fail-');
    const failing: FsOps = {
      ...realFsOps,
      writeFile: (target, data, mode) => {
        if (target.includes(`${path.sep}blobs${path.sep}`)) {
          const error = new Error('no space left on device') as NodeJS.ErrnoException;
          error.code = 'ENOSPC';
          throw error;
        }
        realFsOps.writeFile(target, data, mode);
      },
    };
    const ctx = { ...fx.ctx, fs: failing };
    await expect(
      appendRecord(fx.layout, fx.repoId, 'session', ctx, {
        type: 'event',
        data: { pad: 'q'.repeat(5000) },
      }),
    ).rejects.toThrow(/no space left on device/);
    const streamFile = fx.layout.streamPath(fx.repoId, 'session');
    expect(!existsSync(streamFile) || readFileSync(streamFile).length === 0).toBe(true);
    expect(existsSync(fx.layout.blobsDir(fx.repoId))).toBe(true);
    // Lock released even though the append failed.
    const ok = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { ok: true },
    });
    expect(ok.record.seq).toBe(0);
    expect(ok.record.prev).toBe('genesis');
    const line = readFileSync(ok.file, 'utf8');
    expect(line.endsWith('\n')).toBe(true);
    expect(sha256Hex(Buffer.from(line, 'utf8'))).toMatch(/^[0-9a-f]{64}$/);
  });
});

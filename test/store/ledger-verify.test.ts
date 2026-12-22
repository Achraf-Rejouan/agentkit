import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { realFsOps, type FsOps } from '../../src/store/fsops.js';
import { writeCheckpoint } from '../../src/store/ledger.js';
import { LEDGER_STREAM, appendRecord } from '../../src/store/log.js';
import { buildLogRecord, serializeLogLine } from '../../src/store/record.js';
import { verifyLedger, verifyStream } from '../../src/store/verify.js';
import {
  buildChain,
  buildLedgerChain,
  makeLogFixture,
  serializeRecords,
  writeLedger,
  writeRaw,
  writeStream,
} from '../helpers/log-helpers.js';

const HASH_A = `sha256:${'a'.repeat(64)}` as Hash;
const HASH_B = `sha256:${'b'.repeat(64)}` as Hash;

describe('ledger as a chained stream and checkpoint ordering (spec §6.7)', () => {
  it('appends checkpoints to the per-repo ledger stream and resolves them in verifyLedger', async () => {
    const fx = makeLogFixture('ledger-basic-');
    const stream = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', stream);
    expect(file).toBe(fx.layout.streamPath(fx.repoId, 'session'));
    const result = await writeCheckpoint(fx.layout, fx.repoId, fx.ctx, {
      stream: 'session',
      seq: 1,
      head: stream[1]!.hash as Hash,
    });
    expect(result.ledgerRecordSeq).toBe(0);
    expect(result.checkpoint).toEqual({ stream: 'session', seq: 1, head: stream[1]!.hash });
    expect(existsSync(fx.layout.ledgerPath(fx.repoId))).toBe(true);
    const ledgerRecords = readFileSync(fx.layout.ledgerPath(fx.repoId), 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; data: unknown; seq: number });
    expect(ledgerRecords).toHaveLength(1);
    expect(ledgerRecords[0]!.type).toBe('checkpoint');
    expect(ledgerRecords[0]!.data).toEqual({
      stream: 'session',
      seq: 1,
      head: stream[1]!.hash,
    });
    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.verification).toMatchObject({
      stream: LEDGER_STREAM,
      state: 'verified',
      trustedThroughSeq: 0,
      recordCount: 1,
      anchor: 'chain-only',
    });
    expect(ledger.hasAnomaly).toBe(false);
    expect(ledger.entries).toEqual([
      { stream: 'session', seq: 1, head: stream[1]!.hash, ledgerSeq: 0 },
    ]);
    expect(ledger.checkpoints.get('session')?.get(1)).toEqual([stream[1]!.hash]);
    const verified = verifyStream(fx.layout, fx.repoId, 'session');
    expect(verified).toMatchObject({
      state: 'verified',
      trustedThroughSeq: 1,
      recordCount: 2,
      anchor: 'ledger-checkpoint',
    });
  });

  it('fsyncs the stream before appending to the ledger and fsyncs the ledger after, holding no stream lock', async () => {
    const fx = makeLogFixture('ledger-order-');
    const stream = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    writeStream(fx, 'session', stream);
    const events: Array<{ op: string; path: string; len?: number }> = [];
    const fdPaths = new Map<number, string>();
    const streamFile = fx.layout.streamPath(fx.repoId, 'session');
    const ledgerFile = fx.layout.ledgerPath(fx.repoId);
    const tracing: FsOps = {
      ...realFsOps,
      open: (target, flags, mode) => {
        const fd = realFsOps.open(target, flags, mode);
        fdPaths.set(fd, target);
        events.push({ op: 'open', path: target });
        return fd;
      },
      close: (fd) => {
        events.push({ op: 'close', path: fdPaths.get(fd) ?? `fd:${fd}` });
        fdPaths.delete(fd);
        realFsOps.close(fd);
      },
      write: (fd, buffer, offset, length, position) => {
        const written = realFsOps.write(fd, buffer, offset, length, position);
        events.push({ op: 'write', path: fdPaths.get(fd) ?? `fd:${fd}`, len: written });
        return written;
      },
      fsync: (fd) => {
        realFsOps.fsync(fd);
        events.push({ op: 'fsync', path: fdPaths.get(fd) ?? `fd:${fd}` });
      },
    };
    await writeCheckpoint(
      fx.layout,
      fx.repoId,
      { ...fx.ctx, fs: tracing },
      { stream: 'session', seq: 1, head: stream[1]!.hash as Hash },
    );
    const streamFsync = events.findIndex((e) => e.op === 'fsync' && e.path === streamFile);
    const ledgerWrite = events.findIndex((e) => e.op === 'write' && e.path === ledgerFile);
    const ledgerFsync = events.findIndex((e) => e.op === 'fsync' && e.path === ledgerFile);
    expect(streamFsync).toBeGreaterThanOrEqual(0);
    expect(ledgerWrite).toBeGreaterThanOrEqual(0);
    expect(ledgerFsync).toBeGreaterThanOrEqual(0);
    expect(streamFsync).toBeLessThan(ledgerWrite);
    expect(ledgerWrite).toBeLessThan(ledgerFsync);
    const lockOps = events.filter(
      (e) =>
        e.path.includes('session.lock') ||
        e.path.includes('session.mutex') ||
        e.path.includes('session.lock.') ||
        e.path.includes('session.mutex.'),
    );
    expect(lockOps).toEqual([]);
    expect(verifyStream(fx.layout, fx.repoId, 'session')).toMatchObject({
      state: 'verified',
      anchor: 'ledger-checkpoint',
    });
  });

  it('ignores a pending tail of the ledger without declaring an anomaly', () => {
    const fx = makeLogFixture('ledger-tail-');
    const stream = buildChain('session', [{ data: { n: 0 } }]);
    writeStream(fx, 'session', stream);
    const ledger = buildLedgerChain([{ stream: 'session', seq: 0, head: stream[0]!.hash as Hash }]);
    const ledgerFile = writeLedger(fx, ledger);
    const validBytes = serializeRecords(ledger);
    writeRaw(ledgerFile, Buffer.concat([validBytes, Buffer.from('{"partial":')]));
    const verification = verifyLedger(fx.layout, fx.repoId);
    expect(verification.verification.state).toBe('prefix-only');
    expect(verification.verification.anomaly).toBeUndefined();
    expect(verification.entries).toHaveLength(1);
    expect(verifyStream(fx.layout, fx.repoId, 'session')).toMatchObject({
      state: 'verified',
      trustedThroughSeq: 0,
      anchor: 'ledger-checkpoint',
    });
  });

  it('sets anchor chain-only and ignores later checkpoints after a ledger anomaly', () => {
    const fx = makeLogFixture('ledger-anomaly-');
    const stream = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    writeStream(fx, 'session', stream);
    const ledgerGood = buildLedgerChain([
      { stream: 'session', seq: 0, head: stream[0]!.hash as Hash },
      { stream: 'session', seq: 1, head: stream[1]!.hash as Hash },
    ]);
    const badRecord = buildLogRecord({
      stream: LEDGER_STREAM,
      seq: 2,
      ts: '2026-01-01T00:00:10.000Z',
      prev: ledgerGood[1]!.hash as Hash,
      type: 'checkpoint',
      data: { stream: 'session', seq: 2, head: HASH_A },
    });
    const badLine = Buffer.from(
      `${JSON.stringify({ ...badRecord, hash: `sha256:${'0'.repeat(64)}` })}\n`,
    );
    const validBytes = serializeRecords(ledgerGood);
    writeRaw(fx.layout.ledgerPath(fx.repoId), Buffer.concat([validBytes, badLine]));
    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.verification.state).toBe('corrupt');
    expect(ledger.verification.trustedThroughSeq).toBe(1);
    expect(ledger.verification.anomaly).toMatchObject({
      kind: 'bad-hash',
      atSeq: 2,
      byteOffset: validBytes.length,
    });
    expect(ledger.hasAnomaly).toBe(true);
    expect(ledger.entries.map((e) => e.seq)).toEqual([0, 1]);
    const streamVerification = verifyStream(fx.layout, fx.repoId, 'session');
    expect(streamVerification).toMatchObject({
      state: 'verified',
      trustedThroughSeq: 2,
      recordCount: 3,
      anchor: 'chain-only',
    });
    expect(streamVerification.anomaly).toBeUndefined();
  });
});

describe('verifyStream chain and checkpoint verification (spec §6.8, §15.2)', () => {
  it('verifies an empty stream and reports a pending tail as prefix-only', () => {
    const fx = makeLogFixture('verify-empty-tail-');
    const empty = fx.layout.streamPath(fx.repoId, 'empty');
    writeRaw(empty, Buffer.alloc(0));
    expect(verifyStream(fx.layout, fx.repoId, 'empty')).toEqual({
      stream: 'empty',
      state: 'verified',
      trustedThroughSeq: -1,
      recordCount: 0,
      anchor: 'chain-only',
    });
    expect(
      existsSync(fx.layout.verifiedPrefixPath(fx.repoId, 'empty')),
    ).toBe(false);

    const records = buildChain('tail', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    const file = writeStream(fx, 'tail', records);
    const fullBytes = serializeRecords(records);
    writeRaw(file, Buffer.concat([fullBytes, Buffer.from('{"pending":')]));
    const result = verifyStream(fx.layout, fx.repoId, 'tail');
    expect(result).toEqual({
      stream: 'tail',
      state: 'prefix-only',
      trustedThroughSeq: 2,
      recordCount: 3,
      anchor: 'chain-only',
    });
    const cache = JSON.parse(
      readFileSync(fx.layout.verifiedPrefixPath(fx.repoId, 'tail'), 'utf8'),
    ) as { byteLength: number; seq: number };
    expect(cache.byteLength).toBe(fullBytes.length);
    expect(cache.seq).toBe(2);
    const warm = verifyStream(fx.layout, fx.repoId, 'tail');
    expect(warm).toEqual({ ...result, resumedFromSeq: 3 });
  });

  it('reports bad-hash, bad-schema, broken-link, and seq-gap at the first failing line', () => {
    const fx = makeLogFixture('verify-anomalies-');
    const records = buildChain('s', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    const lines = records.map((record) => serializeLogLine(record));
    const line0Offset = 0;
    const line1Offset = lines[0]!.length;

    // bad-hash
    const badHashLine = Buffer.from(
      `${JSON.stringify({ ...records[1]!, hash: `sha256:${'0'.repeat(64)}` })}\n`,
    );
    let file = writeStream(fx, 'badhash', records);
    writeRaw(file, Buffer.concat([lines[0]!, badHashLine, lines[2]!]));
    expect(verifyStream(fx.layout, fx.repoId, 'badhash', { skipCache: true })).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: { kind: 'bad-hash', atSeq: 1, byteOffset: line1Offset },
    });

    // bad-schema
    file = writeStream(fx, 'badschema', records);
    writeRaw(file, Buffer.concat([lines[0]!, Buffer.from('not-json\n'), lines[2]!]));
    expect(verifyStream(fx.layout, fx.repoId, 'badschema', { skipCache: true })).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: { kind: 'bad-schema', atSeq: 1, byteOffset: line1Offset },
    });

    // broken-link: record 1 has prev genesis but a valid hash
    const broken1 = buildLogRecord({
      stream: 'broken',
      seq: 1,
      ts: '2026-01-01T00:00:02.000Z',
      prev: 'genesis',
      type: 'event',
      data: { n: 1 },
    });
    const good0 = buildChain('broken', [{ data: { n: 0 } }])[0]!;
    const broken2 = buildLogRecord({
      stream: 'broken',
      seq: 2,
      ts: '2026-01-01T00:00:03.000Z',
      prev: broken1.hash as Hash,
      type: 'event',
      data: { n: 2 },
    });
    file = writeStream(fx, 'broken', [good0, broken1, broken2]);
    const brokenLines = [good0, broken1, broken2].map((r) => serializeLogLine(r));
    expect(verifyStream(fx.layout, fx.repoId, 'broken', { skipCache: true })).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: { kind: 'broken-link', atSeq: 1, byteOffset: brokenLines[0]!.length },
    });

    // seq-gap: jump from 0 to 2
    const gap0 = buildChain('gap', [{ data: { n: 0 } }])[0]!;
    const gap2 = buildLogRecord({
      stream: 'gap',
      seq: 2,
      ts: '2026-01-01T00:00:03.000Z',
      prev: gap0.hash as Hash,
      type: 'event',
      data: { n: 2 },
    });
    file = writeStream(fx, 'gap', [gap0, gap2]);
    expect(verifyStream(fx.layout, fx.repoId, 'gap', { skipCache: true })).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: {
        kind: 'seq-gap',
        atSeq: 1,
        byteOffset: serializeLogLine(gap0).length,
      },
    });
    expect(line0Offset).toBe(0);
  });

  it('detects an early fork and rejects the later valid chain (fork wins over recent records)', () => {
    const fx = makeLogFixture('verify-fork-');
    const branchA = buildChain('s', [{ data: { n: 0 } }, { data: { n: 1, branch: 'a' } }, { data: { n: 2, branch: 'a' } }]);
    const branchB1 = buildLogRecord({
      stream: 's',
      seq: 1,
      ts: '2026-01-01T00:00:05.000Z',
      prev: branchA[0]!.hash as Hash,
      type: 'event',
      data: { n: 1, branch: 'b' },
    });
    const branchB2 = buildLogRecord({
      stream: 's',
      seq: 2,
      ts: '2026-01-01T00:00:06.000Z',
      prev: branchB1.hash as Hash,
      type: 'event',
      data: { n: 2, branch: 'b' },
    });
    const file = writeStream(fx, 'forked', [...branchA, branchB1, branchB2]);
    const forkOffset = serializeRecords(branchA).length;
    const result = verifyStream(fx.layout, fx.repoId, 'forked', { skipCache: true });
    expect(result.state).toBe('corrupt');
    expect(result.trustedThroughSeq).toBe(0);
    expect(result.recordCount).toBe(3);
    expect(result.anomaly).toMatchObject({ kind: 'fork', atSeq: 1, byteOffset: forkOffset });
    expect(result.anomaly?.branchHeads).toHaveLength(2);
    expect(result.anomaly?.branchHeads?.[0]).toBe(branchA[2]!.hash);
    expect(result.anomaly?.branchHeads?.[1]).toBe(branchB1.hash);
    expect(verifyStream(fx.layout, fx.repoId, 'forked', { skipCache: true }).state).toBe('corrupt');
  });

  it('reports checkpoint mismatch and duplicate checkpoints for one seq', () => {
    const fx = makeLogFixture('verify-cp-mismatch-');
    const records = buildChain('session', [
      { data: { n: 0 } },
      { data: { n: 1 } },
      { data: { n: 2 } },
      { data: { n: 3 } },
    ]);
    writeStream(fx, 'session', records);
    writeLedger(
      fx,
      buildLedgerChain([
        { stream: 'session', seq: 1, head: HASH_A },
        { stream: 'session', seq: 3, head: records[3]!.hash as Hash },
      ]),
    );
    const result = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(result).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anchor: 'ledger-checkpoint',
      anomaly: { kind: 'checkpoint-mismatch', atSeq: 1 },
    });
    // Two entries for one seq with different heads must both match the stream.
    writeLedger(
      fx,
      buildLedgerChain([
        { stream: 'session', seq: 1, head: records[1]!.hash as Hash },
        { stream: 'session', seq: 1, head: HASH_B },
      ]),
    );
    const duplicate = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(duplicate).toMatchObject({
      state: 'corrupt',
      trustedThroughSeq: 0,
      anomaly: { kind: 'checkpoint-mismatch', atSeq: 1 },
    });
    // Two agreeing entries are accepted.
    writeLedger(
      fx,
      buildLedgerChain([
        { stream: 'session', seq: 1, head: records[1]!.hash as Hash },
        { stream: 'session', seq: 1, head: records[1]!.hash as Hash },
      ]),
    );
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true })).toMatchObject({
      state: 'verified',
      trustedThroughSeq: 3,
      anchor: 'ledger-checkpoint',
    });
  });

  it('reports checkpoint-truncated for a checkpoint beyond the stream end', () => {
    const fx = makeLogFixture('verify-cp-truncated-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }, { data: { n: 2 } }]);
    const file = writeStream(fx, 'session', records);
    writeLedger(
      fx,
      buildLedgerChain([
        { stream: 'session', seq: 1, head: records[1]!.hash as Hash },
        { stream: 'session', seq: 5, head: HASH_B },
        { stream: 'session', seq: 6, head: HASH_A },
      ]),
    );
    const result = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(result).toEqual({
      stream: 'session',
      state: 'truncated',
      trustedThroughSeq: 2,
      recordCount: 3,
      anomaly: {
        kind: 'checkpoint-truncated',
        atSeq: 5,
        byteOffset: readFileSync(file).length,
      },
      anchor: 'ledger-checkpoint',
    });
  });

  it('fails closed with ENOENT when the stream file does not exist', () => {
    const fx = makeLogFixture('verify-missing-');
    expect(() => verifyStream(fx.layout, fx.repoId, 'absent')).toThrowError(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it('verifies a ledger written through appendRecord without quarantine', async () => {
    const fx = makeLogFixture('verify-ledger-append-');
    const seeded = buildChain('session', [{ data: { n: 0 } }]);
    writeStream(fx, 'session', seeded);
    const appended = await appendRecord(fx.layout, fx.repoId, LEDGER_STREAM, fx.ctx, {
      type: 'checkpoint',
      data: { stream: 'session', seq: 0, head: seeded[0]!.hash as Hash },
    });
    expect(appended.record.seq).toBe(0);
    expect(verifyLedger(fx.layout, fx.repoId).verification.state).toBe('verified');
    const file = path.join(fx.layout.streamsDir(fx.repoId), 'session.jsonl');
    expect(file).toBe(fx.layout.streamPath(fx.repoId, 'session'));
  });
});

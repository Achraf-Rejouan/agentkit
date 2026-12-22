import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { realFsOps, type FsOps } from '../../src/store/fsops.js';
import { readStoreFailureFlags } from '../../src/store/flags.js';
import { lockPaths } from '../../src/store/lock.js';
import {
  LEDGER_STREAM,
  LedgerCorruptError,
  appendForcedLockStolen,
  appendRecord,
} from '../../src/store/log.js';
import { createRealReaders } from '../../src/store/process.js';
import { parseLogLine } from '../../src/store/record.js';
import { verifyLedger, verifyStream } from '../../src/store/verify.js';
import { makeOwnerForPid, writeRawLockDir } from '../helpers/lock-helpers.js';
import {
  buildChain,
  makeLogFixture,
  serializeRecords,
  writeRaw,
  writeStream,
} from '../helpers/log-helpers.js';

afterEach(async () => {
  const mod = await import('../../src/store/lock.js');
  mod.resetHeldLocksForTests();
});

function parseFile(file: string) {
  const bytes = readFileSync(file);
  const lines = bytes.toString('utf8').split('\n');
  expect(lines[lines.length - 1]).toBe('');
  return lines.slice(0, -1).map((line) => {
    const parsed = parseLogLine(Buffer.from(`${line}\n`, 'utf8'));
    if (!parsed.ok) {
      throw new Error(`invalid line: ${parsed.reason}`);
    }
    return parsed.record;
  });
}

function deadPid(): number {
  for (let i = 0; i < 5; i += 1) {
    const child = spawnSync(process.execPath, ['-e', '']);
    if (child.pid !== undefined) {
      try {
        process.kill(child.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          return child.pid;
        }
      }
    }
  }
  throw new Error('could not find a dead pid');
}

describe('append algorithm (spec §6.5, §15.2)', () => {
  it('creates canonical chained records, releases the lock, verifies, and accepts backward clocks', async () => {
    const fx = makeLogFixture('append-basic-');
    const nowValues = [
      Date.parse('2026-02-01T00:00:00.000Z'),
      Date.parse('2026-01-01T00:00:00.000Z'),
      Date.parse('2026-03-01T00:00:00.000Z'),
    ];
    let nowIndex = 0;
    const readers = {
      ...createRealReaders(),
      now: () => new Date(nowValues[nowIndex++] ?? nowValues[nowValues.length - 1]!),
    };
    const ctx = { ...fx.ctx, readers };
    const first = await appendRecord(fx.layout, fx.repoId, 'session', ctx, {
      type: 'event',
      data: { n: 1 },
    });
    expect(first.record.seq).toBe(0);
    expect(first.record.prev).toBe('genesis');
    expect(first.file).toBe(fx.layout.streamPath(fx.repoId, 'session'));
    expect(existsSync(lockPaths(fx.layout.streamBase(fx.repoId, 'session')).lockPath)).toBe(false);
    expect(lstatSync(first.file).mode & 0o777).toBe(0o600);
    const second = await appendRecord(fx.layout, fx.repoId, 'session', ctx, {
      type: 'event',
      data: { n: 2 },
      ts: '2025-12-31T23:59:59.000Z',
    });
    expect(second.record.seq).toBe(1);
    expect(second.record.prev).toBe(first.record.hash);
    expect(second.record.ts).toBe('2025-12-31T23:59:59.000Z');
    const third = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { n: 3 },
      ts: '2024-01-01T00:00:00.000Z',
    });
    expect(third.record.seq).toBe(2);
    expect(third.record.prev).toBe(second.record.hash);
    const records = parseFile(first.file);
    expect(records).toHaveLength(3);
    expect(records.map((r) => r.seq)).toEqual([0, 1, 2]);
    expect(verifyStream(fx.layout, fx.repoId, 'session')).toMatchObject({
      stream: 'session',
      state: 'verified',
      trustedThroughSeq: 2,
      recordCount: 3,
      anchor: 'chain-only',
    });
    const fileBytes = readFileSync(first.file, 'utf8');
    expect(fileBytes.split('\n').filter((l) => l.length > 0)).toHaveLength(3);
    expect(fileBytes.endsWith('\n')).toBe(true);
  });

  it('does not fsync the stream per event', async () => {
    const fx = makeLogFixture('append-nofsync-');
    let fsyncCalls = 0;
    const counting: FsOps = {
      ...realFsOps,
      fsync: (fd) => {
        fsyncCalls += 1;
        realFsOps.fsync(fd);
      },
    };
    await appendRecord(
      fx.layout,
      fx.repoId,
      'session',
      { ...fx.ctx, fs: counting },
      { type: 'event', data: { a: 1 } },
    );
    await appendRecord(
      fx.layout,
      fx.repoId,
      'session',
      { ...fx.ctx, fs: counting },
      { type: 'event', data: { a: 2 } },
    );
    expect(fsyncCalls).toBe(0);
  });

  it('fails with lock-reentrant when the stream lock is already held, leaving the stream unchanged', async () => {
    const fx = makeLogFixture('append-lock-');
    const { acquireLock, releaseLock } = await import('../../src/store/lock.js');
    const handle = await acquireLock(fx.layout.streamBase(fx.repoId, 'session'), fx.ctx);
    try {
      await expect(
        appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, { type: 'event', data: { x: 1 } }),
      ).rejects.toMatchObject({ failure: 'lock-reentrant' });
      expect(existsSync(fx.layout.streamPath(fx.repoId, 'session'))).toBe(false);
    } finally {
      await releaseLock(handle, fx.ctx);
    }
  });

  it('applies the pre-write fence: lock-lost writes nothing and leaves the replacement lock untouched', async () => {
    const fx = makeLogFixture('append-fence-lost-');
    const base = fx.layout.streamBase(fx.repoId, 'session');
    const paths = lockPaths(base);
    const replacementOwner = makeOwnerForPid({
      pid: process.pid,
      nonce: 'replacement',
      identity: null,
    });
    let swapped = false;
    const hooks = {
      beforeAppendWrite: () => {
        if (!swapped) {
          swapped = true;
          writeRawLockDir(paths.lockPath, replacementOwner.bytes);
        }
      },
    };
    await expect(
      appendRecord(
        fx.layout,
        fx.repoId,
        'session',
        { ...fx.ctx, hooks },
        { type: 'event', data: { shouldNotWrite: true } },
      ),
    ).rejects.toMatchObject({ violation: 'lock-lost' });
    const streamFile = fx.layout.streamPath(fx.repoId, 'session');
    expect(!existsSync(streamFile) || readFileSync(streamFile).length === 0).toBe(true);
    expect(readFileSync(path.join(paths.lockPath, 'owner.json')).equals(replacementOwner.bytes)).toBe(true);
    expect(
      readStoreFailureFlags(fx.stateRoot).some((flag) => flag.kind === 'lock-lost'),
    ).toBe(true);
  });

  it('reports lock-violation when another writer extends the file during the write', async () => {
    const fx = makeLogFixture('append-fence-size-');
    const streamFile = fx.layout.streamPath(fx.repoId, 'session');
    const fxSeed = makeLogFixture('append-fence-size-seed-');
    void fxSeed;
    writeRaw(streamFile, serializeRecords(buildChain('session', [{ data: { seed: true } }])));
    let injected = false;
    let streamFd = -1;
    const wrapping: FsOps = {
      ...realFsOps,
      open: (target, flags, mode) => {
        const fd = realFsOps.open(target, flags, mode);
        if (target === streamFile) {
          streamFd = fd;
        }
        return fd;
      },
      write: (fd, buffer, offset, length, position) => {
        const written = realFsOps.write(fd, buffer, offset, length, position);
        if (fd === streamFd && !injected) {
          injected = true;
          realFsOps.write(fd, Buffer.from('concurrent\n'), 0, 11, null);
        }
        return written;
      },
    };
    const result = await appendRecord(
      fx.layout,
      fx.repoId,
      'session',
      { ...fx.ctx, fs: wrapping },
      { type: 'event', data: { second: true } },
    );
    expect(result.violation).toBe('lock-violation');
    expect(
      readStoreFailureFlags(fx.stateRoot).some((flag) => flag.kind === 'lock-violation'),
    ).toBe(true);
    expect(existsSync(lockPaths(fx.layout.streamBase(fx.repoId, 'session')).lockPath)).toBe(false);
  });
});

describe('tail recovery property (spec §6.6, §15.2)', () => {
  it('for every prefix length of a valid log, recovery yields a chain-valid log ending at the last full line', async () => {
    const fx = makeLogFixture('append-prefix-');
    const originalFile = await appendRecord(fx.layout, fx.repoId, 'seed', fx.ctx, {
      type: 'event',
      data: { a: 1 },
    });
    await appendRecord(fx.layout, fx.repoId, 'seed', fx.ctx, { type: 'event', data: { b: 2 } });
    const validBytes = readFileSync(originalFile.file);
    const validRecords = parseFile(originalFile.file);
    expect(validRecords).toHaveLength(2);
    const stream = 'recovered';
    const streamFile = fx.layout.streamPath(fx.repoId, stream);
    let checked = 0;
    for (let prefixLen = 0; prefixLen < validBytes.length; prefixLen += 1) {
      writeRaw(streamFile, validBytes.subarray(0, prefixLen));
      const lastLf = validBytes.subarray(0, prefixLen).lastIndexOf(0x0a);
      const limit = lastLf + 1;
      const tailLen = prefixLen - limit;
      const fullRecordsBefore = prefixLen === 0 ? 0 : parseFilePrefix(validBytes.subarray(0, limit)).length;
      const result = await appendRecord(fx.layout, fx.repoId, stream, fx.ctx, {
        type: 'event',
        data: { appendedAfter: prefixLen },
      });
      const records = parseFile(result.file);
      const expectedRecovered = tailLen > 0 ? 1 : 0;
      expect(records).toHaveLength(fullRecordsBefore + expectedRecovered + 1);
      let expectedSeq = 0;
      let expectedPrev: Hash | 'genesis' = 'genesis';
      for (const record of records) {
        expect(record.seq).toBe(expectedSeq);
        expect(record.prev).toBe(expectedPrev);
        expectedSeq += 1;
        expectedPrev = record.hash as Hash;
      }
      if (fullRecordsBefore > 0) {
        expect(records.slice(0, fullRecordsBefore)).toEqual(validRecords.slice(0, fullRecordsBefore));
      }
      if (tailLen > 0) {
        const recovered = records[fullRecordsBefore]!;
        expect(recovered.type).toBe('log.recovered');
        expect(recovered.data).toEqual({
          discardedBytes: tailLen,
          lastValidSeq: fullRecordsBefore - 1,
          cause: 'torn-tail',
        });
        expect(JSON.stringify(recovered.data)).not.toContain('2026');
      } else {
        expect(records[fullRecordsBefore]!.type).toBe('event');
      }
      const verification = verifyStream(fx.layout, fx.repoId, stream, { skipCache: true });
      expect(verification.state).toBe('verified');
      expect(verification.anomaly).toBeUndefined();
      expect(verification.recordCount).toBe(fullRecordsBefore + expectedRecovered + 1);
      expect(verification.trustedThroughSeq).toBe(verification.recordCount - 1);
      expect(readFileSync(result.file, 'utf8').endsWith('\n')).toBe(true);
      checked += 1;
    }
    expect(checked).toBe(validBytes.length);
  });

  it('classifies an all-NUL tail as nul-tail and a mixed tail as torn-tail', async () => {
    const fx = makeLogFixture('append-nul-');
    const seed = buildChain('nul', [{ data: { base: true } }]);
    const streamFile = writeStream(fx, 'nul', seed);
    const validLen = serializeRecords(seed).length;
    writeFileSync(streamFile, Buffer.concat([serializeRecords(seed), Buffer.alloc(64, 0)]), {
      mode: 0o600,
    });
    const nulResult = await appendRecord(fx.layout, fx.repoId, 'nul', fx.ctx, {
      type: 'event',
      data: { afterNul: true },
    });
    expect(readFileSync(streamFile).length).toBeGreaterThan(validLen);
    const nulRecords = parseFile(nulResult.file);
    expect(nulRecords[nulRecords.length - 2]!.type).toBe('log.recovered');
    expect(nulRecords[nulRecords.length - 2]!.data).toEqual({
      discardedBytes: 64,
      lastValidSeq: 0,
      cause: 'nul-tail',
    });
    expect(verifyStream(fx.layout, fx.repoId, 'nul', { skipCache: true }).state).toBe('verified');

    const mixedSeed = buildChain('mixed', [{ data: { base: true } }]);
    const mixedFile = writeStream(fx, 'mixed', mixedSeed);
    writeFileSync(
      mixedFile,
      Buffer.concat([
        serializeRecords(mixedSeed),
        Buffer.alloc(16, 0),
        Buffer.from('partial-bytes'),
      ]),
      { mode: 0o600 },
    );
    const mixedResult = await appendRecord(fx.layout, fx.repoId, 'mixed', fx.ctx, {
      type: 'event',
      data: { afterMixed: true },
    });
    const mixedRecords = parseFile(mixedResult.file);
    expect(mixedRecords[mixedRecords.length - 2]!.data).toEqual({
      discardedBytes: 29,
      lastValidSeq: 0,
      cause: 'torn-tail',
    });
    expect(verifyStream(fx.layout, fx.repoId, 'mixed', { skipCache: true }).state).toBe('verified');
  });

  it('classifies a NUL-only file with no newline as nul-tail with lastValidSeq -1', async () => {
    const fx = makeLogFixture('append-nul-only-');
    const file = fx.layout.streamPath(fx.repoId, 'zeros');
    writeRaw(file, Buffer.alloc(32, 0));
    const result = await appendRecord(fx.layout, fx.repoId, 'zeros', fx.ctx, {
      type: 'event',
      data: { ok: true },
    });
    const records = parseFile(result.file);
    expect(records[0]!.type).toBe('log.recovered');
    expect(records[0]!.seq).toBe(0);
    expect(records[0]!.prev).toBe('genesis');
    expect(records[0]!.data).toEqual({
      discardedBytes: 32,
      lastValidSeq: -1,
      cause: 'nul-tail',
    });
    expect(records[1]!.seq).toBe(1);
    expect(verifyStream(fx.layout, fx.repoId, 'zeros', { skipCache: true }).state).toBe('verified');
  });
});

function parseFilePrefix(bytes: Buffer) {
  if (bytes.length === 0) {
    return [];
  }
  const text = bytes.toString('utf8');
  expect(text.endsWith('\n')).toBe(true);
  return text
    .split('\n')
    .slice(0, -1)
    .map((line) => {
      const parsed = parseLogLine(Buffer.from(`${line}\n`, 'utf8'));
      if (!parsed.ok) {
        throw new Error(`invalid prefix line: ${parsed.reason}`);
      }
      return parsed.record;
    });
}

describe('complete invalid last line triggers quarantine, never truncation (spec §6.5, §6.9)', () => {
  it('quarantines via ledger first, preserves original bytes, and writes a linked replacement', async () => {
    const fx = makeLogFixture('append-quarantine-');
    const seed = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    const badRecord = buildChain('session', [{ data: { evil: true } }], { startSeq: 2, prev: seed[1]!.hash as Hash })[0]!;
    const badLine = Buffer.from(
      `${JSON.stringify({ ...badRecord, hash: `sha256:${'0'.repeat(64)}` })}\n`,
      'utf8',
    );
    const originalBytes = Buffer.concat([serializeRecords(seed), badLine]);
    writeRaw(streamFile, originalBytes);

    const result = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { n: 2 },
    });
    expect(result.quarantined).toMatchObject({
      file: 'session.jsonl',
      replacement: 'session~1.jsonl',
      lastTrustedSeq: 1,
    });
    expect(existsSync(streamFile)).toBe(false);
    const corrupt = readdirSync(fx.layout.streamsDir(fx.repoId)).filter((name) =>
      name.startsWith('session.corrupt-'),
    );
    expect(corrupt).toHaveLength(1);
    const corruptFile = path.join(fx.layout.streamsDir(fx.repoId), corrupt[0]!);
    expect(readFileSync(corruptFile).equals(originalBytes)).toBe(true);
    const replacementFile = fx.layout.streamSegmentPath(fx.repoId, 'session', 1);
    const replacementRecords = parseFile(replacementFile);
    expect(replacementRecords).toHaveLength(2);
    expect(replacementRecords[0]!.type).toBe('stream.continued');
    expect(replacementRecords[0]!.seq).toBe(0);
    expect(replacementRecords[0]!.prev).toBe('genesis');
    expect(replacementRecords[0]!.data).toEqual({
      previous: {
        file: 'session.jsonl',
        lastTrustedSeq: 1,
        lastTrustedHead: seed[1]!.hash,
        reason: 'bad-hash',
      },
    });
    expect(replacementRecords[1]).toEqual(result.record);
    expect(result.record.seq).toBe(1);
    expect(result.record.prev).toBe(replacementRecords[0]!.hash);
    expect(replacementRecords.some((r) => r.type === 'log.recovered')).toBe(false);

    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.verification.anomaly).toBeUndefined();
    expect(ledger.entries).toEqual([]);
    expect(ledger.quarantines).toHaveLength(1);
    expect(ledger.quarantines[0]).toMatchObject({
      stream: 'session',
      file: 'session.jsonl',
      lastTrustedSeq: 1,
      lastTrustedHead: seed[1]!.hash,
      reason: 'bad-hash',
      replacement: 'session~1.jsonl',
    });
    const ledgerRecords = parseFile(fx.layout.ledgerPath(fx.repoId));
    expect(ledgerRecords[0]!.type).toBe('stream.quarantined');

    const verification = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(verification.state).toBe('verified');
    expect(verification.anomaly).toBeUndefined();
    expect(verification.trustedThroughSeq).toBe(1);
    expect(verification.recordCount).toBe(2);
  });

  it('quarantines a complete bad-schema last line as well', async () => {
    const fx = makeLogFixture('append-quarantine-schema-');
    const seed = buildChain('session', [{ data: { n: 0 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    const originalBytes = Buffer.concat([serializeRecords(seed), Buffer.from('{broken json\n', 'utf8')]);
    writeRaw(streamFile, originalBytes);
    const result = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { n: 1 },
    });
    expect(result.quarantined?.lastTrustedSeq).toBe(0);
    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.quarantines[0]?.reason).toBe('bad-schema');
    const corruptName = readdirSync(fx.layout.streamsDir(fx.repoId)).find((name) =>
      name.startsWith('session.corrupt-'),
    );
    expect(corruptName).toBeDefined();
    expect(
      readFileSync(path.join(fx.layout.streamsDir(fx.repoId), corruptName!)).equals(originalBytes),
    ).toBe(true);
  });

  it('refuses to quarantine a corrupt ledger into itself and preserves its bytes', async () => {
    const fx = makeLogFixture('append-ledger-corrupt-');
    const goodLedger = buildChain(LEDGER_STREAM, [
      { type: 'checkpoint', data: { stream: 's', seq: 0, head: `sha256:${'a'.repeat(64)}` as Hash } },
    ]);
    const ledgerFile = fx.layout.ledgerPath(fx.repoId);
    const originalBytes = Buffer.concat([serializeRecords(goodLedger), Buffer.from('garbage\n')]);
    writeRaw(ledgerFile, originalBytes);
    await expect(
      appendRecord(fx.layout, fx.repoId, LEDGER_STREAM, fx.ctx, {
        type: 'checkpoint',
        data: { stream: 's', seq: 1, head: `sha256:${'b'.repeat(64)}` as Hash },
      }),
    ).rejects.toBeInstanceOf(LedgerCorruptError);
    expect(readFileSync(ledgerFile).equals(originalBytes)).toBe(true);
    expect(existsSync(fx.layout.ledgerBase(fx.repoId).concat('.lock'))).toBe(false);
  });
});

describe('lock.stolen records (spec §6.4.3 step 8, §15.2)', () => {
  it('appends lock.stolen owner-dead without host or PID before the requested record on takeover', async () => {
    const fx = makeLogFixture('append-stolen-');
    const pid = deadPid();
    const readers = createRealReaders();
    const owner = makeOwnerForPid({ pid, nonce: 'dead-owner', readers });
    const base = fx.layout.streamBase(fx.repoId, 'session');
    writeRawLockDir(lockPaths(base).lockPath, owner.bytes);
    const result = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { after: 'takeover' },
    });
    expect(result.stolenRecord).toBeDefined();
    expect(result.stolenRecord!.type).toBe('lock.stolen');
    expect(result.stolenRecord!.seq).toBe(0);
    expect(result.record.seq).toBe(1);
    const data = result.stolenRecord!.data as Record<string, unknown>;
    expect(data.reason).toBe('owner-dead');
    expect(typeof data.ownerAgeMs).toBe('number');
    expect(Object.keys(data).sort()).toEqual(['ownerAgeMs', 'reason']);
    expect(JSON.stringify(result.stolenRecord)).not.toContain('"pid"');
    expect(JSON.stringify(result.stolenRecord)).not.toContain('"host"');
    const records = parseFile(result.file);
    expect(records.map((r) => r.type)).toEqual(['lock.stolen', 'event']);
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state).toBe('verified');
  });

  it('writes lock.stolen forced after forceUnlock clears lock and mutex', async () => {
    const fx = makeLogFixture('append-forced-');
    const seed = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { before: true },
    });
    const base = fx.layout.streamBase(fx.repoId, 'session');
    const paths = lockPaths(base);
    const foreign = makeOwnerForPid({
      pid: 424242,
      nonce: 'foreign',
      host: 'other-host',
      readers: createRealReaders(),
    });
    writeRawLockDir(paths.lockPath, foreign.bytes);
    const { forceUnlock } = await import('../../src/store/lock.js');
    const forced = await forceUnlock(base, fx.ctx);
    expect(forced.lockRecordData).toEqual({ reason: 'forced' });
    expect(existsSync(paths.lockPath)).toBe(false);
    const result = await appendForcedLockStolen(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result.record.type).toBe('lock.stolen');
    expect(result.record.seq).toBe(1);
    expect(result.record.prev).toBe(seed.record.hash);
    expect(result.record.data).toEqual({ reason: 'forced' });
    const records = parseFile(seed.file);
    expect(records.map((r) => r.type)).toEqual(['event', 'lock.stolen']);
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state).toBe('verified');
  });
});

describe('disk-full simulation and crash windows (spec §15.2)', () => {
  it('releases the lock after ENOSPC without a partial write, and the next append is chain-valid', async () => {
    const fx = makeLogFixture('append-enospc-');
    const seed = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { seed: true },
    });
    const streamFile = seed.file;
    let failWrites = true;
    let streamFd = -1;
    const failing: FsOps = {
      ...realFsOps,
      open: (target, flags, mode) => {
        const fd = realFsOps.open(target, flags, mode);
        if (target === streamFile) {
          streamFd = fd;
        }
        return fd;
      },
      write: (fd, buffer, offset, length, position) => {
        if (fd === streamFd && failWrites) {
          const error = new Error('no space left on device') as NodeJS.ErrnoException;
          error.code = 'ENOSPC';
          throw error;
        }
        return realFsOps.write(fd, buffer, offset, length, position);
      },
    };
    const before = readFileSync(streamFile);
    void before;
    await expect(
      appendRecord(
        fx.layout,
        fx.repoId,
        'session',
        { ...fx.ctx, fs: failing },
        { type: 'event', data: { failed: true } },
      ),
    ).rejects.toThrow(/no space left/);
    expect(readFileSync(streamFile).equals(before)).toBe(true);
    expect(existsSync(lockPaths(fx.layout.streamBase(fx.repoId, 'session')).lockPath)).toBe(false);
    failWrites = false;
    const after = await appendRecord(
      fx.layout,
      fx.repoId,
      'session',
      { ...fx.ctx, fs: failing },
      { type: 'event', data: { ok: true } },
    );
    expect(after.record.seq).toBe(1);
    expect(parseFile(streamFile).map((r) => r.type)).toEqual(['event', 'event']);
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state).toBe('verified');
  });

  it('recovers a partial write left by ENOSPC on the next append', async () => {
    const fx = makeLogFixture('append-enospc-partial-');
    const seed = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { seed: true },
    });
    const streamFile = seed.file;
    const seedSize = readFileSync(streamFile).length;
    let failWrites = true;
    let streamFd = -1;
    let partialWritten = 0;
    const failing: FsOps = {
      ...realFsOps,
      open: (target, flags, mode) => {
        const fd = realFsOps.open(target, flags, mode);
        if (target === streamFile) {
          streamFd = fd;
        }
        return fd;
      },
      write: (fd, buffer, offset, length, position) => {
        if (fd === streamFd && failWrites) {
          const half = Math.max(1, Math.floor(length / 2));
          partialWritten = realFsOps.write(fd, buffer, offset, half, position);
          const error = new Error('no space left on device') as NodeJS.ErrnoException;
          error.code = 'ENOSPC';
          throw error;
        }
        return realFsOps.write(fd, buffer, offset, length, position);
      },
    };
    await expect(
      appendRecord(
        fx.layout,
        fx.repoId,
        'session',
        { ...fx.ctx, fs: failing },
        { type: 'event', data: { failed: true } },
      ),
    ).rejects.toThrow(/no space left/);
    expect(partialWritten).toBeGreaterThan(0);
    expect(readFileSync(streamFile).length).toBe(seedSize + partialWritten);
    failWrites = false;
    const recovered = await appendRecord(
      fx.layout,
      fx.repoId,
      'session',
      { ...fx.ctx, fs: failing },
      { type: 'event', data: { afterPartial: true } },
    );
    expect(recovered.recovered).toBeDefined();
    expect(recovered.recovered!.discardedBytes).toBe(partialWritten);
    expect(recovered.recovered!.cause).toBe('torn-tail');
    expect(recovered.recovered!.lastValidSeq).toBe(0);
    expect(recovered.record.seq).toBe(2);
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state).toBe('verified');
  });
});

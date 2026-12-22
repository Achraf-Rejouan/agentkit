import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { appendRecord } from '../../src/store/log.js';
import { parseLogLine } from '../../src/store/record.js';
import { repairStream } from '../../src/store/repair.js';
import { verifyLedger, verifyStream } from '../../src/store/verify.js';
import {
  buildChain,
  makeLogFixture,
  serializeRecords,
  writeLedger,
  writeRaw,
  writeStream,
} from '../helpers/log-helpers.js';

function parseFile(file: string) {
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

function corruptFileNames(fx: ReturnType<typeof makeLogFixture>): string[] {
  return readdirSync(fx.layout.streamsDir(fx.repoId)).filter((name) =>
    name.startsWith('session.corrupt-'),
  );
}

describe('explicit repair (spec §6.9, §15.2)', () => {
  it('preserves original bytes, renames the stream, writes a linked replacement, and is idempotent', async () => {
    const fx = makeLogFixture('repair-basic-');
    const seed = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    const corruptBytes = Buffer.concat([
      serializeRecords(seed),
      Buffer.from('{"v":1,"broken":\n', 'utf8'),
    ]);
    writeRaw(streamFile, corruptBytes);

    const first = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(first).toMatchObject({
      repaired: true,
      file: 'session.jsonl',
      replacement: 'session~1.jsonl',
      lastTrustedSeq: 1,
      lastTrustedHead: seed[1]!.hash,
      reason: 'bad-schema',
    });
    expect(existsSync(streamFile)).toBe(false);
    const corrupts = corruptFileNames(fx);
    expect(corrupts).toHaveLength(1);
    const corruptPath = path.join(fx.layout.streamsDir(fx.repoId), corrupts[0]!);
    expect(readFileSync(corruptPath).equals(corruptBytes)).toBe(true);

    const replacementFile = fx.layout.streamSegmentPath(fx.repoId, 'session', 1);
    const replacementBytes = readFileSync(replacementFile);
    const replacementRecords = parseFile(replacementFile);
    expect(replacementRecords).toHaveLength(1);
    expect(replacementRecords[0]).toMatchObject({
      stream: 'session',
      seq: 0,
      prev: 'genesis',
      type: 'stream.continued',
      data: {
        previous: {
          file: 'session.jsonl',
          lastTrustedSeq: 1,
          lastTrustedHead: seed[1]!.hash,
          reason: 'bad-schema',
        },
      },
    });
    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.quarantines).toHaveLength(1);
    expect(ledger.quarantines[0]).toMatchObject({
      stream: 'session',
      file: 'session.jsonl',
      lastTrustedSeq: 1,
      lastTrustedHead: seed[1]!.hash,
      reason: 'bad-schema',
      replacement: 'session~1.jsonl',
    });
    const repairedVerify = verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true });
    expect(repairedVerify).toMatchObject({
      state: 'verified',
      trustedThroughSeq: 0,
      recordCount: 1,
    });
    expect(repairedVerify.anomaly).toBeUndefined();

    // Re-running is idempotent: no second entry, no mutation.
    const second = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(second).toMatchObject({
      repaired: false,
      idempotent: true,
      file: 'session.jsonl',
      replacement: 'session~1.jsonl',
      lastTrustedSeq: 1,
      lastTrustedHead: seed[1]!.hash,
      reason: 'bad-schema',
    });
    expect(readFileSync(corruptPath).equals(corruptBytes)).toBe(true);
    expect(readFileSync(replacementFile).equals(replacementBytes)).toBe(true);
    expect(verifyLedger(fx.layout, fx.repoId).quarantines).toHaveLength(1);
    expect(corruptFileNames(fx)).toHaveLength(1);
  });

  it('completes idempotently after a crash following the ledger entry but before the rename', async () => {
    const fx = makeLogFixture('repair-crash-ledger-');
    const seed = buildChain('session', [{ data: { n: 0 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    const corruptBytes = Buffer.concat([serializeRecords(seed), Buffer.from('garbage\n')]);
    writeRaw(streamFile, corruptBytes);
    const appended = await appendRecord(fx.layout, fx.repoId, '_ledger', fx.ctx, {
      type: 'stream.quarantined',
      data: {
        stream: 'session',
        file: 'session.jsonl',
        lastTrustedSeq: 0,
        lastTrustedHead: seed[0]!.hash as Hash,
        reason: 'bad-schema',
        replacement: 'session~1.jsonl',
      },
    });
    expect(appended.record.seq).toBe(0);
    expect(existsSync(streamFile)).toBe(true);
    const result = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result).toMatchObject({
      repaired: true,
      idempotent: true,
      replacement: 'session~1.jsonl',
      ledgerSeq: 0,
    });
    expect(existsSync(streamFile)).toBe(false);
    expect(corruptFileNames(fx)).toHaveLength(1);
    expect(
      readFileSync(path.join(fx.layout.streamsDir(fx.repoId), corruptFileNames(fx)[0]!)).equals(
        corruptBytes,
      ),
    ).toBe(true);
    expect(verifyLedger(fx.layout, fx.repoId).quarantines).toHaveLength(1);
    const replacement = parseFile(fx.layout.streamSegmentPath(fx.repoId, 'session', 1));
    expect(replacement).toHaveLength(1);
    expect(replacement[0]!.type).toBe('stream.continued');
  });

  it('completes idempotently after a crash between the rename and creating the replacement', async () => {
    const fx = makeLogFixture('repair-crash-rename-');
    const seed = buildChain('session', [{ data: { n: 0 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    const corruptBytes = Buffer.concat([serializeRecords(seed), Buffer.from('bad\n')]);
    writeRaw(streamFile, corruptBytes);
    await appendRecord(fx.layout, fx.repoId, '_ledger', fx.ctx, {
      type: 'stream.quarantined',
      data: {
        stream: 'session',
        file: 'session.jsonl',
        lastTrustedSeq: 0,
        lastTrustedHead: seed[0]!.hash as Hash,
        reason: 'bad-schema',
        replacement: 'session~1.jsonl',
      },
    });
    const crashedCorrupt = path.join(
      fx.layout.streamsDir(fx.repoId),
      'session.corrupt-crashed',
    );
    writeRaw(crashedCorrupt, corruptBytes);
    writeRaw(streamFile, Buffer.alloc(0));
    // Simulate rename P -> corrupt (and no replacement yet).
    const fs = await import('node:fs');
    fs.renameSync(streamFile, crashedCorrupt + '-old');
    fs.rmSync(crashedCorrupt + '-old');
    expect(existsSync(fx.layout.streamSegmentPath(fx.repoId, 'session', 1))).toBe(false);
    const result = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result).toMatchObject({
      repaired: true,
      idempotent: true,
      replacement: 'session~1.jsonl',
      file: 'session.jsonl',
      ledgerSeq: 0,
    });
    const replacementFile = fx.layout.streamSegmentPath(fx.repoId, 'session', 1);
    expect(existsSync(replacementFile)).toBe(true);
    const records = parseFile(replacementFile);
    expect(records).toHaveLength(1);
    expect(records[0]!.type).toBe('stream.continued');
    expect(verifyLedger(fx.layout, fx.repoId).quarantines).toHaveLength(1);
    expect(readFileSync(crashedCorrupt).equals(corruptBytes)).toBe(true);
  });

  it('recovers a torn or empty replacement segment after a crash', async () => {
    const fx = makeLogFixture('repair-crash-replacement-');
    const seed = buildChain('session', [{ data: { n: 0 } }]);
    const streamFile = writeStream(fx, 'session', seed);
    writeRaw(streamFile, Buffer.concat([serializeRecords(seed), Buffer.from('bad\n')]));
    await appendRecord(fx.layout, fx.repoId, '_ledger', fx.ctx, {
      type: 'stream.quarantined',
      data: {
        stream: 'session',
        file: 'session.jsonl',
        lastTrustedSeq: 0,
        lastTrustedHead: seed[0]!.hash as Hash,
        reason: 'bad-schema',
        replacement: 'session~1.jsonl',
      },
    });
    const fs = await import('node:fs');
    fs.renameSync(streamFile, path.join(fx.layout.streamsDir(fx.repoId), 'session.corrupt-x'));
    const replacementFile = fx.layout.streamSegmentPath(fx.repoId, 'session', 1);
    writeRaw(replacementFile, '{"v":1,"partial":');
    const result = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result).toMatchObject({
      repaired: true,
      idempotent: true,
      replacement: 'session~1.jsonl',
    });
    const records = parseFile(replacementFile);
    expect(records).toHaveLength(1);
    expect(records[0]!.type).toBe('stream.continued');
    expect(records[0]!.data).toMatchObject({
      previous: {
        file: 'session.jsonl',
        lastTrustedSeq: 0,
        lastTrustedHead: seed[0]!.hash,
        reason: 'bad-schema',
      },
    });
    expect(verifyLedger(fx.layout, fx.repoId).quarantines).toHaveLength(1);
    expect(
      verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state,
    ).toBe('verified');
  });

  it('records forkSeq and branchHeads in stream.quarantined for a forked stream', async () => {
    const fx = makeLogFixture('repair-fork-');
    const branchA = buildChain('session', [
      { data: { n: 0 } },
      { data: { n: 1, branch: 'a' } },
      { data: { n: 2, branch: 'a' } },
    ]);
    const branchB = buildChain('session', [{ data: { n: 1, branch: 'b' } }], {
      startSeq: 1,
      prev: branchA[0]!.hash as Hash,
    })[0]!;
    const bytes = Buffer.concat([serializeRecords(branchA), serializeRecords([branchB])]);
    const file = writeStream(fx, 'session', branchA);
    writeRaw(file, bytes);
    const result = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result).toMatchObject({
      repaired: true,
      file: 'session.jsonl',
      replacement: 'session~1.jsonl',
      lastTrustedSeq: 0,
      lastTrustedHead: branchA[0]!.hash,
      reason: 'fork',
    });
    const ledgerRecords = parseFile(fx.layout.ledgerPath(fx.repoId));
    expect(ledgerRecords[0]!.type).toBe('stream.quarantined');
    const data = ledgerRecords[0]!.data as {
      forkSeq: number;
      branchHeads: [Hash, Hash];
      replacement: string;
    };
    expect(data.forkSeq).toBe(1);
    expect(data.branchHeads).toHaveLength(2);
    expect(data.replacement).toBe('session~1.jsonl');
    expect(data.branchHeads[1]).toBe(branchB.hash);
    const corrupt = corruptFileNames(fx);
    expect(corrupt).toHaveLength(1);
    expect(
      readFileSync(path.join(fx.layout.streamsDir(fx.repoId), corrupt[0]!)).equals(bytes),
    ).toBe(true);
    const replacement = parseFile(fx.layout.streamSegmentPath(fx.repoId, 'session', 1));
    expect(replacement[0]!.data).toMatchObject({
      previous: { file: 'session.jsonl', lastTrustedSeq: 0 },
    });
  });

  it('repairs a second corruption by creating the next segment and appending a second ledger entry', async () => {
    const fx = makeLogFixture('repair-twice-');
    const seed = buildChain('session', [{ data: { n: 0 } }]);
    writeRaw(fx.layout.streamPath(fx.repoId, 'session'), Buffer.concat([serializeRecords(seed), Buffer.from('bad\n')]));
    const first = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(first.replacement).toBe('session~1.jsonl');
    const replacementFile = fx.layout.streamSegmentPath(fx.repoId, 'session', 1);
    const firstRecords = parseFile(replacementFile);
    const secondEvent = await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'event',
      data: { alive: true },
    });
    expect(secondEvent.record.seq).toBe(1);
    writeRaw(
      replacementFile,
      Buffer.concat([
        readFileSync(replacementFile),
        Buffer.from('second-bad\n'),
      ]),
    );
    const second = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(second).toMatchObject({
      repaired: true,
      file: 'session~1.jsonl',
      replacement: 'session~2.jsonl',
      lastTrustedSeq: 1,
      lastTrustedHead: secondEvent.record.hash,
    });
    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.quarantines).toHaveLength(2);
    expect(ledger.quarantines.map((q) => q.file)).toEqual([
      'session.jsonl',
      'session~1.jsonl',
    ]);
    expect(ledger.quarantines.map((q) => q.replacement)).toEqual([
      'session~1.jsonl',
      'session~2.jsonl',
    ]);
    const secondReplacement = fx.layout.streamSegmentPath(fx.repoId, 'session', 2);
    const records = parseFile(secondReplacement);
    expect(records).toHaveLength(1);
    expect(records[0]!.type).toBe('stream.continued');
    expect(records[0]!.data).toMatchObject({
      previous: {
        file: 'session~1.jsonl',
        lastTrustedSeq: 1,
        lastTrustedHead: secondEvent.record.hash,
        reason: 'bad-schema',
      },
    });
    expect(firstRecords[0]!.type).toBe('stream.continued');
    expect(verifyStream(fx.layout, fx.repoId, 'session', { skipCache: true }).state).toBe(
      'verified',
    );
  });

  it('does not modify a stream or ledger when the only anomaly is a checkpoint mismatch', async () => {
    const fx = makeLogFixture('repair-checkpoint-');
    const records = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', records);
    const bytes = readFileSync(file);
    writeLedger(
      fx,
      buildChain('_ledger', [
        {
          type: 'checkpoint',
          data: { stream: 'session', seq: 1, head: `sha256:${'e'.repeat(64)}` },
        },
      ]),
    );
    const ledgerBefore = readFileSync(fx.layout.ledgerPath(fx.repoId));
    const result = await repairStream(fx.layout, fx.repoId, 'session', fx.ctx);
    expect(result).toMatchObject({
      repaired: false,
      file: 'session.jsonl',
      replacement: 'session.jsonl',
      reason: 'checkpoint-mismatch',
    });
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(readFileSync(fx.layout.ledgerPath(fx.repoId)).equals(ledgerBefore)).toBe(true);
    expect(corruptFileNames(fx)).toEqual([]);
  });
});

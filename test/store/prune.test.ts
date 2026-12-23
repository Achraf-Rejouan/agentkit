import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hash } from '../../src/schema/hash.js';
import { writeBlob } from '../../src/store/blob.js';
import { realFsOps, type FsOps } from '../../src/store/fsops.js';
import { LEDGER_STREAM, appendRecord } from '../../src/store/log.js';
import { parseLogLine } from '../../src/store/record.js';
import { listStreamStates, pruneStreams } from '../../src/store/prune.js';
import { verifyLedger, verifyStream } from '../../src/store/verify.js';
import {
  buildChain,
  makeLogFixture,
  serializeRecords,
  writeRaw,
  writeStream,
} from '../helpers/log-helpers.js';

function parseFile(file: string): Array<{ type: string; data: unknown }> {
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

function ageFile(file: string, days: number): void {
  const past = new Date(Date.now() - days * 86_400_000);
  utimesSync(file, past, past);
}

describe('retention and pruning (spec §6.10)', () => {
  it('appends stream.pruned to the ledger before removing an expired stream, keeping fresh streams', async () => {
    const fx = makeLogFixture('prune-basic-');
    const oldFile = writeStream(fx, 'old', buildChain('old', [{ data: { n: 0 } }]));
    const recentFile = writeStream(fx, 'recent', buildChain('recent', [{ data: { n: 0 } }]));
    ageFile(oldFile, 31);

    let ledgerHadPrunedWhenStreamRemoved = false;
    const ledgerFile = fx.layout.ledgerPath(fx.repoId);
    const watching: FsOps = {
      ...realFsOps,
      rm: (target, options) => {
        if (target === oldFile) {
          ledgerHadPrunedWhenStreamRemoved =
            existsSync(ledgerFile) &&
            readFileSync(ledgerFile, 'utf8').includes('"type":"stream.pruned"');
        }
        realFsOps.rm(target, options);
      },
    };
    const result = await pruneStreams(fx.layout, fx.repoId, { ...fx.ctx, fs: watching });
    expect(result.pruned).toEqual([{ stream: 'old', file: 'old.jsonl' }]);
    expect(existsSync(oldFile)).toBe(false);
    expect(ledgerHadPrunedWhenStreamRemoved).toBe(true);
    expect(existsSync(recentFile)).toBe(true);

    const ledger = verifyLedger(fx.layout, fx.repoId);
    expect(ledger.verification.anomaly).toBeUndefined();
    const records = parseFile(ledgerFile);
    expect(records.map((r) => r.type)).toEqual(['stream.pruned']);
    expect(records[0]!.data).toEqual({ stream: 'old', file: 'old.jsonl' });
    expect(verifyStream(fx.layout, fx.repoId, 'recent', { skipCache: true }).state).toBe(
      'verified',
    );
  });

  it('uses the 30-day default retention: 29 days is kept, 31 days is removed', async () => {
    const fx = makeLogFixture('prune-window-');
    const keptFile = writeStream(fx, 'kept', buildChain('kept', [{ data: { n: 0 } }]));
    const goneFile = writeStream(fx, 'gone', buildChain('gone', [{ data: { n: 0 } }]));
    ageFile(keptFile, 29);
    ageFile(goneFile, 31);
    const result = await pruneStreams(fx.layout, fx.repoId, fx.ctx);
    expect(result.pruned.map((entry) => entry.stream)).toEqual(['gone']);
    expect(existsSync(keptFile)).toBe(true);
    expect(existsSync(goneFile)).toBe(false);
  });

  it('removes blobs unreferenced by retained streams and keeps referenced and live blobs', async () => {
    const fx = makeLogFixture('prune-blobs-');
    // Retained stream references blob A inside its record data.
    const blobA = writeBlob(fx.layout, fx.repoId, { payload: 'a' }, fx.ctx.fs);
    const retained = buildChain('kept', [{ data: { $blob: blobA.$blob, bytes: blobA.bytes } }]);
    const keptFile = writeStream(fx, 'kept', retained);
    // Pruned stream references blob B.
    const blobB = writeBlob(fx.layout, fx.repoId, { payload: 'b' }, fx.ctx.fs);
    const expiredFile = writeStream(fx, 'old', buildChain('old', [{ data: { n: 0 } }]));
    writeRaw(
      expiredFile,
      Buffer.concat([
        serializeRecords(buildChain('old', [{ data: { n: 0 } }])),
        Buffer.from(
          `${JSON.stringify({
            ...buildChain('old', [{ data: { $blob: blobB.$blob, bytes: blobB.bytes } }])[0],
          })}\n`,
          'utf8',
        ),
      ]),
    );
    // Orphan blob C was never referenced by any stream.
    const blobC = writeBlob(fx.layout, fx.repoId, { payload: 'c' }, fx.ctx.fs);
    ageFile(expiredFile, 400);

    const result = await pruneStreams(fx.layout, fx.repoId, fx.ctx);
    expect(result.pruned.map((entry) => entry.stream)).toEqual(['old']);
    expect(existsSync(blobA.path)).toBe(true);
    expect(existsSync(blobB.path)).toBe(false);
    expect(existsSync(blobC.path)).toBe(false);
    expect(result.removedBlobs).toBe(2);
    expect(existsSync(keptFile)).toBe(true);
    expect(verifyStream(fx.layout, fx.repoId, 'kept', { skipCache: true }).state).toBe('verified');
  });

  it('reports a ledger-referenced stream with no file and no stream.pruned as stream-missing (informational)', async () => {
    const fx = makeLogFixture('prune-missing-');
    const stream = buildChain('gone', [{ data: { n: 0 } }]);
    writeStream(fx, 'gone', stream);
    await appendRecord(fx.layout, fx.repoId, LEDGER_STREAM, fx.ctx, {
      type: 'checkpoint',
      data: { stream: 'gone', seq: 0, head: stream[0]!.hash as Hash },
    });
    // Someone removed the file without pruning.
    realFsOps.rm(fx.layout.streamPath(fx.repoId, 'gone'));
    const states = listStreamStates(fx.layout, fx.repoId);
    expect(states.get('gone')).toBe('stream-missing');
    // Informational: the ledger and other streams stay verified, no anomaly.
    expect(verifyLedger(fx.layout, fx.repoId).verification.anomaly).toBeUndefined();
    // After a prune record exists, the state becomes pruned instead.
    await appendRecord(fx.layout, fx.repoId, LEDGER_STREAM, fx.ctx, {
      type: 'stream.pruned',
      data: { stream: 'gone', file: 'gone.jsonl' },
    });
    expect(listStreamStates(fx.layout, fx.repoId).get('gone')).toBe('pruned');
    expect(listStreamStates(fx.layout, fx.repoId).get('present')).toBeUndefined();
  });

  it('never touches quarantined .corrupt files and is idempotent', async () => {
    const fx = makeLogFixture('prune-corrupt-');
    const active = writeStream(fx, 'old', buildChain('old', [{ data: { n: 0 } }]));
    const corrupt = path.join(fx.layout.streamsDir(fx.repoId), 'old.corrupt-2026-01-01T00-00-00-000Z');
    writeRaw(corrupt, Buffer.from('corrupt-bytes\n', 'utf8'));
    ageFile(active, 400);
    const first = await pruneStreams(fx.layout, fx.repoId, fx.ctx);
    expect(first.pruned.map((entry) => entry.stream)).toEqual(['old']);
    expect(existsSync(corrupt)).toBe(true);
    expect(readFileSync(corrupt).toString('utf8')).toBe('corrupt-bytes\n');
    const second = await pruneStreams(fx.layout, fx.repoId, fx.ctx);
    expect(second.pruned).toEqual([]);
    expect(existsSync(corrupt)).toBe(true);
    expect(verifyLedger(fx.layout, fx.repoId).verification.anomaly).toBeUndefined();
    const types = parseFile(fx.layout.ledgerPath(fx.repoId)).map((r) => r.type);
    expect(types).toEqual(['stream.pruned']);
  });

  it('prunes raw captures older than 24 hours', async () => {
    const fx = makeLogFixture('prune-raw-');
    const rawDir = fx.layout.rawDir(fx.repoId);
    mkdirSync(rawDir, { recursive: true, mode: 0o700 });
    const oldRaw = path.join(rawDir, 'old.json');
    const freshRaw = path.join(rawDir, 'fresh.json');
    writeFileSync(oldRaw, '{}', { mode: 0o600 });
    writeFileSync(freshRaw, '{}', { mode: 0o600 });
    ageFile(oldRaw, 2);
    const result = await pruneStreams(fx.layout, fx.repoId, fx.ctx);
    expect(result.removedRaw).toBe(1);
    expect(existsSync(oldRaw)).toBe(false);
    expect(existsSync(freshRaw)).toBe(true);
  });
});

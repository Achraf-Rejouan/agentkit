import path from 'node:path';
import type { FsOps } from './fsops.js';
import { realFsOps } from './fsops.js';
import { LEDGER_STREAM, appendRecord } from './log.js';
import type { StoreLayout } from './paths.js';
import { acquireLock, releaseLock, type LockContext } from './lock.js';
import { parseLogLine } from './record.js';

/** Spec §6.10: streams are retained for 30 days by default. */
export const STREAM_RETENTION_MS = 30 * 86_400_000;
/** Spec §6.10: raw captures are retained for 24 hours. */
export const RAW_RETENTION_MS = 24 * 3_600_000;

export type StreamState = 'present' | 'pruned' | 'stream-missing';

export interface PruneResult {
  pruned: Array<{ stream: string; file: string }>;
  removedBlobs: number;
  removedRaw: number;
  streamMissing: string[];
  skipped: Array<{ stream: string; reason: string }>;
}

export interface PruneOptions {
  now?: Date;
  streamRetentionMs?: number;
  rawRetentionMs?: number;
}

function isActiveStreamFile(name: string): boolean {
  return name.endsWith('.jsonl') && !name.includes('~') && !name.includes('.corrupt-');
}

/**
 * A missing directory lists as empty: on a fresh state root (no repo dirs
 * yet) `log verify`/`log prune` are no-ops and must exit 0 (spec §14), never
 * fail with ENOENT.
 */
function readdirSafe(fs: FsOps, dir: string): string[] {
  try {
    return fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

function streamNameOf(fileName: string): string {
  return fileName.slice(0, -'.jsonl'.length);
}

function listActiveStreams(layout: StoreLayout, repoId: string, fs: FsOps): string[] {
  return readdirSafe(fs, layout.streamsDir(repoId))
    .filter((name) => isActiveStreamFile(name))
    .map(streamNameOf)
    .sort();
}

function readLedgerRecords(
  layout: StoreLayout,
  repoId: string,
  fs: FsOps,
): Array<{ type: string; data: unknown }> {
  const file = layout.ledgerPath(repoId);
  if (!fs.exists(file)) {
    return [];
  }
  const text = fs.readFile(file).toString('utf8');
  const records: Array<{ type: string; data: unknown }> = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) {
      continue;
    }
    const parsed = parseLogLine(Buffer.from(`${line}\n`, 'utf8'));
    if (parsed.ok) {
      records.push({ type: parsed.record.type, data: parsed.record.data });
    }
  }
  return records;
}

function ledgerReferencedStreams(records: Array<{ type: string; data: unknown }>): Set<string> {
  const streams = new Set<string>();
  for (const record of records) {
    if (
      record.type === 'checkpoint' ||
      record.type === 'stream.quarantined' ||
      record.type === 'stream.pruned'
    ) {
      const data = record.data as { stream?: unknown };
      if (typeof data.stream === 'string') {
        streams.add(data.stream);
      }
    }
  }
  return streams;
}

/**
 * Spec §6.10: whole expired streams are removed, but `stream.pruned` is
 * appended to the ledger first. Blobs not referenced by any retained stream
 * file are removed; raw captures older than 24 h are removed. Quarantined
 * `.corrupt-*` files are exempt from pruning and are never touched.
 *
 * Lock ordering (spec §6.7 "no nested locks"): the stream lock and the ledger
 * lock are never held at the same time. The stream lock is taken to decide and
 * to remove, released, then the ledger append runs under the ledger lock, then
 * the stream lock is retaken to remove the (re-checked) file.
 */
export async function pruneStreams(
  layout: StoreLayout,
  repoId: string,
  ctx: LockContext,
  options: PruneOptions = {},
): Promise<PruneResult> {
  const fs = ctx.fs ?? realFsOps;
  const now = options.now ?? ctx.readers.now();
  const streamRetentionMs = options.streamRetentionMs ?? STREAM_RETENTION_MS;
  const rawRetentionMs = options.rawRetentionMs ?? RAW_RETENTION_MS;
  const result: PruneResult = {
    pruned: [],
    removedBlobs: 0,
    removedRaw: 0,
    streamMissing: [],
    skipped: [],
  };

  const streams = listActiveStreams(layout, repoId, fs);
  for (const stream of streams) {
    const file = layout.streamPath(repoId, stream);
    let stats;
    try {
      stats = fs.stat(file);
    } catch {
      continue;
    }
    if (now.getTime() - Number(stats.mtimeMs) <= streamRetentionMs) {
      continue;
    }
    const base = layout.streamBase(repoId, stream);
    // Phase 1: take the stream lock to re-check the decision, then release it
    // before touching the ledger (no nested locks, spec §6.7).
    const first = await acquireLock(base, ctx);
    let instance = { dev: first.instance.dev, ino: first.instance.ino };
    let stillExpired = true;
    try {
      const again = fs.stat(file);
      stillExpired = now.getTime() - Number(again.mtimeMs) > streamRetentionMs;
      instance = { dev: again.dev, ino: again.ino };
    } catch {
      stillExpired = false;
    }
    await releaseLock(first, ctx);
    if (!stillExpired) {
      continue;
    }

    // Spec §6.10: append stream.pruned to the ledger BEFORE removing.
    await appendRecord(layout, repoId, LEDGER_STREAM, ctx, {
      type: 'stream.pruned',
      data: { stream, file: `${stream}.jsonl` },
    });

    // Phase 2: retake the stream lock and remove only if nothing changed.
    const second = await acquireLock(base, ctx);
    try {
      let current;
      try {
        current = fs.stat(file);
      } catch {
        current = null;
      }
      if (current === null || current.dev !== instance.dev || current.ino !== instance.ino) {
        result.skipped.push({ stream, reason: 'stream-changed' });
        continue;
      }
      fs.rm(file, { force: true });
      const prefix = `${stream}~`;
      for (const entry of readdirSafe(fs, layout.streamsDir(repoId))) {
        if (entry.startsWith(prefix) && entry.endsWith('.jsonl')) {
          fs.rm(path.join(layout.streamsDir(repoId), entry), { force: true });
        }
      }
      result.pruned.push({ stream, file: `${stream}.jsonl` });
    } finally {
      await releaseLock(second, ctx);
    }
  }

  // Blob GC: keep only blobs referenced by the stream files that remain.
  const referenced = new Set<string>();
  for (const entry of readdirSafe(fs, layout.streamsDir(repoId))) {
    if (!entry.endsWith('.jsonl')) {
      continue;
    }
    const text = fs.readFile(path.join(layout.streamsDir(repoId), entry)).toString('utf8');
    const pattern = /\$blob":"(sha256:[0-9a-f]{64})"/g;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match !== null) {
      referenced.add(match[1]!);
      match = pattern.exec(text);
    }
  }
  const blobsDir = layout.blobsDir(repoId);
  if (fs.exists(blobsDir)) {
    for (const shard of fs.readdir(blobsDir)) {
      const shardDir = path.join(blobsDir, shard);
      let names: string[];
      try {
        names = fs.readdir(shardDir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (name.startsWith('.') || name.includes('.tmp-')) {
          continue;
        }
        if (!referenced.has(name)) {
          fs.rm(path.join(shardDir, name), { force: true });
          result.removedBlobs += 1;
        }
      }
    }
  }

  // Raw captures: 24 h TTL (spec §6.10).
  const rawDir = layout.rawDir(repoId);
  if (fs.exists(rawDir)) {
    for (const name of fs.readdir(rawDir)) {
      const target = path.join(rawDir, name);
      try {
        const stats = fs.stat(target);
        if (now.getTime() - Number(stats.mtimeMs) > rawRetentionMs) {
          fs.rm(target, { force: true });
          result.removedRaw += 1;
        }
      } catch {
        // A concurrently removed capture is not an error.
      }
    }
  }

  // Informational: a stream the ledger knows about but that has neither a
  // file nor a stream.pruned record is reported as stream-missing (§6.10).
  const records = readLedgerRecords(layout, repoId, fs);
  const pruned = new Set(
    records
      .filter((record) => record.type === 'stream.pruned')
      .map((record) => (record.data as { stream: string }).stream),
  );
  for (const stream of ledgerReferencedStreams(records)) {
    if (pruned.has(stream)) {
      continue;
    }
    if (!fs.exists(layout.streamPath(repoId, stream))) {
      result.streamMissing.push(stream);
    }
  }
  result.streamMissing.sort();
  return result;
}

/**
 * Spec §6.10: `present` when the stream file exists, `pruned` when the ledger
 * has a `stream.pruned` record, `stream-missing` (informational) when the
 * ledger references the stream but neither exists.
 */
export function listStreamStates(
  layout: StoreLayout,
  repoId: string,
  fs: FsOps = realFsOps,
): Map<string, StreamState> {
  const states = new Map<string, StreamState>();
  for (const stream of listActiveStreams(layout, repoId, fs)) {
    states.set(stream, 'present');
  }
  const records = readLedgerRecords(layout, repoId, fs);
  for (const stream of ledgerReferencedStreams(records)) {
    if (states.has(stream)) {
      continue;
    }
    const pruned = records.some(
      (record) => record.type === 'stream.pruned' && (record.data as { stream: string }).stream === stream,
    );
    states.set(stream, pruned ? 'pruned' : 'stream-missing');
  }
  return states;
}

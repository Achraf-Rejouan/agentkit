import type { Hash } from '../schema/hash.js';
import type { LockContext } from './lock.js';
import { LEDGER_STREAM, appendRecord, fsyncFile, resolveActiveStream } from './log.js';
import type { StoreLayout } from './paths.js';

export interface CheckpointInput {
  stream: string;
  seq: number;
  head: Hash;
}

export interface CheckpointResult {
  ledgerRecordSeq: number;
  ledgerRecordHash: Hash;
  checkpoint: CheckpointInput;
}

/**
 * Appends a checkpoint to the ledger with the mandated ordering (§6.7):
 * fsync the stream file, append the ledger record, fsync the ledger.
 * Callers must not hold any other lock while calling this.
 */
export async function writeCheckpoint(
  layout: StoreLayout,
  repoId: string,
  ctx: LockContext,
  checkpoint: CheckpointInput,
): Promise<CheckpointResult> {
  const active = resolveActiveStream(layout, repoId, checkpoint.stream);
  await fsyncFile(active.file, ctx.fs);
  const appended = await appendRecord(layout, repoId, LEDGER_STREAM, ctx, {
    type: 'checkpoint',
    data: {
      stream: checkpoint.stream,
      seq: checkpoint.seq,
      head: checkpoint.head,
    },
  });
  await fsyncFile(layout.ledgerPath(repoId), ctx.fs);
  return {
    ledgerRecordSeq: appended.record.seq,
    ledgerRecordHash: appended.record.hash as Hash,
    checkpoint,
  };
}

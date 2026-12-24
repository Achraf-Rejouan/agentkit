import { existsSync, readFileSync } from 'node:fs';
import { hash, type Hash } from '../../schema/hash.js';
import type { JsonValue } from '../../schema/primitives.js';
import { trustRecordSchema, type TrustDecision, type TrustRecord } from '../../schema/trust.js';
import { appendRecord, TRUST_STREAM } from '../../store/log.js';
import { parseLogLine } from '../../store/record.js';
import { verifyStreamDetailed } from '../../store/verify.js';
import type { StoreLayout } from '../../store/paths.js';
import type { LockContext } from '../../store/lock.js';
import type { ResolvedCheck } from './config.js';

/**
 * Trust for the resolved check set (spec §10.2; ADR-0004 D7): trust-on-first
 * use per (subject, digest), records in the user-level `_trust` stream
 * through the M1 writer (chain ⇒ tamper detection), `agent-config`/`skill`
 * subjects reserved for M4+.
 */

export class TrustError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrustError';
  }
}

/** Digest over the sorted `definition` digests of the resolved check set (§9.1). */
export function checkSetDigest(checks: readonly ResolvedCheck[]): Hash {
  const definitions = checks.map((check) => check.definition).sort();
  return hash({ kind: 'check-set', definitions });
}

export interface TrustRecordEntry {
  seq: number;
  record: TrustRecord;
}

/**
 * Read trust records from the verified `_trust` stream (trusted prefix only).
 * A tampered/forked/corrupt trust stream throws `TrustError` (§10.2: the
 * chain detects tampering); a missing stream is simply empty (first-seen).
 */
export function readTrustRecords(layout: StoreLayout, repoId: string): TrustRecordEntry[] {
  const file = layout.streamPath(repoId, TRUST_STREAM);
  if (!existsSync(file)) {
    return [];
  }
  const { verification } = verifyStreamDetailed(layout, repoId, TRUST_STREAM);
  if (
    verification.anomaly !== undefined ||
    verification.state === 'corrupt' ||
    verification.state === 'truncated'
  ) {
    throw new TrustError(
      `trust stream verification failed: ${verification.anomaly?.kind ?? verification.state}`,
    );
  }
  const entries: TrustRecordEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line === '') continue;
    const parsed = parseLogLine(Buffer.from(line, 'utf8'));
    if (!parsed.ok) continue;
    if (parsed.record.seq > verification.trustedThroughSeq) continue;
    if (parsed.record.type !== 'trust.record') continue;
    const validated = trustRecordSchema.safeParse(parsed.record.data);
    if (!validated.success) {
      throw new TrustError(`invalid trust record at seq ${parsed.record.seq}`);
    }
    entries.push({ seq: parsed.record.seq, record: validated.data });
  }
  entries.sort((a, b) => a.seq - b.seq);
  return entries;
}

/** Append a schema-validated trust record to the user-level `_trust` stream. */
export async function appendTrustRecord(
  layout: StoreLayout,
  repoId: string,
  lockCtx: LockContext,
  record: TrustRecord,
): Promise<number> {
  const stored = JSON.parse(JSON.stringify(trustRecordSchema.parse(record))) as TrustRecord;
  const result = await appendRecord(layout, repoId, TRUST_STREAM, lockCtx, {
    type: 'trust.record',
    data: stored as unknown as JsonValue,
  });
  return result.record.seq;
}

/**
 * Trust decision for the current check-set digest (§10.2):
 * TOFU per (subject, digest); latest record governs; approvals of old
 * digests never apply to new ones.
 */
export function decideTrust(
  layout: StoreLayout,
  repoId: string,
  digest: Hash,
): TrustDecision {
  const records = readTrustRecords(layout, repoId).filter(
    (entry) =>
      entry.record.subject.kind === 'check-set' &&
      entry.record.subject.repoId === repoId,
  );
  const latest = records[records.length - 1];
  if (latest === undefined) {
    return { state: 'untrusted', reason: 'first-seen' };
  }
  if (latest.record.decision === 'revoked') {
    return { state: 'untrusted', reason: 'revoked' };
  }
  const subject = latest.record.subject;
  if (subject.kind !== 'check-set') {
    return { state: 'untrusted', reason: 'first-seen' };
  }
  if (subject.digest === digest) {
    return { state: 'trusted', recordSeq: latest.seq };
  }
  return { state: 'untrusted', reason: 'changed', previous: subject.digest };
}

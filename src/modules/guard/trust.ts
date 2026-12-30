import { existsSync, readFileSync } from 'node:fs';
import { sha256Hex } from '../../schema/hash.js';
import type { Hash } from '../../schema/hash.js';
import { trustRecordSchema, type TrustDecision, type TrustRecord, type TrustSubject } from '../../schema/trust.js';
import { TRUST_STREAM } from '../../store/log.js';
import { parseLogLine } from '../../store/record.js';
import { verifyStreamDetailed } from '../../store/verify.js';
import type { StoreLayout } from '../../store/paths.js';

/**
 * Guard trust decisions (spec §10.2; M4 D4). Guard owns decisions; the CLI
 * owns prompting. Hooks only read already-verified trust records and never
 * prompt. Tampering with `_trust` is detected by the log chain.
 */

export class GuardTrustError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardTrustError';
  }
}

export interface GuardTrustEntry {
  seq: number;
  record: TrustRecord;
}

export function sha256Digest(data: string | Buffer): Hash {
  const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return `sha256:${sha256Hex(buffer)}`;
}

export function readGuardTrustEntries(layout: StoreLayout, repoId: string): GuardTrustEntry[] {
  const file = layout.streamPath(repoId, TRUST_STREAM);
  if (!existsSync(file)) return [];
  const { verification } = verifyStreamDetailed(layout, repoId, TRUST_STREAM);
  if (
    verification.anomaly !== undefined ||
    verification.state === 'corrupt' ||
    verification.state === 'truncated'
  ) {
    throw new GuardTrustError(
      `trust stream verification failed: ${verification.anomaly?.kind ?? verification.state}`,
    );
  }
  const entries: GuardTrustEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line === '') continue;
    const parsed = parseLogLine(Buffer.from(line, 'utf8'));
    if (!parsed.ok) continue;
    if (parsed.record.seq > verification.trustedThroughSeq) continue;
    if (parsed.record.type !== 'trust.record') continue;
    const validated = trustRecordSchema.safeParse(parsed.record.data);
    if (!validated.success) {
      throw new GuardTrustError(`invalid trust record at seq ${parsed.record.seq}`);
    }
    entries.push({ seq: parsed.record.seq, record: validated.data });
  }
  entries.sort((a, b) => a.seq - b.seq);
  return entries;
}

function subjectIdentity(subject: TrustSubject): string {
  switch (subject.kind) {
    case 'check-set':
      return `check-set:${subject.repoId}`;
    case 'agent-config':
      return `agent-config:${subject.agent}:${subject.path}`;
    case 'skill':
      return `skill:${subject.id}`;
  }
}

export function decideTrustSubject(
  entries: readonly GuardTrustEntry[],
  subject: TrustSubject,
): TrustDecision {
  const identity = subjectIdentity(subject);
  const matching = entries.filter((entry) => subjectIdentity(entry.record.subject) === identity);
  const latest = matching[matching.length - 1];
  if (latest === undefined) return { state: 'untrusted', reason: 'first-seen' };
  if (latest.record.decision === 'revoked') {
    return { state: 'untrusted', reason: 'revoked' };
  }
  if (latest.record.subject.digest === subject.digest) {
    return { state: 'trusted', recordSeq: latest.seq };
  }
  return {
    state: 'untrusted',
    reason: 'changed',
    previous: latest.record.subject.digest,
  };
}

export function decideTrustSubjectFromStore(
  layout: StoreLayout,
  repoId: string,
  subject: TrustSubject,
): TrustDecision {
  return decideTrustSubject(readGuardTrustEntries(layout, repoId), subject);
}

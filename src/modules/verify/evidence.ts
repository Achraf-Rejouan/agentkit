import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { checkEvidenceSchema } from '../../schema/execution.js';
import { parseLogLine } from '../../store/record.js';
import { verifyStreamDetailed, type StreamVerification } from '../../store/verify.js';
import type { StoreLayout } from '../../store/paths.js';
import type { EvidenceCandidate, EvidenceIntegrity } from './reuse.js';

/**
 * Evidence collection (ADR-0004 D8): the gate reads only the ≤ 5 newest
 * candidate streams, each verified with `verifyStream`, and only records up
 * to `trustedThroughSeq`.
 */

export const MAX_CANDIDATE_STREAMS = 5;

/** Map a stream verification to the §8.3 integrity layer (ADR-0004 D14). */
export function integrityFromVerification(verification: StreamVerification): EvidenceIntegrity {
  const anomaly = verification.anomaly;
  if (anomaly !== undefined) {
    switch (anomaly.kind) {
      case 'fork':
        return { ok: false, reason: 'log-forked' };
      case 'bad-hash':
      case 'bad-schema':
      case 'checkpoint-mismatch':
        return { ok: false, reason: 'log-corrupt' };
      case 'broken-link':
      case 'seq-gap':
      case 'checkpoint-truncated':
        return { ok: false, reason: 'log-truncated' };
      default: {
        const exhaustive: never = anomaly.kind;
        return exhaustive;
      }
    }
  }
  switch (verification.state) {
    case 'corrupt':
      return { ok: false, reason: 'log-corrupt' };
    case 'truncated':
      return { ok: false, reason: 'log-truncated' };
    case 'verified':
    case 'prefix-only':
      return { ok: true, anchor: verification.anchor };
    default: {
      const exhaustive: never = verification.state;
      return exhaustive;
    }
  }
}

interface StreamFile {
  name: string;
  file: string;
  mtimeMs: number;
}

function newestStreams(layout: StoreLayout, repoId: string, max: number): StreamFile[] {
  const dir = layout.streamsDir(repoId);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const active = new Map<string, { segment: number; file: string }>();
  for (const entry of entries) {
    if (!entry.endsWith('.jsonl')) continue;
    const segmented = /^(.*)~(\d+)\.jsonl$/.exec(entry);
    const plain = /^(.*)\.jsonl$/.exec(entry);
    const name = segmented !== null ? segmented[1]! : plain?.[1];
    if (name === undefined || name === '') continue;
    const segment = segmented !== null ? Number(segmented[2]) : -1;
    const current = active.get(name);
    if (current === undefined || segment > current.segment) {
      active.set(name, { segment, file: path.join(dir, entry) });
    }
  }
  const streams: StreamFile[] = [];
  for (const [name, info] of active) {
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(info.file).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    streams.push({ name, file: info.file, mtimeMs });
  }
  streams.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return streams.slice(0, max);
}

/**
 * Collect `check.result` candidates from the ≤ `maxStreams` newest streams,
 * verified first; only records with `seq <= trustedThroughSeq` are trusted.
 * Invalid records become candidates without `evidence` (record-invalid).
 */
export function readCandidates(
  layout: StoreLayout,
  repoId: string,
  options: { maxStreams?: number } = {},
): EvidenceCandidate[] {
  const max = options.maxStreams ?? MAX_CANDIDATE_STREAMS;
  const candidates: EvidenceCandidate[] = [];
  for (const stream of newestStreams(layout, repoId, max)) {
    const { verification } = verifyStreamDetailed(layout, repoId, stream.name);
    const integrity = integrityFromVerification(verification);
    let text: string;
    try {
      text = readFileSync(stream.file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (line === '') continue;
      const parsed = parseLogLine(Buffer.from(line, 'utf8'));
      if (!parsed.ok) continue;
      const record = parsed.record;
      if (record.seq > verification.trustedThroughSeq) continue;
      if (record.type !== 'check.result') continue;
      const validated = checkEvidenceSchema.safeParse(record.data);
      if (validated.success) {
        candidates.push({
          evidence: validated.data,
          stream: stream.name,
          seq: record.seq,
          integrity,
        });
      } else {
        const raw = record.data as { checkId?: unknown };
        candidates.push({
          ...(typeof raw.checkId === 'string' ? { checkId: raw.checkId } : {}),
          stream: stream.name,
          seq: record.seq,
          integrity: { ok: false, reason: 'record-invalid' },
        });
      }
    }
  }
  return candidates;
}

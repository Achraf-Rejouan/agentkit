import type {
  CheckEvidence,
  ExecutionContext,
  ExecParts,
  IntegrityFailure,
  PolicyFailure,
  QualityFailure,
  ReuseVerdict,
  Requirement,
} from '../../schema/execution.js';
import type { TreeSnapshot } from '../../schema/snapshots.js';

/**
 * Reuse verdict layers (spec §8.3): integrity → compatibility → acceptability
 * (quality then policy). Every layer result is always computed; the first
 * failure in fixed order is the one reported (`firstFailure`).
 */

export interface EvidenceIntegrityOk {
  ok: true;
  anchor: 'ledger-checkpoint' | 'chain-only';
}
export interface EvidenceIntegrityFail {
  ok: false;
  reason: IntegrityFailure;
}
export type EvidenceIntegrity = EvidenceIntegrityOk | EvidenceIntegrityFail;

export interface EvidenceCandidate {
  /** Absent when the stored record failed schema validation (record-invalid). */
  evidence?: CheckEvidence;
  /** Salvaged from a raw invalid record so it can still be attributed. */
  checkId?: string;
  stream: string;
  seq: number;
  integrity: EvidenceIntegrity;
}

export const COVERAGE_RANK: Record<'related' | 'module' | 'full', number> = {
  related: 0,
  module: 1,
  full: 2,
};

const SELECTION_RANK: Record<string, number> = {
  'native-related': 0,
  convention: 0,
  module: 1,
  full: 2,
};

/** Spec §8.3: volatile checks expire after 10 minutes by default (ADR-0004 D1). */
export const DEFAULT_VOLATILE_TTL_MS = 10 * 60 * 1000;

export interface FirstFailure {
  layer: 'integrity' | 'compatibility' | 'quality' | 'policy';
  reason: string;
}

/** First failure in the fixed evaluation order (spec §8.3). */
export function firstFailure(verdict: ReuseVerdict): FirstFailure | null {
  if (!verdict.integrity.ok) {
    return { layer: 'integrity', reason: verdict.integrity.reason };
  }
  if (!verdict.compatibility.ok) {
    return { layer: 'compatibility', reason: verdict.compatibility.reason };
  }
  if (!verdict.acceptability.ok) {
    return {
      layer: verdict.acceptability.category,
      reason: verdict.acceptability.reason,
    };
  }
  return null;
}

export function sameTreeIdentity(a: TreeSnapshot, b: TreeSnapshot): boolean {
  return (
    a.identity.kind === b.identity.kind &&
    a.identity.algo === b.identity.algo &&
    a.identity.oid === b.identity.oid
  );
}

function differingParts(a: ExecParts, b: ExecParts): (keyof ExecParts)[] {
  return (Object.keys(a) as (keyof ExecParts)[]).filter((key) => a[key] !== b[key]);
}

export interface ReuseParams {
  candidate?: EvidenceCandidate;
  requirement: Requirement;
  subject: TreeSnapshot;
  currentExec: ExecutionContext;
  /** The current check definition is a fixer: its evidence never satisfies (§8.2). */
  checkMutates?: boolean;
  now?: Date;
  volatileTtlMs?: number;
}

const MISSING_VERDICT: ReuseVerdict = {
  integrity: { ok: true, anchor: 'chain-only' },
  compatibility: { ok: true },
  acceptability: { ok: false, category: 'policy', reason: 'missing' },
};

/** Evaluate one candidate against one requirement (spec §8.3). */
export function evaluateReuse(params: ReuseParams): ReuseVerdict {
  const { requirement, subject, currentExec } = params;
  const now = params.now ?? new Date();
  const ttlMs = params.volatileTtlMs ?? DEFAULT_VOLATILE_TTL_MS;

  // A fixer's records are audit-only: effectively no candidate (§8.2).
  const candidate = params.checkMutates === true ? undefined : params.candidate;
  if (candidate === undefined) {
    return { ...MISSING_VERDICT };
  }
  const evidence = candidate.evidence;

  // 1. Integrity — trustworthy as a record (§6.8/§8.3).
  const integrity: ReuseVerdict['integrity'] =
    evidence === undefined ? { ok: false, reason: 'record-invalid' } : candidate.integrity;

  // 2. Compatibility — applies to this subject (tree + execKey equality).
  let compatibility: ReuseVerdict['compatibility'];
  if (evidence === undefined) {
    compatibility = { ok: true };
  } else if (!sameTreeIdentity(evidence.treeBefore, subject)) {
    compatibility = { ok: false, reason: 'stale-tree' };
  } else if (evidence.exec.execKey !== currentExec.execKey) {
    const parts = differingParts(evidence.exec.parts, currentExec.parts);
    compatibility = {
      ok: false,
      reason: 'exec-mismatch',
      ...(parts.length > 0 ? { parts } : {}),
    };
  } else {
    compatibility = { ok: true };
  }

  // 3a. Acceptability / quality — policy-independent defects of the evidence.
  let qualityReason: QualityFailure | undefined;
  if (evidence === undefined) {
    qualityReason = 'no-verdict';
  } else if (
    !evidence.stable ||
    evidence.treeBefore.meta.consistency.state !== 'stable' ||
    evidence.treeAfter.meta.consistency.state !== 'stable'
  ) {
    qualityReason = 'unstable-snapshot';
  } else if (subject.meta.flags.conflicted) {
    qualityReason = 'unmerged-paths';
  } else if (evidence.status === 'error' || evidence.status === 'skipped') {
    qualityReason = 'no-verdict';
  }

  if (qualityReason !== undefined) {
    return {
      integrity,
      compatibility,
      acceptability: { ok: false, category: 'quality', reason: qualityReason },
    };
  }

  // 3b. Acceptability / policy — current requirements (§8.3).
  const ev = evidence as CheckEvidence;
  let policyReason: PolicyFailure | undefined;
  if (ev.status === 'failed') {
    policyReason = 'failed';
  } else {
    const rank = SELECTION_RANK[ev.selection?.method ?? 'full'] ?? 0;
    if (rank < COVERAGE_RANK[requirement.minCoverage]) {
      policyReason = 'insufficient-coverage';
    } else if (
      subject.meta.coverage.partialPaths.length > 0 &&
      !requirement.allowPartialTree
    ) {
      policyReason = 'partial-tree';
    } else if (subject.meta.coverage.sparse) {
      policyReason = 'sparse-checkout';
    } else if (ev.volatile === true) {
      const age = now.getTime() - Date.parse(ev.startedAt);
      if (!Number.isFinite(age) || age > ttlMs) {
        policyReason = 'volatile-expired';
      }
    }
  }

  return {
    integrity,
    compatibility,
    acceptability:
      policyReason === undefined
        ? { ok: true }
        : { ok: false, category: 'policy', reason: policyReason },
  };
}

/** Newest non-flaky candidate for a check (stable sort; fresh evidence prepended). */
export function selectCandidate(
  candidates: readonly EvidenceCandidate[],
  checkId: string,
): EvidenceCandidate | undefined {
  const matching = candidates.filter(
    (item) =>
      (item.evidence?.checkId ?? item.checkId) === checkId &&
      item.evidence?.flaky !== true,
  );
  if (matching.length === 0) {
    return undefined;
  }
  return [...matching].sort((a, b) => {
    const left = a.evidence?.startedAt ?? '';
    const right = b.evidence?.startedAt ?? '';
    if (right < left) return -1;
    if (right > left) return 1;
    return 0;
  })[0];
}

/**
 * Can this candidate replace a fresh run (spec §8.3 "Reusable results are
 * passed or failed only, from verified, stable runs")?
 */
export function isReusable(
  candidate: EvidenceCandidate,
  subject: TreeSnapshot,
  context: { exec: ExecutionContext; mutates: boolean },
  now: Date,
  volatileTtlMs?: number,
): boolean {
  const evidence = candidate.evidence;
  if (evidence === undefined) return false;
  if (!candidate.integrity.ok) return false;
  if (context.mutates) return false;
  if (evidence.flaky === true) return false;
  if (evidence.status !== 'passed' && evidence.status !== 'failed') return false;
  if (!evidence.stable) return false;
  if (evidence.exec.execKey !== context.exec.execKey) return false;
  if (!sameTreeIdentity(evidence.treeBefore, subject)) return false;
  if (evidence.volatile === true) {
    const ttl = volatileTtlMs ?? DEFAULT_VOLATILE_TTL_MS;
    const age = now.getTime() - Date.parse(evidence.startedAt);
    if (!Number.isFinite(age) || age > ttl) return false;
  }
  return true;
}

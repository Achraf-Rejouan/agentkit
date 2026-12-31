import type { GateResult } from '../../schema/execution.js';
import type { TreeSnapshot } from '../../schema/snapshots.js';
import { evaluateReuse, firstFailure, selectCandidate, type EvidenceCandidate } from './reuse.js';
import type { VerifyGateOutcome } from './gate.js';
import type { GateContext } from './gate.js';
import type { ResolvedConfig } from './config.js';

/**
 * Report content of U3 (spec §17 M2 acceptance, §14 `verify` / `evidence
 * show`): which checks ran, were skipped, errored or are stale, and why a
 * result is or is not reusable — without agent hooks.
 */

export interface VerifyReportItem {
  checkId: string;
  /** `ran` = spawned this call; `reused` = stored evidence; `not-run` = nothing eligible (tier/trust). */
  source: 'ran' | 'reused' | 'not-run';
  /** Evidence status when a result exists. */
  status?: 'passed' | 'failed' | 'error' | 'skipped';
  /** First failure when the gate item is not acceptable. */
  reason?: string;
}

export interface VerifyReport {
  verdict: GateResult['verdict'];
  items: VerifyReportItem[];
  /** `untrusted` when the check-set trust decision blocked all runs (§10.2). */
  trust?: string;
  /** §7.4 pre-commit: working tree differs from the index subject (E4/M1-10). */
  stagedMatchesWorktree?: { differs: string[] };
}

/**
 * Build the `verify` report from the gate outcome: per requirement the
 * source (ran/reused), the evidence status and, when not acceptable, the
 * first failure in layer order.
 */
export function buildVerifyReport(options: {
  outcome: VerifyGateOutcome;
  gate: GateResult;
  candidates: readonly EvidenceCandidate[];
  trust?: string;
}): VerifyReport {
  const items: VerifyReportItem[] = [];
  for (const requirement of Object.keys(options.gate.items).sort()) {
    const item = options.gate.items[requirement]!;
    const source = options.outcome.reused.includes(requirement)
      ? ('reused' as const)
      : options.outcome.fresh.some((evidence) => evidence.checkId === requirement)
        ? ('ran' as const)
        : ('not-run' as const);
    const candidate = selectCandidate(options.candidates, requirement);
    const entry: VerifyReportItem = { checkId: requirement, source };
    if (candidate?.evidence !== undefined) {
      entry.status = candidate.evidence.status;
    }
    if (!item.acceptability.ok) {
      entry.reason = `${item.acceptability.category}:${item.acceptability.reason}`;
    }
    items.push(entry);
  }
  const staged = options.gate.subject.meta.stagedMatchesWorktree;
  return {
    verdict: options.gate.verdict,
    items,
    ...(options.trust !== undefined ? { trust: options.trust } : {}),
    ...(staged !== undefined && staged !== true ? { stagedMatchesWorktree: staged } : {}),
  };
}

/** Render the verify report as CLI lines (§14 `verify` prints gate result). */
export function formatVerifyReport(report: VerifyReport): string[] {
  const lines: string[] = [];
  if (report.trust !== undefined) {
    lines.push(`trust: ${report.trust}`);
  }
  lines.push(`gate: verdict=${report.verdict}`);
  if (report.stagedMatchesWorktree !== undefined) {
    lines.push(
      `staged-worktree: differs (checks ran on the working tree) paths=${report.stagedMatchesWorktree.differs.join(',')}`,
    );
  }
  for (const item of report.items) {
    const parts = [`check ${item.checkId}:`, `source=${item.source}`];
    if (item.status !== undefined) {
      parts.push(`status=${item.status}`);
    }
    if (item.reason !== undefined) {
      parts.push(`reason=${item.reason}`);
    }
    lines.push(parts.join(' '));
  }
  return lines;
}

export interface EvidenceReportItem {
  checkId: string;
  stream: string;
  seq: number;
  evidenceId: string;
  status: 'passed' | 'failed' | 'error' | 'skipped';
  stable: boolean;
  /** Whether this exact evidence satisfies the current requirement. */
  reusable: boolean;
  /** Why not, as `layer:reason` (first failure), when not reusable. */
  reason?: string;
  /** `stale` when evidence exists but fails reuse (U3 report). */
  disposition: 'fresh' | 'stale';
}

/**
 * `evidence show|list` content: every stored candidate for the current
 * subject, whether it is reusable against the current requirements, and
 * the first-failure reason when it is not (spec §14, §17 U3).
 */
export function buildEvidenceReport(options: {
  candidates: readonly EvidenceCandidate[];
  subject: TreeSnapshot;
  /** Current index-tree subject (pre-commit evidence) when it can be taken. */
  indexSubject?: TreeSnapshot;
  config: ResolvedConfig;
  contexts: Record<string, GateContext | undefined>;
  now?: Date;
  volatileTtlMs?: number;
}): EvidenceReportItem[] {
  const items: EvidenceReportItem[] = [];
  const cleanIndex =
    options.indexSubject !== undefined &&
    options.indexSubject.meta.stagedMatchesWorktree === true &&
    options.indexSubject.meta.selection.untrackedCount === 0 &&
    !options.subject.meta.flags.conflicted;
  for (const candidate of options.candidates) {
    const evidence = candidate.evidence;
    if (evidence === undefined) continue;
    const checkId = evidence.checkId;
    const requirement = options.config.requirements.find((r) => r.checkId === checkId);
    const context = options.contexts[checkId];
    if (requirement === undefined || context === undefined) continue;
    // Commit-tier evidence is recorded against the index-tree subject. It is
    // reusable for the current worktree only while the worktree still matches
    // the index exactly; otherwise fall back to worktree-raw and report stale.
    const subject =
      evidence.treeBefore.identity.kind === 'index-tree' &&
      cleanIndex &&
      options.indexSubject !== undefined
        ? options.indexSubject
        : options.subject;
    const verdict = evaluateReuse({
      candidate,
      requirement,
      subject,
      currentExec: context.exec,
      checkMutates: context.mutates,
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.volatileTtlMs !== undefined
        ? { volatileTtlMs: options.volatileTtlMs }
        : {}),
    });
    const failure = firstFailure(verdict);
    items.push({
      checkId,
      stream: candidate.stream,
      seq: candidate.seq,
      evidenceId: evidence.id,
      status: evidence.status,
      stable: evidence.stable,
      reusable: failure === null,
      ...(failure !== null ? { reason: `${failure.layer}:${failure.reason}` } : {}),
      disposition: failure === null ? 'fresh' : 'stale',
    });
  }
  items.sort((a, b) => (a.checkId === b.checkId ? b.seq - a.seq : a.checkId.localeCompare(b.checkId)));
  return items;
}

/** Render the evidence report as CLI lines (§14 `evidence show|list`). */
export function formatEvidenceReport(items: readonly EvidenceReportItem[]): string[] {
  if (items.length === 0) {
    return ['evidence: none'];
  }
  return items.map((item) => {
    const parts = [
      `${item.checkId}:`,
      `evidence=${item.evidenceId}`,
      `stream=${item.stream}`,
      `seq=${item.seq}`,
      `status=${item.status}`,
      `disposition=${item.disposition}`,
    ];
    if (!item.stable) {
      parts.push('stable=false');
    }
    if (item.reason !== undefined) {
      parts.push(`reason=${item.reason}`);
    } else {
      parts.push('reusable');
    }
    return parts.join(' ');
  });
}

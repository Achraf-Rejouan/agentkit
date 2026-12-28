import type { Decision, Finding } from '../schema/events.js';
import type { Verdict } from '../schema/primitives.js';

/**
 * Contribution merge (spec §12.4, §4.3): precedence deny > ask > warn > allow.
 * Pure; findings/degradations/flags concatenate deterministically.
 */

export const VERDICT_RANK: Record<Verdict, number> = {
  allow: 0,
  warn: 1,
  ask: 2,
  deny: 3,
};

export interface MergeContribution {
  verdict?: Verdict;
  findings?: readonly Finding[];
  flags?: readonly Decision['flags'][number][];
  degradations?: readonly Decision['degradations'][number][];
}

export interface MergeResult {
  verdict: Verdict;
  findings: Finding[];
  flags: Decision['flags'];
  degradations: Decision['degradations'];
}

export function strongestVerdict(verdicts: readonly Verdict[]): Verdict {
  let current: Verdict = 'allow';
  for (const verdict of verdicts) {
    if (VERDICT_RANK[verdict] > VERDICT_RANK[current]) current = verdict;
  }
  return current;
}

export function mergeContributions(
  contributions: readonly MergeContribution[],
  base: { verdict?: Verdict; flags?: readonly Decision['flags'][number][] } = {},
): MergeResult {
  const verdicts: Verdict[] = [base.verdict ?? 'allow'];
  const findings: Finding[] = [];
  const flags = new Set<Decision['flags'][number]>(base.flags ?? []);
  const degradations: Decision['degradations'] = [];
  for (const contribution of contributions) {
    if (contribution.verdict !== undefined) verdicts.push(contribution.verdict);
    if (contribution.findings !== undefined) findings.push(...contribution.findings);
    for (const flag of contribution.flags ?? []) flags.add(flag);
    for (const degradation of contribution.degradations ?? []) {
      degradations.push(degradation);
    }
  }
  return {
    verdict: strongestVerdict(verdicts),
    findings,
    flags: [...flags].sort(),
    degradations,
  };
}

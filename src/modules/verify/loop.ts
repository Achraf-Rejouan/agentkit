import type { GateResult } from '../../schema/execution.js';

/**
 * Loop control (spec §9.4): derived from verified stream records — no
 * mutable counters. Block at most `maxBlocks` times per (session, subject
 * tree, unsatisfied requirement set); afterwards allow with an
 * UNVERIFIED/UNRESOLVED label.
 */

export const MAX_BLOCKS_DEFAULT = 2;

export interface LoopOptions {
  subjectOid: string;
  unsatisfiedSet: string[];
  maxBlocks?: number;
  /** `event.continuation` from the session's newest event (spec §9.4). */
  continuation?: boolean;
}

export interface LoopState {
  blocks: number;
  maxBlocks: number;
  block: boolean;
  label?: 'UNVERIFIED' | 'UNRESOLVED';
}

/** The sorted set of requirement checkIds a gate left unsatisfied (§9.4). */
export function unsatisfiedSetOf(gate: GateResult): string[] {
  if (gate.verdict !== 'unsatisfied') {
    return [];
  }
  return Object.entries(gate.items)
    .filter(([, item]) => !item.acceptability.ok)
    .map(([checkId]) => checkId)
    .sort();
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Count prior blocking gates in this stream for the same (subject tree,
 * unsatisfied requirement set) and decide whether blocking continues.
 */
export function deriveLoopState(
  gates: readonly GateResult[],
  options: LoopOptions,
): LoopState {
  const maxBlocks = options.maxBlocks ?? MAX_BLOCKS_DEFAULT;
  const wanted = [...options.unsatisfiedSet].sort();
  const blocks = gates.filter(
    (gate) =>
      gate.verdict === 'unsatisfied' &&
      gate.subject.identity.oid === options.subjectOid &&
      sameSet(unsatisfiedSetOf(gate), wanted),
  ).length;

  if (options.continuation === false) {
    return { blocks, maxBlocks, block: false, label: 'UNRESOLVED' };
  }
  const block = blocks < maxBlocks;
  return block
    ? { blocks, maxBlocks, block: true }
    : { blocks, maxBlocks, block: false, label: 'UNVERIFIED' };
}

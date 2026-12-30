import type { BlockStatus, EnforcementTruth } from '../schema/truth.js';

/**
 * Configured-vs-verified block truth (spec §10.3, §12.6, §15.2 "Failure,
 * fallback and planning"). `verified` requires a live canary; until then
 * reports `configured-only`/`unknown`. A version change makes it `stale`.
 */

export type { BlockStatus, EnforcementTruth };

export interface TruthInput {
  /** Whether the agent/hook config was found installed/configured. */
  configured: boolean;
  /** Configured block signal exit code (null when unknown/absent). */
  blockExitCode?: number | null;
  verifiedAgentVersion?: string;
  verifiedAt?: string;
  /** Version of the agent currently installed (from probe). */
  currentAgentVersion?: string;
}

export function computeBlockStatus(input: TruthInput): BlockStatus {
  const exitCode = input.blockExitCode ?? null;
  if (!input.configured) {
    return { exitCode: null, truth: 'unknown' };
  }
  if (input.verifiedAgentVersion === undefined) {
    return { exitCode, truth: 'configured-only' };
  }
  const base: BlockStatus = {
    exitCode,
    truth: 'configured-only',
    verifiedAgentVersion: input.verifiedAgentVersion,
    ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
  };
  if (input.currentAgentVersion === undefined) {
    return { ...base, truth: 'configured-only' };
  }
  if (input.currentAgentVersion !== input.verifiedAgentVersion) {
    return { ...base, truth: 'stale' };
  }
  return { ...base, truth: 'verified' };
}

export interface TruthRow {
  agent: string;
  eventClass: string;
  status: BlockStatus;
}

export function formatTruthTable(rows: readonly TruthRow[], line: (text: string) => void): void {
  for (const row of rows) {
    const parts = [
      `agent=${row.agent}`,
      `class=${row.eventClass}`,
      `truth=${row.status.truth}`,
      `exitCode=${row.status.exitCode === null ? 'none' : String(row.status.exitCode)}`,
    ];
    if (row.status.verifiedAgentVersion !== undefined) {
      parts.push(`verifiedAgentVersion=${row.status.verifiedAgentVersion}`);
    }
    if (row.status.verifiedAt !== undefined) parts.push(`verifiedAt=${row.status.verifiedAt}`);
    if (row.status.commandRan !== undefined) {
      parts.push(`commandRan=${row.status.commandRan ? 'yes' : 'no'}`);
    }
    if (row.status.reason !== undefined) parts.push(`reason=${row.status.reason}`);
    line(parts.join(' '));
  }
}

import { describe, expect, it } from 'vitest';
import { computeBlockStatus, formatTruthTable } from '../../src/pipeline/truth.js';

/**
 * M3-FFP-6 (spec §12.6, §10.3): configured-vs-verified truth; agent version
 * change flips verified to stale.
 */
describe('configured vs verified blocking truth', () => {
  it('unknown until configured; configured-only until live canary', () => {
    expect(computeBlockStatus({ configured: false })).toEqual({
      exitCode: null,
      truth: 'unknown',
    });
    expect(computeBlockStatus({ configured: true, blockExitCode: 2 })).toEqual({
      exitCode: 2,
      truth: 'configured-only',
    });
  });

  it('verified with matching version; agent version change flips verified to stale', () => {
    const verified = computeBlockStatus({
      configured: true,
      blockExitCode: 2,
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-28T16:00:00.000Z',
      currentAgentVersion: '2.6.6',
    });
    expect(verified).toEqual({
      exitCode: 2,
      truth: 'verified',
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-28T16:00:00.000Z',
    });
    const stale = computeBlockStatus({
      configured: true,
      blockExitCode: 2,
      verifiedAgentVersion: '2.6.6',
      verifiedAt: '2026-12-28T16:00:00.000Z',
      currentAgentVersion: '2.7.0',
    });
    expect(stale.truth).toBe('stale');
    expect(stale.exitCode).toBe(2);
  });

  it('formats truth table rows per agent and event class', () => {
    const lines: string[] = [];
    formatTruthTable(
      [
        {
          agent: 'opencode',
          eventClass: 'turn.end',
          status: computeBlockStatus({ configured: true, blockExitCode: 2 }),
        },
        {
          agent: 'git',
          eventClass: 'commit.pre',
          status: computeBlockStatus({ configured: false }),
        },
      ],
      (line) => lines.push(line),
    );
    expect(lines).toEqual([
      'agent=opencode class=turn.end truth=configured-only exitCode=2',
      'agent=git class=commit.pre truth=unknown exitCode=none',
    ]);
  });
});

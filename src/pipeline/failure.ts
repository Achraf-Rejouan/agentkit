import type { Decision } from '../schema/events.js';
import type { Risk } from '../schema/primitives.js';

/**
 * Deterministic failure policy table (spec §12.3, §15.2 "Failure, fallback and
 * planning"). Pure over module × failure kind × risk × profile.
 */

export type FailureModule = 'guard' | 'verify' | 'report' | 'store' | 'planner';
export type FailureKind = 'crash' | 'timeout' | 'invalid';
export type Profile = 'default' | 'strict';

export interface FailureInput {
  module: FailureModule;
  kind: FailureKind;
}

export interface FailureResult {
  decision?: Decision;
  flags: Decision['flags'];
}

export function failureOutcome(
  f: FailureInput,
  risk: Risk,
  profile: Profile,
): FailureResult {
  switch (f.module) {
    case 'guard': {
      // Guard crash/timeout/invalid output is never salvaged: high → deny
      // (guard-unavailable); normal → allow degraded (strict: deny);
      // low → allow, logged/flagged.
      const deny = risk === 'high' || (risk === 'normal' && profile === 'strict');
      const decision: Decision = {
        verdict: deny ? 'deny' : 'allow',
        findings: [
          {
            id: 'guard-unavailable',
            class: 'prevent',
            severity: risk === 'high' ? 'high' : 'medium',
            message: `guard-unavailable (${f.kind})`,
            rule: 'guard-unavailable',
          },
        ],
        risk,
        guard: 'degraded',
        degradedCause: f.kind,
        degradations: [],
        flags: ['guard-degraded'],
      };
      return { decision, flags: ['guard-degraded'] };
    }
    case 'verify':
      // Verify module crash contributes `unverified`; subprocess check
      // crash/timeout is handled inside verify as an `error` status.
      return { flags: ['unverified'] };
    case 'report':
      // Fixed plain-text fallback; verdict unchanged.
      return { flags: ['report-degraded'] };
    case 'store':
      // Log/lock failure: verdict unchanged, audit unavailable. Evidence
      // write failure is separately handled by the pipeline as `unverified`.
      return { flags: ['audit-unavailable'] };
    case 'planner':
      // Caller uses a plan with effective `none` plus a gap.
      return { flags: [] };
  }
}

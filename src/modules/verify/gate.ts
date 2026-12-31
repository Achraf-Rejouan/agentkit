import { hash, type Hash } from '../../schema/hash.js';
import type { JsonValue } from '../../schema/primitives.js';
import {
  gateResultSchema,
  type CheckEvidence,
  type ExecutionContext,
  type GateResult,
  type Requirement,
} from '../../schema/execution.js';
import type { TreeSnapshot } from '../../schema/snapshots.js';
import type { TreeSnapshot as StoreTreeSnapshot } from '../../store/snapshot.js';
import { appendRecord } from '../../store/log.js';
import type { StoreLayout } from '../../store/paths.js';
import type { LockContext } from '../../store/lock.js';
import type { ResolvedCheck, ResolvedConfig } from './config.js';
import { buildExecContext, type ToolProbe } from './exec-context.js';
import { readCandidates } from './evidence.js';
import {
  evaluateReuse,
  isReusable,
  selectCandidate,
  type EvidenceCandidate,
} from './reuse.js';
import { runChecks, type SpawnFn } from './runner.js';

/**
 * Gate computation (spec §8.3, §15.2 "Validity and gate"; ADR-0004 D8).
 *
 * `computeGate` is pure: policy changes recompute the gate from stored
 * evidence without re-running any check (§8.3).
 */

/** Built-in ruleset version participating in the policy digest (§8.3). */
export const BUILTIN_RULESET_VERSION = 1;

export interface GateContext {
  exec: ExecutionContext;
  mutates: boolean;
}

function normalizedRequirements(requirements: readonly Requirement[]): JsonValue {
  return requirements.map((requirement) => ({
    checkId: requirement.checkId,
    minCoverage: requirement.minCoverage,
    allowPartialTree: requirement.allowPartialTree,
  }));
}

/** Digest over requirements alone (GateResult.requirementsDigest, §8.3). */
export function requirementsDigestOf(requirements: readonly Requirement[]): Hash {
  return hash(normalizedRequirements(requirements));
}

/** Digest over requirements + profile + built-in ruleset version (§8.3). */
export function policyDigestOf(
  profile: 'default' | 'strict',
  requirements: readonly Requirement[],
): Hash {
  return hash({
    profile,
    ruleset: BUILTIN_RULESET_VERSION,
    requirements: normalizedRequirements(requirements),
  });
}

export interface ComputeGateOptions {
  subject: TreeSnapshot;
  requirements: readonly Requirement[];
  profile: 'default' | 'strict';
  candidates: readonly EvidenceCandidate[];
  contexts: Record<string, GateContext | undefined>;
  now?: Date;
  volatileTtlMs?: number;
}

function deriveVerdict(items: GateResult['items']): GateResult['verdict'] {
  const values = Object.values(items);
  if (
    values.some(
      (item) =>
        !item.acceptability.ok &&
        item.acceptability.category === 'policy' &&
        item.acceptability.reason === 'failed',
    )
  ) {
    return 'unsatisfied';
  }
  if (values.some((item) => !item.acceptability.ok)) {
    return 'unverified';
  }
  return 'satisfied';
}

/** Compute the GateResult for a subject from stored evidence (pure, §8.3). */
export function computeGate(options: ComputeGateOptions): GateResult {
  const items: GateResult['items'] = {};
  for (const requirement of options.requirements) {
    const context = options.contexts[requirement.checkId];
    const candidate = selectCandidate(options.candidates, requirement.checkId);
    const verdict =
      context === undefined
        ? {
            integrity: { ok: true, anchor: 'chain-only' } as const,
            compatibility: { ok: true } as const,
            acceptability: {
              ok: false,
              category: 'policy',
              reason: 'missing',
            } as const,
          }
        : evaluateReuse({
            candidate,
            requirement,
            subject: options.subject,
            currentExec: context.exec,
            checkMutates: context.mutates,
            ...(options.now !== undefined ? { now: options.now } : {}),
            ...(options.volatileTtlMs !== undefined
              ? { volatileTtlMs: options.volatileTtlMs }
              : {}),
          });
    items[requirement.checkId] = {
      ...verdict,
      ...(candidate?.evidence !== undefined ? { evidenceId: candidate.evidence.id } : {}),
    };
  }
  return {
    subject: options.subject,
    policyDigest: policyDigestOf(options.profile, options.requirements),
    requirementsDigest: requirementsDigestOf(options.requirements),
    items,
    verdict: deriveVerdict(items),
  };
}

/** Append a schema-validated `gate.result` record (§8.3, ADR-0004 D8). */
export async function appendGateRecord(
  layout: StoreLayout,
  repoId: string,
  session: string,
  lockCtx: LockContext,
  gate: GateResult,
): Promise<void> {
  const stored = JSON.parse(JSON.stringify(gateResultSchema.parse(gate))) as GateResult;
  await appendRecord(layout, repoId, session, lockCtx, {
    type: 'gate.result',
    data: stored as unknown as JsonValue,
  });
}

export interface VerifyGateOptions {
  layout: StoreLayout;
  repoId: string;
  session: string;
  lockCtx: LockContext;
  config: ResolvedConfig;
  subject: TreeSnapshot;
  repoRoot: string;
  salt: Buffer;
  tier?: 'edit' | 'stop' | 'commit';
  env?: Record<string, string | undefined>;
  probe?: ToolProbe;
  spawn?: SpawnFn;
  now?: Date;
  maxStreams?: number;
  volatileTtlMs?: number;
  flakyRecheck?: boolean;
  /** Snapshot function shared with the runner (pre-commit uses index-tree). */
  snapshot?: (repoRoot: string) => StoreTreeSnapshot;
}

export interface VerifyGateOutcome {
  gate: GateResult;
  /** CheckIds that were submitted to the runner this call. */
  ran: string[];
  /** CheckIds whose stored evidence was reused (no spawn). */
  reused: string[];
  /** Evidence actually appended by this call (tier-skipped checks are absent). */
  fresh: CheckEvidence[];
}

/**
 * Orchestrate: reuse stored evidence where possible, run only what is not
 * reusable, then compute and record the gate (spec §8.3, §9.4).
 */
export async function verifyGate(
  options: VerifyGateOptions,
): Promise<VerifyGateOutcome> {
  const checksById = new Map<string, ResolvedCheck>(
    options.config.checks.map((check) => [check.id, check]),
  );
  const contexts: Record<string, GateContext> = {};
  for (const check of options.config.checks) {
    const { context } = buildExecContext({
      check,
      salt: options.salt,
      repoDir: options.repoRoot,
      env: options.env,
      probe: options.probe,
    });
    contexts[check.id] = { exec: context, mutates: check.mutates };
  }

  const now = options.now ?? new Date();
  let candidates: EvidenceCandidate[] = readCandidates(options.layout, options.repoId, {
    ...(options.maxStreams !== undefined ? { maxStreams: options.maxStreams } : {}),
  });

  const toRun: ResolvedCheck[] = [];
  const reused: string[] = [];
  for (const requirement of options.config.requirements) {
    const check = checksById.get(requirement.checkId);
    const context = contexts[requirement.checkId];
    if (check === undefined || context === undefined) continue;
    const selected = selectCandidate(candidates, requirement.checkId);
    if (
      selected !== undefined &&
      isReusable(selected, options.subject, context, now, options.volatileTtlMs)
    ) {
      reused.push(requirement.checkId);
    } else {
      toRun.push(check);
    }
  }

  let fresh: CheckEvidence[] = [];
  if (toRun.length > 0) {
    fresh = await runChecks({
      checks: toRun,
      salt: options.salt,
      repoRoot: options.repoRoot,
      layout: options.layout,
      repoId: options.repoId,
      lockCtx: options.lockCtx,
      session: options.session,
      tier: options.tier ?? 'stop',
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.probe !== undefined ? { probe: options.probe } : {}),
      ...(options.spawn !== undefined ? { spawn: options.spawn } : {}),
      ...(options.flakyRecheck !== undefined
        ? { flakyRecheck: options.flakyRecheck }
        : {}),
      ...(options.snapshot !== undefined ? { snapshot: options.snapshot } : {}),
    });
    // Fresh evidence was just appended through the verified writer; it is
    // prepended so a stable sort prefers it on equal timestamps (ADR-0004 D8).
    candidates = [
      ...fresh.map((evidence) => ({
        evidence,
        stream: options.session,
        seq: 0,
        integrity: { ok: true, anchor: 'chain-only' } as const,
      })),
      ...candidates,
    ];
  }

  const gate = computeGate({
    subject: options.subject,
    requirements: options.config.requirements,
    profile: options.config.profile,
    candidates,
    contexts,
    now,
    ...(options.volatileTtlMs !== undefined
      ? { volatileTtlMs: options.volatileTtlMs }
      : {}),
  });
  await appendGateRecord(
    options.layout,
    options.repoId,
    options.session,
    options.lockCtx,
    gate,
  );

  return { gate, ran: toRun.map((check) => check.id), reused, fresh };
}

import { existsSync, readFileSync } from 'node:fs';
import { gateResultSchema, type GateResult } from '../schema/execution.js';
import type { NormalizedEvent } from '../schema/events.js';
import type { Hash } from '../schema/hash.js';
import type { TrustDecision } from '../schema/trust.js';
import { readBlob } from '../store/blob.js';
import { listStreamSegments, resolveActiveStream } from '../store/log.js';
import { parseLogLine } from '../store/record.js';
import { verifyStreamDetailed } from '../store/verify.js';
import type { StoreLayout } from '../store/paths.js';
import type { LockContext } from '../store/lock.js';
import { takeSnapshot } from '../store/snapshot.js';
import { createSalt } from '../store/paths.js';
import { readCandidates } from '../modules/verify/evidence.js';
import { verifyGate } from '../modules/verify/gate.js';
import { buildVerifyReport, formatVerifyReport } from '../modules/verify/report.js';
import { deriveLoopState, unsatisfiedSetOf } from '../modules/verify/loop.js';
import type { ResolvedConfig } from '../modules/verify/config.js';
import type { SpawnFn } from '../modules/verify/runner.js';
import type { ReportFragment } from './report.js';
import type { Contribution, HookModule } from './pipeline.js';

/**
 * Verify module adapter for the hook pipeline (spec §4.4, §9.3–§9.5, §10.2,
 * §11.3, §12.3, §17 M3 U1–U3): runs the existing verification engine at the
 * event's tier, converts its gate into pipeline contributions (edit feedback,
 * completion gate with loop control, commit gate hard backstop).
 */

export interface VerifyModuleOptions {
  config: ResolvedConfig;
  layout: StoreLayout;
  repoId: string;
  repoRoot: string;
  lockCtx: LockContext;
  trust: TrustDecision;
  maxBlocks: number;
  now?: () => Date;
  spawn?: SpawnFn;
  env?: Record<string, string | undefined>;
}

/** Read trusted `gate.result` records from a session stream (for loop state). */
export function readGateResults(
  layout: StoreLayout,
  repoId: string,
  session: string,
): GateResult[] {
  try {
    const segments = listStreamSegments(layout, repoId, session);
    if (segments.length === 0) {
      const base = layout.streamPath(repoId, session);
      if (!existsSync(base)) return [];
    }
    const active = resolveActiveStream(layout, repoId, session);
    if (!existsSync(active.file)) return [];
    const { verification } = verifyStreamDetailed(layout, repoId, session);
    const text = readFileSync(active.file, 'utf8');
    const gates: GateResult[] = [];
    for (const line of text.split('\n')) {
      if (line === '') continue;
      const parsed = parseLogLine(Buffer.from(line, 'utf8'));
      if (!parsed.ok) continue;
      const record = parsed.record;
      if (record.seq > verification.trustedThroughSeq) continue;
      if (record.type !== 'gate.result') continue;
      const validated = gateResultSchema.safeParse(record.data);
      if (validated.success) gates.push(validated.data);
    }
    return gates;
  } catch {
    return [];
  }
}

function excerptsFromFresh(
  layout: StoreLayout,
  repoId: string,
  outcome: Awaited<ReturnType<typeof verifyGate>>,
): string[] {
  const excerpts: string[] = [];
  for (const evidence of outcome.fresh) {
    if (evidence.output === undefined) continue;
    if (evidence.status !== 'failed' && evidence.status !== 'error') continue;
    try {
      const text = readBlob(layout, repoId, evidence.output.sha256 as Hash);
      if (typeof text === 'string' && text.length > 0) excerpts.push(text);
    } catch {
      // Missing/blobby excerpts never break the contribution.
    }
    if (excerpts.length >= 3) break;
  }
  return excerpts;
}

function trustLabel(trust: TrustDecision): string | undefined {
  if (trust.state === 'trusted') return undefined;
  return `untrusted (${trust.reason}) — running no repo-defined checks (spec §10.2)`;
}

export function createVerifyModule(options: VerifyModuleOptions): HookModule {
  const now = options.now ?? (() => new Date());

  async function run(
    event: NormalizedEvent,
  ): Promise<Contribution & { verifyReport?: ReturnType<typeof buildVerifyReport> }> {
    let tier: 'edit' | 'stop' | 'commit';
    if (event.kind === 'turn.end') {
      tier = 'stop';
    } else if (event.kind === 'commit.pre') {
      tier = 'commit';
    } else if (
      event.kind === 'tool.post' ||
      event.kind === 'file.edited'
    ) {
      const toolClass = event.tool?.class;
      if (toolClass !== 'edit' && toolClass !== 'write' && event.kind !== 'file.edited') {
        return {};
      }
      tier = 'edit';
    } else {
      return {};
    }

    const priorGates =
      tier === 'stop' ? readGateResults(options.layout, options.repoId, event.session) : [];
    const trusted = options.trust.state === 'trusted';
    const config = trusted ? options.config : { ...options.config, checks: [] };
    const snapshot = (root: string) =>
      takeSnapshot(root, { kind: event.kind === 'commit.pre' ? 'index-tree' : 'worktree-raw' });
    const subject = snapshot(options.repoRoot);
    const salt = createSalt(options.layout, options.repoId);
    const outcome = await verifyGate({
      layout: options.layout,
      repoId: options.repoId,
      session: event.session,
      lockCtx: options.lockCtx,
      config,
      subject,
      repoRoot: options.repoRoot,
      salt,
      tier,
      now: now(),
      ...(options.spawn !== undefined ? { spawn: options.spawn } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      snapshot,
    });
    const label = trustLabel(options.trust);
    const report = buildVerifyReport({
      outcome,
      gate: outcome.gate,
      candidates: readCandidatesSafe(options.layout, options.repoId),
      ...(label !== undefined ? { trust: label } : {}),
    });
    const fragments: ReportFragment[] = [
      { label: 'verify report', lines: formatVerifyReport(report) },
    ];
    const excerpts = excerptsFromFresh(options.layout, options.repoId, outcome);
    const gate = outcome.gate;

    if (tier === 'edit') {
      if (gate.verdict === 'satisfied') {
        return { verdict: 'allow' };
      }
      const unverified = gate.verdict === 'unverified';
      return {
        verdict: 'warn',
        findings: [
          {
            id: 'edit-checks-failed',
            class: 'verify',
            severity: 'medium',
            message: `edit checks ${gate.verdict}`,
            rule: 'edit-checks',
          },
        ],
        report: fragments,
        excerpts,
        ...(unverified ? { label: 'UNVERIFIED' as const } : {}),
        ...(unverified ? { flags: ['unverified' as const] } : {}),
      };
    }

    if (tier === 'stop') {
      if (gate.verdict === 'satisfied') {
        return { verdict: 'allow', report: fragments };
      }
      if (gate.verdict === 'unverified') {
        return {
          verdict: 'allow',
          label: 'UNVERIFIED',
          flags: ['unverified'],
          findings: [
            {
              id: 'completion-unverified',
              class: 'verify',
              severity: 'medium',
              message: 'completion gate unverified',
              rule: 'completion-unverified',
            },
          ],
          report: fragments,
          excerpts,
        };
      }
      const loop = deriveLoopState(priorGates, {
        subjectOid: gate.subject.identity.oid,
        unsatisfiedSet: unsatisfiedSetOf(gate),
        maxBlocks: options.maxBlocks,
        ...(event.continuation !== undefined ? { continuation: event.continuation } : {}),
      });
      if (loop.block) {
        return {
          verdict: 'deny',
          findings: [
            {
              id: 'completion-gate',
              class: 'verify',
              severity: 'high',
              message: 'completion checks not satisfied',
              rule: 'completion-gate',
            },
          ],
          report: fragments,
          excerpts,
        };
      }
      const resolvedLabel = loop.label ?? 'UNVERIFIED';
      return {
        verdict: 'allow',
        label: resolvedLabel,
        ...(resolvedLabel === 'UNVERIFIED' ? { flags: ['unverified' as const] } : {}),
        findings: [
          {
            id: 'loop-cap',
            class: 'verify',
            severity: 'medium',
            message: `completion gate not satisfied; allowing with ${resolvedLabel}`,
            rule: 'loop-cap',
          },
        ],
        report: fragments,
        excerpts,
      };
    }

    // Commit gate: hard backstop, deny unless satisfied.
    if (gate.verdict === 'satisfied') {
      return { verdict: 'allow', report: fragments };
    }
    const unverified = gate.verdict === 'unverified';
    return {
      verdict: 'deny',
      findings: [
        {
          id: 'commit-gate',
          class: 'verify',
          severity: 'high',
          message: `commit gate ${gate.verdict}`,
          rule: 'commit-gate',
        },
      ],
      report: fragments,
      excerpts,
      ...(unverified ? { label: 'UNVERIFIED' as const, flags: ['unverified' as const] } : {}),
    };
  }

  return { id: 'verify', run };
}

function readCandidatesSafe(layout: StoreLayout, repoId: string) {
  try {
    return readCandidates(layout, repoId);
  } catch {
    return [];
  }
}

import type { Finding, NeedsApproval, NormalizedEvent } from '../../schema/events.js';
import type { Verdict } from '../../schema/primitives.js';
import type { StoreLayout } from '../../store/paths.js';
import { evaluateGuardEvent, type GuardContext, type GuardProfile } from './rules.js';
import { detectShortcuts } from './shortcuts.js';
import { evaluateAgentConfigTamper } from './tamper.js';

/**
 * Production Guard module for the hook pipeline (spec §10.1, M4 D2–D4).
 * Rules evaluate tool events; tamper detection runs at session.start and
 * turn.end; shortcut detection runs at turn.end and commit.pre. Raw command
 * text stays in memory via `guardContext` and is never logged.
 */

export interface GuardModuleOptions {
  repoDir: string;
  repoId: string;
  layout?: StoreLayout;
  homeDir?: string;
  configHome?: string;
  env?: NodeJS.ProcessEnv;
  protectedPaths?: readonly string[];
  profile?: GuardProfile;
}

const VERDICT_RANK: Record<Verdict, number> = { allow: 0, warn: 1, ask: 2, deny: 3 };

function strongest(current: Verdict, next: Verdict): Verdict {
  return VERDICT_RANK[next] > VERDICT_RANK[current] ? next : current;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readGuardContext(options: GuardModuleOptions, value: unknown): GuardContext {
  const obj = isObject(value) ? value : {};
  const command = typeof obj.command === 'string' ? obj.command : undefined;
  const rawPaths = Array.isArray(obj.rawPaths)
    ? obj.rawPaths.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    ...(command !== undefined ? { command } : {}),
    ...(rawPaths !== undefined ? { rawPaths } : {}),
    repoDir: options.repoDir,
    ...(options.layout !== undefined ? { stateRoot: options.layout.stateRoot } : {}),
    ...(options.protectedPaths !== undefined ? { protectedPaths: options.protectedPaths } : {}),
  };
}

/** Structural contracts mirror the pipeline module shape without importing it
 * (spec §4.2: guard may import only schema, store and guard). */
interface GuardModuleEnv {
  policy: { profile: GuardProfile };
  guardContext?: unknown;
}

interface GuardContribution {
  verdict: Verdict;
  findings: Finding[];
  needsApproval?: NeedsApproval[];
}

export interface GuardHookModule {
  id: 'guard';
  run(event: NormalizedEvent, env: GuardModuleEnv): GuardContribution;
}

export function createGuardModule(options: GuardModuleOptions): GuardHookModule {
  return {
    id: 'guard',
    run(event: NormalizedEvent, env: GuardModuleEnv): GuardContribution {
      const profile: GuardProfile = env.policy.profile;
      let verdict: Verdict = 'allow';
      const findings: Finding[] = [];
      const approvals: NeedsApproval[] = [];

      const baseContext = readGuardContext(options, env.guardContext);
      const context: GuardContext = {
        ...baseContext,
        ...(options.profile !== undefined ? { profile: options.profile } : { profile }),
        profile,
      };

      const toolEvent =
        event.kind === 'tool.pre' || event.kind === 'tool.post' || event.tool !== undefined;
      if (toolEvent) {
        const evaluation = evaluateGuardEvent(event, context);
        verdict = strongest(verdict, evaluation.verdict);
        findings.push(...evaluation.findings);
        if (evaluation.needsApproval !== undefined) approvals.push(...evaluation.needsApproval);
      }

      if (
        options.layout !== undefined &&
        (event.kind === 'session.start' || event.kind === 'turn.end')
      ) {
        const tamper = evaluateAgentConfigTamper({
          repoDir: options.repoDir,
          homeDir: options.homeDir ?? options.env?.HOME ?? '',
          ...(options.configHome !== undefined ? { configHome: options.configHome } : {}),
          ...(options.env !== undefined ? { env: options.env } : {}),
          layout: options.layout,
          repoId: options.repoId,
          profile,
        });
        verdict = strongest(verdict, tamper.verdict);
        findings.push(...tamper.findings);
        if (tamper.needsApproval !== undefined) approvals.push(...tamper.needsApproval);
      }

      if (event.kind === 'turn.end' || event.kind === 'commit.pre') {
        const shortcuts = detectShortcuts({ repoDir: options.repoDir });
        if (shortcuts.findings.length > 0) {
          verdict = strongest(verdict, profile === 'strict' ? 'deny' : 'warn');
          findings.push(...shortcuts.findings);
        }
      }

      const uniqueFindings = dedupeFindings(findings);
      return {
        verdict,
        findings: uniqueFindings,
        ...(approvals.length > 0 ? { needsApproval: dedupeApprovals(approvals) } : {}),
      };
    },
  };
}

function dedupeFindings(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const finding of findings) {
    const key = `${finding.id}|${finding.path ?? ''}|${finding.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out;
}

function dedupeApprovals(approvals: readonly NeedsApproval[]): NeedsApproval[] {
  const seen = new Set<string>();
  const out: NeedsApproval[] = [];
  for (const approval of approvals) {
    const key = `${approval.kind}|${approval.subject}|${approval.digest ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(approval);
  }
  return out;
}

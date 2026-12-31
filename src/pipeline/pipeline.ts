import { z } from 'zod';
import {
  findingSchema,
  needsApprovalSchema,
  type Decision,
  type NeedsApproval,
  type NormalizedEvent,
} from '../schema/events.js';
import type {
  AdapterCapabilities,
  EnforcementPlan,
  Intent,
  ParseCtx,
  HookResponse,
} from '../schema/adapters.js';
import type { EventKind, Risk, Verdict } from '../schema/primitives.js';
import type { TrustDecision } from '../schema/trust.js';
import type { GateResult } from '../schema/execution.js';
import type { CheckEvidence } from '../schema/execution.js';
import { failureOutcome, type FailureKind, type Profile } from './failure.js';
import { mergeContributions, type MergeContribution } from './merge.js';
import { failedPlan, plan as planIntents, degradeAsk } from './planner.js';
import {
  fixedFallbackReport,
  renderReport,
  type ReportFragment,
} from './report.js';
import { riskHint, type RiskHintOptions } from './risk.js';

/**
 * Pipeline composition (spec §4.4, §11.3, §12, §15.2 "Failure, fallback and
 * planning"): risk hint → plan → guard (injectable, empty in M3 production)
 * → verify → merge → ask degradation → report → log → respond. Every module
 * failure is contained by the failure-policy table; report failure never
 * changes the verdict; the log append is awaited before respond.
 */

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;

/** Pipeline deadline: ~80% of the agent hook timeout (spec §12.3). */
export function pipelineDeadlineMs(hookTimeoutMs: number): number {
  return Math.max(0, Math.floor(hookTimeoutMs * 0.8));
}

export interface Contribution extends MergeContribution {
  report?: ReportFragment[];
  excerpts?: string[];
  label?: 'UNVERIFIED' | 'UNRESOLVED';
  evidence?: CheckEvidence[];
  gate?: GateResult;
  needsApproval?: NeedsApproval[];
}

export interface EffectivePolicy {
  profile: Profile;
  hookTimeoutMs: number;
  maxBlocks: number;
  supportsAsk: boolean;
}

export interface ModuleRepoContext {
  repoDir: string;
  repoId: string;
  stateRoot?: string;
  layout?: unknown;
}

export interface ModuleEnv {
  repo: ModuleRepoContext;
  store?: unknown;
  trust?: TrustDecision;
  plan: EnforcementPlan;
  policy: EffectivePolicy;
  signal: AbortSignal;
  now: () => Date;
  event: NormalizedEvent;
  guardContext?: unknown;
}

export interface HookModule {
  id: 'guard' | 'verify';
  handles?: readonly EventKind[];
  run(event: NormalizedEvent, env: ModuleEnv): Promise<Contribution> | Contribution;
}

export interface PipelineLogEntry {
  event: NormalizedEvent;
  decision: Decision;
  report: string;
  plan: EnforcementPlan;
}

export interface PipelineOptions {
  event: NormalizedEvent;
  capabilities?: AdapterCapabilities;
  intents?: readonly Intent[];
  guard?: HookModule | null;
  verify?: HookModule | readonly HookModule[] | null;
  planner?: (intents: readonly Intent[], caps: AdapterCapabilities) => EnforcementPlan;
  plan?: EnforcementPlan;
  risk?: Risk;
  riskOptions?: RiskHintOptions;
  parseFailure?: { reason: 'unsupported' | 'malformed'; cause?: 'unparseable' | 'size-cap' };
  label?: 'UNVERIFIED' | 'UNRESOLVED';
  policy?: Partial<EffectivePolicy>;
  /** M4: in-memory guard inputs (raw command etc.), never logged. */
  guardContext?: unknown;
  trust?: TrustDecision;
  repo?: Partial<ModuleRepoContext>;
  store?: unknown;
  parseCtx?: ParseCtx;
  renderReport?: (decision: Decision, options: RenderReportOptionsForPipeline) => string;
  appendLog?: (entry: PipelineLogEntry) => Promise<void> | void;
  respond?: (
    decision: Decision,
    report: string,
    event: NormalizedEvent,
  ) => Promise<HookResponse | void> | HookResponse | void;
  trace?: string[];
  onTrace?: (name: string, data?: unknown) => void;
  now?: () => Date;
}

export interface RenderReportOptionsForPipeline {
  fragments: ReportFragment[];
  excerpts: string[];
  label?: 'UNVERIFIED' | 'UNRESOLVED';
}

export interface PipelineResult {
  decision: Decision;
  report: string;
  plan: EnforcementPlan;
  response?: HookResponse;
  risk: Risk;
  reportFailed: boolean;
  plannerFailed: boolean;
  deadlineMs: number;
  moduleFailures: Array<{ module: 'guard' | 'verify'; kind: FailureKind }>;
}

const flagSchema = z.enum([
  'guard-degraded',
  'audit-unavailable',
  'unverified',
  'report-degraded',
]);
const verdictSchema = z.enum(['allow', 'warn', 'ask', 'deny']);
const degradationSchema = z.strictObject({
  from: verdictSchema,
  to: verdictSchema,
  reason: z.string(),
});
const reportFragmentSchema = z.strictObject({
  label: z.string(),
  lines: z.array(z.string()),
});
const contributionSchema = z.strictObject({
  verdict: verdictSchema.optional(),
  findings: z.array(findingSchema).optional(),
  flags: z.array(flagSchema).optional(),
  degradations: z.array(degradationSchema).optional(),
  report: z.array(reportFragmentSchema).optional(),
  excerpts: z.array(z.string()).optional(),
  label: z.enum(['UNVERIFIED', 'UNRESOLVED']).optional(),
  gate: z.unknown().optional(),
  evidence: z.array(z.unknown()).optional(),
  needsApproval: z.array(needsApprovalSchema).optional(),
});

function validateContribution(value: unknown): Contribution | undefined {
  const parsed = contributionSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return parsed.data as Contribution;
}

function minimalCapabilities(agent: string): AdapterCapabilities {
  return {
    agent,
    versionRange: '*',
    events: [],
    trust: 'none',
    configScopes: [],
    hookTimeoutBehavior: 'unknown',
    runsViaShell: false,
  };
}

interface ModuleRun {
  status: 'skipped' | 'ok' | 'failed';
  contribution?: Contribution;
  kind?: FailureKind;
}

async function runModule(
  module: HookModule,
  event: NormalizedEvent,
  env: ModuleEnv,
  deadlineAt: number,
): Promise<ModuleRun> {
  if (module.handles !== undefined && !module.handles.includes(event.kind)) {
    return { status: 'skipped' };
  }
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    env.signal.addEventListener('abort', () => undefined);
    return { status: 'failed', kind: 'timeout' };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), remaining);
  });
  const invoked = Promise.resolve()
    .then(() => module.run(event, env))
    .then(
      (value) => ({ invoked: true as const, value }),
      (error: unknown) => ({ invoked: false as const, error }),
    );
  const raced = await Promise.race([invoked, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if ('timedOut' in raced) {
    return { status: 'failed', kind: 'timeout' };
  }
  if (!raced.invoked) {
    return { status: 'failed', kind: 'crash' };
  }
  const contribution = validateContribution(raced.value);
  if (contribution === undefined) {
    return { status: 'failed', kind: 'invalid' };
  }
  return { status: 'ok', contribution };
}

function uniqueFlags(flags: readonly Decision['flags'][number][]): Decision['flags'] {
  return [...new Set(flags)].sort();
}

function addFlags(decision: Decision, flags: readonly Decision['flags'][number][]): Decision {
  return {
    ...decision,
    flags: uniqueFlags([...decision.flags, ...flags]),
  };
}

function guardUnavailableBase(
  risk: Risk,
  profile: Profile,
): { verdict: Verdict; findings: Decision['findings']; flags: Decision['flags'] } {
  // Spec §12.7 default-profile guarantees when Guard is unavailable: high-risk
  // events deny; normal/low allow degraded (strict denies normal too).
  const deny = risk === 'high' || (risk === 'normal' && profile === 'strict');
  return {
    verdict: deny ? 'deny' : 'allow',
    findings: [
      {
        id: 'guard-unavailable',
        class: 'prevent',
        severity: risk === 'high' ? 'high' : 'medium',
        message: 'Guard unavailable (not installed)',
        rule: 'guard-unavailable',
      },
    ],
    flags: ['guard-degraded'],
  };
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const event = options.event;
  const now = options.now ?? (() => new Date());
  const policy: EffectivePolicy = {
    profile: options.policy?.profile ?? 'default',
    hookTimeoutMs: options.policy?.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
    maxBlocks: options.policy?.maxBlocks ?? 2,
    supportsAsk: options.policy?.supportsAsk ?? false,
  };
  const deadlineMs = pipelineDeadlineMs(policy.hookTimeoutMs);
  const deadlineAt = Date.now() + deadlineMs;
  const trace = (name: string, data?: unknown): void => {
    options.trace?.push(name);
    options.onTrace?.(name, data);
  };
  const moduleFailures: PipelineResult['moduleFailures'] = [];

  trace('start');
  let risk: Risk;
  try {
    risk = options.risk ?? riskHint(event, options.riskOptions);
  } catch {
    risk = 'high';
  }

  // Planner failure → effective none plus gap (never throws).
  let plannerFailed = false;
  let plan: EnforcementPlan;
  if (options.plan !== undefined) {
    plan = options.plan;
  } else {
    const caps = options.capabilities ?? minimalCapabilities(event.agent?.id ?? 'unknown');
    try {
      const planner = options.planner ?? planIntents;
      plan = planner(options.intents ?? [], caps);
      if (plan === null || typeof plan !== 'object') throw new Error('invalid plan');
    } catch {
      plannerFailed = true;
      plan = failedPlan(options.intents ?? [], event.agent?.id ?? 'unknown');
    }
  }
  trace('plan');

  const abort = new AbortController();
  const env: ModuleEnv = {
    repo: {
      repoDir: options.repo?.repoDir ?? event.cwd,
      repoId: options.repo?.repoId ?? event.repoId,
      ...(options.repo?.stateRoot !== undefined ? { stateRoot: options.repo.stateRoot } : {}),
      ...(options.repo?.layout !== undefined ? { layout: options.repo.layout } : {}),
    },
    ...(options.store !== undefined ? { store: options.store } : {}),
    ...(options.trust !== undefined ? { trust: options.trust } : {}),
    plan,
    policy,
    signal: abort.signal,
    now,
    event,
    ...(options.guardContext !== undefined ? { guardContext: options.guardContext } : {}),
  };

  const contributions: MergeContribution[] = [];
  const approvals: NeedsApproval[] = [];
  const fragments: ReportFragment[] = [];
  const excerpts: string[] = [];
  const labels = new Set<'UNVERIFIED' | 'UNRESOLVED'>();
  if (options.label !== undefined) labels.add(options.label);
  const collectContribution = (contribution: Contribution): void => {
    contributions.push({
      ...(contribution.verdict !== undefined ? { verdict: contribution.verdict } : {}),
      ...(contribution.findings !== undefined ? { findings: contribution.findings } : {}),
      ...(contribution.flags !== undefined ? { flags: contribution.flags } : {}),
      ...(contribution.degradations !== undefined
        ? { degradations: contribution.degradations }
        : {}),
    });
    if (contribution.report !== undefined) fragments.push(...contribution.report);
    if (contribution.excerpts !== undefined) excerpts.push(...contribution.excerpts);
    if (contribution.label !== undefined) labels.add(contribution.label);
    if (contribution.needsApproval !== undefined) approvals.push(...contribution.needsApproval);
  };
  let guardState: Decision['guard'] = 'degraded';
  let degradedCause: Decision['degradedCause'];

  // Guard slot (injectable; production M3 passes none).
  const guard = options.guard ?? null;
  if (guard === null) {
    const base = guardUnavailableBase(risk, policy.profile);
    contributions.push({ verdict: base.verdict, findings: base.findings, flags: base.flags });
    guardState = 'degraded';
    trace('guard-unavailable');
  } else {
    const guardRun = await runModule(guard, event, env, deadlineAt);
    if (guardRun.status === 'ok' && guardRun.contribution !== undefined) {
      guardState = 'evaluated';
      collectContribution(guardRun.contribution);
      trace('guard');
    } else if (guardRun.status === 'skipped') {
      const base = guardUnavailableBase(risk, policy.profile);
      contributions.push({ verdict: base.verdict, findings: base.findings, flags: base.flags });
      guardState = 'degraded';
      trace('guard-skipped');
    } else {
      const kind = guardRun.kind ?? 'crash';
      moduleFailures.push({ module: 'guard', kind });
      abort.abort();
      const outcome = failureOutcome({ module: 'guard', kind }, risk, policy.profile);
      guardState = 'degraded';
      degradedCause = kind;
      if (outcome.decision !== undefined) contributions.push(outcome.decision);
      contributions.push({ flags: outcome.flags });
      trace(`guard-${kind}`);
    }
  }

  // Verify modules (run after guard, sequentially; each failure unverified).
  const verifyModules: HookModule[] =
    options.verify === null || options.verify === undefined
      ? []
      : Array.isArray(options.verify)
        ? [...(options.verify as readonly HookModule[])]
        : [options.verify as HookModule];
  for (const verify of verifyModules) {
    if (!verify || typeof verify.run !== 'function') {
      moduleFailures.push({ module: 'verify', kind: 'invalid' });
      contributions.push({ flags: ['unverified'] });
      continue;
    }
    const verifyRun = await runModule(verify, event, env, deadlineAt);
    if (verifyRun.status === 'ok' && verifyRun.contribution !== undefined) {
      collectContribution(verifyRun.contribution);
      trace('verify');
    } else if (verifyRun.status === 'failed') {
      const kind = verifyRun.kind ?? 'crash';
      moduleFailures.push({ module: 'verify', kind });
      const outcome = failureOutcome({ module: 'verify', kind }, risk, policy.profile);
      contributions.push({
        flags: outcome.flags,
        // Git pre-commit stays a hard backstop: an unavailable verify module
        // denies the commit rather than letting it through unverified.
        ...(event.kind === 'commit.pre' ? { verdict: 'deny' as const } : {}),
        findings: [
          {
            id: 'verify-unavailable',
            class: 'verify',
            severity: 'medium',
            message: `verify-unavailable (${kind})`,
            rule: 'verify-unavailable',
          },
        ],
      });
      trace(`verify-${kind}`);
    }
  }

  const merged = mergeContributions(contributions);
  const ask = degradeAsk(merged.verdict, {
    supportsAsk: policy.supportsAsk,
    risk,
    profile: policy.profile,
  });
  const degradations = [...merged.degradations];
  if (ask.degradation !== undefined) degradations.push(ask.degradation);

  const label = labels.has('UNRESOLVED') ? 'UNRESOLVED' : labels.has('UNVERIFIED') ? 'UNVERIFIED' : undefined;
  let decision: Decision = {
    verdict: ask.verdict,
    findings: merged.findings,
    risk,
    guard: guardState,
    ...(degradedCause !== undefined ? { degradedCause } : {}),
    degradations,
    flags: merged.flags,
    ...(approvals.length > 0 ? { needsApproval: approvals } : {}),
  };
  // Keep the degraded flag whenever the Guard did not evaluate.
  if (guardState === 'degraded') decision = addFlags(decision, ['guard-degraded']);
  if (options.parseFailure !== undefined) {
    const cause = options.parseFailure.cause ?? 'unparseable';
    decision = {
      ...decision,
      degradedCause: cause,
      findings: [
        {
          id: 'parse-failure',
          class: decision.verdict === 'deny' ? 'prevent' : 'verify',
          severity: risk === 'high' ? 'high' : 'medium',
          message: `adapter parse failed (${options.parseFailure.reason})`,
          rule: 'parse-failure',
        },
        ...decision.findings,
      ],
    };
  }

  // Report: render failure never changes verdict.
  const renderOptions: RenderReportOptionsForPipeline = {
    fragments,
    excerpts,
    ...(label !== undefined ? { label } : {}),
  };
  const render =
    options.renderReport ??
    ((d: Decision, o: RenderReportOptionsForPipeline) =>
      renderReport(d, {
        fragments: o.fragments,
        excerpts: o.excerpts,
        ...(o.label !== undefined ? { label: o.label } : {}),
      }));
  let reportFailed = false;
  let report: string;
  try {
    const rendered = render(decision, renderOptions);
    if (typeof rendered !== 'string') throw new Error('invalid report');
    report = rendered;
  } catch {
    reportFailed = true;
    decision = addFlags(decision, ['report-degraded']);
    report = fixedFallbackReport(decision);
    const outcome = failureOutcome({ module: 'report', kind: 'invalid' }, risk, policy.profile);
    decision = addFlags(decision, outcome.flags);
  }
  trace('report');

  // Log append before respond; store failure leaves verdict unchanged and
  // marks audit-unavailable.
  let storeFailed = false;
  if (options.appendLog !== undefined) {
    try {
      // Spec §13.5 / T1 privacy: unknown adapter fields (`ext`) are in-memory
      // only and never persisted to logs.
      const loggableEvent: NormalizedEvent = { ...event };
      delete loggableEvent.ext;
      await options.appendLog({ event: loggableEvent, decision, report, plan });
      trace('log');
    } catch {
      storeFailed = true;
      const outcome = failureOutcome({ module: 'store', kind: 'crash' }, risk, policy.profile);
      decision = addFlags(decision, outcome.flags);
      trace('log-failed');
    }
  }

  // If flags changed after rendering, re-render (best effort) without touching
  // verdict; fallback text on failure.
  if (storeFailed && !reportFailed) {
    try {
      report = render(decision, renderOptions);
      if (typeof report !== 'string') throw new Error('invalid report');
    } catch {
      reportFailed = true;
      decision = addFlags(decision, ['report-degraded']);
      report = fixedFallbackReport(decision);
    }
  }

  let response: HookResponse | undefined;
  if (options.respond !== undefined) {
    const returned = await options.respond(decision, report, event);
    if (returned !== undefined) response = returned;
    trace('respond');
  }

  return {
    decision,
    report,
    plan,
    ...(response !== undefined ? { response } : {}),
    risk,
    reportFailed,
    plannerFailed,
    deadlineMs,
    moduleFailures,
  };
}

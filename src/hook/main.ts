import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { AdapterCapabilities, Intent, ParseCtx } from '../schema/adapters.js';
import type { Decision, NormalizedEvent } from '../schema/events.js';
import type { EventKind, JsonValue } from '../schema/primitives.js';
import { computePayloadRef } from '../schema/payload.js';
import type { TrustDecision } from '../schema/trust.js';
import { parseOpenCode, respondOpenCode } from '../adapters/opencode/parse.js';
import { opencodeCapabilities } from '../adapters/opencode/capabilities.js';
import { runPipeline, type HookModule } from '../pipeline/pipeline.js';
import { composeIntentsForEvent } from '../pipeline/intents.js';
import { createVerifyModule } from '../pipeline/verify-module.js';
import { MAX_BLOCKS_DEFAULT } from '../modules/verify/loop.js';
import { checkSetDigest, decideTrust } from '../modules/verify/trust.js';
import { loadConfig, type ResolvedConfig } from '../modules/verify/config.js';
import { createGuardModule } from '../modules/guard/module.js';
import { readBlockStatus } from '../modules/guard/block-status.js';
import { appendRecord } from '../store/log.js';
import { realFsOps } from '../store/fsops.js';
import { HOOK_LOCK_TIMEOUT_MS, type LockContext } from '../store/lock.js';
import { createLayout, computeRepoId, resolveStateRoot, type StoreLayout } from '../store/paths.js';
import { createRealReaders } from '../store/process.js';
import { runGitText } from '../store/git.js';
import { BUILTIN_FALLBACK_TABLE, resolveClass } from './fallback-core.js';
import type { HookMainRequest, HookMainResult } from './bootstrap.js';

/**
 * Hook main entry (spec §4.4, §11.4, §12, §17 M3/M4): parse the raw hook
 * payload through the adapter, run the pipeline (Guard module, verify module,
 * trust gate), append the event/decision to the store before responding, and
 * produce the adapter's native response. Raw command/paths travel only in
 * memory via `guardContext` and are never logged. Throws are caught by the
 * bootstrap and converted to the static fallback by class.
 */

function safeJson<T>(value: T): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function sanitizeField(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
}

function bestEffortDegradedLog(
  layout: StoreLayout,
  request: HookMainRequest,
  decision: Decision,
  report: string,
  cause: string,
): void {
  try {
    mkdirSync(path.dirname(layout.degradedLog), { recursive: true, mode: 0o700 });
    const line = {
      at: new Date().toISOString(),
      agent: sanitizeField(request.agent),
      event: sanitizeField(request.event),
      confidence: 'recognized',
      class: decision.risk === 'high' ? 'gate' : 'observe',
      cause,
      reason: cause,
      verdict: decision.verdict,
      guard: decision.guard,
      flags: decision.flags,
      report: report.split('\n')[0]?.slice(0, 200) ?? '',
    };
    appendFileSync(layout.degradedLog, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // Best effort only: degraded logging never changes the decision.
  }
}

function extractRepoRoot(raw: unknown): string {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const location = (raw as Record<string, unknown>).location;
    if (typeof location === 'object' && location !== null && !Array.isArray(location)) {
      const directory = (location as Record<string, unknown>).directory;
      if (typeof directory === 'string' && path.isAbsolute(directory) && existsSync(directory)) {
        return directory;
      }
    }
  }
  return process.cwd();
}

function extractSession(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sessionID === 'string' && obj.sessionID.length > 0) return obj.sessionID;
  const data = obj.data;
  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const session = (data as Record<string, unknown>).sessionID;
    if (typeof session === 'string' && session.length > 0) return session;
  }
  return undefined;
}

function resolveHookRepo(repoRoot: string): {
  layout: StoreLayout;
  repoId: string;
  lockCtx: LockContext;
} {
  const commonDir = runGitText(['rev-parse', '--git-common-dir'], { cwd: repoRoot });
  const repoId = computeRepoId(path.resolve(repoRoot, commonDir));
  const stateRoot = resolveStateRoot();
  const layout = createLayout(stateRoot);
  const lockCtx: LockContext = {
    stateRoot,
    fs: realFsOps,
    readers: createRealReaders(),
    timeoutMs: HOOK_LOCK_TIMEOUT_MS,
  };
  return { layout, repoId, lockCtx };
}

function gitCapabilities(): AdapterCapabilities {
  return {
    agent: 'git',
    versionRange: '*',
    events: [
      {
        kind: 'commit.pre',
        native: 'pre-commit',
        effects: ['block'],
        sync: true,
        failMode: 'closed',
        confidence: 'observed',
      },
    ],
    trust: 'fingerprint',
    configScopes: ['project'],
    hookTimeoutBehavior: 'blocking',
    runsViaShell: false,
  };
}

function syntheticParseFailureEvent(
  request: HookMainRequest,
  raw: unknown,
  repoId: string,
  eventClass: 'gate' | 'completion' | 'observe',
  now: Date,
): NormalizedEvent {
  const kind: EventKind =
    eventClass === 'gate' ? 'tool.pre' : eventClass === 'completion' ? 'turn.end' : 'session.end';
  return {
    v: 1,
    id: `parse-failure:${request.agent}:${request.event}`,
    ts: now.toISOString(),
    agent: { id: request.agent },
    session: extractSession(raw) ?? 'unknown',
    kind,
    origin: 'hook',
    cwd: '.',
    repoId,
    payload: computePayloadRef(raw ?? null),
  };
}


function extractRawInput(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const input = (raw as Record<string, unknown>).input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  return input as Record<string, unknown>;
}

/** In-memory guard inputs (never logged): raw command and raw paths. */
function extractGuardContext(
  raw: unknown,
  repoRoot: string,
  layout: StoreLayout,
  config: ResolvedConfig,
): Record<string, unknown> {
  const input = extractRawInput(raw);
  const result: Record<string, unknown> = {
    repoDir: repoRoot,
    stateRoot: layout.stateRoot,
    protectedPaths: config.protectedPaths,
    profile: config.profile,
  };
  if (input === undefined) return result;
  const command =
    typeof input.command === 'string'
      ? input.command
      : typeof input.cmd === 'string'
        ? input.cmd
        : undefined;
  if (command !== undefined) result.command = command;
  const rawPaths: string[] = [];
  for (const key of ['path', 'filePath', 'file_path']) {
    const value = input[key];
    if (typeof value === 'string' && value.length > 0) rawPaths.push(value);
  }
  if (Array.isArray(input.paths)) {
    for (const value of input.paths) {
      if (typeof value === 'string' && value.length > 0) rawPaths.push(value);
    }
  }
  if (rawPaths.length > 0) result.rawPaths = rawPaths;
  return result;
}

function gitEvent(
  raw: unknown,
  repoId: string,
  now: Date,
): NormalizedEvent {
  return {
    v: 1,
    id: `commit:${repoId}:${now.toISOString()}`,
    ts: now.toISOString(),
    agent: { id: 'git' },
    session: 'commit',
    kind: 'commit.pre',
    origin: 'hook',
    cwd: '.',
    repoId,
    payload: computePayloadRef(raw ?? null),
  };
}

export async function runHookMain(request: HookMainRequest): Promise<HookMainResult> {
  const resolution = resolveClass(request.argv, BUILTIN_FALLBACK_TABLE);
  const eventClass = resolution.class;
  const now = () => new Date();

  let raw: unknown;
  const sizeCapped = request.stdinTooLarge;
  if (sizeCapped) {
    raw = undefined;
  } else {
    const text = request.stdin.toString('utf8');
    if (request.agent === 'git' && text.trim() === '') {
      raw = {};
    } else {
      try {
        raw = JSON.parse(text) as unknown;
      } catch {
        raw = undefined;
      }
    }
  }

  const repoRoot = request.agent === 'git' ? process.cwd() : extractRepoRoot(raw);
  const { layout, repoId, lockCtx } = resolveHookRepo(repoRoot);
  const config = loadConfig(repoRoot);

  let trust: TrustDecision;
  try {
    const digest = checkSetDigest(config.checks);
    trust = decideTrust(layout, repoId, digest);
  } catch {
    // Trust store unreadable: fail closed to untrusted (no repo checks run).
    trust = { state: 'untrusted', reason: 'first-seen' };
  }

  let parseFailure: { reason: 'unsupported' | 'malformed'; cause?: 'unparseable' | 'size-cap' } | undefined;
  let event: NormalizedEvent;
  const parseNow = now();

  if (request.agent === 'git') {
    if (request.event !== 'commit.pre') {
      parseFailure = { reason: 'unsupported', cause: sizeCapped ? 'size-cap' : 'unparseable' };
      event = syntheticParseFailureEvent(request, raw, repoId, eventClass, parseNow);
    } else {
      event = gitEvent(raw, repoId, parseNow);
    }
  } else if (request.agent === 'opencode') {
    if (sizeCapped) {
      parseFailure = { reason: 'malformed', cause: 'size-cap' };
      event = syntheticParseFailureEvent(request, raw, repoId, eventClass, parseNow);
    } else {
      const parseCtx: ParseCtx = {
        agent: { id: 'opencode' },
        repoDir: repoRoot,
        repoId,
        defaultSession: 'opencode',
        now: () => parseNow,
      };
      const parsed = parseOpenCode(raw, parseCtx);
      if (parsed.ok) {
        event = parsed.event;
      } else {
        parseFailure = { reason: parsed.reason, cause: 'unparseable' };
        event = syntheticParseFailureEvent(request, raw, repoId, eventClass, parseNow);
      }
    }
  } else {
    throw new Error(`unsupported hook agent: ${sanitizeField(request.agent)}`);
  }

  let capabilities: AdapterCapabilities;
  if (request.agent === 'opencode') {
    const blockStatus = readBlockStatus(layout, 'opencode');
    capabilities = await opencodeCapabilities({
      homeDir: process.env.HOME ?? '',
      repoDir: repoRoot,
      ...(process.env.XDG_CONFIG_HOME !== undefined
        ? { configHome: process.env.XDG_CONFIG_HOME }
        : {}),
      env: process.env,
      platform: process.platform,
      ...(blockStatus !== undefined ? { blockStatus } : {}),
      now,
    });
  } else {
    capabilities = gitCapabilities();
  }
  const intents: Intent[] = composeIntentsForEvent(event.kind);

  let verifyModules: HookModule[] = [];
  if (parseFailure === undefined) {
    verifyModules = [
      createVerifyModule({
        config,
        layout,
        repoId,
        repoRoot,
        lockCtx,
        trust,
        maxBlocks: MAX_BLOCKS_DEFAULT,
        now,
        env: process.env,
      }),
    ];
  }

  const guardModule = createGuardModule({
    repoDir: repoRoot,
    repoId,
    layout,
    homeDir: process.env.HOME ?? '',
    ...(process.env.XDG_CONFIG_HOME !== undefined
      ? { configHome: process.env.XDG_CONFIG_HOME }
      : {}),
    env: process.env,
    protectedPaths: config.protectedPaths,
    profile: config.profile,
  });

  const parseCtxForRespond: ParseCtx = {
    agent: { id: request.agent },
    repoDir: repoRoot,
    repoId,
    defaultSession: extractSession(raw) ?? 'unknown',
    now,
  };

  const result = await runPipeline({
    event,
    capabilities,
    intents,
    guard: guardModule,
    guardContext: extractGuardContext(raw, repoRoot, layout, config),
    verify: verifyModules,
    policy: {
      profile: config.profile,
      hookTimeoutMs: 10_000,
      maxBlocks: MAX_BLOCKS_DEFAULT,
      supportsAsk: false,
    },
    risk: parseFailure !== undefined && eventClass === 'gate' ? 'high' : parseFailure !== undefined ? 'low' : undefined,
    riskOptions: { protectedPaths: config.protectedPaths },
    ...(parseFailure !== undefined ? { parseFailure } : {}),
    ...(parseFailure !== undefined && eventClass === 'completion' ? { label: 'UNVERIFIED' as const } : {}),
    now,
    appendLog: async (entry) => {
      try {
        await appendRecord(layout, repoId, event.session, lockCtx, {
          type: 'event',
          data: safeJson(entry.event),
        });
        await appendRecord(layout, repoId, event.session, lockCtx, {
          type: 'decision',
          data: safeJson({
            decision: entry.decision,
            report: entry.report,
            plan: entry.plan,
          }),
        });
      } catch (error) {
        bestEffortDegradedLog(
          layout,
          request,
          entry.decision,
          entry.report,
          'store-failure',
        );
        throw error;
      }
    },
    respond: (decision, report) => {
      if (request.agent === 'opencode') {
        return respondOpenCode(decision, parseCtxForRespond, { report });
      }
      if (request.agent === 'git') {
        return {
          exitCode: decision.verdict === 'deny' ? 1 : 0,
          stdout: report.endsWith('\n') ? report : `${report}\n`,
          ...(decision.verdict === 'deny' ? { stderr: 'agentkit: blocked\n' } : {}),
        };
      }
      throw new Error(`unsupported hook agent: ${sanitizeField(request.agent)}`);
    },
  });

  const response = result.response ?? { exitCode: 0 };
  return {
    exitCode: response.exitCode,
    ...(response.stdout !== undefined ? { stdout: response.stdout } : {}),
    ...(response.stderr !== undefined ? { stderr: response.stderr } : {}),
  };
}

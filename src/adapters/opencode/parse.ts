import path from 'node:path';
import { computePayloadRef } from '../../schema/payload.js';
import { hash } from '../../schema/hash.js';
import { redact } from '../../schema/redact.js';
import type {
  Decision,
  NormalizedEvent,
  ParseResult,
} from '../../schema/index.js';
import type {
  HookResponse,
  ParseCtx,
} from '../../schema/adapters.js';
import type { JsonValue } from '../../schema/primitives.js';

/**
 * OpenCode V2 wire-format normalization (spec §11.2; field names taken from
 * the Phase 0 recorded fixtures only). Pure and total: `parse` never throws.
 * `respond` produces the structured hook protocol consumed by the generated
 * plugin (exit code 2 + JSON stdout on deny, exit 0 otherwise).
 */

const MAX_PATHS = 50;
const MAX_COMMAND = 300;

const KNOWN_HOOK_FIELDS = new Set([
  'tool',
  'info',
  'codemode',
  'sessionID',
  'agent',
  'messageID',
  'id',
  'input',
  'status',
  'result',
  'background',
  'continuation',
]);

const KNOWN_EVENT_FIELDS = new Set([
  'id',
  'created',
  'type',
  'durable',
  'location',
  'data',
  'continuation',
]);

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

type ToolClass = NonNullable<NormalizedEvent['tool']>['class'];

function toolClass(name: string): ToolClass {
  const lower = name.toLowerCase();
  if (lower === 'read' || lower === 'read_file') return 'read';
  if (lower === 'write' || lower === 'write_file') return 'write';
  if (lower === 'edit' || lower === 'patch' || lower === 'multiedit' || lower === 'apply_patch') {
    return 'edit';
  }
  if (lower === 'shell' || lower === 'bash' || lower === 'execute' || lower === 'terminal') {
    return 'shell';
  }
  if (lower === 'grep' || lower === 'glob' || lower === 'search' || lower === 'find') {
    return 'search';
  }
  if (['fetch', 'webfetch', 'websearch', 'network', 'http'].includes(lower)) {
    return 'network';
  }
  if (lower.startsWith('mcp') || lower.includes('__')) return 'mcp';
  return 'other';
}

/** Convert an agent-provided path to a store-safe repo-relative/placeholder form. */
function normalizePath(rawPath: string, repoDir: string): string {
  const cleaned = rawPath.replace(/\\/g, '/');
  const normalized = path.posix.normalize(cleaned);
  const repo = repoDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (repo.length > 0) {
    const prefix = `${repo}/`;
    if (normalized === repo) return '.';
    if (normalized.startsWith(prefix)) return normalized.slice(prefix.length);
  }
  if (cleaned.startsWith('/')) {
    return `../${path.posix.basename(cleaned) || 'external'}`;
  }
  return normalized;
}

function extractPaths(input: Obj | undefined, repoDir: string): string[] | undefined {
  if (input === undefined) return undefined;
  const paths: string[] = [];
  for (const key of ['path', 'filePath', 'file_path']) {
    const value = input[key];
    if (typeof value === 'string' && value.length > 0) paths.push(normalizePath(value, repoDir));
  }
  if (Array.isArray(input.paths)) {
    for (const value of input.paths) {
      if (typeof value === 'string' && value.length > 0) paths.push(normalizePath(value, repoDir));
    }
  }
  if (paths.length === 0) return undefined;
  return [...new Set(paths)].slice(0, MAX_PATHS);
}

function preservedExt(
  raw: Obj,
  known: Set<string>,
  namespace: string,
): Record<string, JsonValue> | undefined {
  const unknown: Record<string, JsonValue> = {};
  for (const key of Object.keys(raw)) {
    if (!known.has(key) && key !== 'ext') {
      const value = raw[key];
      if (value !== undefined) {
        unknown[key] = value as JsonValue;
      }
    }
  }
  if (Object.keys(unknown).length === 0) {
    return undefined;
  }
  return { [namespace]: unknown };
}

function parseToolHook(raw: Obj, ctx: ParseCtx): ParseResult {
  const toolName = str(raw.tool) ?? str(isObj(raw.info) ? raw.info.name : undefined);
  const input = isObj(raw.input) ? raw.input : undefined;
  const result = isObj(raw.result) ? raw.result : undefined;
  if (toolName === undefined && input === undefined && result === undefined) {
    return { ok: false, reason: 'malformed' };
  }
  const isPost = raw.status === 'completed' || result !== undefined || str(raw.status) === 'failed';
  const name = toolName ?? 'unknown';
  const session = str(raw.sessionID) ?? ctx.defaultSession;
  const callId = str(raw.id) ?? `${session}:${name}`;
  const ts =
    typeof raw.created === 'number' && Number.isFinite(raw.created)
      ? new Date(raw.created).toISOString()
      : ctx.now().toISOString();
  const event: NormalizedEvent = {
    v: 1,
    id: callId,
    ts,
    agent: {
      id: 'opencode',
      ...(ctx.agent.version !== undefined ? { version: ctx.agent.version } : {}),
    },
    session,
    kind: isPost ? 'tool.post' : 'tool.pre',
    origin: 'hook',
    tool: { name, class: toolClass(name) },
    cwd: '.',
    repoId: ctx.repoId,
    payload: computePayloadRef(raw),
  };
  if (typeof raw.continuation === 'boolean') event.continuation = raw.continuation;
  const paths = extractPaths(input, ctx.repoDir);
  if (paths !== undefined) event.paths = paths;
  if (input !== undefined && typeof input.command === 'string') {
    const command = input.command;
    event.command = {
      redacted: redact(command).slice(0, MAX_COMMAND),
      digest: hash({ command }),
    };
  }
  if (result !== undefined) {
    let exitCode: number | undefined;
    if (isObj(result.output) && typeof result.output.exitCode === 'number') {
      exitCode = result.output.exitCode;
    } else if (isObj(result.metadata) && typeof result.metadata.exit === 'number') {
      exitCode = result.metadata.exit;
    }
    const ok = raw.status === 'completed' && (exitCode === undefined || exitCode === 0);
    event.result = {
      ...(exitCode !== undefined ? { exitCode } : {}),
      ok,
    };
  } else if (raw.status === 'failed') {
    event.result = { ok: false };
  }
  const ext = preservedExt(raw, KNOWN_HOOK_FIELDS, 'opencode');
  if (ext !== undefined) event.ext = ext;
  return { ok: true, event };
}

function parseEventStream(raw: Obj, ctx: ParseCtx): ParseResult {
  const type = str(raw.type) ?? '';
  const data = isObj(raw.data) ? raw.data : {};
  let kind: NormalizedEvent['kind'];
  if (type === 'session.created') kind = 'session.start';
  else if (type === 'session.idle') kind = 'turn.end';
  else if (type === 'session.error' || type === 'session.ended') kind = 'session.end';
  else return { ok: false, reason: 'unsupported' };

  const session = str(data.sessionID) ?? str(data.sessionId) ?? ctx.defaultSession;
  const id = str(raw.id) ?? `${session}:${type}`;
  const ts =
    typeof raw.created === 'number' && Number.isFinite(raw.created)
      ? new Date(raw.created).toISOString()
      : ctx.now().toISOString();
  const event: NormalizedEvent = {
    v: 1,
    id,
    ts,
    agent: {
      id: 'opencode',
      ...(ctx.agent.version !== undefined ? { version: ctx.agent.version } : {}),
    },
    session,
    kind,
    origin: 'hook',
    cwd: '.',
    repoId: ctx.repoId,
    payload: computePayloadRef(raw),
  };
  if (typeof raw.continuation === 'boolean') event.continuation = raw.continuation;
  const ext = preservedExt(raw, KNOWN_EVENT_FIELDS, 'opencode');
  if (ext !== undefined) event.ext = ext;
  return { ok: true, event };
}

function parseIdleHook(raw: Obj, ctx: ParseCtx): ParseResult {
  const session = str(raw.sessionID) ?? ctx.defaultSession;
  const ts = ctx.now().toISOString();
  const event: NormalizedEvent = {
    v: 1,
    id: str(raw.id) ?? `${session}:experimental.idle`,
    ts,
    agent: {
      id: 'opencode',
      ...(ctx.agent.version !== undefined ? { version: ctx.agent.version } : {}),
    },
    session,
    kind: 'turn.end',
    origin: 'hook',
    cwd: '.',
    repoId: ctx.repoId,
    payload: computePayloadRef(raw),
  };
  if (typeof raw.continuation === 'boolean') event.continuation = raw.continuation;
  const ext = preservedExt(raw, KNOWN_HOOK_FIELDS, 'opencode');
  if (ext !== undefined) event.ext = ext;
  return { ok: true, event };
}

/** Parse a recorded/actual OpenCode V2 hook payload. Never throws. */
export function parseOpenCode(raw: unknown, ctx: ParseCtx): ParseResult {
  try {
    if (!isObj(raw)) {
      return { ok: false, reason: 'malformed' };
    }
    if (typeof raw.type === 'string' && ('data' in raw || 'created' in raw || 'durable' in raw)) {
      return parseEventStream(raw, ctx);
    }
    if ('tool' in raw || 'input' in raw || 'result' in raw || 'status' in raw) {
      return parseToolHook(raw, ctx);
    }
    if (typeof raw.sessionID === 'string' && ('background' in raw || 'continuation' in raw)) {
      return parseIdleHook(raw, ctx);
    }
    return { ok: false, reason: 'malformed' };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}

/**
 * Map a Decision to the hook protocol response for the generated plugin:
 * deny → exit 2, everything else → exit 0; stdout always carries the
 * verdict as JSON so stdout pollution cannot change the protocol.
 */
export function respondOpenCode(
  decision: Decision,
  _ctx?: ParseCtx,
  options: { report?: string } = {},
): HookResponse {
  void _ctx;
  const payload = {
    verdict: decision.verdict,
    guard: decision.guard,
    flags: decision.flags,
    ...(options.report !== undefined && options.report.length > 0
      ? { report: options.report }
      : {}),
  };
  const exitCode = decision.verdict === 'deny' ? 2 : 0;
  return {
    exitCode,
    stdout: `${JSON.stringify(payload)}\n`,
    ...(exitCode === 2 ? { stderr: `agentkit: ${decision.verdict}\n` } : {}),
  };
}

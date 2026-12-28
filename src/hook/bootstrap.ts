import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BUILTIN_FALLBACK_TABLE,
  fallbackDecision,
  peekToolName,
  resolveClass,
} from './fallback-core.js';
import type {
  AdapterFallback,
  ClassResolution,
  FallbackDecision,
} from '../schema/adapters.js';

/**
 * Dependency-free CommonJS hook bootstrap (spec §11.4, §12.3; ADR-0005 D8).
 * Bundled by esbuild with the static fallback data of every adapter. Loads
 * the main bundle lazily only for recognized classifications; any failure
 * falls back by class. Unresolved classifications deny without ever loading
 * main and without any low-risk exception.
 */

export const PEEK_MAX_BYTES = 16 * 1024 * 1024;
const LOG_FIELD_MAX = 64;

export interface BootstrapRequest {
  agent: string;
  event: string;
  argv: string[];
  stdin: Buffer;
  stdinTooLarge: boolean;
  classResolution: ClassResolution;
  fallback?: AdapterFallback;
}

export interface HookMainResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

export interface HookMainRequest {
  agent: string;
  event: string;
  argv: string[];
  stdin: Buffer;
  stdinTooLarge: boolean;
}

export interface BootstrapIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  writeDegradedLog: (line: Record<string, unknown>) => void;
  requireMain: () => unknown;
  mainPath: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

export function sanitizeLogField(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, '?').slice(0, LOG_FIELD_MAX);
}

/** Resolve `<stateRoot>/degraded.log` without importing the store layer. */
export function degradedLogPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const home = env.HOME && env.HOME.length > 0 ? env.HOME : os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'agentkit', 'degraded.log');
  }
  const xdg = env.XDG_STATE_HOME;
  if (xdg !== undefined && xdg.length > 0 && path.isAbsolute(xdg)) {
    return path.join(xdg, 'agentkit', 'degraded.log');
  }
  return path.join(home, '.local', 'state', 'agentkit', 'degraded.log');
}

function bestEffortDegradedLog(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  request: { agent: string; event: string },
  decision: FallbackDecision,
): Record<string, unknown> {
  const line = {
    at: new Date().toISOString(),
    agent: sanitizeLogField(request.agent),
    event: sanitizeLogField(request.event),
    confidence: decision.confidence,
    class: decision.class,
    cause: decision.degradedCause,
    reason: decision.reason,
    verdict: decision.verdict,
  };
  try {
    const file = degradedLogPath(env, platform);
    if (!existsSync(path.dirname(file))) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    }
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // Best effort only: a degraded.log write failure never changes the decision.
  }
  return line;
}

function exitCodeFor(decision: FallbackDecision, fallback: AdapterFallback | undefined): number {
  if (decision.verdict !== 'deny') {
    return 0;
  }
  if (decision.confidence === 'unresolved') {
    // Known agent unresolved event uses its configured block signal; unknown
    // agent uses the universal exit code 2 (spec §11.4).
    if (decision.reason !== 'unknown-agent' && fallback?.block.exitCode !== null) {
      if (typeof fallback?.block.exitCode === 'number') return fallback.block.exitCode;
    }
    return 2;
  }
  if (fallback?.block.exitCode !== null && typeof fallback?.block.exitCode === 'number') {
    return fallback.block.exitCode;
  }
  return 2;
}

function emitFallback(
  io: BootstrapIo,
  request: { agent: string; event: string },
  decision: FallbackDecision,
  fallback: AdapterFallback | undefined,
  reasonDetail?: string,
): number {
  const code = exitCodeFor(decision, fallback);
  io.stdout(`${JSON.stringify(decision)}\n`);
  if (decision.verdict === 'deny') {
    const label = decision.confidence === 'unresolved' ? 'unverified, ' : '';
    const detail =
      reasonDetail ??
      `${decision.reason}: ${decision.class} event denied (${label}degraded: Guard unavailable)`;
    io.stderr(`agentkit: ${detail}\n`);
  }
  bestEffortDegradedLog(io.env, io.platform, request, decision);
  return code;
}

export function readStdinLimited(stream: NodeJS.ReadableStream): Promise<{
  buffer: Buffer;
  tooLarge: boolean;
}> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve({ buffer: Buffer.concat(chunks), tooLarge });
    };
    stream.on('data', (chunk: Buffer | string) => {
      if (tooLarge) {
        return;
      }
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += bytes.length;
      if (total > PEEK_MAX_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        stream.resume();
        return;
      }
      chunks.push(bytes);
    });
    stream.on('end', finish);
    stream.on('error', finish);
    stream.on('close', finish);
  });
}

function parseJsonPayload(stdin: Buffer, tooLarge: boolean): unknown {
  if (tooLarge) return undefined;
  try {
    return JSON.parse(stdin.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Core bootstrap logic (injectable I/O for tests; the CLI entry wires real
 * stdin/stdout/require). Returns the process exit code.
 */
export async function runBootstrap(
  argv: readonly string[],
  stdin: Buffer,
  io: BootstrapIo,
  options: { stdinTooLarge?: boolean; table?: Record<string, AdapterFallback> } = {},
): Promise<number> {
  const table = options.table ?? BUILTIN_FALLBACK_TABLE;
  const resolution = resolveClass(argv, table);
  const agentIndex = argv.indexOf('--agent');
  const eventIndex = argv.indexOf('--event');
  const agentArg = agentIndex >= 0 ? (argv[agentIndex + 1] ?? '') : '';
  const eventArg = eventIndex >= 0 ? (argv[eventIndex + 1] ?? '') : '';
  const fallback =
    agentArg.length > 0 && Object.hasOwn(table, agentArg) ? table[agentArg] : undefined;
  const request = { agent: agentArg, event: eventArg };
  const stdinTooLarge = options.stdinTooLarge === true;

  if (resolution.confidence === 'unresolved') {
    // Never require/run main; never parse stdin; no low-risk exception.
    const decision = fallbackDecision(resolution);
    const detail =
      decision.reason === 'unknown-agent'
        ? 'unresolved event classification: unknown agent (denied, unverified)'
        : 'unresolved event classification (denied, unverified)';
    return emitFallback(io, request, decision, fallback, detail);
  }

  const fallbackByFailure = (): number => {
    const decision = fallbackDecision(
      resolution,
      resolution.class === 'gate' && resolution.tool
        ? resolution.lowRiskTools !== undefined || fallback !== undefined
          ? peekToolName(
              parseJsonPayload(stdin, stdinTooLarge),
              fallback?.toolNamePath,
            )
          : { ok: false }
        : undefined,
    );
    return emitFallback(io, request, decision, fallback);
  };

  if (stdinTooLarge && resolution.class === 'gate') {
    // Bounded peek: larger than 16 MB denies without parsing.
    return emitFallback(
      io,
      request,
      fallbackDecision(resolution, { ok: false }),
      fallback,
    );
  }

  try {
    const main = io.requireMain() as {
      runHookMain?: (req: HookMainRequest) => Promise<HookMainResult> | HookMainResult;
    };
    if (main === null || typeof main !== 'object' || typeof main.runHookMain !== 'function') {
      throw new Error('hook main module has no runHookMain export');
    }
    const result = await main.runHookMain({
      agent: agentArg,
      event: eventArg,
      argv: [...argv],
      stdin,
      stdinTooLarge,
    });
    if (
      result === null ||
      typeof result !== 'object' ||
      !Number.isInteger(result.exitCode) ||
      (result.stdout !== undefined && typeof result.stdout !== 'string') ||
      (result.stderr !== undefined && typeof result.stderr !== 'string')
    ) {
      throw new Error('hook main returned an invalid response');
    }
    if (result.stdout !== undefined && result.stdout.length > 0) {
      io.stdout(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
    }
    if (result.stderr !== undefined && result.stderr.length > 0) {
      io.stderr(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
    }
    return result.exitCode;
  } catch {
    return fallbackByFailure();
  }
}

function createRealIo(): BootstrapIo {
  const requireFromHere = createRequire(__filename);
  const mainPath = path.join(__dirname, 'hook-main.cjs');
  return {
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    writeDegradedLog: () => undefined,
    requireMain: () => requireFromHere(mainPath),
    mainPath,
    env: process.env,
    platform: process.platform,
  };
}

async function cliMain(): Promise<void> {
  const io = createRealIo();
  let finished = false;
  const handleFatal = (): void => {
    if (finished) return;
    finished = true;
    // Fatal runtime error outside the guarded path: recompute a safe fallback
    // from the arguments with no stdin peek (fail closed for gate).
    const argv = process.argv.slice(2);
    const resolution = resolveClass(argv, BUILTIN_FALLBACK_TABLE);
    const decision = fallbackDecision(resolution, { ok: false });
    const code = emitFallback(
      io,
      {
        agent: argv[argv.indexOf('--agent') + 1] ?? '',
        event: argv[argv.indexOf('--event') + 1] ?? '',
      },
      decision,
      resolution.reason === 'unknown-agent' ? undefined : BUILTIN_FALLBACK_TABLE[argv[argv.indexOf('--agent') + 1] ?? ''],
    );
    process.exitCode = code;
  };
  process.on('uncaughtException', handleFatal);
  process.on('unhandledRejection', handleFatal);

  const { buffer, tooLarge } = await readStdinLimited(process.stdin);
  try {
    const code = await runBootstrap(process.argv.slice(2), buffer, io, {
      stdinTooLarge: tooLarge,
    });
    finished = true;
    process.exitCode = code;
  } catch {
    handleFatal();
  }
}

if (
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  require.main === module
) {
  void cliMain();
}

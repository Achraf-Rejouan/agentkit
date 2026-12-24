import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash, hmacSha256, sha256Hex, type Hash } from '../../schema/hash.js';
import { redact } from '../../schema/redact.js';
import type { ExecutionContext, ExecParts } from '../../schema/execution.js';
import { executionContextSchema } from '../../schema/execution.js';
import type { ResolvedCheck } from './config.js';

/**
 * Execution context and `execKey` (spec §8.1; ADR-0004 D3/D5).
 *
 * Keyed factors: exactly `ExecParts` — runnerSchema, definition, cwd,
 * toolchain, env, extraInputs, platform. Non-keyed: probed (debug only),
 * timeout, label, profile, volatile TTL, session, agent. Fingerprints are
 * store-local: `env.affects` values and `extraInputs` file digests are
 * HMAC'd with the store salt; presence booleans and empty declarations are
 * unkeyed (so clones without `affects` stay key-equal, spec §15.2).
 */

export const RUNNER_SCHEMA = 1;

export type ToolProbe = (tool: string) => string | undefined;

export interface BuildExecContextOptions {
  check: ResolvedCheck;
  salt: Buffer;
  repoDir: string;
  env?: Record<string, string | undefined>;
  platform?: string;
  probe?: ToolProbe;
  /** Debug-only probe results for tools (NOT keyed, spec §8.1). */
  probed?: Record<string, string>;
  runnerSchema?: number;
  identity?: { username: string; hostname: string };
}

export interface ExecContextResult {
  context: ExecutionContext;
  /** Non-blocking warnings; never echo the offending value (§13.5). */
  warnings: string[];
}

const PROBE_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'TZ', 'CI'] as const;

function probeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PROBE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

/** Default `<tool> --version` probe: first line of stdout (else stderr). */
export const defaultToolProbe: ToolProbe = (tool) => {
  try {
    const result = spawnSync(tool, ['--version'], {
      shell: false,
      encoding: 'utf8',
      timeout: 5000,
      env: probeEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error !== undefined) {
      return undefined;
    }
    const pick = (text: string | null | undefined): string | undefined =>
      text?.split(/\r?\n/).find((line) => line.trim() !== '');
    return pick(result.stdout) ?? pick(result.stderr);
  } catch {
    return undefined;
  }
};

function scrubIdentity(
  text: string,
  identity: { username: string; hostname: string },
): string {
  let output = text;
  if (identity.username.length > 0) {
    output = output.split(identity.username).join('~');
  }
  if (identity.hostname.length > 0) {
    output = output.split(identity.hostname).join('[host]');
  }
  return output;
}

const CREDENTIAL_VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN/,
  /\bgh[pousr]_[A-Za-z0-9]/,
  /\bxox[baprs]-/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]/,
  /\beyJ[A-Za-z0-9_-]{8,}\./,
  /^bearer\s+/i,
  /^[A-Za-z0-9+/=_-]{20,}$/,
];

function looksLikeCredential(value: string): boolean {
  return CREDENTIAL_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function buildDeclaredToolchain(
  check: ResolvedCheck,
  probe: ToolProbe,
  identity: { username: string; hostname: string },
): Record<string, string> {
  const declared: Record<string, string> = {};
  for (const tool of sorted(check.tools)) {
    const raw = probe(tool);
    const firstLine = raw?.split(/\r?\n/)[0] ?? '';
    if (firstLine.trim() === '') {
      declared[tool] = 'missing';
      continue;
    }
    const cleaned = scrubIdentity(redact(firstLine), identity).slice(0, 80);
    declared[tool] = cleaned === '' ? 'missing' : cleaned;
  }
  return declared;
}

function buildEnvFactor(
  check: ResolvedCheck,
  salt: Buffer,
  env: Record<string, string | undefined>,
): { factor: Hash; warnings: string[] } {
  const affects: Record<string, string | null> = {};
  const warnings: string[] = [];
  for (const name of sorted(check.env.affects)) {
    const value = env[name];
    if (value === undefined) {
      affects[name] = null;
      continue;
    }
    affects[name] = hmacSha256(salt, `${name}\0${value}`);
    if (looksLikeCredential(value)) {
      warnings.push(
        `env.affects: value for "${name}" looks like a credential; use env.requires instead (value not stored)`,
      );
    }
  }
  const requires: Record<string, boolean> = {};
  for (const name of sorted(check.env.requires)) {
    requires[name] = env[name] !== undefined;
  }
  return { factor: hash({ affects, requires }), warnings };
}

function buildExtraInputsFactor(check: ResolvedCheck, salt: Buffer, repoDir: string): Hash {
  const entries = sorted(check.inputs).map((input) => {
    try {
      const bytes = readFileSync(path.join(repoDir, input));
      return { path: input, content: hmacSha256(salt, `${input}\0${sha256Hex(bytes)}`) };
    } catch {
      return { path: input, content: null };
    }
  });
  return hash(entries);
}

/** Build the ExecutionContext (and warnings) for one check run. */
export function buildExecContext(options: BuildExecContextOptions): ExecContextResult {
  const { check, salt, repoDir } = options;
  const env = options.env ?? process.env;
  const probe = options.probe ?? defaultToolProbe;
  const identity = options.identity ?? {
    username: os.userInfo().username,
    hostname: os.hostname(),
  };

  const declaredToolchain = buildDeclaredToolchain(check, probe, identity);
  const { factor: envFactor, warnings } = buildEnvFactor(check, salt, env);

  const parts: ExecParts = {
    runnerSchema: options.runnerSchema ?? RUNNER_SCHEMA,
    definition: check.definition,
    cwd: check.cwd,
    toolchain: hash(declaredToolchain),
    env: envFactor,
    extraInputs: buildExtraInputsFactor(check, salt, repoDir),
    platform: options.platform ?? `${process.platform}-${process.arch}`,
  };
  const execKey = hash(parts);

  const context: ExecutionContext = {
    execKey,
    parts,
    declaredToolchain,
    ...(options.probed !== undefined ? { probed: { ...options.probed } } : {}),
  };
  // Pin schema conformance (strict: no extra fields ever reach evidence).
  executionContextSchema.parse(context);
  return { context, warnings };
}

/**
 * Diagnostics projection of an ExecutionContext (spec §8.1: debug/diagnostic
 * output never includes the salt, raw env values, argv or absolute paths).
 */
export function describeExecContext(context: ExecutionContext): string {
  return JSON.stringify({
    execKey: context.execKey,
    parts: context.parts,
    declaredToolchain: context.declaredToolchain,
    ...(context.probed !== undefined ? { probed: context.probed } : {}),
  });
}

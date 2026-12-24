import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { configSchema } from '../../schema/config.js';
import { hash, type Hash } from '../../schema/hash.js';
import type { AgentkitConfig, CheckConfig } from '../../schema/config.js';

/**
 * Config loader and CheckDefinition resolution (spec §9.1, §8.1;
 * ADR-0004 D1/D5).
 *
 * The frozen Zod schema (M0) is applied as-is; engine defaults are layered
 * here at resolve time. The `definition` digest covers the argv template,
 * cwd, flags, env declarations and resolved script bodies — and
 * deliberately NOT `timeoutMs` (spec §8.1 table: timeout is non-keyed).
 */

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface ResolvedCheck {
  id: string;
  run: string[];
  cwd: string;
  on: ('edit' | 'stop' | 'commit')[];
  mutates: boolean;
  tools: string[];
  env: { affects: string[]; requires: string[]; pass: string[] };
  inputs: string[];
  when: { paths: string[] } | null;
  timeoutMs: number;
  volatile: boolean;
  /** Digest of the canonical CheckDefinition (spec §8.1). */
  definition: Hash;
}

export interface ResolvedRequirement {
  checkId: string;
  minCoverage: 'related' | 'module' | 'full';
  allowPartialTree: boolean;
}

export interface ResolvedConfig {
  version: 1;
  profile: 'default' | 'strict';
  checks: ResolvedCheck[];
  requirements: ResolvedRequirement[];
  protectedPaths: string[];
}

export const CONFIG_RELATIVE_PATH = path.posix.join('.agentkit', 'config.yml');

const ENGINE_DEFAULTS = {
  cwd: '.',
  on: ['stop', 'commit'] as const,
  mutates: false,
  volatile: false,
  timeoutMs: 120000,
  tools: [] as const,
  env: { affects: [] as const, requires: [] as const, pass: [] as const },
  inputs: [] as const,
};

const SCRIPT_TOOLS = new Set(['npm', 'pnpm', 'yarn']);
const NPM_LIFECYCLE_SHORTCUTS = new Set(['test', 'start', 'stop', 'restart']);

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function normalizeRelPath(field: string, raw: string): string {
  const posix = raw.replace(/\\/g, '/');
  let value = posix.startsWith('./') ? posix.slice(2) : posix;
  while (value.length > 1 && value.endsWith('/')) {
    value = value.slice(0, -1);
  }
  if (value === '') {
    value = '.';
  }
  if (path.posix.isAbsolute(value) || value === '..' || value.startsWith('../')) {
    throw new ConfigError(`${field} must be repo-relative and inside the repository: ${raw}`);
  }
  return value;
}

/** Which package-manager script does this argv invoke, if any? */
function scriptInvocation(
  run: readonly string[],
): { tool: string; script: string; required: boolean } | undefined {
  const [head, second, third] = run;
  if (head === undefined || !SCRIPT_TOOLS.has(head)) {
    return undefined;
  }
  if (second === undefined || second.startsWith('-')) {
    return undefined;
  }
  if (second === 'run') {
    if (third === undefined || third.startsWith('-')) {
      return undefined;
    }
    return { tool: head, script: third, required: true };
  }
  if (head === 'npm') {
    // npm lifecycle shortcuts (`npm test` ≡ `npm run test`); other npm
    // builtins (`npm install`, …) are invocations, not script references.
    return NPM_LIFECYCLE_SHORTCUTS.has(second)
      ? { tool: head, script: second, required: true }
      : undefined;
  }
  // pnpm/yarn shorthand (`pnpm test`): a script reference only when the
  // manifest declares it; otherwise it is a builtin (`pnpm exec`, …).
  return { tool: head, script: second, required: false };
}

function readScriptBody(repoDir: string, cwd: string, script: string): string | null {
  const candidates = [path.join(repoDir, cwd, 'package.json'), path.join(repoDir, 'package.json')];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    try {
      const raw = JSON.parse(readFileSync(candidate, 'utf8')) as { scripts?: Record<string, unknown> };
      const body = raw.scripts?.[script];
      if (typeof body === 'string') {
        return body;
      }
    } catch {
      // Missing or unreadable manifest: fall through to the next candidate.
    }
  }
  return null;
}

function definitionDigest(
  check: Omit<ResolvedCheck, 'definition' | 'id'>,
  repoDir: string,
): Hash {
  const invocation = scriptInvocation(check.run);
  let scriptBodies: Array<{ script: string; body: string | null }> = [];
  if (invocation !== undefined) {
    const body = readScriptBody(repoDir, check.cwd, invocation.script);
    if (invocation.required || body !== null) {
      scriptBodies = [{ script: invocation.script, body }];
    }
  }
  return hash({
    v: 1,
    run: [...check.run],
    cwd: check.cwd,
    on: sorted(check.on),
    mutates: check.mutates,
    tools: sorted(check.tools),
    env: {
      affects: sorted(check.env.affects),
      requires: sorted(check.env.requires),
      pass: sorted(check.env.pass),
    },
    inputs: sorted(check.inputs),
    when: check.when,
    volatile: check.volatile,
    scriptBodies,
  });
}

function resolveCheck(id: string, raw: CheckConfig, repoDir: string): ResolvedCheck {
  const cwd = normalizeRelPath(`checks.${id}.cwd`, raw.cwd ?? ENGINE_DEFAULTS.cwd);
  const inputs = (raw.inputs ?? [...ENGINE_DEFAULTS.inputs]).map((input) =>
    normalizeRelPath(`checks.${id}.inputs`, input),
  );
  const base: Omit<ResolvedCheck, 'definition' | 'id'> = {
    run: [...raw.run],
    cwd,
    on: [...(raw.on ?? [...ENGINE_DEFAULTS.on])],
    mutates: raw.mutates ?? ENGINE_DEFAULTS.mutates,
    tools: sorted(raw.tools ?? [...ENGINE_DEFAULTS.tools]),
    env: {
      affects: sorted(raw.env?.affects ?? [...ENGINE_DEFAULTS.env.affects]),
      requires: sorted(raw.env?.requires ?? [...ENGINE_DEFAULTS.env.requires]),
      pass: sorted(raw.env?.pass ?? [...ENGINE_DEFAULTS.env.pass]),
    },
    inputs: sorted(inputs),
    when: raw.when ? { paths: [...(raw.when.paths ?? [])] } : null,
    timeoutMs: raw.timeoutMs ?? ENGINE_DEFAULTS.timeoutMs,
    volatile: raw.volatile ?? ENGINE_DEFAULTS.volatile,
  };
  return { id, ...base, definition: definitionDigest(base, repoDir) };
}

function validate(config: unknown): AgentkitConfig {
  const result = configSchema.safeParse(config);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`invalid config: ${issues}`);
  }
  return result.data;
}

/** Validate and resolve a parsed config object against `repoDir`. */
export function resolveConfig(config: unknown, options: { repoDir: string }): ResolvedConfig {
  const parsed = validate(config);
  const checks = Object.entries(parsed.checks ?? {}).map(([id, raw]) =>
    resolveCheck(id, raw, options.repoDir),
  );
  const requirements: ResolvedRequirement[] = (
    parsed.requirements?.completion ?? []
  ).map((requirement) => ({
    checkId: requirement.check,
    minCoverage: requirement.minCoverage,
    allowPartialTree: requirement.allowPartialTree ?? false,
  }));
  return {
    version: 1,
    profile: parsed.profile ?? 'default',
    checks,
    requirements,
    protectedPaths: [...(parsed.protected?.paths ?? [])],
  };
}

/** Read `.agentkit/config.yml` from `repoDir` and resolve it (spec §9.1). */
export function loadConfig(repoDir: string): ResolvedConfig {
  const file = path.join(repoDir, CONFIG_RELATIVE_PATH);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError(`config not found: ${CONFIG_RELATIVE_PATH}`);
    }
    throw new ConfigError(`config unreadable: ${(error as Error).message}`);
  }
  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    throw new ConfigError(`invalid YAML: ${(error as Error).message}`);
  }
  if (document === null || document === undefined) {
    throw new ConfigError('invalid config: document is empty');
  }
  return resolveConfig(document, { repoDir });
}

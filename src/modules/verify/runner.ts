import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { randomHex } from '../../schema/hash.js';
import { redact, sanitizePrivatePaths, stripAnsi } from '../../schema/redact.js';
import type { CheckEvidence, ExecutionContext } from '../../schema/execution.js';
import { checkEvidenceSchema } from '../../schema/execution.js';
import type { JsonValue } from '../../schema/primitives.js';
import { appendRecord } from '../../store/log.js';
import { writeBlob } from '../../store/blob.js';
import { takeSnapshot, type TreeSnapshot } from '../../store/snapshot.js';
import type { StoreLayout } from '../../store/paths.js';
import type { LockContext } from '../../store/lock.js';
import type { ResolvedCheck } from './config.js';
import { buildExecContext, type ToolProbe } from './exec-context.js';
import {
  claimFileFor,
  InflightTimeoutError,
  withInflightClaim,
} from './inflight.js';

/**
 * Verification runner (spec §9.2, §8.2; ADR-0004 D3/D4).
 *
 * Statuses are exactly `passed | failed | skipped | error` with the fixed
 * reason unions; `error` is never collapsed into `skipped` or `passed`.
 * Output is captured with a 1 MB cap; only a redacted, ANSI-stripped,
 * ≤40-line excerpt is persisted as a blob (§13.5: raw stdout/stderr is
 * never stored — sizes, hashes and the excerpt only).
 */

export const OUTPUT_CAP_BYTES = 1024 * 1024;
export const EXCERPT_MAX_LINES = 40;

const BASE_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'TZ', 'CI'] as const;
const CLAIM_STALE_GRACE_MS = 60_000;
const TIMEOUT_TERM_GRACE_MS = 500;

export interface SpawnRequest {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
}

export interface SpawnOutcome {
  exitCode?: number;
  signal?: string | null;
  /** Captured bytes, already capped at OUTPUT_CAP_BYTES by the spawner. */
  output: Buffer;
  /** Total bytes observed before capping. */
  totalBytes: number;
  truncated: boolean;
  timedOut?: boolean;
  /** errno-style code when the process never started (e.g. ENOENT). */
  spawnError?: string;
}

export type SpawnFn = (request: SpawnRequest) => Promise<SpawnOutcome>;

/** Allowlist environment for checks (spec §9.2); `GIT_*` is never passed. */
export function buildChildEnv(
  check: ResolvedCheck,
  source: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  const put = (name: string): void => {
    const value = source[name];
    if (value !== undefined && !name.startsWith('GIT_')) {
      env[name] = value;
    }
  };
  for (const key of BASE_ENV_KEYS) {
    put(key);
  }
  for (const name of check.env.pass) {
    put(name);
  }
  for (const name of check.env.affects) {
    put(name);
  }
  for (const name of check.env.requires) {
    put(name);
  }
  return env;
}

function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

/** Spec §9.1 `when.paths`: does any pattern match any changed path? */
export function matchesWhenPaths(patterns: readonly string[], paths: readonly string[]): boolean {
  return paths.some((changed) => patterns.some((pattern) => globToRegExp(pattern).test(changed)));
}

export interface ExcerptOptions {
  repoRoot?: string;
  homeDir?: string;
}

/**
 * Redacted, ANSI-stripped, path-sanitized, ≤40-line excerpt (spec §9.5,
 * §13.5): repo root → repo-relative, home → `~`, other absolute → `<abs>`.
 */
export function buildExcerpt(output: string, options: ExcerptOptions = {}): string {
  const stripped = stripAnsi(output);
  return redact(sanitizePrivatePaths(stripped, options))
    .split(/\r?\n/)
    .slice(0, EXCERPT_MAX_LINES)
    .join('\n');
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already exited; the group is gone with it (or was never created).
    }
  }
}

/** Default spawner: no shell, own process group, hard timeout, capped output. */
export const spawnProcessGroup: SpawnFn = (request) =>
  new Promise<SpawnOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: SpawnOutcome): void => {
      if (!settled) {
        settled = true;
        resolve(outcome);
      }
    };

    let child: ChildProcess;
    try {
      child = spawn(request.argv[0]!, request.argv.slice(1), {
        cwd: request.cwd,
        env: request.env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({
        spawnError: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN',
        output: Buffer.alloc(0),
        totalBytes: 0,
        truncated: false,
      });
      return;
    }

    const chunks: Buffer[] = [];
    let collected = 0;
    let totalBytes = 0;
    let truncated = false;
    const onChunk = (chunk: Buffer): void => {
      totalBytes += chunk.length;
      if (truncated) {
        return;
      }
      const room = OUTPUT_CAP_BYTES - collected;
      if (chunk.length >= room) {
        if (room > 0) {
          chunks.push(chunk.subarray(0, room));
          collected += room;
        }
        truncated = true;
      } else {
        chunks.push(chunk);
        collected += chunk.length;
      }
    };
    child.stdout?.on('data', onChunk);
    child.stderr?.on('data', onChunk);

    let timedOut = false;
    let termTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        killGroup(child.pid, 'SIGTERM');
        termTimer = setTimeout(() => {
          if (child.pid !== undefined) {
            killGroup(child.pid, 'SIGKILL');
          }
        }, TIMEOUT_TERM_GRACE_MS);
      }
    }, request.timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      if (termTimer !== undefined) {
        clearTimeout(termTimer);
      }
    };

    child.on('error', (error) => {
      cleanup();
      finish({
        spawnError: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN',
        output: Buffer.alloc(0),
        totalBytes,
        truncated,
      });
    });
    child.on('close', (code, signal) => {
      cleanup();
      finish({
        ...(code !== null ? { exitCode: code } : {}),
        ...(signal !== null ? { signal: String(signal) } : {}),
        output: Buffer.concat(chunks),
        totalBytes,
        truncated,
        timedOut,
      });
    });
  });

export interface RunChecksOptions {
  checks: ResolvedCheck[];
  salt: Buffer;
  repoRoot: string;
  layout: StoreLayout;
  repoId: string;
  lockCtx: LockContext;
  session: string;
  tier?: 'edit' | 'stop' | 'commit';
  changedPaths?: string[];
  /** Forced skip (e.g. `policy`: untrusted check set, spec §10.2). */
  forcedSkip?: 'policy' | 'budget';
  env?: Record<string, string | undefined>;
  probe?: ToolProbe;
  spawn?: SpawnFn;
  snapshot?: (repoRoot: string) => TreeSnapshot;
  now?: () => Date;
  attempt?: number;
  maxConcurrent?: number;
  /** §9.4: re-run failures once to detect flakiness (default true). */
  flakyRecheck?: boolean;
}

interface RunOneOptions {
  skipReason?: 'not-applicable' | 'policy' | 'budget';
  /** In-flight wait exhausted: error/timeout without spawning. */
  preFailure?: 'timeout';
}

function identityEqual(a: TreeSnapshot, b: TreeSnapshot): boolean {
  return (
    a.identity.kind === b.identity.kind &&
    a.identity.algo === b.identity.algo &&
    a.identity.oid === b.identity.oid
  );
}

async function runOne(
  check: ResolvedCheck,
  exec: ExecutionContext,
  shared: RunChecksOptions,
  mode: RunOneOptions = {},
): Promise<CheckEvidence> {
  const snapshot = shared.snapshot ?? ((root: string) => takeSnapshot(root));
  const spawnFn = shared.spawn ?? spawnProcessGroup;
  const now = shared.now ?? (() => new Date());
  const attempt = shared.attempt ?? 1;
  const startedAt = now().toISOString();
  const startMs = Date.now();

  const before = snapshot(shared.repoRoot);
  let after = before;
  let outcome: SpawnOutcome | undefined;

  let status: CheckEvidence['status'];
  let reason: CheckEvidence['reason'];

  const pathsSkip =
    shared.changedPaths !== undefined &&
    check.when !== null &&
    check.when.paths.length > 0 &&
    !matchesWhenPaths(check.when.paths, shared.changedPaths);
  const skipReason = mode.skipReason ?? shared.forcedSkip ?? (pathsSkip ? 'not-applicable' : undefined);

  if (skipReason !== undefined) {
    status = 'skipped';
    reason = skipReason;
  } else if (mode.preFailure === 'timeout') {
    status = 'error';
    reason = 'timeout';
  } else if (before.meta.consistency.state === 'unstable') {
    status = 'error';
    reason = 'tree-unstable';
  } else {
    outcome = await spawnFn({
      argv: [...check.run],
      cwd: path.join(shared.repoRoot, check.cwd),
      env: buildChildEnv(check, shared.env ?? process.env),
      timeoutMs: check.timeoutMs,
    });
    after = snapshot(shared.repoRoot);

    if (after.meta.consistency.state === 'unstable') {
      status = 'error';
      reason = 'tree-unstable';
    } else if (outcome.spawnError !== undefined) {
      status = 'error';
      reason = ['ENOENT', 'EACCES', 'EPERM'].includes(outcome.spawnError)
        ? 'tool-missing'
        : 'crash';
    } else if (outcome.timedOut === true) {
      status = 'error';
      reason = 'timeout';
    } else if (outcome.signal !== undefined && outcome.signal !== null && outcome.signal !== '') {
      status = 'error';
      reason = 'crash';
    } else if (outcome.exitCode === 0) {
      status = 'passed';
      reason = undefined;
    } else {
      status = 'failed';
      reason = undefined;
    }
  }

  const sameTree = identityEqual(before, after);
  const stable =
    sameTree &&
    before.meta.consistency.state === 'stable' &&
    after.meta.consistency.state === 'stable';

  let output: CheckEvidence['output'];
  if (outcome !== undefined) {
    let captured = outcome.output;
    let truncated = outcome.truncated;
    if (captured.length > OUTPUT_CAP_BYTES) {
      captured = captured.subarray(0, OUTPUT_CAP_BYTES);
      truncated = true;
    }
    const childEnv = shared.env ?? process.env;
    const excerpt = buildExcerpt(captured.toString('utf8'), {
      repoRoot: shared.repoRoot,
      homeDir: childEnv.HOME ?? os.homedir(),
    });
    const blob = writeBlob(shared.layout, shared.repoId, excerpt);
    output = {
      sha256: blob.$blob,
      bytes: Math.max(outcome.totalBytes, captured.length),
      truncated,
    };
  }

  const evidence: CheckEvidence = {
    v: 1,
    id: `ev-${randomHex(10)}`,
    checkId: check.id,
    attempt,
    status,
    ...(reason !== undefined ? { reason } : {}),
    treeBefore: before,
    treeAfter: after,
    stable,
    mutatedTree: !sameTree,
    exec,
    selection: { method: 'full', paths: [], count: 0 },
    startedAt,
    durationMs: Date.now() - startMs,
    ...(outcome?.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
    ...(outcome?.signal ? { signal: outcome.signal } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(check.volatile ? { volatile: true } : {}),
  };

  // Store exactly the schema-validated, JSON-canonical form (no `undefined`s).
  const stored = JSON.parse(JSON.stringify(evidence)) as CheckEvidence;
  checkEvidenceSchema.parse(stored);
  return stored;
}

async function pool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, () => worker()),
  );
  return results;
}

/**
 * Run every eligible check (tier-filtered) and append one `check.result`
 * evidence record per run. Concurrency ≤ half the cores; an in-flight claim
 * per (check, execKey) prevents duplicate concurrent runs (spec §9.2).
 * Failed checks are re-run once to detect flakiness; differing results mark
 * `flaky: true` on both attempts (spec §9.4).
 */
export async function runChecks(options: RunChecksOptions): Promise<CheckEvidence[]> {
  const tier = options.tier ?? 'stop';
  const eligible = options.checks.filter((check) => check.on.includes(tier));
  const limit = options.maxConcurrent ?? Math.max(1, Math.floor(os.cpus().length / 2));

  const groups = await pool(eligible, limit, async (check): Promise<CheckEvidence[]> => {
    const { context } = buildExecContext({
      check,
      salt: options.salt,
      repoDir: options.repoRoot,
      env: options.env,
      probe: options.probe,
    });

    const pathsSkip =
      options.changedPaths !== undefined &&
      check.when !== null &&
      check.when.paths.length > 0 &&
      !matchesWhenPaths(check.when.paths, options.changedPaths);
    const skipReason =
      options.forcedSkip ?? (pathsSkip ? 'not-applicable' : undefined);

    let first: CheckEvidence;
    if (skipReason !== undefined) {
      first = await runOne(check, context, options, { skipReason });
    } else {
      try {
        first = await withInflightClaim({
          file: claimFileFor(options.layout, options.repoId, check.id, context.execKey),
          maxAgeMs: check.timeoutMs + CLAIM_STALE_GRACE_MS,
          timeoutMs: check.timeoutMs,
          run: () => runOne(check, context, options),
        });
      } catch (error) {
        if (error instanceof InflightTimeoutError) {
          first = await runOne(check, context, options, { preFailure: 'timeout' });
        } else {
          throw error;
        }
      }
    }

    if (
      first.status === 'failed' &&
      first.attempt === 1 &&
      options.flakyRecheck !== false
    ) {
      const second = await runOne(check, context, { ...options, attempt: 2 });
      const differs =
        second.status !== first.status || second.exitCode !== first.exitCode;
      if (differs) {
        first.flaky = true;
        second.flaky = true;
      }
      return [first, second];
    }
    return [first];
  });

  // Append after the flaky pass so `flaky: true` is part of the stored record.
  const all = groups.flat();
  for (const evidence of all) {
    checkEvidenceSchema.parse(evidence);
    await appendRecord(options.layout, options.repoId, options.session, options.lockCtx, {
      type: 'check.result',
      data: evidence as unknown as JsonValue,
    });
  }
  return all;
}

export { claimFileFor } from './inflight.js';

import { appendRecord } from '../../src/store/log.js';
import { takeSnapshot, type TreeSnapshot } from '../../src/store/snapshot.js';
import { hash } from '../../src/schema/hash.js';
import type { JsonValue } from '../../src/schema/primitives.js';
import type {
  CheckEvidence,
  ExecParts,
  ExecutionContext,
} from '../../src/schema/execution.js';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../../src/modules/verify/runner.js';
import type { LogFixture } from './log-helpers.js';

/** Deterministic ExecutionContext with a hash-consistent execKey. */
export function makeExec(parts: Partial<ExecParts> = {}): ExecutionContext {
  const full: ExecParts = {
    runnerSchema: 1,
    definition: hash('definition-default'),
    cwd: '.',
    toolchain: hash('toolchain-default'),
    env: hash('env-default'),
    extraInputs: hash('extra-default'),
    platform: 'linux-x64',
    ...parts,
  };
  return { execKey: hash(full as unknown as JsonValue), parts: full, declaredToolchain: {} };
}

export interface EvidenceSeed {
  checkId?: string;
  status?: CheckEvidence['status'];
  reason?: CheckEvidence['reason'];
  tree?: TreeSnapshot;
  after?: TreeSnapshot;
  exec?: ExecutionContext;
  startedAt?: string;
  selection?: CheckEvidence['selection'];
  stable?: boolean;
  mutatedTree?: boolean;
  volatile?: boolean;
  flaky?: boolean;
  attempt?: number;
  exitCode?: number;
  durationMs?: number;
}

export function makeEvidence(repoRoot: string, seed: EvidenceSeed = {}): CheckEvidence {
  const treeBefore = seed.tree ?? takeSnapshot(repoRoot);
  const treeAfter = seed.after ?? treeBefore;
  const stable = seed.stable ?? true;
  const status = seed.status ?? 'passed';
  const selection = seed.selection ?? { method: 'full' as const, paths: [], count: 0 };
  return {
    v: 1,
    id: `ev-${hash(`${seed.checkId ?? 't'}${seed.startedAt ?? 'now'}${Math.random()}`).slice(10, 24)}`,
    checkId: seed.checkId ?? 't',
    attempt: seed.attempt ?? 1,
    status,
    ...(seed.reason !== undefined ? { reason: seed.reason } : {}),
    treeBefore,
    treeAfter,
    stable,
    mutatedTree: seed.mutatedTree ?? false,
    exec: seed.exec ?? makeExec(),
    selection,
    startedAt: seed.startedAt ?? new Date().toISOString(),
    durationMs: seed.durationMs ?? 5,
    ...(seed.exitCode !== undefined ? { exitCode: seed.exitCode } : {}),
    ...(seed.volatile ? { volatile: true } : {}),
    ...(seed.flaky ? { flaky: true } : {}),
  };
}

export async function appendEvidence(
  fx: LogFixture,
  evidence: CheckEvidence,
  session = 'session',
): Promise<void> {
  await appendRecord(fx.layout, fx.repoId, session, fx.ctx, {
    type: 'check.result',
    data: JSON.parse(JSON.stringify(evidence)) as JsonValue,
  });
}

export interface FakeCall {
  request: SpawnRequest;
  startedAt: number;
  endedAt: number;
}

/** Deterministic fake spawn that records every request with timing. */
export function fakeSpawn(
  impl: (request: SpawnRequest) => Partial<SpawnOutcome> | Promise<Partial<SpawnOutcome>>,
): { fn: SpawnFn; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fn: SpawnFn = async (request) => {
    const startedAt = Date.now();
    const partial = await impl(request);
    const endedAt = Date.now();
    calls.push({ request, startedAt, endedAt });
    return {
      exitCode: 0,
      signal: null,
      output: Buffer.alloc(0),
      totalBytes: 0,
      truncated: false,
      ...partial,
    };
  };
  return { fn, calls };
}

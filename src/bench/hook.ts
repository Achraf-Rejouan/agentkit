import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * Experiment E1 benchmark (`agentkit bench hook`, ADR-0005 D10, spec §17 M3):
 * measures bootstrap cold start (node startup + classification + fallback
 * path) and a full pipeline run. Linux-only, non-gating; results are recorded
 * in docs/benchmarks.md.
 */

export interface HookBenchStats {
  n: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
}

export interface HookBenchResult {
  bootstrapFallback: HookBenchStats;
  fullPipeline: HookBenchStats;
}

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

function stats(samples: number[]): HookBenchStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const pick = (quantile: number): number =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1))] ?? 0;
  const round = (value: number): number => Number(value.toFixed(2));
  return {
    n: sorted.length,
    p50Ms: round(pick(0.5)),
    p95Ms: round(pick(0.95)),
    meanMs: round(sum / sorted.length),
  };
}

function timedSpawn(
  bootstrapPath: string,
  args: string[],
  input: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): number {
  const started = performance.now();
  const result = spawnSync(process.execPath, [bootstrapPath, ...args], {
    cwd,
    env,
    input,
    encoding: 'utf8',
    timeout: 20_000,
  });
  const elapsed = performance.now() - started;
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status === null) {
    throw new Error('hook bench child timed out or was signalled');
  }
  return elapsed;
}

export function runHookBench(options: {
  bootstrapPath: string;
  runs?: number;
}): HookBenchResult {
  if (process.platform !== 'linux') {
    throw new Error('agentkit bench hook is recorded on Linux only');
  }
  const runs = Math.max(1, Math.floor(options.runs ?? 10));
  const base = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
  mkdirSync(base, { recursive: true });
  const sandbox = mkdtempSync(path.join(base, 'agentkit-hook-bench-'));
  try {
    const home = path.join(sandbox, 'home');
    const xdg = path.join(sandbox, 'xdg-state');
    const repo = path.join(sandbox, 'repo');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(xdg, { recursive: true, mode: 0o700 });
    mkdirSync(repo, { recursive: true });
    writeFileSync(path.join(repo, 'README.md'), 'bench\n');
    mkdirSync(path.join(repo, '.agentkit'), { recursive: true });
    writeFileSync(path.join(repo, '.agentkit', 'config.yml'), CONFIG);
    const gitInit = spawnSync('git', ['init', '-q', '-b', 'main'], {
      cwd: repo,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    });
    if (gitInit.status !== 0) {
      throw new Error(`bench git init failed: ${gitInit.stderr ?? ''}`);
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: xdg,
    };
    const fallbackSamples: number[] = [];
    const pipelineSamples: number[] = [];
    const fallbackInput = '{}';
    const pipelineInput = JSON.stringify({
      tool: 'read',
      id: 'call_bench',
      sessionID: 'ses_bench',
      input: { path: 'README.md' },
    });
    for (let index = 0; index < runs; index += 1) {
      fallbackSamples.push(
        timedSpawn(
          options.bootstrapPath,
          ['--agent', 'unknown', '--event', 'bench.unknown'],
          fallbackInput,
          repo,
          env,
        ),
      );
      pipelineSamples.push(
        timedSpawn(
          options.bootstrapPath,
          ['--agent', 'opencode', '--event', 'tool.execute.before', '--class', 'gate'],
          pipelineInput,
          repo,
          env,
        ),
      );
    }
    return {
      bootstrapFallback: stats(fallbackSamples),
      fullPipeline: stats(pipelineSamples),
    };
  } finally {
    try {
      rmSync(sandbox, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

export function formatHookBench(result: HookBenchResult): string[] {
  return [
    `bench hook (n=${result.bootstrapFallback.n}):`,
    `  bootstrap fallback: p50=${result.bootstrapFallback.p50Ms}ms p95=${result.bootstrapFallback.p95Ms}ms mean=${result.bootstrapFallback.meanMs}ms`,
    `  full pipeline: p50=${result.fullPipeline.p50Ms}ms p95=${result.fullPipeline.p95Ms}ms mean=${result.fullPipeline.meanMs}ms`,
  ];
}

#!/usr/bin/env node
// M1 Store benchmarks (Linux only, non-gating; results in docs/benchmarks.md).
// Run after `pnpm build`: node scripts/benchmark.mjs
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, platform, release, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { realFsOps } from '../dist/store/fsops.js';
import { acquireLock, releaseLock } from '../dist/store/lock.js';
import { ensureRepoDirs, createLayout } from '../dist/store/paths.js';
import { createRealReaders } from '../dist/store/process.js';
import { buildLogRecord, serializeLogLine } from '../dist/store/record.js';
import { takeSnapshot } from '../dist/store/snapshot.js';
import { verifyStream } from '../dist/store/verify.js';

if (platform() !== 'linux') {
  console.error('benchmarks are recorded on Linux only');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpBase = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
mkdirSync(tmpBase, { recursive: true });
const work = mkdtempSync(path.join(tmpBase, 'agentkit-bench-'));

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    n: sorted.length,
    meanMs: Number((sum / sorted.length).toFixed(2)),
    medianMs: Number(pick(0.5).toFixed(2)),
    p95Ms: Number(pick(0.95).toFixed(2)),
    minMs: Number(sorted[0].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function timeMs(fn) {
  const start = performance.now();
  const result = fn();
  return { ms: performance.now() - start, result };
}

function git(cwd, args) {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=AgentKit Benchmark',
      '-c',
      'user.email=benchmark@example.invalid',
      ...args,
    ],
    { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe' },
  );
}

const results = {
  environment: {
    platform: `${platform()} ${release()}`,
    node: process.version,
    cpu: cpus()[0]?.model ?? 'unknown',
    at: new Date().toISOString(),
  },
  snapshots: {},
  verifyStream: {},
  lock: {},
};

try {
  // 1) Snapshot of this repository (worktree-raw).
  for (let i = 0; i < 2; i += 1) {
    takeSnapshot(repoRoot, { kind: 'worktree-raw' });
  }
  const thisRepo = [];
  let thisRepoOid = '';
  for (let i = 0; i < 5; i += 1) {
    const { ms, result } = timeMs(() => takeSnapshot(repoRoot, { kind: 'worktree-raw' }));
    thisRepo.push(ms);
    thisRepoOid = result.identity.oid;
  }
  results.snapshots.thisRepo = {
    ...stats(thisRepo),
    oid: thisRepoOid,
  };

  // 2) Synthetic 10k-file repository.
  const synthetic = path.join(work, 'synthetic');
  mkdirSync(synthetic, { recursive: true });
  git(synthetic, ['init', '-q', '-b', 'main']);
  for (let dir = 0; dir < 100; dir += 1) {
    const dirPath = path.join(synthetic, `d${String(dir).padStart(3, '0')}`);
    mkdirSync(dirPath);
    for (let file = 0; file < 100; file += 1) {
      writeFileSync(
        path.join(dirPath, `f${String(file).padStart(3, '0')}.txt`),
        `file ${dir}/${file}\n`,
      );
    }
  }
  git(synthetic, ['add', '-A']);
  git(synthetic, ['commit', '-q', '-m', 'synthetic 10k']);
  takeSnapshot(synthetic, { kind: 'worktree-raw' });
  const syntheticSamples = [];
  let syntheticOid = '';
  let syntheticTracked = 0;
  for (let i = 0; i < 3; i += 1) {
    const { ms, result } = timeMs(() => takeSnapshot(synthetic, { kind: 'worktree-raw' }));
    syntheticSamples.push(ms);
    syntheticOid = result.identity.oid;
    syntheticTracked = result.meta.selection.trackedCount;
  }
  results.snapshots.synthetic10k = {
    trackedCount: syntheticTracked,
    ...stats(syntheticSamples),
    oid: syntheticOid,
  };

  // 3) verifyStream cold vs warm on a 100k-record stream.
  const stateRoot = path.join(work, 'state');
  const layout = createLayout(stateRoot);
  const repoId = '0123456789abcdef';
  ensureRepoDirs(layout, repoId);
  const recordCount = 100_000;
  const lines = [];
  let prev = 'genesis';
  for (let seq = 0; seq < recordCount; seq += 1) {
    const record = buildLogRecord({
      stream: 'bench',
      seq,
      ts: new Date(1_700_000_000_000 + seq).toISOString(),
      prev,
      type: 'event',
      data: { n: seq },
    });
    lines.push(serializeLogLine(record));
    prev = record.hash;
  }
  const streamFile = layout.streamPath(repoId, 'bench');
  writeFileSync(streamFile, Buffer.concat(lines));
  const bytes = lines.reduce((acc, line) => acc + line.length, 0);
  const cold = timeMs(() => verifyStream(layout, repoId, 'bench'));
  const warmSamples = [];
  let warmResumed;
  for (let i = 0; i < 3; i += 1) {
    const { ms, result } = timeMs(() => verifyStream(layout, repoId, 'bench'));
    warmSamples.push(ms);
    warmResumed = result.resumedFromSeq;
  }
  results.verifyStream = {
    recordCount,
    bytes,
    coldMs: Number(cold.ms.toFixed(2)),
    coldState: cold.result.state,
    warm: stats(warmSamples),
    warmState: 'verified',
    warmResumedFromSeq: warmResumed,
  };

  // 4) Uncontended lock acquire + release latency.
  const lockStateRoot = path.join(work, 'lock-state');
  const lockLayout = createLayout(lockStateRoot);
  ensureRepoDirs(lockLayout, repoId);
  const lockCtx = {
    stateRoot: lockStateRoot,
    fs: realFsOps,
    readers: createRealReaders(),
    timeoutMs: 5000,
  };
  const base = lockLayout.streamBase(repoId, 'bench');
  for (let i = 0; i < 10; i += 1) {
    const handle = await acquireLock(base, lockCtx);
    await releaseLock(handle, lockCtx);
  }
  const acquireSamples = [];
  for (let i = 0; i < 200; i += 1) {
    const started = performance.now();
    const handle = await acquireLock(base, lockCtx);
    acquireSamples.push(performance.now() - started);
    await releaseLock(handle, lockCtx);
  }
  results.lock = {
    samples: acquireSamples.length,
    acquireMs: stats(acquireSamples),
  };
} finally {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

console.log(JSON.stringify(results, null, 2));

import { describe, expect, it } from 'vitest';
import { makeTempRepo } from '../helpers/harness.js';
import { takeSnapshot, type TreeSnapshot } from '../../src/store/snapshot.js';
import {
  evaluateReuse,
  firstFailure,
  type EvidenceCandidate,
  type ReuseParams,
} from '../../src/modules/verify/reuse.js';
import { makeEvidence, makeExec } from '../helpers/verify-helpers.js';
import type { Requirement } from '../../src/schema/execution.js';
import type { ExecParts } from '../../src/schema/execution.js';

const REQUIREMENT: Requirement = {
  checkId: 't',
  minCoverage: 'full',
  allowPartialTree: false,
};

function fixtureRepo(prefix: string, files: Record<string, string> = { 'src/a.ts': 'export const a = 1;\n' }): {
  repoRoot: string;
  subject: TreeSnapshot;
} {
  const repoRoot = makeTempRepo(prefix, { files });
  return { repoRoot, subject: takeSnapshot(repoRoot) };
}

function candidateFor(
  repoRoot: string,
  seed: Parameters<typeof makeEvidence>[1] = {},
  integrity: EvidenceCandidate['integrity'] = { ok: true, anchor: 'chain-only' },
): EvidenceCandidate {
  return {
    evidence: makeEvidence(repoRoot, seed),
    stream: 'session',
    seq: 1,
    integrity,
  };
}

function evaluate(params: Partial<ReuseParams> & { candidate?: EvidenceCandidate }): ReturnType<typeof evaluateReuse> {
  const { repoRoot, subject } = fixtureRepo('reuse-p-');
  return evaluateReuse({
    requirement: REQUIREMENT,
    subject,
    currentExec: makeExec(),
    ...params,
    ...(params.candidate !== undefined
      ? {}
      : { candidate: candidateFor(repoRoot, { status: 'passed' }) }),
  } as ReuseParams);
}

describe('reuse verdict layers (spec §8.3, §15.2 "Validity and gate")', () => {
  it('M2-VG-1a: each keyed factor change flips reuse (exec-mismatch naming the parts)', () => {
    const { repoRoot } = fixtureRepo('reuse-keyed-');
    const base = makeExec();
    const keyed: (keyof ExecParts)[] = [
      'runnerSchema',
      'definition',
      'cwd',
      'toolchain',
      'env',
      'extraInputs',
      'platform',
    ];

    for (const key of keyed) {
      const changed = { ...base.parts, [key]: key === 'platform' ? 'darwin-arm64' : hashOf(key) };
      const current = makeExec(changed);
      const verdict = evaluateReuse({
        candidate: candidateFor(repoRoot, { status: 'passed', exec: base }),
        requirement: REQUIREMENT,
        subject: takeSnapshot(repoRoot),
        currentExec: current,
      });
      expect(verdict.compatibility.ok, key).toBe(false);
      if (!verdict.compatibility.ok) {
        expect(verdict.compatibility.reason, key).toBe('exec-mismatch');
        expect(verdict.compatibility.parts, key).toContain(key);
      }
      expect(firstFailure(verdict)?.layer, key).toBe('compatibility');
    }
  });

  it('M2-VG-1b: each non-keyed factor leaves reuse intact (timeout, session, timing, repo location)', () => {
    const { repoRoot, subject } = fixtureRepo('reuse-nonkeyed-');
    const exec = makeExec();
    const variants: EvidenceSeedVariant[] = [
      { startedAt: new Date(Date.now() - 60_000).toISOString(), durationMs: 99_999 },
      { attempt: 7 },
      { selection: { method: 'full', paths: ['src/a.ts'], count: 1 } },
      { exitCode: 0 },
    ];

    for (const variant of variants) {
      const verdict = evaluateReuse({
        candidate: candidateFor(repoRoot, { status: 'passed', exec, ...variant }),
        requirement: REQUIREMENT,
        subject,
        currentExec: exec,
      });
      expect(verdict.integrity.ok).toBe(true);
      expect(verdict.compatibility.ok).toBe(true);
      expect(verdict.acceptability.ok).toBe(true);
    }

    // Repo location: a separate clone with identical content shares the
    // subject identity, so evidence recorded there is still compatible.
    const clone = makeTempRepo('reuse-clone-', { files: { 'src/a.ts': 'export const a = 1;\n' } });
    const cloneSubject = takeSnapshot(clone);
    expect(cloneSubject.identity).toEqual(subject.identity);
    const verdict = evaluateReuse({
      candidate: candidateFor(clone, { status: 'passed', exec }),
      requirement: REQUIREMENT,
      subject,
      currentExec: exec,
    });
    expect(verdict.compatibility.ok).toBe(true);
    expect(verdict.acceptability.ok).toBe(true);
  });

  it('M2-VG-2b: error evidence is never reused (quality no-verdict)', () => {
    const verdict = evaluate({
      candidate: candidateFor(fixtureRepo('reuse-err-').repoRoot, {
        status: 'error',
        reason: 'timeout',
      }),
    });
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'no-verdict',
    });
    expect(firstFailure(verdict)?.layer).toBe('quality');
  });

  it('M2-VG-2b: skipped evidence is never reused (quality no-verdict)', () => {
    const verdict = evaluate({
      candidate: candidateFor(fixtureRepo('reuse-skip-').repoRoot, {
        status: 'skipped',
        reason: 'not-applicable',
      }),
    });
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'no-verdict',
    });
  });

  it('M2-VG-2c: a fresh failed result is reused — policy failed, not missing', () => {
    const verdict = evaluate({
      candidate: candidateFor(fixtureRepo('reuse-fail-').repoRoot, {
        status: 'failed',
        exitCode: 1,
      }),
    });
    expect(verdict.integrity.ok).toBe(true);
    expect(verdict.compatibility.ok).toBe(true);
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'failed',
    });
    expect(firstFailure(verdict)).toEqual({ layer: 'policy', reason: 'failed' });
  });

  it('M2-VG-2f: an unstable snapshot fails quality (unstable-snapshot)', () => {
    const { repoRoot } = fixtureRepo('reuse-unstable-');
    const verdict = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed', stable: false }),
      requirement: REQUIREMENT,
      subject: takeSnapshot(repoRoot),
      currentExec: makeExec(),
    });
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'unstable-snapshot',
    });
  });

  it('M2-VG-2f: a forked log fails integrity (log-forked) — first failure reported', () => {
    const { repoRoot } = fixtureRepo('reuse-fork-');
    const verdict = evaluateReuse({
      candidate: candidateFor(
        repoRoot,
        { status: 'passed' },
        { ok: false, reason: 'log-forked' },
      ),
      requirement: REQUIREMENT,
      subject: takeSnapshot(repoRoot),
      currentExec: makeExec(),
    });
    expect(verdict.integrity).toEqual({ ok: false, reason: 'log-forked' });
    expect(firstFailure(verdict)?.layer).toBe('integrity');
  });

  it('an invalid record fails integrity (record-invalid) with no usable verdict', () => {
    const { repoRoot, subject } = fixtureRepo('reuse-invalid-');
    const verdict = evaluateReuse({
      candidate: {
        evidence: undefined,
        stream: 'session',
        seq: 4,
        integrity: { ok: true, anchor: 'chain-only' },
      },
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
    });
    expect(verdict.integrity).toEqual({ ok: false, reason: 'record-invalid' });
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'no-verdict',
    });
    expect(firstFailure(verdict)?.layer).toBe('integrity');
    void repoRoot;
  });

  it('M2-VG-2g: first failure reported in fixed layer order (integrity → compatibility → quality → policy)', () => {
    const { repoRoot, subject } = fixtureRepo('reuse-order-');
    const badExec = makeExec({ platform: 'darwin-arm64' });

    // integrity + quality: integrity wins.
    const a = evaluateReuse({
      candidate: candidateFor(
        repoRoot,
        { status: 'error', reason: 'crash', stable: false },
        { ok: false, reason: 'log-corrupt' },
      ),
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
    });
    expect(firstFailure(a)).toEqual({ layer: 'integrity', reason: 'log-corrupt' });

    // compatibility + policy: compatibility wins.
    const b = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'failed', exitCode: 1, exec: badExec }),
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
    });
    expect(firstFailure(b)?.layer).toBe('compatibility');

    // quality + policy: quality wins.
    const c = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'error', reason: 'timeout', exec: makeExec() }),
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
    });
    expect(firstFailure(c)).toEqual({ layer: 'quality', reason: 'no-verdict' });
    void badExec;
  });

  it('M2-VG-2j: volatile evidence expires after the TTL (default 10 minutes)', () => {
    const { repoRoot, subject } = fixtureRepo('reuse-volatile-');
    const exec = makeExec();
    const now = new Date('2026-12-24T12:00:00.000Z');

    const fresh = evaluateReuse({
      candidate: candidateFor(repoRoot, {
        status: 'passed',
        exec,
        volatile: true,
        startedAt: '2026-12-24T11:55:00.000Z',
      }),
      requirement: REQUIREMENT,
      subject,
      currentExec: exec,
      now,
    });
    expect(fresh.acceptability.ok).toBe(true);

    const expired = evaluateReuse({
      candidate: candidateFor(repoRoot, {
        status: 'passed',
        exec,
        volatile: true,
        startedAt: '2026-12-24T11:45:00.000Z',
      }),
      requirement: REQUIREMENT,
      subject,
      currentExec: exec,
      now,
    });
    expect(expired.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'volatile-expired',
    });
  });

  it('M2-VG-2k: partial tree fails policy unless allowPartialTree; sparse always fails; unmerged fails quality', () => {
    const { repoRoot } = fixtureRepo('reuse-partial-');
    const exec = makeExec();

    const partialSubject: TreeSnapshot = {
      ...takeSnapshot(repoRoot),
      meta: {
        ...takeSnapshot(repoRoot).meta,
        coverage: {
          ...takeSnapshot(repoRoot).meta.coverage,
          partialPaths: ['.gitattributes'],
        },
      },
    };
    const strict = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed', exec }),
      requirement: REQUIREMENT,
      subject: partialSubject,
      currentExec: exec,
    });
    expect(strict.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'partial-tree',
    });

    const allowed = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed', exec }),
      requirement: { ...REQUIREMENT, allowPartialTree: true },
      subject: partialSubject,
      currentExec: exec,
    });
    expect(allowed.acceptability.ok).toBe(true);

    const base = takeSnapshot(repoRoot);
    const sparseSubject: TreeSnapshot = {
      ...base,
      meta: { ...base.meta, coverage: { ...base.meta.coverage, sparse: true } },
    };
    const sparse = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed', exec }),
      requirement: { ...REQUIREMENT, allowPartialTree: true },
      subject: sparseSubject,
      currentExec: exec,
    });
    expect(sparse.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'sparse-checkout',
    });

    const conflictedSubject: TreeSnapshot = {
      ...base,
      meta: { ...base.meta, flags: { ...base.meta.flags, conflicted: true } },
    };
    const conflicted = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed', exec }),
      requirement: REQUIREMENT,
      subject: conflictedSubject,
      currentExec: exec,
    });
    expect(conflicted.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'unmerged-paths',
    });
  });

  it('M2-VG-2e: fixer (mutates:true) evidence never satisfies — policy missing', () => {
    const { repoRoot, subject } = fixtureRepo('reuse-fixer-');
    const verdict = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed' }),
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
      checkMutates: true,
    });
    expect(verdict.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'missing',
    });
    expect(firstFailure(verdict)?.layer).toBe('policy');
  });

  it('no candidate at all is policy missing', () => {
    const { subject } = fixtureRepo('reuse-none-');
    const verdict = evaluateReuse({
      candidate: undefined,
      requirement: REQUIREMENT,
      subject,
      currentExec: makeExec(),
    });
    expect(verdict).toEqual({
      integrity: { ok: true, anchor: 'chain-only' },
      compatibility: { ok: true },
      acceptability: { ok: false, category: 'policy', reason: 'missing' },
    });
  });

  it('a stale tree fails compatibility (stale-tree) without naming parts', () => {
    const { repoRoot } = fixtureRepo('reuse-stale-a-');
    const other = makeTempRepo('reuse-stale-b-', { files: { 'README.md': 'different\n' } });
    const verdict = evaluateReuse({
      candidate: candidateFor(repoRoot, { status: 'passed' }),
      requirement: REQUIREMENT,
      subject: takeSnapshot(other),
      currentExec: makeExec(),
    });
    expect(verdict.compatibility).toEqual({ ok: false, reason: 'stale-tree' });
    expect(firstFailure(verdict)?.layer).toBe('compatibility');
  });
});

interface EvidenceSeedVariant {
  startedAt?: string;
  durationMs?: number;
  attempt?: number;
  selection?: { method: 'full'; paths: string[]; count: number };
  exitCode?: number;
}

function hashOf(seed: string): string {
  // Any distinct digest is enough to model a changed keyed factor.
  return `sha256:${seed.padEnd(64, '0').slice(0, 64)}`;
}

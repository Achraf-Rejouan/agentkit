import { describe, expect, it } from 'vitest';
import { makeLogFixture, type LogFixture } from '../helpers/log-helpers.js';
import { makeTempRepo } from '../helpers/harness.js';
import { takeSnapshot, type TreeSnapshot } from '../../src/store/snapshot.js';
import { createSalt } from '../../src/store/paths.js';
import { hash } from '../../src/schema/hash.js';
import type { GateResult } from '../../src/schema/execution.js';
import { resolveConfig } from '../../src/modules/verify/config.js';
import {
  deriveLoopState,
  MAX_BLOCKS_DEFAULT,
  unsatisfiedSetOf,
} from '../../src/modules/verify/loop.js';
import { verifyGate } from '../../src/modules/verify/gate.js';
import { runChecks } from '../../src/modules/verify/runner.js';
import { fakeSpawn, makeEvidence } from '../helpers/verify-helpers.js';

function gateFor(
  subject: TreeSnapshot,
  set: string[],
  verdict: GateResult['verdict'],
): GateResult {
  const items: GateResult['items'] = {};
  for (const id of set) {
    items[id] = {
      integrity: { ok: true, anchor: 'chain-only' },
      compatibility: { ok: true },
      acceptability:
        verdict === 'satisfied'
          ? { ok: true }
          : { ok: false, category: 'policy', reason: 'failed' },
      evidenceId: `ev-${id}`,
    };
  }
  return {
    subject,
    policyDigest: hash('policy'),
    requirementsDigest: hash('requirements'),
    items,
    verdict,
  };
}

describe('loop control from verified streams (spec §9.4, §15.2 "Validity and gate")', () => {
  it('M2-VG-2l: maxBlocks derived from the log — block at most maxBlocks times per (session, subject, requirement set)', () => {
    const repoRoot = makeTempRepo('loop-blocks-', { files: { 'README.md': '# x\n' } });
    const subject = takeSnapshot(repoRoot);
    const set = ['typecheck', 'unit'];

    const one = deriveLoopState([gateFor(subject, set, 'unsatisfied')], {
      subjectOid: subject.identity.oid,
      unsatisfiedSet: set,
    });
    expect(one.blocks).toBe(1);
    expect(one.maxBlocks).toBe(MAX_BLOCKS_DEFAULT);
    expect(one.block).toBe(true);

    const two = deriveLoopState(
      [gateFor(subject, set, 'unsatisfied'), gateFor(subject, set, 'unsatisfied')],
      { subjectOid: subject.identity.oid, unsatisfiedSet: set },
    );
    expect(two.blocks).toBe(2);
    expect(two.block).toBe(false);
    expect(two.label).toBe('UNVERIFIED');

    const otherTree = deriveLoopState(
      [gateFor(subject, set, 'unsatisfied'), gateFor(subject, set, 'unsatisfied')],
      { subjectOid: hash('different-tree'), unsatisfiedSet: set },
    );
    expect(otherTree.blocks).toBe(0);
    expect(otherTree.block).toBe(true);

    const otherSet = deriveLoopState(
      [gateFor(subject, set, 'unsatisfied'), gateFor(subject, set, 'unsatisfied')],
      { subjectOid: subject.identity.oid, unsatisfiedSet: ['typecheck'] },
    );
    expect(otherSet.blocks).toBe(0);

    const satisfiedGates = deriveLoopState([gateFor(subject, set, 'satisfied')], {
      subjectOid: subject.identity.oid,
      unsatisfiedSet: set,
    });
    expect(satisfiedGates.blocks).toBe(0);

    // A custom maxBlocks is respected.
    const custom = deriveLoopState(
      [gateFor(subject, set, 'unsatisfied'), gateFor(subject, set, 'unsatisfied')],
      { subjectOid: subject.identity.oid, unsatisfiedSet: set, maxBlocks: 3 },
    );
    expect(custom.block).toBe(true);
  });

  it('M2-VG-2l: event.continuation false stops blocking (UNRESOLVED label)', () => {
    const repoRoot = makeTempRepo('loop-cont-', { files: { 'README.md': '# x\n' } });
    const subject = takeSnapshot(repoRoot);
    const state = deriveLoopState([], {
      subjectOid: subject.identity.oid,
      unsatisfiedSet: ['t'],
      continuation: false,
    });
    expect(state.block).toBe(false);
    expect(state.label).toBe('UNRESOLVED');
  });

  it('unsatisfiedSetOf extracts the failing requirement set deterministically', () => {
    const repoRoot = makeTempRepo('loop-set-', { files: { 'README.md': '# x\n' } });
    const subject = takeSnapshot(repoRoot);
    const gate = gateFor(subject, ['b', 'a'], 'unsatisfied');
    expect(unsatisfiedSetOf(gate)).toEqual(['a', 'b']);
    expect(unsatisfiedSetOf(gateFor(subject, ['b', 'a'], 'satisfied'))).toEqual([]);
  });

  it('M2-VG-2l: identical failing results on an unchanged tree are reused, not re-run', async () => {
    const fx: LogFixture = makeLogFixture('loop-reuse-');
    const repoRoot = makeTempRepo('loop-reuse-repo-', { files: { 'src/a.ts': 'export const a = 1;\n' } });
    const salt = createSalt(fx.layout, fx.repoId);
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 1 }));
    const config = resolveConfig(
      {
        version: 1,
        checks: { t: { run: ['node', '-e', 'process.exit(1)'] } },
        requirements: { completion: [{ check: 't', minCoverage: 'full' }] },
      },
      { repoDir: repoRoot },
    );

    const base = {
      layout: fx.layout,
      repoId: fx.repoId,
      session: 'session',
      lockCtx: fx.ctx,
      config,
      subject: takeSnapshot(repoRoot),
      salt,
      repoRoot,
      spawn: fn,
      tier: 'stop' as const,
    };

    const first = await verifyGate(base);
    expect(first.ran).toEqual(['t']);
    expect(first.gate.verdict).toBe('unsatisfied');
    // attempt 1 + one flakiness re-run, both identical → not flaky.
    expect(calls).toHaveLength(2);

    const second = await verifyGate(base);
    expect(second.ran).toEqual([]);
    expect(second.reused).toEqual(['t']);
    expect(calls).toHaveLength(2); // nothing re-spawned
    expect(second.gate.verdict).toBe('unsatisfied');
  }, 20000);

  it('M2-VG-2l: a failed check is re-run once; differing results mark flaky:true and do not block', async () => {
    const fx = makeLogFixture('loop-flaky-');
    const repoRoot = makeTempRepo('loop-flaky-repo-', { files: { 'src/a.ts': 'export const a = 1;\n' } });
    const salt = createSalt(fx.layout, fx.repoId);
    const { fn, calls } = fakeSpawn(() =>
      calls.length === 0 ? { exitCode: 3 } : { exitCode: 0 },
    );
    const config = resolveConfig(
      { version: 1, checks: { t: { run: ['node', '-e', 'process.exit(3)'] } } },
      { repoDir: repoRoot },
    );

    const evidence = await runChecks({
      checks: config.checks,
      salt,
      repoRoot,
      layout: fx.layout,
      repoId: fx.repoId,
      lockCtx: fx.ctx,
      session: 'session',
      spawn: fn,
      tier: 'stop',
    });

    expect(calls).toHaveLength(2); // re-run once, no more
    expect(evidence).toHaveLength(2);
    expect(evidence[0]!.status).toBe('failed');
    expect(evidence[1]!.status).toBe('passed'); // differing result
    expect(evidence[0]!.flaky).toBe(true);
    expect(evidence[1]!.flaky).toBe(true);

    // Flaky evidence never blocks: the gate finds no reusable non-flaky result.
    const subject = takeSnapshot(repoRoot);
    const { computeGate } = await import('../../src/modules/verify/gate.js');
    const gate = computeGate({
      subject,
      requirements: [{ checkId: 't', minCoverage: 'full', allowPartialTree: false }],
      profile: 'default',
      candidates: evidence.map((item, index) => ({
        evidence: item,
        stream: 'session',
        seq: index + 1,
        integrity: { ok: true, anchor: 'chain-only' as const },
      })),
      contexts: {
        t: { exec: evidence[1]!.exec, mutates: false },
      },
    });
    expect(gate.verdict).toBe('unverified'); // never unsatisfied → does not block
    expect(gate.items.t!.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'missing',
    });

    // Sanity: an identical re-run would NOT be flaky (both failed, same code).
    const stableFailure = makeEvidence(repoRoot, { status: 'failed', exitCode: 1 });
    expect(stableFailure.flaky).toBeUndefined();
  }, 20000);
});

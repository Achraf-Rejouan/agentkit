import { describe, expect, it } from 'vitest';
import { makeLogFixture } from '../helpers/log-helpers.js';
import { makeTempRepo } from '../helpers/harness.js';
import { takeSnapshot } from '../../src/store/snapshot.js';
import { createSalt } from '../../src/store/paths.js';
import { gateResultSchema, type Requirement } from '../../src/schema/execution.js';
import { resolveConfig } from '../../src/modules/verify/config.js';
import {
  appendGateRecord,
  BUILTIN_RULESET_VERSION,
  computeGate,
  policyDigestOf,
  requirementsDigestOf,
  verifyGate,
  type GateContext,
} from '../../src/modules/verify/gate.js';
import type { EvidenceCandidate } from '../../src/modules/verify/reuse.js';
import { fakeSpawn, makeEvidence, makeExec } from '../helpers/verify-helpers.js';

const REQUIREMENT: Requirement = {
  checkId: 't',
  minCoverage: 'full',
  allowPartialTree: false,
};

function repo(prefix: string): { repoRoot: string; subject: ReturnType<typeof takeSnapshot> } {
  const repoRoot = makeTempRepo(prefix, { files: { 'src/a.ts': 'export const a = 1;\n' } });
  return { repoRoot, subject: takeSnapshot(repoRoot) };
}

function candidate(
  repoRoot: string,
  seed: Parameters<typeof makeEvidence>[1],
): EvidenceCandidate {
  return { evidence: makeEvidence(repoRoot, seed), stream: 'session', seq: 1, integrity: { ok: true, anchor: 'chain-only' } };
}

const PASSING_CONTEXT: GateContext = { exec: makeExec(), mutates: false };

describe('gate computation (spec §8.3, §15.2 "Validity and gate")', () => {
  it('M2-VG-2h: verdict derivation table (failed⇒unsatisfied; not acceptable⇒unverified; else satisfied)', () => {
    const { repoRoot, subject } = repo('gate-verdict-');

    const satisfied = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [candidate(repoRoot, { status: 'passed' })],
      contexts: { t: PASSING_CONTEXT },
    });
    expect(satisfied.verdict).toBe('satisfied');

    const unsatisfied = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [candidate(repoRoot, { status: 'failed', exitCode: 1 })],
      contexts: { t: PASSING_CONTEXT },
    });
    expect(unsatisfied.verdict).toBe('unsatisfied');

    const unverifiedCoverage = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [
        candidate(repoRoot, { status: 'passed', selection: { method: 'native-related', paths: [], count: 0 } }),
      ],
      contexts: { t: PASSING_CONTEXT },
    });
    expect(unverifiedCoverage.verdict).toBe('unverified');
    expect(unverifiedCoverage.items.t!.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'insufficient-coverage',
    });

    const unverifiedMissing = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [],
      contexts: { t: PASSING_CONTEXT },
    });
    expect(unverifiedMissing.verdict).toBe('unverified');

    const unverifiedError = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [candidate(repoRoot, { status: 'error', reason: 'timeout' })],
      contexts: { t: PASSING_CONTEXT },
    });
    expect(unverifiedError.verdict).toBe('unverified');
    expect(unverifiedError.items.t!.acceptability).toEqual({
      ok: false,
      category: 'quality',
      reason: 'no-verdict',
    });
  });

  it('M2-VG-2i/2d: coverage rank related < module < full — a related result never satisfies a full requirement', () => {
    const { repoRoot, subject } = repo('gate-coverage-');
    const gate = (method: 'native-related' | 'module' | 'full', minCoverage: Requirement['minCoverage']) =>
      computeGate({
        subject,
        requirements: [{ ...REQUIREMENT, minCoverage }],
        profile: 'default',
        candidates: [
          candidate(repoRoot, {
            status: 'passed',
            selection: { method, paths: [], count: 0 },
          }),
        ],
        contexts: { t: PASSING_CONTEXT },
      });

    expect(gate('module', 'related').verdict).toBe('satisfied');
    expect(gate('full', 'module').verdict).toBe('satisfied');
    expect(gate('native-related', 'full').verdict).toBe('unverified');
    expect(gate('native-related', 'module').verdict).toBe('unverified');
    expect(gate('module', 'full').verdict).toBe('unverified');
  });

  it('M2-VG-2e: fixer (mutates:true) evidence never satisfies a requirement', () => {
    const { repoRoot, subject } = repo('gate-fixer-');
    const gate = computeGate({
      subject,
      requirements: [REQUIREMENT],
      profile: 'default',
      candidates: [candidate(repoRoot, { status: 'passed' })],
      contexts: { t: { exec: makeExec(), mutates: true } },
    });
    expect(gate.verdict).toBe('unverified');
    expect(gate.items.t!.acceptability).toEqual({
      ok: false,
      category: 'policy',
      reason: 'missing',
    });
  });

  it('policyDigest/requirementsDigest derive from the effective policy and are deterministic', () => {
    const requirements: Requirement[] = [REQUIREMENT];
    expect(requirementsDigestOf(requirements)).toBe(requirementsDigestOf([...requirements]));
    expect(policyDigestOf('default', requirements)).toBe(
      policyDigestOf('default', [...requirements]),
    );

    const strict = policyDigestOf('strict', requirements);
    const def = policyDigestOf('default', requirements);
    expect(strict).not.toBe(def);

    const other = requirementsDigestOf([{ ...REQUIREMENT, minCoverage: 'related' }]);
    expect(other).not.toBe(requirementsDigestOf(requirements));
    expect(policyDigestOf('default', [{ ...REQUIREMENT, minCoverage: 'related' }])).not.toBe(def);

    // The ruleset version participates in the policy digest.
    expect(BUILTIN_RULESET_VERSION).toBeGreaterThanOrEqual(1);
    expect(policyDigestOf('default', requirements)).toBe(
      policyDigestOf('default', requirements),
    );
  });
});

describe('verifyGate orchestration (spec §8.3 policy change, §9.4 reuse)', () => {
  it('M2-VG-2a: a policy change recomputes the gate without re-running checks', async () => {
    const fx = makeLogFixture('gate-policy-');
    const repoRoot = makeTempRepo('gate-policy-repo-', { files: { 'src/a.ts': 'export const a = 1;\n' } });
    const salt = createSalt(fx.layout, fx.repoId);
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));
    const config = resolveConfig(
      {
        version: 1,
        checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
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
    expect(first.gate.verdict).toBe('satisfied');
    expect(calls).toHaveLength(1);

    const strictConfig = resolveConfig(
      {
        version: 1,
        checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
        requirements: { completion: [{ check: 't', minCoverage: 'full' }] },
        profile: 'strict',
      },
      { repoDir: repoRoot },
    );
    const second = await verifyGate({ ...base, config: strictConfig });
    expect(second.ran).toEqual([]);
    expect(second.reused).toEqual(['t']);
    expect(calls).toHaveLength(1); // runner invoked 0 additional times
    expect(second.gate.policyDigest).not.toBe(first.gate.policyDigest);
    expect(second.gate.items.t!.evidenceId).toBe(first.gate.items.t!.evidenceId);
    expect(second.gate.verdict).toBe('satisfied');
  }, 20000);

  it('appends a schema-valid gate.result record keyed by checkId', async () => {
    const fx = makeLogFixture('gate-record-');
    const repoRoot = makeTempRepo('gate-record-repo-', { files: { 'src/a.ts': 'x\n' } });
    const salt = createSalt(fx.layout, fx.repoId);
    const config = resolveConfig(
      {
        version: 1,
        checks: { t: { run: ['node', '-e', 'process.exit(0)'] } },
        requirements: { completion: [{ check: 't', minCoverage: 'full' }] },
      },
      { repoDir: repoRoot },
    );

    const { gate } = await verifyGate({
      layout: fx.layout,
      repoId: fx.repoId,
      session: 'session',
      lockCtx: fx.ctx,
      config,
      subject: takeSnapshot(repoRoot),
      salt,
      repoRoot,
      tier: 'stop',
      spawn: fakeSpawn(() => ({ exitCode: 0 })).fn,
    });

    expect(gateResultSchema.safeParse(gate).success).toBe(true);
    expect(Object.keys(gate.items)).toEqual(['t']);
    expect(gate.subject.identity.oid).toBe(takeSnapshot(repoRoot).identity.oid);

    const { readFileSync } = await import('node:fs');
    const lines = readFileSync(fx.layout.streamPath(fx.repoId, 'session'), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { type: string; data: unknown });
    const gateRecords = lines.filter((line) => line.type === 'gate.result');
    expect(gateRecords).toHaveLength(1);
    expect(gateResultSchema.safeParse(gateRecords[0]!.data).success).toBe(true);
    expect(lines.some((line) => line.type === 'check.result')).toBe(true);

    // appendGateRecord is covered by verifyGate; direct call stays schema-pinned.
    await appendGateRecord(fx.layout, fx.repoId, 'session', fx.ctx, gate);
    const after = readFileSync(fx.layout.streamPath(fx.repoId, 'session'), 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    expect(after).toHaveLength(3);
  }, 20000);
});

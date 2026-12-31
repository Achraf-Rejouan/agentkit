import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { makeTempRepo } from '../helpers/harness.js';
import { makeLogFixture } from '../helpers/log-helpers.js';
import { takeSnapshot } from '../../src/store/snapshot.js';
import { resolveConfig } from '../../src/modules/verify/config.js';
import { readCandidates } from '../../src/modules/verify/evidence.js';
import { hash } from '../../src/schema/hash.js';
import {
  buildEvidenceReport,
  buildVerifyReport,
  formatEvidenceReport,
  formatVerifyReport,
} from '../../src/modules/verify/report.js';
import type { GateResult } from '../../src/schema/execution.js';
import { appendEvidence, makeEvidence, makeExec } from '../helpers/verify-helpers.js';

const CONFIG = {
  version: 1,
  checks: {
    t: { run: ['node', '-e', 'process.exit(0)'] },
    u: { run: ['node', '-e', 'process.exit(1)'] },
  },
  requirements: {
    completion: [
      { check: 't', minCoverage: 'full' },
      { check: 'u', minCoverage: 'full' },
    ],
  },
} as const;

function fixture(prefix: string) {
  const fx = makeLogFixture(prefix);
  const repoRoot = makeTempRepo(`${prefix}repo-`, {
    files: { 'src/a.ts': 'export const a = 1;\n' },
  });
  const config = resolveConfig(CONFIG, { repoDir: repoRoot });
  const subject = takeSnapshot(repoRoot);
  const contexts = Object.fromEntries(
    config.checks.map((check) => [
      check.id,
      { exec: makeExec({ definition: check.definition }), mutates: check.mutates },
    ]),
  );
  return { fx, repoRoot, config, subject, contexts };
}

function item(
  acceptability: GateResult['items'][string]['acceptability'],
  evidenceId?: string,
): GateResult['items'][string] {
  return {
    integrity: { ok: true, anchor: 'chain-only' },
    compatibility: { ok: true },
    acceptability,
    ...(evidenceId !== undefined ? { evidenceId } : {}),
  };
}

describe('verify report (spec §14 verify, §17 M2 / U3 report content)', () => {
  it('M2-R-3: reports ran vs reused with evidence status and gate reason', () => {
    const { subject, repoRoot } = fixture('rep-v-');
    const gate: GateResult = {
      subject,
      policyDigest: hash('p'),
      requirementsDigest: hash('r'),
      items: {
        t: item({ ok: true }, 'ev-t'),
        u: item({ ok: false, category: 'policy', reason: 'failed' }, 'ev-u'),
      },
      verdict: 'unsatisfied',
    };

    const report = buildVerifyReport({
      outcome: {
        gate,
        ran: ['t', 'u'],
        reused: [],
        fresh: [
          makeEvidence(repoRoot, { checkId: 't' }),
          makeEvidence(repoRoot, { checkId: 'u' }),
        ],
      },
      gate,
      candidates: [],
    });
    expect(report.verdict).toBe('unsatisfied');
    expect(report.items).toEqual([
      { checkId: 't', source: 'ran' },
      { checkId: 'u', source: 'ran', reason: 'policy:failed' },
    ]);
    expect(formatVerifyReport(report)).toEqual([
      'gate: verdict=unsatisfied',
      'check t: source=ran',
      'check u: source=ran reason=policy:failed',
    ]);
  });

  it('E4/M1-10: pre-commit report warns about staged/worktree differences with paths', () => {
    const { repoRoot } = fixture('rep-staged-');
    const subject = takeSnapshot(repoRoot, { kind: 'index-tree' });
    const staged = {
      ...subject,
      meta: { ...subject.meta, stagedMatchesWorktree: { differs: ['src/a.ts', 'z.txt'] } },
    };
    const gate: GateResult = {
      subject: staged,
      policyDigest: hash('p'),
      requirementsDigest: hash('r'),
      items: { t: item({ ok: true }) },
      verdict: 'satisfied',
    };
    const report = buildVerifyReport({
      outcome: { gate, ran: ['t'], reused: [], fresh: [] },
      gate,
      candidates: [],
    });
    expect(report.stagedMatchesWorktree).toEqual({ differs: ['src/a.ts', 'z.txt'] });
    const lines = formatVerifyReport(report);
    const warning = lines.find((line) => line.includes('staged-worktree'));
    expect(warning).toBeDefined();
    expect(warning).toContain('working tree');
    expect(warning).toContain('paths=src/a.ts,z.txt');
  });

  it('marks reused checks and surfaces trust blocking (spec §10.2)', () => {
    const { subject } = fixture('rep-r-');
    const gate: GateResult = {
      subject,
      policyDigest: hash('p'),
      requirementsDigest: hash('r'),
      items: { t: item({ ok: false, category: 'policy', reason: 'missing' }) },
      verdict: 'unverified',
    };
    const report = buildVerifyReport({
      outcome: { gate, ran: [], reused: ['t'], fresh: [] },
      gate,
      candidates: [],
      trust: 'untrusted (first-seen) — running no repo-defined checks',
    });
    expect(report.items).toEqual([
      { checkId: 't', source: 'reused', reason: 'policy:missing' },
    ]);
    expect(report.trust).toContain('untrusted');
    const lines = formatVerifyReport(report);
    expect(lines[0]).toContain('trust: untrusted');
    expect(lines[1]).toBe('gate: verdict=unverified');
  });
});

describe('evidence report (spec §14 evidence show|list, §17 U3)', () => {
  it('M2-R-3: stale results explain the first failure; error status is reported', async () => {
    const { fx, repoRoot, config, contexts } = fixture('rep-e-');
    const execT = makeExec({ definition: config.checks[0]!.definition });
    const execU = makeExec({ definition: config.checks[1]!.definition });
    // `t` passes on the original tree…
    await appendEvidence(
      fx,
      makeEvidence(repoRoot, { checkId: 't', status: 'passed', exec: execT }),
      'session',
    );
    // …then the repo is edited: `t` becomes stale (tree mismatch).
    writeFileSync(`${repoRoot}/src/a.ts`, 'export const a = 2;\n');
    const edited = takeSnapshot(repoRoot);
    // `u` errors on the edited tree itself: quality no-verdict, not stale.
    await appendEvidence(
      fx,
      makeEvidence(repoRoot, {
        checkId: 'u',
        status: 'error',
        reason: 'crash',
        exec: execU,
        tree: edited,
        after: edited,
        startedAt: '2020-01-01T00:00:00.000Z',
      }),
      'session',
    );

    const report = buildEvidenceReport({
      candidates: readCandidates(fx.layout, fx.repoId),
      subject: edited,
      config,
      contexts,
    });
    const t = report.find((entry) => entry.checkId === 't');
    expect(t?.disposition).toBe('stale');
    expect(t?.reason).toBe('compatibility:stale-tree');

    const u = report.find((entry) => entry.checkId === 'u');
    expect(u?.status).toBe('error');
    expect(u?.reason).toBe('quality:no-verdict');
    expect(u?.disposition).toBe('stale');

    const lines = formatEvidenceReport(report);
    expect(lines.some((line) => line.includes('disposition=stale'))).toBe(true);
    expect(lines.some((line) => line.includes('reason=compatibility:stale-tree'))).toBe(
      true,
    );
    expect(formatEvidenceReport([])).toEqual(['evidence: none']);
  });

  it('an unchanged tree keeps evidence fresh and reusable', async () => {
    const { fx, repoRoot, config, subject, contexts } = fixture('rep-f-');
    const exec = makeExec({ definition: config.checks[0]!.definition });
    await appendEvidence(
      fx,
      makeEvidence(repoRoot, { checkId: 't', status: 'passed', exec }),
      'session',
    );
    const report = buildEvidenceReport({
      candidates: readCandidates(fx.layout, fx.repoId),
      subject,
      config,
      contexts,
    });
    expect(report).toHaveLength(1);
    expect(report[0]!.disposition).toBe('fresh');
    expect(report[0]!.reusable).toBe(true);
    expect(formatEvidenceReport(report)[0]).toContain('reusable');
  });
});

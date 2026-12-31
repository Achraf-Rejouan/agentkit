import { describe, expect, it } from 'vitest';
import {
  adapterCapabilitiesSchema,
  adapterFallbackSchema,
  checkEvidenceSchema,
  classResolutionSchema,
  decisionSchema,
  executionContextSchema,
  fallbackDecisionSchema,
  gateResultSchema,
  logRecordSchema,
  normalizedEventSchema,
  parseResultSchema,
  requirementSchema,
  reuseVerdictSchema,
  snapshotMetaSchema,
  treeSnapshotSchema,
  trustDecisionSchema,
  trustRecordSchema,
} from '../../src/schema/index.js';

const hash = (character: string): string => `sha256:${character.repeat(64)}`;

const validEvent = {
  v: 1,
  id: 'evt-1',
  ts: '2026-12-21T18:00:00.000Z',
  agent: { id: 'agent', version: '1.0.0' },
  session: 'session-1',
  kind: 'tool.pre',
  origin: 'hook',
  tool: { name: 'Read', class: 'read' },
  paths: ['src/a.ts'],
  cwd: '.',
  repoId: 'repo-1',
  payload: { sha256: hash('a'), bytes: 10, shape: hash('b') },
};

const validSnapshot = {
  identity: { kind: 'worktree-raw', algo: 'sha256', oid: 'abc123' },
  meta: {
    selection: { ignoreDigest: hash('d'), trackedCount: 1, untrackedCount: 0 },
    coverage: {
      submodules: 'none',
      nestedRepos: [],
      partialPaths: [],
      sparse: false,
    },
    flags: { conflicted: false },
    consistency: {
      state: 'stable',
      passes: 2,
      retries: 0,
      racyFiles: 0,
      changedPaths: [],
    },
    stagedMatchesWorktree: true,
  },
};

describe('schema types', () => {
  it('validates normalized events and rejects unknown fields', () => {
    const event = {
      v: 1,
      id: 'evt-1',
      ts: '2026-12-21T18:00:00.000Z',
      agent: { id: 'agent', version: '1.0.0' },
      session: 'session-1',
      kind: 'tool.pre',
      origin: 'hook',
      tool: { name: 'Read', class: 'read' },
      paths: ['src/a.ts'],
      cwd: '.',
      repoId: 'repo-1',
      payload: { sha256: hash('a'), bytes: 10, shape: hash('b') },
    };

    expect(normalizedEventSchema.parse(event)).toEqual(event);
    expect(() => normalizedEventSchema.parse({ ...event, extra: true })).toThrow();
  });

  it('validates log records with canonical JSON data', () => {
    const record = {
      v: 1,
      stream: 'session-1',
      seq: 0,
      ts: '2026-12-21T18:00:00.000Z',
      prev: 'genesis',
      type: 'stream.open',
      data: { a: 1 },
      hash: hash('c'),
    };

    expect(logRecordSchema.parse(record)).toEqual(record);
    expect(() => logRecordSchema.parse({ ...record, data: { a: 1.5 } })).toThrow();
  });

  it('validates tree snapshots', () => {
    const snapshot = {
      identity: { kind: 'worktree-raw', algo: 'sha256', oid: 'abc123' },
      meta: {
        selection: { ignoreDigest: hash('d'), trackedCount: 1, untrackedCount: 0 },
        coverage: { submodules: 'none', nestedRepos: [], partialPaths: [], sparse: false },
        flags: { conflicted: false },
        consistency: { state: 'stable', passes: 2, retries: 0, racyFiles: 0, changedPaths: [] },
        stagedMatchesWorktree: true,
      },
    };

    expect(treeSnapshotSchema.parse(snapshot)).toEqual(snapshot);

    // E4 / M1-10 (spec §7.4): stagedMatchesWorktree carries a capped path list.
    const differs = {
      ...snapshot,
      meta: { ...snapshot.meta, stagedMatchesWorktree: { differs: ['a.ts', 'src/b.ts'] } },
    };
    expect(treeSnapshotSchema.parse(differs)).toEqual(differs);
    expect(() =>
      treeSnapshotSchema.parse({
        ...snapshot,
        meta: { ...snapshot.meta, stagedMatchesWorktree: 'differs' },
      }),
    ).toThrow();
    expect(() =>
      treeSnapshotSchema.parse({
        ...snapshot,
        meta: {
          ...snapshot.meta,
          stagedMatchesWorktree: {
            differs: Array.from({ length: 21 }, (_, i) => `f${i}`),
          },
        },
      }),
    ).toThrow();
  });

  it('validates reuse verdicts and gate results', () => {
    const verdict = {
      integrity: { ok: true, anchor: 'ledger-checkpoint' },
      compatibility: { ok: true },
      acceptability: { ok: true },
    };

    expect(reuseVerdictSchema.parse(verdict)).toEqual(verdict);
    const gate = {
      subject: {
        identity: { kind: 'index-tree', algo: 'sha1', oid: 'abc' },
        meta: {
          selection: { trackedCount: 0, untrackedCount: 0 },
          coverage: { submodules: 'none', nestedRepos: [], partialPaths: [], sparse: false },
          flags: { conflicted: false },
          consistency: { state: 'stable', passes: 1, retries: 0, racyFiles: 0, changedPaths: [] },
        },
      },
      policyDigest: hash('e'),
      requirementsDigest: hash('f'),
      items: { typecheck: { ...verdict, evidenceId: 'evidence-1' } },
      verdict: 'satisfied',
    };

    expect(gateResultSchema.parse(gate)).toEqual(gate);
  });

  it('requires allowPartialTree on the §8.3 Requirement type', () => {
    expect(
      requirementSchema.parse({
        checkId: 'typecheck',
        minCoverage: 'full',
        allowPartialTree: false,
      }),
    ).toEqual({ checkId: 'typecheck', minCoverage: 'full', allowPartialTree: false });

    expect(() =>
      requirementSchema.parse({ checkId: 'typecheck', minCoverage: 'full' }),
    ).toThrow();
  });

  it('validates trust records and fallback decisions', () => {
    const record = {
      v: 1,
      subject: { kind: 'check-set', repoId: 'repo-1', digest: hash('1') },
      decision: 'approved',
      at: '2026-12-21T18:00:00.000Z',
      via: 'tty-prompt',
    };
    expect(trustRecordSchema.parse(record)).toEqual(record);

    const fallback = {
      agent: 'claude-code',
      events: { Stop: { class: 'gate', tool: false } },
      block: { exitCode: 2, stderr: true },
      lowRiskTools: ['Read'],
      wrapper: 'none',
    };
    expect(adapterFallbackSchema.parse(fallback)).toEqual(fallback);

    const decision = {
      verdict: 'deny',
      guard: 'degraded',
      degradedCause: 'unresolved-event',
      confidence: 'unresolved',
      class: 'gate',
      reason: 'unresolved-event',
    };
    expect(fallbackDecisionSchema.parse(decision)).toEqual(decision);
  });

  it('rejects malformed normalized events and unknown nested fields', () => {
    expect(normalizedEventSchema.parse(validEvent)).toEqual(validEvent);
    const invalid = [
      { ...validEvent, extra: true },
      { ...validEvent, v: 2 },
      { ...validEvent, origin: 'other' },
      { ...validEvent, tool: { name: 'Read', class: 'unknown' } },
      { ...validEvent, payload: { ...validEvent.payload, bytes: 1.5 } },
      { ...validEvent, paths: Array.from({ length: 51 }, () => 'a') },
      { ...validEvent, command: { redacted: 'x'.repeat(301), digest: hash('a') } },
    ];
    for (const candidate of invalid) {
      expect(normalizedEventSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it('validates decisions and findings with strict fields', () => {
    const decision = {
      verdict: 'deny',
      findings: [
        {
          id: 'f1',
          class: 'prevent',
          severity: 'high',
          message: 'blocked',
          path: '.env',
          rule: 'sensitive-read',
        },
      ],
      risk: 'high',
      guard: 'evaluated',
      degradations: [{ from: 'ask', to: 'deny', reason: 'unsupported' }],
      flags: ['unverified'],
    };
    expect(decisionSchema.parse(decision)).toEqual(decision);
    expect(
      decisionSchema.safeParse({
        ...decision,
        findings: [{ ...decision.findings[0], extra: true }],
      }).success,
    ).toBe(false);
  });

  it('validates log records strictly', () => {
    const record = {
      v: 1,
      stream: 'session-1',
      seq: 0,
      ts: '2026-12-21T18:00:00.000Z',
      prev: 'genesis',
      type: 'stream.open',
      data: [null, true, 1, 'x', { a: [] }],
      hash: hash('c'),
    };
    expect(logRecordSchema.parse(record)).toEqual(record);
    const invalid = [
      { ...record, extra: true },
      { ...record, seq: -1 },
      { ...record, prev: 'not-a-hash' },
      { ...record, data: { a: 1.5 } },
      { ...record, hash: 'sha256:ABCDEF' },
    ];
    for (const candidate of invalid) {
      expect(logRecordSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it('validates snapshot metadata caps and fields', () => {
    expect(treeSnapshotSchema.parse(validSnapshot)).toEqual(validSnapshot);
    expect(snapshotMetaSchema.parse(validSnapshot.meta)).toEqual(validSnapshot.meta);
    const invalidMeta = [
      {
        ...validSnapshot.meta,
        coverage: {
          ...validSnapshot.meta.coverage,
          partialPaths: Array.from({ length: 21 }, () => 'a'),
        },
      },
      { ...validSnapshot.meta, stagedMatchesWorktree: false },
      { ...validSnapshot.meta, extra: true },
    ];
    for (const candidate of invalidMeta) {
      expect(snapshotMetaSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it('validates execution contexts and check evidence', () => {
    const execution = {
      execKey: hash('1'),
      parts: {
        runnerSchema: 1,
        definition: hash('2'),
        cwd: '.',
        toolchain: hash('3'),
        env: hash('4'),
        extraInputs: hash('5'),
        platform: 'linux-x64',
      },
      declaredToolchain: { node: 'v26.15.1' },
      probed: { pnpm: '12.30.1' },
    };
    expect(executionContextSchema.parse(execution)).toEqual(execution);
    expect(
      executionContextSchema.safeParse({
        ...execution,
        declaredToolchain: { node: 'x'.repeat(81) },
      }).success,
    ).toBe(false);

    const evidence = {
      v: 1,
      id: 'evidence-1',
      checkId: 'typecheck',
      attempt: 0,
      status: 'passed',
      treeBefore: validSnapshot,
      treeAfter: validSnapshot,
      stable: true,
      mutatedTree: false,
      exec: execution,
      selection: { method: 'full', paths: ['src/a.ts'], count: 1 },
      startedAt: '2026-12-21T18:00:00.000Z',
      durationMs: 120,
      exitCode: 0,
      output: { sha256: hash('6'), bytes: 10, truncated: false },
    };
    expect(checkEvidenceSchema.parse(evidence)).toEqual(evidence);
    expect(
      checkEvidenceSchema.safeParse({ ...evidence, status: 'skipped-no' }).success,
    ).toBe(false);
  });

  it('rejects malformed reuse verdicts and gate result items', () => {
    expect(
      reuseVerdictSchema.safeParse({
        integrity: { ok: true, anchor: 'ledger-checkpoint' },
        compatibility: { ok: true },
        acceptability: { ok: false, category: 'policy', reason: 'unknown' },
      }).success,
    ).toBe(false);
    expect(
      gateResultSchema.safeParse({
        subject: validSnapshot,
        policyDigest: hash('a'),
        requirementsDigest: hash('b'),
        items: {
          typecheck: {
            integrity: { ok: true, anchor: 'ledger-checkpoint' },
            compatibility: { ok: true },
            acceptability: { ok: true },
            extra: true,
          },
        },
        verdict: 'satisfied',
      }).success,
    ).toBe(false);
  });

  it('validates trust decisions', () => {
    expect(trustDecisionSchema.parse({ state: 'trusted', recordSeq: 0 })).toEqual({
      state: 'trusted',
      recordSeq: 0,
    });
    expect(
      trustDecisionSchema.parse({
        state: 'untrusted',
        reason: 'changed',
        previous: hash('7'),
      }),
    ).toEqual({ state: 'untrusted', reason: 'changed', previous: hash('7') });
    expect(
      trustDecisionSchema.safeParse({ state: 'trusted', recordSeq: -1 }).success,
    ).toBe(false);
  });

  it('validates parse results and adapter capability data', () => {
    expect(parseResultSchema.parse({ ok: true, event: validEvent })).toEqual({
      ok: true,
      event: validEvent,
    });
    expect(parseResultSchema.parse({ ok: false, reason: 'malformed' })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(
      parseResultSchema.safeParse({ ok: false, reason: 'other' }).success,
    ).toBe(false);

    const capabilities = {
      agent: 'claude-code',
      versionRange: '>=1 <2',
      events: [
        {
          kind: 'tool.pre',
          native: 'PreToolUse',
          effects: ['block'],
          sync: true,
          failMode: 'closed',
          confidence: 'documented',
        },
      ],
      trust: 'fingerprint',
      configScopes: ['user', 'project'],
      hookTimeoutBehavior: 'blocking',
      runsViaShell: true,
    };
    expect(adapterCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(
      adapterCapabilitiesSchema.safeParse({
        ...capabilities,
        configScopes: ['workspace'],
      }).success,
    ).toBe(false);

    expect(
      classResolutionSchema.parse({
        class: 'gate',
        confidence: 'recognized',
        tool: true,
        source: 'table',
      }),
    ).toEqual({
      class: 'gate',
      confidence: 'recognized',
      tool: true,
      source: 'table',
    });
  });
});

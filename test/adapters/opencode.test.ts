import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPENCODE_OBSERVED_VERSION,
  opencodeCapabilities,
} from '../../src/adapters/opencode/capabilities.js';
import { opencodeFallback } from '../../src/adapters/opencode/fallback.js';
import { parseOpenCode, respondOpenCode } from '../../src/adapters/opencode/parse.js';
import type { AdapterEnv, ParseCtx } from '../../src/schema/adapters.js';
import type { Decision, NormalizedEvent } from '../../src/schema/index.js';

/**
 * M3-AD-1/2/3/4/10 (spec §11.2, §11.5, §15.2 "Adapters"): fixture parse and
 * respond per event/verdict; unknown fields under ext; malformed never
 * throws; newer payload extra/missing fields parse safely; honest
 * capabilities from recorder probes.
 */

const fixtureRoot = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  'fixtures',
  'opencode',
  'v2.6.6',
);

const ctx: ParseCtx = {
  agent: { id: 'opencode', version: '2.6.6' },
  repoDir: '/workspace/app',
  repoId: 'repo-fixture',
  defaultSession: 'ses_default',
  now: () => new Date('2026-12-28T16:00:00.000Z'),
};

interface CaseFixture {
  raw: Record<string, unknown>;
  expected: { ok: true; event: NormalizedEvent };
  responses: Record<'allow' | 'ask' | 'deny', { exitCode: number; stdout?: string; stderr?: string }>;
}

function loadCases(): Record<string, CaseFixture> {
  return JSON.parse(readFileSync(path.join(fixtureRoot, 'cases.json'), 'utf8')) as Record<
    string,
    CaseFixture
  >;
}

function decision(verdict: Decision['verdict']): Decision {
  return {
    verdict,
    findings: [],
    risk: 'low',
    guard: 'evaluated',
    degradations: [],
    flags: [],
  };
}

describe('opencode adapter', () => {
  it('parse each recorded fixture per event kind; respond per verdict (allow/ask/deny)', () => {
    const cases = loadCases();
    for (const [name, fixture] of Object.entries(cases)) {
      const parsed = parseOpenCode(fixture.raw, ctx);
      expect(parsed, name).toEqual(fixture.expected);
      if (!parsed.ok) throw new Error('expected parse ok');
      const event = parsed.event;

      // Event-kind expectations from the V2 probe recording.
      if (name.startsWith('tool-before-')) {
        expect(event.kind, name).toBe('tool.pre');
        expect(event.origin).toBe('hook');
        expect(event.tool?.name).toBe(name.replace('tool-before-', ''));
      } else if (name.startsWith('tool-after-')) {
        expect(event.kind, name).toBe('tool.post');
        expect(event.result?.ok).toBe(true);
        const toolName = name.replace('tool-after-', '');
        expect(event.tool?.name).toBe(toolName);
        if (toolName === 'edit' || toolName === 'write') {
          expect(event.paths).toEqual(['notes.md']);
        }
        if (toolName === 'read') {
          expect(event.paths).toEqual(['README.md']);
        }
        if (toolName === 'shell') {
          expect(event.command?.redacted).toBe('<command>');
          expect(event.command?.digest).toMatch(/^sha256:/);
          expect(event.result?.exitCode).toBe(0);
        }
      } else if (name === 'idle') {
        expect(event.kind).toBe('turn.end');
        expect(event.tool).toBeUndefined();
      }

      for (const verdict of ['allow', 'ask', 'deny'] as const) {
        const response = respondOpenCode(decision(verdict), ctx);
        expect(response, `${name}:${verdict}`).toEqual(fixture.responses[verdict]);
      }
      expect(respondOpenCode(decision('deny'), ctx).exitCode).toBe(2);
      expect(respondOpenCode(decision('allow'), ctx).exitCode).toBe(0);
      expect(respondOpenCode(decision('ask'), ctx).exitCode).toBe(0);
      const json = JSON.parse(respondOpenCode(decision('deny'), ctx).stdout!.trim()) as {
        verdict: string;
      };
      expect(json.verdict).toBe('deny');
    }
  });

  it('unknown fields preserved under ext', () => {
    const raw = {
      tool: 'read',
      sessionID: 'ses_1',
      id: 'call_1',
      input: { path: 'src/a.ts' },
      futureField: { nested: [1, 2, 3] },
      anotherOne: 'kept',
    };
    const parsed = parseOpenCode(raw, ctx);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.event.ext).toEqual({
      opencode: { futureField: { nested: [1, 2, 3] }, anotherOne: 'kept' },
    });
    const stream = parseOpenCode(
      { id: 'evt_1', type: 'session.created', data: { sessionID: 'ses_1' }, newTop: 7 },
      ctx,
    );
    expect(stream.ok).toBe(true);
    if (stream.ok) {
      expect(stream.event.ext).toEqual({ opencode: { newTop: 7 } });
    }
  });

  it('malformed payloads never throw', () => {
    const hostile: unknown[] = [
      null,
      undefined,
      42,
      'not json',
      [],
      {},
      { tool: 123 },
      { status: 'completed' },
      { type: 'unknown.event', data: {} },
      new Proxy({}, { ownKeys: () => { throw new Error('boom'); } }),
    ];
    for (const raw of hostile) {
      let result: ReturnType<typeof parseOpenCode> | undefined;
      expect(() => {
        result = parseOpenCode(raw, ctx);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
    }
    expect(parseOpenCode([], ctx)).toEqual({ ok: false, reason: 'malformed' });
    expect(parseOpenCode({ type: 'unknown.event', data: {} }, ctx)).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('newer-version payload with extra or missing fields parses safely', () => {
    const newer = parseOpenCode(
      {
        tool: 'read',
        sessionID: 'ses_new',
        id: 'call_new',
        input: { path: 'src/new.ts', newInputOption: true },
        newTopLevel: { v: 2 },
      },
      ctx,
    );
    expect(newer.ok).toBe(true);
    if (newer.ok) {
      expect(newer.event.tool).toEqual({ name: 'read', class: 'read' });
      expect(newer.event.ext).toEqual({ opencode: { newTopLevel: { v: 2 } } });
    }
    const sparse = parseOpenCode({ tool: 'shell', sessionID: 'ses_sparse' }, ctx);
    expect(sparse.ok).toBe(true);
    if (sparse.ok) {
      expect(sparse.event.kind).toBe('tool.pre');
      expect(sparse.event.session).toBe('ses_sparse');
      expect(sparse.event.tool?.class).toBe('shell');
    }
    const idleSparse = parseOpenCode({ sessionID: 'ses_sparse', background: [] }, ctx);
    expect(idleSparse.ok).toBe(true);
    expect(parseOpenCode({ id: 'e', type: 'session.future', data: {} }, ctx)).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('capabilities: observed only for recorder-proved events, everything else assumed; pre-tool configured until verified (M4)', async () => {
    const baseEnv: AdapterEnv = {
      homeDir: '/home/test',
      repoDir: '/repo',
      env: {},
      platform: 'linux',
      agentVersion: OPENCODE_OBSERVED_VERSION,
    };
    const observed = await opencodeCapabilities(baseEnv);
    expect(observed.agent).toBe('opencode');
    expect(observed.versionRange).toBe('2.6.6');
    expect(observed.configScopes).toEqual(['user', 'project']);
    expect(observed.runsViaShell).toBe(false);
    const pre = observed.events.find((event) => event.kind === 'tool.pre');
    expect(pre).toMatchObject({
      native: 'tool.execute.before',
      confidence: 'observed',
      effects: ['block'],
      sync: true,
      failMode: 'closed',
    });
    expect(pre?.verified).toBeUndefined();
    const byNative = new Map(observed.events.map((event) => [event.native, event]));
    expect(byNative.get('tool.execute.after')).toMatchObject({
      kind: 'tool.post',
      confidence: 'observed',
      effects: ['inject-context'],
    });
    expect(byNative.get('experimental.idle')).toMatchObject({
      kind: 'turn.end',
      confidence: 'observed',
      effects: ['feedback-retry'],
    });
    expect(byNative.get('session.created')).toMatchObject({
      kind: 'session.start',
      confidence: 'assumed',
    });
    expect(observed.events.some((event) => event.kind === 'file.edited')).toBe(false);

    // v2.7.0 observed exactly the three hooks recorded during manual
    // acceptance (pre-tool block canary, U1 edit feedback, U2 completion
    // feedback-retry); session.start stays assumed.
    const observed270 = await opencodeCapabilities({
      ...baseEnv,
      agentVersion: '2.7.0',
    });
    expect(observed270.versionRange).toBe('2.7.0');
    expect(
      observed270.events
        .filter((event) => event.confidence === 'observed')
        .map((event) => event.native)
        .sort(),
    ).toEqual(['experimental.idle', 'tool.execute.after', 'tool.execute.before']);
    expect(observed270.events.find((event) => event.native === 'tool.execute.before')).toMatchObject({
      confidence: 'observed',
      effects: ['block'],
    });
    expect(observed270.events.find((event) => event.native === 'experimental.idle')).toMatchObject({
      confidence: 'observed',
      effects: ['feedback-retry'],
    });
    expect(observed270.events.find((event) => event.native === 'session.created')).toMatchObject({
      confidence: 'assumed',
    });

    // Unrecorded versions stay entirely assumed (no observed widening).
    for (const version of [undefined, '2.6.5', '2.7.1', '3.0.0']) {
      const other = await opencodeCapabilities({ ...baseEnv, agentVersion: version });
      expect(other.versionRange).toBe('*');
      expect(other.events.every((event) => event.confidence === 'assumed')).toBe(true);
      const after = other.events.find((event) => event.native === 'tool.execute.after');
      expect(after?.confidence).toBe('assumed');
      const idle = other.events.find((event) => event.native === 'experimental.idle');
      expect(idle?.confidence).toBe('assumed');
      const pre = other.events.find((event) => event.native === 'tool.execute.before');
      expect(pre?.confidence).toBe('assumed');
    }

    expect(opencodeFallback.agent).toBe('opencode');
    expect(opencodeFallback.events['tool.execute.after']).toEqual({ class: 'observe', tool: true });
    expect(opencodeFallback.events['session.experimental.idle']).toEqual({
      class: 'completion',
      tool: false,
    });
    expect(opencodeFallback.events['tool.execute.before']).toEqual({ class: 'gate', tool: true });
    expect(opencodeFallback.lowRiskTools).toEqual(['read']);
    expect(opencodeFallback.toolNamePath).toEqual(['tool']);
    expect(opencodeFallback.wrapper).toBe('none');
    expect(opencodeFallback.block.exitCode).toBe(2);
  });
});

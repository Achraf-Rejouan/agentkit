import { describe, expect, it } from 'vitest';
import {
  adapterCapabilitiesSchema,
  adapterFallbackSchema,
  type AdapterCapabilities,
  type AdapterEnv,
  type AdapterFallback,
  type HookResponse,
  type ParseCtx,
  type ParseResult,
} from '../../src/schema/adapters.js';
import type { Decision, NormalizedEvent } from '../../src/schema/events.js';
import { computePayloadRef } from '../../src/schema/payload.js';
import { opencodeCapabilities } from '../../src/adapters/opencode/capabilities.js';
import { opencodeFallback } from '../../src/adapters/opencode/fallback.js';
import { parseOpenCode, respondOpenCode } from '../../src/adapters/opencode/parse.js';
import {
  fallbackDecision,
  peekToolName,
  resolveClass,
} from '../../src/hook/fallback-core.js';

/**
 * M3-AD-11 (spec §11.2–§11.4, §15.2 "Adapters"; ADR-0005 D6): a shared
 * adapter contract suite runs identical scenarios through a fake hook
 * harness. The real OpenCode adapter and a minimal fake adapter both satisfy
 * the same wire contract: parse/respond, malformed safety, unknown fields,
 * schema-valid capabilities/fallback and static fallback classification.
 */

interface ContractSubject {
  name: string;
  capabilities(env: AdapterEnv): Promise<AdapterCapabilities>;
  parse(raw: unknown, ctx: ParseCtx): ParseResult;
  respond(decision: Decision, ctx: ParseCtx): HookResponse;
  fallback: AdapterFallback;
}

function decision(verdict: Decision['verdict']): Decision {
  return {
    verdict,
    findings: [],
    risk: 'low',
    guard: 'degraded',
    degradations: [],
    flags: [],
  };
}

const opencodeSubject: ContractSubject = {
  name: 'opencode',
  capabilities: opencodeCapabilities,
  parse: parseOpenCode,
  respond: (d, ctx) => respondOpenCode(d, ctx),
  fallback: opencodeFallback,
};

/**
 * Minimal in-memory adapter used only to prove the contract suite is not
 * OpenCode-specific: it implements the same serialisable shapes and hook
 * protocol (parse → respond JSON, deny exit 2, low-risk read fallback).
 */
const fakeFallback: AdapterFallback = {
  agent: 'fake',
  events: {
    'tool.pre': { class: 'gate', tool: true },
    'turn.end': { class: 'completion', tool: false },
  },
  block: { exitCode: 2, stderr: true },
  toolNamePath: ['tool'],
  lowRiskTools: ['read'],
  wrapper: 'none',
};

const fakeSubject: ContractSubject = {
  name: 'fake',
  async capabilities(): Promise<AdapterCapabilities> {
    return {
      agent: 'fake',
      versionRange: '*',
      events: [
        {
          kind: 'tool.pre',
          native: 'tool.pre',
          effects: ['block'],
          sync: true,
          failMode: 'closed',
          confidence: 'assumed',
        },
        {
          kind: 'turn.end',
          native: 'turn.end',
          effects: ['feedback-retry'],
          sync: false,
          failMode: 'open',
          confidence: 'assumed',
        },
      ],
      trust: 'none',
      configScopes: ['project'],
      hookTimeoutBehavior: 'unknown',
      runsViaShell: false,
    };
  },
  parse(raw, ctx): ParseResult {
    try {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, reason: 'malformed' };
      }
      const record = raw as Record<string, unknown>;
      if (record.type === 'turn.end') {
        return {
          ok: true,
          event: {
            v: 1,
            id: typeof record.id === 'string' ? record.id : 'evt',
            ts: ctx.now().toISOString(),
            agent: { id: 'fake' },
            session:
              typeof record.sessionID === 'string' ? record.sessionID : ctx.defaultSession,
            kind: 'turn.end',
            origin: 'hook',
            cwd: '.',
            repoId: ctx.repoId,
            payload: computePayloadRef(record),
            ...(record.continuation === true ? { continuation: true } : {}),
          },
        };
      }
      if (typeof record.tool !== 'string') {
        return { ok: false, reason: 'malformed' };
      }
      const unknown: Record<string, unknown> = {};
      for (const key of Object.keys(record)) {
        if (key !== 'tool' && key !== 'sessionID') unknown[key] = record[key];
      }
      const event: NormalizedEvent = {
        v: 1,
        id: 'evt',
        ts: ctx.now().toISOString(),
        agent: { id: 'fake' },
        session:
          typeof record.sessionID === 'string' ? record.sessionID : ctx.defaultSession,
        kind: 'tool.pre',
        origin: 'hook',
        tool: { name: record.tool, class: 'read' },
        cwd: '.',
        repoId: ctx.repoId,
        payload: computePayloadRef(record),
        ...(Object.keys(unknown).length > 0 ? { ext: { fake: unknown as never } } : {}),
      };
      return { ok: true, event };
    } catch {
      return { ok: false, reason: 'malformed' };
    }
  },
  respond(d): HookResponse {
    const stdout = `${JSON.stringify({ verdict: d.verdict })}\n`;
    if (d.verdict === 'deny') {
      return { exitCode: 2, stdout, stderr: 'agentkit: deny\n' };
    }
    return { exitCode: 0, stdout };
  },
  fallback: fakeFallback,
};

interface HarnessCall {
  name: string;
  parsed: ParseResult;
  response: HookResponse;
  protocol?: { verdict?: string };
}

/** Fake hook harness: runs parse → respond and captures the wire protocol. */
function createFakeHookHarness(subject: ContractSubject): {
  invoke: (raw: unknown, verdict: Decision['verdict']) => HarnessCall;
  calls: HarnessCall[];
} {
  const ctx: ParseCtx = {
    agent: { id: subject.name as ParseCtx['agent']['id'], version: '2.6.6' },
    repoDir: '/workspace/app',
    repoId: 'repo-contract',
    defaultSession: 'ses_contract',
    now: () => new Date('2026-12-28T16:00:00.000Z'),
  };
  const calls: HarnessCall[] = [];
  return {
    calls,
    invoke(raw, verdict) {
      const parsed = subject.parse(raw, ctx);
      const response = subject.respond(decision(verdict), ctx);
      const lines =
        response.stdout === undefined
          ? []
          : response.stdout
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
      let protocol: { verdict?: string } | undefined;
      for (const line of lines) {
        try {
          const value = JSON.parse(line) as { verdict?: string };
          if (typeof value.verdict === 'string') protocol = value;
        } catch {
          // Hook harness ignores polluted non-protocol lines.
        }
      }
      const call: HarnessCall = { name: subject.name, parsed, response, ...(protocol !== undefined ? { protocol } : {}) };
      calls.push(call);
      return call;
    },
  };
}

describe('shared adapter contract (M3-AD-11)', () => {
  it('shared contract suite via fake hook harness', async () => {
    for (const subject of [opencodeSubject, fakeSubject]) {
      const harness = createFakeHookHarness(subject);
      const raw = {
        tool: 'read',
        sessionID: 'ses_contract',
        id: 'call_contract',
        input: { path: 'src/a.ts' },
        futureField: { nested: [1, 2] },
      };

      // parse: valid payload produces a normalized event; unknown fields are
      // preserved under ext (not dropped, never trusted as policy).
      const deny = harness.invoke(raw, 'deny');
      expect(deny.parsed.ok, subject.name).toBe(true);
      if (deny.parsed.ok) {
        expect(deny.parsed.event.agent.id).toBe(subject.name);
        expect(deny.parsed.event.session).toBe('ses_contract');
        expect(deny.parsed.event.repoId).toBe('repo-contract');
        expect(deny.parsed.event.kind).toBe('tool.pre');
        expect(deny.parsed.event.tool).toEqual({ name: 'read', class: 'read' });
        expect(deny.parsed.event.payload.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
        if (subject.name === 'opencode') {
          expect(deny.parsed.event.ext).toEqual({
            opencode: { futureField: { nested: [1, 2] } },
          });
        } else {
          expect(deny.parsed.event.ext).toEqual({
            fake: {
              id: 'call_contract',
              input: { path: 'src/a.ts' },
              futureField: { nested: [1, 2] },
            },
          });
        }
      }

      // respond: deny carries the block exit code + JSON verdict; allows/asks
      // exit 0; stdout always ends with one parseable JSON protocol object.
      expect(deny.response.exitCode).toBe(subject.fallback.block.exitCode);
      expect(deny.protocol?.verdict).toBe('deny');
      for (const verdict of ['allow', 'ask', 'warn'] as const) {
        const call = harness.invoke(raw, verdict);
        expect(call.response.exitCode, `${subject.name}:${verdict}`).toBe(0);
        expect(call.protocol?.verdict, `${subject.name}:${verdict}`).toBe(verdict);
      }

      // malformed payloads never throw and never become ok events; respond
      // is not invoked for parse failures (no accidental allow/deny).
      for (const hostile of [null, undefined, 42, 'text', [], {}, { tool: 123 }]) {
        let result: ParseResult | undefined;
        expect(() => {
          result = subject.parse(hostile, {
            agent: { id: subject.name as ParseCtx['agent']['id'] },
            repoDir: '/workspace/app',
            repoId: 'repo-contract',
            defaultSession: 'ses_contract',
            now: () => new Date('2026-12-28T16:00:00.000Z'),
          });
        }, subject.name).not.toThrow();
        expect(result?.ok, subject.name).toBe(false);
      }

      // capabilities and static fallback are schema-valid and self-consistent;
      // fallback is classified strictly from the table, low-risk read only.
      const caps = await subject.capabilities({
        homeDir: '/home/test',
        repoDir: '/workspace/app',
        env: {},
        platform: 'linux',
      });
      adapterCapabilitiesSchema.parse(caps);
      expect(caps.agent).toBe(subject.name);
      expect(caps.events.length).toBeGreaterThan(0);
      adapterFallbackSchema.parse(subject.fallback);
      expect(subject.fallback.agent).toBe(subject.name);
      const gateNative = Object.entries(subject.fallback.events).find(
        ([, entry]) => entry.class === 'gate' && entry.tool,
      )!;
      const table = { [subject.name]: subject.fallback };
      const resolution = resolveClass(
        ['--agent', subject.name, '--event', gateNative[0]],
        table,
      );
      expect(resolution.confidence).toBe('recognized');
      const readDecision = fallbackDecision(
        resolution,
        peekToolName({ tool: 'read' }, subject.fallback.toolNamePath),
      );
      expect(readDecision).toMatchObject({
        verdict: 'allow',
        guard: 'degraded',
        reason: 'recognized-low-risk-tool',
      });
      const shellDecision = fallbackDecision(
        resolution,
        peekToolName({ tool: 'shell' }, subject.fallback.toolNamePath),
      );
      expect(shellDecision).toMatchObject({
        verdict: 'deny',
        guard: 'degraded',
        reason: 'unknown-tool',
      });
    }
  });
});

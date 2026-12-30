import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../helpers/harness.js';
import { renderOpenCodePlugin } from '../../src/adapters/opencode/plugin.js';

/**
 * M3-AD-5/6/17/18 (spec §11.2, §12.3, §15.2 "Adapters"; ADR-0005 D3–D5):
 * generated OpenCode V2 plugin behaviour with a fake hook child: edit-tier
 * feedback append, polluted stdout handling, timeout/launch fail-open, and
 * completion feedback-retry cap + continuation flag. No real OpenCode config
 * or binary is touched.
 */

interface HookEvent {
  tool?: string;
  sessionID?: string;
  [key: string]: unknown;
}

type HookHandler = (event: HookEvent) => Promise<void> | void;

interface CapturedCall {
  argv: string[];
  input: HookEvent;
}

interface FakeDecision {
  verdict: 'allow' | 'warn' | 'deny' | 'ask';
  guard?: string;
  flags?: string[];
  report?: string;
}

interface FakeBootstrap {
  bootstrapPath: string;
  logPath: string;
  readCalls(): CapturedCall[];
}

function makeFakeBootstrap(options: {
  decisions: FakeDecision[];
  noiseBefore?: string;
  noiseAfter?: string;
  hangMs?: number;
}): FakeBootstrap {
  const dir = makeTempDir('plugin-fake-hook-');
  const logPath = path.join(dir, 'calls.jsonl');
  const counterPath = path.join(dir, 'counter');
  const configPath = path.join(dir, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      logPath,
      counterPath,
      decisions: options.decisions,
      ...(options.noiseBefore !== undefined ? { noiseBefore: options.noiseBefore } : {}),
      ...(options.noiseAfter !== undefined ? { noiseAfter: options.noiseAfter } : {}),
      ...(options.hangMs !== undefined ? { hangMs: options.hangMs } : {}),
    }),
  );
  const bootstrapPath = path.join(dir, 'fake-bootstrap.cjs');
  writeFileSync(
    bootstrapPath,
    `'use strict';
const fs = require('node:fs');
const config = JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}, 'utf8'));
let input = '';
process.stdin.on('data', (chunk) => { input += String(chunk); });
process.stdin.on('end', () => {
  let parsed = null;
  try { parsed = JSON.parse(input); } catch { parsed = input; }
  fs.appendFileSync(config.logPath, JSON.stringify({ argv: process.argv.slice(2), input: parsed }) + '\\n');
  if (config.noiseBefore) process.stdout.write(config.noiseBefore);
  if (typeof config.hangMs === 'number') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ verdict: 'deny', report: 'TOO LATE' }) + '\\n');
      process.exitCode = 2;
    }, config.hangMs);
    return;
  }
  let count = 0;
  try { count = Number(fs.readFileSync(config.counterPath, 'utf8')); } catch {}
  fs.writeFileSync(config.counterPath, String(count + 1));
  const decision = config.decisions[Math.min(count, config.decisions.length - 1)] || { verdict: 'allow' };
  process.stdout.write(JSON.stringify(decision) + '\\n');
  if (config.noiseAfter) process.stdout.write(config.noiseAfter);
  process.exitCode = decision.verdict === 'deny' ? 2 : 0;
});
`,
  );
  return {
    bootstrapPath,
    logPath,
    readCalls(): CapturedCall[] {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as CapturedCall);
    },
  };
}

interface PluginShape {
  id: string;
  setup(ctx: unknown): (() => void) | void;
}

let pluginCounter = 0;

async function loadPlugin(options: {
  bootstrapPath: string;
  nodePath?: string;
  hookTimeoutMs?: number;
  maxBlocks?: number;
}): Promise<{ plugin: PluginShape; cleanup: () => void }> {
  const dir = makeTempDir('plugin-load-');
  const generated = renderOpenCodePlugin({
    nodePath: options.nodePath ?? process.execPath,
    bootstrapPath: options.bootstrapPath,
    ...(options.hookTimeoutMs !== undefined
      ? { hookTimeoutMs: options.hookTimeoutMs }
      : {}),
    ...(options.maxBlocks !== undefined ? { maxBlocks: options.maxBlocks } : {}),
  });
  const file = path.join(dir, `agentkit-${pluginCounter++}.mjs`);
  writeFileSync(file, generated[0]!.content);
  const module = (await import(pathToFileURL(file).href)) as { default: PluginShape };
  return {
    plugin: module.default,
    cleanup: () => undefined,
  };
}

interface Harness {
  tools: Map<string, HookHandler>;
  sessionHooks: Map<string, HookHandler>;
  prompts: Array<{ sessionID: string; text: string }>;
  subscribeCalls: number;
  cleanup(): void;
}

function makeContext(options: {
  directory?: string;
  subscribe?: (opts: { signal: AbortSignal }) => AsyncIterable<unknown>;
  promptImpl?: (input: { sessionID: string; text: string }) => Promise<void> | void;
} = {}): Harness {
  const tools = new Map<string, HookHandler>();
  const sessionHooks = new Map<string, HookHandler>();
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const context = {
    ...(options.directory !== undefined ? { location: { directory: options.directory } } : {}),
    tool: {
      hook(name: string, handler: HookHandler) {
        tools.set(name, handler);
      },
    },
    session: {
      hook(name: string, handler: HookHandler) {
        sessionHooks.set(name, handler);
      },
      async prompt(input: { sessionID: string; text: string }) {
        prompts.push({ sessionID: input.sessionID, text: input.text });
        if (options.promptImpl) await options.promptImpl(input);
      },
    },
    event: {
      subscribe(opts: { signal: AbortSignal }) {
        subscribeCount += 1;
        if (options.subscribe) return options.subscribe(opts);
        return (async function* empty() {
          await new Promise<void>((resolve) => {
            opts.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        })();
      },
    },
  };
  let subscribeCount = 0;
  return {
    tools,
    sessionHooks,
    prompts,
    get subscribeCalls() {
      return subscribeCount;
    },
    cleanup: () => undefined,
    ...({ __context: context } as Record<string, unknown>),
  } as Harness & { __context: unknown };
}

function setupPlugin(
  plugin: PluginShape,
  options: Parameters<typeof makeContext>[0] = {},
): { harness: Harness; cleanup: () => void } {
  const harness = makeContext(options);
  const ctx = (harness as unknown as { __context: unknown }).__context;
  const result = plugin.setup(ctx);
  return {
    harness,
    cleanup: () => {
      if (typeof result === 'function') result();
      harness.cleanup();
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('timed out waiting for plugin async work');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('generated OpenCode plugin (M3-AD-5/6/17/18)', () => {
  it('edit tier feedback on tool.execute.after appends short redacted report', async () => {
    const fake = makeFakeBootstrap({
      decisions: [
        {
          verdict: 'warn',
          guard: 'degraded',
          report: 'degraded: allowed (Guard unavailable)\nfinding verify edit-checks-failed',
        },
        { verdict: 'allow', guard: 'degraded' },
        { verdict: 'deny', report: 'SHOULD NOT APPEND ON READ' },
      ],
    });
    const { plugin } = await loadPlugin({ bootstrapPath: fake.bootstrapPath });
    const repoDir = makeTempDir('plugin-repo-');
    const { harness, cleanup } = setupPlugin(plugin, { directory: repoDir });
    try {
      // M4 subscribes pre-tool plus the existing post-tool feedback hook.
      expect([...harness.tools.keys()]).toEqual(['execute.before', 'execute.after']);
      expect(harness.tools.has('execute.before')).toBe(true);
      expect(harness.sessionHooks.has('experimental.idle')).toBe(true);
      expect(harness.subscribeCalls).toBe(1);

      const editEvent: HookEvent = {
        tool: 'edit',
        sessionID: 'ses_edit',
        messageID: 'msg_1',
        id: 'call_edit_1',
        input: { path: 'notes.md' },
        status: 'completed',
        result: {
          output: 'edited notes.md',
          content: [{ type: 'text', text: 'already shown' }],
          metadata: {},
        },
      };
      await harness.tools.get('execute.after')!(editEvent);
      const result = editEvent.result as {
        output: string;
        content: Array<{ type: string; text: string }>;
      };
      expect(result.output).toContain('edited notes.md');
      expect(result.output).toContain('[agentkit]');
      expect(result.output).toContain('edit-checks-failed');
      expect(result.output.length).toBeLessThan(2200);
      expect(result.content[0]).toEqual({ type: 'text', text: 'already shown' });
      const appended = result.content[1];
      expect(appended?.text).toContain('[agentkit]');
      expect(appended?.text).toContain('edit-checks-failed');

      // Payload/argv use the recorded V2 hook protocol without a shell.
      const calls = fake.readCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.argv).toEqual([
        '--agent',
        'opencode',
        '--event',
        'tool.execute.after',
      ]);
      expect(calls[0]?.input).toMatchObject({
        tool: 'edit',
        sessionID: 'ses_edit',
        result: { output: 'edited notes.md' },
      });

      // Allow decision appends nothing.
      const writeEvent: HookEvent = {
        tool: 'write',
        sessionID: 'ses_edit',
        id: 'call_write_1',
        input: { path: 'b.md' },
        status: 'completed',
        result: { output: 'wrote b.md', content: [] },
      };
      await harness.tools.get('execute.after')!(writeEvent);
      expect((writeEvent.result as { output: string }).output).toBe('wrote b.md');
      expect((writeEvent.result as { content: unknown[] }).content).toEqual([]);

      // Non-edit/write tools do not invoke the hook at all.
      const readEvent: HookEvent = {
        tool: 'read',
        sessionID: 'ses_edit',
        id: 'call_read_1',
        input: { path: 'README.md' },
        status: 'completed',
        result: { output: 'contents', content: [] },
      };
      await harness.tools.get('execute.after')!(readEvent);
      expect(fake.readCalls()).toHaveLength(2);
      expect((readEvent.result as { output: string }).output).toBe('contents');
    } finally {
      cleanup();
    }
  });

  it('plugin ignores polluted child stdout beyond JSON protocol', async () => {
    const fake = makeFakeBootstrap({
      decisions: [
        {
          verdict: 'warn',
          guard: 'degraded',
          report: 'CLEAN REPORT FROM PROTOCOL',
        },
      ],
      noiseBefore: 'POLLUTION LINE\n{"noVerdict":true}\nnot json at all\n',
      noiseAfter: 'TRAILING POLLUTION\n',
    });
    const { plugin } = await loadPlugin({ bootstrapPath: fake.bootstrapPath });
    const { harness, cleanup } = setupPlugin(plugin);
    try {
      const event: HookEvent = {
        tool: 'edit',
        sessionID: 'ses_pollute',
        id: 'call_pollute',
        input: { path: 'a.ts' },
        status: 'completed',
        result: { output: 'base', content: [] },
      };
      await harness.tools.get('execute.after')!(event);
      const output = (event.result as { output: string }).output;
      expect(output).toContain('CLEAN REPORT FROM PROTOCOL');
      expect(output).not.toContain('POLLUTION');
      expect(output).not.toContain('not json');
    } finally {
      cleanup();
    }
  });

  it('cold start / deadline handling on hung main or plugin child', async () => {
    // Hung child: plugin times out and treats invocation as failed (fail-open
    // for edit/observe/completion; no feedback, no prompt, no hang).
    const hung = makeFakeBootstrap({
      decisions: [{ verdict: 'deny', report: 'LATE' }],
      hangMs: 2000,
    });
    const { plugin } = await loadPlugin({
      bootstrapPath: hung.bootstrapPath,
      hookTimeoutMs: 100,
    });
    const { harness, cleanup } = setupPlugin(plugin);
    try {
      const event: HookEvent = {
        tool: 'edit',
        sessionID: 'ses_timeout',
        id: 'call_timeout',
        input: { path: 'a.ts' },
        status: 'completed',
        result: { output: 'untouched', content: [] },
      };
      const started = Date.now();
      await harness.tools.get('execute.after')!(event);
      expect(Date.now() - started).toBeLessThan(1200);
      expect((event.result as { output: string }).output).toBe('untouched');

      const idle = harness.sessionHooks.get('experimental.idle')!;
      const idleStarted = Date.now();
      await idle({ sessionID: 'ses_timeout', background: [] });
      expect(Date.now() - idleStarted).toBeLessThan(1200);
      expect(harness.prompts).toEqual([]);
    } finally {
      cleanup();
    }

    // Launch failure (missing binary/bootstrap): fail-open, never throws.
    const { plugin: brokenPlugin } = await loadPlugin({
      bootstrapPath: path.join(makeTempDir('plugin-missing-'), 'absent-bootstrap.cjs'),
      nodePath: process.execPath,
    });
    const { harness: brokenHarness, cleanup: brokenCleanup } = setupPlugin(brokenPlugin);
    try {
      const event: HookEvent = {
        tool: 'write',
        sessionID: 'ses_missing',
        id: 'call_missing',
        input: { path: 'a.ts' },
        status: 'completed',
        result: { output: 'unchanged', content: [] },
      };
      await brokenHarness.tools.get('execute.after')!(event);
      expect((event.result as { output: string }).output).toBe('unchanged');
      await brokenHarness.sessionHooks.get('experimental.idle')!({
        sessionID: 'ses_missing',
        background: [],
      });
      expect(brokenHarness.prompts).toEqual([]);
    } finally {
      brokenCleanup();
    }
  });

  it('completion gate re-prompts ≤maxBlocks; continuation set; UNVERIFIED at cap', async () => {
    // Two denies then an allow at the loop cap (UNVERIFIED): two prompts,
    // continuation true on the events after each plugin re-prompt, reset on
    // the non-deny, and no prompt beyond the cap.
    const fake = makeFakeBootstrap({
      decisions: [
        { verdict: 'deny', report: 'REPORT ONE' },
        { verdict: 'deny', report: 'REPORT TWO' },
        { verdict: 'allow', guard: 'degraded', report: 'UNVERIFIED' },
        { verdict: 'deny', report: 'REPORT THREE' },
        { verdict: 'allow', guard: 'degraded' },
      ],
    });
    const { plugin } = await loadPlugin({
      bootstrapPath: fake.bootstrapPath,
      maxBlocks: 2,
    });
    const { harness, cleanup } = setupPlugin(plugin);
    try {
      const idle = harness.sessionHooks.get('experimental.idle')!;
      await idle({ sessionID: 'ses_idle', background: [] });
      expect(harness.prompts).toEqual([{ sessionID: 'ses_idle', text: 'REPORT ONE' }]);
      await idle({ sessionID: 'ses_idle', background: [] });
      expect(harness.prompts).toEqual([
        { sessionID: 'ses_idle', text: 'REPORT ONE' },
        { sessionID: 'ses_idle', text: 'REPORT TWO' },
      ]);
      // At cap the main loop returns UNVERIFIED/allow; no third re-prompt.
      await idle({ sessionID: 'ses_idle', background: [] });
      expect(harness.prompts).toHaveLength(2);

      let calls = fake.readCalls();
      expect(calls).toHaveLength(3);
      expect(calls[0]?.argv).toEqual([
        '--agent',
        'opencode',
        '--event',
        'session.experimental.idle',
      ]);
      expect(calls[0]?.input.continuation).toBeUndefined();
      expect(calls[1]?.input.continuation).toBe(true);
      expect(calls[2]?.input.continuation).toBe(true);
      expect(calls.every((call) => call.input.sessionID === 'ses_idle')).toBe(true);

      // A non-deny resets the block counter and continuation flag; a new
      // failing completion can be re-prompted again.
      await idle({ sessionID: 'ses_idle', background: [] });
      expect(harness.prompts).toHaveLength(3);
      await idle({ sessionID: 'ses_idle', background: [] });
      expect(harness.prompts).toHaveLength(3);
      calls = fake.readCalls();
      expect(calls[5]?.input.continuation).toBeUndefined();

      // Hard cap: an always-denying hook never prompts more than maxBlocks.
      const alwaysDeny = makeFakeBootstrap({
        decisions: [{ verdict: 'deny', report: 'DENY FOREVER' }],
      });
      const { plugin: cappedPlugin } = await loadPlugin({
        bootstrapPath: alwaysDeny.bootstrapPath,
        maxBlocks: 1,
      });
      const { harness: cappedHarness, cleanup: cappedCleanup } = setupPlugin(cappedPlugin);
      try {
        const cappedIdle = cappedHarness.sessionHooks.get('experimental.idle')!;
        await cappedIdle({ sessionID: 'ses_capped', background: [] });
        await cappedIdle({ sessionID: 'ses_capped', background: [] });
        await cappedIdle({ sessionID: 'ses_capped', background: [] });
        expect(cappedHarness.prompts).toHaveLength(1);
        expect(alwaysDeny.readCalls()).toHaveLength(3);
        expect(alwaysDeny.readCalls()[1]?.input.continuation).toBe(true);
      } finally {
        cappedCleanup();
      }
    } finally {
      cleanup();
    }
  });

  it('subscribes session.idle backstop and session.created observe; cleanup aborts', async () => {
    const fake = makeFakeBootstrap({
      decisions: [
        { verdict: 'allow', guard: 'degraded' }, // session.created observe
        { verdict: 'deny', report: 'EVENT BACKSTOP' }, // session.idle event
        { verdict: 'allow', guard: 'degraded' },
      ],
    });
    const { plugin } = await loadPlugin({ bootstrapPath: fake.bootstrapPath });
    let aborted = false;
    const { harness, cleanup } = setupPlugin(plugin, {
      subscribe: (opts) =>
        (async function* events() {
          opts.signal.addEventListener('abort', () => {
            aborted = true;
          });
          yield { type: 'session.created', data: { sessionID: 'ses_events' } };
          yield { type: 'session.idle', data: { sessionID: 'ses_events' } };
          await new Promise<void>((resolve) => {
            if (opts.signal.aborted) resolve();
            else opts.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        })(),
    });
    try {
      await waitFor(() => harness.prompts.length >= 1 && fake.readCalls().length >= 2);
      const calls = fake.readCalls();
      expect(calls[0]?.argv).toEqual(['--agent', 'opencode', '--event', 'session.created']);
      expect(calls[1]?.argv).toEqual(['--agent', 'opencode', '--event', 'session.idle']);
      expect(harness.prompts[0]).toEqual({ sessionID: 'ses_events', text: 'EVENT BACKSTOP' });
    } finally {
      cleanup();
    }
    await waitFor(() => aborted);
  });

  it('execute.before denies with thrown Error(short reason), allows on allow, fails closed on launch failure/timeout/malformed (M4-LBL-8)', async () => {
    const fake = makeFakeBootstrap({
      decisions: [
        {
          verdict: 'deny',
          guard: 'evaluated',
          report:
            'evaluated: denied\nfinding protected-path-write: protected path .claude/settings.json cannot be modified by agent\nsecond line that is not part of the reason',
        },
        { verdict: 'allow', guard: 'evaluated' },
      ],
    });
    const { plugin } = await loadPlugin({ bootstrapPath: fake.bootstrapPath });
    const { harness, cleanup } = setupPlugin(plugin);
    try {
      const before = harness.tools.get('execute.before')!;
      expect(before).toBeDefined();
      const denyEvent: HookEvent = {
        tool: 'bash',
        sessionID: 'ses_gate',
        id: 'call_gate_1',
        input: { command: 'echo x > .claude/settings.json' },
      };
      let thrown: unknown;
      try {
        await before(denyEvent);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      const message = (thrown as Error).message;
      expect(message.startsWith('agentkit: denied: ')).toBe(true);
      expect(message).toContain('protected-path-write');
      expect(message.length).toBeLessThanOrEqual(220);
      const calls = fake.readCalls();
      expect(calls[0]?.argv).toEqual(['--agent', 'opencode', '--event', 'tool.execute.before']);
      expect(calls[0]?.input).toMatchObject({
        tool: 'bash',
        input: { command: 'echo x > .claude/settings.json' },
      });

      const allowEvent: HookEvent = {
        tool: 'bash',
        sessionID: 'ses_gate',
        id: 'call_gate_2',
        input: { command: 'git status' },
      };
      await expect(before(allowEvent)).resolves.toBeUndefined();
      expect(fake.readCalls()).toHaveLength(2);
    } finally {
      cleanup();
    }

    // Launch failure fails closed for pre-tool (throws).
    const { plugin: brokenPlugin } = await loadPlugin({
      bootstrapPath: path.join(makeTempDir('plugin-pre-missing-'), 'absent-bootstrap.cjs'),
      nodePath: process.execPath,
    });
    const { harness: brokenHarness, cleanup: brokenCleanup } = setupPlugin(brokenPlugin);
    try {
      await expect(
        brokenHarness.tools.get('execute.before')!({
          tool: 'bash',
          sessionID: 'ses_gate',
          id: 'call_gate_missing',
          input: { command: 'git status' },
        }),
      ).rejects.toThrow('agentkit: guard unavailable (fail-closed)');
    } finally {
      brokenCleanup();
    }

    // Timeout also fails closed for pre-tool.
    const hung = makeFakeBootstrap({
      decisions: [{ verdict: 'allow' }],
      hangMs: 2000,
    });
    const { plugin: hungPlugin } = await loadPlugin({
      bootstrapPath: hung.bootstrapPath,
      hookTimeoutMs: 100,
    });
    const { harness: hungHarness, cleanup: hungCleanup } = setupPlugin(hungPlugin);
    try {
      const started = Date.now();
      await expect(
        hungHarness.tools.get('execute.before')!({
          tool: 'bash',
          sessionID: 'ses_gate',
          id: 'call_gate_timeout',
          input: { command: 'git status' },
        }),
      ).rejects.toThrow('agentkit: guard unavailable (fail-closed)');
      expect(Date.now() - started).toBeLessThan(1200);
    } finally {
      hungCleanup();
    }

    // Malformed decision output (no verdict) fails closed too.
    const malformed = makeFakeBootstrap({ decisions: [{} as never] });
    const { plugin: malformedPlugin } = await loadPlugin({ bootstrapPath: malformed.bootstrapPath });
    const { harness: malformedHarness, cleanup: malformedCleanup } = setupPlugin(malformedPlugin);
    try {
      await expect(
        malformedHarness.tools.get('execute.before')!({
          tool: 'bash',
          sessionID: 'ses_gate',
          id: 'call_gate_bad',
          input: { command: 'git status' },
        }),
      ).rejects.toThrow('agentkit: guard unavailable (fail-closed)');
    } finally {
      malformedCleanup();
    }
  });

});

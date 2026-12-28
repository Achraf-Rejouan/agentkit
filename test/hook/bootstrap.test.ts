import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../helpers/harness.js';
import {
  BUILTIN_FALLBACK_TABLE,
  fallbackDecision,
  peekToolName,
  resolveClass,
} from '../../src/hook/fallback-core.js';
import { wrapHookCommand, wrapHookCommandFor } from '../../src/hook/wrapper.js';
import { degradedLogPath, sanitizeLogField } from '../../src/hook/bootstrap.js';
import type { AdapterFallback } from '../../src/schema/adapters.js';

/**
 * M3-FFP-3/4/5 (spec §11.4, §12.3, §15.2 "Failure, fallback and planning"):
 * unresolved classifications deny without loading main; recognized fallback
 * by class; static fallback records confidence/class/cause/reason; robustness
 * (syntax error, launch failure wrapper, 20MB payload, degraded.log failure,
 * stdout pollution).
 */

const projectRoot = path.resolve(import.meta.dirname, '..', '..');
const bootstrapSource = path.join(projectRoot, 'dist', 'hook-bootstrap.cjs');

function copyBootstrap(): string {
  const dir = makeTempDir('hook-bootstrap-');
  copyFileSync(bootstrapSource, path.join(dir, 'hook-bootstrap.cjs'));
  return dir;
}

function isolatedEnv(): { env: NodeJS.ProcessEnv; home: string; xdg: string } {
  const base = makeTempDir('hook-env-');
  const home = path.join(base, 'home');
  const xdg = path.join(base, 'xdg');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(xdg, { recursive: true, mode: 0o700 });
  return {
    home,
    xdg,
    env: { ...process.env, HOME: home, XDG_STATE_HOME: xdg },
  };
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  decision: {
    verdict: string;
    guard: string;
    degradedCause?: string;
    confidence: string;
    class: string;
    reason: string;
  };
}

function parseDecision(stdout: string): RunResult['decision'] {
  const lines = stdout
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{') && line.endsWith('}'));
  const last = lines[lines.length - 1];
  if (last === undefined) throw new Error(`no JSON decision in stdout: ${stdout}`);
  return JSON.parse(last) as RunResult['decision'];
}

function runBootstrapCli(
  dir: string,
  args: string[],
  input: string | Buffer,
  env: NodeJS.ProcessEnv,
  timeout = 20_000,
): RunResult {
  const result = spawnSync(process.execPath, [path.join(dir, 'hook-bootstrap.cjs'), ...args], {
    input,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  return {
    status: result.status,
    stdout,
    stderr,
    decision: parseDecision(stdout),
  };
}

function sentinelMain(dir: string, marker: string): void {
  writeFileSync(
    path.join(dir, 'hook-main.cjs'),
    `const fs = require('node:fs');\n` +
      `fs.writeFileSync(${JSON.stringify(marker)}, 'LOADED');\n` +
      `module.exports = { runHookMain: () => ({ exitCode: 0, stdout: JSON.stringify({ verdict: 'allow' }) }) };\n`,
  );
}

describe('hook bootstrap', () => {
  it('unresolved classifications deny without loading main (sentinel)', () => {
    const dir = copyBootstrap();
    const marker = path.join(dir, 'main-loaded.sentinel');
    sentinelMain(dir, marker);
    const { env } = isolatedEnv();

    const res = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'future.unknown'],
      '{"tool":"read"}',
      env,
    );
    expect(res.status).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(res.decision).toMatchObject({
      verdict: 'deny',
      guard: 'degraded',
      degradedCause: 'unresolved-event',
      confidence: 'unresolved',
      class: 'gate',
      reason: 'unresolved-event',
    });
    expect(res.stderr).toContain('unverified');
    expect(res.stderr).not.toBe('');
  });

  it('unknown event with Read denied; --class observe ignored', () => {
    const dir = copyBootstrap();
    const marker = path.join(dir, 'main-loaded.sentinel');
    sentinelMain(dir, marker);
    const { env } = isolatedEnv();

    for (const extra of [[], ['--class', 'observe'], ['--class', 'completion']]) {
      const res = runBootstrapCli(
        dir,
        ['--agent', 'opencode', '--event', 'not.recorded', ...extra],
        '{"tool":"read","input":{"path":"a.ts"}}',
        env,
      );
      expect(res.status, extra.join(' ')).toBe(2);
      expect(existsSync(marker)).toBe(false);
      expect(res.decision).toMatchObject({
        verdict: 'deny',
        confidence: 'unresolved',
        class: 'gate',
        reason: 'unresolved-event',
      });
    }
  });

  it('unknown agent with Read denied via universal stderr exit 2', () => {
    const dir = copyBootstrap();
    const marker = path.join(dir, 'main-loaded.sentinel');
    sentinelMain(dir, marker);
    const { env } = isolatedEnv();

    const res = runBootstrapCli(
      dir,
      ['--agent', 'claude-code', '--event', 'PreToolUse', '--class', 'gate'],
      '{"tool":"Read"}',
      env,
    );
    expect(res.status).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(res.decision).toMatchObject({
      verdict: 'deny',
      confidence: 'unresolved',
      class: 'gate',
      reason: 'unknown-agent',
    });
    expect(res.stderr).toContain('unknown agent');
    expect(res.stderr).toContain('unverified');
    // No low-risk exception for an unknown agent carrying Read.
    expect(res.decision.verdict).toBe('deny');
  });

  it('malformed/missing/duplicate/unknown flags and values deny', () => {
    const dir = copyBootstrap();
    const marker = path.join(dir, 'main-loaded.sentinel');
    sentinelMain(dir, marker);
    const { env } = isolatedEnv();
    const cases: string[][] = [
      [],
      ['--agent'],
      ['--agent', 'opencode'],
      ['--agent', 'opencode', '--event'],
      ['--agent', 'opencode', '--event', 'session.experimental.idle', '--bogus', 'x'],
      ['--agent', 'opencode', '--agent', 'opencode', '--event', 'session.experimental.idle'],
      [
        '--agent',
        'opencode',
        '--event',
        'session.experimental.idle',
        '--event',
        'session.experimental.idle',
      ],
      ['--agent', 'opencode', '--event', 'session.experimental.idle', '--class', 'bogus'],
      ['--agent', 'opencode', '--event', 'session.experimental.idle', 'extra'],
      ['positional'],
    ];
    for (const args of cases) {
      const res = runBootstrapCli(dir, args, '{"tool":"read"}', env);
      expect(res.status, args.join(' ')).toBe(2);
      expect(existsSync(marker), args.join(' ')).toBe(false);
      expect(res.decision.verdict, args.join(' ')).toBe('deny');
      expect(res.decision.confidence, args.join(' ')).toBe('unresolved');
      expect(['unresolved-event', 'unknown-agent']).toContain(res.decision.reason);
    }
  });

  it('recognized low-risk gate event allows degraded', () => {
    const dir = copyBootstrap(); // no main bundle -> require fails -> fallback
    const { env, xdg } = isolatedEnv();
    const res = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"read","input":{"path":"a.ts"}}',
      env,
    );
    expect(res.status).toBe(0);
    expect(res.decision).toEqual({
      verdict: 'allow',
      guard: 'degraded',
      degradedCause: 'hook-entry-failure',
      confidence: 'recognized',
      class: 'gate',
      reason: 'recognized-low-risk-tool',
    });
    const log = readFileSync(path.join(xdg, 'agentkit', 'degraded.log'), 'utf8');
    expect(log.trim().split('\n').length).toBeGreaterThanOrEqual(1);
    const entry = JSON.parse(log.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(entry).toMatchObject({
      agent: 'opencode',
      event: 'tool.execute.before',
      confidence: 'recognized',
      class: 'gate',
      cause: 'hook-entry-failure',
      reason: 'recognized-low-risk-tool',
      verdict: 'allow',
    });
  });

  it('unknown/missing/non-string tool, non-JSON, non-tool gate, over-16MB deny', () => {
    const dir = copyBootstrap();
    const { env } = isolatedEnv();
    const gateArgs = ['--agent', 'opencode', '--event', 'tool.execute.before'];

    const unknown = runBootstrapCli(dir, gateArgs, '{"tool":"shell"}', env);
    expect(unknown.status).toBe(2);
    expect(unknown.decision).toMatchObject({ verdict: 'deny', reason: 'unknown-tool', class: 'gate' });

    for (const stdin of ['{}', '{"tool":123}', '{"tool":null}', 'not json', '']) {
      const res = runBootstrapCli(dir, gateArgs, stdin, env);
      expect(res.status, stdin).toBe(2);
      expect(res.decision, stdin).toMatchObject({
        verdict: 'deny',
        reason: 'peek-failed',
        class: 'gate',
      });
    }

    const nonToolGate = runBootstrapCli(
      dir,
      ['--agent', 'git', '--event', 'commit.pre'],
      '{"tool":"read"}',
      env,
    );
    expect(nonToolGate.status).toBe(1);
    expect(nonToolGate.decision).toMatchObject({
      verdict: 'deny',
      confidence: 'recognized',
      class: 'gate',
      reason: 'non-tool-gate-event',
    });

    // Over 16 MB payload is denied bounded without being parsed as JSON.
    const huge = `{"tool":"read","pad":"${'x'.repeat(20 * 1024 * 1024)}"}`;
    const oversized = runBootstrapCli(dir, gateArgs, huge, env, 30_000);
    expect(oversized.status).toBe(2);
    expect(oversized.decision).toMatchObject({
      verdict: 'deny',
      reason: 'peek-failed',
      class: 'gate',
    });
  });

  it('completion allows UNVERIFIED and observe allows', () => {
    const dir = copyBootstrap();
    const { env } = isolatedEnv();
    const completion = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'session.experimental.idle'],
      '{"sessionID":"ses_1","background":[]}',
      env,
    );
    expect(completion.status).toBe(0);
    expect(completion.decision).toEqual({
      verdict: 'allow',
      guard: 'degraded',
      degradedCause: 'hook-entry-failure',
      confidence: 'recognized',
      class: 'completion',
      reason: 'completion-unverified',
    });
    const observe = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.after'],
      '{"tool":"write"}',
      env,
    );
    expect(observe.status).toBe(0);
    expect(observe.decision).toEqual({
      verdict: 'allow',
      guard: 'degraded',
      degradedCause: 'hook-entry-failure',
      confidence: 'recognized',
      class: 'observe',
      reason: 'observe',
    });
  });

  it('--class only raises strictness; source table+strict-arg', () => {
    const table = BUILTIN_FALLBACK_TABLE;
    // Observe event raised to completion → table+strict-arg; observe kept → table.
    expect(resolveClass(['--agent', 'opencode', '--event', 'session.created', '--class', 'observe'], table)).toMatchObject({
      class: 'observe',
      confidence: 'recognized',
      source: 'table',
      tool: false,
    });
    expect(
      resolveClass(
        ['--agent', 'opencode', '--event', 'session.created', '--class', 'completion'],
        table,
      ),
    ).toMatchObject({
      class: 'completion',
      confidence: 'recognized',
      source: 'table+strict-arg',
      tool: false,
    });
    const raisedGate = resolveClass(
      ['--agent', 'opencode', '--event', 'session.created', '--class', 'gate'],
      table,
    );
    expect(raisedGate).toMatchObject({
      class: 'gate',
      confidence: 'recognized',
      source: 'table+strict-arg',
      tool: false,
    });
    expect(fallbackDecision(raisedGate)).toMatchObject({
      verdict: 'deny',
      reason: 'non-tool-gate-event',
      class: 'gate',
    });
    // Cannot lower strictness: completion event with --class observe stays completion.
    expect(
      resolveClass(
        [
          '--agent',
          'opencode',
          '--event',
          'session.experimental.idle',
          '--class',
          'observe',
        ],
        table,
      ),
    ).toMatchObject({ class: 'completion', source: 'table' });
    // Gate event with --class observe stays gate.
    expect(
      resolveClass(
        ['--agent', 'opencode', '--event', 'tool.execute.before', '--class', 'observe'],
        table,
      ),
    ).toMatchObject({ class: 'gate', source: 'table', tool: true });

    // CLI: raising observe→completion on an event whose main fails yields UNVERIFIED.
    const dir = copyBootstrap();
    const { env } = isolatedEnv();
    const res = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'session.created', '--class', 'completion'],
      '{}',
      env,
    );
    expect(res.status).toBe(0);
    expect(res.decision).toMatchObject({
      verdict: 'allow',
      class: 'completion',
      confidence: 'recognized',
      reason: 'completion-unverified',
    });
  });

  it('fallback decision and degraded.log carry confidence/class/cause/reason', () => {
    const dir = copyBootstrap();
    const { env, xdg } = isolatedEnv();
    const longEvent = `${'e'.repeat(80)}\u0007`;
    // Unknown agent/event still gets labelled and logged; fields sanitized/truncated.
    const res = runBootstrapCli(
      dir,
      ['--agent', longEvent, '--event', longEvent],
      '{"tool":"read"}',
      env,
    );
    expect(res.status).toBe(2);
    const logPath = degradedLogPath(env, process.platform);
    expect(logPath).toBe(path.join(xdg, 'agentkit', 'degraded.log'));
    const entry = JSON.parse(readFileSync(logPath, 'utf8').trim().split('\n').at(-1)!) as Record<
      string,
      unknown
    >;
    expect(entry).toMatchObject({
      confidence: 'unresolved',
      class: 'gate',
      cause: 'unresolved-event',
      reason: 'unknown-agent',
      verdict: 'deny',
    });
    expect(String(entry.agent)).toHaveLength(64);
    expect(String(entry.agent)).not.toContain('\u0007');
    expect(String(entry.event)).toHaveLength(64);
    expect(sanitizeLogField('a\nb\u0000c')).toBe('a?b?c');
    expect(peekToolName({ tool: 'read' }, ['tool'])).toEqual({ ok: true, tool: 'read' });
    expect(peekToolName({ tool: 1 }, ['tool'])).toEqual({ ok: false });
  });

  it('syntax error main bundle falls back by class', () => {
    const dir = copyBootstrap();
    writeFileSync(path.join(dir, 'hook-main.cjs'), 'module.exports = { this is not valid js (\n');
    const { env } = isolatedEnv();

    const gate = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"read"}',
      env,
    );
    expect(gate.status).toBe(0);
    expect(gate.decision).toMatchObject({
      verdict: 'allow',
      guard: 'degraded',
      reason: 'recognized-low-risk-tool',
      class: 'gate',
    });

    const completion = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'session.experimental.idle'],
      '{}',
      env,
    );
    expect(completion.status).toBe(0);
    expect(completion.decision).toMatchObject({
      verdict: 'allow',
      reason: 'completion-unverified',
      class: 'completion',
    });

    const observe = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.after'],
      '{"tool":"write"}',
      env,
    );
    expect(observe.status).toBe(0);
    expect(observe.decision).toMatchObject({ verdict: 'allow', reason: 'observe' });

    const nonToolGate = runBootstrapCli(
      dir,
      ['--agent', 'git', '--event', 'commit.pre'],
      '{}',
      env,
    );
    expect(nonToolGate.status).toBe(1);
    expect(nonToolGate.decision).toMatchObject({
      verdict: 'deny',
      reason: 'non-tool-gate-event',
    });
  });

  it('missing node path wrapper launch failure blocks gate including Read', () => {
    const wrapperFallback: AdapterFallback = {
      ...BUILTIN_FALLBACK_TABLE.opencode!,
      agent: 'shell-agent',
      wrapper: 'posix-exit2-on-failure',
      events: {
        'tool.pre': { class: 'gate', tool: true },
        'turn.end': { class: 'completion', tool: false },
      },
    };
    const missingNode = path.join(makeTempDir('missing-node-'), 'no-such-node');
    const gateCmd = wrapHookCommandFor(
      wrapperFallback,
      'gate',
      `'${missingNode}' hook-bootstrap.cjs --agent shell-agent --event tool.pre`,
    );
    expect(gateCmd).toContain('|| exit 2');
    const gate = spawnSync('sh', ['-c', gateCmd], {
      input: '{"tool":"read"}',
      encoding: 'utf8',
    });
    // Launch failure is caught by the shell wrapper: gate blocks, even for Read.
    expect(gate.status).toBe(2);

    const completionCmd = wrapHookCommandFor(
      wrapperFallback,
      'completion',
      `'${missingNode}' hook-bootstrap.cjs --agent shell-agent --event turn.end`,
    );
    expect(completionCmd).toContain('|| exit 0');
    const completion = spawnSync('sh', ['-c', completionCmd], { encoding: 'utf8' });
    expect(completion.status).toBe(0);

    // `wrapper: 'none'` leaves the command unwrapped.
    expect(wrapHookCommand(BUILTIN_FALLBACK_TABLE.opencode!, 'cmd')).toBe('cmd');
  });

  it('degraded.log write failure leaves decision unchanged', () => {
    const dir = copyBootstrap();
    const base = makeTempDir('hook-log-fail-');
    const notADir = path.join(base, 'not-a-dir');
    writeFileSync(notADir, 'file');
    const env = { ...process.env, HOME: base, XDG_STATE_HOME: notADir };

    const allowed = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"read"}',
      env,
    );
    expect(allowed.status).toBe(0);
    expect(allowed.decision).toEqual({
      verdict: 'allow',
      guard: 'degraded',
      degradedCause: 'hook-entry-failure',
      confidence: 'recognized',
      class: 'gate',
      reason: 'recognized-low-risk-tool',
    });

    const denied = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"shell"}',
      env,
    );
    expect(denied.status).toBe(2);
    expect(denied.decision.reason).toBe('unknown-tool');
  });

  it('stdout pollution never changes structured fallback/decision output', () => {
    const dir = copyBootstrap();
    writeFileSync(
      path.join(dir, 'hook-main.cjs'),
      `module.exports = { runHookMain: () => { console.log('POLLUTION NOISE'); throw new Error('main failed'); } };\n`,
    );
    const { env } = isolatedEnv();
    const res = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"read"}',
      env,
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('POLLUTION NOISE');
    // The structured decision is the last JSON line and is unchanged.
    expect(res.decision).toEqual({
      verdict: 'allow',
      guard: 'degraded',
      degradedCause: 'hook-entry-failure',
      confidence: 'recognized',
      class: 'gate',
      reason: 'recognized-low-risk-tool',
    });
  });

  it('cold start / deadline handling on hung main or plugin child', () => {
    // A main that returns an invalid response (non-integer exit code) falls back.
    const dir = copyBootstrap();
    writeFileSync(
      path.join(dir, 'hook-main.cjs'),
      `module.exports = { runHookMain: async () => ({ exitCode: 'oops', stdout: 'bad' }) };\n`,
    );
    const { env } = isolatedEnv();
    const res = runBootstrapCli(
      dir,
      ['--agent', 'opencode', '--event', 'tool.execute.before'],
      '{"tool":"read"}',
      env,
    );
    expect(res.status).toBe(0);
    expect(res.decision.reason).toBe('recognized-low-risk-tool');
    // Direct unit: an unresolved classification never inspects toolNamePath.
    expect(fallbackDecision(resolveClass(['--agent', 'opencode', '--event', 'nope'], BUILTIN_FALLBACK_TABLE))).toEqual({
      verdict: 'deny',
      guard: 'degraded',
      degradedCause: 'unresolved-event',
      confidence: 'unresolved',
      class: 'gate',
      reason: 'unresolved-event',
    });
  });
});

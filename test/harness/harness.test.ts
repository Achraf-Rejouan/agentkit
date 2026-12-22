import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ChildPool,
  MutualExclusionOracle,
  OracleTripError,
  forceKill,
  makeTempDir,
  makeTempRepo,
} from '../helpers/harness.js';

const pool = new ChildPool();
let killedPid: number | undefined;

afterEach(async () => {
  if (killedPid !== undefined) {
    forceKill(killedPid);
    killedPid = undefined;
  }
  await pool.killAll();
});

describe('fork + IPC barrier harness', () => {
  it('relays hook points and resumes the child without sleeps', async () => {
    const handle = pool.spawn<{ resumed: boolean }>('barrier-echo');
    const data = await handle.waitForHook('ready');
    expect(data).toEqual({ hello: 'child' });
    await handle.resume();
    const result = await handle.result;
    expect(result).toEqual({ ok: true, value: { resumed: true } });
    await handle.exited;
  });

  it('kills children in afterEach even when a test leaves one running', async () => {
    const handle = pool.spawn('hang');
    const pid = handle.child.pid!;
    await handle.waitForHook('forever');
    killedPid = pid;
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it('creates temp git repos with isolated identity and files', () => {
    const repo = makeTempRepo('helper-repo-', { files: { 'a.txt': 'hi\n' } });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('hi\n');
    const name = execFileSync('git', ['log', '-1', '--format=%an <%ae>'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    expect(name).toBe('AgentKit Test <agentkit-test@example.invalid>');
    writeFileSync(path.join(repo, 'b.txt'), 'x');
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(true);
  });
});

describe('mutual-exclusion oracle', () => {
  it('trips on overlapping critical sections and stays clean otherwise', () => {
    const dir = path.join(makeTempDir('oracle-'), 'oracle');
    const oracle = new MutualExclusionOracle(dir);
    const first = oracle.enter('stream');
    expect(first.tripped).toBe(false);
    const second = oracle.enter('stream');
    expect(second.tripped).toBe(true);
    expect(oracle.trips()).toBe(1);
    first.release();
    expect(existsSync(path.join(dir, 'oracle-stream.marker'))).toBe(false);
    const third = oracle.enter('stream');
    expect(third.tripped).toBe(false);
    third.release();
    expect(() => oracle.enterOrThrow('stream')).not.toThrow();
    expect(() => oracle.assertClean()).toThrow(/tripped 1/);
  });

  it('oracle marker uses O_EXCL and throws when requested', () => {
    const dir = path.join(makeTempDir('oracle2-'), 'oracle');
    const oracle = new MutualExclusionOracle(dir);
    const entry = oracle.enter('x');
    expect(() => oracle.enterOrThrow('x')).toThrow(OracleTripError);
    entry.release();
  });
});

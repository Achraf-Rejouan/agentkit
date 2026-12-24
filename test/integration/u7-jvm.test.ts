import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
} from '../../src/modules/verify/trust.js';
import {
  countCheckResults,
  git,
  makeAgentkitShim,
  makeCliFixture,
  makeCtx,
  runCli,
  type CliFixture,
} from '../helpers/cli-helpers.js';

/**
 * U7 end-to-end on a real JVM sample repository (spec §17.1, §17 M2; offline,
 * no network): the check compiles and runs a Java source file with the
 * installed JDK (`java src/Main.java`, single-file launch), the second verify
 * reuses evidence, and the pre-commit hook gates a real commit.
 */

const CONFIG = `version: 1
checks:
  java:
    run: [java, src/Main.java]
    tools: [java]
requirements:
  completion:
    - { check: java, minCoverage: full }
`;

async function approve(fx: CliFixture): Promise<void> {
  const config = loadConfig(fx.repoDir);
  await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
    v: 1,
    subject: {
      kind: 'check-set',
      repoId: fx.repoId,
      digest: checkSetDigest(config.checks),
    },
    decision: 'approved',
    at: '2026-12-24T10:00:00.000Z',
    via: 'tty-prompt',
  });
}

describe('U7 on a JVM sample repo (spec §17.1, §17 M2; M2-R-2)', () => {
  it('first verify runs the check, second reuses evidence spawning nothing, hook commits', async () => {
    const fx = makeCliFixture('u7-jvm-', {
      files: {
        'pom.xml':
          '<?xml version="1.0" encoding="UTF-8"?>\n<project>\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>sample</groupId>\n  <artifactId>jvm-fixture</artifactId>\n  <version>1.0.0</version>\n</project>\n',
        'src/Main.java':
          'public class Main {\n  public static void main(String[] args) {\n    System.out.println("sample-jvm-ok");\n  }\n}\n',
        '.agentkit/config.yml': CONFIG,
      },
    });
    await approve(fx);
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);

    // Run 1: the JVM check executes (javac-in-java single-file launch).
    const first = runCli(fx, ['verify', '--tier', 'commit']);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('gate: verdict=satisfied');
    expect(first.stdout).toContain('check java: source=ran status=passed');
    const afterFirst = countCheckResults(fx);
    expect(afterFirst).toBe(1);

    // Run 2: unchanged tree → evidence reused, nothing new appended.
    const second = runCli(fx, ['verify', '--tier', 'commit']);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('check java: source=reused');
    expect(countCheckResults(fx)).toBe(afterFirst);

    // The pre-commit hook gates a real commit on this sample repo (offline).
    expect(runCli(fx, ['init', '--apply']).status).toBe(0);
    const shim = makeAgentkitShim();
    appendFileSync(
      path.join(fx.repoDir, 'src', 'Main.java'),
      'class Extra {}\n',
    );
    git(fx, ['add', '-A']);
    const commit = spawnSync('git', ['commit', '-m', 'add Extra'], {
      cwd: fx.repoDir,
      env: { ...fx.env, PATH: `${shim}${path.delimiter}${fx.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${commit.stdout ?? ''}${commit.stderr ?? ''}`;
    expect(commit.status).toBe(0);
    expect(output).toContain('verdict=satisfied');
    expect(git(fx, ['log', '--oneline'])).toContain('add Extra');

    // The hook re-ran the check for the changed tree; verify reuses it.
    const afterHook = countCheckResults(fx);
    expect(afterHook).toBe(afterFirst + 1);
    const third = runCli(fx, ['verify', '--tier', 'commit']);
    expect(third.status).toBe(0);
    expect(third.stdout).toContain('check java: source=reused');
    expect(countCheckResults(fx)).toBe(afterHook);
  }, 300_000);
});

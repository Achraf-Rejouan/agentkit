import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildExecContext } from '../../src/modules/verify/exec-context.js';
import { resolveConfig } from '../../src/modules/verify/config.js';
import { runChecks } from '../../src/modules/verify/runner.js';
import { createSalt } from '../../src/store/paths.js';
import { appendRecord } from '../../src/store/log.js';
import { makeLogFixture } from '../helpers/log-helpers.js';
import { makeTempDir, makeTempRepo } from '../helpers/harness.js';

function grepStore(root: string): string {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        chunks.push(readFileSync(full, 'utf8'));
      }
    }
  };
  walk(root);
  return chunks.join('\n');
}

describe('context and privacy (spec §15.2 "Context and privacy", §13.5)', () => {
  it('a canary secret planted in env, argv and command output never appears in any store file (grep the entire store)', async () => {
    const fx = makeLogFixture('privacy-canary-');
    const salt = createSalt(fx.layout, fx.repoId);
    const repoDir = makeTempRepo('privacy-repo-', {
      files: { 'README.md': '# fixture\n' },
    });
    const envCanary = 'canary-env-9f3a1c7e5b2d';
    const argvCanary = 'ghp_canaryArgv8a4f6c2e1b7d0a5f3c9e';
    // The output canary is secret-shaped on purpose: only secrets are
    // redacted from the stored excerpt (§9.5/§13.5), and it must be gone.
    const outputCanary = 'ghp_outputCanary4d6e8f0a1b3c';

    const check = resolveConfig(
      {
        version: 1,
        checks: {
          t: {
            run: ['node', '-e', `console.log(process.env)` , argvCanary],
            env: { affects: ['DEPLOY_URL'] },
            tools: ['node'],
          },
        },
      },
      { repoDir },
    ).checks[0]!;

    const built = buildExecContext({
      check,
      salt,
      repoDir,
      env: { ...process.env, DEPLOY_URL: envCanary },
      probe: (tool) => (tool === 'node' ? 'v26.0.0' : undefined),
    });

    // Evidence-shaped record: exactly what the runner will append (Phase B
    // wires the real writer; the payload shape is pinned here).
    await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'check.result',
      data: {
        v: 1,
        checkId: 't',
        status: 'passed',
        exec: built.context,
        output: { sha256: 'sha256:0'.repeat(6), bytes: 42, truncated: false },
      },
    });

    // The output canary lives only in the runner's captured bytes; the real
    // run below plants all three canaries and the whole store is grepped.
    await runChecks({
      checks: (() => {
        const runCheck = resolveConfig(
          {
            version: 1,
            checks: {
              r: {
                run: [
                  'node',
                  '-e',
                  `console.log(${JSON.stringify(outputCanary)})`,
                  argvCanary,
                ],
                env: { affects: ['DEPLOY_URL'] },
                tools: ['node'],
              },
            },
          },
          { repoDir },
        ).checks[0]!;
        return [runCheck];
      })(),
      salt,
      repoRoot: repoDir,
      layout: fx.layout,
      repoId: fx.repoId,
      lockCtx: fx.ctx,
      session: 'session',
      env: { DEPLOY_URL: envCanary },
      probe: (tool) => (tool === 'node' ? 'v26.0.0' : undefined),
    });

    const store = grepStore(fx.stateRoot);
    expect(store.length).toBeGreaterThan(0);
    expect(store).not.toContain(envCanary);
    expect(store).not.toContain(argvCanary);
    expect(store).not.toContain(outputCanary);
    expect(store).not.toContain('ghp_canaryArgv');
    // Sanity: the canary really was exercised (present in inputs, absent in store).
    expect(JSON.stringify(built.context)).not.toContain(envCanary);
    expect(check.run.join(' ')).toContain(argvCanary);
  });

  it('no absolute path, username or hostname in any log line', async () => {
    const fx = makeLogFixture('privacy-identity-');
    const salt = createSalt(fx.layout, fx.repoId);
    const repoDir = path.join(makeTempDir('privacy-id-repo-'), 'repo');
    const username = os.userInfo().username;
    const hostname = os.hostname();

    const check = resolveConfig(
      { version: 1, checks: { t: { run: ['pnpm', 'test'], tools: ['java'] } } },
      { repoDir },
    ).checks[0]!;
    const built = buildExecContext({
      check,
      salt,
      repoDir,
      probe: (tool) =>
        tool === 'java'
          ? `openjdk 21.0.4 (built ${username}@${hostname} in /home/${username}/jdk)\n`
          : undefined,
    });

    await appendRecord(fx.layout, fx.repoId, 'session', fx.ctx, {
      type: 'check.result',
      data: { v: 1, checkId: 't', status: 'passed', exec: built.context },
    });

    const store = grepStore(fx.stateRoot);
    // Whole-token match: e.g. CI's username "runner" is a substring of the
    // legitimate schema field `runnerSchema`, which is not an identity leak.
    const token = (value: string): RegExp =>
      new RegExp(`(?<![A-Za-z0-9_])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`);
    expect(store).not.toMatch(token(username));
    expect(store).not.toMatch(token(hostname));
    expect(store).not.toContain(`/home/${username}`);
    expect(store).not.toContain(repoDir);
    expect(store).not.toContain(fx.stateRoot);
  });

  it('evidence records carry repo-relative cwd only', () => {
    const fx = makeLogFixture('privacy-cwd-');
    const salt = createSalt(fx.layout, fx.repoId);
    const repoDir = path.join(makeTempDir('privacy-cwd-repo-'), 'repo');
    const check = resolveConfig(
      { version: 1, checks: { t: { run: ['pnpm', 'test'], cwd: './src' } } },
      { repoDir },
    ).checks[0]!;
    const built = buildExecContext({ check, salt, repoDir, probe: () => undefined });

    expect(built.context.parts.cwd).toBe('src');
    expect(path.isAbsolute(built.context.parts.cwd)).toBe(false);
    expect(JSON.stringify(built.context)).not.toContain(repoDir);
    expect(fx.stateRoot).toContain('/'); // fixture sanity
  });
});

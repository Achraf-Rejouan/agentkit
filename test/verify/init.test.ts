import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeTempDir } from '../helpers/harness.js';
import {
  applyInit,
  planInit,
  suggestChecks,
} from '../../src/modules/verify/init.js';
import {
  HOOK_BEGIN_MARKER,
  HOOK_END_MARKER,
  renderHookCommand,
} from '../../src/modules/verify/hook.js';

const NODE_PATH = '/usr/local/bin/node';
const CLI_PATH = '/opt/agentkit/dist/cli.js';
const hookOpts = { nodePath: NODE_PATH, cliPath: CLI_PATH };

function makeRepo(prefix: string, files: Record<string, string>): string {
  const dir = makeTempDir(prefix);
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

describe('init suggestions (spec §9.1, §14; ADR-0004 D9)', () => {
  it('M2-init-1: suggests Node checks from package.json scripts with the lockfile package manager', () => {
    const repoDir = makeRepo('init-node-', {
      'package.json': JSON.stringify({
        name: 'fixture',
        scripts: { lint: 'eslint .', typecheck: 'tsc', test: 'vitest run', other: 'x' },
      }),
      'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    });
    const suggested = suggestChecks(repoDir);
    expect(suggested.map((check) => check.id).sort()).toEqual([
      'lint',
      'test',
      'typecheck',
    ]);
    expect(suggested.every((check) => check.run[0] === 'pnpm')).toBe(true);
    expect(suggested.find((check) => check.id === 'test')!.source).toBe('package.json');
  });

  it('M2-init-2: suggests JVM checks from pom.xml and gradle builds', () => {
    const maven = makeRepo('init-mvn-', { 'pom.xml': '<project/>' });
    expect(suggestChecks(maven)).toEqual([
      { id: 'test', run: ['mvn', '-q', 'test'], tools: ['java', 'mvn'], source: 'pom.xml' },
    ]);

    const gradle = makeRepo('init-gradle-', { 'build.gradle.kts': 'plugins {}' });
    expect(suggestChecks(gradle)).toEqual([
      {
        id: 'gradle-test',
        run: ['gradle', 'test'],
        tools: ['java', 'gradle'],
        source: 'build.gradle',
      },
    ]);
  });

  it('no manifests → no suggestions', () => {
    expect(suggestChecks(makeRepo('init-empty-', {}))).toEqual([]);
  });
});

describe('init pure plan and apply (spec §14 "preview diff (pure plan)"; D9)', () => {
  it('M2-init-3: plan performs no writes; apply performs exactly the preview', () => {
    const repoDir = makeRepo('init-plan-', {
      'package.json': JSON.stringify({ name: 'f', scripts: { test: 'vitest run' } }),
      'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    });
    const hookPath = path.join(repoDir, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    const configPath = path.join(repoDir, '.agentkit', 'config.yml');

    const plan = planInit({ repoDir, hookPath, storeExists: false, ...hookOpts });
    // Pure: nothing written by planning.
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(hookPath)).toBe(false);
    expect(plan.preview.some((line) => line.includes('config.yml'))).toBe(true);
    expect(plan.preview.some((line) => line.includes('install pre-commit hook'))).toBe(true);

    let storeCreated = false;
    const result = applyInit(plan, {
      ensureStoreDirs: () => {
        storeCreated = true;
      },
    });
    expect(result.configWritten).toBe(true);
    expect(result.hookAction).toBe('install');
    expect(result.storeCreated).toBe(true);
    expect(storeCreated).toBe(true);

    const config = readFileSync(configPath, 'utf8');
    expect(config).toContain('version: 1');
    expect(config).toContain('test:');
    const hook = readFileSync(hookPath, 'utf8');
    expect(hook.startsWith('#!/bin/sh')).toBe(true);
    expect(hook).toContain(HOOK_BEGIN_MARKER);
    expect(hook).toContain(HOOK_END_MARKER);
    const command = renderHookCommand(hookOpts);
    expect(command).toContain(NODE_PATH);
    expect(command).toContain(CLI_PATH);
    expect(command).toContain('verify --tier commit');
    const beginAt = hook.indexOf(HOOK_BEGIN_MARKER);
    const commandAt = hook.indexOf(command);
    const endAt = hook.indexOf(HOOK_END_MARKER);
    expect(beginAt).toBeGreaterThanOrEqual(0);
    expect(commandAt).toBeGreaterThan(beginAt);
    expect(endAt).toBeGreaterThan(commandAt);
  });

  it('M2-init-4: init is idempotent and never overwrites an existing config', () => {
    const repoDir = makeRepo('init-idem-', {
      'package.json': JSON.stringify({ name: 'f', scripts: { test: 'vitest run' } }),
      '.agentkit/config.yml': 'version: 1\nchecks: {}\nrequirements:\n  completion: []\n',
    });
    const hookPath = path.join(repoDir, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });

    const plan = planInit({ repoDir, hookPath, storeExists: true, ...hookOpts });
    expect(plan.existingConfig).toBeDefined();
    expect(plan.nextConfig).toBeUndefined();
    expect(plan.preview[0]).toContain('already exists');

    applyInit(plan, { ensureStoreDirs: () => {} });
    const configPath = path.join(repoDir, '.agentkit', 'config.yml');
    expect(readFileSync(configPath, 'utf8')).toContain('checks: {}'); // untouched

    // Second run: hook already installed, store exists → no-op plan.
    const again = planInit({ repoDir, hookPath, storeExists: true, ...hookOpts });
    expect(again.hook.action).toBe('already');
    expect(again.storeInit).toBe(false);
    const result = applyInit(again, {
      ensureStoreDirs: () => {
        throw new Error('must not run');
      },
    });
    expect(result.configWritten).toBe(false);
    expect(result.hookAction).toBe('already');
    expect(result.storeCreated).toBe(false);
  });

  it('M2-init-5: init never clobbers a user-authored pre-commit hook (D6)', () => {
    const repoDir = makeRepo('init-userhook-', {});
    const hookPath = path.join(repoDir, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    const userHook = '#!/bin/sh\necho user hook\n';
    writeFileSync(hookPath, userHook, { mode: 0o755 });

    const plan = planInit({ repoDir, hookPath, storeExists: true, ...hookOpts });
    expect(plan.hook.action).toBe('refuse');
    expect(plan.preview.some((line) => line.startsWith('!'))).toBe(true);

    applyInit(plan, { ensureStoreDirs: () => {} });
    expect(readFileSync(hookPath, 'utf8')).toBe(userHook);
  });
});

import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realFsOps } from '../../src/store/fsops.js';
import {
  CLI_LOCK_TIMEOUT_MS,
  type LockContext,
} from '../../src/store/lock.js';
import { createRealReaders } from '../../src/store/process.js';
import {
  computeRepoId,
  createLayout,
  ensureRepoDirs,
  type StoreLayout,
} from '../../src/store/paths.js';

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
/** Built once per vitest run by vitest.global-setup.ts (no per-file builds). */
export const cliPath = path.join(projectRoot, '.test-build', 'src', 'cli.js');

export interface CliFixture {
  root: string;
  home: string;
  repoDir: string;
  xdgState: string;
  stateRoot: string;
  layout: StoreLayout;
  repoId: string;
  env: NodeJS.ProcessEnv;
}

export interface CliFixtureOptions {
  files?: Record<string, string>;
  ensureDirs?: boolean;
  /** Commit identity for git operations inside the fixture. */
  identity?: { name: string; email: string };
}

/** Temp git repo + isolated HOME/XDG_STATE_HOME (spec §15: never touch real env). */
export function makeCliFixture(
  prefix: string,
  options: CliFixtureOptions = {},
): CliFixture {
  const base = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
  const root = mkdtempSync(path.join(base, prefix));
  const home = path.join(root, 'home');
  const xdgState = path.join(root, 'xdg-state');
  const repoDir = path.join(root, 'repo');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(xdgState, { recursive: true, mode: 0o700 });
  mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });

  const identity = options.identity ?? { name: 'AgentKit Test', email: 'test@example.invalid' };
  for (const [rel, content] of Object.entries(options.files ?? {})) {
    const target = path.join(repoDir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_STATE_HOME: xdgState,
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
  const stateRoot = path.join(xdgState, 'agentkit');
  const layout = createLayout(stateRoot);
  const repoId = computeRepoId(path.join(repoDir, '.git'));
  if (options.ensureDirs !== false) {
    ensureRepoDirs(layout, repoId);
  }
  return { root, home, repoDir, xdgState, stateRoot, layout, repoId, env };
}

export function git(fx: CliFixture, args: string[]): string {
  return execFileSync('git', args, { cwd: fx.repoDir, env: fx.env, encoding: 'utf8' });
}

/** Real lock context for in-process store writes against a CLI fixture. */
export function makeCtx(fx: CliFixture): LockContext {
  return {
    stateRoot: fx.stateRoot,
    fs: realFsOps,
    readers: createRealReaders(),
    timeoutMs: CLI_LOCK_TIMEOUT_MS,
  };
}

export function runCli(
  fx: CliFixture,
  args: string[],
  options: { input?: string; pathPrepend?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...fx.env };
  if (options.pathPrepend !== undefined) {
    env.PATH = `${options.pathPrepend}${path.delimiter}${env.PATH ?? ''}`;
  }
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: fx.repoDir,
    env,
    encoding: 'utf8',
    input: options.input ?? '',
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Run the CLI under a pseudo-terminal (util-linux `script`). */
export function runCliTty(
  fx: CliFixture,
  args: string[],
  input = '',
): { status: number | null; stdout: string; stderr: string } {
  const cmd = [process.execPath, cliPath, ...args].map((s) => JSON.stringify(s)).join(' ');
  const result = spawnSync('script', ['-qec', cmd, '/dev/null'], {
    cwd: fx.repoDir,
    env: fx.env,
    encoding: 'utf8',
    input,
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Directory containing an `agentkit` shim that runs the built CLI — used so a
 * repo pre-commit hook (`agentkit verify --tier commit`) resolves inside the
 * test sandbox without any global install.
 */
export function makeAgentkitShim(): string {
  const base = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
  const dir = mkdtempSync(path.join(base, 'agentkit-shim-'));
  const shim = path.join(dir, 'agentkit');
  writeFileSync(
    shim,
    `#!/bin/sh\nexec "${process.execPath}" "${cliPath}" "$@"\n`,
    { mode: 0o755 },
  );
  return dir;
}

/** Count `check.result` records across a repo's streams (fresh-run evidence). */
export function countCheckResults(fx: CliFixture): number {
  const dir = fx.layout.streamsDir(fx.repoId);
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.jsonl')) continue;
    const text = readFileSync(path.join(dir, entry), 'utf8');
    for (const line of text.split('\n')) {
      if (line === '') continue;
      const record = JSON.parse(line) as { type?: string };
      if (record.type === 'check.result') total += 1;
    }
  }
  return total;
}

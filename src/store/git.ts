import { spawnSync, type SpawnSyncOptions } from 'node:child_process';

export class GitCommandRejectedError extends Error {
  readonly code = 'git-command-rejected';
  constructor(reason: string) {
    super(`Rejected git invocation: ${reason}`);
    this.name = 'GitCommandRejectedError';
  }
}

export class GitError extends Error {
  readonly code = 'git-error';
  readonly status: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
  constructor(message: string, status: number | null, stderr: string, timedOut: boolean) {
    super(message);
    this.name = 'GitError';
    this.status = status;
    this.stderr = stderr;
    this.timedOut = timedOut;
  }
}

const ALLOWED_SUBCOMMANDS = new Set([
  'rev-parse',
  'ls-files',
  'update-index',
  'write-tree',
  'diff-tree',
  'config',
  'cat-file',
]);

const FORBIDDEN_ANYWHERE = new Set([
  '--ext-diff',
  '--textconv',
  '--filters',
  '--no-filters',
  '--batch',
  '--batch-check',
  '--batch-all-objects',
  '--allow-unknown-type',
]);

function reject(reason: string): never {
  throw new GitCommandRejectedError(reason);
}

export function validateGitArgs(args: readonly string[]): void {
  if (args.length === 0) {
    reject('missing subcommand');
  }
  const subcommand = args[0]!;
  if (!ALLOWED_SUBCOMMANDS.has(subcommand)) {
    reject(`subcommand "${subcommand}" is not whitelisted`);
  }
  for (const arg of args) {
    if (FORBIDDEN_ANYWHERE.has(arg)) {
      reject(`option "${arg}" is not allowed`);
    }
  }
  const rest = args.slice(1);
  switch (subcommand) {
    case 'ls-files': {
      for (const arg of rest) {
        if (arg === '-m' || arg === '--modified') {
          reject('ls-files -m/--modified is forbidden (can invoke filters/fsmonitor)');
        }
        if (/^-[^-]*m/.test(arg)) {
          reject('ls-files with -m is forbidden');
        }
      }
      break;
    }
    case 'update-index': {
      if (!rest.includes('--index-info')) {
        reject('update-index is only allowed with --index-info');
      }
      const permitted = new Set(['--index-info', '-z', '--add', '--replace']);
      for (const arg of rest) {
        if (arg.startsWith('-') && !permitted.has(arg)) {
          reject(`update-index option "${arg}" is not allowed`);
        }
      }
      break;
    }
    case 'write-tree': {
      if (!rest.includes('--missing-ok')) {
        reject('write-tree is only allowed with --missing-ok');
      }
      for (const arg of rest) {
        if (arg.startsWith('-') && arg !== '--missing-ok') {
          reject(`write-tree option "${arg}" is not allowed`);
        }
      }
      break;
    }
    case 'diff-tree': {
      if (!rest.includes('--name-only')) {
        reject('diff-tree is only allowed with --name-only');
      }
      break;
    }
    case 'config': {
      if (!rest.includes('--get')) {
        reject('config is only allowed with --get');
      }
      break;
    }
    case 'rev-parse': {
      break;
    }
    case 'cat-file': {
      // M4 D3 / proposed §7.2 erratum: only `cat-file blob <oid>`.
      if (rest.length !== 2 || rest[0] !== 'blob') {
        reject('cat-file is only allowed as `cat-file blob <oid>`');
      }
      const oid = rest[1] ?? '';
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) {
        reject('cat-file oid must be 40 or 64 lowercase hex characters');
      }
      break;
    }
  }
}

function buildEnv(
  baseEnv: NodeJS.ProcessEnv,
  indexFile: string | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || key.startsWith('GIT_')) {
      continue;
    }
    env[key] = value;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.LC_ALL = 'C';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  if (indexFile !== undefined) {
    env.GIT_INDEX_FILE = indexFile;
  }
  return env;
}

export interface GitRunOptions {
  cwd: string;
  indexFile?: string;
  timeoutMs?: number;
  input?: string | Buffer;
  allowFailure?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface GitResult {
  status: number;
  stdout: Buffer;
  stderr: Buffer;
}

export const DEFAULT_GIT_TIMEOUT_MS = 10_000;

export function runGit(args: readonly string[], options: GitRunOptions): GitResult {
  validateGitArgs(args);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Git timeout must be positive');
  }
  const spawnOptions: SpawnSyncOptions = {
    cwd: options.cwd,
    env: buildEnv(options.env ?? process.env, options.indexFile),
    timeout: timeoutMs,
    input: options.input,
    encoding: null,
    maxBuffer: 256 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  };
  const result = spawnSync(
    'git',
    ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
    spawnOptions,
  );
  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0);
  const stderr = Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.alloc(0);
  if (result.error !== undefined) {
    const error = result.error as NodeJS.ErrnoException;
    const timedOut = error.code === 'ETIMEDOUT';
    if (options.allowFailure === true) {
      return { status: -1, stdout, stderr };
    }
    throw new GitError(
      timedOut
        ? `git ${args[0] ?? ''} timed out after ${timeoutMs} ms`
        : `git ${args[0] ?? ''} failed to start: ${error.message}`,
      null,
      stderr.toString('utf8'),
      timedOut,
    );
  }
  const status = result.status ?? -1;
  if (status !== 0 && options.allowFailure !== true) {
    throw new GitError(
      `git ${args[0] ?? ''} exited with status ${status}`,
      status,
      stderr.toString('utf8'),
      false,
    );
  }
  return { status, stdout, stderr };
}

export function runGitText(args: readonly string[], options: GitRunOptions): string {
  return runGit(args, options).stdout.toString('utf8').trim();
}

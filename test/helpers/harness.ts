import { fork, execFileSync, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

export function makeTempDir(prefix: string): string {
  const base = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
  mkdirSync(base, { recursive: true });
  return mkdtempSync(path.join(base, prefix));
}

export function childEntryPath(name: string): string {
  return path.join(projectRoot, '.test-build', 'test', 'children', `${name}.js`);
}

export interface TempRepoOptions {
  files?: Record<string, string | Buffer>;
  commit?: boolean;
  git?: {
    user?: { name: string; email: string };
  };
}

export function makeTempRepo(prefix = 'repo-', options: TempRepoOptions = {}): string {
  const dir = makeTempDir(prefix);
  const repo = path.join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: process.env });
  const files = options.files ?? {};
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(repo, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  if (options.commit !== false) {
    execFileSync('git', ['add', '-A'], { cwd: repo, env: process.env });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], {
      cwd: repo,
      env: process.env,
    });
  }
  return repo;
}

export interface ChildResult<T = unknown> {
  ok: true;
  value: T;
}

export interface ChildFailure {
  ok: false;
  message: string;
  stack?: string;
}

export class ChildHandle<T = unknown> {
  readonly child: ChildProcess;
  readonly entry: string;
  readonly args: string[];
  readonly stdoutChunks: Buffer[] = [];
  readonly stderrChunks: Buffer[] = [];
  private readonly hookWaiters = new Map<string, Array<(data: unknown) => void>>();
  private readonly hookSeen = new Map<string, unknown[]>();
  private readonly hookListeners = new Map<string, Array<(data: unknown) => void>>();
  private resultResolve!: (result: ChildResult<T> | ChildFailure) => void;
  readonly result: Promise<ChildResult<T> | ChildFailure>;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  killed = false;

  private hasResult = false;
  private readonly ready: Promise<void>;

  constructor(entry: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
    this.entry = entry;
    this.args = args;
    let resolveResult!: (result: ChildResult<T> | ChildFailure) => void;
    this.result = new Promise((resolve) => {
      resolveResult = resolve;
    });
    this.resultResolve = resolveResult;
    this.child = fork(childEntryPath(entry), args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.child.stdout?.on('data', (chunk: Buffer) => this.stdoutChunks.push(chunk));
    this.child.stderr?.on('data', (chunk: Buffer) => this.stderrChunks.push(chunk));
    this.child.on('message', (message: unknown) => {
      const msg = message as { type?: string; name?: string; data?: unknown; value?: unknown; message?: string; stack?: string };
      if (msg.type === 'hook') {
        const listeners = this.hookListeners.get(msg.name ?? '');
        if (listeners !== undefined) {
          for (const listener of [...listeners]) {
            listener(msg.data);
          }
        }
        const waiters = this.hookWaiters.get(msg.name ?? '');
        if (waiters !== undefined && waiters.length > 0) {
          const waiter = waiters.shift()!;
          waiter(msg.data);
        } else {
          const seen = this.hookSeen.get(msg.name ?? '') ?? [];
          seen.push(msg.data);
          this.hookSeen.set(msg.name ?? '', seen);
        }
      } else if (msg.type === 'result') {
        this.hasResult = true;
        this.resultResolve({ ok: true, value: msg.value as T });
      } else if (msg.type === 'error') {
        this.hasResult = true;
        this.resultResolve({
          ok: false,
          message: msg.message ?? 'unknown child error',
          stack: msg.stack,
        });
      }
    });
    this.exited = new Promise((resolve) => {
      this.child.on('exit', (code, signal) => {
        resolve({ code, signal });
        if (!this.killed && !this.hasResult) {
          this.hasResult = true;
          this.resultResolve({
            ok: false,
            message: `child exited before result (code=${String(code)}, signal=${String(signal)}): ${this.stderr()}`,
          });
        }
      });
    });
    this.ready = new Promise((resolve) => {
      this.child.once('spawn', () => resolve());
    });
  }

  waitForHook(name: string, timeoutMs = 15_000): Promise<unknown> {
    const seen = this.hookSeen.get(name);
    if (seen !== undefined && seen.length > 0) {
      const data = seen.shift();
      return Promise.resolve(data);
    }
    return new Promise((resolve, reject) => {
      const waiters = this.hookWaiters.get(name) ?? [];
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for hook "${name}" from ${this.entry}; ` +
              `alive=${String(this.child.exitCode === null && this.child.signalCode === null)} ` +
              `exitCode=${String(this.child.exitCode)} signal=${String(this.child.signalCode)}; ` +
              `stderr=${this.stderr()}`,
          ),
        );
      }, timeoutMs);
      waiters.push((data) => {
        clearTimeout(timer);
        resolve(data);
      });
      this.hookWaiters.set(name, waiters);
    });
  }

  /**
   * Persistent hook listener: fires for every message of `name`, without the
   * FIFO waiter/queue bookkeeping of `waitForHook`. Returns an unsubscribe
   * function. Used by stress tests that must observe notify-mode hooks whose
   * occurrences are not known in advance (e.g. a `critical` notify that is
   * skipped on a failed acquisition).
   */
  onHook(name: string, listener: (data: unknown) => void): () => void {
    const listeners = this.hookListeners.get(name) ?? [];
    listeners.push(listener);
    this.hookListeners.set(name, listeners);
    return () => {
      const current = this.hookListeners.get(name) ?? [];
      const index = current.indexOf(listener);
      if (index >= 0) {
        current.splice(index, 1);
      }
    };
  }

  async resume(): Promise<void> {
    if (this.child.connected) {
      this.child.send({ type: 'resume' });
    }
  }

  stderr(): string {
    return Buffer.concat(this.stderrChunks).toString('utf8');
  }

  stdout(): string {
    return Buffer.concat(this.stdoutChunks).toString('utf8');
  }

  kill(signal: NodeJS.Signals = 'SIGKILL'): void {
    this.killed = true;
    if (this.child.exitCode === null && this.child.signalCode === null) {
      try {
        this.child.kill(signal);
      } catch {
        // already gone
      }
    }
  }

  async waitForExit(timeoutMs = 5_000): Promise<void> {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, timeoutMs));
    await Promise.race([this.exited.then(() => undefined), timeout]);
  }

  markResult(): void {
    this.hasResult = true;
  }
}

export class ChildPool {
  readonly handles: Array<Pick<ChildHandle, 'kill' | 'waitForExit'>> = [];

  spawn<T = unknown>(
    entry: string,
    args: string[] = [],
    env: NodeJS.ProcessEnv = {},
    cwd: string = projectRoot,
  ): ChildHandle<T> {
    const handle = new ChildHandle<T>(entry, args, { ...process.env, ...env }, cwd);
    this.handles.push(handle);
    return handle;
  }

  async killAll(): Promise<void> {
    for (const handle of this.handles) {
      handle.kill('SIGKILL');
    }
    await Promise.all(this.handles.map((handle) => handle.waitForExit(2000)));
    this.handles.length = 0;
  }
}

export function forceKill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }
}

export class OracleTripError extends Error {
  constructor(section: string) {
    super(`Mutual-exclusion oracle tripped for section ${section}`);
    this.name = 'OracleTripError';
  }
}

function tripLogPath(dir: string): string {
  return path.join(dir, 'oracle-trips.log');
}

function markerPath(dir: string, section: string): string {
  return path.join(dir, `oracle-${section}.marker`);
}

export function readOracleTrips(dir: string): number {
  const log = tripLogPath(dir);
  if (!existsSync(log)) {
    return 0;
  }
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0).length;
}

export interface OracleEntry {
  tripped: boolean;
  release(): void;
}

export class MutualExclusionOracle {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  enter(section: string): OracleEntry {
    const marker = markerPath(this.dir, section);
    try {
      const fd = openSync(marker, 'wx', 0o600);
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      let released = false;
      return {
        tripped: false,
        release: () => {
          if (!released) {
            released = true;
            try {
              unlinkSync(marker);
            } catch {
              // marker already gone
            }
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
      // Record the overlap for cross-process aggregation.
      const fd = openSync(tripLogPath(this.dir), 'a', 0o600);
      try {
        writeSync(fd, `${JSON.stringify({ section, pid: process.pid })}\n`);
      } finally {
        closeSync(fd);
      }
      return { tripped: true, release: () => undefined };
    }
  }

  enterOrThrow(section: string): OracleEntry {
    const entry = this.enter(section);
    if (entry.tripped) {
      throw new OracleTripError(section);
    }
    return entry;
  }

  assertClean(): void {
    const trips = readOracleTrips(this.dir);
    if (trips !== 0) {
      throw new Error(`Mutual-exclusion oracle tripped ${trips} time(s)`);
    }
  }

  trips(): number {
    return readOracleTrips(this.dir);
  }
}

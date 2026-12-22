import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { TracingFsOps, realFsOps } from '../../src/store/fsops.js';
import {
  LockAcquisitionError,
  beginAppendFence,
  finishAppendFence,
  acquireLock,
  releaseLock,
  type LockContext,
  type LockHandle,
  type LockHookContext,
  type LockHooks,
} from '../../src/store/lock.js';
import { createRealReaders } from '../../src/store/process.js';
import { barrierPoint, barrierPointNotify, runChild } from './barrier.js';

interface WorkerOptions {
  mode?: 'acquire' | 'hold' | 'holder-fence' | 'stress';
  iterations?: number;
  hooks?: string[];
  hookModes?: Record<string, 'barrier' | 'notify'>;
  oracleDir?: string;
  oracleSection?: string;
  forceDeadPid?: number;
  traceFile?: string;
}

function enterOracle(dir: string | undefined, section: string): { tripped: boolean; release(): void } {
  if (dir === undefined) {
    return { tripped: false, release: () => undefined };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const marker = path.join(dir, `oracle-${section}.marker`);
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
            // ignore
          }
        }
      },
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    const fd = openSync(path.join(dir, 'oracle-trips.log'), 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ section, pid: process.pid })}\n`);
    } finally {
      closeSync(fd);
    }
    return { tripped: true, release: () => undefined };
  }
}

function serializeHandle(handle: LockHandle) {
  return {
    base: handle.base,
    lockPath: handle.lockPath,
    owner: handle.owner,
    instance: {
      dev: handle.instance.dev.toString(),
      ino: handle.instance.ino.toString(),
      nonce: handle.instance.nonce,
      ownerBytesDigest: handle.instance.ownerBytesDigest,
    },
    takeover: handle.takeover ?? null,
  };
}

function hookContextInfo(ctx: LockHookContext) {
  return {
    base: ctx.base,
    pid: ctx.pid,
    nonce: ctx.nonce,
    liveness: ctx.liveness ?? null,
    ownerPid: ctx.owner?.pid ?? null,
    stalePath: ctx.stalePath ?? null,
    instance:
      ctx.instance === undefined
        ? null
        : {
            dev: ctx.instance.dev.toString(),
            ino: ctx.instance.ino.toString(),
            nonce: ctx.instance.nonce,
          },
  };
}

runChild(async () => {
  const base = process.argv[2]!;
  const stateRoot = process.argv[3]!;
  const timeoutMs = Number(process.argv[4] ?? '5000');
  const options = JSON.parse(process.argv[5] ?? '{}') as WorkerOptions;
  const fs = options.traceFile === undefined ? realFsOps : new TracingFsOps(realFsOps, options.traceFile);
  const baseReaders = createRealReaders();
  const livenessLog: unknown[] = [];
  const pushLog = (entry: unknown): void => {
    livenessLog.push(entry);
    if (livenessLog.length > 50) {
      livenessLog.shift();
    }
  };
  const loggedReaders =
    options.mode === 'stress'
      ? {
          ...baseReaders,
          kill0: (pid: number) => {
            const result = baseReaders.kill0(pid);
            pushLog({ call: 'kill0', pid, result, at: Date.now() });
            return result;
          },
          readIdentity: (pid: number) => {
            const result = baseReaders.readIdentity(pid);
            pushLog({ call: 'readIdentity', pid, result, at: Date.now() });
            return result;
          },
          ownIdentity: () => {
            const result = baseReaders.ownIdentity();
            pushLog({ call: 'ownIdentity', result, at: Date.now() });
            return result;
          },
        }
      : baseReaders;
  const readers =
    options.forceDeadPid === undefined
      ? loggedReaders
      : {
          ...loggedReaders,
          kill0: (pid: number) =>
            pid === options.forceDeadPid ? ('esrch' as const) : loggedReaders.kill0(pid),
        };
  const hooks: LockHooks = {};
  const hookCalls = new Set<string>();
  for (const name of options.hooks ?? []) {
    const hookName = name as keyof LockHooks;
    const mode = options.hookModes?.[name] ?? 'barrier';
    const fn = async (ctx: LockHookContext): Promise<void> => {
      const data = hookContextInfo(ctx);
      if (mode === 'notify' || hookCalls.has(name)) {
        barrierPointNotify(name, data);
        return;
      }
      hookCalls.add(name);
      await barrierPoint(name, data);
    };
    (hooks as Record<string, (ctx: LockHookContext) => Promise<void>>)[hookName as string] = fn;
  }
  const ctx: LockContext = {
    stateRoot,
    fs,
    readers,
    timeoutMs,
    hooks,
  };
  const oracleDir = options.oracleDir;
  const section = options.oracleSection ?? 'stream';
  const mode = options.mode ?? 'acquire';

  if (mode === 'stress') {
    const iterations = options.iterations ?? 5;
    let trippedCount = 0;
    for (let i = 0; i < iterations; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 8)));
      let handle: LockHandle;
      try {
        handle = await acquireLock(base, ctx);
      } catch (error) {
        if (error instanceof LockAcquisitionError) {
          let diagnostic = '';
          if (error.failure === 'lock-ambiguous' || error.failure === 'lock-held-foreign') {
            try {
              const raw = readFileSync(path.join(`${base}.lock`, 'owner.json'), 'utf8');
              const parsed = JSON.parse(raw) as { pid?: number; host?: string; identity?: unknown; createdAt?: string };
              const ownerPid = parsed.pid;
              const ps = ownerPid === undefined
                ? null
                : spawnSync('ps', ['-o', 'lstart=', '-p', String(ownerPid)], {
                    encoding: 'utf8',
                    env: { ...process.env, LC_ALL: 'C' },
                  });
              diagnostic = ` diagnostic=${JSON.stringify({
                owner: parsed,
                self: baseReaders.self(),
                ownIdentity: baseReaders.ownIdentity(),
                writeIdentity: ownerPid === undefined ? null : baseReaders.readIdentity(ownerPid),
                kill0: ownerPid === undefined ? null : baseReaders.kill0(ownerPid),
                psStatus: ps?.status,
                psStdout: ps?.stdout,
                psStderr: ps?.stderr,
              })}`;
            } catch (diagError) {
              diagnostic = ` diagnostic-error=${String(diagError)}`;
            }
          }
          throw new Error(
            `stress acquire failed: ${error.failure}: ${error.message}${diagnostic} livenessLog=${JSON.stringify(livenessLog)}`,
          );
        }
        throw error;
      }
      const entry = enterOracle(oracleDir, section);
      if (entry.tripped) {
        trippedCount += 1;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 4)));
      entry.release();
      await releaseLock(handle, { fs, readers, hooks, stateRoot });
      await barrierPoint('idle', { pid: process.pid, iteration: i });
    }
    return { outcome: 'stress', iterations, trippedCount, pid: process.pid };
  }

  let handle: LockHandle;
  try {
    handle = await acquireLock(base, ctx);
  } catch (error) {
    if (error instanceof LockAcquisitionError) {
      return {
        outcome: 'failed',
        failure: error.failure,
        message: error.message,
        pid: process.pid,
        oracleTripLog: oracleDir !== undefined && existsSync(path.join(oracleDir, 'oracle-trips.log'))
          ? readFileSync(path.join(oracleDir, 'oracle-trips.log'), 'utf8')
          : '',
      };
    }
    return {
      outcome: 'error',
      failure: 'internal',
      message: error instanceof Error ? error.message : String(error),
      pid: process.pid,
    };
  }
  const info = serializeHandle(handle);

  if (mode === 'hold') {
    const entry = enterOracle(oracleDir, section);
    await barrierPoint('acquired', { ...info, tripped: entry.tripped, pid: process.pid });
    entry.release();
    const release = await releaseLock(handle, { fs, readers, hooks, stateRoot });
    return { outcome: 'acquired', handle: info, release, pid: process.pid };
  }

  if (mode === 'holder-fence') {
    const entry = enterOracle(oracleDir, section);
    const fence = await beginAppendFence(handle, { fs, readers, hooks, stateRoot });
    let wrote = false;
    if (fence.ok) {
      const streamFile = path.join(stateRoot, 'fence-output.txt');
      const fd = openSync(streamFile, 'a', 0o600);
      try {
        const buffer = Buffer.from('B\n');
        const size0 = fs.fstat(fd).size;
        const written = fs.write(fd, buffer, 0, buffer.length, null);
        const finish = finishAppendFence(handle, { fs, stateRoot }, fd, size0, written);
        if (finish.ok) {
          wrote = true;
        } else {
          entry.release();
          return {
            outcome: 'acquired',
            handle: info,
            fence,
            finish,
            wrote,
            tripped: entry.tripped,
            pid: process.pid,
          };
        }
      } finally {
        closeSync(fd);
      }
    }
    entry.release();
    const release = await releaseLock(handle, { fs, readers, hooks, stateRoot });
    return {
      outcome: 'acquired',
      handle: info,
      fence,
      wrote,
      tripped: entry.tripped,
      release,
      pid: process.pid,
    };
  }

  const entry = enterOracle(oracleDir, section);
  await barrierPoint('critical', { ...info, tripped: entry.tripped, pid: process.pid });
  entry.release();
  const release = await releaseLock(handle, { fs, readers, hooks, stateRoot });
  return {
    outcome: 'acquired',
    handle: info,
    release,
    tripped: entry.tripped,
    pid: process.pid,
  };
});

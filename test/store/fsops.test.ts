import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TracingFsOps,
  readTrace,
  realFsOps,
  type FsOps,
} from '../../src/store/fsops.js';

describe('FsOps and tracing wrapper', () => {
  it('records only mutating operations per process', () => {
    const root = mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, 'fsops-'));
    const sink = path.join(root, 'trace.jsonl');
    const tracing = new TracingFsOps(realFsOps, sink);
    const dir = path.join(root, 'd');
    tracing.mkdir(dir, 0o700);
    tracing.lstat(dir);
    tracing.exists(dir);
    const fd = tracing.open(path.join(dir, 'f'), 'wx', 0o600);
    tracing.write(fd, Buffer.from('abc'), 0, 3, null);
    tracing.fsync(fd);
    tracing.close(fd);
    tracing.readFile(path.join(dir, 'f'));
    tracing.rename(path.join(dir, 'f'), path.join(dir, 'g'));
    tracing.removeFile(path.join(dir, 'g'));
    tracing.rm(dir, { recursive: true, force: true });

    expect(tracing.entries.map((entry) => entry.op)).toEqual([
      'mkdir',
      'open',
      'write',
      'rename',
      'removeFile',
      'rm',
    ]);
    for (const entry of tracing.entries) {
      expect(entry.pid).toBe(process.pid);
    }
    const onDisk = readTrace(sink);
    expect(onDisk).toEqual(tracing.entries);
  });

  it('supports an injected shim for failure simulation', () => {
    const root = mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, 'fsops-shim-'));
    const shim: FsOps = {
      ...realFsOps,
      rename: () => {
        const error = new Error('EIO injected') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      },
    };
    const file = path.join(root, 'x');
    realFsOps.writeFile(file, 'data', 0o600);
    expect(existsSync(file)).toBe(true);
    expect(() => shim.rename(file, path.join(root, 'y'))).toThrow(/EIO/);
    expect(readFileSync(file, 'utf8')).toBe('data');
  });

  it('tracing wrapper delegates to injected shim', () => {
    const root = mkdtempSync(path.join(process.env.AGENTKIT_TEST_ROOT!, 'fsops-trace-'));
    const calls: string[] = [];
    const shim: FsOps = {
      ...realFsOps,
      mkdir: (target, mode) => {
        calls.push(`mkdir:${target}:${mode}`);
        realFsOps.mkdir(target, mode);
      },
    };
    const tracing = new TracingFsOps(shim);
    tracing.mkdir(path.join(root, 'z'), 0o700);
    expect(calls).toEqual([`mkdir:${path.join(root, 'z')}:448`]);
    expect(tracing.entries).toHaveLength(1);
  });
});

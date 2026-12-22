import type { BigIntStats } from 'node:fs';
import * as fs from 'node:fs';

export interface FsOps {
  lstat(path: string): BigIntStats;
  stat(path: string): BigIntStats;
  mkdir(path: string, mode?: number): void;
  rename(oldPath: string, newPath: string): void;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  removeFile(path: string): void;
  open(path: string, flags: string | number, mode?: number): number;
  close(fd: number): void;
  read(fd: number, buffer: Buffer, offset: number, length: number, position: number | null): number;
  write(fd: number, buffer: Buffer, offset: number, length: number, position: number | null): number;
  fstat(fd: number): BigIntStats;
  ftruncate(fd: number, length: number): void;
  fsync(fd: number): void;
  readdir(path: string): string[];
  readFile(path: string): Buffer;
  writeFile(path: string, data: Buffer | string, mode?: number): void;
  exists(path: string): boolean;
  chmod(path: string, mode: number): void;
}

export const realFsOps: FsOps = {
  lstat: (path) => fs.lstatSync(path, { bigint: true }),
  stat: (path) => fs.statSync(path, { bigint: true }),
  mkdir: (path, mode = 0o700) => fs.mkdirSync(path, { mode }),
  rename: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
  rm: (path, options) => fs.rmSync(path, options),
  removeFile: (path) => fs.unlinkSync(path),
  open: (path, flags, mode) =>
    mode === undefined ? fs.openSync(path, flags) : fs.openSync(path, flags, mode),
  close: (fd) => fs.closeSync(fd),
  read: (fd, buffer, offset, length, position) =>
    fs.readSync(fd, buffer, offset, length, position),
  write: (fd, buffer, offset, length, position) =>
    fs.writeSync(fd, buffer, offset, length, position),
  fstat: (fd) => fs.fstatSync(fd, { bigint: true }),
  ftruncate: (fd, length) => fs.ftruncateSync(fd, length),
  fsync: (fd) => fs.fsyncSync(fd),
  readdir: (path) => fs.readdirSync(path),
  readFile: (path) => fs.readFileSync(path),
  writeFile: (path, data, mode = 0o600) => fs.writeFileSync(path, data, { mode }),
  exists: (path) => fs.existsSync(path),
  chmod: (path, mode) => fs.chmodSync(path, mode),
};

export interface TraceEntry {
  pid: number;
  op: string;
  paths: string[];
  detail?: Record<string, string | number | boolean>;
}

export function isMutatingOp(op: string, detail?: Record<string, string | number | boolean>): boolean {
  if (op === 'mkdir' || op === 'rename' || op === 'rm' || op === 'removeFile') {
    return true;
  }
  if (op === 'ftruncate' || op === 'chmod' || op === 'write' || op === 'writeFile') {
    return true;
  }
  if (op === 'open') {
    return typeof detail?.flags === 'string'
      ? /[wa+]/.test(detail.flags)
      : typeof detail?.flags === 'number'
        ? (detail.flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0
        : false;
  }
  return false;
}

export class TracingFsOps implements FsOps {
  readonly base: FsOps;
  readonly sinkFile: string | undefined;
  readonly entries: TraceEntry[] = [];

  constructor(base: FsOps = realFsOps, sinkFile?: string) {
    this.base = base;
    this.sinkFile = sinkFile;
  }

  private record(op: string, paths: string[], detail?: Record<string, string | number | boolean>): void {
    if (!isMutatingOp(op, detail)) {
      return;
    }
    const entry: TraceEntry = { pid: process.pid, op, paths };
    if (detail !== undefined) {
      entry.detail = detail;
    }
    this.entries.push(entry);
    if (this.sinkFile !== undefined) {
      // Written directly so trace appends are not themselves traced.
      fs.appendFileSync(this.sinkFile, `${JSON.stringify(entry)}\n`);
    }
  }

  lstat(path: string): BigIntStats {
    return this.base.lstat(path);
  }
  stat(path: string): BigIntStats {
    return this.base.stat(path);
  }
  mkdir(path: string, mode?: number): void {
    this.record('mkdir', [path], mode === undefined ? undefined : { mode });
    this.base.mkdir(path, mode);
  }
  rename(oldPath: string, newPath: string): void {
    this.record('rename', [oldPath, newPath]);
    this.base.rename(oldPath, newPath);
  }
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): void {
    this.record('rm', [path], options?.recursive === true ? { recursive: true } : undefined);
    this.base.rm(path, options);
  }
  removeFile(path: string): void {
    this.record('removeFile', [path]);
    this.base.removeFile(path);
  }
  open(path: string, flags: string | number, mode?: number): number {
    this.record('open', [path], { flags: typeof flags === 'string' ? flags : Number(flags) });
    return this.base.open(path, flags, mode);
  }
  close(fd: number): void {
    this.base.close(fd);
  }
  read(fd: number, buffer: Buffer, offset: number, length: number, position: number | null): number {
    return this.base.read(fd, buffer, offset, length, position);
  }
  write(fd: number, buffer: Buffer, offset: number, length: number, position: number | null): number {
    this.record('write', [`fd:${fd}`], { length });
    return this.base.write(fd, buffer, offset, length, position);
  }
  fstat(fd: number): BigIntStats {
    return this.base.fstat(fd);
  }
  ftruncate(fd: number, length: number): void {
    this.record('ftruncate', [`fd:${fd}`], { length });
    this.base.ftruncate(fd, length);
  }
  fsync(fd: number): void {
    this.base.fsync(fd);
  }
  readdir(path: string): string[] {
    return this.base.readdir(path);
  }
  readFile(path: string): Buffer {
    return this.base.readFile(path);
  }
  writeFile(path: string, data: Buffer | string, mode?: number): void {
    this.record('writeFile', [path], { bytes: data.length });
    this.base.writeFile(path, data, mode);
  }
  exists(path: string): boolean {
    return this.base.exists(path);
  }
  chmod(path: string, mode: number): void {
    this.record('chmod', [path], { mode });
    this.base.chmod(path, mode);
  }
}

export function readTrace(sinkFile: string): TraceEntry[] {
  if (!fs.existsSync(sinkFile)) {
    return [];
  }
  return fs
    .readFileSync(sinkFile, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as TraceEntry);
}

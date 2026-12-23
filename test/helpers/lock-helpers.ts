import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { realFsOps } from '../../src/store/fsops.js';
import { lockPaths, type LockContext, type LockHandle, type LockHooks } from '../../src/store/lock.js';
import { createRealReaders, serializeLockOwner, type LockOwner, type SysReaders } from '../../src/store/process.js';
import { createLayout, ensureDir0700, ensureRepoDirs, type StoreLayout } from '../../src/store/paths.js';
import { buildLogRecord, serializeLogLine } from '../../src/store/record.js';
import { makeTempDir } from './harness.js';
import { TEST_REPO_ID } from './log-helpers.js';

export interface LockFixture {
  root: string;
  stateRoot: string;
  base: string;
  paths: ReturnType<typeof lockPaths>;
  ctx: LockContext;
  section: string;
  layout: StoreLayout;
  repoId: string;
  stream: string;
  streamFile: string;
}

export function makeLockFixture(
  prefix: string,
  overrides: {
    timeoutMs?: number;
    fs?: LockContext['fs'];
    readers?: SysReaders;
    hooks?: LockHooks;
    baseName?: string;
  } = {},
): LockFixture {
  const root = makeTempDir(prefix);
  const stateRoot = path.join(root, 'state');
  ensureDir0700(stateRoot);
  const layout = createLayout(stateRoot);
  const repoId = TEST_REPO_ID;
  ensureRepoDirs(layout, repoId);
  const stream = overrides.baseName ?? 'session';
  const base = layout.streamBase(repoId, stream);
  // Spec §15.2: every lock scenario ends with verifyStream showing no fork,
  // so each fixture starts from a valid seeded stream.
  const streamFile = layout.streamPath(repoId, stream);
  const seed = buildLogRecord({
    stream,
    seq: 0,
    ts: new Date().toISOString(),
    prev: 'genesis',
    type: 'event',
    data: { fixture: 'seed' },
  });
  writeFileSync(streamFile, serializeLogLine(seed), { mode: 0o600 });
  const ctx: LockContext = {
    stateRoot,
    fs: overrides.fs ?? realFsOps,
    readers: overrides.readers ?? createRealReaders(),
    timeoutMs: overrides.timeoutMs ?? 2000,
  };
  if (overrides.hooks !== undefined) {
    ctx.hooks = overrides.hooks;
  }
  return {
    root,
    stateRoot,
    base,
    paths: lockPaths(base),
    ctx,
    section: path.basename(base),
    layout,
    repoId,
    stream,
    streamFile,
  };
}

export function makeOwnerForPid(options: {
  pid: number;
  nonce: string;
  readers?: SysReaders;
  createdAt?: string;
  host?: string;
  pidNs?: string;
  identity?: LockOwner['identity'];
  identityOverride?: LockOwner['identity'];
}): { owner: LockOwner; bytes: Buffer; digest: `sha256:${string}` } {
  const readers = options.readers ?? createRealReaders();
  const self = readers.self();
  const identity =
    'identity' in options ? options.identity! : readers.readIdentity(options.pid);
  const ownerInput: {
    pid: number;
    host: string;
    pidNs?: string;
    identity: LockOwner['identity'];
    createdAt: string;
    nonce: string;
  } = {
    pid: options.pid,
    host: options.host ?? self.host,
    identity,
    createdAt: options.createdAt ?? new Date().toISOString(),
    nonce: options.nonce,
  };
  const pidNs = 'pidNs' in options ? options.pidNs : (self.pidNs ?? readers.pidNs());
  if (pidNs !== undefined) {
    ownerInput.pidNs = pidNs;
  }
  const bytes = serializeLockOwner(ownerInput);
  const owner = JSON.parse(bytes.toString('utf8')) as LockOwner;
  return {
    owner,
    bytes,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  };
}

export function writeRawLockDir(dir: string, ownerBytes: Buffer): void {
  if (existsSync(dir)) {
    realFsOps.rm(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(path.join(dir, 'owner.json'), ownerBytes, { mode: 0o600 });
}

export function readOwnerFile(dir: string): LockOwner {
  return JSON.parse(readFileSync(path.join(dir, 'owner.json'), 'utf8')) as LockOwner;
}

export interface WorkerResult {
  outcome: 'acquired' | 'failed' | 'error';
  failure?: string;
  message?: string;
  pid?: number;
  handle?: LockHandle | null;
  release?: { released: boolean; violation?: string };
  fence?: { ok: boolean; violation?: string };
  finish?: { ok: boolean; violation?: string };
  wrote?: boolean;
  tripped?: boolean;
  iterations?: number;
  trippedCount?: number;
  acquiredCount?: number;
  cleanFailures?: string[];
}

export function lockWorkerResult(value: unknown): WorkerResult {
  return value as WorkerResult;
}

export function serializeInstance(handle: LockHandle) {
  return {
    dev: handle.instance.dev.toString(),
    ino: handle.instance.ino.toString(),
    nonce: handle.instance.nonce,
    digest: handle.instance.ownerBytesDigest,
  };
}

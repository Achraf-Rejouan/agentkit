import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes, sha256Hex } from '../schema/hash.js';
import type { Hash } from '../schema/hash.js';

export class UnsupportedPlatformError extends Error {
  constructor(platform: string) {
    super(
      platform === 'win32'
        ? 'agentkit does not support Windows; supported platforms are Linux and macOS'
        : `agentkit does not support platform "${platform}"; supported platforms are Linux and macOS`,
    );
    this.name = 'UnsupportedPlatformError';
  }
}

export function assertSupportedPlatform(
  platform: NodeJS.Platform = process.platform,
): 'linux' | 'darwin' {
  if (platform === 'linux' || platform === 'darwin') {
    return platform;
  }
  throw new UnsupportedPlatformError(platform);
}

export interface StateRootOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function resolveStateRoot(options: StateRootOptions = {}): string {
  const platform = assertSupportedPlatform(options.platform ?? process.platform);
  const env = options.env ?? process.env;
  const home = options.homeDir ?? env.HOME ?? homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'agentkit');
  }
  const xdg = env.XDG_STATE_HOME;
  if (xdg !== undefined && xdg.length > 0 && path.isAbsolute(xdg)) {
    return path.join(xdg, 'agentkit');
  }
  return path.join(home, '.local', 'state', 'agentkit');
}

export function computeRepoId(gitCommonDir: string): string {
  const real = realpathSync(gitCommonDir);
  return sha256Hex(Buffer.from(real, 'utf8')).slice(0, 16);
}

function assertSafeSegment(name: string, what: string): void {
  if (
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    throw new Error(`Invalid ${what} segment`);
  }
}

export interface StoreLayout {
  stateRoot: string;
  degradedLog: string;
  trustDir: string;
  trustBase: string;
  trustStreamPath: string;
  reposDir: string;
  fsProbeCachePath: string;
  repoDir(repoId: string): string;
  saltPath(repoId: string): string;
  streamsDir(repoId: string): string;
  streamBase(repoId: string, stream: string): string;
  streamPath(repoId: string, stream: string): string;
  streamSegmentPath(repoId: string, session: string, segment: number): string;
  ledgerDir(repoId: string): string;
  ledgerBase(repoId: string): string;
  ledgerPath(repoId: string): string;
  blobsDir(repoId: string): string;
  blobPath(repoId: string, hash: Hash): string;
  cacheDir(repoId: string): string;
  verifiedPrefixDir(repoId: string): string;
  verifiedPrefixPath(repoId: string, stream: string): string;
  rawDir(repoId: string): string;
}

export function createLayout(stateRoot: string): StoreLayout {
  const validateRepoId = (repoId: string): void => {
    if (!/^[0-9a-f]{16}$/.test(repoId)) {
      throw new Error('Invalid repoId');
    }
  };
  const repoDir = (repoId: string): string => {
    validateRepoId(repoId);
    return path.join(stateRoot, 'repos', repoId);
  };
  const streamsDir = (repoId: string): string => path.join(repoDir(repoId), 'streams');
  const ledgerDir = (repoId: string): string => path.join(repoDir(repoId), 'ledger');
  const trustDir = path.join(stateRoot, 'trust');
  const trustBase = path.join(trustDir, '_trust');
  return {
    stateRoot,
    degradedLog: path.join(stateRoot, 'degraded.log'),
    trustDir,
    trustBase,
    trustStreamPath: `${trustBase}.jsonl`,
    reposDir: path.join(stateRoot, 'repos'),
    fsProbeCachePath: path.join(stateRoot, 'fs-probe.json'),
    repoDir,
    saltPath: (repoId) => path.join(repoDir(repoId), 'salt'),
    streamsDir,
    streamBase: (repoId, stream) => {
      assertSafeSegment(stream, 'stream');
      return path.join(streamsDir(repoId), stream);
    },
    streamPath: (repoId, stream) => {
      assertSafeSegment(stream, 'stream');
      return `${path.join(streamsDir(repoId), stream)}.jsonl`;
    },
    streamSegmentPath: (repoId, session, segment) => {
      assertSafeSegment(session, 'stream');
      if (!Number.isSafeInteger(segment) || segment < 1) {
        throw new Error('Invalid segment number');
      }
      return path.join(streamsDir(repoId), `${session}~${segment}.jsonl`);
    },
    ledgerDir,
    ledgerBase: (repoId) => path.join(ledgerDir(repoId), '_ledger'),
    ledgerPath: (repoId) => path.join(ledgerDir(repoId), '_ledger.jsonl'),
    blobsDir: (repoId) => path.join(repoDir(repoId), 'blobs'),
    blobPath: (repoId, hash) => {
      if (!/^sha256:[0-9a-f]{64}$/.test(hash)) {
        throw new Error('Invalid blob hash');
      }
      const hex = hash.slice('sha256:'.length);
      return path.join(repoDir(repoId), 'blobs', hex.slice(0, 2), hash);
    },
    cacheDir: (repoId) => path.join(repoDir(repoId), 'cache'),
    verifiedPrefixDir: (repoId) => path.join(repoDir(repoId), 'cache', 'verified-prefix'),
    verifiedPrefixPath: (repoId, stream) => {
      assertSafeSegment(stream, 'stream');
      return path.join(repoDir(repoId), 'cache', 'verified-prefix', `${stream}.json`);
    },
    rawDir: (repoId) => path.join(repoDir(repoId), 'raw'),
  };
}

export function ensureDir0700(dir: string): void {
  const resolved = path.resolve(dir);
  const missing: string[] = [];
  let current = resolved;
  while (!existsSync(current)) {
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  for (const component of missing.reverse()) {
    try {
      mkdirSync(component, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    chmodSync(component, 0o700);
  }
  if (existsSync(resolved)) {
    chmodSync(resolved, 0o700);
  }
}

export function writeFile0600(
  file: string,
  data: Buffer | string,
  options: { exclusive?: boolean } = {},
): void {
  const flags = options.exclusive ? 'wx' : 'w';
  const fd = openSync(file, flags, 0o600);
  try {
    fchmodSync(fd, 0o600);
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(fd, buffer, offset, buffer.length - offset);
      if (written <= 0) {
        throw new Error('short write');
      }
      offset += written;
    }
  } finally {
    closeSync(fd);
  }
}

export function ensureStateDirs(layout: StoreLayout): void {
  ensureDir0700(layout.stateRoot);
  ensureDir0700(layout.trustDir);
}

export function ensureRepoDirs(layout: StoreLayout, repoId: string): void {
  ensureDir0700(layout.reposDir);
  ensureDir0700(layout.repoDir(repoId));
  ensureDir0700(layout.streamsDir(repoId));
  ensureDir0700(layout.ledgerDir(repoId));
  ensureDir0700(layout.blobsDir(repoId));
  ensureDir0700(layout.cacheDir(repoId));
  ensureDir0700(layout.verifiedPrefixDir(repoId));
  ensureDir0700(layout.rawDir(repoId));
}

export function createSalt(layout: StoreLayout, repoId: string): Buffer {
  ensureRepoDirs(layout, repoId);
  const saltPath = layout.saltPath(repoId);
  try {
    const fd = openSync(saltPath, 'wx', 0o600);
    try {
      fchmodSync(fd, 0o600);
      const salt = randomBytes(32);
      let offset = 0;
      while (offset < salt.length) {
        const written = writeSync(fd, salt, offset, salt.length - offset);
        if (written <= 0) {
          throw new Error('short write');
        }
        offset += written;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
  return readFileSync(saltPath);
}

export function readSalt(layout: StoreLayout, repoId: string): Buffer {
  return readFileSync(layout.saltPath(repoId));
}

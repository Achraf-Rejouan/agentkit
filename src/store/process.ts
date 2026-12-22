import { spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';

export type ProcIdentity =
  | { kind: 'linux'; bootId: string; startTicks: string }
  | { kind: 'darwin'; startMs: number };

export interface LockOwner {
  pid: number;
  host: string;
  pidNs?: string;
  identity: ProcIdentity | null;
  createdAt: string;
  nonce: string;
}

export type OwnerLiveness = 'live' | 'dead' | 'pid-reused' | 'foreign' | 'ambiguous';

export interface Kill0Result {
  kind: 'exists' | 'esrch' | 'error';
}

export interface LivenessSelf {
  pid: number;
  host: string;
  pidNs?: string;
  platform: NodeJS.Platform;
}

export interface LivenessReaders {
  self(): LivenessSelf;
  kill0(pid: number): Kill0Result['kind'];
  readIdentity(pid: number): ProcIdentity | null;
  platform(): NodeJS.Platform;
}

export interface SysReaders extends LivenessReaders {
  pidNs(): string | undefined;
  ownIdentity(): ProcIdentity | null;
  now(): Date;
  sleep(ms: number): Promise<void>;
}

const ALLOWED_OWNER_KEYS = new Set([
  'pid',
  'host',
  'pidNs',
  'identity',
  'createdAt',
  'nonce',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseLockOwner(bytes: Buffer | string): LockOwner | null {
  let value: unknown;
  try {
    value = JSON.parse(typeof bytes === 'string' ? bytes : bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!isPlainObject(value)) {
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_OWNER_KEYS.has(key)) {
      return null;
    }
  }
  const { pid, host, pidNs, identity, createdAt, nonce } = value;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    return null;
  }
  if (typeof host !== 'string' || host.length === 0) {
    return null;
  }
  if (pidNs !== undefined && (typeof pidNs !== 'string' || pidNs.length === 0)) {
    return null;
  }
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
    return null;
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    return null;
  }
  let parsedIdentity: ProcIdentity | null;
  if (identity === null) {
    parsedIdentity = null;
  } else if (isPlainObject(identity)) {
    if (identity.kind === 'linux') {
      if (typeof identity.bootId !== 'string' || typeof identity.startTicks !== 'string') {
        return null;
      }
      if (identity.bootId.length === 0 || !/^[0-9]+$/.test(identity.startTicks)) {
        return null;
      }
      parsedIdentity = {
        kind: 'linux',
        bootId: identity.bootId,
        startTicks: identity.startTicks,
      };
    } else if (identity.kind === 'darwin') {
      if (typeof identity.startMs !== 'number' || !Number.isFinite(identity.startMs)) {
        return null;
      }
      parsedIdentity = { kind: 'darwin', startMs: identity.startMs };
    } else {
      return null;
    }
  } else {
    return null;
  }
  const owner: LockOwner = {
    pid,
    host,
    identity: parsedIdentity,
    createdAt,
    nonce,
  };
  if (pidNs !== undefined) {
    owner.pidNs = pidNs;
  }
  return owner;
}

export function ownerLiveness(owner: LockOwner, readers: LivenessReaders): OwnerLiveness {
  const self = readers.self();
  if (owner.host !== self.host) {
    return 'foreign';
  }
  if (
    owner.pidNs !== undefined ||
    self.pidNs !== undefined
  ) {
    if (owner.pidNs !== self.pidNs) {
      return 'foreign';
    }
  }
  if (owner.pid === self.pid) {
    return 'live';
  }
  const killResult = readers.kill0(owner.pid);
  if (killResult === 'esrch') {
    return 'dead';
  }
  if (killResult !== 'exists') {
    return 'ambiguous';
  }
  if (owner.identity === null) {
    return 'ambiguous';
  }
  const platform = readers.platform();
  if (platform !== 'linux' && platform !== 'darwin') {
    return 'ambiguous';
  }
  if (platform === 'linux' && owner.identity.kind !== 'linux') {
    return 'ambiguous';
  }
  if (platform === 'darwin' && owner.identity.kind !== 'darwin') {
    return 'ambiguous';
  }
  const current = readers.readIdentity(owner.pid);
  if (current === null || current.kind !== owner.identity.kind) {
    return 'ambiguous';
  }
  if (owner.identity.kind === 'linux' && current.kind === 'linux') {
    return current.bootId === owner.identity.bootId &&
      current.startTicks === owner.identity.startTicks
      ? 'live'
      : 'pid-reused';
  }
  if (owner.identity.kind === 'darwin' && current.kind === 'darwin') {
    const diff = Math.abs(current.startMs - owner.identity.startMs);
    return diff <= 5000 ? 'live' : 'ambiguous';
  }
  return 'ambiguous';
}

export function readLinuxBootId(): string | null {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return null;
  }
}

export function parseLinuxProcStat(text: string): string | null {
  const closeParen = text.lastIndexOf(')');
  if (closeParen < 0) {
    return null;
  }
  const rest = text.slice(closeParen + 1).trim();
  if (rest.length === 0) {
    return null;
  }
  const fields = rest.split(/\s+/);
  // Field 3 (state) is fields[0], so field 22 (starttime) is fields[19].
  if (fields.length <= 19) {
    return null;
  }
  const startTicks = fields[19]!;
  if (!/^[0-9]+$/.test(startTicks)) {
    return null;
  }
  return startTicks;
}

export function readLinuxProcStartTicks(pid: number): string | null {
  let text: string;
  try {
    text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return null;
  }
  return parseLinuxProcStat(text);
}

export function readLinuxIdentity(pid: number): ProcIdentity | null {
  const bootId = readLinuxBootId();
  if (bootId === null || bootId.length === 0) {
    return null;
  }
  const startTicks = readLinuxProcStartTicks(pid);
  if (startTicks === null) {
    return null;
  }
  return { kind: 'linux', bootId, startTicks };
}

export function parsePsLstart(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return parsed;
}

export function readDarwinIdentity(pid: number): ProcIdentity | null {
  const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 1000,
    maxBuffer: 64 * 1024,
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return null;
  }
  const startMs = parsePsLstart(result.stdout);
  if (startMs === null) {
    return null;
  }
  return { kind: 'darwin', startMs };
}

function readPidNs(): string | undefined {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return undefined;
  }
}

export function createRealReaders(options: { platform?: NodeJS.Platform } = {}): SysReaders {
  const platform = options.platform ?? process.platform;
  const selfPid = process.pid;
  const selfHost = hostname();
  const selfPidNs = platform === 'linux' ? readPidNs() : undefined;
  return {
    self: () => {
      const self: LivenessSelf = { pid: selfPid, host: selfHost, platform };
      if (selfPidNs !== undefined) {
        self.pidNs = selfPidNs;
      }
      return self;
    },
    platform: () => platform,
    pidNs: () => selfPidNs,
    kill0: (pid) => {
      try {
        process.kill(pid, 0);
        return 'exists';
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') {
          return 'esrch';
        }
        if (code === 'EPERM') {
          return 'exists';
        }
        return 'error';
      }
    },
    ownIdentity: () => {
      if (platform === 'linux') {
        return readLinuxIdentity(selfPid);
      }
      if (platform === 'darwin') {
        // Recorded as Date.now() - process.uptime()*1000 (spec §6.4.1, E5).
        return { kind: 'darwin', startMs: Date.now() - process.uptime() * 1000 };
      }
      return null;
    },
    readIdentity: (pid) => {
      if (platform === 'linux') {
        return readLinuxIdentity(pid);
      }
      if (platform === 'darwin') {
        return readDarwinIdentity(pid);
      }
      return null;
    },
    now: () => new Date(),
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  };
}

export interface LockOwnerInput {
  pid: number;
  host: string;
  pidNs?: string;
  identity: ProcIdentity | null;
  createdAt: string;
  nonce: string;
}

export function serializeLockOwner(owner: LockOwnerInput): Buffer {
  const ordered: Record<string, unknown> = {
    pid: owner.pid,
    host: owner.host,
  };
  if (owner.pidNs !== undefined) {
    ordered.pidNs = owner.pidNs;
  }
  ordered.identity = owner.identity;
  ordered.createdAt = owner.createdAt;
  ordered.nonce = owner.nonce;
  return Buffer.from(JSON.stringify(ordered), 'utf8');
}

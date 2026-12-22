import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { LockFailure, LockViolation } from './lock.js';

export type StoreFailureKind =
  | LockFailure
  | LockViolation
  | 'lock-takeover-conflict';

export interface StoreFailureFlag {
  at: string;
  kind: StoreFailureKind;
  name: string;
  detail?: string;
}

function flagsPath(stateRoot: string): string {
  return path.join(stateRoot, 'store-failures.jsonl');
}

export function recordStoreFailure(
  stateRoot: string,
  kind: StoreFailureKind,
  name: string,
  at: string,
  detail?: string,
): void {
  try {
    if (!existsSync(stateRoot)) {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    }
    const flag: StoreFailureFlag = { at, kind, name };
    if (detail !== undefined) {
      flag.detail = detail;
    }
    appendFileSync(flagsPath(stateRoot), `${JSON.stringify(flag)}\n`, { mode: 0o600 });
  } catch {
    // Best-effort diagnostic flag; never turn a failure report into a crash.
  }
}

export function readStoreFailureFlags(stateRoot: string): StoreFailureFlag[] {
  const file = flagsPath(stateRoot);
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as StoreFailureFlag);
}

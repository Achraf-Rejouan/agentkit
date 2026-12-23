#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Command } from 'commander';
import { realFsOps } from './store/fsops.js';
import { runGitText } from './store/git.js';
import {
  CLI_LOCK_TIMEOUT_MS,
  forceUnlock,
  lockPaths,
  type LockContext,
} from './store/lock.js';
import {
  LEDGER_STREAM,
  appendForcedLockStolen,
} from './store/log.js';
import {
  computeRepoId,
  createLayout,
  resolveStateRoot,
  type StoreLayout,
} from './store/paths.js';
import { createRealReaders, parseLockOwner, type LockOwner } from './store/process.js';
import { listStreamStates, pruneStreams } from './store/prune.js';
import { repairStream } from './store/repair.js';
import { verifyLedger, verifyStream } from './store/verify.js';

const EXIT_OK = 0;
const EXIT_UNSATISFIED = 10;
const EXIT_UNVERIFIED = 20;
const EXIT_INTERNAL = 125;

class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

interface RepoRuntime {
  stateRoot: string;
  layout: StoreLayout;
  repoId: string;
  ctx: LockContext;
}

function resolveRepo(): RepoRuntime {
  const cwd = process.cwd();
  let commonDir: string;
  try {
    commonDir = runGitText(['rev-parse', '--git-common-dir'], { cwd });
  } catch (error) {
    throw new CliError(
      `not a git repository: ${error instanceof Error ? error.message : String(error)}`,
      EXIT_INTERNAL,
    );
  }
  const gitCommonDir = path.resolve(cwd, commonDir);
  const stateRoot = resolveStateRoot();
  const layout = createLayout(stateRoot);
  const repoId = computeRepoId(gitCommonDir);
  const ctx: LockContext = {
    stateRoot,
    fs: realFsOps,
    readers: createRealReaders(),
    timeoutMs: CLI_LOCK_TIMEOUT_MS,
  };
  return { stateRoot, layout, repoId, ctx };
}

function describeAnomaly(anomaly: { kind: string; atSeq: number } | undefined): string {
  return anomaly === undefined ? '' : ` anomaly=${anomaly.kind}@seq=${anomaly.atSeq}`;
}

function verifyCommand(streams: string[]): number {
  const { layout, repoId } = resolveRepo();
  const ledger = verifyLedger(layout, repoId, { fs: realFsOps });
  const lv = ledger.verification;
  process.stdout.write(
    `ledger: state=${lv.state} recordCount=${lv.recordCount} trustedThroughSeq=${lv.trustedThroughSeq}${describeAnomaly(lv.anomaly)}\n`,
  );
  let unsatisfied = lv.state === 'corrupt' || lv.state === 'truncated';
  let unverified = lv.state === 'prefix-only';

  if (streams.length > 0) {
    for (const stream of streams) {
      if (stream === LEDGER_STREAM) {
        continue;
      }
      const v = verifyStream(layout, repoId, stream, { fs: realFsOps });
      process.stdout.write(
        `stream ${stream}: state=${v.state} recordCount=${v.recordCount} trustedThroughSeq=${v.trustedThroughSeq} anchor=${v.anchor}${describeAnomaly(v.anomaly)}\n`,
      );
      if (v.state === 'corrupt' || v.state === 'truncated') {
        unsatisfied = true;
      } else if (v.state === 'prefix-only') {
        unverified = true;
      }
    }
  } else {
    const states = listStreamStates(layout, repoId, realFsOps);
    for (const stream of [...states.keys()].sort()) {
      const state = states.get(stream)!;
      if (state !== 'present') {
        process.stdout.write(`${stream}: ${state}\n`);
        continue;
      }
      const v = verifyStream(layout, repoId, stream, { fs: realFsOps });
      process.stdout.write(
        `stream ${stream}: state=${v.state} recordCount=${v.recordCount} trustedThroughSeq=${v.trustedThroughSeq} anchor=${v.anchor}${describeAnomaly(v.anomaly)}\n`,
      );
      if (v.state === 'corrupt' || v.state === 'truncated') {
        unsatisfied = true;
      } else if (v.state === 'prefix-only') {
        unverified = true;
      }
    }
  }
  if (unsatisfied) {
    return EXIT_UNSATISFIED;
  }
  if (unverified) {
    return EXIT_UNVERIFIED;
  }
  return EXIT_OK;
}

async function repairCommand(stream: string): Promise<number> {
  const { layout, repoId, ctx } = resolveRepo();
  const result = await repairStream(layout, repoId, stream, ctx);
  const parts = [
    `repair ${stream}:`,
    `repaired=${result.repaired}`,
    `file=${result.file}`,
    `replacement=${result.replacement}`,
    `lastTrustedSeq=${result.lastTrustedSeq}`,
    `lastTrustedHead=${result.lastTrustedHead}`,
    `reason=${result.reason}`,
  ];
  if (result.idempotent === true) {
    parts.push('idempotent=true');
  }
  if (result.corruptFile !== undefined) {
    parts.push(`corruptFile=${result.corruptFile}`);
  }
  process.stdout.write(`${parts.join(' ')}\n`);
  return EXIT_OK;
}

async function pruneCommand(): Promise<number> {
  const { layout, repoId, ctx } = resolveRepo();
  const result = await pruneStreams(layout, repoId, ctx);
  process.stdout.write(
    `prune: pruned=${result.pruned.length} removedBlobs=${result.removedBlobs} removedRaw=${result.removedRaw} streamMissing=${result.streamMissing.length} skipped=${result.skipped.length}\n`,
  );
  for (const entry of result.pruned) {
    process.stdout.write(`pruned ${entry.stream}: file=${entry.file}\n`);
  }
  return EXIT_OK;
}

function readLockOwnerRecords(base: string): {
  lockOwner: LockOwner | null;
  mutexOwner: LockOwner | null;
} {
  const readAt = (dir: string): LockOwner | null => {
    const file = path.join(dir, 'owner.json');
    if (!existsSync(file)) {
      return null;
    }
    try {
      return parseLockOwner(readFileSync(file));
    } catch {
      return null;
    }
  };
  const paths = lockPaths(base);
  return {
    lockOwner: readAt(paths.lockPath),
    mutexOwner: readAt(paths.mutexPath),
  };
}

function formatOwner(label: string, owner: LockOwner | null): string {
  if (owner === null) {
    return `${label} owner: none\n`;
  }
  return `${label} owner: ${JSON.stringify(owner)}\n`;
}

function askConfirmation(prompt: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.once('close', () => {
      if (!answered) {
        answered = true;
        resolve(false);
      }
    });
    rl.question(prompt, (answer) => {
      answered = true;
      rl.close();
      const normalized = answer.trim().toLowerCase();
      resolve(normalized === 'y' || normalized === 'yes');
    });
  });
}

async function unlockCommand(name: string): Promise<number> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    process.stderr.write('log unlock requires a TTY; refusing to clear locks\n');
    return EXIT_UNSATISFIED;
  }
  const { layout, repoId, ctx } = resolveRepo();
  const isLedger = name === LEDGER_STREAM;
  const base = isLedger ? layout.ledgerBase(repoId) : layout.streamBase(repoId, name);
  const { lockOwner, mutexOwner } = readLockOwnerRecords(base);
  process.stdout.write(formatOwner(`${name} lock`, lockOwner));
  process.stdout.write(formatOwner(`${name} mutex`, mutexOwner));

  const confirmed = await askConfirmation('Force unlock this stream? [y/N] ');
  if (!confirmed) {
    process.stdout.write('unlock cancelled\n');
    return EXIT_UNSATISFIED;
  }

  const forced = await forceUnlock(base, ctx);
  await appendForcedLockStolen(layout, repoId, name, ctx);
  process.stdout.write(
    `unlock ${name}: forced=true lock=${forced.forcedLock ?? 'none'} mutex=${forced.forcedMutex ?? 'none'}\n`,
  );
  return EXIT_OK;
}

const program = new Command();
program
  .name('agentkit')
  .description('AgentKit CLI')
  .version('0.0.0')
  .exitOverride();

const log = program.command('log').description('log store operations');

log
  .command('verify [streams...]')
  .description('verify the ledger and streams')
  .action((streams: string[]) => {
    process.exitCode = verifyCommand(streams);
  });

log
  .command('repair <stream>')
  .description('quarantine and repair a corrupt stream')
  .action(async (stream: string) => {
    process.exitCode = await repairCommand(stream);
  });

log
  .command('prune')
  .description('prune expired streams, blobs and raw captures')
  .action(async () => {
    process.exitCode = await pruneCommand();
  });

log
  .command('unlock <name>')
  .description('force-unlock a lock name (requires a TTY)')
  .action(async (name: string) => {
    process.exitCode = await unlockCommand(name);
  });

try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CliError) {
    process.stderr.write(`agentkit: ${error.message}\n`);
    process.exitCode = error.exitCode;
  } else if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    (error as { code: string }).code.startsWith('commander.')
  ) {
    const code = (error as { code: string }).code;
    if (code === 'commander.helpDisplayed' || code === 'commander.version') {
      process.exitCode = EXIT_OK;
    } else {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = EXIT_INTERNAL;
    }
  } else {
    process.stderr.write(
      `agentkit: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
    process.exitCode = EXIT_INTERNAL;
  }
}

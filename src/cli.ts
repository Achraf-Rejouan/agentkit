#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import os from 'node:os';
import { Command } from 'commander';
import { VERSION } from './version.js';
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
  createSalt,
  ensureRepoDirs,
  resolveStateRoot,
  type StoreLayout,
} from './store/paths.js';
import { createRealReaders, parseLockOwner, type LockOwner } from './store/process.js';
import { listStreamStates, pruneStreams } from './store/prune.js';
import { repairStream } from './store/repair.js';
import { takeSnapshot } from './store/snapshot.js';
import { verifyLedger, verifyStream, verifyStreamDetailed } from './store/verify.js';
import { ConfigError, loadConfig } from './modules/verify/config.js';
import { verifyGate } from './modules/verify/gate.js';
import { readCandidates } from './modules/verify/evidence.js';
import { buildExecContext } from './modules/verify/exec-context.js';
import { removeHook } from './modules/verify/hook.js';
import {
  applyInit,
  planInit,
} from './modules/verify/init.js';
import {
  buildEvidenceReport,
  buildVerifyReport,
  formatEvidenceReport,
  formatVerifyReport,
} from './modules/verify/report.js';
import {
  appendTrustRecord,
  checkSetDigest,
  decideTrust,
  readTrustRecords,
} from './modules/verify/trust.js';
import {
  SanitizeLeakError,
  findRecorderRoot,
  sanitizeRecorderJsonl,
} from './pipeline/sanitize.js';
import { opencodeAdapter } from './adapters/opencode/index.js';
import type { Opts } from './schema/adapters.js';
import { collectDoctorLines } from './modules/doctor.js';
import {
  describeCanaryResult,
  planLiveCanary,
  runLiveCanary,
} from './modules/doctor-canary.js';
import {
  collectAgentConfigSubjects,
} from './modules/guard/tamper.js';
import {
  decideTrustSubject,
  readGuardTrustEntries,
} from './modules/guard/trust.js';
import { formatHookBench, runHookBench } from './bench/hook.js';
import {
  evaluateRecordedEvents,
  formatPolicyRows,
  parsePolicyEventLines,
  readRecordedPolicyEvents,
} from './modules/guard/policy-test.js';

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

type Tier = 'edit' | 'stop' | 'commit';

/**
 * Real hooks directory (spec §14 init/uninstall, ADR-0004 D6: "hooks dir
 * from `git rev-parse --git-path hooks`"). Deliberately not the hardened
 * store helper: it forces `core.hooksPath=/dev/null` so agentkit's own git
 * calls can never run hooks (M1), which would report the wrong directory.
 * `rev-parse` itself never executes hooks or filters.
 */
function resolveHooksDir(repoRoot: string): string {
  const result = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: false,
    timeout: 10_000,
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    throw new CliError(
      `cannot resolve git hooks directory: ${result.stderr ?? 'git failed'}`,
      EXIT_INTERNAL,
    );
  }
  return path.resolve(repoRoot, result.stdout.trim());
}

function requireConfig(repoRoot: string) {
  try {
    return loadConfig(repoRoot);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new CliError(
        `${error.message} (run \`agentkit init --apply\` to create a config)`,
        EXIT_INTERNAL,
      );
    }
    throw error;
  }
}

/**
 * `agentkit verify [--tier]` (spec §14, §10.2): trust-gate the resolved check
 * set (non-interactive never prompts; untrusted ⇒ no repo-defined checks run),
 * run/reuse, print the U3 report, exit 0/10/20.
 */
async function verifyEngineCommand(tier: Tier): Promise<number> {
  const { layout, repoId, ctx } = resolveRepo();
  const repoRoot = process.cwd();
  const config = requireConfig(repoRoot);
  const digest = checkSetDigest(config.checks);

  let trusted: boolean;
  let trustLabel: string | undefined;
  try {
    const decision = decideTrust(layout, repoId, digest);
    trusted = decision.state === 'trusted';
    trustLabel =
      decision.state === 'trusted'
        ? undefined
        : `untrusted (${decision.reason}) — running no repo-defined checks (spec §10.2)`;
  } catch (error) {
    throw new CliError(
      error instanceof Error ? error.message : String(error),
      EXIT_INTERNAL,
    );
  }

  const snapshot = (root: string) =>
    takeSnapshot(root, { kind: tier === 'commit' ? 'index-tree' : 'worktree-raw' });
  const subject = snapshot(repoRoot);
  const salt = createSalt(layout, repoId);
  const outcome = await verifyGate({
    layout,
    repoId,
    session: 'verify',
    lockCtx: ctx,
    // Untrusted: requirements remain, no checks run → everything `missing`.
    config: trusted ? config : { ...config, checks: [] },
    subject,
    repoRoot,
    salt,
    tier,
    snapshot,
  });
  const candidates = readCandidates(layout, repoId);
  const report = buildVerifyReport({
    outcome,
    gate: outcome.gate,
    candidates,
    ...(trustLabel !== undefined ? { trust: trustLabel } : {}),
  });
  for (const line of formatVerifyReport(report)) {
    process.stdout.write(`${line}\n`);
  }
  if (report.verdict === 'satisfied') return EXIT_OK;
  if (report.verdict === 'unsatisfied') return EXIT_UNSATISFIED;
  return EXIT_UNVERIFIED;
}

/** `agentkit init [--apply]` (spec §14, §9.1; ADR-0004 D6/D9). */
function initCommand(apply: boolean): number {
  const { layout, repoId } = resolveRepo();
  const repoRoot = process.cwd();
  const hookPath = path.join(resolveHooksDir(repoRoot), 'pre-commit');
  const storeExists = existsSync(layout.streamsDir(repoId));

  const plan = planInit({
    repoDir: repoRoot,
    hookPath,
    storeExists,
    nodePath: process.execPath,
    cliPath: path.resolve(process.argv[1] ?? ''),
  });
  process.stdout.write('init plan:\n');
  for (const line of plan.preview) {
    process.stdout.write(`  ${line}\n`);
  }
  if (!apply) {
    process.stdout.write('run `agentkit init --apply` to perform these steps\n');
    return EXIT_OK;
  }

  ensureRepoDirs(layout, repoId);
  const result = applyInit(plan, {
    ensureStoreDirs: () => ensureRepoDirs(layout, repoId),
  });
  process.stdout.write(
    `init applied: config=${result.configWritten ? 'written' : 'unchanged'} hook=${result.hookAction} store=${result.storeCreated ? 'initialized' : 'existing'}\n`,
  );
  return EXIT_OK;
}

/** Locate the built dependency-free bootstrap bundle (dist or .test-build). */
function resolveBootstrapPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'hook-bootstrap.cjs'),
    path.resolve(here, '..', 'dist', 'hook-bootstrap.cjs'),
    path.resolve(here, '..', '..', 'dist', 'hook-bootstrap.cjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[candidates.length - 1]!;
}

function adapterScope(scopeRaw: string): 'user' | 'project' {
  if (scopeRaw !== 'user' && scopeRaw !== 'project') {
    throw new CliError(`invalid scope: ${scopeRaw} (expected user | project)`, EXIT_INTERNAL);
  }
  return scopeRaw;
}

function adapterOpts(scope: 'user' | 'project', repoDir: string): Opts {
  const homeDir = process.env.HOME ?? process.env.USERPROFILE ?? '';
  const configHome = process.env.XDG_CONFIG_HOME;
  return {
    scope,
    homeDir,
    repoDir,
    ...(configHome !== undefined && configHome.length > 0 ? { configHome } : {}),
    nodePath: process.execPath,
    bootstrapPath: resolveBootstrapPath(),
  };
}

function printPreview(preview: string): void {
  for (const line of preview.split('\n')) {
    process.stdout.write(`  ${line}\n`);
  }
}

/** `agentkit init --agent opencode [--scope user|project] [--apply]` (ADR-0005 D9). */
async function initAgentCommand(
  agent: string,
  scopeRaw: string,
  apply: boolean,
): Promise<number> {
  if (agent !== 'opencode') {
    throw new CliError(`unsupported agent: ${agent}`, EXIT_INTERNAL);
  }
  const scope = adapterScope(scopeRaw);
  const { layout, repoId } = resolveRepo();
  const repoRoot = process.cwd();
  const opts = adapterOpts(scope, repoRoot);
  const plan = await opencodeAdapter.plan('install', opts);
  process.stdout.write(`init plan (opencode, scope=${scope}):\n`);
  printPreview(plan.preview);
  if (!apply) {
    process.stdout.write('run `agentkit init --agent opencode --apply` to perform these steps\n');
    return EXIT_OK;
  }
  ensureRepoDirs(layout, repoId);
  const result = await opencodeAdapter.apply(plan);
  process.stdout.write(
    `init applied: agent=opencode scope=${scope} action=${result.action} written=${result.written.length} backups=${result.backups.length} skipped=${result.skipped.length}\n`,
  );
  return result.action === 'refuse' ? EXIT_UNSATISFIED : EXIT_OK;
}

/** `agentkit uninstall --agent opencode [--scope user|project]` (ADR-0005 D9). */
async function uninstallAgentCommand(agent: string, scopeRaw: string): Promise<number> {
  if (agent !== 'opencode') {
    throw new CliError(`unsupported agent: ${agent}`, EXIT_INTERNAL);
  }
  const scope = adapterScope(scopeRaw);
  const repoRoot = process.cwd();
  const opts = adapterOpts(scope, repoRoot);
  const plan = await opencodeAdapter.plan('uninstall', opts);
  process.stdout.write(`uninstall plan (opencode, scope=${scope}):\n`);
  printPreview(plan.preview);
  const result = await opencodeAdapter.apply(plan);
  process.stdout.write(
    `uninstall: agent=opencode scope=${scope} action=${result.action} removed=${result.removed.length} written=${result.written.length} skipped=${result.skipped.length}\n`,
  );
  return result.action === 'refuse' ? EXIT_UNSATISFIED : EXIT_OK;
}

/** `agentkit doctor [--live [--yes]] [--print-anchor]` (spec §10.3, §12.6; M4 D6/D7). */
async function doctorCommand(options: {
  live?: boolean;
  yes?: boolean;
  printAnchor?: boolean;
}): Promise<number> {
  const { layout, repoId } = resolveRepo();
  const repoRoot = process.cwd();
  const nodePath = process.execPath;
  const bootstrapPath = resolveBootstrapPath();
  let canaryLines: string[] = [];

  if (options.live === true) {
    const plan = planLiveCanary();
    if (options.yes !== true) {
      process.stdout.write('live canary plan:\n');
      process.stdout.write(`  agent=${plan.agent} command=${plan.command}\n`);
      process.stdout.write(`  args=${JSON.stringify(plan.args)}\n`);
      process.stdout.write(`  marker=${plan.markerRelative} projectPlugin=${plan.isolated.projectPlugin}\n`);
      process.stdout.write(
        `  isolated scratch=${plan.isolated.scratch ? 'yes' : 'no'} home=${plan.isolated.home ? 'yes' : 'no'} state=${plan.isolated.xdgState ? 'yes' : 'no'} config=${plan.isolated.xdgConfig ? 'yes' : 'no'}\n`,
      );
      process.stdout.write(`  note=${plan.note}\n`);
      process.stdout.write('live canary: consent required; re-run with --live --yes\n');
      return EXIT_OK;
    }
    const result = await runLiveCanary({
      layout,
      nodePath,
      bootstrapPath,
    });
    canaryLines = describeCanaryResult(result);
    if (result.commandRan) {
      for (const line of canaryLines) process.stdout.write(`${line}\n`);
      return EXIT_UNSATISFIED;
    }
  }

  const lines = await collectDoctorLines({
    repoDir: repoRoot,
    repoId,
    layout,
    nodePath,
    bootstrapPath,
  });
  for (const line of canaryLines) {
    process.stdout.write(`${line}\n`);
  }
  if (options.printAnchor === true) {
    const anchor = verifyStreamDetailed(layout, repoId, LEDGER_STREAM);
    lines.push(
      `anchor: ledger head=${anchor.trustedHead ?? 'none'} state=${anchor.verification.state} trustedThroughSeq=${anchor.verification.trustedThroughSeq}`,
    );
  }
  for (const line of lines) {
    process.stdout.write(`${line}\n`);
  }
  return EXIT_OK;
}

/** `agentkit trust agent-config list|approve|revoke` (spec §10.2; M4 D4). */
async function trustAgentConfigCommand(
  action: 'list' | 'approve' | 'revoke',
  label: string | undefined,
): Promise<number> {
  const { layout, repoId, ctx } = resolveRepo();
  const repoRoot = process.cwd();
  let entries;
  try {
    entries = readGuardTrustEntries(layout, repoId);
  } catch (error) {
    throw new CliError(
      error instanceof Error ? error.message : String(error),
      EXIT_INTERNAL,
    );
  }
  const subjects = collectAgentConfigSubjects({
    repoDir: repoRoot,
    homeDir: process.env.HOME ?? os.homedir(),
    ...(process.env.XDG_CONFIG_HOME !== undefined
      ? { configHome: process.env.XDG_CONFIG_HOME }
      : {}),
    env: process.env,
  });
  if (action === 'list') {
    if (subjects.length === 0) {
      process.stdout.write('agent-config: none\n');
      return EXIT_OK;
    }
    for (const entry of subjects) {
      const decision = decideTrustSubject(entries, entry.subject);
      const state =
        decision.state === 'trusted'
          ? `trusted recordSeq=${decision.recordSeq}`
          : `untrusted reason=${decision.reason}${decision.previous !== undefined ? ` previous=${decision.previous}` : ''}`;
      process.stdout.write(
        `agent-config ${entry.label}: digest=${entry.subject.digest} state=${state}\n`,
      );
    }
    return EXIT_OK;
  }
  if (label === undefined || label.length === 0) {
    process.stderr.write(`trust agent-config ${action} requires a subject label\n`);
    return EXIT_UNSATISFIED;
  }
  const selected = subjects.find((entry) => entry.label === label);
  if (selected === undefined) {
    process.stderr.write(
      `unknown agent-config subject: ${label} (known: ${subjects.map((entry) => entry.label).join(', ') || 'none'})\n`,
    );
    return EXIT_UNSATISFIED;
  }
  if (action === 'approve') {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      process.stderr.write('trust agent-config approve requires a TTY; refusing to approve\n');
      return EXIT_UNSATISFIED;
    }
    const decision = decideTrustSubject(entries, selected.subject);
    if (decision.state === 'trusted') {
      process.stdout.write(`already trusted: agent-config ${label} ${selected.subject.digest}\n`);
      return EXIT_OK;
    }
    const confirmed = await askConfirmation(
      `Trust agent-config ${label} ${selected.subject.digest} (${decision.reason})? [y/N] `,
    );
    if (!confirmed) {
      process.stdout.write('trust agent-config approve cancelled\n');
      return EXIT_UNSATISFIED;
    }
    const seq = await appendTrustRecord(layout, repoId, ctx, {
      v: 1,
      subject: selected.subject,
      decision: 'approved',
      at: new Date().toISOString(),
      via: 'tty-prompt',
    });
    process.stdout.write(
      `trusted: agent-config ${label} ${selected.subject.digest} seq=${seq}\n`,
    );
    return EXIT_OK;
  }
  const seq = await appendTrustRecord(layout, repoId, ctx, {
    v: 1,
    subject: selected.subject,
    decision: 'revoked',
    at: new Date().toISOString(),
    via: 'cli-flag',
  });
  process.stdout.write(`revoked: agent-config ${label} seq=${seq}\n`);
  return EXIT_OK;
}

/** `agentkit evidence list|show` (spec §14, §17 U3 report content). */
function evidenceCommand(action: 'list' | 'show', checkId?: string): number {
  const { layout, repoId } = resolveRepo();
  const repoRoot = process.cwd();
  const config = requireConfig(repoRoot);
  const salt = createSalt(layout, repoId);
  const subject = takeSnapshot(repoRoot);
  let indexSubject;
  try {
    indexSubject = takeSnapshot(repoRoot, { kind: 'index-tree' });
  } catch {
    indexSubject = undefined; // conflicted index: worktree subject only
  }
  const contexts = Object.fromEntries(
    config.checks.map((check) => [
      check.id,
      {
        exec: buildExecContext({ check, salt, repoDir: repoRoot }).context,
        mutates: check.mutates,
      },
    ]),
  );
  let items = buildEvidenceReport({
    candidates: readCandidates(layout, repoId),
    subject,
    ...(indexSubject !== undefined ? { indexSubject } : {}),
    config,
    contexts,
  });
  if (action === 'show') {
    if (checkId === undefined) {
      throw new CliError('evidence show requires a check id', EXIT_INTERNAL);
    }
    items = items.filter((item) => item.checkId === checkId);
    if (items.length === 0) {
      throw new CliError(`no evidence for check ${checkId}`, EXIT_UNSATISFIED);
    }
  }
  for (const line of formatEvidenceReport(items)) {
    process.stdout.write(`${line}\n`);
  }
  return EXIT_OK;
}

/** `agentkit trust list|approve|revoke` (spec §10.2, §14). */
async function trustCommand(action: 'list' | 'approve' | 'revoke'): Promise<number> {
  const { layout, repoId, ctx } = resolveRepo();
  const repoRoot = process.cwd();
  const config = requireConfig(repoRoot);
  const digest = checkSetDigest(config.checks);

  if (action === 'list') {
    let decisionText: string;
    try {
      const decision = decideTrust(layout, repoId, digest);
      decisionText =
        decision.state === 'trusted'
          ? `trusted (recordSeq=${decision.recordSeq})`
          : `untrusted (${decision.reason}${decision.previous !== undefined ? ` previous=${decision.previous}` : ''})`;
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        EXIT_INTERNAL,
      );
    }
    process.stdout.write(`check-set digest: ${digest}\n`);
    process.stdout.write(`decision: ${decisionText}\n`);
    for (const entry of readTrustRecords(layout, repoId)) {
      const subject =
        entry.record.subject.kind === 'check-set'
          ? `check-set ${entry.record.subject.repoId} ${entry.record.subject.digest}`
          : entry.record.subject.kind === 'agent-config'
            ? `agent-config ${entry.record.subject.agent}:${entry.record.subject.path} ${entry.record.subject.digest}`
            : `${entry.record.subject.kind} ${entry.record.subject.id} ${entry.record.subject.digest}`;
      process.stdout.write(
        `seq=${entry.seq} ${entry.record.decision} ${subject} at=${entry.record.at} via=${entry.record.via}\n`,
      );
    }
    try {
      const entries = readGuardTrustEntries(layout, repoId);
      const subjects = collectAgentConfigSubjects({
        repoDir: repoRoot,
        homeDir: process.env.HOME ?? os.homedir(),
        ...(process.env.XDG_CONFIG_HOME !== undefined
          ? { configHome: process.env.XDG_CONFIG_HOME }
          : {}),
        env: process.env,
      });
      for (const entry of subjects) {
        const decision = decideTrustSubject(entries, entry.subject);
        const state =
          decision.state === 'trusted'
            ? `trusted recordSeq=${decision.recordSeq}`
            : `untrusted reason=${decision.reason}${decision.previous !== undefined ? ` previous=${decision.previous}` : ''}`;
        process.stdout.write(
          `agent-config ${entry.label}: digest=${entry.subject.digest} state=${state}\n`,
        );
      }
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        EXIT_INTERNAL,
      );
    }
    return EXIT_OK;
  }

  if (action === 'approve') {
    // §10.2: approval of repo-defined commands requires a real TTY.
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      process.stderr.write('trust approve requires a TTY; refusing to approve\n');
      return EXIT_UNSATISFIED;
    }
    let decision;
    try {
      decision = decideTrust(layout, repoId, digest);
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        EXIT_INTERNAL,
      );
    }
    if (decision.state === 'trusted') {
      process.stdout.write(`already trusted: ${digest}\n`);
      return EXIT_OK;
    }
    const confirmed = await askConfirmation(
      `Trust check-set ${digest} (${decision.reason})? [y/N] `,
    );
    if (!confirmed) {
      process.stdout.write('trust approve cancelled\n');
      return EXIT_UNSATISFIED;
    }
    const seq = await appendTrustRecord(layout, repoId, ctx, {
      v: 1,
      subject: { kind: 'check-set', repoId, digest },
      decision: 'approved',
      at: new Date().toISOString(),
      via: 'tty-prompt',
    });
    process.stdout.write(`trusted: ${digest} seq=${seq}\n`);
    return EXIT_OK;
  }

  // Revoke only reduces trust (fail-closed), so no TTY is required (§10.2).
  try {
    const seq = await appendTrustRecord(layout, repoId, ctx, {
      v: 1,
      subject: { kind: 'check-set', repoId, digest },
      decision: 'revoked',
      at: new Date().toISOString(),
      via: 'cli-flag',
    });
    process.stdout.write(`revoked: ${digest} seq=${seq}\n`);
    return EXIT_OK;
  } catch (error) {
    throw new CliError(
      error instanceof Error ? error.message : String(error),
      EXIT_INTERNAL,
    );
  }
}

/** `agentkit uninstall` (spec §14): remove the agentkit hook idempotently. */
function uninstallCommand(): number {
  const repoRoot = process.cwd();
  const hookPath = path.join(resolveHooksDir(repoRoot), 'pre-commit');
  const action = removeHook(hookPath);
  process.stdout.write(`uninstall: hook=${action}\n`);
  return EXIT_OK;
}

/** `agentkit hook ...` (spec §4.5, §11.4, §14): run the bootstrap in-process. */
async function hookCliCommand(argv: string[]): Promise<number> {
  const [{ runBootstrap, readStdinLimited }, { runHookMain }] = await Promise.all([
    import('./hook/bootstrap.js'),
    import('./hook/main.js'),
  ]);
  const { buffer, tooLarge } = await readStdinLimited(process.stdin);
  const io = {
    stdout: (text: string) => {
      process.stdout.write(text);
    },
    stderr: (text: string) => {
      process.stderr.write(text);
    },
    writeDegradedLog: () => undefined,
    requireMain: () => ({ runHookMain }),
    mainPath: 'in-process',
    env: process.env,
    platform: process.platform,
  };
  return runBootstrap(argv, buffer, io, { stdinTooLarge: tooLarge });
}

/** `agentkit fixture sanitize <input> [--output <file>]` (spec §13.5, §14). */
function fixtureSanitizeCommand(inputPath: string, outputPath?: string): number {
  const input = readFileSync(inputPath, 'utf8');
  try {
    const result = sanitizeRecorderJsonl(input, {
      root: findRecorderRoot(input),
    });
    if (outputPath !== undefined) {
      const target = path.resolve(outputPath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, result.text);
    } else {
      process.stdout.write(result.text);
    }
    process.stdout.write(
      `sanitize: records=${result.summary.records} redacted=${result.summary.redacted} dropped=${result.summary.dropped} idsReplaced=${result.summary.idsReplaced} output=${outputPath ?? 'stdout'}\n`,
    );
    return EXIT_OK;
  } catch (error) {
    if (error instanceof SanitizeLeakError) {
      process.stderr.write(`agentkit: ${error.message}\n`);
      return EXIT_UNSATISFIED;
    }
    throw error;
  }
}

/** `agentkit policy test [file]` (spec §10, §14; M4 D7): evaluate rules. */
function policyTestCommand(file?: string): number {
  const { layout, repoId } = resolveRepo();
  const repoRoot = process.cwd();
  let parsed;
  try {
    if (file !== undefined) {
      parsed = parsePolicyEventLines(readFileSync(file, 'utf8'));
    } else {
      parsed = readRecordedPolicyEvents(layout, repoId);
    }
  } catch (error) {
    throw new CliError(
      `cannot read policy events: ${error instanceof Error ? error.message : String(error)}`,
      EXIT_INTERNAL,
    );
  }
  let config;
  try {
    config = loadConfig(repoRoot);
  } catch {
    config = undefined;
  }
  const rows = evaluateRecordedEvents(parsed.events, {
    repoDir: repoRoot,
    stateRoot: layout.stateRoot,
    profile: config?.profile ?? 'default',
    ...(config !== undefined ? { protectedPaths: config.protectedPaths } : {}),
  });
  for (const line of formatPolicyRows(rows, parsed.invalid)) {
    process.stdout.write(`${line}\n`);
  }
  return EXIT_OK;
}

const program = new Command();
program
  .name('agentkit')
  .description('AgentKit CLI')
  .version(VERSION)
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

program
  .command('init')
  .description('detect toolchains, suggest checks, preview (pure plan) and apply')
  .option('--apply', 'write config, install hook and initialize the store')
  .option('--agent <agent>', 'install an agent adapter (opencode)')
  .option('--scope <scope>', 'agent adapter install scope: user | project', 'user')
  .action(async (options: { apply?: boolean; agent?: string; scope?: string }) => {
    if (options.agent !== undefined) {
      process.exitCode = await initAgentCommand(
        options.agent,
        options.scope ?? 'user',
        options.apply === true,
      );
      return;
    }
    process.exitCode = initCommand(options.apply === true);
  });

program
  .command('verify')
  .description('run the verification pipeline and print the gate result')
  .option('--tier <tier>', 'edit | stop | commit', 'stop')
  .action(async (options: { tier?: string }) => {
    const tier = options.tier ?? 'stop';
    if (tier !== 'edit' && tier !== 'stop' && tier !== 'commit') {
      throw new CliError(`invalid tier: ${tier}`, EXIT_INTERNAL);
    }
    process.exitCode = await verifyEngineCommand(tier);
  });

const evidence = program.command('evidence').description('inspect stored evidence');

evidence
  .command('list')
  .description('list evidence candidates and their reuse verdicts')
  .action(() => {
    process.exitCode = evidenceCommand('list');
  });

evidence
  .command('show <checkId>')
  .description('explain why one check result is or is not reusable')
  .action((checkId: string) => {
    process.exitCode = evidenceCommand('show', checkId);
  });

const trust = program.command('trust').description('check-set trust (spec §10.2)');

trust
  .command('list')
  .description('show the check-set digest, decision and trust records')
  .action(async () => {
    process.exitCode = await trustCommand('list');
  });

trust
  .command('approve')
  .description('approve the current check-set digest (requires a TTY)')
  .action(async () => {
    process.exitCode = await trustCommand('approve');
  });

trust
  .command('revoke')
  .description('revoke approval of the current check-set digest')
  .action(async () => {
    process.exitCode = await trustCommand('revoke');
  });

const trustAgentConfig = trust
  .command('agent-config')
  .description('agent/hook configuration trust subjects (spec §10.1, M4 D4)');

trustAgentConfig
  .command('list')
  .description('list agent-config subjects with digest and trust state')
  .action(async () => {
    process.exitCode = await trustAgentConfigCommand('list', undefined);
  });

trustAgentConfig
  .command('approve <label>')
  .description('approve an agent-config subject digest (requires a TTY)')
  .action(async (label: string) => {
    process.exitCode = await trustAgentConfigCommand('approve', label);
  });

trustAgentConfig
  .command('revoke <label>')
  .description('revoke an agent-config subject approval')
  .action(async (label: string) => {
    process.exitCode = await trustAgentConfigCommand('revoke', label);
  });

const fixture = program.command('fixture').description('recording fixtures (spec §13.5)');

fixture
  .command('sanitize <input>')
  .description('sanitize a recorder JSONL into shapes and placeholders')
  .option('--output <file>', 'write sanitized JSONL to a file (default stdout)')
  .action((input: string, options: { output?: string }) => {
    process.exitCode = fixtureSanitizeCommand(input, options.output);
  });

program
  .command('hook')
  .description('internal hook entry (bootstrap)')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(() => {
    // Handled before commander parsing so strict bootstrap flag handling sees
    // the raw argv unchanged.
  });

program
  .command('uninstall')
  .description('remove the agentkit pre-commit hook or an agent adapter idempotently')
  .option('--agent <agent>', 'uninstall an agent adapter (opencode)')
  .option('--scope <scope>', 'agent adapter uninstall scope: user | project', 'user')
  .action(async (options: { agent?: string; scope?: string }) => {
    if (options.agent !== undefined) {
      process.exitCode = await uninstallAgentCommand(options.agent, options.scope ?? 'user');
      return;
    }
    process.exitCode = uninstallCommand();
  });

program
  .command('doctor')
  .description('report installation, truthful block status, store health and flags')
  .option('--live', 'run the live canary (prints the plan unless --yes is also given)')
  .option('--yes', 'consent to running the live canary agent (may consume usage)')
  .option('--print-anchor', 'print the ledger head anchor for external recording')
  .action(async (options: { live?: boolean; yes?: boolean; printAnchor?: boolean }) => {
    process.exitCode = await doctorCommand(options);
  });

const policy = program.command('policy').description('Guard policy evaluation');

policy
  .command('test [file]')
  .description('evaluate recorded normalized events (or a JSONL file) against current rules')
  .action((file?: string) => {
    process.exitCode = policyTestCommand(file);
  });

const bench = program.command('bench').description('non-gating benchmarks (E1)');

bench
  .command('hook')
  .description('measure hook bootstrap cold start and full pipeline p50/p95')
  .option('--runs <n>', 'number of timed runs', '10')
  .action((options: { runs?: string }) => {
    const runs = Number(options.runs ?? '10');
    if (!Number.isSafeInteger(runs) || runs < 1) {
      throw new CliError(`invalid --runs value: ${options.runs ?? ''}`, EXIT_INTERNAL);
    }
    const result = runHookBench({ bootstrapPath: resolveBootstrapPath(), runs });
    for (const line of formatHookBench(result)) {
      process.stdout.write(`${line}\n`);
    }
    process.exitCode = EXIT_OK;
  });

if (process.argv[2] === 'hook') {
  try {
    process.exitCode = await hookCliCommand(process.argv.slice(3));
  } catch (error) {
    process.stderr.write(
      `agentkit: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = EXIT_INTERNAL;
  }
} else {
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
}

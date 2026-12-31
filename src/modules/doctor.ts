import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AdapterCapabilities, AdapterEnv, Intent, Opts } from '../schema/adapters.js';
import { opencodeCapabilities } from '../adapters/opencode/capabilities.js';
import { plan } from '../pipeline/planner.js';
import { computeBlockStatus, formatTruthTable, type TruthRow } from '../pipeline/truth.js';
import {
  opencodeAdapter,
  opencodePluginPath,
  hasPluginMarkers,
  pluginContentDigest,
} from '../adapters/opencode/index.js';
import { renderOpenCodePlugin } from '../adapters/opencode/plugin.js';
import { opencodeFallback } from '../adapters/opencode/fallback.js';
import { loadConfig, type ResolvedConfig } from './verify/config.js';
import { checkSetDigest, decideTrust, readTrustRecords } from './verify/trust.js';
import { realFsOps } from '../store/fsops.js';
import { listStreamStates } from '../store/prune.js';
import { verifyLedger, verifyStream } from '../store/verify.js';
import { lockPaths } from '../store/lock.js';
import {
  createRealReaders,
  ownerLiveness,
  parseLockOwner,
  type LockOwner,
} from '../store/process.js';
import { ensureFilesystemProbe } from '../store/probe.js';
import { readStoreFailureFlags } from '../store/flags.js';
import type { StoreLayout } from '../store/paths.js';
import { readBlockStatus } from './guard/block-status.js';
import { collectAgentConfigSubjects } from './guard/tamper.js';
import { decideTrustSubject, readGuardTrustEntries } from './guard/trust.js';

/**
 * `doctor` without `--live` (spec §10.3, §12.6, §15.2 "Adapters";
 * ADR-0005 D9): reports installation per agent/scope, plugin digest, node
 * path validity, store permissions, log/ledger verification, lock state,
 * filesystem probe, trust state, degraded.log counts, labels, launch
 * failure facts and the configured-vs-verified truth table (nothing claims
 * `verified` until a live canary records a matching BlockStatus).
 */

export interface DoctorOptions {
  repoDir: string;
  repoId: string;
  layout: StoreLayout;
  nodePath: string;
  bootstrapPath: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => Date;
}

function modeString(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`;
}

function safeStat(file: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

function readDebounced(file: string): string[] {
  try {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

function countDegradedLog(file: string): {
  lines: number;
  malformed: number;
  unresolved: number;
  hookEntryFailure: number;
  storeFailure: number;
  allowed: number;
  denied: number;
} {
  const lines = readDebounced(file);
  const counts = {
    lines: lines.length,
    malformed: 0,
    unresolved: 0,
    hookEntryFailure: 0,
    storeFailure: 0,
    allowed: 0,
    denied: 0,
  };
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed.degradedCause === 'unresolved-event' || parsed.confidence === 'unresolved') {
        counts.unresolved += 1;
      }
      if (parsed.degradedCause === 'hook-entry-failure' || parsed.cause === 'hook-entry-failure') {
        counts.hookEntryFailure += 1;
      }
      if (parsed.cause === 'store-failure') counts.storeFailure += 1;
      if (parsed.verdict === 'allow') counts.allowed += 1;
      if (parsed.verdict === 'deny') counts.denied += 1;
    } catch {
      counts.malformed += 1;
    }
  }
  return counts;
}

interface LockStatus {
  name: string;
  lock: string;
  mutex: string;
  flags: string[];
}

function readOwnerAt(dir: string): { owner: LockOwner | null; exists: boolean } {
  if (!existsSync(dir)) return { owner: null, exists: false };
  const ownerFile = path.join(dir, 'owner.json');
  try {
    return { owner: parseLockOwner(readFileSync(ownerFile)), exists: true };
  } catch {
    return { owner: null, exists: true };
  }
}

function inspectLock(
  name: string,
  base: string,
  readers: ReturnType<typeof createRealReaders>,
  nowMs: number,
): LockStatus {
  const paths = lockPaths(base);
  const flags: string[] = [];
  let lockText = 'absent';
  let mutexText = 'absent';

  const lock = readOwnerAt(paths.lockPath);
  if (lock.exists) {
    if (lock.owner === null) {
      lockText = 'present owner=invalid';
      flags.push(`${name}:lock-invalid-owner`);
    } else {
      const liveness = ownerLiveness(lock.owner, readers);
      const ageMs = nowMs - Date.parse(lock.owner.createdAt);
      lockText = `present owner=${liveness} ageMs=${ageMs >= 0 ? ageMs : 'unknown'}`;
      if (ageMs > 60_000 && liveness === 'live') {
        flags.push(`${name}:live-holder-over-60s`);
      }
      if (liveness === 'foreign' || liveness === 'ambiguous') {
        flags.push(`${name}:lock-${liveness}`);
      }
    }
  }
  const mutex = readOwnerAt(paths.mutexPath);
  if (mutex.exists) {
    const liveness = mutex.owner === null ? 'invalid' : ownerLiveness(mutex.owner, readers);
    mutexText = `present owner=${liveness}`;
    flags.push(`${name}:stuck-lock-mutex`);
  }
  return { name, lock: lockText, mutex: mutexText, flags };
}

function leftoverLockDirs(dirs: readonly string[]): string[] {
  const leftovers: string[] = [];
  const pattern = /\.(?:lock|mutex)\.(?:tmp|stale|released|forced)-/;
  for (const dir of dirs) {
    try {
      for (const entry of readdirSync(dir)) {
        if (pattern.test(entry)) leftovers.push(entry);
      }
    } catch {
      // Missing directories have no leftovers.
    }
  }
  return leftovers.sort();
}

const DOCTOR_INTENTS: readonly Intent[] = [
  { id: 'pre-tool-gate', kind: 'pre-tool-gate' },
  { id: 'edit-feedback', kind: 'edit-feedback' },
  { id: 'completion-gate', kind: 'completion-gate' },
  { id: 'session-observe', kind: 'session-observe' },
];

function enforcementPlanLine(
  version: string | undefined,
  caps: AdapterCapabilities,
): string {
  const planned = plan(DOCTOR_INTENTS, caps);
  const choose = (id: string) => planned.intents.find((intent) => intent.intent === id);
  const conf = (id: string) => choose(id)?.chosen?.confidence ?? 'assumed';
  const pre = choose('pre-tool-gate')?.effective ?? 'none';
  const edit = choose('edit-feedback')?.effective ?? 'none';
  const observe = choose('session-observe')?.effective ?? 'none';
  return [
    `enforcement plan: agent=opencode version=${version ?? 'unknown'}`,
    `pre-tool-gate=${pre} (block, confidence=${conf('pre-tool-gate')})`,
    `edit-feedback=${edit} (inject-context, confidence=${conf('edit-feedback')})`,
    `completion-gate=feedback-retry (soft; git pre-commit is the hard backstop, confidence=${conf('completion-gate')})`,
    `session-observe=${observe === 'advisory' ? 'notify-only' : observe} (confidence=${conf('session-observe')})`,
  ].join('; ');
}

export async function collectDoctorLines(options: DoctorOptions): Promise<string[]> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => new Date());
  const lines: string[] = [];
  const flags: string[] = [];
  const homeDir = env.HOME ?? os.homedir();
  const configHome = env.XDG_CONFIG_HOME;
  const adapterEnv: AdapterEnv = {
    homeDir,
    repoDir: options.repoDir,
    ...(configHome !== undefined ? { configHome } : {}),
    env,
    platform,
    now,
  };

  const probe = await opencodeAdapter.probe(adapterEnv);
  const caps = await opencodeCapabilities({
    ...adapterEnv,
    ...(probe.version !== undefined ? { agentVersion: probe.version } : {}),
  });
  lines.push('doctor:');
  lines.push(enforcementPlanLine(probe.version, caps));
  lines.push('labels:');
  lines.push('  evaluated: allowed');
  lines.push('  evaluated: denied');
  lines.push('  degraded: allowed (Guard unavailable)');
  lines.push('  degraded: denied (Guard unavailable)');
  lines.push(
    'launch failure: wrapper=none; plugin spawn failures are fail-closed for gate and fail-open for completion/observe; if the plugin is missing the agent decides (most agents fail open)',
  );

  const scopes: Array<'user' | 'project'> = ['user', 'project'];
  const installStates: Array<{
    scope: 'user' | 'project';
    configured: boolean;
    present: boolean;
    matches: boolean;
    expectedDigest: string;
    actualDigest: string | undefined;
  }> = [];

  for (const scope of scopes) {
    const opts: Opts = {
      scope,
      homeDir,
      repoDir: options.repoDir,
      ...(configHome !== undefined ? { configHome } : {}),
      nodePath: options.nodePath,
      bootstrapPath: options.bootstrapPath,
    };
    const plan = await opencodeAdapter.plan('install', opts);
    const target = opencodePluginPath(scope, opts);
    const expected = renderOpenCodePlugin({
      nodePath: options.nodePath,
      bootstrapPath: options.bootstrapPath,
    })[0]?.content ?? '';
    const expectedDigest = pluginContentDigest(expected);
    const present = existsSync(target);
    const actual = present ? readFileSync(target, 'utf8') : undefined;
    const managed = actual !== undefined && hasPluginMarkers(actual);
    const actualDigest = actual !== undefined ? pluginContentDigest(actual) : undefined;
    const matches = actualDigest === expectedDigest;
    installStates.push({
      scope,
      configured: managed && (plan.action === 'already' || plan.action === 'update'),
      present,
      matches,
      expectedDigest,
      actualDigest,
    });
    lines.push(
      `install opencode scope=${scope} action=${plan.action} path=${target} present=${present ? 'yes' : 'no'} markers=${managed ? 'yes' : 'no'} pluginDigest=${actualDigest ?? 'none'} expectedDigest=${expectedDigest} matches=${matches ? 'yes' : 'no'}`,
    );
    if (plan.action === 'refuse') {
      flags.push(`user-authored-plugin-${scope}`);
    }
    if (present && managed && !matches) {
      flags.push(`plugin-outdated-${scope}`);
    }
  }

  const configured = installStates.some((state) => state.configured);
  if (!configured) {
    flags.push('plugin-not-installed');
    flags.push('launch-failure-fail-open');
  }

  lines.push(
    `probe opencode: installed=${probe.installed ? 'yes' : 'no'} ok=${probe.ok ? 'yes' : 'no'} version=${probe.version ?? 'unknown'}${probe.detail !== undefined ? ` detail=${probe.detail}` : ''}`,
  );
  if (!probe.installed) flags.push('agent-not-found');

  const storedBlock = readBlockStatus(options.layout, 'opencode');
  const classes = [...new Set(Object.values(opencodeFallback.events).map((event) => event.class))].sort();
  const truthRows: TruthRow[] = classes.map((eventClass) => {
    const isGate = eventClass === 'gate';
    const verifiedEligible =
      isGate &&
      configured &&
      storedBlock?.truth === 'verified' &&
      storedBlock.commandRan !== true &&
      storedBlock.verifiedAgentVersion !== undefined;
    let status = computeBlockStatus({
      configured,
      blockExitCode:
        eventClass === 'gate' || eventClass === 'completion'
          ? opencodeFallback.block.exitCode
          : 0,
      ...(verifiedEligible
        ? {
            verifiedAgentVersion: storedBlock.verifiedAgentVersion,
            ...(storedBlock.verifiedAt !== undefined
              ? { verifiedAt: storedBlock.verifiedAt }
              : {}),
          }
        : {}),
      ...(probe.version !== undefined ? { currentAgentVersion: probe.version } : {}),
    });
    if (isGate && configured && status.truth !== 'verified' && storedBlock !== undefined) {
      status = {
        ...status,
        ...(storedBlock.commandRan !== undefined
          ? { commandRan: storedBlock.commandRan }
          : {}),
        ...(storedBlock.reason !== undefined ? { reason: storedBlock.reason } : {}),
      };
    }
    return { agent: 'opencode', eventClass, status };
  });
  const gateStatus = truthRows.find((row) => row.eventClass === 'gate')?.status;
  if (configured) {
    lines.push(
      `pre-tool enforcement: installed (tool.execute.before; truth=${gateStatus?.truth ?? 'configured-only'}; blocking=${gateStatus?.truth === 'verified' ? 'blocking' : 'configured'})`,
    );
  } else {
    lines.push('pre-tool enforcement: not installed (plugin missing)');
  }
  lines.push('truth table (configured-vs-verified):');
  formatTruthTable(truthRows, (line) => {
    lines.push(`  ${line}`);
  });

  // Store permissions.
  const storeDirs = [
    options.layout.stateRoot,
    options.layout.trustDir,
    options.layout.repoDir(options.repoId),
    options.layout.streamsDir(options.repoId),
    options.layout.rawDir(options.repoId),
  ];
  const permissionParts: string[] = [];
  let permissionsOk = true;
  for (const dir of storeDirs) {
    const stat = safeStat(dir);
    if (stat === undefined) {
      permissionParts.push(`${path.basename(dir)}=missing`);
      if (dir === options.layout.stateRoot) permissionsOk = false;
      continue;
    }
    const mode = Number(stat.mode) & 0o777;
    permissionParts.push(`${path.basename(dir)}=${modeString(mode)}`);
    if ((mode & 0o077) !== 0) {
      permissionsOk = false;
    }
  }
  const saltStat = safeStat(options.layout.saltPath(options.repoId));
  if (saltStat !== undefined) {
    permissionParts.push(`salt=${modeString(Number(saltStat.mode))}`);
    if ((Number(saltStat.mode) & 0o777) !== 0o600) permissionsOk = false;
  }
  if (!permissionsOk) flags.push('store-permissions');
  lines.push(`store permissions: ok=${permissionsOk ? 'yes' : 'no'} ${permissionParts.join(' ')}`);

  // Log / ledger verification.
  try {
    const ledger = verifyLedger(options.layout, options.repoId, { fs: realFsOps });
    lines.push(
      `ledger: state=${ledger.verification.state} recordCount=${ledger.verification.recordCount} trustedThroughSeq=${ledger.verification.trustedThroughSeq}${ledger.verification.anomaly !== undefined ? ` anomaly=${ledger.verification.anomaly.kind}@seq=${ledger.verification.anomaly.atSeq}` : ''}`,
    );
    if (ledger.verification.state === 'corrupt' || ledger.verification.state === 'truncated') {
      flags.push('ledger-integrity');
    }
  } catch {
    lines.push('ledger: state=unreadable');
    flags.push('ledger-integrity');
  }
  let streamStates: Map<string, 'present' | 'pruned' | 'stream-missing'> = new Map();
  try {
    streamStates = listStreamStates(options.layout, options.repoId, realFsOps);
  } catch {
    streamStates = new Map();
  }
  const streamNames = [...streamStates.keys()].sort();
  if (streamNames.length === 0) {
    lines.push('logs: no streams');
  } else {
    for (const stream of streamNames) {
      const state = streamStates.get(stream)!;
      if (state !== 'present') {
        lines.push(`log ${stream}: state=${state}`);
        continue;
      }
      const verification = verifyStream(options.layout, options.repoId, stream, {
        fs: realFsOps,
      });
      lines.push(
        `log ${stream}: state=${verification.state} recordCount=${verification.recordCount} trustedThroughSeq=${verification.trustedThroughSeq}${verification.anomaly !== undefined ? ` anomaly=${verification.anomaly.kind}@seq=${verification.anomaly.atSeq}` : ''}`,
      );
      if (verification.state === 'corrupt' || verification.state === 'truncated') {
        flags.push(`log-integrity-${stream}`);
      }
    }
  }

  // Trust state.
  let config: ResolvedConfig | undefined;
  try {
    config = loadConfig(options.repoDir);
  } catch {
    config = undefined;
  }
  if (config === undefined) {
    lines.push(`trust: config=missing state=unknown location=${options.layout.trustStreamPath}`);
  } else {
    const digest = checkSetDigest(config.checks);
    try {
      const decision = decideTrust(options.layout, options.repoId, digest);
      const records = readTrustRecords(options.layout, options.repoId);
      lines.push(
        `trust: check-set digest=${digest} state=${decision.state}${decision.state === 'untrusted' ? ` reason=${decision.reason}` : ` recordSeq=${decision.recordSeq}`} records=${records.length} location=${options.layout.trustStreamPath}`,
      );
      if (decision.state === 'untrusted' && decision.reason !== 'first-seen') {
        flags.push(`trust-${decision.reason}`);
      }
    } catch {
      lines.push(`trust: check-set digest=${digest} state=tampered-or-unreadable`);
      flags.push('trust-integrity');
    }
  }

  // Agent/hook configuration tamper state (D4): labels + digests only.
  try {
    const entries = readGuardTrustEntries(options.layout, options.repoId);
    const subjects = collectAgentConfigSubjects({
      repoDir: options.repoDir,
      homeDir,
      ...(configHome !== undefined ? { configHome } : {}),
      env,
    });
    if (subjects.length === 0) {
      lines.push('agent-config: none');
    } else {
      for (const entry of subjects) {
        const decision = decideTrustSubject(entries, entry.subject);
        lines.push(
          `agent-config ${entry.label}: state=${decision.state}${decision.state === 'untrusted' ? ` reason=${decision.reason}` : ''} digest=${entry.subject.digest}`,
        );
        if (
          decision.state === 'untrusted' &&
          (decision.reason === 'changed' || decision.reason === 'revoked')
        ) {
          flags.push(`agent-config-${decision.reason}`);
        }
      }
    }
  } catch {
    lines.push('agent-config: trust-store-integrity=error');
  }

  // Lock state and filesystem probe.
  const readers = createRealReaders();
  const lockBases: Array<{ name: string; base: string }> = [
    { name: '_ledger', base: options.layout.ledgerBase(options.repoId) },
    { name: '_trust', base: options.layout.trustBase },
    ...streamNames
      .filter((stream) => streamStates.get(stream) === 'present')
      .map((stream) => ({
        name: stream,
        base: options.layout.streamBase(options.repoId, stream),
      })),
  ];
  const lockStatuses = lockBases.map(({ name, base }) =>
    inspectLock(name, base, readers, now().getTime()),
  );
  const activeLocks = lockStatuses.filter(
    (status) => status.lock !== 'absent' || status.mutex !== 'absent',
  );
  if (activeLocks.length === 0) {
    lines.push('locks: none active');
  } else {
    for (const status of activeLocks) {
      lines.push(
        `lock ${status.name}: lock=${status.lock} mutex=${status.mutex}${status.flags.length > 0 ? ` flags=${status.flags.join(',')}` : ''}`,
      );
    }
  }
  for (const status of lockStatuses) flags.push(...status.flags);
  const leftovers = leftoverLockDirs([
    options.layout.streamsDir(options.repoId),
    options.layout.ledgerDir(options.repoId),
    options.layout.trustDir,
  ]);
  if (leftovers.length > 0) {
    flags.push('leftover-lock-temp-dirs');
    lines.push(`lock leftovers: count=${leftovers.length} names=${leftovers.join(',')}`);
  } else {
    lines.push('lock leftovers: none');
  }
  let storeFlags: ReturnType<typeof readStoreFailureFlags> = [];
  try {
    storeFlags = readStoreFailureFlags(options.layout.stateRoot);
  } catch {
    storeFlags = [];
    flags.push('store-failure-log-unreadable');
  }
  if (storeFlags.length > 0) {
    const kinds = [...new Set(storeFlags.map((flag) => flag.kind))].sort();
    lines.push(
      `store failure flags: count=${storeFlags.length} kinds=${kinds.join(',')}${kinds.some((kind) => kind === 'lock-violation' || kind === 'lock-lost') ? ' violations=yes' : ''}`,
    );
    flags.push('store-failure-flags');
    if (kinds.includes('lock-violation') || kinds.includes('lock-lost')) {
      flags.push('lock-violation');
    }
  } else {
    lines.push('store failure flags: none');
  }
  try {
    const probeResult = ensureFilesystemProbe({
      stateRoot: options.layout.stateRoot,
      fs: realFsOps,
      now: now(),
    });
    lines.push(
      `filesystem probe: ok=${probeResult.ok ? 'yes' : 'no'} message=${probeResult.message}`,
    );
    if (!probeResult.ok) flags.push('filesystem-probe-failed');
  } catch {
    lines.push('filesystem probe: ok=no message=probe-error');
    flags.push('filesystem-probe-failed');
  }

  // Degraded log counts and raw capture status.
  const degraded = countDegradedLog(options.layout.degradedLog);
  lines.push(
    `degraded.log: lines=${degraded.lines} unresolved=${degraded.unresolved} hookEntryFailure=${degraded.hookEntryFailure} storeFailure=${degraded.storeFailure} allowed=${degraded.allowed} denied=${degraded.denied} malformed=${degraded.malformed}`,
  );
  if (degraded.unresolved > 0) flags.push('degraded-unresolved-invocations');
  if (degraded.hookEntryFailure > 0) flags.push('launch-failure-fail-open-observed');
  if (degraded.storeFailure > 0) flags.push('degraded-store-failures');
  const rawDir = options.layout.rawDir(options.repoId);
  const rawStat = safeStat(rawDir);
  lines.push(
    `raw capture: dir=${rawDir} exists=${rawStat === undefined ? 'no' : 'yes'} mode=${rawStat === undefined ? 'none' : modeString(Number(rawStat.mode))} underRepo=no`,
  );

  // Node path validity.
  const nodeStat = safeStat(options.nodePath);
  const nodeOk = nodeStat !== undefined && (Number(nodeStat.mode) & 0o111) !== 0;
  lines.push(
    `node path: ${options.nodePath} valid=${nodeOk ? 'yes' : 'no'}`,
  );
  if (!nodeOk) flags.push('node-path-invalid');

  const bootstrapStat = safeStat(options.bootstrapPath);
  lines.push(
    `bootstrap path: ${options.bootstrapPath} valid=${bootstrapStat !== undefined ? 'yes' : 'no'}`,
  );
  if (bootstrapStat === undefined) flags.push('bootstrap-path-missing');

  if (gateStatus?.truth === 'verified') {
    lines.push(
      `verified: block signal verified on opencode ${probe.version ?? 'unknown'} (live canary)`,
    );
  } else if (gateStatus?.truth === 'stale') {
    lines.push(
      `stale: block signal verified on ${storedBlock?.verifiedAgentVersion ?? 'unknown'} but installed agent is ${probe.version ?? 'unknown'}; re-run \`agentkit doctor --live --yes\``,
    );
  } else if (!configured) {
    lines.push('configured-only: no verified block signal (plugin not installed)');
  } else if (storedBlock?.commandRan === true) {
    lines.push(
      'configured-only: live canary FAILED — the denied command ran; block signal not verified',
    );
  } else if (storedBlock?.reason !== undefined) {
    lines.push(`configured-only: no verified block signal (canary reason=${storedBlock.reason})`);
  } else {
    lines.push('configured-only: no verified block signal (run `agentkit doctor --live --yes`)');
  }
  lines.push(`flags: ${flags.length > 0 ? [...new Set(flags)].join(',') : 'none'}`);
  return lines;
}

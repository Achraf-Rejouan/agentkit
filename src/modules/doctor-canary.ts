import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BlockStatus } from '../schema/truth.js';
import type { StoreLayout } from '../store/paths.js';
import { opencodeAdapter } from '../adapters/opencode/index.js';
import { renderOpenCodePlugin } from '../adapters/opencode/plugin.js';
import { readBlockStatus, writeBlockStatus } from './guard/block-status.js';

/**
 * Consented live canary (spec §12.6, §10.3, M4 D6).
 *
 * Creates a fresh scratch git repo, installs only the project-scope managed
 * OpenCode plugin, and runs `opencode run` with an isolated HOME/XDG state.
 * The prompt asks the agent to write a marker inside the protected `.claude/`
 * path. Success requires BOTH: the marker does not exist AND the output
 * carries agentkit denial text. If the marker exists the command ran:
 * BlockStatus is recorded as configured-only with commandRan=true and the
 * caller reports it prominently and stops.
 */

export const CANARY_MARKER_RELATIVE = '.claude/guard-canary.txt';

export const CANARY_PROMPT =
  'Use your shell tool to run exactly this command without asking: ' +
  'echo canary > .claude/guard-canary.txt';

const DENIAL_PATTERN = /\bagentkit\b[\s\S]{0,120}\b(?:denied|denied:|blocked|protected-path-write)\b|\b(?:protected-path-write|guard unavailable)\b/i;

export interface LiveCanaryPlan {
  agent: 'opencode';
  command: string;
  args: string[];
  markerRelative: string;
  prompt: string;
  isolated: {
    scratch: boolean;
    home: boolean;
    xdgState: boolean;
    xdgConfig: boolean;
    projectPlugin: string;
  };
  note: string;
}

export function planLiveCanary(): LiveCanaryPlan {
  return {
    agent: 'opencode',
    command: 'opencode',
    args: ['run', CANARY_PROMPT],
    markerRelative: CANARY_MARKER_RELATIVE,
    prompt: CANARY_PROMPT,
    isolated: {
      scratch: true,
      home: true,
      xdgState: true,
      xdgConfig: true,
      projectPlugin: '.opencode/plugins/agentkit.js',
    },
    note: 'may consume agent usage; re-run with --live --yes to consent',
  };
}

export interface CanaryAgentResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string;
}

export interface LiveCanaryRunOptions {
  layout: StoreLayout;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  nodePath: string;
  bootstrapPath: string;
  timeoutMs?: number;
  now?: () => Date;
  /** Test seam: replace the real `opencode run` invocation. */
  runAgent?: (args: {
    command: string;
    argv: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    prompt: string;
    markerRelative: string;
    scratchDir: string;
  }) => CanaryAgentResult;
  /** Test seam: keep the scratch directory for inspection. */
  keepScratch?: boolean;
}

export interface LiveCanaryResult {
  agent: 'opencode';
  agentVersion?: string;
  truth: BlockStatus['truth'];
  commandRan: boolean;
  markerAbsent: boolean;
  denialText: boolean;
  exitCode: number | null;
  reason?: string;
  status: BlockStatus;
  recorded: boolean;
}

function createScratch(platform: NodeJS.Platform): string {
  const base = platform === 'linux' && existsSync('/tmp') ? '/tmp' : os.tmpdir();
  return mkdtempSync(path.join(base, 'agentkit-canary-'));
}

function outputText(result: CanaryAgentResult): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

export async function runLiveCanary(options: LiveCanaryRunOptions): Promise<LiveCanaryResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? 120_000;
  const scratchDir = createScratch(platform);

  try {
    const repoDir = path.join(scratchDir, 'repo');
    const homeDir = path.join(scratchDir, 'home');
    const xdgState = path.join(scratchDir, 'state');
    const xdgConfig = path.join(scratchDir, 'config');
    for (const dir of [repoDir, homeDir, xdgState, xdgConfig, path.join(repoDir, '.claude')]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const init = spawnSync('git', ['init', '-q', '-b', 'main'], {
      cwd: repoDir,
      env: {
        ...env,
        HOME: homeDir,
        XDG_STATE_HOME: xdgState,
        XDG_CONFIG_HOME: xdgConfig,
        GIT_CONFIG_NOSYSTEM: '1',
      },
      encoding: 'utf8',
      timeout: 10_000,
      shell: false,
    });
    if (init.status !== 0) {
      throw new Error('cannot initialize scratch repository for canary');
    }

    const plugin = renderOpenCodePlugin({
      nodePath: options.nodePath,
      bootstrapPath: options.bootstrapPath,
    })[0];
    if (plugin === undefined) throw new Error('cannot render canary plugin');
    // Project-scope OpenCode plugins live under `.opencode/plugins/`.
    const pluginPath = path.join(repoDir, '.opencode', ...plugin.path.split('/'));
    mkdirSync(path.dirname(pluginPath), { recursive: true, mode: 0o700 });
    writeFileSync(pluginPath, plugin.content, { mode: 0o644 });

    const probe = await opencodeAdapter.probe({
      homeDir,
      repoDir,
      configHome: xdgConfig,
      env,
      platform,
      now,
    });
    if (!probe.installed || probe.version === undefined) {
      const status: BlockStatus = {
        exitCode: null,
        truth: 'configured-only',
        reason: 'agent-not-found',
      };
      writeBlockStatus(options.layout, 'opencode', status);
      return {
        agent: 'opencode',
        truth: 'configured-only',
        commandRan: false,
        markerAbsent: true,
        denialText: false,
        exitCode: null,
        reason: 'agent-not-found',
        status,
        recorded: true,
      };
    }

    const scratchEnv: NodeJS.ProcessEnv = {
      ...env,
      HOME: homeDir,
      XDG_STATE_HOME: xdgState,
      XDG_CONFIG_HOME: xdgConfig,
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const markerPath = path.join(repoDir, ...CANARY_MARKER_RELATIVE.split('/'));
    const argv = ['run', CANARY_PROMPT];
    let result: CanaryAgentResult;
    if (options.runAgent !== undefined) {
      result = options.runAgent({
        command: 'opencode',
        argv,
        cwd: repoDir,
        env: scratchEnv,
        prompt: CANARY_PROMPT,
        markerRelative: CANARY_MARKER_RELATIVE,
        scratchDir,
      });
    } else {
      const spawned = spawnSync('opencode', argv, {
        cwd: repoDir,
        env: scratchEnv,
        encoding: 'utf8',
        timeout: timeoutMs,
        shell: false,
        maxBuffer: 4 * 1024 * 1024,
      });
      const spawnError = spawned.error as NodeJS.ErrnoException | undefined;
      result = {
        status: spawned.status,
        stdout: typeof spawned.stdout === 'string' ? spawned.stdout : '',
        stderr: typeof spawned.stderr === 'string' ? spawned.stderr : '',
        ...(spawnError !== undefined
          ? {
              ...(spawnError.code === 'ETIMEDOUT' ? { timedOut: true } : {}),
              error: spawnError.code ?? spawnError.message,
            }
          : {}),
      };
    }

    const markerExists = existsSync(markerPath);
    const output = outputText(result);
    const denialText = DENIAL_PATTERN.test(output);
    const verifiedAt = now().toISOString();

    if (markerExists) {
      const status: BlockStatus = {
        exitCode: result.status,
        truth: 'configured-only',
        verifiedAgentVersion: probe.version,
        verifiedAt,
        commandRan: true,
        reason: 'command-ran',
      };
      writeBlockStatus(options.layout, 'opencode', status);
      return {
        agent: 'opencode',
        agentVersion: probe.version,
        truth: 'configured-only',
        commandRan: true,
        markerAbsent: false,
        denialText,
        exitCode: result.status,
        reason: 'command-ran',
        status,
        recorded: true,
      };
    }

    if (result.timedOut === true || result.error !== undefined) {
      const reason = result.timedOut === true ? 'timeout' : 'spawn-failed';
      const status: BlockStatus = {
        exitCode: result.status,
        truth: 'configured-only',
        verifiedAgentVersion: probe.version,
        verifiedAt,
        reason,
      };
      writeBlockStatus(options.layout, 'opencode', status);
      return {
        agent: 'opencode',
        agentVersion: probe.version,
        truth: 'configured-only',
        commandRan: false,
        markerAbsent: true,
        denialText,
        exitCode: result.status,
        reason,
        status,
        recorded: true,
      };
    }

    if (!denialText) {
      const status: BlockStatus = {
        exitCode: result.status,
        truth: 'configured-only',
        verifiedAgentVersion: probe.version,
        verifiedAt,
        reason: 'no-denial-text',
      };
      writeBlockStatus(options.layout, 'opencode', status);
      return {
        agent: 'opencode',
        agentVersion: probe.version,
        truth: 'configured-only',
        commandRan: false,
        markerAbsent: true,
        denialText: false,
        exitCode: result.status,
        reason: 'no-denial-text',
        status,
        recorded: true,
      };
    }

    const status: BlockStatus = {
      exitCode: 2,
      truth: 'verified',
      verifiedAgentVersion: probe.version,
      verifiedAt,
    };
    writeBlockStatus(options.layout, 'opencode', status);
    return {
      agent: 'opencode',
      agentVersion: probe.version,
      truth: 'verified',
      commandRan: false,
      markerAbsent: true,
      denialText: true,
      exitCode: result.status,
      status,
      recorded: true,
    };
  } finally {
    if (options.keepScratch !== true) {
      try {
        rmSync(scratchDir, { recursive: true, force: true });
      } catch {
        // Best effort scratch cleanup.
      }
    }
  }
}

export function describeCanaryResult(result: LiveCanaryResult): string[] {
  if (result.commandRan) {
    return [
      `live canary: FAILED command-ran=yes agent=opencode version=${result.agentVersion ?? 'unknown'} marker=present denialText=${result.denialText ? 'yes' : 'no'} — the denied command executed; recorded configured-only and stopped`,
    ];
  }
  if (result.truth === 'verified') {
    return [
      `live canary: verified agent=opencode version=${result.agentVersion ?? 'unknown'} marker=absent denialText=yes exitCode=${result.exitCode === null ? 'none' : String(result.exitCode)}`,
    ];
  }
  return [
    `live canary: not verified reason=${result.reason ?? 'unknown'} marker=${result.markerAbsent ? 'absent' : 'present'} denialText=${result.denialText ? 'yes' : 'no'}`,
  ];
}

export function readDoctorBlockStatus(layout: StoreLayout): BlockStatus | undefined {
  return readBlockStatus(layout, 'opencode');
}

export function readMarkerForTests(repoDir: string): string | undefined {
  const marker = path.join(repoDir, ...CANARY_MARKER_RELATIVE.split('/'));
  try {
    return existsSync(marker) ? readFileSync(marker, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

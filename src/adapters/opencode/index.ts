import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type {
  Adapter,
  AdapterEnv,
  ApplyResult,
  ChangePlan,
  GeneratedFile,
  Opts,
  PlannedFile,
  PluginOpts,
  ProbeResult,
} from '../../schema/adapters.js';
import { sha256Hex } from '../../schema/hash.js';
import { opencodeCapabilities } from './capabilities.js';
import { opencodeFallback } from './fallback.js';
import {
  OPENCODE_PLUGIN_RELATIVE_PATH,
  PLUGIN_BEGIN_MARKER,
  PLUGIN_END_MARKER,
  renderOpenCodePlugin,
} from './plugin.js';

/**
 * OpenCode adapter (spec §11.1–§11.2; ADR-0005 D3–D9). Owns config locations,
 * marker-managed install with backups, capabilities, static fallback and the
 * in-process V2 plugin binding. It makes no policy decisions.
 */

const BEGIN_LINE = PLUGIN_BEGIN_MARKER.trim();
const END_LINE = PLUGIN_END_MARKER.trim();

/** Config root verified by the Phase 0 recorder (user + project scopes). */
export function opencodeConfigRoot(scope: 'user' | 'project', opts: Opts): string {
  if (scope === 'project') {
    return path.join(path.resolve(opts.repoDir ?? '.'), '.opencode');
  }
  const configHome = opts.configHome ?? path.join(opts.homeDir, '.config');
  return path.join(configHome, 'opencode');
}

export function opencodePluginPath(scope: 'user' | 'project', opts: Opts): string {
  return path.join(
    opencodeConfigRoot(scope, opts),
    ...OPENCODE_PLUGIN_RELATIVE_PATH.split('/'),
  );
}

export function hasPluginMarkers(content: string): boolean {
  return content.includes(BEGIN_LINE) && content.includes(END_LINE);
}

/** Replace the managed marker block, preserving any user content outside it. */
export function replacePluginBlock(existing: string, generated: string): string {
  const lines = existing.split('\n');
  const begin = lines.findIndex((line) => line.trim() === BEGIN_LINE);
  const end = lines.findIndex((line) => line.trim() === END_LINE);
  const replacement = generated.replace(/\n$/, '').split('\n');
  if (begin !== -1 && end !== -1 && end >= begin) {
    lines.splice(begin, end - begin + 1, ...replacement);
    return lines.join('\n');
  }
  const base = existing.endsWith('\n') || existing === '' ? existing : `${existing}\n`;
  return `${base}${generated}`;
}

/** Remove the managed marker block, keeping any user content around it. */
export function removePluginBlock(existing: string): string {
  const lines = existing.split('\n');
  const begin = lines.findIndex((line) => line.trim() === BEGIN_LINE);
  const end = lines.findIndex((line) => line.trim() === END_LINE);
  if (begin === -1 || end === -1 || end < begin) {
    return existing;
  }
  lines.splice(begin, end - begin + 1);
  return lines.join('\n');
}

function digestOf(content: string): string {
  return `sha256:${sha256Hex(Buffer.from(content, 'utf8'))}`;
}

function previewForInstall(
  target: string,
  action: PlannedFile['action'],
  before: string | undefined,
  after: string | undefined,
): string {
  if (action === 'refuse') {
    return `! existing file at ${target} has no agentkit markers — refusing to modify`;
  }
  if (action === 'unchanged') {
    return `= ${target} already installed`;
  }
  if (action === 'create') {
    return `+ create ${target} (${Buffer.byteLength(after ?? '', 'utf8')} bytes, managed plugin with markers)`;
  }
  const beforeLines = (before ?? '').split('\n').filter((line) => line !== '');
  const afterLines = (after ?? '').split('\n').filter((line) => line !== '');
  const removed = beforeLines.filter((line) => !afterLines.includes(line));
  const added = afterLines.filter((line) => !beforeLines.includes(line));
  return [
    `~ update ${target}`,
    ...removed.map((line) => `- ${line}`),
    ...added.map((line) => `+ ${line}`),
  ].join('\n');
}

function previewForUninstall(
  target: string,
  action: PlannedFile['action'],
): string {
  if (action === 'remove') return `- remove ${target}`;
  if (action === 'update') return `~ remove agentkit block from ${target} (user content preserved)`;
  if (action === 'refuse') {
    return `! existing file at ${target} has no agentkit markers — refusing to modify`;
  }
  return `= no agentkit plugin at ${target}`;
}

export const opencodeAdapter: Adapter = {
  id: 'opencode',

  capabilities(env: AdapterEnv) {
    return opencodeCapabilities(env);
  },

  async plan(op: 'install' | 'uninstall', opts: Opts): Promise<ChangePlan> {
    const scope = opts.scope;
    const target = opencodePluginPath(scope, opts);
    const generatedFiles = renderOpenCodePlugin({
      nodePath: opts.nodePath,
      bootstrapPath: opts.bootstrapPath,
    } satisfies PluginOpts);
    const generated = generatedFiles[0];
    if (generated === undefined) {
      throw new Error('opencode adapter produced no plugin file');
    }
    const fromGenerated: GeneratedFile = {
      ...generated,
      path: target,
    };
    const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;

    if (op === 'install') {
      if (existing === undefined) {
        const after = fromGenerated.content;
        const file: PlannedFile = {
          path: target,
          action: 'create',
          after,
          ...(fromGenerated.mode !== undefined ? { mode: fromGenerated.mode } : {}),
        };
        return {
          agent: 'opencode',
          op,
          scope,
          action: 'install',
          preview: previewForInstall(target, 'create', existing, after),
          files: [file],
        };
      }
      if (!hasPluginMarkers(existing)) {
        const file: PlannedFile = {
          path: target,
          action: 'refuse',
          before: existing,
        };
        return {
          agent: 'opencode',
          op,
          scope,
          action: 'refuse',
          preview: previewForInstall(target, 'refuse', existing, existing),
          files: [file],
        };
      }
      const next = replacePluginBlock(existing, fromGenerated.content);
      if (next === existing) {
        const file: PlannedFile = {
          path: target,
          action: 'unchanged',
          before: existing,
          after: existing,
        };
        return {
          agent: 'opencode',
          op,
          scope,
          action: 'already',
          preview: previewForInstall(target, 'unchanged', existing, existing),
          files: [file],
        };
      }
      const file: PlannedFile = {
        path: target,
        action: 'update',
        before: existing,
        after: next,
        ...(fromGenerated.mode !== undefined ? { mode: fromGenerated.mode } : {}),
      };
      return {
        agent: 'opencode',
        op,
        scope,
        action: 'update',
        preview: previewForInstall(target, 'update', existing, next),
        files: [file],
      };
    }

    // uninstall
    if (existing === undefined) {
      return {
        agent: 'opencode',
        op,
        scope,
        action: 'absent',
        preview: previewForUninstall(target, 'unchanged'),
        files: [],
      };
    }
    if (!hasPluginMarkers(existing)) {
      const file: PlannedFile = {
        path: target,
        action: 'refuse',
        before: existing,
      };
      return {
        agent: 'opencode',
        op,
        scope,
        action: 'refuse',
        preview: previewForUninstall(target, 'refuse'),
        files: [file],
      };
    }
    const remaining = removePluginBlock(existing);
    if (remaining.trim() === '') {
      const file: PlannedFile = {
        path: target,
        action: 'remove',
        before: existing,
      };
      return {
        agent: 'opencode',
        op,
        scope,
        action: 'remove',
        preview: previewForUninstall(target, 'remove'),
        files: [file],
      };
    }
    const file: PlannedFile = {
      path: target,
      action: 'update',
      before: existing,
      after: remaining,
    };
    return {
      agent: 'opencode',
      op,
      scope,
      action: 'update',
      preview: previewForUninstall(target, 'update'),
      files: [file],
    };
  },

  async apply(plan: ChangePlan): Promise<ApplyResult> {
    const written: string[] = [];
    const removed: string[] = [];
    const backups: string[] = [];
    const skipped: string[] = [];
    for (const file of plan.files) {
      if (file.action === 'create' || file.action === 'update') {
        mkdirSync(path.dirname(file.path), { recursive: true, mode: 0o755 });
        if (file.action === 'update' && file.before !== undefined) {
          const backup = `${file.path}.bak`;
          writeFileSync(backup, file.before, { mode: 0o644 });
          backups.push(backup);
        }
        const content = file.after ?? '';
        writeFileSync(file.path, content, {
          mode: file.mode ?? 0o644,
        });
        if (file.mode !== undefined) {
          chmodSync(file.path, file.mode);
        }
        written.push(file.path);
      } else if (file.action === 'remove') {
        if (existsSync(file.path)) {
          unlinkSync(file.path);
          removed.push(file.path);
        }
      } else if (file.action === 'refuse') {
        skipped.push(file.path);
      }
    }
    return {
      action: plan.action,
      written,
      removed,
      backups,
      skipped,
    };
  },

  async probe(env: AdapterEnv): Promise<ProbeResult> {
    let version = env.agentVersion;
    let detail: string | undefined;
    if (version === undefined) {
      const result = spawnSync('opencode', ['--version'], {
        env: env.env,
        encoding: 'utf8',
        timeout: 2000,
        shell: false,
        maxBuffer: 64 * 1024,
      });
      if (result.status === 0 && typeof result.stdout === 'string') {
        const match = result.stdout.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
        if (match !== null) {
          version = match[0];
        } else if (result.stdout.trim().length > 0) {
          version = result.stdout.trim().slice(0, 64);
        }
      } else {
        detail = 'opencode CLI not found or --version failed';
      }
    }
    const installed = version !== undefined;
    return {
      agent: 'opencode',
      installed,
      ok: installed,
      ...(version !== undefined ? { version } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
  },

  binding: {
    kind: 'in-process-plugin',
    render(opts: PluginOpts): GeneratedFile[] {
      return renderOpenCodePlugin(opts);
    },
  },

  fallback: opencodeFallback,
};

/** Digest of a generated plugin file/content for doctor comparison. */
export function pluginContentDigest(content: string): string {
  return digestOf(content);
}

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Pre-commit hook wiring (spec §14 `init`/`uninstall`; ADR-0004 D6):
 * marker-comment block (begin/end) calling the CLI with absolute paths to
 * the Node executable and CLI entry script — no PATH lookup. Idempotent
 * install, never clobbers an existing hook without our markers, diff
 * preview before write.
 */

export const HOOK_BEGIN_MARKER = '# agentkit pre-commit begin';
export const HOOK_END_MARKER = '# agentkit pre-commit end';
/** Legacy single-line marker (previous M2 install format); still recognized. */
export const HOOK_MARKER = '# agentkit pre-commit';
export const HOOK_COMMAND = 'agentkit verify --tier commit';

export interface HookCommand {
  /** Absolute path to the Node executable. */
  nodePath: string;
  /** Absolute path to the agentkit CLI entry script. */
  cliPath: string;
}

export type HookAction = 'install' | 'update' | 'already' | 'refuse' | 'remove' | 'absent';

export interface HookPlan {
  hookPath: string;
  action: HookAction;
  /** Current file content (undefined when the file does not exist). */
  existing?: string;
  /** Content after apply (equals `existing` for refuse/already/absent). */
  next: string;
  /** Human-readable preview of the change (pure; no writes). */
  diff: string;
}

/** POSIX single-quote a path for a `#!/bin/sh` script. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Absolute-path command line used inside the marker block. */
export function renderHookCommand(command: HookCommand): string {
  return `exec ${shQuote(command.nodePath)} ${shQuote(command.cliPath)} verify --tier commit`;
}

function block(command: HookCommand): string {
  return `${HOOK_BEGIN_MARKER}\n${renderHookCommand(command)}\n${HOOK_END_MARKER}`;
}

function hasMarkers(content: string): boolean {
  return (
    content.includes(HOOK_BEGIN_MARKER) ||
    content.includes(HOOK_END_MARKER) ||
    content.split('\n').includes(HOOK_MARKER)
  );
}

/**
 * Remove exactly the agentkit block between begin/end markers (or the legacy
 * single-marker + command lines). Leaves any surrounding content untouched.
 */
export function removeHookBlock(content: string): string {
  const lines = content.split('\n');

  const begin = lines.indexOf(HOOK_BEGIN_MARKER);
  if (begin !== -1) {
    let end = begin;
    for (let index = begin + 1; index < lines.length; index += 1) {
      if (lines[index] === HOOK_END_MARKER) {
        end = index;
        break;
      }
    }
    lines.splice(begin, end - begin + 1);
    return lines.join('\n');
  }

  const legacy = lines.indexOf(HOOK_MARKER);
  if (legacy !== -1) {
    let end = legacy;
    for (let index = legacy + 1; index < lines.length; index += 1) {
      if (lines[index] === HOOK_COMMAND) {
        end = index;
        break;
      }
    }
    lines.splice(legacy, end - legacy + 1);
    return lines.join('\n');
  }

  return content;
}

function withBlock(existing: string | undefined, command: HookCommand): string {
  if (existing === undefined || existing === '') {
    return `#!/bin/sh\n${block(command)}\n`;
  }
  const base = existing.endsWith('\n') ? existing : `${existing}\n`;
  return `${base}${block(command)}\n`;
}

function diffLines(action: HookAction, existing: string | undefined, next: string): string {
  if (action === 'refuse') {
    return `! existing hook without ${HOOK_BEGIN_MARKER} — refusing to modify`;
  }
  if (action === 'already') {
    return '= hook already installed';
  }
  if (action === 'absent') {
    return '= no agentkit hook present';
  }
  const before = (existing ?? '').split('\n').filter((line) => line !== '');
  const after = next.split('\n').filter((line) => line !== '');
  const removed = before.filter((line) => !after.includes(line));
  const added = after.filter((line) => !before.includes(line));
  return [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)].join('\n');
}

/** Pure plan: read the hook path and decide the action (no writes). */
export function planHook(hookPath: string, command: HookCommand): HookPlan {
  let existing: string | undefined;
  if (existsSync(hookPath)) {
    existing = readFileSync(hookPath, 'utf8');
  }
  const blockText = block(command);

  if (existing === undefined || existing === '') {
    const next = withBlock(existing, command);
    return {
      hookPath,
      action: 'install',
      ...(existing !== undefined ? { existing } : {}),
      next,
      diff: diffLines('install', existing, next),
    };
  }

  if (existing.includes(blockText)) {
    return {
      hookPath,
      action: 'already',
      existing,
      next: existing,
      diff: diffLines('already', existing, existing),
    };
  }
  if (!hasMarkers(existing)) {
    // Never clobber or chain onto a user-authored hook (D6).
    return {
      hookPath,
      action: 'refuse',
      existing,
      next: existing,
      diff: diffLines('refuse', existing, existing),
    };
  }
  const next = withBlock(removeHookBlock(existing), command);
  return {
    hookPath,
    action: 'update',
    existing,
    next,
    diff: diffLines('update', existing, next),
  };
}

/** Apply a plan (only install/update write). Returns the action taken. */
export function applyHook(plan: HookPlan): HookAction {
  if (plan.action !== 'install' && plan.action !== 'update') {
    return plan.action;
  }
  writeFileSync(plan.hookPath, plan.next, { mode: 0o755 });
  chmodSync(plan.hookPath, 0o755);
  return plan.action;
}

/** Idempotent uninstall: remove only the agentkit block, keep user content. */
export function removeHook(hookPath: string): HookAction {
  if (!existsSync(hookPath)) {
    return 'absent';
  }
  const existing = readFileSync(hookPath, 'utf8');
  if (!hasMarkers(existing)) {
    return 'absent';
  }
  const next = removeHookBlock(existing);
  if (next !== existing) {
    writeFileSync(hookPath, next, { mode: 0o755 });
    chmodSync(hookPath, 0o755);
  }
  return 'remove';
}

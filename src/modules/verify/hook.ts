import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Pre-commit hook wiring (spec §14 `init`/`uninstall`; ADR-0004 D6):
 * marker-comment block calling `agentkit verify --tier commit` directly
 * (M3's bootstrap replaces it later). Idempotent install, never clobbers an
 * existing hook without the marker, diff preview before write.
 */

export const HOOK_MARKER = '# agentkit pre-commit';
export const HOOK_COMMAND = 'agentkit verify --tier commit';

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

function block(): string {
  return `${HOOK_MARKER}\n${HOOK_COMMAND}`;
}

/** Remove exactly the marker block (marker line through its command line). */
export function removeHookBlock(content: string): string {
  const lines = content.split('\n');
  const markerIndex = lines.indexOf(HOOK_MARKER);
  if (markerIndex === -1) {
    return content;
  }
  let endIndex = markerIndex;
  for (let index = markerIndex + 1; index < lines.length; index += 1) {
    if (lines[index] === HOOK_COMMAND) {
      endIndex = index;
      break;
    }
  }
  lines.splice(markerIndex, endIndex - markerIndex + 1);
  return lines.join('\n');
}

function withBlock(existing: string | undefined): string {
  if (existing === undefined || existing === '') {
    return `#!/bin/sh\n${block()}\n`;
  }
  const base = existing.endsWith('\n') ? existing : `${existing}\n`;
  return `${base}${block()}\n`;
}

function diffLines(action: HookAction, existing: string | undefined, next: string): string {
  if (action === 'refuse') {
    return `! existing hook without ${HOOK_MARKER} — refusing to modify`;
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
export function planHook(hookPath: string): HookPlan {
  let existing: string | undefined;
  if (existsSync(hookPath)) {
    existing = readFileSync(hookPath, 'utf8');
  }

  if (existing === undefined || existing === '') {
    const next = withBlock(existing);
    return {
      hookPath,
      action: 'install',
      ...(existing !== undefined ? { existing } : {}),
      next,
      diff: diffLines('install', existing, next),
    };
  }

  if (existing.includes(block())) {
    return {
      hookPath,
      action: 'already',
      existing,
      next: existing,
      diff: diffLines('already', existing, existing),
    };
  }
  if (!existing.includes(HOOK_MARKER)) {
    // Never clobber or chain onto a user-authored hook (D6).
    return {
      hookPath,
      action: 'refuse',
      existing,
      next: existing,
      diff: diffLines('refuse', existing, existing),
    };
  }
  const next = withBlock(removeHookBlock(existing));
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
  if (!existing.includes(HOOK_MARKER)) {
    return 'absent';
  }
  const next = removeHookBlock(existing);
  if (next !== existing) {
    writeFileSync(hookPath, next, { mode: 0o755 });
    chmodSync(hookPath, 0o755);
  }
  return 'remove';
}

import type { AdapterFallback } from '../schema/adapters.js';

/**
 * Shell-wrapper generation for agents that run hook commands through a shell
 * (spec §11.2, §11.4 "Launch failure"). A launch failure caught by the shell
 * wrapper carries no classification, so it always blocks gate-class commands
 * (no low-risk exception): `… || exit <blockExit>`. Completion/observe
 * commands fail open: `… || exit 0`. `wrapper: 'none'` returns the command
 * unchanged (the agent decides launch failures; in-process plugins handle it
 * themselves).
 */
export function wrapHookCommand(fallback: AdapterFallback, command: string): string {
  if (fallback.wrapper === 'none') {
    return command;
  }
  const blockExit =
    fallback.block.exitCode !== null && fallback.block.exitCode >= 0
      ? fallback.block.exitCode
      : 2;
  const events = Object.values(fallback.events);
  const allGate = events.length > 0 && events.every((event) => event.class === 'gate');
  if (allGate) {
    return `${command} || exit ${blockExit}`;
  }
  return `${command} || exit 0`;
}

/** Wrapper for a single classified event (gate blocks, others fail open). */
export function wrapHookCommandFor(
  fallback: AdapterFallback,
  eventClass: 'gate' | 'completion' | 'observe',
  command: string,
): string {
  if (fallback.wrapper === 'none') {
    return command;
  }
  if (eventClass !== 'gate') {
    return `${command} || exit 0`;
  }
  const blockExit =
    fallback.block.exitCode !== null && fallback.block.exitCode >= 0
      ? fallback.block.exitCode
      : 2;
  return `${command} || exit ${blockExit}`;
}

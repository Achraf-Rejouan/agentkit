import type { NormalizedEvent } from '../../src/schema/events.js';
import type { AgentId } from '../../src/schema/primitives.js';

export const ZERO_HASH = `sha256:${'0'.repeat(64)}` as const;
export const ONE_HASH = `sha256:${'1'.repeat(64)}` as const;

export function makeEvent(overrides: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    v: 1,
    id: 'evt_1',
    ts: '2026-12-28T16:00:00.000Z',
    agent: { id: 'opencode', version: '2.6.6' },
    session: 'ses_1',
    kind: 'tool.pre',
    origin: 'hook',
    cwd: '.',
    repoId: 'repo-fixture',
    payload: { sha256: ZERO_HASH, bytes: 10, shape: ONE_HASH },
    ...overrides,
  };
}

export function toolEvent(
  toolClass: NonNullable<NormalizedEvent['tool']>['class'],
  name: string = toolClass,
  overrides: Partial<NormalizedEvent> = {},
): NormalizedEvent {
  return makeEvent({ tool: { name, class: toolClass }, ...overrides });
}

export function capsBase(agent: AgentId = 'opencode'): {
  agent: AgentId;
  versionRange: string;
  events: [];
  trust: 'fingerprint';
  configScopes: ['user', 'project'];
  hookTimeoutBehavior: 'unknown';
  runsViaShell: false;
} {
  return {
    agent,
    versionRange: '*',
    events: [],
    trust: 'fingerprint',
    configScopes: ['user', 'project'],
    hookTimeoutBehavior: 'unknown',
    runsViaShell: false,
  };
}

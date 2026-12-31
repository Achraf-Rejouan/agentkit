import type {
  AdapterCapabilities,
  EventSupport,
} from '../../schema/adapters.js';
import type { AdapterEnv } from '../../schema/adapters.js';

/** OpenCode versions with probe/acceptance-backed observations. */
export const OPENCODE_OBSERVED_VERSION = '2.6.6';
export const OPENCODE_OBSERVED_VERSIONS = ['2.6.6', '2.7.0'] as const;

/**
 * Honest capabilities (spec §11.2, §11.5, §15.2 "Adapters"):
 * v2.6.6 has probe-backed evidence for `tool.execute.before` (P1),
 * `tool.execute.after` (P3 edit feedback) and the idle hook completion
 * re-prompt (P2). v2.7.0 has recorded acceptance evidence for exactly the
 * same three hooks: live-canary pre-tool block, U1 edit feedback, and U2
 * bounded completion feedback-retry. `session.created` observe is assumed
 * (never observed in either run). Every unrecorded version is assumed; M4
 * additionally marks `tool.pre` verified only when a persisted BlockStatus
 * verifies the block signal for the installed version; otherwise the planner
 * reports it as `configured`.
 */
export async function opencodeCapabilities(env: AdapterEnv): Promise<AdapterCapabilities> {
  const version = env.agentVersion;
  const observed =
    version !== undefined &&
    (OPENCODE_OBSERVED_VERSIONS as readonly string[]).includes(version);
  const confidence = observed ? 'observed' : 'assumed';
  const preToolVerified =
    env.blockStatus?.truth === 'verified' &&
    !env.blockStatus.commandRan &&
    env.blockStatus.verifiedAgentVersion !== undefined &&
    version !== undefined &&
    env.blockStatus.verifiedAgentVersion === version;
  const events: EventSupport[] = [
    {
      kind: 'tool.pre',
      native: 'tool.execute.before',
      effects: ['block'],
      sync: true,
      failMode: 'closed',
      confidence,
      ...(preToolVerified ? { verified: true } : {}),
    },
    {
      kind: 'tool.post',
      native: 'tool.execute.after',
      effects: ['inject-context'],
      sync: true,
      failMode: 'open',
      confidence,
    },
    {
      kind: 'turn.end',
      native: 'experimental.idle',
      effects: ['feedback-retry'],
      sync: false,
      failMode: 'open',
      confidence,
    },
    {
      kind: 'session.start',
      native: 'session.created',
      effects: ['notify-only'],
      sync: false,
      failMode: 'open',
      confidence: 'assumed',
    },
  ];
  return {
    agent: 'opencode',
    versionRange: observed && version !== undefined ? version : '*',
    events,
    trust: 'fingerprint',
    configScopes: ['user', 'project'],
    hookTimeoutBehavior: 'unknown',
    runsViaShell: false,
  };
}

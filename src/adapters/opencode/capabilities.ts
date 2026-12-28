import type {
  AdapterCapabilities,
  EventSupport,
} from '../../schema/adapters.js';
import type { AdapterEnv } from '../../schema/adapters.js';

/** The only OpenCode version with probe-backed observations (Phase 0). */
export const OPENCODE_OBSERVED_VERSION = '2.6.6';

/**
 * Honest capabilities (spec §11.2, §11.5, §15.2 "Adapters"):
 * only v2.6.6 has observed evidence for `tool.execute.after` (P3 edit
 * feedback) and the idle hook completion re-prompt (P2). `session.created`
 * observe is assumed (never observed in the recording). Pre-tool blocking
 * (`execute.before`, P1) is not installed in M3 (Guard is M4), so no
 * `tool.pre` support is declared.
 */
export async function opencodeCapabilities(env: AdapterEnv): Promise<AdapterCapabilities> {
  const version = env.agentVersion;
  const observed = version === OPENCODE_OBSERVED_VERSION;
  const confidence = observed ? 'observed' : 'assumed';
  const events: EventSupport[] = [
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
    versionRange: observed ? OPENCODE_OBSERVED_VERSION : '*',
    events,
    trust: 'fingerprint',
    configScopes: ['user', 'project'],
    hookTimeoutBehavior: 'unknown',
    runsViaShell: false,
  };
}

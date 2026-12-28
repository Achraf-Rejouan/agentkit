import type { AdapterFallback } from '../../schema/adapters.js';

/**
 * Static fallback data for OpenCode v2.6.6 (spec §11.4; ADR-0005 D8).
 * Bundled into the dependency-free bootstrap; never loaded from config.
 *
 * Events observed in the Phase 0 recording: `tool.execute.after`
 * (`tool.execute.before` carries the same V2 tool hook shape), and
 * `session.experimental.idle` (the idle hook). `session.created` has no
 * recorder proof and remains an assumed observe event in capabilities.
 */
export const opencodeFallback: AdapterFallback = {
  agent: 'opencode',
  events: {
    'tool.execute.before': { class: 'gate', tool: true },
    'tool.execute.after': { class: 'observe', tool: true },
    'session.experimental.idle': { class: 'completion', tool: false },
    'session.idle': { class: 'completion', tool: false },
    'session.created': { class: 'observe', tool: false },
  },
  // The generated plugin maps exit code 2 to a thrown `Error(reason)`.
  block: { exitCode: 2, stderr: true },
  toolNamePath: ['tool'],
  lowRiskTools: ['read'],
  wrapper: 'none',
};

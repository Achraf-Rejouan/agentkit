import type { AdapterFallback } from '../../schema/adapters.js';

/**
 * Static fallback for the Git pre-commit entry (hard backstop; spec §11.4,
 * §17 M2). The hook command wrapper blocks gate-class failures; the CLI
 * `verify --tier commit` path remains the primary hard gate.
 */
export const gitFallback: AdapterFallback = {
  agent: 'git',
  events: {
    'commit.pre': { class: 'gate', tool: false },
  },
  block: { exitCode: 1, stderr: true },
  lowRiskTools: [],
  wrapper: 'none',
};

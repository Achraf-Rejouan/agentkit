import type { EventKind } from '../schema/primitives.js';
import type { Intent } from '../schema/adapters.js';

/**
 * Portable intents relevant to a hook event kind (spec §11.3): the planner
 * maps each onto the adapter's enforcement points.
 */
export function composeIntentsForEvent(kind: EventKind): Intent[] {
  switch (kind) {
    case 'tool.pre':
      return [{ id: 'pre-tool-gate', kind: 'pre-tool-gate' }];
    case 'tool.post':
    case 'file.edited':
      return [{ id: 'edit-feedback', kind: 'edit-feedback' }];
    case 'turn.end':
      return [{ id: 'completion-gate', kind: 'completion-gate' }];
    case 'commit.pre':
      return [{ id: 'commit-gate', kind: 'commit-gate' }];
    case 'session.start':
    case 'session.end':
    case 'prompt.submit':
      return [{ id: 'session-observe', kind: 'session-observe' }];
    default:
      return [];
  }
}

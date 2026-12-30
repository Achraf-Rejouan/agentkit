import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { blockStatusSchema, type BlockStatus } from '../../schema/truth.js';
import type { StoreLayout } from '../../store/paths.js';

/**
 * Persisted configured-vs-verified block status (spec §12.6; M4 D6).
 * Stored under the user state root, one small 0600 JSON file per agent.
 * It holds only stable status fields — never command text or file contents.
 */

function agentFile(layout: StoreLayout, agent: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(agent)) {
    throw new Error('invalid agent id for block status');
  }
  return path.join(layout.stateRoot, 'block-status', `${agent}.json`);
}

export function readBlockStatus(
  layout: StoreLayout,
  agent: string,
): BlockStatus | undefined {
  try {
    const file = agentFile(layout, agent);
    if (!existsSync(file)) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const validated = blockStatusSchema.safeParse(parsed);
    return validated.success ? validated.data : undefined;
  } catch {
    return undefined;
  }
}

export function writeBlockStatus(
  layout: StoreLayout,
  agent: string,
  status: BlockStatus,
): void {
  const validated = blockStatusSchema.parse(status);
  const file = agentFile(layout, agent);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(validated)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

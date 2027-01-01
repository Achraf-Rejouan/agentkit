import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { opencodeCapabilities } from '../../src/adapters/opencode/capabilities.js';
import type { AdapterCapabilities } from '../../src/schema/adapters.js';

const projectRoot = path.resolve(import.meta.dirname, '..', '..');

async function capabilities(version: string): Promise<AdapterCapabilities> {
  return opencodeCapabilities({
    homeDir: '/tmp/agentkit-home',
    repoDir: '/tmp/agentkit-repo',
    env: {},
    platform: 'linux',
    now: () => new Date('2026-12-31T00:00:00.000Z'),
    agentVersion: version,
  });
}

interface MatrixRow {
  agent: string;
  version: string;
  kind: string;
  native: string;
  effects: string;
  sync: string;
  failMode: string;
  confidence: string;
}

function parseRows(markdown: string): MatrixRow[] {
  const rows: MatrixRow[] = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('| opencode |')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 8) continue;
    rows.push({
      agent: cells[0]!,
      version: cells[1]!,
      kind: cells[2]!,
      native: cells[3]!,
      effects: cells[4]!,
      sync: cells[5]!,
      failMode: cells[6]!,
      confidence: cells[7]!,
    });
  }
  return rows;
}

describe('docs/compat-matrix.md', () => {
  it('matches opencodeCapabilities for OpenCode 2.6.6 and 2.7.0 (observed vs assumed)', async () => {
    const markdown = readFileSync(path.join(projectRoot, 'docs', 'compat-matrix.md'), 'utf8');
    const rows = parseRows(markdown);

    for (const version of ['2.6.6', '2.7.0']) {
      const caps = await capabilities(version);
      const versionRows = rows.filter((row) => row.version === version);
      expect(versionRows, `rows for ${version}`).toHaveLength(caps.events.length);
      for (const event of caps.events) {
        const row = versionRows.find((candidate) => candidate.kind === event.kind);
        expect(row, `row for ${version} ${event.kind}`).toBeDefined();
        expect(row).toEqual({
          agent: 'opencode',
          version,
          kind: event.kind,
          native: event.native,
          effects: event.effects.join(', '),
          sync: event.sync ? 'yes' : 'no',
          failMode: event.failMode,
          confidence: event.confidence,
        });
      }
      const observed = versionRows.filter((row) => row.confidence === 'observed').map((row) => row.kind);
      expect(observed.sort()).toEqual(['tool.post', 'tool.pre', 'turn.end']);
    }

    // Unrecorded versions are entirely assumed.
    const unrecorded = rows.filter((row) => row.version.includes('2.7.1'));
    expect(unrecorded.length).toBeGreaterThan(0);
    expect(unrecorded.every((row) => row.confidence === 'assumed')).toBe(true);
  });
});

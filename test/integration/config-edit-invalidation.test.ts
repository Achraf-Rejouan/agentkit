import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/modules/verify/config.js';
import { verifyGate } from '../../src/modules/verify/gate.js';
import { createSalt } from '../../src/store/paths.js';
import { takeSnapshot } from '../../src/store/snapshot.js';
import {
  git,
  makeCliFixture,
  makeCtx,
} from '../helpers/cli-helpers.js';
import { fakeSpawn } from '../helpers/verify-helpers.js';

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

describe('config-edit invalidation (spec §17 M2 acceptance; M2-R-1)', () => {
  it('M2-R-1: editing .agentkit/config.yml changes tree identity and evidence is not reusable', async () => {
    const fx = makeCliFixture('config-edit-', {
      files: { '.agentkit/config.yml': CONFIG, 'src/a.ts': 'export const a = 1;\n' },
    });
    git(fx, ['add', '-A']);
    git(fx, ['commit', '-q', '-m', 'init']);

    const config = loadConfig(fx.repoDir);
    const salt = createSalt(fx.layout, fx.repoId);
    const { fn, calls } = fakeSpawn(() => ({ exitCode: 0 }));

    const subject1 = takeSnapshot(fx.repoDir);
    const first = await verifyGate({
      layout: fx.layout,
      repoId: fx.repoId,
      session: 'verify',
      lockCtx: makeCtx(fx),
      config,
      subject: subject1,
      repoRoot: fx.repoDir,
      salt,
      spawn: fn,
      tier: 'stop',
    });
    expect(first.ran).toEqual(['ok']);
    expect(first.reused).toEqual([]);
    expect(first.gate.verdict).toBe('satisfied');
    expect(calls).toHaveLength(1);

    // Edit the committed config (a comment): resolved config is identical,
    // but the tree identity changes (spec §7: config participates).
    appendFileSync(path.join(fx.repoDir, '.agentkit', 'config.yml'), '# touched\n');
    const subject2 = takeSnapshot(fx.repoDir);
    expect(subject2.identity.oid).not.toBe(subject1.identity.oid);

    const second = await verifyGate({
      layout: fx.layout,
      repoId: fx.repoId,
      session: 'verify',
      lockCtx: makeCtx(fx),
      config, // same resolved requirements/policy
      subject: subject2,
      repoRoot: fx.repoDir,
      salt,
      spawn: fn,
      tier: 'stop',
    });
    // Evidence from run 1 is stale (tree mismatch) → the check re-ran.
    expect(second.ran).toEqual(['ok']);
    expect(second.reused).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(second.gate.verdict).toBe('satisfied');
  }, 60_000);
});

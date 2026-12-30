import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRUST_STREAM } from '../../src/store/log.js';
import {
  makeCliFixture,
  runCli,
  runCliTty,
} from '../helpers/cli-helpers.js';

/**
 * M4-TG-9: agent-config trust approval is TTY-only, changed digest becomes
 * untrusted: changed, revoke is fail-closed, and a tampered trust store is
 * detected by the chain.
 */

function fixture(prefix: string) {
  const fx = makeCliFixture(prefix);
  const plugin = path.join(fx.repoDir, '.opencode', 'plugins', 'agentkit.js');
  mkdirSync(path.dirname(plugin), { recursive: true });
  writeFileSync(plugin, '// managed plugin v1\n');
  return { fx, plugin };
}

describe('agentkit trust agent-config (M4-TG-9)', () => {
  it('approval requires TTY; changed digest becomes untrusted; tampered store detected', () => {
    const { fx, plugin } = fixture('trust-agent-config-cli-');

    const initial = runCli(fx, ['trust', 'agent-config', 'list']);
    expect(initial.status, initial.stderr).toBe(0);
    expect(initial.stdout).toContain('agent-config plugin:project:');
    expect(initial.stdout).toContain('state=untrusted reason=first-seen');

    // Non-interactive approve refuses and writes no trust record.
    const notty = runCli(fx, ['trust', 'agent-config', 'approve', 'plugin:project']);
    expect(notty.status).toBe(10);
    expect(notty.stderr).toContain('requires a TTY');
    expect(existsSync(fx.layout.streamPath(fx.repoId, TRUST_STREAM))).toBe(false);

    // TTY approval succeeds.
    const approved = runCliTty(
      fx,
      ['trust', 'agent-config', 'approve', 'plugin:project'],
      'y\n',
    );
    expect(approved.status, approved.stderr).toBe(0);
    expect(approved.stdout).toContain('trusted: agent-config plugin:project');
    const trusted = runCli(fx, ['trust', 'agent-config', 'list']);
    expect(trusted.status).toBe(0);
    expect(trusted.stdout).toContain('state=trusted recordSeq=');

    // Editing the config invalidates the approval: untrusted: changed.
    writeFileSync(plugin, '// managed plugin v2 changed\n');
    const changed = runCli(fx, ['trust', 'agent-config', 'list']);
    expect(changed.status).toBe(0);
    expect(changed.stdout).toContain('state=untrusted reason=changed previous=sha256:');

    // Revoke keeps reducing trust.
    const revoked = runCli(fx, ['trust', 'agent-config', 'revoke', 'plugin:project']);
    expect(revoked.status).toBe(0);
    const afterRevoke = runCli(fx, ['trust', 'agent-config', 'list']);
    expect(afterRevoke.stdout).toContain('state=untrusted reason=revoked');

    // Tampering with the trust stream is detected, not silently trusted.
    const trustFile = fx.layout.streamPath(fx.repoId, TRUST_STREAM);
    const lines = readFileSync(trustFile, 'utf8').split('\n').filter((line) => line.length > 0);
    const first = JSON.parse(lines[0]!) as {
      data?: { subject?: { digest?: string } };
    };
    first.data!.subject!.digest = `sha256:${'f'.repeat(64)}`;
    lines[0] = JSON.stringify(first);
    writeFileSync(trustFile, `${lines.join('\n')}\n`);
    const tampered = runCli(fx, ['trust', 'agent-config', 'list']);
    expect(tampered.status).toBe(125);
    expect(tampered.stderr).toContain('trust stream verification failed');
  });

  it('trust list shows agent-config subjects alongside check-set trust', () => {
    const { fx } = fixture('trust-agent-config-list-');
    const config = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;
    mkdirSync(path.join(fx.repoDir, '.agentkit'), { recursive: true });
    writeFileSync(path.join(fx.repoDir, '.agentkit', 'config.yml'), config);
    const result = runCli(fx, ['trust', 'list']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('check-set digest:');
    expect(result.stdout).toContain('decision: untrusted (first-seen)');
    expect(result.stdout).toContain('agent-config plugin:project:');
  });
});

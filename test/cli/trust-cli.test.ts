import { describe, expect, it } from 'vitest';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import {
  makeCliFixture,
  runCli,
  runCliTty,
} from '../helpers/cli-helpers.js';

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

describe('agentkit trust list|approve|revoke (spec §10.2, §14; M2-R-6)', () => {
  it('M2-R-6: list shows the check-set digest and untrusted first-seen state', () => {
    const fx = makeCliFixture('trust-cli-list-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    const result = runCli(fx, ['trust', 'list']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('check-set digest:');
    expect(result.stdout).toContain('decision: untrusted (first-seen)');
  });

  it('M2-R-6: approve requires a TTY and refuses non-interactively (§10.2)', () => {
    const fx = makeCliFixture('trust-cli-notty-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    const result = runCli(fx, ['trust', 'approve']);
    expect(result.status).toBe(10);
    expect(result.stderr).toContain('requires a TTY');
    // No record written.
    const list = runCli(fx, ['trust', 'list']);
    expect(list.stdout).toContain('untrusted (first-seen)');
  });

  it('M2-R-6: approve on a TTY appends the record; list then shows trusted', () => {
    const fx = makeCliFixture('trust-cli-approve-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    const approved = runCliTty(fx, ['trust', 'approve'], 'y\n');
    expect(approved.status).toBe(0);
    expect(approved.stdout).toContain('trusted:');

    const list = runCli(fx, ['trust', 'list']);
    expect(list.stdout).toContain('decision: trusted (recordSeq=');
    expect(list.stdout).toContain('approved check-set');

    // Idempotent: approving again reports already trusted.
    const again = runCliTty(fx, ['trust', 'approve'], 'y\n');
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('already trusted');
  }, 60_000);

  it('M2-R-6: revoke flips a trusted digest back to untrusted (revoked)', () => {
    const fx = makeCliFixture('trust-cli-revoke-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    expect(runCliTty(fx, ['trust', 'approve'], 'y\n').status).toBe(0);
    const revoke = runCli(fx, ['trust', 'revoke']);
    expect(revoke.status).toBe(0);
    expect(revoke.stdout).toContain('revoked:');

    const list = runCli(fx, ['trust', 'list']);
    expect(list.stdout).toContain('decision: untrusted (revoked)');
    // Verify is blocked again after revocation (fail-closed).
    expect(runCli(fx, ['verify']).status).toBe(20);
  }, 60_000);

  it('M2-T-1a/1b: editing the config changes the digest → untrusted: changed (old approval never applies)', () => {
    const fx = makeCliFixture('trust-cli-changed-', {
      files: { '.agentkit/config.yml': CONFIG },
    });
    expect(runCliTty(fx, ['trust', 'approve'], 'y\n').status).toBe(0);
    expect(runCli(fx, ['trust', 'list']).stdout).toContain('trusted (recordSeq=');

    // Change a check definition → new digest.
    const configPath = `${fx.repoDir}/.agentkit/config.yml`;
    const edited = readFileSync(configPath, 'utf8').replace(
      'process.exit(0)',
      'process.exit(0) /* changed */',
    );
    writeFileSync(configPath, edited);
    appendFileSync(configPath, '# touched\n');

    const list = runCli(fx, ['trust', 'list']);
    expect(list.stdout).toContain('decision: untrusted (changed previous=');
    // The old approval is still on file for the old digest only.
    expect(list.stdout).toContain('approved check-set');
    expect(runCli(fx, ['verify']).status).toBe(20);
  }, 60_000);
});

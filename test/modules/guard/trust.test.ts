import { describe, expect, it } from 'vitest';
import { appendTrustRecord } from '../../../src/modules/verify/trust.js';
import { TRUST_STREAM } from '../../../src/store/log.js';
import { decideTrustSubject, readGuardTrustEntries, type GuardTrustEntry } from '../../../src/modules/guard/trust.js';
import { makeCliFixture, makeCtx } from '../../helpers/cli-helpers.js';

/**
 * M4-TG-1/2, M4-TG-9: guard trust decisions for agent-config subjects,
 * digest change -> untrusted: changed, revoked, tampered trust stream, and
 * pure non-prompting decisions used by hooks.
 */

const OLD_DIGEST = `sha256:${'a'.repeat(64)}` as const;
const NEW_DIGEST = `sha256:${'b'.repeat(64)}` as const;

function subject(digest: `sha256:${string}`) {
  return {
    kind: 'agent-config' as const,
    agent: 'opencode',
    path: 'plugin:project',
    digest,
  };
}

async function append(
  fx: ReturnType<typeof makeCliFixture>,
  digest: `sha256:${string}`,
  decision: 'approved' | 'revoked',
): Promise<void> {
  await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
    v: 1,
    subject: subject(digest),
    decision,
    at: '2026-12-29T12:00:00.000Z',
    via: decision === 'approved' ? 'tty-prompt' : 'cli-flag',
  });
}

describe('agent-config trust decisions (M4-TG-1/2/9)', () => {
  it('first-seen is untrusted; unchanged approval is trusted; changed digest is untrusted: changed; old approval never covers new digest', async () => {
    const fx = makeCliFixture('guard-trust-agent-');
    expect(decideTrustSubject(readGuardTrustEntries(fx.layout, fx.repoId), subject(OLD_DIGEST))).toEqual({
      state: 'untrusted',
      reason: 'first-seen',
    });
    await append(fx, OLD_DIGEST, 'approved');
    const entries = readGuardTrustEntries(fx.layout, fx.repoId);
    expect(decideTrustSubject(entries, subject(OLD_DIGEST))).toMatchObject({
      state: 'trusted',
    });
    expect(decideTrustSubject(entries, subject(NEW_DIGEST))).toEqual({
      state: 'untrusted',
      reason: 'changed',
      previous: OLD_DIGEST,
    });

    // Revoking makes even the previously approved digest untrusted.
    await append(fx, OLD_DIGEST, 'revoked');
    const afterRevoke = readGuardTrustEntries(fx.layout, fx.repoId);
    expect(decideTrustSubject(afterRevoke, subject(OLD_DIGEST))).toEqual({
      state: 'untrusted',
      reason: 'revoked',
    });
  });

  it('detects a tampered trust stream instead of trusting forged records', async () => {
    const fx = makeCliFixture('guard-trust-tamper-');
    await append(fx, OLD_DIGEST, 'approved');
    const file = fx.layout.streamPath(fx.repoId, TRUST_STREAM);
    const original = await import('node:fs').then((fs) => fs.readFileSync(file, 'utf8'));
    const lines = original.split('\n').filter((line) => line.length > 0);
    const forged = lines.map((line) => {
      const record = JSON.parse(line) as {
        data?: { subject?: { digest?: string } };
      };
      if (record.data?.subject?.digest !== undefined) {
        record.data.subject.digest = NEW_DIGEST;
      }
      return JSON.stringify(record);
    });
    await import('node:fs').then((fs) => fs.writeFileSync(file, `${forged.join('\n')}\n`));
    expect(() => readGuardTrustEntries(fx.layout, fx.repoId)).toThrow(/trust stream verification failed/);
  });

  it('hooks only read decisions and never prompt or invoke a terminal', () => {
    const entries: GuardTrustEntry[] = [];
    const decision = decideTrustSubject(entries, subject(OLD_DIGEST));
    expect(decision).toEqual({ state: 'untrusted', reason: 'first-seen' });
    expect(process.stdin.isTTY === true && process.stdout.isTTY === true).toBe(false);
  });
});

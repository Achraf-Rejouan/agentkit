import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeLogFixture, type LogFixture } from '../helpers/log-helpers.js';
import { makeTempDir } from '../helpers/harness.js';
import { resolveConfig, type ResolvedCheck } from '../../src/modules/verify/config.js';
import {
  appendTrustRecord,
  checkSetDigest,
  decideTrust,
  readTrustRecords,
  TrustError,
} from '../../src/modules/verify/trust.js';
import { hash, type Hash } from '../../src/schema/hash.js';
import { appendRecord, TRUST_STREAM } from '../../src/store/log.js';
import { verifyTrustStream } from '../../src/store/verify.js';

function checksFor(config: Record<string, unknown>): ResolvedCheck[] {
  return resolveConfig({ version: 1, ...config }, { repoDir: '/tmp/unused' }).checks;
}

function baseChecks(): ResolvedCheck[] {
  return checksFor({ checks: { t: { run: ['node', '-e', 'process.exit(0)'] } } });
}

async function approve(
  fx: LogFixture,
  digest: Hash,
  at = '2026-12-24T10:00:00.000Z',
): Promise<void> {
  await appendTrustRecord(fx.layout, fx.repoId, fx.ctx, {
    v: 1,
    subject: { kind: 'check-set', repoId: fx.repoId, digest },
    decision: 'approved',
    at,
    via: 'tty-prompt',
  });
}

describe('check-set digest (spec §9.1, §10.2; ADR-0004 D7)', () => {
  it('M2-T-1a: any definition change flips the check-set digest', () => {
    const a = checkSetDigest(baseChecks());
    const changedRun = checkSetDigest(
      checksFor({ checks: { t: { run: ['node', '-e', 'process.exit(1)'] } } }),
    );
    const added = checkSetDigest(
      checksFor({
        checks: {
          t: { run: ['node', '-e', 'process.exit(0)'] },
          u: { run: ['node', '-e', 'process.exit(0)'] },
        },
      }),
    );
    expect(changedRun).not.toBe(a);
    expect(added).not.toBe(a);
    expect(checkSetDigest(baseChecks())).toBe(a); // deterministic
  });

  it('digest is order-independent over the check set', () => {
    const one = checksFor({
      checks: {
        a: { run: ['node', '-e', 'process.exit(0)'] },
        b: { run: ['node', '-e', 'process.exit(0)'] },
      },
    });
    const two = [...one].reverse();
    expect(checkSetDigest(two)).toBe(checkSetDigest(one));
  });

  it('M2-T-1e: a resolved script-body change re-triggers approval (check-set digest flips)', () => {
    // `pnpm run test` resolves to the manifest's script body, so editing the
    // body changes the definition digests even though `run` is untouched.
    const resolveWith = (body: string): ReturnType<typeof checkSetDigest> => {
      const repoDir = path.join(makeTempDir('trust-script-'), 'repo');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'fixture', scripts: { test: body } }, null, 2),
      );
      const resolved = resolveConfig(
        { version: 1, checks: { t: { run: ['pnpm', 'run', 'test'], tools: ['node', 'pnpm'] } } },
        { repoDir },
      );
      return checkSetDigest(resolved.checks);
    };

    const before = resolveWith('node old-test.js');
    const after = resolveWith('node new-test.js');
    expect(after).not.toBe(before);
    expect(resolveWith('node old-test.js')).toBe(before);
  });
});

describe('decideTrust (spec §10.2, §15.2 trust rows)', () => {
  it('M2-T-1a: TOFU — first-seen, then trusted after approval', async () => {
    const fx = makeLogFixture('trust-tofu-');
    const digest = checkSetDigest(baseChecks());

    const first = decideTrust(fx.layout, fx.repoId, digest);
    expect(first).toEqual({ state: 'untrusted', reason: 'first-seen' });

    await approve(fx, digest);
    const trusted = decideTrust(fx.layout, fx.repoId, digest);
    expect(trusted.state).toBe('trusted');
    if (trusted.state === 'trusted') {
      expect(trusted.recordSeq).toBeGreaterThanOrEqual(0);
    }
  });

  it('M2-T-1a/1b: a digest change yields untrusted: changed; old approvals never apply', async () => {
    const fx = makeLogFixture('trust-changed-');
    const oldDigest = checkSetDigest(baseChecks());
    const newDigest = hash('a-different-check-set');

    await approve(fx, oldDigest);

    // Approval of the old digest covers the old digest only.
    expect(decideTrust(fx.layout, fx.repoId, oldDigest).state).toBe('trusted');

    const changed = decideTrust(fx.layout, fx.repoId, newDigest);
    expect(changed).toEqual({
      state: 'untrusted',
      reason: 'changed',
      previous: oldDigest,
    });

    // Approving the new digest restores trust for the new digest only.
    await approve(fx, newDigest, '2026-12-24T11:00:00.000Z');
    expect(decideTrust(fx.layout, fx.repoId, newDigest).state).toBe('trusted');
    const backToOld = decideTrust(fx.layout, fx.repoId, oldDigest);
    expect(backToOld.state).toBe('untrusted');
    if (backToOld.state === 'untrusted') {
      expect(backToOld.reason).toBe('changed');
    }
  });

  it('revoke flips a trusted digest back to untrusted: revoked', async () => {
    const fx = makeLogFixture('trust-revoke-');
    const digest = checkSetDigest(baseChecks());
    await approve(fx, digest);
    expect(decideTrust(fx.layout, fx.repoId, digest).state).toBe('trusted');

    await appendTrustRecord(fx.layout, fx.repoId, fx.ctx, {
      v: 1,
      subject: { kind: 'check-set', repoId: fx.repoId, digest },
      decision: 'revoked',
      at: '2026-12-24T12:00:00.000Z',
      via: 'cli-flag',
    });
    expect(decideTrust(fx.layout, fx.repoId, digest)).toEqual({
      state: 'untrusted',
      reason: 'revoked',
    });
  });

  it('M2-T-1c: a tampered trust stream is detected and decideTrust refuses', async () => {
    const fx = makeLogFixture('trust-tamper-');
    const digest = checkSetDigest(baseChecks());
    await approve(fx, digest);
    expect(decideTrust(fx.layout, fx.repoId, digest).state).toBe('trusted');

    // Flip a byte inside the approved record's payload.
    const file = fx.layout.trustStreamPath;
    const text = readFileSync(file, 'utf8');
    const tampered = text.replace('"approved"', '"revoked"');
    expect(tampered).not.toBe(text);
    writeFileSync(file, tampered);

    const verification = verifyTrustStream(fx.layout).verification;
    expect(verification.anomaly).toBeDefined();

    expect(() => decideTrust(fx.layout, fx.repoId, digest)).toThrow(TrustError);
    // A missing trust stream is simply first-seen, not an error.
    const other = makeLogFixture('trust-missing-');
    expect(decideTrust(other.layout, other.repoId, digest)).toEqual({
      state: 'untrusted',
      reason: 'first-seen',
    });
  });

  it('records only apply to their own repoId subject', async () => {
    const fx = makeLogFixture('trust-repo-');
    const digest = checkSetDigest(baseChecks());
    await approve(fx, digest);
    // A different repoId with the same digest has never been approved.
    const decision = decideTrust(fx.layout, 'ffffffffffffffff', digest);
    expect(decision).toEqual({ state: 'untrusted', reason: 'first-seen' });
    const records = readTrustRecords(fx.layout, fx.repoId);
    expect(records).toHaveLength(1);
    expect(records[0]!.record.subject.kind).toBe('check-set');
    expect(existsSync(fx.layout.trustStreamPath)).toBe(true);
    expect(existsSync(fx.layout.streamPath(fx.repoId, TRUST_STREAM))).toBe(false);
  });
});

describe('user-level trust stream location (audit T2, spec §6.1/§10.2)', () => {
  it('repo A approval does not trust repo B sharing the same user store', async () => {
    const fx = makeLogFixture('trust-isolation-');
    const digest = checkSetDigest(baseChecks());
    await approve(fx, digest);
    expect(decideTrust(fx.layout, fx.repoId, digest).state).toBe('trusted');
    // Same user-level store, different repoId subject.
    expect(decideTrust(fx.layout, 'fedcba9876543210', digest)).toEqual({
      state: 'untrusted',
      reason: 'first-seen',
    });
    // Approval is in the user-level file, never a per-repo stream.
    expect(existsSync(fx.layout.trustStreamPath)).toBe(true);
    expect(existsSync(fx.layout.streamPath(fx.repoId, TRUST_STREAM))).toBe(false);
  });

  it('ignores a valid legacy per-repo trust stream (no migration; re-approval required)', async () => {
    const fx = makeLogFixture('trust-legacy-');
    const digest = checkSetDigest(baseChecks());
    const record = {
      v: 1,
      subject: { kind: 'check-set', repoId: fx.repoId, digest },
      decision: 'approved',
      at: '2026-12-24T10:00:00.000Z',
      via: 'tty-prompt',
    } as const;
    await appendRecord(fx.layout, fx.repoId, TRUST_STREAM, fx.ctx, {
      type: 'trust.record',
      data: JSON.parse(JSON.stringify(record)),
    });
    expect(existsSync(fx.layout.streamPath(fx.repoId, TRUST_STREAM))).toBe(true);
    expect(existsSync(fx.layout.trustStreamPath)).toBe(false);
    expect(readTrustRecords(fx.layout, fx.repoId)).toEqual([]);
    expect(decideTrust(fx.layout, fx.repoId, digest)).toEqual({
      state: 'untrusted',
      reason: 'first-seen',
    });
  });
});

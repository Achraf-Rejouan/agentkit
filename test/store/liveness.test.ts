import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createRealReaders,
  ownerLiveness,
  parseLinuxProcStat,
  parseLockOwner,
  parsePsLstart,
  readLinuxIdentity,
  serializeLockOwner,
  type LivenessReaders,
  type LockOwner,
  type ProcIdentity,
} from '../../src/store/process.js';

function owner(overrides: Partial<LockOwner> = {}): LockOwner {
  return {
    pid: 12345,
    host: 'host-a',
    pidNs: 'pid:[1]',
    identity: { kind: 'linux', bootId: 'boot-a', startTicks: '100' },
    createdAt: '2026-01-01T00:00:00.000Z',
    nonce: 'nonce-a',
    ...overrides,
  };
}

function readers(overrides: Partial<LivenessReaders> = {}): LivenessReaders {
  const base: LivenessReaders = {
    self: () => ({ pid: 1, host: 'host-a', pidNs: 'pid:[1]', platform: 'linux' }),
    platform: () => 'linux',
    kill0: () => 'exists',
    readIdentity: () => ({ kind: 'linux', bootId: 'boot-a', startTicks: '100' }),
  };
  return { ...base, ...overrides };
}

describe('lock owner schema', () => {
  it('round-trips a valid owner', () => {
    const bytes = serializeLockOwner({
      pid: 42,
      host: 'h',
      pidNs: 'pid:[1]',
      identity: { kind: 'linux', bootId: 'b', startTicks: '1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      nonce: 'n',
    });
    expect(parseLockOwner(bytes)).toEqual({
      pid: 42,
      host: 'h',
      pidNs: 'pid:[1]',
      identity: { kind: 'linux', bootId: 'b', startTicks: '1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      nonce: 'n',
    });
    expect(parseLockOwner(Buffer.from('{bad json'))).toBeNull();
    expect(parseLockOwner('[]')).toBeNull();
  });

  it.each([
    ['missing pid', { host: 'h', identity: null, createdAt: '2026-01-01T00:00:00Z', nonce: 'n' }],
    ['unknown key', { pid: 1, host: 'h', identity: null, createdAt: '2026-01-01T00:00:00Z', nonce: 'n', extra: true }],
    ['bad pid', { pid: 0, host: 'h', identity: null, createdAt: '2026-01-01T00:00:00Z', nonce: 'n' }],
    ['bad identity kind', { pid: 1, host: 'h', identity: { kind: 'win' }, createdAt: '2026-01-01T00:00:00Z', nonce: 'n' }],
    ['bad startTicks', { pid: 1, host: 'h', identity: { kind: 'linux', bootId: 'b', startTicks: 'x' }, createdAt: '2026-01-01T00:00:00Z', nonce: 'n' }],
    ['bad createdAt', { pid: 1, host: 'h', identity: null, createdAt: 'not-a-date', nonce: 'n' }],
    ['empty nonce', { pid: 1, host: 'h', identity: null, createdAt: '2026-01-01T00:00:00Z', nonce: '' }],
  ])('rejects schema-invalid owner: %s', (_name, value) => {
    expect(parseLockOwner(JSON.stringify(value))).toBeNull();
  });
});

describe('process identity readers', () => {
  it('parses /proc stat field 22 as the starttime field after the last ")"', () => {
    const prefix = '123 (proc) with (parens)) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 424242 20 21';
    expect(parseLinuxProcStat(prefix)).toBe('424242');
    expect(parseLinuxProcStat('no parens')).toBeNull();
    expect(parseLinuxProcStat('1 (x) S 1 2')).toBeNull();
    expect(parseLinuxProcStat('1 (x) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 nope')).toBeNull();
  });

  it.skipIf(process.platform !== 'linux')(
    'reads the current process identity from /proc matching field 22 of /proc/<pid>/stat',
    () => {
      const own = createRealReaders().ownIdentity();
      expect(own).not.toBeNull();
      expect(own?.kind).toBe('linux');
      expect(own).toEqual(readLinuxIdentity(process.pid));
      const raw = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
      const fields = raw.slice(raw.lastIndexOf(')') + 1).trim().split(/\s+/);
      expect(own).toEqual({
        kind: 'linux',
        bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
        startTicks: fields[19],
      });
    },
  );

  it('parses ps lstart strings and rejects unreadable output', () => {
    expect(parsePsLstart('Tue Dec 22 10:00:00 2026\n')).toBe(
      Date.parse('Tue Dec 22 10:00:00 2026'),
    );
    expect(parsePsLstart('')).toBeNull();
    expect(parsePsLstart('garbage')).toBeNull();
  });
});

describe('ownerLiveness classification table (spec §6.4.2)', () => {
  it('returns foreign for a different host or differing pidNs when either is present', () => {
    expect(ownerLiveness(owner({ host: 'other' }), readers())).toBe('foreign');
    expect(ownerLiveness(owner({ pidNs: 'pid:[2]' }), readers())).toBe('foreign');
    expect(ownerLiveness(owner({ pidNs: undefined }), readers())).toBe('foreign');
    expect(
      ownerLiveness(
        owner({ pidNs: undefined }),
        readers({ self: () => ({ pid: 1, host: 'host-a', platform: 'linux' }) }),
      ),
    ).toBe('live');
    expect(
      ownerLiveness(
        owner({ pidNs: 'pid:[2]' }),
        readers({ self: () => ({ pid: 1, host: 'host-a', platform: 'linux' }) }),
      ),
    ).toBe('foreign');
  });

  it('classifies own pid as live (re-entrancy checked by caller)', () => {
    expect(ownerLiveness(owner({ pid: 1 }), readers())).toBe('live');
  });

  it('classifies ESRCH as dead before reading identity', () => {
    let read = false;
    const result = ownerLiveness(
      owner({ identity: null }),
      readers({
        kill0: () => 'esrch',
        readIdentity: () => {
          read = true;
          return null;
        },
      }),
    );
    expect(result).toBe('dead');
    expect(read).toBe(false);
  });

  it('treats kill errors as ambiguous', () => {
    expect(ownerLiveness(owner(), readers({ kill0: () => 'error' }))).toBe('ambiguous');
  });

  it('treats EPERM/existing pid as existing and then uses identity', () => {
    // EPERM is normalized to "exists" by the real reader.
    let seen: string | null = null;
    const real = createRealReaders();
    const baseSelf = real.self();
    real.self = () => ({ pid: -1, host: baseSelf.host, pidNs: baseSelf.pidNs, platform: real.platform() });
    const result = ownerLiveness(
      owner({ pid: process.pid, host: baseSelf.host, pidNs: baseSelf.pidNs, identity: real.ownIdentity() }),
      {
        ...real,
        kill0: () => 'exists',
        readIdentity: (pid) => {
          seen = String(pid);
          return real.ownIdentity();
        },
      },
    );
    expect(result).toBe('live');
    expect(seen).toBe(String(process.pid));
  });

  it('returns ambiguous when identity cannot be read or owner identity is null/mismatched kind', () => {
    expect(ownerLiveness(owner({ identity: null }), readers())).toBe('ambiguous');
    expect(
      ownerLiveness(
        owner({ identity: { kind: 'darwin', startMs: 1 } }),
        readers(),
      ),
    ).toBe('ambiguous');
    expect(ownerLiveness(owner(), readers({ readIdentity: () => null }))).toBe('ambiguous');
    expect(
      ownerLiveness(
        owner(),
        readers({ readIdentity: () => ({ kind: 'darwin', startMs: 1 }) }),
      ),
    ).toBe('ambiguous');
  });

  it('Linux: equal (bootId, startTicks) is live; differing is pid-reused', () => {
    expect(ownerLiveness(owner(), readers())).toBe('live');
    expect(
      ownerLiveness(
        owner(),
        readers({ readIdentity: () => ({ kind: 'linux', bootId: 'boot-b', startTicks: '100' }) }),
      ),
    ).toBe('pid-reused');
    expect(
      ownerLiveness(
        owner(),
        readers({ readIdentity: () => ({ kind: 'linux', bootId: 'boot-a', startTicks: '101' }) }),
      ),
    ).toBe('pid-reused');
  });

  it('macOS never yields pid-reused: matching within 5s is live, differing or unreadable is ambiguous', () => {
    const macOwner = owner({ pidNs: undefined, identity: { kind: 'darwin', startMs: 1_000_000 } });
    const macReaders = (identity: ProcIdentity | null): LivenessReaders =>
      readers({
        platform: () => 'darwin',
        self: () => ({ pid: 1, host: 'host-a', platform: 'darwin' }),
        readIdentity: () => identity,
      });
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'darwin', startMs: 1_000_000 })),
    ).toBe('live');
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'darwin', startMs: 1_004_999 })),
    ).toBe('live');
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'darwin', startMs: 1_005_001 })),
    ).toBe('ambiguous');
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'darwin', startMs: 1_000_001 })),
    ).toBe('live');
    expect(ownerLiveness(macOwner, macReaders(null))).toBe('ambiguous');
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'linux', bootId: 'b', startTicks: '1' })),
    ).toBe('ambiguous');
    expect(
      ownerLiveness(macOwner, macReaders({ kind: 'darwin', startMs: 9_999_999 })),
    ).toBe('ambiguous');
    // Exhaustive check over a grid: never pid-reused on darwin.
    for (const startMs of [0, 500, 999_999, 1_000_000, 1_000_001, 2_000_000]) {
      for (const read of [null, { kind: 'darwin' as const, startMs }, { kind: 'linux' as const, bootId: 'b', startTicks: '1' }]) {
        expect(ownerLiveness(macOwner, macReaders(read))).not.toBe('pid-reused');
      }
    }
  });

  it('unsupported platforms yield ambiguous', () => {
    expect(
      ownerLiveness(
        owner(),
        readers({
          platform: () => 'freebsd',
          self: () => ({ pid: 1, host: 'host-a', pidNs: 'pid:[1]', platform: 'freebsd' }),
          readIdentity: () => ({ kind: 'linux', bootId: 'boot-a', startTicks: '100' }),
        }),
      ),
    ).toBe('ambiguous');
  });

  it('real readers: live child is live, exited child is dead, mismatched identity is pid-reused on Linux', async () => {
    const real = createRealReaders();
    // Use a real live child process we keep alive and kill explicitly.
    const { spawn } = await import('node:child_process');
    const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    try {
      const liveOwner = owner({
        pid: live.pid!,
        host: real.self().host,
        pidNs: real.self().pidNs,
        identity: real.readIdentity(live.pid!),
        createdAt: new Date().toISOString(),
        nonce: 'live',
      });
      expect(ownerLiveness(liveOwner, real)).toBe('live');
      if (process.platform === 'linux') {
        const mismatched = owner({
          ...liveOwner,
          identity: { kind: 'linux', bootId: 'other-boot', startTicks: '1' },
        });
        expect(ownerLiveness(mismatched, real)).toBe('pid-reused');
      }
    } finally {
      live.kill('SIGKILL');
      await new Promise((resolve) => live.on('exit', resolve));
    }

    const deadOwner = owner({
      pid: live.pid!,
      host: real.self().host,
      pidNs: real.self().pidNs,
      identity: { kind: 'linux', bootId: 'b', startTicks: '1' },
      createdAt: new Date().toISOString(),
      nonce: 'dead',
    });
    // Wait briefly for the OS to reap; kill0 should report ESRCH.
    let liveness = ownerLiveness(deadOwner, real);
    for (let i = 0; i < 50 && liveness !== 'dead'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      liveness = ownerLiveness(deadOwner, real);
    }
    expect(liveness).toBe('dead');
  });
  it('a real zombie process counts as live (spec §15.2)', async () => {
    const { spawnSync, spawn } = await import('node:child_process');
    const probe = spawnSync('python3', ['--version'], { stdio: 'ignore' });
    if (probe.error !== undefined || probe.status !== 0) {
      return; // python3 unavailable; the injected-reader EPERM/existing test covers the path
    }
    // A Python parent that forks a child which exits immediately and then
    // sleeps without waiting leaves a real zombie (unreaped) process.
    const parent = spawn(
      'python3',
      [
        '-c',
        'import subprocess,time,sys\np=subprocess.Popen([sys.executable,"-c","pass"])\nprint(p.pid, flush=True)\ntime.sleep(120)',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const zombiePid = await new Promise<number>((resolve, reject) => {
      let buf = '';
      parent.stdout!.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const pid = Number.parseInt(buf.split('\n')[0] ?? '', 10);
        if (Number.isInteger(pid) && pid > 0) {
          resolve(pid);
        }
      });
      parent.on('error', reject);
      parent.on('exit', () => reject(new Error('zombie factory exited early')));
    });
    try {
      // Wait until the grandchild has exited but has not been reaped.
      const real = createRealReaders();
      let zombieConfirmed = false;
      for (let i = 0; i < 100; i += 1) {
        const stat = (() => {
          try {
            return readFileSync(`/proc/${zombiePid}/stat`, 'utf8');
          } catch {
            return '';
          }
        })();
        if (stat.includes(') Z ')) {
          zombieConfirmed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (process.platform === 'linux') {
        expect(zombieConfirmed).toBe(true);
      }
      const zombieOwner = owner({
        pid: zombiePid,
        host: real.self().host,
        pidNs: real.self().pidNs,
        identity: real.readIdentity(zombiePid),
        createdAt: new Date().toISOString(),
        nonce: 'zombie',
      });
      expect(ownerLiveness(zombieOwner, real)).toBe('live');
    } finally {
      parent.kill('SIGKILL');
      await new Promise((resolve) => parent.on('exit', resolve));
    }
  }, 15_000);
});

describe('darwin liveness safety — never pid-reused (spec §6.4.2; injected readers)', () => {
  it('E7/T6: darwin ESRCH is dead via injected readers (runs on Linux)', () => {
    let identityReads = 0;
    const macOwner = owner({
      pidNs: undefined,
      identity: { kind: 'darwin', startMs: 1_000_000 },
    });
    const result = ownerLiveness(
      macOwner,
      readers({
        platform: () => 'darwin',
        self: () => ({ pid: 1, host: 'host-a', platform: 'darwin' }),
        kill0: () => 'esrch',
        readIdentity: () => {
          identityReads += 1;
          return null;
        },
      }),
    );
    expect(result).toBe('dead');
    expect(result).not.toBe('pid-reused');
    expect(result).not.toBe('ambiguous');
    expect(identityReads).toBe(0);
  });

  it('mismatched identity, unreadable ps output and exit between checks are ambiguous, never pid-reused', () => {
    const self = { pid: 1, host: 'host-a', platform: 'darwin' as const };
    const macOwner = owner({
      pidNs: undefined,
      identity: { kind: 'darwin', startMs: 1_000_000 },
    });
    const mac = (overrides: Partial<LivenessReaders> = {}): LivenessReaders =>
      readers({
        platform: () => 'darwin',
        self: () => self,
        kill0: () => 'exists',
        readIdentity: () => ({ kind: 'darwin', startMs: 1_000_000 }),
        ...overrides,
      });

    const cases: Array<{
      name: string;
      owner: LockOwner;
      readers: LivenessReaders;
      expected: string;
    }> = [
      {
        // Owner identity recorded on another platform kind observed on darwin.
        name: 'owner identity kind linux on darwin (kind mismatch)',
        owner: owner({
          pidNs: undefined,
          identity: { kind: 'linux', bootId: 'boot-a', startTicks: '100' },
        }),
        readers: mac(),
        expected: 'ambiguous',
      },
      {
        name: 'owner darwin, current identity kind linux',
        owner: macOwner,
        readers: mac({
          readIdentity: () => ({ kind: 'linux', bootId: 'boot-a', startTicks: '100' }),
        }),
        expected: 'ambiguous',
      },
      {
        name: 'darwin start time differs beyond 5 s',
        owner: macOwner,
        readers: mac({ readIdentity: () => ({ kind: 'darwin', startMs: 9_000_000 }) }),
        expected: 'ambiguous',
      },
      {
        name: 'unreadable ps output / no identity read',
        owner: macOwner,
        readers: mac({ readIdentity: () => null }),
        expected: 'ambiguous',
      },
      {
        name: 'process exited between kill(0) and identity read',
        owner: macOwner,
        readers: mac({ kill0: () => 'exists', readIdentity: () => null }),
        expected: 'ambiguous',
      },
      {
        name: 'owner identity null on darwin',
        owner: owner({ pidNs: undefined, identity: null }),
        readers: mac(),
        expected: 'ambiguous',
      },
      {
        name: 'kill(0) error on darwin',
        owner: macOwner,
        readers: mac({ kill0: () => 'error' }),
        expected: 'ambiguous',
      },
      {
        name: 'ESRCH on darwin is dead',
        owner: macOwner,
        readers: mac({ kill0: () => 'esrch' }),
        expected: 'dead',
      },
      {
        name: 'matching identity within 5 s on darwin is live',
        owner: macOwner,
        readers: mac(),
        expected: 'live',
      },
    ];

    for (const c of cases) {
      const result = ownerLiveness(c.owner, c.readers);
      expect(result, c.name).toBe(c.expected);
      expect(result, c.name).not.toBe('pid-reused');
    }

    // Exhaustive grid on darwin: the only possible classifications are
    // live, dead or ambiguous — never pid-reused (and no foreign here).
    const ownerIdentities: Array<LockOwner['identity']> = [
      null,
      { kind: 'darwin', startMs: 1_000_000 },
      { kind: 'linux', bootId: 'boot-a', startTicks: '100' },
    ];
    const reads: Array<ProcIdentity | null> = [
      null,
      { kind: 'darwin', startMs: 1_000_000 },
      { kind: 'darwin', startMs: 1_000_001 },
      { kind: 'darwin', startMs: 1_005_001 },
      { kind: 'darwin', startMs: 5_000_000 },
      { kind: 'linux', bootId: 'boot-a', startTicks: '100' },
      { kind: 'linux', bootId: 'boot-b', startTicks: '100' },
    ];
    const killResults: Array<'exists' | 'esrch' | 'error'> = ['exists', 'esrch', 'error'];
    for (const identity of ownerIdentities) {
      for (const read of reads) {
        for (const kill0 of killResults) {
          const result = ownerLiveness(owner({ pidNs: undefined, identity }), mac({
            kill0: () => kill0,
            readIdentity: () => read,
          }));
          expect(['live', 'dead', 'ambiguous']).toContain(result);
        }
      }
    }
  });
});

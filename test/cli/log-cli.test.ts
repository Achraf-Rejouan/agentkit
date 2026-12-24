import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LogRecord } from '../../src/schema/records.js';
import {
  LEDGER_STREAM,
  appendRecord,
} from '../../src/store/log.js';
import {
  computeRepoId,
  createLayout,
  ensureRepoDirs,
  type StoreLayout,
} from '../../src/store/paths.js';
import { serializeLockOwner } from '../../src/store/process.js';
import { buildChain, buildLedgerChain, serializeRecords } from '../helpers/log-helpers.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cliPath = path.join(repoRoot, 'dist', 'cli.js');

beforeAll(() => {
  // The integration tests exercise the built artifact (§14 bin entry).
  execFileSync(
    process.execPath,
    [path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'],
    { cwd: repoRoot, stdio: 'pipe' },
  );
}, 120_000);

interface CliFixture {
  root: string;
  home: string;
  repoDir: string;
  xdgState: string;
  stateRoot: string;
  layout: StoreLayout;
  repoId: string;
  env: NodeJS.ProcessEnv;
}

function makeFixture(prefix: string, options: { ensureDirs?: boolean } = {}): CliFixture {
  const base = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';
  const root = mkdtempSync(path.join(base, prefix));
  const home = path.join(root, 'home');
  const xdgState = path.join(root, 'xdg-state');
  const repoDir = path.join(root, 'repo');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(xdgState, { recursive: true, mode: 0o700 });
  mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
  writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
  execFileSync('git', ['add', 'a.txt'], { cwd: repoDir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_STATE_HOME: xdgState };
  const stateRoot = path.join(xdgState, 'agentkit');
  const layout = createLayout(stateRoot);
  const repoId = computeRepoId(path.join(repoDir, '.git'));
  if (options.ensureDirs !== false) {
    ensureRepoDirs(layout, repoId);
  }
  return { root, home, repoDir, xdgState, stateRoot, layout, repoId, env };
}

function runCli(
  fx: CliFixture,
  args: string[],
  options: { input?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: fx.repoDir,
    env: fx.env,
    encoding: 'utf8',
    input: options.input ?? '',
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Run the CLI under a pseudo-terminal (util-linux `script`). */
function runCliTty(
  fx: CliFixture,
  args: string[],
  input: string,
): { status: number | null; stdout: string; stderr: string } {
  const cmd = [process.execPath, cliPath, ...args].map((s) => JSON.stringify(s)).join(' ');
  const result = spawnSync('script', ['-qec', cmd, '/dev/null'], {
    cwd: fx.repoDir,
    env: fx.env,
    encoding: 'utf8',
    input,
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function writeStream(fx: CliFixture, stream: string, records: LogRecord[]): string {
  const file = fx.layout.streamPath(fx.repoId, stream);
  writeFileSync(file, serializeRecords(records));
  return file;
}

function writeRawLedger(fx: CliFixture, records: LogRecord[]): string {
  const file = fx.layout.ledgerPath(fx.repoId);
  writeFileSync(file, serializeRecords(records));
  return file;
}

function readRecords(file: string): Array<{ type: string; data?: Record<string, unknown> }> {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; data?: Record<string, unknown> });
}

function writeOwnerDir(dir: string, ownerOverrides: { pid?: number; nonce: string }): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dir, 'owner.json'),
    serializeLockOwner({
      pid: ownerOverrides.pid ?? 999_999,
      host: hostname(),
      identity: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      nonce: ownerOverrides.nonce,
    }),
    { mode: 0o600 },
  );
}

function forcedEntries(dir: string, prefix: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith(`${prefix}.forced-`));
}

describe('agentkit log verify (spec §14, §6.8)', () => {
  it('verifies the ledger and streams and exits 0 when healthy', () => {
    const fx = makeFixture('cli-verify-ok-');
    writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]));

    const result = runCli(fx, ['log', 'verify']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ledger: state=verified');
    expect(result.stdout).toContain('stream session: state=verified');
    expect(result.stdout).toContain('recordCount=2');
  });

  it('exits 10 on a corrupt stream and reports the anomaly', () => {
    const fx = makeFixture('cli-verify-corrupt-');
    const file = writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('{"v":1,"broken":\n')]));

    const result = runCli(fx, ['log', 'verify']);
    expect(result.status).toBe(10);
    expect(result.stdout).toContain('stream session: state=corrupt');
    expect(result.stdout).toContain('bad-schema');
  });

  it('exits 20 when a stream has a pending tail (prefix-only, unverified)', () => {
    const fx = makeFixture('cli-verify-prefix-');
    const file = writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('{"partial":')]));

    const result = runCli(fx, ['log', 'verify']);
    expect(result.status).toBe(20);
    expect(result.stdout).toContain('stream session: state=prefix-only');
  });

  it('reports stream-missing informationally without failing (§6.10)', () => {
    const fx = makeFixture('cli-verify-missing-');
    writeRawLedger(
      fx,
      buildLedgerChain([
        {
          stream: 'ghost',
          seq: 0,
          head: `sha256:${'ab'.repeat(32)}` as `sha256:${string}`,
        },
      ]),
    );
    const result = runCli(fx, ['log', 'verify']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ghost: stream-missing');
  });

  it('verifies only named streams when given', () => {
    const fx = makeFixture('cli-verify-named-');
    writeStream(fx, 'good', buildChain('good', [{ data: { n: 0 } }]));
    const bad = writeStream(fx, 'bad', buildChain('bad', [{ data: { n: 0 } }]));
    writeFileSync(bad, Buffer.concat([readFileSync(bad), Buffer.from('{oops\n')]));

    const result = runCli(fx, ['log', 'verify', 'good']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('stream good: state=verified');
    expect(result.stdout).not.toContain('stream bad');
  });
});

describe('agentkit log repair (spec §6.9)', () => {
  it('quarantines a corrupt stream, preserves its bytes, and is idempotent', () => {
    const fx = makeFixture('cli-repair-');
    const seed = buildChain('session', [{ data: { n: 0 } }, { data: { n: 1 } }]);
    const file = writeStream(fx, 'session', seed);
    const corruptBytes = Buffer.concat([serializeRecords(seed), Buffer.from('{"v":1,"broken":\n')]);
    writeFileSync(file, corruptBytes);

    const first = runCli(fx, ['log', 'repair', 'session']);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('repair session: repaired=true');
    expect(first.stdout).toContain('replacement=session~1.jsonl');
    expect(existsSync(file)).toBe(false);
    const corrupts = readdirSync(fx.layout.streamsDir(fx.repoId)).filter((name) =>
      name.startsWith('session.corrupt-'),
    );
    expect(corrupts).toHaveLength(1);
    expect(
      readFileSync(path.join(fx.layout.streamsDir(fx.repoId), corrupts[0]!)).equals(corruptBytes),
    ).toBe(true);
    expect(existsSync(fx.layout.streamSegmentPath(fx.repoId, 'session', 1))).toBe(true);
    const ledger = readRecords(fx.layout.ledgerPath(fx.repoId));
    expect(ledger.filter((r) => r.type === 'stream.quarantined')).toHaveLength(1);

    const second = runCli(fx, ['log', 'repair', 'session']);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('repair session: repaired=false');
    expect(second.stdout).toContain('idempotent=true');
    expect(readRecords(fx.layout.ledgerPath(fx.repoId)).filter((r) => r.type === 'stream.quarantined')).toHaveLength(1);
  });

  it('reports a healthy stream without repairing or failing', () => {
    const fx = makeFixture('cli-repair-healthy-');
    writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    const result = runCli(fx, ['log', 'repair', 'session']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('repair session: repaired=false');
    expect(result.stdout).toContain('reason=healthy');
  });
});

describe('agentkit log prune (spec §6.10)', () => {
  it('removes expired streams after appending stream.pruned and keeps fresh ones', () => {
    const fx = makeFixture('cli-prune-');
    const oldFile = writeStream(fx, 'old', buildChain('old', [{ data: { n: 0 } }]));
    writeStream(fx, 'recent', buildChain('recent', [{ data: { n: 0 } }]));
    const past = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(oldFile, past, past);

    const result = runCli(fx, ['log', 'prune']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('pruned=1');
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(fx.layout.streamPath(fx.repoId, 'recent'))).toBe(true);
    const ledger = readRecords(fx.layout.ledgerPath(fx.repoId));
    expect(ledger.some((r) => r.type === 'stream.pruned' && r.data?.stream === 'old')).toBe(true);
  });
});

describe('agentkit log unlock (spec §6.4.2, §14)', () => {
  it('refuses without a TTY and leaves the lock, mutex and stream untouched', () => {
    const fx = makeFixture('cli-unlock-notty-');
    writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    const base = fx.layout.streamBase(fx.repoId, 'session');
    writeOwnerDir(`${base}.lock`, { nonce: 'nonce-lock' });
    writeOwnerDir(`${base}.mutex`, { nonce: 'nonce-mutex' });

    const result = runCli(fx, ['log', 'unlock', 'session']);
    expect(result.status).toBe(10);
    expect(`${result.stdout}${result.stderr}`.toUpperCase()).toContain('TTY');
    expect(existsSync(`${base}.lock`)).toBe(true);
    expect(existsSync(`${base}.mutex`)).toBe(true);
    expect(forcedEntries(fx.layout.streamsDir(fx.repoId), 'session')).toHaveLength(0);
    const stream = readRecords(fx.layout.streamPath(fx.repoId, 'session'));
    expect(stream.some((r) => r.type === 'lock.stolen')).toBe(false);
  });

  it('with a TTY: prints owner records, asks confirmation, declines without changes', () => {
    const fx = makeFixture('cli-unlock-decline-');
    writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    const base = fx.layout.streamBase(fx.repoId, 'session');
    writeOwnerDir(`${base}.lock`, { pid: 4242, nonce: 'nonce-lock-decline' });
    writeOwnerDir(`${base}.mutex`, { pid: 4343, nonce: 'nonce-mutex-decline' });

    const result = runCliTty(fx, ['log', 'unlock', 'session'], 'n\n');
    expect(result.status).toBe(10);
    const out = result.stdout;
    expect(out).toContain('nonce-lock-decline');
    expect(out).toContain('nonce-mutex-decline');
    expect(out).toContain('4242');
    expect(existsSync(`${base}.lock`)).toBe(true);
    expect(existsSync(`${base}.mutex`)).toBe(true);
    expect(forcedEntries(fx.layout.streamsDir(fx.repoId), 'session')).toHaveLength(0);
    expect(
      readRecords(fx.layout.streamPath(fx.repoId, 'session')).some((r) => r.type === 'lock.stolen'),
    ).toBe(false);
  });

  it('with a TTY and confirmation: renames lock and mutex to *.forced-<nonce> and appends lock.stolen {reason: forced}', () => {
    const fx = makeFixture('cli-unlock-confirm-');
    writeStream(fx, 'session', buildChain('session', [{ data: { n: 0 } }]));
    const base = fx.layout.streamBase(fx.repoId, 'session');
    writeOwnerDir(`${base}.lock`, { pid: 4242, nonce: 'nonce-lock-confirm' });
    writeOwnerDir(`${base}.mutex`, { pid: 4343, nonce: 'nonce-mutex-confirm' });

    const result = runCliTty(fx, ['log', 'unlock', 'session'], 'y\n');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('nonce-lock-confirm');
    expect(result.stdout).toContain('nonce-mutex-confirm');
    expect(existsSync(`${base}.lock`)).toBe(false);
    expect(existsSync(`${base}.mutex`)).toBe(false);
    expect(forcedEntries(fx.layout.streamsDir(fx.repoId), 'session.lock')).toHaveLength(1);
    expect(forcedEntries(fx.layout.streamsDir(fx.repoId), 'session.mutex')).toHaveLength(1);

    const stream = readRecords(fx.layout.streamPath(fx.repoId, 'session'));
    const stolen = stream.filter((r) => r.type === 'lock.stolen');
    expect(stolen).toHaveLength(1);
    expect(stolen[0]!.data).toEqual({ reason: 'forced' });
    // The forced record carries no host, PID or path (§6.4.2).
    const raw = readFileSync(fx.layout.streamPath(fx.repoId, 'session'), 'utf8');
    expect(raw).not.toContain(hostname());
    expect(raw).not.toContain('4242');
  });

  it('unlocks the ledger lock with the _ledger name', () => {
    const fx = makeFixture('cli-unlock-ledger-');
    const base = fx.layout.ledgerBase(fx.repoId);
    writeOwnerDir(`${base}.lock`, { pid: 5151, nonce: 'nonce-ledger-lock' });
    writeOwnerDir(`${base}.mutex`, { pid: 5252, nonce: 'nonce-ledger-mutex' });
    // Ensure the ledger dir exists for forced renames.
    mkdirSync(fx.layout.ledgerDir(fx.repoId), { recursive: true, mode: 0o700 });

    const result = runCliTty(fx, ['log', 'unlock', LEDGER_STREAM], 'y\n');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('nonce-ledger-lock');
    expect(existsSync(`${base}.lock`)).toBe(false);
    expect(existsSync(`${base}.mutex`)).toBe(false);
    expect(forcedEntries(fx.layout.ledgerDir(fx.repoId), '_ledger.lock')).toHaveLength(1);
    expect(forcedEntries(fx.layout.ledgerDir(fx.repoId), '_ledger.mutex')).toHaveLength(1);
    const ledger = readRecords(fx.layout.ledgerPath(fx.repoId));
    const stolen = ledger.filter((r) => r.type === 'lock.stolen');
    expect(stolen).toHaveLength(1);
    expect(stolen[0]!.data).toEqual({ reason: 'forced' });
  });
});

describe('agentkit log CLI errors (spec §14 exit codes)', () => {
  it('exits 125 (internal) when the working directory is not a git repository', () => {
    const fx = makeFixture('cli-notrepo-');
    const notRepo = path.join(fx.root, 'plain');
    mkdirSync(notRepo);
    const result = spawnSync(process.execPath, [cliPath, 'log', 'verify'], {
      cwd: notRepo,
      env: fx.env,
      encoding: 'utf8',
      input: '',
      timeout: 30_000,
    });
    expect(result.status).toBe(125);
  });

  it('a verified healthy stream emitted by appendRecord stays verifiable through the CLI', async () => {
    const fx = makeFixture('cli-real-append-');
    // Seed through the real store append path (not raw bytes).
    const ctx = {
      stateRoot: fx.stateRoot,
      fs: (await import('../../src/store/fsops.js')).realFsOps,
      readers: (await import('../../src/store/process.js')).createRealReaders(),
      timeoutMs: 2000,
    };
    await appendRecord(fx.layout, fx.repoId, 'live', ctx, {
      type: 'event',
      data: { kind: 'manual' },
    });
    const result = runCli(fx, ['log', 'verify', 'live']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('stream live: state=verified');
  });
});

describe('agentkit log on an empty store (smoke, spec §14 exit 0)', () => {
  it('verify and prune both exit 0 when the state directory has no repo dirs yet', () => {
    const fx = makeFixture('cli-empty-store-', { ensureDirs: false });
    // Fresh XDG state: do NOT ensureRepoDirs — the store must handle absence.
    expect(existsSync(fx.layout.repoDir(fx.repoId))).toBe(false);

    const verify = runCli(fx, ['log', 'verify']);
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain('ledger: state=verified recordCount=0');

    const prune = runCli(fx, ['log', 'prune']);
    expect(prune.status).toBe(0);
    expect(prune.stdout).toContain('prune: pruned=0');
    expect(existsSync(fx.layout.repoDir(fx.repoId))).toBe(false);
  });

  it('unlock refuses without a TTY on an empty store (exit 10)', () => {
    const fx = makeFixture('cli-empty-unlock-', { ensureDirs: false });
    const result = runCli(fx, ['log', 'unlock', 'session']);
    expect(result.status).toBe(10);
    expect(`${result.stdout}${result.stderr}`.toUpperCase()).toContain('TTY');
  });
});

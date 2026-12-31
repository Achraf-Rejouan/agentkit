import { closeSync, existsSync, fstatSync, lstatSync, openSync, readlinkSync, readSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash, hashBytesHex, randomHex, type Hash } from '../schema/hash.js';
import { runGit } from './git.js';

// ---------------------------------------------------------------------------
// Types (PROJECT_SPEC.md §7.1, §7.4)

export type IdentityKind = 'worktree-raw' | 'index-tree';

export interface TreeIdentity {
  kind: IdentityKind;
  algo: 'sha1' | 'sha256';
  oid: string;
}

export interface Consistency {
  state: 'stable' | 'unstable';
  passes: number;
  retries: number;
  racyFiles: number;
  changedPaths: string[];
}

export interface SnapshotMeta {
  selection: { ignoreDigest: Hash; trackedCount: number; untrackedCount: number };
  coverage: {
    submodules: 'none' | 'gitlink-only';
    nestedRepos: string[];
    partialPaths: string[];
    sparse: boolean;
    /**
     * M1-08 proposed spec erratum (purely additive optional field): tracked
     * gitlink paths whose hardened `git -C <path> rev-parse HEAD` differs
     * from the index gitlink oid or cannot be resolved. Omitted when none.
     */
    moved?: string[];
  };
  flags: { conflicted: boolean; operation?: 'merge' | 'rebase' | 'cherry-pick' | 'bisect' };
  consistency: Consistency;
  stagedMatchesWorktree?: true | { differs: string[] };
}

export interface TreeSnapshot {
  identity: TreeIdentity;
  meta: SnapshotMeta;
}

export class SnapshotError extends Error {
  readonly kind: 'unmerged';

  constructor(kind: 'unmerged', message: string) {
    super(message);
    this.name = 'SnapshotError';
    this.kind = kind;
  }
}

export interface SnapshotHooks {
  /**
   * Test-only seam (ADR-0002 D2): invoked between the identity pass and the
   * verification pass of each attempt, with the zero-based attempt number.
   * Unreachable from the CLI; lets tests mutate the tree mid-snapshot.
   */
  afterPass?: (attempt: number) => void;
}

export interface SnapshotOptions {
  kind?: IdentityKind;
  /** Inherited `GIT_INDEX_FILE` (pre-commit context); falls back to the env var. */
  indexFile?: string;
  hooks?: SnapshotHooks;
}

// ---------------------------------------------------------------------------
// Internals

interface IndexEntry {
  mode: string;
  oid: string;
  stage: number;
  path: string;
}

interface Enumeration {
  /** Lowest-stage entry per tracked path (stage 0 when present). */
  tracked: Map<string, { mode: string; oid: string; unmerged: boolean; stage: number }>;
  stages: IndexEntry[];
  untracked: string[];
  nestedRepos: string[];
  sparseFlag: boolean;
}

interface RepoContext {
  toplevel: string;
  gitDir: string;
  commonDir: string;
  algo: 'sha1' | 'sha256';
  fileMode: boolean;
}

interface FileStat {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  mode: number;
}

interface Pass1File {
  mode: string;
  oid: string;
  stat: FileStat;
  racy: boolean;
  volatile: boolean;
}

interface WorktreeBuild {
  identity: TreeIdentity;
  files: Map<string, Pass1File>;
  gitlinks: Map<string, string>;
  racyFiles: number;
  partialPaths: string[];
}

const RACY_WINDOW_MS = 2000;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 50;
const MAX_CHANGED_PATHS = 20;
const MAX_PARTIAL_PATHS = 20;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function toFileStat(st: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  mode: number;
}): FileStat {
  return {
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    mode: st.mode,
  };
}

/** Step 3 in-read comparison: device, inode, size, mtime, ctime (§7.3). */
function sameForRead(a: FileStat, b: FileStat): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

/**
 * Step 6 verification comparison: device, inode, size, mtime and mode class.
 * `ctime` is deliberately NOT compared here: §15.2 pins a same-size,
 * same-mtime rewrite between passes as a *known undetected* limitation
 * (§7.5 lists changes that restore size/mtime/ctime as undetectable; ctime
 * cannot be restored from userspace, so excluding it is what makes the pinned
 * limitation observable). See ADR-0002 Phase E decisions.
 */
function sameForVerify(a: FileStat, b: FileStat): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    (a.mode & 0o777) === (b.mode & 0o777)
  );
}

function blobOid(algo: 'sha1' | 'sha256', bytes: Buffer): string {
  const header = Buffer.from(`blob ${bytes.length}\0`, 'ascii');
  return hashBytesHex(algo, Buffer.concat([header, bytes]));
}

function configValue(cwd: string, key: string): string | undefined {
  const result = runGit(['config', '--get', key], { cwd, allowFailure: true });
  if (result.status !== 0) {
    return undefined;
  }
  return result.stdout.toString('utf8').trim();
}

function resolveRepo(repoRoot: string): RepoContext {
  const toplevel = runGit(['rev-parse', '--show-toplevel'], { cwd: repoRoot })
    .stdout.toString('utf8')
    .trim();
  const gitDirRaw = runGit(['rev-parse', '--git-dir'], { cwd: repoRoot })
    .stdout.toString('utf8')
    .trim();
  const commonDirRaw = runGit(['rev-parse', '--git-common-dir'], { cwd: repoRoot })
    .stdout.toString('utf8')
    .trim();
  const format = runGit(['rev-parse', '--show-object-format'], {
    cwd: repoRoot,
    allowFailure: true,
  });
  const algo: 'sha1' | 'sha256' =
    format.status === 0 && format.stdout.toString('utf8').trim() === 'sha256' ? 'sha256' : 'sha1';
  const fileMode = configValue(toplevel, 'core.fileMode') !== 'false';
  return {
    toplevel,
    gitDir: path.resolve(repoRoot, gitDirRaw),
    commonDir: path.resolve(repoRoot, commonDirRaw),
    algo,
    fileMode,
  };
}

function parseIndexLines(out: Buffer): IndexEntry[] {
  const entries: IndexEntry[] = [];
  for (const line of out.toString('utf8').split('\0')) {
    if (line.length === 0) {
      continue;
    }
    const tab = line.indexOf('\t');
    const left = line.slice(0, tab).split(' ');
    entries.push({
      mode: left[0]!,
      oid: left[1]!,
      stage: Number(left[2] ?? '0'),
      path: line.slice(tab + 1),
    });
  }
  return entries;
}

/** L1/L2 enumeration (§7.3 step 2 / step 6). */
function enumerate(ctx: RepoContext, indexFile?: string): Enumeration {
  const indexOpt = indexFile !== undefined ? { indexFile } : {};
  const stages = parseIndexLines(
    runGit(['ls-files', '-z', '-s'], { cwd: ctx.toplevel, ...indexOpt }).stdout,
  );
  const tracked = new Map<string, { mode: string; oid: string; unmerged: boolean; stage: number }>();
  for (const entry of stages) {
    const existing = tracked.get(entry.path);
    if (existing === undefined || entry.stage < existing.stage) {
      tracked.set(entry.path, {
        mode: entry.mode,
        oid: entry.oid,
        unmerged: entry.stage > 0,
        stage: entry.stage,
      });
    } else if (entry.stage > 0) {
      existing.unmerged = true;
    }
  }
  const untracked: string[] = [];
  const nestedRepos: string[] = [];
  const out = runGit(['ls-files', '-z', '-o', '--exclude-standard'], {
    cwd: ctx.toplevel,
    ...indexOpt,
  }).stdout;
  for (const entry of out.toString('utf8').split('\0')) {
    if (entry.length === 0) {
      continue;
    }
    if (entry.endsWith('/')) {
      nestedRepos.push(entry.slice(0, -1));
    } else {
      untracked.push(entry);
    }
  }
  let sparseFlag = false;
  const verbose = runGit(['ls-files', '-z', '-v'], {
    cwd: ctx.toplevel,
    allowFailure: true,
    ...indexOpt,
  });
  if (verbose.status === 0) {
    for (const line of verbose.stdout.toString('utf8').split('\0')) {
      const match = /^([A-Za-z])[\t ]/.exec(line);
      if (match !== null && match[1] === 'S') {
        sparseFlag = true;
        break;
      }
    }
  }
  return { tracked, stages, untracked, nestedRepos, sparseFlag };
}

/**
 * §7.4 prose ("plus `moved` if `git -C sub rev-parse HEAD` (hardened) differs
 * from the index entry"): the `moved` marker has no home in the frozen type
 * sketch — proposed additive erratum M1-08 (`coverage.moved?: string[]`).
 * Unresolvable HEAD (missing/corrupt submodule gitdir) is also reported as
 * moved: its match against the recorded gitlink cannot be established.
 */
function computeMoved(ctx: RepoContext, en: Enumeration): string[] | undefined {
  const moved: string[] = [];
  for (const [rel, entry] of en.tracked) {
    if (entry.mode !== '160000') {
      continue;
    }
    const head = runGit(['rev-parse', 'HEAD'], {
      cwd: path.join(ctx.toplevel, rel),
      allowFailure: true,
      timeoutMs: 2000,
    });
    const oid = head.status === 0 ? head.stdout.toString('utf8').trim() : '';
    if (oid !== entry.oid) {
      moved.push(rel);
    }
  }
  return moved.length === 0 ? undefined : moved.sort();
}

function detectOperation(gitDir: string): SnapshotMeta['flags']['operation'] {
  if (existsSync(path.join(gitDir, 'MERGE_HEAD'))) {
    return 'merge';
  }
  if (existsSync(path.join(gitDir, 'rebase-merge')) || existsSync(path.join(gitDir, 'rebase-apply'))) {
    return 'rebase';
  }
  if (existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) {
    return 'cherry-pick';
  }
  if (existsSync(path.join(gitDir, 'BISECT_LOG'))) {
    return 'bisect';
  }
  return undefined;
}

interface SafeRead {
  bytes: Buffer;
  stat: FileStat;
  stable: boolean;
}

/** §7.3 step 3: lstat → open → fstat → read → fstat → lstat, retry ≤ 2. */
function readSafely(fullPath: string): SafeRead | undefined {
  let last: SafeRead | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let before: ReturnType<typeof lstatSync>;
    let fd: number;
    try {
      before = lstatSync(fullPath);
      fd = openSync(fullPath, 'r');
    } catch {
      return last; // vanished or unreadable between enumeration and read
    }
    let inner: FileStat;
    const chunks: Buffer[] = [];
    let readStable = true;
    try {
      const size = fstatSync(fd).size;
      const buf = Buffer.allocUnsafe(size);
      let offset = 0;
      while (offset < size) {
        const n = readSync(fd, buf, offset, size - offset, offset);
        if (n <= 0) {
          break;
        }
        offset += n;
      }
      chunks.push(buf.subarray(0, offset));
      inner = toFileStat(fstatSync(fd));
    } finally {
      closeSync(fd);
    }
    let after: ReturnType<typeof lstatSync>;
    try {
      after = lstatSync(fullPath);
    } catch {
      return last;
    }
    const beforeF = toFileStat(before);
    const afterF = toFileStat(after);
    readStable = sameForRead(beforeF, inner) && sameForRead(inner, afterF);
    last = { bytes: Buffer.concat(chunks), stat: afterF, stable: readStable };
    if (readStable) {
      return last;
    }
  }
  return last;
}

function isRacy(stat: FileStat, startMs: number): boolean {
  return stat.mtimeMs >= startMs - RACY_WINDOW_MS || stat.ctimeMs >= startMs - RACY_WINDOW_MS;
}

/**
 * Build the `worktree-raw` identity: read every selected path safely (step 3),
 * mark racy files (step 4), then feed entries to a temporary index and run
 * `write-tree --missing-ok` (step 5). The temporary index lives outside the
 * subject repository; the snapshot never writes into the tree it measures.
 */
function buildWorktree(ctx: RepoContext, en: Enumeration, startMs: number): WorktreeBuild {
  const files = new Map<string, Pass1File>();
  const gitlinks = new Map<string, string>();
  const partialPaths: string[] = [];
  let racyFiles = 0;

  const selected = [...en.untracked, ...en.tracked.keys()];
  for (const rel of selected) {
    const trackedEntry = en.tracked.get(rel);
    const full = path.join(ctx.toplevel, rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      continue; // missing files are excluded (§7.1)
    }
    if (trackedEntry !== undefined && trackedEntry.mode === '160000') {
      gitlinks.set(rel, trackedEntry.oid); // gitlinks record the index oid only
      continue;
    }
    if (st.isSymbolicLink()) {
      // A symlink is never opened (open() would follow it, failing on dangling
      // targets): the blob is the link target itself, guarded by lstat before
      // and after (§7.3 step 3).
      let target: string;
      let stat: FileStat;
      let stable = true;
      try {
        const beforeLink = toFileStat(lstatSync(full));
        target = readlinkSync(full);
        const afterLink = toFileStat(lstatSync(full));
        stat = afterLink;
        stable = sameForRead(beforeLink, afterLink);
      } catch {
        continue;
      }
      const racy = isRacy(stat, startMs);
      files.set(rel, {
        mode: '120000',
        oid: blobOid(ctx.algo, Buffer.from(target, 'utf8')),
        stat,
        racy,
        volatile: !stable,
      });
      if (racy) {
        racyFiles += 1;
      }
      continue;
    }
    if (!st.isFile()) {
      // FIFOs, sockets and other special files are outside identity; label the
      // partial coverage (§7.1 excludes special files; M1-08 pins the label).
      if (partialPaths.length < MAX_PARTIAL_PATHS) {
        partialPaths.push(rel);
      }
      continue;
    }
    const read = readSafely(full);
    if (read === undefined) {
      if (partialPaths.length < MAX_PARTIAL_PATHS) {
        partialPaths.push(rel);
      }
      continue;
    }
    const exec = (read.stat.mode & 0o111) !== 0;
    let mode: string;
    if (trackedEntry !== undefined && !ctx.fileMode) {
      mode = trackedEntry.mode; // core.fileMode=false: index mode wins (§7.3 step 3)
    } else {
      mode = exec ? '100755' : '100644';
    }
    const racy = isRacy(read.stat, startMs);
    files.set(rel, {
      mode,
      oid: blobOid(ctx.algo, read.bytes),
      stat: read.stat,
      racy,
      volatile: !read.stable,
    });
    if (racy) {
      racyFiles += 1;
    }
  }

  const entries: Array<{ mode: string; oid: string; rel: string }> = [];
  for (const [rel, file] of files) {
    entries.push({ mode: file.mode, oid: file.oid, rel });
  }
  for (const [rel, oid] of gitlinks) {
    entries.push({ mode: '160000', oid, rel });
  }
  const oid = writeTreeFromEntries(ctx, entries);
  return {
    identity: { kind: 'worktree-raw', algo: ctx.algo, oid },
    files,
    gitlinks,
    racyFiles,
    partialPaths,
  };
}

/** Feed entries to a temporary index outside the repo, then `write-tree`. */
function writeTreeFromEntries(
  ctx: RepoContext,
  entries: Array<{ mode: string; oid: string; rel: string }>,
): string {
  const tmpIndex = path.join(os.tmpdir(), `agentkit-snapshot-${randomHex(8)}`);
  try {
    if (entries.length > 0) {
      const input = entries.map((e) => `${e.mode} ${e.oid}\t${e.rel}\0`).join('');
      runGit(['update-index', '-z', '--index-info'], {
        cwd: ctx.toplevel,
        indexFile: tmpIndex,
        input,
      });
    }
    return runGit(['write-tree', '--missing-ok'], {
      cwd: ctx.toplevel,
      indexFile: tmpIndex,
    })
      .stdout.toString('utf8')
      .trim();
  } finally {
    rmSync(tmpIndex, { force: true });
  }
}

function buildIndex(ctx: RepoContext, en: Enumeration, indexFile: string | undefined): TreeIdentity {
  const oid = runGit(['write-tree', '--missing-ok'], {
    cwd: ctx.toplevel,
    ...(indexFile !== undefined ? { indexFile } : {}),
  })
    .stdout.toString('utf8')
    .trim();
  return { kind: 'index-tree', algo: ctx.algo, oid };
}

function contentDigestFile(ctx: RepoContext, full: string): string | undefined {
  const read = readSafely(full);
  if (read === undefined) {
    return undefined;
  }
  return blobOid(ctx.algo, read.bytes);
}

/** §7.4: digest of `.git/info/exclude`, the global excludes file and tracked `.gitignore` oids. */
function computeIgnoreDigest(
  ctx: RepoContext,
  en: Enumeration,
): Hash {
  const digestOf = (file: string): string => {
    if (!existsSync(file)) {
      return 'absent';
    }
    const read = readSafely(file);
    if (read === undefined) {
      return 'absent';
    }
    return blobOid('sha256', read.bytes);
  };
  const infoExclude = digestOf(path.join(ctx.commonDir, 'info', 'exclude'));
  const configured = configValue(ctx.toplevel, 'core.excludesFile');
  let globalExcludesFile: string;
  if (configured !== undefined && configured.length > 0) {
    globalExcludesFile = configured.startsWith('~')
      ? path.join(process.env.HOME ?? '', configured.slice(1))
      : configured;
  } else {
    const xdg = process.env.XDG_CONFIG_HOME ?? path.join(process.env.HOME ?? '', '.config');
    globalExcludesFile = path.join(xdg, 'git', 'ignore');
  }
  const globalExcludes = digestOf(globalExcludesFile);
  const gitignores: Array<[string, string]> = [];
  for (const [rel, entry] of en.tracked) {
    if (rel === '.gitignore' || rel.endsWith('/.gitignore')) {
      gitignores.push([rel, entry.oid]);
    }
  }
  gitignores.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return hash({ exclude: infoExclude, excludesFile: globalExcludes, gitignores });
}

/**
 * §7.4 pre-commit: index blob oid equals raw worktree oid (exact) for every
 * tracked path. Returns the sorted differing paths, capped at 20 (E4/M1-10);
 * omitted paths beyond the cap are still reported via `{ differs: [...] }`.
 */
function computeStagedMatchesWorktree(
  ctx: RepoContext,
  en: Enumeration,
): true | { differs: string[] } {
  const differs: string[] = [];
  for (const [rel, entry] of en.tracked) {
    if (entry.unmerged || entry.mode === '160000') {
      differs.push(rel);
      continue;
    }
    const full = path.join(ctx.toplevel, rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      differs.push(rel); // staged but missing from the worktree
      continue;
    }
    let oid: string | undefined;
    if (st.isSymbolicLink()) {
      try {
        oid = blobOid(ctx.algo, Buffer.from(readlinkSync(full), 'utf8'));
      } catch {
        oid = undefined;
      }
    } else if (st.isFile()) {
      oid = contentDigestFile(ctx, full);
    } else {
      oid = undefined;
    }
    if (oid === undefined || oid !== entry.oid) {
      differs.push(rel);
    }
  }
  if (differs.length === 0) {
    return true;
  }
  differs.sort();
  return { differs: differs.slice(0, MAX_CHANGED_PATHS) };
}

interface VerifyResult {
  mismatch: boolean;
  changedPaths: string[];
}

/** Step 6: re-enumerate (L2), require L1 = L2, lstat all, re-read changed/racy files. */
function verifyWorktree(
  ctx: RepoContext,
  en1: Enumeration,
  build: WorktreeBuild,
  indexFile: string | undefined,
): VerifyResult {
  const en2 = enumerate(ctx, indexFile);
  const changed = new Set<string>();

  const keys1 = new Set([...en1.untracked, ...en1.tracked.keys()]);
  const keys2 = new Set([...en2.untracked, ...en2.tracked.keys()]);
  for (const key of keys1) {
    if (!keys2.has(key)) {
      changed.add(key);
    }
  }
  for (const key of keys2) {
    if (!keys1.has(key)) {
      changed.add(key);
    }
  }
  for (const [rel, entry] of en1.tracked) {
    const other = en2.tracked.get(rel);
    if (other !== undefined && (other.mode !== entry.mode || other.unmerged !== entry.unmerged)) {
      changed.add(rel);
    }
  }

  const reRead = new Set<string>();
  for (const [rel, file] of build.files) {
    const full = path.join(ctx.toplevel, rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      changed.add(rel);
      continue;
    }
    const now = toFileStat(st);
    if (!sameForVerify(file.stat, now)) {
      reRead.add(rel);
    } else if (file.racy || file.volatile) {
      reRead.add(rel);
    }
  }
  for (const rel of reRead) {
    const file = build.files.get(rel);
    if (file === undefined) {
      continue;
    }
    const full = path.join(ctx.toplevel, rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      changed.add(rel);
      continue;
    }
    const now = toFileStat(st);
    // Rename-over (inode change) and mode changes are real changes even when
    // the content digest happens to match; an mtime-only touch with identical
    // content and mode is accepted (§7.3 step 6).
    if (now.ino !== file.stat.ino || now.dev !== file.stat.dev) {
      changed.add(rel);
      continue;
    }
    if ((now.mode & 0o777) !== (file.stat.mode & 0o777)) {
      changed.add(rel);
      continue;
    }
    let digest: string | undefined;
    if (file.mode === '120000') {
      try {
        digest = blobOid(ctx.algo, Buffer.from(readlinkSync(full), 'utf8'));
      } catch {
        digest = undefined;
      }
    } else {
      digest = contentDigestFile(ctx, full);
    }
    if (digest === undefined || digest !== file.oid) {
      changed.add(rel);
    }
  }

  const changedPaths = [...changed].sort().slice(0, MAX_CHANGED_PATHS);
  return { mismatch: changedPaths.length > 0, changedPaths };
}

/** index-tree verification: the index is the identity, so re-read the index. */
function verifyIndex(
  ctx: RepoContext,
  en1: Enumeration,
  identity: TreeIdentity,
  indexFile: string | undefined,
): VerifyResult {
  const en2 = enumerate(ctx, indexFile);
  const changed = new Set<string>();
  const mapOf = (en: Enumeration): Map<string, string> => {
    const map = new Map<string, string>();
    for (const [rel, entry] of en.tracked) {
      map.set(rel, `${entry.mode} ${entry.oid} ${entry.unmerged ? 'u' : '0'}`);
    }
    return map;
  };
  const m1 = mapOf(en1);
  const m2 = mapOf(en2);
  for (const [rel, value] of m1) {
    if (m2.get(rel) !== value) {
      changed.add(rel);
    }
  }
  for (const rel of m2.keys()) {
    if (!m1.has(rel)) {
      changed.add(rel);
    }
  }
  const rebuilt = buildIndex(ctx, en2, indexFile);
  if (rebuilt.oid !== identity.oid) {
    for (const rel of m2.keys()) {
      if (m1.get(rel) !== m2.get(rel)) {
        changed.add(rel);
      }
    }
    if (changed.size === 0) {
      changed.add('<index>');
    }
  }
  const changedPaths = [...changed].sort().slice(0, MAX_CHANGED_PATHS);
  return { mismatch: changedPaths.length > 0, changedPaths };
}

// ---------------------------------------------------------------------------
// Public entry point

/**
 * Take a `TreeSnapshot` of the repository at `repoRoot` (§7.3): identity pass,
 * verification pass, ≤ 2 whole-snapshot retries 50 ms apart, then `unstable`.
 */
export function takeSnapshot(repoRoot: string, options: SnapshotOptions = {}): TreeSnapshot {
  const kind: IdentityKind = options.kind ?? 'worktree-raw';
  const ctx = resolveRepo(repoRoot);
  const startMs = Date.now();
  const indexFile = options.indexFile ?? process.env.GIT_INDEX_FILE;

  const en0 = enumerate(ctx, indexFile);
  const gitlinkCount = [...en0.tracked.values()].filter((e) => e.mode === '160000').length;
  const moved = computeMoved(ctx, en0);
  const coverage: SnapshotMeta['coverage'] = {
    submodules: gitlinkCount > 0 ? 'gitlink-only' : 'none',
    nestedRepos: en0.nestedRepos,
    partialPaths: [],
    sparse: en0.sparseFlag || configValue(ctx.toplevel, 'core.sparseCheckout') === 'true',
    ...(moved !== undefined ? { moved } : {}),
  };
  const conflicted = [...en0.tracked.values()].some((e) => e.unmerged);
  if (kind === 'index-tree' && conflicted) {
    throw new SnapshotError('unmerged', 'index-tree cannot be built: index has unmerged entries');
  }
  const operation = detectOperation(ctx.gitDir);
  const flags: SnapshotMeta['flags'] = {
    conflicted,
    ...(operation !== undefined ? { operation } : {}),
  };
  const ignoreDigest = computeIgnoreDigest(ctx, en0);
  const stagedMatchesWorktree =
    kind === 'index-tree' ? computeStagedMatchesWorktree(ctx, en0) : undefined;

  let identity: TreeIdentity;
  let consistency: Consistency;
  if (kind === 'index-tree') {
    identity = buildIndex(ctx, en0, indexFile);
    let passes = 0;
    let mismatch = false;
    let changedPaths: string[] = [];
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (attempt > 0) {
        sleepSync(RETRY_DELAY_MS);
      }
      const en = attempt === 0 ? en0 : enumerate(ctx, indexFile);
      const rebuilt = attempt === 0 ? identity : buildIndex(ctx, en, indexFile);
      options.hooks?.afterPass?.(attempt);
      const verify = attempt === 0 ? verifyIndex(ctx, en0, identity, indexFile) : verifyIndex(ctx, en, rebuilt, indexFile);
      passes = attempt + 1;
      mismatch = verify.mismatch;
      changedPaths = verify.changedPaths;
      if (!mismatch) {
        identity = rebuilt;
        break;
      }
    }
    consistency = {
      state: mismatch ? 'unstable' : 'stable',
      passes,
      retries: passes - 1,
      racyFiles: 0,
      changedPaths: mismatch ? changedPaths : [],
    };
  } else {
    let passes = 0;
    let mismatch = false;
    let changedPaths: string[] = [];
    let lastBuild: WorktreeBuild | undefined;
    let lastEnum: Enumeration = en0;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (attempt > 0) {
        sleepSync(RETRY_DELAY_MS);
      }
      const en = attempt === 0 ? en0 : enumerate(ctx, indexFile);
      const build = buildWorktree(ctx, en, startMs);
      options.hooks?.afterPass?.(attempt);
      const verify = verifyWorktree(ctx, en, build, indexFile);
      passes = attempt + 1;
      mismatch = verify.mismatch;
      changedPaths = verify.changedPaths;
      lastBuild = build;
      lastEnum = en;
      if (!mismatch) {
        break;
      }
    }
    identity = lastBuild!.identity;
    coverage.partialPaths = lastBuild!.partialPaths;
    consistency = {
      state: mismatch ? 'unstable' : 'stable',
      passes,
      retries: passes - 1,
      racyFiles: lastBuild!.racyFiles,
      changedPaths: mismatch ? changedPaths : [],
    };
    void lastEnum;
  }

  const selection: SnapshotMeta['selection'] = {
    ignoreDigest,
    trackedCount: en0.tracked.size,
    untrackedCount: en0.untracked.length,
  };

  return {
    identity,
    meta: {
      selection,
      coverage: { ...coverage, partialPaths: kind === 'worktree-raw' ? coverage.partialPaths : [] },
      flags,
      consistency,
      ...(stagedMatchesWorktree !== undefined ? { stagedMatchesWorktree } : {}),
    },
  };
}

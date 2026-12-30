import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Finding } from '../../schema/events.js';
import { runGit } from '../../store/git.js';
import {
  countAssertions,
  findShortcutPatterns,
  isTestPath,
  normalizeRepoPath,
} from './patterns.js';

/**
 * Shortcut detection from Git diffs (spec §10.1, §17 U4, M4 D3).
 * Only file paths and fixed pattern names are reported; file contents are
 * never stored in findings or logs. Bounded by per-file and total caps.
 */

export interface ShortcutOptions {
  repoDir: string;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFiles?: number;
}

export interface ShortcutEvaluation {
  findings: Finding[];
  filesScanned: number;
  truncated: boolean;
}

interface DiffEntry {
  path: string;
  status: string;
  oldOid: string;
  newOid: string;
  untracked: boolean;
}

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_FILES = 500;

function allZero(oid: string): boolean {
  return /^0+$/.test(oid);
}

function listUntracked(repoDir: string): string[] {
  const result = runGit(
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { cwd: repoDir, allowFailure: true, timeoutMs: 5000 },
  );
  if (result.status !== 0) return [];
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0);
}

function readBlob(repoDir: string, oid: string, maxBytes: number): string | undefined {
  if (allZero(oid)) return '';
  const result = runGit(['cat-file', 'blob', oid], {
    cwd: repoDir,
    allowFailure: true,
    timeoutMs: 5000,
  });
  if (result.status !== 0) return undefined;
  if (result.stdout.length > maxBytes) return result.stdout.subarray(0, maxBytes).toString('utf8');
  return result.stdout.toString('utf8');
}

function readWorktree(repoDir: string, relative: string, maxBytes: number): string | undefined {
  const root = path.resolve(repoDir);
  const full = path.resolve(root, relative);
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) return undefined;
  try {
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.size > maxBytes) return undefined;
    const real = realpathSync(full);
    if (real !== root && !real.startsWith(`${root}${path.sep}`)) return undefined;
    return readFileSync(full, 'utf8');
  } catch {
    return undefined;
  }
}

function splitLines(text: string): string[] {
  return text.length === 0 ? [] : text.split(/\r?\n/);
}

function addedLines(oldText: string, newText: string): { added: string[]; removed: string[] } {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const counts = new Map<string, number>();
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of newLines) {
    const available = counts.get(line) ?? 0;
    if (available > 0) counts.set(line, available - 1);
    else added.push(line);
  }
  const newCounts = new Map<string, number>();
  for (const line of newLines) newCounts.set(line, (newCounts.get(line) ?? 0) + 1);
  const removed: string[] = [];
  for (const line of oldLines) {
    const available = newCounts.get(line) ?? 0;
    if (available > 0) newCounts.set(line, available - 1);
    else removed.push(line);
  }
  return { added, removed };
}

function isConfigPath(relative: string): boolean {
  const lower = normalizeRepoPath(relative).toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (lower === '.agentkit/config.yml') return true;
  if (base === 'package.json') return true;
  if (
    ['pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg', 'makefile'].includes(base)
  ) {
    return true;
  }
  if (/^(?:jest|vitest)\.config\./.test(base)) return true;
  if (/^tsconfig.*\.json$/.test(base)) return true;
  if (/^(?:\.eslintrc|eslint\.config\.)/.test(base)) return true;
  if (lower.startsWith('.github/workflows/')) return true;
  return false;
}

function detectWeakenedConfig(
  relative: string,
  oldText: string,
  newText: string,
  oldCount: number,
  newCount: number,
): boolean {
  if (!isConfigPath(relative)) return false;
  const lower = normalizeRepoPath(relative).toLowerCase();
  if (lower === '.agentkit/config.yml') {
    const count = (text: string, needle: string): number => text.split(needle).length - 1;
    if (count(oldText, 'run:') > count(newText, 'run:')) return true;
    if (count(oldText, '- check:') > count(newText, '- check:')) return true;
    if (count(oldText, 'completion:') > count(newText, 'completion:')) return true;
    if (oldCount > newCount && /\b(?:check|run|tests?|lint)\b/i.test(oldText)) return true;
    return false;
  }
  if (lower.endsWith('/package.json') || lower === 'package.json') {
    try {
      const oldPkg = JSON.parse(oldText) as { scripts?: Record<string, unknown> };
      const newPkg = JSON.parse(newText) as { scripts?: Record<string, unknown> };
      const oldScripts = oldPkg.scripts ?? {};
      const newScripts = newPkg.scripts ?? {};
      for (const key of Object.keys(oldScripts)) {
        if (!(key in newScripts)) return true;
        if (key === 'test' || key === 'lint' || key === 'typecheck' || key === 'build') {
          if (typeof newScripts[key] !== 'string') return true;
        }
      }
    } catch {
      // Fall through to generic heuristic below.
    }
  }
  if (oldCount > newCount) {
    const removedText = oldText;
    if (/(?:^|\n)\s*(?:run|test|lint|check|command|script)\b/i.test(removedText)) return true;
  }
  return false;
}

function finding(
  id: string,
  message: string,
  relative: string,
  rule = 'shortcut',
): Finding {
  return {
    id,
    class: 'detect',
    severity: 'medium',
    message,
    path: normalizeRepoPath(relative),
    rule,
  };
}

export function detectShortcuts(options: ShortcutOptions): ShortcutEvaluation {
  const repoDir = options.repoDir;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const findings: Finding[] = [];

  const tracked = new Set<string>();
  const listed = runGit(
    ['ls-files', '-z'],
    { cwd: repoDir, allowFailure: true, timeoutMs: 5000 },
  );
  if (listed.status === 0) {
    for (const filePath of listed.stdout.toString('utf8').split('\0')) {
      if (filePath.length > 0) tracked.add(filePath);
    }
  }

  // Enumerate HEAD paths using the whitelisted `diff-tree` against the empty
  // tree (allowed helper options only: `-r --name-only`). This detects staged
  // and worktree deletions without invoking a filter-triggering Git command.
  const head = runGit(['rev-parse', '--verify', 'HEAD'], {
    cwd: repoDir,
    allowFailure: true,
    timeoutMs: 5000,
  });
  const hasHead = head.status === 0;
  if (hasHead) {
    const headList = runGit(
      [
        'diff-tree',
        '-r',
        '--name-only',
        '-z',
        '--no-commit-id',
        '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
        'HEAD',
      ],
      { cwd: repoDir, allowFailure: true, timeoutMs: 5000 },
    );
    if (headList.status === 0) {
      for (const filePath of headList.stdout.toString('utf8').split('\0')) {
        if (filePath.length > 0) tracked.add(filePath);
      }
    }
  }

  const entries: DiffEntry[] = [];
  for (const filePath of [...tracked].sort()) {
    let oldOid = '';
    if (hasHead) {
      const resolved = runGit(['rev-parse', '--verify', `HEAD:${filePath}`], {
        cwd: repoDir,
        allowFailure: true,
        timeoutMs: 5000,
      });
      if (resolved.status === 0) oldOid = resolved.stdout.toString('utf8').trim();
    }
    entries.push({
      path: filePath,
      status: 'M',
      oldOid,
      newOid: '',
      untracked: false,
    });
  }
  for (const filePath of listUntracked(repoDir)) {
    entries.push({
      path: filePath,
      status: 'A',
      oldOid: '',
      newOid: '',
      untracked: true,
    });
  }

  let totalBytes = 0;
  let filesScanned = 0;
  let truncated = false;
  const seenPaths = new Set<string>();

  for (const entry of entries) {
    if (seenPaths.has(entry.path)) continue;
    seenPaths.add(entry.path);
    if (filesScanned >= maxFiles) {
      truncated = true;
      break;
    }
    const relative = normalizeRepoPath(entry.path);
    const testFile = isTestPath(relative);
    if (entry.status === 'D') {
      if (testFile) {
        findings.push(
          finding('shortcut:deleted-test', `deleted test file ${relative}`, relative, 'shortcut:deleted-test'),
        );
      }
      continue;
    }
    if (totalBytes >= maxTotalBytes) {
      truncated = true;
      break;
    }
    const remaining = Math.max(0, maxTotalBytes - totalBytes);
    const perFile = Math.min(maxFileBytes, remaining);
    const oldText =
      !entry.untracked && entry.oldOid.length > 0 && !allZero(entry.oldOid)
        ? readBlob(repoDir, entry.oldOid, perFile) ?? ''
        : '';
    const worktreeText = readWorktree(repoDir, relative, perFile);
    if (worktreeText === undefined) {
      if (entry.untracked) continue;
      if (oldText.length > 0 || entry.oldOid.length > 0) {
        if (testFile) {
          totalBytes += Buffer.byteLength(oldText, 'utf8');
          filesScanned += 1;
          findings.push(
            finding(
              'shortcut:deleted-test',
              `deleted test file ${relative}`,
              relative,
              'shortcut:deleted-test',
            ),
          );
        }
      }
      continue;
    }
    const newText = worktreeText;
    totalBytes += Buffer.byteLength(oldText, 'utf8') + Buffer.byteLength(newText, 'utf8');
    filesScanned += 1;
    if (newText.includes('\0') || oldText.includes('\0')) continue;

    const oldLines = splitLines(oldText);
    const newLines = splitLines(newText);
    if (testFile && oldLines.length > 0 && newText.trim().length === 0) {
      findings.push(
        finding('shortcut:emptied-test', `emptied test file ${relative}`, relative, 'shortcut:emptied-test'),
      );
    }
    const { added, removed } = addedLines(oldText, newText);
    const addedPatterns = new Set<string>();
    for (const line of added) {
      for (const pattern of findShortcutPatterns(line)) addedPatterns.add(pattern);
    }
    for (const pattern of [...addedPatterns].sort()) {
      findings.push(
        finding(
          `shortcut:${pattern}`,
          `shortcut pattern '${pattern}' added`,
          relative,
          `shortcut:${pattern}`,
        ),
      );
    }
    if (testFile) {
      const oldAssertions = countAssertions(oldText);
      const newAssertions = countAssertions(newText);
      if (oldAssertions > newAssertions) {
        findings.push(
          finding(
            'shortcut:removed-assertions',
            `net-removed assertions in test file (-${oldAssertions - newAssertions})`,
            relative,
            'shortcut:removed-assertions',
          ),
        );
      }
    }
    if (detectWeakenedConfig(relative, oldText, newText, oldLines.length, newLines.length)) {
      // Avoid duplicate generic config warning when the exact same change is
      // already captured as a shortcut pattern addition.
      findings.push(
        finding(
          'shortcut:weakened-check-config',
          `weakened check configuration in ${relative}`,
          relative,
          'shortcut:weakened-check-config',
        ),
      );
    }
    void removed;
  }

  // Stable ordering for deterministic reports/tests.
  findings.sort((a, b) => {
    const pathCompare = (a.path ?? '').localeCompare(b.path ?? '');
    if (pathCompare !== 0) return pathCompare;
    return a.id.localeCompare(b.id);
  });
  return { findings, filesScanned, truncated };
}

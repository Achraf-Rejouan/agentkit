/**
 * Built-in linear-time pattern helpers for Guard (spec §10.1, M4 D1).
 * No user-supplied regular expressions. All matching is anchored, bounded
 * and avoids backtracking-prone regexes.
 */

export function normalizeRepoPath(value: string): string {
  const out = value.replace(/\\/g, '/');
  if (out.length === 0) return out;
  const absolute = out.startsWith('/');
  const parts = out.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!absolute) stack.push('..');
      continue;
    }
    stack.push(part);
  }
  const joined = stack.join('/');
  if (absolute) return `/${joined}`;
  return joined.length === 0 ? '.' : joined;
}

/** Match a repo-relative path against a glob (`**`, `*`, `?`). */
export function matchGlob(pathValue: string, pattern: string): boolean {
  const path = normalizeRepoPath(pathValue);
  const normalizedPattern = normalizeRepoPath(pattern).replace(/\/+$/, '');
  if (normalizedPattern.length === 0) return false;
  if (!normalizedPattern.includes('/')) {
    if (matchSegment(path, normalizedPattern)) return true;
    const slash = path.lastIndexOf('/');
    return slash >= 0 && matchSegment(path.slice(slash + 1), normalizedPattern);
  }
  return matchParts(path.split('/'), normalizedPattern.split('/'));
}

function matchSegment(value: string, pattern: string): boolean {
  let pi = 0;
  let vi = 0;
  let star = -1;
  let mark = 0;
  while (vi < value.length) {
    if (pi < pattern.length && (pattern[pi] === '?' || pattern[pi] === value[vi])) {
      pi += 1;
      vi += 1;
    } else if (pi < pattern.length && pattern[pi] === '*') {
      star = pi;
      mark = vi;
      pi += 1;
    } else if (star !== -1) {
      pi = star + 1;
      mark += 1;
      vi = mark;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') pi += 1;
  return pi === pattern.length;
}

function matchParts(value: readonly string[], pattern: readonly string[]): boolean {
  // Iterative dynamic programming over (path segment, pattern segment):
  // O(path length × pattern length) time, O(pattern segments) memory. This
  // replaces the previous recursive `**` matcher, which was exponential on
  // adversarial patterns with many `**` segments.
  const plen = pattern.length;
  let next = new Uint8Array(plen + 1);
  for (let vi = value.length; vi >= 0; vi -= 1) {
    const current = new Uint8Array(plen + 1);
    current[plen] = vi === value.length ? 1 : 0;
    for (let pi = plen - 1; pi >= 0; pi -= 1) {
      const patternPart = pattern[pi]!;
      if (patternPart === '**') {
        // Zero or more path segments; `current[pi + 1]` covers zero, and
        // `next[pi]` (the row for vi + 1) covers consuming one.
        current[pi] = current[pi + 1] === 1 || (vi < value.length && next[pi] === 1) ? 1 : 0;
      } else if (vi < value.length && next[pi + 1] === 1) {
        current[pi] = matchSegment(value[vi]!, patternPart) ? 1 : 0;
      } else {
        current[pi] = 0;
      }
    }
    next = current;
  }
  return next[0] === 1;
}

export function matchesAnyGlob(pathValue: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    if (matchGlob(pathValue, pattern)) return true;
  }
  return false;
}

/** Static built-in protected patterns (spec §10.1; D2). */
export const BUILTIN_PROTECTED_PATHS: readonly string[] = [
  '.claude',
  '.claude/**',
  '.cursor',
  '.cursor/**',
  '.codex',
  '.codex/**',
  '.gemini',
  '.gemini/**',
  '.opencode',
  '.opencode/**',
  'opencode.json',
  'opencode.jsonc',
  '.git/config',
  '.git/hooks',
  '.git/hooks/**',
  '.agentkit',
  '.agentkit/**',
];

/** Static built-in sensitive read patterns (spec §10.1; §12.1). */
export const BUILTIN_SENSITIVE_PATHS: readonly string[] = [
  '.env',
  '.env.*',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  'id_rsa',
  'id_rsa.*',
  'id_ed25519',
  'id_ed25519.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'secrets',
  'secrets/**',
  '.aws',
  '.aws/**',
  '.ssh',
  '.ssh/**',
  '.agentkit/config.yml',
  '.opencode',
  '.opencode/**',
  '.claude',
  '.claude/**',
  '.codex',
  '.codex/**',
  '.cursor',
  '.cursor/**',
  '.git/config',
  '**/.config/opencode/**',
];

export function isProtectedPath(
  pathValue: string,
  configured: readonly string[] = [],
): boolean {
  const normalized = normalizeRepoPath(pathValue);
  if (normalized.length === 0) return false;
  if (
    normalized === '~' ||
    normalized.startsWith('~/') ||
    normalized.includes('~/.config/opencode') ||
    normalized.includes('/.config/opencode/') ||
    normalized === '.config/opencode' ||
    normalized.startsWith('.config/opencode/')
  ) {
    return true;
  }
  return matchesAnyGlob(normalized, [...BUILTIN_PROTECTED_PATHS, ...configured]);
}

export function isSensitivePath(pathValue: string): boolean {
  const normalized = normalizeRepoPath(pathValue);
  if (normalized.length === 0) return false;
  if (
    normalized.includes('~/.ssh') ||
    normalized.includes('~/.aws') ||
    normalized.includes('/.ssh/') ||
    normalized.includes('/.aws/')
  ) {
    return true;
  }
  return matchesAnyGlob(normalized, BUILTIN_SENSITIVE_PATHS);
}

/** Built-in test-file recognition (path only; never contents). */
export function isTestPath(pathValue: string): boolean {
  const value = normalizeRepoPath(pathValue).toLowerCase();
  const base = value.slice(value.lastIndexOf('/') + 1);
  if (/^(tests?|__tests__|spec|specs)\//.test(value)) return true;
  if (value.includes('/__tests__/') || value.includes('/tests/') || value.includes('/test/')) {
    return true;
  }
  if (base.includes('.test.') || base.includes('.spec.')) return true;
  if (base.startsWith('test_') && base.endsWith('.py')) return true;
  if (base.endsWith('_test.go')) return true;
  if (base.endsWith('test.java') || base.endsWith('tests.java')) return true;
  return false;
}

export function isScratchPath(value: string): boolean {
  const normalized = value.replace(/\\/g, '/');
  if (normalized === '/tmp' || normalized.startsWith('/tmp/')) return true;
  if (normalized === '/var/tmp' || normalized.startsWith('/var/tmp/')) return true;
  if (normalized === '$TMPDIR' || normalized.startsWith('$TMPDIR/')) return true;
  if (normalized === '${TMPDIR}' || normalized.startsWith('${TMPDIR}/')) return true;
  if (normalized === 'tmp' || normalized.startsWith('tmp/')) return true;
  return false;
}

/** Shortcut patterns from D3 (anchored literal substring checks, linear). */
export const SHORTCUT_PATTERNS: readonly string[] = [
  '.skip(',
  'xit(',
  '@Disabled',
  '@Ignore',
  'pytest.mark.skip',
  '|| true',
  '--passWithNoTests',
  'eslint-disable',
  '@ts-ignore',
  '@ts-nocheck',
];

function isIdentifierChar(value: string | undefined): boolean {
  return value !== undefined && /[A-Za-z0-9_$]/.test(value);
}

/** `xit(` must be a standalone call, not the tail of `exit(`/`await xit(` etc. */
function containsXitCall(line: string): boolean {
  let index = line.indexOf('xit(');
  while (index !== -1) {
    if (!isIdentifierChar(line[index - 1])) return true;
    index = line.indexOf('xit(', index + 4);
  }
  return false;
}

export function findShortcutPatterns(line: string): string[] {
  const found: string[] = [];
  for (const pattern of SHORTCUT_PATTERNS) {
    const matched = pattern === 'xit(' ? containsXitCall(line) : line.includes(pattern);
    if (matched) found.push(pattern);
  }
  return found;
}

/** Count assertions in a text without storing or reporting contents. */
export function countAssertions(text: string): number {
  const needles = [
    'expect(',
    'expect (',
    'assert(',
    'assert (',
    'assert.',
    'assertEqual',
    'assertThat',
    'assertEquals',
    'assertTrue',
    'assertFalse',
    'assertNull',
    'assertNotNull',
    'assertRaises',
    'should.',
    't.equal(',
    't.deepEqual(',
    'require.',
    'check(',
  ];
  let count = 0;
  for (const needle of needles) {
    let index = 0;
    while (true) {
      const next = text.indexOf(needle, index);
      if (next === -1) break;
      count += 1;
      index = next + needle.length;
    }
  }
  return count;
}

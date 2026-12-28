import os from 'node:os';
import path from 'node:path';

/**
 * Fixture sanitizer (spec §11.5, §13.5, §14 `fixture sanitize`, §15.2
 * "Adapters"): turns a deliberate scratch-recording JSONL into committed
 * fixtures with only shapes + placeholders. Drops file contents and tool
 * outputs, replaces paths/usernames/hostnames and session/message/event/call
 * IDs deterministically, and refuses to emit output if any sensitive token
 * survived (leak check).
 */

export class SanitizeLeakError extends Error {
  readonly categories: string[];
  constructor(categories: string[]) {
    super(`refusing to sanitize: leak check failed (${categories.join(', ')})`);
    this.name = 'SanitizeLeakError';
    this.categories = categories;
  }
}

export interface SanitizeSummary {
  records: number;
  redacted: number;
  dropped: number;
  idsReplaced: number;
}

export interface SanitizeResult {
  text: string;
  records: unknown[];
  summary: SanitizeSummary;
}

interface SanitizeState {
  replacements: Array<[string, string]>;
  droppedValues: string[];
  redacted: number;
  dropped: number;
  idsReplaced: number;
  idMap: Map<string, string>;
  counters: Map<string, number>;
}

const DROP_STRING_KEYS = new Set([
  'oldString',
  'newString',
  'patch',
  'delta',
  'text',
  'prompt',
  'transcript',
  'stderr',
  'stdout',
  'title',
]);

const DROP_KEY_PLACEHOLDERS: Record<string, string> = {
  content: '<dropped:content>',
  output: '<dropped:output>',
  command: '<command>',
  description: '<description>',
};

const ID_PATTERN = /\b(?:ses|msg|evt|call|sh|tool|item|prt|step|req|res)_[A-Za-z0-9_]+\b/g;

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out);
    }
  }
}

const STRUCTURAL_KEYS = new Set(['type', 'status', 'kind', 'finish', 'rawFinish']);

function collectDropStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDropStrings(item, out);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      if (!STRUCTURAL_KEYS.has(childKey)) collectDropStrings(child, out);
    }
  }
}

function collectDropValues(value: unknown, key: string | null, out: string[]): void {
  if (key !== null) {
    if (DROP_KEY_PLACEHOLDERS[key] !== undefined || DROP_STRING_KEYS.has(key)) {
      if (typeof value === 'string') out.push(value);
      else collectDropStrings(value, out);
      return;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDropValues(item, null, out);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      collectDropValues(child, childKey, out);
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDropField(key: string): boolean {
  return DROP_KEY_PLACEHOLDERS[key] !== undefined || DROP_STRING_KEYS.has(key);
}

function sanitizeString(input: string, key: string | null, state: SanitizeState): string {
  let text = input;

  // Replace known roots/identities first (longest first).
  for (const [needle, placeholder] of state.replacements) {
    if (needle.length === 0 || !text.includes(needle)) continue;
    const replaced = text.split(needle).join(placeholder);
    if (replaced !== text) {
      state.redacted += 1;
      text = replaced;
    }
  }

  // Home and absolute paths anywhere in text.
  const homePattern = /(?:\/(?:home|Users)\/[^/\s"']+|\/root)(?:\/[^\s"',}\]]*)?/g;
  if (homePattern.test(text)) {
    homePattern.lastIndex = 0;
    text = text.replace(homePattern, '<home>');
    state.redacted += 1;
  }
  const tmpPattern = /\/tmp\/[^\s"',}\]]*/g;
  if (tmpPattern.test(text)) {
    tmpPattern.lastIndex = 0;
    text = text.replace(tmpPattern, '<tmp>');
    state.redacted += 1;
  }
  const absPattern =
    /\/(?:usr|etc|var|opt|private|bin|sbin|dev|proc|sys)(?:\/[^\s"',}\]]*)?/g;
  if (absPattern.test(text)) {
    absPattern.lastIndex = 0;
    text = text.replace(absPattern, '<path>');
    state.redacted += 1;
  }
  // Slash-prefixed paths normalized in path fields are handled below.

  // IDs (session/message/event/call/shell ids).
  text = text.replace(ID_PATTERN, (match) => {
    const existing = state.idMap.get(match);
    if (existing !== undefined) return existing;
    const prefix = match.slice(0, match.indexOf('_'));
    const next = (state.counters.get(prefix) ?? 0) + 1;
    state.counters.set(prefix, next);
    const placeholder = `${prefix}_placeholder_${next}`;
    state.idMap.set(match, placeholder);
    state.idsReplaced += 1;
    return placeholder;
  });

  // Path fields: strip the <repo>/ prefix so normalized events stay relative.
  if (key === 'path' || key === 'filePath' || key === 'file_path' || key === 'file') {
    if (text.startsWith('<repo>/')) {
      text = text.slice('<repo>'.length + 1);
    } else if (text === '<repo>') {
      text = '.';
    }
  }
  return text;
}

function sanitizeValue(
  value: unknown,
  key: string | null,
  state: SanitizeState,
): unknown {
  if (typeof value === 'string') {
    if (key !== null && isDropField(key)) {
      state.dropped += 1;
      const placeholder = DROP_KEY_PLACEHOLDERS[key];
      if (placeholder !== undefined) return placeholder;
      return `<dropped:${key}>`;
    }
    return sanitizeString(value, key, state);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, null, state));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      if (isDropField(childKey) && (typeof child !== 'string' || child.length > 0)) {
        const placeholder = DROP_KEY_PLACEHOLDERS[childKey];
        if (placeholder !== undefined) {
          out[childKey] = placeholder;
          state.dropped += 1;
          continue;
        }
        if (DROP_STRING_KEYS.has(childKey)) {
          out[childKey] = `<dropped:${childKey}>`;
          state.dropped += 1;
          continue;
        }
      }
      out[childKey] = sanitizeValue(child, childKey, state);
    }
    return out;
  }
  return value;
}

function leakCheck(
  outputText: string,
  secretTokens: readonly string[],
  replacements: ReadonlyArray<[string, string]>,
): string[] {
  const categories: string[] = [];
  for (const token of secretTokens) {
    if (token.length >= 6 && outputText.includes(token)) {
      categories.push('sensitive-value');
      break;
    }
  }
  for (const [needle] of replacements) {
    if (needle.length >= 4 && outputText.includes(needle)) {
      categories.push('identity');
      break;
    }
  }
  if (/(?:\/(?:home|Users)\/[^/\s"']+|\/root(?:\/|"|$))/.test(outputText)) {
    categories.push('home-path');
  }
  if (/\/tmp\//.test(outputText)) {
    categories.push('tmp-path');
  }
  if (/api[_-]?key|authorization|bearer|\bsecret\b|sk-[a-z0-9]{10}/i.test(outputText)) {
    categories.push('secret-pattern');
  }
  return [...new Set(categories)];
}

export interface SanitizeOptions {
  root?: string;
  homeDir?: string;
  hostname?: string;
}

/** Sanitize recorder JSONL text; throws `SanitizeLeakError` on any leak. */
export function sanitizeRecorderJsonl(
  input: string,
  options: SanitizeOptions = {},
): SanitizeResult {
  const lines = input.split('\n').filter((line) => line.trim().length > 0);
  const records: unknown[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as unknown);
    } catch {
      throw new Error('sanitize input is not valid JSONL');
    }
  }

  const roots = new Set<string>();
  if (options.root !== undefined) roots.add(path.resolve(options.root));
  for (const record of records) {
    if (typeof record !== 'object' || record === null) continue;
    const obj = record as Record<string, unknown>;
    const candidates = [
      obj.cwd,
      obj.file,
      obj.root,
      (obj.location as Record<string, unknown> | undefined)?.directory,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.length > 0) {
        if (obj.kind === 'load' || candidate.includes('agentkit-m3-recording') || candidate === obj.cwd) {
          roots.add(path.resolve(candidate));
        }
      }
    }
  }
  // Use the load cwd's directory as repo root when the file lives under it.
  const load = records.find(
    (record) =>
      typeof record === 'object' &&
      record !== null &&
      (record as Record<string, unknown>).kind === 'load',
  ) as Record<string, unknown> | undefined;
  const loadCwd = typeof load?.cwd === 'string' ? path.resolve(load.cwd) : undefined;
  if (loadCwd !== undefined) roots.add(loadCwd);
  const file = typeof load?.file === 'string' ? load.file : undefined;
  if (file !== undefined) {
    const dir = path.dirname(path.resolve(file));
    // recorder file lives in <repo>/.opencode/...
    if (dir.endsWith(path.join('.opencode', 'plugins')) || path.basename(dir) === 'plugins') {
      roots.add(path.resolve(dir, '..', '..'));
    } else {
      roots.add(path.resolve(dir, '..'));
    }
  }
  if (roots.size === 0) roots.add(process.cwd());

  const replacements: Array<[string, string]> = [];
  const homeDir = options.homeDir ?? process.env.HOME;
  if (homeDir !== undefined && homeDir.length > 0) {
    replacements.push([homeDir, '<home>']);
  } else {
    replacements.push([os.homedir(), '<home>']);
  }
  const hostname = options.hostname ?? os.hostname();
  if (hostname.length > 0) replacements.push([hostname, '<host>']);
  const repoList = [...roots].sort((a, b) => b.length - a.length);
  for (const root of repoList) {
    replacements.push([root, '<repo>']);
  }
  replacements.sort((a, b) => b[0].length - a[0].length);

  // Collect sensitive tokens that must not survive.
  const sensitive = new Set<string>();
  for (const root of roots) sensitive.add(root);
  if (homeDir !== undefined) sensitive.add(homeDir);
  sensitive.add(hostname);
  for (const record of records) {
    const dropped: string[] = [];
    collectDropValues(record, null, dropped);
    for (const value of dropped) {
      const trimmed = value.trim();
      if (trimmed.length >= 4) sensitive.add(trimmed);
    }
    const strings: string[] = [];
    collectStrings(record, strings);
    for (const text of strings) {
      for (const match of text.matchAll(ID_PATTERN)) {
        sensitive.add(match[0]);
      }
    }
  }

  const state: SanitizeState = {
    replacements,
    droppedValues: [...sensitive],
    redacted: 0,
    dropped: 0,
    idsReplaced: 0,
    idMap: new Map(),
    counters: new Map(),
  };

  const sanitized = records.map((record) => sanitizeValue(record, null, state));
  const text = `${sanitized.map((record) => JSON.stringify(record)).join('\n')}\n`;
  const leaks = leakCheck(text, [...sensitive], replacements);
  if (leaks.length > 0) {
    throw new SanitizeLeakError(leaks);
  }
  return {
    text,
    records: sanitized,
    summary: {
      records: sanitized.length,
      redacted: state.redacted,
      dropped: state.dropped,
      idsReplaced: state.idsReplaced,
    },
  };
}

/** Extract the repo root recorded in a recorder JSONL load line (for CLI). */
export function findRecorderRoot(input: string): string | undefined {
  try {
    const first = input.split('\n').find((line) => line.trim().length > 0);
    if (first === undefined) return undefined;
    const record = JSON.parse(first) as Record<string, unknown>;
    if (typeof record.cwd === 'string') return record.cwd;
  } catch {
    // ignore
  }
  return undefined;
}

export { escapeRegExp };

import { normalizedEventSchema, type NormalizedEvent } from '../schema/events.js';
import type { Risk } from '../schema/primitives.js';

/**
 * Pure riskHint(event) (spec §12.1; §15.2 "Failure, fallback and planning").
 * Unknown risk is high risk. Independent of `guard` and of I/O.
 *
 * `protectedPaths` lets the caller supply the committed config's protected
 * path patterns; built-in framework/config paths are always protected.
 */

export const COMMAND_SIZE_LIMIT = 64 * 1024;

export const DEFAULT_PROTECTED_PATTERNS: readonly string[] = [
  '.agentkit/**',
  '.git/**',
  '.opencode/**',
  '.claude/**',
  '.codex/**',
  '.cursor/**',
];

export const SENSITIVE_PATH_PATTERNS: readonly string[] = [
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
  'secrets/**',
  '.aws/**',
  '.ssh/**',
  '.agentkit/config.yml',
  '.opencode/**',
  '.claude/**',
  '.codex/**',
  '.cursor/**',
  '.git/config',
];

export interface RiskHintOptions {
  protectedPaths?: readonly string[];
}

function normalize(p: string): string {
  let value = p.replace(/\\/g, '/');
  while (value.startsWith('./')) value = value.slice(2);
  return value;
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalize(pattern).replace(/\/+$/, '');
  let source = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        source += '.*';
        i += 1;
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

function matchesAny(pathValue: string, patterns: readonly string[]): boolean {
  const value = normalize(pathValue);
  const segments = value.split('/');
  const basename = segments[segments.length - 1] ?? value;
  return patterns.some((pattern) => {
    const regex = globToRegExp(pattern);
    if (regex.test(value)) return true;
    // Patterns without a slash (e.g. `.env.*`, `id_rsa`) match the basename
    // anywhere in the tree.
    return !normalize(pattern).includes('/') && regex.test(basename);
  });
}

function isOutsideRepo(p: string): boolean {
  const value = normalize(p);
  if (value.length === 0) return true;
  if (value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:\//.test(value)) return true;
  if (value === '..' || value.startsWith('../')) return true;
  return false;
}

function commandTooLarge(event: NormalizedEvent): boolean {
  if (event.command !== undefined && event.command.redacted.length > COMMAND_SIZE_LIMIT) {
    return true;
  }
  const ext = event.ext?.opencode;
  if (typeof ext === 'object' && ext !== null && !Array.isArray(ext)) {
    const bytes = (ext as Record<string, unknown>).commandBytes;
    if (typeof bytes === 'number' && bytes > COMMAND_SIZE_LIMIT) return true;
  }
  return event.tool?.class === 'shell' && event.payload.bytes > COMMAND_SIZE_LIMIT;
}

export function riskHint(event: NormalizedEvent, options: RiskHintOptions = {}): Risk {
  try {
    // Any unparseable event is high risk.
    if (!normalizedEventSchema.safeParse(event).success) {
      return 'high';
    }
    if (commandTooLarge(event)) return 'high';

    const protectedPatterns = [
      ...DEFAULT_PROTECTED_PATTERNS,
      ...(options.protectedPaths ?? []),
    ];
    const tool = event.tool;
    if (tool === undefined) {
      // Non-tool lifecycle events (turn end, session start/end, commit) are
      // not risky by themselves.
      if (event.kind === 'tool.pre' || event.kind === 'tool.post') return 'high';
      return 'low';
    }
    switch (tool.class) {
      case 'shell':
      case 'network':
      case 'mcp':
      case 'other':
        return 'high';
      case 'read':
      case 'search': {
        const paths = event.paths ?? [];
        if (paths.some((p) => matchesAny(p, SENSITIVE_PATH_PATTERNS))) return 'high';
        return 'low';
      }
      case 'edit':
      case 'write': {
        const paths = event.paths ?? [];
        // Unknown paths on a write/edit are high risk.
        if (paths.length === 0) return 'high';
        if (paths.some((p) => isOutsideRepo(p))) return 'high';
        if (paths.some((p) => matchesAny(p, protectedPatterns))) return 'high';
        if (paths.some((p) => matchesAny(p, SENSITIVE_PATH_PATTERNS))) return 'high';
        return 'normal';
      }
      default:
        return 'high';
    }
  } catch {
    return 'high';
  }
}

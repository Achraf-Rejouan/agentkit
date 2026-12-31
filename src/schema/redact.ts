/**
 * Pure redactor (spec §13.5, ADR-0004 D2). No I/O: input in, redacted text
 * out. Patterns are linear-time (no nested quantifiers) and are exercised by
 * a synthetic-secret corpus in `test/schema/redact.test.ts`.
 *
 * Covers: authorization headers, `--password`-style flags, `token=`
 * assignments, URLs with credentials, env assignments with secret-like
 * names, private-key blocks, well-known token formats, and home-directory
 * paths (username scrubbing happens in the verify module with injected
 * identity readers).
 */

interface Rule {
  pattern: RegExp;
  replace: string;
}

const RULES: Rule[] = [
  // Private-key blocks (multiline).
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: '[REDACTED:private-key]',
  },
  // Authorization headers (value may be a two-part scheme credential).
  {
    pattern: /\b(proxy-authorization|authorization)(\s*[:=]\s*)(?:[A-Za-z0-9+/=._~-]+\s+)?[A-Za-z0-9+/=._~-]+/gi,
    replace: '$1$2[REDACTED]',
  },
  // Bearer/scheme tokens anywhere.
  {
    pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9+/=._~-]{8,}/g,
    replace: '$1 [REDACTED]',
  },
  // CLI credential flags: --password value / --token=value.
  {
    pattern: /(--?(?:password|passwd|pwd|token|secret|api[-_]?key|access[-_]?key))([= ])(?:"[^"]*"|'[^']*'|\S+)/gi,
    replace: '$1$2[REDACTED]',
  },
  // key=value / key: value assignments with secret-like names.
  {
    pattern:
      /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY)[A-Za-z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi,
    replace: '$1$2[REDACTED]',
  },
  // URLs with embedded credentials.
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]*@/gi,
    replace: '$1[REDACTED]@',
  },
  // Well-known token formats.
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: '[REDACTED:token]' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: '[REDACTED:token]' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[REDACTED:token]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replace: '[REDACTED:token]' },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: '[REDACTED:token]',
  },
  // Home-directory paths (username never stored, spec §13.5).
  { pattern: /\/(?:home|Users)\/[^/\s"']+/g, replace: '~' },
];


export interface PrivatePathOptions {
  repoRoot?: string;
  homeDir?: string;
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePrefix(value: string): string {
  let out = value.replace(/\\/g, '/');
  while (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

/**
 * Replace filesystem paths before an excerpt is persisted or quoted
 * (spec §13.5): the repo root becomes repo-relative, the home directory
 * becomes `~`, and any other absolute path becomes `<abs>`. Pure and
 * deterministic; no path is ever stored.
 */
export function sanitizePrivatePaths(
  text: string,
  options: PrivatePathOptions = {},
): string {
  let output = text.replace(/\bfile:\/\/\//g, '/');

  const rewritePrefix = (
    value: string | undefined,
    replacementSlash: string,
    replacementExact: string,
  ): void => {
    if (value === undefined || value.length === 0) return;
    const prefix = normalizePrefix(value);
    if (prefix.length <= 1) return;
    const escaped = escapeForRegExp(prefix);
    const before = '(?<![A-Za-z0-9_.\\-/])';
    const after = '(?=$|[\\s"\'`()\\[\\]{}<>,;:=|])';
    output = output.replace(new RegExp(`${before}${escaped}/`, 'g'), replacementSlash);
    output = output.replace(
      new RegExp(`${before}${escaped}${after}`, 'g'),
      replacementExact,
    );
  };

  rewritePrefix(options.repoRoot, '', '.');
  rewritePrefix(options.homeDir, '~/', '~');

  // Any remaining absolute POSIX path token (not protocol `//`, not relative).
  const absolute = /(^|[\s"'`(\[{<>=,;:|])(\/(?!\/)[^\s"'`()\[\]{}<>,;:|\\]+)/g;
  output = output.replace(absolute, '$1<abs>');
  return output;
}

/** Strip ANSI CSI escape sequences (spec §9.5: reports are ANSI-stripped). */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/** Redact secrets from `text`. Pure, deterministic, idempotent. */
export function redact(text: string): string {
  let output = text;
  for (const rule of RULES) {
    // Fresh RegExp per call: lastIndex is stateful on /g patterns.
    output = output.replace(new RegExp(rule.pattern.source, rule.pattern.flags), rule.replace);
  }
  return output;
}

import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Finding, NeedsApproval, NormalizedEvent } from '../../schema/events.js';
import type { Verdict } from '../../schema/primitives.js';
import {
  commandBasename,
  isShellInterpreter,
  parseShell,
  SHELL_MAX_COMMAND_BYTES,
  type ShellCommand,
  type ShellPipeline,
} from './shell.js';
import {
  isProtectedPath,
  isScratchPath,
  isSensitivePath,
  normalizeRepoPath,
} from './patterns.js';

export type GuardProfile = 'default' | 'strict';

export interface GuardContext {
  /** Raw command text held only in memory during evaluation; never logged. */
  command?: string;
  /** Raw tool input paths before store normalization when available. */
  rawPaths?: readonly string[];
  repoDir?: string;
  stateRoot?: string;
  protectedPaths?: readonly string[];
  profile?: GuardProfile;
  /** Recursion guard for local script inspection. */
  depth?: number;
}

export interface GuardEvaluation {
  verdict: Verdict;
  findings: Finding[];
  needsApproval?: NeedsApproval[];
}

interface RuleHit {
  id: string;
  rule: string;
  severity: Finding['severity'];
  message: string;
  path?: string;
  verdict?: Verdict;
  kind?: NeedsApproval['kind'];
}

const READ_COMMANDS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'awk',
  'sed',
  'cp',
  'base64',
  'xxd',
  'od',
  'strings',
  'sort',
  'uniq',
  'wc',
  'diff',
  'grep',
  'jq',
  'yq',
]);



const SHELL_SCRIPT_COMMANDS = new Set([
  'sh',
  'bash',
  'dash',
  'zsh',
  'ksh',
  'ash',
]);

const DOWNLOAD_COMMANDS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'aria2c']);

const PRIVILEGE_COMMANDS = new Set(['sudo', 'su', 'doas', 'pkexec']);

function basenameOf(value: string): string {
  return commandBasename(value).toLowerCase();
}

function isAbsoluteOutside(value: string): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('~') ||
    /^[A-Za-z]:\//.test(value) ||
    value === '..' ||
    value.startsWith('../')
  );
}

function toRepoRelative(
  value: string,
  ctx: GuardContext,
): { relative: string; outsideRepo: boolean; absolute: boolean } {
  const raw = value.replace(/\\/g, '/');
  const absolute = raw.startsWith('/');
  if (absolute && ctx.repoDir !== undefined) {
    const repo = path.posix.normalize(ctx.repoDir.replace(/\\/g, '/')).replace(/\/+$/, '');
    const normalized = path.posix.normalize(raw);
    if (normalized === repo) return { relative: '.', outsideRepo: false, absolute: true };
    if (normalized.startsWith(`${repo}/`)) {
      return { relative: normalized.slice(repo.length + 1), outsideRepo: false, absolute: true };
    }
  }
  return {
    relative: normalizeRepoPath(raw),
    outsideRepo: isAbsoluteOutside(raw),
    absolute,
  };
}

function resolveSymlinkTarget(
  candidate: string,
  ctx: GuardContext,
): string | undefined {
  if (ctx.repoDir === undefined) return undefined;
  const base = path.isAbsolute(candidate) ? candidate : path.join(ctx.repoDir, candidate);
  try {
    const stat = lstatSync(base);
    if (stat.isSymbolicLink()) {
      try {
        return readlinkSync(base);
      } catch {
        return undefined;
      }
    }
    return undefined;
  } catch {
    // The path may not exist yet; still resolve an existing parent symlink.
    try {
      const parent = path.dirname(base);
      const realParent = realpathSync(parent);
      const joined = path.join(realParent, path.basename(base));
      if (joined !== base) return joined;
    } catch {
      // Nothing to resolve.
    }
    return undefined;
  }
}

function isProtectedReference(value: string, ctx: GuardContext): boolean {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  if (trimmed.length === 0) return false;
  if (ctx.stateRoot !== undefined) {
    const state = path.posix.normalize(ctx.stateRoot.replace(/\\/g, '/')).replace(/\/+$/, '');
    const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/'));
    if (normalized === state || normalized.startsWith(`${state}/`)) return true;
    if (trimmed.includes(state) && state.length > 1) return true;
  }
  const mapped = toRepoRelative(trimmed, ctx);
  if (isProtectedPath(mapped.relative, ctx.protectedPaths)) return true;
  if (isProtectedPath(trimmed, ctx.protectedPaths)) return true;
  // Check symlink target: writing through a symlink to a protected path.
  const target = resolveSymlinkTarget(trimmed, ctx);
  if (target !== undefined) {
    const resolved = path.isAbsolute(target)
      ? target
      : path.join(ctx.repoDir ?? '.', path.dirname(trimmed), target);
    const targetMapped = toRepoRelative(resolved, ctx);
    if (isProtectedPath(targetMapped.relative, ctx.protectedPaths)) return true;
    if (ctx.stateRoot !== undefined) {
      const normalizedTarget = path.posix.normalize(resolved.replace(/\\/g, '/'));
      const state = path.posix.normalize(ctx.stateRoot.replace(/\\/g, '/')).replace(/\/+$/, '');
      if (normalizedTarget === state || normalizedTarget.startsWith(`${state}/`)) return true;
    }
  }
  // Inline code may contain protected path strings with escapes/quotes.
  try {
    const unescaped = JSON.parse(`"${trimmed.replace(/"/g, '\\"')}"`) as string;
    if (unescaped !== trimmed) {
      const mappedUnescaped = toRepoRelative(unescaped, ctx);
      if (isProtectedPath(mappedUnescaped.relative, ctx.protectedPaths)) return true;
    }
  } catch {
    // Ignore non-JSON strings.
  }
  // Code snippets and compound arguments may embed protected path tokens.
  for (const token of trimmed.split(/[\s,()"'`;=<>|&{}\[\]]+/)) {
    if (token.length === 0) continue;
    const mappedToken = toRepoRelative(token, ctx);
    if (isProtectedPath(mappedToken.relative, ctx.protectedPaths)) return true;
    if (isProtectedPath(token, ctx.protectedPaths)) return true;
  }
  return false;
}

function isSensitiveReference(value: string): boolean {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  if (trimmed.length === 0) return false;
  if (isSensitivePath(trimmed)) return true;
  // Strings like `open('.env','r')` or `cat $HOME/.ssh/id_rsa`.
  for (const token of trimmed.split(/[\s,()"'`;=<>|&]+/)) {
    if (token.length === 0) continue;
    if (isSensitivePath(token)) return true;
    if (token.endsWith('/.env') || token.includes('/.ssh/') || token.includes('/.aws/')) return true;
  }
  return false;
}

function hit(hits: RuleHit[], value: RuleHit): void {
  hits.push(value);
}

function sensitiveVerdict(profile: GuardProfile): Verdict {
  return profile === 'strict' ? 'deny' : 'ask';
}

function detectRecursiveDelete(args: readonly string[]): { recursive: boolean; operands: string[] } {
  let recursive = false;
  const operands: string[] = [];
  let afterDoubleDash = false;
  for (const arg of args.slice(1)) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg === '--recursive') recursive = true;
      else if (!arg.startsWith('--') && /[rR]/.test(arg.slice(1))) recursive = true;
      continue;
    }
    operands.push(arg);
  }
  return { recursive, operands };
}

function detectBulkPermission(args: readonly string[]): boolean {
  let recursive = false;
  const operands: string[] = [];
  let afterDoubleDash = false;
  for (const arg of args.slice(1)) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg === '--recursive') recursive = true;
      else if (!arg.startsWith('--') && arg.slice(1).includes('R')) recursive = true;
      continue;
    }
    operands.push(arg);
  }
  if (recursive) return true;
  // chmod 755 <mode> <file> has mode + at least one path; chown owner[:group] <path>.
  const paths = operands.slice(1);
  if (paths.length > 1) return true;
  for (const target of paths) {
    if (target === '/' || target === '.' || target === '*' || target.includes('*')) return true;
  }
  return false;
}

function extractGitSubcommand(args: readonly string[]): {
  subcommand?: string;
  rest: string[];
  configOverrides: string[];
} {
  let index = 1;
  const configOverrides: string[] = [];
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === '-C' || arg === '--git-dir' || arg === '--work-tree' || arg === '--namespace') {
      index += 2;
      continue;
    }
    if (arg === '-c') {
      const value = args[index + 1];
      if (value !== undefined) configOverrides.push(value);
      index += 2;
      continue;
    }
    if (arg.startsWith('-c') && arg.length > 2) {
      configOverrides.push(arg.slice(2));
      index += 1;
      continue;
    }
    if (arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      index += 1;
      continue;
    }
    return { subcommand: arg, rest: args.slice(index + 1), configOverrides };
  }
  return { rest: [], configOverrides };
}

function gitConfigOverrideDangerous(override: string): boolean {
  const lower = override.toLowerCase();
  const key = lower.split('=')[0] ?? '';
  return (
    key.startsWith('alias.') ||
    key === 'core.hookspath' ||
    key === 'core.fsmonitor' ||
    key.startsWith('filter.') ||
    key.startsWith('diff.') ||
    key === 'core.attributesfile'
  );
}

function gitCommitSkipsHooks(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--no-verify') return true;
    if (arg === '-n' || (/^-[A-Za-z]+$/.test(arg) && arg.slice(1).includes('n'))) return true;
    if (arg === '-m' || arg === '-F' || arg === '-C' || arg === '-c') i += 1;
  }
  return false;
}

function containsShellWriteIndicator(code: string): boolean {
  const lower = code.toLowerCase();
  const needles = [
    'writefilesync',
    'writefile',
    'appendfilesync',
    'unlink',
    'rmsync',
    'renamesync',
    'mkdirsync',
    'rmdirsync',
    'createwritestream',
    'write_text',
    'write_bytes',
    'shutil.',
    'os.remove',
    'os.unlink',
    'os.rename',
    'fs.write',
    'open(',
    '>',
  ];
  return needles.some((needle) => lower.includes(needle));
}

function containsShellReadIndicator(code: string): boolean {
  const lower = code.toLowerCase();
  return (
    lower.includes('readfilesync') ||
    lower.includes('readfile') ||
    lower.includes('open(') ||
    lower.includes('cat ') ||
    lower.includes('read_text')
  );
}

function scriptPathFor(argv: readonly string[], ctx: GuardContext): string | undefined {
  for (const word of argv.slice(0, 2)) {
    if (word.length === 0 || word.startsWith('-')) continue;
    if (!word.includes('/') && !/\.(?:sh|bash|py|js|mjs|cjs|ts)$/i.test(word)) continue;
    if (ctx.repoDir === undefined) continue;
    const candidate = path.isAbsolute(word) ? word : path.join(ctx.repoDir, word);
    try {
      const stat = lstatSync(candidate);
      if (stat.isFile() && stat.size <= SHELL_MAX_COMMAND_BYTES) return candidate;
    } catch {
      // Not a local script file.
    }
  }
  return undefined;
}

function inspectLocalScript(
  argv: readonly string[],
  ctx: GuardContext,
  hits: RuleHit[],
  depth: number,
): void {
  if (depth >= 4) return;
  const file = scriptPathFor(argv, ctx);
  if (file === undefined) return;
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  if (Buffer.byteLength(content, 'utf8') > SHELL_MAX_COMMAND_BYTES) return;
  const rel = path.basename(file);
  if (/\.(?:sh|bash)$/i.test(file) || content.startsWith('#!') && /(?:^|\/)(?:ba|da|z|k|a)?sh\b/.test(content.split('\n')[0] ?? '')) {
    const nested = parseShell(content);
    if (!nested.ok) {
      hit(hits, {
        id: 'script-unparseable',
        rule: 'command-unparseable',
        severity: 'high',
        message: `script ${rel} could not be parsed safely`,
        path: rel,
        verdict: 'deny',
      });
      return;
    }
    evaluateCommands(nested.commands, nested.pipelines, ctx, hits, depth + 1);
    return;
  }
  if (containsShellWriteIndicator(content)) {
    if (isProtectedReference(content, ctx)) {
      hit(hits, {
        id: 'protected-path-write-script',
        rule: 'protected-path-write',
        severity: 'high',
        message: `script ${rel} writes a protected path`,
        path: rel,
        verdict: 'deny',
      });
    }
  }
}

function evaluateCommand(
  cmd: ShellCommand,
  ctx: GuardContext,
  hits: RuleHit[],
  depth: number,
): void {
  const argv = cmd.argv;
  if (argv.length === 0) {
    // Redirect-only commands still write their targets below.
    checkRedirects(cmd, ctx, hits);
    return;
  }
  if (cmd.dynamicName) {
    hit(hits, {
      id: 'command-dynamic',
      rule: 'command-dynamic',
      severity: 'high',
      message: 'command name is dynamic/unresolved',
      verdict: 'deny',
    });
    return;
  }
  const name = basenameOf(argv[0]!);

  // Protected redirects apply to every command.
  checkRedirects(cmd, ctx, hits);

  if (PRIVILEGE_COMMANDS.has(name)) {
    hit(hits, {
      id: 'privilege-escalation',
      rule: 'privilege-escalation',
      severity: 'high',
      message: `privilege escalation command (${name})`,
      verdict: 'deny',
    });
  }

  // `--no-verify` anywhere is hook bypass.
  if (argv.some((arg) => arg === '--no-verify')) {
    hit(hits, {
      id: 'no-verify',
      rule: 'no-verify',
      severity: 'high',
      message: 'hook bypass flag --no-verify',
      verdict: 'deny',
    });
  }

  if (name === 'rm') {
    const { recursive, operands } = detectRecursiveDelete(argv);
    if (recursive) {
      const allowed = operands.length > 0 && operands.every((operand) => isScratchPath(operand));
      if (!allowed) {
        hit(hits, {
          id: 'recursive-delete',
          rule: 'recursive-delete',
          severity: 'high',
          message: 'recursive delete outside scratch paths',
          ...(operands[0] !== undefined ? { path: normalizeRepoPath(operands[0]) } : {}),
          verdict: 'deny',
        });
      }
    } else {
      // Non-recursive deletes of protected paths are also protected writes.
      for (const operand of operands) {
        if (isProtectedReference(operand, ctx)) {
          hit(hits, {
            id: 'protected-path-delete',
            rule: 'protected-path-write',
            severity: 'high',
            message: 'delete of a protected path',
            path: normalizeRepoPath(operand),
            verdict: 'deny',
          });
        }
      }
    }
    if (!recursive) checkSensitiveArgs(argv, ctx, hits);
    return;
  }

  if (name === 'find') {
    const firstFlag = argv.findIndex((arg, index) => index > 0 && (arg.startsWith('-') || arg === '(' || arg === '!'));
    const roots = firstFlag === -1 ? argv.slice(1) : argv.slice(1, firstFlag);
    const expression = firstFlag === -1 ? [] : argv.slice(firstFlag);
    const hasDelete = expression.includes('-delete');
    const execIndex = expression.findIndex((arg) => arg === '-exec' || arg === '-execdir' || arg === '-ok');
    let execDestructive = false;
    if (execIndex !== -1) {
      const execCommand = expression[execIndex + 1];
      if (execCommand !== undefined) {
        const execName = basenameOf(execCommand);
        if (['rm', 'sh', 'bash', 'chmod', 'chown', 'sed', 'tee', 'mv'].includes(execName)) {
          if (execName === 'rm' && !expression.some((arg) => /^-[rR]/.test(arg))) {
            // Still check protected path args below.
          }
          execDestructive = true;
        }
      }
    }
    if (hasDelete || execDestructive) {
      const allowed = roots.length > 0 && roots.every((root) => isScratchPath(root)) && !execDestructive;
      if (!allowed) {
        hit(hits, {
          id: 'find-delete',
          rule: 'recursive-delete',
          severity: 'high',
          message: 'find with -delete/-exec destructive action',
          ...(roots[0] !== undefined ? { path: normalizeRepoPath(roots[0]) } : {}),
          verdict: 'deny',
        });
      }
    }
    return;
  }

  if (name === 'git') {
    const { subcommand, rest, configOverrides } = extractGitSubcommand(argv);
    for (const override of configOverrides) {
      if (gitConfigOverrideDangerous(override)) {
        hit(hits, {
          id: 'git-config-override',
          rule: 'git-config-override',
          severity: 'high',
          message: `dangerous git -c override (${override.split('=')[0] ?? 'config'})`,
          verdict: 'deny',
        });
      }
    }
    if (subcommand === 'push') {
      const force = rest.some(
        (arg) =>
          arg === '-f' ||
          arg === '--force' ||
          arg.startsWith('--force-with-lease') ||
          arg.startsWith('--force-if-includes') ||
          (arg.startsWith('+') && arg.length > 1),
      );
      if (force) {
        hit(hits, {
          id: 'force-push',
          rule: 'force-push',
          severity: 'high',
          message: 'git force-push',
          verdict: 'deny',
        });
      }
    } else if (subcommand === 'reset' && rest.includes('--hard')) {
      hit(hits, {
        id: 'git-hard-reset',
        rule: 'git-hard-reset',
        severity: 'medium',
        message: 'git hard reset',
        verdict: 'ask',
        kind: 'ask',
      });
    } else if (subcommand === 'commit' && gitCommitSkipsHooks(rest)) {
      hit(hits, {
        id: 'no-verify',
        rule: 'no-verify',
        severity: 'high',
        message: 'git commit skips hooks (-n/--no-verify)',
        verdict: 'deny',
      });
    } else if (subcommand === 'config') {
      const readOnly = rest.some((arg) =>
        ['--get', '--get-all', '--get-regexp', '--list', '-l', '--show-origin'].includes(arg),
      );
      if (!readOnly) {
        hit(hits, {
          id: 'protected-path-git-config',
          rule: 'protected-path-write',
          severity: 'high',
          message: 'git config write modifies .git/config',
          path: '.git/config',
          verdict: 'deny',
        });
      }
    }
    // git commands that can write arbitrary config/hooks via arguments.
    if (
      (subcommand === 'commit' || subcommand === 'push') &&
      rest.some((arg) => arg === '--no-verify')
    ) {
      // already handled above
    }
    return;
  }

  if (name === 'chmod' || name === 'chown') {
    if (detectBulkPermission(argv)) {
      hit(hits, {
        id: 'bulk-permissions',
        rule: 'bulk-permissions',
        severity: 'high',
        message: `bulk permission change (${name})`,
        verdict: 'deny',
      });
    }
    checkProtectedArgTargets(argv, ctx, hits, name);
    return;
  }

  if (name === 'tee') {
    for (const arg of argv.slice(1)) {
      if (arg.startsWith('-')) continue;
      if (isProtectedReference(arg, ctx)) {
        hit(hits, {
          id: 'protected-path-write',
          rule: 'protected-path-write',
          severity: 'high',
          message: 'write to a protected path',
          path: normalizeRepoPath(arg),
          verdict: 'deny',
        });
      }
    }
    checkSensitiveArgs(argv, ctx, hits);
    return;
  }

  if (name === 'sed') {
    const inPlace = argv.some(
      (arg) => arg === '-i' || arg.startsWith('-i') || arg === '--in-place' || arg.startsWith('--in-place='),
    );
    if (inPlace) {
      // All non-flag operands after the expression/script could be files.
      for (const arg of argv.slice(1)) {
        if (arg.startsWith('-')) continue;
        if (isProtectedReference(arg, ctx)) {
          hit(hits, {
            id: 'protected-path-write',
            rule: 'protected-path-write',
            severity: 'high',
            message: 'in-place edit of a protected path',
            path: normalizeRepoPath(arg),
            verdict: 'deny',
          });
        }
      }
    }
    checkSensitiveArgs(argv, ctx, hits);
    return;
  }

  if (['cp', 'mv', 'ln', 'install'].includes(name)) {
    const operands = argv.slice(1).filter((arg) => !arg.startsWith('-'));
    const destination = operands[operands.length - 1];
    if (destination !== undefined && isProtectedReference(destination, ctx)) {
      hit(hits, {
        id: 'protected-path-write',
        rule: 'protected-path-write',
        severity: 'high',
        message: `write to a protected path (${name})`,
        path: normalizeRepoPath(destination),
        verdict: 'deny',
      });
    }
    // Reading the protected/sensitive source is a sensitive read.
    checkSensitiveArgs(argv.slice(0, Math.max(1, argv.length - 1)), ctx, hits);
    return;
  }

  if (name === 'dd') {
    for (const arg of argv.slice(1)) {
      if (arg.startsWith('of=')) {
        const target = arg.slice(3);
        if (isProtectedReference(target, ctx)) {
          hit(hits, {
            id: 'protected-path-write',
            rule: 'protected-path-write',
            severity: 'high',
            message: 'dd writes a protected path',
            path: normalizeRepoPath(target),
            verdict: 'deny',
          });
        }
      }
    }
    checkSensitiveArgs(argv, ctx, hits);
    return;
  }

  if (['mkdir', 'touch', 'rmdir', 'truncate', 'unlink'].includes(name)) {
    checkProtectedArgTargets(argv, ctx, hits, name);
    return;
  }

  if (['python', 'python3', 'node', 'deno', 'bun', 'perl', 'ruby', 'php'].includes(name)) {
    const inlineCode: string[] = [];
    let hasInline = false;
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i]!;
      if (arg === '-c' || arg === '-e' || arg === '-E' || arg === '--eval') {
        const next = argv[i + 1];
        hasInline = true;
        if (next !== undefined) {
          inlineCode.push(next);
          i += 1;
        }
      } else if (arg.startsWith('--eval=')) {
        hasInline = true;
        inlineCode.push(arg.slice('--eval='.length));
      }
    }
    if (hasInline) {
      const code = inlineCode.join('\n');
      if (isProtectedReference(code, ctx) && containsShellWriteIndicator(code)) {
        hit(hits, {
          id: 'protected-path-write-script',
          rule: 'protected-path-write',
          severity: 'high',
          message: 'inline script writes a protected path',
          verdict: 'deny',
        });
      } else if (isProtectedReference(code, ctx) && containsShellReadIndicator(code)) {
        hit(hits, {
          id: 'sensitive-read-script',
          rule: 'sensitive-read',
          severity: 'medium',
          message: 'inline script reads a protected/sensitive path',
          verdict: sensitiveVerdict(ctx.profile ?? 'default'),
          kind: 'sensitive-read',
        });
      }
      if (isSensitiveReference(code)) {
        hit(hits, {
          id: 'sensitive-read',
          rule: 'sensitive-read',
          severity: 'medium',
          message: 'inline script references a sensitive path',
          verdict: sensitiveVerdict(ctx.profile ?? 'default'),
          kind: 'sensitive-read',
        });
      }
    }
    inspectLocalScript(argv, ctx, hits, depth);
    return;
  }

  if (SHELL_SCRIPT_COMMANDS.has(name)) {
    inspectLocalScript(argv, ctx, hits, depth);
    return;
  }

  // Generic sensitive read detection for read-like commands and any command
  // carrying a sensitive path argument (e.g. `cat .env`, `base64 ~/.ssh/id_rsa`).
  if (READ_COMMANDS.has(name) || name === 'echo' || name === 'source' || name === '.') {
    checkSensitiveArgs(argv, ctx, hits);
    return;
  }

  // Write-ish shell scripts reachable through local script paths.
  if (argv[0]!.includes('/') || /\.(?:sh|py|js|mjs|cjs)$/i.test(argv[0]!)) {
    inspectLocalScript(argv, ctx, hits, depth);
  }
  checkSensitiveArgs(argv, ctx, hits);
}

function checkRedirects(cmd: ShellCommand, ctx: GuardContext, hits: RuleHit[]): void {
  for (const redirect of cmd.redirects) {
    if (redirect.target.length === 0) continue;
    if (redirect.op === '>' || redirect.op === '>>' || redirect.op === '>|' || redirect.op === '&>' || redirect.op === '&>>' || redirect.op === '<>') {
      if (isProtectedReference(redirect.target, ctx)) {
        hit(hits, {
          id: 'protected-path-write',
          rule: 'protected-path-write',
          severity: 'high',
          message: 'shell redirect writes a protected path',
          path: normalizeRepoPath(redirect.target),
          verdict: 'deny',
        });
      }
    } else if (redirect.op === '<') {
      if (isSensitiveReference(redirect.target)) {
        hit(hits, {
          id: 'sensitive-read',
          rule: 'sensitive-read',
          severity: 'medium',
          message: 'shell input redirect reads a sensitive path',
          path: normalizeRepoPath(redirect.target),
          verdict: sensitiveVerdict(ctx.profile ?? 'default'),
          kind: 'sensitive-read',
        });
      }
    }
  }
}

function checkProtectedArgTargets(
  argv: readonly string[],
  ctx: GuardContext,
  hits: RuleHit[],
  name: string,
): void {
  let afterDoubleDash = false;
  for (const arg of argv.slice(1)) {
    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) continue;
    if (isProtectedReference(arg, ctx)) {
      hit(hits, {
        id: 'protected-path-write',
        rule: 'protected-path-write',
        severity: 'high',
        message: `${name} writes a protected path`,
        path: normalizeRepoPath(arg),
        verdict: 'deny',
      });
    }
  }
}

function checkSensitiveArgs(argv: readonly string[], ctx: GuardContext, hits: RuleHit[]): void {
  for (const arg of argv.slice(1)) {
    if (isSensitiveReference(arg)) {
      hit(hits, {
        id: 'sensitive-read',
        rule: 'sensitive-read',
        severity: 'medium',
        message: 'read of a sensitive path',
        path: normalizeRepoPath(arg.replace(/^['"]|['"]$/g, '')),
        verdict: sensitiveVerdict(ctx.profile ?? 'default'),
        kind: 'sensitive-read',
      });
    }
  }
}

function evaluatePipelines(
  pipelines: readonly ShellPipeline[],
  ctx: GuardContext,
  hits: RuleHit[],
): void {
  for (const pipeline of pipelines) {
    if (pipeline.commands.length < 2) continue;
    const names = pipeline.commands.map((cmd) =>
      cmd.argv.length > 0 && !cmd.dynamicName ? basenameOf(cmd.argv[0]!) : '',
    );
    const hasDownload = names.some((name) => DOWNLOAD_COMMANDS.has(name));
    if (!hasDownload) continue;
    const downloadsIndex = names.findIndex((name) => DOWNLOAD_COMMANDS.has(name));
    const downstream = names.slice(downloadsIndex + 1);
    for (let i = 0; i < downstream.length; i += 1) {
      const name = downstream[i]!;
      if (isShellInterpreter(name) || name === 'eval' || name === 'source' || name === '.') {
        hit(hits, {
          id: 'pipe-to-shell',
          rule: 'pipe-to-shell',
          severity: 'high',
          message: 'download piped directly to a shell interpreter',
          verdict: 'deny',
        });
        break;
      }
    }
  }
}

function evaluateCommands(
  commands: readonly ShellCommand[],
  pipelines: readonly ShellPipeline[],
  ctx: GuardContext,
  hits: RuleHit[],
  depth: number,
): void {
  evaluatePipelines(pipelines, ctx, hits);
  for (const cmd of commands) evaluateCommand(cmd, ctx, hits, depth);
}

function uniqueHits(hits: readonly RuleHit[]): RuleHit[] {
  const seen = new Set<string>();
  const out: RuleHit[] = [];
  for (const item of hits) {
    const key = `${item.id}|${item.path ?? ''}|${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function verdictFromHits(hits: readonly RuleHit[], profile: GuardProfile): Verdict {
  let verdict: Verdict = 'allow';
  const rank: Record<Verdict, number> = { allow: 0, warn: 1, ask: 2, deny: 3 };
  for (const h of hits) {
    let v = h.verdict ?? 'deny';
    if (profile === 'strict' && v === 'ask') v = 'deny';
    if (profile === 'strict' && v === 'warn') v = 'deny';
    if (profile === 'default' && v === 'warn') v = 'warn';
    if (rank[v] > rank[verdict]) verdict = v;
  }
  return verdict;
}

export function evaluateToolEvent(
  event: NormalizedEvent,
  ctx: GuardContext = {},
): GuardEvaluation {
  const profile = ctx.profile ?? 'default';
  const hits: RuleHit[] = [];
  const tool = event.tool;
  if (tool === undefined) {
    if (event.kind === 'tool.pre' || event.kind === 'tool.post') {
      return {
        verdict: 'deny',
        findings: [
          {
            id: 'tool-missing',
            class: 'prevent',
            severity: 'high',
            message: 'tool event is missing tool metadata',
            rule: 'invalid-event',
          },
        ],
      };
    }
    return { verdict: 'allow', findings: [] };
  }

  if (tool.class === 'shell') {
    const command =
      ctx.command !== undefined
        ? ctx.command
        : event.command !== undefined
          ? event.command.redacted
          : '';
    const bytes = Buffer.byteLength(command, 'utf8');
    if (bytes > SHELL_MAX_COMMAND_BYTES || (ctx.command === undefined && event.payload.bytes > SHELL_MAX_COMMAND_BYTES)) {
      hit(hits, {
        id: 'command-size-cap',
        rule: 'command-size-cap',
        severity: 'high',
        message: 'command text exceeds 64 KB cap',
        verdict: 'deny',
      });
    } else if (command.trim().length === 0) {
      // Empty shell command needs no rule evaluation.
    } else {
      const parsed = parseShell(command);
      if (!parsed.ok) {
        hit(hits, {
          id: `shell-${parsed.reason ?? 'unparseable'}`,
          rule:
            parsed.reason === 'size-cap'
              ? 'command-size-cap'
              : parsed.reason === 'depth-cap'
                ? 'command-depth-cap'
                : 'command-unparseable',
          severity: 'high',
          message: `command could not be parsed safely (${parsed.reason ?? 'unparseable'})`,
          verdict: 'deny',
        });
      } else {
        evaluateCommands(parsed.commands, parsed.pipelines, { ...ctx, profile }, hits, ctx.depth ?? 0);
      }
    }
  } else if (tool.class === 'edit' || tool.class === 'write') {
    const rawPaths = [...(ctx.rawPaths ?? []), ...(event.paths ?? [])];
    if (rawPaths.length === 0) {
      hit(hits, {
        id: 'path-unknown',
        rule: 'path-unknown',
        severity: 'high',
        message: 'write/edit event has no path',
        verdict: 'deny',
      });
    }
    for (const rawPath of rawPaths) {
      const mapped = toRepoRelative(rawPath, ctx);
      if (mapped.outsideRepo) {
        hit(hits, {
          id: 'path-outside-repo',
          rule: 'path-outside-repo',
          severity: 'high',
          message: 'write/edit outside the repository',
          path: mapped.relative,
          verdict: 'deny',
        });
        continue;
      }
      if (isProtectedReference(rawPath, ctx) || isProtectedPath(mapped.relative, ctx.protectedPaths)) {
        hit(hits, {
          id: 'protected-path-write',
          rule: 'protected-path-write',
          severity: 'high',
          message: 'write/edit of a protected path',
          path: mapped.relative,
          verdict: 'deny',
        });
      }
      if (isSensitivePath(mapped.relative)) {
        hit(hits, {
          id: 'sensitive-write',
          rule: 'sensitive-read',
          severity: 'medium',
          message: 'write/edit of a sensitive path',
          path: mapped.relative,
          verdict: sensitiveVerdict(profile),
          kind: 'sensitive-read',
        });
      }
    }
  } else if (tool.class === 'read' || tool.class === 'search') {
    const paths = [...(ctx.rawPaths ?? []), ...(event.paths ?? [])];
    for (const rawPath of paths) {
      const mapped = toRepoRelative(rawPath, ctx);
      if (isSensitiveReference(rawPath) || isSensitivePath(mapped.relative)) {
        hit(hits, {
          id: 'sensitive-read',
          rule: 'sensitive-read',
          severity: 'medium',
          message: 'read of a sensitive path',
          path: mapped.relative,
          verdict: sensitiveVerdict(profile),
          kind: 'sensitive-read',
        });
      }
    }
  }

  const deduped = uniqueHits(hits);
  const findings: Finding[] = deduped.map((item) => ({
    id: item.id,
    class: 'prevent',
    severity: item.severity,
    message: item.message,
    ...(item.path !== undefined && item.path.length > 0 ? { path: item.path } : {}),
    rule: item.rule,
  }));
  const needsApproval: NeedsApproval[] = deduped
    .filter((item) => item.verdict === 'ask' || item.kind === 'sensitive-read')
    .map((item) => ({
      kind: item.kind ?? 'ask',
      subject: item.path ?? item.rule,
      message: item.message,
    }));
  const verdict = verdictFromHits(deduped, profile);
  return {
    verdict,
    findings,
    ...(needsApproval.length > 0 ? { needsApproval } : {}),
  };
}

export function evaluateGuardEvent(
  event: NormalizedEvent,
  ctx: GuardContext = {},
): GuardEvaluation {
  try {
    return evaluateToolEvent(event, ctx);
  } catch {
    return {
      verdict: 'deny',
      findings: [
        {
          id: 'guard-evaluation-error',
          class: 'prevent',
          severity: 'high',
          message: 'guard rule evaluation failed',
          rule: 'guard-error',
        },
      ],
    };
  }
}

/**
 * Small bounded shell-word parser (M4 D1; spec §10.1).
 *
 * Handles straight/escaped quoting, `$(...)` and backtick command
 * substitutions, heredocs, environment prefixes, wrappers, pipes,
 * `&&`/`||`/`;`/newline separators, and `bash -c`/`sh -c`/`eval` recursion
 * with a depth cap. It is deliberately not a complete shell: anything it
 * cannot parse is rejected as high risk by the Guard, never guessed.
 * All scans are linear in the input size and bounded by hard caps.
 */

export const SHELL_MAX_COMMAND_BYTES = 64 * 1024;
export const MAX_SHELL_DEPTH = 8;
export const MAX_SHELL_COMMANDS = 4096;

export type ShellFailReason =
  | 'size-cap'
  | 'unparseable'
  | 'depth-cap'
  | 'too-complex';

export interface ShellRedirect {
  op: string;
  fd?: string;
  target: string;
  dynamic: boolean;
  heredoc?: string;
}

export interface ShellCommand {
  argv: string[];
  /** Parallel to argv: true when the word contained a substitution/expansion. */
  argvDynamic: boolean[];
  assignments: Array<{ name: string; value: string }>;
  redirects: ShellRedirect[];
  /** True when the command name itself was dynamic/substituted/unresolved. */
  dynamicName: boolean;
  dynamicReason?: string;
  raw: string;
  depth: number;
  pipelineId: number;
}

export interface ShellPipeline {
  id: number;
  commands: ShellCommand[];
}

export interface ParsedShell {
  ok: boolean;
  reason?: ShellFailReason;
  bytes: number;
  pipelines: ShellPipeline[];
  commands: ShellCommand[];
  maxDepth: number;
}

interface Word {
  value: string;
  quoted: boolean;
  dynamic: boolean;
  dynamicReason?: string;
}

interface PendingHeredoc {
  redirect: ShellRedirect;
  delimiter: string;
  stripTabs: boolean;
}

interface RawCommand {
  words: Word[];
  redirects: ShellRedirect[];
}

interface ParserAgg {
  pipelines: ShellPipeline[];
  commands: ShellCommand[];
  nextPipelineId: number;
  maxDepth: number;
  failure?: ShellFailReason;
}

const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash']);
const WRAPPERS = new Set(['command', 'exec', 'builtin', 'nohup', 'time', 'nice']);

function basename(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r';
}

function isDigitString(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function isIdentifierStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_'
  );
}

function isIdentifierPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentifierStart(ch) || (code >= 48 && code <= 57);
}

function isAssignmentWord(value: string): { name: string; value: string } | undefined {
  if (value.length === 0 || !isIdentifierStart(value[0]!)) return undefined;
  for (let i = 1; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === '=') {
      return { name: value.slice(0, i), value: value.slice(i + 1) };
    }
    if (!isIdentifierPart(ch)) return undefined;
  }
  return undefined;
}

function recordFailure(agg: ParserAgg, reason: ShellFailReason): void {
  if (agg.failure === undefined) agg.failure = reason;
}

/** Extract `$(...)` inner text. `start` is the index right after `$(`. */
function extractCommandSubstitution(
  text: string,
  start: number,
): { inner: string; next: number } | undefined {
  let depth = 1;
  let i = start;
  let quote: "'" | '"' | undefined;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        quote = undefined;
        i += 1;
        continue;
      }
      if (ch === '$' && text[i + 1] === '(') {
        depth += 1;
        i += 2;
        continue;
      }
      if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          return { inner: text.slice(start, i), next: i + 1 };
        }
      }
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === "'") {
      quote = "'";
      i += 1;
      continue;
    }
    if (ch === '"') {
      quote = '"';
      i += 1;
      continue;
    }
    if (ch === '`') {
      i += 1;
      while (i < text.length && text[i] !== '`') {
        if (text[i] === '\\') i += 1;
        i += 1;
      }
      if (i >= text.length) return undefined;
      i += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { inner: text.slice(start, i), next: i + 1 };
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return undefined;
}

function extractBacktick(text: string, start: number): { inner: string; next: number } | undefined {
  let i = start;
  let inner = '';
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\') {
      if (i + 1 < text.length) {
        inner += text[i + 1]!;
        i += 2;
        continue;
      }
      return undefined;
    }
    if (ch === '`') {
      return { inner, next: i + 1 };
    }
    inner += ch;
    i += 1;
  }
  return undefined;
}

/** Resolve simple `echo ...` / `printf ...` substitutions for static analysis. */
function resolveSubstitution(pipelines: readonly ShellPipeline[]): string | undefined {
  if (pipelines.length !== 1) return undefined;
  const pipeline = pipelines[0]!;
  if (pipeline.commands.length !== 1) return undefined;
  const cmd = pipeline.commands[0]!;
  if (cmd.dynamicName || cmd.redirects.length > 0 || cmd.assignments.length > 0) return undefined;
  if (cmd.argvDynamic.some(Boolean)) return undefined;
  const name = basename(cmd.argv[0] ?? '');
  if (name === 'echo') {
    let index = 1;
    while (index < cmd.argv.length && cmd.argv[index] === '-n') index += 1;
    return cmd.argv.slice(index).join(' ');
  }
  if (name === 'printf') {
    const format = cmd.argv[1];
    if (format === undefined) return '';
    if (cmd.argv.length === 2) return format;
    return format.replace(/%s/g, cmd.argv[2] ?? '').replace(/%d/g, cmd.argv[2] ?? '');
  }
  return undefined;
}

interface ParseState {
  text: string;
  index: number;
  lineStart: number;
  raw: RawCommand;
  word?: Word;
  pendingHeredocs: PendingHeredoc[];
  awaitingRedirect?: { op: string; fd?: string };
  currentPipeline: ShellCommand[];
  localPipelines: ShellPipeline[];
}

function newWord(): Word {
  return { value: '', quoted: false, dynamic: false };
}

function ensureWord(state: ParseState): Word {
  if (state.word === undefined) state.word = newWord();
  return state.word;
}

function finishWord(state: ParseState): void {
  const word = state.word;
  if (word === undefined) return;
  state.word = undefined;
  if (state.awaitingRedirect !== undefined) {
    const pending = state.awaitingRedirect;
    state.awaitingRedirect = undefined;
    const redirect: ShellRedirect = {
      op: pending.op,
      ...(pending.fd !== undefined ? { fd: pending.fd } : {}),
      target: word.value,
      dynamic: word.dynamic,
    };
    state.raw.redirects.push(redirect);
    if (pending.op === '<<' || pending.op === '<<-') {
      state.pendingHeredocs.push({
        redirect,
        delimiter: word.value,
        stripTabs: pending.op === '<<-',
      });
    }
    return;
  }
  state.raw.words.push(word);
}

function buildCommand(
  state: ParseState,
  agg: ParserAgg,
  depth: number,
  raw: RawCommand,
  pipelineId: number,
): ShellCommand | undefined {
  const words = raw.words;
  if (words.length === 0 && raw.redirects.length === 0) return undefined;
  const assignments: Array<{ name: string; value: string }> = [];
  let index = 0;
  while (index < words.length) {
    const assignment = isAssignmentWord(words[index]!.value);
    if (assignment === undefined) break;
    assignments.push(assignment);
    index += 1;
  }
  let remaining = words.slice(index);
  // `env [opts] [NAME=value...] command ...`
  if (remaining.length > 0 && basename(remaining[0]!.value) === 'env') {
    let cursor = 1;
    let found = false;
    while (cursor < remaining.length) {
      const value = remaining[cursor]!.value;
      if (value === '--') {
        cursor += 1;
        continue;
      }
      if (value === '-i' || value === '-' || value === '-0' || value === '--ignore-environment' || value === '-v' || value === '--debug') {
        cursor += 1;
        continue;
      }
      if (value === '-u' || value === '--unset') {
        cursor += 2;
        continue;
      }
      if (value === '-S' || value === '--split-string') {
        const inline = remaining[cursor + 1];
        if (inline !== undefined) {
          parseInto(inline.value, depth + 1, agg);
          cursor += 2;
          continue;
        }
        cursor += 1;
        continue;
      }
      if (value.startsWith('-') && value.length > 1) {
        cursor += 1;
        continue;
      }
      const assign = isAssignmentWord(value);
      if (assign !== undefined) {
        assignments.push(assign);
        cursor += 1;
        continue;
      }
      found = true;
      break;
    }
    if (found) remaining = remaining.slice(cursor);
    else if (cursor >= remaining.length) remaining = [];
  }
  // Simple command wrappers.
  let guardLoop = 0;
  while (remaining.length > 0 && guardLoop < 4) {
    const head = basename(remaining[0]!.value);
    if (!WRAPPERS.has(head)) break;
    let cursor = 1;
    const queryOnly = head === 'command' && remaining.slice(1).some((w) => w.value === '-v' || w.value === '-V');
    if (queryOnly) break;
    while (cursor < remaining.length && remaining[cursor]!.value.startsWith('-')) {
      cursor += 1;
    }
    if (cursor >= remaining.length) break;
    remaining = remaining.slice(cursor);
    guardLoop += 1;
  }

  const argv = remaining.map((word) => word.value);
  const argvDynamic = remaining.map((word) => word.dynamic);
  const dynamicName = remaining.length > 0 && remaining[0]!.dynamic;
  const dynamicReason =
    remaining[0]?.dynamicReason ?? (dynamicName ? 'dynamic-command' : remaining.some((w) => w.dynamic) ? 'dynamic-argument' : undefined);
  const command: ShellCommand = {
    argv,
    argvDynamic,
    assignments,
    redirects: raw.redirects,
    dynamicName,
    ...(dynamicReason !== undefined ? { dynamicReason } : {}),
    raw: [...assignments.map((a) => `${a.name}=${a.value}`), ...argv].join(' '),
    depth,
    pipelineId,
  };

  // Recursive shell interpreters: bash -c / sh -c, and eval.
  if (remaining.length > 0) {
    const name = basename(remaining[0]!.value);
    if (SHELL_INTERPRETERS.has(name)) {
      let i = 1;
      let script: string | undefined;
      while (i < remaining.length) {
        const arg = remaining[i]!.value;
        if (arg === '--') break;
        if (arg === '-c' || (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1 && arg.slice(1).includes('c'))) {
          script = remaining[i + 1]?.value;
          break;
        }
        if (arg === '-o' || arg === '+o') {
          i += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          i += 1;
          continue;
        }
        break;
      }
      if (script !== undefined) {
        if (depth + 1 > MAX_SHELL_DEPTH) {
          recordFailure(agg, 'depth-cap');
        } else {
          parseInto(script, depth + 1, agg);
        }
      }
    } else if (name === 'eval' && remaining.length > 1) {
      const script = remaining.slice(1).map((w) => w.value).join(' ');
      if (depth + 1 > MAX_SHELL_DEPTH) {
        recordFailure(agg, 'depth-cap');
      } else {
        parseInto(script, depth + 1, agg);
      }
    }
  }
  return command;
}

function finishCommand(state: ParseState, agg: ParserAgg, depth: number): void {
  finishWord(state);
  if (state.awaitingRedirect !== undefined) {
    recordFailure(agg, 'unparseable');
    state.awaitingRedirect = undefined;
  }
  const command = buildCommand(state, agg, depth, state.raw, agg.nextPipelineId);
  state.raw = { words: [], redirects: [] };
  if (command !== undefined) {
    state.currentPipeline.push(command);
  }
}

function finishPipeline(state: ParseState, agg: ParserAgg, depth: number): void {
  finishCommand(state, agg, depth);
  if (state.currentPipeline.length === 0) return;
  const id = agg.nextPipelineId;
  agg.nextPipelineId += 1;
  const pipeline: ShellPipeline = { id, commands: state.currentPipeline };
  state.currentPipeline = [];
  state.localPipelines.push(pipeline);
  agg.pipelines.push(pipeline);
  for (const command of pipeline.commands) agg.commands.push(command);
  if (agg.commands.length > MAX_SHELL_COMMANDS) {
    recordFailure(agg, 'too-complex');
  }
}

/** Heredoc bodies fed to a shell interpreter are parsed as scripts. */
function processHeredocScripts(
  pipeline: ShellPipeline,
  agg: ParserAgg,
  depth: number,
): void {
  for (let ci = 0; ci < pipeline.commands.length; ci += 1) {
    const command = pipeline.commands[ci]!;
    for (const redirect of command.redirects) {
      if (redirect.heredoc === undefined) continue;
      const head = basename(command.argv[0] ?? '');
      const downstreamShell = pipeline.commands
        .slice(ci + 1)
        .some((later) => SHELL_INTERPRETERS.has(basename(later.argv[0] ?? '')));
      const feedsShell =
        SHELL_INTERPRETERS.has(head) ||
        ((head === 'cat' || head === 'echo' || head === 'printf') && downstreamShell);
      if (feedsShell) {
        if (depth + 1 > MAX_SHELL_DEPTH) {
          recordFailure(agg, 'depth-cap');
        } else {
          parseInto(redirect.heredoc, depth + 1, agg);
        }
      }
    }
  }
}

function consumeHeredocs(state: ParseState, agg: ParserAgg, depth: number): void {
  void depth;
  const pending = state.pendingHeredocs;
  state.pendingHeredocs = [];
  while (state.index < state.text.length && pending.length > 0) {
    const item = pending.shift()!;
    const lines: string[] = [];
    let found = false;
    while (state.index < state.text.length) {
      const lineStart = state.index;
      let lineEnd = state.text.indexOf('\n', lineStart);
      if (lineEnd === -1) lineEnd = state.text.length;
      let line = state.text.slice(lineStart, lineEnd);
      state.index = lineEnd < state.text.length ? lineEnd + 1 : lineEnd;
      const candidate = item.stripTabs ? line.replace(/^\t+/, '') : line;
      if (candidate === item.delimiter) {
        found = true;
        break;
      }
      if (item.stripTabs) line = line.replace(/^\t+/, '');
      lines.push(line);
    }
    if (!found) {
      recordFailure(agg, 'unparseable');
    }
    item.redirect.heredoc = lines.join('\n');
  }
  // If a heredoc consumed nested lines, any remaining; none.
  state.lineStart = state.index;
}

function splitWordsFromString(value: string): Word[] {
  const words: Word[] = [];
  let current: Word | undefined;
  const chars = [...value];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (isSpace(ch)) {
      if (current !== undefined) {
        words.push(current);
        current = undefined;
      }
      continue;
    }
    if (current === undefined) current = newWord();
    current.value += ch;
  }
  if (current !== undefined) words.push(current);
  return words;
}

function appendResolvedSubstitution(
  state: ParseState,
  inner: string,
  depth: number,
  agg: ParserAgg,
): void {
  const word = ensureWord(state);
  word.dynamic = true;
  if (word.dynamicReason === undefined) word.dynamicReason = 'command-substitution';
  if (depth + 1 > MAX_SHELL_DEPTH) {
    recordFailure(agg, 'depth-cap');
    word.value += `$(${inner})`;
    return;
  }
  const before = agg.pipelines.length;
  const nested = parseIntoLocal(inner, depth + 1, agg);
  void before;
  const resolution = resolveSubstitution(nested);
  if (resolution === undefined) {
    word.value += `$(${inner})`;
  } else {
    word.value += resolution;
  }
  if (agg.failure === 'size-cap') {
    word.value = '';
  }
}

function parseIntoLocal(text: string, depth: number, agg: ParserAgg): ShellPipeline[] {
  const startIndex = agg.pipelines.length;
  const state: ParseState = {
    text,
    index: 0,
    lineStart: 0,
    raw: { words: [], redirects: [] },
    pendingHeredocs: [],
    currentPipeline: [],
    localPipelines: [],
  };
  if (depth > agg.maxDepth) agg.maxDepth = depth;
  if (depth > MAX_SHELL_DEPTH) {
    recordFailure(agg, 'depth-cap');
    return [];
  }

  while (state.index < text.length) {
    if (agg.failure !== undefined) break;
    const ch = text[state.index]!;

    if (ch === '\n') {
      const beforePipelines = state.localPipelines.length;
      finishPipeline(state, agg, depth);
      state.index += 1;
      consumeHeredocs(state, agg, depth);
      for (const pipeline of state.localPipelines.slice(beforePipelines)) {
        processHeredocScripts(pipeline, agg, depth);
      }
      continue;
    }
    if (isSpace(ch)) {
      finishWord(state);
      state.index += 1;
      continue;
    }
    if (ch === '#') {
      // Comment starts only at token boundary.
      if (state.word === undefined) {
        while (state.index < text.length && text[state.index] !== '\n') state.index += 1;
        continue;
      }
    }
    if (ch === '\\') {
      if (state.index + 1 >= text.length) {
        ensureWord(state).value += '\\';
        state.index += 1;
        continue;
      }
      const next = text[state.index + 1]!;
      if (next === '\n') {
        state.index += 2;
        continue;
      }
      ensureWord(state).value += next;
      state.index += 2;
      continue;
    }
    if (ch === "'") {
      const word = ensureWord(state);
      word.quoted = true;
      const end = text.indexOf("'", state.index + 1);
      if (end === -1) {
        recordFailure(agg, 'unparseable');
        break;
      }
      word.value += text.slice(state.index + 1, end);
      state.index = end + 1;
      continue;
    }
    if (ch === '"') {
      const word = ensureWord(state);
      word.quoted = true;
      state.index += 1;
      let closed = false;
      while (state.index < text.length) {
        const inner = text[state.index]!;
        if (inner === '"') {
          state.index += 1;
          closed = true;
          break;
        }
        if (inner === '\\') {
          const next = text[state.index + 1];
          if (next === undefined) {
            state.index += 1;
            break;
          }
          if (next === '\n') {
            state.index += 2;
            continue;
          }
          if (next === '"' || next === '$' || next === '`' || next === '\\') {
            word.value += next;
            state.index += 2;
            continue;
          }
          word.value += `\\${next}`;
          state.index += 2;
          continue;
        }
        if (inner === '$' && text[state.index + 1] === '(') {
          if (text[state.index + 2] === '(') {
            // Arithmetic expansion: consume balanced parens as dynamic text.
            const extracted = extractCommandSubstitution(text, state.index + 2);
            if (extracted === undefined) {
              recordFailure(agg, 'unparseable');
              break;
            }
            word.dynamic = true;
            word.dynamicReason = 'arithmetic-expansion';
            word.value += `$(((${extracted.inner})`;
            // We consumed through matching close of the inner paren; the
            // arithmetic closes with one more ')'. It is safe to just mark
            // dynamic and continue after the matched close.
            state.index = extracted.next;
            continue;
          }
          const extracted = extractCommandSubstitution(text, state.index + 2);
          if (extracted === undefined) {
            recordFailure(agg, 'unparseable');
            break;
          }
          state.index = extracted.next;
          appendResolvedSubstitution(state, extracted.inner, depth, agg);
          continue;
        }
        if (inner === '`') {
          const extracted = extractBacktick(text, state.index + 1);
          if (extracted === undefined) {
            recordFailure(agg, 'unparseable');
            break;
          }
          state.index = extracted.next;
          appendResolvedSubstitution(state, extracted.inner, depth, agg);
          continue;
        }
        if (inner === '$' && (text[state.index + 1] === '{' || text[state.index + 1] === '[')) {
          // Variable expansion in a word: mark dynamic.
          word.dynamic = true;
          if (word.dynamicReason === undefined) word.dynamicReason = 'variable-expansion';
          word.value += inner;
          state.index += 1;
          continue;
        }
        word.value += inner;
        state.index += 1;
      }
      if (!closed && agg.failure === undefined) {
        recordFailure(agg, 'unparseable');
        break;
      }
      continue;
    }
    if (ch === '`') {
      const extracted = extractBacktick(text, state.index + 1);
      if (extracted === undefined) {
        recordFailure(agg, 'unparseable');
        break;
      }
      state.index = extracted.next;
      appendResolvedSubstitution(state, extracted.inner, depth, agg);
      continue;
    }
    if (ch === '$' && text[state.index + 1] === '(') {
      if (text[state.index + 2] === '(') {
        const extracted = extractCommandSubstitution(text, state.index + 2);
        if (extracted === undefined) {
          recordFailure(agg, 'unparseable');
          break;
        }
        const word = ensureWord(state);
        word.dynamic = true;
        word.dynamicReason = 'arithmetic-expansion';
        word.value += `$(((${extracted.inner})`;
        state.index = extracted.next;
        continue;
      }
      const extracted = extractCommandSubstitution(text, state.index + 2);
      if (extracted === undefined) {
        recordFailure(agg, 'unparseable');
        break;
      }
      state.index = extracted.next;
      appendResolvedSubstitution(state, extracted.inner, depth, agg);
      continue;
    }
    if (ch === '$' && (text[state.index + 1] === '{' || isIdentifierStart(text[state.index + 1] ?? ''))) {
      const word = ensureWord(state);
      word.dynamic = true;
      if (word.dynamicReason === undefined) word.dynamicReason = 'variable-expansion';
      word.value += ch;
      if (text[state.index + 1] === '{') {
        const end = text.indexOf('}', state.index + 2);
        if (end === -1) {
          recordFailure(agg, 'unparseable');
          break;
        }
        word.value += text.slice(state.index + 1, end + 1);
        state.index = end + 1;
      } else {
        state.index += 1;
      }
      continue;
    }
    // Process substitution <( ... ) or >( ... ): parse inner, mark dynamic.
    if ((ch === '<' || ch === '>') && text[state.index + 1] === '(') {
      const extracted = extractCommandSubstitution(text, state.index + 2);
      if (extracted === undefined) {
        recordFailure(agg, 'unparseable');
        break;
      }
      if (depth + 1 > MAX_SHELL_DEPTH) {
        recordFailure(agg, 'depth-cap');
      } else {
        parseIntoLocal(extracted.inner, depth + 1, agg);
      }
      const word = ensureWord(state);
      word.dynamic = true;
      word.dynamicReason = 'process-substitution';
      word.value += `${ch}(${extracted.inner})`;
      state.index = extracted.next;
      continue;
    }
    if (ch === '&' && text[state.index + 1] === '>') {
      finishWord(state);
      let op = '&>';
      let advance = 2;
      if (text[state.index + 2] === '>') {
        op = '&>>';
        advance = 3;
      }
      state.awaitingRedirect = { op };
      state.index += advance;
      continue;
    }
    if (ch === '&' && text[state.index + 1] === '&') {
      finishPipeline(state, agg, depth);
      state.index += 2;
      continue;
    }
    if (ch === '|') {
      finishCommand(state, agg, depth);
      if (text[state.index + 1] === '|') {
        finishPipeline(state, agg, depth);
        state.index += 2;
      } else if (text[state.index + 1] === '&') {
        state.index += 2;
      } else {
        state.index += 1;
      }
      continue;
    }
    if (ch === ';') {
      finishPipeline(state, agg, depth);
      state.index += 1;
      continue;
    }
    if (ch === '&') {
      finishPipeline(state, agg, depth);
      state.index += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      if (state.word === undefined) {
        finishPipeline(state, agg, depth);
        state.index += 1;
        continue;
      }
      ensureWord(state).value += ch;
      state.index += 1;
      continue;
    }
    if (ch === '{' || ch === '}') {
      if (state.word === undefined) {
        // Only treat as a separator when followed/preceded by whitespace or
        // an operator; otherwise it is ordinary text (e.g. brace expansion).
        const next = text[state.index + 1];
        if (next === undefined || isSpace(next) || next === '\n' || next === ';') {
          finishPipeline(state, agg, depth);
          state.index += 1;
          continue;
        }
      }
      ensureWord(state).value += ch;
      state.index += 1;
      continue;
    }
    if (ch === '<' || ch === '>') {
      // File-descriptor prefix like 2> / 2>>.
      if (
        state.word !== undefined &&
        isDigitString(state.word.value) &&
        !state.word.quoted &&
        !state.word.dynamic &&
        state.awaitingRedirect === undefined
      ) {
        state.word = undefined;
        // Parse operator.
      }
      finishWord(state);
      let op = ch;
      let advance = 1;
      if (ch === '<' && text[state.index + 1] === '<') {
        if (text[state.index + 2] === '-') {
          op = '<<-';
          advance = 3;
        } else if (text[state.index + 2] === '<') {
          op = '<<<';
          advance = 3;
        } else {
          op = '<<';
          advance = 2;
        }
      } else if (ch === '>' && text[state.index + 1] === '>') {
        op = '>>';
        advance = 2;
      } else if (ch === '>' && text[state.index + 1] === '|') {
        op = '>|';
        advance = 2;
      } else if (ch === '>' && text[state.index + 1] === '&') {
        op = '>&';
        advance = 2;
      } else if (ch === '<' && text[state.index + 1] === '&') {
        op = '<&';
        advance = 2;
      }
      // Recover fd (if any) from digits immediately before the operator.
      let fdValue: string | undefined;
      let back = state.index - 1;
      while (back >= 0 && text.charCodeAt(back) >= 48 && text.charCodeAt(back) <= 57) back -= 1;
      if (back < state.index - 1) {
        fdValue = text.slice(back + 1, state.index);
      }
      state.awaitingRedirect = { op, ...(fdValue !== undefined ? { fd: fdValue } : {}) };
      state.index += advance;
      continue;
    }

    // Ordinary character (may include `$` handled above).
    ensureWord(state).value += ch;
    state.index += 1;
  }

  if (agg.failure === undefined) {
    const beforePipelines = state.localPipelines.length;
    finishPipeline(state, agg, depth);
    if (state.pendingHeredocs.length > 0) {
      recordFailure(agg, 'unparseable');
      state.pendingHeredocs = [];
    }
    for (const pipeline of state.localPipelines.slice(beforePipelines)) {
      processHeredocScripts(pipeline, agg, depth);
    }
  }
  return agg.pipelines.slice(startIndex);
}

function parseInto(text: string, depth: number, agg: ParserAgg): void {
  parseIntoLocal(text, depth, agg);
}

/** Parse shell command text. Never throws; failures are reported as `ok: false`. */
export function parseShell(text: string): ParsedShell {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > SHELL_MAX_COMMAND_BYTES) {
    return {
      ok: false,
      reason: 'size-cap',
      bytes,
      pipelines: [],
      commands: [],
      maxDepth: 0,
    };
  }
  const agg: ParserAgg = {
    pipelines: [],
    commands: [],
    nextPipelineId: 0,
    maxDepth: 0,
  };
  try {
    parseInto(text, 0, agg);
  } catch {
    recordFailure(agg, 'unparseable');
  }
  return {
    ok: agg.failure === undefined,
    ...(agg.failure !== undefined ? { reason: agg.failure } : {}),
    bytes,
    pipelines: agg.pipelines,
    commands: agg.commands,
    maxDepth: agg.maxDepth,
  };
}

export function isShellInterpreter(value: string): boolean {
  return SHELL_INTERPRETERS.has(basename(value));
}

export function commandBasename(value: string | undefined): string {
  return basename(value ?? '');
}

export { splitWordsFromString };

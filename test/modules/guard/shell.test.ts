import { describe, expect, it } from 'vitest';
import {
  MAX_SHELL_DEPTH,
  parseShell,
  SHELL_MAX_COMMAND_BYTES,
} from '../../../src/modules/guard/shell.js';

/**
 * M4-R-2 / D1: bounded shell-word parser handles quotes/escapes,
 * substitutions, backticks, heredocs, `bash -c`/`sh -c` recursion, pipes,
 * separators, env prefixes and redirects; unparseable/oversized fails closed.
 */

describe('shell parser structure and obfuscation cases', () => {
  it('parses simple commands, pipelines, separators and redirects', () => {
    const parsed = parseShell('echo hi && rm -rf / | cat; git status > out.txt');
    expect(parsed.ok).toBe(true);
    const argvs = parsed.commands.map((cmd) => cmd.argv);
    expect(argvs).toEqual([
      ['echo', 'hi'],
      ['rm', '-rf', '/'],
      ['cat'],
      ['git', 'status'],
    ]);
    expect(parsed.pipelines).toHaveLength(3);
    expect(parsed.commands[1]?.pipelineId).toBe(1);
    expect(parsed.pipelines[1]?.commands.map((c) => c.argv[0])).toEqual(['rm', 'cat']);
    const redirect = parsed.commands[3]?.redirects[0];
    expect(redirect).toMatchObject({ op: '>', target: 'out.txt' });
  });

  it('handles quotes, escapes and empty-quote obfuscation', () => {
    const cases: Array<[string, string[]]> = [
      ['r""m -rf /', ['rm', '-rf', '/']],
      ["r''m -rf /", ['rm', '-rf', '/']],
      ['\\rm -rf /', ['rm', '-rf', '/']],
      ["'r''m' -rf /", ['rm', '-rf', '/']],
      ['"r"m -rf /', ['rm', '-rf', '/']],
      ['echo "a b" \'c d\'', ['echo', 'a b', 'c d']],
    ];
    for (const [input, expected] of cases) {
      const parsed = parseShell(input);
      expect(parsed.ok, input).toBe(true);
      expect(parsed.commands[0]?.argv, input).toEqual(expected);
    }
  });

  it('handles env prefixes and wrappers', () => {
    const parsed = parseShell('FOO=1 BAR="x y" env -i BAZ=2 command rm -rf /');
    expect(parsed.ok).toBe(true);
    const cmd = parsed.commands[0]!;
    expect(cmd.assignments).toEqual([
      { name: 'FOO', value: '1' },
      { name: 'BAR', value: 'x y' },
      { name: 'BAZ', value: '2' },
    ]);
    expect(cmd.argv).toEqual(['rm', '-rf', '/']);
  });

  it('extracts $(...) and backtick substitutions, resolving static echo/printf', () => {
    const dollar = parseShell('$(echo rm) -rf /');
    expect(dollar.ok).toBe(true);
    const inner = dollar.commands.find((cmd) => cmd.argv[0] === 'echo');
    expect(inner?.argv).toEqual(['echo', 'rm']);
    const outer = dollar.commands[dollar.commands.length - 1]!;
    expect(outer.argv).toEqual(['rm', '-rf', '/']);
    expect(outer.dynamicName).toBe(true);

    const backtick = parseShell('`printf %s rm` -rf /');
    expect(backtick.ok).toBe(true);
    expect(backtick.commands[backtick.commands.length - 1]?.argv).toEqual(['rm', '-rf', '/']);

    const nested = parseShell('echo "$(echo $(echo hi))"');
    expect(nested.ok).toBe(true);
    const echoCmds = nested.commands.filter((cmd) => cmd.argv[0] === 'echo');
    expect(echoCmds.length).toBeGreaterThanOrEqual(3);
  });

  it('recurses into bash -c / sh -c up to the depth cap', () => {
    const single = parseShell("sh -c 'rm -rf /'");
    expect(single.ok).toBe(true);
    const nested = single.commands.find((cmd) => cmd.argv[0] === 'rm');
    expect(nested?.argv).toEqual(['rm', '-rf', '/']);
    expect(nested?.depth).toBe(1);

    // Build deeply nested bash -c script; exceeds MAX_SHELL_DEPTH.
    let script = 'rm -rf /';
    for (let i = 0; i < MAX_SHELL_DEPTH + 2; i += 1) {
      script = `bash -c ${JSON.stringify(script)}`;
    }
    const deep = parseShell(script);
    expect(deep.ok).toBe(false);
    expect(deep.reason).toBe('depth-cap');
  });

  it('parses heredoc bodies fed to a shell interpreter; rejects unterminated heredoc', () => {
    const heredoc = parseShell("bash <<'AGENTKIT_EOF'\nrm -rf /\nAGENTKIT_EOF\n");
    expect(heredoc.ok).toBe(true);
    expect(heredoc.commands.some((cmd) => cmd.argv[0] === 'rm')).toBe(true);
    const shellCmd = heredoc.commands.find((cmd) => cmd.argv[0] === 'bash');
    expect(shellCmd?.redirects[0]?.heredoc).toContain('rm -rf /');

    const unterminated = parseShell("bash <<'EOF'\nrm -rf /\n");
    expect(unterminated.ok).toBe(false);
    expect(unterminated.reason).toBe('unparseable');
  });

  it('handles comments, quotes, escapes, process substitution and newlines', () => {
    const parsed = parseShell('echo hi # comment\nrm -rf /');
    expect(parsed.ok).toBe(true);
    expect(parsed.commands.map((c) => c.argv[0])).toEqual(['echo', 'rm']);
    const proc = parseShell('cat <(echo secret)');
    expect(proc.ok).toBe(true);
    const procShell = parseShell('bash <(echo rm)');
    expect(procShell.ok).toBe(true);
    const assignment = parseShell('FOO="a b\\"c" rm x');
    expect(assignment.ok).toBe(true);
    expect(assignment.commands[0]?.assignments[0]?.value).toBe('a b"c');
  });

  it('fails closed on unparseable constructs and size/complexity caps', () => {
    for (const bad of ["echo 'unterminated", 'echo "unterminated', 'echo $((1+', 'echo `unterminated', 'echo >']) {
      const parsed = parseShell(bad);
      expect(parsed.ok, bad).toBe(false);
    }
    const huge = 'a'.repeat(SHELL_MAX_COMMAND_BYTES + 1);
    const capped = parseShell(huge);
    expect(capped.ok).toBe(false);
    expect(capped.reason).toBe('size-cap');
    expect(capped.commands).toEqual([]);

    const tooMany = parseShell(Array.from({ length: 5000 }, () => 'echo x').join(';'));
    expect(tooMany.ok).toBe(false);
    expect(tooMany.reason).toBe('too-complex');
  });

  it('parses 2> redirects with file descriptor', () => {
    const parsed = parseShell('echo x 2>err.txt');
    expect(parsed.ok).toBe(true);
    expect(parsed.commands[0]?.redirects[0]).toMatchObject({
      op: '>',
      fd: '2',
      target: 'err.txt',
    });
  });
});

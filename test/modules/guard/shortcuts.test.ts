import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectShortcuts } from '../../../src/modules/guard/shortcuts.js';
import { SHORTCUT_PATTERNS } from '../../../src/modules/guard/patterns.js';
import { createGuardModule } from '../../../src/modules/guard/module.js';
import { runPipeline } from '../../../src/pipeline/pipeline.js';
import { makeCliFixture, git } from '../../helpers/cli-helpers.js';
import { makeEvent } from '../../pipeline/helpers.js';

/**
 * M4-TG-6, M4-R-4: shortcut detection corpus (skip/disable patterns, deleted
 * or emptied tests, net-removed assertions, weakened check config), warning by
 * default, never storing file contents.
 */

const CONFIG = `version: 1
checks:
  unit:
    run: [node, -e, process.exit(0)]
    tools: [node]
    on: [edit, stop, commit]
requirements:
  completion:
    - { check: unit, minCoverage: full }
`;

function repoWithFiles(prefix: string, files: Record<string, string>) {
  const fx = makeCliFixture(prefix, { files });
  git(fx, ['add', '.']);
  git(fx, ['commit', '-q', '-m', 'baseline']);
  return fx;
}

describe('shortcut detection corpus (M4-TG-6/R-4)', () => {
  it('shortcut detection corpus warns by default and never stores contents', async () => {
    const secret = 'UNIQUE_TEST_BODY_SECRET_MARKER_9f8e7d';
    const fx = repoWithFiles('guard-shortcuts-', {
      '.agentkit/config.yml': CONFIG,
      'tests/a.test.ts': `it('works', () => {\n  expect(1).toBe(1);\n  const ${secret} = 1;\n});\n`,
      'package.json': '{"scripts":{"test":"vitest run"}}\n',
    });
    const testFile = path.join(fx.repoDir, 'tests/a.test.ts');
    const allPatterns = SHORTCUT_PATTERNS.join('\n');
    writeFileSync(testFile, `it.skip('works', () => {\n  expect(1).toBe(1);\n  // ${allPatterns}\n});\n`);
    writeFileSync(
      path.join(fx.repoDir, 'package.json'),
      '{"scripts":{"test":"vitest run --passWithNoTests || true"}}\n',
    );
    const evaluation = detectShortcuts({ repoDir: fx.repoDir });
    expect(evaluation.truncated).toBe(false);
    expect(evaluation.filesScanned).toBeGreaterThanOrEqual(2);
    const rules = evaluation.findings.map((f) => f.rule);
    expect(rules).toContain('shortcut:.skip(');
    expect(rules).toContain('shortcut:.skip(');
    for (const pattern of SHORTCUT_PATTERNS) {
      expect(rules, pattern).toContain(`shortcut:${pattern}`);
    }
    expect(evaluation.findings.every((f) => f.path === 'tests/a.test.ts' || f.path === 'package.json')).toBe(true);
    const serialized = JSON.stringify(evaluation.findings);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('expect(1).toBe(1)');
    expect(serialized).not.toContain('vitest run --passWithNoTests');
    expect(serialized).not.toContain('it.skip(');
    expect(serialized).not.toContain('// .skip(');

    // Guard module on turn.end and commit.pre warns by default, denies strict.
    const guard = createGuardModule({ repoDir: fx.repoDir, repoId: fx.repoId, profile: 'default' });
    for (const kind of ['turn.end', 'commit.pre'] as const) {
      const result = await runPipeline({
        event: makeEvent({ kind, tool: undefined }),
        guard,
        policy: { profile: 'default', hookTimeoutMs: 500 },
      });
      expect(result.decision.verdict, kind).toBe('warn');
      expect(result.decision.findings.some((f) => f.rule?.startsWith('shortcut:')), kind).toBe(true);
      expect(result.report, kind).not.toContain(secret);
    }
    const strict = createGuardModule({ repoDir: fx.repoDir, repoId: fx.repoId, profile: 'strict' });
    const denied = await runPipeline({
      event: makeEvent({ kind: 'commit.pre', tool: undefined }),
      guard: strict,
      policy: { profile: 'strict', hookTimeoutMs: 500 },
    });
    expect(denied.decision.verdict).toBe('deny');
  });

  it('flags deleted test files, emptied test files, net-removed assertions and weakened check config', () => {
    const fx = repoWithFiles('guard-shortcuts-diff-', {
      '.agentkit/config.yml': CONFIG,
      'tests/a.test.ts': `it('a', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n`,
      'tests/b.test.ts': `it('b', () => {\n  expect(3).toBe(3);\n});\n`,
      'tests/c.test.ts': `it('c', () => {\n  expect(4).toBe(4);\n  expect(5).toBe(5);\n});\n`,
    });
    rmSync(path.join(fx.repoDir, 'tests', 'c.test.ts'));
    writeFileSync(path.join(fx.repoDir, 'tests', 'b.test.ts'), '\n');
    writeFileSync(
      path.join(fx.repoDir, 'tests', 'a.test.ts'),
      `it('a', () => {\n  expect(1).toBe(1);\n});\n`,
    );
    const configPath = path.join(fx.repoDir, '.agentkit', 'config.yml');
    writeFileSync(configPath, 'version: 1\nchecks: {}\nrequirements:\n  completion: []\n');
    const evaluation = detectShortcuts({ repoDir: fx.repoDir });
    const rules = evaluation.findings.map((f) => f.rule);
    expect(rules).toContain('shortcut:deleted-test');
    expect(rules).toContain('shortcut:emptied-test');
    expect(rules).toContain('shortcut:removed-assertions');
    expect(rules).toContain('shortcut:weakened-check-config');
    const paths = evaluation.findings.map((f) => f.path);
    expect(paths).toContain('tests/c.test.ts');
    expect(paths).toContain('tests/b.test.ts');
    expect(paths).toContain('tests/a.test.ts');
    expect(paths).toContain('.agentkit/config.yml');
  });

  it('does not flag unrelated source edits or existing test assertions', () => {
    const fx = repoWithFiles('guard-shortcuts-clean-', {
      '.agentkit/config.yml': CONFIG,
      'src/app.ts': 'export const a = 1;\n',
      'tests/a.test.ts': `it('a', () => {\n  expect(1).toBe(1);\n});\n`,
    });
    writeFileSync(path.join(fx.repoDir, 'src', 'app.ts'), 'export const a = 2;\n');
    const evaluation = detectShortcuts({ repoDir: fx.repoDir });
    expect(evaluation.findings).toEqual([]);
  });
});

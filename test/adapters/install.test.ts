import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../helpers/harness.js';
import {
  hasPluginMarkers,
  opencodeAdapter,
  opencodeConfigRoot,
  opencodePluginPath,
  pluginContentDigest,
  removePluginBlock,
  replacePluginBlock,
} from '../../src/adapters/opencode/index.js';
import {
  OPENCODE_PLUGIN_RELATIVE_PATH,
  PLUGIN_BEGIN_MARKER,
  PLUGIN_END_MARKER,
  renderOpenCodePlugin,
} from '../../src/adapters/opencode/plugin.js';
import {
  applyResultSchema,
  changePlanSchema,
  type Opts,
  type PluginOpts,
} from '../../src/schema/adapters.js';

/**
 * M3-AD-7/8/13/14/15 (spec §11.1–§11.2, §15.2 "Adapters"; ADR-0005 D3/D9):
 * pure install/uninstall plans, marker-managed writes with backups,
 * idempotence, refusal to clobber user files, merge/remove semantics, and the
 * single self-contained generated OpenCode plugin.
 */

const NODE_PATH = '/opt/node/bin/node';
const BOOTSTRAP_PATH = '/opt/agentkit/dist/hook-bootstrap.cjs';

function fixture(prefix: string): {
  root: string;
  homeDir: string;
  repoDir: string;
  configHome: string;
} {
  const root = makeTempDir(prefix);
  const homeDir = path.join(root, 'home');
  const repoDir = path.join(root, 'repo');
  const configHome = path.join(root, 'xdg-config');
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(configHome, { recursive: true, mode: 0o700 });
  return { root, homeDir, repoDir, configHome };
}

function opts(
  base: ReturnType<typeof fixture>,
  scope: 'user' | 'project',
  overrides: Partial<Opts> = {},
): Opts {
  return {
    scope,
    homeDir: base.homeDir,
    repoDir: base.repoDir,
    configHome: base.configHome,
    nodePath: NODE_PATH,
    bootstrapPath: BOOTSTRAP_PATH,
    ...overrides,
  };
}

function pluginOpts(overrides: Partial<PluginOpts> = {}): PluginOpts {
  return {
    nodePath: NODE_PATH,
    bootstrapPath: BOOTSTRAP_PATH,
    ...overrides,
  };
}

describe('OpenCode adapter install/uninstall (M3-AD-7/8/13/14/15)', () => {
  it('init plan is pure diff preview; apply writes markers+backup; idempotent; refuses user-authored file', async () => {
    const base = fixture('install-opencode-');

    // Config roots from the Phase 0 recorder: user config root is
    // <XDG_CONFIG_HOME>/opencode; project root is <repo>/.opencode.
    expect(opencodeConfigRoot('user', opts(base, 'user'))).toBe(
      path.join(base.configHome, 'opencode'),
    );
    expect(opencodeConfigRoot('project', opts(base, 'project'))).toBe(
      path.join(base.repoDir, '.opencode'),
    );
    const target = opencodePluginPath('project', opts(base, 'project'));
    expect(target).toBe(
      path.join(base.repoDir, '.opencode', ...OPENCODE_PLUGIN_RELATIVE_PATH.split('/')),
    );

    const plan = await opencodeAdapter.plan('install', opts(base, 'project'));
    changePlanSchema.parse(plan);
    expect(plan.action).toBe('install');
    expect(plan.scope).toBe('project');
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0]).toMatchObject({ path: target, action: 'create' });
    expect(plan.preview).toContain('+ create');
    expect(plan.preview).toContain('markers');
    // Pure: planning performs no writes.
    expect(existsSync(target)).toBe(false);

    const applied = await opencodeAdapter.apply(plan);
    applyResultSchema.parse(applied);
    expect(applied.action).toBe('install');
    expect(applied.written).toEqual([target]);
    expect(applied.backups).toEqual([]);
    const first = readFileSync(target, 'utf8');
    expect(hasPluginMarkers(first)).toBe(true);
    expect(first.startsWith(PLUGIN_BEGIN_MARKER)).toBe(true);
    expect(first.trimEnd().endsWith(PLUGIN_END_MARKER)).toBe(true);
    expect(first).toContain(JSON.stringify(NODE_PATH));
    expect(first).toContain(JSON.stringify(BOOTSTRAP_PATH));
    expect(statSync(target).mode & 0o777).toBe(0o644);

    // Idempotent: same plan is already installed; apply writes nothing.
    const again = await opencodeAdapter.plan('install', opts(base, 'project'));
    expect(again.action).toBe('already');
    expect(again.preview).toContain('already installed');
    expect(again.files[0]?.action).toBe('unchanged');
    const appliedAgain = await opencodeAdapter.apply(again);
    expect(appliedAgain.action).toBe('already');
    expect(appliedAgain.written).toEqual([]);
    expect(readFileSync(target, 'utf8')).toBe(first);

    // Update keeps a backup and shows a diff preview; apply then idempotent.
    const changedOpts = opts(base, 'project', {
      nodePath: '/opt/node-v2/bin/node',
      bootstrapPath: '/opt/agentkit-v2/dist/hook-bootstrap.cjs',
    });
    const updatePlan = await opencodeAdapter.plan('install', changedOpts);
    expect(updatePlan.action).toBe('update');
    expect(updatePlan.preview).toContain('~ update');
    expect(updatePlan.preview).toContain('+ ');
    expect(updatePlan.files[0]?.before).toBe(first);
    expect(updatePlan.files[0]?.after).toContain('/opt/node-v2/bin/node');
    expect(readFileSync(target, 'utf8')).toBe(first); // plan still pure

    const updated = await opencodeAdapter.apply(updatePlan);
    expect(updated.action).toBe('update');
    expect(updated.written).toEqual([target]);
    expect(updated.backups).toEqual([`${target}.bak`]);
    expect(readFileSync(`${target}.bak`, 'utf8')).toBe(first);
    expect(readFileSync(target, 'utf8')).toContain('/opt/node-v2/bin/node');
    const updatedPlan = await opencodeAdapter.plan('install', changedOpts);
    expect(updatedPlan.action).toBe('already');

    // Never overwrite a user-authored file, empty or non-empty.
    for (const content of ['export default { user: true };\n', '']) {
      const userBase = fixture('install-refuse-');
      const userTarget = opencodePluginPath('user', opts(userBase, 'user'));
      mkdirSync(path.dirname(userTarget), { recursive: true });
      writeFileSync(userTarget, content);
      const refusedPlan = await opencodeAdapter.plan('install', opts(userBase, 'user'));
      expect(refusedPlan.action).toBe('refuse');
      expect(refusedPlan.preview).toContain('refusing');
      expect(refusedPlan.files[0]).toMatchObject({ action: 'refuse', before: content });
      const refused = await opencodeAdapter.apply(refusedPlan);
      expect(refused.action).toBe('refuse');
      expect(refused.written).toEqual([]);
      expect(refused.backups).toEqual([]);
      expect(refused.skipped).toEqual([userTarget]);
      expect(readFileSync(userTarget, 'utf8')).toBe(content);
      expect(existsSync(`${userTarget}.bak`)).toBe(false);
    }
  });

  it('duplicate global+project plugin config or user hook content is never clobbered (merge/refuse semantics)', async () => {
    const base = fixture('install-duplicate-');

    // Both scopes are marker-managed independently.
    const userPlan = await opencodeAdapter.plan('install', opts(base, 'user'));
    const projectPlan = await opencodeAdapter.plan('install', opts(base, 'project'));
    await opencodeAdapter.apply(userPlan);
    await opencodeAdapter.apply(projectPlan);
    const userTarget = opencodePluginPath('user', opts(base, 'user'));
    const projectTarget = opencodePluginPath('project', opts(base, 'project'));
    expect(userTarget).not.toBe(projectTarget);
    expect(hasPluginMarkers(readFileSync(userTarget, 'utf8'))).toBe(true);
    expect(hasPluginMarkers(readFileSync(projectTarget, 'utf8'))).toBe(true);
    expect(await opencodeAdapter.plan('install', opts(base, 'user'))).toMatchObject({
      action: 'already',
    });
    expect(await opencodeAdapter.plan('install', opts(base, 'project'))).toMatchObject({
      action: 'already',
    });

    // Other user plugin files in both config roots are never touched.
    const userDir = path.dirname(userTarget);
    const projectDir = path.dirname(projectTarget);
    const userOther = path.join(userDir, 'my-plugin.js');
    const projectOther = path.join(projectDir, 'project-plugin.js');
    writeFileSync(userOther, '// user global plugin\n');
    writeFileSync(projectOther, '// user project plugin\n');

    // Updating the managed block in one scope leaves the other scope and all
    // other files byte-identical.
    const beforeProject = readFileSync(projectTarget, 'utf8');
    const updateUser = await opencodeAdapter.plan(
      'install',
      opts(base, 'user', { nodePath: '/other/node' }),
    );
    expect(updateUser.action).toBe('update');
    await opencodeAdapter.apply(updateUser);
    expect(readFileSync(userTarget, 'utf8')).toContain('/other/node');
    expect(readFileSync(projectTarget, 'utf8')).toBe(beforeProject);
    expect(readFileSync(userOther, 'utf8')).toBe('// user global plugin\n');
    expect(readFileSync(projectOther, 'utf8')).toBe('// user project plugin\n');

    // A user-authored target in one scope is refused without affecting the
    // other scope; the user file keeps its bytes.
    const clashText = '// user-authored agentkit.js\n';
    writeFileSync(projectTarget, clashText);
    const clashPlan = await opencodeAdapter.plan('install', opts(base, 'project'));
    expect(clashPlan.action).toBe('refuse');
    const clashApply = await opencodeAdapter.apply(clashPlan);
    expect(clashApply.skipped).toEqual([projectTarget]);
    expect(readFileSync(projectTarget, 'utf8')).toBe(clashText);
    // The already-managed global scope still reports already (no coupling).
    expect(
      await opencodeAdapter.plan('install', opts(base, 'user', { nodePath: '/other/node' })),
    ).toMatchObject({
      action: 'already',
    });

    // User content outside the marker block in a managed file is preserved
    // when the block is replaced (merge, not clobber).
    const generated = renderOpenCodePlugin(pluginOpts())[0]!.content;
    const mixed = `// user header\n${generated}// user footer\n`;
    expect(hasPluginMarkers(mixed)).toBe(true);
    const merged = replacePluginBlock(
      mixed,
      generated.replace(NODE_PATH, '/new/node'),
    );
    expect(merged).toContain('// user header');
    expect(merged).toContain('// user footer');
    expect(merged).toContain('/new/node');
    expect(merged.indexOf(PLUGIN_BEGIN_MARKER)).toBeLessThan(
      merged.indexOf(PLUGIN_END_MARKER),
    );
    const removed = removePluginBlock(mixed);
    expect(removed).toContain('// user header');
    expect(removed).toContain('// user footer');
    expect(removed).not.toContain(PLUGIN_BEGIN_MARKER);
    expect(removed).not.toContain(PLUGIN_END_MARKER);
  });

  it('install with user content and uninstall leaves user content intact', async () => {
    const base = fixture('install-user-content-');
    const target = opencodePluginPath('project', opts(base, 'project'));
    mkdirSync(path.dirname(target), { recursive: true });
    const userPlugin = path.join(path.dirname(target), 'user-hooks.js');
    writeFileSync(userPlugin, '// keep me\n');

    // Install writes only the managed plugin; a sibling user plugin remains.
    await opencodeAdapter.apply(
      await opencodeAdapter.plan('install', opts(base, 'project')),
    );
    expect(hasPluginMarkers(readFileSync(target, 'utf8'))).toBe(true);
    expect(readFileSync(userPlugin, 'utf8')).toBe('// keep me\n');

    // Pure uninstall plan: remove this file, not the directory/user files.
    const uninstallPlan = await opencodeAdapter.plan('uninstall', opts(base, 'project'));
    expect(uninstallPlan.action).toBe('remove');
    expect(uninstallPlan.preview).toContain('- remove');
    expect(readFileSync(target, 'utf8')).toBeTruthy(); // plan is pure
    const removed = await opencodeAdapter.apply(uninstallPlan);
    expect(removed.action).toBe('remove');
    expect(removed.removed).toEqual([target]);
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(userPlugin, 'utf8')).toBe('// keep me\n');

    // Uninstalling again is absent and idempotent.
    const absentPlan = await opencodeAdapter.plan('uninstall', opts(base, 'project'));
    expect(absentPlan.action).toBe('absent');
    expect(absentPlan.files).toEqual([]);
    const absentApply = await opencodeAdapter.apply(absentPlan);
    expect(absentApply.action).toBe('absent');
    expect(absentApply.removed).toEqual([]);

    // A user-authored file is refused on uninstall too, never modified.
    const refuseBase = fixture('install-uninstall-refuse-');
    const refuseTarget = opencodePluginPath('user', opts(refuseBase, 'user'));
    mkdirSync(path.dirname(refuseTarget), { recursive: true });
    writeFileSync(refuseTarget, '// user file\n');
    const refused = await opencodeAdapter.plan('uninstall', opts(refuseBase, 'user'));
    expect(refused.action).toBe('refuse');
    const refusedApply = await opencodeAdapter.apply(refused);
    expect(refusedApply.action).toBe('refuse');
    expect(refusedApply.removed).toEqual([]);
    expect(readFileSync(refuseTarget, 'utf8')).toBe('// user file\n');

    // Mixed file: uninstall removes only the marker block and keeps user text;
    // the previous file is backed up.
    const mixedBase = fixture('install-uninstall-mixed-');
    const mixedTarget = opencodePluginPath('user', opts(mixedBase, 'user'));
    mkdirSync(path.dirname(mixedTarget), { recursive: true });
    const generated = renderOpenCodePlugin(pluginOpts())[0]!.content;
    const mixedOriginal = `// user prelude\n${generated}// user epilogue\n`;
    writeFileSync(mixedTarget, mixedOriginal);
    const mixedPlan = await opencodeAdapter.plan('uninstall', opts(mixedBase, 'user'));
    expect(mixedPlan.action).toBe('update');
    expect(mixedPlan.files[0]?.action).toBe('update');
    const mixedResult = await opencodeAdapter.apply(mixedPlan);
    expect(mixedResult.written).toEqual([mixedTarget]);
    expect(mixedResult.backups).toEqual([`${mixedTarget}.bak`]);
    const remaining = readFileSync(mixedTarget, 'utf8');
    expect(remaining).toContain('// user prelude');
    expect(remaining).toContain('// user epilogue');
    expect(remaining).not.toContain(PLUGIN_BEGIN_MARKER);
    expect(readFileSync(`${mixedTarget}.bak`, 'utf8')).toBe(mixedOriginal);
  });

  it('uninstall removes only marker block/plugin, leaves user hooks intact', async () => {
    const base = fixture('uninstall-marker-');
    const target = opencodePluginPath('user', opts(base, 'user'));
    const generated = renderOpenCodePlugin(pluginOpts())[0]!.content;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `#!/usr/bin/env node\n${generated}`);
    const result = await opencodeAdapter.apply(
      await opencodeAdapter.plan('uninstall', opts(base, 'user')),
    );
    expect(result.action).toBe('update');
    expect(result.removed).toEqual([]);
    const after = readFileSync(target, 'utf8');
    expect(after).toContain('#!/usr/bin/env node');
    expect(after).not.toContain(PLUGIN_BEGIN_MARKER);
    expect(after).not.toContain(PLUGIN_END_MARKER);
    expect(after).not.toContain('node:child_process');
  });

  it('render emits one self-contained plain-JS plugin with absolute paths and no disable switches', () => {
    const files = opencodeAdapter.binding.kind === 'in-process-plugin'
      ? opencodeAdapter.binding.render(pluginOpts())
      : [];
    expect(opencodeAdapter.binding.kind).toBe('in-process-plugin');
    expect(files).toHaveLength(1);
    expect(files).toEqual(renderOpenCodePlugin(pluginOpts()));
    const [file] = files;
    expect(file?.path).toBe(OPENCODE_PLUGIN_RELATIVE_PATH);
    const content = file?.content ?? '';
    expect(file?.mode).toBe(0o644);
    expect(content.startsWith(PLUGIN_BEGIN_MARKER)).toBe(true);
    expect(content.trimEnd().endsWith(PLUGIN_END_MARKER)).toBe(true);
    expect(content).toContain(JSON.stringify(NODE_PATH));
    expect(content).toContain(JSON.stringify(BOOTSTRAP_PATH));
    expect(path.isAbsolute(NODE_PATH)).toBe(true);
    expect(path.isAbsolute(BOOTSTRAP_PATH)).toBe(true);

    // Only a built-in import; no third-party/OpenCode runtime imports.
    const imports = [...content.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)].map(
      (match) => match[1],
    );
    expect(imports).toEqual(['node:child_process']);
    expect(content).not.toMatch(/\brequire\s*\(/);
    // No environment-variable disable switches.
    expect(content).not.toMatch(/process\.env/);
    expect(content).not.toMatch(/AGENTKIT_[A-Z_]*DISABLE/i);
    expect(content).not.toMatch(/DISABLE_AGENTKIT/i);
    // Exports a V2 plugin object with id and setup; M4 subscribes pre-tool.
    expect(content).toContain("id: 'agentkit'");
    expect(content).toContain('setup(ctx)');
    expect(content).toContain("hook('execute.before'");
    expect(content).toContain('tool.execute.before');
    expect(content).toContain("hook('execute.after'");

    // The generated file is valid plain JavaScript (parse check by Node).
    const checkDir = makeTempDir('plugin-syntax-');
    const checkFile = path.join(checkDir, 'agentkit.js');
    writeFileSync(checkFile, content);
    const syntax = spawnSync(process.execPath, ['--check', checkFile], { encoding: 'utf8' });
    expect(syntax.status, syntax.stderr).toBe(0);
    expect(pluginContentDigest(content)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('reinstall diff preview shows the new pre-tool subscription when upgrading an old plugin', async () => {
    const base = fixture('install-pre-tool-diff-');
    const projectOpts = opts(base, 'project');
    const target = opencodePluginPath('project', projectOpts);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(
      target,
      `${PLUGIN_BEGIN_MARKER}\nexport default { id: 'agentkit', setup() {} };\n${PLUGIN_END_MARKER}\n`,
    );
    const plan = await opencodeAdapter.plan('install', projectOpts);
    expect(plan.action).toBe('update');
    expect(plan.preview).toContain('~ update');
    const added = plan.preview
      .split('\n')
      .filter((line) => line.startsWith('+ '))
      .join('\n');
    expect(added).toContain("hook('execute.before'");
    expect(added).toContain('tool.execute.before');
  });

});

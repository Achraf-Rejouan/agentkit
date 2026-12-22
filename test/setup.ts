import { afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Global per-worker isolation: no test may touch the real user environment.
const baseTmp = process.env.AGENTKIT_TEST_TMPDIR ?? '/tmp/opencode';
mkdirSync(baseTmp, { recursive: true });
const root = mkdtempSync(path.join(baseTmp, 'agentkit-test-'));
const home = path.join(root, 'home');
const xdgState = path.join(root, 'xdg-state');
const xdgConfig = path.join(root, 'xdg-config');
const xdgCache = path.join(root, 'xdg-cache');
const gitConfig = path.join(root, 'gitconfig');

mkdirSync(home, { recursive: true, mode: 0o700 });
mkdirSync(xdgState, { recursive: true, mode: 0o700 });
mkdirSync(xdgConfig, { recursive: true, mode: 0o700 });
mkdirSync(xdgCache, { recursive: true, mode: 0o700 });
writeFileSync(
  gitConfig,
  [
    '[user]',
    '  name = AgentKit Test',
    '  email = agentkit-test@example.invalid',
    '[init]',
    '  defaultBranch = main',
    '[commit]',
    '  gpgsign = false',
    '[protocol "file"]',
    '  allow = always',
    '',
  ].join('\n'),
  { mode: 0o600 },
);

process.env.AGENTKIT_TEST_ROOT = root;
process.env.HOME = home;
process.env.XDG_STATE_HOME = xdgState;
process.env.XDG_CONFIG_HOME = xdgConfig;
process.env.XDG_CACHE_HOME = xdgCache;
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_AUTHOR_NAME = 'AgentKit Test';
process.env.GIT_AUTHOR_EMAIL = 'agentkit-test@example.invalid';
process.env.GIT_COMMITTER_NAME = 'AgentKit Test';
process.env.GIT_COMMITTER_EMAIL = 'agentkit-test@example.invalid';
delete process.env.GIT_DIR;
delete process.env.GIT_WORK_TREE;
delete process.env.GIT_INDEX_FILE;
delete process.env.GIT_COMMON_DIR;
delete process.env.GIT_OBJECT_DIRECTORY;

afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
});

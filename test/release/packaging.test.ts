import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const projectRoot = path.resolve(import.meta.dirname, '..', '..');
const tempBase = process.env.AGENTKIT_TEST_ROOT ?? '/tmp/opencode';

interface PackFile {
  path: string;
}

interface PackResult {
  name: string;
  version: string;
  filename: string;
  files: PackFile[];
}

function pnpmBinary(): string {
  const execPath = process.env.npm_execpath;
  if (execPath !== undefined && existsSync(execPath) && !execPath.endsWith('.js')) {
    return execPath;
  }
  return 'pnpm';
}

function shellPath(extraDir: string): string {
  const nodeDir = path.dirname(process.execPath);
  return [extraDir, nodeDir, process.env.PATH ?? ''].filter((part) => part.length > 0).join(path.delimiter);
}

function stagePackage(root: string): void {
  const entries = [
    'package.json',
    'tsconfig.json',
    'tsconfig.build.json',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'SECURITY.md',
    'src',
    'scripts',
    'docs',
    'fixtures',
  ];
  for (const entry of entries) {
    const source = path.join(projectRoot, entry);
    if (!existsSync(source)) continue;
    cpSync(source, path.join(root, entry), { recursive: true });
  }
  symlinkSync(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');

  // Decoys that must never appear in the packed tarball.
  const decoys: Record<string, string> = {
    'fixtures/opencode/raw-local/secret.txt': 'raw local transcript\n',
    '.test-build/leak.js': 'leak\n',
    '.opencode/plugins/agentkit.js': 'user plugin\n',
    '.agentkit/config.yml': 'version: 1\nchecks: {}\n',
    'state/ledger.jsonl': '{}\n',
    'repos/fake/streams/s.jsonl': '{}\n',
    'trust/_trust.jsonl': '{}\n',
    'raw/capture.txt': 'raw\n',
  };
  for (const [relative, content] of Object.entries(decoys)) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

describe('release packaging', () => {
  const root = mkdtempSync(path.join(tempBase, 'release-pack-'));
  const staging = path.join(root, 'staging');
  const packDir = path.join(root, 'packed');
  const home = path.join(root, 'home');
  let pack: PackResult;
  let tarball: string;

  beforeAll(() => {
    mkdirSync(staging, { recursive: true });
    mkdirSync(packDir, { recursive: true });
    mkdirSync(home, { recursive: true });
    stagePackage(staging);
    const result = spawnSync(
      'npm',
      ['pack', '--json', '--pack-destination', packDir],
      {
        cwd: staging,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
          XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
          XDG_STATE_HOME: path.join(root, 'xdg-state'),
        },
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    if (result.status !== 0) {
      throw new Error(`npm pack failed (${String(result.status)}): ${result.stderr}\n${result.stdout}`);
    }
    const parsed = JSON.parse(result.stdout) as PackResult[] | Record<string, PackResult>;
    const entries = Array.isArray(parsed) ? parsed : Object.values(parsed);
    const first = entries[0];
    if (first === undefined) {
      throw new Error(`npm pack produced no result: ${result.stdout}\n${result.stderr}`);
    }
    pack = first;
    tarball = path.join(packDir, pack.filename);
  }, 120_000);

  it('packs only runtime/release files and excludes decoys, fixtures, progress and state', () => {
    expect(pack.name).toBe('agentkit');
    expect(pack.version).toBe('0.1.0');
    expect(pack.filename).toBe('agentkit-0.1.0.tgz');
    expect(existsSync(tarball)).toBe(true);

    const paths = pack.files.map((file) => file.path);
    for (const required of [
      'package.json',
      'LICENSE',
      'README.md',
      'CHANGELOG.md',
      'SECURITY.md',
      'dist/cli.js',
      'dist/hook-bootstrap.cjs',
      'dist/hook-main.cjs',
      'docs/threat-model.md',
      'docs/limitations.md',
      'docs/compat-matrix.md',
      'docs/banner.svg',
      'docs/line.svg',
    ]) {
      expect(paths, `missing packed file: ${required}`).toContain(required);
    }

    const forbiddenPrefixes = [
      'fixtures/',
      '.test-build/',
      '.opencode/',
      '.agentkit/',
      'state/',
      'repos/',
      'trust/',
      'raw/',
      'docs/progress/',
      'test/',
      'src/',
      'scripts/',
      'node_modules/',
      '.git/',
    ];
    for (const packedPath of paths) {
      for (const prefix of forbiddenPrefixes) {
        expect(packedPath.startsWith(prefix), `leaked ${packedPath}`).toBe(false);
      }
      expect(packedPath.includes('raw-local'), `leaked ${packedPath}`).toBe(false);
    }
  });

  it(
    'installs the tarball into a temp prefix, runs --version/init/doctor cleanly in a temp repo',
    () => {
      const prefix = path.join(root, 'prefix');
      const depsDir = path.join(root, 'deps');
      const storeDir = path.join(root, 'store');
      mkdirSync(prefix, { recursive: true });
      mkdirSync(depsDir, { recursive: true });
      mkdirSync(storeDir, { recursive: true });

      // Pack each runtime dependency from node_modules as a local tarball and
      // redirect the prefix's dependency resolution to them. This installs the
      // packed agentkit tarball with pnpm without network, registry metadata,
      // or the real user pnpm store.
      const pkg = JSON.parse(
        readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
      ) as { dependencies: Record<string, string> };
      const overrides: string[] = ['overrides:'];
      for (const dependency of Object.keys(pkg.dependencies)) {
        const depDir = path.join(projectRoot, 'node_modules', dependency);
        const depPkg = JSON.parse(
          readFileSync(path.join(depDir, 'package.json'), 'utf8'),
        ) as { name: string; version: string };
        const depTarball = path.join(depsDir, `${depPkg.name}-${depPkg.version}.tgz`);
        const tar = spawnSync(
          'tar',
          ['--hard-dereference', '-czf', depTarball, '--transform', 's,^\\.,package,', '.'],
          { cwd: depDir, encoding: 'utf8' },
        );
        if (tar.status !== 0) {
          throw new Error(`failed to pack ${dependency}: ${tar.stderr}`);
        }
        overrides.push(`  ${depPkg.name}: ${JSON.stringify(`file:${depTarball}`)}`);
      }
      writeFileSync(
        path.join(prefix, 'pnpm-workspace.yaml'),
        `${overrides.join('\n')}\n`,
      );

      const install = spawnSync(
        pnpmBinary(),
        [
          'add',
          '--dir',
          prefix,
          '--offline',
          '--ignore-scripts',
          '--store-dir',
          storeDir,
          '--package-import-method',
          'copy',
          tarball,
        ],
        {
          cwd: prefix,
          env: {
            ...process.env,
            HOME: home,
            XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
            XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
            XDG_STATE_HOME: path.join(root, 'xdg-state'),
          },
          encoding: 'utf8',
          timeout: 120_000,
        },
      );
      if (install.status !== 0) {
        throw new Error(`pnpm add failed: ${install.stderr}\n${install.stdout}`);
      }
      const bin = path.join(prefix, 'node_modules', '.bin', 'agentkit');
      expect(existsSync(bin)).toBe(true);

      const repo = path.join(root, 'repo');
      const repoHome = path.join(root, 'agent-home');
      const stateHome = path.join(root, 'agent-state');
      const configHome = path.join(root, 'agent-config');
      const dataHome = path.join(root, 'agent-data');
      const fakeBin = path.join(root, 'bin');
      for (const dir of [repo, repoHome, stateHome, configHome, dataHome, fakeBin]) {
        mkdirSync(dir, { recursive: true });
      }
      const opencode = path.join(fakeBin, 'opencode');
      writeFileSync(
        opencode,
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2.7.0; exit 0; fi\nexit 1\n',
      );
      chmodSync(opencode, 0o755);

      const git = (...args: string[]) => {
        const result = spawnSync('git', args, {
          cwd: repo,
          env: {
            ...process.env,
            HOME: repoHome,
            GIT_AUTHOR_NAME: 'AgentKit Release Test',
            GIT_AUTHOR_EMAIL: 'release@example.invalid',
            GIT_COMMITTER_NAME: 'AgentKit Release Test',
            GIT_COMMITTER_EMAIL: 'release@example.invalid',
          },
          encoding: 'utf8',
        });
        if (result.status !== 0) {
          throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
        }
      };
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'AgentKit Release Test');
      git('config', 'user.email', 'release@example.invalid');
      writeFileSync(
        path.join(repo, 'package.json'),
        `${JSON.stringify({ name: 'release-fixture', scripts: { test: 'node -e process.exit(0)' } }, null, 2)}\n`,
      );
      git('add', 'package.json');
      git('commit', '-q', '-m', 'base');

      const env = {
        ...process.env,
        HOME: repoHome,
        XDG_STATE_HOME: stateHome,
        XDG_CONFIG_HOME: configHome,
        XDG_DATA_HOME: dataHome,
        PATH: shellPath(fakeBin),
      };
      const run = (args: string[]) => {
        const result = spawnSync(bin, args, {
          cwd: repo,
          env,
          encoding: 'utf8',
          timeout: 60_000,
        });
        if (result.status !== 0) {
          throw new Error(
            `agentkit ${args.join(' ')} failed (${String(result.status)}): ${result.stderr}\n${result.stdout}`,
          );
        }
        return result;
      };

      const version = run(['--version']);
      expect(version.stdout.trim()).toBe('0.1.0');

      const preview = run(['init']);
      expect(preview.stdout).toContain('init plan:');
      expect(preview.stdout).toContain('.agentkit/config.yml');

      const init = run(['init', '--apply']);
      expect(init.stdout).toContain('init applied:');
      expect(existsSync(path.join(repo, '.agentkit', 'config.yml'))).toBe(true);
      expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);

      const adapter = run(['init', '--agent', 'opencode', '--scope', 'project', '--apply']);
      expect(adapter.stdout).toContain('agent=opencode');
      expect(existsSync(path.join(repo, '.opencode', 'plugins', 'agentkit.js'))).toBe(true);

      const doctor = run(['doctor']);
      const lines = doctor.stdout.split('\n');
      expect(lines).toContain('flags: none');
      expect(doctor.stdout).toContain('store permissions: ok=yes');
      expect(doctor.stdout).toContain('ledger: state=verified');
      expect(doctor.stdout).toContain('filesystem probe: ok=yes');
      expect(doctor.stdout).toContain('trust: check-set digest=');
      expect(doctor.stdout).toContain('state=untrusted reason=first-seen');
      expect(doctor.stdout).toContain(
        `location=${path.join(stateHome, 'agentkit', 'trust', '_trust.jsonl')}`,
      );
      expect(doctor.stdout).toContain('agent=opencode version=2.7.0');
      expect(doctor.stdout).toContain('confidence=observed');

      // Nothing was written into the real HOME/state; all state is isolated.
      expect(readdirSync(path.join(stateHome, 'agentkit'))).not.toHaveLength(0);
    },
    120_000,
  );

  it('keeps package metadata and license consistent with the release', () => {
    const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
      version: string;
      license?: string;
      files?: string[];
      bin?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    expect(pkg.version).toBe('0.1.0');
    expect(pkg.license).toBe('MIT');
    expect(pkg.bin?.agentkit).toBe('dist/cli.js');
    expect(pkg.scripts?.prepack).toBeDefined();
    expect(pkg.files).toContain('dist/');
    const license = readFileSync(path.join(projectRoot, 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');
    const changelog = readFileSync(path.join(projectRoot, 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain('0.1.0');
  });
});

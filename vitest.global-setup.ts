import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

export default function setup(): void {
  const root = process.cwd();
  const outDir = path.join(root, '.test-build');
  rmSync(outDir, { recursive: true, force: true });
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const result = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.children.json'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    throw new Error(`Child test build failed with status ${String(result.status)}`);
  }
  const hookBuild = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-hook.mjs')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (hookBuild.status !== 0) {
    throw new Error(`Hook bundle build failed with status ${String(hookBuild.status)}`);
  }
}

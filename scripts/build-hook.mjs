import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist');

/** Build the dependency-free CJS bootstrap and the lazily-loaded main bundle. */
export async function buildHookBundles() {
  await build({
    entryPoints: [path.join(root, 'src', 'hook', 'bootstrap.ts')],
    outfile: path.join(outdir, 'hook-bootstrap.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    legalComments: 'none',
    logLevel: 'silent',
  });
  await build({
    entryPoints: [path.join(root, 'src', 'hook', 'main.ts')],
    outfile: path.join(outdir, 'hook-main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    legalComments: 'none',
    logLevel: 'silent',
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildHookBundles();
}

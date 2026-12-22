const path = require('node:path');

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'schema-may-import-only-schema-zod-and-crypto',
      comment: 'spec §4.2: schema has no I/O and may import only itself, zod, and node:crypto',
      severity: 'error',
      from: { path: '^src/schema/' },
      to: {
        pathNot: [
          '^src/schema/',
          '^node_modules/zod(?:/|$)',
          '^node_modules/\\.pnpm/[^/]+/node_modules/zod(?:/|$)',
          '^(?:node:)?crypto$',
        ],
      },
    },
    {
      name: 'crypto-may-import-only-from-hash',
      comment: 'M0 decision: only src/schema/hash.ts may import node:crypto',
      severity: 'error',
      from: { path: '^src/schema/', pathNot: '^src/schema/hash\\.ts$' },
      to: { path: '^(?:node:)?crypto$' },
    },
    {
      name: 'crypto-may-import-only-from-hash',
      comment: 'M0 decision: only src/schema/hash.ts may import node:crypto',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/schema/hash\\.ts$' },
      to: { path: '^(?:node:)?crypto$' },
    },
    {
      name: 'store-may-import-only-schema-store-and-node-builtins',
      comment: 'spec §4.2 and M1 D1: store may import schema, store and Node built-ins (never crypto)',
      severity: 'error',
      from: { path: '^src/store/' },
      to: {
        pathNot: ['^src/schema/', '^src/store/'],
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'store-must-not-import-crypto',
      comment: 'M1 D1: node:crypto lives only in src/schema/hash.ts',
      severity: 'error',
      from: { path: '^src/store/' },
      to: { path: '^(?:node:)?crypto$' },
    },
    {
      name: 'adapters-may-import-only-schema-and-adapters',
      comment: 'spec §4.2: adapters may import schema and static adapter data only',
      severity: 'error',
      from: { path: '^src/adapters/' },
      to: { path: '^src/(store|pipeline|modules|cli|hook)/' },
    },
    {
      name: 'verify-must-not-import-guard',
      comment: 'spec §4.2: verify and guard never import each other',
      severity: 'error',
      from: { path: '^src/modules/verify/' },
      to: { path: '^src/modules/guard/' },
    },
    {
      name: 'verify-may-import-only-schema-store-and-verify',
      comment: 'spec §4.2: verify may import schema and store only',
      severity: 'error',
      from: { path: '^src/modules/verify/' },
      to: { path: '^src/(adapters|pipeline|cli|hook)/' },
    },
    {
      name: 'guard-must-not-import-verify',
      comment: 'spec §4.2: verify and guard never import each other',
      severity: 'error',
      from: { path: '^src/modules/guard/' },
      to: { path: '^src/modules/verify/' },
    },
    {
      name: 'guard-may-import-only-schema-store-and-guard',
      comment: 'spec §4.2: guard may import schema and store only',
      severity: 'error',
      from: { path: '^src/modules/guard/' },
      to: { path: '^src/(adapters|pipeline|cli|hook)/' },
    },
    {
      name: 'pipeline-may-import-only-lower-layers',
      comment: 'spec §4.2: pipeline may import schema, store, adapters and modules; not entry points',
      severity: 'error',
      from: { path: '^src/pipeline/' },
      to: { path: '^src/(cli|hook)/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: path.join(__dirname, 'tsconfig.json') },
    tsPreCompilationDeps: true,
  },
};

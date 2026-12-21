# ADR-0001: M0 foundation, toolchain and schema contract

- **Status:** Accepted
- **Date:** 2026-12-21
- **Deciders:** maintainer

## Context

M0 establishes the repository, tooling, strict TypeScript, dependency boundaries,
CI, pure schema layer, canonical JSON/hashing, and config schema required by
`PROJECT_SPEC.md` §4.2, §5, §9.1, §15, §16 and §17 (M0). It must not implement
M1 or later behavior.

## Decisions

### Runtime and package manager

- Node.js is pinned to `26.15.1` in `.nvmrc`, verified as the current LTS
  ("Lithium") from `nodejs.org/dist/index.json` on 2026-12-21. CI uses
  `node-version-file: .nvmrc`.
- `engines.node` is `">=26 <27"`. This narrows the spec's "Node.js LTS (≥20)" to
  the tested major and is intentional.
- pnpm is pinned through `packageManager` to `12.30.1`; `.npmrc` sets
  `save-exact=true`; `pnpm-lock.yaml` is committed; CI installs with
  `--frozen-lockfile`.
- pnpm's built-in `minimumReleaseAge` default of 1440 minutes (24 hours) remains
  in effect, with no release-age exclusions. The unapproved `vite@8.4.5`
  exemption was removed on 2026-12-21; while 8.4.5 remained locked,
  `pnpm install --frozen-lockfile` failed with
  `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` because 8.4.5 was published at
  `2026-12-21T08:26:27.367Z`. `pnpm-workspace.yaml` was removed because it
  contained only that exclusion.

### Dependencies

Only M0 dependencies are installed, at exact versions:

- `zod@4.6.7`: runtime validation for schema/config types (§5, §6.2, §7, §8,
  §10.2, §11, §9.1).
- `typescript@6.0.3`: strict type checking and plain `tsc` build. TypeScript
  7.x was not selected because `typescript-eslint@8.76.0` peers with
  `typescript >=4.8.4 <6.1.0`.
- `@types/node@26.6.12`: Node.js type declarations for `node:crypto` and tests.
- `vitest@5.1.2`: test runner (§15).
- `vite@8.4.4`: required non-optional peer of `vitest@5.1.2`
  (`^6.4.0 || ^7.0.0 || ^8.0.0`) for test module transformation. It is the
  newest version satisfying that peer range and older than pnpm's 1440-minute
  release-age cutoff (published `2026-12-15T11:32:38.322Z`); no release-age
  exemption is required.
- `eslint@10.17.0` and `typescript-eslint@8.76.0`: strict lint gate (§15.3).
- `dependency-cruiser@18.9.1`: mechanical enforcement of layer boundaries
  (§4.2, §15.3).

No database, event bus, daemon, adapter SDK, or other runtime infrastructure is
added. `yaml` is not installed in M0; config tests use object literals and YAML
loading belongs to M2.

### Build and dependency boundaries

- `build` runs plain `tsc --project tsconfig.build.json` with output in
  `dist/`. No esbuild/bootstrap bundle is built in M0; bootstrap bundling is M3.
- Source layer rules from §4.2 are enforced by dependency-cruiser. In addition:
  - `src/schema` may import only local schema modules, `zod`, and
    `node:crypto`.
  - Only `src/schema/hash.ts` may import `node:crypto`.
  - `verify` and `guard` must not import each other.
- A deliberately violating fixture lives outside the real source scan and is
  tested to fail on the named dependency-cruiser rule.

### Schema types and scope

- Zod schemas are provided for serializable data types defined in §5, §6.2,
  §8, §10.2 and §11, plus the §7 types referenced by §8 (`TreeIdentity`,
  `SnapshotMeta`, `TreeSnapshot`, `Consistency`).
- Function-bearing contracts that depend on spec-undefined types
  (`ParseCtx`, `AdapterEnv`, `Opts`, `ChangePlan`, `ApplyResult`, `ProbeResult`,
  `PluginOpts`, `GeneratedFile`, and therefore `Adapter`/`RuntimeBinding`) are
  deferred to M3 and recorded in `docs/UNRESOLVED.md`.
- The §8.3 `Requirement` type keeps required
  `checkId`, `minCoverage`, `allowPartialTree: boolean`. The §9.1 configuration
  representation is distinct: a completion requirement entry has required
  `check` and `minCoverage` and optional `allowPartialTree?: boolean`, with no
  default assigned in M0. This resolves the omission in the §9.1 YAML example.

### Canonicalization and hashing

- `canonicalize(value: unknown): string` accepts only the canonical JSON subset
  of §5.1. It throws `CanonicalizationError` with a stable `code` and value-free
  `path`; neither the message nor fields contain the offending value.
- It rejects non-finite and non-integer numbers, unsafe integers, `-0`,
  `undefined` (including property values), bigint, symbol, function, Date and
  other non-plain objects, sparse arrays, own symbol keys, cycles, accessor
  properties, and nesting deeper than the recorded depth cap of **512**.
  Accessors are never invoked. Own `"__proto__"` keys are handled as ordinary
  own data keys.
- `hash()` is implemented only in `src/schema/hash.ts` using `node:crypto`
  SHA-256 over UTF-8 canonical JSON, formatted `sha256:<lowercase hex>`.
  `canonicalize()` is the only canonicalization path used for hashing.
- Property tests use a dependency-free deterministic seeded PRNG with a fixed
  default seed printed on failure. Expected hash constants in tests are
  generated with an independent tool (e.g. `sha256sum`), not by the code under
  test.

### Configuration schema

- Unknown keys are rejected at every object level.
- `version: 1` and each check's non-empty `run` are the only required config and
  check fields. No defaults are assigned in M0.
- Fields implemented: `version`, `profile`, `checks.<id>` (`run`, `cwd`, `on`,
  `mutates`, `tools`, `env.affects`, `env.requires`, `env.pass`, `inputs`,
  `when.paths`, `timeoutMs`, `volatile`), `requirements.completion`
  (`check`, `minCoverage`, optional `allowPartialTree`), and `protected.paths`.
- Secret-named variables in `env.affects` are rejected with case-insensitive
  substring matching against `key`, `token`, `secret`, `password`,
  `credential`, `auth`. The credential-like-value warning is runtime behavior
  deferred to M2.

### CI

- GitHub Actions workflow on Linux and macOS, triggered by `push` and
  `pull_request`, never `pull_request_target`.
- Workflow permissions are `contents: read`; no secrets are used.
- Pinned action tags verified on 2026-12-21:
  `actions/checkout@v7.0.1`, `pnpm/action-setup@v6.1.1`,
  `actions/setup-node@v7.2.0`. SHA pinning is recorded as a follow-up in
  `docs/UNRESOLVED.md`.
- CI runs install (`--frozen-lockfile`), typecheck, lint, depcheck, test, and
  build.

## Consequences

- M0 can be verified locally on Linux; macOS verification requires CI.
- Later milestones must preserve these boundaries and record any new
  dependency or architectural decision in an ADR.
- `threat-model.md`, `compat-matrix.md` and other M5/M6 documentation are not
  created in M0.

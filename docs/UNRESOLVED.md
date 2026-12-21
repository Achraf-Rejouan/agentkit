# UNRESOLVED

Approved M0 issues and decisions. Items marked resolved are closed for M0;
follow-ups are non-blocking unless stated.

## M0-01 — Schema import allowlist

- **Sources:** `PROJECT_SPEC.md` §4.2, §16; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 and “Done when”.
- **Classification:** Approved decision (resolved).
- **Status:** Closed for M0.
- **Decision:** `src/schema` may import only local schema modules, `zod`, and `node:crypto`; only `src/schema/hash.ts` may import `node:crypto`. Enforced by dependency-cruiser and a negative fixture test.

## M0-02 — Spec-undefined types and function-bearing contracts

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 item 6; `PROJECT_SPEC.md` §7.4, §8, §11.2–§11.3.
- **Classification:** Approved scope decision (deferred).
- **Status:** Deferred to M3; non-blocking for M0.
- **Decision:** Types the spec never defines (`ParseCtx`, `AdapterEnv`, `Opts`, `ChangePlan`, `ApplyResult`, `ProbeResult`, `PluginOpts`, `GeneratedFile`, `Intent`) and the function-bearing `Adapter`/`RuntimeBinding`/`plan` contracts that depend on them are out of M0 scope. §7 types referenced by §8 (`TreeIdentity`, `SnapshotMeta`, `TreeSnapshot`, `Consistency`) are included.

## M0-03 — `allowPartialTree` in `Requirement` vs config YAML

- **Sources:** `PROJECT_SPEC.md` §8.3, §9.1.
- **Classification:** Genuine spec ambiguity, resolved by approval.
- **Status:** Resolved for M0; config default deferred to M2.
- **Decision:** Preserve the §8.3 `Requirement` type with required `allowPartialTree: boolean`. In the separate §9.1 configuration representation, completion entries have required `check` and `minCoverage`, plus optional `allowPartialTree?: boolean`. No default is assigned in M0.

## M0-04 — Property tests without a specified library

- **Sources:** `PROJECT_SPEC.md` §5.1, §15.1–§15.2; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 “Required tests”.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** Use a dependency-free deterministic seeded PRNG harness with a fixed default seed printed on failure. No property-testing dependency is added.

## M0-05 — Build script and CI bootstrap build

- **Sources:** `PROJECT_SPEC.md` §15.3, §17 (M0/M3); `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0.
- **Classification:** Approved decision (resolved).
- **Status:** Closed for M0; bootstrap build deferred to M3.
- **Decision:** `build` is plain `tsc --project tsconfig.build.json`; CI runs it. No bootstrap bundle is created in M0.

## M0-06 — GitHub Actions SHA pinning

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R8; M0 CI decision.
- **Classification:** Supply-chain follow-up.
- **Status:** Open follow-up; non-blocking for M0.
- **Decision:** Use verified version tags `actions/checkout@v7.0.1`, `pnpm/action-setup@v6.1.1`, `actions/setup-node@v7.2.0` in M0. Record SHA pinning as follow-up work before later releases.

## M0-07 — Node `engines` narrowing

- **Sources:** `PROJECT_SPEC.md` §16.
- **Classification:** Approved deviation, documented in ADR-0001.
- **Status:** Closed for M0.
- **Decision:** Pin Node `26.15.1` (verified current LTS “Lithium”) and set `engines.node` to `>=26 <27`, narrowing the spec's `>=20`.

## M0-08 — Explicit Vite peer dependency

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R8; `PROJECT_SPEC.md` §15, §16.
- **Classification:** Implementation detail, approved.
- **Status:** Closed for M0.
- **Decision:** Add `vite@8.4.5` as an explicit exact devDependency because `vitest@5.1.2` declares a non-optional peer; record the one-line justification in ADR-0001.

## M0-09 — `depcheck` script name

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 items 2 and 4.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** `depcheck` wraps dependency-cruiser only; the npm package named `depcheck` is not installed.

## M0-10 — `UNRESOLVED.md` initialization

- **Sources:** `MASTER_IMPLEMENTATION_PROMPT.md` R2, R9, §4 M0 item 2.
- **Classification:** Documentation decision (resolved).
- **Status:** Closed for M0.
- **Decision:** Initialize with a header plus the approved M0 issues, each recording ID, sources, classification, status, and decision.

## M0-11 — Canonicalization API, errors and depth cap

- **Sources:** `PROJECT_SPEC.md` §5.1; `MASTER_IMPLEMENTATION_PROMPT.md` §4 M0 “Required tests”.
- **Classification:** Implementation detail (resolved).
- **Status:** Closed for M0.
- **Decision:** Export `canonicalize(value: unknown): string`, throwing `CanonicalizationError` with stable `code` and value-free `path`; never include the offending value in messages or fields. Reject invalid numbers/values, non-plain objects, Date, sparse arrays, symbol keys, accessors, cycles, and depth exceeding the recorded cap of 512. Handle own `"__proto__"` safely. Expected hash constants are computed independently and recorded in tests.

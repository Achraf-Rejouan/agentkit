# M1 benchmarks (Store)

Recorded for the M1 "Done when" requirement (snapshot and verify on a large
sample repo; feeds experiments E4/E5/E12). **Linux only, non-gating**:
these numbers are machine-specific diagnostics, not thresholds enforced by
tests or CI. All measurements use the built `dist/` modules through
`scripts/benchmark.mjs`.

## Method

```sh
pnpm build
node scripts/benchmark.mjs
```

- **Environment:** Linux `7.3.9-arch1-1`, Node `v26.15.1`, CPU AMD Ryzen 5
  5500U with Radeon Graphics, run at `2026-12-23T17:16:38.081Z`.
- **Snapshot (this repo):** `takeSnapshot(cwd, { kind: 'worktree-raw' })`,
  2 warm-up runs then 5 timed runs (`n=5`).
- **Snapshot (synthetic 10k-file repo):** fresh `git init` repo with 100
  directories × 100 small files (`trackedCount=10000`), initial commit, 1
  warm-up run then 3 timed runs (`n=3`).
- **verifyStream (100k records):** 100,000 chained `event` records
  (`26,477,716` bytes, ~265 bytes/record), no ledger checkpoints, fresh state
  directory. Cold = first verification with no `VerifiedPrefix` cache; warm =
  3 subsequent verifications using the cache (`resumedFromSeq=100000`).
- **Lock acquisition (uncontended):** `acquireLock` + `releaseLock` on one
  stream base in a temp state directory; 10 warm-up cycles (first acquisition
  runs the filesystem probe and caches it) then 200 timed `acquireLock` calls
  (`releaseLock` untimed between samples).

## Results

| Measurement | n | Mean | Median | p95 | Min | Max |
|---|---:|---:|---:|---:|---:|---:|
| Snapshot `worktree-raw` — this repo | 5 | 51.85 ms | 51.92 ms | 52.27 ms | 51.08 ms | 52.27 ms |
| Snapshot `worktree-raw` — synthetic 10,000 tracked files | 3 | 423.43 ms | 420.60 ms | 432.47 ms | 417.23 ms | 432.47 ms |
| verifyStream cold — 100,000 records (26.5 MB) | 1 | — | 1091.68 ms | — | — | — |
| verifyStream warm (prefix cache) — 100,000 records | 3 | 86.74 ms | 91.71 ms | 92.11 ms | 76.41 ms | 92.11 ms |
| `acquireLock` uncontended | 200 | 0.37 ms | 0.36 ms | 0.46 ms | 0.33 ms | 0.55 ms |

Observed identities/outcomes: this-repo snapshot oid
`a6386be977a193235ee3a5864fafe50ddeaebeb4`; synthetic-10k oid
`dbd8025f32078037b6dcc154d5b2fc0ef50613ad`; cold and warm verification both
returned `state=verified` with `resumedFromSeq=100000` on warm runs.

## Notes

- Warm verification is ~12× faster than cold on the 100k-record stream: the
  cached prefix is hashed once for digest validation and only the suffix
  (empty here) is parsed, per §6.8.
- Snapshot cost scales near-linearly with selected file count (~52 ms for
  this repo, ~420 ms for 10,000 files); both passes are reads plus the
  consistency re-stat/re-read checks described in §7.3.
- Uncontended lock acquisition is sub-millisecond on this local filesystem;
  the 250 ms hook / 5 s CLI timeouts exist for contention, not for the
  normal uncontended path.
- Benchmarks are excluded from the repository's gating test suite and from
  Windows/macOS claims; only Linux numbers are recorded.

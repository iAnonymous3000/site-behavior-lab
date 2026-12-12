# Measuring the first v3 corpus request

With the pinned Node version and installed dependencies, run this from the
repository root. The optional argument models milliseconds per object-store
operation. It defaults to 100. Use 0 to isolate local work.

```sh
node scripts/benchmark-v3-corpus-startup.mjs 100
```

The script compiles the current checkout into a temporary directory and
calls the corpus GET handler in process. Each sample starts with a fresh
SQLite file and all reports in `public/v3/manifest.json`. The `published`
sample starts with the current generation markers in object storage. The
`empty` sample has to publish them. Both intercept signed requests in memory
using dummy credentials. No network connection, scan or provider account is
needed. Compilation and fixture setup sit outside the timed interval.

- `coldMs` measures the first stats request through reading the response.
  `warmMs` measures the next request on the same runtime.
- `coldOperations` counts object requests during the first read.
  `peakInFlight` counts the most requests waiting at once.
- A non-200 response, different statistics from the committed snapshot or
  missing or unexpected report IDs fails the run.

For a comparison, run the same script on both revisions with identical
dependencies, delay and manifest SHA-256. Repeat in fresh processes and
compare medians. The regression tests in
[`lib/v3-corpus-hydration.test.ts`](../lib/v3-corpus-hydration.test.ts)
check the concurrency limit, generation checks, rollback and recovery
without relying on wall-clock timings.

## December 12, 2026 comparison

Three paired runs on macOS ARM64 used Node 26.14.0, the same script on
[the previous source](https://github.com/iAnonymous3000/site-behavior-lab/tree/5143f7f54948cc7c7cdb349c73e0a59d5e0843dc)
and the batched implementation, and 100 ms per simulated object operation.
Both read all 27 IDs and matched the statistics for manifest SHA-256
`5824312476f4b4d0d3a83d48bfa5408df847ba3ba183b799364fcbc07f8f321b`.

| Initial object store | Previous median | Batched median | Previous requests | Batched requests |
|---|---:|---:|---:|---:|
| Published markers | 13.55 s | 3.99 s | 118 | 52 |
| Empty | 10.77 s | 3.47 s | 92 | 48 |

The previous implementation waited for every read in turn. The new one
can read six objects at once and checks the shared generation again before
each local transaction. Corrections and writes to object storage stay ordered.
If hydration is incomplete the endpoint returns 503 with `Retry-After`.
After 30 seconds the next callers share one retry.

The production probe keeps its ten-second deadline. This local exercise
models object latency and excludes container launch, routing, a Next.js
server, provider congestion and network failures. A fast result cannot
establish live latency or identify the cause of a historical timeout.

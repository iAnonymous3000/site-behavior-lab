# The Turnstile probe cache

`TurnstileProbeCache.tla` states the cache behind `GET /api/health/public-ingress`
(`createTurnstileProbeCache` in `lib/turnstile-probe-cache.ts`, called from
`publicIngressPreflightResponse` in `cloudflare/container-worker.ts`) in each
form it has had, and six properties a caller of `get()` relies on.

| Form | Code | What TLC finds |
| --- | --- | --- |
| `pending` | `cachedTurnstileConfigurationProbe` at `3b093595`, replaced by `974626e0` | `OwnIO`, `BoundedAge` broken |
| `capped` | `lib/turnstile-probe-cache.ts` at `fb617874`, replaced by `844eddf9` | `NoInventedAnswer`, `BoundedAge`, `Latest` broken |
| `late`, `CancelRunsFinally = FALSE` | `844eddf9` with lost cleanup | `Latest`, `CounterTrue` broken |
| `current` | The implementation in `lib/turnstile-probe-cache.ts` | every property holds |
| `uncapped` | seeded fault: `current` without its cap | `CapStep` broken |
| `current`, `CancelRunsFinally = FALSE` | A cancelled request loses its cleanup | every property holds |

The properties, each in one sentence:

- `OwnIO`: a live request never awaits a probe a cancelled request owned.
- `NoInventedAnswer`: every answer `get()` returns is one some probe returned.
- `BoundedAge`: an answer read from the cache settled no longer ago than its hold time plus one probe deadline.
- `Latest` holds when a slow probe cannot overwrite the result of a newer, completed probe.
- `CounterTrue` counts running probes and any abandoned reservation through its deadline. No abandoned reservation is counted past its deadline.
- `CapStep`: a probe starts while `TURNSTILE_PROBE_MAX_IN_FLIGHT` are counted only when no answer is there to read within the age bound.

## Bounds and what is left out

One isolate, one secret, four requests that each call `get()` once, ticks
0 to 7. The code's constants are scaled: `SettledTTL = 4`,
`UnavailableTTL = 1`, `Deadline = 1`, keeping the real ones' order
(60 000 > 5 000 = 5 000 ms) and the comparisons the code makes. A probe may
return any of the three results at any tick up to its deadline. Rejection
produces the short-lived unavailable result. Caller numbers are assigned by
arrival order. Any permutation of settlement order remains possible. A cancelled
request's probe never settles. Local workerd runs a cancelled request's
`finally` (measured with Miniflare 4.20260730.0), which is why `current.cfg`
sets `CancelRunsFinally = TRUE`; the `FALSE` row records what would follow if
production did not.

Left out: a second secret, the Siteverify call itself
(`probeTurnstileConfiguration`), more than one isolate, and anything about
whether these properties are the ones the preflight should promise.

## How the code is held to it

`lib/turnstile-probe-cache-walk.test.ts` runs in the unit tests. It walks
four callers and up to two clock advances against the real `createTurnstileProbeCache`,
with the clock stopped at each instant the code's comparisons can tell apart,
and checks `OwnIO`, `NoInventedAnswer`, `BoundedAge`, `Latest` and `CapStep` on what
`get()` returns and when the probe is called. It also holds the two past
forms and the seeded fault to the same walk and requires each to be caught by
the observable properties. The code walk also flags a new request during a fresh hold as a cost violation. `CounterTrue` is not observable from outside
the function, so only TLC checks it.

## Run

```sh
node scripts/tla-turnstile-probe-cache.mjs --jar tla2tools.jar [--java /path/to/java] [--workers 4]
```

It runs TLC once per form and property (36 runs) and fails unless every
answer is the table's. In the December 21, 2026 local run, all 36 answers matched. Each
`current` run reached 889,793 or 915,244 distinct states. Both cancellation
models passed their six checks. These counts refer to the finite model.

## Keeping it in step

The model assumes time only advances. When the wall clock steps back,
the implementation checks every reservation deadline and declines a cached
answer with a negative age. One separate regression covers the out-of-order
deadlines. TLC does not test that clock jump.

The unit tests check these SHA-256 pins from the repository root (UTF-8
with LF line endings). They also check the five-second probe timeout and
the cache setup and call in `cloudflare/container-worker.ts`. A pin checks
source identity only. Review the model against the implementation, run
the implementation walk and repeat the command above before updating
these lines. A change in expected outcomes also requires reviewing the
table and the runner's `EXPECTED` array.

```text
3427d610660a30455c4895185c7ec0c418ee71f886ffd4423fe461ae95278ccd  lib/turnstile-probe-cache.ts
e328da39445061e7285b016cd4a8ece3e7aa9de8c24e1bf260f5253a2e9c6124  specs/turnstile-probe-cache/TurnstileProbeCache.tla
5691b1f67c035affa35626a68d119cd8a3f6ad78179ac8839644b78c322b5d00  specs/turnstile-probe-cache/current.cfg
ea464e09736c9b261f4ccf4c659f02800dc7e420a7bc83cfc355bf5106a32a5d  scripts/tla-turnstile-probe-cache.mjs
c858c384124d90cf73f71d9ab1bb114e77de75d3258a48faf309639b2f8d590d  scripts/tla-tools-lib.mjs
```

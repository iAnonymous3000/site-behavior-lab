# Filter engine review on 2026-12-23

This review covers only the change from
`2c24b3a8d57aa3e2f9331af0925dfbf7a1a93a4b` to
`38d57f64d03a486e9e500423a115d02f9d1a2c91`. It enables regex handling in
adblock-rust 0.13.7. Standard mode also checks for a same-site match hidden
by another list's winning rule. The additional check requires the full
ruleset to block and retains exceptions and list line numbers.

The maintainer authorized a one-time exception to the external staging
panel for this rebuild. No external visits ran. The checks below establish
local behavior and artifact consistency. They provide no field estimate,
native Brave accuracy estimate or staging deployment evidence. The ordinary
CI, attestation, promotion and live proof requirements still apply.

## Inputs

Both builds use Rust 1.96.1, wasm-bindgen 0.2.130 and Binaryen 117.
Cargo.lock, the 31-source filter snapshot, Playwright 1.66.1, Chromium,
the container image, tldts 7.6.8 and Rust psl 2.1.277 are unchanged.
The two suffix datasets remain independent. The Cargo feature changes
the build metadata for `adblock` and `sbl_adblock_wasm` only.

| SHA-256 | Before | After |
|---|---|---|
| Filter Wasm | `8552e2e8a0873f54bfe933fcdbb17230c891874836d37fc9028a17bf0e534896` | `f161ffb4a082f19f6041cb0ae6c9570c4a2b58d46cef01051b4390dbaaa2eafb` |
| Compressed lists | `770a90658c116eab5152cd53453c55d54e53448c5345cc04654f08a3c44b6395` | Same |
| Historical decision snapshot | `7fe4357c7471fe3535b7f780117d56aa459c42099d4b31c5cc350bf2d94d24c1` | Same |

All four output files matched two clean builds on Apple Silicon using
[the pinned procedure](toolchain-epoch.md#rebuild-the-ad-block-engine).
The contract remains integrity-only. The [release decision](supply-chain-assurance.md#the-pinned-rebuild)
does not count a local rebuild as enforced provenance.

## Controls

The [historical comparison](toolchain-epoch.md) used separate clean
checkouts, each with its own `npm ci`. All 1,029 decisions matched,
including modes and reasons. Reader corrections already present in both
checkouts are outside this comparison.

Nine in-memory controls used the compiled modules from the two checkouts
with network access disabled. Both modules saw the same inputs.

| Input | Before | After |
|---|---|---|
| Same first-party script rule as another list | Aggressive only | Both modes |
| Overlapping first-party script rule | Aggressive only | Both modes |
| Both overlaps with an exception, two cases | Neither | Neither |
| Regular expression for a same-site script | Neither | Aggressive only |
| Regular expression allowing an otherwise blocked same-site script | Aggressive only | Neither |
| Ordinary same-site rule | Aggressive only | Aggressive only |
| Ordinary cross-site rule | Both modes | Both modes |
| Snapshot overlap for `autoblog.com/.api/admiral`, XHR lookup only | Aggressive only | Both modes |

For repeatable rule fixtures see the Rust tests under
[the wrapper](../tools/adblock-wasm/src/lib.rs) and the
[compiled checks](../lib/adblock-engine.test.ts). Compare new measurements
within `sbl-v3.33.0`. Filter changes can alter every downstream observation
when a script runs or stops running.

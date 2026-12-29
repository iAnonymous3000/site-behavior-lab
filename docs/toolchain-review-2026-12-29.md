# Filter engine review on December 29, 2026

This is a local evaluation of adblock-rust 0.14.0. There was no staging
deployment, external visit or panel result. The December 26 exception to
the [staging procedure](toolchain-epoch.md) does not cover it. Adoption needs
that procedure or a new decision by the maintainer.

## What changed

The reference is `9e5d58f6c2dceb02ee88dabd4999d8ca1fed2537` (v3.39).
The candidate is v3.40. Both use Node 26.15.1, Playwright 1.66.1, Chromium
161.0.8219.4, tldts 7.6.10, Rust psl 2.1.277 and the December 21 filter list
manifest `767196b5ff81f02a7c62ee0359a35180bd5da45717aa996818e2c9b461bce0c4`.

| Input | Reference | Candidate |
| --- | --- | --- |
| adblock-rust | 0.13.11 | 0.14.0 |
| WebAssembly SHA-256 | `c790df023191883997e2c55635ed36a167481d9e01a6e86565f151ffd129b5a9` | `bd83e4ef92a8ee83980219e50281da3e188425f9afbfebffc0b0192de16097c7` |

Version 0.14 removed the tags that switched `strict1p` and `strict3p` rules
for each request. The wrapper now compiles one ruleset for requests to the
same host, one for other hosts and one for requests without a source host.
Loading takes about one second instead of half a second. A lookup takes the
same time.

## Decisions that change

- A rule that names popups together with a page, frame, script or XHR type
  now applies to that type. Earlier engines dropped the whole rule. The
  snapshot has 69 blocking rules and 2 exceptions of this kind.
- Strict party rules with equal options no longer merge. The earlier wrapper
  could apply a `strict3p` pattern to the same host, or drop a group of
  patterns when one used an unsupported expression. Two Rust tests cover
  this. Both fail on the reference.

## Evidence and limits

- All 9,275 distinct requests in the published reports gave identical
  decisions and attribution. Those addresses are reduced, so many
  path-specific rules cannot match them.
- 583,862 synthetic requests derived from the filter rules gave 187 changed
  decisions. Every one names a popup rule. With those rules removed, none of
  574,895 requests changed.
- 966 requests aimed at the strict party rules gave 10 changed decisions, all
  from the merged patterns described above.
- The corpus neutrality snapshots contained the same 1,029 decisions. Both
  files had SHA-256
  `050aae9cdf079fc5bc4cf8d972cacb7ec8ec1e2d9c272a4f1311c6a46584289d`.
- The controlled pairs matched on all fields except versions, launch order
  and elapsed time.
- Two clean builds matched on Linux x64. The recorded crate metadata in
  `build-pins.json` still comes from 0.13.11. Record it again on Apple
  Silicon and rebuild before adoption. The module digest will change.

These checks do not estimate how often the changed rules match on real sites.

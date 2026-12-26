# Filter and site boundary review on December 26, 2026

The maintainer authorized a one-time controlled comparison for these two
pins, in place of the 30 third-party visits in the [staging procedure](toolchain-epoch.md).
There was no staging deployment or external panel result. This decision
requires two matching clean builds, identical historical decisions, a
controlled comparison and local validation. CI, source attestation,
promotion and live readback remain required. It does not apply to future
changes or establish real-world accuracy.

## What changed

The reference is `d36b970bf9a8fe11949826b1b58908e0ecaa555c` (v3.35).
The measurement candidate is `aa5466207d0934890e6cca3eefd3eb1ec36ac411`
(v3.36). These two clean checkouts used separate installs of the locked
dependencies, Node 26.15.1, npm 11.21.3, Playwright 1.66.1 and Chromium
161.0.8219.4. Both used the December 21 filter list manifest
`767196b5ff81f02a7c62ee0359a35180bd5da45717aa996818e2c9b461bce0c4`.
That list refresh is a separate measurement change.

| Input | Reference | Candidate |
| --- | --- | --- |
| adblock-rust | 0.13.7 | 0.13.11 |
| Rust psl | 2.1.277 | 2.1.277 |
| tldts | 7.6.8 | 7.6.10 |
| WebAssembly SHA-256 | `f161ffb4a082f19f6041cb0ae6c9570c4a2b58d46cef01051b4390dbaaa2eafb` | `c790df023191883997e2c55635ed36a167481d9e01a6e86565f151ffd129b5a9` |

The 0.14 API removed tag operations used by the first-party and
third-party checks. Moving to that API requires an independent design
and validation of those semantics. Dropping the checks would change
the experiment. The compiled Rust resolver and JavaScript suffix list
have separate update schedules. Twenty private suffix entries appeared
and nine disappeared in the JavaScript trie. A new or removed suffix can
change where the reader draws a site boundary.

## Evidence and limits

- The [pinned rebuild](supply-chain-assurance.md#the-pinned-rebuild) ran
  twice in separate paths, with a fresh Cargo home for the second build.
  Both matched all four files on Apple Silicon. The checked-in build
  contract still verifies integrity only.
- The corpus neutrality snapshots of both checkouts contained the same
  1,029 decisions and reasons. Both files had SHA-256
  `050aae9cdf079fc5bc4cf8d972cacb7ec8ec1e2d9c272a4f1311c6a46584289d`.
  This is a reader compatibility check. It cannot predict new visits.
- A separate offline comparison parsed 55,103 distinct hostname candidates
  from public and library text and JSON, including dotted strings that may
  be invalid. With hostname extraction disabled, both private-domain
  settings gave identical results across 110,206 comparisons.
- `npm run --silent test:v3:fieldwork -- --controlled-pairs` ran the
  same loopback fixtures on each revision. Both matched all 46 scheduled
  detector cases. The eight visits counted 7, 7, 7, 6, 6, 7, 6 and 6
  requests, matching the receiver in every slot. No delivery was
  unconfirmed. The timing experiment on each revision recorded the
  300 and 1,000 ms timers in all eight shorter windows and additionally
  the 1,800 ms timer in all eight longer windows. Neither window captured
  the 2,700 ms timer. This blind spot is independent of the pins.
  Elapsed time and randomized launch order varied.

The first validation run also identified missing package-manager metadata
in the regenerated lockfile, stale dependency counts and a checkout path
that tripped a log-redaction test. The corrections restore the npm pin and
documentation and isolate the test from a Node loader warning. They do
not change the resolved packages. Historical report bytes remain unchanged.

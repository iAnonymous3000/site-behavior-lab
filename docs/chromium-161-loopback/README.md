# Chromium 161 qualification

The prior build is [0ce2096a](https://github.com/iAnonymous3000/site-behavior-lab/commit/0ce2096a6f2ff3ea41c8697b0f21faf50d785d38).
The accepted browser candidate is [42f0bbe9](https://github.com/iAnonymous3000/site-behavior-lab/commit/42f0bbe9fac2ea355673fabe0190cc88bb2a1f74).
Each comparison records both full Git revisions, browser versions and
individual counts.

## Decision on December 21, 2026

The maintainer authorized a one-time exception to the
[external staging panel](../toolchain-epoch.md#3-exact-build-staging-ab)
for this browser change, conditional on the clean local builds passing
the controlled comparison and all local gates. No staging resources were
created and none of the five third-party sites were visited for this check.
The usual external panel continues to apply to later upgrades. The
corpus-neutrality, CI, exact-source attestation, promotion and live
verification requirements are unchanged.

| Component | Baseline | Candidate |
| --- | --- | --- |
| Playwright | 1.65.1 | 1.66.1 |
| Chromium | 159.0.8154.6 | 161.0.8219.4 |
| Headless shell revision | 1255 | 1260 |
| Node.js | 26.15.0 | 26.15.1 |
| npm | 11.21.3 | 11.21.3 |
| Ubuntu snapshot | 20261217T000000Z | 20261221T000000Z |

The Playwright image index moved from
`sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579`
to `sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199`.
The [upstream sandbox profile](https://github.com/microsoft/playwright/blob/v1.66.1/utils/docker/seccomp_profile.json)
matched the vendored file byte for byte. Both Linux Node executables matched
the official x64 and arm64 archives. The local Linux amd64 runtime inventory
contained 502 OS packages. The ledger tracks them as unreviewed. CI repeats
that inventory on the deployable image. The adblock engine, 31 lists, entity
catalog and tldts were held fixed.

Chromium 161 passed the preload navigation check before the worker fix
but failed three of 87 checks across the preload and two worker suites.
The [browser qualification notes](../toolchain-epoch.md#browser-qualification)
describe the event ordering and the disabled-debugger acknowledgment.
The compatibility tests preserve the timeout on a blocked worker and reject
a response from another session. The v3 scanner still reports gaps when
it cannot observe a worker.

The effective launch arguments also changed. Playwright added
`SuppressFullscreenFromUnfocusedView` to its single disabled-feature
switch. The scanner matches that full switch, preserves the new default
and removes only `ThirdPartyStoragePartitioning` from the list. Verify
the browser's command line and the separate stores in nested cross-site
frames with `v3-storage-partitions.test.ts` on each upgrade.

In a separate loopback control, the unmodified page, iframe, classic,
module, shared and service workers all changed from an absent GPC property
on 159 to a native getter returning `false` on 161. Neither control sent a
`Sec-GPC` header. A site that checks for API presence alone could react
differently. The qualification tests require the new off state and still
check the opt-in signal and received headers independently. Keep reports
from the two browser versions in separate measurement cohorts.

## Controlled comparison

Five deterministic loopback fixtures run three times each in forward order
on the baseline and reverse order on the candidate. Both use desktop GPC
with consent observation, scrolling, input and policy checks enabled.
There is no external DNS lookup for the fixture, no public scan admission,
no upload and no hosted retention. The test resolves CNAME chains locally,
bypasses the public proxy, uses short dwell periods and saves only counts,
conditions, build information, coverage, fixed fixture paths and a hash
of each synthetic report. The results cannot establish behavior on public
websites, geographic variation, real DNS or CDN behavior, or hosted capacity.

The clean candidate repeated the initial counts on all 15 visits.
All 45 fixture and metric combinations matched the baseline, with
no exclusions or within-build spread. All 164 focused checks passed on
macOS and Linux arm64. A supplemental emulated x64 run skipped one
short-lived worker fixture. The [native Linux x64 runs](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/50900531013)
exercised that fixture in both lanes with no skips.

The [separate investigation workspace check](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/50900530929)
found a stale browser pin in the private offline fixture. That fixture
was outside the original local browser checklist. The follow-up aligns
its two entry points and checks compilation with the exact files and
dependencies available to the scanner stage. The [upgrade checklist](../toolchain-epoch.md)
now includes that suite. The private recorder remains offline.

| Fixture | Requests | Third-party requests | Third-party domains | Cookies | Storage entries | Fingerprint events |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty document | 1 | 0 | 0 | 0 | 0 | 0 |
| First-party analytics and controls | 3 | 0 | 0 | 2 | 0 | 1 |
| Cross-site frame and resources | 6 | 4 | 1 | 0 | 0 | 0 |
| Storage and canvas | 1 | 0 | 0 | 0 | 2 | 1 |
| Dedicated worker and scroll | 5 | 0 | 0 | 0 | 0 | 0 |

The remaining three counts were zero throughout. These fixtures provide
negative controls for known trackers, third-party cookies and predicted
Shields blocks. Positive controls for these capabilities belong to the
scanner suites. Only the first-party fixture has an eligible input field
and a policy link. The other four have matching gaps for those two probes.
The comparator retains these gaps. The separate historical comparison
found no changes in the 1,029 managed reports.

## Repeat locally

Use two clean checkouts and an empty evidence directory outside them.
Set `BASE`, `CANDIDATE` and `EVIDENCE` to their absolute paths. Keep the
candidate scripts fixed for both runs. In each checkout first select the
Node version in its own `.node-version`, install the lockfile with `npm ci`
and install the matching browser with `npx playwright install chromium`.
Run these commands in a clean environment without deployment credentials.

```sh
DRIVER="$CANDIDATE/docs/chromium-161-loopback"
cd "$BASE"
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node "$DRIVER/controlled.mjs" forward "$EVIDENCE/159.json"
npm run corpus:audit-neutrality -- snapshot --out "$EVIDENCE/baseline.json"

# Switch to the candidate's Node version before the next command.
cd "$CANDIDATE"
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node "$DRIVER/controlled.mjs" reverse "$EVIDENCE/161.json"
node "$DRIVER/compare.mjs" "$EVIDENCE/159.json" "$EVIDENCE/161.json" "$EVIDENCE/controlled.json"
npm run corpus:audit-neutrality -- snapshot --out "$EVIDENCE/candidate.json"
npm run corpus:audit-neutrality -- compare --baseline "$EVIDENCE/baseline.json" --candidate "$EVIDENCE/candidate.json"
```

The local output has its own `controlled-loopback-only` identifier. Keep it
separate from staging receipts. A matching count says nothing about a
different site or a detector for which the fixture produced no positive event.

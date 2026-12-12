# What the post-RC checks establish

The production reference is `v1.0.0-rc.1`. The changes below are for the next
candidate. The [release contract](v1-release-qualification.md) still requires
its existing evidence. These local checks cannot qualify a hosted workspace or
supply the two deferred research results.

## Reproduce the local measurements

Use the Node and npm versions pinned in the repository, installed dependencies
and the matching Playwright Chromium. Run from the repository root. Each
measurement compiles the current source in a temporary directory. Save the
output outside the checkout if comparing two runs.

```sh
out=$(mktemp -d)
npm run --silent test:v3:detectors > "$out/detectors.json"
npm run --silent test:v3:repeatability > "$out/repeats.json"
npm run --silent test:v3:repeatability > "$out/repeats-again.json"
```

Inspect the results and check each exit status. The detector command prints
all outcomes. Its unit tests enforce the expected controls. The browser command
also exits unsuccessfully if a planned visit is missing, a complete report
disagrees with the local server or either control fails. Neither command needs
a Cloudflare account, a production target or a public scan.

### Detector cases on December 12, 2026

The sender supplies the expected recipient or event in each of 51 constructed
requests and frames. The same panel ran against the producers at `c79ac5b0`
and the updated `sbl-v3.5.0` code. Its source SHA-256 was
`6b5eed93062615fa90654c7d4f86b4f611cae979359d92d7614619776f127696`.
The table includes every case with a known reference and a determinate result,
including the known miss beyond the inspection limit.

| Detector | Build | True positives | True negatives | False positives | False negatives | Unknown reference | Withheld prediction with known reference |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Typing | Previous | 11 | 13 | 0 | 3 | 1 | 0 |
| Typing | Updated | 13 | 13 | 0 | 1 | 1 | 0 |
| Advertising and analytics events | Previous | 10 | 7 | 3 | 1 | 1 | 1 |
| Advertising and analytics events | Updated | 11 | 10 | 0 | 0 | 1 | 1 |

Of the 47 ordinary and challenge cases, 41 matched before the changes and 47
matched afterwards. All 11 positive event labels matched. The six corrections
cover fully escaped test values, Base64 JSON, a first-party Meta form and three
lookalike paths on X, LinkedIn and Reddit.

Four cases exercise limits. One known typing value after 130,000 characters
remains undetected. A large event body yields an unknown prediction. A missing
body and truncated JSON have unknown references. Unknown evidence earns no
credit. The live collector can also clip a body at 64,000 characters, before
the typing decoder's 128,000-character inspection limit. Separate regression
tests cover clipped payloads and Chromium's encoding of binary WebSocket data.

These examples guided the fixes. They cannot estimate accuracy on unseen
websites. An accuracy claim needs a new sample, independently established
reference labels, explicit coverage counts and uncertainty for each detector.

### Repeat visits on December 12, 2026

Each run started 30 independent Chromium processes. Six visits per page used
fresh storage. The server recorded requests independently. The scorer checked
the request multiset, report schema, visit conditions, coverage, page bytes
and scanner provenance before comparing eligible observations. The scroll
fixture also required a completed scroll phase and an observed scroll request.

| Local page | Eligible visits per run | Requests per visit | Third-party requests | Distinct third-party hosts |
| --- | ---: | ---: | ---: | ---: |
| First party only | 6 of 6 | 3 | 0 | 0 |
| Two vendors | 6 of 6 | 5 | 2 | 2 |
| Mobile scroll | 6 of 6 | 5 | 1 | 1 |
| Alternating vendor and extra request | 6 of 6 | 4 or 5 | 1 | 1 |
| Request cap | 0 of 6 | 2 recorded of 5 | Excluded | Excluded |

Both runs gave the same counts. Each run matched all 78 server requests on
the three fixed pages. Third-party host sets agreed in all 45 within-page
pairs, including 15 pairs with two empty sets. The pairs reuse visits.
Timings varied. In the changing control, host counts stayed constant while
the median pairwise Jaccard similarity fell to zero. Each capped visit
disclosed three missing requests and was excluded from comparisons.

The visits were sequential on one machine with short dwell times and
loopback routing. They do not exercise public DNS, the production proxy or
the policy and typing phases. Keep the [original correction](../research/repeatability/RESULT.md)
and the [uncollected successor study](../research/repeatability-2/PREREGISTRATION.md)
separate. Before collecting field data, fix the sample, instrument, allowed
targets, exclusion rules and analysis in advance.

## Owner-only workspace

Run `npm run test:investigation:all`. The case replay uses copies of recorded
outputs, a local Access signing key, the start's registered handler, real
workerd Durable Objects and a local bucket. It runs an exploratory baseline
and instrumented attempt, verifies six objects against their recorded
digests, reopens the case and checks the timing and script-label limits in
the owner view. A request without a token must be denied. Separate tests
exercise malformed records, partial evidence, receipt mismatches and
interrupted writes.

The runner accepts evidence only after checking the full bundle. A missing or
partial instrument yields an incomplete attempt. A late recorder carries an
explicit row limit even if all instruments completed. Cleanup has its own
status. The scanner stage now matches the repository Playwright image and
six locked packages. The historical [toolchain record](toolchain-epoch-2027-01.md)
describes the earlier mismatch.

### Before a private visit

1. Reproduce the full sealed fixture run with the exact S4 recorder digest
   from the [S5 Dockerfile](../investigation/runner/s5/Dockerfile). The
   scanner stage alone cannot show recorder isolation, process cleanup or
   fresh-container behavior. A diagnostic subset has no pass verdict.
2. Bind an owner-approved target and scenario to the frozen case plan.
   The private entry checks the supervisor's four start values and image
   against a separate read-only plan at `/run/sbl/plan.json`. No component
   provisions that file today. Keep starts closed until a trusted delivery
   path and control-run writer have been tested. An exploratory exception
   must remain distinguishable from a successful control.
3. Prove recovery and verified deletion for all retained private bytes,
   including interrupted uploads and unreferenced objects. Confirm the
   retention policy and the handling of failed deletions before collection.
4. Qualify an isolated Access application, owner identity, bucket and
   container lifecycle. Test denied access, restart, cancellation, cleanup
   and purge before any owner traffic. Leave preview addresses, public
   storage, publication and export disabled.

## Reliability and release

Health checks keep their existing deadlines. A read error identifies corpus
statistics, corpus listing, report JSON or PDF, plus the elapsed time and
phase. Use the next live occurrence to attribute a timeout. Historical errors
without those fields cannot establish which read failed.

Measure how often the checks actually run. On December 11, 2026 Pacific
time the workflow requested 96 checks. The Actions API returned three runs
with the schedule event, two successful and one failed. Those runs predate
the release candidate deployment. The missing observations leave service
availability unknown between checks. Manual deployments and reruns cannot
fill those intervals.

To reproduce the count, query the complete time window and keep the run IDs
so that retries of the same run do not inflate coverage.

```sh
gh api --paginate \
  'repos/{owner}/{repo}/actions/workflows/production-health.yml/runs?event=schedule&per_page=100&created=2026-12-11T08%3A00%3A00Z..2026-12-12T07%3A59%3A59Z' \
  --jq '.workflow_runs[] | [.id, .created_at, .conclusion, .display_title] | @tsv'
```

Before depending on a fixed detection interval, verify delivery with an
independent monitor that also detects missed checks. The existing
`production-health` repository dispatch event can request a fresh check.
Keep its evidence distinct from scheduled observations.

The formal report and lane totals now read the same raw test stream.
Separate checks still reject missing summaries, skipped tests, unexpected
outcomes and missing counterexamples. Matching bounded model results say
nothing about unmodeled browser or hosting behavior.

Keep production on the release candidate until the private milestone is
demonstrated. A later promotion still needs green checks on the exact
source, its verified attestations, the promotion App and live verification.

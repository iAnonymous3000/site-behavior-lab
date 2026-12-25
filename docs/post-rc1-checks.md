# What the post-RC checks establish

These checks use [`v1.0.0-rc.1`](release-receipts/1.0.0-rc.1/release-receipt.json)
as the baseline. The [v1.0.0 receipt](release-receipts/1.0.0/release-receipt.json)
records the public release under the [qualification contract](v1-release-qualification.md).
The local checks below cover specific cases. They cannot qualify a hosted
workspace or establish detector accuracy and repeatability in the field.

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
all outcomes and fingerprints the project source and compiled modules loaded
during that run. It excludes unrelated tests and third-party dependencies.
Its unit tests enforce the expected controls. The browser command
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
separate.

The [December 17 repeat visits](../research/v3-fieldwork/README.md#december-17-2026-results)
measured request counts and domain sets on the published homepages in
fresh browsers. That exercise uses the public proxy and real websites.
The sites can change between visits, so it cannot isolate scanner variance
the way the fixed loopback pages can.

## Public examples

The [December 12 capture](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48966130749)
used [source 280c2305](https://github.com/iAnonymous3000/site-behavior-lab/commit/280c2305f3b5088346819dc048a1aa7027f77dda),
scanner `sbl-v3.5.0` and Brave list manifest
`4ed57f0a7ff1c31d7c276cab1d888f30388a87a8e9eb893a28288ddced6199d5`.
The Ubuntu runner attempted desktop scans of 28 homepages. Each saved scan
records three visits, one baseline and one each for Shields Standard and GPC.
[The scan log](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48966130749/job/150606254632)
shows that The New York Times returned
HTTP 403 and was omitted. The other 27 include all 18 domains in the
[RC snapshot](https://github.com/iAnonymous3000/site-behavior-lab/tree/v1.0.0-rc.1/public/v3).
Use that archive to retrieve earlier report IDs after a rotation.

| Evidence in the 27 reports | Complete | Partial | Skipped |
| --- | ---: | ---: | ---: |
| Baseline network requests | 20 | 7 | 0 |
| Baseline typing test | 4 | 4 | 19 |

Nineteen reports contain both comparison rows, one contains one row and
seven contain neither. A missing comparison gives no estimate of the effect.
Complete network coverage describes what the scanner could observe. It
cannot establish that a visitor received ordinary page content. For example,
each CNN visit recorded a single HTTP 200 document of 647 or 648 encoded
bytes and no subresources. The reason is unknown.

These curated examples cannot establish prevalence, field accuracy or
repeatability. They predate final qualification and describe the build
recorded in each report. Later public snapshots can change independently.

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

### What the offline rehearsal checks

The test supervisor pins a synthetic image configuration, build identity
and reserved target independently of the owner form. A version 1 frozen plan
is canonical JSON. It binds the case ID, SHA-256 of the configuration key,
exact HTTPS URL, device, GPC setting, consent choice and timing. Old text
notes remain readable and cannot launch an attempt. A frozen plan stays in
the case, even if the runner refuses it. Keep credentials and private links
out of plan text, including URL paths.

The supervisor reopens the case, verifies the stored bytes and checks the
current head before and after projecting the active attempt. The test passes
the file through the runner's reader and compares the result with the
supervisor's independently held digest. A valid read-only file with the
same IDs and a changed GPC setting fails this comparison. File permissions
and the build checks alone cannot authenticate the scenario. The production
container has no trusted delivery or digest channel today.

The control test verifies a pinned REA 6.8.0 recording, its inline script,
the observation window, cleanup and evidence of a call to `branchy`. Only
the synthetic case's control writer records this result. It says nothing
about a fresh control or a different build. The two-arm replay uses
explicit exploratory exceptions.

The [deletion rehearsal](../investigation/test/purge.test.ts) loses each
of eight delete responses in turn, covering seven named objects and one
upload whose row never arrived. A fresh process verifies a new fixture
owner token, the copied log and objects, and a receipt whose digest was
saved separately before deletion. It retries only outstanding deletes and
must reach the same log head as the original writer. Another test loses a
status acknowledgement after the log head has advanced.

[Recovery](../investigation/core/purge-recovery.ts) stops if a retained
object is missing, a confirmed deletion reappears, or the history and
inventory disagree. Ordinary case opening still rejects missing historical
bytes.

The [local workerd rehearsal](../investigation/test/case-log-workerd.test.ts)
persists a SQLite journal head and simulated R2 bucket across three runtimes.
The first stops after deleting an orphan upload and the first named object,
before confirming the latter in the log. The second verifies the receipt,
resumes deletion and records both outcomes. The third checks the unchanged
head and lists and reads the bucket again. Each runtime rejects invalid
owner assertions and preserves another case's copy of the orphan.

Both rehearsals assume one writer, a complete listing, a trusted receipt
digest and a durable record of each intended upload. They cannot demonstrate
those properties on the hosted store or recover an interruption before the
receipt was saved. The deletion routine exists only in the test harness.

### Before a private visit

The [offline recorder audit](supply-chain-assurance.md#offline-investigation-fixtures)
found advisories in the historical S4 inputs. Keep that image confined to
its recorded fixture use. Before collecting new private evidence, qualify
a patched recorder and runtime with their own pinned image and controls.

1. Run `node investigation/runner/s5/preflight.mjs` on Docker Desktop to
   check the local Linux ARM64 images and locked npm bytes. Use `--help`
   to check supplied build directories. It never pulls, installs or
   starts a container. Complete inputs still require a digest check on the
   resulting image. [Reproduce the full sealed fixture run](../investigation/runner/s5/COMMANDS.md) with the S4 digest
   from the [S5 Dockerfile](../investigation/runner/s5/Dockerfile). The
   scanner stage alone cannot show recorder isolation, process cleanup or
   fresh-container behavior. A diagnostic subset has no pass verdict.
2. Provide a trusted, attempt-specific read-only mount for
   `/run/sbl/plan.json` and verify its exact bytes independently throughout
   delivery. Test a fresh control on the same build against its frozen
   criterion. Keep private starts closed until both checks pass.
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
phase. The [December 12 candidate run](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48970281290/attempts/1)
timed out waiting for corpus statistics headers after 10,004 ms. The
[rerun](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48970281290/attempts/2)
passed. These observations identify the slow request, but they do not
isolate its cause. Historical errors without the timing fields cannot
establish which read failed.

During the v1.0.0 rollout a separate observer timed out waiting for the
same headers at 12:28 UTC after 10,003 ms. The next read took 1,617 ms.
The [local comparison](corpus-startup.md) checks the cost of rebuilding a
fresh SQLite index. Confirm first-request timing again after deployment.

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
[independent monitor](production-health-monitor.md) that also detects
missed checks. The existing
`production-health` repository dispatch event can request a fresh check.
Keep its evidence distinct from scheduled observations.

Run `node scripts/check-production-health.mjs` from an independent observer.
It uses nine unauthenticated GET requests, never submits a scan and writes
one JSON snapshot to standard output. Exit 0 means every sampled check
passed, 1 means at least one failure was observed, and 2 means verification
is incomplete or pending. Inspect the individual checks even on failure.

- Compare the Pages and scanner revisions with the production ref. During
  rollout recheck a mismatch before treating it as persistent.
- Check scanner freshness, public-ingress readiness and corpus statistics
  separately. A request that times out leaves that observation unknown.
- Check the status snapshot against the Pages revision. Verify the v3
  manifest digest and the newest scan date for each distinct site. A new
  build cannot renew an old measurement. Track the Brave list fetch date
  separately. Preserve dates and stale counts for the retired v1/v2
  benchmark as historical context.
- Track the latest scheduled delivery and the latest hourly run by creation
  time, ignoring retries as new deliveries. The alert thresholds are 45 and
  90 minutes respectively. A short, truncated page of shallow runs cannot
  establish that an hourly check was missed. A green workflow can defer
  work, so it cannot prove that an individual probe executed.

A local observer stops sampling when its device sleeps. Leave gaps visible.
Neither this snapshot nor a manual dispatch fills a missed interval or
replaces the deployment-linked release checks.

The formal report and lane totals now read the same raw test stream.
Separate checks still reject missing summaries, skipped tests, unexpected
outcomes and missing counterexamples. Matching bounded model results say
nothing about unmodeled browser or hosting behavior.

Qualify the public scanner and site independently of the private workspace.
Keep hosted private capture disabled until its own milestone is demonstrated.
Every public promotion still needs green checks on the exact source, verified
attestations, the promotion App and live verification.

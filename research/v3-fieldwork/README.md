# Repeated visits and coverage in v3

The [December 17 results](#december-17-2026-results) describe repeat visits
to the public examples. The proposed ten-site pilot remains uncollected.
The coverage check reads the local v3 examples. The [runner](run.ts) rehearses three visits
per site on loopback by default. The [pilot proposal](PILOT.md)
describes how to test repeatability and detector validation separately. The earlier
[repeatability design](../repeatability-2/PREREGISTRATION.md) specifies a
different instrument. Its assumptions and thresholds do not transfer to v3.

## Reproduce the coverage counts

From the repository root, with the pinned Node version and dependencies
installed, run the following commands together. The output directory is
temporary. The test also runs in the normal unit suite.

```sh
out=$(mktemp -d) &&
node node_modules/typescript/bin/tsc -p research/v3-fieldwork --outDir "$out" &&
NODE_PATH="$PWD/node_modules" node --test "$out/lib/v3-fieldwork.test.js" &&
NODE_PATH="$PWD/node_modules" node "$out/research/v3-fieldwork/coverage.js"
```

The [reader](../../lib/v3/measurement-coverage.ts) checks file bytes, stored report digests, unique
IDs, metadata and baseline summaries. It rejects mixed producer identities
or visit conditions. The output binds the exact manifest and the canonical
JSON pair of producer provenance and baseline conditions. These hashes help
compare runs. They cannot authenticate how a visit was made.

The reader keeps raw probe counts for every visit. If the scanner reports
`document-changed` or `document-unverified`, it could not tie all observations
to one document. The reader excludes that visit from all seven coverage
counts and records the reason in the pilot ledger audit, even with GPC off.

### December 12, 2026 example

The [v1.0.0 manifest](https://github.com/iAnonymous3000/site-behavior-lab/blob/v1.0.0/public/v3/manifest.json)
has SHA-256 `5824312476f4b4d0d3a83d48bfa5408df847ba3ba183b799364fcbc07f8f321b`.
It contains 27 sites with one baseline each, produced by `sbl-v3.5.0` at
`280c2305`. The [acquisition log](../../docs/post-rc1-checks.md#public-examples)
records a 28th target that returned HTTP 403. That attempt is absent from
the published data. Later rotations can change every count below.

| Baseline probe | Complete | Partial | Unavailable | Skipped | Also meets prerequisites |
| --- | ---: | ---: | ---: | ---: | ---: |
| Network | 20 | 7 | 0 | 0 | 20 |
| Typing | 4 | 4 | 0 | 19 | 4 |
| Events | 20 | 7 | 0 | 0 | 20 |
| Consent | 27 | 0 | 0 | 0 | 27 |
| Fingerprinting | 22 | 5 | 0 | 0 | 22 |
| CNAME | 20 | 7 | 0 | 0 | 20 |
| Policy | 17 | 0 | 10 | 0 | 14 |

The last column uses the original reader at `231c1b69`. On the same
v1.0.0 files the reader at `2a9aecf5` gives **19, 4, 19, 26, 21, 19, 9**
in table order. It excludes unverified documents and policy reads.
The reader at `7b6d567a` gives **19, 4, 16, 0, 21, 19, 9**. It also
qualifies incomplete event evidence and cannot confirm the full consent
search on these older recordings. Zero eligible consent baselines says
nothing about how many pages displayed controls. The recorded probe
statuses are identical under all three readers.

Probe completion alone can overstate coverage. Three visits with complete
policy probes lacked the network and CNAME coverage needed to compare the
policy with observed contacts. The JSON lists each excluded report ID and
every missing prerequisite. A skipped typing test supplies no evidence of
what would happen if someone typed.

The 54 additional visits changed Shields or GPC. They contribute **zero**
A/A repetitions. The check looks for exactly three distinct, single-visit
reports per site with the same recorded target and destination, then asks
the [production comparison reader](../../lib/v3/runtime/watch-diff.ts)
about all three pairs. Even three comparable pairs share visits. They
cannot establish independent observations or a repeatability rate.

## December 21 publication review

The [scheduled acquisition](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/50793152557)
used [fb8164fa](https://github.com/iAnonymous3000/site-behavior-lab/tree/fb8164fade7375722615aab55b410220032347b6)
and scanner `sbl-v3.28.0`. Both jobs completed. GitHub's artifact
`17433584189` had ZIP SHA-256
`2eb10f7321cb4c5b66884505854a8fb6bb3917d956d9e540731f57af68ecdb6d`.
All 25 files matched the proposed reports. Of 28 attempted homepages,
the archive contained no report for The New York Times, USA Today or CNN.
The absence of a file cannot establish the reason.

On December 26, the current public projection changed nested redirect
addresses in the NPR, WebMD and Healthline files. We withheld those three
reports. We did not modify their IDs, reuse the older redaction exception
or substitute new scans. All 22 included files matched their original SHA-256,
byte count, canonical digest, site, visit time and source revision. The
reader verified the schema, derived evidence, page outcomes, observation
settings, public projection and child row counts. The rebuilt snapshot
retains the acquisition timestamp. The manifest SHA-256 is
`3c61be0c607ce62363d76324d9a4c9e80c32c6b3839fbdfe1310e24a895cf751`.
The prior [26-report edition](https://github.com/iAnonymous3000/site-behavior-lab/tree/04d075d234bad63edd2bece705d873b06003cc34/public/v3)
stays in Git. Full-history verification replays its original files.

These 66 visits observed consent without interacting and did not type.
The reader supported 31 of 44 condition comparisons, including 24 with
a same-site analytics answer. In the remaining 13 pairs, the reader withheld
six for locally answered permission checks, four for incomplete capture,
two for incomplete scrolling, and one for both incomplete scrolling and
uncertain document identity. Seven more supported a general comparison
without a usable analytics answer. Five of seven baselines with at least
five recorded third-party domains had a visit or network gap. Only two
of the 14 comparisons in that group qualified. Among the 15 baselines
with fewer domains, 29 of 30 qualified. Missing observations can change
the group assignment. Site selection, the six omissions and the older
instrument preclude extrapolation to the current scanner or to other sites.

## Reproduce four local GPC pairs

Run `npm run --silent test:v3:fieldwork -- --controlled-pairs` from
the repository root with the pinned runtime, dependencies and Chromium.
The command takes no URLs. It requests the Chromium sandbox, uses a
local HTTP receiver and supplies DNS answers for the alias controls.
It never asks an outside site to participate. The
[recorded December 25 run](controlled-pairs-2026-12-25.json) includes
fixture hashes, scanner version, engine inputs, all trial outcomes and
elapsed times. Launch order and timings can differ on replay.

The [page](controlled-pairs.ts) varies by design. A marker is present on
both visits, only with GPC off, only with GPC on and finally on neither.
The [receiver](loopback.ts) assigns a fresh path to each navigation
independently of order, then matches URL, method, status and GPC header
against the report. Each context checks for missing prior state. We disable
the disconnect retry and check that each returned visit is attempt one.
A mismatch fails the run. An ineligible check has an unknown prediction.

| Check | Positive reference | Negative reference |
| --- | --- | --- |
| Network | Receiver saw the optional request | No optional request |
| Typing | Synthetic value reached the receiver | Last character changed |
| Analytics | Receiver saw a GA4-shaped page view | Ordinary path |
| Consent | Page contains a visible first-layer rejection | No banner |
| Fingerprinting | Page recorded a read of the drawn canvas | Read of another canvas |
| Alias | Injected answer points at a cataloged analytics service | Same-site answer |
| Notice | Explicit GPC statement | Definition question only |

The local server counted 52 main-page requests across eight contexts.
The scanner matched all 52. Four policy reads were separate. With GPC on
minus off, counts changed by 0, −1, +1 and 0. All eight visits had a
counted request in their final two seconds. Multiple checks shared each
visit. Expected results were known to the authors. This cannot measure
real-site accuracy, whether a user understood the output or whether
another investigator can reproduce it independently. See the
[separate study procedure](../investigation-evaluation.md).

### Does the wait after scrolling matter?

On [December 26](controlled-pairs-2026-12-26.json), the same command ran
the 46 controls on v3.37. The labels and outcomes were unchanged and all
52 requests agreed with the receiver. A second panel on the same build
compared a two-second wait with the new three-second default. For both
GPC settings the page scheduled five requests after reaching the bottom.
Both waits captured the first three at 300, 1,000 and 1,800 ms on every visit.

| Wait | Visits | Median time from first scroll to capture | 2,700 ms request | 4,500 ms request |
| --- | ---: | ---: | ---: | ---: |
| 2,000 ms | 8 | 2,627 ms | 0 of 8 | 0 of 8 |
| 3,000 ms | 8 | 3,630 ms | 8 of 8 | 0 of 8 |

The extra second applies equally to both sides. It costs time on every
visit with scrolling. No new visits were added. The last half second was
quiet in all eight longer windows, even with a pending timer. A quiet end
cannot establish that a page has finished sending requests.

#### December 25 comparison

In the [earlier experiment](controlled-pairs-2026-12-25.json), a long page
sets timers at 300, 1,000, 1,800 and 2,700 ms once it reaches the bottom.
With GPC off and on we compared the previous 1,200 ms wait to the new
2,000 ms default. Four pairs per wait ran in an ABBA then BAAB sequence.
We checked each request against the receiver. The clock from the first
scroll command to capture also includes three pauses and final checks.

| Wait | Visits | Median time from first scroll to capture | 1,800 ms request | 2,700 ms request |
| --- | ---: | ---: | ---: | ---: |
| 1,200 ms | 8 | 1,834.5 ms | 0 of 8 | 0 of 8 |
| 2,000 ms | 8 | 2,632.5 ms | 8 of 8 | 0 of 8 |

Every visit captured the first two requests and recorded one counted
request in its final half second. The extra wait adds no browser visits.
Timers name scheduled delays. They cannot show the exact firing time or
what fraction of traffic a longer observation would capture on real sites.

## Run a controlled rehearsal

Install the pinned toolchain, dependencies and Playwright Chromium. From
the repository root, use a new private output directory outside the checkout.

```sh
work=$(mktemp -d)
npm run --silent test:v3:fieldwork -- --rehearse "$work/run"
npm run --silent test:v3:fieldwork -- --audit "$work/run"
```

With no arguments, the command creates its own temporary output directory.
The first command runs a separate local preflight, then six planned visits
on two loopback hosts. One page contacts a local vendor and one stays
first-party. A page marker checks that cookies, local storage and session
storage start empty. The rehearsal shortens the three dwell settings to
350 ms and the minimum gap between visits to 100 ms. It bypasses public DNS
and the public scan proxy. The audit command reads the saved files offline.

To test the actual scheduling delay and CLI dwell settings from a clean
commit, use the full local rehearsal. Allow about 2½ to 3 hours. As above,
the preflight is separate. All thirty slots use HTTP on a single random
loopback port. This exercises neither public DNS nor the public proxy.
The command accepts only a new output directory, never a list of sites.

```sh
work=$(mktemp -d)
npm run --silent test:v3:fieldwork -- --rehearse-pilot "$work/full"
npm run --silent test:v3:fieldwork -- --audit "$work/full"
```

The `controlled` plan fixes ten hosts and enforces at least five minutes
between one CLI exit and the next launch. The first eight pages load
zero, one, two or three local vendor scripts on each visit. One page adds
a vendor each round. The last switches between three different vendors,
one per visit. The reader checks each report against both the planned
pattern and the HTTP server's counters in `receiver-N.json`. The counters
cover the page, its fresh-storage check and each vendor. Each file includes
the slot and the exact report digest. Missing, extra or wrongly attributed
responses cannot pass as agreement. These are operator-controlled checks.
They cannot supply the independent observations or permitted sites for the
[proposed field pilot](PILOT.md).

The runner records the exact plan, a ledger and each usable CLI report.
Each slot gets one CLI process. Its receipt records the start and finish
in Unix milliseconds, the CLI and Chromium PIDs, a SHA-256 hash of the
temporary profile path, whether that directory was empty before launch
and whether the browser exited. If CLI cleanup returns first, the runner
waits up to five additional seconds for the browser process to exit. A
missing exit event still excludes the triplet. These local observations
cannot independently authenticate the operator or prove the process started fresh.
Only the two local rehearsals have the page storage signal.

For runs with receipts, the baseline must fit between CLI launch and the
report timestamp. The audit marks a longer visit `visit-duration-inconsistent`.
It marks phases that run backwards, overlap, occur out of order or exceed
the visit duration `phase-timing-inconsistent`. Either finding keeps the
slot and report but excludes the triplet. Gaps between phases, zero-length
skips and overlapping network requests are allowed.

The runner disables automatic browser retry for these visits. It saves
each slot before advancing. A failed scan keeps its slot, an interrupted
run leaves the remaining slots missing and an existing directory cannot
be overwritten. The audit binds report bytes and receipts to the ordered
plan, checks timing and isolation, and reports exclusions per site and
probe. A run exits unsuccessfully if any site's network triplet is
ineligible. A successful run makes no claim about accuracy or stability.

## December 17, 2026 results

The [site results](examples-2026-12-17.json) cover the same 27 homepages as
the published examples. Their earlier comparison visits changed Shields
or GPC. We collected a separate set of visits to see how much could vary
with both settings held constant.

**All 81 visits returned reports.** From 22:24 to 22:38 UTC, the runner
recorded 81 distinct browser profiles and a minimum return gap of 300.002
seconds. We could compare all three visits on **19 of 27 sites**.

| Measure across three visits | Sites |
| --- | ---: |
| Same number of requests | 14 |
| Different request totals | 5 |
| Same nonempty set of third-party domains | 7 |
| No third-party domains recorded on any visit | 9 |
| Different sets of third-party domains | 3 |

The first two rows divide the 19 sites by request count. The last three
divide the same sites by domain set. The domain set changed on NPR, USA
Today and WebMD. Cleveland Clinic and CDC varied by one and two requests
respectively while their domain sets stayed the same.

**Eight sites were excluded on all three visits.** The browser may have
missed worker requests on five sites. NASA reached the proxy capture limit. The scanner
could not confirm the scroll on BBC or Khan Academy. The document also
changed during the Khan Academy visits. The command returned exit code 1
for these exclusions. No attempts were missing, retried or replaced.

On NPR the scanner recorded 321, 341 and 391 requests with GPC off.
On WebMD it recorded 465, 352 and 467. Differences between two scans alone cannot show
that changing a privacy setting caused the difference. The request log
includes attempts without confirmed delivery.

We fixed the [plan](#december-17-2026-development-sample) locally before
collection and pushed the protocol and results together. There was no
independent registration. The CLI ran on one Mac with Node 26.15.0,
Playwright 1.65.1, Chromium 159.0.8154.6 and scanner `sbl-v3.15.0`.
These observations describe one sample at one time. They cannot isolate
scanner error from changes in the sites, browser timing or the network.
They provide no estimate of detector accuracy.

## December 17, 2026 development sample

This is a separate, descriptive network check on previously published
sites. The full [ten-site protocol](PILOT.md) still requires a separate
permitted sample. The older A/A release study uses another instrument.

**Plan fixed before collection.** Use every homepage in the December 17
manifest (SHA-256 `941317ca8f00f3b7e59e81ce13a278e52dfcf441619a9c487c44e55f412df810`).
The 27 sites already passed the publication selection process. Keep them
as development cases, excluded from independent evaluation. Plan three
rounds in manifest order, one browser at a time. Site 1 has slots 1, 28
and 55. Wait at least five minutes after a visit finishes before that
site's next visit. Stop at 81 slots. Keep failed or missing attempts. After
an HTTP 401, 403, 429 or 451, a bot wall or a consent wall, leave later
slots for that site missing. Never substitute another site or retry.

Use a clean source commit, the pinned Node and npm versions and Playwright
Chromium from the lockfile, on one local Mac with unchanged network settings.
Each visit has a fresh process and profile. Keep the scanner's default
limits, desktop profile, en-US locale, America/New_York browser time zone,
passive and scroll waits (2,200 and 1,200 ms), public proxy, Shields and GPC
off, observe-only consent, no synthetic inputs and no policy retrieval.
A loopback preflight binds the producer and settings. It never counts as a
field visit. Store the plan digest before any public visit.

```sh
work=$(mktemp -d)
npm run --silent test:v3:fieldwork -- --prepare-examples "$work/plan.json" > "$work/identity.json"
digest=$(node -p 'require(process.argv[1]).planSha256' "$work/identity.json")
npm run --silent test:v3:fieldwork -- --repeat-examples "$work/plan.json" "$digest" "$work/run"
npm run --silent test:v3:fieldwork -- --audit "$work/run"
```

Use one site as the unit. Require all three visits to pass the receipt,
identity, destination and network checks, and all three network pairs
to qualify. Retain the denominator of 27 even if the command exits 1 for
excluded sites. Report exact agreement separately for request counts
(range zero) and recorded third-party domain sets (minimum Jaccard 1).
Show sites with three empty sets separately. Do not treat a recorded request
as confirmation of delivery. Variation can arise from the site, browser,
network or scanner. There is no pass threshold or general accuracy claim.

Keep individual reports and process receipts private. Publish only the
planned domains, slot outcomes, network counts, pair statistics and hashes.
Keep the frozen plan and private run outside the checkout for the audit.

## Check the published measurements

With the pinned toolchain, compile the reader and check the public arithmetic
without running the scanner or contacting any site.

```sh
out=$(mktemp -d)
node node_modules/typescript/bin/tsc -p research/v3-fieldwork --outDir "$out"
node -e 'const {summarizeRepeatabilitySnapshot} = require(process.argv[1]);
  console.log(summarizeRepeatabilitySnapshot(require("./research/v3-fieldwork/examples-2026-12-17.json")))' \
  "$out/lib/v3-repeatability-snapshot.js"
```

The [reader](../../lib/v3-repeatability-snapshot.ts) checks the slot order,
site denominator, exclusion flags, three pairs and range calculations. It
cannot authenticate the private measurements. Each site's `attempts` lists
its three assigned slots. A network gap, changed destination or missing
visit excludes the site. Excluded sites have no metrics. A zero in a
measured row means the scanner actually recorded a zero.

The operator can reproduce the [published JSON](examples-2026-12-17.json)
from the retained run with the matching example manifest and the reader
from this results commit. The run itself used the
[frozen acquisition code](https://github.com/iAnonymous3000/site-behavior-lab/tree/10dc5829f0a5110ace4fd813f575cd38a3375bcc/research/v3-fieldwork).
The private reports can contain page paths and request metadata. The
public projection excludes these, the report IDs, browser process IDs and
profile hashes.

```sh
npm run --silent test:v3:fieldwork -- --summarize-examples "$work/run" > "$work/summary.json"
cmp "$work/summary.json" research/v3-fieldwork/examples-2026-12-17.json
```

## Run a permitted pilot

Only use this mode for the [proposed pilot](PILOT.md) after the operator
has obtained permission for the full baseline including typing and policy
retrieval. After HTTP 401, 403, 429 or 451, a bot wall or a consent wall,
leave later slots for that site missing. Keep the refusal and do not retry.
Fix the study conditions, target permissions, stop rules and
analysis before collection. Use a clean Git checkout. Keep an ordered JSON
array of ten distinct, permitted public HTTPS homepage URLs on the standard
port in `$work/targets.json`. Exclude development cases. Before starting a
browser, both pilot commands reject current examples, the December 17
repeat visit sites even after the examples rotate, and addresses
that fail the scanner's local URL checks. They also check every target
against the [development inventory](../../scripts/calibration-development-exclusions-lib.mjs),
including earlier reports, screening studies and test panels. A match on
the host or its registrable domain excludes the site. A missing or unreadable
inventory source stops the pilot. DNS checks run during each visit.

```sh
npm run --silent test:v3:fieldwork -- --prepare "$work/targets.json" "$work/plan.json"
```

Preparation makes a local preflight only. It prints the scanner provenance,
visit settings and plan SHA-256. Preserve the plan and its digest separately
before acquisition. Only the next command initiates external visits. Supply
the previously recorded digest as `$PLAN_SHA256`.

```sh
npm run --silent test:v3:fieldwork -- --permitted-pilot "$work/plan.json" "$PLAN_SHA256" "$work/pilot"
npm run --silent test:v3:fieldwork -- --audit "$work/pilot"
```

The runner checks the frozen plan and CLI identity before the first target.
It schedules 30 single-visit slots, each starting at least five minutes
after the previous one finishes. Allow over 145 minutes. Stop the run if
permission is withdrawn. Keep the original output and record any deviations.
Do not fill missing slots or substitute later runs.

For a pilot, the audit checks each final destination against the planned
site using the same registrable-domain rule that distinguishes the ten
targets. A redirect between the homepage and its `www` host can qualify.
If a visit ends on another site, the audit keeps the report and marks its
slot `off-site-destination`. It excludes all three visits for that target
from measurements, even if every visit reached the same page. This check
runs after acquisition and does not restrict browser navigation.

## Rehearse the attempt ledger offline

The [ledger reader](attempt-ledger.ts) accepts local files from a controlled
rehearsal. It never launches a browser. With the build above, run

```sh
NODE_PATH="$PWD/node_modules" node "$out/research/v3-fieldwork/attempt-ledger.js" plan.json ledger.json
```

For a hand-supplied rehearsal, fix the exact bytes of both plan fields in a JSON
object. `targets` lists one canonical HTTPS homepage per site, in order.
`producerAndConditionsSha256` hashes the canonical JSON array
`[provenance, leadArm.conditions]` expected from the CLI. Keep the original
plan independently. Each target owns three consecutive slots starting at 1 in this offline format.

The executable runner adds `mode` and `minimumSpacingMs` to the plan (also
`manifestSha256` for published examples) and a
`receipt` to each attempt. The original offline format remains readable.

The ledger has two fields. `planSha256` hashes the entire original plan
file. `attempts` lists the following records in increasing slot order.

| Outcome | Required fields |
| --- | --- |
| Report | `slot`, `reportId`, `sha256` of the exact bytes in `reports/<reportId>.json` beside the ledger |
| Failure | `slot`, `failure` with one of `refused`, `timeout` or `scan-failed` |

Missing slots remain visible. Extra slots, reused reports, non-increasing
scan times and mismatched hashes invalidate the input. Changed conditions,
changed targets and multiple arms exclude the entire triplet. A probe gap
can exclude one family while leaving the others comparable. Inspect the
returned slots and family lists even when the command exits successfully.
The [fixture tests](../../lib/v3-fieldwork.test.ts) exercise these outcomes.
This format cannot prove when the plan was chosen or whether a browser
started fresh. It produces no acceptance verdict.

### Read the network measurements

`networkEligibleSites` counts sites with three usable visits and three
comparable network pairs. Each site retains its slots and exclusion reasons.
An excluded site has `network.metrics` set to `null`, even if two visits
would have been comparable on their own.

For an eligible site, `visits` gives total requests, third-party requests
and distinct third-party domains by slot. Each `ranges` value is the maximum
minus the minimum. The [scanner's counting rules](../../lib/v3/scanner/summary.ts)
include prior third-party redirect contacts and exclude blocked final hops
and service-worker responses.

In `pairs`, `added` and `removed` count registrable domains that changed
between the earlier and later slots. Jaccard similarity is the size of the
intersection divided by the size of the union. Two complete empty sets
score 1 with `bothEmpty: true`. One empty set against a nonempty set scores
0. A visit with no request records cannot qualify. `minimumJaccard` is the
lowest of the three pair scores. Equal counts can hide complete turnover.
The output omits domain names.

## Decisions before collecting new evidence

1. **Separate development and evaluation.** Reserve these examples and the
   [local detector cases](../../lib/v3-detector-evaluation.ts) for development.
   Freeze an independently selected frame, exclusions, target permissions,
   detector definitions, build, runtime, capture limits, network conditions
   and retention plan before visiting a new target.
2. **Keep a complete attempt ledger.** Preassign every visit. Record refusals,
   failed loads, partial probes, missing reference evidence and deviations.
   Never replace failed cases with successful ones. For A/A, preregister
   repetition count, spacing, fresh browser checks, target-level measures,
   minimum coverage and acceptance thresholds. Measure changes in the
   contacted set as well as the count. Preserve the
   [earlier correction](../repeatability/RESULT.md).
3. **Define each calibration claim separately.** The
   [censoring assignments](../measurement-candidate/calibration-censoring-policy-assignments.json)
   call for at least 100 cases per claimed class for two-class consent
   visibility and CNAME accuracy. Even 27 fully labeled visits could not
   meet that floor. Typing uses a synthetic-positive sensitivity protocol.
   Pixel events test conformance to specific endpoint rules. Fingerprinting
   and policy rates remain on hold. Reconcile each proposition with the v3
   producer and fix sample sizes and uncertainty analysis before labeling.
4. **Preserve an independent reference.** Follow the
   [v4 calibration contract](../../docs/calibration-v4-reference-architecture.md)
   for sealed evidence, independent reviewers and a blind tiebreaker.
   [Issue #229](https://github.com/iAnonymous3000/site-behavior-lab/issues/229)
   tracks the hosted commitment pilot. Neither the report contents nor the
   coverage check supply ground truth.

This check emits no release verdict. The
[research evidence requirements](../../docs/research-evidence-model.md)
and separate [1.1 milestones](../../RELEASE_READINESS.json) still apply.

## Generated receiver comparison

These are instrument checks against one synthetic website. The plan, HTTPS
receiver, browser record and answer are separate. Both browsers use the
same local TLS server, proxy, Chromium build, fresh desktop profiles,
headers, script-visible signals, order, 6,020 ms initial pause, four
scrolls 260 ms apart and 2,200 ms final wait. Each arm has nine visits
and twelve minutes. No real target or paid service is used. The Lab emits
the normal investigation. The comparison uses Playwright response and
failure listeners with prior knowledge of the fixture routes, without the
Lab observers or decision logic. It is a check of browser acquisition,
not an estimate of the performance of any human or model.

Use a clean checkout. Compile once and use a fresh private directory.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json &&
out=$(mktemp -d) &&
node scripts/rehearse-online-investigation.mjs "$out/lab" --generated &&
node scripts/rehearse-online-investigation.mjs "$out/browser" --generated --reference &&
node scripts/rehearse-online-investigation.mjs "$out/paired-browser" --reserved --reference &&
node scripts/rehearse-online-investigation.mjs "$out/paired-lab" --reserved
```

The development seed is `8c28065b`. Reserve the whole simultaneous frame
and service-worker family (`f22bc8f7`) until both adapters and the score
are frozen. Once inspected, those cases become public regressions. Do
not tune and relabel them as a fresh test. The browser binds each slot to
a one-use document ticket independently of where callbacks arrive. The
receiver holds at most 20 events per document. Keep the tickets and
individual raw outputs private.

Each visit must pass 13 checks. Compare both signals, seven route/event
multiplicities, cache receipts, blocked attempts, 503 responses and one
cited positive page view. The cache check covers only the receiver
because a cached body can produce multiple browser responses. A 503 or
blocked attempt must never increment delivery. The reference answer is
a direct event lookup. Count all missing or incomplete slots separately.
A missing receiver, late run or failed control makes the exercise
incomplete. Report every miss. No tolerance for unsupported delivery,
uncited positives, disclosure or unsupported reassurance. Zero misses
on this constructed family cannot estimate field accuracy. The fast
unit suite injects faults into the counters and frozen reader examples
on every change. Rerun the browser exercise before promoting recorder,
evidence or interpretation changes.

### 27 December 2026 UTC

The [frozen counts](browser-comparison-2026-12-27.json) include the build,
Chromium version, generator and scorer hashes, local joins relabeled for
publication, visit-level observations, pointers and elapsed times. The
unit test rebuilds each plan and replays the **scores**. Repeating the
actual acquisition requires the loopback server. The private study files
and original ticket values are excluded. The pointers were checked against
the corresponding files before publication.

| Arm | Family | Positive | Zero | Cache only | Misses | Time |
|---|---|---:|---:|---:|---:|---:|
| Lab | Development | 53 | 55 | 9 | 0 | 85.081 s |
| Playwright | Development | 53 | 55 | 9 | 0 | 84.491 s |
| Playwright | Reserved | 70 | 38 | 9 | 0 | 85.425 s |
| Lab | Reserved | 70 | 38 | 9 | 0 | 85.089 s |

Both arms answered the same 216 scored questions on 18 visits, plus 18
receiver-only checks each. Headers and negative controls count as separate
questions. The two arms each used about 0.79 seconds per supported answer,
with no cloud visits or model calls. No paired gains or losses occurred.
This is a small rehearsal on one controlled site. There is no estimate of
field performance or of the speed difference between the methods.

# Site Behavior Lab

[![CI](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/ci.yml?query=branch%3Amain)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)

**Inspect what a website sends and stores during a visit.**

Site Behavior Lab visits a public page in headless Chromium. You can trace
a finding to the requests, browser activity and conditions that produced it.
Compare visits to see what changed when the browser sent Global Privacy
Control or blocked requests with Brave rules.

Our aim is to make claims about website behavior easy to check and correct.
That includes showing where the evidence ends. A typing test that found no
eligible fields, for example, tells us nothing about whether the site
transmits text before submission.

[**Investigate a website**](https://sitebehavior.org/investigate/) ·
[Plan repeated visits](https://sitebehavior.org/investigate/live/) ·
[Check one page](https://sitebehavior.org/) ·
[Explore v3 reports](https://sitebehavior.org/v3/) ·
[Methodology](https://sitebehavior.org/methodology/) ·
[Documentation](docs/README.md) ·
[Service status](https://sitebehavior.org/status/) ·
[Contribute](CONTRIBUTING.md)

[**Release v1.0.0**](https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v1.0.0)
shipped on December 12, 2026. The [signed receipt](docs/release-receipts/1.0.0/release-receipt.json)
records the tested source and published file hashes. This guide tracks
`main`, which can be ahead of production. See the [changelog](CHANGELOG.md)
and [release policy](RELEASE.md#current-release-state).

## Quick start

**In the browser**, open [sitebehavior.org](https://sitebehavior.org/) and
enter a public URL you have permission to test. You can open an existing
report without a visit. Review the exact page and settings before starting
a new scan. The site receives a real visit. Avoid sensitive URLs. Anyone
with a live report link can read it for seven days. [How scans are handled](https://sitebehavior.org/privacy/)

**To investigate a site**, first [find existing evidence](https://sitebehavior.org/investigate/).
Searching a public domain stays in the tab. Try
[CDC’s separate list of analytics providers](https://sitebehavior.org/investigate/cases/cdc/),
[Medicare’s Do Not Track statement](https://sitebehavior.org/investigate/cases/medicare/)
or [what Mozilla’s receiver could see](https://sitebehavior.org/investigate/cases/mozilla/).
Check the dates, source rows and limits before drawing conclusions.

For a new measurement, enter a public domain in
[Investigate online](https://sitebehavior.org/investigate/live/). Review
the checks and confirm permission. The scanner explores public pages,
tests privacy signals and can save a supported refusal in a disposable
browser profile. Choose repetition to prioritize a second trial of key
choices within the same 52-visit limit. Keep the tab open, then save the
report and evidence. You can [verify the signed receipt](docs/online-investigation.md#verify-the-scanner-receipt)
without sending the report anywhere. No installation is required.
[What the online study measures](docs/online-investigation.md)

**To inspect evidence**, open the [investigation desk](https://sitebehavior.org/investigate/).
Search the published snapshot or open a saved file. You can disconnect
after this page loads. Trace findings back to the
[underlying observations](docs/investigate.md). Save original studies
and notes in a private case. [Practice checking a finding](https://sitebehavior.org/investigate/verify/)
or [connect an assistant](docs/public-evidence.md) to the public evidence only.

**Can you check a policy promise?** Try [two synthetic studies](https://sitebehavior.org/methodology/#policy-examples).
Open each file in Investigate and choose **Site statements**. The same
page-title response calls for a different reading when the notice describes
a fictional service. A matching copy verifies the text. Applicability
stays open until an investigator reviews the scope in a private case.
You can inspect the request, record an objection and
[repeat a check locally](docs/private-evidence.md#check-one-statement)
with `sbl check` or the read-only `check_claim` tool. No model is required.
An assistant can [find a passage by reference](docs/private-evidence.md#ask-an-assistant-to-find-a-passage)
without receiving the site, text or finding from the connector.

**What changed after a visitor declined Analytics?** Explore the
[Mozilla case study](https://sitebehavior.org/investigate/mozilla/) or run
`node scripts/verify-mozilla-study.mjs` from this checkout. The verifier
checks the reduced observations from 90 visits offline with Node alone.
The [replication guide](docs/experiments/README.md) covers testing other
sites and the limits of local multi-page experiments.

**From a clone**, use Node.js 26.15.1 and npm 11.21.3. Start with a published
example. These commands install dependencies, verify a report against the
manifest and print a summary without visiting the target.

```sh
npm ci
report=$(node -p "'public/v3/' + require('./public/v3/manifest.json').reports[0].file")
node bin/sbl.mjs verify "$report" --manifest public/v3/manifest.json
node bin/sbl.mjs summary "$report"
```

To make a new visit, install Chromium and scan from your machine.
The `scan` command tries synthetic typing by default. Use `--no-typing` to turn
it off. Hosted scans require an explicit choice to enable typing.

The CLI requires Chromium's process sandbox and stops if it cannot start.
Use a disposable, isolated environment with sandbox support for untrusted
pages. Offline commands such as `findings` and `verify` need no browser.

```sh
npx playwright install chromium
node bin/sbl.mjs scan https://example.org --compare gpc --save-report sbl-report.v3.json
```

The summary compares a baseline with a separate visit that sends Global
Privacy Control (GPC). Start by checking the outcome and network coverage
of **both** visits. If either is incomplete, a lower count may reflect
missing traffic.

[CLI options](#the-command-line) · [GitHub Action](#use-it-in-ci) ·
[Local web app](#run-it-locally) · [Self-hosting](#self-host) ·
[API](#api) · [Verification](#verify-a-report)

## What it does

A scan starts with one visit. Each comparison adds a fresh browser context.
The homepage offers one comparison at a time. The public API allows two,
for up to three visits per attempt.

| Question | Evidence to inspect | Limit |
|---|---|---|
| Who received traffic? | Request log, domains, CNAME chains and service labels | Catalog matches identify known services. A domain can serve several purposes. |
| What did the page store? | Cookie names and flags, storage keys, IndexedDB and Cache Storage names | Reports omit stored values. A snapshot can miss earlier writes or deletions. |
| Which browser features did it use? | Recorded calls involving canvas, WebGL, audio and client hints | Calling an API alone cannot establish intent. |
| Was text transmitted before submission? | Matches for a synthetic value in observed traffic, including some encodings and hashes | The page can transmit the value in response to typing. The scanner never submits the form. |
| What changed between visits? | Separate GPC or simulated Brave Shields conditions and eligible differences | Content, timing, experiments and bot detection can vary independently. |
| What did the policy say? | Short quotes from one linked policy on the lead visit | A missing or truncated policy cannot establish what the full policy omits. |

**How comparisons work.** The scanner checks the recorded final page,
device and interaction plan. It checks GPC in the navigation request and
the page. Homepage scans observe consent controls without clicking.
In earlier reports or controlled studies, consent comparisons require
matching signals after the click. Totals include activity before the
choice. Shields uses a snapshot of Brave's
rules in Chromium. A rule match, a recorded block and a change in request
count answer different questions. See the
[measurement limits](docs/limitations.md#gaps-in-a-v3-recording).

**Retries.** If shared Chromium disconnects and time remains, the scanner may
retry all visits once. The site can see both attempts. Only the final attempt
supplies the report's visit records. The deadline and proxy budgets span both
attempts. A lost response can follow a completed visit. Resubmitting starts
a new scan.

## What a report shows, and what it does not

1. **Check what loaded.** A challenge, refusal or alternate page can produce
   a different result from an ordinary visit. Even HTTP 200 can be a bot
   challenge. The scanner does not try to evade refusals.
2. **Check each measurement separately.** Incomplete network counts can be
   lower bounds. A missing cookie snapshot leaves the count unknown. A
   complete network capture says nothing about whether the typing test ran.
3. **Check the conditions.** Compare dates, browser and scanner versions,
   region, device, GPC, blocking lists and consent state before interpreting
   a difference. A script initiator identifies what Chromium reported and
   can be a wrapper acting on behalf of other code.
4. **Corroborate findings.** Reports support investigation. They provide no
   privacy score, legal determination or standalone court exhibit. Detector
   error rates remain unmeasured. Our [December 17 repeat visits](research/v3-fieldwork/README.md#december-17-2026-results)
   show how request counts and third-party domains varied on a fixed
   sample. The [local controls](docs/post-rc1-checks.md) test the scanner
   against known page behavior. You can also [replay browser visits
   against the server counts in six archives](research/investigation-evaluation.md#replay-the-saved-receiver-observations-offline)
   offline to see which requests the scanner missed.

For each limit, the [catalog page](https://sitebehavior.org/catalog/) says
whether a test enforces it against the scanner source or it rests on review.

<details>
<summary>What the scanner can do during a visit</summary>

- After loading the page and checking the banner, the scanner
  normally requests scrolls to 35, 70 and 100 percent of the initial page
  height. The `scroll-interaction` phase groups traffic by when it began.
  From `sbl-v3.37.0`, the scanner waits 3 seconds after the final scroll step
  on both sides of a comparison. Versions 3.34 through 3.36 waited 2 seconds.
  Earlier versions waited 1.2 seconds. Compare matching versions and check
  for requests near the [recorded cutoff](docs/limitations.md#reading-a-v334-visit).
  From `sbl-v3.6.0`, the scanner checks the page position with Chromium
  before and after scrolling. A long page must move down to at least its
  original bottom. A page that fit at the start must still fit. An
  incomplete scroll rules out a comparison. Earlier versions could mark
  a timed-out scroll complete.
- When enabled, the typing test can trigger page actions. From
  `sbl-v3.22.0`, it attempts up to six eligible fields per visit across the
  page, frames and open shadow roots. Discovery checks up to 1,500 field
  candidates and searches up to 1,500 elements for open shadow roots per
  document. A larger document cannot yield a complete typing result. It can mistake a
  search or suggestion control for another field. A limit that prevents
  further checks makes the test partial. Earlier reports may lack discovery
  information. A zero covers only qualifying third-party or aliased sends
  in the tested fields and channels. A send can occur after capture ends.
  From `sbl-v3.38.0`, a [limited second check](docs/limitations.md#reading-a-v3-visit)
  can find literal test values in omitted plain text uploads up to 512 KiB
  (256 KiB in v3.37). These uploads still count as partial coverage.
  The 12 MiB inspection budget per visit includes unsuccessful reads.
  Historical v1/v2 reports give a typed-field count only if at least one field accepted the value. If no field accepted it, those reports carry
  no typed-field count.
- Live v3 marks network capture partial for shared workers and for service
  workers whose traffic it cannot verify. A service worker can pass the
  [coverage checks](docs/limitations.md) even when it runs. The scanner records
  WebSocket connections, frame counts and bytes in each direction without
  retaining frame contents.
- Policy checks use a separate tab under the same network guard. Those
  requests are excluded from the main counts.

</details>

<details>
<summary>Reading the historical v1/v2 directory</summary>

[![Historical Wikipedia report with a reviewed clarification and the visit that ran first](docs/images/report-overview.jpg)](https://sitebehavior.org/reports/20260814-31e105d7971825fbd0f3fffa099188fe/)

This GPC comparison records visits on August 14, 2026. The screenshot shows
the report as built from `73c71cc6` on November 16. The clarification stays
with the evidence. The report cannot describe Wikipedia's current behavior.

The [historical directory](https://sitebehavior.org/directory/) reads
`public/reports/`. Those visits blocked Service Workers, omitted WebSocket
traffic, read storage keys in the top frame only and did not scroll.
The historical typing test missed offscreen fields. A dedicated worker's
requests could be recorded without observing the initiator. The service
catalog is curated and US-biased.

Percentiles require at least 50 sites in both the exact measurement cohort
and the metric distribution. Otherwise the report uses fixed thresholds.
The [operations guide](docs/operations.md#corpus-percentiles-and-directory)
explains inclusion rules.

</details>

## Limits you should know before depending on it

The [v3 scanner](lib/v3/scanner/index.ts), [network proxy](lib/public-scan-proxy.ts)
and [admission controls](lib/scan-limits.ts) enforce separate budgets.

| Bound | Value |
|---|---|
| Scan duration, per visit | 45 s (navigation 20 s in a v3 visit, 30 s in the historical v1/v2 scanner) |
| Whole v3 scan, including any browser retry | 170 s without comparisons, 290 s with comparisons |
| Recorded requests, per visit | 1,000 in the historical v1/v2 scanner; 1,500 in a v3 visit |
| Proxy transactions / unique targets, per v3 scan (per visit in the historical v1/v2 scanner) | 2,000 / 256 |
| Response bytes / upload bytes through the proxy, per v3 scan (per visit in the historical v1/v2 scanner) | 64 MiB / 16 MiB |
| Concurrent scans per Node process, queued waiters, queue wait | 2, 8, 15 s |
| Scan request body | 4 KiB |
| Scan tokens, per client per minute | 20; one token for the lead visit plus one per distinct comparison, capped at three tokens per scan |
| Report JSON reads, PDF renders, per client per minute | 120, 10 (one render slot) |
| Privacy-policy PDF, historical v1/v2 scanner only (a v3 visit reads the policy page's text) | 8 MiB, 64 pages |
| Public instance, per client (edge quota) | 6 scan tokens per minute, 120 per day; a public scan costs one token per requested visit, up to three |
| Public online investigation ([limits](docs/online-investigation.md)) | 3 shared tokens per start, 4 starts per client per rolling day at least 10 minutes apart, 32 starts per rolling day overall |

"Per client" in the Node scanner means one bucket shared by every caller
unless `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS=1`. Without that setting, the
20 scan tokens, 120 reads, and 10 renders a minute are totals for all callers
together.

The public quota counts admitted visits. The edge checks remaining
capacity before redeeming a challenge, then charges atomically after
verification. Simultaneous submissions can still compete for the last
token. Admission pays for target validation and queueing as well as the
visit, so DNS failures and a busy scanner can consume quota. The
separate attempt limit also applies to rejected submissions.

**No longer run.** Durable (restart-safe) scan jobs were admitted through
the retired `POST /api/scan` route, and encrypted scheduled rescans were
created at `/api/watches`. Both ran through private Node routes removed with
that route, so neither runs. Container sharding routed only those jobs, so it
has nothing to route. The reference deployment keeps their flags committed at
`0`. A scan interrupted by a container restart is lost and must be re-run.

**Release evidence.** The [qualification contract](docs/v1-release-qualification.md)
binds the source, signed builds, formal verification and release authority to
a specific revision. A later checkout of `main` can report
[`NOT READY` by design](RELEASE.md#after-a-successful-tag). The release
does not promise a stable public API. No npm package is published.

**Retention and corrections.** The [corrections page](https://sitebehavior.org/corrections/)
explains how to raise an issue for each collection.

- Live v3 shares are unlisted. On the public scanner, anyone with the link
  can read one for seven days, with no share-count cap. [Self-hosted
  scanners](docs/v3-share-retention.md) can set a shorter lifetime or a
  limit on saved shares. Stored copies and cached PDFs can be cleaned up
  later. Keep unlisted links and IDs out of public issues.
- The v3 corpus job observes consent controls and disables synthetic typing
  on every visit. Older reports may include typing. Check the visit settings
  before comparing them.
- Published v3 seed reports under `public/v3/` have their own manifest.
  They are public and do not use the live-share expiry period. Replacing a
  snapshot requires a new report ID, even after removal. Neither live
  shares nor v3 seeds belong to the historical corrections ledger.
- The historical directory under `public/reports/` has its own retention
  rules. Historical reports cited by the corrections ledger are retention-pinned.
  The [append-only ledger](docs/corrections-ledger.md) records a new ID when
  a redacted replacement takes the place of a privacy-sensitive original.
- The reference deployment keeps the newest 500 legacy v1/v2 shares. It
  protects shares less than 75 minutes old from count pruning. Operators
  may set a limit up to 936 reports and an age
  up to seven days.

**Network boundary.** The public scanner refuses loopback, private, link-local,
carrier-grade NAT, multicast, and reserved addresses in both IP families. It
allows standard ports only and re-checks every address at connect time. On
the reference deployment that proxy is the only egress control. No
platform-level backstop exists and no release gate asks for one (see
`SECURITY.md`).

**Live v3 data.** Website scan forms remove URL queries and fragments before
submission. Avoid sensitive addresses in all clients. Saved v3 reports drop
URL credentials, queries and fragments and mask recognized sensitive strings.
Host names, ordinary paths, cookie and storage names and short policy quotes
may remain visible. The reports omit cookie and storage values. Review a
report before sharing it.

<details>
<summary>Historical v2/r2 redaction rules</summary>

Cookie and storage values, credentials, URL fragments,
query values, and screenshots never enter a saved report. Query keys outside a
reviewed allow-list, path segments, subdomain labels, cookie names, storage
keys, and a hosting tenant name under a shared provider suffix (such as
`akamaihd.net`) shaped like an address, timestamp, or token are generalized.
Policy quotes have a length cap. In a quote, emails, handles, URLs, `www.`
hosts, hosts with a path and phone-shaped numbers are replaced by
`[redacted]`. Such a quote is marked incomplete and never checked. The public-string policy in each r2 report's
normalization identity names these rules (currently
`public-string-policy-v4`). A saved r2 report holding a string a later rule
removes is no longer served, and a committed report is replaced for privacy.
Git history and earlier release archives keep the original bytes.

</details>

## Run it locally

Use Node.js 26.15.1 and npm 11.21.3. After the [quick start](#quick-start),
set `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` in your environment to a private
access key and run `npm run dev`. Open <http://127.0.0.1:3000> and enter the
key when prompted. With no key and the default cross-origin settings, other
pages open in your browser can use the local scanner. See [Security](SECURITY.md).

Local scans use the same v3 scanner and network proxy. By default the app
stores reports and the index in `.sbl-v3-data/` and serves reports at
`/v3/reports/:id`. Local app shares expire within seven days of the scan.
Cleanup deletes expired files and retries failed deletions. Download the
JSON to keep a copy. [Saved report retention](docs/v3-share-retention.md)
explains the timing and the separate treatment of CLI archives.

Run the type checks, unit tests and production build with a public origin
set for the build.

```sh
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org npm run check
```

See [Contributing](CONTRIBUTING.md) for the static export and smoke tests.

## Self-host

The supported scanner is the Node/Playwright container. Choose a
[single node](docs/deploy-node-container.md) or
[Cloudflare Containers](docs/deploy-cloudflare-containers.md).
Set your own origins and public Turnstile site key at build time.
The defaults in the [Dockerfile](Dockerfile) belong to this project.
See the [build and storage instructions](docs/operations.md#single-node-deployment).

For a private scanner set `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` at runtime.
The scan endpoint accepts `Authorization: Bearer <token>`,
`x-site-behavior-lab-access-token` or the legacy `x-sbl-scan-token`.
Restrict the allowed origin, protect the report store and configure
independent network controls. See [configuration](docs/configuration.md)
and the [example environment](.env.example).

<details>
<summary>Browser lifetime and release builds</summary>

Build a tagged release from source only during the life of its browser. A
plain image build runs the unit suite, and one test in it
(`lib/scan-browser-hsts-preload.test.ts`) fails once the pinned Chromium stops
applying its HSTS preload list, 70 days after that Chromium was built. After
that, build the current release; the `Dockerfile` has no override: no build
argument or setting skips the check. Any Docker build can replace a stage from
outside the `Dockerfile`; hosted CI does so in one way only. It runs the same
suite in separate jobs on the image's Node, from the exact source image, and
builds the release image from that source image without running the suite a
second time; that build still runs the HSTS test, and the image is attested
only if every one of those jobs passed. To see the estimated date for your
checkout, run `npm ci` and then `node scripts/chromium-hsts-preload-cutoff.mjs`.
`RELEASE.md` ("What a release tag claims") states the rule.

</details>

## The public deployment

[sitebehavior.org](https://sitebehavior.org/) serves the static Cloudflare
Pages export. [scan.sitebehavior.org](https://scan.sitebehavior.org/) runs
the container scanner behind a Worker that enforces Turnstile and per-client
quotas. R2 stores live reports.

Both track `production`. CI tests the exact revision, signs its artifact
manifests and gates promotion. The deployment workflows verify those
attestations before publishing the tested artifacts. Compare the
[Pages revision](https://sitebehavior.org/deployment.json) and
[scanner health](https://scan.sitebehavior.org/api/health) to see what
each surface serves.

No scheduled workflow pushes to `main`.
[`docs/operations.md`](docs/operations.md) records the rest of the operating
state: preview and non-production builds, health checks, the R2 delete
canary, historical WAF evidence, release gates removed on 2026-11-11
and the process for refreshing reports and Brave lists.
See the [dated provider review](docs/provider-review.md) for rate limits,
log handling and deletion rules.

## Investigate with your own evidence

[Run a study](https://sitebehavior.org/investigate/live/) with permission
or [open an existing one](https://sitebehavior.org/investigate/). Follow six
questions back to the actual visits. You can compare signed studies, keep
a private copy of policy text and inspect what each conclusion depends on.

[Use a private case](docs/private-evidence.md) in the browser, with local
commands or through a read-only stdio connector. The
[findings schema](public/schemas/investigation-findings.v1.schema.json)
is independent of any provider. Start with counts, preview before sharing
and keep the original for verification. See the
[controlled evaluation](research/investigation-evaluation.md) for the
difference between verified bytes and a correct interpretation.

## Published evidence for agents

The [agent guide](https://sitebehavior.org/agents/) shows how to check a claim
about typing or Global Privacy Control against a published visit. Reading these
files starts no scans and uses no scan quota. The collection excludes unlisted reports.

Start with the [versioned JSON index](https://sitebehavior.org/v3/summaries/index.json).
Each entry links to a Markdown summary and the redacted source JSON. Verify the
downloaded bytes against `markdownSha256` or `sourceSha256`, then cite the report
ID, time, scanner version and relevant JSON paths. The
[measurement rules](https://sitebehavior.org/agents/methodology.json) explain the
coverage requirements. An unknown typing count is `null`. Only an eligible test
can report zero observed transmissions.

Use [website activities](https://sitebehavior.org/investigate/actions/) to
check cookie choices, search results, reading, forms and games. The read-only
connector exposes the same sources through `check_action`. The
[experiment guide](docs/action-studies.md) covers separate local tests on
pages you have permission to use.

## API

Send JSON to `POST /api/v3/scan` on your own scanner. This example uses a
local server with a configured access key. The hosted service also requires
a visitor challenge. Use the website for public scans.

```sh
curl --fail-with-body http://127.0.0.1:3000/api/v3/scan \
  -H "Authorization: Bearer $SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://example.org","comparisons":["gpc"]}'
```

| Field | Choices |
|---|---|
| `url` | A public HTTP or HTTPS URL, required. Remove sensitive data before sending. |
| `device` | `desktop` (default) or `mobile` |
| `gpcEnabled` | Boolean, off by default |
| `shieldsMode` | `off` (default), `standard` or `aggressive` |
| `region` | `auto` (default), `us-east`, `eu-central` or `ap-northeast`. A profile alone cannot establish physical egress. |
| `consentMode` | `observe` only |
| `scrollCheck`, `policyCheck` | Booleans, on by default. Only the lead visit checks the policy. |
| `activeInputProbe` | Boolean, off by default. Set `true` only with permission to try typing on each visit. |
| `comparisons` | Array of `shields-standard`, `shields-aggressive` or `gpc` |
| `requestId`, `receiptVersion`, `expectedScannerVersion` | Optional group for a verifiable live response. Supply all three together. |

For a live receipt, read `GET /api/health` with caching disabled. Check
`liveScan.receiptVersion` is 1. Send that number, the advertised
`liveScan.scannerVersion` as `expectedScannerVersion` and a fresh 32-character
lowercase hexadecimal `requestId`. The scanner echoes the request ID and
receipt version only in the response. A stale version or a request ID
alone gets HTTP 409 before dispatch. Refresh and review the current
settings. Never automatically retry a visit after an uncertain response.
Simple requests without the group continue to work.

Supply one UTF-8 JSON object with unique field names. Unknown options, wrong
types (including the string `"false"`) and requests to click consent controls
are refused before dispatch. The separate anti-abuse attempt limit still applies.

The [handler](app/api/v3/scan/route.ts) returns the redacted `report`,
`reportId`, `sharePath`, `apiPath` and `pdfPath` in one response. The web
client checks the request ID, target, visit settings, scanner version,
report identity, canonical SHA-256 (`reportDigest`), paths, visibility,
`issuedAt` and `expiresAt` before offering a share. A matching digest from
the same server checks consistency. Authenticating the server and
independently confirming its observations are separate tasks. Stopping
the wait or losing a reply can leave a saved report. Retrying starts a
new scan. Check each visit's outcome and coverage even on HTTP 200. A busy scanner can return
503 and a quota refusal returns 429. Respect `Retry-After` when present.
The retired `POST /api/scan` returns `410 Gone`.

| GET route | Response |
|---|---|
| `/api/v3/reports/:id` and `/api/v3/reports/:id/pdf` | Report JSON and printable PDF |
| `/api/v3/reports/:id?view=findings` | Current interpretation, evidence pointers, coverage gaps and SHA-256 of the corresponding JSON response. Same access and expiry as the report. |
| `/api/v3/corpus` | Published reports. Use `?domain=example.org` for site history, `?view=stats` for totals or `?footprint=Alphabet` for vendor coverage. |
| `/api/v3/watches/diff?previous=<id>&current=<id>` | Differences between two saved reports |
| `/api/reports/:id` and `/api/reports/:id/pdf` | Historical v1/v2 report JSON and PDF |
| `/api/health` | Scanner readiness and build revision |

History groups hosts by registrable site, including private hosting suffixes.
Check the returned `domain` to see which site was queried. For a partial host
search, use `?q=shop`. The API rejects unknown, repeated or incompatible
filters with HTTP 400. Vendor coverage lists matched services and request
counts. It omits the ambiguous per-site category and domain total.

## The command line

The v3 CLI runs from a clone. `bin/sbl.mjs` keeps a compiled copy for
each set of build inputs in `.sbl-cli/`. You can delete that cache when
no CLI command is running. The next invocation rebuilds it.

| Command | What it does |
|---|---|
| `node bin/sbl.mjs scan <url>` | One visit, printed as Markdown. `--format json` or `--format sarif` changes the output, `--save-report <path>` keeps the redacted ScanReport v3 JSON, and `--compare shields-standard,gpc` adds comparison arms. |
| `node bin/sbl.mjs diff <before.json> <after.json>` | Compares two saved reports. |
| `node bin/sbl.mjs record <url> --output <new-file.json>` | Runs one local load and scroll with script profiling, without typing or consent actions. Open this separate recording format in [Investigate](docs/investigate.md). |
| `node bin/sbl.mjs journey <https-url> [other-pages] --output <new-file.json>` | Compares defaults, GPC and DNT on public pages of one origin, locally, twice per condition. A reviewed plan can specify separate settings tests. |
| `node bin/sbl.mjs findings <file.json> --format markdown` | Recomputes answers from a v3 visit, recording or journey offline. Omit the format for JSON. Supply an independent `--expected-sha256` to check the exact source file. |
| `node bin/sbl.mjs repeat <baseline.json> <first.json> <repeat.json>` | Checks two later observations against the same baseline and reports which alert rules fired twice. Offline JSON only. |
| `node bin/sbl.mjs summary <report.json>` | Prints the Markdown summary of a saved report. |
| `node bin/sbl.mjs verify <report.json>` | Validates a saved report and prints its SHA-256, optionally against `--expected-sha256` or `--manifest`. |
| `node bin/sbl.mjs catalog [query]` | Searches the v3 entity catalog. |

Use `--fail-on` with comma-separated checks from `keystrokes`,
`keystrokes-if-present`, `cname`, `sgtm`,
`fingerprinting`, `beacon-pii`, `third-parties>N`, `new-entities` and
`regressions`. Quote rules containing `>` in your shell. The last two need
`--diff <baseline.json>`. The typing regression check compares transmission
counts. Pair it with `keystrokes` to fail on any detected transmission
within the selected visits.

- `sgtm` checks the site's own hosts for GA4, Meta, TikTok and Zaraz
  endpoint patterns. This cannot establish server processing or forwarding.
  SARIF records partial and unavailable checks in
  `runs[].properties.incompleteChecks` for the exported visits. These
  notes are independent of alerts and exit status.

- `keystrokes` requires an exercised field and adequate coverage for a
  pass. The initial page must load with HTTP 200, the scanner must
  record requests and cache setup must succeed. A confirmed send
  still fails with partial coverage. Use
  `keystrokes-if-present` only if you explicitly permit a scan that
  looked for fields and found none eligible.
- For a specific form, mark its intended inputs with
  `data-sbl-scenario="signup"` and use `--typing-scenario signup`.
  This selects those controls and requires the strict check. Review the
  fixture to ensure the marker identifies the intended fields.
- For two visits to a page whose recorded identity is reduced, use the
  same public label such as `--scenario checkout` at both captures.
  For staging, declare the exact pair with
  `--map-pages https://prod.example/cart https://staging.example/cart`.
  The reader checks the requested and final pages, visit order, method
  and settings. For mapped environments, visit each final address
  directly. Even a redirect from the apex to `www` changes the declared
  page. The mapping aligns only the two page hosts. Tracking aliases or
  analytics endpoints on other hosts can appear as new across environments.
  A label or mapping records your assertion. Independently
  verify equivalent content and repeat any change before attributing it.

By default, visit checks and SARIF findings cover the lead visit. Use
`--scope all` to include comparison visits, for example
`node bin/sbl.mjs scan https://example.org --compare gpc --scope all --fail-on keystrokes`.
An incomplete requested check can return exit 3. A confirmed violation
takes precedence and returns 2. The `new-entities` and `regressions` rules
always compare the two lead visits. A missing policy can leave
`regressions` incomplete. Use a narrower rule such as `new-entities` only
when that is the scope you intend to test.

In JSON from `diff`, `scan --diff` and `/api/v3/watches/diff`, a withheld
delta or added/removed list is `null`. For those fields, zero or `[]`
requires comparable measurements. The `regressions` and `improvements`
lists always exist and cover only comparable families. An empty list
can mean the comparison was withheld. Check `comparability` for each
family.

| Exit | Meaning |
|---|---|
| 0 | Passed the requested checks |
| 1 | Invocation, configuration or runtime error, including a historical format passed to `verify` |
| 2 | Policy violation, regression alert, or a report or reference that failed `verify` |
| 3 | Insufficient evidence for a requested check, or a file saved with gaps by `record` or `journey` |

The `repeat` command checks the order and compatibility of all three
reports. For a declared staging pair use the same `--map-pages` option as
for `diff`. Each alert rule can fire for both visits, just the first, just
the repeat or neither. An incompatible series returns 3. In a compatible
series, even one alert returns 2. Without an alert, missing evidence
for any regression rule returns 3. A repeated rule can involve different recipients or content.
Investigate any individual observation before attributing it to a change.

Run `node bin/sbl.mjs --help` for all options. For a local fixture,
`--allow-loopback` permits only the target's loopback host and port through
the proxy. Other private addresses remain out of scope.

## Use it in CI

The [composite GitHub Action](action.yml) installs the pinned Node runtime
and Chromium, scans one URL and writes a redacted report and SARIF. This
example pins the [v1.0.0 source](https://github.com/iAnonymous3000/site-behavior-lab/tree/v1.0.0).
Replace the example URL with an authorized public test page.

```yaml
jobs:
  inspect:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
    steps:
      - name: Allow the Chromium sandbox on this GitHub-hosted runner
        if: runner.environment == 'github-hosted'
        run: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
      - uses: iAnonymous3000/site-behavior-lab@fe96bddedab55d2685b00594a95305217585defa # v1.0.0
        with:
          url: https://staging.example.org
          compare: shields-standard,gpc
          fail-on: keystrokes,cname
```

The Action enables the Chromium sandbox. The setup step changes a host-wide
setting on this disposable runner. On persistent hosts, configure sandbox
support through the host's policy.

For `baseline`, check out a v3 JSON report recorded by this Action or the
CLI with matching device, region and typing settings. Record a new baseline
when the scanner or browser version changes. Website downloads use a
different acquisition method and cannot serve as Action baselines. By default,
insufficient baseline evidence fails the job. Inspect `outcome` and
`baseline-comparability` alongside `report-path` and `sarif-path`.
Generated paths are available on policy exits 2 and 3 and empty on
operational failure. Review reports before uploading artifacts.

The v1.0.0 example only checks the lead visit. Its `keystrokes` rule can
pass when the page had no eligible field. Check the typing row in the
job summary to see whether any field was exercised.

To use the current controls, pin a reviewed commit that contains them.
Use `scope: all` for all visits, `typing-scenario` for marked inputs,
`scenario` for a public page label and `mapped-baseline-page` for the
exact baseline URL of a staging pair. The `url` input supplies its current
counterpart. These labels must contain no user data. The Action uses the
same mapping in its gate, output and step summary. Set `typing: "false"`
to disable typing. The current default `fail-on` is `keystrokes,cname`.
A skipped typing test cannot pass `keystrokes`, so also select a rule
that fits the visit, such as `fail-on: "cname"`.

With a baseline, the default comparison requires typing and policy evidence
in both visits, among other checks. On a page with no eligible field or
readable policy, or with typing off, decide whether a narrower check answers
your question. For example, `fail-on-insufficient-evidence: "false"` together
with `fail-on: "new-entities"` checks for additional identified services.
That rule still exits 3 when its own evidence is insufficient.

## Verify a report

**Live or published v3.** Run `node bin/sbl.mjs verify sbl-report.v3.json`
on the saved report JSON. The verifier checks the schema, checks recorded
counts against the rows in each visit from `sbl-v3.4.0` onward, compares
reported differences with the visits and checks that repeating redaction leaves the
canonical digest unchanged. Use `--expected-sha256` with an independently
trusted hash, or `--manifest` with the matching published snapshot as in
the [quick start](#quick-start). A matching digest establishes consistency
with the supplied reference. It cannot authenticate an untrusted reference
or prove what the site did.

**Historical v1/v2 directory.** Run `npm run verify:report -- <report-id>`
to fetch the report, provenance sidecar and report index from sitebehavior.org.
The verifier checks the digest chain against the transparency log in your
clone. Add `--from <dir>` for local files only.

Anchors cover a prefix of the log. Newer entries have no external time
bound until a maintainer anchors a later head and commits the result.
See the [verification guide](docs/verify-a-report.md) and
[evidence custody](docs/evidence-custody.md).

## Measurement identity

A v3 report, which is what a live scan produces, records its instrument in
`provenance`: the scanner version (`scannerVersion`), the build commit, the
Chromium and Playwright versions, the `adblock` engine version, the digest of
the filter-list snapshot (`filterListsDigest`) and the digest of the v3 entity
catalog in `lib/v3/entity-catalog.ts` (`entityCatalogDigest`), with the egress
region, locale and timezone of the visit. This checkout pins Playwright
1.66.1 with Chromium 161.0.8219.4 and Brave's `adblock` 0.13.11. The scanner groups
domains with tldts 7.6.10. The filter engine uses its own suffix data.
Use the versions in each report when comparing visits across builds.

<details>
<summary>Historical v1/v2 methodology</summary>

Each r2 report records its own instrument. The Node compatibility code in this
checkout uses the base methodology
`shields-request-context-v2-adblock-rust-0.13.11-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2`.
The r2 producer extends the base with the phase-kernel, boundary-state,
consent, resource-budget, proxy-traffic, service-worker-block,
detector-accountability, service-role-taxonomy, GPC worker-application,
active-probe, auxiliary-context-block, and worker-fingerprint components,
recorded verbatim in `provenance.methodologyVersion`. Each detector's version
and the detector registry are recorded too. The Shields simulation uses the
`adblock` Rust crate compiled to WASM from `tools/adblock-wasm/`, over a
pinned snapshot of Brave's default lists whose manifest digest is part of the
identity. The curated service catalog for those reports is
`lib/tracker-catalog.ts`, versioned by digest. Corpus statistics keep a
separate cohort for every exact combination of schema, methodology, catalog,
taxonomy, metric contract, producer, and requested GPC state, so a value is
never compared across instruments. Changing any of these is a measurement
identity change. Follow [release integrity](RELEASE.md).

</details>

## Where the details live

| Topic | References |
|---|---|
| Interpreting results | [Measurement limits](docs/limitations.md), [evidence model](docs/research-evidence-model.md), [calibration](docs/calibration-findings.md) |
| Change control | [Compatibility](docs/compatibility-promise.md), [release integrity](RELEASE.md), [archived receipts](docs/release-receipts/) |
| Verification | [Formal claims and limits](docs/formal-verification.md), [supply chain](docs/supply-chain-assurance.md), [third-party inventory](THIRD_PARTY_INVENTORY.json) |
| Research tools | [PageGraph import](docs/pagegraph-adapter.md), [native Shields comparison](docs/native-shields-differential.md) |

## Contributing, security, license

[Contributions](CONTRIBUTING.md) should make a result easier to inspect,
reproduce or correct. Use the [corrections process](https://sitebehavior.org/corrections/)
for disputed findings and the [private reporting channel](SECURITY.md)
for vulnerabilities or sensitive data. Keep unlisted report links private.

Site Behavior Lab is licensed under [AGPL-3.0-or-later](LICENSE).

# Site Behavior Lab

[![CI](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/ci.yml?query=branch%3Amain)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)

**Turn a website visit into evidence you can inspect.**

Site Behavior Lab visits a public website in headless Chromium and records its
requests, cookies, storage keys, browser signals, and consent behavior. Each
report ties plain-language findings to that evidence. It keeps the scan
conditions and missing coverage visible. A report describes a visit or a
comparison of visits. It gives no privacy score or legal verdict.

[**Scan a website**](https://sitebehavior.org) ·
[Browse reports](https://sitebehavior.org/directory/) ·
[Read the methodology](https://sitebehavior.org/methodology/) ·
[See measurement limits](https://sitebehavior.org/catalog/)

[![A wikipedia.org report page, with its reviewed clarification, plain-language headline, and the visit that ran first](docs/images/report-overview.jpg)](https://sitebehavior.org/reports/20260814-31e105d7971825fbd0f3fffa099188fe/)

*The report page as built from the released commit `73c71cc6`, captured
November 16, 2026. This historical GPC comparison records August 14 visits
and carries a reviewed clarification; it does not describe Wikipedia's
current behavior.*

## Quick start

**In the browser.** Open [sitebehavior.org](https://sitebehavior.org), paste a
public URL, and read the report.

**From a clone.** With Node.js 26.14.0 and npm 11.21.3:

```sh
npm ci
npx playwright install chromium
node bin/sbl.mjs scan https://example.org
```

That prints a Markdown summary of one visit. [The command line](#the-command-line)
and [Use it in CI](#use-it-in-ci) list the options, and
[Run it locally](#run-it-locally) starts the web app.

## What a report shows, and what it does not

- **Each visit is a sample.** Reports describe what the configured scanner
  observed in Chromium. Sites vary by region, browser, IP
  reputation, login and consent state, bot detection, and time.
- **Counts describe the instrumented visit.** Request counts can be lower
  bounds when capture is incomplete. Cookie and storage snapshots can change
  either way. None estimates an ordinary browser visit.
- **Some traffic and storage is not recorded.** A live v3 visit lets Service
  Workers run, and when a Service Worker or a shared worker ran it marks its
  request evidence partial, because some of their traffic may not have been
  seen. It records WebSocket connections and how many frames and bytes went
  each way, never frame contents, and storage keys and the names of IndexedDB
  databases and Cache Storage caches, never stored values. Historical v1/v2
  reports blocked Service Workers, recorded no WebSocket traffic, read storage
  keys in the top frame only, and their typing test did not reach offscreen
  fields. The service catalog is a curated, US-biased list, not an inventory.
- **A live scan's default visit scrolls once, in three steps.** Live scans on
  `main` default to ScanReport v3 (`POST /api/v3/scan`). Unless the request
  sets `scrollCheck` to `false`, each arm whose page loaded scrolls by script
  to 35, 70 and 100 percent of the page height, after the passive load and any
  consent click, and records the traffic that follows under its own
  `scroll-interaction` phase. Historical v1/v2
  reports under `public/reports/` never scrolled, and the legacy
  `POST /api/scan` route, with its separate after-scrolling check and
  connection-inspection visit, has been retired (`410 Gone`).
- **A failed or challenged load is not a clean result.** A challenge or
  bot-wall page the scanner recognizes is reported as one; a refusal it does
  not recognize can appear as an HTTP error or as an ordinary page. A refusal
  is never evaded.
- **No detector accuracy is published.** No claim-bearing detector has an
  eligible calibration study yet, so there are no precision or recall
  figures. Findings are observations to verify.
- **Investigative evidence, not a verdict.** Findings require independent
  corroboration. Standalone legal determinations and use as a sole court
  exhibit are excluded, as recorded in `RELEASE_READINESS.json`.
- **Attribution is not causation.** The script-to-request map records the
  initiator Chromium reported. That initiator may itself have been told what
  to fetch, may be a fetch or XHR wrapper credited with another script's
  request, and may be a name the script gave itself. Requests whose Chromium
  initiator is `"other"` without a source script or stack stay explicitly
  labeled unknown rather than being attributed to the HTML parser. In a
  historical v1/v2 report a request made by a dedicated worker is recorded but
  its initiator is not observed, so a URL a worker requests carries no
  attribution on any row; a v3 report records the initiator Chromium reported
  for a worker's request and marks that a worker made it.
- **Consent evidence spans the click.** Even a verified reject-all visit
  records traffic from before and after the choice. So a tracker seen there
  may be pre-choice, strictly necessary, or claimed under legitimate interest.
- **Percentiles need a cohort.** Corpus-relative severity applies only when
  the report's exact measurement cohort and the metric both hold at least 50
  sites. Otherwise fixed thresholds apply, and the report says so.

The per-detector coverage boundary is on the
[catalog page](https://sitebehavior.org/catalog/); each entry states
whether a test enforces it against the scanner source or it rests on review.

## Start here

| Start here | |
|---|---|
| **Understand a visit** | Follow findings into the request log, browser signals, and coverage details. Export JSON, an evidence bundle with CSV, or a printable PDF. |
| **Compare conditions** | Paired GPC, consent-choice, or Brave Shields simulation visits, with the intervention and visit order disclosed. |
| **Automate it** | [Command line](#the-command-line) · [GitHub Action](#use-it-in-ci) |
| **Run your own instance** | [Local setup](#run-it-locally) · [Self-hosting](#self-host) |
| **Check or contribute** | [Verify a report](#verify-a-report) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) |

**Version.** [`v1.0.0`](https://github.com/iAnonymous3000/site-behavior-lab/tree/v1.0.0) is the
current public release. Its [receipt](docs/release-receipts/1.0.0/release-receipt.json)
identifies the tested revision and the published file hashes.

The earlier [`v1.0.0-rc.1`](https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v1.0.0-rc.1)
[release receipt](docs/release-receipts/1.0.0-rc.1/release-receipt.json)
identifies its tested source and the hashes of its deployed static files.

This README describes `main`. The public deployment can lag behind it.
ScanReport v3 (`POST /api/v3/scan`, `/v3/reports/:id`) is
now the default live scan path while legacy `POST /api/scan` is retired
(`410 Gone`). For the tag, read the README at the tag. Product versions are
independent of the historical report contracts: v1 is frozen, and v2/r1 and
v2/r2 are byte-immutable. See the [changelog](CHANGELOG.md) and
[release status](RELEASE.md#current-release-state).

## What it does

A single scan requests one automated visit. Each comparison adds a visit in
an isolated browser context. The homepage offers one comparison at a time.
The public API allows two, for up to three visits per attempt.

- The scanner loads the page through a per-scan proxy that pins connections
  to verified public IP addresses, including after redirects.
- It records requests (up to a cap), third-party domains, curated service and
  tracker labels, cookies (names and flags, never values), storage keys (never
  values), and the scan conditions and provenance (device, Global Privacy
  Control, Shields and consent settings, scanner version, Chromium and
  Playwright versions, locale, timezone, egress region, and catalog and
  filter-list digests).
- It records when calls to fingerprinting-prone browser APIs, such as canvas
  readback, WebGL, audio and high-entropy client hints, or page-wide DOM
  observation of the kind session-recording scripts use, meet a documented
  detection rule.
- The typing test tries to enter a random synthetic value into eligible text,
  email, telephone, URL and multi-line fields across the page, its frames and
  open shadow roots. In each frame it tries only as many fields as are still
  needed to reach six confirmed entries. A frame may time out before the
  scanner can confirm a value. It looks for the value in plain, encoded or
  hashed form in traffic to a third party or a first-party host that aliases
  to a tracker. The scanner submits no form, though the input, key, and
  change events it fires can make the page send requests, and teardown-only
  sends are not measured. A visit where at least one field accepted the value
  says how many did. Where no field accepted it, a historical v1/v2 report
  carries no such statement. For v3, check the recorded coverage. A missing,
  partial or skipped test cannot rule out a transmission.
- The scanner resolves first-party subdomains' CNAME chains to catch trackers
  hidden behind the site's own hostname.
- It decodes the events of eighteen recognized analytics and advertising
  protocols, from seventeen services, and records whether an identifier field such as email or phone
  carried a value (the value is never stored).
- It looks for consent banners. In an accept-all or reject-all visit, it
  tries to click the requested control. For rejection, it may also try a
  settings layer. It checks the consent state the page exposes.
- It tries to read one linked privacy policy on the lead visit only, through the
  same network guard. Its traffic is excluded from the main request counts.
  The link or text may be unavailable. The check can quote recognized claims
  and flag observed tracking companies missing from the text it read.
  A truncated read cannot establish omission from the full policy.
- Comparison visits can turn on Global Privacy Control, use Brave Shields
  Standard or Aggressive blocking, or try an accept-all or reject-all click.
  Blocking uses Brave's ad-block engine with a pinned snapshot of its default
  lists in Chromium.

If shared Chromium disconnects and the scan still has time, the scanner may
retry all visits once, including any that already finished. The site can see
both attempts. Only the final attempt supplies the report’s visit records.
The scan deadline and proxy budgets apply across both attempts. A lost
response may follow a visit. Resubmitting starts a new scan.

Each saved v3 scan has a shareable report page (`/v3/reports/:id`), JSON
(`/api/v3/reports/:id`), and printable PDF (`/api/v3/reports/:id/pdf`), kept on
the public instance for a bounded window. A workflow,
`.github/workflows/seed-v3-corpus.yml`, scans the seed sites weekly or when a
maintainer starts it. Maintainers can review the validated artifact alone
or accept a proposal to update the redacted v3 snapshot under `public/v3/`.
The [status page](https://sitebehavior.org/status/) dates the newest v3
measurement for each site separately from the Brave list fetch and the
historical benchmark. These curated examples do not estimate prevalence.

The committed historical corpus under
`public/reports/` stays read-only and continues to drive `/reports/:id/`, the
directory, per-site history, category pages, and corpus percentiles. Each
committed historical publication is appended to a transparency log. No
workflow anchors it now: the workflow that proposed an OpenTimestamps anchor
every week was removed in commit `2bffb6d1`. A maintainer can anchor the
current head by hand (`npm run transparency:log:anchor`) and commit the
result, and until then the newest entries carry no anchor.

## Limits you should know before depending on it

Hard bounds in the Node scanner (`lib/v3/scanner/index.ts`, `lib/scanner.ts`,
`lib/scan-runtime.ts`, `lib/public-scan-proxy.ts`, `lib/scan-limits.ts`):

| Bound | Value |
|---|---|
| Scan duration, per visit | 45 s (navigation 20 s in a v3 visit, 30 s in the historical v1/v2 scanner) |
| Recorded requests, per visit | 1,000 in the historical v1/v2 scanner; 1,500 in a v3 visit |
| Proxy transactions / unique targets, per v3 scan (per visit in the historical v1/v2 scanner) | 2,000 / 256 |
| Response bytes / upload bytes through the proxy, per v3 scan (per visit in the historical v1/v2 scanner) | 64 MiB / 16 MiB |
| Concurrent scans per Node process, queued waiters, queue wait | 2, 8, 15 s |
| Scan request body | 4 KiB |
| Scan tokens, per client per minute | 20; one token for the lead visit plus one per distinct comparison, capped at three tokens per scan |
| Report JSON reads, PDF renders, per client per minute | 120, 10 (one render slot) |
| Privacy-policy PDF, historical v1/v2 scanner only (a v3 visit reads the policy page's text) | 8 MiB, 64 pages |
| Public instance, per client (edge quota) | 6 scan tokens per minute, 120 per day; the same cost per requested visit |

"Per client" in the Node scanner means one bucket shared by every caller
unless `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS=1`. Without that setting, the
20 scan tokens, 120 reads, and 10 renders a minute are totals for all callers
together.

**No longer run.** Durable (restart-safe) scan jobs were admitted through
the retired `POST /api/scan` route, and encrypted scheduled rescans were
created at `/api/watches`. Both ran through private Node routes removed with
that route, so neither runs. Container sharding routed only those jobs, so it
has nothing to route. The reference deployment keeps their flags committed at
`0`. A scan interrupted by a container restart is lost and must be re-run.

**Road to 1.0.** The [investigative-v1 qualification contract](docs/v1-release-qualification.md)
requires a release candidate bound to its source, with signed build and
formal verification evidence, plus release-authority evidence.
Run `npm run release:rehearse` for controlled Chromium observations and
release workflow tests. Run `npm run release:readiness` for the nine evidence
controls. Qualification also requires successful CI, matching production
deployments, completed live checks and approval. Controlled cases do not
establish error rates on arbitrary sites. There is no stable public API
and no npm package.

**Retention and corrections.** The [corrections page](https://sitebehavior.org/corrections/)
explains how to raise an issue for each collection.

- Live v3 shares are unlisted. Anyone with the link can read one for seven
  days, with no share-count cap. Stored copies and cached PDFs can be cleaned
  up later. Keep unlisted links and IDs out of public issues.
- Published v3 seed reports under `public/v3/` have their own manifest.
  They are public and do not use the live-share expiry period. Replacing a
  snapshot requires a new report ID, even after removal. Neither live
  shares nor v3 seeds belong to the historical corrections ledger.
- The historical directory under `public/reports/` has its own retention
  rules. Historical reports cited by the corrections ledger are retention-pinned.
  The [append-only ledger](docs/corrections-ledger.md) records a new ID when
  a redacted replacement takes the place of a privacy-sensitive original.
- The legacy v1/v2 share store keeps the newest 500 reports, though a report
  less than 75 minutes old is never pruned to make room. This count is the
  reference default. Operators may set a limit up to 936 reports and an age
  up to seven days.

**Network boundary.** The scanner refuses loopback, private, link-local,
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

**Historical v2/r2 data.** Cookie and storage values, credentials, URL fragments,
query values, and screenshots never enter a saved report. Query keys outside a
reviewed allow-list, path segments, subdomain labels, cookie names, storage
keys, and a hosting tenant name under a shared provider suffix (such as
`akamaihd.net`) shaped like an address, timestamp, or token are generalized.
Policy quotes are a documented exception, capped in length. In a quote, emails, handles, URLs, `www.` hosts, hosts with a path,
and phone-shaped numbers are replaced by `[redacted]`; such a quote is marked
incomplete and never checked. The public-string policy in each r2 report's
normalization identity names these rules (currently
`public-string-policy-v4`). A saved r2 report holding a string a later rule
removes is no longer served, and a committed report is replaced for privacy.
Git history and earlier release archives keep the original bytes.

## Run it locally

1. Use Node.js 26.14.0 and npm 11.21.3. `.nvmrc`, `package.json`, and CI pin
   these versions.
2. Install the dependencies:

   ```bash
   npm ci
   ```

3. Install the browser:

   ```bash
   npx playwright install chromium
   ```

4. Start the development server:

   ```bash
   npm run dev
   ```

5. Open `http://127.0.0.1:3000`. Development needs no environment variables.

A local scan uses the production v3 scanner, SSRF-pinned proxy, and limits,
storing reports locally under `.sbl-v3-data/` and serving them at
`/v3/reports/:id`. The committed historical archive under `public/reports/`
remains readable at `/reports/:id/`.

To run anything that runs `next build`, set the public origin. The build
refuses to guess one:

```bash
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org npm run check
```

- `npm run check` runs the TypeScript and Cloudflare type checks, the unit
  suite, and the production build.
- `npm run test:unit` recreates `.unit-test-dist/` on every run. Do not run
  two at once in one checkout.
- To build the static export and run its smoke test, run
  `npm run build:pages`, then `npm run test:smoke:static`.

## Self-host

The supported scanner is the Node/Playwright container built from the
`Dockerfile`. The legacy Browser Run worker was deleted rather than gated,
because its DNS preflight could not pin the browser's eventual connection.

1. Build the image:

   ```bash
   docker build \
     --build-arg SITE_BEHAVIOR_LAB_BUILD_COMMIT="$(git rev-parse HEAD)" \
     --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://scan.example.org \
     --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN=https://example.org \
     -t site-behavior-lab .
   ```

2. Set the access token (see the table below).
3. Read the runbook for your platform (listed after the table).

The build arguments are baked into the client bundle: the exact commit the
container reports in `/api/health`, the scanner's origin, and the origin of
its static site. If you leave out the last two, the image keeps this
project's own origins, which the `Dockerfile` defaults them to. The image
also defaults the public Turnstile site key
(`NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY`) to this project's own
key. On another domain, set your own. The container runs as a non-root user
and launches Chromium with an explicit environment allow-list. It removes
npm, npx, Corepack and Yarn from the runtime image. The system's apt and dpkg
remain; they need root, which the container's user does not have.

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

| Variable | Default | What it decides |
|---|---|---|
| `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` | unset | When set, `/api/v3/scan` requires it as `Authorization: Bearer`, `x-site-behavior-lab-access-token`, or the legacy `x-sbl-scan-token`. Leave it unset only for trusted local use or a deliberately open deployment with other abuse controls. Unset, with the default allowed origin below, any web page open in a browser that can reach the scanner can start scans from the scanner's address and read their results (see `SECURITY.md`). |

`docs/configuration.md` is the reference for every variable the application
code reads. It covers the public r2 format and its consent verification, the
report store and retention, proxy trust, and the allowed origin.
It also covers the Chromium sandbox, the egress label and region, and the
Cloudflare-only quota, Turnstile, durable-job, sharding, and watch settings. `.env.example` is a starting point. The
reference does not list the variables only the scripts and workflows read.
Runbooks:

- `docs/deploy-cloudflare-containers.md`: Cloudflare Containers.
- `docs/deploy-node-container.md`: a generic single node.
- `docs/deployment-topology.md`: the topology decision.

## The public deployment

[sitebehavior.org](https://sitebehavior.org) is a static Cloudflare Pages
export of this repository. [scan.sitebehavior.org](https://scan.sitebehavior.org)
runs the container scanner on Cloudflare Containers behind a front Worker
that enforces Turnstile and an atomic per-client quota on `POST /api/v3/scan`,
stores live v3 reports in R2/D1, and returns `410 Gone` for the retired legacy
`POST /api/scan` route. Both track the `production` branch, which CI fast-forwards to
the exact SHA it tested only after five gates pass: supply-chain security,
typecheck and unit tests and build, Chromium smoke, Docker runtime and public
R2 smoke, and exact-SHA evidence attestation. The production workflows deploy
the artifacts main CI built after verifying their exact-source attestations.
Each surface publishes the revision it serves at
[`/api/health`](https://scan.sitebehavior.org/api/health) and
[`/deployment.json`](https://sitebehavior.org/deployment.json).

No scheduled workflow pushes to `main`.
[`docs/operations.md`](docs/operations.md) records the rest of the operating
state: preview and non-production builds, the production health checks, the
synthetic and the R2 delete canary, the WAF receipt, the release gates
removed on 2026-11-11, the scheduled workflows, and the Brave list refresh.

## API

Send a live v3 scan:

- `POST /api/v3/scan` with a JSON body of `url`, `device` (`desktop` or
  `mobile`), optional `gpcEnabled`, `shieldsMode` (`off`, `standard`,
  `aggressive`), `consentMode` (`observe`, `accept-all`, `reject-all`),
  optional `scrollCheck`, `activeInputProbe` and `policyCheck` (enabled by
  default, with policy checks limited to the lead visit), and optional `comparisons` (`shields-standard`,
  `shields-aggressive`, `gpc`, `consent-accept`, `consent-reject`).
- Returns synchronous JSON with `reportId`, `sharePath` (`/v3/reports/:id`),
  `apiPath` (`/api/v3/reports/:id`), `pdfPath` (`/api/v3/reports/:id/pdf`), and
  the redacted `report`.
- The legacy `POST /api/scan` route is retired and returns HTTP `410 Gone` JSON
  pointing callers to `POST /api/v3/scan`. `/api/scans/:id`, connection
  inspection, and after-scrolling checks have been removed.

Refusals:

| Status | Cause |
|---|---|
| `400` | An invalid or non-public target. |
| `401` | A missing token. |
| `410` | Calling the retired legacy `POST /api/scan` route. |
| `413` | An oversize body. |
| `415` | The request is missing a JSON content type. |
| `429` | The per-client limit. |
| `503` | The scanner is busy, a producer is misconfigured or cannot carry what was asked for, or public-host verification could not complete. |

If the scanner returns an error instead of a report, the response may carry
one of the following statuses. A v3 report can itself describe a failed or
partial visit. Check each visit’s outcome and coverage before using counts.

| Status | Cause |
|---|---|
| `422` | The address is a file to download. |
| `502` | The page could not be loaded. |
| `504` | The visit ran out of time. |
| `503` | The page's browser process crashed, the browser runtime could not start in time, or the scanner's own browser setup took the time, so the page did not get its full navigation window. |

Other routes:

- `GET /api/v3/reports/:id` returns a stored v3 report JSON.
- `GET /api/v3/reports/:id/pdf` renders a v3 report PDF.
- `GET /api/v3/corpus` queries the v3 index, and with `?domain=` returns a site's history.
- `GET /api/v3/watches/diff?previous=<id>&current=<id>` returns the regression diff of two stored reports.
- `GET /api/reports/:id` and `GET /api/reports/:id/pdf` serve and render preserved historical v1/v2 reports.
- `GET /api/health` reports readiness, the build commit, and the effective
  state of every producer flag.

## The command line

`bin/sbl.mjs` runs the v3 scanner from a clone. It compiles itself into
`.unit-test-dist/` on first use, so do not run it beside `npm run test:unit`
in one checkout.

| Command | What it does |
|---|---|
| `node bin/sbl.mjs scan <url>` | One visit, printed as Markdown. `--format json` or `--format sarif` changes the output, `--save-report <path>` keeps the ScanReport v3 JSON, and `--compare shields-standard,gpc` adds comparison arms. |
| `node bin/sbl.mjs diff <before.json> <after.json>` | Compares two saved reports. |
| `node bin/sbl.mjs summary <report.json>` | Prints the Markdown summary of a saved report. |
| `node bin/sbl.mjs verify <report.json>` | Validates a saved report and prints its SHA-256, optionally against `--expected-sha256` or `--manifest`. |
| `node bin/sbl.mjs catalog [query]` | Searches the v3 entity catalog. |

`--fail-on` turns a scan into a gate. It takes a comma-separated list from
`keystrokes`, `cname`, `sgtm`, `fingerprinting`, `beacon-pii`,
`third-parties>N` (for example `third-parties>20`), `new-entities` and
`regressions`; the last two need `--diff <baseline.json>`. In V1, the
`regressions` typing-test check compares total pre-submission transmission
counts (count-only); pair it with `keystrokes` to fail on any pre-submission
transmission regardless of baseline count. Exit code 0 is a
pass, 1 an invocation, configuration (including an unknown, retired, or
malformed `--fail-on` rule), or runtime error, 2 a failed gate or a confirmed
regression, and 3 a check that lacked the evidence to decide. `node bin/sbl.mjs --help` lists every option.
Like the hosted scanner, the CLI refuses local and private network targets;
`--allow-loopback` permits only the loopback host and port the scanned address
names (`localhost`, `::1` or an address in `127.0.0.0/8`), through the same
proxy, so every other local or private address stays refused.

## Use it in CI

`action.yml` wraps the CLI as a composite GitHub Action. It installs the
pinned Node runtime and Chromium, scans one URL, writes SARIF and the redacted
report, and fails the job when a `fail-on` gate fires, when a check lacks the
evidence to decide, or on an error.

```yaml
- uses: iAnonymous3000/site-behavior-lab@<full commit SHA>
  with:
    url: https://staging.example.org
    compare: shields-standard,gpc
    fail-on: keystrokes,cname
```

Inputs: `url` (required), `device`, `region`, `compare`, `baseline`,
`fail-on`, `fail-on-insufficient-evidence`, `sarif-output`, `report-output`
and `allow-loopback`. Outputs: `report-path`, `sarif-path` (both populated only
when generated by the current run, including policy exits `2` and `3`, and empty
on operational failure), `baseline-comparability` and `outcome` (`pass`,
`policy-violation`, `insufficient-evidence` or `error`). No release tag contains
the Action yet, so pin a commit SHA from `main`; its inputs may change before a
tagged release.

The Action runs Chromium with its OS sandbox enabled
(`SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1`). On GitHub-hosted `ubuntu-24.04`
runners, AppArmor restricts unprivileged user namespaces by default; allow
Chromium's sandbox in a prior step:

```yaml
- name: Enable Chromium user namespaces on Ubuntu 24.04
  run: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

## Verify a report

1. Run the verifier with the report ID:

   ```bash
   npm run verify:report -- <report-id>
   ```

   It downloads the report, its provenance sidecar and the report index from
   sitebehavior.org. Then it replays the digest chain from those bytes to the
   transparency log in your clone.
2. To check bytes you saved yourself, add `--from <dir>`. With `--from`,
   nothing is downloaded.
3. Read `docs/verify-a-report.md` and `docs/evidence-custody.md` before you
   rely on a report.

Anchors cover a prefix of the log. Entries published since the most recently
anchored head carry no anchor in the published log until a maintainer
anchors a later head and commits the result. A printed copy is a rendering whose footer
carries the wire digest, not the evidence.

## Measurement identity

A v3 report, which is what a live scan produces, records its instrument in
`provenance`: the scanner version (`scannerVersion`), the build commit, the
Chromium and Playwright versions, the `adblock` engine version, the digest of
the filter-list snapshot (`filterListsDigest`) and the digest of the v3 entity
catalog in `lib/v3/entity-catalog.ts` (`entityCatalogDigest`), with the egress
region, locale and timezone of the visit.

The rest of this section describes the historical v1/v2 corpus. Every r2
report records the exact instrument it was measured with. The base Node
methodology is
`shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`,
and production r2 reports extend it with the phase-kernel, boundary-state,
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
identity change and follows `RELEASE.md`, not a routine edit.

## Where the details live

- `docs/capabilities.md`: the long-form capability list.
- `docs/runtime-boundaries.md`, `docs/scan-job-model.md`: what runs where,
  and the job lifecycle.
- `docs/scan-report-v2-rfc.md`, `docs/compatibility-promise.md`: the report
  contract and what may change in a committed report.
- `docs/limitations.md`: acceptable use, data attribution, and each
  measurement's limits in detail.
- `docs/operations.md`: what is deployed and how it is promoted, and the
  point-in-time operational receipts.
- `docs/research-evidence-model.md`, `docs/calibration-study-operations.md`,
  `docs/calibration-findings.md`: the evidence model and the calibration
  program that gates published detector accuracy.
- `docs/supply-chain-assurance.md`, `THIRD_PARTY_INVENTORY.json`: dependency
  and filter-list provenance.
- `RELEASE.md`, `release-policy.json`, `RELEASE_READINESS.json`,
  `CHANGELOG.md`: what a tag claims and what still blocks 1.0.
- `docs/formal-verification.md`: the claims register. Each row states what
  one bounded check, one model-checked TLA+ specification (`specs/`), or one
  machine-checked argument about a Rust function (`tools/trust-kernel/`)
  holds, over which domain, and what it does not claim. No row is a statement
  about the scanner as a whole.
- `docs/pagegraph-adapter.md`, `docs/native-shields-differential.md`:
  research-only importers and comparisons that never write public reports.
- `docs/audit-2026-10-17.md`: the most recent audit, with what changed, how
  it was verified, and what stays open. `docs/comprehensive-review-2026-09-22.md`
  and `docs/critical-use-audit-2026-09-01.md` came before it.

## Contributing, security, license

Read `CONTRIBUTING.md` before you open a change. The rule that matters most is
that a published claim never outruns the recorded evidence. Report
vulnerabilities through the private advisory channel described in
`SECURITY.md`, never in a public issue. The scanner is for inspecting publicly
reachable websites where that is allowed, not for attacking or probing systems
you do not own. The code is licensed under AGPL-3.0-or-later (`LICENSE`). The
curated catalog ships with it and bundles no third-party dataset.

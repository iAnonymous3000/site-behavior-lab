# Operations, deployment topology, corpus automation, and exports

## Deployment status

Compare the [Pages revision](https://sitebehavior.org/deployment.json)
and [scanner revision](https://scan.sitebehavior.org/api/health) with
the [production branch](https://github.com/iAnonymous3000/site-behavior-lab/tree/production).
A successful CI run alone cannot show which revision a visitor reached.

| Check | Evidence | What it leaves open |
|---|---|---|
| Serving the promoted source | Both public revisions match the full production SHA | Whether the tested artifacts were deployed. Verify both deployment workflows. |
| Visitor access | [Ingress preflight](https://scan.sitebehavior.org/api/health/public-ingress) checks Turnstile configuration and quota readiness without consuming a scan | Whether a visitor can solve a challenge or finish a scan |
| Scan and storage | Completed synthetic scan, report readback and PDF rendering | Whether other targets load or a particular visitor can submit |
| Monitoring coverage | Creation times of scheduled runs, plus independently observed results | Availability between samples |
| Publication | [Status](https://sitebehavior.org/status/) and [v3 manifest](https://sitebehavior.org/v3/manifest.json) | Coverage on sites outside the published sample |

Run `node scripts/check-production-health.mjs` to sample the public
endpoints without credentials or a scan. Inspect individual checks. Exit
`0` means the sample passed, `1` flags an observed failure, and `2` indicates
pending or unverified evidence. A missed scheduled check leaves a gap even
when the public endpoints answer. See the
[monitoring limits](post-rc1-checks.md#reliability-and-release) and
[independent monitor setup](production-health-monitor.md). Verify delivery
and alerting separately after configuration.

## Architecture

1. [Cloudflare Pages](https://sitebehavior.org/) serves the static site.
   A visitor's browser submits a scan to the Worker at
   `scan.sitebehavior.org`, which checks Turnstile and atomic quotas.
2. The Node/Playwright container handles `POST /api/v3/scan` synchronously.
   Its [proxy](../lib/public-scan-proxy.ts) pins public IPs at connect time.
   Comparisons run in isolated Chromium contexts. Shields uses Brave rules
   in Chromium.
3. The [December 12 deployment](provider-review.md) stores redacted v3
   reports in R2 and indexes them in local SQLite. The
   [runtime](../lib/v3/runtime/store-context.ts) also supports D1 when
   configured. Shared report links resolve on the scanner origin. A restart
   can interrupt a scan. A retry starts a new one.
4. The [weekly example workflow](../.github/workflows/seed-v3-corpus.yml)
   proposes a public snapshot under `public/v3/`. Unlisted scans do not
   populate the sample. The historical v1/v2 directory separately reads
   `public/reports/`. The paired [PageGraph importer](pagegraph-adapter.md)
   reads local files without launching a visit.

## Production Deployment

**Promotion.** Main CI builds and tests both artifacts. The promotion App
can advance `production` to that exact commit after the
[five required jobs](../.github/required-ci-jobs.json) succeed. The
[fallback workflow](../.github/workflows/promote-production.yml) independently
rechecks those jobs. Both paths serialize promotions and require a fast-forward.
Only eligible jobs enter the shared [promotion queue](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
It holds up to 100 pending jobs. A full queue can reject additional jobs.
Both paths validate the five job names in a single attempt before minting
a token. A cancelled run does not trigger the fallback.
`Deploy Tested Pages` and `Deploy Tested Container` verify the signed
artifacts before deploying. Check the live receipts and completed health
steps for the promoted SHA. See [live release proof](../RELEASE.md#live-release-proof).

**CI-only changes.** Before pushing, set
`SITE_BEHAVIOR_LAB_PROMOTION_PAUSED=1`, read it back and check for in-flight
promotions and deployments. The pause gates both automatic promotion jobs.
It does not stop an existing job, a manual deployment, a provider build or a
direct release workflow. CI can still stage the tested image in the registry.
Verify provider triggers and both public revisions before and after the push.
Keep the pause until deployment is authorized for a specific commit. Check
the current branch tip before resuming.

**Resuming after a pause.** The tested Pages export
`tested-pages-<sha>` expires after one day. The signed static evidence
is kept for 90 days and contains no replacement export. The scanner’s
one-day image archive is used within CI to publish the tested image to
the registry. The deployment verifies the registry digest separately.

Before resuming, check the [main CI run selected for deployment](../scripts/production-ci-lib.mjs)
for the authorized SHA. Set `RUN_ID` to that run’s ID and `SHA` to the
full commit. Look for one unexpired export and enough time to deploy it.

```sh
gh api --paginate "repos/iAnonymous3000/site-behavior-lab/actions/runs/$RUN_ID/artifacts?per_page=100" \
  --jq '.artifacts[] | [.name, .expired, .expires_at] | @tsv' | grep -F "tested-pages-$SHA"
```

If the export is missing or expired, use a **full** main CI run for the
authorized revision. A fresh dispatch uses the current main tip. Recheck
the SHA and pause state first. Keep promotion paused if that tip has
changed or deployment is still on hold. Lifting a pause alone does not
replay a skipped job. Once authorized, let full CI and the promotion App
advance the exact revision. If production already points there, use the
tested deployment workflows after a fresh successful CI run. Verify both
live revisions and health. Never rebuild Pages during deployment or mix
attempts. A bound release can require a [new candidate](../RELEASE.md)
when the export expires.

Before cutting a release after a new CI run on the deployed commit, choose
**Re-run all jobs** on both original **push** deployment runs and wait for
the resulting production health checks. Verify that both deployment records
name the selected CI run. A manual deployment dispatch cannot replace the
push evidence required for a release.

**Deployment settings.** Verify `SITE_BEHAVIOR_LAB_PREBUILT_PAGES_DEPLOY=1`
and `SITE_BEHAVIOR_LAB_PREBUILT_CONTAINER_DEPLOY=1`. Keep Cloudflare's own
automatic production builds off so each surface has one deployment writer.
Confirm scanner non-production builds are disabled, Pages automatic preview
deployments are disabled and existing preview deployments remain Access-protected.

### Retaining signed container deployment records

Production deployment artifacts expire after 90 days. Before expiry select
successful [container runs](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/deploy-container.yml)
from the production branch. The signed record format starts with the
November 19, 2026 UTC deployment. To keep the files locally, set `RUN_IDS`
to one to twenty comma-separated run IDs and choose a private output root.

```sh
node scripts/archive-deployment-records.mjs collect --runs "$RUN_IDS" --into "$OUTPUT_ROOT"
```

The pinned GitHub CLI reads Actions and attestations. The collector checks
the deployment identity and verifies each signature online and against the
downloaded bundle. Review the run and attempt names on stderr. Expired
records remain missing. Only an explicitly empty [GitHub attestation
inventory](https://docs.github.com/en/rest/repos/attestations#list-attestations)
for the exact digest and a verified later record in the same run allow a
missing signature to be skipped. A failed verification stops the batch.

Keep each original JSON file and its `.bundle.jsonl` together under
`research/production-deployments/` in the output root. Do not publish
application identifiers without review. A matching deployment record
cannot prove that a particular scan ran in that image.

Alternatively, start [Archive Deployment Records](../.github/workflows/archive-deployment-records.yml)
on protected `main` with the same IDs. Download the review artifact
`verified-deployment-records-<run-id>-<attempt>` within seven days and retain
the pairs privately. The workflow has read-only repository access. It
cannot publish a branch, approve a release or deploy.

### Health checks and provider controls

The [health workflow](../.github/workflows/production-health.yml) requests
four scheduled checks an hour and supports a `production-health` repository
dispatch. The hourly production synthetic is active. It exercises a neutral
scan, saved JSON, report rendering and PDF retrieval. The separate
authenticated R2 delete canary is also active and required. A run can defer
steps during rollout. Inspect the individual steps before citing a successful
run. Workflow alerting can report delivered failures, but it cannot detect a
run that never arrived. The [backup scheduler](production-health-monitor.md#back-up-missed-checks)
checks for missing probes from a separate Cloudflare cron trigger. Its
dispatches remain separate from native schedule and release evidence.

If the synthetic returns a different scanner build, a deferral requires
a successful visit and artifact checks, a fresh health receipt for that
build, and Git evidence that it descends from the pin and belongs to
current production. The named synthetic step and delete canary then stay
skipped. This cannot close an alert or certify a deep check. Confirm the
newer deployment's own health run.

During a promotion, check the creation time of the Pages **push** run
for that exact production SHA. That starts the 45-minute rollout window.
Time spent awaiting promotion is excluded. A retry cannot extend the
window, and the monitor separately limits how long each live revision
can lag. Require a completed health run against both updated services.

Read `scansAvailable` for whether the scanner can accept work and
`checks.v3Readiness` for v3-specific warnings. Overall `status` can also
reflect legacy storage maintenance. `GET` and `HEAD /api/health` share a
burst limit of 30 per client per ten seconds in one Worker instance.
This is local load shedding. It provides no cross-instance quota.
The scanner reuses expensive index probes for up to 20 seconds on success
or five seconds on failure. The SQLite read-only check waits at most
100 ms for a lock. A successful `quick_check(1)` can be reused for up to
ten minutes for the same database identity. See [retention and health](v3-share-retention.md)
for listing and deletion signals.

At the scanner origin, compare `deployment` and `workerDeployment` to the
promoted commit. Match `workerBundleSha256` to the tested Worker artifact.
Read `checks.addressKernel` before treating an address failure as a site
decision. A missing module blocks scans and recovers through bounded
retries. `checks.v3Maintenance` reports seed hydration, cleanup failures
and the result of the last attempted deletion in this process. A pass
with no deletion cannot demonstrate restored delete permission.

`checks.chromiumPreload` estimates the preload window from the pinned
browser build record. Production Health warns at 14 days remaining and
fails at three. Run the real offline preload test and
[browser qualification](toolchain-epoch.md#browser-qualification)
before updating the browser and its base image. The timestamp is an
estimate. The test checks Chromium's actual behavior.

The low-cost investigation checks read the public key, MCP tool list,
egress response and try an invalid media type at
the investigation route. They send no target and do not establish that
an investigation of a website would finish. See
[the probe](../scripts/monitor-investigation.mjs) for their exact inputs.

Compare the [dated provider review](provider-review.md) with the
[release checklist](v1-release-qualification.md#provider-settings-10-does-not-read-back)
before relying on operational claims.

- Run the [read-only settings check](provider-review.md#reproduce-the-configuration-check) against the full deployed revision.
- Check the provider rate rule for `POST /api/v3/scan` and
  `POST /api/v3/investigate`, including trailing slashes and normalized
  paths. Record host, path, method, action, threshold,
  time window and enabled status separately from application quotas.
- Check R2 lifecycle rules against the actual expiring object prefixes.
  Application expiry does not prove physical deletion. The public scanner
  uses seven days. Check [self-hosted settings](v3-share-retention.md)
  against the longest remaining lifetime of existing shares.
  Check cached PDFs separately from the report JSON and preserve the
  published sample.
- Confirm the configured logging window and review a redacted sample.
  Keep credentials, unlisted report IDs and private logs out of the repo.
- The WAF, log-retention and egress-backstop release gates were removed
  on 2026-11-11. Release 1.0 does not re-verify log retention and does not
  verify an egress boundary independent of the application guard. The
  reference deployment relies on the scanner proxy. A platform-compatible
  independent egress backstop remains operator work.

<details>
<summary>Historical provider checks from July 29, 2026</summary>

On 2026-07-29 a direct smoke test created, read, deleted, and proved absence
for one isolated health object.
[Production Health run 30483261603](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/30483261603)
repeated that proof.

The combined WAF ceiling covered both `POST /api/scan` and
`GET /api/scan/admission` at ten requests per ten seconds per IP with a
ten-second block. For each route, the eleventh bounded invalid
request received `429` plus `Retry-After: 10`. Security Events matched the rule,
method and path. The ordinary application `400` returned after the block
expired. These routes are retired.

A bounded seven-day Workers Observability dashboard query returned 80
visible `/api/health` matches spanning dashboard timestamps
`2026-07-22 18:23` through `2026-07-29 11:25`. A separate `/reports/` query returned eight visible
matches spanning `2026-07-22 13:04` through `2026-07-29 11:42`, with all
report identifiers redacted. These point-in-time receipts are historical.
Re-capture them before relying on them.

</details>

### Single-node deployment

1. Set `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` for private use and restrict
   `SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN` to the intended UI. A public deployment
   needs separate abuse controls and monitoring.
2. Mount persistent storage at `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR`.
   By default the v3 filesystem store and SQLite index use its `v3/`
   directory. The legacy age and count settings do not change v3 expiry.
3. Put the app behind a trusted HTTPS reverse proxy. Enable
   `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS=1` only after blocking direct
   origin access and ensuring the proxy controls forwarded headers.
4. Monitor `/api/health`, including `checks.adblock`. Investigate degraded
   status and missed checks. Enforce a separate outbound network policy
   wherever the host supports one.

Use the [single-node guide](deploy-node-container.md) and
[configuration reference](configuration.md) to prepare the private
`.env.production` file. This private example uses a scan token, serves the
UI and scanner on one origin and leaves the Turnstile site key empty.
Replace the example origin at build time. Keep runtime secrets out of
image build arguments.

```bash
docker build \
  --build-arg SITE_BEHAVIOR_LAB_BUILD_COMMIT="$(git rev-parse HEAD)" \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL="https://scan.example.org" \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY= \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN="https://scan.example.org" \
  -t site-behavior-lab .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env.production \
  --security-opt seccomp=scripts/playwright-seccomp-profile.json \
  -e SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1 \
  -v site-behavior-lab-reports:/var/lib/site-behavior-lab/reports \
  site-behavior-lab
```

The default `npm run test:smoke:docker` builds a separate image with the
project's public settings and tests filesystem storage. To test your existing
image and the local R2 fixture, use the [container guide](deploy-node-container.md).
Multiple replicas need shared storage and a shared index. Check the
[Cloudflare runbook](deploy-cloudflare-containers.md) before scaling.

<details>
<summary>Retired job and watch configuration</summary>

Restart-safe queued/running execution belonged to the retired `POST /api/scan`
route and its private Node routes, so it no longer runs. Accountless encrypted
watches no longer run. Production keeps the durable job, sharding and watch
flags off.

The job paths the rest of this paragraph describes depended on the retired
`POST /api/scan` route or on the private Node routes removed with it, so none
of them runs. The front Worker kept an IDs-only recovery registry. The
opt-in design moved job state to a Durable Object and reconciled publication
against R2. Sharding applied only to that execution path. See the historical
[job model](scan-job-model.md) and [watch design](encrypted-watches.md).

</details>

## Static Hosting (Cloudflare Pages)

Build from a clean Git checkout whose declared commit matches `HEAD`. Use
the ordinary `npm run build` with a public origin while developing. To
build and test a static export, substitute your origins in this example.

```sh
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE=https://scan.example.org
export SITE_BEHAVIOR_LAB_PAGES_BASE_PATH=/
export STATIC_SMOKE_SCANNER_FIXTURE=1
npm run build:pages
npm run test:smoke:static
```

The fixture serves local scanner responses and a test challenge. It checks
the exported interface without submitting live visits or proving that the
deployed service is reachable. For a self-host with a challenge, set your
own public `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY` before building
and testing. The production scanner always requires the challenge. Without
a scan API, omit the fixture flag for a library-only build. The smoke lists
which scanner checks it skips.

The export in `out/` includes the static interface, committed v3 JSON and
manifest, historical report pages and a `.nojekyll` marker. It omits server
APIs, dynamic v3 report and history pages, and the Node print route. Treat
every file in the export as public. Live links must resolve on the scanner
origin.

Set the base path to the project subpath for a project site. Supply the
Turnstile site key in the build environment if required. Pages dashboard
settings cannot change compiled constants. The
[deployment workflow](../.github/workflows/deploy-pages.yml) uploads the
verified export with Wrangler. Do not run an automatic provider build
alongside that upload.

Review [the response headers](../public/_headers) for your origin, including
the CSP `connect-src` entry for the scanner. Configure equivalent headers at
the CDN or host if it ignores `_headers`.

## CI as Scanner (removed)

Commit `2bffb6d1` removed `.github/workflows/scan.yml`. The old single-site
workflow acquired reports separately from the trusted publisher, which
validated the report and provenance sidecar and proposed a reviewed change.
For a scan in your own CI, use the [v3 GitHub Action](../README.md#use-it-in-ci).
It does not publish reports to this repository.

## Featured Gallery

Commit `90e4556b` removed `.github/workflows/scan-featured.yml` and the
`scan:featured` command. The historical gallery uses
[`public/featured-sites.json`](../public/featured-sites.json). The separate
[diversity list](../public/corpus-seed-sites.json) broadened the historical
sample. Neither is a random sample. The weekly v3 workflow does not
repopulate the historical directory.

## Corpus Percentiles and Directory

`npm run corpus:stats` reads `public/reports/` and builds the v4 corpus artifact
for the historical directory. This artifact version is separate from the
report schema. The Pages build regenerates it after the report manifest.

- **Eligibility.** The newest eligible lead visit per distinct non-reserved
  site contributes within each exact cohort. It must have a successful load,
  complete request evidence and passive `observe` consent. In particular,
  v1 and v2 runs can contribute only to their own exact cohorts.
- **Cohorts.** Match schema revision, methodology, tracker catalog, service
  taxonomy, metric contract, producer and requested GPC state. The
  `cataloguedServiceRequests` measure includes every catalog match.
  `trackingServiceRequests` restricts this to third-party tracking roles.
- **Coverage.** Successful primary visits count toward `coverageSiteCount`,
  including successful comparison visits. An exact request cap on a
  successful primary visit contributes to `cappedSiteCount`. Coverage and
  percentile eligibility answer different questions.
- **Percentiles.** Both the exact cohort and the metric distribution must
  contain at least 50 sites. Smaller groups use fixed thresholds. Tied
  counts can share a percentile mark. Interpret the result within the
  curated sample only.
- **History.** [The directory](https://sitebehavior.org/directory/) shows
  one row per canonical site and links to retained reports. A comparison
  requires compatible successful visits, subject identities, instruments,
  conditions and coverage. Timing, experiments and bot detection can
  still differ.

The retired publisher pruned the historical collection by age and count,
with exemptions for recent generations in each cohort. The
[corrections ledger](corrections-ledger.md) pins referenced reports and
sidecars against automated pruning. A privacy removal takes precedence.
Never copy removed evidence into a test fixture. See
[retention settings](configuration.md) for historical corpus tooling.

## Scanner fidelity

The daily workflow `.github/workflows/scanner-fidelity.yml` was removed
in commit `2bffb6d1`. The manual `npm run test:smoke:scanner-fidelity`
command makes real visits through `POST /api/v3/scan`. Each scan saves
an unlisted report. Use an authorized test instance that accepts ordinary
clients. Run the driver and scanner at the same full Git SHA and set
`SITE_BEHAVIOR_LAB_BUILD_COMMIT` on both.

| Setting | Effect |
|---|---|
| `SCANNER_FIDELITY_BASE_URL` | Scanner origin. Defaults to `http://127.0.0.1:3000`. |
| `SCANNER_FIDELITY_MODE` | `single` (default), `shields` (Standard) or `gpc` |
| `SCANNER_FIDELITY_SITES` | Path relative to the repository root or absolute. Use a JSON object such as `{"sites":[{"url":"https://example.org/","shape":"home"}]}` with distinct public HTTPS targets and no credentials, query strings or fragments. |
| `SCANNER_FIDELITY_DEVICE` | `desktop` (default) or `mobile` |
| `SCANNER_FIDELITY_SHARD_COUNT` | Number of shards, 1 through 32. Defaults to 1. |
| `SCANNER_FIDELITY_SHARD_INDEX` | Zero-based number of the shard to run. Defaults to 0. |
| `SCANNER_FIDELITY_REPETITIONS` | One to five repetitions. Defaults to one. |
| `SCANNER_FIDELITY_MIN_REPEATABLE_TARGETS` | Minimum eligible targets for repeats |
| `SCANNER_FIDELITY_OUTPUT` | Optional private, create-only diagnostics file outside `public/` |

Use only targets you have permission to test for the selected repetitions.
The driver verifies the deployment SHA, scanner contract and availability
before the first visit. A refusal or failed load in any arm stops that site's
repetitions. A scanner failure or broken invariant stops the panel. Remaining
slots are recorded as `not-attempted`. When an output path is set, the driver
reserves a new owner-only file and replaces it after every attempt. Treat
`incomplete: true` as a checkpoint. Only a finished run has a gate decision.

The default run visits [the test sites](../public/scanner-fidelity-sites.json)
on desktop with consent observation and typing disabled. It checks
producer identity, conditions, coverage, summaries,
comparison eligibility, differences, highlights, saved JSON and the rendered
report. A declared refusal counts against the 60% answering floor. A
failed visit with an accurate report counts as an answer. A scanner failure
or contradiction fails the run regardless of the answer rate.

Eligible repeats need at least two distinct clean reports with successful
loads and complete request capture in every visit, and matching producer
provenance. This checks eligibility only. A [v3 study](../research/v3-fieldwork/README.md)
needs a separate protocol and independent evidence.

## Researcher Export

[/corpus.json](https://sitebehavior.org/corpus.json) and
[/corpus.csv](https://sitebehavior.org/corpus.csv) export one row per
historical report. They share the directory loader. The JSON includes the
framing note. Keep the report link, date and conditions when citing a row.
In CSV, `gpc_enabled` and `limited` use yes/no. The other flags use
true/false. A blank value means the field is unavailable or inapplicable.

- Filter by `schema_version`, `schema_revision`, `schema_origin` and
  `limited` before combining results. Historical v1 rows are
  `legacy-derived` and `limited`.
- A null status, status of 400 or above, incomplete request evidence or a
  post-choice consent lead visit excludes that row from percentiles.
  `request_capped` distinguishes a cap from other capture losses.
- Check `cookie_evidence_complete` separately. A PageGraph import can have
  request evidence and no cookie measurement. A missing measurement cannot
  be counted as zero. On v2 visits the flag describes only the cookie
  reading. It can be true even when the request cap interrupted the visit.
  These counts are snapshots at interruption. Capped v1 visits mark it false.
- The exclusion reason `generalized-lead-host` means a subdomain was withheld.
  The `domain` column names the parent site. Keep that row separate from
  visits to the parent host, even when the date and other fields match.
- `shields_third_party_change` subtracts the baseline third-party request
  count from the count with blocking. A negative value means fewer requests.
  It cannot tell you how many requests the engine blocked. Consult the
  report's eligibility reasons for each metric.

The exports share the repository's [AGPL-3.0-or-later license](../LICENSE).

## Cloudflare Worker Deployment (removed)

Cloudflare Browser Run could check a hostname before navigation but could
not pin the address used for the connection. The project retired that
scanner on July 9, 2026 and deleted its source on July 24. The current
Worker handles ingress to the Node scanner. The historical
`browser-run-worker` producer remains readable. See the
[topology decision](deployment-topology.md).

## Report Contract

Live visits use [ScanReport v3](../lib/v3/schema.ts). Use the
[v3 verifier](../README.md#verify-a-report) for current reports.

The [current v3 schema](https://sitebehavior.org/schemas/scan-report.v3.schema.json)
describes the structure of new reports. Check comparisons, redaction and
digests separately with the [v3 verifier](verify-a-report.md#live-or-local-v3).
The [JSON Schema alias](https://sitebehavior.org/scan-report.schema.json)
still describes historical v2 revision 2. Immutable
[r1](https://sitebehavior.org/schemas/scan-report.v2.r1.schema.json)
and [r2](https://sitebehavior.org/schemas/scan-report.v2.r2.schema.json)
schemas remain available, with [errata](scan-report-v2-rfc.md#errata).
Validate historical artifacts against their declared generation and revision.
A JSON Schema check can accept invalid counts or empty identity fields.
Use the [report reader](../lib/scan-report-reader.ts) for the complete
runtime checks, including consistency between the recorded fields.

| Producer | Single scan | GPC comparison | Shields comparison | Consent comparison | Async jobs | DNS guard | Tracker catalog | Store |
|---|---:|---:|---:|---:|---:|---|---|---|
| Hosted Node / Playwright | yes | yes | yes | no | no (retired with `POST /api/scan`) | connect-time public-address proxy | hand-curated service catalog | filesystem or R2 |
| Paired GraphML + sidecar r2 import | yes (requests only) | no | no | no | no | local artifact only | bundled curated catalog | local / caller-managed |

## Checks

Follow [the contributor setup](../CONTRIBUTING.md#development) for the
pinned toolchain, `npm run check`, static export and smoke tests. Check
the current lists with `npm run lists:verify` and review their measurement
identity with `npm run lists:adoption`. The latter exits successfully both
when the identity matches and when a new one needs review. See
[Brave list refresh](#brave-list-refresh).

To exercise the built Node app, start it in a terminal.

```sh
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org npm run build
npm run start -- --hostname 127.0.0.1 --port 3100
```

In another terminal, run
`BASE_URL=http://127.0.0.1:3100 npm run test:smoke`. Pass the server's
`SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` to the runner as
`SMOKE_SCAN_ACCESS_TOKEN` if set.

Read the [release contract](../RELEASE.md) and
[machine-readable policy](../release-policy.json) before interpreting a
tag. A tag carries a signed receipt for a tested, promoted revision.
It grants no blanket API stability or npm publication.

## Status-page freshness

The [status page](https://sitebehavior.org/status/) checks
`/status/snapshot.json` against the Pages revision and the v3 manifest. The
reported date for each site comes from its newest published visit. A fresh
build or a new report on one domain cannot refresh other domains. A failed
or invalid read leaves freshness unverified.

The historical v1/v2 benchmark has no refresh schedule. Its badge reads
`Archived` when the verified dates agree with the benchmark and `Unknown`
otherwise. The displayed date is the newest eligible visit in that cohort.
New v3 scans cannot change it. Track the v3
publication dates, Brave list fetch and installed toolchain versions
separately. A successful workflow can still omit blocked targets. Publication
requires review and deployment before new data reaches the public site.

## Scheduled workflows

No scheduled workflow pushes to `main`. The schedules below are UTC requests.
Check actual delivery in [Actions](https://github.com/iAnonymous3000/site-behavior-lab/actions).

| Workflow | Schedule | Output |
|---|---|---|
| [Production Health](../.github/workflows/production-health.yml) | Hourly at :07, :22, :37 and :52 | Posture checks and a deeper check at :07. Only issue updates have write permission. |
| [Retry CI after a Trivy database update](../.github/workflows/retry-container-security.yml) | Hourly at :23 | Can rerun the latest failed main push up to twice under the [database lag checks](supply-chain-assurance.md). |
| [Seed v3 Corpus](../.github/workflows/seed-v3-corpus.yml) | Monday 04:17 | Up to 28 curated homepages. A changed public snapshot goes to a review PR. |
| [Update Brave Shields Lists](../.github/workflows/update-brave-lists.yml) | Monday 06:17 | List refresh proposal and a separate toolchain drift check |

For a manual refresh without a branch or pull request, select
`artifact_only` in **Seed v3 Corpus**. It defaults to off. A manual
run still visits the selected sites. Set `limit` to a smaller number
to visit only the first entries. Wait for both jobs to pass before
reviewing the seven-day `v3-corpus-seed-<run-id>-<scan-attempt>`
artifact. Upload precedes offline publication checks, including a
25 MiB limit on the combined reports and a 1 MiB limit on the snapshot.
The artifact alone does not establish that validation passed.

The weekly historical rescans, transparency-log proposal and Dependabot
manifest regeneration were removed in commits `2bffb6d1` and `90e4556b`.
A maintainer can anchor the historical log with
`npm run transparency:log:anchor` and commit the result. Regenerate
affected manifests when reviewing dependency updates.

## Brave list refresh

The Brave Shields list refresh validates a pinned catalog and source set,
checks the WASM engine and updates the third-party inventory. Changed lists
go to `automation/brave-list-refresh`. Run `npm run lists:adoption` and
review the proposed `NODE_R2_CURRENT_ADBLOCK_IDENTITY`. Setting
`SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE=1` pauses refreshes. A separate job
keeps the toolchain drift issue open while an actionable upgrade exists.

Validation runs read-only. A separate job proposes only the list bundle,
its metadata and the inventory. Review the exact proposal revision. The
next refresh rebuilds the branch from main and can drop changes on a
closed proposal. Keep your own copy. The workflow stops if it finds
additional commits or other files on an open proposal. Review and merge
or close that proposal before refreshing. If GitHub requires approval,
check the changes before approving the `pull_request` run.

When rules change, freeze the outgoing
measurement identity even if no committed report uses it. Downloaded
reports can outlive server retention. Preserve earlier digests and require
the unit suite on the adoption commit. The proposal's manually dispatched
CI does not satisfy protected merge checks or promote production.

The drift job flags differences in Node, adblock, Playwright and tldts,
including a pin ahead of the latest stable reference. Review a possible
withdrawal before changing such a pin. The bundled Chromium comparison
with Chrome Stable and private tooling versions of pdf.js and undici are
informational. Changes still need a reviewed [toolchain update](toolchain-epoch.md).

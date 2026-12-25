# Capabilities in detail

[Run a scan](https://sitebehavior.org/) or
[inspect a published example](https://sitebehavior.org/v3/). Both use the
v3 report format. The [historical directory](https://sitebehavior.org/directory/)
contains v1/v2 reports measured with different instruments.

## Current Capabilities

The [scanner](../lib/v3/scanner/index.ts) visits a public page in headless
Chromium. A report contains the lead visit (`leadArm`), any additional
visits (`comparisonArms`) and their comparisons. Each visit records its own
conditions, load outcome, phases and coverage. A page can load successfully
even when individual checks fail.

| Question | Where to look in a v3 visit |
|---|---|
| What loaded? | `finalUrl`, `httpStatus` and `loadOutcome`. Check for a challenge, refusal or redirect before comparing sites. |
| What ran? | `conditions` records the requested settings. `phases` records what ran and when. `probes` tells you which observations are partial, skipped or unavailable. |
| Which sites received requests? | `network` records requests, including their phase and available initiator information. Check whether the request was blocked or answered. An initiator can be a wrapper acting for other code. |
| What else communicated? | `websockets` records connection and frame metadata. `serviceWorkers` helps explain gaps in request coverage. |
| Which services were involved? | `beacons`, `cnameCloaks` and the [entity catalog](../lib/v3/entity-catalog.ts) can identify known request patterns or destinations. A match alone cannot establish purpose. |
| What did the browser store? | `cookies` and `storage` describe cookie metadata, storage keys, IndexedDB database names and Cache Storage names. Stored values are omitted. |
| What happened during interaction? | `consent` distinguishes the control clicked from verification of the choice. `keystrokes` records matches for a synthetic test value. |
| What other evidence is available? | `fingerprinting` records observed browser API activity. `policy` can quote text from a linked privacy policy on the lead visit. Both require interpretation. |

### Compare visits

Choose desktop or mobile conditions. A comparison changes Global Privacy
Control or simulated Brave Shields blocking. The homepage
offers one comparison. The public API accepts up to two. Each visit uses a
fresh browser context. Check each visit's outcome and coverage before
attributing a difference to the setting.

The [hosted scanner](../lib/v3/hosted-scan-plan.ts) observes consent banners
without clicking. Only historical reports and controlled work may describe
a click. The scanner can scroll and open a policy page. Synthetic typing
requires an explicit choice on the website or hosted API. Local CLI and
Action scans try it by default. These interactions can generate traffic
even if no form is submitted.
Read the [measurement limits](limitations.md) before using the results.

### Inspect and keep the evidence

Use [the API](../README.md#api) for JSON or a rendered PDF. Anyone with
the link can read an unlisted report until the [expiry time](v3-share-retention.md)
shown on the report. Keep the original JSON if you need it later and
[verify it offline](verify-a-report.md).
The [published sample](../public/v3/manifest.json) has a separate manifest.

The [CLI](../README.md#the-command-line) and [GitHub Action](../README.md#use-it-in-ci)
can run scans locally or in CI. Use the [deployment guide](operations.md)
for access control, network isolation, storage and resource limits.
The [source license](../LICENSE) is AGPL-3.0-or-later.

## Historical v1/v2 reports

The [retained reports](../public/reports/) power the historical gallery,
directory, site histories and cohort statistics. A report's own methodology
and detector versions determine which checks it supports. Older reports
without an exact Playwright version keep that value unrecorded.

- **Request attribution.** The historical Node report viewer groups requests
  by the initiator Chromium reported. Several initiators for the same URL
  can leave rows unattributed. The Node scanner counts requests from dedicated workers but cannot reliably identify their initiators. Older reports can mistake a cross-origin permission check for the initiator or miss the script that made the request.
- **Consent.** Early v1 reports counted a click when the scanner sent it. Later versions required a visible reaction from the control. A v1 report cannot tell you which rule applied or whether the site saved the choice. V2/r2 also records bounded TCF or OneTrust readbacks where available.
  Requests can precede a click even in a visit with verified consent.
- **Coverage.** Historical Node visits blocked Service Workers, captured no
  WebSocket activity and read storage keys only in the top frame. Earlier
  optional follow-up visits used the retired `POST /api/scan` route.
- **Statistics.** The [cohort rules](operations.md#corpus-percentiles-and-directory)
  keep versions, measurement methods and conditions separate. A historical
  percentile does not rank a new v3 scan.
- **Verification.** The [archive procedure](verify-a-report.md#historical-v1v2-reports)
  checks the report, provenance sidecar, index and transparency log.

## Research tools

- The [PageGraph importer](pagegraph-adapter.md) reads a paired GraphML file
  and sidecar for request evidence. Missing evidence families stay unavailable.
- The [PageGraph prototype](pagegraph-corpus-phase0.md) builds fact tables
  for DuckDB and models the downstream effects of filter rules.
- The [native Shields differential](native-shields-differential.md) compares
  selected Brave events with the vendored engine's decisions. It produces a
  separate research record and leaves the public report untouched.

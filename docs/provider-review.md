# Public scanner controls

These observations describe the reference deployment. A checkout can show
what the application enforces. It cannot establish the current settings of
the hosting account. Keep a dated readback when those settings change.

## Path and retention checks

Use these boundaries when describing the Lab’s own privacy. The observations
below use synthetic data on a local filesystem and SQLite. The dated
provider evidence below describes settings separately. It does not prove
the timing of an individual deletion.

| Data | Destination and lifetime | How to check and what remains unknown |
|---|---|---|
| Submitted single-page address | The service receives the host and path. The destination receives the visited address. Ordinary segments and subdomains may be in the report. | Check the address preview and remove private details. A site or service it contacts can keep separate records. |
| Request paths, initiators, redirects, scripts and cookie paths | The report writer reduces URLs before storage and the reader applies current masking after checking stored bytes. A share stores report JSON and an index entry. | [Path tests](../lib/v3-path-privacy.test.ts) check encoded components, nested URLs, headers, caller metadata, public JSON, findings, Markdown and print HTML. A name or short code without context can still be visible. |
| Unlisted report and PDF | The reference link expires after seven days. The retention record, report, metadata and any cached PDF may exist until cleanup. Permanent published samples follow a separate process. | [Local expiry test](../lib/v3-report-expiry.test.ts) checks a synthetic share one millisecond before and at expiry, then inspects objects before and after pruning. It includes two PDF cache versions. Downloads and copies outside the store can persist. |
| Online study | The operator submits a domain. Live observations stream through the service. The case desk reads original files in the tab. Saved files and deliberate exports stay under the operator’s control. | Check the offline workflow without network access. A cited export discloses selected evidence. A local agent’s client can forward what it reads to a provider. |
| Request metadata, rate limits and diagnostics | Edge and service infrastructure can see connection data. Operational logs, security events, backups and a receiving site have separate policies. | Check deployment settings and bounded error messages. Link expiry, a masked URL and an absent log entry cannot establish erasure across providers. |

The v3.39 path test uses 16 synthetic inputs at four encoding depths.
Examples include separated dates, US phone formats, 3-2-4 digit groups,
a letter plus seven digits and names or short codes under identity labels.
Article dates in one segment can be masked too. Ordinary date directories,
product and legal references and route names can survive. A short code
or a name that resembles a generic page slug cannot reliably be detected.
Unlabelled numbers, international formats and prose require manual review.
Inspection of the 22 historical v3 reports, including their nested fields,
found no changed public report under this rule. This is a fixed-point
check on those bytes, not a finding about unseen data.

Use the [inventory procedure](#observe-storage-cleanup-without-reading-reports)
for a permitted provider check. Keep receipt and cutoff constant. Record
link availability, object cleanup, metadata, caches and log observations
individually. Mark anything that was not observed unknown.

## December 26, 2026 readback

The [operator observation](provider-readback-2026-12-26.json) covers the
scanner at [9e212be2](https://github.com/iAnonymous3000/site-behavior-lab/tree/9e212be26079ffa6abe2c42ebe350e01fb74f701)
from 01:36:02 to 01:36:05 UTC. The API returned the same Worker build
binding at the beginning and end of the settings checks. This redacted
record has no provider signature. It cannot establish what happened to an
individual request.

* Zone rate rule version 4 adds both spellings of the investigation route
  to the same counter as scan submissions. The enabled rule blocks for ten
  seconds after ten requests per ten seconds per IP and Cloudflare location.
  The recorded expression includes the retired routes. We checked the
  configuration without sending a burst of traffic.
* The production Worker used the expected custom domain. Its workers.dev and
  preview URLs were disabled. The bound reports bucket had no custom domains
  and its r2.dev URL was disabled. The three exact eight-day deletion rules
  cover `reports/`, `v3/reports/` and `v3/pdfs/`. A fourth covers
  `v2-shadow/` at one day. No enabled deletion rule overlapped permanent
  corpus, metadata or retention prefixes. This cannot measure erasure time.
* Application logs and persistence were on. Invocation logs, traces and
  Logpush were off. There were no Worker tail consumers. Query-string
  redaction was off in this observation. The updated scanner configuration
  requires [query redaction](https://developers.cloudflare.com/workers/wrangler/configuration/#observability)
  as well. This leaves paths, application messages and separate security
  records outside the guarantee. The historical observation intentionally
  fails the stricter check.

At 02:33 UTC a second read of this revision found container logging
enabled. The observed image digest matched the prior deployment receipt.
A separate zone read at 02:30 found tracing off and zero enabled zone
Logpush jobs. The zone Logpull retention flag was unavailable. No request
events were retrieved. These readings cannot establish account-wide
retention or deletion.

The scanner now requests that Cloudflare disable
[container logging](https://developers.cloudflare.com/containers/faq/#how-do-container-logs-work)
explicitly on each container. The Worker still emits limited operational
diagnostics. Health checks and their failure alerts continue independently.
Losing container output means an operator may need to reproduce a failure
with a local synthetic site. Keep that output private. A container network
mode labeled private does not demonstrate a firewall on outgoing traffic.

### Reproduce the configuration check

Use a short-lived, read-only Cloudflare profile for the site zone and its
account. Supply `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` and
`CLOUDFLARE_API_TOKEN` through the environment. The reader checks the zone,
rate rules, Worker settings, routes, domains, bucket settings and the
production container application. Include read access to Containers. The
version 2 reader requires explicit logging settings and the same immutable
image digest at both reads. Compare `containerImageSha256` with the attested
image from the selected main run. The reader never queries visitor logs.
Use the full expected production SHA from a separate
[deployment check](../RELEASE.md#live-release-proof).

```sh
umask 077
work=$(mktemp -d)
node scripts/provider-readback.mjs --capture "$EXPECTED_SHA" > "$work/observed.json" &&
  node scripts/provider-readback.mjs --verify "$EXPECTED_SHA" "$work/observed.json"
```

The [reader](../scripts/provider-readback.mjs) uses bounded GETs with redirects
disabled and checks an exact policy before emitting any data. Review an
unrecognized rule privately, even if it looks equivalent. Offline verification
checks the contents and expected Worker revision only. It cannot authenticate
a collector, check freshness, confirm routing, measure retention, inspect
log content or test a network firewall. No release gate consumes this file.
For archival R2 evidence use the [separate receipt](v3-share-retention.md#moving-permanent-evidence).

### Observe storage cleanup without reading reports

In a complete Git checkout, choose a fixed public catalog revision and a
UTC cutoff in canonical millisecond format. Keep the same values for both
observations. Give the reader list access to the reports bucket. It
performs at most eight list requests per prefix and reads no object bodies.

```sh
umask 077
node scripts/provider-readback.mjs --inventory "$CATALOG_COMMIT" "$CUTOFF_UTC"
```

Use a time approaching seven days ago. Repeat after that window and a
cleanup opportunity. For each prefix, `throughCutoff` counts objects whose
last modification time is at or before the chosen instant. The two age
counts use the observation start. Report and lease names are paired in
memory. A PDF without a corresponding share or lease is classified as
published only if both its ID and digest occur together in a public
manifest in the revision's history. Earlier manifests without digests
cannot qualify a PDF. Review unmatched counts privately. Keep even the
aggregate private when it could reveal activity at a particular time.

The lists are sequential. Writes during collection can temporarily break
a match. Recheck before drawing conclusions. A falling count shows fewer
objects with those timestamps. It cannot distinguish a deletion from a
rewrite, establish an exact deadline from modification time, or prove
erasure in logs or backups. A separate controlled test must show what an
expired link serves. Temporary PDFs are currently rendered on demand.
See [expiry and cleanup](v3-share-retention.md#storage-and-cleanup).

## December 12, 2026 checks

On **December 12, 2026 at 12:02 Pacific**, the [Pages receipt](https://sitebehavior.org/deployment.json)
and [scanner health](https://scan.sitebehavior.org/api/health) both reported
[`4dc3831c`](https://github.com/iAnonymous3000/site-behavior-lab/commit/4dc3831c3939fd9b9dcfa4f7f6b29723d0cb881b).
The [Pages deployment](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/49018983405)
finished first. The [initial check](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/49019099192)
failed while the scanner still served the previous build. After the
[container deployment](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/49018983379),
the [follow-up check](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/49019595205)
passed the posture, synthetic scan and R2 deletion checks. The deployment
verifier matched both services to the signed artifacts from
[CI](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/49006265580).

Earlier on **December 12, 2026**, [Pages](https://sitebehavior.org/deployment.json)
and [scanner health](https://scan.sitebehavior.org/api/health) both reported
the [v1.0.0 source](https://github.com/iAnonymous3000/site-behavior-lab/tree/v1.0.0).
The scanner reported an available public service with Turnstile, R2 object
storage and a ready SQLite index. The deployment records cover
[Pages](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48973696201)
and the [container](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48973696199).
None of these endpoints reads back the zone rules, bucket policy or log settings.

The dashboard readback on **December 12, 2026, 06:02–06:05 Pacific** showed
Pages tracking `production` with automatic production and preview builds
disabled. Existing previews required Access. The scanner Worker had no Git
repository connected and no cron triggers. This check did not change any
provider setting or submit a scan. See the
[deployment checks](operations.md#production-deployment) before a push.

### Scan admission

The active zone rule `scan-api-rate-limit` covered both
`POST /api/v3/scan` and `POST /api/v3/scan/` on `scan.sitebehavior.org`
and the retired routes. They shared a per-IP counter of ten requests in
ten seconds, with a ten-second block. The [Worker](../cloudflare/container-worker.ts) separately
charges for the number of requested visits and checks Turnstile.

On December 11 at 15:46–15:47 Pacific, after the rule was extended to v3,
ten empty submissions with an unsupported media
type returned 415. The eleventh returned 429 with `Retry-After: 10` and a
matching block event. Preflight and health still returned 204 and 200.
After 13.4 seconds the same invalid request again returned 415. No scan ran.
This sample covers one client and location. [Counters can lag](https://developers.cloudflare.com/waf/rate-limiting-rules/).
The block response lacked an allowed origin, so a browser on the site
could report a connection failure without showing the retry interval.

### Report expiry

On **December 19, 2026, 08:06–08:08 Pacific**, the production bucket
dashboard showed one enabled eight-day deletion rule on each of
`reports/`, `v3/reports/` and `v3/pdfs/`. No deletion rule covered
`v3/corpus/`, `v3/meta/` or `v3/retention/`. The rule without a prefix
aborts unfinished multipart uploads. There were no bucket locks.

Each plain v3 report key in the listing had a matching expiry lease
name and vice versa. All 15 digest keys under the older prefix matched
the changed IDs and digests in the [December 10 examples as corrected](https://github.com/iAnonymous3000/site-behavior-lab/blob/4fcde6e096b17dbaed7cb01bda9ec9f67fa4747c/public/v3/manifest.json).
Those examples rotated out of the active manifest. Their published bytes
remain in Git. The comparison used names from successive dashboard pages.
It did not inspect unlisted reports or establish the contents of each
lease, the time of erasure or the handling of backups.

The following observations describe the **December 12** configuration.
The [application](../lib/v3/storage/blob-store.ts) gives unlisted v3 shares
seven days. The bucket showed enabled eight-day deletion rules on
`reports/`, `v3/reports/` and `v3/pdfs/`. The public development URL and
data access logs were disabled. No custom domain or bucket CORS policy
was configured. [R2 lifecycle deletion is asynchronous](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).
Each object has its own creation time. A PDF can be created later than the
JSON. A failed read after expiry cannot establish when either was erased.

Check [cleanup and recovery](../lib/v3/storage/report-index-retention.ts) separately,
including expiry bookkeeping under `v3/retention/expiring/`. The observed
rules do not establish retention for that prefix. Recheck the live bucket
against the [current v3 policy](v3-share-retention.md#moving-permanent-evidence)
before relying on permanent object storage. This dated observation does
not verify a migration or a later provider configuration. The
[published sample](../public/v3/manifest.json) has a separate publication
and removal process.

### Synthetic share expiry on December 27, 2026

The [operation record](../research/share-expiry-2026-12-27.json) is an
unsigned observation. The report writer, two readers, an in-memory SQLite
index and cleanup ran locally. The Cloudflare R2 object API handled the
blob operations under a fresh isolated test prefix. The second reader had
an empty index. We used an invented report and two short PDF cache markers.
No website was scanned. The production retention setting stayed unchanged.

With a 130-second deadline, both readers served the redacted report
before expiry and withheld it after expiry. The report, completion
record and two markers were still readable from storage at that point.
An explicit cleanup pass deleted all four. Four subsequent reads reported
missing keys and the final listing was empty.

This checks that the application can stop serving data before storage
cleanup. It does not measure the hosted scheduler, a real seven-day
public link, CDN behavior, provider logs, backups or erasure of copies.
The operation record contains no bucket names, object keys or contents.
Use the [operator exercise](v3-share-retention.md#short-expiry-exercise)
to repeat it.

### Logging

At the morning review, the scanner had invocation logging and dashboard persistence on,
with 100% sampling. Traces and Logpush were off. The Worker showed no
export destinations. The active plan listed seven days for Observability,
consistent with the [Workers Logs retention limit](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).
This is a plan window. The review did not measure deletion times, inspect
user traffic or verify account-wide access and downstream copies.

[Invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)
can include the client address and requested path even when a report omits
them. At **12:11 Pacific on December 12, 2026**, the production Worker
dashboard showed **Include Invocation logs** off, matching the
[deployed configuration](https://github.com/iAnonymous3000/site-behavior-lab/blob/4dc3831c3939fd9b9dcfa4f7f6b29723d0cb881b/wrangler.container.jsonc).
Application logs and dashboard persistence remained on. Traces and Logpush
were off and no export destination was listed. This check read the settings
only. It did not inspect traffic or trace a synthetic request through each
log sink. The change does not erase prior records or disable separate
container, network or security logs.

## Recheck after a provider change

1. Compare the effective zone expression, host, methods, normalized paths,
   counter scope, action and duration with the live route. Preserve a private
   readback. Review event evidence before considering any new traffic test.
2. Compare the bucket bound to the running scanner with the enabled
   lifecycle prefixes and public access settings. Use a disposable canary
   to check expiry and eventual removal of JSON and PDF objects separately.
   A general delete canary tests permission to delete, not lifecycle timing.
3. Inspect Worker invocation logs, application and container logs, security
   events and any exports separately. Record who can read them, where copies
   go and when they expire. Use a controlled test request to check for IPs,
   URL paths, report identifiers, tokens and request bodies. Keep the sample
   private. Resolve unexpected collection or retention before making a claim
   in the [privacy notice](../app/privacy/page.tsx).
4. Record the observation time, revision, controls checked and outstanding
   limits here. Keep account identifiers, event IDs and raw logs outside
   this repository. Follow the [deployment checks](operations.md) for any
   change to the running service.

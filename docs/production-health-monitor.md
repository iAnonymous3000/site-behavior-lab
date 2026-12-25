# Detect missed production checks

The [observer](../cloudflare/production-health-worker.mjs) can report a gap in
GitHub Actions even while the site is serving traffic. Its own heartbeat lets
an external receiver detect when Cloudflare stops running it. The worker
shares a hosting provider with the site. A missed heartbeat alone cannot
establish whether the site was available.

The [configuration](../wrangler.production-health.jsonc) defines a separate
Worker with a UTC cron trigger at minutes 4, 19, 34 and 49. There is no HTTP
handler, public route, preview URL, bucket, database, service binding or
GitHub credential. The normal Pages and scanner deployments leave this
Worker alone. This document describes setup. Check actual delivery before
relying on coverage.

## What the alerts mean

Create five private checks with distinct UUIDs at [Healthchecks.io](https://healthchecks.io/docs/configuring_checks/).
Use the same UTC cron expression `4,19,34,49 * * * *` on each. Allow seven minutes
of grace on the observer and 20 minutes on the other checks. That allows
one more 15-minute observation after a pending GitHub run or a refused
GitHub read. A missed observer tick alerts in its own interval. Configure
and test both failure and recovery notifications to the operator.

| Worker secret | What must pass | First response |
| --- | --- | --- |
| `HC_SERVICE` | Pages receipt, scanner readiness, public ingress preflight and corpus statistics | Identify the failing read. Distinguish an HTTP failure from a timeout or malformed response. |
| `HC_PUBLICATION` | Production, Pages and scanner agree on the revision. The status snapshot matches Pages and the v3 manifest. Brave inputs and every v3 site are current. One rotating published report matches its manifest bytes. | Check for a rollout in progress, then compare revisions and source dates. The retired benchmark has no freshness deadline. |
| `HC_SCHEDULE` | Workflow active and the latest scheduled run successful within 45 minutes | Review [scheduled runs](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/production-health.yml?query=event%3Aschedule). Manual runs cannot fill missed intervals. |
| `HC_HOURLY` | Latest hourly run successful within 90 minutes | Check the specific run and which probes ran. A successful conclusion can include deferred probes. |
| `HC_OBSERVER` | Cron arrived on time and the receiver acknowledged all four signals | Inspect Cloudflare cron event status, CPU limits, missing channels and receiver availability before drawing a conclusion about the site. |

Each invocation runs the [same public checks as the CLI](../scripts/check-production-health.mjs).
The nine base GET requests, the conditional branch read below and the
optional report read are anonymous.
Each has a ten-second deadline covering headers and bounded response bodies. The Worker uses a [public fetch path](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public)
even in the site's own zone. It never submits a scan, triggers a workflow
or consumes a scan token. It cannot replace the deployment-linked scan,
report readback and deletion checks.

The observer also checks a rotating public report without relying on a
GitHub run. Each UTC quarter-hour selects one entry in the exact manifest
bound to the Pages status snapshot. The observer checks the decompressed
length and SHA-256 of the public file. It refuses redirects and reports
over 8 MiB, and alerts if verification is unavailable. This proves delivery
of that sample at that time. It cannot verify measurement accuracy or
privileged scan, save and delete operations.

Each observer heartbeat distinguishes the direct service observation
(`observedAt` and `receipts.HC_SERVICE.signal`), the independent readback
(`reportSample`), native GitHub creation times (`nativeDelivery`) and the
four receiver acknowledgements (`receipts`). A failed check can have a
valid acknowledgement. A missing acknowledgement has a null time and fails
the heartbeat. Use the receiver's event history for the heartbeat's own
arrival and test operator notifications separately. The backup signal
described below reports the latest verified posture and deep steps, which
can come from different runs. A backup never clears a native gap.

The CLI and observer check the active v3 store, including its seven-day
limit and uncapped share count. The [production workflow](../.github/workflows/production-health.yml)
also checks a public report against its indexed digest. The synthetic scan
checks that the fresh report names the expected production commit and
scanner version. It compares the saved JSON with that result and checks the
expiry shown on the report page. Both probes read the site and report ID
from the PDF. Older published reports retain their original build identity.

For a manual production check, run `npm run test:smoke:production-v3-synthetic`
from the deployed checkout with `EXPECTED_PRODUCTION_SHA` set to its full
40-character commit ID. The hosted workflow sets this from the production
checkout, which can differ from the revision that started a scheduled run.

The Worker requests eight scheduled runs to limit parsing work. The CLI
requests 24. Both use creation times, so a retry cannot refresh an old run.
If a burst fills the page with recent shallow runs, the hourly evidence may
be inconclusive. A GitHub denial or truncated sample also leaves evidence
unverified. Check the full history before interpreting a gap.

The CLI keeps recent delivery gaps visible after a new run arrives.
Inspect `checks.scheduled.deliveryHistory` for all scheduled runs and
`checks.hourly.deliveryHistory` for deep runs only. `previousIntervalMs`
measures the time between the two latest deliveries in that sample. It is
`null` with fewer than two. `gaps` lists intervals longer than 45 or 90
minutes respectively, newest first, with both run IDs and UTC timestamps.
`sampledRuns` counts matching deliveries and `listingTruncated` indicates
that the schedule query has older results beyond this page.

A failed or pending run counts as a delivery. Its outcome still determines
the current check along with its age. Historical gaps leave the exit code
and alert payloads unchanged. They show when checks were missing, without
establishing whether the site was available between observations.

The [receiver](https://healthchecks.io/docs/http_api/) gets up to five HTTPS
POST requests per invocation. Each group sends a failure signal for failed
or unverified checks, with two exceptions. A pending run or a check left
unverified by a GitHub API 403 or 429 sends a log event if there is no
other problem in the group. If both sources for the production ref are
unavailable after that refusal, the missing revision can wait only if
Pages and the scanner both report the same valid commit. A mismatch,
stale data, a site endpoint error or an overdue workflow still fails its
group immediately.

A log event cannot clear an incident or reset the missing-success timer.
With the schedule above, two consecutive unverified reads leave the check
overdue 20 minutes after the first missed success. Only a fully verified
sample recovers that group. The CLI still reports unverified evidence.
Keep failure emails visible even for the deployment check, which covers
both GitHub availability and real publication problems. A successful heartbeat
means the observation was delivered, even if it recorded an incident.
Unknown UUIDs and rate limits can return HTTP 200. The Worker also requires
the exact acknowledgement body `OK`. Each acknowledgement has a five-second
deadline. Events more than five minutes late are rejected, and retries are
disabled.

## Investigate a PDF 503

Check which read failed. The public probe can use a cached PDF. The
synthetic probe needs a fresh export of an unlisted report. Both fail on
the first unsuccessful PDF read. Neither resubmits a scan to fix a PDF.

| Stage in the job log | What to check |
|---|---|
| `read-quota` | The Worker could not charge the read. Check the quota store. A metered refusal returns 429. |
| `container-forward` | The Worker could not obtain a response from the container. Check forwarding errors and deployment times. |
| `report-load` | The service could not load a verified report. Check the report store and publication state. |
| `renderer-busy` | The local PDF slot was occupied and the waiting place was taken or the five-second wait expired. Check overlapping historical and v3 exports. |
| `renderer` | Check browser availability, startup and render deadlines. Older builds also used this stage for a busy slot. A cached success does not exercise a new render. |
| `unclassified` | No recognized stage arrived. Check provider status and deployment events. Leave the cause open without matching evidence. |

The monitor accepts only known values of `x-sbl-pdf-failure-stage`.
Record the job, attempt, UTC time, status, time to headers and stage.
Keep unlisted IDs, URLs, raw headers and response bodies out of logs and
issues. Preserve the failed attempt even when a later check passes. A
concurrent deployment alone cannot identify the failed operation.

Historical and v3 exports share one local Chromium render slot. One
additional export can wait up to five seconds. A longer wait or a further
request receives an uncached 503 with a ten-second retry delay. Readers
of the same in-flight v3 export share its result. Printable HTML stays
available without a render slot. These limits apply before the monitor
receives an HTTP response. The monitor still fails on the first 503.

## Check a publication alert

First compare the Pages and scanner revisions. Check the manifest and
sample result even if GitHub could not answer. A revision mismatch,
changed sample or stale publication still fails immediately.

The CLI and observer normally read `refs/heads/production` through the
GitHub REST API. Only a 403 or 429 on that ref permits one additional
anonymous [Git ref read](../scripts/production-git-ref.mjs) from the same
public repository. This is a separate transport on the same provider.
It uses [Git smart HTTP](https://git-scm.com/docs/gitprotocol-http#_smart_clients)
and requests no objects. It accepts a complete SHA-1 advertisement up to
256 KiB, with a response date within one minute of the observer's clock
and no positive cache age. The exact production branch must occur once.
Neither `HEAD`, `main` nor a tag can stand in for it.

Inspect `productionRef` in the observer heartbeat or `checks.production`
in the CLI. The recorded source is `rest` or `git` when the read succeeds.
The heartbeat keeps the refused REST status even after a successful Git read.
A 403 alone does not establish rate limiting. The optional
`quotaExhausted` flag records a [remaining REST quota](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
of zero. No raw headers or other branch names go to the receiver.

| Observation | What happens |
| --- | --- |
| Git confirms the branch matches both deployments | The revision check passes. The sample, source dates and other publication checks must still pass. |
| A complete advertisement omits production, or the branch differs from a deployment | Publication fails immediately. Check the promotion and deployments. |
| Git times out, redirects, returns stale data or gives an unreadable or ambiguous response | The revision remains unverified. Inspect `gitReason`. Only matching, valid site revisions with no other failure can wait for grace. |
| GitHub refuses a workflow or schedule read | The Git branch cannot supply that evidence. Check the Actions history and backup probe times separately. |

To compare the branch directly from a trusted checkout, run
`git ls-remote --refs origin refs/heads/production`. Check the full hash
against the public receipts. A later match cannot resolve what happened
during a gap. Keep the missing-success alert enabled.

## Rehearse locally

With the pinned Node version and installed dependencies, run from the repository root.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node --test --test-concurrency=1 \
  .unit-test-dist/lib/production-health-independent.test.js \
  .unit-test-dist/lib/production-health-worker.test.js
```

The integration test builds the actual configuration with Wrangler's dry run,
starts local workerd through Miniflare and intercepts all outbound requests.
It uses temporary UUIDs. It exercises missing, pending, failed and recovered
observations. Local execution cannot measure production CPU usage or prove
that a notification reaches a person.

For a one-time read of the real public endpoints, run
`node scripts/check-production-health.mjs`. Add `--sample-report` to include
the same rotating report read as the observer. This command never contacts
the alert receiver. Exit 0 means all checks passed, 1 means an observed
failure and 2 means pending or incomplete evidence.

## Activate and verify

1. Confirm the account, scope, operator and external receiver before enabling
   the schedule. The five UUIDs allow anyone holding them to forge signals.
   Keep them in a dedicated secret manager. Never use a project management
   key, full URL or an existing scanner secret. Healthchecks receives check
   names, timestamps, classifications, timing and HTTP status where available.
   The observer sends no source bodies, request headers or raw error messages.
2. After deployment authorization, prepare a restricted JSON file outside the
   checkout. Its only keys are the five secret names above. Values are the
   lower-case UUIDs alone. Set `HC_SECRETS_PATH` to its absolute path. Confirm
   the target has no other bindings or routes. Wrangler preserves previous
   secret bindings on updates. Use the reviewed commit and the pinned Wrangler.

   ```sh
   node node_modules/wrangler/bin/wrangler.js deploy \
     --config wrangler.production-health.jsonc \
     --secrets-file "${HC_SECRETS_PATH:?Provide the private JSON file path}"
   ```

3. Remove the temporary secret file. Verify the deployed version, schedule,
   disabled preview and public URLs, and binding names. Confirm two consecutive
   [cron events](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)
   and compare the five received timestamps and outcomes with the CLI. Inspect
   [Workers CPU usage and limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)
   on real payloads. A Free plan allows 10 ms of CPU per cron invocation.
   The December 19, 2026 dashboard window from 16:30 to 16:44 UTC for
   version `d700b0be` contained one invocation. It showed 24 ms CPU
   and 1,630 ms wall time at p99, with no errors. This predates the Git
   read and already exceeds the Free CPU budget. One observation cannot
   estimate a typical or tail cost. Size for the measured workload and
   verify several rotations, including the extra read, before relying on
   a deployment. Inspect CPU limit errors and missing heartbeats together.
4. On isolated test checks, exercise explicit failure, a missed heartbeat and
   recovery. Verify the operator actually receives each notification. Record
   the version, timestamps and outcome without ping URLs or UUIDs. Keep the
   existing monitors until this evidence is complete.

To retire the observer, establish replacement coverage first. Remove the
dedicated trigger, confirm the expected absence alert, then retire the
receiver checks and revoke their secrets. Leave the production workflow and
deployment settings intact.

## Back up missed checks

The [backup scheduler](../cloudflare/production-health-backup.mjs) is a
separate cron-only Worker. It checks GitHub five minutes after each requested
native run, at 12, 27, 42 and 57 minutes past the hour UTC. It can send
one `workflow_dispatch` to Production Health on `main` per tick. The
[configuration](../wrangler.production-backup.jsonc) gives it no public
route, scanner token, storage or access to the five observer receivers.
Both schedulers still depend on GitHub Actions to execute the workflow.

The [coverage check](../scripts/production-health-coverage.mjs) inspects the
latest 24 deliveries and up to eight matching attempts. It verifies the
repository, job, revision, timestamps and individual step results. Posture
includes ingress, availability, the public report and PDF. Deep coverage
also requires the scan, report readback and isolated R2 deletion. The last
successful samples identify their source and run ID. Deployment and manual
checks can avoid duplicate work. Only native schedule events count toward
the original observer's cadence and the release soak. A backup title
identifies a dispatch mode, not proof of who started the Worker. Match the
request receipt to the run ID to attribute a particular tick.

- Wait for active checks, deployments in progress, and deployments at
  different revisions. After 45 minutes at the same revision, a failed
  deployment attempt can trigger a check. The workflow must still verify
  both live surfaces. Unknown or contradictory evidence prevents dispatch.
- A request gives its lane 20 minutes to settle. The observer tolerates
  up to 30 seconds of clock lead during collection and checks event order.
  A deep probe that ran, including a failed or cancelled attempt, suppresses
  another for 55 minutes. A skipped scan cannot renew that cooldown. A shallow run
  alone cannot postpone an overdue deep check.
- The backup requests `backup=posture` or `backup=deep`. It never supplies
  deployment inputs, dispatches to the production branch or retries a POST
  after an uncertain response. The ordinary manual dispatch still runs both
  deep probes. The existing failure issue only closes on verified recovery.

### Enable and verify the backup

1. Create a separate Healthchecks.io check named **Site Behavior Lab backup
   and probe coverage** with cron `12,27,42,57 * * * *` UTC, 20 minutes of
   grace and the existing operator alert integration. Keep all original
   alerts. A missed native schedule can still alert while backup probes pass.
2. Use a dedicated fine-grained GitHub token restricted to
   `iAnonymous3000/site-behavior-lab`, owned by the maintainer. Select only
   [Actions read and write](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
   and GitHub's mandatory read-only metadata. GitHub grants that permission
   across repository workflows. Rotate it before expiry, at most every 90
   days. Never substitute a deployment credential or give it to the observer.
3. From the verified production checkout use the pinned Wrangler and
   `wrangler.production-backup.jsonc`. Supply only `GITHUB_HEALTH_TOKEN` and
   `HC_BACKUP` (the new bare check UUID) as encrypted Worker secrets. Keep
   previews, HTTP routes and logging disabled. Verify the bundle, bindings
   and trigger after deployment. Allow up to 15 minutes for
   [trigger propagation](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
4. Compare two consecutive receiver events with the
   [Actions history](https://github.com/iAnonymous3000/site-behavior-lab/actions/workflows/production-health.yml).
   A request ID proves acceptance only. The next observation must read back
   the completed job and steps. Check the recorded source, attempt and UTC
   completion times. For a local rehearsal include
   `.unit-test-dist/lib/production-health-{coverage,backup}.test.js` in the
   test command above.

A backup signal fails if verified posture is missing within 45 minutes,
deep work is missing within 90 minutes, or a dispatch or credential cannot
be verified. A refused read (403 or 429) sends a log event, allowing the
receiver's absence timer to catch persistent denial. Failure to deliver the
signal leaves the same timer active. An alert identifies a monitoring gap.
Check the independent service signal before concluding the site was down.

To stop the backup, remove its cron trigger and revoke its dedicated token.
Confirm absence detection before retiring only the backup receiver. Leave
the original observer, workflow schedules and deployment checks in place.

# Deploying the Node Scanner on Cloudflare Containers (live Shields)

The Cloudflare-native way to run the full **Node/Playwright scanner**, and therefore
**live, on-demand Shields tried-vs-blocked** scanning, without leaving your Cloudflare
account. It runs the existing [Dockerfile](../Dockerfile) as a Cloudflare Container,
fronted by a Worker, with your existing Cloudflare Pages site as the UI/gallery front door.

For the deployed project use the two tested-artifact workflows below.
The configuration examples further down are for isolated self-hosts.
Check [Containers pricing](https://developers.cloudflare.com/containers/pricing/)
when budgeting for compute and egress.

Before changing the container scheduler, follow the
[state continuity rehearsal](./container-scheduling-migration.md). The
existing Durable Object owns the signing key, quotas and withdrawal state.

## Production deployment from the tested image

Main CI builds and tests the scanner image, exports the Pages site, and
bundles the Worker in its own clean job with lifecycle scripts and
dependency cache restoration disabled. The signer checks that the
download contains just the expected regular file and matches the
tested SHA-256 before attesting it. A separate publisher job receives the tested image
after the build, smoke and supply-chain checks. It checks the image ID,
revision, tree and layers, publishes it, and records its immutable registry
digest. Keep the registry credential in that job. The publisher has no
reason to run the image or build from the checkout.

After the required checks, CI attests the release evidence and package
inventory, the published evidence, the Worker module, the Pages manifest
and the formal verification execution report. After promotion, `Deploy Tested
Container` resolves the exact main CI run for the `production` revision. It
checks provenance and deploys the selected image digest with the attested
Worker module using `--no-bundle`. It rejects PR and fork inputs and stale
production runs. The provider image and live container revision must agree.
The edge independently supplies `workerDeployment` and `workerBundleSha256`
in health. The digest is a deployment setting. Only the artifact check
verifies the module bytes. Require separate deployment readbacks from the
container and Pages workflows and successful deep Production Health.

Cloudflare accepts a deployment before its container rollout finishes. The
readback therefore polls for the exact provider image and live scanner revision
in the same attempt, returning as soon as both match. It allows at most 20 minutes
for convergence, including Cloudflare's documented maximum 15-minute process
drain, and fails without a success receipt if either identity remains wrong or
unavailable. This does not change the rollout strategy or stop running scans to
accelerate deployment. See [Cloudflare's rollout lifecycle](https://developers.cloudflare.com/containers/configuration/rollouts/).

### One-time cutover

1. Store a dedicated Cloudflare API token as the repository Actions secret
   `CLOUDFLARE_CONTAINER_PUBLISH_TOKEN`. Only the publish step of the CI docker
   job reads it. Give it these five permissions: Containers Edit, Cloudchamber
   Edit, Account Settings Read, User Memberships Read, and User Details Read.
   Do not give it Workers Scripts, Pages, or zone permissions. Account
   permissions must select only account `dea2502fea1fef952043925374196ae9`.
   A token with Containers Edit can still change the running container
   application, so this token narrows the publisher's reach but may not close
   it. The first publish under this token shows if the five permissions are
   enough. If that publish is refused, revert on main the change that moved
   the publish step to this token. Then add the one permission that the error
   names, and push the change again. A refused publish deploys nothing.
2. Store a dedicated Cloudflare API token as the secret
   `CLOUDFLARE_CONTAINER_DEPLOY_TOKEN` of the GitHub environment `production`.
   Both deployment jobs use that environment. Pages can use its own token. Until you delete the
   repository Actions secret of the same name, the same value is in both
   places; see "Deploy token behind the production environment" below. Use the
   proven six-permission scope: Containers, Cloudchamber, and Workers Scripts
   Edit; Account Settings Read; User Memberships and User Details Read. Account
   permissions must select only account `dea2502fea1fef952043925374196ae9`; no
   zone permissions. Keep the existing Workers Builds token available until
   cutover succeeds.
3. Push the validated deployment change to main and require CI, registry publication,
   attestation, and production promotion to succeed. A missing token or failed
   push fails CI and blocks promotion. The deployment switch initially stays
   off, so the existing Workers Builds route continues during preparation.
4. Disable the scanner's automatic Workers Builds production deployments and
   ensure no old build remains queued or running. The separate Pages handoff
   below controls its deployment writer; both keep `production` as their branch.
5. Set repository variable `SITE_BEHAVIOR_LAB_PREBUILT_CONTAINER_DEPLOY=1`, then
   dispatch `deploy-container.yml` with `--ref production`. Require provider
   digest readback, exact live revisions, and the deep Production Health result.
   Future production pushes trigger this deployment workflow automatically.

The switch is a deployment pause, not a fallback to rebuilding an unverified
image. If deployment fails, leave production serving the prior image and retry
the same workflow on `production`; it reuses the attested image. Wrangler's
Worker/container update is not transactional, so inspect both identities after
a failure. For a code rollback, revert on main and promote the newly tested
revision through CI; do not rewind `production` or silently select an older tag.
Keep previous known-good image digests during recovery. Re-enabling the old
Workers Builds path requires first disabling this deployer to retain one writer.

PR checks validate the handoff and rejection cases without receiving deployment
credentials. They do not prove registry access or a live rollout. Record those
results and before/after timings only after the cutover above succeeds. No larger
runner or container instance is required; image transfer and registry retention
still consume their normal resources.

### Deploy token behind the production environment

The deploy job of `deploy-container.yml` and the deploy job of
`deploy-pages.yml` name the GitHub environment `production`. No other job names
it. The environment has one branch rule, the branch `production`, and no
required reviewers or wait timer. Its secret `CLOUDFLARE_CONTAINER_DEPLOY_TOKEN`
holds the deploy token. A repository copy can still be available to workflows outside
that environment. Remove the redundant copy after verifying the environment.

Where supported, configure distinct `CLOUDFLARE_PAGES_DEPLOY_TOKEN` for
Pages and `CLOUDFLARE_CONTAINER_READ_TOKEN` for provider readback. Leave
write access out of the read token. Until those environment secrets exist,
both steps retain the shared deployment-token fallback. The isolated
registry publisher uses `CLOUDFLARE_CONTAINER_PUBLISH_TOKEN`.

To move the deploy token behind the environment:

1. Create the environment `production`. Give it one branch rule: the branch
   `production`.
2. Make sure that no deploy or release is running.
3. Roll the deploy token at Cloudflare.
4. Save the new value in the repository secret and in the environment secret
   `CLOUDFLARE_CONTAINER_DEPLOY_TOKEN`.
5. Push the workflow change that names the environment.
6. Require both deploy runs at that commit to succeed, with the Production
   Health run that each requests.
7. Delete the repository secret `CLOUDFLARE_CONTAINER_DEPLOY_TOKEN`.
8. Dispatch `deploy-container.yml` with `--ref production`. Require it to
   succeed, with its Production Health run. For Pages, require the next
   release's Pages deploy, or dispatch `deploy-pages.yml` with `--ref production`
   within one day of its main CI run.

A dispatch on another ref does not reach the environment: the deploy job's
condition skips it. The documentation does not state how a job that the branch
rule refuses appears.

If a deploy job fails after the token moved:

1. If the branch rule refused the job, correct the rule to the branch
   `production`. Then rerun the failed run, or dispatch it with
   `--ref production`.
2. If the token is empty, the container job stops at `test -n` and the Pages
   job stops at its first assertion. Roll the token. Save the new value in each
   place that holds it. Then rerun the failed run.
3. If the token is wrong, the Pages job stops at "Pages provider read failed"
   before any upload. The container job stops at Wrangler's own error. Inspect
   both identities, as above. Then do step 2.
4. For Pages, do this within one day of the main CI run, or use the Pages
   recovery steps below.
5. Revert the workflow change only while the repository secret exists.

## Production Pages deployment from the tested export

`Deploy Tested Pages` uses the existing signed static release manifest. It
resolves the successful main run for the exact promoted SHA, verifies its
attestation, and compares every downloaded file with the signed byte manifest.
Only then does Wrangler upload the static export to the existing Pages project.
There is no build step, artifact substitution, or fallback to unsigned files.
Provider success, the live deployment receipt, corpus index, schema, and a
compiled browser asset must agree before the independent health run is requested.

CI builds the production root URL, scanner origin, and public Turnstile site
key. Changes to those public settings belong in the CI build environment; the
Cloudflare dashboard cannot change constants already compiled into an export.
The static browser checks use an explicit test health response and inert
Turnstile script. They exercise UI contracts without claiming a live scan or
CAPTCHA verification. Independent production health exercises the live service.

For cutover, scope the Pages token to the account's Pages deployment.
If using the compatibility fallback, the shared token also needs Pages Edit. Disable automatic Pages production
deployments and keep previews disabled, then set repository variable
`SITE_BEHAVIOR_LAB_PREBUILT_PAGES_DEPLOY=1`. Do this before the first production
promotion with the new workflow. The project, domain and production branch
remain unchanged. Require both workflow readback and deep Production Health.

The transfer artifact expires after one day; signed manifests and rollout
receipts remain for 90 days. If a gate is missing, duplicated or failed,
check the reported CI run and attempt. Choose **Re-run all jobs** on the
original main CI run and verify that each required job succeeded exactly
once in the new attempt before retrying either deployment.

To redeploy the tested export:

1. Within one day of the main CI run, rerun the failed `Deploy Tested Pages`
   run, or dispatch `deploy-pages.yml` with `--ref production`. Do not dispatch
   it on another ref: its job runs only on `production` and is skipped.
2. If the artifact has expired, rerun the original main CI run for the
   production SHA. Do this only while GitHub still lets you rerun that run. A new
   CI dispatch builds the tip of main, not that SHA. When the rerun is green,
   do step 1 again.
3. If GitHub no longer lets you rerun that run, you cannot redeploy that exact
   SHA. Promote a newer green main revision through CI, as the rollback rule
   above says.

Never rebuild inside the deploy job or claim that newly generated bytes were
previously tested.
To restore native builds, first disable the prebuilt Pages workflow variable,
then re-enable automatic production builds, preserving one deployment writer.
No paid runner upgrade, new project, or extra container capacity is required.

## Does it fit? (verified against Cloudflare docs, 2026-06)

Chromium needs ~2 GB RAM, and the Playwright base image is ~2-3 GB, and **a container
image cannot exceed its instance's disk**. So the small instance types do **not** work:

| instance_type | RAM | disk (= max image size) | usable here? |
|---|---|---|---|
| `lite` | 256 MiB | 2 GB | no (image too big, no RAM) |
| `basic` | 1 GiB | 4 GB | no (RAM too low for Chromium) |
| **`standard-1`** | 4 GiB | 8 GB | minimum |
| **`standard-2`** | 6 GiB | 12 GB | **recommended** |
| `standard-3/4` | 8-12 GiB | 16-20 GB | for high concurrency |

## Architecture

```
visitor ─▶ Cloudflare Pages (sitebehavior.org)         ← UI, gallery, committed corpus
                 │  browser calls NEXT_PUBLIC_..._SCAN_API_BASE
                 ▼
        Worker (Container class)  scan.sitebehavior.org/*
                 ▼  forwards to port 3000
        ScannerContainer = the Dockerfile (Next.js + Playwright Chromium)
          /api/v3/scan  /api/v3/investigate  /api/health
          /v3/reports/:id  /api/v3/reports/:id  /api/v3/reports/:id/pdf
          per-scan connect-time SSRF proxy ─▶ public internet only
                 ▼
        Cloudflare R2  (durable report store, see "Report storage" below)
```

## 1. Enable Workers Paid

Containers require it. Workers & Pages → Plans → Workers Paid.

## 2. Add a container Worker

Use the [front Worker](../cloudflare/container-worker.ts) and its
[configuration](../wrangler.container.jsonc) together. A pass-through
Worker would omit access control, body limits, admission, quotas, receipt
issuance and the handling of retired routes. Use independent names,
bindings, keys, origins and storage for any isolated deployment. Keep the
existing migration history for an established deployment.

`max_instances` is a platform ceiling. With the committed flags off, the Worker
routes through one default `getContainer(env.SCANNER)` singleton so the
process-local queue remains coherent. Restart-safe (durable) jobs, container
sharding, and encrypted scheduled rescans depended on the retired
`POST /api/scan` route or on the private Node routes removed with it, so none
of them runs; the rest of this paragraph and the next describe them as
designed. After durable jobs are live and proven, `SITE_BEHAVIOR_LAB_CONTAINER_SHARDING=1` plus an
exact count from 2 to 3 fans out only durable private activation, abort, and
reconciliation requests. Shard zero
is the default singleton and only shards one/two are named instances, so a count
of 3 consumes exactly this configured ceiling. The authoritative job/status
state and the per-job persisted route remain in the default Durable Object.

Encrypted scheduled rescans are another independent post-durability gate. The
default Durable Object remains their authoritative encrypted store and scheduler;
each due watch is freshly prepared by Node, then routed as a normal durable job.
Keep `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=0` until durable execution is live and
proven. Public watch creation uses the same Turnstile and atomic quota gate as
an ordinary open scan, so the existing browser UI remains self-service. An
optional isolated watch-only second factor is reserved for staging/operator
canaries and hides the public creation capability while configured. It and the
two encryption keys are Worker-only and never part of `ScannerContainer.envVars`; see
[encrypted-watches.md](encrypted-watches.md).
The committed `wrangler.container.watch-staging.jsonc` describes the separate,
temporary open/Turnstile canary topology; it is not a production deployment and
must never share production R2, Durable Object, container, DNS, or credentials.

## 3. Store shares in R2

Container disk is **ephemeral** (it does not survive instance recycling), so the
filesystem report store would lose share links. Use the existing R2 backend instead:

```bash
npm run cf:bucket:create   # creates the site-behavior-lab-reports R2 bucket
```

Set on the scanner (non-secret values can go in the `ScannerContainer` `envVars`;
secrets via `wrangler secret put -c wrangler.container.jsonc`):

```
SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2
SITE_BEHAVIOR_LAB_R2_BUCKET=site-behavior-lab-reports
SITE_BEHAVIOR_LAB_R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID=<r2 token key id>   # secret
SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY=<r2 token secret> # secret
SITE_BEHAVIOR_LAB_R2_PREFIX=reports/
SITE_BEHAVIOR_LAB_SCANNER_EGRESS=cloudflare-containers
# The r2 egress region is auto-recorded only when the platform injects the full
# CLOUDFLARE_REGION/CLOUDFLARE_LOCATION/CLOUDFLARE_COUNTRY_A2 placement tuple;
# an incomplete tuple can trigger a legacy health warning. Set SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION
# only to override it with a value that truthfully names the egress location.
SITE_BEHAVIOR_LAB_ASYNC_SCANS=1                          # no longer read; retired with POST /api/scan
SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=0                    # retired
# Worker secrets only; never forward into the container:
# SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_KEY=<32-byte unpadded base64url>
# SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_PREVIOUS_KEY=<optional prior key>
# SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_ACCESS_TOKEN=<optional staging/operator second factor>
SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1                    # asserted by health + deployed smoke
SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN=<strong secret>     # operator-gated launch (see §6)
```

For v3, use [the retention guide](v3-share-retention.md). `reports/` is
legacy. Keep `v3/corpus/reports/`, `v3/meta/` and the listing checkpoint
`v3/retention/lease-position-v1.json` outside expiring lifecycle rules.
R2 stores bytes. A local SQLite index can disappear with the container.
D1 is an optional, separately configured index. Plan a verified backfill
and rollback before switching a populated deployment.

### Legacy storage migration after a redaction revision

The procedure below applies to older storage formats under `reports/`.
It does not rewrite v3 shares under `v3/reports/`.

Do not deploy a stricter managed-report provenance gate before retained R2
shares have matching public bytes and sidecars. If the stricter reader is
already live, pause promotion and identify every active writer before inventory.
An older save can prune metadata-free objects or introduce a new legacy share.

1. Pause automatic production promotion by setting the repository Actions
   variable `SITE_BEHAVIOR_LAB_PROMOTION_PAUSED=1`. Do not advance
   `production` until the final dry run below is clean.
2. Since `ac24536e` the live scanner writes no new shares under `reports/`.
   If any **older** writer still serves traffic, gate its legacy write routes
   (including `POST /api/scan`) or set a strong temporary
   `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` and verify the restriction.
   Wait for every scan accepted before the gate to finish and stop any
   other writers to this prefix throughout the
   migration. Blocking `POST /api/v3/scan` alone leaves old writers untouched.
3. Determine the exact `SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS` used by the
   legacy writer. Its default was `7`. If that value changed while the retained
   legacy population was being written, stop and establish object-specific
   evidence instead of applying one guessed lifetime to every object.

With promotion and writers still gated, inspect the corpus in the same
maintenance window. The dry run prints each affected ID and its previous
failure. If a published bundle differs, stop. Recover exact bytes for a broken
sidecar or follow the [corrections process](corrections-ledger.md) for changed
evidence. Use `--privacy-replace <report-id>` only for a reviewed eligible v1
privacy correction. Inspect both named bundles before retrying an interruption.

The following apply step is **only for unpublished bundles**. Review the
reported differences and confirm their origin before applying. A new sidecar
attests the current bytes even after a digest mismatch. Keep the receipt of
previous failures, regenerate the derived artifacts and check the result.

```bash
npm run reports:remediate
npm run reports:remediate -- --apply
npm run corpus:stats
npm run reports:manifest
npm run reports:remediate -- --check
git diff --check
```

The apply preserves filenames, embedded report/run/pair identities, and the
committed `createdAt` clock. A schema-r2 v3 report additionally requires its
exact digest-matching v3 sidecar, no-expiry clock, and reviewed producer
normalization; missing, mixed, or self-declared provenance blocks the entire
preflight before any report is written. Do not publish these static changes yet:
the retained R2 plane must pass the corresponding migration below before the
strict v4 code is deployed.

Record the versioned `transitionAudit` from the dry run and compare it with the
apply result. It separately counts page titles withheld, explicit-port fields
removed, and IP-literal fields rejected, and since
`redaction-v4-transition-audit@3` also private-suffix tenant fields generalized,
policy quotes scrubbed of an identifier, and checkable policy claims that the
scrub made uncheckable. Revision `@4` uses the stricter whole-sentence claim
rule. A quote that already failed that rule cannot lose a cross-check from
redaction. Start a fresh dry run after upgrading and retain earlier receipts
under their recorded revision. The seven public privacy counters are unchanged. A final `--check` must
report zero for all six transition counts.

The R2 receipt counts existing digest mismatches in `digestMismatches` and
completed repairs in `digestMismatchesReattested`. Verify the origin of those
differences before authorizing any write. Invalid UTF-8 and object limits
block apply even for expired shares. For `retention-cleanup-pending`, check
`/api/health`, let retention cleanup finish and rerun the dry run. Do not
remove its markers by hand.

The one-off operator Worker is never deployed: it runs through a remote
Wrangler development session bound to the production bucket. `GET /` is
read-only and returns aggregate counts only, including the same versioned
`transitionAudit`. `POST /apply` requires an ephemeral bearer token. Save the
dry-run, apply, and final dry-run JSON receipts and require the apply transition
counts to equal preflight and the final counts to be zero. Pass the historical
max age explicitly (the shown value is the legacy default):

Use a dedicated Bash session with `jq`, an unused loopback port and no
`.dev.vars` override. Keep the receipts outside the checkout. Run this block
first. It waits for the local listener and saves only a preview.

```bash
set -euo pipefail
set +x
umask 077
receipts=$(mktemp -d "${TMPDIR:-/tmp}/sbl-preview.XXXXXXXX")
printf 'Private receipts in %s\n' "$receipts"
cleanup_sbl_preview() {
  if [[ -n "${preview_pid:-}" ]]; then
    kill "$preview_pid" 2>/dev/null || true
    wait "$preview_pid" 2>/dev/null || true
  fi
  rm -f "$receipts/apply.env" "$receipts/auth.header"
}
trap cleanup_sbl_preview EXIT
token=$(openssl rand -hex 32)
printf 'SITE_BEHAVIOR_LAB_R2_REMEDIATION_APPLY_TOKEN=%s\n' "$token" > "$receipts/apply.env"
printf 'Authorization: Bearer %s\n' "$token" > "$receipts/auth.header"
unset token
node node_modules/wrangler/bin/wrangler.js dev --remote -c wrangler.r2-remediation.jsonc \
  --ip 127.0.0.1 --port 8791 --show-interactive-dev-session=false \
  --env-file "$receipts/apply.env" --var "SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS:7" &
preview_pid=$!
endpoint=http://127.0.0.1:8791
curl --silent --show-error --fail-with-body --retry-connrefused --retry 20 --retry-delay 1 \
  --retry-max-time 30 --output "$receipts/preview.json" "$endpoint/"
kill -0 "$preview_pid"
jq -e 'select(.mode=="dry-run" and .ready and .issues==0)' "$receipts/preview.json"
```

**Stop here and review the saved preview.** Check the bucket, inventory,
historical lifetime, proposed rewrites and redaction changes against the
approved migration. Leave published corpus evidence and pinned sidecars
untouched. If anything is unexpected, exit this shell and investigate.
With authorization for the reviewed writes, run this separate block in the
same session. A failed apply can leave partial writes. Keep writers stopped,
retain the receipts and inspect the bucket before trying again.

```bash
kill -0 "$preview_pid"
jq -e '.mode=="dry-run" and .ready and .issues==0 and .rewrites>0' "$receipts/preview.json"
curl --fail-with-body --header "@$receipts/auth.header" --request POST \
  --output "$receipts/apply.json" "$endpoint/apply"
jq -e --slurpfile before "$receipts/preview.json" \
  '.mode=="apply" and .ready and .issues==0 and .applied==$before[0].rewrites
   and .readbacks==.applied and .transitionAudit==$before[0].transitionAudit' "$receipts/apply.json"
curl --fail-with-body --output "$receipts/final.json" "$endpoint/"
jq -e '.mode=="dry-run" and .ready and .issues==0 and .rewrites==0' "$receipts/final.json"
exit
```

If the preview already has zero rewrites and zero issues, keep it as the
read-only receipt and exit. Archive the JSON files privately before temporary
storage is reclaimed.

For a metadata-free report with no sidecar, the planner derives `createdAt` from
the R2 object's original `uploaded` (the R2/HTTP Last-Modified clock) and
computes `expiresAt` using that historical max age. It never derives a clock
from the report payload or the report ID. Partial, malformed, or conflicting
retention fields, an absent/invalid upload clock, a future upload clock, or a
sidecar on a metadata-free report block apply as ambiguous. Already-expired
legacy shares are reported and skipped without parsing or rewriting, so their
lifetime cannot restart.

Apply preflights the complete `reports/` prefix, repeats a full inventory and
object-snapshot barrier before the first write, and runs a complete postflight.
Every required report PUT retains HTTP/storage metadata, is conditioned on its
preflight ETag, and for a legacy object attaches the exact derived retention
clock. The report is always written before the conditionally created/replaced
sidecar. Managed-reader and redaction fixed-point checks run after readback.
These checks detect a missed in-flight write; the write gate is what prevents a
new write in the remaining interval between the barrier and PUTs.

Keep any legacy write gate in place while the compatible revision passes CI.
After the authorized promotion and deployment, verify the live SHA, then
repeat the preview and require `issues: 0` and `rewrites: 0` (expired legacy
objects can still be counted). Only then remove the temporary key. Replace
any container started with that key, because a running process keeps its
original environment. Check health again and confirm a permitted scan
through the public UI or the Production Health synthetic before declaring
public access restored. The synthetic does not test a visitor challenge.

This is a coordinated cutover, not a claim that live R2 is already remediated.
The repository can prove the planner and local corpus path; only the operator
`GET`/`POST /apply`/`GET` receipts against the bound production bucket can prove
the live state. Do not roll back to a v3 writer after v4 objects exist. If the
new deployment fails, keep ingress gated and repair or redeploy a v4-compatible
SHA rather than reopening an old-writer window.

## 4. Deploy

For the reference deployment, use [the tested image
workflow](#production-deployment-from-the-tested-image). Leave automatic
Workers Builds off. Never use the reference project's credentials, domains,
or buckets for a fork.

For an independent deployment, copy the reviewed configuration to a root-level
file such as `wrangler.container.self.jsonc`. Set your own bindings, domains,
image defaults and secrets, keeping the secrets out of Git. Commit the
configuration, check it with
`node scripts/deploy-container.mjs --check --config wrangler.container.self.jsonc`
and deploy it with
`node scripts/deploy-container.mjs --config wrangler.container.self.jsonc`.
The reference production configuration requires the signed image receipt and
tested Worker through [the deployment workflow](#production-deployment-from-the-tested-image).

## 5. Connect Pages to the scanner

For the reference site the `pages` job in [CI](../.github/workflows/ci.yml)
sets `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE` and the public
`NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY`. Promotion ships the
tested export through **Deploy Tested Pages**. Editing the Pages dashboard
cannot change an already compiled bundle.

For a separate site, set the API origin and site key at build time. Allow
the scanner origin in `connect-src` in [public/_headers](../public/_headers)
and set the Worker's `SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN` to the exact UI
origin. Verify `/api/health` and the GPC and Shields controls in the browser.

## 6. Security: the SSRF backstop is weaker here, gate accordingly

The Node scanner's safety centers on the in-app **connect-time proxy**, which resolves,
validates, and pins each public destination IP. Cloudflare Containers now offers
[`enableInternet = false` and outbound interception](https://developers.cloudflare.com/containers/platform-details/outbound-traffic/),
but the scanner proxy deliberately opens raw TCP connections to those pinned public IPs.
Turning off container internet access would block those connections; passing arbitrary
targets through a catch-all Worker fetch could perform a second DNS resolution and defeat
the pin. Do not enable that switch until the proxy architecture has a deployed test proving
both arbitrary public HTTP(S) scans and connect-time IP pinning still work. The current
deployment therefore relies on the in-app proxy plus Chromium's non-proxied-WebRTC block,
not a platform egress firewall. Start **operator-gated**
(keep `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` set, you run the scans): it unlocks live
Shields for building the corpus with no open-abuse surface. Open `POST /api/v3/scan` to the
public only behind **Turnstile + a WAF rate rule**, and only after accepting that the
egress backstop is the in-app proxy alone. That open posture is what sitebehavior.org has
run in production since 2026-06-22; the switch sequence is
[go-live-public-scanner.md](go-live-public-scanner.md).

## 7. Verify

Run the automated production smoke test against the deployed scanner. It checks health
(live Shields advertised, ad-block engine active, Chromium sandbox enabled, durable
storage), runs a real scan and confirms it is stored screenshot-stripped, runs a live
Shields comparison, and confirms a
link-local SSRF target (`169.254.169.254`) is refused. Each scan is one synchronous
`POST /api/v3/scan` request:

Use a gated scanner with approved targets only. For the open public scanner,
follow [the visitor verification steps](go-live-public-scanner.md#verify).

```bash
(
  set -euo pipefail
  set +x
  printf 'Gated scanner access token: ' >&2
  IFS= read -r -s SMOKE_SCAN_ACCESS_TOKEN
  printf '\n' >&2
  export SMOKE_SCAN_ACCESS_TOKEN
  SCAN_BASE_URL='https://<gated-scanner-origin>' SMOKE_EXPECTED_STORAGE=r2 \
    npm run test:smoke:scanner
)
```

R2 is the smoke default. A self-host intentionally using a filesystem store must
set `SMOKE_EXPECTED_STORAGE=filesystem`; that checks the configured backend but
cannot prove the host volume survives replacement.

The default Shields targets are an ordered candidate list of independently
hosted sites (`https://www.iana.org/`, then `https://www.w3.org/`): a
sitebehavior.org outage cannot block promotion of its own repair, and no single
third party's outage or bot wall can block every promotion either. A later
candidate runs after a failed visit or when the requested Standard visit loaded
but the scanner withheld the comparison. The warning describes observed gaps
without logging final URLs. At least one candidate must return the requested
comparison and a usable diff with the engine active. A missing visit or an
inactive engine still fails immediately. Point `SMOKE_SHIELDS_URL` (space-separated
list) at a tracker-heavy site to also eyeball non-zero engine-blocked and
baseline filter-match counts. A quick manual check of the same essentials:

```bash
curl -s https://scan.sitebehavior.org/api/health | jq '{capabilities, chromiumSandbox: .checks.chromiumSandbox}'
# expect chromiumSandbox: "enabled" plus singleScan/Shields/savedReports capabilities
```

### Production synthetic (active)

Every delivered production-health run calls the distinct public
`/api/health/public-ingress` preflight first. The Worker submits a deliberately
invalid response token directly to the exact Cloudflare Siteverify origin and
requires the valid-secret `invalid-input-response` result, then performs a
non-consuming `public`-scope peek against the Durable Object quota ledger. The
response explicitly records that no CAPTCHA was solved, no visitor scan was
submitted, no quota was consumed, and the monitor bypass was not used. This is
stronger than configuration-only health, but it is not an end-to-end visitor
scan; keep the manual browser challenge check in the go-live runbook.

The public readiness check bounds each minute to 256 groups of 64 clients.
The quota Durable Object assigns a client to a group using HMAC-SHA-256
over the minute and the client hash. The random key stays in its SQLite
store. A full group can still deny an unrelated client for that minute.
The first upgrade finishes an already charged minute under the old rule.
Keep this storage through a migration. Deleting it also discards active
charges. The receipt issuer uses a separate signing key.

The reference deployment has this lane active. For a fresh deployment or a
credential rotation, configure one new random value in both control planes only
after the commit containing the lane is live on the `production` branch. The
Cloudflare secret stays in the front Worker and bypasses Turnstile only for the
monitor's authenticated `POST /api/v3/scan`; the GitHub secret is disclosed only to
the hourly workflow step.

```bash
SBL_MONITOR_TOKEN="$(openssl rand -hex 32)"
printf '%s' "$SBL_MONITOR_TOKEN" | npx wrangler secret put \
  -c wrangler.container.jsonc SITE_BEHAVIOR_LAB_SYNTHETIC_MONITOR_TOKEN
printf '%s' "$SBL_MONITOR_TOKEN" | gh secret set PRODUCTION_SYNTHETIC_MONITOR_TOKEN
gh variable set PRODUCTION_SYNTHETIC_MONITOR_REQUIRED --body 1
unset SBL_MONITOR_TOKEN

# Immediate receipt; the manual dispatch runs the synthetic as well as posture checks.
gh workflow run production-health.yml --ref main
```

The hourly operator probe uses the [fixed v3 targets](../lib/production-synthetic.ts).
It checks CORS and the synchronous scan, compares the returned report with
the saved JSON at `/api/v3/reports/:id`, then reads `/v3/reports/:id` and
checks the PDF. The unlisted share has the ordinary seven-day deadline.
The public checks separately verify the deployed corpus counts, anonymous
investigation egress, public issuer key, investigation admission on an
unsupported content type, and the MCP tool catalogue without starting an
investigation. The synthetic never
deletes that report and does not replace the separately authenticated delete
canary. The workflow
requests four best-effort checks per hour, runs this synthetic on the hourly `:07`
schedule, and maintains one canonical failure issue. For an actual
detection-latency SLA, have an independent scheduler send the `production-health`
repository dispatch; GitHub cron delivery can be delayed.

### External controls the synthetic does not prove

Keep these as four separate operator receipts; neither `/api/health` nor the
active scan/write/read/render synthetic can attest them:

Use the [provider recheck](provider-review.md#recheck-after-a-provider-change)
for the effective WAF rule. The historical WAF producer checks retired
routes. See the [evidence guide](operator-evidence-capture.md) for
log-retention, egress and staging-teardown evidence.
Where a release contract asks for a human attestation, it binds their
digests; it does not replace the underlying receipts.

1. Verify that the Cloudflare WAF ceiling covers both `POST /api/v3/scan` and
   `POST /api/v3/investigate`, sits above each stricter in-app quota, and has a
   bounded proof that it rejects traffic at the intended boundary.
2. Check the [scanner logging readback](provider-review.md#reproduce-the-configuration-check)
   against the attested image. The Worker retains application diagnostics.
   Automatic invocation logs and the separate container log stream should be
   off. Do not enable request or container logging to fill an evidence gap.
   Verify the effective Worker/container log-retention window and execute one
   bounded query that can diagnose a failed health or synthetic run without
   retaining report evidence or target details beyond the documented policy.
3. Keep the repo's R2 delete-canary Worker independently credentialed and the
   production-health gate required. It accepts no caller-selected object key,
   uses only `health/r2-delete-canary/`, and requires its own bearer token. Its
   write/read/**delete** transaction must prove the exact object is absent after
   deletion. Do not reuse a scanner, synthetic, staging, Turnstile, durable-job,
   watch, or R2 API credential for the invocation token.
4. Establish a platform-compatible independent egress backstop that preserves the
   scanner's connect-time IP pinning, or keep the absence explicitly accepted and
   reviewed. Cloudflare Containers internet-disable/interception is not a drop-in
   control for the current raw-TCP proxy path.

The 2026-07-29 receipts describe the routes and infrastructure in use then. The deployment
proved the combined WAF ceiling on both `POST /api/scan` and
`GET /api/scan/admission` at ten requests per ten seconds per IP with a
ten-second block. For each route, the eleventh bounded invalid request received
`429` plus `Retry-After: 10`, Security Events matched
`scan-api-rate-limit` to the exact method and path, and the ordinary application
`400` returned after the block expired. Both routes have since been retired. Receipt 1
remains open for the v3 routes until both have current evidence.

A bounded seven-day Workers
Observability dashboard query returned 80 visible `/api/health` matches spanning
dashboard timestamps `2026-07-22 18:23` through `2026-07-29 11:25`; a separate
`/reports/` query returned eight visible matches spanning `2026-07-22 13:04`
through `2026-07-29 11:42`, all with report identifiers redacted. The required
delete canary receipt is recorded below. These point-in-time receipts are not
committed as canonical evidence; re-capture them before relying on them.
Release 1.0 removed the `waf-ceilings` gate on 2026-11-11. Commit
`2bffb6d1` removed the hosted WAF capture. The
`log-retention` release gate was removed the same day: release 1.0 does not re-verify log
retention, and the configured retention window is what exists. The independent
egress backstop remains operator work, and its `egress-backstop` release gate was
removed as well: release 1.0 verifies no egress boundary independent
of the application guard. See
[`v1-release-qualification.md`](v1-release-qualification.md).

### Activate the dedicated R2 delete canary

The repository includes the bounded implementation, tests, production-health
lane, and [`wrangler.r2-delete-canary.jsonc`](../wrangler.r2-delete-canary.jsonc).
The reference deployment's R2 delete canary is active and required as of
2026-07-29: the direct smoke and
[Production Health run 30483261603](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/30483261603)
both passed the write/read/delete/absence contract, and the required gate is
enabled. For any fresh deployment, the source is only code-ready: do not claim
deletion coverage until the dedicated Worker is deployed, its independent
credential and exact HTTPS origin are configured, and both readbacks pass.
The Worker binding reaches the production reports bucket, but its request surface
accepts no object key and its implementation can touch only the fixed health
prefix; it never operates under `reports/`.

Deploy it fail-closed first. With no secret installed, every request is
unauthorized. Then generate and install one distinct token. Capture the exact
credential-free HTTPS origin printed by Wrangler; do not place `/run`, a query,
credentials, or a fragment in the configured origin:

```bash
set -euo pipefail
umask 077
R2_DELETE_CANARY_TOKEN_FILE="$(mktemp)"
export R2_DELETE_CANARY_TOKEN_FILE
openssl rand -hex 32 > "$R2_DELETE_CANARY_TOKEN_FILE"

npx wrangler deploy -c wrangler.r2-delete-canary.jsonc
npx wrangler secret put SITE_BEHAVIOR_LAB_R2_DELETE_CANARY_TOKEN \
  -c wrangler.r2-delete-canary.jsonc < "$R2_DELETE_CANARY_TOKEN_FILE"

# Set this to the exact origin emitted by the deploy, for example the dedicated
# workers.dev origin. It must be this canary Worker, never the scanner origin.
R2_DELETE_CANARY_ORIGIN=https://<dedicated-delete-canary-origin>
export R2_DELETE_CANARY_ORIGIN
```

First prove the deployed Worker directly through the same strict client used by
production health. A pass requires authenticated `POST /run`, a create-only write
beneath `health/r2-delete-canary/`, exact marker readback, deletion, and a final
absence readback:

```bash
PRODUCTION_R2_DELETE_CANARY_URL="$R2_DELETE_CANARY_ORIGIN" \
PRODUCTION_R2_DELETE_CANARY_TOKEN="$(tr -d '\r\n' < "$R2_DELETE_CANARY_TOKEN_FILE")" \
node scripts/smoke-production-r2-delete.mjs
```

Only after that direct receipt passes, configure both GitHub values. Only then make credential loss fail loudly
by setting the gate required. Production health
intentionally fails when the gate, URL, or token is absent:

```bash
gh secret set PRODUCTION_R2_DELETE_CANARY_TOKEN \
  < "$R2_DELETE_CANARY_TOKEN_FILE"
gh variable set PRODUCTION_R2_DELETE_CANARY_URL \
  --body "$R2_DELETE_CANARY_ORIGIN"
gh variable set PRODUCTION_R2_DELETE_CANARY_REQUIRED --body 1

gh workflow run production-health.yml --ref main
```

Read back that dispatched run and require the step **Run isolated production R2
write/read/delete canary** to pass with the summary `one isolated health object,
absence verified`. Then remove the temporary local token file:

```bash
rm -f "$R2_DELETE_CANARY_TOKEN_FILE"
unset R2_DELETE_CANARY_TOKEN_FILE R2_DELETE_CANARY_ORIGIN
```

The application records a durable, content-free debt marker before each expiry
or count-pruning delete and clears it only after physical deletion succeeds.
`/api/health` degrades while any marker or bounded-maintenance continuation
remains. Report publication is refused only for a marker that was already
outstanding when the publication's own prune pass began and that the pass did
not retry: a delete that failed earlier and is still unconfirmed. A marker
another container writes during the pass is its delete in flight, and a pass
that only hit its per-pass delete cap deleted everything it attempted, so
neither refuses a finished scan. Expired reads stay `404` and never
become readable merely because deletion failed. To prevent public health polling
from amplifying signed R2 work, concurrent checks share one process-local probe;
successful retention state is reused for at most 30 seconds and failed state for
at most five seconds. `retentionCheckedAt` and `retentionCheckMaxAgeMs` disclose
that freshness. Publication never uses this cache and always preflights retention
directly. Configure an independent [R2 lifecycle backstop](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
for each of `reports/`, `v3/reports/` and `v3/pdfs/`. Each prefix needs
exactly one enabled age-based deletion rule at eight days or later. No
other enabled deletion rule may overlap it, including child, ancestor or
bucket-wide rules. Keep `v3/corpus/`, `v3/meta/` and `v3/retention/` free
of deletion rules. The extra day gives the application time to delete
expiring bundles and provenance together. Provider rules cannot demonstrate
that application deletion works.

Inspect the current rules first. Obtain approval for each mutation. Add
only missing rules for the intended bucket, resolve overlaps and read the
rules back. Never shorten the backstop to the seven-day application TTL.

The read-only command below checks the bucket `site-behavior-lab-reports`
in the configured account. Set `CLOUDFLARE_API_TOKEN` with read access and
`CLOUDFLARE_ACCOUNT_ID` in the environment. After installing the locked
dependencies, run from the project root and choose a new private output path.

```bash
npm run ops:r2-lifecycle -- new-receipt.json
```

Omit the filename for a console check. The launcher builds the canonical
serializer first. The API reader bounds response size and time, refuses
redirects and writes exclusively to a new path. Use `--from-wrangler`
before the filename only for a local Wrangler session. The CLI renders
dates at day precision. Prefer the API for the original rules.

Version 3 receipts embed the exact source bytes and bind `ok` and
`violations` to the combined policy. `observedReportsDeletionRules`
describes the legacy prefix. Version 2 receipts judge only `reports/`.
Recheck all prefixes before relying on an older result. The command can
save a failing receipt and exits nonzero on a violation. Check the exit
status. Production health reports the application TTL only. Keep a new
receipt after every change. Release 1.0 removed the lifecycle gate on
November 11, 2026.

The hosted readback described next cannot run today:
`.github/workflows/r2-lifecycle-evidence.yml` was removed in commit `2bffb6d1`
and has not been restored. The local command above still works.

For a hosted readback, do not run the local command and then submit its hash
to Actions. Create the protected `release-evidence` environment, configure its
`CLOUDFLARE_ACCOUNT_ID` variable and scoped read-only
`CLOUDFLARE_R2_LIFECYCLE_READ_TOKEN` secret, then dispatch
`.github/workflows/r2-lifecycle-evidence.yml` from `main` (that workflow was
removed in commit `2bffb6d1`, so this step cannot run until it is restored). Its fixed
GitHub-hosted job calls the API producer directly and uploads exactly
`receipt.json` as
`site-behavior-r2-lifecycle-evidence-<run-id>-<run-attempt>`. The research
programme's contract still has a lifecycle gate: there, the hosted
provenance archive must authenticate that exact run, job, artifact digest, and
receipt before the gate can pass.

For rollback or teardown, disable the required contract before removing either
half of its configuration, then remove the GitHub URL/token and delete only the
dedicated Worker. Never delete or rename the production reports bucket as part of
this rollback:

```bash
gh variable set PRODUCTION_R2_DELETE_CANARY_REQUIRED --body 0
gh variable delete PRODUCTION_R2_DELETE_CANARY_URL
gh secret delete PRODUCTION_R2_DELETE_CANARY_TOKEN
npx wrangler delete site-behavior-lab-r2-delete-canary --force \
  -c wrangler.r2-delete-canary.jsonc
```

Confirm the captured canary origin is unreachable, the exact Worker is absent,
production scanner health remains green on its expected SHA, and the last
successful canary receipt showed absence after deletion. If the final canary
failed after creating an object, investigate and remove only its exact fixed-prefix
health object before considering teardown complete.

## 8. Retired deployment procedures

The former v2/r2 producer and shadow rollout applied to `POST /api/scan`.
That endpoint returns `410`. The historical
[procedures and receipts](https://github.com/iAnonymous3000/site-behavior-lab/blob/fb8164fade7375722615aab55b410220032347b6/docs/deploy-cloudflare-containers.md#8-verify-private-v2r2-shadows-before-the-schema-alias-flip)
remain available for interpreting old evidence. V3 does not need an alias
flip or shadow rollout. Its consent probe runs inside a visit, so a
separate `consentComparison` capability remains `false`.

## Cost

Measure container runtime, CPU, memory, egress, storage operations and any
PDF offload separately. Scheduled health traffic can keep an instance
awake. A configured instance ceiling alone cannot predict the bill.

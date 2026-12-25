# Go live: opening the public Shields scanner

> **Workflow scope.** The [staging archive](operator-evidence-capture.md#toolchain-comparisons) covers toolchain comparisons only. Durable archive profiles are unavailable. The durable workflows `durable-soak-exercises.yml` and `durable-soak-monitor.yml` were removed in commit `2bffb6d1`.

> **Current service.** The public scanner at `scan.sitebehavior.org` accepts
> `POST /api/v3/scan` and `POST /api/v3/investigate` behind Turnstile and
> shared admission limits. The original June 22, 2026 opening and July 29
> rate-limit review covered the retired paths. Check both current routes
> against the deployed WAF configuration before making a coverage claim.

Follow [the Containers deployment guide](deploy-cloudflare-containers.md).
The [front Worker](../cloudflare/container-worker.ts) applies the
[admission gate](../lib/edge-scan-gate.ts) before launching Chromium.
The scanner connects through a DNS-pinning proxy. The outer WAF limit,
an attempt budget, Turnstile and the atomic admission quota constrain
different kinds of load.

For a live deployment, use the [current steps](#open-it-to-the-public)
and [verification procedure](#verify). The sections on restart-safe jobs,
sharding and encrypted scheduled rescans document the retired design.

## Gating model

The Worker checks the content type and charges a shared attempt budget
before parsing the JSON body or contacting Siteverify. `POST /api/v3/scan`
and `POST /api/v3/investigate` share a rolling allowance of ten attempts
per ten seconds per client. Invalid JSON counts. The Worker returns `429`
with `Retry-After` for a refused attempt or `503` if storage is unavailable.
This budget is separate from the quota for browser visits. Preflight and
retired paths consume neither. The old `POST /api/scan` and
`GET /api/scan/admission` return `410`.

Only Cloudflare's client-IP header selects an attempt identity, which is hashed
before storage. At most 5,000 admitted-attempt rows remain; expired rows are
removed on the next charge, and rejected identities create no rows. This adds
SQLite operations to the existing Durable Object, with no new service or
container. It is not a zero-cost claim or a bound on requests arriving at the
Worker itself. WAF remains the outer abuse filter, and its provider evidence
must still be qualified separately; the atomic limit does not turn a failed
WAF capture into a passing receipt.

The front Worker chooses one of three postures from its config:

| Posture | Config | Behavior |
|---|---|---|
| **Gated** | `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` secret set | Only callers with the token can scan. |
| **Public** | no token + `SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS=1` + `TURNSTILE_SECRET_KEY` | Anyone can scan; Turnstile **and** the atomic per-client quota are enforced. |
| **Refused** | no token + not opened | Live submissions return `503`, an unconfigured scanner is never silently world-open. |
| **Refused (fail-closed)** | open, but no `TURNSTILE_SECRET_KEY` and no waiver | Live submissions return `503`. The operator must set `SITE_BEHAVIOR_LAB_ACCEPT_NO_TURNSTILE_RISK=1` to consciously waive human verification and rely on atomic quota + WAF controls alone. |

## Pre-flight

1. Confirm the gated scanner is healthy and reachable:

   Inject the access token from a secret manager, or enter it silently in a
   disposable subshell so it never reaches command arguments or shell history:

   ```bash
   (
   set -euo pipefail
   cleanup_scanner_smoke_token() {
     unset SMOKE_SCAN_ACCESS_TOKEN
   }
   trap cleanup_scanner_smoke_token EXIT
   printf 'Gated scanner access token: ' >&2
   IFS= read -r -s SMOKE_SCAN_ACCESS_TOKEN; printf '\n' >&2
   export SMOKE_SCAN_ACCESS_TOKEN
   SCAN_BASE_URL='https://<scanner-domain>' npm run test:smoke:scanner
   )
   ```

2. Confirm `GET /api/health` returns `ok: true` and advertises the Shields
   comparison capability.

## Durable-job ship gate (committed off)

> **No longer runs.** Restart-safe (durable) jobs belonged to the retired
> `POST /api/scan` route and its private Node routes, so none can be admitted
> or executed, even with `SITE_BEHAVIOR_LAB_DURABLE_JOBS=1`. This section
> describes the rollout as it was designed.

The production config deliberately keeps `SITE_BEHAVIOR_LAB_DURABLE_JOBS=0`.
Do not flip it merely because the unit suite is green. Durable execution adds an
encrypted Durable Object queue and scheduled, fenced lease recovery; it requires
both edge and Node prerequisites plus two live failure canaries on a gated
staging deployment.

The committed production coordinator origin is
`SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL=https://scan.sitebehavior.org`,
but it is inert while the production gate remains off. The container also keeps
reports recoverable for the full 75-minute job window with
`SITE_BEHAVIOR_LAB_REPORT_MIN_SURVIVAL_MS=4500000`. Do **not** install production
durable credentials as the first rollout step. The canaries below use separately
generated staging-only values and the staging config. For either environment, the
encryption key must be canonical unpadded base64url for exactly 32 random bytes,
and the internal coordinator token must be a different random value:

```bash
# Generate a canonical 32-byte encryption-key value. Paste it only into the
# environment-specific secret prompt in the ordered procedure below.
node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'

# Generate a different value for that environment's private coordinator channel.
node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
```

`SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY` is Worker-only and must never enter the
container environment. Only the separate internal token and non-secret
coordinator origin are forwarded. Node health may report `node-ready` after it
has R2, public-r2, internal-token, and coordinator readiness; only the front
Worker may upgrade that to `checks.durableJobs.readiness: "ready"` after it also
verifies the encryption key and Durable Object side.

### Historical replay canaries

The current scanner returns 410 on `POST /api/scan`. The command below cannot
complete against it. Keep this procedure with the durable activation
requirements and past receipts. Do not run it as a check of the v3 scanner.

The original procedure used a temporary **access-token-gated staging deployment**,
separate from the public scanner. A safe staging-only fault hook must
advertise this health extension:

```json
{
  "checks": {
    "durableJobs": {
      "requested": true,
      "enabled": true,
      "readiness": "ready",
      "coordinatorOrigin": "https://scan-staging.sitebehavior.org",
      "faultInjection": {
        "environment": "staging",
        "enabled": true,
        "modes": ["lease-expiry", "lost-resolve"],
        "modeHeaderName": "x-staging-fault-mode",
        "tokenHeaderName": "x-staging-fault-token",
        "minimumNoPollMs": 240000,
        "attemptEvidence": true,
        "completionBeforeStatusRequestEvidence": true,
        "wholeOriginAccessGate": true
      }
    }
  }
}
```

### Isolated scanner staging

For [v3 toolchain comparisons](toolchain-epoch.md#3-exact-build-staging-ab),
check [cleanup and signing access](operator-evidence-capture.md#toolchain-comparisons)
before creating anything. Provision the scanner once for both exact builds.
Leave the watch resources and runner absent.

The repository's staging scaffold is
[`wrangler.container.staging.jsonc`](../wrangler.container.staging.jsonc). It is
fail-closed and deliberately separate from production:

- Worker `site-behavior-lab-scanner-staging` serves one
  [Worker route](https://developers.cloudflare.com/workers/configuration/routing/routes/),
  `scan-staging.sitebehavior.org/*` in the `sitebehavior.org` zone.
  Keep `workers_dev` and `preview_urls` disabled. The scan-access token gates
  health, reports, assets and scan requests before they reach the Durable
  Object. Private coordinator callbacks authenticate separately.
- The staging container application has its own name and a one-instance ceiling.
  The source binding/class remain `SCANNER`/`ScannerContainer`, but Cloudflare
  keys that Durable Object namespace to the distinct staging Worker script, so
  its SQLite state is separate from production.
- The config selects the dedicated `site-behavior-lab-reports-staging` bucket,
  disables unauthenticated scans, and enables durable jobs plus the staging-only
  replay hook. Prepare the isolated storage, DNS record and private secrets
  file before deploying.

Before the first Cloudflare mutation, pin the reviewed source revision, require
a completely clean worktree (including staged and untracked files), and verify
that the deployment wrapper can inject that revision. Do not create a bucket,
token, secret, or draft Worker if this gate fails:

```bash
set -euo pipefail
DURABLE_REPLAY_EXPECTED_SHA="$(git rev-parse HEAD)"
export DURABLE_REPLAY_EXPECTED_SHA
test -z "$(git status --porcelain --untracked-files=all)"
npm run cf:container:staging:verify
```

Immediately before provisioning, run a same-session collision preflight. It
must prove that the exact Worker returns Cloudflare's absent-script code 10007,
the app and bucket names are absent, and DNS has no A, AAAA, or CNAME answer.
Require the two specific absence codes below. Stop on any other API error,
DNS failure or incomplete inventory. Before provisioning, check the
[teardown inventory limits](operator-evidence-capture.md) against the account
and the planned deployments. Allow at most 10 zones, 20 Worker scripts and
20 versions per staging Worker.

```bash
set -euo pipefail
STAGING_PREFLIGHT_DIR="$(mktemp -d)"
export STAGING_PREFLIGHT_DIR

if npx wrangler deployments list --name site-behavior-lab-scanner-staging \
  --json -c wrangler.container.staging.jsonc \
  > "$STAGING_PREFLIGHT_DIR/worker.json" 2> "$STAGING_PREFLIGHT_DIR/worker.err"; then
  echo "Refusing to adopt an existing staging Worker." >&2
  exit 1
fi
grep -q '10007' "$STAGING_PREFLIGHT_DIR/worker.err"

if npx wrangler r2 bucket info site-behavior-lab-reports-staging --json \
  -c wrangler.container.staging.jsonc \
  > "$STAGING_PREFLIGHT_DIR/bucket.json" 2> "$STAGING_PREFLIGHT_DIR/bucket.err"; then
  echo "Refusing to adopt an existing staging bucket." >&2
  exit 1
fi
grep -q '10006' "$STAGING_PREFLIGHT_DIR/bucket.err"

for record_type in A AAAA CNAME; do
  dns_reply="$(dig +noall +comments scan-staging.sitebehavior.org "$record_type")"
  grep -Eq 'status: (NOERROR|NXDOMAIN),' <<< "$dns_reply"
  grep -Eq 'ANSWER: 0,' <<< "$dns_reply"
done
```

The repository currently locks Wrangler 4.173.0. Do not treat
`wrangler containers list --json` as an account-wide absence proof: its
machine-readable help surface exposes `--per-page` but no page/cursor argument,
and cursor completion must be reverified whenever Wrangler changes. In the
Cloudflare Containers dashboard (or a demonstrably fully paginated API client),
search the complete account-wide application list and confirm that
`site-behavior-lab-scanner-staging-container` is absent. Capture that full-list
receipt; a page-one CLI result is not an absence proof.

Before provisioning, verify that the reviewed account owns the active full
`sitebehavior.org` zone. Match the zone ID and verify active Universal SSL
coverage for `*.sitebehavior.org` and the
[scoped cleanup permissions](operator-evidence-capture.md#configure-the-protected-hosted-adapter).
The deployer needs **Zone Read** and **Workers Routes Write** on the exact
zone for routing. Give the DNS provisioner **DNS Write** on that zone.
Do not create a scanner custom domain or a dedicated certificate pack.
Leave the shared wildcard certificate untouched.

Read the complete zone DNS and Worker route inventories and all account
Worker custom domains. Require no record at the staging name, no matching
custom domain, no certificate listing the staging hostname explicitly,
no overlapping route (including wildcards,
path-specific routes and bypasses), and no other route to the staging Worker
in any account zone. Check that the scanner writer name below is unused.
Budget for both builds and all retained objects. The sealed manifest allows
at most 180 R2 keys and 20 DNS records across both staging names. The
48 KiB size limit usually comes first. In the scanner fixture it fits 140
objects, or 70 saved v3 reports including retention records. Metadata and
other resources can lower this limit. Use a fresh deployment for each pair
of captures.

Create the bucket. Use the independent R2 reader to verify the account,
name, default jurisdiction, creation time and empty object list against
this session before replacing the new bucket's lifecycle rules. Stop if
creation fails, the identity is uncertain or Wrangler warns about a Data Catalog.

```bash
set -euo pipefail
npx wrangler r2 bucket create site-behavior-lab-reports-staging \
  -c wrangler.container.staging.jsonc
```

Apply the [one-day whole-bucket policy](../scripts/staging-scanner-r2-lifecycle.json)
immediately after confirming the new bucket. The teardown adapter requires
exactly one rule with an explicit empty prefix.

```bash
npx wrangler r2 bucket lifecycle set site-behavior-lab-reports-staging \
  --file scripts/staging-scanner-r2-lifecycle.json -c wrangler.container.staging.jsonc
npx wrangler r2 bucket lifecycle list site-behavior-lab-reports-staging \
  -c wrangler.container.staging.jsonc
```

Before issuing the writer credential, verify the provider's lifecycle GET
response against the policy. Both object expiry and multipart abort must
cover the whole bucket at 86,400 seconds. An omitted `storageClassTransitions`
is equivalent to an empty array. Stop on any other difference.

Create a dedicated R2 **account** token named
`durable-replay-staging-only-authority`. Verify its single allow policy grants
only **Workers R2 Storage Bucket Item Write**
(`2efd5506f9c8494dacb1fa10a3e7d5b6`) on the default-jurisdiction bucket
`site-behavior-lab-reports-staging`. Record only its token ID in the
activation receipt. Use that token's access key and secret for the staging
Worker. Never reuse production credentials.

Prepare one private JSON file outside both checkouts. Set
`STAGING_SECRETS_FILE` to its absolute path. Use a regular file you own,
mode `0600`, with no links and a `.json` extension. Keep it under 32 KiB.
Use exactly the seven string keys in
[`secrets.required`](../wrangler.container.staging.jsonc).

- Generate fresh scan, internal and fault tokens of 32–4096 printable ASCII
  characters each, without whitespace. Use independent random values for
  all credentials. Generate the durable jobs key from 32 random bytes and
  encode it as unpadded base64url.
- Use `https://<account-id>.r2.cloudflarestorage.com` for the reviewed
  account. Supply the 32-character access key ID and 64-character secret
  access key from the isolated writer, both in lowercase hexadecimal.

Do not run `wrangler secret put` against an absent scanner. It can create
an empty Worker without the Durable Object namespace required for cleanup.
The deployer passes the seven bindings together with the Worker code using
[Wrangler’s deploy option](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy).
Use the same file for both builds. Store it only for this session and remove
it when the comparison and cleanup are complete.
Provide the scoped deployer token through `CLOUDFLARE_API_TOKEN` in the
private operator process. The wrapper pins the account, ignores project
dotenv files and excludes Worker name and API endpoint overrides.

Immediately before the first deployment, repeat the collision checks for the
hostname and routes. Create **one proxied AAAA** record for
`scan-staging.sitebehavior.org` with content `100::` and automatic TTL
(`ttl: 1`). This [discard address](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/)
keeps traffic from falling through to a real origin if the route disappears.
Verify the exact record through the provider API and keep its ID privately.
Do not point it at production or at a workers.dev hostname.

For a comparison, repeat the complete inventory before the second deployment. Require the
same record and the first deployment's exact route ID, pattern and script,
with no other matching route. Stop on drift. Set
`DURABLE_REPLAY_EXPECTED_SHA` to the reviewed SHA for the build about to
deploy. Run this sequence once per clean checkout.

```bash
test "$(git rev-parse HEAD)" = "$DURABLE_REPLAY_EXPECTED_SHA"
test -z "$(git status --porcelain --untracked-files=all)"
npm run cf:container:staging:verify -- --secrets-file "${STAGING_SECRETS_FILE:?}"
npm run cf:container:staging:deploy -- --secrets-file "$STAGING_SECRETS_FILE"
```

The deployer reads back the binding names and types after each upload.
Require exactly seven `secret_text` bindings. This check cannot confirm
their values. On failure, reconcile provider state and begin same-session
cleanup. Deploy and readback report only process status or a bounded cause.
An interrupt waits for the foreground command to return and removes its
temporary secret copy and log. After a hard kill or crash, check the private
temporary directory for a leftover `sbl-scanner-*` directory. Identify this
run's copy before removing it. Keep the original input private.
After each successful deployment, complete these checks before submitting scans.

1. Verify the single route, its zone, script and proxied DNS record again.
   Keep the route ID with the private activation record. Confirm there is no
   scanner custom domain, certificate naming this host explicitly, workers.dev
   or preview ingress.
2. Connect directly to `https://scan-staging.sitebehavior.org` with TLS
   verification on and redirects off. Without credentials, require HTTP 401
   on `GET /api/health` and `GET /`. With the staging scan token in
   `x-site-behavior-lab-access-token`, require `GET /api/health` to report
   healthy status, the exact deployment SHA, `wholeOriginAccessGate: true`
   and `coordinatorOrigin` equal to that HTTPS origin.
3. Check the private callback boundary with an empty JSON object sent to
   `POST /__site-behavior-lab/durable-scans/20000101-00000000000000000000000000000000/heartbeat`.
   Expect HTTP 404 without credentials and with the staging scan token alone.
   With only the staging internal token in
   `x-site-behavior-lab-durable-job-internal-token`, expect HTTP 400 for
   the missing lease owner before any job mutation. Keep credentials out of
   command arguments and logs. This checks routing and authentication only.
   A v3 comparison runs no durable jobs.

Stop and begin same-session cleanup if any check fails.

For v3, return to [the two captures](toolchain-epoch.md#3-exact-build-staging-ab)
and [same-session cleanup](operator-evidence-capture.md#toolchain-comparisons).
The following health and fault checks apply only to durable replay.

Wait until authenticated staging health reports that exact 40-character SHA in
`deployment`, with `status: "ok"`, no warnings, ready durable jobs, the exact
staging coordinator origin, and the fault-injection block above. The canary also
requires `DURABLE_REPLAY_EXPECTED_SHA` and refuses stale staging code.

The canary reads the header names and minimum timing from authenticated health;
the committed hook currently advertises the values shown above. The general
rule for any separate staging configuration is
`SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL=https://<gated-staging-scanner>`
so Node callbacks return to that exact staging origin rather than the committed
production origin. The committed scaffold resolves that template to
`https://scan-staging.sitebehavior.org`. Configure a
staging-only key and internal token that are distinct from each other and from
every production secret. Do not reuse the
production Durable Object namespace, internal token, encryption key, scan-access
token, R2 bucket, or R2 credentials for fault-injection testing.

The production Worker intentionally advertises no fault hook. The script has no
production bypass: it requires both the health response's exact
`faultInjection.environment: "staging"` attestation and an independent operator
staging confirmation, in addition to the selected mode, valid header names, a
minimum lease/replay wait, fully ready durable jobs, and gated access. It also
unconditionally refuses the canonical production hostname as defense in depth.
If no safe staging hook exists, the canary fails as a prerequisite and the
production flag remains off.

### Historical replay parent requirements

**Capture is retired.** Commit `ac24536e` removed durable scan admission.
The replay preflight now exits unsuccessfully for every commit. Stop here.
The following constraints explain older receipts for archive reviewers.

The replay receipts are named for the deployed commit, and the binding requires
the durable-flip commit to be that commit's **direct first child**
(`git rev-parse <toCommit>^` must equal the replay deployment commit). `main`
allows only squash and rebase merges, so a commit that already has a child can
never carry the transition: its one slot is spent, and the receipts captured
against it are permanently ineligible no matter how sound the canary was.

That is not hypothetical. The receipts archived by PR #98 name `78defca0`, and
`0cf9e1c` landed as its child before any flip commit existed. They remain valid
evidence about those earlier runs and can never serve a release transition.
A future preflight would need current upstream history. Local `main` and
`origin/main` can both be stale. A free slot in a checkout cannot establish
eligibility on GitHub.

For the lease-expiry canary, arm the staging hook so the first claimed worker is
abandoned before resolution. Set `DURABLE_REPLAY_NO_POLL_MS` at or above the
deployment-advertised lease-expiry plus scheduled-replay margin:

Inject the two staging credentials from a secret manager, or enter them
silently once inside this disposable subshell. The `EXIT` trap unsets both on
success, refusal, or interruption. The block runs both required modes against
the same already-exported `DURABLE_REPLAY_EXPECTED_SHA` without placing either
credential in an argument, inline assignment, or shell history:

```bash
(
set -euo pipefail
: "${DURABLE_REPLAY_EXPECTED_SHA:?export the preflight-approved parent SHA first}"
[[ "$DURABLE_REPLAY_EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || {
  echo "DURABLE_REPLAY_EXPECTED_SHA must be the full lowercase preflight-approved parent SHA." >&2
  exit 1
}
cleanup_durable_replay_credentials() {
  unset DURABLE_REPLAY_ACCESS_TOKEN DURABLE_REPLAY_FAULT_TOKEN
}
trap cleanup_durable_replay_credentials EXIT

printf 'Gated staging scanner access token: ' >&2
IFS= read -r -s DURABLE_REPLAY_ACCESS_TOKEN; printf '\n' >&2
printf 'Staging replay fault token: ' >&2
IFS= read -r -s DURABLE_REPLAY_FAULT_TOKEN; printf '\n' >&2
export DURABLE_REPLAY_ACCESS_TOKEN DURABLE_REPLAY_FAULT_TOKEN

DURABLE_REPLAY_RECEIPT_DIR=research/ops-receipts/durable-replay
mkdir -p "$DURABLE_REPLAY_RECEIPT_DIR"
LEASE_EXPIRY_RECEIPT="$DURABLE_REPLAY_RECEIPT_DIR/${DURABLE_REPLAY_EXPECTED_SHA}-lease-expiry.json"
LOST_RESOLVE_RECEIPT="$DURABLE_REPLAY_RECEIPT_DIR/${DURABLE_REPLAY_EXPECTED_SHA}-lost-resolve.json"
test ! -e "$LEASE_EXPIRY_RECEIPT"
test ! -e "$LOST_RESOLVE_RECEIPT"

run_durable_replay() {
  local replay_mode="$1"
  local receipt_path="$2"
  DURABLE_REPLAY_BASE_URL='https://<gated-staging-scanner>' \
  DURABLE_REPLAY_TARGET_URL=https://example.com/ \
  DURABLE_REPLAY_FAULT_MODE="$replay_mode" \
  DURABLE_REPLAY_NO_POLL_MS=600000 \
  DURABLE_REPLAY_EXPECTED_SHA="$DURABLE_REPLAY_EXPECTED_SHA" \
  DURABLE_REPLAY_ORIGIN_LABEL=durable-replay-staging \
  DURABLE_REPLAY_RECEIPT_PATH="$receipt_path" \
  DURABLE_REPLAY_CONFIRM=I_ACKNOWLEDGE_THIS_SUBMITS_A_LIVE_SCAN \
  DURABLE_REPLAY_STAGING_CONFIRM=I_ACKNOWLEDGE_THIS_IS_A_GATED_STAGING_DEPLOYMENT \
  npm run test:smoke:durable-job-replay
}

run_durable_replay lease-expiry "$LEASE_EXPIRY_RECEIPT"
run_durable_replay lost-resolve "$LOST_RESOLVE_RECEIPT"

node scripts/validate-durable-replay-receipts.mjs \
  "$DURABLE_REPLAY_EXPECTED_SHA" \
  "$LEASE_EXPIRY_RECEIPT" \
  "$LOST_RESOLVE_RECEIPT"
)
```

For `lost-resolve`, the hook drops every successful callback
from the exact first-generation owner after the report is committed, so a retry
cannot bypass scheduled reconciliation. The script deliberately sends no
status, report, or health request during the wait. Its first post-window status
request must already return terminal success; it never polls a nonterminal row.
That response must also set `durable.finishedBeforeStatusRequest: true`, derived
from an ingress timestamp sampled before authentication or any rate-limit/status
Durable Object RPC, so the status request itself cannot earn the receipt.
It then requires exact triggered fault evidence, attempt metadata only from the
staging `durable` evidence envelope, and R2 readback under the same
admission-minted `reportId`. Lease expiry must show exactly two fenced claims
(generation one is abandoned before Node activation); lost resolve must show
exactly one fenced execution claim reconciled to success.

Each successful canary exclusively creates one mode-`0600` JSON receipt and
refuses an existing path rather than overwriting evidence. The receipt contains
the exact mode/build, a bounded operator origin label plus SHA-256 of the
staging origin, pre/post health identities and digests, timestamps, the job and
report ids, attempt count, pre-status completion fact, and exact evidence
references. It contains neither staging credentials nor the scanned target URL.
Before teardown or any production secret/change, the same guarded block above
requires both receipts to validate as one ordered pair on the exact reviewed
SHA. A validation refusal exits the subshell, clears both credentials, and
blocks teardown.

The validator requires exactly one `lease-expiry` receipt followed by exactly
one `lost-resolve` receipt, distinct job/report ids, the same full deployment
SHA, the same labeled origin digest, and the same exact staging health identity.
Preserve its receipt-set digest with the two receipt files. Re-running one mode
after a staging redeploy requires re-running both modes into new append-only
paths; never combine receipts across builds.

Before changing the production flag to `1`, record evidence that:

- the committed production flag is still `0` while both staging tests run;
- staging health `deployment` exactly matches the reviewed commit supplied as
  `DURABLE_REPLAY_EXPECTED_SHA`;
- staging health is `ready` at both Node and edge layers, with distinct secrets,
  and its coordinator URL resolves to that exact staging origin;
- the lease-expiry canary succeeds under the same `reportId` after a true no-poll
  window and reports exactly two fenced attempts;
- the lost-resolve canary reconciles the committed report under the same
  `reportId` with exactly one fenced execution claim;
- the fault-enabled staging deployment and every isolated resource/credential
  below are deleted, and the canonical production health response still omits
  `faultInjection`; and
- the privacy disclosure and 75-minute report-survival setting match the shipped
  behavior.

### Tear down complete or partial staging through the hosted adapter

Begin teardown immediately on any failure after the first staging mutation.
This includes bucket or token creation, a secret put, DNS or route creation,
deployment, runner registration and both canaries. Keep the production
durable-jobs flag at `0`. Do not retry provisioning over a partial attempt.

If interrupted between bucket creation and setting its lifecycle, first
verify the new, empty, session-owned bucket and apply the
[one-day rule](../scripts/staging-scanner-r2-lifecycle.json) as described
above. This cleanup step is required for capture. Stop on uncertain identity
or a different existing rule set.

Do not use Wrangler or dashboard clicks as the release teardown. Wrangler's
container JSON path does not prove complete cursor pagination, manual R2
commands cannot bind a complete object-key allowlist to the same session, and
a watch custom-domain detach may legitimately cascade its DNS record. Those paths
cannot produce the canonical twelve-resource receipt.

Use the `cloudflare-github-exact-v1` hosted adapter described in
`docs/operator-evidence-capture.md`:

1. Validate the accepted replay receipts and obtain an authenticated staging
   ledger readback proving both replay jobs completed with no queued, running,
   publishing, retryable, or restart-scheduled work. Stop all staging
   scheduling and canary activity, wait through the 15-minute container sleep
   interval, and require the provider instance inventory to show zero live
   placements. Stop the exact staging self-hosted runner service and prove
   GitHub reports `status=offline` and `busy=false`; online-idle is not a drain.
2. Run the GET-only `npm run staging:teardown-targets -- --capture` ceremony
   from `docs/operator-evidence-capture.md` for the exact protected-main replay
   source commit. Use its six separately scoped read credentials and mode-0700
   private directory; require that the indexed raw response directory is
   destroyed before the mode-0600 captured manifest exists, then seal and
   verify without hand editing.
3. For a partial attempt, leave every never-created or wholly removed logical
   resource explicitly `expectedPresent:false`; do not omit it. Capture the
   surviving scanner route and DNS record independently. For watch staging,
   retain any surviving custom domain, DNS records or dedicated certificate
   pack. Each DNS target is present if any component remains. A surviving
   container retains its pinned application and Durable Object namespace identity even
   after its Worker is gone. At least one resource must still be observed
   present and removed in the successful ceremony. An all-absent rerun is
   intentionally not teardown evidence.
4. Set the sealed file and its canonical SHA in the protected
   `release-evidence` environment. For this durable procedure, set both
   commit variables to the same reviewed main SHA. Dispatch `Staging Teardown
   Evidence`, then [bind the pending run and review it](operator-evidence-capture.md#toolchain-comparisons).
5. Archive only `receipt.json` and
   `sanitized-provider-manifest.json`. Never download, copy, or publish the
   private provider-response directory; the job must destroy it before
   creating the safe output.
6. While production is still on the reviewed flag-`0` revision, dispatch the
   governed health lane:

   ```bash
   gh workflow run production-health.yml --ref main
   ```

   Record the exact successful run id and attempt from GitHub Actions, plus the
   immutable artifact id for
   `site-behavior-production-health-evidence-<run-id>-<attempt>`, in the
   operator's private ceremony log.
7. Read back that exact artifact and require `production-health.json` to name
   the committed production SHA and to omit
   `checks.durableJobs.faultInjection`. Do not create `F` until this separate
   production check is green.

The target file always covers both staging halves and every exact fact required
by the canonical target contract in `docs/operator-evidence-capture.md`:
privacy-safe Worker code/settings/version/deployment/secret projections, the
complete stopped Worker Builds history, the complete same-script Durable
Object namespace set, the scanner route, watch custom domain and certificate,
DNS records, Worker-mapped container image/application/deployment/rollout/
inactive-instance projections with `jobs: false` and zero live placement,
full R2 bucket/object metadata and the exact one-day configuration,
both staging-only credential policies, the replay fault
hook, and only the exact offline staging runner registration. Do not reduce
that contract to display names, id/content tuples, or object-key sets.
The adapter rechecks and removes the exact scanner route, proves its absence,
then rechecks and removes the pinned scanner record before Worker deletion.
If watch custom-domain deletion cascades a pinned DNS record, the adapter records
that exact absence and does not issue a blind second DELETE. If the record
remains, its complete sealed stable-state projection must still match before
deletion.

Worker deletion is non-force. The adapter rebinds the immutable Worker id to
the exact script name, then requires the exact Worker attachment graph to show
no custom domain, queue consumer, Worker service binding, dispatch outbound,
Tail Worker consumer, or external Durable Object reference. It independently
requires no incoming service or Pages binding, no Tail-Worker producer, no
account custom domain whose service names the Worker, no classic route, cron
schedule, Email Routing action, Worker Builds trigger/deploy hook, or
Worker-build Event Subscription, and workers.dev/preview ingress disabled. It
refuses any unreviewed provider-resource binding; it then
proves the exact own Durable Object namespace absent. Watch certificate deletion rechecks the
custom-domain certificate linkage and converges only on 404 or the exact same
pack in terminal `deleted` status. Explicit container deletion converges only
when the exact application id returns 404.

Worker plus its own namespace is the only atomic compound expectation. The
Cloudflare API exposes no direct namespace DELETE: if the script is absent but
its namespace survives, the hosted adapter fails closed and cannot finish that
partial state. Do not invent an endpoint or let the ceremony deploy code. Re-cut
and obtain separate approval for a manual deleted-export tombstone migration,
then generate a new exact teardown target. Routes, DNS records, watch
certificates and containers are independently resumable.

The workflow refuses identity or policy drift, an unexpected R2 object, an
online, busy, or extra-labelled runner, any shared certificate deletion
target, an unreviewed account or zone, incomplete/repeated pagination,
request-budget exhaustion, or any
surviving resource. On failure the public log includes only a phase, a fixed
resource name when available, and the count of completed removal actions.
These count logical resources, which may involve several operations or a
provider cascade. A failed action can have partial effects even when the
count is zero. If a provider failure occurs after a mutation, do not
resume the same run or broaden a token. Re-inventory, generate a new exact
target file for only the remaining surface, and run the protected ceremony
again. If nothing remains and the first run produced no valid receipt, the
release has no canonical teardown evidence and must be re-cut; an all-absent
transcript cannot be promoted into proof after the fact.

Managed registry tags fall outside the twelve resources. Once the receipt
is verified, review the [image tags](https://developers.cloudflare.com/workers/wrangler/commands/containers/#containers-images-list)
against the staging deployment and production inventory. Remove only tags
confirmed to belong exclusively to staging. Preserve production tags and
digests and leave ambiguous entries in place for review. List the tags again
and record the result and any unresolved entries in the private cleanup log.

The canonical teardown receipt proves only that its same-session after
inventory found all twelve logical resources absent. The separately dispatched
authenticated Production Health run is an additional operational prerequisite:
it must report the committed production SHA healthy with
`checks.durableJobs.faultInjection` absent before `F`, but its run and artifact
identities are not fields in the teardown receipt. Deletion of the exact
fault-enabled Worker is the reviewed hook-off transition; do not create an ad
hoc dirty hook-disabled deployment.

The successful teardown artifact also starts a mandatory evidence-custody
handoff. Record its exact run id, attempt, workflow head SHA, immutable artifact
id, and artifact digest now, but do **not** merge a receipt carrier while `P` is
waiting for its flag-only child `F` or while `F` is frozen for the durable soak.
After that transition and soak complete, but before selecting candidate `C`,
follow **Preserve the hosted receipt and archive it after `C`** in
`docs/operator-evidence-capture.md`: authenticate and digest-verify the exact
safe artifact, copy its `receipt.json` bytes unchanged to
`research/ops-evidence/staging-teardown.json`, verify the copied digest, and
commit that subject through normal review. After selecting `C`, stop until the durable
`staging-teardown` profile is restored. It requires exactly one
`provider-capture` source naming the original run and artifact. Merge only the
generated append-only archive proposal, and digest-enumerate every archive byte
in the measurement-candidate binding. The sanitized manifest stays inside the
safe artifact/archive; private provider responses never enter either.

Only after every item passes may a separate reviewed production change install
new production-only values for `SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY` and
`SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN` with
`-c wrangler.container.jsonc`, then set `SITE_BEHAVIOR_LAB_DURABLE_JOBS=1`.
Neither production secret may reuse a destroyed staging value or any scan,
Turnstile, synthetic-monitor, R2, or watch credential. The production deployment
must contain no fault-injection hook and must use the normal CI-gated promotion,
canary, soak, and rollback path. This runbook does not authorize that flip or a
deployment by itself.

After that flag-only change `F` is merged, and its CI run, its production
promotion, and a governed `production-health.yml` run on `F` have all succeeded
(health `ok` with no warnings, durable jobs requested, enabled, and `ready`, and
deployment exactly `F`), write the durable-enable transition receipt:

```bash
npm run durable:transition-receipt -- --evidence <bundle.json>
```

The command holds no credential and makes no network call, and no workflow
assembles its bundle. The bundle is one JSON object with
`transition.fromCommit` (the replay deployment commit, `F`'s direct parent),
`transition.toCommit` (`F`), `replay.deploymentCommit`,
`stagingTeardownRecordedAt`, `secrets` (`checkedAt`, `durableJobsKeyPresent`,
`durableJobsInternalTokenPresent`), `changeControl.pullRequestResponse` (the
merged pull request's API response), the exact authenticated Actions run
responses `ciRun`, `promotionRun` and `productionHealthRun`, the captured
`productionHealthPayload`, and `recordedAt`. Add the SHA-256 of the
**production-health evidence artifact ZIP** as
`promotionRun.deploymentDigest`. The archive verifier checks that digest
against the health source. The operator attests it, the teardown and recording
times, and the secret-presence checks and their time. The command verifies
the first-parent relation and flag-only change from local Git and recomputes the replay
receipt-set digest from the committed receipts under
`research/ops-receipts/durable-replay/`, refuses unless the recorded instants
run in the order replay, staging teardown, secrets check, merge, CI, promotion,
production health, recording, and writes
`research/ops-receipts/durable-enable-transition.json` exactly once, printing
the sha256 to pin in the candidate binding's
`durablePrerequisite.transition`. Do not merge that file while `F` is frozen for
the durable soak. Like the staging teardown receipt, commit it through normal
review after the soak completes and before candidate `C` is selected; candidate
verification reads it from `C` itself.

The soak is quantified, not advisory: SEVEN days (168 hours) of hourly
production health with durable readiness `ready` is the declared target, and
twenty-four hours is the hard minimum ONLY when the window also contains a real
restart or redeploy proving recovery under the flag. During the soak, exercise
normal completion, cancellation, restart recovery, completed-report recovery,
and duplicate prevention at least once each. Below 24 hours, or a window
missing any one of those five behaviors, is a refusal and cannot be waived.
From 24 hours through anything shorter than 168 hours, the complete five-
behavior window is eligible only with the explicit candidate-bound deviation
approval below. The same durations apply to the separate sharding and watches
soaks below.

At or above 168 hours, the candidate binding must record
`targetDeviationApproval: null`. From 24 hours through anything shorter than
168 hours, readiness requires an explicit named-human approval bound to the
exact candidate commit, soak deployment, authenticated ledger digest, complete
window (including the restart instant), and the 24/168-hour policy. The
approval must postdate both the completed window and candidate selection.
Below 24 hours always fails and cannot be waived.

Run the four non-restart exercises once while protected `main` is still the
exact durable-enabled deployment commit:

`durable-soak-exercises.yml` was removed in commit `2bffb6d1`, so this
dispatch no longer runs; the command is kept as the record of the procedure.

```bash
gh workflow run durable-soak-exercises.yml \
  --ref main \
  -f deployment_commit=<exact-durable-enabled-40-sha>
```

The workflow refuses if `github.sha`, live health, or the committed
`wrangler.container.jsonc` identity differs from that deployment. It mints its
own request-bound admissions for two fixed synthetic targets and derives the
artifact directly from live responses: one job must return the same job/report
tuple for an exact admission replay, complete to one persisted report, and
recover that same report from terminal status; a distinct job must cancel and
remain cancelled on readback. There is no receipt/evidence input and no manual
substitute. Every completed or recovered report must carry the exact deployment
commit in its own provenance, and a second retained clean health response after
the cancellation readback proves that production did not converge to another
build during the exercise. The dedicated restart workflow remains the only
accepted proof of the fifth behavior.

At soak end, dispatch `durable-soak-monitor.yml` (removed in commit
`2bffb6d1`) for the exact window and
restart artifact. The durable-soak attestation must bind its recomputed
`ledgerSha256` and exactly three
`github-actions-run:<id>:artifact-sha256:<digest>` references in this order:
monitor, restart, exercises. Archiving that subject with the same three ordered
source roles remains blocked until the durable profile is restored. Candidate and release
verification reject an absent/extra role, an expired or unauthenticated
artifact, a source commit other than the durable deployment, an exercise
session outside the ledger window or Actions job, any changed deployment/config
or behavior identity, and any archive byte or Sigstore mismatch. Commit the
digest-addressed durable-soak archive through the append-only evidence carrier
after selecting candidate `C`. The soak attestation itself is candidate
resident; candidate verification requires its carrier archive to be
digest-enumerated and set-equal to the authenticated context inventory,
including the retained subject and every source byte. It also requires the
monitor, restart, and exercise workflow plus every invoked
producer/semantic-verifier source file to be byte-identical between the
authenticated source commit and candidate `C`.

The monitor still accepts the full 192-hour query ceiling. At that ceiling it
admits at most 193 deep runs, 200 attempts, and 607 logical GitHub REST calls.
Collection keeps workflow pagination serial, then captures attempt Jobs pages,
per-run artifact pages, and artifact ZIPs in three separately bounded phases.
Each phase permits at most 32 requests in flight; results are merged back in
source order, every response byte is retained under its exact path, and any
task failure aborts its whole phase before the output directory exists. An
artifact download may follow exactly one API-to-blob redirect. With a
60-second timeout per fetch, the maximum admitted schedule is 43 timeout slots;
the collector also enforces a 45-minute overall collection deadline. The
workflow has a 60-minute job limit, leaving 15 minutes for the clean-checkout
dependency install, schema compile, ledger derivation, and bounded artifact
upload. Do not raise any of the window, request, redirect, concurrency, or time
ceilings independently: the single repository-only App installation token is
minted only after bootstrap and the reviewed schedule intentionally stays
inside its one-hour lifetime.

Before the first artifact download, the monitor also adds every selected
artifact's authenticated `size_in_bytes` to the already-retained API JSON and
requires that lower bound to remain strictly below the 48 MiB aggregate cap.
It rechecks actual ZIP plus copied health bytes as each bounded download
finishes, and checks the final ledger, source manifest, and complete retained
set again before creating the output directory. An oversized provider set
therefore refuses before allocating its ZIP bodies rather than relying on a
late hosted-runner out-of-memory failure.

After candidate `C` exists, generate the non-passing approval scaffold from
the verified soak evidence:

```bash
npm run release:attestation-scaffold -- \
  --gate durable-soak \
  --target-deviation-approval \
  --candidate-commit <exact-40-character-candidate-C>
```

The command derives every identity and duration binding and leaves the approval
status, human name, time, and rationale as conspicuous `<required: ...>`
placeholders. It does not approve the deviation. A reviewer must inspect that
exact candidate and replace the placeholders deliberately; stale, unnamed,
missing, or drifted approvals fail both candidate verification and release
readiness.

### Post-durability container sharding

> **Nothing to route.** Container sharding routed only restart-safe jobs,
> which no longer run since the retired `POST /api/scan` route and its private
> Node routes were removed. This section describes the rollout as it was
> designed.

Do not combine this with durable activation. After production health reports
`checks.durableJobs.readiness: "ready"` and replay/normal traffic has completed a
separate soak, set `SITE_BEHAVIOR_LAB_CONTAINER_SHARDING=1` in a reviewed change.
The committed production shard count is 3 and must stay at or below the
container application's `max_instances`. Shard zero is the existing default
singleton; only shards one and two allocate named instances.

Verify health reports
`checks.durableJobs.containerSharding = { requested: true, enabled: true,
readiness: "ready", shardCount: 3 }`, then submit enough token-gated durable
scans to exercise every shard and confirm status plus cancellation through the
same public job capability. Roll back only the sharding flag to `0` if needed.
Existing jobs retain their admission-time route in authoritative DO SQLite;
new work returns to the singleton. Turning durable jobs off also forces all new
Phase-1 execution to the singleton while retained durable rows remain
status/cancellation-recoverable.

### Post-durability encrypted scheduled rescans

> **No longer runs.** Creating or running a scheduled rescan needs private
> Node routes that were removed with the retired `POST /api/scan` route, so no
> watch can be created or run, even with `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=1`.
> This section describes the rollout as it was designed.

Do not combine watch activation with durable activation or sharding. First require
production `checks.durableJobs.readiness: "ready"`, both replay canaries, ordinary
traffic, and a separate soak. The committed
`SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=0` is the rollback baseline.

1. Use a separate exact-SHA staging deployment with ordinary scanner ingress
   open behind Turnstile and atomic quota. Do not set a scanner access token on
   that staging Worker. Use `wrangler.container.watch-staging.jsonc`, never the
   replay-fault or production config. Generate both a new independent 32-byte watch key and a
   separate 32-byte-or-longer watch-creation token, then install them only as
   Worker secrets. Do not reuse a durable-job key, coordinator/synthetic token,
   Turnstile secret, scan token, or R2 credential, and do not forward either
   value into Node:

   ```bash
   umask 077
   WATCH_KEY_FILE="$(mktemp)"
   openssl rand 32 | openssl base64 -A | tr '+/' '-_' | tr -d '=' > "$WATCH_KEY_FILE"
   npx wrangler secret put SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_KEY \
     -c wrangler.container.watch-staging.jsonc < "$WATCH_KEY_FILE"
   WATCH_ACCESS_TOKEN_FILE="$(mktemp)"
   openssl rand -base64 48 | tr -d '\n' > "$WATCH_ACCESS_TOKEN_FILE"
   npx wrangler secret put SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_ACCESS_TOKEN \
     -c wrangler.container.watch-staging.jsonc < "$WATCH_ACCESS_TOKEN_FILE"
   rm -f "$WATCH_KEY_FILE"
   rm -f "$WATCH_ACCESS_TOKEN_FILE"
   unset WATCH_KEY_FILE
   unset WATCH_ACCESS_TOKEN_FILE
   ```

   Provision the config's staging-only container, Durable Object namespace, R2
   bucket/credential, DNS/certificate, Turnstile secret, durable key, and
   coordinator token. Require the remote secret list to contain exactly the
   config's `secrets.required` set and no general scan access token. Verify the
   build-pinned config with `npm run cf:container:watch-staging:verify`; only an
   authorized operator may then run `npm run cf:container:watch-staging:deploy`.

2. The dedicated staging config requests
   `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=1` only after durable readiness is
   already proven. Require exact scanner/Pages source provenance,
   no warnings, `authenticated: false`, `openAccess: true`, `turnstile: true`,
   `checks.encryptedWatches = { requested: true, enabled: true, readiness:
   "ready", creationAuthorization: "operator" }`, and
   `capabilities.scheduledRescans: false`. The false public capability is
   intentional: the browser never receives the staging second factor. Node
   health alone may report only `node-ready`; combined edge health is
   authoritative.
3. Obtain one fresh Turnstile token immediately before the canary and run
   `npm run test:smoke:encrypted-watches` with
   `ENCRYPTED_WATCH_SMOKE_WATCH_ACCESS_TOKEN`,
   `ENCRYPTED_WATCH_SMOKE_TURNSTILE_TOKEN`, the staging base URL, controlled
   query-free target, exact expected SHA, no-request duration, and these exact
   acknowledgements:

   ```text
   ENCRYPTED_WATCH_SMOKE_CONFIRM=I_ACKNOWLEDGE_THIS_CREATES_A_LIVE_SCHEDULED_RESCAN
   ENCRYPTED_WATCH_SMOKE_STAGING_CONFIRM=I_ACKNOWLEDGE_THIS_IS_AN_OPEN_TURNSTILE_STAGING_DEPLOYMENT
   ```

   The create request sends the endpoint token only in
   `x-site-behavior-lab-watch-access-token`, the browser-held management
   capability only in `x-site-behavior-lab-watch-capability`, and the Turnstile
   token only in the JSON body. Never print any of them or put them in a request
   path/query. Do not poll, health-check, or read status during the canary's blind
   window; the coordinator must schedule and admit the ordinary durable job.
4. Read capability-authenticated metadata, retrieve the normal r2 report, then
   delete the watch. Confirm no API response/log contains the plaintext target
   and that deletion prevents future watch claims. A job admitted before deletion
   may still finish normally.
5. Submit an ordinary Turnstile-backed scan without either watch header and
   confirm it remains open. Then send missing and wrong watch endpoint tokens
   with otherwise valid creation input and require `401` without a quota charge
   or Durable Object admission. Audit logs to confirm both watch credentials
   terminate at the edge.
6. Tear staging down and capture absence receipts. Only then prepare a separate
   reviewed production activation with a newly generated production-only watch
   encryption key. Do **not** install the staging watch access token in
   production, and never add the general scan access token merely to enable
   watches.
7. Before accepting production activation, require
   `checks.encryptedWatches.creationAuthorization: "public"` and
   `capabilities.scheduledRescans: true`, then create/delete one watch through
   the real browser UI with a fresh Turnstile solve and no watch-access header.
   This proves self-service creation, atomic quota, durable admission,
   capability management, and rollback behavior coexist.

Rollback the watch flag to `0` first. New creates and due decryption stop, but
capability-authenticated metadata reads/deletes must remain available. Keep the
current key installed until every retained watch has expired or been deleted.
For rotation, deploy a new current key and the old key as
`SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_PREVIOUS_KEY`; new envelopes use the new key.
Retain the previous key for the maximum 30-day TTL (or delete every old-key
watch), then remove it. See [encrypted-watches.md](encrypted-watches.md).

## Open it to the public

1. **Create a Turnstile site** in the Cloudflare dashboard (Turnstile → Add site,
   pointed at `sitebehavior.org`). Note the **site key** (public) and **secret
   key**.

2. **Confirm the scanner Durable Object binding and SQLite migration** in
   [`wrangler.container.jsonc`](../wrangler.container.jsonc). The same singleton
   object that owns the container also owns the exact per-client quota ledger;
   no rate-limit KV namespace is required.

3. **Set the open-access vars** in `wrangler.container.jsonc` (check
   `SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS=1` and the optional per-minute /
   per-day limits). Make sure **no** `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` secret is set on this
   Worker. A token forces the gated posture.
   If you removed a temporary key, replace any container started with it.
   Running containers retain their original environment. Verify a new scan
   before announcing public access.

4. **Set the Turnstile secret** so the gate verifies tokens:

   ```bash
   npx wrangler secret put TURNSTILE_SECRET_KEY -c wrangler.container.jsonc
   ```

5. **Deploy through the [CI-gated process](#deploy-ci-gated).** The
   production deployment requires the published evidence and tested Worker
   module for the exact commit.

6. **Verify the WAF rule for both live submission routes.** Set an outer
   per-client ceiling for `POST /api/v3/scan` and `POST /api/v3/investigate`
   above the stricter in-app limits. Collect current, scoped evidence for
   both routes. Preserve the dated legacy WAF receipts below as history.
   They do not establish coverage of the current endpoints.

7. **Point the public site at the scanner.** The reference site uses the
   `pages` job of [CI](../.github/workflows/ci.yml). The promotion workflow
   [Deploy Tested Pages](../.github/workflows/deploy-pages.yml) ships
   that export. Pages dashboard changes cannot rewrite it.
   Set these variables in the build that creates your site's artifact.

   - `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE` = the scanner origin
   - `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY` = the Turnstile **site
     key** (the static UI renders the widget and sends its token; without it the
     scan button stays disabled with an explanation)

   Map a custom domain (`scan.sitebehavior.org`) to the Worker first and use
   that as the API base: the production config sets `workers_dev: false`, so
   the custom domain is the scanner's only ingress.

## Verify

1. Check `GET <scanner>/api/health` for `ok: true`, `openAccess: true`,
   `turnstile: true`, `scansAvailable: true` and `checks.v3Readiness: "ready"`.
   Compare `deployment` and `workerDeployment` to the promoted commit and
   `workerBundleSha256` to the attested module.
2. `GET <scanner>/api/health/public-ingress` → `ok: true`, `status: "ready"`.
   This separate preflight proves that Siteverify recognizes the configured
   secret and that a non-consuming public-scope quota peek succeeds. It must
   also report `challengeSolved: false`, `scanSubmitted: false`,
   `quota.consumed: false`, and `monitorBypassUsed: false`; it is not a claim
   that a visitor completed a scan.
3. From sitebehavior.org, complete the challenge and run a v3 scan on
   an authorized target. Open the saved report. For a Shields comparison,
   check the separate matched and blocked counts.
4. Confirm a request **without** a Turnstile token is rejected (`400`), and that
   exceeding the per-minute limit returns `429`.
5. Re-run the automated smoke test. An **open** origin that enforces Turnstile
   cannot be smoked unattended (Turnstile is built to block exactly that, and the
   script has no token to send), so point it at a deployment with an access token
   configured and pass `SMOKE_SCAN_ACCESS_TOKEN`, a matching token is checked
   before Turnstile and bypasses it:

   ```bash
   (
   set -euo pipefail
   cleanup_scanner_smoke_token() {
     unset SMOKE_SCAN_ACCESS_TOKEN
   }
   trap cleanup_scanner_smoke_token EXIT
   printf 'Gated scanner access token: ' >&2
   IFS= read -r -s SMOKE_SCAN_ACCESS_TOKEN; printf '\n' >&2
   export SMOKE_SCAN_ACCESS_TOKEN
   SCAN_BASE_URL='https://<scanner-origin>' npm run test:smoke:scanner
   )
   ```

   For the open public origin, step 3's manual Turnstile scan remains the
   end-to-end visitor check. The public-ingress preflight verifies the secret and
   non-consuming quota dependency without pretending to solve a CAPTCHA; step 4
   confirms the unattended (no-token) request is rejected.

### 2026-07-13 r2 rollout receipt

- The promoted build `003060abfba64ace4ede56453e979df851678f0a`
  enabled public r2 reports and consent verification under a temporary
  access-token lock. Pages serves the r2 schema alias, and an authenticated live
  r2 scan/save/read smoke passed on that exact image.
- Step-5 repeat evidence used two preselected GPC pairs. Both ran AB, both were
  eligible and intervention-verified, and all four primary arms passed. This is
  a one-order-only observed difference, not a replicated-effect claim.
- The repeat receipt ran on the immediately preceding feature build
  `13e4449444ad3eed12fcb3d2e9dd48d5e233a438`; no application logic changed in
  the enabling commit. The shadow secret was deleted and its build-scoped R2
  prefix was cleaned to zero objects after validation.
- Fresh GPC, Shields, and consent r2 reports were validated and added to the
  mixed-version corpus. The access-token lock was then removed last; final
  health proved open access, Turnstile enabled, r2 and consent enabled, shadow
  disabled, and no warnings. At that receipt, routing deliberately used one
  warm singleton. Bounded durable-execution sharding was later implemented
  behind its separate post-durability activation gate, and it no longer runs
  because restart-safe jobs were retired with `POST /api/scan`; the committed
  production flags still preserve the singleton. The Brave-list refresh rerun
  also succeeded.
- The hourly production synthetic is active. It performs a neutral scan, verifies
  its public r2 result, reads the exact persisted report back, and renders the
  report page. It does **not** delete the report and is not a delete canary.
  The monitor holds an ordered list of fixed candidate targets (iana.org, then
  w3.org), each server-allowlisted for the monitor credential: one target's
  outage or block falls through to the independent next candidate with a
  workflow warning, and the alert fires only when every candidate fails to
  scan, which indicates the scanner rather than a third party.
- On 2026-07-29 the combined WAF ceiling was verified active on both
  `POST /api/scan` and `GET /api/scan/admission` at ten requests per ten seconds
  per IP with a ten-second block. For each route, the eleventh bounded invalid
  request received `429` plus `Retry-After: 10`, Security Events matched
  `scan-api-rate-limit` to the exact method and path, and the ordinary
  application `400` returned after the block expired. A bounded seven-day
  Workers Observability dashboard query returned 80 visible `/api/health`
  matches spanning dashboard timestamps `2026-07-22 18:23` through
  `2026-07-29 11:25`; a separate `/reports/` query returned eight visible
  matches spanning `2026-07-22 13:04` through `2026-07-29 11:42`, all with
  report identifiers redacted, including `/reports/REDACTED`. These
  point-in-time receipts are not committed as canonical evidence;
  re-capture them before relying on them. Release 1.0 does not read the WAF
  ceiling back: the `waf-ceilings` release gate was removed on 2026-11-11,
  and commit `2bffb6d1` removed the hosted WAF capture. Use the
  [provider recheck](provider-review.md#recheck-after-a-provider-change). The
  `log-retention` release gate was removed the same day: release 1.0 does not
  re-verify log retention, and the configured retention window is what
  exists. The observed
  WAF behavior closes only the prerequisite for durable public admissions; the
  separate durable-execution rollout gates above still apply. The independently authenticated
  fixed-prefix R2 delete canary is now active and required: its direct smoke and
  Production Health run 30483261603 both passed the write/read/delete/absence
  contract. A platform-compatible independent egress backstop remains an
  external operational follow-up, and its `egress-backstop` release gate was
  removed on 2026-11-11: release 1.0 verifies no egress boundary independent of
  the application guard (see
  [`v1-release-qualification.md`](v1-release-qualification.md)). `/api/health`
  proves R2 configuration, not these separately exercised controls.

## Sharing live-scan results

Fresh share links use the scanner's origin, for example
`https://scan.sitebehavior.org/v3/reports/<id>`. Anyone with the link can
open the unlisted report until its expiry. Save the JSON before it expires
to retain the evidence. The public library serves the published corpus
separately. The earlier `/reports/:id` and `/api/reports/:id` routes serve
historical reports.

Runtime report HTML/RSC, the printable rendering, and both generated social-card
routes are deliberately request-rendered: each request re-reads R2 and applies
the report's immutable expiry metadata, rather than entering Next's persistent
Full Route Cache. The front Worker recognizes the same canonical report ID as the
store and charges all four representations in one atomic Durable Object
namespace before it forwards to Node: 120 reads per client and 1,200 reads
globally per fixed minute. Both a per-client and a global refusal leave every
counter unchanged, and 429 or fail-closed 503 responses are `no-store`. Any
method other than `GET`/`HEAD` on `/v3/reports/*` or `/reports/*` is answered 405 at the edge and
never forwarded: Next renders a page for a `POST` too, so a forwarded one would
have bought the full read and render with the quota never consulted.

The report JSON (`/api/v3/reports/:id`) and the PDF export
(`/api/v3/reports/:id/pdf`) are charged the same way. Each has a per-client
bucket of its own, so a client's read of one kind never spends its allowance
for another, and the two share one global bucket, apart from the pages':

| Route | Per client, per fixed minute | Globally, per fixed minute |
|---|---|---|
| Report pages, printable rendering, social cards | 120 | 1,200 |
| Report JSON | 120 | 1,200, shared with the PDF export |
| PDF export | 10 | none of its own: each request spends one of that 1,200 |

The PDF's per-client figure counts requests, not renders: Node charges its own
10-a-minute render limit only when a render is about to start, and the edge
cannot know that, so a PDF request that ends in 404, 409 or 422 still spends
an edge token. For the same reason the PDF has no global figure sized to the
renderer. Requests that never render would spend it, and a few addresses could
use it up and deny the PDF to everyone. The container's one render slot bounds
renders: a request that finds it taken is answered at once, after a report
lookup, which is about what a JSON read costs, so the global bucket for JSON
reads bounds those requests too.

A global bucket is one allowance for everyone, and that has a cost. About ten
addresses at their own caps (an IPv6 /64 counts as one address), or a hundred
at twelve requests a minute each, can use up the API routes' global bucket.
Every other reader then gets 429 on the evidence JSON and the PDF until the
minute turns. The page routes have had the same property since their global
cap was added. Before the JSON had an edge quota, no number of addresses could
do that to it, and the price was that nothing bounded what the world could
make the container read. The bound is the trade that was chosen.

A refusal by the global bucket says "Too many report requests", on either API
route, because reads of the other route may have spent it; the PDF's own
sentence is kept for the PDF's per-client cap. Refusals on the two API routes
carry the scan API's CORS headers, so the static site reads a 429 as a 429,
and those headers expose `Retry-After`, so it can read how long to wait.
`OPTIONS` on those routes is answered at the edge with the same preflight Node
gives, and any other method is answered 405 there. The PDF renderer's loopback
read of the printable page does not pass through these quotas. Node keeps its separate
per-client limiters for the JSON and the PDF behind the edge. The static Pages
export is intentionally different: it pre-renders only committed corpus
reports, which have repository-controlled retention and no runtime-store
expiry.

For the link to **unfurl with its Open Graph / X card** (headline + key counts),
the scanner image must be built with the public origin baked in, because
`NEXT_PUBLIC_*` values are inlined by `next build`:

- The committed Dockerfile defaults to
  `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://scan.sitebehavior.org`.
  Use your own HTTPS origin when building an independent image.
  Set `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN` to your public library
  for the links from published v3 report pages.

## Roll back

To close public admission immediately, set a new strong
`SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` secret on the production scanner Worker
through the protected secret manager. Keep it out of shell arguments,
tickets and logs. The Worker gives the access token precedence over open
access. Confirm that `/api/health` reports `authenticated: true` and
`openAccess: false`. If there is any doubt, block both `POST /api/v3/scan`
and `POST /api/v3/investigate` at the edge and verify the block. Existing
requests can still finish. The public posture monitor should alert during
this intervention.

Pause automatic promotion during incident response as described in
[Operations](operations.md). For a code rollback follow the
[reviewed revert procedure](../RELEASE.md#rollback). Any lasting change
to Worker variables or the Pages form must use the usual tested artifacts
and deployment gates. Hiding the form alone leaves the API available.
Reopen only after checking the active version, Turnstile, outer limits
and public ingress posture.

## Deploy (CI-gated)

Production deploys track the **`production`** branch, never `main`. After all
five promotion gates (`supply-chain`, `app`, `smoke`, `docker`, and `attest`)
pass, CI can fast-forward `production` to the exact SHA it tested.
The fallback can retry after direct promotion fails. Both paths
serialize updates, verify all five jobs in one attempt and reject
a tested SHA that is no longer reachable from `main`. Neither path
can rewind the branch.

Production pushes trigger [Deploy Tested Pages](../.github/workflows/deploy-pages.yml)
and [Deploy Tested Container](../.github/workflows/deploy-container.yml).
Keep automatic provider production builds disabled on both projects.
Set the Pages production branch to `production`. Check the
[deployment settings](operations.md) against the
[tested image procedure](deploy-cloudflare-containers.md#production-deployment-from-the-tested-image).
Retain the settings recorded on 2026-09-05.
Scanner non-production builds are disabled, Pages automatic preview
deployments are disabled and existing preview deployments remain
Access-protected. Recheck those settings when changing providers or branches.
See [the deployment guide](deploy-cloudflare-containers.md) for
the deployment credentials, branch restrictions and live checks.

Require TLS 1.2 or newer on the `sitebehavior.org` zone, retaining TLS 1.3.
Verify the scanner hostname independently: Pages has its own TLS floor.
Use a dedicated scanner deployment token. The reference token grants Containers,
Cloudchamber, and Workers Scripts Edit plus Account Settings Read on this account,
and Memberships and User Details Read. It has no zone permissions; the current
deployment config does not manage routes or certificates.
It must not grant unrelated AI, database, queue, or R2 bucket administration.
The CI publish step uses a separate publisher token,
`CLOUDFLARE_CONTAINER_PUBLISH_TOKEN`, with Containers and Cloudchamber Edit,
Account Settings Read, and Memberships and User Details Read, and no Workers
Scripts, Pages, or zone permission.
Before retiring a formerly shared token, identify and migrate its other users.
The scanner's runtime R2 object credential is separate and stays bucket-scoped.

To hold production at a known-good revision during an incident, set the
repository Actions variable `SITE_BEHAVIOR_LAB_PROMOTION_PAUSED=1`. Clear it
and rerun CI on `main` to resume. Never move `production` by hand.

## Operate

- Watch container compute/egress cost. `max_instances` is only a ceiling while
  routing uses the singleton container, and routing always does now: container
  sharding routed only restart-safe jobs, which no longer run. Lower
  `sleepAfter` to save cost or raise it to cut cold starts.
- Alert on `/api/health` `status: degraded` (includes the ad-block engine load
  state used for Shields).
- Tune `SITE_BEHAVIOR_LAB_PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE` / `_PER_DAY` and the
  WAF rule together as real traffic arrives.
- Preserve separate receipts for controls the repository cannot infer from health:
  the WAF ceiling above the in-app quota, container-log retention plus one bounded
  operator query, continued successful readback of the required dedicated-prefix
  R2 delete canary, and the independent egress backstop (or an explicit, reviewed
  acceptance while the platform cannot provide one). The active hourly synthetic
  covers scan/write/read/render only.

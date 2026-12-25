# Canonical operator evidence

> **Workflow scope.** The staging capture and archive support the [toolchain comparison](#toolchain-comparisons). The durable release archive profile remains unavailable. The WAF workflow `waf-ceiling-evidence.yml` was removed in commit `2bffb6d1`.

Release attestations state what a named operator reviewed. They do not get to
invent their own subject digests. The producer tools in this document create
the underlying canonical receipts from which release readiness derives those
bindings.

Staging teardown receipts use schema version 2. The other receipts in this
guide use version 1. All use recursively key-sorted compact JSON with
one trailing newline. The verifier rejects any other byte serialization. Every
producer creates a new mode-`0600` file and refuses an existing file, directory,
or symlink. Output must stay under the real repository root, and no parent
component may be a symlink. Provider exports and policy inputs are read through
bounded, regular-file-only, no-final-symlink readers. Do not edit a generated
receipt. Re-run the capture into a new path.

The canonical target paths are:

| Evidence | Canonical path |
|---|---|
| WAF ceilings | `research/ops-evidence/waf-ceilings.json` |
| WAF probe transcript | `research/ops-evidence/waf-probe-transcript.json` |
| Log retention | `research/ops-evidence/log-retention.json` |
| Egress backstop | `research/ops-evidence/egress-backstop.json` |
| Staging teardown | `research/ops-evidence/staging-teardown.json` |
| Container licensing | `research/ops-evidence/container-image-licensing.json` |

Verify any finished receipt with:

```bash
npm run ops:evidence:verify -- --evidence research/ops-evidence/<receipt>.json
```

The command parses the exact bytes, re-computes every policy or inventory
digest, and rejects unknown fields. Container licensing also re-opens the bound
candidate inventory and review ledger and re-runs their semantic validators.

For WAF, log-retention and egress, these local producers
establish deterministic receipt semantics but are not, by themselves, trusted
release provenance. A gate that reads one must also verify a dedicated GitHub-hosted
capture job that obtained the private provider bytes through scoped secrets,
ran the canonical sanitizer and producer, attested a privacy-safe manifest
plus receipt, and destroyed the raw response. A `workflow_dispatch` input
containing a caller-supplied digest is not evidence, and private provider
exports must never be copied into a public PR archive. Until the
provider-specific hosted capture exists for one of those evidence classes,
that release gate remains red even when a locally generated receipt validates.
Release 1.0 removed its `waf-ceilings` gate on 2026-11-11. Commit
`2bffb6d1` removed the hosted WAF capture. Check the active routes with
the [provider review](provider-review.md#recheck-after-a-provider-change).

No hosted capture exists for log retention or for the egress backstop, so
neither gate can pass as written. Both were removed from the 1.0 contract on
2026-11-11, with their deferral records. Release 1.0 does not require either receipt, does not verify an egress
boundary independent of the application guard, and does not re-verify log
retention. Their producers below remain as operations and research tooling. A
1.0 evidence carrier that binds a receipt or attestation for either is
refused. Under the research programme's contract each gate still fails until
a trusted hosted capture exists.

Container licensing is the deliberate exception: its complete inputs are
repository-local, exact-candidate package inventory and review-ledger bytes.
The candidate verifier re-opens those bytes, re-runs the semantic license
checks, and verifies the inventory's candidate-bound Sigstore attestation.
There is no private provider response to acquire, so an additional hosted
provider-capture job would add no independent source of truth. Release 1.0
has no container licensing gate. It was removed on 2026-11-11, and the receipt
is evidence for the research programme's contract only.

## WAF GET and POST ceilings

> **Historical procedure.** The capture below targets the retired submission and
> admission routes. The hosted capture workflow was removed. For the current
> service, check both `POST /api/v3/scan` and `POST /api/v3/investigate`.
> A historical receipt or an application quota cannot establish an active
> provider limit on that route.

Release 1.0 does not require this capture. Where a contract has a WAF gate
(the research programme's does), the gate permits evidence no older than 30 days, but that is a hard
freshness ceiling, not the operating schedule. Capture the WAF probe inside
the final two-week release-ceremony window so review, environment approval,
and tag publication do not consume the safety margin. If the candidate or
effective deployment changes, recapture even when the earlier receipt is still
under 30 days old. The same schedule applies to the log-retention readback
under a contract that has that gate.

The former `WAF Ceiling Evidence` workflow (removed in commit `2bffb6d1`)
targeted the protected-main candidate reported by `/api/health`. The
`release-evidence` environment used two distinct least-privilege secrets.
`WAF_RULES_API_TOKEN` has **Zone WAF Read** for only the production zone, while
`WAF_ANALYTICS_API_TOKEN` has **Zone Analytics Read** restricted to only that zone. Configure the non-secret repository variable
`CLOUDFLARE_ZONE_ID`. The workflow refuses a
missing or reused token, a non-GitHub-hosted runner, a candidate input different
from its trusted `github.sha`, or a live deployment different from that
candidate.

The adapter reads the zone `http_ratelimit` phase entrypoint, selects exactly one
enabled rule by the provider-assigned ref `dcfa52c1a2664133be6f4ae2a5d95d39`, validates its
exact route expression (optionally restricted to `scan.sitebehavior.org`) and ten-per-ten-second block policy, and then binds the
provider's immutable **rule API `id` and `version`**. The ref is only the
selector; it is not the `ruleId` stored in the receipt or Security Events. The
adapter also refuses an alternate counting expression, origin-only counting,
or complexity-score counting; an empty Cloudflare `counting_expression` is
accepted because it canonically means the rule expression.

The dashboard name `scan-api-rate-limit` is not the API ref. Use the workflow's
`preflight_only` input to check the two provider credentials and the configured
rule before waiting for deployment. This makes no admission probes, writes no
raw provider files, and uploads no artifact; a successful preflight cannot
satisfy any release evidence gate. Full capture still requires the exact
candidate to be deployed and both blocked requests to correlate with Security Events.

For a local semantic rehearsal, prepare a non-secret rule-policy JSON object
using the immutable provider identity/version, a ten-request limit, the
configured window and mitigation timeout, and these ordered routes:

```json
{
  "provider": "cloudflare",
  "ruleId": "<immutable-cloudflare-rule-api-id>",
  "ruleVersion": "<immutable-cloudflare-rule-api-version>",
  "requestLimit": 10,
  "windowSeconds": 10,
  "mitigationTimeoutSeconds": 10,
  "routes": [
    {
      "id": "get-admission",
      "method": "GET",
      "path": "/api/scan/admission"
    },
    {
      "id": "post-admission",
      "method": "POST",
      "path": "/api/scan"
    }
  ]
}
```

Supply local request material only through process environment:

```bash
export SBL_WAF_GET_HEADERS_JSON='<runtime-only JSON headers>'
export SBL_WAF_POST_HEADERS_JSON='<runtime-only JSON headers>'
npm run ops:evidence:waf:capture -- \
  --probe \
  --base-url https://scan.sitebehavior.org \
  --candidate-commit <candidate-sha> \
  --deployment-commit <deployed-sha> \
  --rule-policy <rule-policy.json> \
  --output research/ops-evidence/waf-probe-transcript.json
unset SBL_WAF_GET_HEADERS_JSON SBL_WAF_POST_HEADERS_JSON
```

The local CLI proves the canonical receipt semantics but does not replace the
trusted hosted capture and archive. It refuses any origin other than exactly
`https://scan.sitebehavior.org`. It also refuses `SBL_WAF_POST_BODY`: the POST
probe always sends the internally pinned invalid body `{}` with
`Content-Type: application/json`, and its fixed digest is retained in the
transcript and final receipt. The producer executes eleven GET requests,
waits out the counting window plus the mitigation timeout and a one-second margin,
and then executes eleven POST requests. Each individual request has a
five-second abort timeout. Each first ten must avoid 429; for POST, each first
ten must return exactly 400 so the invalid probe cannot create a scan or
report. Each eleventh must be 429 with an integer `Retry-After` equal to the
policy.

Both routes share the IP/data-center counter. On September 6, a hosted capture
and a local repeat throttled POST early after the former 11-second gap. A
POST-only burst after idle time and a paired probe with a 21-second gap passed
the unchanged response checks. The producer now allows both periods to elapse;
historical receipt semantics and release requirements are unchanged. These
observations do not establish a universal hard ceiling:
[Cloudflare documents counter-update delays and non-exact request limits](https://developers.cloudflare.com/waf/rate-limiting-rules/).

The first phase writes only a canonical sanitized probe transcript.
After it finishes, export the provider's Security Events query to a bounded
private JSON file with exact top-level `tool`, `query`, `exportedAt`, and
`events` fields. `tool` contains `name` and `version`. `query` contains
`provider: "cloudflare"`, the private `zoneId`, and canonical `startedAt` and
`endedAt` values spanning both route probes within a five-minute maximum
window. Event objects must expose exactly `ruleId`, `method`, `path`, `action`,
`timestamp`, and the event's base Cloudflare Ray ID as `requestId`. The exporter must
remove IP addresses, URLs, query strings, account ids, and provider payloads
before finalization; an extra event field is a hard refusal.

Finalize only after that export exists:

```bash
npm run ops:evidence:waf:capture -- \
  --finalize \
  --probe-transcript research/ops-evidence/waf-probe-transcript.json \
  --provider-events-export <private-security-events-export.json> \
  --output research/ops-evidence/waf-ceilings.json
```

No provider module is loaded into the process that holds the WAF request
material. Finalization binds the exact probe-transcript and provider-export
byte digests and lengths, the exporter tool/version, the exact provider query
window, and a domain-separated zone reference. It requires exactly one matching
block event for each route. The probe hashes the normalized base ID from the
eleventh response's `Cf-Ray` header; finalization hashes each provider
`requestId` in the same domain and requires an exact match. The POP suffix is
not part of the hash, matching Cloudflare's separate Ray ID and edge-colo
shapes. The committed receipt keeps only `ruleId`, `method`, `path`, `action`,
`timestamp`, and the domain-separated `providerRequestRef`; IP addresses, full
URLs, query values, provider payloads, account ids, and raw request identities
are discarded. The rule id and route must match the pinned policy, each
timestamp must fall inside its corresponding probe window, and concurrent
traffic with another Ray ID cannot satisfy the readback. This exact correlation
is what distinguishes the edge WAF ceiling from an application limiter.
`providerEventReadbackDigest` is derived from those exact redacted event bytes
and is exposed as a release-attestation binding.

The final receipt's `capturedAt` is derived exactly from the provider export's
canonical `exportedAt`; the CLI does not accept a caller-supplied freshness
label. Validation exposes the same instant as `effectiveSourceObservedAt`.

Only route id, ordinal, status, parsed delay, and the domain-separated request
reference for each eleventh response are retained from HTTP responses. Base
URL, raw headers, raw Ray IDs, POST body, response headers other than the
parsed delay and one-way request reference, and all response bodies are
structurally absent from the receipt.

The hosted adapter performs that probe directly, polls a bounded
`firewallEventsAdaptive` GraphQL window, and fails closed if the result reaches
its fixed limit, contains ambiguous correlated events, or does not expose one
matching block event per Ray ID. Raw Rulesets and GraphQL response bytes exist
only under a new mode-`0700` directory in `RUNNER_TEMP`; the process destroys
that directory and verifies absence before it writes or uploads safe output.
The artifact contains exactly `receipt.json` and
`sanitized-provider-manifest.json`. When Cloudflare supplies a whole-second
event time, the adapter treats it as a one-second precision interval and emits
the earliest millisecond in its intersection with the exact local probe
window. It refuses the event when those intervals do not overlap.

The sanitized manifest also carries an exact producer closure: ordered
SHA-256 bindings for the trusted workflow, WAF capture and evidence adapters,
shared canonical serializer and digest sources, TypeScript build
configuration, and package manifest/lockfile. Archive validation recomputes
that closure with `git show` from the authenticated capture run's exact
`head_sha`; current-worktree bytes or a semantically coherent manifest from a
different producer revision cannot satisfy the archive.

After proposing the artifact's exact `receipt.json` bytes at
`research/ops-evidence/waf-ceilings.json`, archive the source run with the
`waf-ceilings` profile in `Archive Hosted Evidence`. Its only source role is
`provider-capture`, its trusted workflow is
`.github/workflows/waf-ceiling-evidence.yml` (removed in commit `2bffb6d1`),
and its selected artifact must be
the exact `site-behavior-waf-ceiling-evidence-<run_id>-<run_attempt>` artifact.
Release readiness accepts the WAF receipt only when this authenticated archive
is digest-enumerated by the measurement carrier.

Failed hosted attempts keep a separate `site-behavior-waf-ceiling-failure-*`
artifact after private-response destruction succeeds. Its `failure.json`
contains only the candidate, fixed route identifiers, attempt ordinals,
timestamps, HTTP statuses and numeric Retry-After values. It preserves the
actual unexpected response even when transcript validation fails. It contains
no response bodies, credentials, raw Ray IDs or release receipt and cannot
satisfy readiness. The workflow still fails on the original contradiction.

When both bounded probes completed, capture still queries provider events even
if a response contradicts the release contract. `providerObservations` records
each successfully parsed query attempt, its time, and the fixed route IDs with
an exact matching rule/action/request event. An empty route list means no match
was observed in that query; it does not prove the WAF was absent. No query entry
means there was no successfully validated provider response. Failed or
incomplete correlation cannot conceal the original response contradiction,
and even complete correlation cannot make that failed transcript acceptable.
Interrupted probes do not query provider events using invented probe windows.

## Bounded, redacted log queries

Export the provider readback to a file outside the repository. The capture
object supplies `candidateCommit`, `deploymentCommit`, `policy`,
`retentionReadback`, `rawResults`, `sourceTool` (`name` and `version`), and the
private `providerQueryId`. Policy is exact and contains:

- provider and private provider policy id;
- configured retention of 1–30 days;
- a canonical UTC query window no longer than that retention;
- a provider limit of 2–1000 results per query;
- ordered `health` (`/api/health`) and `reports` (`/reports/`) queries; and
- the producer's fixed redaction contract.

Each raw result must have a `health` or `reports` query ID in `queryId` and a
timestamp in `observedAt`. Unknown rows invalidate the export. Each query must
have at least one event and fewer events than its limit. At the limit the
export may be incomplete. Use a shorter window and export again. Counts cover
the submitted export only. The producer groups and sorts timestamps and
discards other row fields.

```bash
npm run ops:evidence:log-retention -- \
  --capture <private-provider-export.json> \
  --output research/ops-evidence/log-retention.json
```

The receipt cannot carry a target URL, query value, credential, request body,
payload, or report identifier because result events admit exactly one field:
`observedAt`. `logPolicyDigest` is re-derived from the canonical policy bytes,
and the provider retention readback must equal the policy. The committed
`sourceArtifact` binds the exact private export byte length and SHA-256 digest,
the exporter name/version, a domain-separated digest of the provider query id,
the exact query window, and a digest of the retention readback. The policy id
and retention-readback policy reference are also converted to separate
domain-separated SHA-256 references. The raw query id, policy identifiers, and
provider-specific result fields never enter the receipt.
`capturedAt` is derived exactly from `retentionReadback.readAt`, which must
follow the bounded query window, and the validator exposes that source instant
as `effectiveSourceObservedAt`.

## Independent egress backstop

Create three separate inputs. The small binding JSON contains exactly
`candidateCommit` and `deploymentCommit`. A provider policy
export contains the exact `networkPolicy`. An independently produced failure
probe transcript contains the `failureModeProbe`. Keep the two source artifacts
outside the repository if they contain provider metadata; both must already be
sanitized before this command reads them.

The policy must be owned outside the application process, default-deny, allow
only public TCP 80/443, and contain the canonical private, link-local, and
metadata CIDR sets. It also records domain-separated references for the
controlled collection egress label and NAT identity, plus the coarse public
region. Use an opaque provider NAT identifier. IP literals are refused because
a public reference to a guessable value can identify it.
The positive control is fail-closed to the reviewed
literal `1.1.1.1:443`; IPv6, mapped IPv6, documentation ranges, and alternate
destinations are not accepted as a substitute.

The probe must run outside the application with the application guard
disabled. It records one deny decision for each configured blocked class plus
one allowed public control, all inside one window of at most one minute. Every
observation must occur within 30 seconds of probe completion. Generate the
receipt only from the retained policy export and probe transcript:

```bash
npm run ops:evidence:egress -- \
  --binding <candidate-binding.json> \
  --network-policy-export <provider-network-policy.json> \
  --failure-probe-transcript <independent-probe-transcript.json> \
  --output research/ops-evidence/egress-backstop.json
```

`networkPolicyDigest` is always calculated from the canonical policy. Replacing
it with an arbitrary digest, changing a rule id, or relabeling an allowed
connection as blocked fails verification. The receipt also records the exact
byte length and `sha256:<digest>` of each source artifact. The release
attestation must bind both source-artifact digests; a hand-authored
`outcome: blocked` object without the separately retained policy export and
probe transcript is not accepted by the producer. Provider, policy, firewall
rule, and NAT identities are converted to domain-separated SHA-256 references
before the receipt is committed. Their raw values remain only in the bound
private source artifacts.
The receipt's `capturedAt` is derived exactly from
`failureModeProbe.completedAt`; callers cannot relabel an old probe as fresh,
and validation exposes that instant as `effectiveSourceObservedAt`.

## Same-session staging teardown

Preview the complete fixed deletion surface without loading an adapter or
changing external state:

```bash
npm run ops:evidence:staging-teardown -- --dry-run
```

The plan includes both Workers, custom DNS names, container applications, and
R2 buckets, plus both staging credential sets, the replay fault hook, and the
`durable-replay-staging-runner-registration`. The exact buckets are
`site-behavior-lab-reports-staging` and
`site-behavior-lab-reports-watch-staging`.

The controlled-r2 runner registration is deliberately not a staging teardown
resource. It remains available for freeze activation and both controlled corpus
cycles, then follows the per-cycle runner-destruction receipt lifecycle.

Local use is limited to a preview. Only the hosted
`staging-teardown-evidence.yml` workflow produces teardown evidence.
The hosted ceremony uses the reviewed provider kind
`cloudflare-github-exact-v1`. It combines two bounded direct API clients:
Cloudflare owns the first eleven logical resources and GitHub owns only the
exact repository runner registration. It does not invoke Wrangler because
Wrangler's container JSON command does not expose complete cursor pagination.
Every before inventory finishes before the first mutation. Removal closes the
runner and ingress first, deletes both Workers, revokes the two exact staging
R2 writers before any bucket re-list/delete, then removes containers, buckets,
and the fault-hook surface. The complete twelve-resource after inventory must
prove absence in the same lowercase UUIDv4 session.

Inventory records contain exactly the fixed kind and logical name, sorted
external IDs, state, and an `evidenceArtifact`. Action records contain the same
identity, matching external IDs, the required disposition, a canonical
completion timestamp, and an `evidenceArtifact`. Each artifact has exactly
`kind`, `sessionId`, and `bytes`: inventory uses
`provider-inventory-response`, completed actions use
`provider-removal-response`, and the session id must equal the transcript
session. The internal transcript excludes credentials, tokens, request
headers and account-private payloads. Each external ID in the resulting
receipt must be a SHA-256 reference.

The transcript carries `stagingSourceCommit`, `recordedAt`, the five fixed
session timestamps, and `{before, actions, after}` inventory arrays. The
producer rejects extra fields, hashes each external identifier with a
domain-separated resource binding, hashes every exact sanitized response, and
keeps only structured `{kind, sessionId, digest}` response references. It also
binds the exact transcript byte length and SHA-256. Any surviving resource,
wrong disposition, cross-session response, missing fixed resource, or
non-monotonic timestamp refuses the canonical receipt. So does a transcript in
which no resource was observed present and removed: an all-already-absent
inventory proves only that nothing was there, which is what a rerun of a
completed ceremony produces. Output is create-only
and symlink-safe.

The hosted producer hashes selected facts from its observations. The archive
does not include the source facts needed to recompute every inventory or
removal digest. The receipt alone cannot establish individual object counts
or distinguish a direct deletion from a provider cascade. The final inventory
records the observed absence separately.

This receipt is a pre-candidate durable prerequisite. It carries
`stagingSourceCommit`, `recordedAt`, and the re-derived
`teardownInventoryDigest`, not a future candidate commit.

Release use additionally requires the dedicated `Staging Teardown Evidence`
workflow and its authenticated hosted archive. The workflow may upload only
`receipt.json` and `sanitized-provider-manifest.json`; bounded raw provider
responses are written with mode `0600` under a private `RUNNER_TEMP` directory
inside a create-only mode-`0700` parent. The capture CLI destroys that complete
private directory on both success and failure before either safe file is
created. A missing directory or failed destruction is authoritative failure and
prevents safe-output creation. Neither the workflow artifact nor the later
archive may contain, download, or reconstruct those raw responses. The
safe manifest must also enumerate the exact ordered SHA-256 closure of the
capture workflow,
capture CLI, composite/provider HTTP libraries, strict and canonical JSON
parsers, digest sources, package metadata, and TypeScript build configuration.
Archive validation recomputes that closure from the authenticated capture
`head_sha`; candidate verification then requires every listed source byte to
equal the candidate-approved byte. Missing, extra, stale, or replayed producer
sources fail closed. A local receipt can exercise the schema, but cannot clear
the durable prerequisite while that adapter or the digest-addressed hosted
archive is absent. The hosted archive's subject commit is the unique
pre-candidate commit that first contains the exact receipt bytes;
`stagingSourceCommit` remains the separate replay-deployment identity.
Candidate `C` contains the fixed receipt, never the hosted archive. The
digest-addressed archive is introduced afterward through the append-only
evidence carrier, whose enumerated bytes and authenticated archiver/source
history are verified against `C`.

### Toolchain comparisons

Before provisioning, verify both workflows are enabled on protected
`main`, the [protected adapter](#configure-the-protected-hosted-adapter)
is available and the complete inventory and removal plan has been reviewed.
Restrict the `release-evidence` environment to the `main` branch and require
at least one named user as reviewer. Both workflows check that a listed user
approved this run for this environment. A bypass, a team alone or an
automatically created environment is insufficient. If the reviewer must
be someone other than the dispatcher, enable **Prevent self-review**.
Before creating the scanner, verify the scoped
[provider permissions](#configure-the-protected-hosted-adapter) for Super
Slurper and deploy-hook inventories and exact route and DNS record removal.
Count all Worker scripts in the account. The R2 writer check can examine
at most 20 scripts, including the staging scanner. Stop before provisioning
if the proposed deployment would exceed this limit, if the account has more
than 10 zones or if either staging Worker would exceed 20 versions during
the planned deployments. These are limits of this evidence procedure.
Confirm both builds use the
[same isolated route](go-live-public-scanner.md#isolated-scanner-staging).
Keep the capture workflow and its producer files,
including both package manifests, unchanged on main through archive verification.

Complete capture, approval and the hosted run within 24 hours of the
first staging visit. The one-day lifecycle can otherwise remove an object
after sealing and cause the run to stop, even after earlier removals. If
that window closes, stop writes, reconcile partial changes and wait for
a verified empty bucket listing before capturing and approving fresh targets.
If provisioning stopped after creating the scanner bucket, verify ownership
and complete the [one-day lifecycle step](go-live-public-scanner.md#isolated-scanner-staging)
before capture. Never replace an unfamiliar policy.

This procedure retains the twelve-resource v2 receipt. Even a scanner-only
run requires the runner read token and hosted App to verify that historical
runner registration stayed absent. Skipping that check requires a separately
versioned contract with continued support for these receipts.

1. Finish the [two staging captures](toolchain-epoch.md#3-exact-build-staging-ab)
   and stop new writes. Even if a capture fails, clean up in this session.
   Use the trusted checkout to capture and seal the actual remaining targets
   as described below. Set `TEARDOWN_CANDIDATE_COMMIT` to the exact build
   serving staging. Record its SHA and the independently verified manifest
   digest. A separate build may use only the scanner. All watch resources
   and the staging runner must already be absent.
2. In `release-evidence`, set `STAGING_TEARDOWN_WORKFLOW_COMMIT` to the
   full current protected main SHA and `STAGING_TEARDOWN_SOURCE_COMMIT` to
   the full staged SHA in that manifest. The hosted job executes only main.
   Dispatch `gh workflow run staging-teardown-evidence.yml --ref main`.
   While the run awaits review, check the workflow, SHA, exact inventory,
   account, zone and target digest. Set `STAGING_TEARDOWN_APPROVED_RUN_ID`
   in the environment to that pending run ID before approving it.
   Only the first attempt is eligible. On failure, reconcile actual state
   before a fresh capture and approval. Preserve all partial evidence.
3. Require a successful run and absence of all twelve resources. Record the
   run ID, workflow SHA and immutable artifact ID. Use the [receipt
   verification](#verify-the-original-capture) below in the exact capture
   checkout. Stop before the durable-only copy. Keep the original receipt
   digest and sealed target digest in the private session log. Retire the
   session credentials, target secret and approval variables. Keep the
   environment and reviewer protection for signing.
4. From protected main, submit those reviewed identities for a separate
   archive. Check the inputs and the new run ID before approving signing.

```bash
gh workflow run archive-hosted-evidence.yml --ref main \
  -f capture_run_id="$TEARDOWN_RUN_ID" -f capture_run_attempt=1 \
  -f capture_sha="$TEARDOWN_HEAD_SHA" -f artifact_id="$TEARDOWN_ARTIFACT_ID" \
  -f staging_source_commit="$STAGING_SOURCE_COMMIT" \
  -f receipt_sha256="$TEARDOWN_RECEIPT_SHA256" \
  -f target_manifest_sha256="$STAGING_TEARDOWN_TARGETS_SHA256"
```

Download the verified `staging-teardown-epoch-<archive-run-id>-1` artifact
into a new private directory outside the repository. Retain it before the
90-day expiry. In a full checkout of the verified archive workflow commit
with the pinned toolchain, replay the downloaded tree. Use the absolute
download root containing `research/` and the archive run's exact head SHA.

```bash
ARCHIVE_RUN_ID='<reviewed-archive-run-id>'
ARCHIVER_COMMIT='<40-hex-archive-workflow-head-sha>'
ABS_DOWNLOAD_DIR='<absolute-path-to-downloaded-archive-root>'
test "$(git rev-parse HEAD)" = "$ARCHIVER_COMMIT"
npm ci --ignore-scripts
node node_modules/typescript/bin/tsc -p tsconfig.schema.json
ARCHIVE_RUN_ID="$ARCHIVE_RUN_ID" \
  CAPTURE_RUN_ID="$TEARDOWN_RUN_ID" CAPTURE_RUN_ATTEMPT=1 \
  CAPTURE_SHA="$TEARDOWN_HEAD_SHA" ARTIFACT_ID="$TEARDOWN_ARTIFACT_ID" \
  STAGING_SOURCE_COMMIT="$STAGING_SOURCE_COMMIT" \
  RECEIPT_SHA256="$TEARDOWN_RECEIPT_SHA256" \
  TARGET_MANIFEST_SHA256="$STAGING_TEARDOWN_TARGETS_SHA256" \
  node scripts/archive-hosted-evidence.mjs --verify-staging-epoch \
    --root "$ABS_DOWNLOAD_DIR" --archiver-commit "$ARCHIVER_COMMIT"
```

The signed archive stays with the comparison receipts. This workflow cannot
publish a ref, open a carrier proposal or fulfill a durable release gate.

### Verify the original capture

Authenticate the successful capture run and the artifact digest before
reading the two sanitized files. Record the exact uploaded receipt bytes.
The workflow accepts only attempt 1. Before retiring any variables, record
the approved build and manifest digest from the independent review. Check
both protected values against that record and the downloaded receipt.
Keep these nonsecret shell variables for the archive dispatch and replay.

```bash
set -euo pipefail
umask 077
TEARDOWN_RUN_ID='<successful-run-id>'
TEARDOWN_RUN_ATTEMPT=1
TEARDOWN_HEAD_SHA='<40-character-workflow-head-sha>'
TEARDOWN_ARTIFACT_ID='<immutable-artifact-id>'
STAGING_SOURCE_COMMIT='<reviewed-40-hex-staged-build>'
STAGING_TEARDOWN_TARGETS_SHA256='<reviewed-64-hex-sealed-target-digest>'
test "$(gh variable get STAGING_TEARDOWN_SOURCE_COMMIT --env release-evidence)" = "$STAGING_SOURCE_COMMIT"
test "$(gh variable get STAGING_TEARDOWN_TARGETS_SHA256 --env release-evidence)" = "$STAGING_TEARDOWN_TARGETS_SHA256"
test "$(gh variable get STAGING_TEARDOWN_APPROVED_RUN_ID --env release-evidence)" = "$TEARDOWN_RUN_ID"
test "$(gh variable get STAGING_TEARDOWN_WORKFLOW_COMMIT --env release-evidence)" = "$TEARDOWN_HEAD_SHA"
test "$(git rev-parse HEAD)" = "$TEARDOWN_HEAD_SHA"
TEARDOWN_ARTIFACT_NAME="site-behavior-staging-teardown-evidence-${TEARDOWN_RUN_ID}-${TEARDOWN_RUN_ATTEMPT}"
TEARDOWN_SUBJECT_PATH='research/ops-evidence/staging-teardown.json'
TEARDOWN_HANDOFF_DIR="$(mktemp -d "${TMPDIR:-/tmp}/site-behavior-staging-teardown-handoff.XXXXXX")"
trap 'rm -rf "$TEARDOWN_HANDOFF_DIR"' EXIT
install -d -m 0700 "$TEARDOWN_HANDOFF_DIR/safe"

gh api \
  -H 'Accept: application/vnd.github+json' \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  "repos/iAnonymous3000/site-behavior-lab/actions/runs/${TEARDOWN_RUN_ID}" \
  > "$TEARDOWN_HANDOFF_DIR/run.json"
jq -e \
  --argjson runId "$TEARDOWN_RUN_ID" \
  --argjson runAttempt "$TEARDOWN_RUN_ATTEMPT" \
  --arg headSha "$TEARDOWN_HEAD_SHA" \
  '.id == $runId and .run_attempt == $runAttempt and
   .head_sha == $headSha and .head_branch == "main" and
   .event == "workflow_dispatch" and .status == "completed" and
   .conclusion == "success" and
   .path == ".github/workflows/staging-teardown-evidence.yml"' \
  "$TEARDOWN_HANDOFF_DIR/run.json" >/dev/null

gh api \
  -H 'Accept: application/vnd.github+json' \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  "repos/iAnonymous3000/site-behavior-lab/actions/artifacts/${TEARDOWN_ARTIFACT_ID}" \
  > "$TEARDOWN_HANDOFF_DIR/artifact.json"
jq -e \
  --argjson artifactId "$TEARDOWN_ARTIFACT_ID" \
  --argjson runId "$TEARDOWN_RUN_ID" \
  --arg name "$TEARDOWN_ARTIFACT_NAME" \
  --arg headSha "$TEARDOWN_HEAD_SHA" \
  '.id == $artifactId and .name == $name and .expired == false and
   .workflow_run.id == $runId and .workflow_run.head_sha == $headSha and
   (.digest | test("^sha256:[0-9a-f]{64}$"))' \
  "$TEARDOWN_HANDOFF_DIR/artifact.json" >/dev/null
TEARDOWN_ARTIFACT_DIGEST="$(jq -r .digest "$TEARDOWN_HANDOFF_DIR/artifact.json")"

gh api \
  -H 'Accept: application/vnd.github+json' \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  "repos/iAnonymous3000/site-behavior-lab/actions/artifacts/${TEARDOWN_ARTIFACT_ID}/zip" \
  > "$TEARDOWN_HANDOFF_DIR/artifact.zip"
test "sha256:$(shasum -a 256 "$TEARDOWN_HANDOFF_DIR/artifact.zip" | awk '{print $1}')" \
  = "$TEARDOWN_ARTIFACT_DIGEST"
test "$(unzip -Z1 "$TEARDOWN_HANDOFF_DIR/artifact.zip" | LC_ALL=C sort)" \
  = $'receipt.json\nsanitized-provider-manifest.json'
unzip -p "$TEARDOWN_HANDOFF_DIR/artifact.zip" receipt.json \
  > "$TEARDOWN_HANDOFF_DIR/safe/receipt.json"
unzip -p "$TEARDOWN_HANDOFF_DIR/artifact.zip" sanitized-provider-manifest.json \
  > "$TEARDOWN_HANDOFF_DIR/safe/sanitized-provider-manifest.json"

npm ci --ignore-scripts
npm run build:schema
TEARDOWN_VERIFY_JSON="$(node scripts/staging-teardown-hosted-capture.mjs \
  --verify --directory "$TEARDOWN_HANDOFF_DIR/safe")"
test "$(printf '%s' "$TEARDOWN_VERIFY_JSON" | jq -er .stagingSourceCommit)" = "$STAGING_SOURCE_COMMIT"
test "$(printf '%s' "$TEARDOWN_VERIFY_JSON" | jq -er .targetManifestSha256)" = "$STAGING_TEARDOWN_TARGETS_SHA256"
TEARDOWN_RECEIPT_SHA256="$(shasum -a 256 \
  "$TEARDOWN_HANDOFF_DIR/safe/receipt.json" | awk '{print $1}')"
test "$(printf '%s' "$TEARDOWN_VERIFY_JSON" | jq -r .receiptSha256)" \
  = "$TEARDOWN_RECEIPT_SHA256"

```

### Preserve the hosted receipt and archive it after `C`

**Durable releases only.** The durable archive profile is unavailable.
Keep the following procedure for review. Toolchain comparisons stop before
this copy. A durable handoff may introduce the receipt only after the
`P` to `F` transition and soak and before selecting candidate `C`.
Copy the hosted receipt byte-for-byte. Continue in the same shell after
verification.

```bash
test ! -e "$TEARDOWN_SUBJECT_PATH"
install -m 0600 "$TEARDOWN_HANDOFF_DIR/safe/receipt.json" \
  "$TEARDOWN_SUBJECT_PATH"
cmp -s "$TEARDOWN_HANDOFF_DIR/safe/receipt.json" "$TEARDOWN_SUBJECT_PATH"
test "$(shasum -a 256 "$TEARDOWN_SUBJECT_PATH" | awk '{print $1}')" \
  = "$TEARDOWN_RECEIPT_SHA256"
npm run ops:evidence:verify -- --evidence "$TEARDOWN_SUBJECT_PATH"
```

### Retire teardown authorities only after authoritative success

Do not automate credential retirement inside the hosted teardown job. A
partial attempt needs the same narrowly scoped authorities to inventory its
survivors, seal a new exact target, and resume safely. Keep those authorities
only for that bounded recovery window.

Recovery is component-specific. Capture any surviving scanner route and
record, plus the watch custom domain, records and dedicated certificate
if applicable. Seal a new manifest before resuming bounded deletions. An
absent Worker with its own Durable Object namespace still present is not
resumable by this adapter. Preserve the authorities and escalate for the
separately reviewed manual tombstone or tombstone-deployment path; do not mark
the run complete, retire credentials, or turn the orphan into an all-absent
target.

After the exact successful run and immutable artifact have been authenticated,
the safe directory has verified, and its receipt proves every contracted
resource absent, retire the ceremony's authority before doing unrelated work:

1. Using a separate maintainer credential that is not one of the teardown
   tokens, revoke all six Cloudflare API tokens supplied as
   `STAGING_TEARDOWN_CF_COMPUTE_TOKEN`, `STAGING_TEARDOWN_CF_DNS_TOKEN`,
   `STAGING_TEARDOWN_CF_R2_TOKEN`,
   `STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN`,
   `STAGING_TEARDOWN_CF_OBSERVATION_TOKEN`, and
   `STAGING_TEARDOWN_CF_DEPLOY_HOOKS_TOKEN`. Verify that each exact public
   token id/name is absent. Never record or re-display a token value.
2. Delete every teardown secret from the protected `release-evidence`
   environment, including the sealed target JSON, all six Cloudflare tokens,
   and `STAGING_TEARDOWN_RUNNER_APP_PRIVATE_KEY`. Delete the teardown-only
   variables `STAGING_TEARDOWN_APPROVED_RUN_ID`,
   `STAGING_TEARDOWN_WORKFLOW_COMMIT`, `STAGING_TEARDOWN_SOURCE_COMMIT`,
   `STAGING_TEARDOWN_PROVIDER_KIND`,
   `STAGING_TEARDOWN_TARGETS_SHA256`, `STAGING_TEARDOWN_CF_ZONE_ID`, and
   `STAGING_TEARDOWN_RUNNER_APP_CLIENT_ID`. Keep the shared
   `CLOUDFLARE_ACCOUNT_ID` variable for the next staging teardown. The
   lifecycle and durable-restart workflows were removed in `2bffb6d1`.
3. Disable the dedicated runner-administration App key and uninstall or disable
   that repository-only App installation when it has no other approved use.
   The job's installation tokens were already revoked by the capture code;
   removing the protected private key and installation closes the longer-lived
   minting authority.

The GitHub cleanup is name-only and accepts no secret values:

```bash
(
set -euo pipefail
teardown_secret_names=(
  STAGING_TEARDOWN_TARGETS_JSON
  STAGING_TEARDOWN_CF_COMPUTE_TOKEN
  STAGING_TEARDOWN_CF_DNS_TOKEN
  STAGING_TEARDOWN_CF_R2_TOKEN
  STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN
  STAGING_TEARDOWN_CF_OBSERVATION_TOKEN
  STAGING_TEARDOWN_CF_DEPLOY_HOOKS_TOKEN
  STAGING_TEARDOWN_RUNNER_APP_PRIVATE_KEY
)
teardown_variable_names=(
  STAGING_TEARDOWN_APPROVED_RUN_ID
  STAGING_TEARDOWN_WORKFLOW_COMMIT
  STAGING_TEARDOWN_SOURCE_COMMIT
  STAGING_TEARDOWN_PROVIDER_KIND
  STAGING_TEARDOWN_TARGETS_SHA256
  STAGING_TEARDOWN_CF_ZONE_ID
  STAGING_TEARDOWN_RUNNER_APP_CLIENT_ID
)
for name in "${teardown_secret_names[@]}"; do
  gh secret delete "$name" --env release-evidence
done
for name in "${teardown_variable_names[@]}"; do
  gh variable delete "$name" --env release-evidence
done

remaining_secret_names="$(
  gh secret list --env release-evidence --json name --jq '.[].name'
)"
remaining_variable_names="$(
  gh variable list --env release-evidence --json name --jq '.[].name'
)"
require_absent() {
  local name="$1" remaining
  while IFS= read -r remaining; do
    if [[ "$remaining" == "$name" ]]; then
      printf 'Still present: %s\n' "$name" >&2
      return 1
    fi
  done <<<"$2"
  return 0
}
for name in "${teardown_secret_names[@]}"; do
  require_absent "$name" "$remaining_secret_names" || exit 1
done
for name in "${teardown_variable_names[@]}"; do
  require_absent "$name" "$remaining_variable_names" || exit 1
done
unset remaining_secret_names remaining_variable_names \
  teardown_secret_names teardown_variable_names
)
```

Record only the UTC retirement time, the six revoked Cloudflare token
ids/names, the GitHub App installation/key disposition, and the name-only
absence readback for the protected secrets and variables in the private
ceremony log. Do not copy that private log, target JSON, or credential material
into the repository or hosted evidence archive.

Commit that one byte-exact subject through normal review before `C`, and record
the protected-main commit that first introduced it. After merge, re-read that
Git object rather than trusting the proposal branch SHA:

```bash
git fetch origin main
TEARDOWN_SUBJECT_COMMIT="$(git log origin/main --diff-filter=A \
  --format=%H -- research/ops-evidence/staging-teardown.json)"
[[ "$TEARDOWN_SUBJECT_COMMIT" =~ ^[0-9a-f]{40}$ ]]
test "$(git show \
  "${TEARDOWN_SUBJECT_COMMIT}:research/ops-evidence/staging-teardown.json" \
  | shasum -a 256 | awk '{print $1}')" = "$TEARDOWN_RECEIPT_SHA256"
```

Only `receipt.json` becomes the candidate-resident subject. The sanitized
provider manifest remains in the authenticated safe artifact and later hosted
archive; do not commit a second loose copy. The private provider-response
directory was destroyed before the safe artifact existed and must never be
downloaded, reconstructed, or placed in the repository.

After selecting `C`, the durable `staging-teardown` profile requires exactly one
`provider-capture` source, its original immutable artifact and an append-only
proposal under `research/hosted-evidence/staging-teardown/<receipt-sha256>/`.
Keep this gate closed until the durable profile and its proposal workflow
are available. An all-absent rerun cannot replace the original capture.

Before the final carrier can verify, every generated archive file must appear
exactly once in `research/measurement-candidate-binding.json` as
`hosted-evidence-archive`, `change:"added"`, with its own SHA-256. The complete
`C..S` history must remain a linear single-parent evidence-only chain, and its
changed paths must be set-equal to the binding. A directory digest, loose copy
of the sanitized manifest, or archive that is not digest-enumerated cannot
substitute for that carrier.

### Configure the protected hosted adapter

Do not provision these authorities until the teardown blast radius is approved.
The `release-evidence` environment must require reviewers, and its App must be
installed only on `iAnonymous3000/site-behavior-lab`. In addition to the
[run and commit bindings](#toolchain-comparisons), configure these protected
environment variables:

- `STAGING_TEARDOWN_PROVIDER_KIND=cloudflare-github-exact-v1`;
- `STAGING_TEARDOWN_TARGETS_SHA256`, the generator-reported SHA-256 of the
  canonical strict target manifest;
- `CLOUDFLARE_ACCOUNT_ID`, the exact 32-hex account identity independently
  checked against the manifest;
- `STAGING_TEARDOWN_CF_ZONE_ID`, the exact 32-hex staging zone identity
  independently checked against the manifest; and
- `STAGING_TEARDOWN_RUNNER_APP_CLIENT_ID`, the GitHub App client id (never the
  deprecated numeric App id).

Configure these protected environment secrets:

- `STAGING_TEARDOWN_TARGETS_JSON`, the sealed generator output;
- `STAGING_TEARDOWN_CF_COMPUTE_TOKEN`, restricted to the exact account with
  **Workers Scripts Write** and **Containers Write**. This token also lists
  custom domains and detaches a reviewed watch custom domain.
- `STAGING_TEARDOWN_CF_DNS_TOKEN`, restricted to the `sitebehavior.org` zone
  with **DNS Write** and **Workers Routes Write**. These permissions extend
  across the zone. Review the exact route and record before granting them.
  Do not grant certificate writes for scanner staging. Only a separate
  durable run with a sealed dedicated watch pack requires
  **SSL and Certificates Write**.
- `STAGING_TEARDOWN_CF_R2_TOKEN`, an **account-owned API token** restricted
  to the exact account with
  **Workers R2 Storage Write**. This authority performs only the reviewed
  bucket/object/configuration reads and exact object/bucket deletes. Cloudflare
  does not offer a bucket-name-scoped authority for every endpoint used here,
  so the adapter pins the two exact names and complete bucket, configuration,
  and object projections immediately before mutation;
- `STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN`, restricted to the exact account with
  **Account API Tokens Read** and **Account API Tokens Write**. Cloudflare does
  not offer token-id-scoped revocation authority, so the adapter repeats the
  exact id/name/canonical-policy comparison immediately before each DELETE.
  Each external-writer proof also resolves the current provider permission-
  group directory with this authority and classifies Storage, Bucket Item, and
  Data Catalog write policies by provider id; an omitted policy-group display
  name cannot hide a live R2 writer;
- `STAGING_TEARDOWN_CF_OBSERVATION_TOKEN`, a read-only **user-scoped API token**
  restricted to the exact account, with **Zone Read**, **Workers CI Read**,
  **Workers Scripts Read**,
  **Pipelines Read**, and **Workers R2 Data Catalog Read**. Its zone resources
  must include every zone in that one account, with **Email Routing Rules
  Read** and **Workers Routes Read** for those zones. Cloudflare's Worker Builds
  API rejects account-owned tokens. The Event Subscriptions inventory is
  authorized by the already-required Workers Scripts Read permission, so do
  not add redundant Queues authority. The wider all-account-zone
  read is necessary because a route or Email Routing rule in any of the
  account's zones can still target a Worker being deleted. Do not restrict this
  token to only `STAGING_TEARDOWN_CF_ZONE_ID`.
- `STAGING_TEARDOWN_CF_DEPLOY_HOOKS_TOKEN`, a separate short-lived
  **user-scoped API token** restricted to the exact account with only
  **Workers CI Write**. Cloudflare requires this permission for
  [List deploy hooks](https://developers.cloudflare.com/api/builds/deploy-hooks/methods/list/).
  Review the account-wide write access before issuance and limit the lifetime
  to the approved teardown and recovery window. The dedicated client permits
  only `GET /accounts/{account_id}/builds/workers/{script_name}/deploy_hooks`
  for a sealed staging Worker. Never use this credential for a write or for
  local target capture. Keep both observation tokens read-only. A 403, an
  incomplete inventory or any attached hook blocks Worker deletion.
- `STAGING_TEARDOWN_RUNNER_APP_PRIVATE_KEY`, for a repository-only App.
  Use **Administration read** for scanner comparisons. Inventory requires
  only a read token, even if the installation can grant more. Only a
  same-commit teardown with a reviewed runner to unregister requires
  **Administration write**. The capture process signs a GitHub App JWT
  from the protected client ID and private key, resolves the installation
  through the canonical repository endpoint and requests the exact
  permission for `site-behavior-lab`. It refuses an
  all-repositories installation, any extra effective token permission other
  than GitHub's implicit Metadata read, or any mint response that does not name
  exactly `iAnonymous3000/site-behavior-lab`. The approximately one-hour token
  is cached only while more than five minutes remain and is then re-minted;
  every superseded token is revoked before its replacement becomes usable,
  and the final current token is revoked on both successful and failed capture
  paths. A syntactically usable token from a 201 response is registered for
  cleanup immediately after bounded strict parsing and before the fallible raw
  sink; raw-response persistence failure remains authoritative while the token
  must still be revoked. Each revocation can retry transport failures and
  HTTP 500, 502, 503 or 504 twice within a shared retry limit. Only the
  [documented 204 response](https://docs.github.com/en/rest/apps/installations#revoke-an-installation-access-token)
  confirms revocation. A missing confirmation, an authorization error or
  a private sink error still blocks the receipt. The checked refresh ceiling
  and derived App request budget
  are the exported
  `STAGING_TEARDOWN_GITHUB_APP_TOKEN_REFRESH_MAX_COUNT` and
  `STAGING_TEARDOWN_GITHUB_APP_REQUEST_BUDGET` values in
  `scripts/staging-teardown-github-app-token.mjs`; do not substitute a stale
  prose refresh count. The adapter accepts only runner id/name plus the
  exact sorted labels `Linux`, `X64`, `durable-replay-staging`, and
  `self-hosted`, with `busy=false` and `status=offline`. Stop the exact staging
  runner service and confirm it is offline before dispatch; an online idle
  runner is still eligible to accept a queued job and is refused.

The six Cloudflare secrets must be pairwise distinct. The mutation clients
permit only GET and DELETE, and every operation uses only the client holding
the corresponding authority. The observation token is used only for bounded
GET inventories. The deploy-hook client has a separate budget of four GETs,
one during inventory and one immediately before deletion for each of at most
two present Workers. A scanner-only run needs at most two. The separate App
credential client additionally permits only the canonical JSON POST needed to
mint an installation token, with a 16 KiB request-body ceiling. It additionally
reserves one bounded `DELETE /installation/token` for every possible mint,
including final cleanup.

All clients follow no redirects, cap each response at 1 MiB
in one fixed buffer, parse provider and target JSON with the
duplicate-key/depth-safe strict parser, and apply a surface-specific page cap
no greater than the global ten-page ceiling. The
manifest permits at most 20 exact DNS records and 180 R2 object keys across the
two buckets. Every helper client has a local ceiling of 250 requests, while
all helpers using the same credential also consume one shared cumulative
per-authority request/deadline ledger; constructing another helper cannot reset
that ledger. Those ceilings reserve enough of each authority's checked budget
to finish re-inventory after its first destructive call. The canonical target
is also capped at 48 KiB so every sealed file accepted by the generator fits
the GitHub Actions secret that carries it. In the scanner-only fixture the
70th saved report brings the two-object inventory to 140 keys and the sealed
size to 48,570 bytes. The 71st reaches 49,159 bytes and is refused. This
depends on other metadata. Budget for one comparison per deployment pair.

The authoritative per-client proof,
aggregate request-duration ceiling, and non-provider reserve are
`STAGING_TEARDOWN_PROVIDER_REQUEST_BUDGET_PROOF`,
`STAGING_TEARDOWN_PROVIDER_WORST_CASE_MILLISECONDS`, and
`STAGING_TEARDOWN_WORKFLOW_NON_PROVIDER_RESERVE_MILLISECONDS` in
`scripts/staging-teardown-provider-adapters.mjs`. The committed
`timeout-minutes` in `.github/workflows/staging-teardown-evidence.yml`
must cover their checked sum. A durable-producer test checks the workflow
against this bound.

Container and watch pack removal can poll six times over 50 seconds, with
no second deletion request. Final inventory is read-only. A failed transport
or HTTP 500, 502, 503 or 504 can retry the affected GET twice. A still-listed
resource can require a fresh observation. Both draw from at most 16 extra
reads across the session and the normal per-client and per-credential limits.
Incomplete inventories, invalid replies and unconfirmed absence still stop
the run. For a backwards clock step of at most 100 ms, the recorder waits
and samples again once. Only an actual non-decreasing time is accepted.

No copied timeout or request total in this runbook overrides those source
constants. An object key with a
`.` or `..` path segment is refused before inventory; other reserved and
Unicode bytes are percent-encoded while key slashes remain literal.

Before provisioning, verify that the account-owned **Workers R2 Storage
Write** token passes both the account token verification endpoint and the
[Super Slurper job inventory](https://developers.cloudflare.com/api/r2/super-slurper/jobs/methods/list/).
Use `GET /accounts/{account}/slurper/jobs?limit=50&offset=0` and increment
the offset by 50 until a short page proves completion. This endpoint can
return a bare array, including `[]` for no jobs, or a success envelope with
an array in `result`. The format must stay consistent across pages. A 403,
incomplete inventory, or running or paused job with either staging bucket
as its R2 source or target blocks provisioning. Do not add unrelated
permissions or substitute a different authority.

The provider proof enumerates account-owned API tokens, active deployed Worker
versions and their direct R2 bindings, Pipeline R2 sinks, Super Slurper jobs,
and R2 Data Catalog warehouses. That is not an exhaustive R2 proof. Cloudflare
REST does not enumerate incomplete multipart uploads or S3-only encryption
state, and it does not expose an exhaustive account inventory of user-owned R2
credentials, dashboard-created S3 credentials, derived temporary credentials,
or credentials already handed to an external process.

Before dispatch, the protected-environment reviewer must record independent
operator confirmation in the private log for both bucket names. For a
scanner-only comparison, verify the watch bucket stayed absent. Confirm each
provisioned bucket was created exclusively for this session, was never shared
and used only default encryption, with no S3-only or SSE-C state. Confirm no
client used multipart upload and none remains outstanding. Otherwise stop
until an exact one-day abort-incomplete-multipart lifecycle has been verified
and its full interval has elapsed.

Confirm the six teardown tokens are exclusive to this session, all writers
have stopped and no unenumerable user-owned, temporary or externally held
credential can write either bucket throughout teardown. The sanitized receipt
cannot establish these facts. Missing or uncertain confirmation blocks teardown.

Worker deletion never uses `force=true`. Immediately before each non-force
DELETE, the adapter rechecks the reviewed immutable Worker id against its
script name, the exact `SCANNER` / `ScannerContainer` namespace id, and the
account namespace list. It requires the exact Worker attachment graph to show
no custom domain, queue consumer, Worker service binding, dispatch-namespace
outbound, Tail Worker consumer, or external Durable Object reference. It also
requires the Wrangler-compatible references and Tail-producer endpoints to
show no incoming service, Pages Function, external Durable Object, dispatch
outbound, or tail producer; independently lists every account custom domain
and refuses any whose service still names the Worker; enumerates all zones in
the account for classic routes and Email Routing actions; refuses Worker-build
Event Subscriptions; and requires empty Worker Builds triggers/deploy hooks,
the exact target-pinned stopped-build history with no live build, and an empty
script cron list. The complete build inventory brackets the final sealed Worker
projection so a build cannot finish and deploy unnoticed between those reads.
workers.dev and preview ingress must be disabled, and settings may contain no provider-
resource binding beyond plain text, secrets, and the one reviewed Durable
Object namespace. The exact own namespace must disappear
atomically with the Worker. Cloudflare exposes no direct namespace DELETE API:
if a Worker is absent but its own namespace remains, the adapter refuses every
mutation. Stop, re-cut the candidate, and obtain a separately reviewed manual
tombstone or tombstone-deployment escalation, such as a deleted-export
tombstone migration; this adapter never silently deploys one.

Cloudflare can omit `total_pages` from Email Routing rule lists. Teardown
derives the page count from the stable `total_count` and the requested
page size of 50. It checks every rule across both possible pages per zone
and rejects contradictory totals, incomplete pages, repeated IDs and
unknown continuation fields. It checks each catch-all separately.

The Worker version list can return a null error list on success and omit
the total page count. Both readers check the item count and stable total
across at most two ten-item pages. They reject unknown continuations.
A fully qualified Durable Object reference must match the binding and
the namespace ID. Its name must agree with both the attachment graph and
the account namespace inventory.

Only the sealed route on the approved zone may target the scanner during
initial inventory. Both the route list and direct read may include
`request_limit_fail_open` only when its value is exactly `false`. The
sealed route retains its ID, pattern and script. Before deleting it, the
adapter repeats the inventory and checks
the route by ID against the sealed pattern and script. It proves the route
absent before deleting the exact DNS record. Any conflicting route or route
still attached at Worker deletion blocks cleanup.

Each container target independently pins the application id/name, its
`durable_objects.namespace_id`, resolved image and application state, complete
deployments and rollouts, and a privacy-safe digest of every inactive Durable
Object row. The application may omit `jobs` or set it exactly to `false`;
`jobs:true`, `jobs:null`, or any other value selects or ambiguously represents
provider job mode, whose separate queue the instance API cannot prove drained.
The adapter completely
paginates the pinned Wrangler application-
instances endpoint during initial inventory and again immediately before both
Worker and application deletion. Any live/nonterminal instance, any inactive
row still carrying a deployment or placement id, pagination gap, or digest
drift refuses before mutation. A container that survives its Worker therefore
remains exactly recoverable. A container may be treated as a cascade only
after deletion of its specifically mapped Worker; every explicit container
DELETE must converge to an exact-id 404.

The scanner can retain a single healthy host while its container is stopped.
For this case only, the capture and hosted adapter must agree on all of the
following before any removal and again before deleting the Worker or application.

- The default-policy scanner application has one slot and one matching
  deployment. The account, application, version, image, namespace and
  placement identities agree. Job mode and active rollouts are forbidden.
- The placement reports a running host with a stopped container, no actor
  or readiness fields and a last update more than 15 minutes ago. The host
  is the only healthy slot. Every other health counter is zero, including
  active and assigned. There are no errors.
- The live instance list must be explicitly empty. Require complete rollout
  and Durable Object inventories. Both can be empty. Every retained object
  must be detached, with neither a deployment ID nor a placement ID.
- A version 1 scanner with no rollout can retain exactly one detached
  `cf-singleton-container` object. Its assignment must be at or after
  application creation and at or before the stopped placement's last update.
  Verify the image against the single activation record.
- For a two-build comparison with retained history, require one completed
  automatic rollout from version 1 to 2 and one detached Durable Object.
  Verify the previous and target image
  digests against the two activation records. Require an image-only change,
  one completed 100% step, and no later activity. Require the rollout and
  application health counters to agree, including zero assignments.
- Every original projection remains sealed. A change in any of their
  digests blocks deletion. The watch application cannot use this rule.

On the next authorized teardown, use the existing instances read immediately
before application removal to check whether the detached singleton survives
Worker removal. Record the before and after counts and the outcome in the
epoch record without provider identifiers. The provider's behavior here is
unconfirmed. If the row disappears, preserve the refusal and re-inventory
the survivors. Do not loosen the digest check or attempt another deletion
using the old target.

Zero live scanner instances alone cannot prove that staging has drained. Record
authenticated evidence for the workload that ran.

- **Durable replay** requires a separate staging ledger readback proving
  both replay jobs completed and neither application has queued, running,
  publishing, retryable or restart-scheduled work.
- **Synchronous v3** does not create replay jobs. Retain the `capture-v3`
  receipts for completed panels. Each visit records the report ID and
  `reportWireSha256` after the authenticated persisted report matches the
  synchronous response. For an interrupted capture, preserve partial evidence
  and reconcile every submitted request against authenticated staging records.
  A timeout alone cannot establish completion.

Stop all canary and scheduler writes. Verify no work remains in flight and
wait through the configured 15-minute container sleep interval before sealing
the target. Require zero live container instances. A retained host must
meet every idle-scanner check above. Missing drain evidence blocks teardown.

### Generate and seal the exact target manifest

The private target manifest uses schema version 2. Recapture old targets
from the provider. The adapter kind, twelve logical resources and release
receipt schema stay unchanged.

Never author or hand-populate the destructive JSON shape. The primary path is
`staging:teardown-targets --capture`: it generates the canonical all-absent
shape for the exact replay source commit and account/zone identities, fills it
from fresh bounded provider reads, validates it, and writes one create-only
mode-`0600` captured manifest. It creates the requested private provider-
response directory itself at mode `0700`, writes each exact decoded response-
body byte sequence once as a strictly indexed mode-`0600` file, and destroys
that entire directory before
the captured manifest writer becomes reachable. A capture refusal writes no
manifest. The output preflight checks for a new file in a private mode-`0700`
directory before credential reads. Provider errors remain generic.

For each present Worker, capture and the hosted preflight require exactly one
plain-text `SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT` binding in the current
version settings matching the staged commit. Sealing refuses to change a
draft's commit, account or zone. During recovery with both Workers gone,
the commit remains an operator assertion. Reconcile it against the original
deployment records before approving cleanup.

Provision six pairwise-distinct read credentials. The command accepts each
secret only in its named environment variable or, preferably, through the
corresponding `_FILE` variable naming a current-user-owned, non-symlink,
mode-`0600` file:

- `STAGING_TEARDOWN_CAPTURE_CF_COMPUTE_READ_TOKEN_FILE`: exact-account
  **Workers Scripts Read** and **Containers Read**, for Durable Object
  namespace, Worker-domain, container application, deployment, rollout, and
  instance inventories;
- `STAGING_TEARDOWN_CAPTURE_CF_DNS_READ_TOKEN_FILE`: **Zone Read**,
  **DNS Read**, **Workers Routes Read** and **SSL and Certificates Read**
  for `sitebehavior.org` only. Verify zone ID, name and account ownership
  independently of the fields returned on individual DNS records.
- `STAGING_TEARDOWN_CAPTURE_CF_R2_READ_TOKEN_FILE`: exact-account **Workers
  R2 Storage Read**;
- `STAGING_TEARDOWN_CAPTURE_CF_TOKEN_READ_TOKEN_FILE`: exact-account
  **Account API Tokens Read**;
- `STAGING_TEARDOWN_CAPTURE_CF_OBSERVATION_READ_TOKEN_FILE`: a user-scoped
  token restricted to the exact account with **Workers Scripts Read** and
  **Workers CI Read**, because Worker Builds refuses an account-owned token;
  and
- `STAGING_TEARDOWN_CAPTURE_GITHUB_APP_READ_TOKEN_FILE`: a short-lived
  installation token minted separately from an App installed only on
  `iAnonymous3000/site-behavior-lab`, with repository **Administration read**
  plus GitHub's implicit Metadata read and no other repository permission.

The capture code enforces credential separation, endpoint/client separation,
GET-only requests, response and page bounds, no redirects, strict JSON, and an
execution ceiling below the installation token's one-hour lifetime. It cannot
inspect how an operator minted or scoped a token. Before capture, independently
prove the six effective permission/resource sets, the exact repository-only
App installation, and sufficient remaining GitHub token lifetime. Never reuse
the later destructive adapter's write authorities for this read ceremony.

When `workers/scripts-search` returns `result_info`, capture validates every
numbered page. Only if `result_info` is absent can capture accept a first
page with fewer than 100 rows. It then requires a one-to-one match against
the independently fetched, unfiltered `workers/scripts` list for the entire
account. Each search row's `script_name` must match the script's `id`, its
immutable `id` must match the script's `tag`, and both `created_on` and
`modified_on` must match exactly. A full unnumbered page, malformed metadata,
duplicate, missing or mismatched row stops capture.

A present target pins all of the following, not merely its display name:

- each Worker's immutable `scripts-search?id=` id, script name, creation and
  modification instants, latest script ETag, exact Durable Object
  binding/class/namespace, mapped container, sorted secret-name set, complete
  bounded version state, and canonical SHA-256 projections of version
  settings, script settings, deployments, each version's metadata, and each
  version's resources, plus the privacy-safe digest of the complete bounded
  stopped Worker Builds history;
- the scanner route ID, pattern and script in the verified zone, and each
  matching DNS record's id/type/name/content/proxied/TTL/priority/comment/tags/settings
  and creation and modification instants;
- for watch staging only, the custom domain's id and `cert_id` and the
  full dedicated Advanced Certificate pack projection and matching SHA-256,
  including pack id/type/status/one-host set plus every nested certificate's id,
  exact host set and status;
- each container's application id, mapped Worker and namespace, resolved image
  digest, and canonical SHA-256 projections of the complete application,
  deployment set, fully paginated rollout set, and inactive Durable Object
  instance rows; `jobs` must be absent or exactly `false`, and no live
  placement is an acceptable target state;
- each R2 bucket's name, creation date, jurisdiction, location, storage class,
  exact one-day lifecycle rule, disabled managed `r2.dev` bucket id/domain, and
  every object key with ETag, size, last-modified instant, SSE-C state, storage
  class, custom metadata, and HTTP metadata; and
- each account-owned staging token's id, canonical name, complete policy array,
  and canonical policy SHA-256; the exact fault-hook binding state; and the
  offline runner's id, name, and exact labels.

The account-wide Durable Object namespace API documents ownership fields as
optional. That does not make an ownerless row safe to ignore: capture refuses
any row without a nonempty `script`, because it cannot exclude an orphaned
canonical namespace. A row with a validated noncanonical script may omit its
class; either canonical script requires the exact reviewed class/id linkage.

For Durable Object namespaces, both capture and teardown derive an
omitted page total from the exact count and page size. The Worker domain
inventory must fit one complete page. Both listings accept `errors: null`
on a successful response and verify unique IDs and consistent totals.
Container application and instance inventories accept a short terminal
page with the requested `per_page` and no next token. A full page still
requires a fresh continuation token. An active placement blocks cleanup.

The staging endpoint and the `_default_` credential-policy resource IDs
select two exact bucket names in the reviewed account's default jurisdiction.
Capture and teardown list only the default jurisdiction. Every bucket and
event notification request must explicitly set `cf-r2-jurisdiction` to
`default`, including every object and bucket DELETE. A same-name bucket in
another jurisdiction is outside the approved scope. No access to other
jurisdictions is required for this inventory.

Both operations follow every inventory cursor and check each target with
a direct GET. A missing listing requires HTTP 404 with Cloudflare error
code `10006` for that exact bucket. A denied read, a duplicate name, a
nondefault jurisdiction in the response or conflicting identities stops
the operation. When the listing omits the location, capture records the
direct GET's location. Teardown checks that identity against the sealed
manifest before cleanup and again immediately before each bucket removal.
After cleanup it verifies absence again. The account-wide checks for
other writers still apply.

R2 can return the same region as `WNAM` or `wnam`. Both readers record
known all-uppercase and all-lowercase location codes in lowercase.
They reject mixed case and unknown regions. An unfiltered
[List Objects](https://developers.cloudflare.com/api/r2/objects/methods/list/)
response may omit `result_info` only on a page shorter than requested
with no continuation or grouping fields. When present, the metadata must
include a boolean `is_truncated`. A truncated page needs a fresh cursor.
The CORS endpoint alone may report an absent policy with HTTP 404 and
Cloudflare code `10059`. A missing bucket or a denied read still blocks
removal. On a successful Sippy configuration read, the staging buckets
may return JSON labeled as UTF-8 plain text. The strict JSON parser still
runs and the migration service must be disabled.

All projection digests are SHA-256 over the adapter's shared normalized
canonical projection bytes, not over a raw provider envelope or ordinary JSON
output. The GET-only generator and destructive runtime import the same
projectors. The sealer validates those facts and recomputes the two credential-
policy digests; it never invents Worker, container, DNS, certificate, bucket,
or object state. A resource not provisioned remains explicitly
`expectedPresent:false`; it is never omitted.

Each target token policy must be one allow-only exact-bucket resource with only
permission group id `2efd5506f9c8494dacb1fa10a3e7d5b6` / name `Workers R2
Storage Bucket Item Write`; account and wildcard resource selectors are
refused.

Only the watch target can include a custom domain. It must pin its generated
Advanced Certificate pack. Detaching the domain can remove the pack, start
its removal or leave it in place. Verify the exact pack after detaching and
never send another delete for a pack already being removed. A
certificate pack may be named only when it is type `advanced`, its exact host
set is the single corresponding staging hostname, every nested certificate has
that same exact host set, and its explicit projection hashes to
`certificatePackSha256`. When the custom domain is present, exactly one child
id must equal the domain's pinned `cert_id`. A domain-absent recovery target
keeps `workerDomainCertId:null` and may seal a still-present pending pack with
zero certificate children. An off-host child always refuses capture.

The manifest deliberately does not turn every negative preflight into a
caller-supplied assertion. Before Worker deletion the adapter itself requires
empty Worker Builds triggers/deploy hooks, a complete target-pinned stopped
build history with no queued/initializing/running execution, account-wide Email
Routing Worker actions, Worker-build Event Subscriptions, and classic Worker routes, in
addition to its service, queue, Tail, dispatch, cron, custom-domain, and
Durable Object dependency checks. Before R2
deletion it itself requires empty CORS, object-lock, event-notification, custom
domain, Sippy, and Data Catalog attachments and compares the exact managed
domain and lifecycle configuration. Do not add hand-authored fields to stand
in for those live readbacks.

Each DNS target has `expectedPresent:true` when any component survives.
For the scanner, `workerRoute` is null or contains the provider ID, pattern
`scan-staging.sitebehavior.org/*` and script `site-behavior-lab-scanner-staging`.
The only permitted scanner record is a single proxied AAAA pointing to
`100::` with automatic TTL. Fresh capture supports route-only and record-only
recovery. Reject any scanner custom domain or live pack that names the
scanner hostname explicitly. Shared wildcard certificates stay outside the
deletion manifest.

The watch target independently tracks the custom domain, exact DNS records
and dedicated certificate pack. After a detach, fresh capture sets
`workerDomainExpectedPresent:false`, `workerDomainId:null` and
`workerDomainCertId:null` and retains any remaining records and pack.
A pack already in `pending_deletion` remains a recoverable present
component. The runtime verifies its captured projection and resumes bounded
convergence without a second DELETE. A terminal `deleted` pack is absent from a
new capture. All reviewed hostname components must still be present before
the first mutation, except a pack that was already pending deletion at
review. For that pack the receipt records completion of an existing removal,
which may involve no new delete request.

Keep capture, seal, verification, protected-environment upload, and local
destruction inside the disposable subshell below. The sealed JSON reaches
GitHub only over standard input. On a private terminal, review each exact
resource, the account, zone and build against your session inventory. Record
the displayed SHA-256 and staged commit in the private session log before
confirming. The subshell discards its variables and files on exit. Use the
recorded digest for the [handoff check](#verify-the-original-capture).

```bash
(
set -euo pipefail
umask 077
TEARDOWN_CANDIDATE_COMMIT='<40-hex-replay-source-commit>'
TEARDOWN_CF_ACCOUNT_ID='<32-hex-account-id>'
TEARDOWN_CF_ZONE_ID='<32-hex-zone-id>'
: "${STAGING_TEARDOWN_CAPTURE_CF_COMPUTE_READ_TOKEN_FILE:?mode-0600 compute-read credential file required}"
: "${STAGING_TEARDOWN_CAPTURE_CF_DNS_READ_TOKEN_FILE:?mode-0600 DNS-read credential file required}"
: "${STAGING_TEARDOWN_CAPTURE_CF_R2_READ_TOKEN_FILE:?mode-0600 R2-read credential file required}"
: "${STAGING_TEARDOWN_CAPTURE_CF_TOKEN_READ_TOKEN_FILE:?mode-0600 token-read credential file required}"
: "${STAGING_TEARDOWN_CAPTURE_CF_OBSERVATION_READ_TOKEN_FILE:?mode-0600 observation credential file required}"
: "${STAGING_TEARDOWN_CAPTURE_GITHUB_APP_READ_TOKEN_FILE:?mode-0600 GitHub App token file required}"
TEARDOWN_TARGET_DIR="$(mktemp -d "${TMPDIR:-/tmp}/site-behavior-staging-teardown.XXXXXX")"
TEARDOWN_TARGET_DIR="$(cd "$TEARDOWN_TARGET_DIR" && pwd -P)"
chmod 0700 "$TEARDOWN_TARGET_DIR"
cleanup_staging_teardown_target() {
  rm -rf -- "$TEARDOWN_TARGET_DIR"
  unset TEARDOWN_CANDIDATE_COMMIT TEARDOWN_CF_ACCOUNT_ID \
    TEARDOWN_CF_ZONE_ID TEARDOWN_TARGET_SHA256 TEARDOWN_TARGET_DIR \
    STAGING_TEARDOWN_CAPTURE_CF_COMPUTE_READ_TOKEN_FILE \
    STAGING_TEARDOWN_CAPTURE_CF_DNS_READ_TOKEN_FILE \
    STAGING_TEARDOWN_CAPTURE_CF_R2_READ_TOKEN_FILE \
    STAGING_TEARDOWN_CAPTURE_CF_TOKEN_READ_TOKEN_FILE \
    STAGING_TEARDOWN_CAPTURE_CF_OBSERVATION_READ_TOKEN_FILE \
    STAGING_TEARDOWN_CAPTURE_GITHUB_APP_READ_TOKEN_FILE
}
trap cleanup_staging_teardown_target EXIT

npm run --silent staging:teardown-targets -- \
  --capture \
  --candidate-commit "$TEARDOWN_CANDIDATE_COMMIT" \
  --account-id "$TEARDOWN_CF_ACCOUNT_ID" \
  --zone-id "$TEARDOWN_CF_ZONE_ID" \
  --private-dir "$TEARDOWN_TARGET_DIR/provider-responses" \
  --output "$TEARDOWN_TARGET_DIR/staging-teardown-targets.captured.json" \
  >/dev/null
test ! -e "$TEARDOWN_TARGET_DIR/provider-responses"

npm run --silent staging:teardown-targets -- \
  --seal \
  --candidate-commit "$TEARDOWN_CANDIDATE_COMMIT" \
  --account-id "$TEARDOWN_CF_ACCOUNT_ID" \
  --zone-id "$TEARDOWN_CF_ZONE_ID" \
  --input "$TEARDOWN_TARGET_DIR/staging-teardown-targets.captured.json" \
  --output "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json" \
  >/dev/null

TEARDOWN_TARGET_SHA256="$(
  npm run --silent staging:teardown-targets -- \
    --verify \
    --candidate-commit "$TEARDOWN_CANDIDATE_COMMIT" \
    --account-id "$TEARDOWN_CF_ACCOUNT_ID" \
    --zone-id "$TEARDOWN_CF_ZONE_ID" \
    --input "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json" \
  | jq -er 'if .ok == true and (.sha256 | test("^[0-9a-f]{64}$")) then .sha256 else error("target verification failed") end'
)"
test "$(shasum -a 256 \
  "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json" \
  | awk '{print $1}')" = "$TEARDOWN_TARGET_SHA256"

jq -a . "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json" |
  LESSSECURE=1 LESSHISTFILE=- LESS= LESSOPEN= LESSCLOSE= less >/dev/tty
printf 'Sealed SHA-256 %s\n' "$TEARDOWN_TARGET_SHA256" >/dev/tty
printf 'After review, type the digest recorded in your private log to upload: ' >/dev/tty
IFS= read -r REVIEWED_TARGET_SHA256 </dev/tty
test "$REVIEWED_TARGET_SHA256" = "$TEARDOWN_TARGET_SHA256"
test "$(shasum -a 256 \
  "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json" \
  | awk '{print $1}')" = "$REVIEWED_TARGET_SHA256"

gh secret set STAGING_TEARDOWN_TARGETS_JSON \
  --env release-evidence \
  < "$TEARDOWN_TARGET_DIR/staging-teardown-targets.sealed.json"
gh variable set STAGING_TEARDOWN_TARGETS_SHA256 \
  --env release-evidence \
  --body "$TEARDOWN_TARGET_SHA256"
)
```

The block sets `STAGING_TEARDOWN_TARGETS_JSON` from the sealed file and
`STAGING_TEARDOWN_TARGETS_SHA256` from only the verified `sha256` field. At
dispatch, the strict canonical bytes of the target secret must hash to that
protected variable before any provider client is created. The manifest commit
must equal `STAGING_TEARDOWN_SOURCE_COMMIT`. The workflow and trusted
`GITHUB_SHA` must match the separately approved protected main commit in
the canonical repository. The protected account and zone values must match
the manifest. Any state or identity drift aborts the run.

The raw provider directory is already absent before `captured.json` exists;
the `EXIT` trap removes the captured and sealed target files on every exit.
After the protected upload, revoke the five Cloudflare capture tokens and the
short-lived GitHub App installation token through their separately approved
control paths, then securely destroy every credential file. If immediate App-
token revocation is unavailable, prove its expiry before teardown approval.
Do not add token deletion, minting, or any other mutation to this GET-only
capture command.

The target JSON is an ephemeral protected input and is never copied into a safe
artifact. Only its non-secret `targetManifestSha256` survives in the canonical
receipt and sanitized provider manifest, and later in the digest-addressed
hosted archive. Retire `STAGING_TEARDOWN_TARGETS_JSON` after authoritative
completion, but retain that digest as the durable binding between the reviewed
target and teardown evidence.

`--template` and manual `--seal` remain available only for schema inspection or
an explicitly reviewed recovery. They are not the normal ceremony and do not
authorize guessing provider facts. A manual recovery still needs fresh
complete read evidence for every populated projection and an independent
review; use a new GET-only capture whenever the provider state is representable.

## Exact-image licensing

Release 1.0 does not ask for this receipt. Its `container-image-licensing`
gate was removed on 2026-11-11, no human license review of the image has been
performed, and a 1.0 evidence carrier that binds this receipt or an
attestation of it is refused. The producer remains for the research
programme's contract. It refuses while any exact-image package review is
unreviewed, and as of 2026-11-11 every row is. After the canonical candidate
inventory and every legal-review row pass their own checks:

```bash
npm run ops:evidence:container-licensing -- \
  --inventory research/measurement-candidate/site-behavior-lab-container-package-inventory.json \
  --review-ledger CONTAINER_IMAGE_PACKAGE_REVIEWS.json \
  --captured-at <canonical-UTC-instant> \
  --repository-root <exact-repository-root> \
  --output research/ops-evidence/container-image-licensing.json
```

The producer does not accept image or package digests as arguments. It derives
the candidate and image identity from the inventory, hashes the exact canonical
inventory and review-ledger bytes, and re-runs complete-review validation.
Legal evidence references must be exact content-addressed `repo:` or canonical
HTTPS references. Repository references are reopened without symlinks, their
local bytes must match the declared SHA-256, and the same path must be a Git
blob with that digest at the exact candidate commit. An untracked, post-candidate,
or missing working-tree file is refused. The receipt enumerates
the complete canonical legal-evidence set, including every candidate-resident
repository path, and exposes the set digest as a scalar validator binding.
The validator requires an explicit `repositoryRoot`. Run the standalone
verifier from the root of the candidate checkout. It uses that same root
for the inventory, ledger, repository files and Git objects.

# Deploying the Node Container Behind Cloudflare (Option B)

> **Current status:** the reference deployment is **B2**: the static Cloudflare
> Pages site at `sitebehavior.org` calls the full Node/Playwright scanner on
> Cloudflare Containers at `scan.sitebehavior.org`, with R2 storage. The former
> public Browser Run/free lane is retired and deleted. See
> [deploy-cloudflare-containers.md](deploy-cloudflare-containers.md). This page is
> the generic host-agnostic runbook for running the same Docker image on another
> host behind Cloudflare; that path also requires paid compute.

The runbook for the recommended public topology from
[deployment-topology.md](deployment-topology.md): the **Node/Playwright scanner
runs as a container** (it pins to a public IP at connect time, so it closes the
DNS-rebinding window), and **Cloudflare sits in front** for CDN, WAF, Turnstile,
and, when you outgrow a single node, R2.

```
visitor ─▶ Cloudflare (WAF + rate rules + Turnstile + cache)
                 │  proxied DNS, TLS terminated at edge
                 ▼
        Node container  (Next.js + Playwright Chromium)
          /  (scan UI)   /v3/reports/:id  (new shares)   ← B1 serves these too
          /api/v3/scan  /api/v3/reports/:id  /api/reports/:id  /api/health
          per-scan connect-time SSRF proxy  ──▶  public internet only
                 │
                 ▼
        durable report store  (persistent volume, or Cloudflare R2)
```

**Generic self-host option, B1, single origin.** The container serves *everything*
from one origin: the scan UI (`/`), the API (`/api/*`), and report permalinks
(`/v3/reports/:id`). Older links use `/reports/:id`. Visitors hit the Cloudflare-proxied container directly, there is
no separate site and **no cross-origin (CORS) surface to configure**. Steps 1-4 and
6 are the B1 launch path. **Reference deployment, B2:** add a separate static
Cloudflare Pages site as the public UI/gallery whose scan form posts to the
container via `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE`; that variant is step 5.

**Recommended launch sequence.** Stand the container up **private/operator-only**
first (token-gated, no public inbound), publish an operator-run **report corpus**
(see [deployment-topology.md](deployment-topology.md) P3) so the site is useful with
zero open-internet abuse surface, and only then decide whether to open
`POST /api/v3/scan` to the public behind Turnstile and the egress controls
below. Standalone `POST /api/v3/investigate` requires a configured
`SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` and operator authentication. Keep
the Cloudflare Containers egress label reserved for that deployment.

## 1. Build and run the container

```bash
docker build \
  --build-arg SITE_BEHAVIOR_LAB_BUILD_COMMIT="$(git rev-parse HEAD)" \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://scan.example.org \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN=https://scan.example.org \
  --build-arg NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY= \
  -t site-behavior-lab .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env.production \
  --security-opt seccomp=scripts/playwright-seccomp-profile.json \
  -e SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1 \
  -v site-behavior-lab-reports:/var/lib/site-behavior-lab/reports \
  site-behavior-lab
```
The explicit sandbox setting overrides the local development default in
the environment file. After starting, check that `/api/health` shows
`checks.chromiumSandbox` as `enabled` and complete an authorized test visit
on this host. If Chromium cannot start, check user namespaces and the
reviewed seccomp profile before opening access.

firewall that permits only that proxy. During a graceful server shutdown,
allow for an active online investigation to drain within its 12-minute
budget. A shorter platform grace period can interrupt it.

The three `NEXT_PUBLIC_` arguments are baked into the client bundle and cannot
be changed at run time. Without them the `Dockerfile` falls back to this
project's own values: canonical URLs and social cards name
`scan.sitebehavior.org`, `/status/` compares your build against
`sitebehavior.org`, and the bundle carries this project's Turnstile site key.
Set the library origin to the container origin for B1 and to your Pages
origin for B2. It also determines where v3 report pages link to the
published Markdown summary and JSON. Use your own Turnstile site key
if you enable Turnstile (step 3).

Before exposing the service, test the image you just built. The following
command runs both the filesystem and local R2 fixture checks. Both checks
visit public sites. The filesystem check tries `example.com`, then
`sitebehavior.org` if the target fails. The public R2 check can also
visit `www.iana.org` and `www.w3.org`. Run only within your permission.

```bash
DOCKER_SMOKE_IMAGE=site-behavior-lab DOCKER_SMOKE_SKIP_BUILD=1 DOCKER_SMOKE_PUBLIC_R2=1 npm run test:smoke:docker
```

Without these settings the smoke builds a separate `site-behavior-lab:smoke`
image from a clean Git revision using the project's default public settings.
It tests filesystem storage only. The R2 fixture exercises the protocol on
this machine. It cannot confirm your provider configuration. The R2 smoke also
starts an observation of the project's public homepage at `sitebehavior.org`
with no choices, markers or repeats. It cancels the stream after verifying the
first capture. A recorded refusal counts as evidence that the launcher ran.

The smoke container enables `SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1`, asserts the
state through `/api/health`, and then runs real scans. A sandbox launch failure is
a failed production prerequisite, not a reason to silently retry unsandboxed.

## 2. Production environment

Start from [.env.example](../.env.example). For a public-but-safe deployment:

| Variable | Set to | Why |
|---|---|---|
| `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` | a strong secret **or** leave unset | Unset = open scanner; rely on edge Turnstile + WAF (step 3). Set = gated. An open scanner also answers any web page in a browser that can reach it; see `SECURITY.md`. |
| `SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS` | `1` only when the token is deliberately unset | Tells `/api/health` the open posture is intended. Without it an open scanner reports `degraded` forever. It opens or closes nothing in Node. |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND` | `filesystem` or `r2` | `filesystem` needs a persistent volume (below). `r2` stores reports in Cloudflare R2 so share links survive **redeploys and host replacement**, the durable, multi-node-ready option. |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR` | `/var/lib/site-behavior-lab/reports` | Filesystem backend only. Must be a **persistent volume** or shared reports vanish on restart. |
| `SITE_BEHAVIOR_LAB_R2_*` | bucket, endpoint, key id, secret, prefix | Required when `REPORT_STORE_BACKEND=r2`. Use an R2 API token scoped to the bucket (Object Read & Write). See [.env.example](../.env.example). |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_OPERATION_TIMEOUT_MS` | `30000` | Whole publication/pruning deadline, including mutation-queue wait, listing, and bounded physical deletes. Values are capped at two minutes. |
| `SITE_BEHAVIOR_LAB_SCANNER_EGRESS` | a reviewed public label, or the committed-r2 alias `controlled-self-hosted` | Shown in report methodology and JSON export. The alias emits the generic public label. Put the stable region in `SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION`; other unreviewed labels are canonicalized and degrade health. |
| `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS` | `1` | **Only** once Cloudflare fronts the origin and you block direct origin access (step 3). The per-client limits then key on the rightmost `X-Forwarded-For` entry and ignore `X-Real-IP`; without a trusted proxy this lets clients spoof their rate-limit identity. Left unset, every caller shares one bucket (20 scan tokens a minute in total). |
| `SITE_BEHAVIOR_LAB_ASYNC_SCANS` | unset | **No longer read:** Retired with `POST /api/scan` and job polling. A live scan now answers in one `POST /api/v3/scan` request. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS` | `0` | **No longer runs:** restart-safe jobs belonged to the retired `POST /api/scan` route and its private Node routes, so setting this flag to `1` starts no job. The rest of this row describes the design. Cloudflare Containers only. `1` makes the Durable Object the restart-safe queue authority. Its encrypted payload, execution state, and persistent drain schedule commit before `202`; work uses oldest-first fenced leases with at most two attempts. Requires async scans, R2/public-r2 readiness, every setting below, the live privacy disclosure, and the no-polling lease-expiry gate. The committed deployment config stays `0` until those checks pass. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY` | unset | **Worker-only secret:** canonical base64url encoding of exactly 32 random bytes for application AES-256-GCM encryption. Never expose it publicly or forward it into Node. Drain the 75-minute active-job window before rotating unless the deployed code explicitly supports both key versions. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN` | unset | **Separate Worker-to-Node secret**, forwarded only to authenticate the private prepare/execute/heartbeat/publication/reconciliation channel. Never reuse the public scan token, Turnstile secret, R2 credentials, or encryption key. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL` | unset | Non-secret fixed HTTPS scanner origin used for Node callbacks to the Durable Object coordinator. Supply an origin only: no path, query, credentials, or fragment. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES` | `0` | **No longer runs:** scheduled rescans need private Node routes that were removed with the retired `POST /api/scan` route, so setting this flag to `1` lets no watch be created or run. The rest of this row describes the design. Cloudflare Containers only. Post-durability scheduled-rescan gate. The generic single-host topology has no shared watch scheduler and must keep this at `0`. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_KEY` | unset | **Worker-only secret:** current canonical base64url encoding of exactly 32 random bytes for watch target/options encryption. Keep it isolated and never forward it into Node. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_PREVIOUS_KEY` | unset | Optional Worker-only previous watch key for rotation across the bounded 30-day TTL. New writes always use the current key. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_ACCESS_TOKEN` | unset | Optional Cloudflare Worker-only staging/operator second factor. Leave it unset for public self-service creation; when configured it is checked before Durable Object/quota work, hides the public creation capability, and never reaches Node. |

Use `/api/health` to check `scansAvailable` and `checks.v3Readiness`.
Inspect warnings for missing build, store, network or access settings.
Legacy retention warnings can coexist with a healthy live store. The
browser address check must be ready and the v3 store must support the
configured share policy. See [the operating checks](operations.md#health-checks-and-provider-controls).
There is no
async job queue to fall back to: it was retired with `POST /api/scan`.
Node can report encrypted watches only as `node-ready`, and only the edge may
promote the effective state to `ready`. Since the private Node routes were
removed with the retired `POST /api/scan` route, neither state means durable
jobs or watches can run: both are computed from configuration, not from the
routes.

## 3. Put Cloudflare in front

1. Proxy the origin hostname through Cloudflare (orange-cloud DNS), TLS at the edge.
2. **Block direct origin access.** Orange-clouding alone does not hide the origin IP
   (cert logs, historical DNS, and scanners expose it), and an exposed origin lets
   clients bypass your WAF and spoof `x-forwarded-for`. Put the container behind a
   **Cloudflare Tunnel** (`cloudflared`) so it has **no public inbound**, or restrict
   the host firewall to Cloudflare's IP ranges. Do this **before** setting
   `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS=1`.
3. Apply WAF rate limits to `POST /api/v3/scan` and `POST /api/v3/investigate`.
   Node keeps counters in memory per process. The managed Worker also charges
   a shared quota. A comparison or investigation can run multiple visits.
4. Verify Turnstile at a trusted ingress if opening scan access. A widget alone
   cannot protect an API. Keep operator tokens out of public browser bundles.
5. Bypass caches on the two submission routes, their responses, and expiring
   shares. The public static gallery can be cached separately.

## 4. Lock down egress (defense in depth)

The in-app connect-time proxy refuses non-public targets, but it is **not** the
only line of defense. Enforce host/container/VPC egress firewall rules so Chromium
cannot reach localhost, RFC-1918, link-local, or cloud-metadata
(`169.254.169.254`) even if an application bug slips the in-app guard. This is the
required backstop for any public scanner.

On a cloud host, also harden the instance metadata service directly: require
**IMDSv2** (token + hop limit 1) or disable IMDS for the container, so a slipped
guard cannot reach `169.254.169.254` even if an egress rule is misconfigured.

## 5. Optional: separate static Pages front door (two-origin / B2)

**Skip this for B1, the container already serves the UI at its own origin.** Do
this only to add a separate cached Pages marketing/gallery door. Build the Pages
artifact pointing at the container origin. Before committing the build
inputs, replace `https://scan.sitebehavior.org` in the `connect-src`
directive of [public/_headers](../public/_headers) with the exact scanner
origin. Otherwise the browser blocks the API even when CORS is correct.

```bash
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE=https://scan.example.org \
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org \
npm run build:pages
```

The static build fails closed unless the checkout is clean and any declared
build SHA matches `HEAD`, because `deployment.json` is exact source provenance.

- The UI reads `GET /api/health` and enables the **GPC** and **Shields**
  comparison toggles from `capabilities.gpcComparison` / `capabilities.shieldsComparison`.
  The Node health now advertises both (Shields only when the Brave ad-block engine
  loaded), so the static UI correctly surfaces the Shields "tried vs blocked" diff
  when pointed at this container. Confirm with:

  ```bash
  curl -s https://scan.example.org/api/health | jq '.capabilities'
  # {
  #   "singleScan": true,
  #   "gpcComparison": true,
  #   "shieldsComparison": true,
  #   "consentComparison": false,
  #   "savedReports": true,
  #   "scheduledRescans": false,
  #   "savedReportPages": true
  # }
  ```

- If the scanner is intentionally open, also set
  `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_OPEN_ACCESS=1` so the UI hides the access-key field.
- If you gate with edge Turnstile, build with
  `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY=<site-key>`.
- **Cross-origin (CORS).** The Pages UI calls this origin from the browser, so the
  container answers the CORS preflight and sets `Access-Control-Allow-Origin` on
  every `/api` response. Leave `SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN` as `*` for an open
  scanner, or set it to your Pages origin (e.g. `https://sitebehavior.org`) to restrict
  which sites may invoke the scanner from a browser. Serving the UI from the **same**
  origin as the container avoids CORS entirely, the Node app already renders the
  full UI, so the separate Pages front door is optional.

## 6. Verify

```bash
NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://scan.example.org npm run build
PORT=3100 npm run start -- --port 3100
BASE_URL=http://127.0.0.1:3100 npm run test:smoke
# add SMOKE_SCAN_ACCESS_TOKEN=<token> if the access token is set
```

A separate consent comparison is unavailable. The v3 consent probe runs within a visit.

The build refuses to guess the public origin, so it fails without
`NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL`. Match `PORT` and `--port` for
the legacy loopback renderer. The v3 renderer loads HTML directly.

Then confirm against the live edge: `/api/health` is `ok`, a scan of a known
tracker-heavy site returns Shields-blocked counts, and a request to a private
target is refused at connection time.

## 7. Roll out durable execution (Cloudflare Containers only)

> **No longer runs.** Restart-safe (durable) jobs belonged to the retired
> `POST /api/scan` route and its private Node routes, so none can be admitted
> or executed, even with `SITE_BEHAVIOR_LAB_DURABLE_JOBS=1`. This section
> describes the rollout as it was designed.

The generic single-host topology does not have the Durable Object coordinator; keep
`SITE_BEHAVIOR_LAB_DURABLE_JOBS=0` there. For Cloudflare Containers, the detailed
and authoritative procedure is the isolated-staging gate in
[go-live-public-scanner.md](go-live-public-scanner.md). The required order is:

1. Keep the production durable flag at `0`. Pin one reviewed SHA and require its
   worktree to be clean before any staging mutation. Publish the
   privacy/methodology disclosure before any target address rests in the queue.
2. Provision a temporary, access-token-gated staging Worker, Durable Object and
   one-container application, staging-only R2 bucket and credential, and distinct
   staging-only encryption, coordinator, scan-access, and fault-injection secrets.
   Its coordinator URL must be its exact staging origin; do not reuse a production
   resource or credential.
3. Deploy that exact SHA to staging with durable jobs and the staging-only fault
   hook enabled. A missing key, internal token, coordinator URL, R2 dependency,
   private ingress gate, or drain schedule is a failed readiness gate.
4. Run both live canaries in staging. Lease expiry must complete under the same
   `reportId` after a true no-poll window with exactly two fenced claims. Lost
   resolve must reconcile the exact stored report bundle with one execution claim
   and no second site visit.
5. Remove the staging Worker route and its proxied DNS record, leaving the
   shared TLS certificate in place. Tear down the fault-enabled Worker,
   Durable Object namespace, container app, bucket/lifecycle, dedicated R2
   credential and all staging secrets through the hosted adapter. Capture
   exact absence receipts and verify canonical production
   is still healthy with durable jobs disabled and no fault-injection surface.
6. Only then prepare a **separate reviewed production change**: install newly
   generated production-only secrets, change the durable flag to `1` without any
   fault hook, deploy through the normal CI-gated path, run ordinary authenticated
   scanner and exact-SHA checks, and soak with a documented rollback. Never run
   replay fault injection against the production origin.

This summary does not authorize a production flag change or any external resource
mutation by itself. Follow the complete collision checks, canary receipts, abort
path, teardown proof, and production transition in the authoritative runbook.

The queue record contains only application-encrypted scheme + host + path and scan
options for at most 75 minutes. It excludes IP/client hash, Turnstile and access
tokens, headers, cookies, screenshots, evidence, and results. Active ciphertext is
deleted on every terminal outcome, although Cloudflare recovery snapshots may keep
application-encrypted copies through their own retention window. See
[scan-job-model.md](scan-job-model.md) for the publication-manifest and R2
reconciliation contract.

## 8. When one node is not enough

One Node process coordinates its browser slots and cleanup work. For
multiple replicas, plan shared object storage, a persistent index and
coordinated admission and cleanup. Increasing a rollout ceiling alone
does not share process-local state or recover an ephemeral SQLite index.

The Phase-2 path and the scheduled rescans described next depended on the
retired `POST /api/scan` route or on the private Node routes removed with it,
and no longer run. As designed, the gated Cloudflare Containers Phase-2 path
used the singleton Durable Object for admission, scheduled fenced leases,
terminal status, and R2 reconciliation; [scan-job-model.md](scan-job-model.md)
keeps the design.

The encrypted watch activation sequence belongs to the same retired
design. Existing withdrawal support remains at the Worker. Keep
`SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES=0` on a generic Node host. The complete data,
rotation, canary, and rollback contract is in
[encrypted-watches.md](encrypted-watches.md).

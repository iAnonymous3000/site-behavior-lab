# Configuration reference

Use [the self-hosting guide](../README.md#self-host) to choose a deployment.
This reference covers the application variables checked by the
[documentation test](../lib/operational-docs-contract.test.ts) and the host
settings that affect the scanner. See the individual workflow and script
guides for deployment, testing and release credentials.

## Settings for live scans

- `POST /api/v3/scan` returns the report in the same request. Set
  `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` on a private scanner, including
  on localhost. The browser origin setting controls cross-origin access.
  It cannot authenticate a caller. Standalone `POST /api/v3/investigate`
  always requires a configured scanner token and authenticated caller.
  The managed Worker uses its own admission checks before forwarding.
- A v3 share uses `v3/reports/` and an expiry lease under
  `v3/retention/expiring/`. Permanent sample reports use `v3/corpus/reports/`.
  Keep `v3/meta/`, `v3/retention/lease-position-v1.json` (a resumable listing
  position for a local index), and the corpus outside expiring lifecycle
  rules. The position never authorizes deletion. Keep the bucket private.
- Choose [report storage and the index](../lib/v3/runtime/store-context.ts)
  separately. R2 can store reports while the index stays in local SQLite.
  Preserve the SQLite volume if the index must survive a replacement.
  The alternative D1 index needs the host credentials below.
- By default, unlisted v3 reports expire within seven days of the scan. See the
  [self-hosted retention guide](v3-share-retention.md) for capacity limits,
  storage requirements and how changes affect existing links. Review
  [provider controls](operations.md#health-checks-and-provider-controls)
  separately for physical deletion of objects.
- Rows marked legacy describe earlier report formats or retired routes.
  Use `scansAvailable` and `checks.v3Readiness` for the current scanner.
  The overall `status` includes legacy maintenance warnings. Enabling a legacy flag cannot restore a removed route.

## What the Dockerfile bakes in

The client bundle contains the `NEXT_PUBLIC_` values supplied at build
time. Keep secrets out of these variables. When building for another host,
override the [Dockerfile](../Dockerfile) defaults with `--build-arg`.

| Argument | Project default | What to supply |
|---|---|---|
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL` | `https://scan.sitebehavior.org` | Your site URL for canonical links and social cards. The production build requires it. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN` | `https://sitebehavior.org` | Your HTTPS library origin for permalinks and the status page revision check. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY` | Project public key | Your public key paired with the Worker secret, or an empty value if you do not use Turnstile. |
| `SITE_BEHAVIOR_LAB_BUILD_COMMIT` | Required | Full 40-character commit SHA for the source being built. |

The runtime image also sets `NODE_ENV=production`, `PORT=3000`,
`SITE_BEHAVIOR_LAB_REPORT_STORE_DIR=/var/lib/site-behavior-lab/reports`,
`SITE_BEHAVIOR_LAB_BUILD_COMMIT` (from the build argument),
`NEXT_TELEMETRY_DISABLED=1` and `UV_THREADPOOL_SIZE=16`, and starts the server
on port 3000.

## Variables

| Variable | Default | Purpose |
|---|---|---|
| `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` | unset | When set, `POST /api/v3/scan` requires `Authorization: Bearer ...`, `x-site-behavior-lab-access-token` or the legacy `x-sbl-scan-token` header. Anyone with this token has operator access, including the ability to publish indexed reports. See [security guidance](../SECURITY.md). |
| `SITE_BEHAVIOR_LAB_SYNTHETIC_MONITOR_TOKEN` | unset | Cloudflare Containers front Worker only. Distinct Worker-only credential for the scheduled production synthetic. It bypasses Turnstile only for the fixed desktop/GPC-on/observe single-scan contract against one of the ordered candidate targets in `lib/production-synthetic.ts` (currently iana.org, then w3.org), is stripped before forwarding to Node, and does not close or weaken the visitor Turnstile path. Configure the same value as the repository secret `PRODUCTION_SYNTHETIC_MONITOR_TOKEN`, then set `PRODUCTION_SYNTHETIC_MONITOR_REQUIRED=1` as a repository variable so later credential loss fails loudly. |
| `SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS` | unset | Read by the Containers front Worker and by the Node scanner. On the front Worker, set to `1` only for an intentionally open public scanner, with no scan token set. The front Worker still enforces Turnstile (when configured) and an atomic Durable Object quota, and the container pins DNS at connect time. See [docs/go-live-public-scanner.md](go-live-public-scanner.md). The Node scanner reads it only for `/api/health`: with no scan token, health carries a warning and reports `degraded` unless this is `1`, so an intentionally open single-node scanner sets it too. In Node it opens or closes nothing: a Node scanner with no token accepts scans whatever this is. |
| `SITE_BEHAVIOR_LAB_ACCEPT_NO_TURNSTILE_RISK` | unset | Containers front Worker only. Open public scans fail closed with `503` when no `TURNSTILE_SECRET_KEY` is configured. Set to `1` only to consciously waive human verification and run an open scanner on atomic rate limiting alone. See [docs/go-live-public-scanner.md](go-live-public-scanner.md). |
| `TURNSTILE_SECRET_KEY` | unset | Cloudflare Worker secret used to verify scan-submission Turnstile tokens. The open Containers scanner fails closed without it unless `SITE_BEHAVIOR_LAB_ACCEPT_NO_TURNSTILE_RISK=1` explicitly waives that control. Pair it with the matching public site key below; never expose this secret to the browser or Node container. |
| `SITE_BEHAVIOR_LAB_PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE` | `6` | Worker limit per client per minute. A public v3 scan costs one token for the lead visit plus one for each distinct comparison that changes a lead condition, up to three tokens. The Worker accounts for both limits atomically in the scanner Durable Object. A limit below three can prevent some comparisons. The Node scanner also caps each client at 20 tokens in any rolling 60 seconds, even if the Worker allows more. |
| `SITE_BEHAVIOR_LAB_PUBLIC_SCAN_RATE_LIMIT_PER_DAY` | `120` | Worker limit per client per day, using the same [per-visit charge](../lib/edge-scan-gate.ts). A limit below three can prevent some comparisons. |
| `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS` | unset | Node scanner only. Set to `1` only when traffic reaches the app through a trusted proxy that appends the caller's address to `X-Forwarded-For` and blocks direct origin access. The per-client limits then key on the rightmost `X-Forwarded-For` entry and ignore `X-Real-IP`. Unset, every caller shares one bucket. Rate limiting uses in-memory counters per Node process: 20 scan tokens, 120 report reads and 10 PDF renders per client per minute. |
| `SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN` | `*` | Browser CORS policy for the Node API and Worker. Set the exact UI origin, for example `https://sitebehavior.org`. The default permits any website to read cross-origin API responses. Pair it with authentication on private scanners. |
| `SITE_BEHAVIOR_LAB_SCANNER_EGRESS` | `this scanner instance` | Public label checked by health and used by legacy reports. Accepted labels are `this scanner instance`, `cloudflare-containers`, `cloudflare-browser-run`, `github-actions-ubuntu`, `docker-smoke` and `test`. Unreviewed values fall back to the generic label and degrade health. The historical r2 collection alias `controlled-self-hosted` also emits the generic label. |
| `SITE_BEHAVIOR_LAB_INVESTIGATION_EXIT_ORIGIN` | `https://scan.sitebehavior.org` | HTTPS origin of the managed deployment’s anonymous egress check. Each staging deployment selects its own origin. No placement observation is inferred on standalone Node. |
| `SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION` | unset | Leave the variable absent for automatic Cloudflare placement. The [region resolver](../lib/scanner-egress.ts) needs the complete placement tuple below. An explicitly empty or invalid value overrides placement and degrades health. Set a region only if it describes the outbound location accurately. With no region available, the v3 scanner records `local` in `provenance.egressRegion`. Legacy r2 leaves the region unrecorded and refuses comparison deltas. |
| `SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX` | unset for the server | Set to `1` to enable the Chromium sandbox for server scans and local PDF rendering. Verify that the host supports it and that both can launch. The `bin/sbl.mjs` launcher always sets `1` in its own process, including for `scan` and `record`. The container runs as a non-root user independently. The scan browser also disables non-proxied WebRTC UDP. |
| `SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT` | unset | Full git SHA injected into the front Worker by the deploy wrapper. The issuer requires this deployment for an online receipt. |
| `SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256` | unset | SHA-256 of the CI-attested front Worker module, supplied by the production deploy wrapper for public health verification. |
| `SITE_BEHAVIOR_LAB_BUILD_COMMIT` | unset | Full lowercase 40-character Git SHA for provenance and health. The deploy wrapper passes the tested commit to the production build. A local v3 scan without a configured commit records `local-dev`. |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND` | unset | Set `filesystem` to force local v3 blobs or `r2` to require the complete R2 endpoint, bucket and credential pair. Unset, v3 selects R2 with all four values and filesystem with no values or only a bucket. A partial endpoint or credential configuration fails. Legacy storage defaults to filesystem. |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR` | `.site-behavior-lab/reports` for legacy storage | Legacy filesystem store. Setting this variable also places local v3 state under its `v3/` subdirectory, including a SQLite index when using R2, unless `SITE_BEHAVIOR_LAB_V3_DATA_DIR` overrides it. |
| `SITE_BEHAVIOR_LAB_R2_BUCKET` | unset | Name of the R2 bucket that holds report JSON. Required by both the generic Node r2 backend and the Cloudflare Containers front Worker; either path fails closed when it is unset. The committed production, replay-staging, and watch-staging Wrangler configurations set their bucket names explicitly. |
| `SITE_BEHAVIOR_LAB_R2_ENDPOINT` | unset | R2 backend only. S3-compatible endpoint, for example `https://<accountid>.r2.cloudflarestorage.com`. Required when the public report store or v2 shadow backend is `r2`. |
| `SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID` / `SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY` | unset | R2 backend only. Credentials for an R2 API token scoped to the reports bucket (Object Read & Write). Required when the public report store or v2 shadow backend is `r2`. These are secrets. |
| `SITE_BEHAVIOR_LAB_PAGES_BASE_PATH` | inferred for GitHub Pages | Build-time base path for the static export. Set `/` for a root-domain deployment such as `sitebehavior.org`; otherwise the build can infer a GitHub project-page subpath from `GITHUB_REPOSITORY`. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE` | unset | Optional public API base for static builds. When set for a static deployment (such as Cloudflare Pages), the static UI shows a live scan form and sends scans to this Cloudflare Worker/API origin. Do not put secrets in this value. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY` | unset (the `Dockerfile` defaults it to this project's key) | Build-time public Turnstile site key for the static scan UI. Required when the target Cloudflare Worker is deployed with `TURNSTILE_SECRET_KEY`; the static UI renders the Turnstile widget and sends its token with each scan. Without it, a Turnstile-gated Worker leaves the scan button disabled with an explanation. This is a public site key, not a secret. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_OPEN_ACCESS` | unset | Build-time hint for static builds. Set to `1` only when the target scan API is an intentionally open public scanner, so the static UI hides the access-key field immediately instead of waiting on `/api/health`. The UI also infers open access from the live health response, so this only affects first paint. This is a public flag, not a secret. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN` | `https://sitebehavior.org` | Build-time public HTTPS origin (scheme and host only) of the evidence library this deployment belongs to. The container's `/status/` page reads `<origin>/deployment.json` to compare the live site and scanner revisions, and report permalinks resolve there. A self-hosted container that leaves this at the default compares its own revision against sitebehavior.org and reports "degraded" for an unrelated project's deploy, so set it to your own Pages origin (or to your container origin when it serves the UI too). It is baked into the client bundle at build time, so it must be passed as a Docker build argument, not a runtime environment variable. Do not put secrets in this value. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL` | unset (the `Dockerfile` defaults it to `https://scan.sitebehavior.org`) | Canonical public HTTPS origin (scheme and host only, for example `https://sitebehavior.org`) used for canonicals, report social cards, `robots.txt`, `sitemap.xml`, and JSON-LD URLs. Any GitHub Pages project-page subpath is applied automatically via the base path, so do not include it here. Production builds fail closed when this is missing, non-HTTPS, malformed, or contains a path; only development falls back to `http://localhost:3000`. Do not put secrets in this value. |
| `SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF` | empty | Docker build argument. Either empty or the bounded proof of the Sigstore-verified measurement candidate the container was built from; the deploy wrapper injects it and the Dockerfile validates its shape. Read by the detector-calibration source binding, never by the scan path. |
| `SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE` | unset | Repository Actions variable. Setting `1` pauses the [Brave list refresh](../.github/workflows/update-brave-lists.yml). The [v3 sample workflow](../.github/workflows/seed-v3-corpus.yml) does not read it. See the [original freeze design](../RELEASE.md#measurement-freeze). |
| `SITE_BEHAVIOR_LAB_R2_DELETE_CANARY_TOKEN` | unset | Dedicated R2 delete-canary Worker only (`wrangler.r2-delete-canary.jsonc`). Never a scanner or container secret; use a value distinct from every production and staging credential. |
| `SITE_BEHAVIOR_LAB_R2_REMEDIATION_APPLY_TOKEN` | unset | Dedicated R2 remediation Worker only (`wrangler.r2-remediation.jsonc`). Required to apply a remediation plan to stored reports rather than preview it. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PDF_EXPORT_ENABLED` | unset | Build-time flag for static builds. `1`, together with an HTTPS `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE`, makes static report pages offer the PDF and document download from that scanner's renderer. Unset, a static site shows no PDF control. The container's own pages do not need it. See [docs/pdf-export.md](pdf-export.md). |
| `SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE_ARTIFACT_CONTEXT`, `SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE_ARTIFACT_CONTEXT_SHA256` | unset | Release tooling only (the measurement-candidate binding), never the scanner. An absolute directory of prefetched measurement-freeze artifacts and the SHA-256 that binds it; each requires the other. See the measurement-freeze section of `RELEASE.md`. |
| `SITE_BEHAVIOR_LAB_FV_CATCH_LOG` | unset | Test tooling only, never the scanner. A file path. When set, the bounded-check harness (`lib/finite-check.ts`) appends one JSON line to that file for each variant catch it accepts, and a file that cannot be written fails the test that made the catch. Unset or empty, nothing is written. `npm run release:formal-verification-report` sets it for each suite run it makes and reads the file back; nothing else needs to set it. See [docs/formal-verification.md](formal-verification.md). |
| `SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS` | `7` | Lifetime of new unlisted v3 shares in whole days from 1 through 7. Existing deadlines stay fixed. |
| `SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT` | unset | Optional positive integer limiting live and pending v3 shares. A full index refuses new saves. With R2, a cap requires a shared D1 index. |
| `SITE_BEHAVIOR_LAB_V3_DATA_DIR` | `<SITE_BEHAVIOR_LAB_REPORT_STORE_DIR>/v3` if set, otherwise `.sbl-v3-data` | Writable directory for local SQLite (`v3-index.sqlite`) and filesystem blobs (`blobs/`). The override takes precedence over `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR`. |
| `SITE_BEHAVIOR_LAB_V3_SEED_DIR` | auto-detected `public/v3` | Directory containing the committed sample manifest and report files. On cold start v3 loads the sample into the index and can read the local files when blobs are missing. Use `none`, `0`, `false` or `off` to disable it. An explicitly selected directory with a missing manifest degrades health. See [startup measurements](corpus-startup.md). |
| `SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON` | unset | Use a Worker secret because the array contains signing keys. This repository includes the dispatcher only. Operators must supply an HTTPS service that verifies signed `POST /internal/v3/scan` requests as described in [worker-dispatch.ts](../lib/v3/runtime/worker-dispatch.ts) and returns a matching ScanReportV3 JSON object. Optional JSON array of HTTPS regional scan-worker endpoints (`region`, `endpointUrl`, `hmacSecret`, optional `timeoutMs`) for HMAC-signed regional dispatch (`us-east`, `eu-central`, `ap-northeast`). A timeout is a positive whole number of milliseconds. Use a single endpoint per region without credentials, query or fragment. Health warns when the scanner skips a malformed or duplicate entry. Use the signed body's `egressRegion` for verification. Treat the region header as a routing hint only. The timestamp window does not prevent replays within that window. When unset, scans run on the default Cloudflare/local container executor. |

## Legacy settings

These variables remain in health checks, archived tools or Worker
configuration. For the v3 storage and scan settings, use the
[application variables](#variables) above.

| Variable | Default | Purpose |
|---|---|---|
| `SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION` | unset | Legacy producer only. Enabled readback of consent state after a banner click and a post-choice reload attempt. The [v3 scanner](../lib/v3/scanner/run-arm.ts) runs its own consent probe independently of this flag. |
| `SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS` | unset | Legacy v2/r2 producer gate. The live v3 scan route does not read it. Health still reports `checks.publicR2Reports.status`. Misconfiguration can degrade the legacy health indication. With durable jobs off it does not disable v3 scans. This flag is independent of the R2 storage backend. |
| `SITE_BEHAVIOR_LAB_V2_SHADOW_EMISSION` | unset | Retired. Any value except `0` or empty reports a misconfiguration. The writer is gone and the health check reports no backend. |
| `SITE_BEHAVIOR_LAB_V2_SHADOW_DIR` | `.site-behavior-lab/v2-shadow` | Read-only input directory for the historical v2/r2 artifact verifier. |
| `SITE_BEHAVIOR_LAB_ASYNC_SCANS` | unset | **No longer read:** the Worker omits this flag. The retired `POST /api/scan` route returned a job ID for polling. The v3 route answers synchronously. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS` | `0` | **No longer runs:** the [job design](scan-job-model.md) relied on the retired submission and private Node routes. Keep this disabled. Health still checks its prerequisites when requested. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY` | unset | Legacy Worker-only secret. Encrypted active job payloads using a 32-byte key. Keep separate from all other credentials. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN` | unset | Legacy secret for Worker-to-Node callbacks, independent of the scan access token and job encryption key. |
| `SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL` | unset | Legacy HTTPS scanner origin for job callbacks. |
| `SITE_BEHAVIOR_LAB_CONTAINER_SHARDING` | `0` | **Nothing to route:** the Worker distributed only durable jobs. The setting does not distribute live v3 scans. |
| `SITE_BEHAVIOR_LAB_CONTAINER_SHARD_COUNT` | unset (production: `3`) | Legacy total instance count, including the default singleton. Ignored with sharding off. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES` | `0` | **No longer runs:** [scheduled rescans](encrypted-watches.md) depended on the removed private Node routes. Keep this disabled. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_KEY` | unset | Legacy Worker-only encryption key for scheduled rescans. Keep separate from all other credentials. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_PREVIOUS_KEY` | unset | Legacy Worker-only decryption key for rotation. |
| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_ACCESS_TOKEN` | unset | Legacy second factor for staging watch creation. |
| `SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS` | `7` | Legacy retention policy. The code caps the age at seven days to stay below the historical eight-day bucket rule for `reports/`. Inspect effective values in `/api/health` under `checks.reportStore`. |
| `SITE_BEHAVIOR_LAB_REPORT_MAX_COUNT` | `500` | Legacy retention target. The listing ceiling reserves 64 of 1,000 slots for uncommitted objects, leaving a maximum of 936. |
| `SITE_BEHAVIOR_LAB_REPORT_MIN_SURVIVAL_MS` | `60000` | Legacy protection against count pruning, capped at two hours. Age expiry still wins. Although the job routes are retired, a requested durable-jobs mode is still reported misconfigured in `/api/health` unless both survival and age limits allow at least 75 minutes. |
| `SITE_BEHAVIOR_LAB_R2_PREFIX` | unset (bucket root) | Legacy object prefix. The Containers configuration sets `reports/`. The [v3 store](../lib/v3/storage/blob-store.ts) uses its own `v3/` keys, including `v3/pdfs/`, independently of this value. |
| `SITE_BEHAVIOR_LAB_R2_REQUEST_TIMEOUT_MS` | `10000` | Legacy R2 store. Deadline for each S3 request attempt, capped at two minutes. |
| `SITE_BEHAVIOR_LAB_REPORT_STORE_OPERATION_TIMEOUT_MS` | `30000` | Legacy report store. Deadline for a save, prune or publication pass, capped at `120000` milliseconds. |
| `SITE_BEHAVIOR_LAB_DEPLOYMENT_ENVIRONMENT`, `SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULTS`, `SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN`, `SITE_BEHAVIOR_LAB_DURABLE_RESTART_TOKEN` | unset | Legacy fault and restart headers are no longer read. The restart token has no effect. The staging environment or a nonzero replay-fault flag still gates access before container work, including v3. Keep the staging flags, durable-job flag, isolated coordinator and bucket, distinct staging scan and fault tokens, and closed public access configured together. An incomplete gate returns 503. The anonymous Worker-only HEAD location check accepts no credentials and never contacts the container. |
| `SITE_BEHAVIOR_LAB_REQUIRE_EGRESS_REGION` | unset | Legacy r2 producer and health checks. With `SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS=1`, setting this to `1` requires an explicit egress region or complete Cloudflare placement tuple. |
| `SITE_BEHAVIOR_LAB_REPORT_ACQUISITION` | unset | **No longer read.** The legacy r2 preflight has been retired. The v3 scan route sets `live-api` directly. |

## Set by the build, not by you

`npm run build:pages` sets `SITE_BEHAVIOR_LAB_STATIC_EXPORT=1`.
[Next.js configuration](../next.config.mjs) validates the library origin
supplied above and computes these additional values for the client bundle.

| Variable | Computed from |
|---|---|
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT` | `1` for the static export, `0` otherwise. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH` | `SITE_BEHAVIOR_LAB_PAGES_BASE_PATH`, or the GitHub project path inferred from `GITHUB_REPOSITORY`, for the static export; empty otherwise. |
| `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_BUILD_COMMIT` | The first of `SITE_BEHAVIOR_LAB_BUILD_COMMIT`, `CF_PAGES_COMMIT_SHA` and `GITHUB_SHA` that is set. Each one set must be a full 40-character commit and they must agree, or the build fails. Empty when none is set. |

## Host variables the scanner reads

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Match the server port so the [legacy PDF renderer](../lib/report-pdf.ts) can load the printable page over loopback. The [local v3 renderer](../lib/v3/pdf/browser-rendering-pdf.ts) loads HTML directly. |
| `NODE_ENV` | set by Next | `production` makes a missing or invalid `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL` fail the build, and makes `/api/health` warn when no build commit is recorded. |
| `CLOUDFLARE_REGION`, `CLOUDFLARE_LOCATION`, `CLOUDFLARE_COUNTRY_A2` | injected by Cloudflare Containers | The placement tuple the egress region falls back to (see `SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION`). |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_D1_API_TOKEN` | unset | Optional Cloudflare D1 HTTP REST credentials for the Site Behavior Lab v3 metadata index. When all three are set (only standalone Node accepts `CLOUDFLARE_API_TOKEN` as a fallback), v3 corpus/history/footprint queries persist in Cloudflare D1 across container restarts instead of container-local SQLite. |
| `CLOUDFLARE_BROWSER_RENDERING_API_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_API_BASE_URL` | unset | Use a dedicated Browser Rendering token for PDF offload. The Worker never forwards the general API token or base URL override. Those two are standalone Node options. Only permanent corpus PDFs can persist in R2. |
| `RUNNER_ENVIRONMENT`, `FEATURED_R2_EGRESS_ATTESTED` | unset | Historical collection preflights and controlled study scripts check runner placement and egress attestation. |

The scan browser and the PDF renderer do not inherit the server's environment.
Chromium is launched with an allow-list (`lib/browser-process-env.ts`):
`CHROME_DEVEL_SANDBOX`, `FONTCONFIG_FILE`, `FONTCONFIG_PATH`,
`FONTCONFIG_SYSROOT`, `HOME`, `LANG`, `LANGUAGE`, `LC_ALL`, `LC_CTYPE`,
`LD_LIBRARY_PATH`, `PATH`, `PLAYWRIGHT_BROWSERS_PATH`, `TEMP`, `TMP`,
`TMPDIR`, `TZ`, `XDG_CACHE_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and
`XDG_RUNTIME_DIR`. No scanner secret is among them.

## Validating downloaded shadow artifacts

For historical v2/r2 artifacts, set `EXPECTED_BUILD` to the full commit SHA
of the producer. Obtain it from the original build record independently of
the files being checked. For v3, use the [report verifier](../README.md#verify-a-report).

```bash
npm run reports:verify-v2-shadow -- \
  --expected-build "$EXPECTED_BUILD" \
  --dir .site-behavior-lab/v2-shadow
```

The verifier checks the public v2/r2 schema, build SHA and filenames against
run or pair IDs. It summarizes the comparison axis, visit order, eligibility,
verification and outcomes without printing subjects or evidence.


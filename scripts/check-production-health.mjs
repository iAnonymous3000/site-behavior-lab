#!/usr/bin/env node
// Independent snapshot, never an attestation or a scan. Run with Node 26:
// node scripts/check-production-health.mjs
// 0 all checks passed, 1 observed failure, 2 pending or insufficient evidence.
// GitHub metadata measures delivery and outcome, not execution of individual
// probes. A green workflow may defer deep checks while production rolls out.
import { statusMatchesManifestV3, summarizeStatusManifestV3 } from "../lib/status-snapshot-v3.ts";
import { parseStrictJson } from "../lib/strict-json.ts";
import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";
import { preloadWindow, productionV3StoreReady } from "./production-v3-posture.mjs";
import { readProductionGitRef } from "./production-git-ref.mjs";

// Keep the public observer usable in Web Workers without pulling in the
// deployer's subprocess and filesystem imports. Assert parity with CI and
// the soak ledger in production-health-independent.test.ts.
export const healthTarget = Object.freeze({
  REPOSITORY: "iAnonymous3000/site-behavior-lab",
  DEEP: "production-health/deep-hourly-v1",
  SHALLOW: "production-health/shallow-quarter-hour-v1",
  WORKFLOW: ".github/workflows/production-health.yml",
  DEEP_MINUTES: 90
});
const { REPOSITORY, DEEP, SHALLOW, WORKFLOW, DEEP_MINUTES } = healthTarget;

const minute = 60_000;
// Mirrors the public-status.ts corpus and filter-list windows. This CLI
// also runs from a minimal snapshot without the application module loader.
const maxPublicationAge = 8 * 24 * 60 * minute;
const github = `https://api.github.com/repos/${REPOSITORY}`;
const workflow = `${github}/actions/workflows/production-health.yml`;
const scanner = "https://scan.sitebehavior.org";
const snapshotUrl = "https://sitebehavior.org/status/snapshot.json";
const manifestUrl = "https://sitebehavior.org/v3/manifest.json";
const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value) && value !== "0".repeat(40);
const id = value => Number.isSafeInteger(value) && value > 0;
function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + ".000Z" : value;
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : NaN;
}
const unverified = reason => ({ status: "unverified", reason });
const failure = reason => ({ status: "failed", reason });
const ok = { status: "ok" };

// Keep both wall time and decompressed response size bounded. Never forward
// headers, raw error messages or response samples into the scheduler's log.
async function read(fetcher, url, timeoutMs, report = null) {
  const metadata = url.startsWith(github) || url === manifestUrl || url === snapshotUrl;
  const start = performance.now();
  let phase = "headers";
  try {
    const result = await withHttpOperationDeadline({ label: "production read", timeoutMs }, async signal => {
      const response = await fetcher(url, {
        method: "GET", credentials: "omit", redirect: "manual", cache: "no-store", signal,
        headers: { accept: "application/json", "user-agent": "Site-Behavior-Lab-Observer" }
      });
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        const reason = response.status >= 300 && response.status < 400 ? "redirect" : "http-error";
        return {
          ...(metadata ? unverified : failure)(reason),
          ...(url.startsWith(github) && response.headers.get("x-ratelimit-remaining") === "0"
            ? { quotaExhausted: true } : {}),
          httpStatus: response.status, elapsedMs: Math.round(performance.now() - start)
        };
      }
      phase = "body";
      const maxBytes = report ? report.bytes : url === snapshotUrl ? 64 * 1024 : metadata ? 1024 * 1024 : 128 * 1024;
      const bytes = await readResponseBytesWithinLimit(response, { label: "production read", maxBytes });
      // The sample checks the exact published bytes without parsing or
      // forwarding any report content to the receiver.
      if (report) return { hashBytes: bytes };
      const data = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), maxBytes);
      return { data, hashBytes: url === manifestUrl ? bytes : undefined, elapsedMs: Math.round(performance.now() - start) };
    });
    if (!result.hashBytes) return result;
    // Hash the exact bounded bytes after the network operation has completed.
    // Web Crypto may dispatch to a separate thread even for a small manifest.
    const hash = await crypto.subtle.digest("SHA-256", result.hashBytes);
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (report) {
      const verified = result.hashBytes.byteLength === report.bytes && digest === report.sha256;
      return { ...(verified ? ok : failure("report-mismatch")), elapsedMs: Math.round(performance.now() - start) };
    }
    return { data: result.data, elapsedMs: result.elapsedMs, digest };
  } catch (error) {
    return {
      ...unverified(error?.name === "TimeoutError" ? "timeout" : phase === "body" ? "invalid-body" : "network"),
      phase, elapsedMs: Math.round(performance.now() - start)
    };
  }
}

export function githubDenied(check) {
  return check?.status === "unverified" && check.reason === "http-error" &&
    (check.httpStatus === 403 || check.httpStatus === 429);
}

async function productionRef(ref, options) {
  if (githubDenied(ref)) {
    // A one-time branch read can establish the exact revision. It cannot
    // establish workflow activity or turn an unknown schedule into success.
    const git = await readProductionGitRef(options);
    if (git.status === "unverified") return { ...ref, gitReason: git.reason };
    return {
      ...git, source: "git", restStatus: ref.httpStatus,
      ...(ref.quotaExhausted ? { quotaExhausted: true } : {})
    };
  }
  if (ref.status) return ref;
  const { data, elapsedMs } = ref;
  return data?.ref === "refs/heads/production" && data.object?.type === "commit" && sha(data.object.sha)
    ? { ...ok, commit: data.object.sha, source: "rest", elapsedMs }
    : { ...unverified("invalid-ref"), elapsedMs };
}

function scannerCheck(data, now) {
  const measured = instant(data?.timestamp);
  if (!Number.isFinite(measured) || measured > now + minute) return unverified("invalid-timestamp");
  const state = { measuredAt: new Date(measured).toISOString() };
  if (now - measured > 5 * minute) return { ...failure("stale"), ...state };
  if (!sha(data.workerDeployment) || data.workerDeployment !== data.deployment ||
      !/^[0-9a-f]{64}$/.test(data.workerBundleSha256 ?? "")) return { ...failure("worker-identity"), ...state };
  const preload = preloadWindow(data, now);
  if (!preload) return { ...unverified("missing-browser-evidence"), ...state };
  if (preload.level === "critical") return { ...failure("preload-upgrade-due"), ...state, preload };
  if (data.checks?.addressKernel !== "ready") return { ...failure("address-verification"), ...state };
  // The same bounded retention continuation as production-health.yml.
  const store = data.checks?.reportStore;
  const continuation = data.status === "degraded" && data.warnings?.length === 1 &&
    data.warnings[0] === "Report retention reached its per-pass limit and continues on the next pass; scans and saved reports are unaffected." &&
    store?.retentionContinuationPending === true && store.retentionHealthy === true &&
    store.capacityExhausted === false && data.capabilities?.savedReports === true;
  if (data.checks?.chromiumSandbox !== "enabled" || data.ok !== true || data.scansAvailable !== true || data.authenticated !== false ||
      data.openAccess !== true || data.turnstile !== true || data.storage !== "r2" || !productionV3StoreReady(data) ||
      !Array.isArray(data.warnings) || (!continuation && (data.status !== "ok" || data.warnings.length))) {
    return { ...failure("not-ready"), ...state };
  }
  return { ...ok, ...state, preload, retentionContinuation: continuation };
}

function ingressCheck(data) {
  const c = data?.checks;
  return data?.ok === true && data.status === "ready" && data.scope === "public-ingress-preflight" &&
    c?.openAccess === true && c.turnstile?.configuration === "verified" && c.turnstile.challengeSolved === false &&
    c.quota?.readiness === "ready" && c.quota.consumed === false && c.monitorBypassUsed === false &&
    c.scanSubmitted === false ? ok : failure("not-ready");
}

function braveCheck(data, now) {
  const fetched = instant(data.filterFetchedAt);
  if (!Number.isFinite(fetched) || fetched > now + minute || !id(data.filterSourceCount) ||
      typeof data.filterManifestDigest !== "string" || !/^[0-9a-f]{64}$/.test(data.filterManifestDigest)) {
    return unverified("invalid-filter-evidence");
  }
  return {
    ...(now - fetched > maxPublicationAge ? failure("stale") : ok),
    fetchedAt: new Date(fetched).toISOString(), sources: data.filterSourceCount
  };
}

function siteAges(sortedDates, now) {
  const stale = sortedDates.filter(date => now - date > maxPublicationAge).length;
  return {
    sites: sortedDates.length, current: sortedDates.length - stale, stale,
    oldestScannedAt: new Date(sortedDates[0]).toISOString(),
    latestScannedAt: new Date(sortedDates.at(-1)).toISOString()
  };
}

function historicalCheck(data, now) {
  const dates = data.aggregateSiteDates;
  const eligible = instant(data.latestEligibleEvidence);
  const aggregate = instant(data.latestAggregateEvidence);
  if (!id(data.siteCount) || !Array.isArray(dates) || dates.length !== data.siteCount ||
      !Number.isFinite(eligible) || eligible > now + minute || eligible < aggregate) {
    return unverified("invalid-historical-evidence");
  }
  const sorted = dates.map(instant).sort((a, b) => a - b);
  if (!sorted.every(Number.isFinite) || aggregate !== sorted.at(-1)) return unverified("invalid-aggregate-dates");
  // Retired cohorts disclose age but have no ongoing refresh requirement.
  return { ...ok, ...siteAges(sorted, now), latestEligibleEvidence: new Date(eligible).toISOString() };
}

function v3Check(corpus, manifest, now) {
  if (corpus == null) return unverified("missing-v3-evidence");
  if (manifest.status) return manifest;
  // A rebuild or a new visit to one domain cannot refresh other domains.
  // Verify the published dates against the exact served manifest bytes.
  // Report body verification belongs to the build and static smoke tests.
  try {
    const { summary } = summarizeStatusManifestV3(manifest.data, manifest.digest);
    if (instant(summary.latestScannedAt) > now + minute) return unverified("invalid-manifest-entry");
    if (!statusMatchesManifestV3(corpus, summary)) return unverified("manifest-mismatch");
    const ages = siteAges(summary.siteDates.map(instant), now);
    return { ...(ages.stale ? failure("stale") : ok), ...ages, reports: summary.reportCount };
  } catch {
    return unverified("invalid-manifest-entry");
  }
}

function scheduled(data, now, deep, pageSize) {
  const items = data?.workflow_runs;
  if (!Array.isArray(items) || !Number.isSafeInteger(data.total_count) ||
      items.length !== Math.min(data.total_count, pageSize)) return unverified("invalid-run-list");
  if (new Set(items.map(run => run?.id)).size !== items.length ||
      items.some(run => !id(run?.id) || !id(run.run_attempt) || run.repository?.full_name !== REPOSITORY ||
      run.path !== WORKFLOW || run.head_branch !== "main" || run.event !== "schedule" ||
      !sha(run.head_sha) || ![DEEP, SHALLOW].includes(run.display_title) ||
      !Number.isFinite(instant(run.created_at)) || instant(run.created_at) > now + minute)) {
    return unverified("invalid-run-identity");
  }
  // created_at is the schedule delivery time. Retries cannot refresh it.
  const lanes = items.filter(run => !deep || run.display_title === DEEP)
    .sort((a, b) => instant(b.created_at) - instant(a.created_at) || b.id - a.id);
  // Three quarter-hour ticks are a local alert threshold, not a delivery SLA.
  const maxAgeMinutes = deep ? DEEP_MINUTES : 45;
  // A fresh delivery ends a gap without erasing it. Measure adjacent delivery
  // times only within this validated page. The open interval to now belongs
  // to the current freshness check below, not the historical gaps.
  const deliveryHistory = {
    sampledRuns: lanes.length, listingTruncated: data.total_count > items.length,
    previousIntervalMs: null, gaps: []
  };
  for (let index = 1; index < lanes.length; index++) {
    const earlier = lanes[index];
    const later = lanes[index - 1];
    const start = instant(earlier.created_at);
    const end = instant(later.created_at);
    const intervalMs = end - start;
    if (index === 1) deliveryHistory.previousIntervalMs = intervalMs;
    if (intervalMs > maxAgeMinutes * minute) {
      deliveryHistory.gaps.push({
        fromRunId: earlier.id, toRunId: later.id,
        from: new Date(start).toISOString(), to: new Date(end).toISOString(), intervalMs
      });
    }
  }
  if (!lanes.length) {
    // A burst of delayed shallow runs can push a recent hourly run off
    // this page. Only infer a gap if the sample reaches past the cutoff.
    if (deliveryHistory.listingTruncated) {
      const coversWindow = items.some(run => now - instant(run.created_at) > maxAgeMinutes * minute);
      return { ...(coversWindow ? failure("stale") : unverified("short-window")), maxAgeMinutes, deliveryHistory };
    }
    return { ...failure("absent"), maxAgeMinutes, deliveryHistory };
  }
  const run = lanes[0];
  const created = instant(run.created_at);
  const info = {
    runId: run.id, attempt: run.run_attempt, lane: run.display_title === DEEP ? "deep" : "shallow",
    createdAt: new Date(created).toISOString(), maxAgeMinutes, stale: now - created > maxAgeMinutes * minute,
    deliveryHistory
  };
  if (run.status === "completed") {
    if (!["action_required", "cancelled", "failure", "neutral", "skipped", "stale", "success", "timed_out", "startup_failure"]
      .includes(run.conclusion)) return { ...unverified("invalid-conclusion"), ...info };
    if (run.conclusion !== "success") return { ...failure("unsuccessful"), ...info, conclusion: run.conclusion };
    return { ...(info.stale ? failure("stale") : ok), ...info, conclusion: "success" };
  }
  if (!["queued", "in_progress", "requested", "waiting", "pending"].includes(run.status) || run.conclusion !== null) {
    return { ...unverified("invalid-status"), ...info };
  }
  return { ...(info.stale ? failure("stale") : { status: "pending" }), ...info };
}

export async function checkProductionHealth({
  fetcher = fetch, clock = Date.now, timeoutMs = 10_000, runPageSize = 24, sampleReport = false
} = {}) {
  if (!Number.isSafeInteger(runPageSize) || runPageSize < 1 || runPageSize > 24) {
    throw new RangeError("Invalid health check sample size");
  }
  // Cache-bust the Pages receipt as the deployment workflow does. The
  // public-ingress route requires no query and consumes no visitor scan.
  const urls = [
    `https://sitebehavior.org/deployment.json?monitor=independent-${clock()}`,
    `${scanner}/api/health`,
    `${scanner}/api/health/public-ingress`,
    `${scanner}/api/v3/corpus?view=stats`,
    `${github}/git/ref/heads/production`,
    workflow,
    `${workflow}/runs?event=schedule&branch=main&per_page=${runPageSize}`,
    snapshotUrl, manifestUrl
  ];
  // Keep each read's deadline independent of waiting for a free connection.
  // Workers can have six outgoing requests waiting for headers at once.
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < urls.length) {
      const index = next++;
      results[index] = await read(fetcher, urls[index], timeoutMs);
    }
  }));
  const [pages, health, ingress, corpus, ref, monitor, runs, snapshot, manifest] = results;
  const production = await productionRef(ref, { repository: REPOSITORY, fetcher, clock, timeoutMs });
  const now = clock();
  function evaluate(source, assess) {
    return source.status ? source : { ...assess(source.data), elapsedMs: source.elapsedMs };
  }
  const checks = {
    pages: evaluate(pages, data => data?.schemaVersion === 1 && sha(data.deployment)
      ? { ...ok, commit: data.deployment } : unverified("invalid-receipt")),
    scanner: evaluate(health, data => ({
      ...scannerCheck(data, now), commit: sha(data?.deployment) ? data.deployment : null
    })),
    ingress: evaluate(ingress, ingressCheck),
    corpus: evaluate(corpus, data => data?.ok === true && id(data.stats?.distinctSites)
      ? { ...ok, sites: data.stats.distinctSites } : failure("invalid-stats")),
    production,
    workflow: evaluate(monitor, data => {
      if (data?.path !== WORKFLOW) return unverified("invalid-workflow");
      if (data.state === "active") return ok;
      return ["deleted", "disabled_fork", "disabled_inactivity", "disabled_manually"].includes(data.state)
        ? failure("not-active") : unverified("invalid-workflow-state");
    }),
    scheduled: evaluate(runs, data => scheduled(data, now, false, runPageSize)),
    hourly: evaluate(runs, data => scheduled(data, now, true, runPageSize))
  };
  const commits = [checks.pages.commit, checks.scanner.commit, checks.production.commit];
  checks.deployment = new Set(commits.filter(Boolean)).size > 1 ? failure("revision-mismatch")
    : commits.every(Boolean) ? ok : unverified("missing-revision");
  checks.publication = evaluate(snapshot, data => {
    if (data?.schemaVersion !== 1 || !sha(data.sourceRevision)) return unverified("invalid-source");
    if (!checks.pages.commit) return unverified("missing-revision");
    if (data.sourceRevision !== checks.pages.commit) return unverified("revision-mismatch");
    return { ...ok, sourceRevision: data.sourceRevision };
  });
  if (checks.publication.status === "ok") {
    checks.brave = braveCheck(snapshot.data, now);
    checks.historical = historicalCheck(snapshot.data, now);
    checks.v3Corpus = v3Check(snapshot.data.v3Corpus, manifest, now);
    if (checks.corpus.status === "ok" && (checks.v3Corpus.status === "ok" || checks.v3Corpus.reason === "stale") &&
        checks.corpus.sites < snapshot.data.v3Corpus.siteCount) {
      checks.corpus = { ...checks.corpus, ...failure("incomplete-seed") };
    }
  }
  if (sampleReport) {
    // v3Check first validates every ID, exact relative filename, length
    // and digest and binds the manifest to the served status snapshot.
    // A stale but validated manifest can still prove delivery integrity.
    const corpusCheck = checks.v3Corpus;
    if (corpusCheck?.status === "ok" || corpusCheck?.reason === "stale") {
      const entries = manifest.data.reports;
      const index = Math.floor(now / (15 * minute)) % entries.length;
      const entry = entries[index];
      const result = entry.bytes > 8 * 1024 * 1024
        ? unverified("report-size-limit")
        : await read(fetcher, new URL(entry.file, manifestUrl).href, timeoutMs, entry);
      checks.reportSample = { ...result, index, checkedAt: new Date(clock()).toISOString() };
    } else {
      checks.reportSample = unverified("missing-manifest-evidence");
    }
  }
  const issues = Object.keys(checks).filter(key => checks[key].status !== "ok");
  const exitCode = issues.some(key => checks[key].status === "failed") ? 1 : issues.length ? 2 : 0;
  return {
    observedAt: new Date(now).toISOString(),
    status: ["healthy", "failed", "unverified"][exitCode], exitCode, issues, checks
  };
}

if (import.meta.main) {
  checkProductionHealth({ sampleReport: process.argv.includes("--sample-report") }).then(report => {
    console.log(JSON.stringify(report));
    process.exitCode = report.exitCode;
  }).catch(() => {
    console.log(JSON.stringify({
      observedAt: new Date().toISOString(), status: "unverified", exitCode: 2, issues: ["checker"], checks: {}
    }));
    process.exitCode = 2;
  });
}

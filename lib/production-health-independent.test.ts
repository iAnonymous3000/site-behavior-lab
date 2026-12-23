import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { REPORT_RETENTION_CONTINUATION_WARNING } from "./runtime-status";
import {
  PUBLIC_STATUS_MAX_CLOCK_SKEW_MS,
  PUBLIC_STATUS_MAX_CORPUS_AGE_MS,
  PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS
} from "./public-status";

const { checkProductionHealth, healthTarget } = require(path.resolve("scripts/check-production-health.mjs"));
test("the portable observer tracks the canonical repository, workflow and schedule", () => {
  const { REPOSITORY } = require(path.resolve("scripts/production-ci-lib.mjs"));
  const ledger = require(path.resolve("scripts/durable-soak-ledger-lib.mjs"));
  assert.deepEqual(healthTarget, {
    REPOSITORY,
    DEEP: ledger.DURABLE_SOAK_DEEP_RUN_NAME,
    SHALLOW: ledger.DURABLE_SOAK_SHALLOW_RUN_NAME,
    WORKFLOW: ledger.DURABLE_SOAK_HEALTH_WORKFLOW,
    DEEP_MINUTES: ledger.DURABLE_SOAK_MAXIMUM_GAP_MINUTES
  });
});
test.beforeEach(t => {
  assert.ok("mock" in t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
});
const now = Date.parse("2026-12-12T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const historical = ago(30 * 24 * 60);
const corpusBoundary = new Date(now - PUBLIC_STATUS_MAX_CORPUS_AGE_MS).toISOString();
const future = new Date(now + PUBLIC_STATUS_MAX_CLOCK_SKEW_MS + 1).toISOString();
const commit = "1234567890abcdef1234567890abcdef12345678";
const repo = "iAnonymous3000/site-behavior-lab";
const workflow = ".github/workflows/production-health.yml";
const gh = `https://api.github.com/repos/${repo}`;
const scanner = "https://scan.sitebehavior.org";
const urls = [
  `https://sitebehavior.org/deployment.json?monitor=independent-${now}`,
  `${scanner}/api/health`,
  `${scanner}/api/health/public-ingress`,
  `${scanner}/api/v3/corpus?view=stats`,
  `${gh}/git/ref/heads/production`,
  `${gh}/actions/workflows/production-health.yml`,
  `${gh}/actions/workflows/production-health.yml/runs?event=schedule&branch=main&per_page=24`,
  "https://sitebehavior.org/status/snapshot.json",
  "https://sitebehavior.org/v3/manifest.json"
];
const privateText = "private-fixture-content";

function delivery(id: number, age: number, deep = false) {
  return {
    id, run_attempt: 1, created_at: ago(age).replace(".000Z", "Z"), updated_at: ago(0),
    repository: { full_name: repo }, path: workflow, event: "schedule",
    // Scheduled Actions use main. It may legitimately differ from production.
    head_branch: "main", head_sha: "b".repeat(40), status: "completed", conclusion: "success",
    display_title: deep ? "production-health/deep-hourly-v1" : "production-health/shallow-quarter-hour-v1"
  };
}

function visit(id: string, canonicalDomain: string, scannedAt: string) {
  const reportId = `${scannedAt.slice(0, 10).replaceAll("-", "")}-${id.repeat(32)}`;
  return {
    reportId, canonicalDomain, scannedAt, file: `reports/${reportId}.json`,
    bytes: 1024, sha256: id.repeat(64), reportDigest: "d".repeat(64)
  };
}

function fixture() {
  const pages = { schemaVersion: 1, deployment: commit };
  const health = {
    ok: true, status: "ok", timestamp: ago(1), deployment: commit, openAccess: true,
    workerDeployment: commit, workerBundleSha256: "ab".repeat(32),
    turnstile: true, scansAvailable: true, storage: "r2", authenticated: false, warnings: [] as string[],
    capabilities: { savedReports: true },
    checks: {
      addressKernel: "ready",
      chromiumSandbox: "enabled",
      chromiumPreload: {
        version: "159.0.8154.6", estimatedCutoff: ago(-30 * 1440), estimatedDaysRemaining: 30
      },
      reportStore: { maxAgeDays: 7 },
      v3ReportStore: {
        healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "sqlite", maxAgeDays: 7, maxCount: null
      }
    }
  };
  const ingress = {
    ok: true, status: "ready", scope: "public-ingress-preflight",
    checks: {
      openAccess: true, turnstile: { configuration: "verified", challengeSolved: false },
      quota: { readiness: "ready", consumed: false }, monitorBypassUsed: false, scanSubmitted: false
    }
  };
  const corpus = { ok: true, stats: { distinctSites: 18 } };
  const ref = { ref: "refs/heads/production", object: { type: "commit", sha: commit } };
  const monitor = { path: workflow, state: "active" };
  const runs = { total_count: 2, workflow_runs: [delivery(10, 65, true), delivery(11, 11)] };
  const manifest = {
    schemaVersion: 1, generatedAt: ago(0), privateText,
    reports: [
      visit("a", "one.example", ago(10)),
      visit("b", "two.example", corpusBoundary),
      visit("c", "one.example", historical)
    ]
  };
  const manifestSha256 = () => createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  const snapshot = {
    schemaVersion: 1, sourceRevision: commit,
    latestAggregateEvidence: historical, latestEligibleEvidence: ago(20 * 24 * 60),
    siteCount: 2, aggregateSiteDates: [historical, ago(32 * 24 * 60)],
    filterFetchedAt: new Date(now - PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS).toISOString(),
    filterSourceCount: 31, filterManifestDigest: "a".repeat(64),
    v3Corpus: {
      siteCount: 2, reportCount: 3, siteDates: [corpusBoundary, ago(10)],
      oldestScannedAt: corpusBoundary, latestScannedAt: ago(10), manifestSha256: manifestSha256()
    }
  };
  const sources = [pages, health, ingress, corpus, ref, monitor, runs, snapshot, manifest];
  async function check(override?: { source: number; respond: () => Response | Promise<Response> }) {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const result = await checkProductionHealth({
      clock: () => now,
      fetcher: (url: string, init: RequestInit) => {
        requests.push({ url, init });
        const index = urls.indexOf(url);
        return index === override?.source ? override.respond() : Response.json({ ...sources[index], privateText });
      }
    });
    assert.deepEqual(requests.map(r => r.url).sort(), [...urls].sort());
    for (const { init } of requests) {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      assert.ok(init.signal instanceof AbortSignal);
      assert.deepEqual(init.headers, { accept: "application/json", "user-agent": "Site-Behavior-Lab-Observer" });
      assert.equal(init.body, undefined);
    }
    assert.equal(result.observedAt, ago(0));
    assert.doesNotMatch(JSON.stringify(result), /private-fixture-content|https?:\/\//);
    return result;
  }
  return { check, pages, health, ingress, corpus, ref, monitor, runs, snapshot, manifest, manifestSha256 };
}

test("a complete public snapshot distinguishes the latest scheduled and hourly deliveries", async () => {
  const report = await fixture().check();
  assert.equal(report.status, "healthy");
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.issues, []);
  assert.equal(report.checks.scheduled.runId, 11);
  assert.equal(report.checks.hourly.runId, 10);
  assert.equal(report.checks.corpus.sites, 18);
  assert.equal(report.checks.deployment.status, "ok");
});

test("fresh deliveries retain earlier schedule gaps without keeping a resolved incident open", async () => {
  const f = fixture();
  // Deliberately out of order. A retry of the oldest deep run updated it just now.
  f.runs.workflow_runs = [
    { ...delivery(6, 200, true), run_attempt: 2 }, delivery(9, 5), delivery(7, 140), delivery(8, 15, true)
  ];
  f.runs.total_count = 4;
  const report = await f.check();
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.checks.scheduled.deliveryHistory, {
    sampledRuns: 4, listingTruncated: false, previousIntervalMs: 10 * 60_000,
    gaps: [
      { fromRunId: 7, toRunId: 8, from: ago(140), to: ago(15), intervalMs: 125 * 60_000 },
      { fromRunId: 6, toRunId: 7, from: ago(200), to: ago(140), intervalMs: 60 * 60_000 }
    ]
  });
  assert.deepEqual(report.checks.hourly.deliveryHistory, {
    sampledRuns: 2, listingTruncated: false, previousIntervalMs: 185 * 60_000,
    gaps: [{ fromRunId: 6, toRunId: 8, from: ago(200), to: ago(15), intervalMs: 185 * 60_000 }]
  });
});

test("delivery intervals use the same strict thresholds as current freshness", async () => {
  const f = fixture();
  f.runs.workflow_runs = [delivery(3, 0, true), delivery(2, 45), delivery(1, 90, true)];
  f.runs.total_count = 3;
  const { checks } = await f.check();
  assert.deepEqual(checks.scheduled.deliveryHistory.gaps, []);
  assert.deepEqual(checks.hourly.deliveryHistory.gaps, []);
  f.runs.workflow_runs[2].created_at = new Date(now - 90 * 60_000 - 1).toISOString();
  const over = await f.check();
  assert.equal(over.checks.scheduled.deliveryHistory.gaps[0].intervalMs, 45 * 60_000 + 1);
  assert.equal(over.checks.hourly.deliveryHistory.gaps[0].intervalMs, 90 * 60_000 + 1);
});

test("a pending or failed delivery ends a delivery gap without proving a successful check", async () => {
  const f = fixture();
  f.runs.workflow_runs = [delivery(2, 1, true), delivery(1, 120, true)];
  for (const [status, conclusion, expected, exit] of [
    ["in_progress", null, "pending", 2], ["completed", "failure", "failed", 1]
  ] as const) {
    Object.assign(f.runs.workflow_runs[0], { status, conclusion });
    const report = await f.check();
    assert.equal(report.exitCode, exit);
    for (const check of [report.checks.scheduled, report.checks.hourly]) {
      assert.equal(check.status, expected);
      assert.equal(check.deliveryHistory.previousIntervalMs, 119 * 60_000);
      assert.equal(check.deliveryHistory.gaps.length, 1);
    }
  }
});

test("a manual run cannot contribute to either schedule history", async () => {
  const f = fixture();
  f.runs.workflow_runs[0].event = "workflow_dispatch";
  const report = await f.check();
  assert.equal(report.exitCode, 2);
  for (const check of [report.checks.scheduled, report.checks.hourly]) {
    assert.equal(check.reason, "invalid-run-identity");
    assert.equal(check.deliveryHistory, undefined);
  }
});

test("a healthy container cannot mask a different Worker revision or absent bundle digest", async () => {
  for (const patch of [{ workerDeployment: "f".repeat(40) }, { workerBundleSha256: "" }]) {
    const f = fixture();
    Object.assign(f.health, patch);
    const report = await f.check();
    assert.deepEqual(report.issues, ["scanner"]);
    assert.equal(report.exitCode, 1);
  }
});

test("deployment drift is independent of availability and includes agreement on the wrong SHA", async () => {
  for (const source of ["ref", "pages", "scanner"]) {
    const f = fixture();
    const other = "f".repeat(40);
    if (source === "ref") f.ref.object.sha = other;
    if (source === "pages") f.pages.deployment = f.snapshot.sourceRevision = other;
    if (source === "scanner") f.health.deployment = f.health.workerDeployment = other;
    const report = await f.check();
    assert.deepEqual(report.issues, ["deployment"]);
    assert.equal(report.exitCode, 1);
  }
});

test("historical age is disclosed separately from current Brave inputs and v3 publication", async () => {
  const f = fixture();
  const { checks, exitCode } = await f.check();
  assert.equal(exitCode, 0);
  assert.equal(checks.publication.sourceRevision, commit);
  assert.equal(checks.historical.stale, 2);
  assert.equal(checks.historical.latestScannedAt, historical);
  assert.equal(checks.historical.latestEligibleEvidence, f.snapshot.latestEligibleEvidence);
  assert.equal(checks.brave.fetchedAt, f.snapshot.filterFetchedAt);
  assert.deepEqual(checks.v3Corpus, {
    status: "ok", sites: 2, reports: 3, current: 2, stale: 0,
    oldestScannedAt: corpusBoundary, latestScannedAt: ago(10)
  });
});

test("a fresh rebuild, recent visit or healthy live scanner cannot refresh another site's stale publication", async () => {
  const f = fixture();
  const stale = new Date(now - PUBLIC_STATUS_MAX_CORPUS_AGE_MS - 1).toISOString();
  f.manifest.reports[1].scannedAt = stale;
  const v3 = f.snapshot.v3Corpus;
  v3.siteDates[0] = v3.oldestScannedAt = stale;
  v3.manifestSha256 = f.manifestSha256();
  const result = await f.check();
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.issues, ["v3Corpus"]);
  assert.equal(result.checks.v3Corpus.stale, 1);
  assert.equal(result.checks.v3Corpus.current, 1);
  assert.equal(result.checks.corpus.status, "ok");
  f.corpus.stats.distinctSites = 1;
  const shortage = await f.check();
  assert.equal(shortage.checks.v3Corpus.reason, "stale");
  assert.equal(shortage.checks.corpus.reason, "incomplete-seed");
  f.corpus.stats.distinctSites = 18;
  f.snapshot.filterFetchedAt = new Date(now - PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS - 1).toISOString();
  const both = await f.check();
  assert.deepEqual(both.issues, ["brave", "v3Corpus"]);
  assert.equal(both.checks.brave.reason, "stale");
});

test("malformed or mismatched publication sources cannot certify freshness", async () => {
  for (const change of [{ sourceRevision: "f".repeat(40) }, { sourceRevision: null }, { schemaVersion: 2 }]) {
    const f = fixture();
    Object.assign(f.snapshot, change);
    const result = await f.check();
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.issues, ["publication"]);
    assert.equal(result.checks.brave, undefined);
    assert.equal(result.checks.deployment.status, "ok");
  }
  for (const [source, issue] of [[7, "publication"], [8, "v3Corpus"]] as const) {
    const result = await fixture().check({ source, respond: () => new Response(privateText, { status: 503 }) });
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.issues, [issue]);
    assert.equal(result.checks[issue].httpStatus, 503);
  }
  const f = fixture();
  const oversized = await f.check({
    source: 7, respond: () => new Response(" ".repeat(64 * 1024) + JSON.stringify(f.snapshot))
  });
  assert.equal(oversized.checks.publication.reason, "invalid-body");
});

test("invalid or absent evidence is unverified per source, preserving independent findings", async () => {
  for (const [change, issue] of [
    [{ filterFetchedAt: future }, "brave"], [{ filterFetchedAt: null }, "brave"],
    [{ filterSourceCount: 0 }, "brave"], [{ filterManifestDigest: privateText }, "brave"],
    [{ latestEligibleEvidence: future }, "historical"], [{ latestAggregateEvidence: ago(0) }, "historical"],
    [{ aggregateSiteDates: [historical, "2026-11-31T00:00:00Z"] }, "historical"],
    [{ v3Corpus: undefined }, "v3Corpus"], [{ v3Corpus: null }, "v3Corpus"]
  ] as const) {
    const f = fixture();
    Object.assign(f.snapshot, change);
    const result = await f.check();
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.issues, [issue]);
  }
  const f = fixture();
  f.snapshot.filterFetchedAt = historical;
  const result = await f.check({ source: 8, respond: () => new Response(privateText) });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.issues, ["brave", "v3Corpus"]);
  assert.equal(result.checks.v3Corpus.status, "unverified");
});

test("the v3 snapshot must match exact manifest bytes and the latest observation per site", async () => {
  for (const change of [
    { manifestSha256: "b".repeat(64) }, { oldestScannedAt: ago(0) }, { latestScannedAt: ago(0) },
    { siteCount: 3 }, { reportCount: 2 }, { siteDates: [ago(10), corpusBoundary] },
    { siteDates: [historical, ago(10)], oldestScannedAt: historical }
  ]) {
    const f = fixture();
    Object.assign(f.snapshot.v3Corpus, change);
    assert.deepEqual((await f.check()).issues, ["v3Corpus"]);
  }
  const f = fixture();
  const result = await f.check({ source: 8, respond: () => new Response(JSON.stringify(f.manifest) + "\n") });
  assert.equal(result.checks.v3Corpus.reason, "manifest-mismatch");
  for (const change of [{ scannedAt: future }, f.manifest.reports[1], { canonicalDomain: null }, { sha256: null }]) {
    const bad = fixture();
    Object.assign(bad.manifest.reports[0], change);
    bad.snapshot.v3Corpus.manifestSha256 = bad.manifestSha256();
    assert.equal((await bad.check()).checks.v3Corpus.reason, "invalid-manifest-entry");
  }
});

test("the observer detects a missing seed, verification outage and approaching preload cutoff separately", async () => {
  const f = fixture();
  f.corpus.stats.distinctSites = 1;
  f.health.checks.addressKernel = "unavailable";
  const first = (await f.check()).checks;
  assert.equal(first.corpus.reason, "incomplete-seed");
  assert.equal(first.scanner.reason, "address-verification");
  f.health.checks.addressKernel = "ready";
  for (const [days, level] of [[15, "ok"], [14, "warning"], [3, "critical"], [-1, "critical"]] as const) {
    const data = f.health.checks.chromiumPreload;
    data.estimatedCutoff = ago(-days * 1440);
    data.estimatedDaysRemaining = days;
    const scanner = (await f.check()).checks.scanner;
    assert.equal(scanner.preload.level, level);
    assert.equal(scanner.status, level === "critical" ? "failed" : "ok");
  }
});

test("scanner health freshness, availability, ingress and corpus are separate failure signals", async () => {
  const f = fixture();
  f.health.timestamp = ago(5);
  assert.equal((await f.check()).exitCode, 0);
  f.health.timestamp = ago(6);
  assert.equal((await f.check()).checks.scanner.reason, "stale");
  f.health.timestamp = ago(-2);
  assert.equal((await f.check()).exitCode, 2);
  f.health.timestamp = ago(0);
  f.health.scansAvailable = false;
  f.ingress.checks.quota.consumed = true;
  f.corpus.stats.distinctSites = 0;
  const result = await f.check();
  assert.deepEqual(result.issues, ["scanner", "ingress", "corpus"]);
  assert.equal(result.exitCode, 1);
});

test("scanner readiness requires seven-day uncapped v3 shares independently of legacy retention", async () => {
  const f = fixture();
  const { v3ReportStore } = f.health.checks;
  for (const backend of ["sqlite", "d1-http"]) {
    v3ReportStore.indexBackend = backend;
    assert.equal((await f.check()).exitCode, 0);
  }
  for (const change of [
    { healthy: false }, { schemaReady: false }, { blobBackend: "filesystem" }, { indexBackend: "unavailable" },
    { maxAgeDays: 1 }, { maxAgeDays: "7" }, { maxAgeDays: undefined }, { maxCount: 50 }, { maxCount: undefined }
  ]) {
    Object.assign(f.health.checks, { v3ReportStore: { ...v3ReportStore, ...change } });
    const report = await f.check();
    assert.equal(report.exitCode, 1, Object.keys(change)[0]);
    assert.deepEqual(report.issues, ["scanner"]);
    assert.equal(report.checks.scanner.reason, "not-ready");
  }
  Reflect.deleteProperty(f.health.checks, "v3ReportStore");
  assert.equal((await f.check()).exitCode, 1);
  f.health.checks.v3ReportStore = v3ReportStore;
  f.health.capabilities.savedReports = false;
  assert.equal((await f.check()).exitCode, 1);
});

test("a newer shallow success cannot mask the latest deep failure or an old retried run", async () => {
  const f = fixture();
  const [deep, shallow] = f.runs.workflow_runs;
  deep.conclusion = "failure";
  assert.deepEqual((await f.check()).issues, ["hourly"]);
  shallow.conclusion = "cancelled";
  assert.equal((await f.check()).checks.scheduled.conclusion, "cancelled");
  deep.conclusion = shallow.conclusion = "success";
  deep.created_at = ago(90);
  shallow.created_at = ago(45);
  assert.equal((await f.check()).exitCode, 0);
  deep.run_attempt = 2;
  deep.created_at = ago(91);
  shallow.created_at = ago(46);
  const result = await f.check();
  assert.equal(result.checks.hourly.reason, "stale");
  assert.equal(result.checks.scheduled.reason, "stale");
  assert.deepEqual(result.checks.hourly.deliveryHistory, {
    sampledRuns: 1, listingTruncated: false, previousIntervalMs: null, gaps: []
  });
  assert.deepEqual(result.checks.scheduled.deliveryHistory.gaps, []);
  assert.equal(result.exitCode, 1);
});

test("only the monitor's documented healthy retention continuation can qualify degraded status", async () => {
  const f = fixture();
  const reportStore = { retentionContinuationPending: true, retentionHealthy: true, capacityExhausted: false };
  Object.assign(f.health, {
    status: "degraded", checks: { ...f.health.checks, reportStore },
    warnings: [REPORT_RETENTION_CONTINUATION_WARNING]
  });
  assert.equal((await f.check()).exitCode, 0);
  f.health.checks.v3ReportStore.maxAgeDays = 1;
  assert.equal((await f.check()).exitCode, 1);
  f.health.checks.v3ReportStore.maxAgeDays = 7;
  reportStore.capacityExhausted = true;
  assert.equal((await f.check()).exitCode, 1);
  reportStore.capacityExhausted = false;
  f.health.warnings.push(privateText);
  assert.equal((await f.check()).exitCode, 1);
});

test("no deliveries, no deep run and a disabled workflow are affirmative findings", async () => {
  const f = fixture();
  f.runs.workflow_runs.shift();
  f.runs.total_count--;
  assert.deepEqual((await f.check()).issues, ["hourly"]);
  f.runs.workflow_runs.pop();
  f.runs.total_count--;
  f.monitor.state = "disabled_inactivity";
  const report = await f.check();
  assert.equal(report.checks.scheduled.reason, "absent");
  assert.equal(report.checks.workflow.reason, "not-active");
  assert.equal(report.exitCode, 1);
});

test("a truncated burst of shallow deliveries cannot prove the hourly check is missing", async () => {
  const f = fixture();
  f.runs.total_count = 25;
  f.runs.workflow_runs = Array.from({ length: 24 }, (_, index) => delivery(index + 1, index));
  const result = await f.check();
  assert.equal(result.exitCode, 2);
  assert.equal(result.checks.scheduled.status, "ok");
  assert.equal(result.checks.hourly.reason, "short-window");
  assert.deepEqual(result.checks.hourly.deliveryHistory, {
    sampledRuns: 0, listingTruncated: true, previousIntervalMs: null, gaps: []
  });
  assert.equal(result.checks.scheduled.deliveryHistory.sampledRuns, 24);
  f.runs.workflow_runs[23].created_at = ago(91);
  assert.equal((await f.check()).checks.hourly.reason, "stale");
});

test("untrusted run identity, future timestamps and incomplete listings cannot yield success", async () => {
  for (const change of [
    { event: "workflow_dispatch" }, { head_branch: "production" }, { display_title: privateText },
    { created_at: ago(-10) }, { path: "other.yml" }, { repository: { full_name: privateText } },
    { conclusion: privateText }, { id: 11 }, { created_at: "2026-11-31T02:35:45Z" }
  ]) {
    const f = fixture();
    Object.assign(f.runs.workflow_runs[0], change);
    assert.equal((await f.check()).exitCode, 2);
  }
  const f = fixture();
  f.runs.total_count++;
  assert.equal((await f.check()).checks.scheduled.reason, "invalid-run-list");
  f.monitor.state = privateText;
  assert.equal((await f.check()).checks.workflow.status, "unverified");
});

test("a pending run cannot certify successful delivery", async () => {
  const f = fixture();
  Object.assign(f.runs.workflow_runs[1], { status: "in_progress", conclusion: null });
  const result = await f.check();
  assert.equal(result.exitCode, 2);
  assert.equal(result.checks.scheduled.status, "pending");
});

test("metadata denial never implies downtime and cannot suppress a separate public failure", async () => {
  const f = fixture();
  const denied = { source: 6, respond: () => new Response(privateText, { status: 403 }) };
  const report = await f.check(denied);
  assert.equal(report.exitCode, 2);
  assert.equal(report.checks.scheduled.httpStatus, 403);
  assert.equal(report.checks.hourly.status, "unverified");
  f.health.turnstile = false;
  const failed = await f.check(denied);
  assert.equal(failed.exitCode, 1);
  assert.deepEqual(failed.issues, ["scanner", "scheduled", "hourly"]);
});

test("HTTP and redirect failures stay distinct from transport and bounded-body uncertainty", async () => {
  const f = fixture();
  for (const status of [302, 503]) {
    const report = await f.check({ source: 0, respond: () => new Response(privateText, {
      status, headers: { location: "https://other.invalid/" }
    }) });
    assert.equal(report.exitCode, 1);
    assert.equal(report.checks.pages.httpStatus, status);
  }
  for (const respond of [
    () => { throw new Error(privateText); },
    () => new Response(privateText),
    () => new Response('{"ok":false,"ok":true,"stats":{"distinctSites":1}}'),
    () => new Response(" ".repeat(128 * 1024) + '{"ok":true,"stats":{"distinctSites":1}}')
  ]) assert.equal((await f.check({ source: 3, respond })).exitCode, 2);
});

test("headers and a stalled body both time out even if the transport ignores cancellation", async (t) => {
  const f = fixture();
  for (const [source, phase, issues] of [
    [1, "headers", ["scanner", "deployment"]], [1, "body", ["scanner", "deployment"]],
    [7, "headers", ["publication"]], [8, "body", ["v3Corpus"]]
  ] as const) {
    const pending = f.check({
      source,
      respond: () => phase === "headers" ? new Promise<Response>(() => {}) : new Response(new ReadableStream())
    });
    // Drain the normal responses before advancing just the fake clock.
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(10_000);
    const result = await pending;
    assert.deepEqual(result.issues, issues);
    if (source === 1) assert.equal(result.checks.deployment.reason, "missing-revision");
    assert.equal(result.exitCode, 2);
    assert.equal(result.checks[issues[0]].phase, phase);
    assert.equal(result.checks[issues[0]].reason, "timeout");
  }
});

test("the observer requires the production Chromium sandbox", async () => {
  const f = fixture();
  assert.equal((await f.check()).checks.scanner.status, "ok");
  f.health.checks.chromiumSandbox = "disabled";
  assert.equal((await f.check()).checks.scanner.reason, "not-ready");
  Reflect.deleteProperty(f.health.checks, "chromiumSandbox");
  assert.equal((await f.check()).checks.scanner.reason, "not-ready");
});

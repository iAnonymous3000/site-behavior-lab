import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

const { checkProductionHealth } = require(path.resolve("scripts/check-production-health.mjs"));
const now = Date.parse("2026-12-12T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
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
  `${gh}/actions/workflows/production-health.yml/runs?event=schedule&branch=main&per_page=24`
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

function fixture() {
  const pages = { schemaVersion: 1, deployment: commit };
  const health = {
    ok: true, status: "ok", timestamp: ago(1), deployment: commit, openAccess: true,
    turnstile: true, scansAvailable: true, storage: "r2", authenticated: false, warnings: [] as string[]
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
  const sources = [pages, health, ingress, corpus, ref, monitor, runs];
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
      assert.deepEqual(init.headers, { accept: "application/json" });
      assert.equal(init.body, undefined);
    }
    assert.equal(result.observedAt, ago(0));
    assert.doesNotMatch(JSON.stringify(result), /private-fixture-content|https?:\/\//);
    return result;
  }
  return { check, pages, health, ingress, corpus, ref, monitor, runs };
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

test("deployment drift is independent of availability and includes agreement on the wrong SHA", async () => {
  for (const source of ["ref", "pages", "scanner"]) {
    const f = fixture();
    const other = "f".repeat(40);
    if (source === "ref") f.ref.object.sha = other;
    if (source === "pages") f.pages.deployment = other;
    if (source === "scanner") f.health.deployment = other;
    const report = await f.check();
    assert.deepEqual(report.issues, ["deployment"]);
    assert.equal(report.exitCode, 1);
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
  assert.equal(result.exitCode, 1);
});

test("only the monitor's documented healthy retention continuation can qualify degraded status", async () => {
  const f = fixture();
  const reportStore = { retentionContinuationPending: true, retentionHealthy: true, capacityExhausted: false };
  Object.assign(f.health, {
    status: "degraded", checks: { reportStore }, capabilities: { savedReports: true },
    warnings: ["Report retention reached its per-pass limit and continues on the next pass; scans and saved reports are unaffected."]
  });
  assert.equal((await f.check()).exitCode, 0);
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
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  for (const phase of ["headers", "body"]) {
    const pending = f.check({
      source: 1,
      respond: () => phase === "headers" ? new Promise<Response>(() => {}) : new Response(new ReadableStream())
    });
    // Drain the six normal responses before advancing just the fake clock.
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(10_000);
    const result = await pending;
    assert.deepEqual(result.issues, ["scanner", "deployment"]);
    assert.equal(result.checks.deployment.reason, "missing-revision");
    assert.equal(result.exitCode, 2);
    assert.equal(result.checks.scanner.phase, phase);
    assert.equal(result.checks.scanner.reason, "timeout");
  }
});

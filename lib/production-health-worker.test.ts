import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Log, LogLevel, Miniflare, Response as WorkerResponse, type Request as WorkerRequest } from "miniflare";

const configPath = "wrangler.production-health.jsonc";
const config = JSON.parse(readFileSync(configPath, "utf8"));
const { observe, default: worker } = require(path.resolve(config.main));
const channels = ["HC_SERVICE", "HC_PUBLICATION", "HC_SCHEDULE", "HC_HOURLY", "HC_OBSERVER"];
const bindings = Object.fromEntries(channels.map(name => [name, randomUUID()]));
const url = (name: string, suffix = "") => `https://hc-ping.com/${bindings[name]}${suffix}`;
const marker = "unsanitized remote message";

test("the observer has only a public-network cron trigger and scoped ping secrets", () => {
  assert.deepEqual(Object.keys(worker), ["scheduled"]);
  assert.deepEqual(config, {
    $schema: "./node_modules/wrangler/config-schema.json",
    name: "site-behavior-lab-production-observer",
    main: "cloudflare/production-health-worker.mjs",
    compatibility_date: "2026-07-21",
    compatibility_flags: ["global_fetch_strictly_public"],
    workers_dev: false, preview_urls: false, observability: { enabled: false },
    triggers: { crons: ["4,19,34,49 * * * *"] },
    secrets: { required: channels }
  });
});

test("malformed, missing or reused IDs and late or future ticks cannot send a signal", async () => {
  let calls = 0;
  const options = { clock: () => 1_000_000, fetcher: () => { calls++; throw new Error(marker); } };
  for (const id of [undefined, "", "https://elsewhere.invalid", bindings.HC_SERVICE,
    bindings.HC_OBSERVER + "/fail", bindings.HC_OBSERVER + "?bad"]) {
    await assert.rejects(observe(options.clock(), { ...bindings, HC_OBSERVER: id }, options), /distinct/);
  }
  for (const time of [NaN, 1_000_001, 699_999]) {
    await assert.rejects(observe(time, bindings, options), /outside/);
  }
  assert.equal(calls, 0);
});

test("receipt failures never leak a URL or body and never suppress a different channel", async () => {
  for (const reply of [
    () => new Response("OK (not found)"),
    () => new Response("OK (rate limited)"),
    () => new Response("OK" + " ".repeat(33)),
    () => new Response("OK", { status: 302, headers: { location: "https://elsewhere.invalid" } }),
    () => { throw new Error(marker + url("HC_HOURLY")); }
  ]) {
    const messages = new Map<string, string>();
    const fetcher = (destination: string, init: RequestInit) => {
      if (init.method === "GET") return new Response(marker, { status: 503 });
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.ok(init.signal instanceof AbortSignal);
      messages.set(destination, String(init.body));
      if (destination === url("HC_HOURLY", "/fail")) return reply();
      return new Response("OK");
    };
    await assert.rejects(observe(Date.now(), bindings, { fetcher }),
      { message: "Independent health signals were not all acknowledged" });
    assert.deepEqual([...messages.keys()].sort(), channels.map(key => url(key, "/fail")).sort());
    assert.deepEqual(JSON.parse(messages.get(url("HC_OBSERVER", "/fail"))!).missing, ["HC_HOURLY"]);
    for (const body of messages.values()) assert.ok(!body.includes(marker) && !body.includes("https:"));
  }
});

test("an unacknowledged observer heartbeat times out, even with a stalled response body", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stalled of [() => new Promise<never>(() => {}), () => new Response(new ReadableStream())]) {
    const { promise, resolve } = Promise.withResolvers<void>();
    const fetcher = (destination: string, init: RequestInit) => {
      if (init.method === "GET") return new Response(null, { status: 503 });
      if (destination !== url("HC_OBSERVER")) return new Response("OK");
      resolve();
      return stalled();
    };
    const run = observe(Date.now(), bindings, { fetcher });
    await promise;
    t.mock.timers.tick(5_000);
    await assert.rejects(run, /not all acknowledged/);
  }
});

test("a dropped heartbeat can recover on a fresh tick while service checks still fail", async () => {
  const interval = 15 * 60_000;
  const start = Date.parse("2026-12-12T12:04:00Z");
  const failures = channels.slice(0, 4).map(name => url(name, "/fail")).sort();
  for (const [index, mode] of ["drop", "late-read", "late-receipt", "recover"].entries()) {
    const scheduled = start + index * interval;
    let now = mode.startsWith("late-") ? scheduled + 5 * 60_000 - 1 : scheduled;
    const posts: string[] = [];
    const fetcher = (destination: string, init: RequestInit) => {
      if (init.method === "GET") {
        if (mode === "late-read") now += 2;
        return new Response(null, { status: 503 });
      }
      posts.push(destination);
      if (mode === "late-receipt") now += 2;
      if (mode === "drop" && destination === url("HC_OBSERVER")) throw new Error(marker);
      return new Response("OK");
    };
    const run = observe(scheduled, bindings, { fetcher, clock: () => now });
    if (mode === "recover") await run;
    else await assert.rejects(run, mode === "drop" ? /not all acknowledged/ : /outside/);
    // Expiry during a check or receipt must leave the missed heartbeat visible.
    if (mode === "drop" || mode === "recover") assert.equal(posts.pop(), url("HC_OBSERVER"));
    assert.deepEqual(posts.sort(), mode === "late-read" ? [] : failures);
  }
});

function fixture() {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const repo = "iAnonymous3000/site-behavior-lab";
  const prefix = `https://api.github.com/repos/${repo}`;
  const workflow = prefix + "/actions/workflows/production-health.yml";
  const workflowPath = ".github/workflows/production-health.yml";
  const commit = "c".repeat(40);
  const reportId = ago(0).slice(0, 10).replaceAll("-", "") + "-" + "b".repeat(32);
  const manifest = {
    schemaVersion: 1, reports: [{
      reportId, canonicalDomain: "example.org", file: `reports/${reportId}.json`, scannedAt: ago(0),
      bytes: 42, sha256: "e".repeat(64), reportDigest: "a".repeat(64)
    }]
  };
  const delivery = (id: number, age: number, deep: boolean) => ({
    id, created_at: ago(age), run_attempt: 1, head_sha: commit, path: workflowPath, repository: { full_name: repo },
    event: "schedule", head_branch: "main", status: "completed", conclusion: "success" as string | null,
    display_title: deep ? "production-health/deep-hourly-v1" : "production-health/shallow-quarter-hour-v1"
  });
  const runs = { total_count: 2, workflow_runs: [delivery(1, 95, true), delivery(2, 52, false)] };
  const health = {
    ok: true, status: "ok", scansAvailable: true, authenticated: false, storage: "r2", deployment: commit,
    warnings: [], openAccess: true, turnstile: true, timestamp: ago(0), marker,
    capabilities: { savedReports: true },
    checks: {
      v3ReportStore: {
        healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "d1-http", maxAgeDays: 7, maxCount: null
      }
    }
  };
  const endpoints: Record<string, unknown> = {
    "https://sitebehavior.org/deployment.json": { schemaVersion: 1, deployment: commit },
    "https://scan.sitebehavior.org/api/health": health,
    "https://scan.sitebehavior.org/api/health/public-ingress": {
      ok: true, status: "ready", scope: "public-ingress-preflight", checks: {
        openAccess: true, turnstile: { configuration: "verified", challengeSolved: false },
        quota: { readiness: "ready", consumed: false }, monitorBypassUsed: false, scanSubmitted: false
      }
    },
    "https://scan.sitebehavior.org/api/v3/corpus?view=stats": { ok: true, stats: { distinctSites: 1 } },
    [prefix + "/git/ref/heads/production"]: {
      ref: "refs/heads/production", object: { type: "commit", sha: commit }
    },
    [workflow]: { path: workflowPath, state: "active" },
    [workflow + "/runs?event=schedule&branch=main&per_page=8"]: runs,
    "https://sitebehavior.org/status/snapshot.json": {
      schemaVersion: 1, sourceRevision: commit, siteCount: 1, aggregateSiteDates: [ago(100)],
      latestEligibleEvidence: ago(90), latestAggregateEvidence: ago(100), filterFetchedAt: ago(5),
      filterSourceCount: 31, filterManifestDigest: "d".repeat(64),
      v3Corpus: {
        siteCount: 1, reportCount: 1, siteDates: [ago(0)], oldestScannedAt: ago(0), latestScannedAt: ago(0),
        manifestSha256: createHash("sha256").update(JSON.stringify(manifest)).digest("hex")
      }
    },
    "https://sitebehavior.org/v3/manifest.json": manifest
  };
  return { endpoints, health, runs, delivery };
}

test("workerd reports missing checks, pending work, independent service failure and recovery", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-observer-"));
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "--config", configPath, "--dry-run", "--outdir", dir
    ], { env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: dir }, stdio: "pipe" });
    const { endpoints, health, runs, delivery } = fixture();
    const reads: string[] = [];
    const pings = new Map<string, string>();
    const headers: Headers[] = [];
    mf = new Miniflare({
      modules: true, scriptPath: path.join(dir, "production-health-worker.js"), modulesRoot: dir,
      compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
      bindings, log: new Log(LogLevel.ERROR),
      outboundService: async (request: WorkerRequest) => {
        if (request.method === "GET") {
          const name = request.url.replace(/\?monitor=independent-\d+$/, "");
          reads.push(name);
          headers.push(new Headers(Object.fromEntries(request.headers)));
          return new WorkerResponse(JSON.stringify(endpoints[name]));
        }
        pings.set(request.method + " " + request.url, await request.text());
        return new WorkerResponse("OK");
      }
    });
    const cron = await mf.getWorker();
    const tick = async (suffixes: Record<string, string>) => {
      pings.clear();
      reads.length = headers.length = 0;
      const outcome = await cron.scheduled({ scheduledTime: new Date(), cron: config.triggers.crons[0] });
      assert.deepEqual(outcome, { outcome: "ok", noRetry: true });
      assert.deepEqual(reads.sort(), Object.keys(endpoints).sort());
      for (const values of headers) {
        assert.equal(values.get("user-agent"), "Site-Behavior-Lab-Observer");
        assert.equal(values.get("authorization"), null);
        assert.equal(values.get("cookie"), null);
      }
      assert.deepEqual([...pings.keys()].sort(), channels.map(name => "POST " + url(name, suffixes[name])).sort());
      for (const value of pings.values()) assert.ok(!value.includes(marker) && !value.includes("https:"));
    };
    await tick({ HC_SCHEDULE: "/fail", HC_HOURLY: "/fail" });
    assert.match(pings.get("POST " + url("HC_HOURLY", "/fail"))!, /"reason":"stale"/);
    runs.workflow_runs[1] = delivery(3, 3, false);
    health.scansAvailable = false;
    await tick({ HC_SERVICE: "/fail", HC_HOURLY: "/fail" });
    health.scansAvailable = true;
    runs.workflow_runs[0] = delivery(4, 1, true);
    Object.assign(runs.workflow_runs[0], { conclusion: null, status: "in_progress" });
    await tick({ HC_SCHEDULE: "/log", HC_HOURLY: "/log" });
    runs.workflow_runs[0] = delivery(4, 1, true);
    await tick({});
    health.checks.v3ReportStore.maxAgeDays = 1;
    await tick({ HC_SERVICE: "/fail" });
    assert.match(pings.get("POST " + url("HC_SERVICE", "/fail"))!, /"reason":"not-ready"/);
    health.checks.v3ReportStore.maxAgeDays = 7;
    await tick({});
    runs.total_count = 10;
    runs.workflow_runs = Array.from({ length: 8 }, (_, index) => delivery(index + 5, index, false));
    await tick({ HC_HOURLY: "/fail" });
    assert.match(pings.get("POST " + url("HC_HOURLY", "/fail"))!, /"reason":"short-window"/);
  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

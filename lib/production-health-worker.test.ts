import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Log, LogLevel, type Miniflare, Response as WorkerResponse, type Request as WorkerRequest } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";

const configPath = "wrangler.production-health.jsonc";
const config = JSON.parse(readFileSync(configPath, "utf8"));
const { observe, default: worker } = require(path.resolve(config.main));
const channels = ["HC_SERVICE", "HC_PUBLICATION", "HC_SCHEDULE", "HC_HOURLY", "HC_OBSERVER"];
const bindings = Object.fromEntries(channels.map(name => [name, randomUUID()]));
const url = (name: string, suffix = "") => `https://hc-ping.com/${bindings[name]}${suffix}`;
const marker = "unsanitized remote message";
const gitUrl = "https://github.com/iAnonymous3000/site-behavior-lab.git/info/refs?service=git-upload-pack";
const gitType = "application/x-git-upload-pack-advertisement";
const gitHeaders = () => ({ "content-type": gitType, date: new Date().toUTCString() });
const packet = (line: string) => (Buffer.byteLength(line) + 4).toString(16).padStart(4, "0") + line;
function advertisement(...commits: string[]) {
  const head = "a".repeat(40);
  return packet("# service=git-upload-pack\n") + "0000" +
    packet(head + " HEAD\0multi_ack symref=HEAD:refs/heads/main object-format=sha1\n") +
    packet(head + " refs/heads/main\n") + packet(head + " refs/heads/vérification\n") +
    packet(head + " refs/heads/production-old\n") + packet(head + " refs/tags/production\n") +
    commits.map(commit => packet(commit + " refs/heads/production\n")).join("") +
    packet(head + " refs/tags/v1.0.0^{}\n") + "0000";
}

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
    const heartbeat = JSON.parse(messages.get(url("HC_OBSERVER", "/fail"))!);
    assert.deepEqual(heartbeat.missing, ["HC_HOURLY"]);
    assert.equal(heartbeat.receipts.HC_HOURLY.acknowledgedAt, null);
    assert.equal(heartbeat.receipts.HC_SERVICE.signal, "failure");
    assert.ok(Number.isFinite(Date.parse(heartbeat.receipts.HC_SERVICE.acknowledgedAt)));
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
  const sample = { reportId, privateText: marker };
  const rawSample = JSON.stringify(sample);
  const manifest = {
    schemaVersion: 1, reports: [{
      reportId, canonicalDomain: "example.org", file: `reports/${reportId}.json`, scannedAt: ago(0),
      bytes: Buffer.byteLength(rawSample), sha256: createHash("sha256").update(rawSample).digest("hex"), reportDigest: "a".repeat(64)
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
    workerDeployment: commit, workerBundleSha256: "e".repeat(64),
    warnings: [], openAccess: true, turnstile: true, timestamp: ago(0), marker,
    capabilities: { savedReports: true },
    checks: {
      addressKernel: "ready",
      chromiumSandbox: "enabled",
      chromiumPreload: { version: "159.0.8154.6", estimatedCutoff: ago(-30 * 1440), estimatedDaysRemaining: 30 },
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
    ["https://sitebehavior.org/v3/reports/" + reportId + ".json"]: sample,
    "https://sitebehavior.org/v3/manifest.json": manifest
  };
  return { endpoints, health, runs, delivery, manifest, sample };
}

test("only refused GitHub reads can wait for grace, and a log never reports recovery", async () => {
  const { endpoints, health, runs, delivery } = fixture();
  const pages = "https://sitebehavior.org/deployment.json";
  const snapshot = "https://sitebehavior.org/status/snapshot.json";
  const manifest = "https://sitebehavior.org/v3/manifest.json";
  const github = "https://api.github.com/repos/iAnonymous3000/site-behavior-lab";
  const ref = github + "/git/ref/heads/production";
  const workflow = github + "/actions/workflows/production-health.yml";
  const listing = workflow + "/runs?event=schedule&branch=main&per_page=8";
  const statuses = new Map<string, number>();
  const messages = new Map<string, string>();
  let dropLog = false;
  const fetcher = (destination: string, init: RequestInit) => {
    if (init.method === "GET") {
      if (destination === gitUrl) return new Response(null, { status: 503 });
      const key = destination.replace(/\?monitor=independent-\d+$/, "");
      const status = statuses.get(key);
      return status ? new Response(marker, { status }) : Response.json(endpoints[key]);
    }
    messages.set(destination, String(init.body));
    return new Response(dropLog && destination === url("HC_PUBLICATION", "/log") ? "not OK" : "OK");
  };
  const tick = async (suffixes: Record<string, string>) => {
    messages.clear();
    const result = observe(Date.now(), bindings, { fetcher });
    if (dropLog) await assert.rejects(result, /not all acknowledged/);
    else await result;
    assert.deepEqual([...messages.keys()].sort(), channels.map(name => url(name, suffixes[name])).sort());
    for (const body of messages.values()) assert.ok(!body.includes(marker) && !body.includes("https:"));
  };
  runs.workflow_runs[0] = delivery(3, 1, true);
  const wait = { HC_PUBLICATION: "/log", HC_SCHEDULE: "/log", HC_HOURLY: "/log" };
  for (const status of [403, 429]) {
    for (const key of [ref, workflow, listing]) statuses.set(key, status);
    await tick(wait);
    const { issues } = JSON.parse(messages.get(url("HC_PUBLICATION", "/log"))!);
    assert.equal(issues.production.httpStatus, status);
    assert.equal(issues.deployment.reason, "missing-revision");
  }
  // A concurrent problem must win, even when GitHub is inaccessible.
  const publicationFailure = { ...wait, HC_PUBLICATION: "/fail" };
  const commit = health.deployment;
  for (const deployment of ["a".repeat(40), ""]) {
    health.deployment = deployment;
    health.workerDeployment = deployment;
    await tick(deployment ? publicationFailure : { ...publicationFailure, HC_SERVICE: "/fail" });
  }
  health.deployment = commit;
  health.workerDeployment = "d".repeat(40);
  // Both public revisions agree on the container, but its edge disagrees.
  // The missing GitHub read can wait. The service must fail immediately.
  await tick({ ...wait, HC_SERVICE: "/fail" });
  assert.equal(JSON.parse(messages.get(url("HC_SERVICE", "/fail"))!).issues.scanner.reason, "worker-identity");
  health.workerDeployment = commit;
  for (const key of [pages, snapshot, manifest]) {
    statuses.set(key, 403);
    await tick(key === pages ? { ...publicationFailure, HC_SERVICE: "/fail" } : publicationFailure);
    statuses.delete(key);
  }
  const data = endpoints[snapshot] as { filterFetchedAt: string };
  const fetched = data.filterFetchedAt;
  data.filterFetchedAt = "2020-01-01T00:00:00.000Z";
  await tick(publicationFailure);
  data.filterFetchedAt = fetched;
  health.scansAvailable = false;
  await tick({ ...wait, HC_SERVICE: "/fail" });
  health.scansAvailable = true;
  dropLog = true;
  await tick({ ...wait, HC_OBSERVER: "/fail" });
  assert.deepEqual(JSON.parse(messages.get(url("HC_OBSERVER", "/fail"))!).missing, ["HC_PUBLICATION"]);
  dropLog = false;
  statuses.delete(workflow);
  const info = endpoints[workflow] as { state: string };
  info.state = "disabled_manually";
  await tick({ ...wait, HC_SCHEDULE: "/fail" });
  info.state = "active";
  statuses.set(workflow, 403);
  statuses.delete(listing);
  for (const run of [delivery(4, 100, true), { ...delivery(5, 1, true), conclusion: "failure" }]) {
    runs.workflow_runs = [run];
    runs.total_count = 1;
    await tick({ HC_PUBLICATION: "/log", HC_SCHEDULE: "/fail", HC_HOURLY: "/fail" });
  }
  statuses.set(listing, 403);
  await tick(wait);
  statuses.clear();
  runs.workflow_runs = [delivery(6, 1, true)];
  await tick({});
});

test("a refused REST ref requires fresh, complete Git evidence and cannot hide a real failure", async () => {
  const { endpoints, health, runs, delivery, sample } = fixture();
  runs.workflow_runs[0] = delivery(3, 1, true);
  const valid = advertisement(health.deployment);
  let denied = 403;
  let readGit = () => new Response(valid, { headers: gitHeaders() });
  let gitReads = 0;
  let gitRequest: RequestInit | undefined;
  const messages = new Map<string, string>();
  const fetcher = (destination: string, init: RequestInit) => {
    if (init.method === "GET") {
      if (destination === gitUrl) {
        gitReads++;
        gitRequest = init;
        return readGit();
      }
      if (destination.endsWith("/git/ref/heads/production") && denied) {
        return new Response(marker, { status: denied, headers: { "x-ratelimit-remaining": "0", "x-private": marker } });
      }
      return Response.json(endpoints[destination.split("?monitor=")[0]]);
    }
    messages.set(destination, String(init.body));
    return new Response("OK");
  };
  async function tick(publication: string, service = "") {
    gitReads = 0;
    messages.clear();
    await observe(Date.now(), bindings, { fetcher });
    assert.equal(gitReads, Number(denied === 403 || denied === 429));
    assert.deepEqual([...messages.keys()].sort(), [
      url("HC_PUBLICATION", publication), url("HC_SERVICE", service), url("HC_SCHEDULE"), url("HC_HOURLY"), url("HC_OBSERVER")
    ].sort());
    for (const body of messages.values()) assert.doesNotMatch(body, /unsanitized|https?:|refs\/|vérification/);
    return JSON.parse(messages.get(url("HC_OBSERVER"))!).productionRef;
  }
  for (denied of [403, 429]) {
    assert.deepEqual(await tick(""), { source: "git", restStatus: denied, quotaExhausted: true });
    assert.equal(gitRequest?.method, "GET");
    assert.equal(gitRequest?.redirect, "manual");
    assert.equal(gitRequest?.credentials, "omit");
    assert.equal(gitRequest?.cache, "no-store");
    assert.ok(gitRequest?.signal instanceof AbortSignal);
    assert.deepEqual(gitRequest.headers, { accept: gitType, "user-agent": "Site-Behavior-Lab-Observer" });
  }
  health.scansAvailable = false;
  await tick("", "/fail");
  health.scansAvailable = true;
  sample.privateText = marker.toUpperCase();
  await tick("/fail");
  sample.privateText = marker;
  for (const body of [advertisement(), advertisement("a".repeat(40))]) {
    readGit = () => new Response(body, { headers: gitHeaders() });
    await tick("/fail");
    const issues = JSON.parse(messages.get(url("HC_PUBLICATION", "/fail"))!).issues;
    if (body === advertisement()) assert.equal(issues.production.reason, "missing-production-ref");
    else assert.equal(issues.deployment.reason, "revision-mismatch");
  }
  for (const body of [
    valid.slice(0, -1), valid + "0000", valid.replace("001e", "0003"), valid.replace("001e", "001z"),
    valid.replace("object-format=sha1", "object-format=sha2"), valid.replace("upload", "upload".toUpperCase()),
    valid.replace("vérification", "verification"), valid.replace("refs/tags", "refs/\0ags"),
    advertisement(health.deployment, health.deployment), advertisement(health.deployment, "b".repeat(40)),
    advertisement("0".repeat(40)), advertisement("g".repeat(40)), marker,
    valid.slice(0, -4) + packet("a".repeat(40) + " refs/heads/" + "x".repeat(65500)) + "0000"
  ]) {
    readGit = () => new Response(body, { headers: gitHeaders() });
    assert.equal((await tick("/log")).source, null);
  }
  for (const options of [
    { status: 302, headers: { ...gitHeaders(), location: "https://elsewhere.invalid" } },
    { headers: { ...gitHeaders(), age: "5" } }, { headers: { ...gitHeaders(), "content-type": "text/html" } },
    { headers: { ...gitHeaders(), "content-length": String(256 * 1024 + 1) } },
    { headers: { ...gitHeaders(), date: "invalid" } },
    ...[-1, 1].map(sign => ({ headers: { ...gitHeaders(), date: new Date(Date.now() + sign * 120_000).toUTCString() } }))
  ]) {
    readGit = () => new Response(valid, options);
    await tick("/log");
  }
  for (denied of [404, 500]) await tick("/fail");
  denied = 0;
  assert.deepEqual(await tick(""), { source: "rest" });
});

test("a stalled Git read has one deadline and cannot report publication success", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { endpoints, runs, delivery } = fixture();
  runs.workflow_runs[0] = delivery(3, 1, true);
  for (const phase of ["headers", "body"]) {
    const started = Promise.withResolvers<void>();
    const messages = new Map<string, string>();
    const fetcher = (destination: string, init: RequestInit) => {
      if (init.method !== "GET") {
        messages.set(destination, String(init.body));
        return new Response("OK");
      }
      if (destination.endsWith("/git/ref/heads/production")) return new Response(null, { status: 403 });
      if (destination !== gitUrl) return Response.json(endpoints[destination.split("?monitor=")[0]]);
      started.resolve();
      return phase === "headers" ? new Promise<never>(() => {})
        : new Response(new ReadableStream(), { headers: gitHeaders() });
    };
    const tick = observe(Date.now(), bindings, { fetcher });
    await started.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(10_000);
    await tick;
    assert.equal(messages.size, 5);
    assert.ok(messages.has(url("HC_SERVICE")));
    assert.ok(messages.has(url("HC_PUBLICATION", "/log")));
    assert.deepEqual(JSON.parse(messages.get(url("HC_OBSERVER"))!).productionRef,
      { source: null, restStatus: 403, gitReason: "timeout" });
  }
});

test("workerd reports missing checks, pending work, independent service failure and recovery", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-observer-"));
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "--config", configPath, "--dry-run", "--outdir", dir
    ], { env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: dir }, stdio: "pipe" });
    const { endpoints, health, runs, delivery } = fixture();
    let githubDenied = false;
    let gitAvailable = false;
    const reads: string[] = [];
    const pings = new Map<string, string>();
    const headers: Headers[] = [];
    mf = startTestWorker({
      modules: true, scriptPath: path.join(dir, "production-health-worker.js"), modulesRoot: dir,
      compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
      bindings, log: new Log(LogLevel.ERROR),
      outboundService: async (request: WorkerRequest) => {
        if (request.method === "GET") {
          const name = request.url.replace(/\?monitor=independent-\d+$/, "");
          reads.push(name);
          headers.push(new Headers(Object.fromEntries(request.headers)));
          if (name === gitUrl) {
            return gitAvailable
              ? new WorkerResponse(advertisement(health.deployment), { headers: gitHeaders() })
              : new WorkerResponse(null, { status: 503 });
          }
          if (githubDenied && name.startsWith("https://api.github.com/")) {
            return new WorkerResponse(marker, { status: 403 });
          }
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
      assert.deepEqual(reads.sort(), [...Object.keys(endpoints), ...(githubDenied ? [gitUrl] : [])].sort());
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
    const heartbeat = JSON.parse(pings.get("POST " + url("HC_OBSERVER"))!);
    assert.equal(heartbeat.nativeDelivery.deep, runs.workflow_runs[0].created_at);
    assert.equal(heartbeat.nativeDelivery.any, runs.workflow_runs[1].created_at);
    assert.equal(heartbeat.receipts.HC_HOURLY.signal, "failure");
    assert.equal(heartbeat.receipts.HC_SERVICE.signal, "success");
    assert.equal(heartbeat.reportSample.status, "ok");
    assert.ok(Date.parse(heartbeat.receipts.HC_PUBLICATION.acknowledgedAt) >= Date.parse(heartbeat.reportSample.checkedAt));
    runs.workflow_runs[1] = delivery(3, 3, false);
    health.scansAvailable = false;
    await tick({ HC_SERVICE: "/fail", HC_HOURLY: "/fail" });
    health.scansAvailable = true;
    runs.workflow_runs[0] = delivery(4, 1, true);
    Object.assign(runs.workflow_runs[0], { conclusion: null, status: "in_progress" });
    await tick({ HC_SCHEDULE: "/log", HC_HOURLY: "/log" });
    runs.workflow_runs[0] = delivery(4, 1, true);
    await tick({});
    githubDenied = true;
    await tick({ HC_PUBLICATION: "/log", HC_SCHEDULE: "/log", HC_HOURLY: "/log" });
    health.scansAvailable = false;
    await tick({ HC_SERVICE: "/fail", HC_PUBLICATION: "/log", HC_SCHEDULE: "/log", HC_HOURLY: "/log" });
    gitAvailable = true;
    await tick({ HC_SERVICE: "/fail", HC_SCHEDULE: "/log", HC_HOURLY: "/log" });
    assert.deepEqual(JSON.parse(pings.get("POST " + url("HC_OBSERVER"))!).productionRef,
      { source: "git", restStatus: 403 });
    githubDenied = false;
    health.scansAvailable = true;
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

test("the public readback rotates, rejects byte drift and never follows an unverified manifest", async () => {
  const { endpoints, manifest, sample, runs, delivery } = fixture();
  runs.workflow_runs = [delivery(9, 1, true)];
  runs.total_count = 1;
  const first = manifest.reports[0];
  const secondId = first.reportId.replace(/b+$/, "c".repeat(32));
  const secondBody = JSON.stringify({ ...sample, reportId: secondId });
  const second = {
    ...first, reportId: secondId, file: "reports/" + secondId + ".json",
    sha256: createHash("sha256").update(secondBody).digest("hex")
  };
  manifest.reports.push(second);
  const snapshot = endpoints["https://sitebehavior.org/status/snapshot.json"] as {
    v3Corpus: { reportCount: number; manifestSha256: string }
  };
  snapshot.v3Corpus.reportCount = 2;
  const bindManifest = () => {
    snapshot.v3Corpus.manifestSha256 = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  };
  bindManifest();
  let now = Date.now();
  let override: string | undefined;
  const reads: string[] = [];
  const messages = new Map<string, string>();
  const fetcher = (target: string, init: RequestInit) => {
    if (init.method === "GET") {
      const key = target.split("?monitor=")[0];
      if (key.includes("/reports/")) {
        reads.push(key);
        return new Response(override ?? (key.endsWith(second.file) ? secondBody : JSON.stringify(sample)));
      }
      return Response.json(endpoints[key]);
    }
    messages.set(target, String(init.body));
    return new Response("OK");
  };
  const tick = async (ok: boolean) => {
    reads.length = 0;
    messages.clear();
    await observe(now, bindings, { fetcher, clock: () => now });
    assert.ok(messages.has(url("HC_PUBLICATION", ok ? "" : "/fail")));
    assert.ok(messages.has(url("HC_OBSERVER")));
    for (const sent of messages.values()) assert.ok(!sent.includes(marker) && !sent.includes(first.reportId));
  };
  for (let i = 0; i < 2; i++, now += 15 * 60_000) {
    await tick(true);
    assert.deepEqual(reads, ["https://sitebehavior.org/v3/" + manifest.reports[Math.floor(now / 900_000) % 2].file]);
  }
  const body = Math.floor(now / 900_000) % 2 ? secondBody : JSON.stringify(sample);
  for (override of [body.replace(marker, marker.toUpperCase()), body.slice(1), body + " "]) {
    await tick(false);
    assert.equal(reads.length, 1);
  }
  for (const entry of manifest.reports) entry.bytes = 9 * 1024 * 1024;
  bindManifest();
  await tick(false);
  assert.deepEqual(reads, []);
  for (const entry of manifest.reports) entry.file = "https://untrusted.invalid/reports/x";
  bindManifest();
  await tick(false);
  assert.deepEqual(reads, []);
});

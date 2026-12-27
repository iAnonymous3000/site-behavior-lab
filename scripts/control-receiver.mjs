// Local-only fixture. A server-issued response ticket links callbacks to
// the originating document. Never use the scanner's progress ordinal to
// assign a late, overlapping or worker request.
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const study = name => require(resolve(".unit-test-dist/research/v3-fieldwork", name + ".js"));
const { receiverPlan, fixtureDocument } = study("receiver-plan");
const { scoreReceiver, totalsByQuestion } = study("receiver-score");
const { evidenceRows } = require("../.unit-test-dist/lib/v3/online/references.js");
const digest = x => createHash("sha256").update(x).digest("hex");

export function controlled(series, output) {
  const plan = receiverPlan(series);
  const documents = new Map(), joins = [], receipts = [];
  let sequence = 0, invalid = 0;
  const start = performance.now();
  const file = output + ".control.json";
  const hashes = Object.fromEntries(["research/v3-fieldwork/receiver-plan.ts", "research/v3-fieldwork/receiver-score.ts",
    "scripts/control-receiver.mjs", "scripts/rehearse-online-investigation.mjs"].map(p => [p, digest(readFileSync(p))]));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const inputs = { plan, hashes, revision };
  writeFileSync(output + ".plan.json", JSON.stringify(inputs) + "\n", { flag: "wx", mode: 0o600 });
  const fail = res => { invalid++; res.writeHead(400).end(); };
  function serve(req, res, url) {
    if (url.pathname === "/favicon.ico") return res.writeHead(204).end();
    if (url.hostname === "example.org" && url.pathname === "/") {
      const slot = plan.slots[documents.size];
      if (!slot) return fail(res);
      const ticket = "fixture-" + randomBytes(8).toString("hex");
      const receipt = { ticket, gpc: req.headers["sec-gpc"] === "1", dnt: req.headers.dnt === "1", events: [] };
      receipts.push(receipt);
      documents.set(ticket, receipt);
      const headers = { "content-type": "text/html;charset=UTF-8", "cache-control": "no-store", "x-fixture": ticket };
      return res.writeHead(200, headers).end(fixtureDocument(slot, ticket));
    }
    const ticket = url.searchParams.get("sample"), receipt = documents.get(ticket);
    if (!receipt || receipt.events.length >= plan.maxReceiptsPerVisit) return fail(res);
    const event = (kind, status = 204) => {
      receipt.events.push({ id: ++sequence, kind, status });
      if (kind === "cache") return res.writeHead(200, { "cache-control": "public, max-age=600" }).end("fixture");
      res.writeHead(status).end();
    };
    switch (url.pathname) {
      case "/g/collect": {
        const kind = new Map([["page_view", "view"], ["form_submit", "failed"],
          ["form_start", "blocked"], ["scroll", "scroll"]]).get(url.searchParams.get("en"));
        if (!kind) return fail(res);
        return event(kind, kind === "failed" ? 503 : 204);
      }
      case "/matomo.php": return event("frame");
      case "/api/send": return event("worker");
      case "/cache": return event("cache", 200);
      case "/unrecognized": return event("outside");
      case "/child": return res.writeHead(200, { "content-type": "text/html" }).end(
        '<!doctype html><p>Frame</p><script>fetch("/matomo.php?idsite=25&rec=1&sample=' + ticket + '")</script>');
      case "/sw.js": return res.writeHead(200, { "content-type": "text/javascript" }).end(
        'self.addEventListener("activate", e=>e.waitUntil(fetch("/api/send?sample=' + ticket + '",{method:"POST",' +
        'body:JSON.stringify({type:"event",payload:{hostname:"example.org",website:"fixture",url:"/",name:"event"}})})))');
      default: return fail(res);
    }
  }
  function witness(context, slot) {
    context.on("response", response => {
      const ticket = response.headers()["x-fixture"];
      if (ticket && response.url() === "https://example.org/") joins.push({ key: slot(), ticket });
    });
    return context;
  }
  function finish(data, raw, chromium, method = "lab") {
    const results = scoreReceiver(plan, receipts, joins, data, JSON.parse(raw));
    const outcome = { ...inputs, method, chromium, elapsedMs: Math.round(performance.now() - start),
      sha256: digest(raw), invalid, receipts, joins, data, results, totals: totalsByQuestion(results) };
    writeFileSync(file, JSON.stringify(outcome, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log("Synthetic comparison", method, series, results.length, "checks", outcome.elapsedMs, "ms");
    assert.equal(invalid, 0);
    assert.ok(outcome.elapsedMs <= plan.deadlineMs);
    assert.deepEqual(results.filter(r => r.result !== "correct"), []);
  }
  return { serve, witness, finish, plan };
}

export function progressKey(p) {
  return p.phase === "discovery" ? "discovery" : p.variant + "-" + p.round;
}

export function recorded(report) {
  return report.all.map(s => {
    const v = s.visit;
    if (!v) return null;
    const events = v.observed.requests, wire = events.find(r => r.kind === "document")?.wire;
    const replies = events.filter(r => r.delivery === "response" && r.status >= 200 && r.status < 300);
    const count = name => replies.filter(r => r.events.includes(name)).length;
    const flows = v.detail.review.flows;
    const refs = s.profile < 0 ? [{ sample: s, matches: replies.filter(r => r.kind === "ga4") }] :
      report.matrix.flatMap(g => g.metrics.collection.refs.filter(r => r.sample === s));
    const cited = new Set(refs.flatMap(evidenceRows));
    const pointers = events.flatMap((r, i) => {
      const path = s.path + "/observed/requests/" + i;
      return cited.has(path) && replies.includes(r) && r.kind === "ga4" && r.events.includes("page_view") ? [path] : [];
    });
    const m = report.matrix.find(g => g.group.includes(s))?.metrics.collection;
    const recognized = s.profile < 0 ? !!pointers.length : !m || m.tested !== m.planned ? null : m.yes === m.planned;
    return { key: s.profile < 0 ? "discovery" : s.mode + "-" + s.round, usable: s.usable,
      gpc: wire?.gpc ?? null, dnt: wire?.dnt ?? null, pointers, recognized,
      blockedAttempts: events.filter(r => r.delivery === "blocked-csp").length,
      failures: events.filter(r => r.status === 503).length,
      replies: { view: count("page_view"), scroll: count("scroll"), failed: count("form_submit"), blocked: count("form_start"),
        frame: flows.filter(f => f.route === "matomo-record" && f.via?.owner === "frame").length,
        worker: flows.filter(f => f.route === "umami-event" && f.via?.owner === "service-worker").length,
        outside: v.recipients.find(r => r.site === "clarity.ms")?.responses ?? 0, cache: 0 } };
  }).filter(Boolean);
}

// Plain Playwright, matched contexts and clock, no Lab instrument or
// analyzer. The observer knows the synthetic routes, never their planned
// counts. This measures acquisition on this fixture only.
export async function browserSample(driver, exercise, output) {
  const signal = AbortSignal.timeout(exercise.plan.deadlineMs);
  const data = [], visits = [];
  for (const { key } of exercise.plan.slots) {
    signal.throwIfAborted();
    const mode = key === "discovery" ? "default" : key.replace(/-\d+$/, "");
    const context = exercise.witness(await driver.fresh(mode), () => key);
    try {
      if (mode === "gpc" || mode === "dnt") {
        await context.addInitScript(choice => {
          if (choice === "dnt") Object.defineProperty(Navigator.prototype, "doNotTrack", { get: () => "1", configurable: true });
          else Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true, configurable: true });
        }, mode);
      }
      const rows = [];
      function observe(request, status) {
        const url = new URL(request.url());
        const event = url.searchParams.get("en");
        const kind = url.pathname === "/g/collect" ? new Map([["page_view", "view"], ["scroll", "scroll"],
          ["form_submit", "failed"], ["form_start", "blocked"]]).get(event) :
          url.pathname === "/api/send" && request.serviceWorker() ? "worker" :
          url.pathname === "/matomo.php" && request.frame().parentFrame() ? "frame" :
          url.pathname === "/unrecognized" ? "outside" : null;
        if (kind) rows.push({ kind, status });
      }
      context.on("response", r => observe(r.request(), r.status()));
      context.on("requestfailed", r => observe(r, null));
      const page = await context.newPage();
      const nav = await page.goto("https://example.org/", { waitUntil: "domcontentloaded", timeout: 18_000 });
      const wire = await nav.request().allHeaders();
      await pause(6020, undefined, { signal });
      for (const part of [0.3, 0.55, 0.8, 1]) {
        await page.evaluate(n => window.scrollTo(0, Math.ceil(n * document.documentElement.scrollHeight)), part);
        await pause(260, undefined, { signal });
      }
      await pause(2200, undefined, { signal });
      const replies = { view: 0, scroll: 0, failed: 0, blocked: 0, frame: 0, worker: 0, outside: 0, cache: 0 };
      const pointers = [];
      rows.forEach(({ kind, status }, i) => {
        if (status >= 200 && status < 300) {
          replies[kind]++;
          if (kind === "view") pointers.push("/visits/" + visits.length + "/rows/" + i);
        }
      });
      const headers = { gpc: wire["sec-gpc"] === "1", dnt: wire.dnt === "1" };
      visits.push({ key, ...headers, rows: rows.slice() });
      data.push({ key, ...headers, usable: nav.ok(), replies, pointers, recognized: replies.view > 0,
        blockedAttempts: rows.filter(r => r.status === null && r.kind === "blocked").length,
        failures: rows.filter(r => r.status === 503).length });
    } finally {
      await context.close();
    }
  }
  const raw = JSON.stringify({ visits });
  writeFileSync(output, raw, { flag: "wx", mode: 0o600 });
  exercise.finish(data, raw, driver.chromium, "playwright");
}

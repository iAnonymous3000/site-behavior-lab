import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import {
  buildSentinelEncodingsV3,
  detectKeystrokeLeaksV3,
  MAX_DECOMPRESSED_BODY_BYTES,
  MAX_INSPECTED_CHARS
} from "./v3/probes/keystroke-probe";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS } from "./v3/scanner/cdp-session";
import { validateScanReportV3 } from "./v3/schema";

const canary = "sblcanary1122334455667788";
const encodings = buildSentinelEncodingsV3(canary);
const target = "https://tracker.example/g/collect?v=2&en=page_view";
const firstParty = "https://shop.example/v1/t";

function capture() {
  const collector = new CdpSessionCollectorV3({
    page: {} as Page, context: {} as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "standard", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  collector.setPhase("active-input");
  const send = (event: string, params: Record<string, unknown>) =>
    collector.handleWorkerNetworkEvent("s1", "dedicated", event, params);
  const post = (postData?: string, url = target, requestId = "post", redirected = false) =>
    send("Network.requestWillBeSent", {
      requestId, request: { url, method: "POST", hasPostData: true, postData },
      ...(redirected ? { redirectResponse: { status: 307 }, redirectHasExtraInfo: true } : {}), type: "Fetch", timestamp: 1
    });
  function inspect(origin = firstParty, cloakTargetByHost = new Map<string, string>()) {
    let incomplete = false;
    const leaks = detectKeystrokeLeaksV3(encodings, collector.buildKeystrokeCandidates(), {
      typedFrameOrigin: origin, cloakTargetByHost,
      onIncompleteActivePayload: () => { incomplete = true; },
      onUnconfirmedDispatch: () => { incomplete = true; }
    });
    return { incomplete, leaks };
  }
  return { collector, send, post, inspect };
}

test("missing bodies affect only inspectable requests, active typing and eligible recipients", () => {
  const missing = capture();
  missing.post();
  assert.deepEqual(missing.inspect(), { incomplete: true, leaks: [] });
  assert.equal(missing.collector.hasIncompleteBeaconPayload(), true);
  assert.equal(missing.inspect("https://signup.tracker.example/").incomplete, false);
  const own = capture();
  own.post(undefined, firstParty);
  assert.equal(own.inspect().incomplete, false);
  assert.equal(own.inspect(firstParty, new Map([["shop.example", "collector.example"]])).incomplete, true);
  const passive = capture();
  passive.collector.setPhase("passive-load");
  passive.post();
  assert.equal(passive.inspect().incomplete, false);
  assert.equal(passive.collector.hasIncompleteBeaconPayload(), true);
  for (const cause of ["blocked", "service-worker", "dns"]) {
    const local = capture();
    local.post();
    if (cause === "blocked") local.collector.markRouteBlocked(target, "POST");
    if (cause === "service-worker") local.send("Network.responseReceived", {
      requestId: "post", response: { status: 200, fromServiceWorker: true }
    });
    if (cause === "dns") local.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_NAME_NOT_RESOLVED" });
    assert.equal(local.collector.hasIncompleteBeaconPayload(), false, cause);
    assert.equal(local.inspect().incomplete, false, cause);
  }
});

test("a missing redirect body stays with its recipient, and an earlier body is never silently reused", () => {
  const forwarded = capture();
  forwarded.post(canary, firstParty);
  forwarded.post(undefined, target, "post", true);
  assert.deepEqual(forwarded.inspect(), { incomplete: true, leaks: [] });
  forwarded.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_NAME_NOT_RESOLVED" });
  assert.equal(forwarded.inspect().incomplete, false);
  assert.equal(forwarded.collector.hasIncompleteBeaconPayload(), false);
  const returned = capture();
  returned.post();
  returned.post("known", firstParty, "post", true);
  assert.equal(returned.inspect().incomplete, true);
  assert.equal(returned.collector.hasIncompleteBeaconPayload(), true);
  assert.equal(summarizeBeaconEventsV3(returned.collector.buildBeaconInputs())[0]?.complete, false);
});

test("per-body clipping retains prefix observations and the total UTF-8 budget stays bounded", () => {
  const prefix = capture();
  prefix.post(canary + "x".repeat(MAX_TRANSIENT_BODY_CHARS));
  prefix.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  assert.equal(prefix.collector.buildBeaconInputs()[0].postData?.length, MAX_TRANSIENT_BODY_CHARS);
  assert.equal(prefix.inspect().leaks.length, 1);
  assert.equal(prefix.inspect().incomplete, true);
  assert.equal(prefix.collector.hasIncompleteBeaconPayload(), true);
  assert.equal(summarizeBeaconEventsV3(prefix.collector.buildBeaconInputs())[0]?.complete, false);
  const budget = capture();
  const body = "漢".repeat(MAX_TRANSIENT_BODY_CHARS);
  const fits = Math.floor(12 * 1024 * 1024 / Buffer.byteLength(body));
  for (let i = 0; i < fits; i++) budget.post(body, firstParty, String(i));
  assert.equal(budget.collector.hasIncompleteBeaconPayload(), false);
  budget.post(body);
  assert.equal(budget.collector.buildBeaconInputs().at(-1)?.postData, null);
  assert.equal(budget.collector.hasIncompleteBeaconPayload(), true);
  assert.equal(budget.inspect().incomplete, true);
});

test("only outgoing oversized or undecodable socket payloads affect typing coverage", () => {
  for (const [opcode, payloadData] of [[1, "x".repeat(MAX_TRANSIENT_BODY_CHARS + 1)],
    [2, "A".repeat(MAX_TRANSIENT_BODY_CHARS)], [2, "%broken"]] as const) {
    const socket = capture();
    socket.send("Network.webSocketCreated", { requestId: "ws", url: "wss://tracker.example/socket" });
    const frame = { requestId: "ws", response: { opcode, payloadData } };
    socket.send("Network.webSocketFrameReceived", frame);
    assert.equal(socket.inspect().incomplete, false);
    socket.send("Network.webSocketFrameSent", frame);
    assert.equal(socket.inspect().incomplete, true);
    assert.equal(socket.collector.hasIncompleteBeaconPayload(), false);
  }
});

test("eligible typing payloads expose failed decompression and inspection limits without losing confirmed matches", () => {
  function inspect(body: Buffer, url = target) {
    let incomplete = false;
    const leaks = detectKeystrokeLeaksV3(encodings, [{
      url, body, contentEncoding: "gzip", domain: "tracker.example", registrableDomain: "tracker.example",
      phase: "active-input", thirdParty: true
    }], { onIncompleteActivePayload: () => { incomplete = true; } });
    return { incomplete, hits: leaks.length };
  }
  assert.deepEqual(inspect(gzipSync(canary)), { incomplete: false, hits: 1 });
  assert.deepEqual(inspect(gzipSync(canary + "x".repeat(MAX_INSPECTED_CHARS))), { incomplete: true, hits: 1 });
  assert.deepEqual(inspect(gzipSync("x".repeat(MAX_DECOMPRESSED_BODY_BYTES + 1))), { incomplete: true, hits: 0 });
  assert.deepEqual(inspect(Buffer.from("invalid gzip")), { incomplete: true, hits: 0 });
  assert.deepEqual(inspect(gzipSync("ok"), target + "x".repeat(MAX_INSPECTED_CHARS)), { incomplete: true, hits: 0 });
});

test("a failed request needs its own dispatch evidence before a typed value can count", () => {
  const failed = capture();
  failed.post(canary);
  failed.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_FAILED" });
  assert.deepEqual(failed.inspect(), { incomplete: true, leaks: [] });
  assert.deepEqual(failed.inspect("https://tracker.example"), { incomplete: false, leaks: [] });
  // Chromium can deliver the response headers after the failure event.
  failed.send("Network.responseReceivedExtraInfo", { requestId: "post", statusCode: 403, headers: {} });
  assert.equal(failed.inspect().leaks.length, 1);

  const mixed = capture();
  mixed.post(canary, target, "confirmed");
  mixed.send("Network.requestWillBeSentExtraInfo", { requestId: "confirmed", headers: {} });
  mixed.send("Network.loadingFailed", { requestId: "confirmed", errorText: "net::ERR_EMPTY_RESPONSE" });
  mixed.post(canary, "https://other.example/pending");
  assert.equal(mixed.inspect().incomplete, true);
  assert.deepEqual(mixed.inspect().leaks.map(l => l.domain), ["tracker.example"]);

  const redirect = capture();
  redirect.post(canary);
  redirect.post(canary, "https://other.example/end", "post", true);
  redirect.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  redirect.send("Network.responseReceivedExtraInfo", { requestId: "post", statusCode: 307, headers: {} });
  assert.equal(redirect.inspect().incomplete, true);
  assert.deepEqual(redirect.inspect().leaks.map(l => l.domain), ["tracker.example"]);
  redirect.send("Network.loadingFailed", {
    requestId: "post", errorText: "net::ERR_FAILED",
    corsErrorStatus: { corsError: "HeaderDisallowedByPreflightResponse" }
  });
  assert.equal(redirect.inspect().incomplete, false);
  assert.deepEqual(redirect.inspect().leaks.map(l => l.domain), ["tracker.example"]);
  assert.deepEqual(redirect.collector.buildNetworkRequests(firstParty).map(r => r.domain), ["tracker.example"]);
});

test("early network evidence belongs only to the matching request and redirect hop", () => {
  const early = capture();
  const email = canary + "@example.invalid";
  for (const requestId of ["a", "b"]) {
    early.send("Network.requestWillBeSentExtraInfo", { requestId, headers: {} });
    early.send("Network.responseReceivedExtraInfo", { requestId, statusCode: 200, headers: {} });
  }
  for (const requestId of ["b", "a"]) {
    early.post(email, target, requestId);
    early.send("Network.loadingFailed", {
      requestId, errorText: "net::ERR_FAILED", corsErrorStatus: { corsError: "MissingAllowOriginHeader" }
    });
  }
  assert.deepEqual(early.inspect().leaks.map(l => l.encoding), ["plain-email", "plain-email"]);
  assert.equal(early.inspect().incomplete, false);
  early.post(email, target, "pending");
  assert.equal(early.inspect().leaks.length, 2);
  assert.equal(early.inspect().incomplete, true);

  const redirect = capture();
  redirect.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  redirect.send("Network.responseReceivedExtraInfo", { requestId: "post", statusCode: 307, headers: {} });
  redirect.post(email);
  redirect.post(email, "https://other.example/end", "post", true);
  assert.deepEqual(redirect.inspect().leaks.map(l => l.domain), ["tracker.example"]);
  assert.equal(redirect.inspect().incomplete, true);
  redirect.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  assert.equal(redirect.inspect().leaks.length, 2);
  assert.equal(redirect.inspect().incomplete, false);
});

test("Chromium typing counts match receiver logs for refused, sent and repeated requests", async (t) => {
  let port: number;
  const receipts: { method: string; inUrl: boolean; inBody: boolean }[] = [];
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/receive")) {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        receipts.push({ method: req.method!, inUrl: req.url!.includes("sblcanary"), inBody: body.includes("sblcanary") });
        if (req.url === "/receive/pending") return;
        // No CORS permission. Only a simple POST can reach this endpoint with a body.
        res.writeHead(200).end("ok");
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    const email = req.url === "/email" || req.url === "/repeat";
    res.end(`<!doctype html><h1>Contact</h1><input type="${email ? "email" : "text"}">
      <script>
        document.querySelector("input").addEventListener("input", ({ target }) => {
          const query = location.pathname === "/query";
          const simple = target.type === "email" || location.pathname === "/simple";
          const send = () => fetch("http://localhost:${port}/receive" + location.pathname + (query ? "?value=" + target.value : ""), {
            method: "POST", body: query ? "{}" : target.value,
            headers: { "Content-Type": simple ? "text/plain" : "application/json" }
          }).catch(() => {});
          send();
          if (location.pathname === "/repeat") send();
        }, { once: true });
      </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  for (const [path, method, transport] of [
    ["refused", "OPTIONS", null],
    ["simple", "POST", "http-body"],
    ["email", "POST", "http-body"],
    ["repeat", "POST", "http-body"],
    ["query", "OPTIONS", "http-url"],
    ["pending", "OPTIONS", null]
  ] as const) {
    const report = await scanSiteV3(
      { url: `http://127.0.0.1:${port}/${path}`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
      { allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
    );
    const arm = report.leadArm;
    const sends = path === "repeat" ? 2 : 1;
    assert.equal(arm.keystrokes.countingUnit, "request-or-frame");
    const receipt = { method, inUrl: path === "query", inBody: method === "POST" };
    assert.deepEqual(receipts.splice(0), Array(sends).fill(receipt), path);
    assert.equal(arm.keystrokes.fieldsTyped, 1);
    const checks = evaluateFailOnRulesV3(report, null, ["keystrokes"]);
    if (path === "pending") {
      assert.deepEqual(arm.probes.keystrokes, { status: "partial", reason: "typing-dispatch-unconfirmed" });
      assert.deepEqual(arm.keystrokes.leaks, []);
      assert.deepEqual(checks.map(check => check.kind), ["insufficient-evidence"]);
      const results = reportToSarifV3(report).runs[0].results;
      assert.ok(results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN"));
      assert.ok(!results.some(r => r.ruleId === "SBL-KEYSTROKE-EXFIL"));
      continue;
    }
    assert.deepEqual(arm.network.filter(r => r.domain === "localhost").map(r => r.method), Array(sends).fill(method), path);
    const encoding = path === "email" || path === "repeat" ? "plain-email" : "plain";
    const expected = transport ? Array(sends).fill(["localhost", transport, encoding]) : [];
    assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport, l.encoding]), expected, path);
    assert.equal(arm.summary.keystrokeLeaksCount, expected.length);
    const results = reportToSarifV3(report).runs[0].results.filter(r => r.ruleId === "SBL-KEYSTROKE-EXFIL");
    assert.equal(results.length, expected.length);
    if (transport) assert.ok(checks[0].message.includes(`(${sends} transmission${sends === 1 ? "" : "s"})`));
    assert.deepEqual(checks.map(check => check.kind), transport ? ["policy-violation"] : [], path);
  }
});

test("Chromium sends a canary beyond CDP capture, so the negative is partial and a separate hit survives", async (t) => {
  let port: number;
  let oversizedWithCanary = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        if (body.indexOf("sblcanary") > MAX_TRANSIENT_BODY_CHARS) oversizedWithCanary++;
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
        res.end();
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email">
      <script>
        function send(value) {
          fetch("http://localhost:${port}/g/collect?v=2&tid=G-DEMO&en=page_view",
            { method: "POST", mode: "no-cors", body: "x".repeat(68000) + value });
          if (location.pathname === "/mixed") fetch("http://localhost:${port}/small",
            { method: "POST", mode: "no-cors", body: value });
        }
        if (location.pathname === "/passive") send("passive");
        else document.querySelector("input").addEventListener("input", e => send(e.target.value), {once:true});
      </script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  for (const path of ["large", "mixed", "passive"]) {
    const report = await scanSiteV3(
      { url: `http://127.0.0.1:${port}/${path}`, scrollCheck: false, activeInputProbe: path !== "passive", policyCheck: false },
      { allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
    );
    assert.deepEqual(validateScanReportV3(report), []);
    const arm = report.leadArm;
    assert.equal(arm.loadOutcome, "ok");
    assert.equal(arm.probes.network.status, "complete");
    const gap = { status: "partial", reason: "payload-inspection-incomplete" };
    assert.deepEqual(arm.probes.beacons, gap);
    assert.equal(arm.beacons.find((b) => b.endpointHost === "localhost")?.complete, false);
    if (path === "passive") assert.equal(arm.probes.keystrokes.status, "skipped");
    else {
      assert.equal(arm.keystrokes.fieldsTyped, 1);
      assert.equal(oversizedWithCanary, path === "mixed" ? 2 : 1);
      assert.deepEqual(arm.probes.keystrokes, gap);
      if (path === "mixed") assert.ok(arm.keystrokes.leaks.some((leak) => leak.domain === "localhost" && leak.transport === "http-body"));
      else assert.deepEqual(arm.keystrokes.leaks, []);
    }
    assert.equal(JSON.stringify(report).includes("sblcanary"), false);
  }
});

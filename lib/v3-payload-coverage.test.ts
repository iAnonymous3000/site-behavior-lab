import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright";
import { MAX_ACTIVE_TEXT_BYTES } from "./v3/capture-limits";
import { prepareInspection } from "./v3/inspect";
import { toPublicScanReportV3 } from "./v3/public-report";
import { partyKey } from "./domain-utils";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { defaultResolveCnameChainV3, runCnameProbeV3 } from "./v3/probes/cname-probe";
import {
  buildSentinelEncodingsV3,
  detectKeystrokeLeaksV3,
  MAX_DECOMPRESSED_BODY_BYTES,
  MAX_INSPECTED_CHARS
} from "./v3/probes/keystroke-probe";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS } from "./v3/scanner/cdp-session";
import { validateScanReportV3 } from "./v3/schema";
import { rootInitiatorDomainV3, UNKNOWN_INITIATOR_KEY_V3 } from "./v3/dev-mode";

const canary = "sblcanary1122334455667788";
const encodings = buildSentinelEncodingsV3(canary);
const target = "https://tracker.example/g/collect?v=2&en=page_view";
const firstParty = "https://shop.example/v1/t";

function capture(maxRequests?: number, activeCanaries?: string[]) {
  const collector = new CdpSessionCollectorV3({
    page: {} as Page, context: {} as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "standard", adblockEngine: null, activeCanaries, maxRequests, startedAtEpochMs: Date.now()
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

test("CNAME discovery counts each contacted host once per request, including redirect hops", async () => {
  const fixture = capture();
  fixture.post(canary);
  const [thirdParty] = fixture.collector.buildNetworkRequests(firstParty);
  const alias = "track.shop.example";
  const chain = [
    "invalid", "ftp://files.shop.example", "https://www.shop.example/", "https://shop.example/",
    "https://outside.example/", "https://TRACK.shop.example./start", "https://track.shop.example/middle"
  ];
  const calls: string[] = [];
  const outcome = await runCnameProbeV3([
    { ...thirdParty, redirectChain: chain },
    { ...thirdParty, id: 2, thirdParty: false, domain: alias, redirectChain: chain },
    { ...thirdParty, id: 3, thirdParty: false, domain: "blocked.shop.example", redirectChain: chain,
      shields: { ...thirdParty.shields, blocked: true } },
    { ...thirdParty, id: 4, thirdParty: false, domain: "local.shop.example", fromServiceWorker: true }
  ], "shop.example", {
    registrableDomain: partyKey,
    resolveCnameChain: async host => {
      calls.push(host);
      return { chain: ["www.google-analytics.com"], terminated: true };
    }
  });
  assert.deepEqual(calls, [alias]);
  assert.deepEqual(outcome.cloaks.map(c => [c.host, c.requestCount]), [[alias, 3]]);
  assert.equal(outcome.unresolvedHosts.size, 0);
});

test("only matching input at an unresolved alias limits typing, with other findings preserved", async () => {
  const fixture = capture();
  fixture.post(canary);
  const [row] = fixture.collector.buildNetworkRequests(firstParty);
  const requests = Array.from({ length: 25 }, (_, id) => ({
    ...row, id, thirdParty: false, domain: `host${String(id).padStart(2, "0")}.shop.example`
  }));
  const options = {
    registrableDomain: partyKey,
    resolveCnameChain: async (host: string) => ({ chain: [], terminated: host !== requests[1].domain })
  };
  const result = await runCnameProbeV3(requests, "shop.example", options);
  assert.equal(result.failedLookups, 1);
  assert.equal(result.omittedCandidateCount, 1);
  assert.deepEqual(result.unresolvedHosts, new Set([requests[1].domain, requests[24].domain]));
  const expired = await runCnameProbeV3(requests, "shop.example", { ...options, deadlineAtMs: 0 });
  assert.equal(expired.unresolvedHosts.size, requests.length);
  for (const [id, body, expected] of [[0, canary, false], [1, "unrelated", false], [1, canary, true], [24, canary, true]] as const) {
    const input = capture();
    input.post(body, `https://${requests[id].domain}/send`);
    input.send("Network.loadingFinished", { requestId: "post" });
    input.post(canary, target, "direct");
    input.send("Network.loadingFinished", { requestId: "direct" });
    let partial = false;
    const leaks = detectKeystrokeLeaksV3(encodings, input.collector.buildKeystrokeCandidates(), {
      typedFrameOrigin: firstParty, unresolvedCnameHosts: result.unresolvedHosts,
      onUnresolvedCname: () => { partial = true; }
    });
    assert.equal(partial, expected);
    assert.deepEqual(leaks.map(l => l.domain), ["tracker.example"]);
  }
});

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
    if (cause === "blocked") {
      local.collector.markRouteBlocked(target, "POST");
      local.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
    }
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

test("a missing host cannot establish a clean end to an alias lookup", async t => {
  let code = "ENODATA";
  t.mock.method(dns, "resolveCname", async () => { throw Object.assign(new Error(code), { code }); });
  assert.deepEqual(await defaultResolveCnameChainV3("shop.example"), { chain: [], terminated: true });
  for (code of ["ENOTFOUND", "NXDOMAIN"]) {
    assert.deepEqual(await defaultResolveCnameChainV3("shop.example"), { chain: [], terminated: false });
  }
});

test("the alias resolver distinguishes terminal records, loops and the hop limit", async t => {
  const hops = Array.from({ length: 9 }, (_, i) => `hop${i}.example`);
  let answers: string[] = [];
  const calls: string[] = [];
  t.mock.method(dns, "resolveCname", async (host: string) => {
    calls.push(host);
    if (!answers.length) throw Object.assign(new Error("no records"), { code: "ENODATA" });
    return [answers.shift()!];
  });
  for (const [records, chain, terminated, expectedCalls] of [
    [["FIRST.example.", "second.example."], ["first.example", "second.example"], true,
      ["shop.example", "first.example", "second.example"]],
    [["loop.example.", "SHOP.example."], ["loop.example"], false, ["shop.example", "loop.example"]],
    [hops, hops.slice(0, 8), false, ["shop.example", ...hops.slice(0, 7)]]
  ] satisfies [string[], string[], boolean, string[]][]) {
    calls.length = 0;
    answers = [...records];
    assert.deepEqual(await defaultResolveCnameChainV3("Shop.example."), { chain, terminated });
    assert.deepEqual(calls, expectedCalls);
  }
});

test("a pending alias lookup rejects on its DNS deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(dns, "resolveCname", () => new Promise(() => {}));
  const rejected = assert.rejects(defaultResolveCnameChainV3("shop.example", { timeoutMs: 10 }), /CNAME lookup timed out/);
  t.mock.timers.tick(10);
  await rejected;
});

test("a typed value sent through a redirecting alias is confirmed or inconclusive based on its DNS check", async t => {
  let port: number;
  const alias = "track.shop.localhost";
  const receipts: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/send") {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        if (body.includes("sblcanary")) receipts.push(req.headers.host!.split(":")[0]);
        res.writeHead(302, { Location: `http://shop.localhost:${port}/end` }).end();
      });
      return;
    }
    if (req.url === "/end") return res.writeHead(204).end();
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", ({target}) =>
        fetch("http://${alias}:${port}/send", { mode: "no-cors", method: "POST", body: target.value }),
        { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  for (const mode of ["tracker", "ordinary", "failed"] as const) {
    const calls: string[] = [];
    const report = await scanSiteV3(
      { url: `http://shop.localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
      {
        allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500,
        adblockEngine: { check: () => false, checkWithMethod: () => false },
        resolveCnameChain: async host => {
          calls.push(host);
          if (mode === "failed") throw new Error("controlled DNS failure");
          return { chain: mode === "tracker" ? ["www.google-analytics.com"] : [], terminated: true };
        }
      }
    );
    assert.deepEqual(receipts.splice(0), [alias]);
    assert.deepEqual(calls, [alias]);
    const arm = report.leadArm;
    assert.ok(arm.network.some(r => r.domain === "shop.localhost" && r.redirectChain.some(hop => new URL(hop).hostname === alias)));
    assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.encoding]), mode === "tracker" ? [[alias, "plain-email"]] : []);
    assert.equal(arm.probes.keystrokes.status, mode === "failed" ? "partial" : "complete");
    const gate = evaluateFailOnRulesV3(report, null, ["keystrokes"]);
    assert.deepEqual(gate.map(v => v.kind), mode === "failed" ? ["insufficient-evidence"] : mode === "tracker" ? ["policy-violation"] : []);
    if (mode === "failed") {
      assert.equal(arm.probes.keystrokes.reason, "typing-cname-unresolved");
      assert.ok(reportToSarifV3(report).runs[0].results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN"));
    }
  }
});

test("a network snapshot pins dispatch uncertainty, redirect hops, frames and omission counts", () => {
  const { collector, post, send } = capture();
  post(canary, target, "pending");
  post(canary, target, "redirect");
  post("unrelated", firstParty, "redirect", true);
  send("Network.loadingFinished", { requestId: "redirect" });
  send("Network.webSocketCreated", { requestId: "ws", url: "wss://tracker.example/socket" });
  const frame = { requestId: "ws", response: { opcode: 1, payloadData: canary } };
  send("Network.webSocketFrameSent", frame);
  const captured = collector.snapshotNetworkEvidence(firstParty, true);
  const original = structuredClone(captured);

  send("Network.requestWillBeSentExtraInfo", { requestId: "pending", headers: { "Sec-GPC": "1" } });
  post(canary, "https://late.shop.example/", "late");
  for (let i = 0; i < 200; i++) send("Network.webSocketFrameSent", frame);
  collector.updateFirstPartyHost("tracker.example");
  assert.equal(collector.getOmittedActiveInputWsFrameCount(), 1);
  assert.deepEqual(captured, original);
  assert.equal(captured.network.length, 2);
  assert.equal(captured.websockets[0].framesSent, 1);
  assert.equal(captured.omittedActiveInputWs, 0);
  let unconfirmed = 0;
  const leaks = detectKeystrokeLeaksV3(encodings, captured.keystrokeCandidates, {
    onUnconfirmedDispatch: () => { unconfirmed++; }
  });
  assert.equal(unconfirmed, 1);
  assert.deepEqual(leaks.map(l => l.transport), ["http-body", "websocket"]);
});

test("a network snapshot keeps worker interception totals fixed while document monitoring continues", async () => {
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { workers: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "first" } });
  cdp.emit("ServiceWorker.workerRegistrationUpdated", { registrations: [{ registrationId: "reg", scopeURL: "https://shop.example/" }] });
  cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [{ scriptURL: "https://shop.example/sw.js", registrationId: "reg", targetId: "sw", status: "activated" }] });
  const captured = collector.snapshotNetworkEvidence(firstParty, false);
  assert.equal(captured.unresolvedServiceInterception, false);
  cdp.emit("Network.requestWillBeSent", { requestId: "late", documentURL: firstParty, request: { url: firstParty, method: "GET" } });
  const pending = collector.snapshotNetworkEvidence(firstParty, false);
  assert.equal(pending.network.length, 0);
  assert.equal(pending.unresolvedServiceInterception, true);
  cdp.emit("Network.responseReceived", { requestId: "late", response: { status: 200, fromServiceWorker: true } });
  assert.equal(collector.snapshotNetworkEvidence(firstParty, false).unresolvedServiceInterception, false);
  assert.equal(pending.unresolvedServiceInterception, true);
  cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [{ targetId: "missing-script" }] });
  assert.deepEqual(captured.serviceWorkerTargetIds, new Set(["sw"]));
  assert.deepEqual(collector.snapshotNetworkEvidence(firstParty, false).serviceWorkerTargetIds, new Set(["sw", "missing-script"]));
  cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "second" } });
  assert.equal(collector.topLevelDocumentCount(), 2);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 1);
  assert.equal(captured.serviceWorkers[0].interceptedRequests, 0);
  assert.equal(captured.network.length, 0);
  await collector.detach();
});

test("a redirect during DNS enrichment cannot add a typing recipient outside the request log", async t => {
  let port: number;
  const alias = "track.shop.localhost";
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const receipts: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", async () => {
        if (body.includes("sblcanary")) receipts.push(req.headers.host!.split(":")[0]);
        if (req.url === "/start") {
          await release.promise;
          res.writeHead(307, { Location: `http://127.0.0.1:${port}/after` }).end();
        } else res.writeHead(204).end();
      });
      return;
    }
    if (req.url === "/done") {
      finished.resolve();
      return res.writeHead(204).end();
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", async ({target}) => {
        const send = path => fetch("http://${alias}:${port}/" + path, { mode: "no-cors", method: "POST", body: target.value });
        await send("confirmed");
        await send("start");
        await fetch("/done");
      }, { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    release.resolve();
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const report = await scanSiteV3(
    { url: `http://shop.localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    {
      allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => {
        // Release the redirect between the request snapshot and DNS completion, without a timer.
        release.resolve();
        await finished.promise;
        return { chain: ["www.google-analytics.com"], terminated: true };
      }
    }
  );
  assert.deepEqual(receipts, [alias, alias, "127.0.0.1"]);
  const arm = report.leadArm;
  // Only the first POST had an answer at the snapshot. Later receipts
  // cannot upgrade the open request or introduce a new recipient.
  assert.deepEqual(arm.network.filter(r => r.method === "POST").map(r => [r.domain, r.status]), [[alias, 204], [alias, null]]);
  assert.deepEqual(arm.keystrokes.leaks.map(l => l.domain), [alias]);
  assert.equal(arm.summary.keystrokeLeaksCount, 1);
  assert.deepEqual(arm.probes.keystrokes, { status: "partial", reason: "typing-dispatch-unconfirmed" });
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
    const responses = arm.network.filter(r => r.domain === "localhost");
    assert.deepEqual(responses.map(r => r.method), Array(sends).fill(method), path);
    assert.deepEqual(responses.map(r => r.status), Array(sends).fill(200), path);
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

test("Chromium query and form envelopes agree with the receiver and count each send once", async t => {
  let port: number;
  const receipts = new Map<string, string>();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/receive") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = (req.method === "GET" ? url.searchParams : new URLSearchParams(body)).get("data")!;
      receipts.set(req.method!, data);
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", ({target}) => {
        const url = "http://localhost:${port}/receive";
        const data = btoa(JSON.stringify({ email: target.value }));
        const params = new URLSearchParams({ version: "1", data, copy: data });
        fetch(url + "?" + params, { mode: "no-cors" });
        fetch(url, { mode: "no-cors", method: "POST", body: params });
      }, { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const report = await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 600, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const data = receipts.get("GET");
  assert.ok(data);
  assert.equal(receipts.get("POST"), data);
  assert.match(JSON.parse(Buffer.from(data, "base64").toString()).email, /^sblcanary[0-9a-f]+@example\.invalid$/);
  const arm = report.leadArm;
  assert.equal(arm.keystrokes.fieldsTyped, 1);
  assert.equal(arm.probes.keystrokes.status, "complete");
  assert.deepEqual(arm.keystrokes.leaks.map(l => l.transport).sort(), ["http-body", "http-url"]);
  assert.equal(arm.summary.keystrokeLeaksCount, 2);
  assert.equal(evaluateFailOnRulesV3(report, null, ["keystrokes"])[0].kind, "policy-violation");
  const sarif = reportToSarifV3(report);
  assert.equal(sarif.runs[0].results.filter(r => r.ruleId === "SBL-KEYSTROKE-EXFIL").length, 2);
  const exported = JSON.stringify([report, sarif]);
  assert.ok(!exported.includes("sblcanary") && !exported.includes(data.replace(/=+$/, "")));
});

test("delivered typing envelopes at the capture limit and unreadable sends to unresolved aliases cannot pass", async t => {
  let port: number;
  const receipts: { size: number; typed: boolean }[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        receipts.push({ size: body.length, typed: Buffer.from(body, "base64").includes("sblcanary") });
        res.writeHead(204).end();
      });
      return;
    }
    const alias = req.url === "/alias";
    const size = alias ? 68_000 : req.url === "/limit" ? MAX_TRANSIENT_BODY_CHARS : MAX_TRANSIENT_BODY_CHARS - 4;
    // Shift the canary by a byte so only whole-envelope inspection can match it.
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", ({target}) => {
        const value = "x" + target.value;
        const body = btoa(value.padEnd(${size * 3 / 4}, "."));
        fetch("http://${alias ? "track.shop.localhost" : "localhost"}:${port}/send", { mode: "no-cors", method: "POST", body });
      }, { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  for (const [path, size] of [["below", 63_996], ["limit", 64_000], ["alias", 68_000]] as const) {
    const host = path === "alias" ? "shop.localhost" : "127.0.0.1";
    const report = await scanSiteV3(
      { url: `http://${host}:${port}/${path}`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
      {
        allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500,
        resolveCnameChain: async () => { throw new Error("controlled DNS failure"); }
      }
    );
    const arm = report.leadArm;
    assert.deepEqual(receipts.splice(0), [{ size, typed: true }], path);
    assert.equal(arm.loadOutcome, "ok");
    assert.equal(arm.probes.network.status, "complete");
    assert.equal(arm.keystrokes.fieldsTyped, 1);
    if (path === "alias") assert.equal(arm.probes.cname.reason, "dns-lookup-failures");
    const confirmed = path === "below";
    assert.equal(arm.keystrokes.leaks.length, confirmed ? 1 : 0, path);
    assert.equal(arm.probes.keystrokes.status, confirmed ? "complete" : "partial", path);
    assert.deepEqual(evaluateFailOnRulesV3(report, null, ["keystrokes"]).map(v => v.kind),
      [confirmed ? "policy-violation" : "insufficient-evidence"], path);
    assert.ok(reportToSarifV3(report).runs[0].results.some(r =>
      r.ruleId === (confirmed ? "SBL-KEYSTROKE-EXFIL" : "SBL-INCOMPLETE-SCAN")), path);
    assert.ok(!JSON.stringify(report).includes("sblcanary"));
  }
});

test("Chromium sends large plain text. Bounded literal hits survive while decoding remains partial", async (t) => {
  let port: number;
  const received: number[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        if (body.indexOf("sblcanary") > MAX_TRANSIENT_BODY_CHARS) received.push(Buffer.byteLength(body));
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
        res.end();
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email">
      <script>
        function send(value) {
          const pad = location.pathname === "/beyond" ? 524289 - value.length :
            location.pathname === "/boundary" ? 524288 - value.length :
            location.pathname === "/previous" ? 262144 - value.length :
            location.pathname === "/next" ? 262145 - value.length :
            location.pathname === "/late" ? 130000 : 68000;
          fetch("http://localhost:${port}/g/collect?v=2&tid=G-DEMO&en=page_view",
            { method: "POST", mode: "no-cors", body: "x".repeat(pad) + value });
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
  for (const path of ["large", "mixed", "passive", "late", "previous", "next", "boundary", "beyond"]) {
    const before = received.length;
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
    const group = arm.beacons.find(b => b.endpointHost === "localhost");
    assert.equal(group?.complete, false);
    const post = arm.network.find(r => r.domain === "localhost" && r.method === "POST" &&
      new URL(r.url).pathname === "/g/collect");
    assert.equal(post?.status, 204);
    assert.equal(group?.responseRequestId, post.id);
    const opened = prepareInspection(JSON.parse(JSON.stringify(toPublicScanReportV3(report))));
    assert.equal(opened.leadArm.beacons.find(b => b.endpointHost === "localhost")?.responseRequestId, post.id);
    if (path === "passive") assert.equal(arm.probes.keystrokes.status, "skipped");
    else {
      assert.equal(arm.keystrokes.fieldsTyped, 1);
      assert.equal(received.length - before, 1, path);
      const limits: Record<string, number> = { previous: 262144, next: 262145, boundary: 524288, beyond: 524289 };
      if (limits[path]) assert.equal(received[before], limits[path], path);
      assert.deepEqual(arm.probes.keystrokes, gap);
      assert.equal(arm.keystrokes.leaks.length, path === "beyond" ? 0 : path === "mixed" ? 2 : 1, path);
      assert.ok(arm.keystrokes.leaks.every(leak => leak.domain === "localhost" &&
        leak.transport === "http-body" && leak.encoding === "plain-email"));
      const violations = evaluateFailOnRulesV3(report, null, ["keystrokes"]);
      assert.equal(violations[0]?.kind, path === "beyond" ? "insufficient-evidence" : "policy-violation", path);
    }
    assert.equal(JSON.stringify(report).includes("sblcanary"), false);
  }
});

test("worker counts follow the requesting client and withhold ambiguous scopes", async t => {
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { workers: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  t.after(() => collector.detach());
  const register = (id: string, path: string) => {
    cdp.emit("ServiceWorker.workerRegistrationUpdated", { registrations: [
      { registrationId: id, scopeURL: "https://shop.example/" + path }] });
    cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [
      { registrationId: id, status: "activated", scriptURL: "https://shop.example/" + id + ".js" }] });
  };
  function answer(requestId: string, url: string, documentURL?: string, type = "Fetch") {
    cdp.emit("Network.requestWillBeSent", { requestId, type, documentURL, request: { url, method: "GET" } });
    cdp.emit("Network.responseReceived", { requestId, response: { status: 200, fromServiceWorker: true } });
  }
  const client = "https://shop.example/app/index";
  function update(versionId: string, status: string) {
    cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [
      { registrationId: "one", versionId, status, scriptURL: "https://shop.example/one.js" }] });
  }
  update("original", "activated");
  answer("unknown-scope", target, client);
  assert.equal(collector.buildServiceWorkers()[0].scope, "");
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 0);
  cdp.emit("ServiceWorker.workerRegistrationUpdated", { registrations: [
    { registrationId: "one", scopeURL: "https://shop.example/app/" }] });
  assert.equal(collector.buildServiceWorkers()[0].scope, "https://shop.example/app/");
  answer("foreign", target, client);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 1);
  update("replacement", "installing");
  answer("sibling", firstParty, client);
  update("replacement", "installed");
  answer("document", client, target, "Document");
  answer("missing", client);
  answer("unrelated", client, firstParty);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 3);
  assert.equal(collector.buildServiceWorkers()[0].state, "activated");
  assert.ok(!JSON.stringify(collector.buildServiceWorkers()).includes("original"));
  update("original", "redundant");
  assert.equal(collector.buildServiceWorkers()[0].state, "installed");
  answer("no-controller", target, client);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 3);
  // The browser can flag a local answer before the collector has observed
  // activation. The row survives, but a later activation cannot claim it.
  update("replacement", "activating");
  answer("before-activation", target, client);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 3);
  update("replacement", "activated");
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 3);
  update("original", "redundant");
  answer("new-controller", target, client);
  assert.equal(collector.buildServiceWorkers()[0].interceptedRequests, 4);
  register("two", "");
  answer("ambiguous", target, client);
  assert.deepEqual(collector.buildServiceWorkers().map(w => w.interceptedRequests), [4, 0]);
  assert.equal(collector.buildNetworkRequests(firstParty).filter(r => r.fromServiceWorker).length, 10);
});

test("plain HTTP request headers alone cannot prove dispatch past the proxy", () => {
  const trial = capture();
  const url = target.replace("https:", "http:");
  trial.post(canary, url);
  trial.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  assert.deepEqual(trial.inspect(), { incomplete: true, leaks: [] });
  trial.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_EMPTY_RESPONSE" });
  assert.deepEqual(trial.inspect(), { incomplete: true, leaks: [] });
  const recipient = capture();
  recipient.post(canary, url);
  recipient.send("Network.responseReceived", { requestId: "post", response: { status: 403 } });
  assert.equal(recipient.inspect().leaks.length, 1, "an HTTP error response still confirms dispatch");

  const redirect = capture();
  redirect.post(canary, url);
  redirect.post(canary, "http://other.example/end", "post", true);
  redirect.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  redirect.send("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  assert.deepEqual(redirect.inspect().leaks.map(l => l.domain), ["tracker.example"]);
  assert.equal(redirect.inspect().incomplete, true);
});

test("an unambiguous HTTP response status survives CORS failure and never moves to a redirect target", () => {
  const url = "http://tracker.example/submit";
  const extra = { requestId: "post", statusCode: 403, headers: {} };
  const status = (trial: ReturnType<typeof capture>) => trial.collector.buildNetworkRequests(firstParty)[0].status;
  for (const early of [true, false]) {
    const trial = capture();
    if (early) trial.send("Network.responseReceivedExtraInfo", extra);
    trial.post(canary, url);
    trial.send("Network.loadingFailed", {
      requestId: "post", errorText: "net::ERR_FAILED", corsErrorStatus: { corsError: "MissingAllowOriginHeader" }
    });
    if (!early) trial.send("Network.responseReceivedExtraInfo", extra);
    assert.equal(status(trial), 403);
    assert.equal(trial.inspect().leaks.length, 1);
    trial.send("Network.responseReceivedExtraInfo", extra);
    assert.equal(status(trial), null);
    assert.deepEqual(trial.inspect(), { incomplete: true, leaks: [] });
  }
  for (const statusCode of [0, 12, 1200, 200.5, "200"]) {
    const trial = capture();
    trial.post(canary, url);
    trial.send("Network.responseReceivedExtraInfo", { ...extra, statusCode });
    assert.equal(status(trial), null);
    assert.deepEqual(trial.inspect(), { incomplete: true, leaks: [] });
  }
  const redirect = capture();
  redirect.post(canary, url);
  redirect.send("Network.responseReceivedExtraInfo", { ...extra, statusCode: 307 });
  redirect.post(canary, "http://other.example/end", "post", true);
  assert.equal(status(redirect), null);
  assert.deepEqual(redirect.inspect().leaks.map(l => l.domain), ["tracker.example"]);
  assert.equal(redirect.inspect().incomplete, true);
});

test("the loopback proxy refuses an alternate HTTP host without creating a typing finding", async t => {
  let received = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "POST") received++;
    res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", ({target}) =>
        fetch("http://127.0.0.1:" + location.port + "/refused",
          { method: "POST", mode: "no-cors", body: target.value }).catch(() => {}), { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  const report = await scanSiteV3({
    url: `http://localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false, acquisition: "cli"
  }, {
    allowTargetLoopback: true, disableBrowserRetry: true, passiveDwellMs: 400, inputDwellMs: 500,
    resolveCnameChain: async () => ({ chain: [], terminated: true })
  });
  const arm = report.leadArm;
  assert.equal(arm.loadOutcome, "ok");
  assert.equal(arm.keystrokes.fieldsTyped, 1);
  assert.equal(received, 0);
  assert.ok(arm.network.some(r => r.domain === "127.0.0.1" && r.method === "POST" && r.status === null));
  assert.equal(arm.probes.network.reason, "proxy-non-public-target-blocked");
  assert.deepEqual(arm.keystrokes.leaks, []);
  assert.equal(arm.probes.keystrokes.reason, "typing-dispatch-unconfirmed");
  assert.deepEqual(evaluateFailOnRulesV3(report, null, ["keystrokes"]).map(v => v.kind), ["insufficient-evidence"]);
  assert.ok(!JSON.stringify(report).includes("sblcanary"));
});

test("redirects of a capped request count once, including one first seen mid-chain", () => {
  const trial = capture(1);
  trial.post("ok", firstParty, "page");
  for (let i = 0; i < 4; i++) trial.post("", target, "same", i > 0);
  trial.post("", target, "later", true);
  assert.equal(trial.collector.getOmittedRequestCount(), 2);
});

test("internal upgrades produce no HTTP hop, even when a test value is in the original URL", () => {
  for (const internal of [true, false]) {
    const trial = capture();
    const url = target.replace("https:", "http:");
    trial.post(canary, url);
    trial.send("Network.requestWillBeSent", {
      requestId: "post", type: "Fetch", request: { url: target, method: "GET" },
      redirectHasExtraInfo: !internal,
      redirectResponse: {
        status: 307, headers: { "Non-Authoritative-Reason": "HSTS" },
        remoteIPAddress: internal ? "" : "192.0.2.1"
      }
    });
    trial.send("Network.responseReceived", { requestId: "post", response: { status: 200 } });
    const [row] = trial.collector.buildNetworkRequests(firstParty);
    assert.deepEqual(row.redirectChain, internal ? [] : [url]);
    assert.equal(trial.collector.buildBeaconInputs().length, internal ? 1 : 2);
    assert.equal(trial.inspect().leaks.length, internal ? 0 : 1);
  }
});

test("a response takes precedence over connection errors in either event order", () => {
  for (const late of [true, false]) {
    const trial = capture();
    trial.post(canary);
    const response = () => trial.send("Network.responseReceivedExtraInfo", {
      requestId: "post", statusCode: 302, headers: {}
    });
    if (!late) response();
    trial.send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_INVALID_URL" });
    if (late) response();
    assert.equal(trial.collector.preconnectionFailureCount(), 0);
    assert.equal(trial.collector.buildNetworkRequests(firstParty)[0].status, 302);
    assert.equal(trial.inspect().leaks.length, 1);
  }
});

test("bounded call stacks preserve both ends without attributing an incomplete root", () => {
  for (const count of [10, 11, 30]) {
    const trial = capture();
    const callFrames = Array.from({ length: count }, (_, i) => ({ url: `https://s${i}.example/main.js` }));
    trial.send("Network.requestWillBeSent", {
      requestId: "one", type: "Fetch", request: { url: target, method: "GET" },
      initiator: { type: "script", stack: { callFrames } }
    });
    const [row] = trial.collector.buildNetworkRequests(firstParty);
    const init = row.initiator!;
    assert.equal(init.callStack?.length, 10);
    assert.equal(init.callStack?.at(-1)?.domain, `s${count - 1}.example`);
    assert.equal(init.callStackTruncated, count > 10);
    assert.equal(rootInitiatorDomainV3(row), count > 10 ? UNKNOWN_INITIATOR_KEY_V3 : "s9.example");
    delete init.callStackTruncated;
    assert.equal(rootInitiatorDomainV3(row), UNKNOWN_INITIATOR_KEY_V3);
  }
});

test("large text reads require a typed value and a single bounded plain wire body", async () => {
  for (const scenario of ["match", "other", "early", "passive", "no-canary", "compressed", "file",
    "absent-type", "unconfirmed", "oversized", "wrong-length", "redirect", "duplicate",
    "duplicate-length", "duplicate-type", "transfer", "range"]) {
    const trial = capture(undefined, scenario === "no-canary" ? [] : [canary]);
    const { collector, post, send } = trial;
    if (scenario === "passive") collector.setPhase("passive-load");
    const data = "private-prefix".repeat(10_000) + (scenario === "other" ? canary.slice(0, -1) + "7" : canary);
    const headers = {
      "Content-Length": String(scenario === "oversized" ? MAX_ACTIVE_TEXT_BYTES + 1 :
        scenario === "wrong-length" ? data.length - 1 : data.length),
      "Content-Type": scenario === "absent-type" ? undefined :
        scenario === "file" ? "multipart/form-data" : "text/plain;charset=UTF-8",
      ...(scenario === "compressed" ? { "Content-Encoding": "gzip" } : {}),
      ...(scenario === "duplicate-length" ? { "content-length": String(data.length) } : {}),
      ...(scenario === "duplicate-type" ? { "content-type": "text/plain" } : {}),
      ...(scenario === "transfer" ? { "Transfer-Encoding": "chunked" } : {}),
      ...(scenario === "range" ? { "Content-Range": "bytes 0-100/200" } : {})
    };
    let reads = 0;
    const channel = {
      send: async () => { reads++; return { postData: data }; }, onEvent() {}, onClose() {}, close() {}
    };
    const extra = () => collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSentExtraInfo",
      { requestId: "post", headers }, channel);
    if (scenario === "early") extra();
    collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSent", {
      requestId: "post", request: {
        url: scenario === "unconfirmed" ? "http://tracker.example/" : target, method: "POST", hasPostData: true
      }, type: "Fetch", timestamp: 1
    }, channel);
    if (scenario !== "early") extra();
    await new Promise(resolve => setImmediate(resolve));
    if (scenario === "redirect") post(undefined, "https://second.example/", "post", true);
    if (scenario === "duplicate") extra();
    assert.equal(reads, Number(!["passive", "no-canary", "compressed", "file", "absent-type", "oversized",
      "duplicate-length", "duplicate-type", "transfer", "range"].includes(scenario)), scenario);
    if (scenario === "unconfirmed") assert.equal(trial.inspect().leaks.length, 0, scenario);
    if (scenario !== "unconfirmed") send("Network.responseReceived", { requestId: "post", response: { status: 204 } });
    const { leaks } = trial.inspect();
    assert.equal(leaks.length, Number(scenario === "match" || scenario === "early"), scenario);
    assert.ok(collector.buildBeaconInputs().every(entry => !entry.postData && entry.incompleteBody));
    assert.doesNotMatch(JSON.stringify(collector.buildKeystrokeCandidates()), /private-prefix/);
    assert.doesNotMatch(JSON.stringify(collector.buildNetworkRequests(firstParty)), /sblcanary|private-prefix/);
    assert.equal(trial.inspect("https://tracker.example/").leaks.length, 0);
  }
});

test("missing text reads spend the visit budget once, including failed or conflicting replies", async () => {
  for (const outcome of ["pending", "rejected", "mismatch", "complete"]) {
    const { collector, post } = capture(undefined, [canary]);
    let reads = 0;
    const fit = 12 * 1024 * 1024 / MAX_ACTIVE_TEXT_BYTES;
    assert.ok(Number.isInteger(fit) && fit < 64);
    const text = "x".repeat(MAX_ACTIVE_TEXT_BYTES - canary.length) + canary;
    const pending = Promise.withResolvers<{ postData: string }>();
    const channel = {
      send: async () => {
        reads++;
        if (outcome === "pending") return pending.promise;
        if (outcome === "rejected") throw new Error("no data");
        return { postData: outcome === "mismatch" ? canary : text };
      }, onEvent() {}, onClose() {}, close() {}
    };
    for (let i = 0; i < fit + 1; i++) {
      const requestId = "body-" + i;
      post(undefined, target, requestId);
      collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSentExtraInfo", {
        requestId, headers: { "Content-Type": "text/plain", "Content-Length": String(text.length) }
      }, channel);
      await new Promise(resolve => setImmediate(resolve));
    }
    pending.resolve({ postData: text });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, fit, outcome);
    post(canary, firstParty, "after");
    assert.ok(collector.buildBeaconInputs().every(entry => !entry.postData && entry.incompleteBody), outcome);
  }
});

test("missing body reads need a bounded browser length and never follow a reused redirect ID", async () => {
  for (const length of [undefined, "0", "e4", "64001", String(canary.length)]) {
    const { collector, send, post } = capture();
    let reads = 0;
    const pending = Promise.withResolvers<Record<string, unknown>>();
    const channel = {
      send: async () => { reads++; return pending.promise; }, onEvent() {}, onClose() {}, close() {}
    };
    post();
    collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSentExtraInfo", {
      requestId: "post", headers: { "Content-Length": length }
    }, channel);
    assert.equal(reads, Number(length === String(canary.length)));
    const before = collector.buildBeaconInputs();
    assert.equal(before[0].incompleteBody, true);
    post(undefined, firstParty, "post", true);
    pending.resolve({ postData: canary });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(collector.buildBeaconInputs().every(r => r.postData !== canary));
    assert.equal(before[0].incompleteBody, true);
    send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_FAILED" });
  }
});

test("a unique outgoing zero length separates an empty POST from an unavailable payload at snapshot time", () => {
  for (const scenario of ["early", "late", "missing", "duplicate", "large", "redirect", "no-response", "worker", "cache", "disk", "prefetch"]) {
    const f = capture();
    const headers = () => f.send("Network.requestWillBeSentExtraInfo", {
      requestId: "post", headers: { "Content-Length": scenario === "large" ? "70015" : "0" }
    });
    if (scenario === "early") headers();
    f.post();
    if (scenario === "redirect") f.post(undefined, target, "post", true);
    if (scenario !== "missing" && scenario !== "early") headers();
    if (scenario === "duplicate") headers();
    if (scenario === "cache") f.send("Network.requestServedFromCache", { requestId:"post" });
    if (scenario !== "no-response") f.send("Network.responseReceived", {
      requestId: "post", response: { status: 204, fromServiceWorker: scenario === "worker",
        fromDiskCache: scenario === "disk", fromPrefetchCache: scenario === "prefetch" }
    });
    const [row] = f.collector.buildNetworkRequests(firstParty);
    const resolved = scenario === "early" || scenario === "late";
    assert.equal(!!row?.postBodyKnownEmpty, resolved, scenario);
    const groups = summarizeBeaconEventsV3(f.collector.buildBeaconInputs());
    if (scenario === "worker") {
      assert.deepEqual(groups, []);
      continue;
    }
    assert.equal(groups[0]?.complete, resolved, scenario);
    assert.deepEqual(groups[0].events, ["page_view"]);
    if (scenario !== "redirect") assert.equal(groups[0].responseRequestId,
      ["no-response","cache","disk","prefetch"].includes(scenario) ? undefined : row.id);
    assert.doesNotMatch(JSON.stringify(groups), /Content-Length|70015/);
  }
});

test("redirect methods and responses stay ordered across a 307, a 303 and a final failure", () => {
  const { collector, post, send } = capture();
  const a = "https://shop.example/first", b = "https://shop.example/next", c = "https://shop.example/last";
  post("synthetic", a);
  const next = (from: string, url: string, status: number, method: string) => send("Network.requestWillBeSent", {
    requestId: "post", redirectResponse: { url: from, status }, redirectHasExtraInfo: true,
    request: { url, method }, type: "Fetch", timestamp: 2
  });
  next(a, b, 307, "POST");
  next(b, c, 303, "GET");
  const [before] = collector.buildNetworkRequests(firstParty);
  assert.deepEqual(before.redirectChain, [a, b]);
  assert.deepEqual(before.redirectHops, [
    { method: "POST", status: 307, cached: false }, { method: "POST", status: 303, cached: false }
  ]);
  send("Network.loadingFailed", { requestId: "post", errorText: "net::ERR_NAME_NOT_RESOLVED" });
  const [after] = collector.buildNetworkRequests(firstParty);
  assert.deepEqual(after.redirectChain, [a]);
  assert.deepEqual(after.redirectHops, [{ method: "POST", status: 307, cached: false }]);
  assert.equal(after.method, "POST");
  assert.equal(after.status, 303);
  assert.equal(before.redirectHops!.length, 2);
});

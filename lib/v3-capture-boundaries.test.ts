import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { partyKey } from "./domain-utils";
import { checkAdblockDetailed, getAdblockEngine } from "./adblock-engine";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { createArmLifecycleV3 } from "./v3/scanner/arm-lifecycle";
import { MAX_CAPTURE_URL_CHARS } from "./v3/capture-limits";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

async function fixture(engine?: NonNullable<Awaited<ReturnType<typeof getAdblockEngine>>>) {
  const sources: string[] = [];
  const queries: string[][] = [];
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, cookies: async () => [], newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example",
    shieldsMode: "standard",
    adblockEngine: engine ?? {
      check: () => false, checkWithMethod: () => false,
      skipCnameForDocument: source => source === "https://except.example/",
      checkDetailed(url, source, type, method) {
        sources.push(source);
        queries.push([url, source, type, method]);
        return JSON.stringify({ filter: url.startsWith("https://ads.example:") ? "||ads.example^" : null, shouldBlockAggressive: url === "https://ads.example:444/send?event=1" && method === "POST" });
      }
    },
    startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  function request(id: string, url: string, redirect = false, method = "GET") {
    cdp.emit("Network.requestWillBeSent", {
      requestId: id, documentURL: "https://frame.example/page", type: "Fetch", request: { url, method },
      ...(redirect && { redirectResponse: { status: 302, headers: {} } })
    });
  }
  return { cdp, collector, queries, sources, request, results: () => collector.buildNetworkRequests("https://shop.example/") };
}

test("cookie decisions and signal headers survive all 12 orders with a response after its request", async () => {
  const { collector, cdp, request } = await fixture();
  let seq = 0;
  for (const accept of [true, false]) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) {
      const events = ["begin", "response"];
      events.splice(i, 0, "send");
      events.splice(j, 0, "cookies");
      const requestId = (accept ? "accepted" : "rejected") + seq++;
      for (const event of events) {
        if (event === "begin") request(requestId, "https://shop.example/" + requestId);
        if (event === "response") cdp.emit("Network.responseReceived", { requestId, response: { status: 204, headers: {} } });
        if (event === "send") cdp.emit("Network.requestWillBeSentExtraInfo", {
          requestId, headers: { "Sec-GPC": "1", Cookie: "unrelated=rawMarker" }
        });
        if (event === "cookies") cdp.emit("Network.responseReceivedExtraInfo", {
          requestId, statusCode: 204, headers: { "Set-Cookie": requestId + "=rawMarker; Path=/" },
          blockedCookies: accept ? [] : [{ cookieLine: requestId + "=rawMarker" }]
        });
      }
    }
  }
  const { network, cookieResponses } = collector.snapshotNetworkEvidence("https://shop.example/", false);
  assert.equal(network.length, 24);
  for (const row of network) {
    const name = new URL(row.url).pathname.slice(1);
    const accepted = name.startsWith("accepted");
    assert.equal(row.responseHeaders.blockedSetCookieCount, accepted ? undefined : 1, name);
    assert.equal(row.responseHeaders.setCookieCount, 1, name);
    assert.equal(row.requestHeaders.secGpc, "1", name);
    assert.equal(cookieResponses.get(JSON.stringify(["shop.example", name])), accepted ? row.id : undefined, name);
  }
  assert.doesNotMatch(JSON.stringify([network, Array.from(cookieResponses)]), /rawMarker|unrelated/);
});

test("early extra events cannot name a setter across a redirect or repeated response", async () => {
  const { collector, cdp, request } = await fixture();
  for (const requestId of ["redirect", "duplicate"]) {
    const extra = { requestId, headers: { "Set-Cookie": "sid=rawMarker" }, blockedCookies: [] };
    cdp.emit("Network.responseReceivedExtraInfo", extra);
    if (requestId === "duplicate") cdp.emit("Network.responseReceivedExtraInfo", extra);
    request(requestId, "https://shop.example/begin");
    if (requestId === "redirect") request(requestId, "https://other.example/end", true);
    cdp.emit("Network.responseReceived", { requestId, response: { status: 200, headers: {} } });
  }
  assert.equal(collector.snapshotNetworkEvidence("https://shop.example/", false).cookieResponses.size, 0);
});

test("CNAME attribution checks each observed hop using its own method and document, without changing live blocking", async () => {
  const { request, collector, cdp, queries } = await fixture();
  request("a", "https://pixel.shop.example:444/send?event=1", false, "POST");
  request("a", "https://pixel.shop.example/after", true);
  request("b", "https://pixel.shop.example/blocked");
  collector.markRouteBlocked("https://pixel.shop.example/blocked", "GET");
  cdp.emit("Network.loadingFailed", { requestId: "b", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
  cdp.emit("Network.requestWillBeSent", {
    requestId: "c", documentURL: "https://except.example/", type: "Image",
    request: { url: "https://pixel.shop.example/image", method: "GET" }
  });
  const captured = collector.snapshotNetworkEvidence("https://shop.example/", false);
  request("d", "https://pixel.shop.example/late");
  queries.length = 0;
  const match = captured.shieldsMatchHost!;
  assert.equal(match("other.example", "pixel.shop.example"), false);
  assert.deepEqual(queries, [
    ["https://other.example:444/send?event=1", "https://frame.example/page", "xmlhttprequest", "POST"],
    ["https://other.example/after", "https://frame.example/page", "xmlhttprequest", "GET"]
  ]);
  const outcome = await runCnameProbeV3(captured.network, "shop.example", {
    registrableDomain: partyKey, shieldsMatchHost: match,
    resolveCnameChain: async () => ({ chain: ["ads.example"], terminated: true })
  });
  assert.equal(outcome.cloaks[0]?.shieldsMatched, true);
  assert.equal(captured.network[0].shields.blocked, false);
  assert.equal(captured.network[0].shields.shouldBlockAggressive, false);
  assert.equal(captured.network[0].domain, "pixel.shop.example");
});

test("a disconnected browser cannot turn a swallowed phase error into a normal result", async () => {
  let connected = true;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => connected });
  const life = createArmLifecycleV3({ browser: browser as unknown as Browser }, 20_000, () => {});
  await assert.rejects(life.run(async () => {
    connected = false;
    browser.emit("disconnected");
    return "navigation-error";
  }, () => "partial", []), { name: "BrowserDisconnectedError" });
  assert.equal(browser.listenerCount("disconnected"), 0);
});

test("aborting a pending CNAME query records the cutoff without reporting a DNS failure", async () => {
  const { request, results } = await fixture();
  request("one", "https://pixel.shop.example/");
  const stop = new AbortController();
  const pending = runCnameProbeV3(results(), "shop.example", {
    signal: stop.signal, registrableDomain: partyKey, resolveCnameChain: () => new Promise(() => {})
  });
  stop.abort();
  const outcome = await pending;
  assert.equal(outcome.omittedCandidateCount, 1);
  assert.equal(outcome.failedLookups, 0);
  assert.equal(outcome.timedOut, true);
});

test("redirect rollback applies the committed domain and checks the initiating document", async () => {
  const { cdp, collector, sources, request, results } = await fixture();
  request("one", "https://shop.example/old");
  request("one", "https://never.example/", true);
  collector.updateFirstPartyHost("landed.example");
  cdp.emit("Network.loadingFailed", { requestId: "one", errorText: "net::ERR_NAME_NOT_RESOLVED" });
  const [prior] = results();
  assert.equal(prior.domain, "shop.example");
  assert.equal(prior.thirdParty, true);
  assert.deepEqual(sources, ["https://frame.example/page"]);
});

test("a dropped URL cannot lend its response or custom method to a previous request", async () => {
  const { cdp, collector, request, results } = await fixture();
  const oversized = "https://test.example/" + "z".repeat(MAX_CAPTURE_URL_CHARS);
  request("one", "https://shop.example/old", false, "PRIVATE_METHOD");
  request("one", oversized, true);
  cdp.emit("Network.responseReceived", { requestId: "one", response: { status: 200 } });
  request("two", oversized);
  cdp.emit("Network.webSocketCreated", { requestId: "socket", url: oversized.replace("https:", "wss:") });
  const rows = results();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 302);
  assert.equal(rows[0].method, "OTHER");
  assert.equal(collector.getOmittedRequestCount(), 2);
  assert.equal(collector.getOmittedWebSocketCount(), 1);
});

test("redirect limits withhold completeness for both recorded hops and decoded traffic", async () => {
  const { collector, request, results } = await fixture();
  collector.setPhase("active-input");
  for (let index = 0; index < 26; index++) {
    for (let i = 0; i <= 20; i++) request(String(index), "https://tracker.example/" + i, i > 0);
  }
  assert.equal(results()[0].redirectChain.length, 20);
  assert.equal(collector.getOmittedRequestCount(), 0);
  assert.equal(collector.getOmittedRedirectKeystrokeHopCount(), 20);
  assert.equal(collector.hasIncompleteBeaconPayload(), true);
  request("0", "https://tracker.example/21", true);
  assert.equal(collector.getOmittedRequestCount(), 1);
});

test("subdocument matching uses the committed parent at navigation time and keeps it across redirects", async () => {
  const { cdp, collector, queries } = await fixture();
  const document = (frameId: string, requestId: string, documentURL: string, redirect = false) =>
    cdp.emit("Network.requestWillBeSent", {
      requestId, frameId, documentURL, type: "Document", ...(frameId !== "child" ? { initiator: { type: "parser" } } : {}), request: { url: documentURL, method: "GET" },
      ...(redirect ? { redirectResponse: { status: 302, url: "https://outer.example/ad" } } : {})
    });
  const commit = (id: string, url: string, parentId?: string) =>
    cdp.emit("Page.frameNavigated", { frame: { id, parentId, url, loaderId: id + "-loader", securityOrigin: new URL(url).origin } });
  document("main", "m", "https://shop.example/");
  commit("main", "https://shop.example/");
  cdp.emit("Page.frameAttached", { frameId: "outer", parentFrameId: "main" });
  document("outer", "o", "https://outer.example/start");
  commit("outer", "https://outer.example/start", "main");
  cdp.emit("Page.frameAttached", { frameId: "child", parentFrameId: "outer" });
  document("child", "c", "https://outer.example/ad");
  document("child", "c", "https://landing.example/end", true);
  commit("child", "https://landing.example/end", "outer");
  cdp.emit("Network.requestWillBeSent", {
    requestId: "in-frame", frameId: "child", documentURL: "https://landing.example/end",
    type: "Image", request: { url: "https://assets.example/img", method: "GET" }
  });
  cdp.emit("Page.frameDetached", { frameId: "outer", reason: "remove" });
  queries.length = 0;
  collector.buildNetworkRequests("https://shop.example/");
  assert.deepEqual(queries.filter(q => q[2] === "subdocument"), [
    ["https://outer.example/start", "https://shop.example/", "subdocument", "GET"],
    ["https://landing.example/end", "https://outer.example/start", "subdocument", "GET"]
  ]);
  assert.equal(queries.find(q => q[0] === "https://assets.example/img")?.[1], "https://landing.example/end");
});

test("one-use Shields evidence stays with its URL, method and worker or page, even when the route precedes CDP", async () => {
  const { cdp, collector } = await fixture();
  const url = "https://static.example/item";
  const worker = (name: string, id: string, extra: Record<string, unknown>) =>
    collector.handleWorkerNetworkEvent("sw", "service", "Network." + name, { requestId: id, ...extra });
  const request = { url, method: "GET" };
  const abort = { errorText: "net::ERR_BLOCKED_BY_CLIENT.Inspector", blockedReason: "inspector" };
  const marker = collector.localResponseMarker(url, "GET", true);
  assert.ok(marker);
  const response = { status: 200, headers: { "x-sbl-local-response": marker } };
  cdp.emit("Network.requestWillBeSent", { requestId: "same", request, type: "Fetch" });
  collector.markRouteBlocked(url, "GET", true);
  cdp.emit("Network.responseReceived", { requestId: "same", response });
  worker("requestWillBeSent", "dns", { request, type: "Fetch" });
  worker("loadingFailed", "dns", { errorText: "net::ERR_NAME_NOT_RESOLVED" });
  worker("requestWillBeSent", "same", { request, type: "Fetch" });
  worker("loadingFailed", "same", abort);
  for (const [id, req] of [
    ["other", { ...request, url: url + "-other" }], ["post", { ...request, method: "POST" }],
    ["intended", request], ["reused", request]
  ] as const) {
    worker("requestWillBeSent", id, { request: req, type: "Fetch" });
    worker("responseReceived", id, { response });
  }
  const rows = collector.buildNetworkRequests("https://shop.example/");
  assert.deepEqual(rows.map(r => [r.status, r.shields.blocked]), [
    [200, false], [null, true], [200, false], [200, false], [null, true], [200, false]
  ]);
  assert.equal(JSON.stringify(rows).includes(marker), false);
});

test("a pending request cannot spend same-URL route evidence before the actual abort", async () => {
  for (const failure of ["net::ERR_NAME_NOT_RESOLVED", "net::ERR_CONNECTION_REFUSED"]) {
    const { cdp, collector, request, results } = await fixture();
    const url = "https://cdn.example/shared";
    request("first", url);
    // The route for the second request can beat its own CDP notification.
    collector.markRouteBlocked(url, "GET");
    cdp.emit("Network.loadingFailed", { requestId: "first", errorText: failure });
    assert.equal(collector.snapshotNetworkEvidence("https://shop.example/", false).unresolvedRoute, true);
    request("second", url);
    cdp.emit("Network.loadingFailed", { requestId: "second", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
    assert.equal(collector.snapshotNetworkEvidence("https://shop.example/", false).unresolvedRoute, false);
    request("third", url);
    cdp.emit("Network.responseReceived", { requestId: "third", response: { status: 200, headers: {} } });
    assert.deepEqual(results().map(row => [row.id, row.status, row.shields.blocked]),
      [[2, null, true], [3, 200, false]], failure);
  }
});

test("a generic third-party ping rule cannot turn an ordinary hosting alias into a tracker", async () => {
  const engine = await getAdblockEngine();
  assert.ok(engine);
  const { cdp, collector } = await fixture(engine);
  const site = "https://shop.example/";
  const host = "metrics.shop.example";
  const target = "static.example-cdn.invalid";
  const hypothetical = checkAdblockDetailed(engine, "https://" + target + "/b", site, "ping", "POST");
  assert.ok(hypothetical.shouldBlockAggressive);
  assert.match(hypothetical.filter ?? "", /^\*?\$/);
  cdp.emit("Network.requestWillBeSent", {
    requestId: "ping", documentURL: site, type: "Ping", request: { url: "https://" + host + "/b", method: "POST" }
  });
  cdp.emit("Network.responseReceived", { requestId: "ping", response: { status: 204, headers: {} } });
  const captured = collector.snapshotNetworkEvidence(site, false);
  assert.equal(captured.network[0]?.resourceType, "ping");
  const follow = async (name: string) => runCnameProbeV3(captured.network, "shop.example", {
    registrableDomain: partyKey, shieldsMatchHost: captured.shieldsMatchHost,
    resolveCnameChain: async () => ({ chain: [name], terminated: true })
  });
  assert.equal(captured.shieldsMatchHost?.(target, host), false);
  assert.deepEqual((await follow(target)).cloaks, []);
  assert.equal((await follow("analytics.google-analytics.com")).cloaks.length, 1);
  await collector.detach();
});

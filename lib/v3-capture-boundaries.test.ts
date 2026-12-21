import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { partyKey } from "./domain-utils";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { createArmLifecycleV3 } from "./v3/scanner/arm-lifecycle";
import { MAX_CAPTURE_URL_CHARS } from "./v3/capture-limits";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

async function fixture() {
  const sources: string[] = [];
  const queries: string[][] = [];
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, cookies: async () => [], newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example",
    shieldsMode: "standard",
    adblockEngine: {
      check: () => false, checkWithMethod: () => false,
      skipCnameForDocument: source => source === "https://except.example/",
      checkDetailed(url, source, type, method) {
        sources.push(source);
        queries.push([url, source, type, method]);
        return JSON.stringify({ shouldBlockAggressive: url === "https://ads.example:444/send?event=1" && method === "POST" });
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

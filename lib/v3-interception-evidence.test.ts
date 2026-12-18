import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { buildSentinelEncodingsV3, detectKeystrokeLeaksV3 } from "./v3/probes/keystroke-probe";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";
import { CdpNetworkV3 } from "./v3/scanner/cdp-network";

const origin = "https://shop.example/";
const first = "https://first.example/g/collect?v=2&en=page_view";
const next = "https://next.example/g/collect?v=2&en=page_view";
const canary = "sblcanary1122334455667788";
const encodings = buildSentinelEncodingsV3(canary);
const request = (url: string) => ({ url, method: "POST", postData: `email=${canary}@example.invalid` });

test("interception depends on the committed client and precise clock, never the recipient", () => {
  const cdp = new EventEmitter();
  const network = new CdpNetworkV3({
    firstPartyHost: "shop.example", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: 0
  }, { getObservedServiceWorkerCount: () => 1, recordInterception() {} }, () => "active-input", new AbortController().signal);
  network.bindEvents(cdp as unknown as CDPSession, () => true);
  cdp.emit("Page.frameNavigated", { frame: { id: "page", loaderId: "a", securityOrigin: "https://shop.example", url: origin } });
  for (const [index, data] of [
    { timestamp: 9.9999 }, { timestamp: 10 }, { timestamp: 10.001 }, { timestamp: 0 },
    { timestamp: 9, loaderId: "stale" }, { timestamp: 9, documentURL: next }, { timestamp: 9, type: "Document" }
  ].entries()) {
    cdp.emit("Network.requestWillBeSent", {
      frameId: "page", loaderId: "a", documentURL: origin, type: "Fetch",
      requestId: String(index), request: request(first), ...data
    });
  }
  const pending = network.unresolvedInterceptions(new Map([["https://shop.example", 10]]));
  assert.deepEqual([...pending], [2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...network.unresolvedInterceptions()], [1, 2, 3, 4, 5, 6, 7]);
  const candidates = network.buildKeystrokeCandidates(pending);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].dispatchUnconfirmed, true);
  assert.equal(detectKeystrokeLeaksV3(encodings, candidates, { typedFrameOrigin: origin }).length, 0);

  // The first hop preceded the worker, but the redirect target did not.
  cdp.emit("Network.requestWillBeSent", {
    frameId: "page", loaderId: "a", documentURL: origin, type: "Fetch",
    requestId: "0", request: request(next), timestamp: 11, redirectResponse: { status: 307 }
  });
  cdp.emit("Page.frameDetached", { frameId: "page" });
  const afterRedirect = network.unresolvedInterceptions(new Map([["https://shop.example", 10]]));
  assert.equal(afterRedirect.has(1), true);
  assert.deepEqual(network.buildNetworkRequests(origin, afterRedirect).map(row => row.url), [first]);
});

async function fixture(t: TestContext) {
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { workers: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  t.after(() => collector.detach());
  collector.setPhase("active-input");
  const post = (requestId: string, url = first) =>
    cdp.emit("Network.requestWillBeSent", { requestId, type: "Fetch", request: request(url) });
  const redirect = (fromServiceWorker: boolean) => cdp.emit("Network.requestWillBeSent", {
    requestId: "post", type: "Fetch", request: request(next), redirectHasExtraInfo: !fromServiceWorker,
    redirectResponse: { status: 307, fromServiceWorker }
  });
  const snapshot = () => collector.snapshotNetworkEvidence(origin, true);
  return { cdp, collector, post, redirect, snapshot };
}

function assertRecipients(capture: ReturnType<CdpSessionCollectorV3["snapshotNetworkEvidence"]>, ...urls: string[]) {
  const hosts = urls.map(url => new URL(url).hostname).sort();
  assert.deepEqual(capture.beaconInputs.map(row => row.url).sort(), [...urls].sort());
  const beacons = summarizeBeaconEventsV3(capture.beaconInputs);
  assert.deepEqual(beacons.map(row => [row.endpointHost, row.requests]).sort(), hosts.map(host => [host, 1]));
  assert.deepEqual(capture.keystrokeCandidates.map(row => row.url).sort(), [...urls].sort());
  const leaks = detectKeystrokeLeaksV3(encodings, capture.keystrokeCandidates, { typedFrameOrigin: origin });
  assert.deepEqual(leaks.map(leak => leak.domain).sort(), hosts);
}

test("a service worker target ID arriving before its script can still explain a pending page request", async t => {
  const { cdp, post, snapshot } = await fixture(t);
  cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [{ targetId: "sw" }] });
  post("post");
  const pending = snapshot();
  assert.equal(pending.unresolvedServiceInterception, true);
  assert.deepEqual(pending.network, []);
  assertRecipients(pending);
});

test("a local response witnesses a worker even when its registration has not arrived", async t => {
  const { cdp, post, snapshot } = await fixture(t);
  post("local");
  cdp.emit("Network.responseReceived", { requestId: "local", response: { status: 200, fromServiceWorker: true } });
  assert.equal(snapshot().unresolvedServiceInterception, false);
  post("pending", next);
  const pending = snapshot();
  assert.equal(pending.unresolvedServiceInterception, true);
  assert.deepEqual(pending.network.map(row => [row.url, row.fromServiceWorker]), [[first, true]]);
  assertRecipients(pending);
});

test("a worker-generated redirect contributes no upstream hop or payload", async t => {
  const { cdp, post, redirect, snapshot } = await fixture(t);
  post("post");
  redirect(true);
  const pending = snapshot();
  assert.equal(pending.unresolvedServiceInterception, true);
  assert.deepEqual(pending.network, []);
  assertRecipients(pending);
  cdp.emit("Network.responseReceived", { requestId: "post", response: { status: 200 } });
  const received = snapshot();
  assert.equal(received.unresolvedServiceInterception, false);
  assert.deepEqual(received.network.map(row => [row.url, row.redirectChain]), [[next, []]]);
  assertRecipients(received, next);
});

test("a pending redirect preserves only the contacted hop until the final reply arrives", async t => {
  const { cdp, collector, post, redirect, snapshot } = await fixture(t);
  cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [{ scriptURL: origin + "sw.js", targetId: "sw" }] });
  post("post");
  redirect(false);
  // Chromium can deliver both metadata events from the 307 after the next request starts.
  cdp.emit("Network.requestWillBeSentExtraInfo", { requestId: "post", headers: {} });
  cdp.emit("Network.responseReceivedExtraInfo", { requestId: "post", statusCode: 307, headers: {} });
  const pending = snapshot();
  const frozen = structuredClone(pending);
  assert.equal(pending.unresolvedServiceInterception, true);
  assert.deepEqual(pending.network.map(r => [r.url, r.method, r.status, r.redirectChain]), [[first, "POST", 307, []]]);
  assert.deepEqual(collector.buildAttemptedFailedRequests(), []);
  assertRecipients(pending, first);

  cdp.emit("Network.responseReceived", { requestId: "post", response: { status: 204 } });
  const received = snapshot();
  assert.equal(received.unresolvedServiceInterception, false);
  assert.deepEqual(received.network.map(r => [r.url, r.method, r.status, r.redirectChain]), [[next, "POST", 204, [first]]]);
  assertRecipients(received, first, next);
  assert.deepEqual(pending, frozen);
});

test("a service worker's own send remains distinct from a pending page request with the same ID and URL", async t => {
  const { cdp, collector, post, snapshot } = await fixture(t);
  cdp.emit("ServiceWorker.workerVersionUpdated", { versions: [{ scriptURL: origin + "sw.js" }] });
  post("post");
  collector.handleWorkerNetworkEvent("session", "service", "Network.requestWillBeSent", {
    requestId: "post", type: "Fetch", request: request(first)
  });
  const pending = snapshot();
  assert.deepEqual(pending.network.map(r => [r.initiator?.workerType, r.status]), [["service", null]]);
  assert.equal(pending.keystrokeCandidates[0].dispatchUnconfirmed, true);
  collector.handleWorkerNetworkEvent("session", "service", "Network.responseReceived", {
    requestId: "post", response: { status: 200 }
  });
  const sent = snapshot();
  assert.equal(sent.unresolvedServiceInterception, true);
  assert.deepEqual(sent.network.map(r => [r.initiator?.workerType, r.status]), [["service", 200]]);
  assertRecipients(sent, first);
});

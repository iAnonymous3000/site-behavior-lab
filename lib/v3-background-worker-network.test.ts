import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { BrowserContext } from "playwright";
import type { DevtoolsChannel, DevtoolsEvent } from "./devtools-worker-channel";
import { BackgroundWorkerNetworkV3 } from "./v3/scanner/background-worker-network";
import { MAX_TRANSIENT_BODY_CHARS, type CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

const script = "https://shop.example/sw.js";
const endpoint = "https://vendor.example/event";
const target = { type: "service_worker", browserContextId: "scan", targetId: "sw", url: script };
const registration = { scriptUrl: script, scope: "https://shop.example/", domain: "shop.example", state: "activated", interceptedRequests: 0 };
const empty = { serviceWorkerTargetIds: new Set<string>(), serviceWorkerLaunches: 0, serviceWorkersObserved: 0, serviceWorkers: [] };
const observed = {
  serviceWorkerTargetIds: new Set([target.targetId]), serviceWorkerLaunches: 1,
  serviceWorkersObserved: 3, serviceWorkers: [registration]
};
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function channel(reply: DevtoolsChannel["send"] = async () => ({})) {
  const events = new EventEmitter();
  const sent: Parameters<DevtoolsChannel["send"]>[] = [];
  const transport: DevtoolsChannel = {
    send(...args) { sent.push(args); return reply(...args); },
    onEvent(handler) { events.on("event", handler); },
    onClose(handler) { events.once("close", handler); },
    close() { events.emit("close"); }
  };
  const emit = (method: string, params: DevtoolsEvent["params"], sessionId?: string) =>
    events.emit("event", { method, params, sessionId });
  return { transport, sent, emit };
}

async function fixture(pageReply?: DevtoolsChannel["send"], discoveryReply?: DevtoolsChannel["send"]) {
  const page = channel(pageReply);
  const discovery = channel(discoveryReply);
  const context = new EventEmitter();
  const captured: Parameters<CdpSessionCollectorV3["handleWorkerNetworkEvent"]>[] = [];
  const observer = new BackgroundWorkerNetworkV3(page.transport, discovery.transport, context as unknown as BrowserContext,
    "scan", { handleWorkerNetworkEvent(...args) { captured.push(args); } });
  await observer.start();
  const witness = (url: string, method = "GET", owner: string | null = script) => context.emit("request", {
    url: () => url, method: () => method, serviceWorker: () => owner && { url: () => owner }
  });
  const request = (requestId: string, url = script, type = "Script", method = "GET") =>
    page.emit("Network.requestWillBeSent", { requestId, type, request: { method, url } }, "service-session");
  const attach = (waitingForDebugger = true) => {
    discovery.emit("Target.targetCreated", { targetInfo: target });
    page.emit("Target.attachedToTarget", { targetInfo: target, sessionId: "service-session", waitingForDebugger });
  };
  const bootstrap = () => { witness(script); request(target.targetId); };
  return { observer, page, discovery, context, captured, witness, request, attach, bootstrap };
}

test("Playwright independently verifies every send, including repeats, without adding report rows", async () => {
  const f = await fixture();
  f.attach();
  f.bootstrap();
  await settle();
  f.witness(endpoint, "GET", null); // An ordinary page request.
  assert.equal(f.observer.hasGap(observed), false);
  f.witness(endpoint, "POST");
  f.witness(endpoint, "POST");
  f.request("first", endpoint, "Fetch", "POST");
  assert.equal(f.observer.hasGap(observed), true);
  f.request("second", endpoint, "Fetch", "POST");
  assert.equal(f.observer.hasGap(observed), false);
  assert.deepEqual(f.captured.map(([session, kind, method, params]) => [session, kind, method, params.requestId]),
    ["sw", "first", "second"].map(id => ["service-session", "service", "Network.requestWillBeSent", id]));
  f.request("third", endpoint, "Fetch", "POST");
  assert.equal(f.observer.hasGap(observed), true);
  f.witness(endpoint, "GET");
  assert.equal(f.observer.hasGap(observed), true);
  f.witness(endpoint, "POST");
  f.request("fourth", endpoint, "Fetch");
  assert.equal(f.observer.hasGap(observed), false);
  f.witness(endpoint, "GET", "https://shop.example/other.js");
  f.request("fifth", endpoint, "Fetch");
  assert.equal(f.observer.hasGap(observed), true);
});

test("neither a registration nor discovery alone establishes worker capture", async () => {
  const f = await fixture();
  assert.equal(f.observer.hasGap(empty), false);
  assert.equal(f.observer.hasGap({ ...empty, serviceWorkersObserved: 1, serviceWorkers: [registration] }), true);
  f.discovery.emit("Target.targetInfoChanged", { targetInfo: target });
  assert.equal(f.observer.hasGap(empty), true);
  f.attach();
  await settle();
  assert.equal(f.observer.hasGap(observed), true); // Neither channel saw the script request.
  f.bootstrap();
  assert.equal(f.observer.hasGap(observed), false);
  for (const mismatch of [
    { serviceWorkerLaunches: 2 }, { serviceWorkerTargetIds: new Set(["another"]) }, { serviceWorkers: [] },
    { serviceWorkers: [{ ...registration, scriptUrl: "https://shop.example/other.js" }] }
  ]) assert.equal(f.observer.hasGap({ ...observed, ...mismatch }), true);
});

test("matching request counts require a script GET with the worker's target ID and resource type", async () => {
  for (const [id, url, type, method] of [
    ["another", script, "Script", "GET"], ["sw", script, "Fetch", "GET"],
    ["sw", endpoint, "Script", "GET"], ["sw", script, "Script", "POST"]
  ]) {
    const f = await fixture();
    f.attach();
    f.witness(url, method);
    f.request(id, url, type, method);
    await settle();
    assert.equal(f.observer.hasGap(observed), true);
  }
});

for (const setup of ["Network.enable", "Network.setCacheDisabled"]) {
  test(`both setup commands are queued before resume, but pending or failed ${setup} cannot certify capture`, async () => {
    for (const reject of [false, true]) {
      const pending = Promise.withResolvers<Record<string, unknown>>();
      const f = await fixture(method => method === setup ? pending.promise : Promise.resolve({}));
      f.attach();
      assert.deepEqual(f.page.sent, [
        ["Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }, "service-session"],
        ["Network.setCacheDisabled", { cacheDisabled: true }, "service-session"]
      ]);
      f.bootstrap();
      await settle();
      assert.equal(f.observer.hasGap(observed), true);
      if (reject) pending.reject(new Error("setup rejected"));
      else pending.resolve({});
      await settle();
      assert.equal(f.observer.hasGap(observed), reject);
      assert.equal(f.observer.hasCacheDisableFailure(), reject && setup === "Network.setCacheDisabled");
    }
  });
}

test("an already running or detached worker leaves a gap and detached sessions cannot add evidence", async () => {
  for (const held of [true, false]) {
    const f = await fixture();
    f.attach(held);
    f.bootstrap();
    await settle();
    assert.equal(f.observer.hasGap(observed), !held);
    f.page.emit("Target.detachedFromTarget", { sessionId: "service-session" });
    f.request("late", endpoint, "Fetch");
    assert.equal(f.captured.length, 1);
    assert.equal(f.observer.hasGap(observed), true);
  }
});

test("foreign contexts cannot enable capture or contribute service or shared requests", async () => {
  const f = await fixture(undefined, async () => ({ sessionId: "shared-session" }));
  for (const type of ["service_worker", "shared_worker"]) {
    const targetInfo = { ...target, type, browserContextId: "another-scan" };
    f.discovery.emit("Target.targetCreated", { targetInfo });
    f.page.emit("Target.attachedToTarget", { targetInfo, sessionId: "service-session", waitingForDebugger: true });
  }
  await settle();
  f.request("foreign");
  f.discovery.emit("Network.responseReceived", {}, "shared-session");
  assert.deepEqual(f.captured, []);
  assert.deepEqual(f.page.sent, []);
  assert.deepEqual(f.discovery.sent.map(([method]) => method), ["Target.setDiscoverTargets"]);
  assert.equal(f.observer.hasGap(empty), false);

  const targetInfo = { ...target, type: "shared_worker" };
  f.discovery.emit("Target.targetCreated", { targetInfo });
  f.discovery.emit("Target.targetInfoChanged", { targetInfo });
  await settle();
  assert.equal(f.discovery.sent.filter(([method]) => method === "Target.attachToTarget").length, 1);
  f.discovery.emit("Network.responseReceived", {}, "shared-session");
  f.discovery.emit("Target.detachedFromTarget", { sessionId: "shared-session" });
  f.discovery.emit("Network.loadingFinished", {}, "shared-session");
  assert.deepEqual(f.captured, [["shared-session", "shared", "Network.responseReceived", {}, f.discovery.transport]]);
  assert.equal(f.observer.hasGap(empty), true);
});

test("closing removes the request listener and ignores late events and pending shared attachments", async () => {
  const pending = Promise.withResolvers<Record<string, unknown>>();
  const f = await fixture(undefined, method => method === "Target.attachToTarget" ? pending.promise : Promise.resolve({}));
  f.attach();
  f.discovery.emit("Target.targetCreated", { targetInfo: { ...target, type: "shared_worker", targetId: "shared" } });
  assert.equal(f.context.listenerCount("request"), 1);
  f.observer.close();
  f.observer.close();
  assert.equal(f.context.listenerCount("request"), 0);
  pending.resolve({ sessionId: "late-shared" });
  await settle();
  f.request("late");
  f.discovery.emit("Network.responseReceived", {}, "late-shared");
  assert.deepEqual(f.captured, []);
  assert.deepEqual(f.discovery.sent.map(([method]) => method), ["Target.setDiscoverTargets", "Target.attachToTarget"]);
});

test("loss of either background channel is observable even before a worker appears", async () => {
  for (const channel of ["page", "discovery"] as const) {
    const f = await fixture();
    assert.equal(f.observer.isChannelLost(), false);
    f[channel].transport.close();
    assert.equal(f.observer.isChannelLost(), true);
  }
});

test("only reconciled worker startups have a usable time for each origin", async () => {
  const f = await fixture();
  const workers = [target, { ...target, url: script + "?second", targetId: "second" }];
  const snapshot = {
    ...observed, serviceWorkerLaunches: 2,
    serviceWorkerTargetIds: new Set(workers.map(w => w.targetId)),
    serviceWorkers: workers.map(w => ({ ...registration, scriptUrl: w.url }))
  };
  for (const w of workers) {
    f.discovery.emit("Target.targetCreated", { targetInfo: w });
    f.page.emit("Target.attachedToTarget", { targetInfo: w, sessionId: w.targetId, waitingForDebugger: true });
    f.page.emit("Network.requestWillBeSent", {
      requestId: w.targetId, type: "Script", timestamp: w === target ? 8 : 7.9999,
      request: { method: "GET", url: w.url }
    }, w.targetId);
    f.witness(w.url, "GET", w.url);
  }
  assert.equal(f.observer.verifiedStarts(snapshot), undefined);
  await settle();
  assert.deepEqual(f.observer.verifiedStarts(snapshot), new Map([["https://shop.example", 7.9999]]));
  f.witness(endpoint);
  assert.equal(f.observer.verifiedStarts(snapshot), undefined);
  f.discovery.transport.close();
  assert.equal(f.observer.verifiedStarts(snapshot), undefined);
});

test("discovery, attachment or an owned request can witness a worker before registration", async () => {
  for (const signal of ["discovery", "attach", "request"]) {
    const f = await fixture();
    assert.equal(f.observer.sawServiceWorker(), false);
    if (signal === "request") f.witness(script);
    if (signal === "discovery") f.discovery.emit("Target.targetCreated", { targetInfo: target });
    if (signal === "attach") f.page.emit("Target.attachedToTarget", {
      targetInfo: target, sessionId: "service-session", waitingForDebugger: true
    });
    assert.equal(f.observer.sawServiceWorker(), true);
    assert.equal(f.observer.hasGap(empty), true);
    assert.equal(f.observer.verifiedStarts(empty), undefined);
  }
});

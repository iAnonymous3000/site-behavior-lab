import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import * as devtools from "./devtools-worker-channel";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";
import { establishWorkerRealmSessionV3 } from "./v3/scanner/run-arm";
import { waitForScanOperationV3 } from "./v3/scanner/wait-for-operation";

const turn = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(block?: string) {
  const controller = new AbortController();
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const calls: string[] = [];
  const step = async (method: string) => {
    calls.push(method);
    if (method === block) {
      entered.resolve();
      await pending.promise;
    }
  };
  const cdp = Object.assign(new EventEmitter(), {
    async send(method: string) {
      await step(method);
      return { targetInfo: { targetId: "page", browserContextId: "scan" } };
    },
    detach: () => step("detach")
  });
  const page = Object.assign(new EventEmitter(), { workers: () => [] }) as unknown as Page & EventEmitter;
  const context = Object.assign(new EventEmitter(), {
    serviceWorkers: () => [],
    async newCDPSession() {
      await step("newCDPSession");
      return cdp;
    }
  }) as unknown as BrowserContext & EventEmitter;
  const collector = new CdpSessionCollectorV3({
    page, context, firstPartyHost: "example.test", startedAtEpochMs: 0, shieldsMode: "off", adblockEngine: null
  });
  const establish = () => establishWorkerRealmSessionV3(context, page, 1, [], collector, controller.signal);
  return { controller, collector, cdp, page, context, calls, entered, pending, establish };
}

for (const stage of ["newCDPSession", "Network.enable", "Performance.getMetrics", "detach"]) {
  test(`CDP cancellation releases a stalled ${stage} and ignores late telemetry`, async () => {
    const { controller, collector, cdp, page, context, calls, entered, pending } = fixture(stage);
    const attaching = collector.attach(controller.signal);
    if (stage === "detach") assert.equal(await attaching, true);
    else await entered.promise;
    controller.abort();
    assert.equal(await attaching, stage === "detach");
    await collector.detach();
    pending.resolve();
    await turn();
    assert.equal(calls.filter(method => method === "detach").length, 1);
    if (stage === "newCDPSession") assert.deepEqual(calls, ["newCDPSession", "detach"]);
    if (stage === "Network.enable") assert.ok(!calls.includes("Performance.getMetrics"));
    cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "one" } });
    const event = { requestId: "late", request: { url: "https://example.test/" } };
    cdp.emit("Network.requestWillBeSent", event);
    collector.handleWorkerNetworkEvent("worker", "dedicated", "Network.requestWillBeSent", event);
    assert.equal(collector.getRecordedRequestCount(), 0);
    assert.equal(collector.topLevelDocumentCount(), null);
    assert.equal(getEventListeners(page, "worker").length, 0);
    assert.equal(getEventListeners(context, "serviceworker").length, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });
}

test("an interrupted cookie read preserves earlier storage without trying a fallback after close", async () => {
  const { controller, collector, page, context, calls, entered, pending } = fixture();
  Object.assign(page, {
    url: () => "https://example.test/",
    frames: () => [{
      url: page.url,
      evaluate: async () => ({
        fp: { events: [], droppedEvents: 0 },
        local: [{ key: "observed", bytes: 4 }], session: [], localOk: true, sessionOk: true
      })
    }]
  });
  Object.assign(context, { cookies: async (url?: string) => {
    if (url) return [];
    calls.push("cookies");
    entered.resolve();
    await pending.promise;
    return [];
  } });
  assert.ok(await collector.attach(controller.signal));
  const reading = collector.collectStorageCookiesAndTelemetry(controller.signal);
  await entered.promise;
  controller.abort();
  const partial = await reading;
  pending.reject(new Error("target closed"));
  await turn();
  assert.deepEqual(partial.storage.map(item => item.keyOrStore), ["observed"]);
  assert.equal(partial.cookieReadSucceeded, false);
  assert.equal(calls.filter(method => method === "cookies").length, 1);
  assert.ok(!calls.includes("Storage.getCookies"), "a page-target read could select a different cookie jar");
});

test("an aborted visit observes a late failure and a failed late cleanup", async () => {
  const controller = new AbortController();
  controller.abort();
  const late = Promise.withResolvers<void>();
  await assert.rejects(waitForScanOperationV3(late.promise, controller.signal), controller.signal.reason);
  late.reject(new Error("late failure"));
  let cleanups = 0;
  const fail = () => { cleanups++; throw new Error("already closed"); };
  for (const close of [fail, async () => fail()]) {
    await assert.rejects(waitForScanOperationV3(Promise.resolve(), controller.signal, close), controller.signal.reason);
  }
  await turn();
  assert.equal(cleanups, 2);
});

for (const stage of ["newCDPSession", "Target.getTargetInfo"]) {
  test(`the worker target lookup gives up a stalled ${stage} and detaches exactly once`, async () => {
    const { controller, calls, entered, pending, establish } = fixture(stage);
    const result = establish();
    await entered.promise;
    controller.abort();
    await assert.rejects(result, controller.signal.reason);
    pending.resolve();
    await turn();
    assert.deepEqual(calls, stage === "newCDPSession"
      ? ["newCDPSession", "detach"]
      : ["newCDPSession", "Target.getTargetInfo", "detach"]);
  });
}

test("cancellation closes the connecting worker socket and removes its handlers", async t => {
  const globals = globalThis as unknown as { WebSocket: unknown };
  const original = globals.WebSocket;
  t.after(() => { globals.WebSocket = original; });
  let closed = 0;
  globals.WebSocket = class {
    onopen: unknown;
    onerror: unknown;
    close() {
      assert.equal(this.onopen, null);
      assert.equal(this.onerror, null);
      closed++;
    }
  };
  const controller = new AbortController();
  const result = devtools.openDevtoolsBrowserChannel("ws://127.0.0.1:1", { signal: controller.signal });
  controller.abort();
  await assert.rejects(result, controller.signal.reason);
  assert.equal(closed, 1);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

for (const stage of ["failed discovery", "pending discovery", "pending socket", "pending page"]) {
  test(`worker setup releases its channels after ${stage}`, async t => {
    const { controller, entered, pending, establish } = fixture();
    const closes = [0, 0];
    const commands: string[][] = [[], []];
    let opened = 0;
    t.mock.method(devtools, "devtoolsBrowserWebSocketUrl", async () => "ws://127.0.0.1:1");
    t.mock.method(devtools, "openDevtoolsBrowserChannel", async (): Promise<devtools.DevtoolsChannel> => {
      const i = opened++;
      if (i === 1 && stage === "pending socket") {
        entered.resolve();
        await pending.promise;
      }
      return {
        onEvent() {},
        onClose() {},
        close() { closes[i]++; },
        async send(method) {
          commands[i].push(method);
          if (i === 1 && stage === "failed discovery") throw new Error("service worker discovery failed");
          if ((i === 1 && stage === "pending discovery") ||
              (i === 0 && method === "Target.attachToTarget" && stage === "pending page")) {
            entered.resolve();
            await pending.promise;
          }
          return { sessionId: "page-session" };
        }
      };
    });
    const result = establish();
    if (stage === "failed discovery") {
      const { session, serviceWorkerObserver } = await result;
      assert.equal(serviceWorkerObserver, null);
      assert.deepEqual(closes, [0, 1]);
      session.close();
    } else {
      await entered.promise;
      controller.abort();
      await assert.rejects(result, controller.signal.reason);
      pending.resolve();
      await turn();
    }
    assert.deepEqual(closes, stage === "pending page" ? [1, 0] : [1, 1]);
    if (stage === "pending page") assert.ok(!commands[0].includes("Target.setAutoAttach"));
    if (stage === "pending socket") assert.deepEqual(commands[1], []);
  });
}

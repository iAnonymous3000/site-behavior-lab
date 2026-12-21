import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

const names = { local: ["early"], session: ["tab"] };

async function fixture(pageEnabled = true) {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<typeof names>();
  let reads = 0;
  const cdp = Object.assign(new EventEmitter(), {
    async send(method: string) {
      if (method === "Page.enable" && !pageEnabled) throw new Error("Page domain unavailable");
      return {};
    },
    async detach() {}
  });
  const frame = {
    url: () => "https://storage.example/",
    isDetached: () => false,
    parentFrame: () => null,
    evaluate(_script: unknown, telemetryKey?: unknown) {
      if (typeof telemetryKey === "object") {
        return Promise.resolve({
          fp: { events: [], droppedEvents: 0 },
          local: [{ key: "early", bytes: 1 }],
          session: [{ key: "tab", bytes: 1 }],
          localOk: true,
          sessionOk: true
        });
      }
      if (++reads > 1) return Promise.resolve(names);
      started.resolve();
      return response.promise;
    }
  };
  const collector = new CdpSessionCollectorV3({
    page: {
      workers: () => [],
      on() {},
      frames: () => [frame],
      mainFrame: () => frame,
      url: frame.url,
      isClosed: () => false
    } as unknown as Page,
    context: {
      on() {},
      serviceWorkers: () => [],
      newCDPSession: async () => cdp,
      cookies: async () => []
    } as unknown as BrowserContext,
    firstPartyHost: "storage.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  const commit = (loaderId: string) =>
    cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId, url: frame.url() } });
  assert.equal(collector.topLevelDocumentCount(), null);
  assert.equal(await collector.attach(), true);
  assert.equal(collector.topLevelDocumentCount(), pageEnabled ? 0 : null);
  commit("first");
  async function checkFirstObservation(expected: "passive-load" | "scroll-interaction") {
    assert.equal(reads, 1, "the passive snapshot must never be retried");
    collector.setPhase("scroll-interaction");
    await collector.snapshotPhaseState();
    collector.setPhase("active-input");
    const { storage } = await collector.collectStorageCookiesAndTelemetry();
    assert.deepEqual(storage.map(s => [s.area, s.phase]), [["localStorage", expected], ["sessionStorage", expected]]);
  }
  return { collector, started, response, checkFirstObservation, cdp, commit };
}

test("scroll metrics require consistent CSS coordinates from the same top-level document", async () => {
  const { collector, cdp, commit } = await fixture();
  const css = {
    cssContentSize: { height: 1200 },
    cssLayoutViewport: { clientHeight: 800, pageY: 400 }
  };
  cdp.send = async method => {
    assert.equal(method, "Page.getLayoutMetrics");
    return { ...css, contentSize: { height: 2400 }, layoutViewport: { clientHeight: 1600, pageY: 800 } };
  };
  assert.deepEqual(await collector.readScrollMetrics(), { height: 1200, viewport: 800, top: 400 });
  for (const invalid of [{}, { ...css, cssContentSize: { height: NaN } },
    { ...css, cssLayoutViewport: { clientHeight: 0, pageY: 0 } },
    { ...css, cssLayoutViewport: { clientHeight: 800, pageY: 401 } }]) {
    cdp.send = async () => invalid;
    assert.equal(await collector.readScrollMetrics(), null);
  }
  cdp.send = async () => { throw new Error("session closed"); };
  assert.equal(await collector.readScrollMetrics(), null);
  cdp.send = async () => { commit("reload"); return css; };
  assert.equal(await collector.readScrollMetrics(), null);
});

test("scroll metrics have a bounded wait when the renderer does not reply", async t => {
  const { collector, cdp } = await fixture();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  cdp.send = () => new Promise(() => {});
  const reading = collector.readScrollMetrics();
  t.mock.timers.tick(1_000);
  assert.equal(await reading, null);
});

test("navigation clears even a completed storage snapshot when the frame and URL are unchanged", async () => {
  const { commit, collector, response, checkFirstObservation } = await fixture();
  response.resolve(names);
  await collector.snapshotPhaseState();
  commit("reload");
  await checkFirstObservation("scroll-interaction");
});

for (const event of ["still loading", "navigation", "phase change", "abort", "detach", "close", "rejection", "unverified"]) {
  test(`storage reply after the 1.2 second wait during passive load, ${event}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { commit, cdp, collector, started, response, checkFirstObservation } = await fixture(event !== "unverified");
    const controller = new AbortController();
    const snapshot = collector.snapshotPhaseState(() => !controller.signal.aborted);
    await started.promise;
    t.mock.timers.tick(1_200);
    await snapshot;

    if (event === "navigation") commit("reload");
    if (event === "phase change") collector.setPhase("consent-choice");
    if (event === "abort") controller.abort();
    if (event === "detach") await collector.detach();
    if (event === "close") cdp.emit("close");
    if (event === "rejection") response.reject(new Error("Frame lost"));
    else response.resolve(names);
    await new Promise(resolve => setImmediate(resolve));
    await checkFirstObservation(event === "still loading" ? "passive-load" : "scroll-interaction");
  });
}

test("only committed top-level documents count, with status from the matching frame and loader", async () => {
  const { collector, commit, cdp } = await fixture();
  const respond = (frameId: string, loaderId: string, status: number) => {
    cdp.emit("Network.responseReceived", { type: "Document", frameId, loaderId, response: { status } });
  };
  respond("main", "first", 200);
  cdp.emit("Page.navigatedWithinDocument", { frameId: "main", url: "https://storage.example/#anchor" });
  cdp.emit("Page.frameNavigated", { frame: { id: "sub", parentId: "main", loaderId: "child" } });
  respond("sub", "first", 503);
  assert.equal(collector.topLevelDocumentCount(), 1);
  assert.equal(collector.topLevelDocumentStatus(), 200);

  cdp.emit("Network.requestWillBeSent", { type: "Document", frameId: "main", loaderId: "second" });
  respond("main", "second", 404);
  assert.equal(collector.topLevelDocumentStatus(), null);
  commit("second");
  assert.equal(collector.topLevelDocumentCount(), 2);
  assert.equal(collector.topLevelDocumentStatus(), 404);

  commit("third");
  respond("main", "second", 302);
  respond("sub", "third", 201);
  assert.equal(collector.topLevelDocumentStatus(), null);
  respond("main", "third", 204);
  assert.equal(collector.topLevelDocumentStatus(), 204);
  cdp.emit("close");
  assert.equal(collector.topLevelDocumentCount(), null);
  assert.equal(collector.topLevelDocumentStatus(), null);
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

test("a redirected visit keeps acquisition order, realm identity and first observation phases", async t => {
  const reads: string[] = [];
  const pageUrl = "https://destination.test/";
  const telemetry = (realm: string, droppedEvents: number) => ({
    events: [{ api: "getImageData", realm, scriptDomain: null, detail: { cid: 1 } }],
    droppedEvents
  });
  const frame = {
    url: () => pageUrl,
    parentFrame: () => null,
    isDetached: () => false,
    async evaluate(_script: unknown, key?: unknown) {
      if (typeof key !== "object") return { local: ["early"], session: [] };
      reads.push("frame");
      return {
        local: [{ key: "early", bytes: 4 }], session: [], localOk: true, sessionOk: true,
        fp: telemetry("main", 1)
      };
    }
  };
  const worker = (realm: string) => ({
    async evaluate(script: unknown) {
      if (typeof script === "string") return;
      reads.push(realm);
      return telemetry(realm, 2);
    }
  });
  const dedicated = worker("dedicated-worker");
  const service = worker("service-worker");
  const cdp = Object.assign(new EventEmitter(), {
    async send(method: string) {
      if (method === "IndexedDB.requestDatabaseNames") {
        reads.push("indexedDB");
        return { databaseNames: ["items"] };
      }
      if (method === "CacheStorage.requestCacheNames") {
        reads.push("cacheStorage");
        return { caches: [{ cacheName: "assets" }] };
      }
      return {};
    },
    async detach() {}
  });
  const page = Object.assign(new EventEmitter(), {
    url: frame.url, isClosed: () => false,
    frames: () => [frame], mainFrame: () => frame, workers: () => [dedicated]
  });
  const context = Object.assign(new EventEmitter(), {
    newCDPSession: async () => cdp,
    serviceWorkers: () => [service],
    async cookies() {
      reads.push("cookies");
      return [{ name: "visited", domain: "destination.test", path: "/", value: "private" }];
    }
  });
  const collector = new CdpSessionCollectorV3({
    page: page as unknown as Page, context: context as unknown as BrowserContext,
    firstPartyHost: "initial.test", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: 0
  });
  t.after(() => collector.detach());
  assert.equal(await collector.attach(), true);
  page.emit("worker", dedicated);
  context.emit("serviceworker", service);
  assert.equal(collector.getObservedWorkerCount(), 2);
  cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "one", url: pageUrl } });
  await collector.snapshotPhaseState();
  collector.updateFirstPartyHost("destination.test");
  collector.setPhase("active-input");
  reads.length = 0;

  const result = await collector.collectStorageCookiesAndTelemetry();
  assert.deepEqual(reads.slice(0, 6), ["frame", "dedicated-worker", "service-worker", "indexedDB", "cacheStorage", "cookies"]);
  assert.deepEqual(result.fingerprintEvents.map(event => event.detail?.ctx), ["frame:0", "worker:0", "worker:1"]);
  assert.equal(result.droppedFingerprintEvents, 5);
  assert.deepEqual(result.storage.map(item => [item.area, item.phase, item.thirdParty]), [
    ["localStorage", "passive-load", false],
    ["indexedDB", "active-input", false],
    ["cacheStorage", "active-input", false]
  ]);
  assert.deepEqual(result.cookies.map(cookie => [cookie.name, cookie.phase, cookie.thirdParty]), [
    ["visited", "passive-load", false]
  ]);
  assert.equal("value" in result.cookies[0], false);
  assert.deepEqual(await collector.collectStorageCookiesAndTelemetry(), result);
  for (const url of ["about:blank", "chrome-error://chromewebdata/"]) {
    cdp.emit("Page.frameNavigated", { frame: { id: "child", parentId: "main", url: "https://frame.test/" } });
    cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: url, url } });
    assert.equal(collector.lastWebDestination(), pageUrl);
  }
  assert.equal(collector.topLevelDocumentCount(), 3);
});

test("a late cookie read cannot label a new phase or start a stale frame snapshot", async () => {
  const jar = [{ domain: "example.test", name: "visit", path: "/", value: "private" }];
  const pending = Promise.withResolvers<typeof jar>();
  let frameReads = 0;
  const collector = new CdpSessionCollectorV3({
    page: {
      url: () => "https://example.test/",
      workers: () => [],
      frames() { frameReads++; return []; }
    } as unknown as Page,
    context: {
      cookies: () => pending.promise,
      serviceWorkers: () => []
    } as unknown as BrowserContext,
    firstPartyHost: "example.test", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: 0
  });
  const passive = collector.snapshotPhaseState();
  collector.setPhase("active-input");
  pending.resolve(jar);
  await passive;
  assert.equal(frameReads, 0);
  const collected = await collector.collectStorageCookiesAndTelemetry();
  assert.deepEqual(collected.cookies.map(cookie => cookie.phase), ["active-input"]);
});

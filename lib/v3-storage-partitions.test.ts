import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { chromium, type CDPSession, type Frame } from "playwright";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";
import { CdpStorageV3 } from "./v3/scanner/cdp-storage";
import type { CdpReadSourceV3 } from "./v3/scanner/cdp-read";
import { partitionedStorageProfileV3 } from "./v3/scanner/chromium-profile";
import { resolveStorageProbeCoverageV3 } from "./v3/scanner/probe-coverage";
import { findPolicyLinkV3 } from "./v3/scanner/policy-phase";
import { buildFingerprintInitScriptV3 } from "./v3/probes/fingerprint-probe";
import { fingerprintObserverInitScript } from "./fingerprint-observer";
import { readFingerprint } from "./v3/online/capture";
import { readFrameBatch } from "./frame-reads";

test("an embedded site and a nested same-origin document retain their own storage inventories", async t => {
  const server = http.createServer((req, res) => {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const frames = req.url === "/" ? `<iframe src="http://localhost:${address.port}/third"></iframe><iframe src="/same#x"></iframe>`
      : req.url === "/third" ? `<iframe src="http://127.0.0.1:${address.port}/nested"></iframe>` : "";
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><body>${frames}<script>
      if (location.pathname === "/") localStorage.setItem("repeated", "private-one");
      window.stored = (async () => {
        const name = location.pathname === "/third" ? "embedded" : "repeated";
        const db = indexedDB.open(name);
        await new Promise((resolve, reject) => {
          db.onsuccess = () => { db.result.close(); resolve(); };
          db.onerror = () => reject(db.error);
        });
        await caches.open(name);
        await caches.open(location.pathname);
        return true;
      })();
    </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const profile = partitionedStorageProfileV3();
  const browser = await chromium.launch({
    ...profile, args: [...profile.args, "--site-per-process", "--enable-automation"]
  });
  t.after(() => browser.close());
  const diagnostic = await browser.newBrowserCDPSession();
  const switches = (await diagnostic.send("Browser.getBrowserCommandLine")).arguments;
  await diagnostic.detach();
  assert.deepEqual(switches.filter(s => s.startsWith("--disable-features=")), profile.args);
  assert.ok(!switches.join(" ").includes("ThirdPartyStoragePartitioning"));

  const page = await browser.newPage();
  const collector = new CdpSessionCollectorV3({
    page, context: page.context(), firstPartyHost: "127.0.0.1", shieldsMode: "off",
    adblockEngine: null, startedAtEpochMs: Date.now()
  });
  t.after(() => collector.detach());
  assert.ok(await collector.attach());
  await page.goto(`http://127.0.0.1:${address.port}/`);
  assert.equal(page.frames().length, 4);
  for (const frame of page.frames()) assert.equal(await frame.evaluate("window.stored"), true);
  const nested = page.frames().find(f => f.url().endsWith("/nested"))!;
  assert.equal(await nested.evaluate(() => localStorage.getItem("repeated")), null);
  await collector.snapshotPhaseState();
  collector.setPhase("active-input");
  await nested.evaluate(() => localStorage.setItem("repeated", "private-two"));
  const { storage, storageCoverage, omittedStorage } = await collector.collectStorageCookiesAndTelemetry();
  assert.deepEqual(resolveStorageProbeCoverageV3({ storageCoverage, omittedStorage, deadlineExceeded: false }), { status: "complete" });
  for (const area of ["indexedDB", "cacheStorage"] as const) {
    assert.deepEqual(storageCoverage[area], { attempted: 3, succeeded: 3, failed: 0 });
    const items = storage.filter(item => item.area === area);
    assert.equal(items.filter(item => item.keyOrStore === "repeated").length, 2);
    assert.equal(items.filter(item => item.keyOrStore === "embedded" && item.thirdParty).length, 1);
    assert.ok(items.every(item => item.valueBytes === null && item.phase === "active-input"));
  }
  for (const path of ["/", "/same", "/third", "/nested"]) {
    assert.ok(storage.some(item => item.area === "cacheStorage" && item.keyOrStore === path));
  }
  assert.deepEqual(storage.filter(item => item.area === "localStorage" && item.keyOrStore === "repeated")
    .map(item => item.phase).sort(), ["active-input", "passive-load"]);
  assert.doesNotMatch(JSON.stringify(storage), /private-(one|two)|storageKey|\^0http|\^31/);
  await page.evaluate(() => {
    localStorage.setItem("eyJ".repeat(10_000), "unread");
    sessionStorage.setItem("x_".repeat(10_000), "unread");
  });
  const limited = await collector.collectStorageCookiesAndTelemetry();
  assert.equal(limited.omittedStorage, 2);
  assert.equal(limited.storage.length, storage.length);
  assert.equal(resolveStorageProbeCoverageV3({ ...limited, deadlineExceeded: false }).status, "partial");
});

test("an inaccessible embedded target cannot turn a first-party zero into a complete inventory", async () => {
  const main = { url: () => "https://site.example/", parentFrame: () => null };
  const child = { url: () => "https://embed.example/", parentFrame: () => main };
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<CDPSession>();
  const closed = Promise.withResolvers<void>();
  const source = {
    context: { newCDPSession(frame: Frame) {
      assert.equal(frame, child);
      entered.resolve();
      return pending.promise;
    } },
    page: { frames: () => [main, child], mainFrame: () => main },
    firstPartyReg: "site.example", currentPhase: "passive-load",
    cdp: { async send(method: string, params?: object) {
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "one", url: main.url(), securityOrigin: "https://site.example" } } };
      }
      if (method === "Storage.getStorageKey") throw new Error("older browser");
      if (method === "Storage.getStorageKeyForFrame") return { storageKey: main.url() };
      assert.deepEqual(params, { storageKey: main.url() });
      return method === "IndexedDB.requestDatabaseNames" ? { databaseNames: [] } : { caches: [] };
    } }
  } as unknown as CdpReadSourceV3;
  const read = new CdpStorageV3(source).startRead();
  await read.readFrames([]);
  const controller = new AbortController();
  const inventory = read.readInventories(controller.signal);
  await entered.promise;
  controller.abort();
  await inventory;
  pending.resolve({ detach: async () => closed.resolve() } as CDPSession);
  await closed.promise;
  for (const area of ["indexedDB", "cacheStorage"] as const) {
    assert.deepEqual(read.storageCoverage[area], { attempted: 2, succeeded: 1, failed: 1 });
  }
  assert.equal(resolveStorageProbeCoverageV3({ ...read, deadlineExceeded: false }).status, "partial");
});

test("a sandboxed duplicate of a readable host has no storage partition and still runs scripts", { timeout: 25_000 }, async t => {
  const browser = await chromium.launch(partitionedStorageProfileV3());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = "https://example.org";
  await page.route("**/*", r => r.fulfill({ contentType: "text/html", body: r.request().url() === origin + "/"
    ? '<iframe src="/child" sandbox="allow-scripts"></iframe><iframe src="/child"></iframe>'
    : '<script>window.ran=true;localStorage.setItem("key", "local-only")</script>' }));
  const collector = new CdpSessionCollectorV3({ page, context: page.context(), firstPartyHost: "example.org",
    shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now() });
  t.after(() => collector.detach());
  assert.ok(await collector.attach());
  await page.goto(origin);
  assert.deepEqual(await Promise.all(page.frames().slice(1).map(f => f.evaluate("window.ran"))), [true, true]);
  assert.deepEqual((await Promise.all(page.frames().slice(1).map(f => f.evaluate("self.origin")))).sort(), [origin, "null"]);
  const { storage, storageCoverage } = await collector.collectStorageCookiesAndTelemetry();
  for (const [area, stats] of Object.entries(storageCoverage)) {
    assert.equal(stats.failed, 0, area + " " + JSON.stringify(stats));
    assert.ok(stats.succeeded > 0);
  }
  assert.equal(storageCoverage.localStorage.attempted, 2);
  assert.ok(storage.some(item => item.keyOrStore === "key"));
  assert.doesNotMatch(JSON.stringify(storage), /local-only/);
});

test("a frame's claim of opacity alone cannot suppress failed storage reads", async () => {
  const frame = {
    url: () => "https://example.org/",
    evaluate: async () => ({ local: [], session: [], localOk: false, sessionOk: false, opaque: true }),
    isDetached: () => false
  };
  const source = { cdp: null, page: { frames: () => [frame] }, firstPartyReg: "example.org" } as unknown as CdpReadSourceV3;
  const read = new CdpStorageV3(source).startRead();
  await read.readFrames([]);
  await read.readInventories();
  assert.ok(Object.values(read.storageCoverage).every(stats => stats.failed === 1));
});

test("a frame pass bounds stalled reads without changing order or admitting late results", async () => {
  const later = Promise.withResolvers<number>();
  const values = await readFrameBatch([0,1,2,3], async n => {
    if (n === 1) return later.promise;
    if (n === 2) throw new Error();
    return n;
  }, 40);
  later.resolve(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(values, [0,null,null,3]);
});

test("uncommitted lazy frames share one read budget and do not hide later evidence", { timeout: 20_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(fingerprintObserverInitScript, "example.org");
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body:
    route.request().url().endsWith("/ready") ? '<a href="/privacy">Privacy policy</a><script>sessionStorage.setItem("later","synthetic")</script>' :
    '<iframe loading="lazy" style="display:none" src="/lazy"></iframe>'.repeat(5) + '<iframe src="/ready"></iframe>' }));
  await page.goto("https://example.org/");
  assert.equal(page.frames().length, 7);
  const read = new CdpStorageV3({ page, firstPartyReg: "example.org" } as CdpReadSourceV3).startRead();
  const start = performance.now();
  const [fingerprint, policy] = await Promise.all([readFingerprint(page),
    findPolicyLinkV3(page, "example.org"), read.readFrames([])]);
  assert.ok(performance.now() - start < 9_000);
  assert.equal(fingerprint?.limited, true);
  assert.equal(fingerprint?.readable, 2);
  assert.ok(policy.selected);
  assert.equal(read.unreadableFingerprintFrames, 5);
  assert.ok(read.storage.some(item => item.keyOrStore === "later"));
});

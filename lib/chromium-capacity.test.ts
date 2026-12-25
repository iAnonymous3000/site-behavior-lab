import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { chromium, type Browser } from "playwright";
import { launchWithinCapacity } from "./chromium-capacity";
import { browserForRendering, discardPdfBrowser, memoizedRenderBrowserForTests, reservePdfRender } from "./local-pdf-browser";
import { renderReportPdf } from "./report-pdf";
import { ReportPdfBusyError } from "./report-pdf-unavailable";
import { renderHtmlToPdfLocallyV3 } from "./v3/pdf/browser-rendering-pdf";
import { getV3RuntimeContext, resetV3RuntimeContextForTests } from "./v3/runtime/store-context";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

function reload<T>(id: string): T {
  delete require.cache[require.resolve(id)];
  return require(id) as T;
}

test("independent server chunks share browser reservations until failure or disconnect", async () => {
  const other = reload<typeof import("./chromium-capacity")>("./chromium-capacity");
  const pending = Promise.withResolvers<Browser>();
  const first = launchWithinCapacity(() => pending.promise);
  const opened: EventEmitter[] = [];
  const launch = async () => {
    const events = new EventEmitter();
    opened.push(events);
    return Object.assign(events, { isConnected: () => true }) as unknown as Browser;
  };
  await launchWithinCapacity(launch);
  await other.launchWithinCapacity(launch);
  await assert.rejects(other.launchWithinCapacity(launch), { status: 503 });
  assert.equal(opened.length, 2);
  pending.reject(Error("cancelled launch"));
  await assert.rejects(first, /cancelled launch/);
  await launchWithinCapacity(launch);
  opened[0].emit("disconnected");
  await other.launchWithinCapacity(launch);
  opened[0].emit("disconnected");
  await assert.rejects(launchWithinCapacity(launch), { status: 503 });
  for (const events of opened) events.emit("disconnected");
});

test("PDF routes and repeated evaluations share one slot and the same per-client ceilings", async () => {
  const release = await reservePdfRender();
  const other = reload<typeof import("./local-pdf-browser")>("./local-pdf-browser");
  const next = other.reservePdfRender();
  try {
    await assert.rejects(renderReportPdf("20260101-" + "a".repeat(32)), ReportPdfBusyError);
    await assert.rejects(renderHtmlToPdfLocallyV3("fixture"), ReportPdfBusyError);
    await assert.rejects(other.reservePdfRender(), ReportPdfBusyError);
  } finally {
    release();
    (await next)();
  }
  const a = reload<typeof import("./scan-limits")>("./scan-limits");
  const b = reload<typeof a>("./scan-limits");
  for (let i = 0; i < a.REPORT_PDF_RATE_LIMIT_MAX; i++) a.assertReportPdfRateLimit("one");
  for (let i = 0; i < a.REPORT_READ_RATE_LIMIT_MAX; i++) a.assertReportReadRateLimit("one");
  assert.throws(() => b.assertReportPdfRateLimit("one"), { status: 429 });
  assert.throws(() => b.assertReportReadRateLimit("one"), { status: 429 });
  b.assertReportReadRateLimit("two");
  b.resetScanLimitStateForTests();
});

test("a PDF release hands off once, ahead of a later reader in another server chunk", async () => {
  const other = reload<typeof import("./local-pdf-browser")>("./local-pdf-browser");
  const first = await reservePdfRender();
  const second = other.reservePdfRender();
  first();
  const third = reservePdfRender();
  first();
  const releaseSecond = await second;
  try {
    await assert.rejects(other.reservePdfRender(), ReportPdfBusyError);
  } finally {
    releaseSecond();
    (await third)();
  }
});

test("a PDF waiter times out in five seconds and cannot take a subsequent release", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = await reservePdfRender();
  const expired = reservePdfRender();
  t.mock.timers.tick(4_999);
  await assert.rejects(reservePdfRender(), ReportPdfBusyError);
  t.mock.timers.tick(1);
  await assert.rejects(expired, ReportPdfBusyError);
  const replacement = reservePdfRender();
  first();
  (await replacement)();

  // A slow event loop can deliver a release before the overdue timer fires.
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const active = await reservePdfRender();
  const late = reservePdfRender();
  now = 5_001;
  active();
  await assert.rejects(late, ReportPdfBusyError);
  (await reservePdfRender())();
});

test("aborted PDF waiters give up their place without freeing or taking the active render", async () => {
  const first = await reservePdfRender();
  const abort = new AbortController();
  const waiting = reservePdfRender(abort.signal);
  abort.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(reservePdfRender(abort.signal), { name: "AbortError" });
  const replacement = reservePdfRender();
  await assert.rejects(reservePdfRender(), ReportPdfBusyError);
  first();
  (await replacement)();
});

test("independently loaded route modules open one index and one maintenance owner", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "v3-routes-"));
  t.after(async () => {
    await resetV3RuntimeContextForTests();
    await rm(dir, { recursive: true, force: true });
  });
  const other = reload<typeof import("./v3/runtime/store-context")>("./v3/runtime/store-context");
  const env = { SITE_BEHAVIOR_LAB_V3_DATA_DIR: dir, SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none" };
  const [a, b] = await Promise.all([getV3RuntimeContext(env), other.getV3RuntimeContext(env)]);
  assert.equal(a, b);
});

function fakeBrowser() {
  let connected = true;
  const emitter = new EventEmitter();
  let closes = 0;
  const browser = Object.assign(emitter, {
    isConnected: () => connected,
    close: async () => {
      closes++;
      connected = false;
      emitter.emit("disconnected");
    }
  }) as unknown as Browser;
  return { browser, closes: () => closes };
}

test("only an idle PDF browser can yield a slot and its replacement must wait for disconnection", async t => {
  const pdf = fakeBrowser();
  const peers = [fakeBrowser(), fakeBrowser(), fakeBrowser()];
  const close = pdf.browser.close.bind(pdf.browser);
  const closing = Promise.withResolvers<void>();
  const permit = Promise.withResolvers<void>();
  t.mock.method(pdf.browser, "close", async () => {
    closing.resolve();
    await permit.promise;
    await close();
  });
  t.mock.method(chromium, "launch", async () => pdf.browser);
  const release = await reservePdfRender();
  t.after(async () => {
    release();
    permit.resolve();
    discardPdfBrowser();
    await close();
    await Promise.all(peers.map(p => p.browser.close()));
  });
  assert.equal(await browserForRendering(), pdf.browser);
  for (const p of peers.slice(0, 2)) await launchWithinCapacity(async () => p.browser);
  let launched = 0;
  const third = () => launchWithinCapacity(async () => { launched++; return peers[2].browser; });
  await assert.rejects(third(), { status: 503 });
  assert.equal(memoizedRenderBrowserForTests(), pdf.browser);
  release();
  const acquired = third();
  await Promise.race([closing.promise, acquired]);
  assert.equal(launched, 0);
  assert.equal(memoizedRenderBrowserForTests(), null);
  await assert.rejects(third(), { status: 503 });
  permit.resolve();
  assert.equal(await acquired, peers[2].browser);
  assert.equal(launched, 1);
  assert.equal(pdf.closes(), 1);
});

test("a disconnected launch is never memoized for PDF reuse", async t => {
  const stale = fakeBrowser();
  await stale.browser.close();
  const next = fakeBrowser();
  let calls = 0;
  t.mock.method(chromium, "launch", async () => (++calls === 1 ? stale : next).browser);
  t.after(() => discardPdfBrowser());
  await assert.rejects(browserForRendering(), { status: 503 });
  assert.equal(memoizedRenderBrowserForTests(), null);
  assert.equal(await browserForRendering(), next.browser);
  assert.equal(calls, 2);
});

test("stalled launches release reservations and late successes close without releasing a replacement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Array.from({ length: 3 }, () => Promise.withResolvers<Browser>());
  const attempts = pending.map(p => launchWithinCapacity(() => p.promise));
  const settled = Promise.allSettled(attempts);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(31_000);
  await new Promise(resolve => setImmediate(resolve));
  const late = pending.map(() => fakeBrowser());
  const fresh = pending.map(() => fakeBrowser());
  t.after(async () => {
    pending.forEach((p, i) => p.resolve(late[i].browser));
    await settled;
    await Promise.all([...late, ...fresh].map(p => p.browser.close()));
  });
  for (const p of fresh) await launchWithinCapacity(async () => p.browser);
  pending.forEach((p, i) => p.resolve(late[i].browser));
  for (const result of await settled) {
    assert.ok(result.status === "rejected" && result.reason.status === 503);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(late.map(b => b.closes()), [1, 1, 1]);
  await assert.rejects(launchWithinCapacity(async () => fakeBrowser().browser), { status: 503 });
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Browser } from "playwright";
import { launchWithinCapacity } from "./chromium-capacity";
import { reservePdfRender } from "./local-pdf-browser";
import { renderReportPdf } from "./report-pdf";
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
  const release = reservePdfRender();
  try {
    await assert.rejects(renderReportPdf("20260101-" + "a".repeat(32)), /busy/);
    await assert.rejects(renderHtmlToPdfLocallyV3("fixture"), /busy/);
    assert.throws(reload<typeof import("./local-pdf-browser")>("./local-pdf-browser").reservePdfRender, /busy/);
  } finally {
    release();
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

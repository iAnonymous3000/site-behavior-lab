import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { isReportLiveV3 } from "./v3/report-expiry";
import { loadServableReportV3, persistFreshReportV3, reportResponseCacheControlV3 } from "./v3/runtime/store-context";
import { V3ShareCapacityError } from "./v3/share-retention";
import { createFsBlobStoreV3, expiringRetentionBlobKeyV3, reportBlobKeyV3, reportPdfBlobKeyV3 } from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

const now = "2026-12-16T00:00:00.000Z";
const future = "2026-12-15T20:00:00-08:00";
const past = "2026-12-16T04:30:00+05:30";
const report = (n: number) => makeSyntheticReportV3({
  reportId: `20261215-${String(n).padStart(32, "0")}`,
  scannedAt: "2026-12-15T12:00:00.000Z"
});

async function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const dir = await mkdtemp(path.join(tmpdir(), "v3-expiry-"));
  const file = path.join(dir, "reports.sqlite");
  const { store, close } = await openNodeSqliteReportIndex(file);
  const empty = await openNodeSqliteReportIndex(":memory:");
  const db = new DatabaseSync(file);
  t.after(async () => {
    db.close();
    close();
    empty.close();
    await rm(dir, { recursive: true, force: true });
  });
  const ctx = { reportIndex: store, blobStore: createFsBlobStoreV3(dir), seedDir: null };
  // Simulate previously stored rows, bypassing normalization at write time.
  async function legacy(n: number, expiresAt: string, visibility: "public" | "corpus" = "public") {
    const item = report(n);
    // Expiring historical corpus rows use the share namespace. Permanent
    // digest keys must never be a target of expiration.
    await persistFreshReportV3(ctx, item, { visibility, expiresAt: visibility === "corpus" ? now : null });
    db.prepare("UPDATE reports SET expires_at = ? WHERE report_id = ?").run(expiresAt, item.reportId);
    await ctx.blobStore.putJson(expiringRetentionBlobKeyV3(item.reportId), JSON.stringify({ reportId: item.reportId, expiresAt }));
    return item.reportId;
  }
  return { ctx, store, legacy, fallback: { ...ctx, reportIndex: empty.store } };
}

test("expiry writes normalize offsets in both durable records and reject invalid values before touching storage", async t => {
  const { ctx, store } = await fixture(t);
  const item = report(1);
  const key = expiringRetentionBlobKeyV3(item.reportId);
  await persistFreshReportV3(ctx, item, { visibility: "public", expiresAt: future });
  const canonical = "2026-12-16T04:00:00.000Z";
  assert.equal((await store.getReportMeta(item.reportId))?.expiresAt, canonical);
  const lease = await ctx.blobStore.getJson(key);
  assert.equal(JSON.parse(lease!).expiresAt, canonical);
  const meta = { r2Key: reportBlobKeyV3(item.reportId), visibility: "public" as const };
  await store.indexReport(item, { ...meta, expiresAt: future });
  for (const expiresAt of ["", "junk", "2026-02-29T00:00:00Z", "2026-12-16T12:00:00"]) {
    await assert.rejects(persistFreshReportV3(ctx, item, { ...meta, expiresAt }), /Invalid report expiry/);
    await assert.rejects(store.indexReport(item, { ...meta, expiresAt }), /Invalid report expiry/);
  }
  assert.equal((await store.getReportMeta(item.reportId))?.expiresAt, canonical);
  assert.equal(await ctx.blobStore.getJson(key), lease);
  assert.ok(await loadServableReportV3(ctx, item.reportId));
});

test("legacy offsets agree across indexed reads, missing rows, public queries, share reservation and blob cleanup", async t => {
  const { ctx, fallback, store, legacy } = await fixture(t);
  const live = await legacy(1, future);
  const expired = await legacy(2, past);
  const atDeadline = await legacy(3, "2026-12-16T00:00:00Z");
  for (const reader of [ctx, fallback]) {
    assert.ok(await loadServableReportV3(reader, live));
    assert.equal(await loadServableReportV3(reader, expired), null);
    assert.equal(await loadServableReportV3(reader, atDeadline), null);
  }
  const offsetNow = "2026-12-15T16:00:00-08:00";
  assert.deepEqual((await store.queryCorpus({ latestPerSite: false }, offsetNow)).items.map(r => r.reportId), [live]);
  assert.deepEqual((await store.getSiteHistory("shop.example")).map(r => r.reportId), [live]);
  assert.equal(await store.countSiteHistory("shop.example"), 1);
  assert.equal((await store.getCorpusOverviewStats()).totalReports, 1);
  assert.equal(await store.hasShareCapacity(1), false);
  assert.equal(await store.hasShareCapacity(2), true);
  await assert.rejects(persistFreshReportV3(ctx, report(4), {
    visibility: "unlisted", expiresAt: future, maxCount: 1
  }), V3ShareCapacityError);
  assert.equal(await store.pruneExpiredReports(ctx.blobStore, offsetNow), 2);
  assert.ok(await ctx.blobStore.getJson(reportBlobKeyV3(live)));
  for (const id of [expired, atDeadline]) {
    assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(id)), null);
    assert.equal(await store.getReportMeta(id), null);
  }
});

test("malformed deadlines block access but cannot authorize deletion or affect permanent reports", async t => {
  const { ctx, fallback, store, legacy } = await fixture(t);
  await persistFreshReportV3(ctx, report(1), { visibility: "public" });
  const bad = ["", "now", "2026-02-30T00:00:00Z", "9999-junk", "0000-01-01T00:00:00+00:01"];
  for (const [i, expiresAt] of bad.entries()) {
    const id = await legacy(i + 2, expiresAt);
    assert.equal(await loadServableReportV3(ctx, id), null);
    assert.equal(await loadServableReportV3(fallback, id), null);
    assert.equal(reportResponseCacheControlV3("public", expiresAt, 60), "private, no-store");
  }
  assert.equal((await store.queryCorpus({ latestPerSite: false })).total, 1);
  assert.equal(await store.hasShareCapacity(1), true);
  assert.equal(await store.pruneExpiredReports(ctx.blobStore, now), 0);
  assert.equal(await fallback.reportIndex.pruneExpiredReports(ctx.blobStore, now), 0);
  for (let n = 1; n <= bad.length + 1; n++) {
    assert.ok(await store.getReportMeta(report(n).reportId));
    assert.ok(await ctx.blobStore.getJson(reportBlobKeyV3(report(n).reportId)));
  }
  assert.ok(await loadServableReportV3(ctx, report(1).reportId));
});

test("metadata cleanup preserves milliseconds and records only expired corpus tombstones", async t => {
  const { ctx, store, legacy } = await fixture(t);
  const deadline = "2026-12-15T16:00:00.001-08:00";
  const live = await legacy(1, deadline, "corpus");
  const expired = await legacy(2, past, "corpus");
  assert.equal(isReportLiveV3(deadline, Date.now()), true);
  assert.equal(await store.pruneExpiredReports(ctx.blobStore, now), 1);
  assert.ok(await store.getReportMeta(live));
  assert.equal(await store.isCorpusReportExpired(expired), true);
  assert.equal((await store.listExpiredCorpusReports()).get(expired), "2026-12-15T23:00:00.000Z");
  assert.equal(await store.pruneExpiredReports(ctx.blobStore, deadline), 1);
  assert.equal(await store.isCorpusReportExpired(live, now), false);
  assert.equal(await store.isCorpusReportExpired(live, deadline), true);
});

test("a private synthetic path is absent from stored records and expiry precedes cleanup", async t => {
  const { ctx, store } = await fixture(t);
  const item = report(28);
  const id = item.reportId;
  const privatePart = "sample-person";
  item.targetUrl = item.finalUrl = item.leadArm.finalUrl = item.leadArm.network[0].url =
    "https://shop.example/people/" + privatePart;
  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  const stored = await persistFreshReportV3(ctx, item, { visibility: "unlisted", expiresAt });
  const blob = reportBlobKeyV3(id), lease = expiringRetentionBlobKeyV3(id);
  const pdfs = [reportPdfBlobKeyV3(stored.report), reportPdfBlobKeyV3(stored.report, "v33")];
  for (const key of pdfs) await ctx.blobStore.putBinary(key, Uint8Array.of(37, 80, 68, 70), "application/pdf");
  const original = await ctx.blobStore.getJson(blob);
  assert.ok(original?.includes("[redacted-token]"));
  assert.ok(!JSON.stringify([original, await store.getReportMeta(id), await ctx.blobStore.getJson(lease),
    await loadServableReportV3(ctx, id)]).includes(privatePart));
  assert.equal(reportResponseCacheControlV3("unlisted", expiresAt, 60), "private, no-store");
  t.mock.timers.setTime(Date.parse(expiresAt) - 1);
  assert.ok(await loadServableReportV3(ctx, id));
  t.mock.timers.setTime(Date.parse(expiresAt));
  assert.equal(await loadServableReportV3(ctx, id), null);
  assert.equal(await ctx.blobStore.getJson(blob), original);
  assert.ok(await store.getReportMeta(id));
  assert.ok(await ctx.blobStore.getJson(lease));
  for (const key of pdfs) assert.ok(await ctx.blobStore.getBinary(key));
  assert.equal(await store.pruneExpiredReports(ctx.blobStore, expiresAt), 1);
  assert.equal(await ctx.blobStore.getJson(blob), null);
  assert.equal(await ctx.blobStore.getJson(lease), null);
  assert.equal(await store.getReportMeta(id), null);
  for (const key of pdfs) assert.equal(await ctx.blobStore.getBinary(key), null);
});

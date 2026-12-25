import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { ReactElement } from "react";
import { ReportPdfUnavailableError } from "./local-pdf-browser";
import { PublicFacingError } from "./public-errors";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule, renderTsxElement } from "./v3-test-render";
import {
  getV3RuntimeContext,
  loadServableReportV3,
  openLocalV3RuntimeContext,
  persistFreshReportV3,
  reportResponseCacheControlV3,
  resetV3RuntimeContextForTests,
  type V3RuntimeContext
} from "./v3/runtime/store-context";
import { resolveV3SharePolicy, V3ShareCapacityError } from "./v3/share-retention";
import {
  createFsBlobStoreV3,
  expiringRetentionBlobKeyV3,
  legacyPdfBlobKeyV3,
  reportBlobKeyV3,
  reportPdfBlobKeyV3
} from "./v3/storage/blob-store";
import { D1ReportIndexStoreV3, openNodeSqliteReportIndex, type SqlExecutorV3 } from "./v3/storage/report-index";

const age = "SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS";
const count = "SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT";
const start = Date.parse("2026-12-12T12:15:00.000Z");
const day = 86_400_000;
const deadline = new Date(start + day).toISOString();

function report(n: number) {
  return makeSyntheticReportV3({
    reportId: `20261212-${n.toString(16).padStart(32, "0")}`,
    scannedAt: new Date(start).toISOString()
  });
}

async function tempEnv(t: TestContext): Promise<NodeJS.ProcessEnv> {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const dir = await mkdtemp(path.join(tmpdir(), "v3-retention-"));
  t.after(async () => {
    await resetV3RuntimeContextForTests();
    await rm(dir, { recursive: true, force: true });
  });
  return { SITE_BEHAVIOR_LAB_V3_DATA_DIR: dir, SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none" };
}

test("v3 retention validates settings independently of the legacy policy and rejects a local cap over shared R2", () => {
  assert.deepEqual(resolveV3SharePolicy({ SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS: "2" }, "sqlite"),
    { maxAgeDays: 7, maxCount: null });
  for (const bad of ["0", "-1", "1.2", "1e2", "2days", "9007199254740992"]) {
    assert.equal(resolveV3SharePolicy({ [age]: bad }, "sqlite"), null);
    assert.equal(resolveV3SharePolicy({ [count]: bad }, "sqlite"), null);
  }
  assert.equal(resolveV3SharePolicy({ [age]: "8" }, "sqlite"), null);
  for (const backend of ["r2", ""]) {
    const r2 = { SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: backend, SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://example.test" };
    assert.deepEqual(resolveV3SharePolicy(r2, "sqlite"), { maxAgeDays: 7, maxCount: null });
    assert.equal(resolveV3SharePolicy({ ...r2, [count]: "1" }, "sqlite"), null);
    assert.deepEqual(resolveV3SharePolicy({ ...r2, [count]: "1", [age]: "1" }, "d1-http"), { maxAgeDays: 1, maxCount: 1 });
  }
});

test("the scan route returns a durable deadline, refuses saves before another visit and honors existing links after restart", async (t) => {
  const env = await tempEnv(t);
  const ctx = await getV3RuntimeContext({ ...env, [age]: "1", [count]: "1" });
  let visits = 0;
  const route = loadTsxModule<{ POST(req: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/scan-limits": {
      MAX_BODY_BYTES: 1024,
      clientKeyFromRequest: () => "test",
      assertRateLimit() {},
      acquireScanSlot: async () => () => {}
    },
    "@/lib/v3/runtime/worker-dispatch": {
      dispatchScanV3: async () => ({ report: report(++visits), backend: "cloudflare-default" })
    },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ctx, maybePruneExpiredV3Reports() {}, persistFreshReportV3
    }
  });
  const post = () => route.POST(new Request("https://example.test/api/v3/scan", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://shop.example/" })
  }));
  const response = await post();
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.expiresAt, deadline);
  const full = await post();
  assert.equal(full.status, 503);
  assert.equal(full.headers.get("cache-control"), "no-store");
  assert.match((await full.json()).error, /saved report limit/);
  assert.equal(visits, 1);

  await resetV3RuntimeContextForTests();
  const reopened = await getV3RuntimeContext({ ...env, [age]: "7", [count]: "1" });
  assert.equal(await reopened.reportIndex.hasShareCapacity(1), false);
  assert.equal((await loadServableReportV3(reopened, saved.reportId))?.expiresAt, deadline);
  const invalid = await getV3RuntimeContext({ ...env, [age]: "0" });
  assert.equal(invalid.sharePolicy, null);
  assert.equal((await loadServableReportV3(invalid, saved.reportId))?.expiresAt, deadline);
  t.mock.timers.tick(day);
  assert.equal(await loadServableReportV3(invalid, saved.reportId), null);
  assert.equal(await invalid.reportIndex.hasShareCapacity(1), true, "capacity returns without waiting for deletion");
});

test("the POST and an empty replacement index agree to the millisecond on the seven-day deadline", async t => {
  const ctx = await getV3RuntimeContext(await tempEnv(t));
  const item = report(14);
  t.mock.timers.tick(12_619);
  const { POST } = loadTsxModule<{ POST(req: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/scan-limits": {
      MAX_BODY_BYTES: 1024, clientKeyFromRequest: () => "test", assertRateLimit() {}, acquireScanSlot: async () => () => {}
    },
    "@/lib/v3/runtime/worker-dispatch": { dispatchScanV3: async () => ({ report: item, backend: "cloudflare-default" }) },
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext: async () => ctx, maybePruneExpiredV3Reports() {}, persistFreshReportV3 }
  });
  const post = () => POST(new Request("https://example.test/api/v3/scan", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: item.targetUrl })
  }));
  const res = await post();
  assert.equal(res.status, 200);
  const wire = await res.json();
  const end = start + 7 * day;
  assert.equal(Date.parse(wire.issuedAt), start + 12_619);
  assert.equal(Date.parse(wire.expiresAt), end);
  const empty = await openNodeSqliteReportIndex(":memory:");
  t.after(empty.close);
  for (const target of [ctx, { ...ctx, reportIndex: empty.store }]) {
    assert.equal((await loadServableReportV3(target, item.reportId, end - 1))?.expiresAt, wire.expiresAt);
    assert.equal(await loadServableReportV3(target, item.reportId, end), null);
  }
  item.reportId = report(15).reportId;
  t.mock.timers.tick(7 * day);
  assert.equal((await post()).status, 500);
  assert.equal(await ctx.reportIndex.getReportMeta(item.reportId), null);
  assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(item.reportId)), null);
});

test("shortening the age does not truncate prior shares or relax a recorded deadline after index loss", async (t) => {
  const env = await tempEnv(t);
  const original = await getV3RuntimeContext(env);
  const previous = report(1);
  const oldExpiry = new Date(start + 7 * day).toISOString();
  await persistFreshReportV3(original, previous, { visibility: "unlisted", expiresAt: oldExpiry });
  const shorter = await getV3RuntimeContext({ ...env, [age]: "1" });
  assert.equal(shorter.sharePolicy?.maxAgeDays, 1);
  assert.equal((await loadServableReportV3(shorter, previous.reportId, start + 2 * day))?.expiresAt, oldExpiry);
  await shorter.reportIndex.deleteReportRows(previous.reportId);
  assert.ok(await loadServableReportV3(shorter, previous.reportId, start + 2 * day));
  assert.equal(await loadServableReportV3(shorter, previous.reportId, start + 7 * day), null);
  const leaseKey = expiringRetentionBlobKeyV3(previous.reportId);
  for (const bad of ["{", "null", JSON.stringify({ reportId: report(2).reportId, expiresAt: oldExpiry })]) {
    await shorter.blobStore.putJson(leaseKey, bad);
    assert.equal(await loadServableReportV3(shorter, previous.reportId), null, "a damaged lease cannot extend a share");
  }
});

test("losing both the index and lease cannot extend a short share or expose a capped save", async (t) => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  for (const maxCount of [null, 1]) {
    const share = report(maxCount === null ? 1 : 2);
    await persistFreshReportV3(ctx, share, { visibility: "unlisted", expiresAt: deadline, maxCount });
    await ctx.reportIndex.deleteReportRows(share.reportId);
    assert.equal(Boolean(await loadServableReportV3(ctx, share.reportId, start)), maxCount === null);
    await ctx.blobStore.delete(expiringRetentionBlobKeyV3(share.reportId));
    assert.ok(await ctx.blobStore.getJson(reportBlobKeyV3(share.reportId)));
    assert.equal(await loadServableReportV3(ctx, share.reportId, start), null);
    assert.equal(await loadServableReportV3(ctx, share.reportId, start + day), null);
  }
});

test("simultaneous saves honor a shared cap without evicting corpus or permanent evidence", async (t) => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  for (const [id, visibility] of [[1, "corpus"], [2, "public"]] as const) {
    await persistFreshReportV3(ctx, report(id), { visibility, expiresAt: null });
  }
  const results = await Promise.allSettled([3, 4, 5].map((id) => persistFreshReportV3(ctx, report(id), {
    visibility: id === 3 ? "public" : "unlisted", expiresAt: deadline, maxCount: 1
  })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  for (const result of results) {
    if (result.status === "rejected") assert.ok(result.reason instanceof V3ShareCapacityError);
  }
  for (const [i, result] of results.entries()) {
    const id = report(i + 3).reportId;
    assert.equal(Boolean(await loadServableReportV3(ctx, id)), result.status === "fulfilled");
    assert.equal(Boolean(await ctx.blobStore.getJson(reportBlobKeyV3(id))), result.status === "fulfilled");
  }
  assert.equal(await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline), 1);
  for (const n of [1, 2]) assert.ok(await loadServableReportV3(ctx, report(n).reportId, start + 10 * day));
});

test("a transactionless D1 reservation counts between its guarded insert and digest commit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const db: SqlExecutorV3 = {
    supportsTransactions: false,
    exec(statement) { sql.exec(statement); },
    async run(statement, args = []) {
      const result = sql.prepare(statement).run(...args as SQLInputValue[]);
      if (statement.startsWith("INSERT OR REPLACE INTO reports") && result.changes === 1) {
        held.resolve();
        await release.promise;
      }
      return { changes: Number(result.changes) };
    },
    all<T>(statement: string, args: readonly unknown[] = []) {
      return sql.prepare(statement).all(...args as SQLInputValue[]) as T[];
    },
    first<T>(statement: string, args: readonly unknown[] = []) {
      return (sql.prepare(statement).get(...args as SQLInputValue[]) ?? null) as T | null;
    }
  };
  const writer = new D1ReportIndexStoreV3(db);
  const peer = new D1ReportIndexStoreV3(db);
  await writer.init();
  const metadata = (n: number) => ({
    visibility: "unlisted" as const, expiresAt: deadline, maxCount: 1, r2Key: reportBlobKeyV3(report(n).reportId)
  });
  const pending = writer.indexReport(report(1), metadata(1));
  try {
    await held.promise;
    assert.equal(await peer.hasShareCapacity(1), false);
    await assert.rejects(peer.indexReport(report(2), metadata(2)), V3ShareCapacityError);
  } finally {
    release.resolve();
    await pending;
  }
  assert.equal(await peer.getReportMeta(report(2).reportId), null);
  assert.ok(await peer.getReportMeta(report(1).reportId));
});

test("unindexed reads require a completed save after a crash or a failed rollback", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(8);
  const key = expiringRetentionBlobKeyV3(item.reportId);
  const duringSave = t.mock.method(ctx.reportIndex, "indexReport", async () => {
    assert.equal(await loadServableReportV3(ctx, item.reportId), null);
    throw new Error("index unavailable");
  });
  const broken = { ...ctx.blobStore, delete: async () => { throw new Error("cleanup unavailable"); } };
  const meta = { visibility: "unlisted" as const, expiresAt: deadline };
  await assert.rejects(persistFreshReportV3({ ...ctx, blobStore: broken }, item, meta), /index unavailable/);
  duringSave.mock.restore();
  assert.ok(await ctx.blobStore.getJson(reportBlobKeyV3(item.reportId)));
  assert.equal(await loadServableReportV3(ctx, item.reportId), null);
  assert.ok(await ctx.blobStore.getJson(key));
  await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline);
  assert.equal(await ctx.blobStore.getJson(key), null);
  assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(item.reportId)), null);
});

test("both readers bind the digest and deadline, preserving old uncapped leases", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(9);
  const key = expiringRetentionBlobKeyV3(item.reportId);
  await persistFreshReportV3(ctx, item, { visibility: "unlisted", expiresAt: deadline });
  const lease = JSON.parse((await ctx.blobStore.getJson(key))!);
  assert.match(lease.commit, /^[a-f0-9]{64}$/);
  for (const indexed of [true, false]) {
    if (!indexed) await ctx.reportIndex.deleteReportRows(item.reportId);
    await ctx.blobStore.putJson(key, JSON.stringify(lease));
    assert.ok(await loadServableReportV3(ctx, item.reportId));
    for (const patch of [{ version: 3 }, { commit: undefined }, { commit: "a".repeat(64) },
      { pending: true }, { expiresAt: new Date(start + 2 * day).toISOString() }]) {
      await ctx.blobStore.putJson(key, JSON.stringify({ ...lease, ...patch }));
      assert.equal(await loadServableReportV3(ctx, item.reportId), null);
    }
  }
  await ctx.blobStore.putJson(key, JSON.stringify({ reportId: item.reportId, expiresAt: deadline }));
  assert.ok(await loadServableReportV3(ctx, item.reportId));
  assert.equal(await loadServableReportV3(ctx, item.reportId, start + day), null);
});

test("a definitely pending recovery write rolls back the blob, lease and index", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(10);
  const key = expiringRetentionBlobKeyV3(item.reportId);
  const blobStore = { ...ctx.blobStore, async putJson(k: string, value: string) {
    if (k === key && JSON.parse(value).commit) throw new Error("final write failure");
    return ctx.blobStore.putJson(k, value);
  } };
  await assert.rejects(persistFreshReportV3({ ...ctx, blobStore }, item, {
    visibility: "unlisted", expiresAt: deadline
  }), /final write failure/);
  assert.equal(await ctx.reportIndex.getReportMeta(item.reportId), null);
  assert.equal(await loadServableReportV3(ctx, item.reportId, start), null);
  assert.equal(await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline), 0);
  assert.equal(await ctx.blobStore.getJson(key), null);
  assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(item.reportId)), null);
});

test("operator shares become discoverable only after a verified completion", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  for (const [i, outcome] of ["pending", "unknown", "committed"].entries()) {
    const item = report(40 + i);
    const key = expiringRetentionBlobKeyV3(item.reportId);
    const blobStore = {
      ...ctx.blobStore,
      async putJson(k: string, value: string) {
        if (k === key && JSON.parse(value).commit) {
          assert.equal((await ctx.reportIndex.queryCorpus()).total, 0);
          assert.equal((await ctx.reportIndex.getSiteHistory(item.canonicalDomain)).length, 0);
          if (outcome === "pending") throw Error("not stored");
          await ctx.blobStore.putJson(k, value);
          throw Error("lost response");
        }
        return ctx.blobStore.putJson(k, value);
      },
      async getJson(k: string) {
        if (outcome === "unknown" && k === key) throw Error("offline");
        return ctx.blobStore.getJson(k);
      }
    };
    const save = persistFreshReportV3({ ...ctx, blobStore }, item, { visibility: "public", expiresAt: deadline });
    if (outcome === "committed") await save;
    else await assert.rejects(save, /not stored|lost response/);
    const expected = outcome === "committed" ? 1 : 0;
    assert.equal((await ctx.reportIndex.queryCorpus()).total, expected);
    assert.equal((await ctx.reportIndex.getSiteHistory(item.canonicalDomain)).length, expected);
    assert.equal(Boolean(await loadServableReportV3(ctx, item.reportId, start)), outcome !== "pending");
  }
});

test("a lost recovery acknowledgement needs an exact readback before returning a link", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  for (const [i, fault] of ["lost", "different", "unavailable"].entries()) {
    const item = report(20 + i);
    const key = expiringRetentionBlobKeyV3(item.reportId);
    const store = ctx.blobStore;
    const blobStore = {
      ...store,
      async putJson(k: string, value: string) {
        await store.putJson(k, value);
        if (k === key && JSON.parse(value).commit) throw new Error("unknown write outcome");
      },
      async getJson(k: string) {
        if (k === key && fault === "unavailable") throw new Error("read failed");
        const value = await store.getJson(k);
        if (k === key && fault === "different") return JSON.stringify({ ...JSON.parse(value!), commit: "a".repeat(64) });
        return value;
      }
    };
    const save = persistFreshReportV3({ ...ctx, blobStore }, item, { visibility: "unlisted", expiresAt: deadline });
    if (fault === "lost") {
      const result = await save;
      assert.equal(result.r2Key, reportBlobKeyV3(item.reportId));
      assert.deepEqual(result.report, item);
      assert.equal(result.reportDigest, (await ctx.reportIndex.getReportMeta(item.reportId))?.reportDigest);
    }
    else await assert.rejects(save, /unknown write outcome/);
    assert.ok(await ctx.reportIndex.getReportMeta(item.reportId));
    await ctx.reportIndex.deleteReportRows(item.reportId);
    assert.ok(await loadServableReportV3(ctx, item.reportId, start + day - 1));
    assert.equal(await loadServableReportV3(ctx, item.reportId, start + day), null);
  }
});

test("a failed rollback leaves a rejected save unreadable even when the cap is removed", async (t) => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const accepted = report(1);
  const rejected = report(2);
  const meta = { visibility: "unlisted" as const, expiresAt: deadline, maxCount: 1 };
  await persistFreshReportV3(ctx, accepted, meta);
  const broken = { ...ctx.blobStore, delete: async () => { throw new Error("cleanup unavailable"); } };
  await assert.rejects(persistFreshReportV3({ ...ctx, blobStore: broken }, rejected, meta), V3ShareCapacityError);
  assert.ok(await ctx.blobStore.getJson(reportBlobKeyV3(rejected.reportId)));
  assert.equal(await loadServableReportV3(ctx, rejected.reportId), null);
  assert.ok(await loadServableReportV3(ctx, accepted.reportId));
  await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline);
  assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(rejected.reportId)), null);
});

type ReportParams = { params: Promise<{ id: string }> };
type ReportRoute = { GET(req: Request, params: ReportParams): Promise<Response> };

test("a share expiring during projection or rendering does not return its content or metadata", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const item = report(1);
  const params = { params: Promise.resolve({ id: item.reportId }) };
  const url = `https://example.test/api/v3/reports/${item.reportId}`;
  let expiredOnRead = false;
  let renders = 0;
  const overrides = {
    "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() {}, assertReportPdfRateLimit() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({}),
      loadServableReportV3: async () => ({
        report: item, visibility: "unlisted", expiresAt: new Date(Date.now() + (expiredOnRead ? 0 : 1)).toISOString()
      }),
      reportResponseCacheControlV3
    },
    "@/lib/v3/public-report": { toPublicScanReportV3() { t.mock.timers.tick(1); return item; } },
    "@/lib/v3/pdf/browser-rendering-pdf": {
      renderReportV3PrintHtml() { t.mock.timers.tick(1); return "<p>print</p>"; },
      async renderReportV3Pdf() {
        renders++;
        t.mock.timers.tick(1);
        return { pdf: Buffer.from("%PDF-rendered"), source: "local-fallback" };
      }
    }
  };
  const json = loadTsxModule<ReportRoute>("app/api/v3/reports/[id]/route.ts", overrides);
  const pdf = loadTsxModule<ReportRoute>("app/api/v3/reports/[id]/pdf/route.ts", overrides);
  const page = loadTsxModule<{
    generateMetadata(params: ReportParams): Promise<{ title: string }>;
    default(params: ReportParams): Promise<ReactElement>;
  }>("app/v3/reports/[id]/page.tsx", overrides);
  for (const [route, suffix] of [[json, ""], [pdf, "/pdf?format=html"], [pdf, "/pdf"]] as const) {
    const response = await route.GET(new Request(url + suffix), params);
    assert.equal(response.status, 404, suffix);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal((await page.generateMetadata(params)).title, "Report not found");
  await assert.rejects(page.default(params), /NEXT_NOT_FOUND/);
  assert.equal(renders, 1);
  expiredOnRead = true;
  assert.equal((await pdf.GET(new Request(url + "/pdf"), params)).status, 404);
  assert.equal(renders, 1, "do not start an expired render");
});

function readers(ctx: V3RuntimeContext, id: string) {
  const overrides = {
    "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() {}, assertReportPdfRateLimit() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ctx, loadServableReportV3, reportResponseCacheControlV3
    }
  };
  const json = loadTsxModule<ReportRoute>("app/api/v3/reports/[id]/route.ts", overrides);
  const pdf = loadTsxModule<ReportRoute>("app/api/v3/reports/[id]/pdf/route.ts", {
    ...overrides,
    "@/lib/v3/pdf/browser-rendering-pdf": {
      renderReportV3PrintHtml: () => "<p>print</p>",
      renderReportV3Pdf: async () => ({ pdf: Buffer.from("%PDF-rendered"), source: "local-fallback" })
    }
  });
  const page = loadTsxModule<{ default(ctx: ReportParams): Promise<ReactElement> }>("app/v3/reports/[id]/page.tsx", overrides);
  const params = { params: Promise.resolve({ id }) };
  const url = `https://example.test/api/v3/reports/${id}`;
  return {
    json: () => json.GET(new Request(url), params),
    pdf: () => pdf.GET(new Request(url + "/pdf"), params),
    print: () => pdf.GET(new Request(url + "/pdf?format=html"), params),
    page: () => page.default(params)
  };
}

test("the saved JSON, page, print HTML and PDF expire together even when deletion fails and the index is lost", async (t) => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(1);
  const id = item.reportId;
  const { r2Key: key } = await persistFreshReportV3(ctx, item, { visibility: "unlisted", expiresAt: deadline });
  const pdfKey = reportPdfBlobKeyV3(item);
  const legacyKey = legacyPdfBlobKeyV3(id);
  for (const pdf of [pdfKey, legacyKey]) await ctx.blobStore.putBinary(pdf, Buffer.from("%PDF-cached"), "application/pdf");
  const read = readers(ctx, id);
  t.mock.timers.tick(day - 1);
  assert.equal((await read.json()).status, 200);
  assert.equal((await read.print()).status, 200);
  assert.equal(await (await read.pdf()).text(), "%PDF-rendered", "a transient share must bypass the persistent PDF cache");
  const html = renderTsxElement(await read.page());
  assert.ok(html.includes("Share link expires") && html.includes(deadline));

  t.mock.timers.tick(1);
  const broken = { ...ctx.blobStore, delete: async (key: string) => {
    if (key === pdfKey) throw new Error("failed PDF cleanup");
    await ctx.blobStore.delete(key);
  } };
  assert.equal(await ctx.reportIndex.pruneExpiredReports(broken, deadline), 0);
  assert.ok(await ctx.blobStore.getBinary(pdfKey));
  assert.ok(await ctx.blobStore.getJson(key));
  assert.ok(await ctx.blobStore.getJson(expiringRetentionBlobKeyV3(id)));
  for (const stage of ["with index", "without index"]) {
    if (stage === "without index") await ctx.reportIndex.deleteReportRows(id);
    for (const get of [read.json, read.print, read.pdf]) {
      const response = await get();
      assert.equal(response.status, 404, stage);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    await assert.rejects(read.page(), /NEXT_NOT_FOUND/);
  }
  assert.equal(await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline), 1);
  assert.equal(await ctx.blobStore.getJson(key), null);
  assert.equal(await ctx.blobStore.getJson(expiringRetentionBlobKeyV3(id)), null);
  for (const pdf of [pdfKey, legacyKey]) assert.equal(await ctx.blobStore.getBinary(pdf), null);
});

for (const side of ["previous", "current"] as const) {
  test(`a watch diff cannot outlive the ${side} share while reading the other report`, async (t) => {
    const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
    t.after(ctx.close);
    const share = report(1);
    const permanent = report(2);
    await persistFreshReportV3(ctx, share, { visibility: "unlisted", expiresAt: deadline });
    const { r2Key: permanentKey } = await persistFreshReportV3(ctx, permanent, { visibility: "corpus" });
    const route = loadTsxModule<{ GET(req: Request): Promise<Response> }>("app/api/v3/watches/diff/route.ts", {
      "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() {} },
      "@/lib/v3/runtime/store-context": { getV3RuntimeContext: async () => ctx, loadServableReportV3 }
    });
    const params = new URLSearchParams({
      previous: side === "previous" ? share.reportId : permanent.reportId,
      current: side === "current" ? share.reportId : permanent.reportId
    });
    const read = () => route.GET(new Request(`https://example.test/api/v3/watches/diff?${params}`));

    t.mock.timers.tick(day - 1);
    const live = await read();
    assert.equal(live.status, 200);
    assert.equal(live.headers.get("cache-control"), "private, no-store");

    const getJson = ctx.blobStore.getJson.bind(ctx.blobStore);
    t.mock.method(ctx.blobStore, "getJson", async (key: string) => {
      const body = await getJson(key);
      if (key === permanentKey) t.mock.timers.tick(1);
      return body;
    });
    const expired = await read();
    assert.equal(Date.now(), Date.parse(deadline));
    assert.equal(expired.status, 404);
    assert.equal(expired.headers.get("cache-control"), "no-store");
    assert.deepEqual(await expired.json(), { ok: false, error: "One or both reports were not found." });
  });
}

test("failed index rollback retains the only recovery lease even when the JSON delete succeeded", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(2);
  t.mock.method(ctx.reportIndex, "indexReport", async () => { throw Error("lost write reply"); });
  t.mock.method(ctx.reportIndex, "deleteReportRows", async () => { throw Error("rollback unavailable"); });
  await assert.rejects(persistFreshReportV3(ctx, item, {
    visibility: "unlisted", maxCount: 1, expiresAt: deadline
  }), /lost write reply/);
  assert.equal(await ctx.blobStore.getJson(reportBlobKeyV3(item.reportId)), null);
  const raw = await ctx.blobStore.getJson(expiringRetentionBlobKeyV3(item.reportId));
  assert.ok(raw);
  assert.deepEqual(JSON.parse(raw), { version: 2, reportId: item.reportId, expiresAt: deadline, requiresIndex: true });
  assert.equal(await loadServableReportV3(ctx, item.reportId, start), null);
  await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline);
  assert.equal(await ctx.blobStore.getJson(expiringRetentionBlobKeyV3(item.reportId)), null);
});

test("the v3 PDF endpoint returns a bounded retry for renderer overload and timeout only", async () => {
  const item = report(1);
  const params = { params: Promise.resolve({ id: item.reportId }) };
  const errors = [
    new ReportPdfUnavailableError("The report renderer is busy. Print the page from your browser, or retry shortly."),
    new ReportPdfUnavailableError("The PDF renderer could not start in time."),
    new ReportPdfUnavailableError("unrelated failure with private diagnostic", 500),
    new Error("unrelated failure with private diagnostic")
  ];
  let index = 0;
  let loadFailed = false;
  const route = loadTsxModule<ReportRoute>("app/api/v3/reports/[id]/pdf/route.ts", {
    "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() {}, assertReportPdfRateLimit() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({}),
      loadServableReportV3: async () => {
        if (loadFailed) throw new PublicFacingError("Unable to verify the current report.", 503);
        return { report: item, visibility: "unlisted", expiresAt: null };
      }
    },
    "@/lib/v3/pdf/browser-rendering-pdf": { async renderReportV3Pdf() { throw errors[index]; } }
  });
  for (; index < errors.length; index++) {
    const response = await route.GET(new Request("https://example.test/api/v3/reports/" + item.reportId + "/pdf"), params);
    assert.equal(response.status, index < 2 ? 503 : 500);
    assert.equal(response.headers.get("retry-after"), index < 2 ? "10" : null);
    assert.equal(response.headers.get("x-sbl-pdf-failure-stage"), index < 2 ? "renderer" : null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await response.text(), /private diagnostic/);
  }
  loadFailed = true;
  const unavailable = await route.GET(new Request("https://example.test/api/v3/reports/" + item.reportId + "/pdf"), params);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("x-sbl-pdf-failure-stage"), "report-load");
  assert.equal(unavailable.headers.get("retry-after"), null);
  assert.equal(unavailable.headers.get("cache-control"), "no-store");
});

test("a delayed PUT cannot outlive the expiry pass after an ambiguous save failure", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(93);
  const key = reportBlobKeyV3(item.reportId);
  const lease = expiringRetentionBlobKeyV3(item.reportId);
  let delayed = "";
  const blobStore = { ...ctx.blobStore, async putJson(k: string, value: string) {
    if (k !== key) return ctx.blobStore.putJson(k, value);
    delayed = value;
    throw new Error("unknown outcome");
  } };
  await assert.rejects(persistFreshReportV3({ ...ctx, blobStore }, item, {
    visibility: "unlisted", expiresAt: deadline
  }), /unknown outcome/);
  assert.ok(delayed);
  assert.ok(await ctx.blobStore.getJson(lease));
  assert.equal(await ctx.reportIndex.getReportMeta(item.reportId), null);
  await ctx.blobStore.putJson(key, delayed);
  assert.equal(await loadServableReportV3(ctx, item.reportId, start), null);
  await ctx.reportIndex.pruneExpiredReports(ctx.blobStore, deadline);
  assert.equal(await ctx.blobStore.getJson(key), null);
  assert.equal(await ctx.blobStore.getJson(lease), null);
});

test("expiry removes only the exact atomic-write remnants of the deleted file", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sbl-expiry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blobs = createFsBlobStoreV3(root);
  const key = reportBlobKeyV3(report(94).reportId);
  await blobs.putJson(key, "{}");
  const keep = [".backup.0123456789ab.tmp", ".0123456789ab.tmp.bak", ".0123456789ax.tmp", "2.0123456789ab.tmp"];
  for (const suffix of [...keep, ".a0123456789b.tmp", ".000000000000.tmp"]) {
    await writeFile(path.join(root, key + suffix), "fixture");
  }
  await blobs.delete(key);
  await blobs.delete(key);
  assert.deepEqual((await readdir(path.dirname(path.join(root, key)))).sort(),
    keep.map(x => path.basename(key) + x).sort());
});

test("page and metadata errors omit private report identifiers and storage details", async () => {
  const id = report(95).reportId;
  for (const atOpen of [false, true]) {
    const fail = () => { throw new Error("private path " + id); };
    const page = loadTsxModule<{ default(params: ReportParams): Promise<unknown>;
      generateMetadata(params: ReportParams): Promise<unknown> }>("app/v3/reports/[id]/page.tsx", {
      "@/lib/v3/runtime/store-context": {
        getV3RuntimeContext: atOpen ? fail : async () => ({}), loadServableReportV3: fail
      }
    });
    const params = { params: Promise.resolve({ id }) };
    await assert.rejects(page.default(params), (error: Error) =>
      error.message === "Could not read the saved report." && !error.cause && !error.stack?.includes(id));
    assert.deepEqual(await page.generateMetadata(params), {
      title: "Report unavailable", alternates: { canonical: null }, robots: { index: false, follow: false }
    });
  }
});

test("missing report bytes after a completed save produce an anonymous warning", async t => {
  const ctx = await openLocalV3RuntimeContext(await tempEnv(t));
  t.after(ctx.close);
  const item = report(96);
  const { r2Key: key } = await persistFreshReportV3(ctx, item, { visibility: "unlisted", expiresAt: deadline });
  await ctx.blobStore.delete(key);
  const errors = t.mock.method(console, "error", () => {});
  assert.equal(await loadServableReportV3(ctx, item.reportId, start), null);
  assert.equal(await loadServableReportV3(ctx, item.reportId, start + day), null);
  assert.deepEqual(errors.mock.calls.map(c => c.arguments), [["An indexed v3 report is missing from storage."]]);
});

test("SQLite sets its busy deadline before initialization and closes a failed open", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sbl-closed-index-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "broken.sqlite");
  await writeFile(file, "invalid database file ".repeat(200));
  const close = t.mock.method(DatabaseSync.prototype, "close");
  await assert.rejects(openNodeSqliteReportIndex(file));
  assert.equal(close.mock.callCount(), 1);
  const exec = DatabaseSync.prototype.exec;
  let timeout: unknown;
  let secureDelete: unknown;
  t.mock.method(DatabaseSync.prototype, "exec", function(this: DatabaseSync, sql: string) {
    if (sql.includes("journal_mode")) timeout = this.prepare("PRAGMA busy_timeout").get()?.timeout;
    exec.call(this, sql);
    if (sql.includes("secure_delete")) secureDelete = this.prepare("PRAGMA secure_delete").get()?.secure_delete;
  });
  const db = await openNodeSqliteReportIndex(path.join(root, "valid.sqlite"));
  db.close();
  assert.equal(timeout, 5000);
  assert.equal(secureDelete, 1);
  assert.equal(close.mock.callCount(), 2);
});

test("archived report routes provide backoff for read limits and temporary renderer overload", async () => {
  const id = report(97).reportId;
  for (const [suffix, error, retry] of [
    ["", new PublicFacingError("Slow down", 429), "60"],
    ["/pdf", new PublicFacingError("Slow down", 429), "60"],
    ["/pdf", new ReportPdfUnavailableError("Busy"), "10"]
  ] as const) {
    const page = loadTsxModule<ReportRoute>(`app/api/reports/[id]${suffix}/route.ts`, {
      "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() { throw error; } }
    });
    const response = await page.GET(new Request("https://scanner.invalid/api/reports/" + id + suffix), {
      params: Promise.resolve({ id })
    });
    assert.equal(response.status, error.status);
    assert.equal(response.headers.get("retry-after"), retry);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

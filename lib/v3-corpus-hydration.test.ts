import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageMatchV3, assertPageNoMatchV3, loadTsxModule, renderTsxElement } from "./v3-test-render";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import {
  getV3RuntimeContext,
  hydrateV3SeedCorpus,
  loadServableReportV3,
  maybePruneExpiredV3Reports,
  openLocalV3RuntimeContext,
  persistFreshReportV3,
  resetV3ExpiredPruneForTests,
  resetV3RuntimeContextForTests
} from "./v3/runtime/store-context";
import { runSeedHydration } from "./v3/runtime/seed-corpus";
import * as blobStore from "./v3/storage/blob-store";
import {
  createFsBlobStoreV3,
  readSharedSeedWatermarkV3,
  reportBlobKeyV3,
  writeSharedSeedWatermarkV3
} from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

const generation = "2026-12-12T01:00:00.000Z";
const newer = "2026-12-12T02:00:00.000Z";

async function fixture(t: TestContext, count: number) {
  const root = await mkdtemp(path.join(tmpdir(), "v3-cold-corpus-"));
  const seedDir = path.join(root, "seeds");
  const dbPath = path.join(root, "index.sqlite");
  const { store, close } = await openNodeSqliteReportIndex(dbPath);
  const primary = createFsBlobStoreV3(path.join(root, "blobs"));
  t.after(async () => {
    close();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(seedDir, "reports"), { recursive: true });
  const seeds = Array.from({ length: count }, (_, i) => {
    const canonicalDomain = `site-${i}.example`;
    const { report, serialized } = serializePublicSeedReportV3(makeSyntheticReportV3({
      reportId: `20261126-${String(i + 1).padStart(32, "0")}`,
      canonicalDomain
    }));
    const entry = {
      reportId: report.reportId,
      canonicalDomain,
      scannedAt: report.scannedAt,
      file: `reports/${report.reportId}.json`,
      sha256: createHash("sha256").update(serialized).digest("hex"),
      reportDigest: storedReportV3Digest(report),
      ...store.expectedChildRowCounts(report)
    };
    return { entry, report, serialized, file: path.join(seedDir, entry.file) };
  });
  await Promise.all(seeds.map(({ file, serialized }) => writeFile(file, serialized)));
  await writeFile(path.join(seedDir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, generatedAt: generation, reports: seeds.map(({ entry }) => entry)
  }));
  const env = {
    SITE_BEHAVIOR_LAB_V3_DATA_DIR: path.join(root, "runtime"),
    SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir,
    SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem"
  };
  return { env, dbPath, store, primary, seedDir, seeds };
}

test("cold SQLite hydration bounds primary reads and fences each transaction, then skips a verified warm index", async (t) => {
  const { store, primary, seedDir, seeds } = await fixture(t, 13);
  const ids = seeds.map(({ entry }) => entry.reportId);
  const digests = Object.fromEntries(seeds.map(({ entry }) => [entry.reportId, entry.reportDigest]));
  assert.ok(await writeSharedSeedWatermarkV3(primary, generation, ids, digests));
  const firstBatch = Promise.withResolvers<void>();
  let reportReads = 0;
  let active = 0;
  let peak = 0;
  let listings = 0;
  const tracked = {
    ...primary,
    async getJson(key: string) {
      if (!key.startsWith("v3/reports/")) return primary.getJson(key);
      reportReads++;
      peak = Math.max(peak, ++active);
      if (active === 6) firstBatch.resolve();
      await firstBatch.promise;
      active--;
      return null;
    },
    async listKeys(prefix: string) {
      assert.equal(active, 0, "a shared generation check must follow all primary reads in the batch");
      listings++;
      return primary.listKeys!(prefix);
    }
  };
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, tracked), { hydrated: 13, skipped: 0, rejected: 0 });
  assert.equal(peak, 6);
  assert.equal(reportReads, 13);
  assert.equal(listings, 6, "initial, three batches, pre-publication and publication");
  assert.equal((await store.getCorpusOverviewStats()).distinctSites, 13);
  const states = await store.listIndexedReportStates();
  for (const { entry } of seeds) {
    const row = states.get(entry.reportId);
    assert.equal(row?.reportDigest, entry.reportDigest);
    assert.equal(row?.entityCount, entry.entityCount);
    assert.equal(row?.beaconCount, entry.beaconCount);
  }
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, tracked), { hydrated: 0, skipped: 13, rejected: 0 });
  assert.equal(reportReads, 13);
  assert.equal(listings, 6);
});

test("restoring an older sample requires a fresh generation and preserves the original report bytes", async (t) => {
  const { store, seedDir, primary, seeds } = await fixture(t, 2);
  const publish = async (index: number, generatedAt: string) => {
    await writeFile(path.join(seedDir, "manifest.json"), JSON.stringify({
      schemaVersion: 1, generatedAt, reports: [seeds[index].entry]
    }));
    return runSeedHydration(store, seedDir, primary);
  };
  const active = async () => [...(await store.listIndexedReportStates()).keys()];
  const original = seeds[0].entry;
  assert.equal((await publish(0, generation)).complete, true);
  assert.equal((await publish(1, newer)).complete, true);
  assert.equal((await publish(0, generation)).complete, false);
  assert.deepEqual(await active(), [seeds[1].entry.reportId]);

  const restored = "2026-12-12T03:00:00.000Z";
  assert.equal((await publish(0, restored)).complete, true);
  assert.equal((await readSharedSeedWatermarkV3(primary))?.effectiveAt, restored);
  assert.deepEqual(await active(), [original.reportId]);
  assert.equal((await store.getReportMeta(original.reportId))?.reportDigest, original.reportDigest);
  assert.equal(createHash("sha256").update(await readFile(seeds[0].file)).digest("hex"), original.sha256);
});

test("a shared generation change during the next batch prevents every later index write", async (t) => {
  const { store, primary, seedDir, seeds } = await fixture(t, 9);
  const overlap = {
    ...primary,
    async getJson(key: string) {
      if (key === reportBlobKeyV3(seeds[8].entry.reportId)) {
        await writeSharedSeedWatermarkV3(primary, newer, []);
      }
      return primary.getJson(key);
    }
  };
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, overlap), { hydrated: 6, skipped: 3, rejected: 0 });
  const ids = new Set((await store.listIndexedReportStates()).keys());
  assert.deepEqual(ids, new Set(seeds.slice(0, 6).map(({ entry }) => entry.reportId)));
  assert.equal(await store.getSeedSharedWatermarkPublishedAt(), null);
  assert.equal((await readSharedSeedWatermarkV3(primary))?.effectiveAt, newer);
});

test("the local transaction rechecks generation, unlisted rows and tombstones after the remote checks", async (t) => {
  const { store, dbPath, seeds } = await fixture(t, 4);
  const other = await openNodeSqliteReportIndex(dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    const rows = seeds.map(({ report }) => ({ report, r2Key: reportBlobKeyV3(report.reportId) }));
    await other.store.indexReport(rows[0].report, { r2Key: rows[0].r2Key, visibility: "unlisted" });
    db.prepare("INSERT INTO expired_corpus_reports (report_id, expires_at) VALUES (?, ?)").run(rows[1].report.reportId, generation);
    assert.equal(await store.insertNewSeedsIfCurrent(rows.slice(0, 3), generation), 1);
    assert.equal((await store.getReportMeta(rows[0].report.reportId))?.visibility, "unlisted");
    assert.equal(await store.getReportMeta(rows[1].report.reportId), null);
    assert.equal((await store.getCorpusOverviewStats()).distinctSites, 1);
    await other.store.updateSeedManifestWatermark(newer);
    assert.equal(await store.insertNewSeedsIfCurrent(rows.slice(3), generation), null);
    assert.equal(await store.getReportMeta(rows[3].report.reportId), null);
    assert.equal(await store.getSeedManifestWatermark(), newer);
  } finally {
    db.close();
    other.close();
  }
});

test("a failed batch rolls back parent rows, child rows and its generation and can be retried", async (t) => {
  const { store, primary, dbPath, seedDir } = await fixture(t, 3);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON reports WHEN (SELECT count(*) FROM reports) = 1
      BEGIN SELECT RAISE(ABORT, 'interrupted write'); END`);
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 0, skipped: 0, rejected: 3 });
    for (const table of ["reports", "report_entities", "report_beacons", "index_meta"]) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n, 0, table);
    }
    assert.equal(await readSharedSeedWatermarkV3(primary), null);
    db.exec("DROP TRIGGER fail_second");
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 3, skipped: 0, rejected: 0 });
    assert.equal((await store.getCorpusOverviewStats()).distinctSites, 3);
  } finally {
    db.close();
  }
});

test("corpus GET and site history withhold partial results, then join concurrent retries on the same runtime", async (t) => {
  const { env, seeds } = await fixture(t, 3);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await writeFile(seeds[1].file, "{}");
  const runtime = {
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext: () => getV3RuntimeContext(env) }
  };
  const route = loadTsxModule<{ GET(request: Request): Promise<Response> }>("app/api/v3/corpus/route.ts", {
    ...runtime,
    "@/lib/scan-limits": { assertReportReadRateLimit() {}, clientKeyFromRequest() { return "local"; } }
  });
  const read = (query: string) => route.GET(new Request("https://scanner.example/api/v3/corpus?" + query));
  const page = loadTsxModule<{
    default(props: { params: Promise<{ domain: string }> }): Promise<React.ReactElement>;
  }>("app/v3/sites/[domain]/page.tsx", runtime);
  const history = async (domain: string) => renderTsxElement(await page.default({ params: Promise.resolve({ domain }) }));
  try {
    const first = await read("view=stats");
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), "30");
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.equal("stats" in await first.json(), false);
    const ctx = await getV3RuntimeContext(env);
    assert.equal((await ctx.reportIndex.getCorpusOverviewStats()).distinctSites, 2);
    const attempts = t.mock.method(ctx.reportIndex, "listIndexedReportStates");
    const rows = t.mock.method(ctx.reportIndex, "getSiteHistory");
    const count = t.mock.method(ctx.reportIndex, "countSiteHistory");
    assert.equal((await read("domain=site-1.example")).status, 503);
    for (const domain of ["site-1.example", "site-0.example"]) {
      const html = await history(domain);
      assertPageMatchV3(html, /Scan history is temporarily unavailable/);
      assertPageMatchV3(html, /Try again in 30 seconds/);
      assertPageMatchV3(html, new RegExp(`href="[^"]*/v3/sites/${domain}"[^>]*>Reload history</a>`));
      assertPageNoMatchV3(html, /archived v3 snapshot|Open Report|All Snapshots/);
    }
    assert.equal(rows.mock.callCount(), 0);
    assert.equal(count.mock.callCount(), 0);
    await writeFile(seeds[1].file, seeds[1].serialized);
    now += 29_000;
    const waiting = await read("limit=1");
    assert.equal(waiting.status, 503);
    assert.equal(waiting.headers.get("retry-after"), "1");
    assertPageMatchV3(await history("site-1.example"), /Try again in 1 second\./);
    assert.equal(attempts.mock.callCount(), 0);
    now += 1_000;
    const [stats, list, recovered] = await Promise.all([read("view=stats"), read("limit=1"), history("site-1.example")]);
    assert.equal(stats.status, 200);
    assert.equal(list.status, 200);
    assert.equal((await stats.json()).stats.distinctSites, 3);
    assert.equal((await list.json()).total, 3);
    assertPageMatchV3(recovered, /1 archived v3 snapshot\./);
    assert.ok(recovered.includes(seeds[1].entry.reportId));
    assertPageMatchV3(await history("unseen.example"), /0 archived v3 snapshots\./);
    assert.equal((await read("view=stats")).status, 200);
    assert.equal(attempts.mock.callCount(), 1);
    assert.equal(await getV3RuntimeContext(env), ctx);
  } finally {
    await resetV3RuntimeContextForTests();
  }
});

test("a blocked seed manifest holds corpus reads and pruning while a scan can save and read a share", async (t) => {
  const { env, seeds } = await fixture(t, 1);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const readManifest = blobStore.readSeedManifestV3;
  const reads = t.mock.method(blobStore, "readSeedManifestV3", async (dir: string) => {
    started.resolve();
    await release.promise;
    return readManifest(dir);
  });
  resetV3ExpiredPruneForTests();
  const opening = getV3RuntimeContext(env);
  try {
    await started.promise;
    const concurrent = getV3RuntimeContext(env);
    const contexts = await Promise.race([
      Promise.all([opening, concurrent]),
      new Promise<null>((resolve) => setImmediate(() => resolve(null)))
    ]);
    assert.ok(contexts, "a pending manifest blocked unrelated runtime users");
    const [ctx, cached] = contexts;
    assert.equal(ctx, cached);
    const prune = t.mock.method(ctx.reportIndex, "pruneExpiredReports");
    let ready = false;
    const listing = ctx.ensureSeedCorpus!().then((unavailable) => {
      ready = true;
      return unavailable;
    });
    const report = makeSyntheticReportV3();
    await persistFreshReportV3(ctx, report, { visibility: "unlisted" });
    const stored = await loadServableReportV3(ctx, report.reportId);
    assert.equal(stored?.visibility, "unlisted");
    void maybePruneExpiredV3Reports(ctx);
    assert.equal(ready, false);
    assert.equal(reads.mock.callCount(), 1);
    assert.equal(prune.mock.callCount(), 0);
    release.resolve();
    assert.equal(await listing, null);
    assert.equal(prune.mock.callCount(), 1);
    assert.equal((await ctx.reportIndex.getCorpusOverviewStats()).distinctSites, 1);
    assert.equal((await loadServableReportV3(ctx, seeds[0].entry.reportId))?.visibility, "corpus");
  } finally {
    release.resolve();
    await resetV3RuntimeContextForTests();
    resetV3ExpiredPruneForTests();
  }
});

test("a cold correction refreshes existing corpus metadata while an unrelated lease stays readable", async (t) => {
  const { env, seeds } = await fixture(t, 1);
  const corrected = seeds[0].report;
  const share = makeSyntheticReportV3({ scannedAt: generation });
  const local = await openLocalV3RuntimeContext(env);
  try {
    await persistFreshReportV3(local, { ...corrected, finalUrl: "https://shop.example/old" }, { visibility: "corpus" });
    await blobStore.saveReportV3(local.blobStore, share);
    await local.blobStore.putJson(blobStore.expiringRetentionBlobKeyV3(share.reportId), JSON.stringify({
      reportId: share.reportId, expiresAt: newer
    }));
  } finally {
    await local.close();
  }
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = blobStore.readVerifiedSeedReportJsonV3;
  t.mock.method(blobStore, "readVerifiedSeedReportJsonV3", async (...args: Parameters<typeof read>) => {
    started.resolve();
    await release.promise;
    return read(...args);
  });
  try {
    const ctx = await getV3RuntimeContext(env);
    await started.promise;
    let settled = false;
    const correction = loadServableReportV3(ctx, corrected.reportId).finally(() => { settled = true; });
    const independent = await loadServableReportV3(ctx, share.reportId, Date.parse(generation));
    assert.equal(independent?.visibility, null);
    assert.equal(independent?.expiresAt, newer);
    assert.equal(settled, false);
    release.resolve();
    assert.equal((await correction)?.report.finalUrl, corrected.finalUrl);
  } finally {
    release.resolve();
    await resetV3RuntimeContextForTests();
  }
});

test("a runtime replacement drains hydration before closing the old index and skips a late prune", async (t) => {
  const { env } = await fixture(t, 1);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = blobStore.readSeedManifestV3;
  t.mock.method(blobStore, "readSeedManifestV3", async (dir: string) => {
    started.resolve();
    await release.promise;
    return read(dir);
  });
  resetV3ExpiredPruneForTests();
  try {
    const first = await getV3RuntimeContext(env);
    await started.promise;
    const prune = t.mock.method(first.reportIndex, "pruneExpiredReports");
    const ready = first.ensureSeedCorpus!();
    let replaced = false;
    const second = getV3RuntimeContext({ ...env, SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none" }).then(ctx => {
      replaced = true;
      return ctx;
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(replaced, false);
    release.resolve();
    assert.equal(await ready, null);
    assert.equal((await (await second).reportIndex.getCorpusOverviewStats()).distinctSites, 1);
    assert.equal(prune.mock.callCount(), 0);
  } finally {
    release.resolve();
    await resetV3RuntimeContextForTests();
    resetV3ExpiredPruneForTests();
  }
});

test("closing an active cleanup drains the pass before reopening the same store", async (t) => {
  const { env } = await fixture(t, 0);
  env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = "none";
  const release = Promise.withResolvers<number>();
  try {
    const first = await getV3RuntimeContext(env);
    resetV3ExpiredPruneForTests();
    t.mock.method(first.reportIndex, "pruneExpiredReports", () => release.promise);
    const prune = maybePruneExpiredV3Reports(first);
    let closed = false;
    const closing = Promise.resolve(first.close()).then(() => { closed = true; });
    const reopening = getV3RuntimeContext(env);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closed, false);
    release.resolve(1);
    assert.equal(await prune, 1);
    await closing;
    const second = await reopening;
    assert.notEqual(first, second);
    assert.equal((await second.reportIndex.getCorpusOverviewStats()).distinctSites, 0);
  } finally {
    release.resolve(0);
    await resetV3RuntimeContextForTests();
    resetV3ExpiredPruneForTests();
  }
});

test("a correction cannot clear the cleanup lease when a legacy corpus deadline is invalid", async (t) => {
  const { dbPath, store, primary, seedDir, seeds } = await fixture(t, 1);
  const { report, entry } = seeds[0];
  const { reportId } = report;
  const r2Key = reportBlobKeyV3(reportId);
  const old = { ...report, finalUrl: "https://shop.example/old" };
  await store.indexReport(old, { r2Key, visibility: "corpus" });
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE reports SET expires_at = '' WHERE report_id = ?").run(reportId);
  } finally {
    db.close();
  }
  const leaseKey = blobStore.expiringRetentionBlobKeyV3(reportId);
  const lease = JSON.stringify({ reportId, expiresAt: newer });
  await primary.putJson(leaseKey, lease);
  await primary.putJson(r2Key, JSON.stringify(old));
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 0, skipped: 0, rejected: 1 });
  assert.equal(await primary.getJson(leaseKey), lease);
  assert.equal(await primary.getJson(blobStore.reportDigestBlobKeyV3(reportId, entry.reportDigest)), null);
  assert.equal((await store.getReportMeta(reportId))?.expiresAt, "");
});

test("a warm generation migrates permanent digest keys before lifecycle expiry, without changing finite rows", async t => {
  const { store, primary, seedDir, seeds } = await fixture(t, 2);
  const ctx = { reportIndex: store, blobStore: primary, seedDir: null };
  await hydrateV3SeedCorpus(store, seedDir, primary);
  const [permanent, finite] = seeds;
  const legacyDigest = (seed: typeof permanent) =>
    blobStore.reportDigestBlobKeyV3(seed.entry.reportId, seed.entry.reportDigest, "v3/reports/");
  for (const seed of seeds) {
    const r2Key = legacyDigest(seed);
    await primary.putJson(r2Key, seed.serialized);
    await store.indexReport(seed.report, {
      visibility: "corpus", r2Key, expiresAt: seed === permanent ? null : newer
    });
  }
  // No local seed fallback here. Both previous-generation keys are readable.
  const read = (seed: typeof permanent, at = generation) => loadServableReportV3(ctx, seed.entry.reportId, Date.parse(at));
  assert.equal((await read(permanent))?.report.reportId, permanent.entry.reportId);
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 1, skipped: 1, rejected: 0 });
  const key = blobStore.reportDigestBlobKeyV3(permanent.entry.reportId, permanent.entry.reportDigest);
  assert.equal((await store.getReportMeta(permanent.entry.reportId))?.r2Key, key);
  assert.equal(await primary.getJson(key), permanent.serialized);
  await primary.delete(legacyDigest(permanent));
  assert.equal((await read(permanent))?.report.reportId, permanent.entry.reportId);
  assert.equal((await store.getReportMeta(finite.entry.reportId))?.r2Key, legacyDigest(finite));
  assert.equal((await read(finite))?.expiresAt, newer);
  assert.equal(await read(finite, newer), null);
  assert.equal(await store.pruneExpiredReports(primary, newer), 1);
  assert.equal(await primary.getJson(legacyDigest(finite)), null);
  assert.equal(await primary.getJson(key), permanent.serialized);
});

test("a lost permanent index acknowledgement cannot erase committed evidence", async t => {
  const { store, primary, seeds } = await fixture(t, 3);
  const ctx = { reportIndex: store, blobStore: primary };
  const index = store.indexReport.bind(store);
  const lookup = store.getReportMeta.bind(store);
  const error = new Error("Lost write response");
  store.indexReport = async (...input) => { await index(...input); throw error; };
  let rollbacks = 0;
  store.deleteReportRows = async () => { rollbacks++; throw error; };
  for (const [i, visibility] of (["corpus", "public", "corpus"] as const).entries()) {
    const { report } = seeds[i];
    if (i === 2) store.getReportMeta = async () => { throw new Error("Read failed"); };
    const outcome = await persistFreshReportV3(ctx, report, { visibility }).catch(reason => reason);
    store.getReportMeta = lookup;
    const row = await lookup(report.reportId);
    assert.ok(row);
    assert.equal(row.reportDigest, storedReportV3Digest(report));
    assert.equal(row.visibility, visibility);
    assert.ok(await primary.getJson(row.r2Key), "lost acknowledgement must leave the indexed bytes readable");
    if (i === 2) assert.equal(outcome, error);
    else assert.deepEqual(outcome, { r2Key: row.r2Key, report, reportDigest: row.reportDigest });
    assert.ok(await loadServableReportV3({ ...ctx, seedDir: null }, report.reportId, Date.parse(newer)));
  }
  assert.equal(rollbacks, 0);
});

test("expiry rows cannot delete permanent evidence or unrelated objects", async t => {
  const { store, primary, seeds, dbPath } = await fixture(t, 2);
  const ctx = { reportIndex: store, blobStore: primary };
  const [permanent, share] = seeds;
  const { r2Key: key } = await persistFreshReportV3(ctx, permanent.report, { visibility: "corpus" });
  assert.equal(key, "v3/corpus/reports/" + permanent.entry.reportId + "." + permanent.entry.reportDigest + ".json");
  const { r2Key: shareKey } = await persistFreshReportV3(ctx, share.report, { visibility: "unlisted", expiresAt: newer });
  assert.equal(shareKey, "v3/reports/" + share.entry.reportId + ".json");
  const db = new DatabaseSync(dbPath);
  try {
    const damage = db.prepare("UPDATE reports SET r2_key = ? WHERE report_id = ?");
    damage.run(shareKey, permanent.entry.reportId);
    db.prepare("UPDATE reports SET expires_at = ? WHERE report_id = ?").run(generation, permanent.entry.reportId);
    assert.equal(await store.pruneExpiredReports(primary, generation), 0);
    assert.ok(await primary.getJson(shareKey), "an invalid row cannot delete another share");
    damage.run(key, share.entry.reportId);
    damage.run(key, permanent.entry.reportId);
    assert.equal(await store.pruneExpiredReports(primary, newer), 0);
    assert.ok(await primary.getJson(key));
  } finally {
    db.close();
  }
});

test("idle runtime schedules bounded cleanup and cancels it on close", async t => {
  const { env } = await fixture(t, 0);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse(generation) });
  try {
    const ctx = await getV3RuntimeContext({ ...env, SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none" });
    resetV3ExpiredPruneForTests();
    const sweep = t.mock.method(ctx.reportIndex, "pruneExpiredReports", async () => 0);
    t.mock.timers.tick(600_000);
    assert.equal(sweep.mock.callCount(), 1);
    assert.equal(sweep.mock.calls[0].arguments[2], 100);
    await ctx.close();
    t.mock.timers.tick(1_800_000);
    assert.equal(sweep.mock.callCount(), 1);
  } finally {
    await resetV3RuntimeContextForTests();
    resetV3ExpiredPruneForTests();
  }
});

test("only unchanged, independently checked corpus reports carry a reusable digest", async t => {
  const { store, primary, seedDir, seeds: [{ entry, report }] } = await fixture(t, 1);
  const ctx = { reportIndex: store, blobStore: primary, seedDir };
  const read = () => loadServableReportV3(ctx, entry.reportId);
  const fallback = await read();
  assert.ok(fallback);
  assert.equal(fallback.verifiedDigest, undefined);
  await hydrateV3SeedCorpus(store, seedDir, primary);
  assert.equal((await read())?.verifiedDigest, entry.reportDigest);
  const r2Key = reportBlobKeyV3(entry.reportId);
  const earlier = { ...report, targetUrl: report.targetUrl + "?ticket=synthetic" };
  await primary.putJson(r2Key, JSON.stringify(earlier));
  await store.indexReport(earlier, { source: "verified-seed", visibility: "corpus", r2Key, expiresAt: null });
  const redacted = await loadServableReportV3({ ...ctx, seedDir: null }, entry.reportId);
  assert.ok(redacted);
  assert.notEqual(redacted.report.targetUrl, earlier.targetUrl);
  assert.equal(redacted.verifiedDigest, undefined);
  await primary.putJson(r2Key, JSON.stringify(report));
  await assert.rejects(loadServableReportV3({ ...ctx, seedDir: null }, entry.reportId), /integrity mismatch/);
});

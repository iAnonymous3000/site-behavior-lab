import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageMatchV3, assertPageNoMatchV3, loadTsxModule, renderTsxElement } from "./v3-test-render";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import { getV3RuntimeContext, hydrateV3SeedCorpus, resetV3RuntimeContextForTests } from "./v3/runtime/store-context";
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
  return { root, dbPath, store, primary, seedDir, seeds };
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
  const ids = await store.listIndexedReportIds();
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
    db.prepare("INSERT INTO expired_corpus_reports VALUES (?, ?)").run(rows[1].report.reportId, generation);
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
  const { root, seedDir, seeds } = await fixture(t, 3);
  const env = {
    SITE_BEHAVIOR_LAB_V3_DATA_DIR: path.join(root, "runtime"),
    SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir,
    SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem"
  };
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

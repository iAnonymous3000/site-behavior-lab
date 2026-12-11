import assert from "node:assert/strict";
import test from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule } from "./v3-test-render";
import { filterStaticCorpusSnapshotV3, type CorpusSnapshotFilterStateV3 } from "./v3/corpus-snapshot-client";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

test("snapshot filters and order match the live corpus route over the same sites", async (t) => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const route = loadTsxModule<{ GET(request: Request): Promise<Response> }>("app/api/v3/corpus/route.ts", {
    "@/lib/scan-limits": { assertReportReadRateLimit() {}, clientKeyFromRequest() { return "local"; } },
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext: async () => ({ reportIndex: store }) }
  });
  const domains = ["shop.example", "news.example", "plain.example"];
  for (const [i, canonicalDomain] of domains.entries()) {
    const finalUrl = `https://${canonicalDomain}/under_score`;
    const report = makeSyntheticReportV3({
      reportId: `20261126-${String(i + 1).padStart(32, "0")}`,
      scannedAt: i === 0 ? "2026-11-26T11:00:00.000Z" : "2026-11-26T12:00:00.000Z",
      canonicalDomain,
      finalUrl,
      leadArm: makeSyntheticArmV3(i === 2 ? { finalUrl, network: [], cookies: [] } : { finalUrl })
    });
    await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  }
  const { items } = await store.queryCorpus();
  // Deliberately shuffle the snapshot so tied metrics must sort by time, then
  // tied timestamps in newest order must sort by report ID.
  const snapshot = {
    schemaVersion: 1 as const,
    generatedAt: items[0].scannedAt,
    stats: await store.getCorpusOverviewStats(),
    items: items.reverse(),
    entityDomains: { "Google Analytics": domains.slice(0, 2) },
    parentOrgDomains: { Alphabet: domains.slice(0, 2) }
  };
  const check = async (patch: Partial<CorpusSnapshotFilterStateV3>) => {
    const filters = {
      q: "", entity: "", parentOrg: "", sort: "newest",
      hasKeystrokes: false, hasCname: false, hasSgtm: false, hasFp: false, ...patch
    };
    const { q, entity, parentOrg, sort } = filters;
    const query = new URLSearchParams({ q, entity, parentOrg, sort });
    const response = await route.GET(new Request(`https://scanner.example/api/v3/corpus?${query}`));
    assert.equal(response.status, 200);
    const live = (await response.json()) as { items: typeof items };
    const local = filterStaticCorpusSnapshotV3(snapshot, filters);
    assert.deepEqual(local.map((row) => row.reportId), live.items.map((row) => row.reportId), String(query));
  };
  for (const q of [
    "  HTTPS://www.Shop.example:443/other/path?q=1#part  ", "www.news.example", "SHOP", "under_score",
    "under%score", "underXscore", "example https", "https://", "missing.example",
    "shop.example".padEnd(128) + "ignored by the API"
  ]) await check({ q });
  for (const sort of ["newest", "tracking-requests", "third-parties", "cookies"]) await check({ sort });
  await check({ entity: " google analytics ", parentOrg: "ALPHABET", q: "example" });
  await check({ parentOrg: "missing" });
});

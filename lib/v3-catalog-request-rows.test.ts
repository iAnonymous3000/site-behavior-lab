import assert from "node:assert/strict";
import { GLOBAL_ENTITY_CATALOG_V3, GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { requestServicesV3, visitFirstPartyV3 } from "./v3/entity-evidence";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { buildVendorFootprintFromSnapshotV3, type StaticCorpusSnapshotV3 } from "./v3/corpus-snapshot-client";
import { hydrateV3SeedCorpus } from "./v3/runtime/store-context";
import type { ScanReportV3 } from "./v3/schema";
import {
  D1ReportIndexStoreV3, entityFootprintRowsV3, openNodeSqliteReportIndex
} from "./v3/storage/report-index";

const parents = new Map(GLOBAL_ENTITY_CATALOG_V3.map(e => [e.entity.toLowerCase(), e.parentOrg.toLowerCase()]));
const { buildVendorSnapshotV3 } = require(path.resolve("scripts/seed-v3-corpus.mjs"));

test("the same request can match a child, its parent and a CNAME alias without increasing the parent count", async t => {
  const report = makeSyntheticReportV3();
  // Replaying the redirect URLs requires the exact suffix table.
  report.provenance.engineVersions.entityCatalogDigest = GLOBAL_ENTITY_CATALOG_V3_STATS.digest;
  const arm = report.leadArm;
  const request = arm.network[1];
  request.redirectChain = ["https://x.bidswitch.net/a", "https://events.shop.example/b", "https://ssp-sync.criteo.com/c"];
  arm.cnameCloaks = [{
    host: "events.shop.example", cnameChain: ["events.shop.example", "ssp-sync.criteo.com"],
    targetDomain: "ssp-sync.criteo.com", requestCount: 1, shieldsMatched: false,
    entity: {
      entity: "Criteo", parentOrg: "Criteo", category: "advertising", region: "EU",
      confidence: "cname-uncloaked", matchedDomain: "criteo.com"
    }
  }];
  arm.network.push({ ...request, id: 3, redirectChain: ["https://x.bidswitch.net/a"] });
  const services = (digest: string) => requestServicesV3(arm, report.canonicalDomain, digest);
  const labels = services(report.provenance.engineVersions.entityCatalogDigest);
  assert.ok(labels.get(request.id)?.some(row => row.entity === "BidSwitch"));
  assert.ok(labels.get(request.id)?.some(row => row.entity === "Criteo"));
  assert.equal(labels.get(3)?.some(row => row.entity === "Criteo"), false);
  const unknown = services("unknown");
  assert.ok(!unknown.get(request.id)?.some(row => row.entity === "BidSwitch"), "cannot infer a redirect with a newer catalog");
  assert.ok(unknown.get(request.id)?.some(row => row.entity === "Criteo"), "the alias is recorded explicitly");
  const ambiguous = { ...arm, network: [...arm.network, request] };
  assert.equal(requestServicesV3(ambiguous, report.canonicalDomain, report.provenance.engineVersions.entityCatalogDigest).size, 0);
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  const { items } = await store.queryCorpus({ visibility: "corpus" });
  const snapshot = { items, ...buildVendorSnapshotV3([report], entityFootprintRowsV3) };
  assert.deepEqual(snapshot.entitySiteStats.Criteo[0].requestIds, [request.id]);
  for (const name of ["Criteo", "BidSwitch", "Google Analytics"]) {
    const live = await store.getEntityFootprint(name);
    assert.deepEqual(live.sites[0].requestIds, [request.id, 3], name);
    assert.equal(live.sites[0].requestCount, 2, name);
    assert.deepEqual(buildVendorFootprintFromSnapshotV3(snapshot, name, parents), live);
  }
});

test("the committed catalog and live index count the same report-local request IDs", async t => {
  const seedDir = path.resolve("public/v3");
  const read = (file: string) => JSON.parse(readFileSync(path.join(seedDir, file), "utf8"));
  const snapshot: StaticCorpusSnapshotV3 = read("corpus-snapshot.json");
  const ids = new Set(snapshot.items.map(row => row.reportId));
  const reports: ScanReportV3[] = read("manifest.json").reports
    .filter((row: { reportId: string }) => ids.has(row.reportId))
    .map((row: { file: string }) => read(row.file));
  const rebuilt = buildVendorSnapshotV3(reports, entityFootprintRowsV3);
  assert.deepEqual(rebuilt.entitySiteStats, snapshot.entitySiteStats);
  const parentsWithLabels: NonNullable<StaticCorpusSnapshotV3["parentOrgSiteStats"]> = rebuilt.parentOrgSiteStats;
  if (Object.values(snapshot.parentOrgSiteStats ?? {}).flat().some(row => row.matchedEntities)) {
    assert.deepEqual(parentsWithLabels, snapshot.parentOrgSiteStats);
  } else {
    // Older exports have no service names on their parent rows.
    assert.deepEqual(Object.fromEntries(Object.entries(parentsWithLabels).map(([parent, sites]) =>
      [parent, sites.map(({ matchedEntities: _labels, ...site }) => site)]
    )), snapshot.parentOrgSiteStats);
  }
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  for (const report of reports) {
    await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus", source: "verified-seed" });
    const arm = report.leadArm;
    const linked = requestServicesV3(arm, visitFirstPartyV3(arm, report.canonicalDomain), report.provenance.engineVersions.entityCatalogDigest);
    const rows = new Map(arm.network.map(req => [req.id, req]));
    for (const service of entityFootprintRowsV3(report)) {
      for (const id of service.requestIds ?? []) {
        assert.ok(rows.get(id)?.entity?.entity === service.entity || linked.get(id)?.some(item => item.entity === service.entity),
          `Missing request label for ${report.reportId} · ${id} · ${service.entity}`);
      }
    }
  }
  const names = new Set([...Object.keys(rebuilt.entitySiteStats), ...Object.keys(rebuilt.parentOrgSiteStats)]);
  assert.ok(names.size > 0);

  for (const name of names) {
    const live = await store.getEntityFootprint(name, 500);
    const saved = buildVendorFootprintFromSnapshotV3(snapshot, name, parents);
    assert.equal(saved.incompleteNetworkSites, live.incompleteNetworkSites);
    if (["Criteo", "Outbrain"].includes(name)) {
    const next = buildVendorFootprintFromSnapshotV3({ ...snapshot, ...rebuilt }, name, new Map());
    assert.deepEqual(next.sites.map(s => s.matchedEntities), live.sites.map(s => s.matchedEntities), name);
    assert.deepEqual(saved.sites.map(s => s.matchedEntities), live.sites.map(s => s.matchedEntities), name);
      assert.deepEqual(saved.sites.map(s => s.matchedEntities), live.sites.map(s => s.matchedEntities));
    }
    const counts = (sites: typeof live.sites) => sites.map(s => [s.reportId, s.requestCount, s.requestIds]);
    assert.deepEqual(counts(live.sites), counts(saved.sites), name);
  }
});

test("ambiguous request IDs cannot silently merge separate rows or supply exact catalog totals", async t => {
  const report = makeSyntheticReportV3();
  report.leadArm.network.push({ ...report.leadArm.network[1] });
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  const { items } = await store.queryCorpus({ visibility: "corpus" });
  const snapshot = { items, ...buildVendorSnapshotV3([report], entityFootprintRowsV3) };
  const live = await store.getEntityFootprint("Google Analytics");
  assert.equal(live.sites[0].requestCount, 2);
  assert.equal(live.sites[0].requestIds, undefined);
  assert.equal(live.sites[0].requestCountApproximate, true);
  assert.deepEqual(buildVendorFootprintFromSnapshotV3(snapshot, "Google Analytics"), live);
});

test("a pre-migration entity table retains legacy counts as approximate and refreshes seeded IDs once", async t => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const store = new D1ReportIndexStoreV3({
    supportsTransactions: false,
    exec: sql => sqlite.exec(sql),
    run(sql, params = []) {
      assert.ok(params.length <= 100);
      const result = sqlite.prepare(sql).run(...params as SQLInputValue[]);
      return { changes: Number(result.changes) };
    },
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      sqlite.prepare(sql).all(...params as SQLInputValue[]) as T[],
    first: <T>(sql: string, params: readonly unknown[] = []) =>
      (sqlite.prepare(sql).get(...params as SQLInputValue[]) ?? null) as T | null
  });
  const seedDir = path.resolve("public/v3");
  await store.init();
  const fresh = await hydrateV3SeedCorpus(store, seedDir);
  assert.equal(fresh.rejected, 0);
  const vendor = (await store.getCorpusOverviewStats()).topParentOrgs[0].parentOrg;
  const expected = await store.getEntityFootprint(vendor, 1);
  assert.equal(expected.sites.length, 1);
  assert.equal(expected.sites[0].requestIds?.length, expected.sites[0].requestCount);
  sqlite.exec("ALTER TABLE report_entities DROP COLUMN request_ids");
  await store.init();
  const legacy = await store.getEntityFootprint(vendor, 1);
  assert.equal(legacy.sites[0].requestIds, undefined);
  assert.equal(legacy.sites[0].requestCountApproximate, true);
  const refresh = await hydrateV3SeedCorpus(store, seedDir);
  assert.ok(refresh.hydrated > 0);
  assert.equal(refresh.rejected, 0);
  assert.deepEqual(await store.getEntityFootprint(vendor, 1), expected);
  assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir), { hydrated: 0, skipped: fresh.hydrated, rejected: 0 });
});

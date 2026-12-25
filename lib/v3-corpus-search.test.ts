import assert from "node:assert/strict";
import test from "node:test";
import { makeIndexedRowV3, makeRecordedVisitV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule, renderTsxComponent } from "./v3-test-render";
import { filterStaticCorpusSnapshotV3, staticCorpusStatsV3, type CorpusSnapshotFilterStateV3 } from "./v3/corpus-snapshot-client";
import { indexedSignalsV3 } from "./v3/count-format";
import { GLOBAL_ENTITY_CATALOG_V3 } from "./v3/entity-catalog";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import type { CorpusOverviewStatsV3 } from "./v3/schema";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

test("unrepresentable corpus offsets are refused before hydration or SQLite", async () => {
  let opens = 0;
  const route = loadTsxModule<{ GET(request: Request): Promise<Response> }>("app/api/v3/corpus/route.ts", {
    "@/lib/scan-limits": { assertReportReadRateLimit() {}, clientKeyFromRequest() { return "local"; } },
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext: async () => { opens++; throw new Error("unexpected query"); } }
  });
  for (const value of ["1e308", "9007199254740992", "-1", "0.5", "1&offset=4"]) {
    for (const filter of ["", "domain=shop.example&"]) {
      const res = await route.GET(new Request(`https://scanner.example/api/v3/corpus?${filter}offset=${value}`));
      assert.equal(res.status, 400, value);
      assert.match((await res.json()).error, /offset/i);
    }
  }
  for (const query of [
    "category=bogus", "sort=bogus", "view=unknown", "fingerprinting=true", "keystrokes=2", "cname=",
    "sgtm=00", "allHistory=no", "minThirdPartyDomains=-1", "minThirdPartyDomains=1e2", "limit=0",
    "category=other&category=analytics", "view=stats&q=shop", "notAFilter=1", "domain=shop.example&keystrokes=1"
  ]) {
    const response = await route.GET(new Request("https://scanner.example/api/v3/corpus?" + query));
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(opens, 0);
});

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
    "a".repeat(97), "%_".repeat(61), "under%score", "underXscore", "example https", "https://", "missing.example",
    "shop.example".padEnd(128) + "ignored by the API"
  ]) await check({ q });
  for (const sort of ["newest", "tracking-requests", "third-parties", "cookies"]) await check({ sort });
  await check({ entity: " google analytics ", parentOrg: "ALPHABET", q: "example" });
  await check({ parentOrg: "missing" });
});

test("vendor filters accept specific product names without matching siblings or changing parent searches", async (t) => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const vendors = ["Meta Pixel / Facebook", "Google Ads / DoubleClick", "Google Analytics", "Instagram", "Meta Pixel"];
  const entityDomains: Record<string, string[]> = {};
  for (const [i, entity] of vendors.entries()) {
    const canonicalDomain = `shop-${i}.example`;
    entityDomains[entity] = [canonicalDomain];
    const parentOrg = entity.startsWith("Google") ? "Alphabet" : "Meta";
    const leadArm = makeRecordedVisitV3(canonicalDomain, 1, [
      { entity, parentOrg, category: "advertising", requests: 1, domains: 1 }
    ], makeSyntheticArmV3());
    const report = makeSyntheticReportV3({
      reportId: `20261126-${String(i + 1).padStart(32, "0")}`, canonicalDomain, leadArm
    });
    await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  }
  const { items } = await store.queryCorpus();
  const stats = await store.getCorpusOverviewStats();
  const snapshot = {
    schemaVersion: 1 as const, generatedAt: items[0].scannedAt, stats, items, entityDomains,
    parentOrgDomains: { Meta: ["shop-0.example", "shop-3.example", "shop-4.example"] }
  };
  const check = async (entity: string, expected: number[], parentOrg = "") => {
    const names = expected.map((i) => `shop-${i}.example`);
    const live = await store.queryCorpus({ entity, parentOrg });
    const local = filterStaticCorpusSnapshotV3(snapshot, {
      q: "", entity, parentOrg, sort: "newest",
      hasKeystrokes: false, hasCname: false, hasSgtm: false, hasFp: false
    });
    for (const rows of [live.items, local]) assert.deepEqual(rows.map((row) => row.canonicalDomain).sort(), names, entity);
  };
  for (const [alias, full] of [["meta pixel", vendors[0]], ["google ads", vendors[1]]]) {
    const matches = GLOBAL_ENTITY_CATALOG_V3.filter((v) => v.entity.toLowerCase() === alias || v.aliases?.includes(alias));
    assert.deepEqual(matches.map((v) => v.entity), [full]);
  }
  await check(" mETa Pixel ", [0, 4]);
  await check("Google Ads", [1]);
  await check("Meta Pixel / Facebook", [0]);
  await check("Google Ads / DoubleClick", [1]);
  await check("Google Ads", [], "Meta");
  await check("", [0, 3, 4], "Meta");
  await check("", [], "Meta Pixel");
  for (const term of ["Google", "Meta", "Google A", "Google %", "Pixel", "Google Ads Extra"]) await check(term, []);

  for (const component of ["CorpusExplorerV3", "DeepCorpusSection"]) {
    const html = renderTsxComponent(`app/_components/v3/${component}.tsx`, component, { initialItems: items, initialStats: stats });
    assert.match(html, /list="([^"]+)"[^>]*placeholder="e.g. Meta Pixel or Google Ads"[^>]*><datalist id="\1">/);
    assert.match(html, /<option value="Google Ads \/ DoubleClick"/);
  }
});

test("partial visits retain observed analytics matches outside the complete-visit count", async (t) => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  for (const [i, domain] of ["plain.example", "signal.example", "partial.example", "blocked.example"].entries()) {
    const report = makeSyntheticReportV3({
      reportId: `20261126-${String(i + 1).padStart(32, "0")}`,
      canonicalDomain: domain, finalUrl: `https://${domain}/`
    });
    const arm = report.leadArm;
    if (i > 0) arm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
    if (i === 3) arm.loadOutcome = "bot-wall";
    arm.beacons = i === 1 || i === 3 ? [{
      platform: "Google Analytics", product: "GA4", format: "ga4",
      endpointHost: `metrics.${domain}`, firstPartyEndpoint: true, serverSideTagging: true,
      events: [], phases: ["passive-load"], scrollDepths: [], consentModeSignals: [],
      identifierCategories: [], requests: 2, complete: true
    }] : [];
    await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  }
  const live = await store.getCorpusOverviewStats();
  assert.equal(live.derivedCountsCurrentSites, 1);
  assert.equal(live.sitesWithServerSideTagging, 0);
  assert.equal(live.partialNetworkSitesWithCurrentCounts, 2);
  assert.equal(live.sitesWithFirstPartyAnalyticsOnPartialVisits, 1);
  const { items } = await store.queryCorpus();
  const previous = { ...live };
  delete previous.partialNetworkSitesWithCurrentCounts;
  delete previous.sitesWithFirstPartyAnalyticsOnPartialVisits;
  const fromRows = staticCorpusStatsV3({ stats: Object.freeze(previous), items });
  assert.deepEqual(fromRows, live);
  assert.equal(staticCorpusStatsV3({ stats: previous, items: items.slice(1) }), previous);
  assert.equal(staticCorpusStatsV3({ stats: previous, items: items.map(() => items[0]) }), previous);
  const { buildCorpusSummaryCardsV3 } = loadTsxModule<{
    buildCorpusSummaryCardsV3(stats: CorpusOverviewStatsV3): { label: string; value: string; sub: string }[];
  }>("app/_components/v3/CorpusSummaryCardsV3.tsx");
  const card = buildCorpusSummaryCardsV3(fromRows)[3];
  assert.equal(card.label, "Sites with same-site GA4, Meta, TikTok or Zaraz");
  assert.equal(card.value, "At least 1");
  assert.match(card.sub, /analytics messages the scanner could read/);
  assert.equal(buildCorpusSummaryCardsV3(previous)[3].value, "None seen");
  assert.equal(buildCorpusSummaryCardsV3({
    ...live, partialNetworkSitesWithCurrentCounts: 0, sitesWithFirstPartyAnalyticsOnPartialVisits: 0
  })[3].value, "None seen");
  assert.match(card.sub, /^Network logs · 0\/1 complete · 1\/2 partial · 1 excluded\. Only analytics messages the scanner could read are counted\. Tracking aliases \(CNAME\) · 0\/1 complete · 0\/2 partial · 1 excluded\.$/);
  assert.doesNotMatch(card.sub, /server-side|sGTM/i);
  for (const inconsistent of [
    { ...live, sitesWithFirstPartyAnalyticsOnPartialVisits: undefined },
    { ...live, sitesWithFirstPartyAnalyticsOnPartialVisits: 3 },
    { ...live, partialNetworkSitesWithCurrentCounts: 4 }
  ]) assert.equal(buildCorpusSummaryCardsV3(inconsistent)[3].value, "Unknown");
  const partialOnly = buildCorpusSummaryCardsV3({
    ...live, measuredNetworkSites: 0, derivedCountsCurrentSites: 0, measuredCnameSites: 0
  })[3];
  assert.equal(partialOnly.value, "At least 1");
  assert.match(partialOnly.sub, /No complete logs counted · 1\/2 partial/);
});

test("a confirmed transmission counts as a partial typing test even if the field cleared itself", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const raw = makeSyntheticReportV3();
  const arm = raw.leadArm;
  arm.probes.keystrokes = { status: "partial", reason: "input-readback-failed", omittedCount: 1 };
  Object.assign(arm.phases.find(p => p.name === "active-input")!, { status: "partial", reason: "input-readback-failed" });
  const request = arm.network[1];
  request.phase = "active-input";
  request.url += "?email=sblcanary1122334455667788%40example.invalid";
  arm.keystrokes.fieldsTyped = 0;
  arm.keystrokes.fieldTypes = [];
  arm.keystrokes.leaks = [{
    domain: request.domain, registrableDomain: request.registrableDomain, thirdParty: true,
    phase: "active-input", transport: "http-url", encoding: "url-encoded-email"
  }];
  arm.summary.keystrokeLeaksCount = 1;
  const { report, serialized } = serializePublicSeedReportV3(raw);
  await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus", source: "verified-seed" });
  const { items } = await store.queryCorpus({ hasKeystrokeLeaks: true });
  assert.equal(items.length, 1);
  assert.equal(items[0].keystrokeFieldsTyped, 0);
  assert.equal(items[0].keystrokeProbeStatus, "partial");
  assert.equal(indexedSignalsV3(items[0])?.typing, "at least 1");
  assert.equal(items[0].reportDigest, storedReportV3Digest(JSON.parse(serialized)));
  assert.doesNotMatch(serialized + JSON.stringify(items), /sblcanary|email=/);
  const stats = await store.getCorpusOverviewStats();
  assert.equal(stats.sitesWithKeystrokeLeaks, 1);
  assert.equal(stats.sitesWithKeystrokeProbeExercised, 1);
  assert.equal(stats.sitesWithKeystrokePartialCapture, 1);
});

test("zero retained fields without a transmission do not enlarge the corpus typing denominator", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  for (const [i, status] of (["skipped", "partial"] as const).entries()) {
    const report = makeSyntheticReportV3({
      reportId: `20261126-${String(i + 1).padStart(32, "0")}`, canonicalDomain: `site${i}.example`
    });
    report.leadArm.keystrokes.fieldsTyped = 0;
    report.leadArm.keystrokes.fieldTypes = [];
    report.leadArm.probes.keystrokes = { status, reason: "input-readback-failed", omittedCount: 1 };
    await store.indexReport(report, { r2Key: report.reportId, visibility: "corpus" });
  }
  const stats = await store.getCorpusOverviewStats();
  assert.equal(stats.knownKeystrokeStatusSites, 2);
  assert.equal(stats.sitesWithKeystrokeLeaks, 0);
  assert.equal(stats.sitesWithKeystrokeProbeExercised, 0);
  assert.equal(stats.sitesWithKeystrokePartialCapture, 0);
});

test("typing coverage distinguishes incomplete tests from untested sites and unavailable history", () => {
  const { buildCorpusSummaryCardsV3 } = loadTsxModule<{
    buildCorpusSummaryCardsV3(stats: CorpusOverviewStatsV3): { value: string; sub: string }[];
  }>("app/_components/v3/CorpusSummaryCardsV3.tsx");
  const stats: CorpusOverviewStatsV3 = {
    totalReports: 27, distinctSites: 27, knownNetworkStatusSites: 27, measuredNetworkSites: 20,
    knownKeystrokeStatusSites: 27, sitesWithKeystrokeProbeExercised: 8, sitesWithKeystrokePartialCapture: 4,
    derivedCountsCurrentSites: 20, medianThirdPartyDomains: 1, sitesWithKeystrokeLeaks: 0,
    sitesWithCnameCloaks: 2, measuredCnameSites: 20, sitesWithServerSideTagging: 0,
    topEntities: [], topParentOrgs: []
  };
  const typing = buildCorpusSummaryCardsV3(stats)[2];
  assert.equal(typing.value, "None seen");
  assert.equal(typing.sub, "4 complete · 4 partial · 19 untested");
  const old = buildCorpusSummaryCardsV3({ ...stats, knownKeystrokeStatusSites: 20 })[2];
  assert.equal(old.sub, "4 complete · 4 partial · 12 untested · 7 unknown");
  for (const unavailable of [undefined, 9, -1]) {
    assert.equal(buildCorpusSummaryCardsV3({ ...stats, sitesWithKeystrokePartialCapture: unavailable })[2].value, "Unknown");
  }
  const unknownRow = makeIndexedRowV3({ networkProbeStatus: undefined, serverSideTaggingEndpoints: 2 });
  const legacy = { ...stats, totalReports: 1, distinctSites: 1, knownNetworkStatusSites: undefined };
  assert.equal(staticCorpusStatsV3({ stats: legacy, items: [unknownRow] }), legacy);
  assert.equal(buildCorpusSummaryCardsV3(legacy)[3].value, "Unknown");
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import React from "react";
import { evaluateFailOnRulesV3, evaluatePolicyGatesV3, formatDiffMarkdownV3, formatReportMarkdownV3, verifyReportV3Json } from "./v3/cli/formatters";
import { formatInvalidFailOnRulesStderrV3, runSblCli } from "./v3/cli/index";
import { diffToSarifV3, OLDER_SCANNER_RULE_DESCRIPTION_V3, reportToSarifV3 } from "./v3/cli/sarif";
import { renderReportV3Pdf, renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { buildFingerprintInitScriptV3 } from "./v3/probes/fingerprint-probe";
import { toPublicScanReportV3 } from "./v3/public-report";
import { findingsV3 } from "./v3/findings";
import { canonicalJsonV3, redactScanReportV3, reportV3Digest, serializePublicSeedReportV3 } from "./v3/redaction";
import { getV3RuntimeContext, hydrateV3SeedCorpus, resetV3RuntimeContextForTests } from "./v3/runtime/store-context";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { SCANNER_V3_VERSION } from "./v3/scanner";
import { buildArmSummaryV3, buildReportHighlightsV3, formatArmProbeCountV3 } from "./v3/scanner/summary";
import {
  DERIVED_COUNTS_VERSION_V3,
  isConsentClickTimeUnavailableV3,
  isPreV31ScannerVersionV3,
  isSingleWebgpuProbeOnlyV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  OLDER_SCANNER_WITHHELD_NOTICE_V3,
  validateScanReportV3,
  type CnameCloakV3,
  type ScanArmV3,
  type ScanReportV3
} from "./v3/schema";
import { filterStaticCorpusSnapshotV3, staticCorpusStatsV3, type StaticCorpusSnapshotV3 } from "./v3/corpus-snapshot-client";
import { lookupEntityV3 } from "./v3/entity-catalog";
import { createFsBlobStoreV3, PDF_RENDERER_VERSION_V3, pdfBlobKeyV3, reportBlobKeyV3 } from "./v3/storage/blob-store";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { PDF_RENDERER_VERSIONS_EVER_USED_V3 } from "./v3/pdf-renderer-version";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";
import {
  makeCompleteProbesV3,
  makeIndexedRowV3,
  makeLegacyStoredReportV3,
  makeSyntheticArmV3,
  makeSyntheticReportV3
} from "./v3-test-fixtures";
import { fixtureReportIndex } from "./v3-sqlite-fixtures";
import {
  assertPageMatchV3,
  assertPageNoMatchV3,
  loadTsxModule,
  renderTsxComponent,
  renderTsxElement
} from "./v3-test-render";

test("scanner version bumped past sbl-v3.0.0 and watch-diff marks mismatched scanner version or digests not comparable and hides deltas and entity chips", () => {
  assert.notEqual(SCANNER_V3_VERSION, "sbl-v3.0.0", "SCANNER_V3_VERSION must be bumped after rule changes");

  const previous = makeSyntheticReportV3({
    reportId: "20261120-11111111111111111111111111111111",
    scannedAt: "2026-11-20T12:00:00.000Z"
  });
  previous.provenance.scannerVersion = "sbl-v3.0.0";
  previous.leadArm.fingerprinting = [
    {
      kind: "canvas",
      count: 1,
      realms: ["main"],
      apis: ["canvas.toDataURL"],
      scriptDomains: [],
      evidence: {}
    }
  ];
  previous.leadArm.summary.fingerprintKindsCount = 1;

  const current = makeSyntheticReportV3({
    reportId: "20261126-22222222222222222222222222222222",
    scannedAt: "2026-11-26T12:00:00.000Z"
  });
  current.provenance.scannerVersion = SCANNER_V3_VERSION;
  current.leadArm.network = [
    ...current.leadArm.network,
    {
      ...current.leadArm.network[1],
      id: 3,
      domain: "static.adnetwork.example",
      registrableDomain: "adnetwork.example",
      url: "https://static.adnetwork.example/js/ld/ld.js",
      entity: {
        entity: "Example Ad Network",
        parentOrg: "Example Ad Corp",
        category: "advertising",
        region: "EU",
        confidence: "curated",
        matchedDomain: "adnetwork.example"
      }
    }
  ];
  current.leadArm.summary = buildArmSummaryV3({ ...current.leadArm, firstPartyDomain: current.canonicalDomain });
  assert.equal(current.leadArm.summary.thirdPartyDomains, 2);
  assert.equal(current.leadArm.summary.thirdPartyRequests, 2);

  const versionDiff = diffScanReportsV3(previous, current);
  assert.equal(versionDiff.comparability.status, "insufficient-evidence");
  assert.ok(
    versionDiff.comparability.reasons.some((r) => /not comparable/i.test(r) && /scanner version/i.test(r)),
    `expected scanner-version not-comparable reason, got ${JSON.stringify(versionDiff.comparability.reasons)}`
  );
  assert.equal(versionDiff.regressions.length, 0);
  assert.equal(versionDiff.improvements.length, 0);

  // Filter list digest mismatch affects only CNAME comparability (no separate "lists" family).
  const listChanged = makeSyntheticReportV3({
    reportId: "20261126-33333333333333333333333333333333",
    scannedAt: "2026-11-26T13:00:00.000Z"
  });
  listChanged.provenance.engineVersions.filterListsDigest = "b".repeat(64);
  const listDiff = diffScanReportsV3(current, listChanged);
  assert.equal(listDiff.comparability.status, "partial");
  assert.equal("lists" in listDiff.comparability.families, false);
  assert.equal(listDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.ok(listDiff.comparability.families.cname.reasons.some((r) => /not comparable/i.test(r) && /filter lists/i.test(r)));
  assert.equal(listDiff.comparability.families.network.status, "comparable");
  assert.equal(listDiff.regressions.length, 0);

  // Entity catalog digest mismatch affects only entity-based families (entities, cname, policy).
  const catalogChanged = makeSyntheticReportV3({
    reportId: "20261126-44444444444444444444444444444444",
    scannedAt: "2026-11-26T14:00:00.000Z"
  });
  catalogChanged.provenance.engineVersions.entityCatalogDigest = "catalog-digest-v2";
  const catalogDiff = diffScanReportsV3(current, catalogChanged);
  assert.equal(catalogDiff.comparability.status, "partial");
  assert.equal(catalogDiff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(catalogDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.ok(
    catalogDiff.comparability.families.entities.reasons.some((r) => /not comparable/i.test(r) && /entity catalog/i.test(r))
  );
  assert.equal(catalogDiff.comparability.families.network.status, "comparable");
  assert.equal(catalogDiff.regressions.length, 0);

  // SiteHistoryViewV3 must hide raw delta cards and +Entity/-Entity chips when visits are not comparable.
  const historyRows = [
    makeIndexedRowV3({ reportId: current.reportId, scannedAt: current.scannedAt }),
    makeIndexedRowV3({ reportId: previous.reportId, scannedAt: previous.scannedAt })
  ];
  const notComparableHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: historyRows,
    initialDiff: { ...versionDiff, entitiesAdded: ["Example Ad Network"] }
  });
  assertPageMatchV3(notComparableHtml, /not comparable/i);
  assertPageNoMatchV3(notComparableHtml, /Change in third-party domains/);
  assertPageNoMatchV3(notComparableHtml, /Change in third-party requests/);
  assertPageNoMatchV3(notComparableHtml, /Change in cookies/);
  assertPageNoMatchV3(notComparableHtml, /\+ Entity:/);
  assertPageNoMatchV3(notComparableHtml, /Entity: Example Ad Network/);
});

function findElementPropsByComponentName(node: unknown, targetName: string): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findElementPropsByComponentName(item, targetName);
      if (found) return found;
    }
    return null;
  }
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof el.type === "function" && (el.type as { name?: string }).name === targetName) {
    return el.props ?? null;
  }
  if (el.props && "children" in el.props) {
    return findElementPropsByComponentName(el.props.children, targetName);
  }
  return null;
}

// Exercise the actual server-to-client boundary. The page sends compact
// props to Permalink, which reconstructs the report for ReportViewV3.
function readPermalinkReport(tree: unknown) {
  const props = findElementPropsByComponentName(tree, "Permalink");
  assert.ok(props?.report, "the report page must send its report to Permalink");
  const serializedProps = JSON.stringify(props);
  const reports: ScanReportV3[] = [];
  const { Permalink } = loadTsxModule<{ Permalink: React.ComponentType<Record<string, unknown>> }>(
    "app/v3/reports/[id]/permalink.tsx",
    {
      "@/app/_components/v3/ReportViewV3": {
        ReportViewV3: ({ report }: { report: ScanReportV3 }) => {
          reports.push(report);
          return null;
        }
      }
    }
  );
  renderTsxElement(React.createElement(Permalink, JSON.parse(serializedProps)));
  assert.equal(reports.length, 1, "Permalink must supply one reconstructed report to the viewer");
  return { serializedProps, report: reports[0] };
}

test("public JSON route, report page props, and PDF HTML drop legacy dark-pattern scores, flags, and stored highlight titles", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-public-view-"));
  const prevDataDir = process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
  const prevSeedDir = process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR;
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = dir;
  process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = "none";

  t.after(async () => {
    if (prevDataDir === undefined) delete process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
    else process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = prevDataDir;
    if (prevSeedDir === undefined) delete process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR;
    else process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = prevSeedDir;
    await rm(dir, { recursive: true, force: true });
  });

  const legacy = makeLegacyStoredReportV3();
  assert.equal(legacy.comparisonArms.length, 1, "legacy fixture must carry a comparison arm to test comparison sanitizers");
  assert.equal(legacy.comparisons.length, 1, "legacy fixture must carry a comparison delta to test comparison sanitizers");
  assert.equal((legacy.comparisonArms[0].summary as Record<string, unknown>).darkPatternScore, 60);
  assert.equal((legacy.comparisonArms[0].consent.banner as Record<string, unknown>).darkPatternScore, 60);
  assert.equal((legacy.comparisons[0] as Record<string, unknown>).darkPatternScoreDelta, -15);
  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  const key = reportBlobKeyV3(legacy.reportId);
  await blobStore.putJson(key, JSON.stringify(legacy));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  let indexedDigest = "";
  try {
    await store.indexReport(legacy, { r2Key: key, visibility: "public" });
    const meta = await store.getReportMeta(legacy.reportId);
    assert.ok(meta, "expected indexed report metadata");
    indexedDigest = meta.reportDigest;
  } finally {
    close();
  }

  // 1. JSON API route (`GET /api/v3/reports/[id]`) must strip legacy scores, flags, and stored highlight titles across lead arm, comparison arms, and comparisons.
  const jsonRoute = loadTsxModule<{
    GET: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  }>("app/api/v3/reports/[id]/route.ts");
  const jsonResp = await jsonRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${legacy.reportId}`),
    { params: Promise.resolve({ id: legacy.reportId }) }
  );
  assert.equal(jsonResp.status, 200);
  const jsonBody = await jsonResp.text();
  assertPageNoMatchV3(
    jsonBody,
    /darkPatternScore|darkPatternFlags|darkPatternScoreDelta|clicksToAccept|clicksToReject|preselected-categories/
  );
  assertPageNoMatchV3(jsonBody, /75\/100|reject-hidden-in-settings|Legacy stored highlight title/);
  const parsedJson = JSON.parse(jsonBody) as ScanReportV3;
  assert.match(jsonResp.headers.get("link") ?? "", /\?view=findings/);
  const companion = await jsonRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${legacy.reportId}?view=findings`),
    { params: Promise.resolve({ id: legacy.reportId }) }
  );
  assert.equal(companion.status, 200);
  assert.equal(companion.headers.get("cache-control"), jsonResp.headers.get("cache-control"));
  assert.deepEqual(await companion.json(), {
    sourceSha256: createHash("sha256").update(jsonBody).digest("hex"), root: "",
    ...findingsV3(toPublicScanReportV3(parsedJson, "display"))
  });
  assert.equal(parsedJson.comparisonArms.length, 1);
  assert.equal(parsedJson.comparisons.length, 1);
  assert.equal("darkPatternScore" in parsedJson.comparisonArms[0].summary, false);
  assert.equal("darkPatternScore" in parsedJson.comparisonArms[0].consent.banner, false);
  assert.equal("darkPatternFlags" in parsedJson.comparisonArms[0].consent.banner, false);
  assert.equal("darkPatternScoreDelta" in parsedJson.comparisons[0], false);
  assert.deepEqual(validateScanReportV3(parsedJson), []);

  // 2. Report page (`app/v3/reports/[id]/page.tsx`) must pass only the sanitized public view in props to ReportViewV3.
  const pageMod = loadTsxModule<{
    default: (ctx: { params: Promise<{ id: string }> }) => Promise<unknown>;
  }>("app/v3/reports/[id]/page.tsx");
  const pageTree = await pageMod.default({ params: Promise.resolve({ id: legacy.reportId }) });
  const { serializedProps, report: displayed } = readPermalinkReport(pageTree);
  assert.deepEqual(displayed, parsedJson, "the viewer must receive the same sanitized evidence as the JSON route");
  assertPageNoMatchV3(
    serializedProps,
    /darkPatternScore|darkPatternFlags|darkPatternScoreDelta|clicksToAccept|clicksToReject|preselected-categories/
  );
  assertPageNoMatchV3(serializedProps, /75\/100|reject-hidden-in-settings|Legacy stored highlight title/);

  // 3. PDF print HTML route & direct renderer must drop legacy scores, flags, and stored highlight titles.
  const pdfRoute = loadTsxModule<{
    GET: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  }>("app/api/v3/reports/[id]/pdf/route.ts");
  const pdfHtmlResp = await pdfRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${legacy.reportId}/pdf?format=html`),
    { params: Promise.resolve({ id: legacy.reportId }) }
  );
  assert.equal(pdfHtmlResp.status, 200);
  const pdfHtml = await pdfHtmlResp.text();
  assertPageNoMatchV3(
    pdfHtml,
    /darkPatternScore|darkPatternFlags|darkPatternScoreDelta|75\/100|reject-hidden-in-settings|preselected-categories|Legacy stored highlight title/
  );
  assert.ok(
    pdfHtml.includes(`Canonical SHA-256: ${indexedDigest}.`),
    `PDF route HTML footer Canonical SHA-256 must match index digest ${indexedDigest}`
  );
  const directHtml = renderReportV3PrintHtml(legacy);
  assertPageNoMatchV3(
    directHtml,
    /darkPatternScore|darkPatternFlags|darkPatternScoreDelta|75\/100|reject-hidden-in-settings|preselected-categories|Legacy stored highlight title/
  );
  assert.ok(
    directHtml.includes(`Canonical SHA-256: ${indexedDigest}.`),
    `Direct PDF print HTML footer Canonical SHA-256 must match index digest ${indexedDigest}`
  );
  const servedDigest = createHash("sha256").update(canonicalJsonV3(parsedJson)).digest("hex");
  assert.notEqual(servedDigest, indexedDigest);
  for (const html of [pdfHtml, directHtml]) {
    assert.ok(html.includes(`Public JSON. Canonical SHA-256: ${servedDigest}.`));
    assert.ok(html.includes(`Redacted source report. Canonical SHA-256: ${indexedDigest}.`));
  }
});

test("the report routes, page and watch diff serve a report with no index row until seven days after its scan, and a row's expiry still wins", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-servable-routes-"));
  const prevDataDir = process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
  const prevSeedDir = process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR;
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = dir;
  process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = "none";

  t.after(async () => {
    if (prevDataDir === undefined) delete process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
    else process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = prevDataDir;
    if (prevSeedDir === undefined) delete process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR;
    else process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = prevSeedDir;
    await rm(dir, { recursive: true, force: true });
  });

  const day = 86_400_000;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  // No row, scanned a day ago: served. No row, scanned eight days ago: not found.
  const fresh = makeSyntheticReportV3({ reportId: "20261207-aaaa0000aaaa0000aaaa0000aaaa0001", canonicalDomain: "fresh-norow.example", scannedAt: ago(day) });
  const stale = makeSyntheticReportV3({ reportId: "20261130-aaaa0000aaaa0000aaaa0000aaaa0002", canonicalDomain: "stale-norow.example", scannedAt: ago(8 * day) });
  // A live row, the watch diff's other side.
  const indexed = makeSyntheticReportV3({ reportId: "20261207-aaaa0000aaaa0000aaaa0000aaaa0003", canonicalDomain: "indexed.example", scannedAt: ago(day) });
  // A row that has expired, on a report scanned two days ago: the row wins.
  const expiredRow = makeSyntheticReportV3({ reportId: "20261206-aaaa0000aaaa0000aaaa0000aaaa0004", canonicalDomain: "expired-row.example", scannedAt: ago(2 * day) });

  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  for (const report of [fresh, stale, indexed, expiredRow]) {
    await blobStore.putJson(reportBlobKeyV3(report.reportId), JSON.stringify(report));
  }
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  try {
    await store.indexReport(indexed, {
      r2Key: reportBlobKeyV3(indexed.reportId),
      visibility: "unlisted",
      expiresAt: new Date(Date.now() + 6 * day).toISOString()
    });
    await store.indexReport(expiredRow, {
      r2Key: reportBlobKeyV3(expiredRow.reportId),
      visibility: "unlisted",
      expiresAt: ago(60_000)
    });
    assert.equal(await store.getReportMeta(fresh.reportId), null);
    assert.equal(await store.getReportMeta(stale.reportId), null);
  } finally {
    close();
  }

  type RouteModule = { GET: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response> };
  const jsonRoute = loadTsxModule<RouteModule>("app/api/v3/reports/[id]/route.ts");
  const pdfRoute = loadTsxModule<RouteModule>("app/api/v3/reports/[id]/pdf/route.ts");
  const pageMod = loadTsxModule<{ default: (ctx: { params: Promise<{ id: string }> }) => Promise<unknown> }>(
    "app/v3/reports/[id]/page.tsx"
  );
  const diffRoute = loadTsxModule<{ GET: (req: Request) => Promise<Response> }>("app/api/v3/watches/diff/route.ts");
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const jsonStatus = async (id: string) =>
    (await jsonRoute.GET(new Request(`https://sitebehavior.org/api/v3/reports/${id}`), params(id))).status;
  const pdfHtmlStatus = async (id: string) =>
    (await pdfRoute.GET(new Request(`https://sitebehavior.org/api/v3/reports/${id}/pdf?format=html`), params(id))).status;
  const diffStatus = async (previous: string, current: string) =>
    (await diffRoute.GET(new Request(`https://sitebehavior.org/api/v3/watches/diff?previous=${previous}&current=${current}`)))
      .status;
  // The test loader stands in for next/navigation: its notFound() throws this message.
  const isNotFound = (error: unknown) => (error as Error).message === "NEXT_NOT_FOUND";

  // 1. JSON route.
  const freshJson = await jsonRoute.GET(new Request(`https://sitebehavior.org/api/v3/reports/${fresh.reportId}`), params(fresh.reportId));
  assert.equal(freshJson.status, 200, "a report with no row, scanned a day ago");
  assert.equal(freshJson.headers.get("cache-control"), "private, no-store");
  assert.equal((JSON.parse(await freshJson.text()) as ScanReportV3).reportId, fresh.reportId);
  assert.equal(await jsonStatus(stale.reportId), 404, "a report with no row, scanned eight days ago");
  assert.equal(await jsonStatus(expiredRow.reportId), 404, "a report whose row has expired");

  // 2. PDF route (print HTML, which reads the same way as the PDF).
  assert.equal(await pdfHtmlStatus(fresh.reportId), 200);
  assert.equal(await pdfHtmlStatus(stale.reportId), 404);
  assert.equal(await pdfHtmlStatus(expiredRow.reportId), 404);

  // 3. Report page.
  const freshTree = await pageMod.default(params(fresh.reportId));
  assert.equal(readPermalinkReport(freshTree).report.reportId, fresh.reportId);
  await assert.rejects(pageMod.default(params(stale.reportId)), isNotFound);
  await assert.rejects(pageMod.default(params(expiredRow.reportId)), isNotFound);

  // 4. Watch diff, with the unservable report on either side.
  assert.equal(await diffStatus(indexed.reportId, fresh.reportId), 200);
  assert.equal(await diffStatus(indexed.reportId, stale.reportId), 404);
  assert.equal(await diffStatus(stale.reportId, indexed.reportId), 404);
  assert.equal(await diffStatus(expiredRow.reportId, indexed.reportId), 404);
});

// Production serves public/v3 as plain static files, so no read-time projection
// hides a field there: the committed files themselves must carry none of the
// removed score fields, and each must still match its manifest entry so cold
// starts hydrate it.
async function verifyCommittedSeedDirV3(seedDir: string): Promise<string[]> {
  const manifestText = await readFile(path.join(seedDir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestText) as {
    schemaVersion: number;
    reports: {
      reportId: string;
      canonicalDomain?: string;
      scannedAt?: string;
      file: string;
      sha256: string;
      bytes: number;
      reportDigest?: string;
      entityCount?: number;
      beaconCount?: number;
    }[];
  };
  assert.equal(manifest.schemaVersion, 1);
  assert.ok(Array.isArray(manifest.reports) && manifest.reports.length > 0, "the manifest must list at least one report");

  const problems: string[] = [];
  const removedScoreKey = /^(darkPattern|clicksTo)|^sitesWithDarkPatterns$/i;
  const walk = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${where}[${index}]`));
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (removedScoreKey.test(key)) problems.push(`${where}.${key}`);
        walk(child, `${where}.${key}`);
      }
    }
  };

  const listed = new Set<string>();
  const seenReportIds = new Set<string>();
  const seenFiles = new Set<string>();
  const { store: memIndex, close: closeMemIndex } = await openNodeSqliteReportIndex(":memory:");
  try {
  for (const entry of manifest.reports) {
    if (seenReportIds.has(entry.reportId)) {
      problems.push(`${entry.reportId}: duplicate reportId in manifest`);
    }
    seenReportIds.add(entry.reportId);
    if (seenFiles.has(entry.file)) {
      problems.push(`${entry.file}: duplicate file in manifest`);
    }
    seenFiles.add(entry.file);
    if (entry.file !== `reports/${entry.reportId}.json`) problems.push(`${entry.reportId}: file ${entry.file}`);
    listed.add(`${entry.reportId}.json`);
    const text = await readFile(path.join(seedDir, "reports", `${entry.reportId}.json`), "utf8");
    if (createHash("sha256").update(text, "utf8").digest("hex") !== entry.sha256) problems.push(`${entry.file}: sha256`);
    if (Buffer.byteLength(text, "utf8") !== entry.bytes) problems.push(`${entry.file}: bytes`);
    const report = JSON.parse(text) as ScanReportV3;
    if (report.reportId !== entry.reportId) problems.push(`${entry.file}: reportId`);
    if (entry.canonicalDomain !== report.canonicalDomain) {
      problems.push(`${entry.file}: canonicalDomain (${String(entry.canonicalDomain)} !== ${report.canonicalDomain})`);
    }
    if (entry.scannedAt !== report.scannedAt) {
      problems.push(`${entry.file}: scannedAt (${String(entry.scannedAt)} !== ${report.scannedAt})`);
    }
    const expectedDigest = reportV3Digest(report);
    if (entry.reportDigest !== expectedDigest) {
      problems.push(`${entry.file}: reportDigest (${String(entry.reportDigest)} !== ${expectedDigest})`);
    }
    const expectedCounts = memIndex.expectedChildRowCounts(report);
    if (entry.entityCount !== expectedCounts.entityCount) {
      problems.push(`${entry.file}: entityCount (${String(entry.entityCount)} !== ${expectedCounts.entityCount})`);
    }
    if (entry.beaconCount !== expectedCounts.beaconCount) {
      problems.push(`${entry.file}: beaconCount (${String(entry.beaconCount)} !== ${expectedCounts.beaconCount})`);
    }
    if (validateScanReportV3(report).length > 0) problems.push(`${entry.file}: schema`);
    if (canonicalJsonV3(report) !== canonicalJsonV3(redactScanReportV3(report))) {
      problems.push(`${entry.file}: not a redaction fixed point`);
    }
    // A published seed is a fixed point of its original projection. Today's
    // reader can withhold derived highlights, never change the observations.
    const projectedText = JSON.stringify(toPublicScanReportV3(report, "seed"));
    if (projectedText !== text) {
      problems.push(`${entry.file}: not a public-view fixed point (toPublicScanReportV3 mutates committed bytes)`);
    }
    const current = toPublicScanReportV3(report);
    if (JSON.stringify({ ...current, highlights: report.highlights }) !== text) {
      problems.push(`${entry.file}: reader changed the recorded measurement`);
    }
    if (JSON.stringify(toPublicScanReportV3(current)) !== JSON.stringify(current)) {
      problems.push(`${entry.file}: current JSON changes when reopened`);
    }
    const verifyVerdict = verifyReportV3Json(projectedText, { manifestJson: manifestText });
    if (!verifyVerdict.ok || verifyVerdict.manifestMatched !== true) {
      problems.push(`${entry.file}: projected public JSON fails sbl verify (${verifyVerdict.issues.join("; ")})`);
    }
    walk(report, entry.file);
    for (const highlight of report.highlights ?? []) {
      if (/dark-pattern/i.test(`${highlight.title} ${highlight.detail}`)) problems.push(`${entry.file}: highlight ${highlight.id}`);
    }
  }
  } finally {
    closeMemIndex();
  }
  walk(manifest, "manifest.json");
  walk(JSON.parse(await readFile(path.join(seedDir, "corpus-snapshot.json"), "utf8")), "corpus-snapshot.json");
  for (const name of await readdir(path.join(seedDir, "reports"))) {
    if (name.endsWith(".json") && !listed.has(name)) problems.push(`reports/${name}: not in the manifest`);
  }
  return problems;
}

test("committed public/v3 seed files match their manifest, validate, and carry no removed score fields", async () => {
  assert.deepEqual(await verifyCommittedSeedDirV3(path.join(process.cwd(), "public", "v3")), []);
});

test("the committed corpus snapshot's stats and rows equal what the index computes from the committed reports", async () => {
  const seedDir = path.join(process.cwd(), "public", "v3");
  const manifest = JSON.parse(await readFile(path.join(seedDir, "manifest.json"), "utf8")) as {
    reports: Array<{ reportId: string }>;
  };
  const snapshot = JSON.parse(await readFile(path.join(seedDir, "corpus-snapshot.json"), "utf8")) as StaticCorpusSnapshotV3;
  assert.ok(manifest.reports.length > 0, "the committed corpus lists no report");
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    // Index the committed public reports the way scripts/seed-v3-corpus.mjs indexes them.
    for (const entry of manifest.reports) {
      const text = await readFile(path.join(seedDir, "reports", `${entry.reportId}.json`), "utf8");
      const report = JSON.parse(text) as ScanReportV3;
      await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    }
    const computedStats = JSON.parse(JSON.stringify(await store.getCorpusOverviewStats())) as Record<string, unknown>;
    // A committed snapshot can predate the separate partial-visit counters.
    // Compare all recorded fields plus the two counts derived from its rows.
    const snapshotStats: Record<string, unknown> = staticCorpusStatsV3(snapshot);
    const statKeys = [...new Set([...Object.keys(snapshotStats), ...Object.keys(computedStats)])].sort();
    assert.ok(statKeys.includes("medianThirdPartyDomains"), "the snapshot stats name no median");
    const differingStats = statKeys.filter(
      (key) => JSON.stringify(snapshotStats[key]) !== JSON.stringify(computedStats[key])
    );
    assert.deepEqual(differingStats, [], "corpus-snapshot.json stats differ from the index; regenerate the snapshot");

    const { items } = await store.queryCorpus({ visibility: "all-public", latestPerSite: true, limit: 200 });
    const computedItems = JSON.parse(JSON.stringify(items)) as Array<Record<string, unknown>>;
    assert.equal(snapshot.items.length, computedItems.length);
    assert.ok(computedItems.length > 0, "the index returned no corpus row");
    const differingItems = computedItems
      .map((item, index) => (JSON.stringify(item) === JSON.stringify(snapshot.items[index]) ? null : String(item.reportId)))
      .filter((reportId): reportId is string => reportId !== null);
    assert.deepEqual(differingItems, [], "corpus-snapshot.json rows differ from the index; regenerate the snapshot");

    // Verify every snapshot reportDigest matches the canonical redacted report digest directly.
    for (const entry of manifest.reports) {
      const text = await readFile(path.join(seedDir, "reports", `${entry.reportId}.json`), "utf8");
      const report = JSON.parse(text) as ScanReportV3;
      const snapRow = snapshot.items.find((item) => item.reportId === entry.reportId);
      assert.ok(snapRow, `missing snapshot item for ${entry.reportId}`);
      assert.equal(snapRow.reportDigest, reportV3Digest(report), `snapshot digest mismatch for ${entry.reportId}`);
    }
  } finally {
    close();
  }
});

test("upgrading an affected corpus report updates public JSON, canonical index digest, and versioned PDF cache while preserving same-ID non-corpus rows", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-redaction-upgrade-"));
  const dataDir = path.join(dir, "data");
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  // Freeze Date so the non-corpus expiry cannot go stale over time.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T00:00:00.000Z") });

  // Explicitly clear every remote storage/index/worker env var so this test
  // stays 100% local even on a credentialed machine.
  const envKeys = [
    "SITE_BEHAVIOR_LAB_V3_DATA_DIR",
    "SITE_BEHAVIOR_LAB_V3_SEED_DIR",
    "SITE_BEHAVIOR_LAB_REPORT_STORE_DIR",
    "SITE_BEHAVIOR_LAB_R2_ENDPOINT",
    "SITE_BEHAVIOR_LAB_R2_BUCKET",
    "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID",
    "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY",
    "CLOUDFLARE_D1_DATABASE_ID",
    "CLOUDFLARE_D1_API_TOKEN",
    "SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_BROWSER_RENDERING_API_TOKEN",
    "CLOUDFLARE_API_BASE_URL"
  ] as const;
  const savedEnv = new Map<string, string | undefined>(envKeys.map((k) => [k, process.env[k]]));
  const origFetch = globalThis.fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await resetV3RuntimeContextForTests();
    for (const [k, v] of savedEnv.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  // Synthetic IDs keep the test completely decoupled from real committed seed IDs.
  const affectedId = "20261204-deadbeef000000000000000000000001";
  const nonCorpusId = "20261204-deadbeef000000000000000000000002";
  const oldAssetToken = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const oldTrackingToken = "CLPgyOCDupgDFUFuRwEd6Y4mgA1234";

  const oldReport = makeSyntheticReportV3({
    reportId: affectedId,
    scannedAt: "2026-12-04T15:08:54.925Z"
  });
  oldReport.leadArm.network.push(
    {
      id: 101,
      phase: "passive-load",
      url: `https://${oldReport.canonicalDomain}/sites/default/files/css/css_${oldAssetToken}.css`,
      domain: oldReport.canonicalDomain,
      registrableDomain: oldReport.canonicalDomain,
      method: "GET",
      resourceType: "stylesheet",
      status: 200,
      thirdParty: false,
      protocol: "h2",
      encodedBytes: 4_000,
      startedAtMs: 50,
      durationMs: 20,
      redirectChain: [],
      requestHeaders: {},
      responseHeaders: {},
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: { type: "parser" }
    },
    {
      id: 102,
      phase: "passive-load",
      url: `https://4468676.fls.doubleclick.net/activityi;dc_pre=${oldTrackingToken}`,
      domain: "4468676.fls.doubleclick.net",
      registrableDomain: "doubleclick.net",
      method: "GET",
      resourceType: "image",
      status: 200,
      thirdParty: true,
      protocol: "h2",
      encodedBytes: 250,
      startedAtMs: 90,
      durationMs: 15,
      redirectChain: [],
      requestHeaders: {},
      responseHeaders: {},
      entity: {
        entity: "Google Ads / DoubleClick",
        parentOrg: "Alphabet",
        category: "advertising",
        region: "US",
        confidence: "curated",
        matchedDomain: "doubleclick.net"
      },
      shields: {
        matched: true,
        shouldBlockStandard: true,
        shouldBlockAggressive: true,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: { type: "other" }
    }
  );
  oldReport.leadArm.summary = buildArmSummaryV3({ ...oldReport.leadArm, firstPartyDomain: oldReport.canonicalDomain });
  const { report: correctedReport, serialized: correctedRaw } = serializePublicSeedReportV3(oldReport);
  const canonicalDigest = reportV3Digest(correctedReport);

  const nonCorpusBase = makeSyntheticReportV3({
    reportId: nonCorpusId,
    canonicalDomain: "unlisted-same-id.example",
    scannedAt: "2026-12-04T15:06:42.748Z"
  });
  const { report: nonCorpusSeedReport, serialized: nonCorpusSeedRaw } = serializePublicSeedReportV3(nonCorpusBase);

  const affectedEntry = {
    reportId: affectedId,
    canonicalDomain: correctedReport.canonicalDomain,
    scannedAt: correctedReport.scannedAt,
    file: `reports/${affectedId}.json`,
    sha256: createHash("sha256").update(correctedRaw, "utf8").digest("hex"),
    bytes: Buffer.byteLength(correctedRaw, "utf8")
  };
  const nonCorpusEntry = {
    reportId: nonCorpusId,
    canonicalDomain: nonCorpusSeedReport.canonicalDomain,
    scannedAt: nonCorpusSeedReport.scannedAt,
    file: `reports/${nonCorpusId}.json`,
    sha256: createHash("sha256").update(nonCorpusSeedRaw, "utf8").digest("hex"),
    bytes: Buffer.byteLength(nonCorpusSeedRaw, "utf8")
  };

  await writeFile(path.join(seedDir, affectedEntry.file), correctedRaw, "utf8");
  await writeFile(path.join(seedDir, nonCorpusEntry.file), nonCorpusSeedRaw, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:09:23.464Z",
      reports: [affectedEntry, nonCorpusEntry]
    }),
    "utf8"
  );

  // Preload old primary JSON, old indexed corpus digest, and old v4 cached PDF, plus a same-ID unlisted row.
  const oldPrimaryJson = JSON.stringify(oldReport);
  const oldStaleDigest = "1".repeat(64);
  const oldV4PdfKey = pdfBlobKeyV3(affectedId, undefined, "v4");
  const currentPdfKey = pdfBlobKeyV3(affectedId, undefined, PDF_RENDERER_VERSION_V3, canonicalDigest);
  assert.notEqual(currentPdfKey, oldV4PdfKey, "corrected PDFs must use a renderer cache version newer than v4");
  const oldPdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\nOLD_UNCLEAN_V4_CACHED_PDF\n"));

  const primaryBlobStore = createFsBlobStoreV3(path.join(dataDir, "blobs"));
  await primaryBlobStore.putJson(reportBlobKeyV3(affectedId), oldPrimaryJson);
  await primaryBlobStore.putBinary(oldV4PdfKey, oldPdfBytes, "application/pdf");

  const unlistedPrimaryJson = JSON.stringify({
    ...nonCorpusSeedReport,
    finalUrl: "https://unlisted-same-id.example/private-unlisted-copy"
  });
  const unlistedPdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\nUNLISTED_KEEP_PDF\n"));
  const unlistedExpiry = "2026-12-28T00:00:00.000Z";
  await primaryBlobStore.putJson(reportBlobKeyV3(nonCorpusId), unlistedPrimaryJson);
  await primaryBlobStore.putBinary(pdfBlobKeyV3(nonCorpusId), unlistedPdfBytes, "application/pdf");

  const sqlitePath = path.join(dataDir, "v3-index.sqlite");
  const { store: seedDb, close: closeSeedDb } = await openNodeSqliteReportIndex(sqlitePath);
  try {
    await seedDb.indexReport(correctedReport, {
      r2Key: reportBlobKeyV3(affectedId),
      visibility: "corpus"
    });
    await seedDb.indexReport(nonCorpusSeedReport, {
      r2Key: reportBlobKeyV3(nonCorpusId),
      visibility: "unlisted",
      expiresAt: unlistedExpiry
    });
  } finally {
    closeSeedDb();
  }
  const rawSqlite = new DatabaseSync(sqlitePath);
  rawSqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run(oldStaleDigest, affectedId);
  rawSqlite.close();

  // Mock only the Cloudflare Browser Rendering endpoint; reject any unexpected outbound request.
  const capturedPdfHtml: string[] = [];
  const freshPdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\nFRESH_CORRECTED_V5_PDF\n"));
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://cf-mock.invalid/accounts/acct-test/browser-rendering/pdf") {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { html?: string };
      capturedPdfHtml.push(parsed.html ?? "");
      return new Response(Buffer.from(freshPdfBytes), {
        status: 200,
        headers: { "content-type": "application/pdf" }
      });
    }
    throw new Error(`Unexpected network call in isolated upgrade test: ${url}`);
  }) as typeof fetch;

  for (const k of envKeys) delete process.env[k];
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = dataDir;
  process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR = seedDir;
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct-test";
  process.env.CLOUDFLARE_API_TOKEN = "token-test";
  process.env.CLOUDFLARE_API_BASE_URL = "https://cf-mock.invalid";
  await resetV3RuntimeContextForTests();

  const jsonRoute = loadTsxModule<{
    GET: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  }>("app/api/v3/reports/[id]/route.ts");
  const pdfRoute = loadTsxModule<{
    GET: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  }>("app/api/v3/reports/[id]/pdf/route.ts");

  // 1. Public JSON route must serve the corrected report (not the old preloaded primary JSON).
  const jsonResp = await jsonRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${affectedId}`),
    { params: Promise.resolve({ id: affectedId }) }
  );
  assert.equal(jsonResp.status, 200);
  const servedJson = await jsonResp.text();
  assert.ok(!servedJson.includes(oldAssetToken), "public JSON must not serve unredacted asset token");
  assert.ok(!servedJson.includes(oldTrackingToken), "public JSON must not serve unredacted tracking token");
  assert.ok(servedJson.includes("[redacted-token].css"), "public JSON must preserve .css asset extension");

  // 2. Runtime context must be strictly local SQLite, and index must carry the canonical digest.
  const ctx = await getV3RuntimeContext();
  assert.equal(ctx.indexBackend, "sqlite");
  const upgradedMeta = await ctx.reportIndex.getReportMeta(affectedId);
  assert.equal(upgradedMeta?.visibility, "corpus");
  assert.equal(upgradedMeta?.reportDigest, canonicalDigest);

  // 3. Even if the old v4 PDF survived a failed delete or was refilled by an older replica,
  //    the public PDF route must not return it; it renders and caches under the v5 key.
  await primaryBlobStore.putBinary(oldV4PdfKey, oldPdfBytes, "application/pdf");
  const pdfResp1 = await pdfRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${affectedId}/pdf`),
    { params: Promise.resolve({ id: affectedId }) }
  );
  assert.equal(pdfResp1.status, 200);
  assert.equal(pdfResp1.headers.get("x-sbl-pdf-source"), "cloudflare-browser-rendering");
  const pdfBody1 = Buffer.from(await pdfResp1.arrayBuffer()).toString("utf8");
  assert.equal(pdfBody1, Buffer.from(freshPdfBytes).toString("utf8"));
  assert.equal(capturedPdfHtml.length, 1);
  assert.ok(
    capturedPdfHtml[0].includes(`Canonical SHA-256: ${canonicalDigest}.`),
    `fresh PDF print HTML must carry canonical digest ${canonicalDigest}`
  );
  assert.deepEqual(await primaryBlobStore.getBinary(currentPdfKey), freshPdfBytes);
  assert.deepEqual(
    await primaryBlobStore.getBinary(oldV4PdfKey),
    oldPdfBytes,
    "old v4 PDF still present on disk proves the v5 cache key never serves a stale v4 PDF even when deletion fails"
  );

  // Second hydration pass must change nothing and must leave the fresh cached v5 PDF intact.
  const secondHydrate = await hydrateV3SeedCorpus(ctx.reportIndex, seedDir, primaryBlobStore);
  assert.deepEqual(secondHydrate, { hydrated: 0, skipped: 2, rejected: 0 });
  const pdfResp2 = await pdfRoute.GET(
    new Request(`https://sitebehavior.org/api/v3/reports/${affectedId}/pdf`),
    { params: Promise.resolve({ id: affectedId }) }
  );
  assert.equal(pdfResp2.status, 200);
  assert.equal(pdfResp2.headers.get("x-sbl-pdf-source"), "filesystem-cache");
  assert.equal(capturedPdfHtml.length, 1, "second PDF request should serve the newly cached corrected v5 PDF");

  // 4. Same-ID non-corpus row retains its visibility, expiry, primary JSON, and cached PDF.
  const unlistedMeta = await ctx.reportIndex.getReportMeta(nonCorpusId);
  assert.equal(unlistedMeta?.visibility, "unlisted");
  assert.equal(unlistedMeta?.expiresAt, unlistedExpiry);
  assert.equal(await primaryBlobStore.getJson(reportBlobKeyV3(nonCorpusId)), unlistedPrimaryJson);
  assert.deepEqual(await primaryBlobStore.getBinary(pdfBlobKeyV3(nonCorpusId)), unlistedPdfBytes);
});

test("the corpus median of third-party domains averages the two middle values when the count of complete visits is even", async () => {
  const indexCounts = async (counts: number[]) => {
    const { store, close } = await openNodeSqliteReportIndex(":memory:");
    try {
      for (const [index, thirdPartyDomains] of counts.entries()) {
        const report = makeSyntheticReportV3({
          reportId: `20261204-${String(index).padStart(32, "0")}`,
          canonicalDomain: `site${index}.example`
        });
        report.leadArm.summary.thirdPartyDomains = thirdPartyDomains;
        await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
      }
      return await store.getCorpusOverviewStats();
    } finally {
      close();
    }
  };

  // The ten complete visits of the 2026-12-04 corpus, in a scrambled order.
  const ten = await indexCounts([84, 0, 41, 3, 75, 0, 14, 72, 5, 0]);
  assert.equal(ten.measuredNetworkSites, 10);
  assert.equal(ten.medianThirdPartyDomains, 9.5);

  const eleven = await indexCounts([84, 0, 41, 3, 75, 0, 14, 72, 5, 0, 100]);
  assert.equal(eleven.measuredNetworkSites, 11);
  assert.equal(eleven.medianThirdPartyDomains, 14);

  const two = await indexCounts([7, 2]);
  assert.equal(two.measuredNetworkSites, 2);
  assert.equal(two.medianThirdPartyDomains, 4.5);

  const one = await indexCounts([6]);
  assert.equal(one.measuredNetworkSites, 1);
  assert.equal(one.medianThirdPartyDomains, 6);
});

test("PDF cache key includes renderer version so stale pre-fix cached PDFs are not served", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-pdf-key-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.5.0";
  report.leadArm.probes.network = { status: "partial", reason: "proxy-capture-limit-reached", omittedCount: 123 };
  const store = createFsBlobStoreV3(dir);
  const oldKey = `v3/pdfs/${report.reportId}.pdf`;
  const v8Key = pdfBlobKeyV3(report.reportId, undefined, "v8", reportV3Digest(report));
  const v10Key = pdfBlobKeyV3(report.reportId, undefined, "v10", reportV3Digest(report));
  const v11Key = pdfBlobKeyV3(report.reportId, undefined, "v11", reportV3Digest(report));
  const v12Key = pdfBlobKeyV3(report.reportId, undefined, "v12", reportV3Digest(report));
  const currentKey = pdfBlobKeyV3(report.reportId, undefined, PDF_RENDERER_VERSION_V3, reportV3Digest(report));
  assert.notEqual(currentKey, oldKey, "pdfBlobKeyV3 must include a renderer version token");

  await store.putBinary(oldKey, new Uint8Array(Buffer.from("%PDF-1.4\nSTALE_SCORE_75")), "application/pdf");
  await store.putBinary(v8Key, new Uint8Array(Buffer.from("%PDF-1.7\n123 omitted")), "application/pdf");
  await store.putBinary(v10Key, new Uint8Array(Buffer.from("%PDF-1.7\nSTALE_EXACT_COUNTS")), "application/pdf");
  await store.putBinary(v11Key, new Uint8Array(Buffer.from("%PDF-1.7\nSTALE_CONTACT_CLAIM")), "application/pdf");
  await store.putBinary(v12Key, new Uint8Array(Buffer.from("%PDF-1.7\nSTALE_FIELD_COUNT")), "application/pdf");

  let renderCalls = 0;
  const first = await renderReportV3Pdf(report, {
    cacheStore: store,
    localHtmlToPdf: async (html) => {
      renderCalls += 1;
      assertPageNoMatchV3(html, /123 omitted/);
      assertPageMatchV3(html, /the network proxy reached its capture limit/);
      assert.match(html, /Corporate Groups \(at least \d+ entit(?:y|ies) \/ at least \d+ parent organizations?\)/);
      assert.ok(html.includes(`Canonical SHA-256: ${reportV3Digest(report)}.`));
      assert.equal(html, renderReportV3PrintHtml(report));
      return new Uint8Array(Buffer.from("%PDF-1.7\nFRESH_PUBLIC_RENDER"));
    }
  });
  assert.equal(renderCalls, 1);
  assert.equal(first.source, "local-fallback");
  assertPageMatchV3(Buffer.from(first.pdf).toString("utf8"), /FRESH_PUBLIC_RENDER/);
  assertPageNoMatchV3(Buffer.from(first.pdf).toString("utf8"), /STALE_SCORE_75/);

  const second = await renderReportV3Pdf(report, {
    cacheStore: store,
    localHtmlToPdf: async () => {
      renderCalls += 1;
      return new Uint8Array(Buffer.from("%PDF-1.7\nSHOULD_NOT_RUN"));
    }
  });
  assert.equal(renderCalls, 1);
  assert.equal(second.source, "filesystem-cache");
  assertPageMatchV3(Buffer.from(second.pdf).toString("utf8"), /FRESH_PUBLIC_RENDER/);
});

test("PDF withholds comparisons for a missing scroll phase without changing stored evidence", () => {
  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.5.0";
  const variant = report.comparisonArms[0];
  variant.phases = variant.phases.filter((phase) => phase.name !== "scroll-interaction");
  const digest = reportV3Digest(report);
  const html = renderReportV3PrintHtml(report);
  assertPageMatchV3(html, /incomplete scroll check/);
  assertPageNoMatchV3(html, /Requests Δ/);
  assert.ok(html.includes(`Canonical SHA-256: ${digest}.`));
  assert.equal(reportV3Digest(report), digest);
});

test("CLI refuses retired dark-patterns fail-on rule with exit code 1 and action.yml omits it", async () => {
  const report = makeSyntheticReportV3();
  const evalViolations = evaluateFailOnRulesV3(report, null, ["dark-patterns>=35"]);
  assert.equal(evalViolations.length, 1);
  assert.match(evalViolations[0].message, /retired/i);

  let stdout = "";
  let stderr = "";
  let scanCalled = false;
  const exitCode = await runSblCli(["scan", "https://shop.example", "--fail-on", "dark-patterns>=35"], {
    scanImpl: async () => {
      scanCalled = true;
      return report;
    },
    closeBrowserImpl: async () => {},
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    }
  });
  assert.equal(exitCode, 1, `expected exit code 1 for retired rule, got ${exitCode} (stderr=${stderr})`);
  assert.equal(scanCalled, false, "CLI should refuse retired --fail-on rule before scanning");
  assertPageMatchV3(stderr, /retired/i);
  assertPageNoMatchV3(stderr, /Policy gate failed/i);
  assert.equal(stdout, "");

  const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
  assertPageNoMatchV3(actionYml, /dark-patterns/i);
});

test("counts outside highlights are gated on load outcome and probe coverage across report KPIs, lead strip, corpus, deep-corpus, and history tables", () => {
  // 1. Partial report with comparison arm: Beacon, Typing/CNAME/FP KPIs and lead strip card must print "at least N".
  const partialReport = makeSyntheticReportV3();
  partialReport.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 10 };
  partialReport.leadArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 2 };
  partialReport.leadArm.probes.beacons = { status: "partial", reason: "request-cap-reached" };
  partialReport.leadArm.probes.cname = { status: "partial", reason: "host-cap-reached", omittedCount: 3 };
  partialReport.leadArm.probes.fingerprinting = { status: "partial", reason: "event-cap-reached", omittedCount: 4 };
  partialReport.leadArm.probes.keystrokes = { status: "partial", reason: "request-cap-reached" };
  partialReport.leadArm.summary.beaconPlatforms = 2;
  partialReport.leadArm.cnameCloaks = [
    {
      host: "metrics.example.com",
      cnameChain: ["metrics.example.com", "omtrdc.net"],
      targetDomain: "omtrdc.net",
      entity: {
        entity: "Adobe Analytics",
        parentOrg: "Adobe",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "omtrdc.net"
      },
      shieldsMatched: false,
      requestCount: 2
    }
  ];
  partialReport.leadArm.summary.cnameCloaksCount = 1;
  partialReport.leadArm.fingerprinting = [
    {
      kind: "canvas",
      count: 1,
      realms: ["main"],
      apis: ["canvas2d.toDataURL"],
      scriptDomains: ["fp.example.com"],
      evidence: {}
    }
  ];
  partialReport.leadArm.summary.fingerprintKindsCount = 1;
  partialReport.leadArm.keystrokes.leaks = [{
    phase: "active-input", domain: "metrics.example.org", registrableDomain: "example.org",
    thirdParty: true, transport: "http-body", encoding: "plain"
  }];
  partialReport.leadArm.summary.keystrokeLeaksCount = 1;
  partialReport.leadArm.summary.totalRequests = 12;
  partialReport.leadArm.summary.thirdPartyDomains = 4;
  partialReport.leadArm.summary.cookiesTotal = 5;
  partialReport.comparisonArms = [
    {
      ...partialReport.leadArm,
      armId: "gpc-enabled",
      label: "Global Privacy Control (Sec-GPC: 1)"
    }
  ];

  const partialViewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: partialReport
  });
  // Lead strip card must qualify counts with "at least"
  assertPageMatchV3(partialViewHtml, /at least 12 requests/);
  assertPageMatchV3(partialViewHtml, /at least 4 third-party domains/);
  assertPageMatchV3(partialViewHtml, /at least 5 cookies/);
  // Beacon KPI and Typing/CNAME/FP KPI must qualify partial counts with "at least"
  assertPageMatchV3(partialViewHtml, /at least 2<\/div><div class="kpiLabel">Analytics and ad platforms/);
  for (const label of ["Typing test transmissions", "Tracking aliases", "Elevated fingerprinting or replay signals"]) {
    assert.equal(kpiValueForLabelV3(partialViewHtml, label), "at least 1", label);
  }

  // 2. Failed visit (bot-wall): Beacon and Typing/CNAME/FP KPIs and lead strip card must say "Not measured".
  const blockedReport = makeSyntheticReportV3();
  blockedReport.leadArm.loadOutcome = "bot-wall";
  blockedReport.leadArm.summary.beaconPlatforms = 0;
  blockedReport.leadArm.summary.cnameCloaksCount = 0;
  blockedReport.leadArm.summary.fingerprintKindsCount = 0;
  blockedReport.leadArm.summary.totalRequests = 0;
  blockedReport.leadArm.summary.thirdPartyDomains = 0;
  blockedReport.leadArm.summary.cookiesTotal = 0;
  blockedReport.comparisonArms = [
    {
      ...blockedReport.leadArm,
      armId: "gpc-enabled",
      label: "Global Privacy Control (Sec-GPC: 1)"
    }
  ];
  const blockedViewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: blockedReport
  });
  assertPageMatchV3(blockedViewHtml, /Not measured<\/div><div class="kpiLabel">Analytics and ad platforms/);
  for (const label of ["Typing test transmissions", "Tracking aliases", "Elevated fingerprinting or replay signals"]) {
    assert.equal(kpiValueForLabelV3(blockedViewHtml, label), "Not measured", label);
  }
  assertPageNoMatchV3(blockedViewHtml, />0 requests</);

  // 3. CorpusExplorerV3, DeepCorpusSection, and SiteHistoryViewV3 tables must gate rows on loadOutcome and probe status.
  const partialRow = makeIndexedRowV3({
    reportId: "20261126-aaaa0000000000000000000000000001",
    canonicalDomain: "partial.example",
    loadOutcome: "ok",
    thirdPartyDomains: 7,
    trackingRequests: 11,
    cookiesTotal: 6,
    networkProbeStatus: "partial",
    cookiesProbeStatus: "partial"
  } as Record<string, unknown>);
  const failedRow = makeIndexedRowV3({
    reportId: "20261126-bbbb0000000000000000000000000002",
    canonicalDomain: "blocked.example",
    loadOutcome: "bot-wall",
    thirdPartyDomains: 0,
    trackingRequests: 0,
    cookiesTotal: 0
  });

  const explorerHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [partialRow, failedRow]
  });
  assertPageMatchV3(explorerHtml, /at least 7/);
  assertPageMatchV3(explorerHtml, /at least 11/);
  assertPageMatchV3(explorerHtml, /at least 6/);
  assertPageMatchV3(explorerHtml, /Not measured/);

  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [partialRow, failedRow]
  });
  assertPageMatchV3(deepHtml, /at least 7/);
  assertPageMatchV3(deepHtml, /at least 11/);
  assertPageMatchV3(deepHtml, /at least 6/);
  assertPageMatchV3(deepHtml, /Not measured/);

  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "partial.example",
    history: [partialRow, failedRow]
  });
  assertPageMatchV3(historyHtml, /at least 7/);
  assertPageMatchV3(historyHtml, /at least 11/);
  assertPageMatchV3(historyHtml, /at least 6/);
  assertPageMatchV3(historyHtml, /Not measured/);
});

test("shared CNAME tracking rule with exact www exclusion applies across summary, highlights, public view, report UI, SARIF, CLI, watch-diff, and index", async () => {
  const report = makeSyntheticReportV3({
    canonicalDomain: "shop.example",
    finalUrl: "https://www.shop.example/"
  });
  report.leadArm.finalUrl = "https://www.shop.example/";
  report.leadArm.cnameCloaks = [
    {
      host: "shop.example",
      cnameChain: ["shop.example", "edge.criteo.com"],
      targetDomain: "criteo.com",
      entity: {
        entity: "Criteo",
        parentOrg: "Criteo",
        category: "advertising",
        region: "EU",
        confidence: "cname-uncloaked",
        matchedDomain: "criteo.com"
      },
      shieldsMatched: true,
      requestCount: 1
    },
    {
      host: "www.shop.example",
      cnameChain: ["www.shop.example", "edge.criteo.com"],
      targetDomain: "criteo.com",
      entity: {
        entity: "Criteo",
        parentOrg: "Criteo",
        category: "advertising",
        region: "EU",
        confidence: "cname-uncloaked",
        matchedDomain: "criteo.com"
      },
      shieldsMatched: true,
      requestCount: 2
    },
    {
      host: "consent.shop.example",
      cnameChain: ["consent.shop.example", "cdn.cookielaw.org"],
      targetDomain: "cookielaw.org",
      entity: {
        entity: "OneTrust",
        parentOrg: "OneTrust",
        category: "consent-platform",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "cookielaw.org"
      },
      shieldsMatched: false,
      requestCount: 2
    },
    {
      host: "www.sub.shop.example",
      cnameChain: ["www.sub.shop.example", "collector.criteo.com"],
      targetDomain: "criteo.com",
      entity: {
        entity: "Criteo",
        parentOrg: "Criteo",
        category: "advertising",
        region: "EU",
        confidence: "cname-uncloaked",
        matchedDomain: "criteo.com"
      },
      shieldsMatched: true,
      requestCount: 3
    },
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "omtrdc.net"],
      targetDomain: "omtrdc.net",
      entity: {
        entity: "Adobe Analytics",
        parentOrg: "Adobe",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "omtrdc.net"
      },
      shieldsMatched: false,
      requestCount: 4
    }
  ];
  // Simulate a pre-fix stored report whose summary.cnameCloaksCount stored all 5 unfiltered rows.
  report.leadArm.summary.cnameCloaksCount = 5;

  // 1. Summary side (`buildArmSummaryV3`) applies the exact shared rule (keeps www.sub.shop.example + metrics.shop.example = 2).
  const rebuiltSummary = buildArmSummaryV3({
    network: report.leadArm.network,
    websockets: report.leadArm.websockets,
    serviceWorkers: report.leadArm.serviceWorkers,
    cookies: report.leadArm.cookies,
    storage: report.leadArm.storage,
    beacons: report.leadArm.beacons,
    cnameCloaks: report.leadArm.cnameCloaks,
    fingerprinting: report.leadArm.fingerprinting,
    keystrokes: report.leadArm.keystrokes,
    consent: report.leadArm.consent,
    firstPartyDomain: "shop.example"
  } as Parameters<typeof buildArmSummaryV3>[0]);
  assert.equal(rebuiltSummary.cnameCloaksCount, 2, "buildArmSummaryV3 must filter CNAME rows using the shared rule");

  // 2. Highlights keep www.sub.shop.example and metrics.shop.example (2), excluding apex, www.shop.example, and consent-platform.
  const highlights = buildReportHighlightsV3(report.leadArm);
  const cnameHl = highlights.find((h) => h.id === "cname-cloaking");
  assert.ok(cnameHl, "expected cname-cloaking highlight");
  assert.match(cnameHl.title, /^2 first-party subdomains resolved via CNAME/);
  assert.match(cnameHl.detail, /www\.sub\.shop\.example/);
  assert.match(cnameHl.detail, /metrics\.shop\.example/);
  assert.doesNotMatch(cnameHl.detail, /consent\.shop\.example/);
  assert.doesNotMatch(cnameHl.detail, /\bwww\.shop\.example\b/);

  // 3. Public view drops non-tracking/apex/www CNAME rows and recomputes summary.cnameCloaksCount.
  const pub = toPublicScanReportV3(report);
  assert.deepEqual(
    pub.leadArm.cnameCloaks.map((c) => c.host),
    ["www.sub.shop.example", "metrics.shop.example"]
  );
  assert.equal(pub.leadArm.summary.cnameCloaksCount, 2);

  // 4. ReportViewV3 KPI, tab count, and privacy-signals CNAME table all show 2 rows (even if passed raw stored report).
  const viewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(viewHtml, /CNAME \(2\)/);
  assertPageNoMatchV3(viewHtml, /CNAME \(5\)/);
  assertPageMatchV3(viewHtml, /www\.sub\.shop\.example/);
  assertPageMatchV3(viewHtml, /metrics\.shop\.example/);
  assertPageNoMatchV3(viewHtml, /consent\.shop\.example/);
  assert.equal(kpiValueForLabelV3(viewHtml, "Tracking aliases"), "2");
  assert.equal(kpiValueForLabelV3(viewHtml, "Elevated fingerprinting or replay signals"), "0");

  // 5. SARIF emits only the 2 tracking CNAME rows.
  const sarif = reportToSarifV3(report);
  const cnameSarif = sarif.runs[0].results.filter((r) => r.ruleId === "SBL-CNAME-CLOAK");
  assert.equal(cnameSarif.length, 2);
  assert.deepEqual(
    cnameSarif.map((r) => (r.properties as { host?: string })?.host),
    ["www.sub.shop.example", "metrics.shop.example"]
  );

  // 6. CLI `--fail-on cname` and Markdown use the filtered count (2, and pass when only non-tracking/www rows exist).
  const gateHits = evaluateFailOnRulesV3(report, null, ["cname"]);
  assert.equal(gateHits.length, 1);
  assert.match(gateHits[0].message, /\(2 hosts\)/);
  const md = formatReportMarkdownV3(report);
  assertPageMatchV3(md, /\/ 2 \/ 0/);

  const nonTrackingOnly = makeSyntheticReportV3({
    reportId: "20261126-cccc0000000000000000000000000020",
    scannedAt: "2026-11-26T15:00:00.000Z",
    canonicalDomain: "shop.example",
    finalUrl: "https://www.shop.example/"
  });
  nonTrackingOnly.leadArm.finalUrl = "https://www.shop.example/";
  nonTrackingOnly.leadArm.cnameCloaks = report.leadArm.cnameCloaks.slice(0, 3);
  nonTrackingOnly.leadArm.summary.cnameCloaksCount = 3;
  assert.equal(evaluateFailOnRulesV3(nonTrackingOnly, null, ["cname"]).length, 0);

  // 7. watch-diff compares filtered CNAME counts (not stored unfiltered rows).
  const prevClean = makeSyntheticReportV3({
    reportId: "20261126-aaaa0000000000000000000000000010",
    scannedAt: "2026-11-26T09:00:00.000Z",
    canonicalDomain: "shop.example",
    finalUrl: "https://www.shop.example/"
  });
  prevClean.leadArm.finalUrl = prevClean.finalUrl;
  const diffNonTracking = diffScanReportsV3(prevClean, nonTrackingOnly);
  assert.equal(diffNonTracking.metrics.cnameCloaksDelta, 0);
  assert.equal(diffNonTracking.regressions.some((r) => r.kind === "new-cname-cloak"), false);
  const diffTracking = diffScanReportsV3(prevClean, report);
  assert.equal(diffTracking.metrics.cnameCloaksDelta, 2);
  const cnameReg = diffTracking.regressions.find((r) => r.kind === "new-cname-cloak");
  assert.ok(cnameReg);
  assert.doesNotMatch(cnameReg.detail, /consent\.shop\.example/);

  // 8. Index store counts only filtered tracking CNAMEs (both row and corpus stats).
  const { store: index, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await index.indexReport(report, { r2Key: `v3/reports/${report.reportId}.json`, visibility: "corpus" });
    const row = await index.getReportMeta(report.reportId);
    assert.equal(row?.cnameCloaksCount, 2);
    await index.indexReport(nonTrackingOnly, {
      r2Key: `v3/reports/${nonTrackingOnly.reportId}.json`,
      visibility: "corpus"
    });
    const nonTrackRow = await index.getReportMeta(nonTrackingOnly.reportId);
    assert.equal(nonTrackRow?.cnameCloaksCount, 0);
    const stats = await index.getCorpusOverviewStats();
    assert.equal(stats.sitesWithCnameCloaks, 0, "latest corpus row for shop.example has 0 tracking CNAMEs");
  } finally {
    close();
  }
});

test("stored reports derive first-party proxy vs server-side tagging from firstPartyEndpoint and format across highlights, UI, PDF, CLI, SARIF, watch-diff, and index", async () => {
  const storedProxyReport = makeSyntheticReportV3({
    reportId: "20261126-dddd0000000000000000000000000001",
    canonicalDomain: "proxy.example",
    finalUrl: "https://proxy.example/"
  });
  // Simulate a pre-fix stored report that marked Adobe Web SDK & Segment first-party proxies as serverSideTagging: true.
  storedProxyReport.leadArm.beacons = [
    {
      platform: "Adobe Experience Platform",
      product: "Adobe Experience Platform Web SDK",
      format: "adobe-web-sdk",
      endpointHost: "edge.proxy.example",
      firstPartyEndpoint: true,
      serverSideTagging: true,
      phases: ["passive-load"],
      events: ["page_view"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 3,
      complete: true
    },
    {
      platform: "Twilio Segment",
      product: "Segment (First-Party Proxy)",
      format: "segment",
      endpointHost: "seg.proxy.example",
      firstPartyEndpoint: true,
      serverSideTagging: true,
      phases: ["passive-load"],
      events: ["page"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 2,
      complete: true
    }
  ];
  storedProxyReport.leadArm.summary.beaconPlatforms = 2;
  storedProxyReport.leadArm.summary.serverSideTaggingEndpoints = 2;

  // 1. Highlights must NOT emit "First-party server-side tagging detected".
  const highlights = buildReportHighlightsV3(storedProxyReport.leadArm, storedProxyReport.canonicalDomain);
  assert.equal(
    highlights.some((h) => h.id === "server-side-tagging" || /server-side tagging detected/i.test(h.title)),
    false,
    `stored first-party proxy rows must not raise server-side tagging highlight: ${JSON.stringify(highlights)}`
  );

  // 2. Public view sets serverSideTagging: false on proxy rows and serverSideTaggingEndpoints: 0.
  const pub = toPublicScanReportV3(storedProxyReport);
  assert.equal(pub.leadArm.summary.serverSideTaggingEndpoints, 0);
  assert.ok(pub.leadArm.beacons.every((b) => b.serverSideTagging === false));

  // The browser only establishes a first-party relationship.
  const viewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: storedProxyReport,
    initialTab: "beacons"
  });
  assertPageMatchV3(viewHtml, />First-party</);
  assertPageNoMatchV3(viewHtml, />Server-side tagging</);
  assertPageMatchV3(viewHtml, /Same-site endpoint groups \(GA4, Meta, TikTok or Zaraz\): 0/);

  // 4. PDF HTML reports only the observed first-party relationship.
  const pdfHtml = renderReportV3PrintHtml(storedProxyReport);
  assertPageMatchV3(pdfHtml, /<td>First-party<\/td>/);
  assertPageNoMatchV3(pdfHtml, /<td>Server-side tagging<\/td>/);

  // 5. CLI `--fail-on sgtm`, Markdown, and SARIF do not flag stored proxy rows.
  assert.equal(evaluateFailOnRulesV3(storedProxyReport, null, ["sgtm"]).length, 0);
  const md = formatReportMarkdownV3(storedProxyReport);
  assertPageMatchV3(md, /\| Beacon platforms \(same-site GA4, Meta, TikTok or Zaraz groups\) \| 2 \(0\) \|/);
  const sarif = reportToSarifV3(storedProxyReport);
  assert.equal(sarif.runs[0].results.some((r) => r.ruleId === "SBL-SGTM-ENDPOINT"), false);

  // 6. watch-diff must not raise new-server-side-tagging for stored proxy rows.
  const prevClean = makeSyntheticReportV3({
    reportId: "20261126-dddd0000000000000000000000000000",
    canonicalDomain: "proxy.example",
    finalUrl: "https://proxy.example/"
  });
  prevClean.scannedAt = "2026-11-26T10:00:00.000Z";
  prevClean.leadArm.finalUrl = storedProxyReport.leadArm.finalUrl = prevClean.finalUrl;
  prevClean.targetUrl = storedProxyReport.targetUrl = prevClean.finalUrl;
  const diff = diffScanReportsV3(prevClean, storedProxyReport);
  assert.equal(diff.regressions.some((r) => r.kind === "new-server-side-tagging"), false);

  // 7. Index store excludes stored proxy rows from serverSideTaggingEndpoints and sitesWithServerSideTagging,
  //    while still counting genuine first-party GA4 sGTM endpoints.
  const realSgtmReport = makeSyntheticReportV3({
    reportId: "20261126-dddd0000000000000000000000000002",
    canonicalDomain: "sgtm.example",
    finalUrl: "https://sgtm.example/"
  });
  realSgtmReport.leadArm.beacons = [
    {
      platform: "Google Analytics (sGTM)",
      product: "GA4 via Server-Side Tag Manager",
      format: "ga4",
      endpointHost: "metrics.sgtm.example",
      firstPartyEndpoint: true,
      serverSideTagging: true,
      phases: ["passive-load"],
      events: ["page_view"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 1,
      complete: true
    }
  ];
  realSgtmReport.leadArm.summary.beaconPlatforms = 1;
  realSgtmReport.leadArm.summary.serverSideTaggingEndpoints = 1;

  const { store: index, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await index.indexReport(storedProxyReport, {
      r2Key: `v3/reports/${storedProxyReport.reportId}.json`,
      visibility: "corpus"
    });
    const proxyRow = await index.getReportMeta(storedProxyReport.reportId);
    assert.equal(proxyRow?.serverSideTaggingEndpoints, 0);
    let stats = await index.getCorpusOverviewStats();
    assert.equal(stats.sitesWithServerSideTagging, 0);

    await index.indexReport(realSgtmReport, {
      r2Key: `v3/reports/${realSgtmReport.reportId}.json`,
      visibility: "corpus"
    });
    const sgtmRow = await index.getReportMeta(realSgtmReport.reportId);
    assert.equal(sgtmRow?.serverSideTaggingEndpoints, 1);
    stats = await index.getCorpusOverviewStats();
    assert.equal(stats.sitesWithServerSideTagging, 1);
  } finally {
    close();
  }
});

test("removed consent score slots are removed rather than replaced with Fingerprinting Signals cards or Tracking requests row", async () => {
  const row = makeIndexedRowV3({
    canonicalDomain: "example.com",
    thirdPartyDomains: 5,
    cookiesTotal: 3,
    trackingRequests: 17,
    fingerprintKindsCount: 2
  });
  const stats = {
    totalReports: 1,
    distinctSites: 1,
    medianThirdPartyDomains: 5,
    sitesWithKeystrokeLeaks: 0,
    sitesWithKeystrokeProbeExercised: 1,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };

  const explorerHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [row],
    initialStats: stats
  });
  assertPageNoMatchV3(explorerHtml, /Fingerprinting Signals/i);

  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [row],
    initialStats: stats
  });
  assertPageNoMatchV3(deepHtml, /Fingerprinting signals/i);

  const { html: siteHtml } = await renderProfileWithSnapshot(row);
  const deepSectionMatch = /<section[^>]*aria-labelledby="deep-inspection-title"[\s\S]*?<\/section>/.exec(siteHtml);
  assert.ok(deepSectionMatch, "expected deep-inspection section on site profile page");
  assertPageMatchV3(deepSectionMatch[0], /Third-party domains/);
  assertPageMatchV3(deepSectionMatch[0], /Total cookies/);
  assertPageNoMatchV3(deepSectionMatch[0], /Tracking requests/i);
});

async function renderProfileWithSnapshot(snapshot: ReturnType<typeof makeIndexedRowV3> | null) {
  const sitePageMod = loadTsxModule<{
    generateMetadata: (props: { params: Promise<{ domain: string }> }) => Promise<{ description: string }>;
    default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
  }>("app/sites/[domain]/page.tsx", {
    "@/lib/corpus-overview": {
      entryEligibleForCorpusRollups: () => false,
      loadCorpusOverview: async () => ({
        entries: [
          {
            id: "2026-11-20-example-com",
            siteKey: "example.com",
            domain: "example.com",
            requestedUrl: "https://example.com/",
            scannedAt: "2026-11-20T00:00:00.000Z",
            headline: "Contacted 3 third-party domains.",
            device: "desktop",
            thirdPartyRequests: 5,
            trackerRequests: 2,
            thirdPartyCookies: 1,
            requestEvidenceComplete: true,
            cookieEvidenceComplete: true,
            capped: false,
            runOutcome: "complete",
            consentMode: "passive",
            gpc: false,
            shieldsMode: "none",
            reportKind: "corpus",
            corpusCohort: { id: "v2-r2" },
            sinceLastScan: null
          }
        ]
      })
    },
    "@/lib/report-source": {
      readStoredReportForId: async () => ({ outcome: "missing" })
    },
    "@/lib/current-scan-cohort": {
      loadCommittedCorpusStats: async () => ({ sites: 1 })
    },
    "@/lib/v3/public-seed-snapshot": {
      findSeededV3SiteSnapshot: (key: string) => {
        assert.equal(key, "example.com");
        return snapshot;
      }
    }
  });
  const props = { params: Promise.resolve({ domain: "www.example.com" }) };
  return {
    html: renderTsxElement(await sitePageMod.default(props)),
    description: (await sitePageMod.generateMetadata(props)).description
  };
}

test("a profile leads with the newer published visit and keeps the archive separate", async () => {
  const row = makeIndexedRowV3({ canonicalDomain: "www.example.com", networkProbeStatus: "partial" });
  const { html, description } = await renderProfileWithSnapshot(row);
  const header = /<header class="page-header">[\s\S]*?<\/header>/.exec(html)?.[0];
  assert.ok(header);
  assert.ok(header.includes(`/v3/reports/${row.reportId}`));
  assert.ok(header.includes(row.scannedAt));
  assert.match(description, /Nov 26, 2026/);
  assert.doesNotMatch(description, /Contacted 3/);
  assert.doesNotMatch(header, /Contacted 3|Scan this exact route/);
  assert.ok(html.indexOf('id="deep-inspection-title"') < html.indexOf('id="current-title"'));
  assertPageMatchV3(html, /partial request capture/);
  assertPageMatchV3(html, /href="[^"]*\/v3\/sites\/www\.example\.com"/);
  assertPageMatchV3(html, /href="\/reports\/2026-11-20-example-com\/"[^>]*>[^<]*Nov 20, 2026/);
  const timeline = html.slice(html.indexOf('id="history"'));
  assert.match(timeline, /\/reports\/2026-11-20-example-com\//);
  assert.ok(!timeline.includes(row.reportId));
});

test("only a strictly newer visit can displace archived evidence", async () => {
  for (const snapshot of [
    null,
    makeIndexedRowV3({ canonicalDomain: "example.com", scannedAt: "2026-11-19T23:59:59.999Z" }),
    makeIndexedRowV3({ canonicalDomain: "example.com", scannedAt: "2026-11-20T00:00:00.000Z" })
  ]) {
    const { html, description } = await renderProfileWithSnapshot(snapshot);
    const header = /<header class="page-header">[\s\S]*?<\/header>/.exec(html)?.[0];
    assert.ok(header);
    assert.match(header, /href="\/reports\/2026-11-20-example-com\/"/);
    assert.doesNotMatch(header, /\/v3\/reports\//);
    assert.match(description, /Nov 20, 2026/);
    if (snapshot) {
      assert.ok(html.indexOf('id="deep-inspection-title"') > html.indexOf('id="current-title"'));
      assert.ok(html.includes(`/v3/reports/${snapshot.reportId}`));
    } else {
      assertPageNoMatchV3(html, /id="deep-inspection-title"/);
    }
  }
});

test("consent absence wording prints only after a good load with a complete consent check across report UI, PDF, and Markdown", () => {
  // 1. Failed load (bot-wall) with skipped consent probe must say the check did not run (never "None" / "None detected").
  const failedReport = makeSyntheticReportV3();
  failedReport.leadArm.loadOutcome = "bot-wall";
  failedReport.leadArm.probes.consent = { status: "skipped", reason: "bot-wall" };
  failedReport.leadArm.consent.banner.detected = false;

  const failedHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: failedReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(failedHtml, />None<\/div><div class="kpiLabel">Consent Controls/);
  assertPageNoMatchV3(failedHtml, /Not detected by this scanner/i);
  assertPageMatchV3(failedHtml, /Not run<\/div><div class="kpiLabel">Consent Controls/);
  assertPageMatchV3(failedHtml, /Consent check did not run/i);

  const failedPdf = renderReportV3PrintHtml(failedReport);
  assertPageNoMatchV3(failedPdf, /None detected/);
  assertPageNoMatchV3(failedPdf, /none detected by this scanner/i);
  assertPageMatchV3(failedPdf, /Not run/);
  assertPageMatchV3(failedPdf, /consent check did not run/i);

  const failedMd = formatReportMarkdownV3(failedReport);
  assertPageNoMatchV3(failedMd, /\| Consent controls \| None detected \|/);
  assertPageMatchV3(failedMd, /\| Consent controls \| Check did not run \|/);

  // 2. Good load with partial consent probe must say incomplete / did not finish (never absence).
  const partialConsentReport = makeSyntheticReportV3();
  partialConsentReport.leadArm.loadOutcome = "ok";
  partialConsentReport.leadArm.probes.consent = { status: "partial", reason: "consent-probe-error" };
  partialConsentReport.leadArm.consent.banner.detected = false;

  const partialHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: partialConsentReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(partialHtml, />None<\/div><div class="kpiLabel">Consent Controls/);
  assertPageNoMatchV3(partialHtml, /Not detected by this scanner/i);
  assertPageMatchV3(partialHtml, /Consent check did not finish/i);

  const partialPdf = renderReportV3PrintHtml(partialConsentReport);
  assertPageNoMatchV3(partialPdf, /None detected/);
  assertPageMatchV3(partialPdf, /consent check did not finish/i);

  const partialMd = formatReportMarkdownV3(partialConsentReport);
  assertPageMatchV3(partialMd, /\| Consent controls \| Check did not finish \|/);

  // 3. Good load with complete consent probe and no banner still prints absence wording.
  const cleanReport = makeSyntheticReportV3();
  cleanReport.leadArm.loadOutcome = "ok";
  cleanReport.leadArm.probes.consent = { status: "complete" };
  cleanReport.leadArm.consent.banner.detected = false;
  const cleanHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: cleanReport
  });
  assertPageMatchV3(cleanHtml, />None<\/div><div class="kpiLabel">Consent Controls/);
  const cleanPdf = renderReportV3PrintHtml(cleanReport);
  assertPageMatchV3(cleanPdf, /Consent controls: none detected by this scanner\./);
  const cleanMd = formatReportMarkdownV3(cleanReport);
  assertPageMatchV3(cleanMd, /\| Consent controls \| None detected \|/);
});

test("older control and policy searches cannot establish absence, and original evidence stays intact", () => {
  for (const [version, consentUnknown, policyUnknown] of [
    ["sbl-v3.5.0", true, true], ["sbl-v3.6.0", true, true],
    ["sbl-v3.7.0", true, false], ["sbl-v3.21.0-rc.1", true, false],
    ["sbl-v3.21.0", false, false], [SCANNER_V3_VERSION, false, false]
  ] as const) {
    const report = makeSyntheticReportV3();
    report.provenance.scannerVersion = version;
    const arm = report.leadArm;
    arm.loadOutcome = "ok";
    arm.probes.consent = { status: "complete" };
    arm.consent.banner.detected = false;
    arm.policy = null;
    arm.probes.policy = { status: "unavailable", reason: "no-policy-link-found" };
    const raw = JSON.stringify(report);
    const display = toPublicScanReportV3(report, "display").leadArm;
    assert.equal(display.probes.consent.status, consentUnknown ? "partial" : "complete", version);
    assert.equal(display.probes.policy.reason, policyUnknown ? "legacy-policy-search" : "no-policy-link-found");
    assert.deepEqual(toPublicScanReportV3(report).leadArm.probes.consent, arm.probes.consent);
    const md = formatReportMarkdownV3(report);
    const pdf = renderReportV3PrintHtml(report);
    const sarif = JSON.stringify(reportToSarifV3(report).runs[0]!.properties);
    for (const result of [md, pdf, sarif]) {
      assert.equal(result.includes("cannot confirm consent search coverage"), consentUnknown, version);
      assert.equal(result.includes("cannot confirm the policy link search finished"), policyUnknown, version);
    }
    if (consentUnknown) {
      assertPageNoMatchV3(md, /\| Consent controls \| None detected \|/);
      assertPageNoMatchV3(pdf, /Consent controls: none detected/);
      const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab: "policy" });
      assertPageNoMatchV3(html, />None<\/div><div class="kpiLabel">Consent Controls/);
      if (policyUnknown) assertPageMatchV3(html, /cannot confirm the policy link search finished/);
    }
    assert.equal(JSON.stringify(report), raw);
    arm.consent.banner.detected = true;
    assert.equal(toPublicScanReportV3(report, "display").leadArm.consent.banner.detected, true);
    arm.probes.consent = { status: "partial", reason: "arm-deadline-exceeded" };
    assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.probes.consent, arm.probes.consent);
  }
});

test("reader text maps internal load outcomes and probe reason tokens to plain sentences and never calls a page-text read timeout Page did not load", async () => {
  // 1. Failed visit (bot-wall) with comparison arm (http-error) and internal reason tokens:
  //    ReportViewV3 (with scope open and privacy-signals tab), PDF HTML, Markdown, SARIF, CLI gate, and page metadata
  //    must emit zero raw internal tokens.
  const botReport = makeSyntheticReportV3({
    reportId: "20261126-eeee0000000000000000000000000001"
  });
  botReport.leadArm.loadOutcome = "bot-wall";
  botReport.leadArm.httpStatus = 403;
  botReport.leadArm.probes.network = { status: "unavailable", reason: "cdp-attach-failed" };
  botReport.leadArm.probes.beacons = { status: "unavailable", reason: "network-enable-failed" };
  botReport.leadArm.probes.cname = { status: "partial", reason: "adblock-engine-unavailable" };
  botReport.leadArm.probes.fingerprinting = { status: "partial", reason: "observer-read-timeout" };
  botReport.leadArm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  botReport.leadArm.probes.consent = { status: "skipped", reason: "bot-wall" };
  botReport.leadArm.probes.policy = { status: "skipped", reason: "probe-disabled" };
  botReport.comparisonArms = [
    {
      ...botReport.leadArm,
      armId: "gpc-enabled",
      label: "Global Privacy Control (Sec-GPC: 1)",
      loadOutcome: "http-error",
      httpStatus: 503
    }
  ];

  const partialReasonsReport = makeSyntheticReportV3({
    reportId: "20261126-eeee0000000000000000000000000002"
  });
  partialReasonsReport.leadArm.loadOutcome = "ok";
  partialReasonsReport.leadArm.probes.network = {
    status: "partial",
    reason: "request-cap-reached",
    omittedCount: 15
  };
  partialReasonsReport.leadArm.probes.beacons = {
    status: "partial",
    reason: "worker-requests-unobserved"
  };

  const bannedTokens = [
    "loadOutcome=",
    "bot-wall",
    "consent-wall",
    "http-error",
    "navigation-error",
    "cdp-attach-failed",
    "network-enable-failed",
    "page-subject-unverified",
    "adblock-engine-unavailable",
    "observer-read-timeout",
    "probe-disabled",
    "request-cap-reached",
    "worker-requests-unobserved"
  ];

  const allTabs = ["requests", "beacons", "cookies", "privacy-signals", "policy"] as const;
  const tabSurfaces: [string, string][] = [];
  for (const tab of allTabs) {
    tabSurfaces.push([
      `ReportViewV3 (failed, tab=${tab})`,
      renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
        report: botReport,
        initialTab: tab,
        initialScopeOpen: true,
        initialDevMode: true
      })
    ]);
    tabSurfaces.push([
      `ReportViewV3 (partial, tab=${tab})`,
      renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
        report: partialReasonsReport,
        initialTab: tab,
        initialScopeOpen: true,
        initialDevMode: true
      })
    ]);
  }
  const pdf1 = renderReportV3PrintHtml(botReport);
  const pdf2 = renderReportV3PrintHtml(partialReasonsReport);
  const md1 = formatReportMarkdownV3(botReport);
  const md2 = formatReportMarkdownV3(partialReasonsReport);
  const sarif1 = reportToSarifV3(botReport).runs[0].results.map((r) => r.message.text).join("\n");
  const sarif2 = reportToSarifV3(partialReasonsReport).runs[0].results.map((r) => r.message.text).join("\n");
  const gate1 = evaluateFailOnRulesV3(botReport, null, ["third-parties>0"]).map((v) => v.message).join("\n");
  const gate2 = evaluateFailOnRulesV3(partialReasonsReport, null, ["sgtm", "third-parties>100"])
    .map((v) => v.message)
    .join("\n");

  const pageMod = loadTsxModule<{
    generateMetadata: (ctx: { params: Promise<{ id: string }> }) => Promise<{ description?: string }>;
  }>("app/v3/reports/[id]/page.tsx", {
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({}),
      loadServableReportV3: async () => ({ report: botReport, visibility: null, expiresAt: null })
    },
    "@/lib/v3/storage/blob-store": {
      V3_REPORT_ID_RE: /^20\d{6}-[a-f0-9]{32}$/
    }
  });
  const meta = await pageMod.generateMetadata({ params: Promise.resolve({ id: botReport.reportId }) });

  const surfaces: [string, string][] = [
    ...tabSurfaces,
    ["PDF (failed)", pdf1],
    ["PDF (partial)", pdf2],
    ["Markdown (failed)", md1],
    ["Markdown (partial)", md2],
    ["SARIF (failed)", sarif1],
    ["SARIF (partial)", sarif2],
    ["CLI gate (failed)", gate1],
    ["CLI gate (partial)", gate2],
    ["Report page metadata", String(meta.description ?? "")]
  ];

  for (const [surfaceName, text] of surfaces) {
    for (const token of bannedTokens) {
      assert.equal(
        text.includes(token),
        false,
        `${surfaceName} leaked internal token "${token}": ${text.slice(0, 400)}`
      );
    }
  }

  // 2. Page-text read timeout (`page-subject-unverified`) must NOT say "Page did not load".
  const unverifiedReport = makeSyntheticReportV3({
    reportId: "20261126-eeee0000000000000000000000000003"
  });
  unverifiedReport.leadArm.httpStatus = 200;
  unverifiedReport.leadArm.loadOutcome = "navigation-error";
  unverifiedReport.leadArm.phases = [
    {
      name: "passive-load",
      startedAtMs: 0,
      endedAtMs: 1500,
      status: "partial",
      reason: "page-subject-unverified"
    }
  ];
  const unverifiedHighlights = buildReportHighlightsV3(unverifiedReport.leadArm);
  assert.equal(unverifiedHighlights.length, 1);
  assert.doesNotMatch(unverifiedHighlights[0].title, /Page did not load/i);
  assert.match(unverifiedHighlights[0].title, /could not be read|not verified/i);
  assert.doesNotMatch(unverifiedHighlights[0].detail, /navigation-error|page-subject-unverified/);
});

test("typing test KPI cards and table badges name what their counts measure and CNAME gate uses filtered count", () => {
  const row = makeIndexedRowV3({
    canonicalDomain: "forms.example",
    keystrokeLeaksCount: 2,
    keystrokeFieldsTyped: 3
  });
  const stats = {
    totalReports: 1,
    distinctSites: 1,
    medianThirdPartyDomains: 4,
    sitesWithKeystrokeLeaks: 1,
    sitesWithKeystrokeProbeExercised: 1,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };

  const explorerHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [row],
    initialStats: stats
  });
  assertPageNoMatchV3(explorerHtml, />The Typing Test</);
  assertPageMatchV3(explorerHtml, /Sites with Typing Test Transmissions/i);
  assertPageNoMatchV3(explorerHtml, />2 typing test</);
  assertPageMatchV3(explorerHtml, /2 typing test transmissions/);

  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [row],
    initialStats: stats
  });
  assertPageNoMatchV3(deepHtml, />The typing test</);
  assertPageMatchV3(deepHtml, /Sites with typing test transmissions/);
  assertPageNoMatchV3(deepHtml, />2 typing test</);
  assertPageMatchV3(deepHtml, /2 typing test transmissions/);
});

test("leftover wording is cleaned across ReportViewV3, SARIF, CLI help, and single-scan exit-3 stderr", async () => {
  // 1. ReportViewV3 scope drawer & Developer Mode table avoid "keystroke probe sentinels" and "Originating Script(s)".
  const report = makeSyntheticReportV3();
  report.leadArm.network[1].shields.matched = true;
  report.leadArm.network[1].shields.rule = "||analytics.tracker.example^";
  report.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "omtrdc.net"],
      targetDomain: "omtrdc.net",
      entity: {
        entity: "Adobe Analytics",
        parentOrg: "Adobe",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "omtrdc.net"
      },
      shieldsMatched: false,
      requestCount: 3
    }
  ];
  const viewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialScopeOpen: true,
    initialDevMode: true
  });
  assertPageNoMatchV3(viewHtml, /keystroke probe sentinels/i);
  assertPageMatchV3(viewHtml, /typing test values/);
  assertPageNoMatchV3(viewHtml, /Originating Script\(s\)/);
  assertPageMatchV3(viewHtml, /Recorded Script\(s\)/);

  // 2. SARIF CNAME message uses "resolves via CNAME to", not "CNAME-cloaks".
  const sarif = reportToSarifV3(report);
  const cnameMsg = sarif.runs[0].results.find((r) => r.ruleId === "SBL-CNAME-CLOAK")?.message.text ?? "";
  assert.doesNotMatch(cnameMsg, /CNAME-cloaks/);
  assert.match(cnameMsg, /resolves via CNAME to/);

  // 3. CLI help text and single-scan exit-3 stderr do not name a baseline when no baseline was passed.
  let helpOut = "";
  const helpCode = await runSblCli(["--help"], { stdout: (s) => { helpOut += s; }, stderr: () => {} });
  assert.equal(helpCode, 0);
  assertPageMatchV3(helpOut, /3\s+Unevaluable check or baseline comparison/i);

  const failedScan = makeSyntheticReportV3();
  failedScan.leadArm.loadOutcome = "http-error";
  failedScan.leadArm.httpStatus = 503;
  let stderr = "";
  const exitCode = await runSblCli(["scan", "https://shop.example/", "--fail-on", "third-parties>5"], {
    scanImpl: async () => failedScan,
    closeBrowserImpl: async () => {},
    stdout: () => {},
    stderr: (s) => { stderr += s; }
  });
  assert.equal(exitCode, 3);
  assertPageNoMatchV3(stderr, /Baseline comparison unevaluable/i);
  assertPageMatchV3(stderr, /Check unevaluable: insufficient evidence/i);
});

test("SARIF rules preserve stable rule ids and names for SBL-KEYSTROKE-EXFIL and SBL-CNAME-CLOAK", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.keystrokes.leaks = [
    {
      domain: "ingest.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      transport: "http-body",
      encoding: "plain",
      phase: "active-input"
    }
  ];
  report.leadArm.summary.keystrokeLeaksCount = 1;
  report.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "omtrdc.net"],
      targetDomain: "omtrdc.net",
      entity: {
        entity: "Adobe Analytics",
        parentOrg: "Adobe",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "omtrdc.net"
      },
      shieldsMatched: false,
      requestCount: 2
    }
  ];
  report.leadArm.summary.cnameCloaksCount = 1;

  const sarif = reportToSarifV3(report);
  const rules = new Map(sarif.runs[0].tool.driver.rules.map((r) => [r.id, r]));
  assert.equal(rules.get("SBL-KEYSTROKE-EXFIL")?.name, "PreSubmissionKeystrokeExfiltration");
  assert.ok(
    rules.get("SBL-KEYSTROKE-EXFIL")?.properties?.tags?.includes("keystroke-exfiltration"),
    `SBL-KEYSTROKE-EXFIL must keep machine tag keystroke-exfiltration, got ${JSON.stringify(rules.get("SBL-KEYSTROKE-EXFIL")?.properties?.tags)}`
  );
  assert.equal(rules.get("SBL-CNAME-CLOAK")?.name, "CnameCloakedTracker");
});

test("DeepCorpusSection uses example.com as its domain filter placeholder", () => {
  const html = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [makeIndexedRowV3()]
  });
  assertPageNoMatchV3(html, /webmd\.com/i);
  assertPageMatchV3(html, /placeholder="e\.g\. example\.com"/);
});

test("single bare WebGPU requestAdapter call is not treated as a high-severity fingerprinting signal", async () => {
  // 1. Single bare webgpu.requestAdapter() call stays in telemetry but is NOT counted as high-severity fingerprinting.
  const singleWebgpu = makeSyntheticReportV3({
    reportId: "20261126-ffff0000000000000000000000000001"
  });
  singleWebgpu.leadArm.fingerprinting = [
    {
      kind: "webgpu",
      count: 1,
      realms: ["main"],
      apis: ["webgpu.requestAdapter"],
      scriptDomains: ["app.shop.example"],
      evidence: { adapterRequests: 1 }
    }
  ];
  const rebuiltSingle = buildArmSummaryV3({
    network: singleWebgpu.leadArm.network,
    websockets: singleWebgpu.leadArm.websockets,
    serviceWorkers: singleWebgpu.leadArm.serviceWorkers,
    cookies: singleWebgpu.leadArm.cookies,
    storage: singleWebgpu.leadArm.storage,
    beacons: singleWebgpu.leadArm.beacons,
    cnameCloaks: singleWebgpu.leadArm.cnameCloaks,
    fingerprinting: singleWebgpu.leadArm.fingerprinting,
    keystrokes: singleWebgpu.leadArm.keystrokes,
    consent: singleWebgpu.leadArm.consent
  });
  assert.equal(
    rebuiltSingle.fingerprintKindsCount,
    0,
    "single webgpu.requestAdapter call must not increment fingerprintKindsCount"
  );
  singleWebgpu.leadArm.summary = rebuiltSingle;

  const singleHighlights = buildReportHighlightsV3(singleWebgpu.leadArm);
  assert.equal(
    singleHighlights.some((h) => h.id === "fingerprinting-and-replay"),
    false,
    "single webgpu.requestAdapter call must not produce a high-severity fingerprinting highlight"
  );
  const singleSarif = reportToSarifV3(singleWebgpu);
  const webgpuSarif = singleSarif.runs[0].results.find((r) => r.ruleId === "SBL-FINGERPRINTING");
  assert.ok(webgpuSarif, "single webgpu telemetry may still appear as a note");
  assert.equal(webgpuSarif.level, "note", "single webgpu.requestAdapter must not be warning-level in SARIF");
  assert.equal(evaluateFailOnRulesV3(singleWebgpu, null, ["fingerprinting"]).length, 0);

  // The privacy panel counts all rows (2), while the summary counts only elevated signals (0),
  // and the fingerprinting table marks non-elevated rows Informational vs Elevated.
  singleWebgpu.leadArm.fingerprinting.push({
    kind: "document-cookie-writes",
    count: 3,
    realms: ["main"],
    apis: ["document.cookie.write"],
    scriptDomains: ["shop.example"],
    evidence: { writeCalls: 3 }
  });
  const singleHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: singleWebgpu,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(singleHtml, /Fingerprinting signals \(2\)/, "Privacy panel must count the 2 rows shown in its table");
  assertPageMatchV3(
    singleHtml,
    />0<\/div><div class="kpiLabel">Elevated fingerprinting or replay signals<\/div>/,
    "summary card must explicitly label Elevated FP and show 0 for telemetry-only entries"
  );
  assert.equal(
    (singleHtml.match(/<td>Informational<\/td>/g) ?? []).length,
    2,
    "table must mark both telemetry-only rows Informational"
  );
  assertPageNoMatchV3(singleHtml, /<td>Elevated<\/td>/);

  // Mixed elevated + informational rows: card counts Elevated FP (1), tab counts all 3 table rows (FP (3)), and table marks 1 Elevated + 2 Informational.
  const mixedFp = structuredClone(singleWebgpu);
  mixedFp.leadArm.fingerprinting.push({
    kind: "canvas",
    count: 2,
    realms: ["main"],
    apis: ["canvas2d.toDataURL"],
    scriptDomains: ["fp.example"],
    evidence: {}
  });
  const mixedFpHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: mixedFp,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(mixedFpHtml, /Fingerprinting signals \(3\)/, "Privacy panel must count all 3 rows rendered in the table");
  assertPageMatchV3(mixedFpHtml, />1<\/div><div class="kpiLabel">Elevated fingerprinting or replay signals<\/div>/);
  assert.equal((mixedFpHtml.match(/<td>Elevated<\/td>/g) ?? []).length, 1);
  assert.equal((mixedFpHtml.match(/<td>Informational<\/td>/g) ?? []).length, 2);

  // 2. No adapter.info wrapper or adapter.info severity rule (per rule 8).
  const initScript = buildFingerprintInitScriptV3("main");
  assertPageNoMatchV3(initScript, /requestAdapterInfo|webgpu\.adapter\.info/, "init script must not wrap adapter.info or requestAdapterInfo");
  const legacyAdapterInfoRecord = {
    kind: "webgpu" as const,
    count: 1,
    realms: ["main" as const],
    apis: ["webgpu.requestAdapter", "webgpu.adapter.info"],
    scriptDomains: ["renderer.shop.example"],
    evidence: { adapterRequests: 1, adapterInfoReads: 1 }
  };
  assert.equal(
    isSingleWebgpuProbeOnlyV3(legacyAdapterInfoRecord),
    true,
    "adapter.info must not elevate a single WebGPU call"
  );

  // 3. Repeated WebGPU requestAdapter probing (count >= 2) stays elevated.
  const probedWebgpu = makeSyntheticReportV3({
    reportId: "20261126-ffff0000000000000000000000000002"
  });
  probedWebgpu.leadArm.fingerprinting = [
    {
      kind: "webgpu",
      count: 2,
      realms: ["main"],
      apis: ["webgpu.requestAdapter"],
      scriptDomains: ["fp.tracker.example"],
      evidence: { adapterRequests: 2 }
    }
  ];
  const rebuiltProbed = buildArmSummaryV3({
    network: probedWebgpu.leadArm.network,
    websockets: probedWebgpu.leadArm.websockets,
    serviceWorkers: probedWebgpu.leadArm.serviceWorkers,
    cookies: probedWebgpu.leadArm.cookies,
    storage: probedWebgpu.leadArm.storage,
    beacons: probedWebgpu.leadArm.beacons,
    cnameCloaks: probedWebgpu.leadArm.cnameCloaks,
    fingerprinting: probedWebgpu.leadArm.fingerprinting,
    keystrokes: probedWebgpu.leadArm.keystrokes,
    consent: probedWebgpu.leadArm.consent
  });
  assert.equal(rebuiltProbed.fingerprintKindsCount, 1);
  probedWebgpu.leadArm.summary = rebuiltProbed;
  assert.ok(buildReportHighlightsV3(probedWebgpu.leadArm).some((h) => h.id === "fingerprinting-and-replay"));
  const probedSarif = reportToSarifV3(probedWebgpu).runs[0].results.find((r) => r.ruleId === "SBL-FINGERPRINTING");
  assert.equal(probedSarif?.level, "warning");
  assert.equal(evaluateFailOnRulesV3(probedWebgpu, null, ["fingerprinting"]).length, 1);
});

test("digest mismatches scope comparability to list-based or entity-based families and diff Markdown hides tables and entity lists on non-comparable pairs", () => {
  const base = makeSyntheticReportV3({
    reportId: "20261126-77770000000000000000000000000001",
    scannedAt: "2026-11-26T10:00:00.000Z"
  });
  base.leadArm.policy = {
    url: "https://shop.example/privacy",
    language: "en",
    textLength: 4000,
    fromIframe: false,
    claims: [],
    mentionedEntities: ["Google Analytics"],
    unmentionedEntities: []
  };
  const next = makeSyntheticReportV3({
    reportId: "20261126-77770000000000000000000000000002",
    scannedAt: "2026-11-26T11:00:00.000Z"
  });
  next.leadArm.policy = structuredClone(base.leadArm.policy);
  next.leadArm.network = [
    ...next.leadArm.network,
    {
      ...next.leadArm.network[1],
      id: 3,
      domain: "static.adnetwork.example",
      registrableDomain: "adnetwork.example",
      url: "https://static.adnetwork.example/js/ld/ld.js",
      entity: {
        entity: "Example Ad Network",
        parentOrg: "Example Ad Corp",
        category: "advertising",
        region: "EU",
        confidence: "curated",
        matchedDomain: "adnetwork.example"
      }
    }
  ];
  next.leadArm.summary = buildArmSummaryV3({ ...next.leadArm, firstPartyDomain: next.canonicalDomain });
  assert.equal(next.leadArm.summary.thirdPartyDomains, 2);
  assert.equal(next.leadArm.summary.thirdPartyRequests, 2);

  // 1. Scanner version mismatch makes the whole pair not comparable and hides the table and entity list in diff Markdown.
  const versionDiff = diffScanReportsV3(
    { ...base, provenance: { ...base.provenance, scannerVersion: "sbl-v3.0.0" } },
    next
  );
  assert.equal(versionDiff.comparability.status, "insufficient-evidence");
  assert.ok(versionDiff.comparability.reasons.length > 0);
  const versionMd = formatDiffMarkdownV3(versionDiff);
  assertPageNoMatchV3(versionMd, /\| Metric \| Delta \|/, "diff Markdown must hide metric table when whole pair is not comparable");
  assertPageNoMatchV3(versionMd, /\*\*Entities added:\*\*/, "diff Markdown must hide Entities added when whole pair is not comparable");

  // 2. Filter-list digest mismatch affects ONLY CNAME comparability (no separate "lists" family);
  //    CNAME delta prints as Not comparable in Markdown and nowhere as a number, other deltas print, and regressions=0.
  const listChanged = structuredClone(base);
  listChanged.reportId = "20261126-77770000000000000000000000000003";
  listChanged.scannedAt = "2026-11-26T11:30:00.000Z";
  listChanged.provenance.engineVersions.filterListsDigest = "lists-digest-new";
  listChanged.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "edge.analytics.example"],
      targetDomain: "analytics.example",
      entity: {
        entity: "Google Analytics",
        parentOrg: "Alphabet",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "analytics.example"
      },
      shieldsMatched: true,
      requestCount: 1
    }
  ];
  listChanged.leadArm.summary.cnameCloaksCount = 1;
  const listDiff = diffScanReportsV3(base, listChanged);
  assert.equal(listDiff.comparability.status, "partial", `expected partial comparability on filter-list change, got ${listDiff.comparability.status}`);
  assert.equal(listDiff.comparability.reasons.length, 0);
  assert.equal("lists" in listDiff.comparability.families, false, "diff must not include a separate lists family");
  assert.deepEqual(
    listDiff.comparability.insufficientEvidence.map((i) => i.family),
    ["cname"],
    `only cname should be not comparable on a filter-list-only change, got ${JSON.stringify(listDiff.comparability.insufficientEvidence)}`
  );
  assert.equal(listDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.equal(listDiff.comparability.families.network.status, "comparable");
  assert.equal(listDiff.comparability.families.entities.status, "comparable");
  assert.equal(listDiff.comparability.families.fingerprinting.status, "comparable");
  assert.equal(listDiff.regressions.length, 0, "filter-list-only change must suppress CNAME regression and yield 0 regressions");
  const listMd = formatDiffMarkdownV3(listDiff);
  assertPageMatchV3(listMd, /\| Metric \| Delta \|/, "other metric deltas remain visible on a filter-list-only change");
  assertPageMatchV3(listMd, /\| CNAME cloaks \| Not comparable \|/, "Markdown CNAME row must print Not comparable when cname family is not comparable");
  assertPageNoMatchV3(listMd, /\| CNAME cloaks \| [+-]?\d+ \|/, "Markdown CNAME row must not print numeric delta when cname family is not comparable");
  const listHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: [
      makeIndexedRowV3({ reportId: listChanged.reportId, scannedAt: listChanged.scannedAt }),
      makeIndexedRowV3({ reportId: base.reportId, scannedAt: base.scannedAt })
    ],
    initialDiff: listDiff
  });
  assertPageMatchV3(listHtml, /Partial comparability \(1 unevaluable\)/);
  assert.equal(kpiValueForLabelV3(listHtml, "Change in third-party domains"), "no change");
  assertPageMatchV3(listHtml, /<strong>CNAME uncloaking:<\/strong>/);
  assertPageNoMatchV3(listHtml, /Observed additions or increases/);

  // 3. Entity-catalog digest mismatch affects ONLY entity-based families (entities, cname, policy);
  //    network/lists/fingerprinting stay comparable, and entity lists/chips are hidden in UI and Markdown.
  const catalogChanged = structuredClone(next);
  catalogChanged.provenance.engineVersions.entityCatalogDigest = "catalog-digest-new";
  const catalogDiff = diffScanReportsV3(base, catalogChanged);
  assert.equal(catalogDiff.comparability.status, "partial", `expected partial comparability on catalog change, got ${catalogDiff.comparability.status}`);
  assert.equal(catalogDiff.comparability.reasons.length, 0);
  assert.equal((catalogDiff.comparability.families as Record<string, { status: string }>).entities?.status, "insufficient-evidence");
  assert.equal(catalogDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.equal(catalogDiff.comparability.families.policy.status, "insufficient-evidence");
  assert.equal(catalogDiff.comparability.families.network.status, "comparable");
  assert.equal(catalogDiff.comparability.families.fingerprinting.status, "comparable");
  assert.equal(
    catalogDiff.regressions.some((r) => r.kind === "new-tracking-entities" || r.kind === "new-cname-cloak"),
    false,
    "entity-catalog change must suppress new-tracking-entities and new-cname-cloak regressions"
  );
  const catalogMd = formatDiffMarkdownV3(catalogDiff);
  assertPageMatchV3(catalogMd, /\| Metric \| Delta \|/, "network deltas remain visible when only entity catalog changed");
  assertPageNoMatchV3(catalogMd, /\*\*Entities added:\*\*/, "entity list must be hidden when entity catalog changed");
  const catalogHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: [
      makeIndexedRowV3({ reportId: catalogChanged.reportId, scannedAt: catalogChanged.scannedAt }),
      makeIndexedRowV3({ reportId: base.reportId, scannedAt: base.scannedAt })
    ],
    initialDiff: catalogDiff
  });
  assertPageMatchV3(catalogHtml, /Change in third-party domains/);
  assertPageNoMatchV3(catalogHtml, /\+ Entity:/);
});

test("unavailable filter lists mark waterfall, initiator cards, CLI initiator lines, and indexed tracking_requests unavailable", async () => {
  const report = makeSyntheticReportV3({
    reportId: "20261126-88880000000000000000000000000001"
  });
  report.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  report.leadArm.summary.trackingRequests = 1;

  // 1. ReportViewV3 phase waterfall & initiator cards must show unavailable instead of "1 trk" / "1 tracking"
  const reportHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report
  });
  assertPageNoMatchV3(reportHtml, /requests? · \d+ tracking\b/i, "phase waterfall must not print numeric tracking when filter lists are unavailable");
  assertPageNoMatchV3(reportHtml, /\b\d+\s+tracking\b/i, "initiator cards must not print numeric tracking when filter lists are unavailable");
  assertPageMatchV3(reportHtml, /tracking unavailable/i, "waterfall and initiator cards must show tracking unavailable");

  // 2. CLI Markdown initiator line must show tracking unavailable instead of "1 tracking"
  const md = formatReportMarkdownV3(report);
  assertPageNoMatchV3(md, /\(\d+ req, \d+ tracking\)/i, "CLI initiator line must not print numeric tracking when filter lists are unavailable");
  assertPageMatchV3(md, /tracking unavailable/i, "CLI initiator line must show tracking unavailable");

  // 3. Index column tracking_requests must persist adblockListsProbeStatus="unavailable" and render Unavailable across corpus/history tables
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const meta = await store.getReportMeta(report.reportId);
    assert.ok(meta, "indexed report meta must exist");
    assert.equal(meta.adblockListsProbeStatus, "unavailable");

    const corpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialItems: [meta]
    });
    const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialItems: [meta]
    });
    const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
      domain: report.canonicalDomain,
      history: [meta]
    });
    assertPageMatchV3(corpusHtml, />Unavailable<\/td>/, "CorpusExplorerV3 must show Unavailable for tracking_requests");
    assertPageMatchV3(deepHtml, /<strong>Unavailable<\/strong>\s*<span[^>]*>tracking requests<\/span>/, "DeepCorpusSection must show Unavailable for tracking req");
    assertPageMatchV3(historyHtml, />Unavailable<\/td>/, "SiteHistoryViewV3 must show Unavailable for tracking_requests");
  } finally {
    close();
  }
});

test("validateScanReportV3 accepts all eight loadOutcome values and rejects unknown or missing loadOutcome", () => {
  const validOutcomes = [
    "ok",
    "bot-wall",
    "consent-wall",
    "http-error",
    "navigation-error",
    "timeout",
    "unavailable",
    "page-unverified"
  ] as const;

  for (const outcome of validOutcomes) {
    const report = makeSyntheticReportV3();
    report.leadArm.loadOutcome = outcome;
    assert.deepEqual(
      validateScanReportV3(report),
      [],
      `validateScanReportV3 must accept valid loadOutcome=${outcome}`
    );
  }

  const badLead = makeSyntheticReportV3();
  (badLead.leadArm as Record<string, unknown>).loadOutcome = "mystery-outcome";
  const badLeadIssues = validateScanReportV3(badLead);
  assert.ok(
    badLeadIssues.some((issue) => /leadArm\.loadOutcome/i.test(issue)),
    `validateScanReportV3 must reject unknown leadArm.loadOutcome, got ${JSON.stringify(badLeadIssues)}`
  );

  const missingLead = makeSyntheticReportV3();
  delete (missingLead.leadArm as Record<string, unknown>).loadOutcome;
  const missingLeadIssues = validateScanReportV3(missingLead);
  assert.ok(
    missingLeadIssues.some((issue) => /leadArm\.loadOutcome/i.test(issue)),
    `validateScanReportV3 must reject missing leadArm.loadOutcome, got ${JSON.stringify(missingLeadIssues)}`
  );

  const badComparison = makeSyntheticReportV3();
  const compArm = structuredClone(badComparison.leadArm);
  compArm.armId = "gpc-enabled";
  (compArm as Record<string, unknown>).loadOutcome = "bogus";
  badComparison.comparisonArms = [compArm];
  const badCompIssues = validateScanReportV3(badComparison);
  assert.ok(
    badCompIssues.some((issue) => /comparisonArms\[0\]\.loadOutcome/i.test(issue)),
    `validateScanReportV3 must reject unknown comparisonArms[0].loadOutcome, got ${JSON.stringify(badCompIssues)}`
  );
});

test("missing coverage status never reads as complete: the corpus table prints Unknown, the site list prints floor counts, pre-migration DB rows stay NULL, and d1-schema.sql matches code", async () => {
  // 1. Row object with absent probe status fields must print Unknown (never bare count)
  const missingStatusRow = makeIndexedRowV3({
    reportId: "20261126-99990000000000000000000000000001",
    canonicalDomain: "legacy-row.example",
    loadOutcome: "ok",
    thirdPartyDomains: 9,
    trackingRequests: 14,
    cookiesTotal: 12,
    networkProbeStatus: undefined,
    cookiesProbeStatus: undefined,
    adblockListsProbeStatus: undefined
  });
  const corpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [missingStatusRow]
  });
  assertPageNoMatchV3(corpusHtml, />9<\/td>/, "missing networkProbeStatus must not print bare 3P domain count");
  assertPageNoMatchV3(corpusHtml, />14<\/td>/, "missing adblockListsProbeStatus must not print bare tracking count");
  assertPageNoMatchV3(corpusHtml, />12<\/td>/, "missing cookiesProbeStatus must not print bare cookie count");
  assertPageMatchV3(corpusHtml, />Unknown<\/td>/, "missing probe status must render Unknown");

  // 2. Real pre-migration SQLite DB created BEFORE coverage status columns existed:
  //    migrating via D1ReportIndexStoreV3.init() must leave status columns NULL (undefined), never 'complete'.
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(`CREATE TABLE reports (
      report_id TEXT PRIMARY KEY,
      canonical_domain TEXT NOT NULL,
      final_url TEXT NOT NULL,
      scanned_at TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public',
      egress_region TEXT NOT NULL DEFAULT 'local',
      device TEXT NOT NULL DEFAULT 'desktop',
      load_outcome TEXT NOT NULL DEFAULT 'ok',
      http_status INTEGER,
      total_requests INTEGER NOT NULL DEFAULT 0,
      third_party_requests INTEGER NOT NULL DEFAULT 0,
      third_party_domains INTEGER NOT NULL DEFAULT 0,
      tracking_requests INTEGER NOT NULL DEFAULT 0,
      shields_blocked_standard INTEGER NOT NULL DEFAULT 0,
      shields_blocked_aggressive INTEGER NOT NULL DEFAULT 0,
      distinct_entities INTEGER NOT NULL DEFAULT 0,
      distinct_parent_orgs INTEGER NOT NULL DEFAULT 0,
      cookies_total INTEGER NOT NULL DEFAULT 0,
      third_party_cookies INTEGER NOT NULL DEFAULT 0,
      long_lived_cookies INTEGER NOT NULL DEFAULT 0,
      partitioned_cookies INTEGER NOT NULL DEFAULT 0,
      storage_keys_total INTEGER NOT NULL DEFAULT 0,
      websockets_total INTEGER NOT NULL DEFAULT 0,
      service_workers_total INTEGER NOT NULL DEFAULT 0,
      beacon_platforms INTEGER NOT NULL DEFAULT 0,
      server_side_tagging_endpoints INTEGER NOT NULL DEFAULT 0,
      cname_cloaks_count INTEGER NOT NULL DEFAULT 0,
      fingerprint_kinds_count INTEGER NOT NULL DEFAULT 0,
      keystroke_leaks_count INTEGER NOT NULL DEFAULT 0,
      r2_key TEXT NOT NULL,
      report_digest TEXT NOT NULL,
      expires_at TEXT
    )`);
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, r2_key, report_digest
    ) VALUES (
      '20261120-99990000000000000000000000000002', 'premig.example', 'https://premig.example/',
      '2026-11-20T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 30, 15, 8, 5, 7,
      'v3/reports/20261120-99990000000000000000000000000002.json', '${"b".repeat(64)}'
    )`);

    const { D1ReportIndexStoreV3, V3_INDEX_SCHEMA_STATEMENTS } = await import("./v3/storage/report-index");
    const store = new D1ReportIndexStoreV3({
      exec: (sql) => { sqlite.exec(sql); },
      run: (sql, params = []) => {
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await store.init();

    const migrated = await store.getReportMeta("20261120-99990000000000000000000000000002");
    assert.ok(migrated, "pre-migration row must survive init()");
    assert.equal(migrated.networkProbeStatus, undefined, "pre-migration row networkProbeStatus must be undefined, never 'complete'");
    assert.equal(migrated.cookiesProbeStatus, undefined, "pre-migration row cookiesProbeStatus must be undefined, never 'complete'");
    assert.equal(migrated.adblockListsProbeStatus, undefined, "pre-migration row adblockListsProbeStatus must be undefined");

    const migratedDeepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialItems: [migrated]
    });
    assertPageMatchV3(migratedDeepHtml, /<strong>at least 8<\/strong>\s*<span[^>]*>third-party domains<\/span>/);
    assertPageMatchV3(migratedDeepHtml, /<strong>Unknown<\/strong>\s*<span[^>]*>tracking requests<\/span>/);
    assertPageMatchV3(migratedDeepHtml, /<strong>at least 7<\/strong>\s*<span[^>]*>cookies<\/span>/);

    // 3. lib/v3/storage/d1-schema.sql reports columns must match V3_INDEX_SCHEMA_STATEMENTS exactly.
    const d1Sql = await readFile(path.resolve(__dirname, "../../lib/v3/storage/d1-schema.sql"), "utf8");
    const extractReportsCols = (sql: string) => {
      const m = sql.match(/CREATE TABLE IF NOT EXISTS reports\s*\(([\s\S]*?)\);?/i);
      assert.ok(m, "expected CREATE TABLE reports statement");
      return m[1]
        .split("\n")
        .map((line) => line.replace(/--.*$/, "").trim().replace(/,$/, ""))
        .filter((line) => line.length > 0 && !line.startsWith("PRIMARY KEY") && !line.startsWith("FOREIGN KEY"));
    };
    assert.deepEqual(extractReportsCols(d1Sql), extractReportsCols(V3_INDEX_SCHEMA_STATEMENTS[0]));
  } finally {
    sqlite.close();
  }
});

test("site page list, corpus KPI cards, evidence tab labels, and phase waterfall gate counts on load outcome and probe coverage", async () => {
  // 1. Site page deep snapshot list must gate Third-party domains and Total cookies via formatIndexedCountV3
  const renderSiteDeepSection = async (snapshot: ReturnType<typeof makeIndexedRowV3>) => {
    const sitePageMod = loadTsxModule<{
      default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
    }>("app/sites/[domain]/page.tsx", {
      "@/lib/corpus-overview": {
        entryEligibleForCorpusRollups: () => false,
        loadCorpusOverview: async () => ({
          entries: [
            {
              id: "2026-11-20-example-com",
              siteKey: "example.com",
              domain: "example.com",
              requestedUrl: "https://example.com/",
              scannedAt: "2026-11-20T00:00:00.000Z",
              headline: "Contacted 3 third-party domains.",
              device: "desktop",
              thirdPartyRequests: 5,
              trackerRequests: 2,
              thirdPartyCookies: 1,
              requestEvidenceComplete: true,
              cookieEvidenceComplete: true,
              capped: false,
              runOutcome: "complete",
              consentMode: "passive",
              gpc: false,
              shieldsMode: "none",
              reportKind: "corpus",
              corpusCohort: { id: "v2-r2" },
              sinceLastScan: null
            }
          ]
        })
      },
      "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
      "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
      "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => snapshot }
    });
    const html = renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
    const m = /<section[^>]*aria-labelledby="deep-inspection-title"[\s\S]*?<\/section>/.exec(html);
    assert.ok(m, "expected deep-inspection section");
    return m[0];
  };

  const partialSiteHtml = await renderSiteDeepSection(
    makeIndexedRowV3({
      canonicalDomain: "example.com",
      thirdPartyDomains: 5,
      cookiesTotal: 3,
      networkProbeStatus: "partial",
      cookiesProbeStatus: "partial"
    })
  );
  assertPageMatchV3(partialSiteHtml, /<dd>at least 5<\/dd>/, "site page must qualify partial third-party domains with at least");
  assertPageMatchV3(partialSiteHtml, /<dd>at least 3<\/dd>/, "site page must qualify partial cookies with at least");

  const blockedSiteHtml = await renderSiteDeepSection(
    makeIndexedRowV3({
      canonicalDomain: "example.com",
      loadOutcome: "bot-wall",
      thirdPartyDomains: 0,
      cookiesTotal: 0
    })
  );
  assertPageMatchV3(blockedSiteHtml, /<dd>Not measured<\/dd>/, "site page must show Not measured on bot-wall");
  assertPageNoMatchV3(blockedSiteHtml, /<dd>0<\/dd>/);

  // 2. Corpus KPI cards must gate median/signal KPIs when no sites have complete measured visits
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const blockedReport = makeSyntheticReportV3({
      reportId: "20261126-77770000000000000000000000000091",
      canonicalDomain: "blocked.example"
    });
    blockedReport.leadArm.loadOutcome = "bot-wall";
    blockedReport.leadArm.keystrokes.fieldsTyped = 0;
    blockedReport.leadArm.summary.thirdPartyDomains = 0;
    await store.indexReport(blockedReport, { r2Key: reportBlobKeyV3(blockedReport.reportId), visibility: "corpus" });
    const stats = await store.getCorpusOverviewStats();
    const explorerHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialStats: stats
    });
    assertPageMatchV3(explorerHtml, /Not measured<\/div><div class="kpiLabel">Median third-party domains/);
    assertPageMatchV3(explorerHtml, /Not tested<\/div><div class="kpiLabel">Sites with Typing Test Transmissions/);
    assertPageMatchV3(explorerHtml, /Not measured<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz/);
    const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialStats: stats
    });
    assertPageMatchV3(deepHtml, /Not measured<\/div><div class="kpiLabel">Median third-party domains/);
  } finally {
    close();
  }

  // 3. Evidence tab labels & phase waterfall must gate on loadOutcome and probe coverage
  const failedReport = makeSyntheticReportV3();
  failedReport.leadArm.loadOutcome = "bot-wall";
  const failedReportHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: failedReport,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(failedReportHtml, /Requests \(Not measured\)/);
  assertPageMatchV3(failedReportHtml, /Analytics beacons \(Not measured\)/);
  assertPageMatchV3(failedReportHtml, /Cookies \(Not measured\) &amp; storage \(Not measured\)/);
  assertPageMatchV3(failedReportHtml, /CNAME \(Not measured\) · Fingerprinting signals \(Not measured\)/);
  assertPageNoMatchV3(failedReportHtml, /\d+ requests? · \d+ tracking/, "waterfall must not print bare req/trk on failed visit");

  const partialReport = makeSyntheticReportV3();
  partialReport.leadArm.probes.adblockLists = { status: "complete" };
  partialReport.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 2 };
  partialReport.leadArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 1 };
  const partialReportHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: partialReport
  });
  assertPageMatchV3(partialReportHtml, /Requests \(at least 2\)/);
  assertPageMatchV3(partialReportHtml, /Cookies \(at least 1\)/);
  assertPageMatchV3(partialReportHtml, /at least 2 requests · at least 1 tracking/);
});

test("old-rule index rows withhold CNAME/sGTM/FP chips, site-page counts, and KPI contributions while new-rule rows show them, and CNAME site input is consistent", async () => {
  // 1. Old-rule row (no derivedCountsVersion) vs new-rule row (written by indexReport)
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    const { D1ReportIndexStoreV3 } = await import("./v3/storage/report-index");
    const store = new D1ReportIndexStoreV3({
      exec: (sql: string) => { sqlite.exec(sql); },
      run: (sql: string, params: readonly unknown[] = []) => {
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await store.init();

    // Insert an old-rule row directly without derived_counts_version (simulating pre-H3 row already in D1)
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, server_side_tagging_endpoints, cname_cloaks_count,
      fingerprint_kinds_count, network_probe_status, cookies_probe_status, adblock_lists_probe_status,
      r2_key, report_digest
    ) VALUES (
      '20261119-aaaa0000000000000000000000000001', 'oldrule.example', 'https://oldrule.example/',
      '2026-11-19T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 10, 4, 6, 3,
      2, 3, 2, 'complete', 'complete', 'complete',
      'v3/reports/20261119-aaaa0000000000000000000000000001.json', '${"c".repeat(64)}'
    )`);

    const oldRow = await store.getReportMeta("20261119-aaaa0000000000000000000000000001");
    assert.ok(oldRow);
    const oldStats = await store.getCorpusOverviewStats();
    assert.equal(oldStats.sitesWithCnameCloaks, 0, "old-rule row must not contribute to sitesWithCnameCloaks");
    assert.equal(oldStats.sitesWithServerSideTagging, 0, "old-rule row must not contribute to sitesWithServerSideTagging");

    const oldCorpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialItems: [oldRow],
      initialStats: oldStats
    });
    assertPageNoMatchV3(oldCorpusHtml, /3 CNAME/, "old-rule row must not render CNAME chip");
    assertPageNoMatchV3(oldCorpusHtml, />Same-site GA4, Meta, TikTok or Zaraz pattern</, "old-rule row must withhold the first-party analytics chip");
    assertPageNoMatchV3(oldCorpusHtml, /2 elevated fingerprinting or replay/, "old-rule row must not render FP chip");
    assertPageMatchV3(oldCorpusHtml, /Unknown<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz/);

    const oldDeepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialItems: [oldRow],
      initialStats: oldStats
    });
    assertPageNoMatchV3(oldDeepHtml, /3 CNAME/);
    assertPageNoMatchV3(oldDeepHtml, />Same-site GA4, Meta, TikTok or Zaraz pattern</);
    assertPageNoMatchV3(oldDeepHtml, /2 elevated fingerprinting or replay/);

    // Now index a current-rule report with real CNAME, sGTM, and elevated fingerprinting or replay
    const newReport = makeSyntheticReportV3({
      reportId: "20261126-aaaa0000000000000000000000000002",
      canonicalDomain: "newrule.example",
      finalUrl: "https://newrule.example/"
    });
    newReport.leadArm.cnameCloaks = [
      {
        host: "metrics.newrule.example",
        cnameChain: ["metrics.newrule.example", "edge.adnetwork.example"],
        targetDomain: "adnetwork.example",
        entity: {
          entity: "Example Ad Network",
          parentOrg: "Example Ad Corp",
          category: "advertising",
          region: "EU",
          confidence: "cname-uncloaked",
          matchedDomain: "adnetwork.example"
        },
        shieldsMatched: true,
        requestCount: 1
      }
    ];
    newReport.leadArm.beacons = [
      {
        platform: "Google Analytics 4",
        product: "Google Analytics 4",
        format: "ga4",
        endpointHost: "metrics.newrule.example",
        firstPartyEndpoint: true,
        serverSideTagging: true,
        events: ["page_view"],
        scrollDepths: [],
        identifierCategories: [],
        consentModeSignals: [],
        requests: 1,
        phases: ["passive-load"],
        complete: true
      }
    ];
    newReport.leadArm.fingerprinting = [
      {
        kind: "canvas",
        count: 1,
        realms: ["main"],
        apis: ["canvas2d.toDataURL"],
        scriptDomains: [],
        evidence: {}
      }
    ];
    await store.indexReport(newReport, { r2Key: reportBlobKeyV3(newReport.reportId), visibility: "corpus" });

    const newRow = await store.getReportMeta(newReport.reportId);
    assert.ok(newRow);
    assert.equal(newRow.derivedCountsVersion, DERIVED_COUNTS_VERSION_V3, "new-rule row must record current derivedCountsVersion");
    const combinedStats = await store.getCorpusOverviewStats();
    assert.equal(combinedStats.sitesWithCnameCloaks, 1, "only new-rule row contributes to sitesWithCnameCloaks");
    assert.equal(combinedStats.sitesWithServerSideTagging, 1, "only new-rule row contributes to sitesWithServerSideTagging");

    // D1 filters and tracking-requests sort must exclude/demote old-rule rows without current derivedCountsVersion
    const cnameFiltered = await store.queryCorpus({ hasCnameCloaks: true });
    assert.deepEqual(
      cnameFiltered.items.map((r) => r.canonicalDomain),
      ["newrule.example"],
      "D1 hasCnameCloaks filter must leave out old-rule row"
    );
    const sgtmFiltered = await store.queryCorpus({ hasServerSideTagging: true });
    assert.deepEqual(
      sgtmFiltered.items.map((r) => r.canonicalDomain),
      ["newrule.example"],
      "D1 hasServerSideTagging filter must leave out old-rule row"
    );
    const fpFiltered = await store.queryCorpus({ hasFingerprinting: true });
    assert.deepEqual(
      fpFiltered.items.map((r) => r.canonicalDomain),
      ["newrule.example"],
      "D1 hasFingerprinting filter must leave out old-rule row"
    );
    const trackingSorted = await store.queryCorpus({ sort: "tracking-requests" });
    assert.deepEqual(
      trackingSorted.items.map((r) => r.canonicalDomain),
      ["newrule.example", "oldrule.example"],
      "D1 tracking-requests sort must rank current-rule row ahead of old-rule row"
    );

    // Static snapshot filter & sort must apply the exact same derivedCountsVersion rule
    const staticSnapshot = {
      schemaVersion: 1 as const,
      generatedAt: "2026-11-27T00:00:00.000Z",
      stats: combinedStats,
      items: [oldRow, newRow]
    };
    const baseFilter = {
      q: "",
      entity: "",
      parentOrg: "",
      sort: "newest",
      hasKeystrokes: false,
      hasCname: false,
      hasSgtm: false,
      hasFp: false
    };
    assert.deepEqual(
      filterStaticCorpusSnapshotV3(staticSnapshot, { ...baseFilter, hasCname: true }).map((r) => r.canonicalDomain),
      ["newrule.example"],
      "static snapshot hasCname filter must leave out old-rule row"
    );
    assert.deepEqual(
      filterStaticCorpusSnapshotV3(staticSnapshot, { ...baseFilter, hasSgtm: true }).map((r) => r.canonicalDomain),
      ["newrule.example"],
      "static snapshot hasSgtm filter must leave out old-rule row"
    );
    assert.deepEqual(
      filterStaticCorpusSnapshotV3(staticSnapshot, { ...baseFilter, hasFp: true }).map((r) => r.canonicalDomain),
      ["newrule.example"],
      "static snapshot hasFp filter must leave out old-rule row"
    );
    assert.deepEqual(
      filterStaticCorpusSnapshotV3(staticSnapshot, { ...baseFilter, sort: "tracking-requests" }).map((r) => r.canonicalDomain),
      ["newrule.example", "oldrule.example"],
      "static snapshot tracking-requests sort must rank current-rule row ahead of old-rule row"
    );

    const newCorpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialItems: [newRow],
      initialStats: combinedStats
    });
    assertPageMatchV3(newCorpusHtml, /1 CNAME/);
    assertPageMatchV3(newCorpusHtml, />Same-site GA4, Meta, TikTok or Zaraz pattern</);
    assertPageMatchV3(newCorpusHtml, /1 elevated fingerprinting or replay/);

    // Site page must also hide old-rule CNAME/sGTM/FP lines while rendering current-rule rows
    const renderSiteForRow = async (snapshot: typeof oldRow) => {
      const sitePageMod = loadTsxModule<{
        default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
      }>("app/sites/[domain]/page.tsx", {
        "@/lib/corpus-overview": {
          entryEligibleForCorpusRollups: () => false,
          loadCorpusOverview: async () => ({
            entries: [
              {
                id: "2026-11-20-example-com",
                siteKey: "example.com",
                domain: "example.com",
                requestedUrl: "https://example.com/",
                scannedAt: snapshot.scannedAt,
                headline: "Contacted 4 third-party domains.",
                device: "desktop",
                thirdPartyRequests: 5,
                trackerRequests: 2,
                thirdPartyCookies: 1,
                requestEvidenceComplete: true,
                cookieEvidenceComplete: true,
                capped: false,
                runOutcome: "complete",
                consentMode: "passive",
                gpc: false,
                shieldsMode: "none",
                reportKind: "corpus",
                corpusCohort: { id: "v2-r2" },
                sinceLastScan: null
              }
            ]
          })
        },
        "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
        "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
        "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => snapshot }
      });
      return renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
    };
    const oldSiteHtml = await renderSiteForRow(oldRow);
    assertPageNoMatchV3(oldSiteHtml, /CNAME cloak/);
    assertPageNoMatchV3(oldSiteHtml, /Same-site GA4, Meta, TikTok or Zaraz observed/);
    assertPageNoMatchV3(oldSiteHtml, /fingerprinting signal/);
    const newSiteHtml = await renderSiteForRow(newRow);
    assertPageMatchV3(newSiteHtml, /1 CNAME cloak\b/);
    assertPageMatchV3(newSiteHtml, /Same-site GA4, Meta, TikTok or Zaraz observed/);
    assertPageMatchV3(newSiteHtml, /1 elevated fingerprinting signal observed/);
  } finally {
    sqlite.close();
  }

  // 2. Consistent canonicalDomain input to buildComparisonDeltaV3 CNAME rule:
  //    when finalUrl is on m.shop.example, canonicalDomain="shop.example" must still exclude www.shop.example CNAME.
  const { buildComparisonDeltaV3 } = await import("./v3/scanner/summary");
  const base = makeSyntheticReportV3({ canonicalDomain: "shop.example", finalUrl: "https://m.shop.example/" });
  base.leadArm.finalUrl = "https://m.shop.example/";
  base.leadArm.network = [];
  base.leadArm.summary.topEntities = [];
  base.leadArm.cnameCloaks = [
    {
      host: "www.shop.example",
      cnameChain: ["www.shop.example", "cdn.adnetwork.example"],
      targetDomain: "adnetwork.example",
      entity: {
        entity: "Example Ad Network",
        parentOrg: "Example Ad Corp",
        category: "advertising",
        region: "EU",
        confidence: "cname-uncloaked",
        matchedDomain: "adnetwork.example"
      },
      shieldsMatched: true,
      requestCount: 1
    }
  ];
  const variant = structuredClone(base.leadArm);
  variant.armId = "gpc-enabled";
  variant.cnameCloaks = [];
  const delta = buildComparisonDeltaV3(base.leadArm, variant, "gpc", "shop.example");
  assert.deepEqual(
    delta.entitiesRemoved,
    [],
    `www.shop.example must be excluded from CNAME entities when canonicalDomain="shop.example" is passed, got ${JSON.stringify(delta.entitiesRemoved)}`
  );
});

test("tracking request counts exclude first-party list matches and old-rule Tracking columns print Unknown", async () => {
  // 1. First-party request matching Shields aggressive list must NOT be counted in trackingRequests
  const report = makeSyntheticReportV3({
    reportId: "20261126-dddd0000000000000000000000000001",
    canonicalDomain: "shop.example"
  });
  report.leadArm.network[0].thirdParty = false;
  report.leadArm.network[0].shields.matched = true;
  report.leadArm.network[0].shields.shouldBlockAggressive = true;
  report.leadArm.network[0].shields.rule = "||shop.example/banner.js^";
  // network[1] is the single third-party analytics request (thirdParty=true)
  const rebuilt = buildArmSummaryV3({
    network: report.leadArm.network,
    websockets: report.leadArm.websockets,
    serviceWorkers: report.leadArm.serviceWorkers,
    cookies: report.leadArm.cookies,
    storage: report.leadArm.storage,
    beacons: report.leadArm.beacons,
    cnameCloaks: report.leadArm.cnameCloaks,
    fingerprinting: report.leadArm.fingerprinting,
    keystrokes: report.leadArm.keystrokes,
    consent: report.leadArm.consent,
    firstPartyDomain: report.canonicalDomain
  });
  assert.equal(
    rebuilt.trackingRequests,
    1,
    `first-party list match must not inflate trackingRequests, got ${rebuilt.trackingRequests}`
  );

  // 2. Old-rule indexed row (without derivedCountsVersion) must print Unknown in Tracking columns
  const oldRow = makeIndexedRowV3({
    reportId: "20261119-dddd0000000000000000000000000002",
    canonicalDomain: "oldtracking.example",
    thirdPartyDomains: 4,
    trackingRequests: 19,
    cookiesTotal: 3,
    fingerprintKindsCount: 2,
    derivedCountsVersion: undefined
  });
  const oldExplorer = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [oldRow]
  });
  const oldDeep = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [oldRow]
  });
  const oldHistory = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: oldRow.canonicalDomain,
    history: [oldRow]
  });
  assertPageNoMatchV3(oldExplorer, />19<\/td>/, "old-rule row must not print old Tracking Req count in CorpusExplorerV3");
  assertPageMatchV3(oldExplorer, />Unknown<\/td>/);
  assertPageNoMatchV3(oldDeep, /<strong>19<\/strong>\s*<span[^>]*>tracking requests<\/span>/, "old-rule row must not print old tracking req in DeepCorpusSection");
  assertPageMatchV3(oldDeep, /<strong>Unknown<\/strong>\s*<span[^>]*>tracking requests<\/span>/);
  assertPageNoMatchV3(oldHistory, />19<\/td>/, "old-rule row must not print old Tracking Req count in SiteHistoryViewV3");
  assertPageNoMatchV3(oldExplorer, /2 elevated fingerprinting or replay/);
  assertPageNoMatchV3(oldDeep, /2 elevated fingerprinting or replay/);

  // 3. Re-indexed row without probes.adblockLists writes NULL (renders Unknown), while a row with complete probes.adblockLists stores third-party-only tracking count (1) and renders it
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    report.leadArm.summary.trackingRequests = 2; // simulate stored report that counted 1st-party list match
    delete report.leadArm.probes.adblockLists;
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const indexedNoProbe = await store.getReportMeta(report.reportId);
    assert.ok(indexedNoProbe);
    assert.equal(indexedNoProbe.trackingRequests, 1, "indexReport must store third-party-only trackingRequests");
    assert.equal(
      indexedNoProbe.adblockListsProbeStatus,
      undefined,
      "missing probes.adblockLists must write NULL so adblockListsProbeStatus reads as unknown"
    );
    const noProbeExplorer = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialItems: [indexedNoProbe]
    });
    assertPageMatchV3(noProbeExplorer, />Unknown<\/td>/, "missing probes.adblockLists must render Tracking cell as Unknown");

    report.leadArm.probes.adblockLists = { status: "complete" };
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const indexedWithProbe = await store.getReportMeta(report.reportId);
    assert.ok(indexedWithProbe);
    assert.equal(indexedWithProbe.adblockListsProbeStatus, "complete");
    const newExplorer = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialItems: [indexedWithProbe]
    });
    assertPageMatchV3(newExplorer, />1<\/td>/);
  } finally {
    close();
  }
});

test("requests tab, probe coverage lists, watch-diff reasons, and family labels map remaining raw tokens to plain reader text", () => {
  // 1. Default Requests tab + scope drawer + PDF + Markdown must map network reason, probe keys (including adblockLists), and no-eligible-input-fields
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  report.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  report.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  report.leadArm.keystrokes.fieldsTyped = 0;

  const defaultTabHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialScopeOpen: true
  });
  assertPageNoMatchV3(defaultTabHtml, /worker-requests-unobserved/, "Requests tab must not print raw network reason token");
  assertPageNoMatchV3(defaultTabHtml, /no-eligible-input-fields/, "ReportViewV3 must not print raw no-eligible-input-fields token");
  assertPageNoMatchV3(defaultTabHtml, /<code>adblockLists<\/code>|<code>serviceWorkers<\/code>/, "scope drawer must not print raw probe keys");
  assertPageMatchV3(defaultTabHtml, /Brave Shields filter lists/);
  assertPageMatchV3(defaultTabHtml, /one or more background workers ran outside network capture/);

  const pdfHtml = renderReportV3PrintHtml(report);
  assertPageNoMatchV3(pdfHtml, /no-eligible-input-fields|adblockLists|worker-requests-unobserved/);
  assertPageMatchV3(pdfHtml, /Brave Shields filter lists/);
  assertPageMatchV3(pdfHtml, /no eligible input fields were found on this page/);

  const md = formatReportMarkdownV3(report);
  assertPageNoMatchV3(md, /no-eligible-input-fields|adblockLists|worker-requests-unobserved|keystrokes:/);
  assertPageMatchV3(md, /Brave Shields filter lists/);
  assertPageMatchV3(md, /The typing test: skipped \(no eligible input fields were found on this page\)/);

  // 2. Watch-diff reasons, context notes, SiteHistoryViewV3 family labels, and diff Markdown must avoid raw tokens, commits, and scanner version strings
  const prev = makeSyntheticReportV3({ reportId: "20261120-55550000000000000000000000000001", scannedAt: "2026-11-20T12:00:00.000Z" });
  prev.provenance.buildCommit = "aaa111222333";
  prev.leadArm.probes.network = { status: "partial", reason: "request-cap-reached" };
  prev.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  prev.leadArm.keystrokes.fieldsTyped = 0;
  const curr = makeSyntheticReportV3({ reportId: "20261126-55550000000000000000000000000002" });
  curr.provenance.buildCommit = "bbb444555666";
  curr.provenance.engineVersions.filterListsDigest = "lists-digest-new";
  curr.leadArm.conditions.scrollCheck = false;
  const mismatched = diffScanReportsV3(prev, curr);
  assert.match(mismatched.comparability.reasons.join(" "), /scroll settings differed/);
  assert.doesNotMatch(mismatched.comparability.reasons.join(" "), /scrollCheck/);

  // With matching visit settings the independent family labels are visible.
  curr.leadArm.conditions.scrollCheck = true;
  const partialDiff = diffScanReportsV3(prev, curr);
  const diffText = [
    ...partialDiff.comparability.reasons,
    ...partialDiff.comparability.notes,
    ...partialDiff.comparability.insufficientEvidence.map((i) => i.reason)
  ].join("\n");
  assertPageNoMatchV3(diffText, /request-cap-reached|no-eligible-input-fields|scrollCheck|aaa111222333|bbb444555666|activeInputProbe|policyCheck|loadOutcome=/);
  assertPageMatchV3(diffText, /scanner build changed/i);

  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: curr.canonicalDomain,
    history: [
      makeIndexedRowV3({ reportId: curr.reportId, scannedAt: curr.scannedAt }),
      makeIndexedRowV3({ reportId: prev.reportId, scannedAt: prev.scannedAt })
    ],
    initialDiff: partialDiff
  });
  assertPageNoMatchV3(historyHtml, /<strong>keystrokes:<\/strong>|<strong>cname:<\/strong>|<strong>network:<\/strong>/);
  assertPageMatchV3(historyHtml, /<strong>The typing test:<\/strong>/);
  assertPageMatchV3(historyHtml, /<strong>CNAME uncloaking:<\/strong>/);

  const versionPrev = makeSyntheticReportV3({ reportId: "20261120-55550000000000000000000000000003" });
  versionPrev.provenance.scannerVersion = "sbl-v3.0.0";
  const versionDiff = diffScanReportsV3(versionPrev, curr);
  assert.doesNotMatch(versionDiff.comparability.reasons.join(" "), /sbl-v3\.0\.0/, "scanner version reason must be in words, not raw version strings");

  const loadFailCurr = makeSyntheticReportV3({ reportId: "20261126-55550000000000000000000000000004" });
  loadFailCurr.leadArm.loadOutcome = "bot-wall";
  loadFailCurr.scannedAt = "2026-11-26T13:00:00.000Z";
  const loadFailDiff = diffScanReportsV3(makeSyntheticReportV3(), loadFailCurr);
  assert.doesNotMatch(loadFailDiff.comparability.reasons.join(" "), /loadOutcome=|bot-wall/);
});

test("reader text replaces leftover keystroke, probe, Root Cause, n/t, and baseline-only exit-3 help wording", async () => {
  // 1. PDF HTML must not say "keystroke" or "Probe Coverage"
  const tested = makeSyntheticReportV3();
  tested.leadArm.keystrokes.fieldsTyped = 2;
  tested.leadArm.keystrokes.leaks = [];
  tested.leadArm.probes.keystrokes = { status: "complete" };
  const testedPdf = renderReportV3PrintHtml(tested);
  assertPageNoMatchV3(testedPdf, /keystroke/i, "PDF HTML must not use keystroke wording");
  assertPageMatchV3(testedPdf, /no pre-submission transmission observed/);
  assertPageNoMatchV3(testedPdf, /Probe Coverage/);
  assertPageMatchV3(testedPdf, /Check Coverage/);

  // 2. watch-diff improvement sentence must not say "Keystroke leaks dropped"
  const withLeak = makeSyntheticReportV3({ reportId: "20261120-66660000000000000000000000000001", scannedAt: "2026-11-20T12:00:00.000Z" });
  withLeak.leadArm.keystrokes.fieldsTyped = 2;
  withLeak.leadArm.keystrokes.leaks = [
    {
      domain: "collector.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      transport: "http-body",
      encoding: "plain",
      phase: "active-input"
    }
  ];
  withLeak.leadArm.summary.keystrokeLeaksCount = 1;
  const clean = makeSyntheticReportV3({ reportId: "20261126-66660000000000000000000000000002" });
  clean.leadArm.keystrokes.fieldsTyped = 2;
  clean.leadArm.keystrokes.leaks = [];
  clean.leadArm.summary.keystrokeLeaksCount = 0;
  const impDiff = diffScanReportsV3(withLeak, clean);
  assert.doesNotMatch(impDiff.improvements.join(" "), /keystroke/i);
  assert.match(impDiff.improvements.join(" "), /Pre-submission typing test transmissions dropped from 1 to 0/);

  // 3. CLI help exit-3 line must state that --fail-on-insufficient-evidence applies with --diff
  let helpOut = "";
  const helpCode = await runSblCli(["--help"], { stdout: (s) => { helpOut += s; } });
  assert.equal(helpCode, 0);
  assertPageMatchV3(
    helpOut,
    /--fail-on-insufficient-evidence\s+With --diff, exit with code 3 when the baseline comparison lacks comparable evidence\n/
  );
  assertPageMatchV3(helpOut, /3\s+Unevaluable check or baseline comparison \(insufficient evidence\)/);

  // 4. Markdown formatter must not say "Root Cause" or "n/t"
  const untested = makeSyntheticReportV3();
  untested.leadArm.keystrokes.fieldsTyped = 0;
  untested.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  const md = formatReportMarkdownV3(untested);
  assertPageNoMatchV3(md, /Root Cause/i);
  assertPageMatchV3(md, /### Top Recorded Request Initiators/);
  assertPageNoMatchV3(md, /\bn\/t\b/);
  assertPageMatchV3(md, /not tested \(0 fields\)/);

  // 5. ReportViewV3 must say "check" instead of "probe" in reader headings and "not tested" instead of "n/t"
  const viewReport = makeSyntheticReportV3();
  viewReport.leadArm.keystrokes.fieldsTyped = 0;
  viewReport.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  viewReport.leadArm.probes.consent = { status: "partial", reason: "consent-probe-error" };
  viewReport.leadArm.probes.cname = { status: "partial", reason: "dns-lookup-failures" };
  viewReport.leadArm.probes.fingerprinting = { status: "partial", reason: "observer-read-timeout" };
  const viewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: viewReport,
    initialTab: "privacy-signals",
    initialScopeOpen: true
  });
  assertPageNoMatchV3(viewHtml, /\bn\/t\b/, "ReportViewV3 must say not tested instead of n/t");
  assertPageMatchV3(viewHtml, /Not tested/);
  assertPageNoMatchV3(viewHtml, /Probes:|Probe Coverage|Consent probe|CNAME uncloaking probe|Fingerprinting probe/);
  assertPageMatchV3(viewHtml, /Checks:/);
  assertPageMatchV3(viewHtml, /Check Coverage/);
  assertPageMatchV3(viewHtml, /Consent check partial/);
  assertPageMatchV3(viewHtml, /CNAME uncloaking check partial/);
  assertPageMatchV3(viewHtml, /Fingerprinting check partial/);
});

test("every report view explains an unavailable comparison even when neither visit was measured", () => {
  const { renderLocalSummaryHtmlV3 } = loadTsxModule<{
    renderLocalSummaryHtmlV3: (report: ScanReportV3, arm: ScanArmV3, highlights: []) => string;
  }>("app/_components/v3/ReportViewV3.tsx");
  const report = makeLegacyStoredReportV3();
  report.leadArm.loadOutcome = "navigation-error";
  report.comparisonArms[0].loadOutcome = "timeout";
  const original = JSON.stringify(report);
  for (const output of [
    renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report }),
    renderLocalSummaryHtmlV3(report, report.leadArm, []),
    renderReportV3PrintHtml(report),
    formatReportMarkdownV3(report)
  ]) {
    assertPageMatchV3(output, /0 of 2 visits measured\. 0 of 1 comparison available\./);
    assertPageMatchV3(output, /page failed to load/);
    assertPageMatchV3(output, /Not compared \(visit timed out before finishing\)/);
    assertPageMatchV3(output, /cannot establish cause and effect/);
    assertPageNoMatchV3(output, /Evidence reflects one controlled visit|Requests Δ|Requests: no change/);
  }
  assert.equal(JSON.stringify(report), original);
});

test("selecting a visit shows its redacted URL and hides unsupported cookie totals", () => {
  const report = makeLegacyStoredReportV3();
  const [visit] = report.comparisonArms;
  visit.finalUrl = "https://news.example/redirect?version=secret-value#fragment";
  report.finalUrl = report.leadArm.finalUrl = report.leadArm.network[0].url =
    visit.network[0].url = "https://news.example/redirect";
  for (const status of ["unavailable", "skipped"] as const) {
    visit.probes.cookies = { status, reason: status === "skipped" ? "probe-disabled" : "cookie-read-failed" };
    const view = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report, initialArmId: visit.armId
    });
    assertPageMatchV3(view, /https:\/\/news\.example\/redirect<\/span>/);
    assertPageNoMatchV3(view, /secret-value|#fragment|Cookies \(\d+ &gt;30d\)/);
    assertPageMatchV3(view, /Cookies: Not comparable/);
    assertPageMatchV3(view, /Cookie difference withheld because/);
  }
});

test("partial network capture counts as a measurement but cannot support a comparison", () => {
  const report = makeLegacyStoredReportV3();
  report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 4 };
  for (const output of [renderReportV3PrintHtml(report), formatReportMarkdownV3(report)]) {
    assertPageMatchV3(output, /2 of 2 visits measured, including 1 with partial network capture/);
    assertPageMatchV3(output, /0 of 1 comparison available/);
    assertPageMatchV3(output, /the per-visit request recording limit was reached/);
    assertPageMatchV3(output, /Not compared \(incomplete capture\)/);
    assertPageNoMatchV3(output, /Requests Δ/);
  }
});

test("PDF entity totals and per-service request and domain counts reflect network coverage", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const check = (heading: string, cell: string) => {
    const html = renderReportV3PrintHtml(report);
    assert.ok(html.includes(`Top Entities &amp; Corporate Groups (${heading})</h2>`), heading);
    assert.ok(html.includes(`<td class="num">${cell}</td><td class="num">${cell}</td></tr>`), cell);
  };
  check("1 entity / 1 parent organization", "1");
  arm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  check("at least 1 entity / at least 1 parent organization", "at least 1");
  arm.probes.network = { status: "complete", omittedCount: 2 };
  check("at least 1 entity / at least 1 parent organization", "at least 1");
  arm.probes.network = { status: "unavailable" };
  check("Unavailable", "Unavailable");
  arm.probes.network = { status: "complete" };
  arm.loadOutcome = "timeout";
  check("at least 1 entity / at least 1 parent organization", "at least 1");
});

test("PDF and local print qualify delivery on the affected visit without changing the saved report", () => {
  const { renderLocalSummaryHtmlV3 } = loadTsxModule<{
    renderLocalSummaryHtmlV3: (report: ScanReportV3, arm: ScanArmV3, highlights: ScanReportV3["highlights"]) => string;
  }>("app/_components/v3/ReportViewV3.tsx");
  const report = makeLegacyStoredReportV3();
  const visit = report.comparisonArms[0];
  const note = /delivery to the final server is unconfirmed/i;
  const print = (arm: ScanArmV3) => renderLocalSummaryHtmlV3(report, arm, buildReportHighlightsV3(arm, report.canonicalDomain));
  assertPageNoMatchV3(renderReportV3PrintHtml(report), /unconfirmed/i);
  visit.network[1].status = null;
  for (const html of [renderReportV3PrintHtml(report), print(report.leadArm)]) {
    assertPageNoMatchV3(html, note);
    assertPageMatchV3(html, /Visit 2[^<]*<\/strong>[^<]*Delivery unconfirmed for some requests/);
  }
  assertPageMatchV3(print(visit), note);
  report.leadArm.network[1].status = null;
  const original = JSON.stringify(report);
  for (const html of [renderReportV3PrintHtml(report), print(report.leadArm)]) {
    assertPageMatchV3(html, note);
    assertPageMatchV3(html, /Recorded requests to 1 third-party domain/);
    assertPageNoMatchV3(html, /Contacted 1 third-party domain|contacted requests/);
  }
  assert.equal(JSON.stringify(report), original);
});

test("a later redactor cannot change the two canonical references printed for an earlier stored report", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.network[0].method = "CUSTOM";
  const original = JSON.stringify(report);
  const digest = (value: ScanReportV3) => createHash("sha256").update(canonicalJsonV3(value)).digest("hex");
  assert.notEqual(digest(report), reportV3Digest(report), "method is withheld by the current writer");
  const html = renderReportV3PrintHtml(report);
  assert.ok(html.includes(`Public JSON. Canonical SHA-256: ${digest(toPublicScanReportV3(report))}.`));
  assert.ok(html.includes(`Redacted source report. Canonical SHA-256: ${digest(report)}.`));
  assert.doesNotMatch(html, /CUSTOM/);
  assert.equal(JSON.stringify(report), original);
});

test("inconsistent network coverage leads both print views with the same qualification as the screen", () => {
  const { renderLocalSummaryHtmlV3 } = loadTsxModule<{
    renderLocalSummaryHtmlV3: (source: ScanReportV3, arm: ScanArmV3, highlights: ScanReportV3["highlights"]) => string;
  }>("app/_components/v3/ReportViewV3.tsx");
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "complete", omittedCount: 1 };
  const display = toPublicScanReportV3(report, "display");
  for (const html of [renderReportV3PrintHtml(report), renderLocalSummaryHtmlV3(report, display.leadArm, display.highlights)]) {
    assert.match(html, /The request record is incomplete\./);
    assert.doesNotMatch(html, /Contacted 1 third-party domain|No elevated behavioral signals|Minimal third-party/);
  }
});

test("print digests distinguish old public JSON from its source and the locally opened input", () => {
  const { renderLocalSummaryHtmlV3 } = loadTsxModule<{
    renderLocalSummaryHtmlV3: (source: ScanReportV3, arm: ScanArmV3, highlights: ScanReportV3["highlights"]) => string;
  }>("app/_components/v3/ReportViewV3.tsx");
  const source = makeLegacyStoredReportV3();
  source.provenance.scannerVersion = "sbl-v3.1.0";
  source.provenance.buildCommit = "example</p><script>bad</script>";
  source.comparisonArms[0].probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  source.comparisonArms[0].probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 1 };
  const saved = JSON.stringify(source);
  const publicDigest = reportV3Digest(toPublicScanReportV3(redactScanReportV3(source)));
  assert.notEqual(publicDigest, reportV3Digest(source));
  const html = renderReportV3PrintHtml(source);
  assert.ok(html.includes(`Public JSON. Canonical SHA-256: ${publicDigest}.`));
  const display = toPublicScanReportV3(source, "display");
  const active = display.comparisonArms[0];
  const print = renderLocalSummaryHtmlV3(source, active, []);
  const inputDigest = createHash("sha256").update(canonicalJsonV3(source)).digest("hex");
  assert.ok(print.includes(`Opened JSON · Canonical SHA-256 <code>${inputDigest}</code>`));
  assert.ok(print.includes(source.provenance.engineVersions.entityCatalogDigest));
  assert.ok(print.includes(source.provenance.engineVersions.filterListsDigest));
  assert.match(print, /sbl-v3\.1\.0 · commit example&lt;\/p&gt;&lt;script&gt;/);
  assert.doesNotMatch(print, /<script>/i);
  assert.match(print, /default-src 'none'/);
  assert.equal(print.match(/<th scope="row">/g)?.length, Object.keys(active.probes).length);
  assert.match(print, /Network capture<\/th><td>partial<\/td><td>[^<]*workers ran outside network capture/);
  assert.match(print, /Cookies<\/th><td>partial<\/td><td>[^<]*1 omitted/);
  assert.match(print, /scanner requested no consent choice/i);
  assert.match(print, /Missing observations cannot establish absence/);
  assert.equal(JSON.stringify(source), saved);
});

test("PDF renderer HTML drift guard fails if print HTML changes without bumping PDF_RENDERER_VERSION_V3", () => {
  const fixtureAt = (reportId: string, scannerVersion: string) => {
    const report = makeSyntheticReportV3({
      reportId,
      scannedAt: "2026-11-26T12:00:00.000Z",
      canonicalDomain: "shop.example",
      targetUrl: "https://shop.example/",
      finalUrl: "https://shop.example/",
      provenance: {
        schemaVersion: 3,
        scannerVersion,
        buildCommit: "deadbeef1234",
        engineVersions: {
          chromium: "136.0.0.0",
          playwright: "1.65.1",
          adblockRust: "0.9.6",
          filterListsDigest: "lists-digest-v1",
          entityCatalogDigest: "catalog-digest-v1"
        },
        egressRegion: "us-east",
        locale: "en-US",
        timezone: "America/New_York",
        acquisition: "live-api"
      }
    });
    // Keep the original wire input. These versions predate field discovery metadata.
    delete report.leadArm.keystrokes.discovery;
    return report;
  };
  // A report recorded by the current scanner, and one recorded by an older
  // scanner version, so both branches of the print HTML are pinned.
  // A fixed version, not SCANNER_V3_VERSION: the print HTML names the version, so
  // following the constant would force a renderer step on every scanner version
  // step even when no stored PDF changes. The sbl-v3.2.0 case predates
  // reliable control coverage but retains the later typing branch.
  const currentHtml = renderReportV3PrintHtml(fixtureAt("20261126-f1000000000000000000000000000001", "sbl-v3.2.0"));
  const olderHtml = renderReportV3PrintHtml(fixtureAt("20261126-f1000000000000000000000000000002", "sbl-v3.0.0"));
  const disabledFixture = fixtureAt("20261126-f1000000000000000000000000000007", "sbl-v3.24.0");
  disabledFixture.leadArm.conditions.activeInputProbe = false;
  disabledFixture.leadArm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  disabledFixture.leadArm.keystrokes = { ...disabledFixture.leadArm.keystrokes, fieldsTyped: 0, fieldTypes: [] };
  const disabledHtml = renderReportV3PrintHtml(disabledFixture);
  const eventLimitFixture = fixtureAt("20261126-f1000000000000000000000000000008", "sbl-v3.24.0");
  eventLimitFixture.leadArm.probes.fingerprinting = { status: "partial", reason: "event-cap-reached", omittedCount: 3 };
  const eventLimitHtml = renderReportV3PrintHtml(eventLimitFixture);
  assertPageMatchV3(eventLimitHtml, /a document or worker reached its fingerprinting event limit\), 3 omitted/);
  const partialTypingFixture = fixtureAt("20261126-f1000000000000000000000000000003", "sbl-v3.2.0");
  partialTypingFixture.leadArm.keystrokes.fieldsTyped = 0;
  partialTypingFixture.leadArm.probes.keystrokes = { status: "partial", reason: "input-frame-unchecked" };
  const partialTypingHtml = renderReportV3PrintHtml(partialTypingFixture);
  const partialNetworkFixture = fixtureAt("20261126-f1000000000000000000000000000004", "sbl-v3.5.0");
  partialNetworkFixture.leadArm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  const partialNetworkHtml = renderReportV3PrintHtml(partialNetworkFixture);
  assertPageMatchV3(partialNetworkHtml, /The transmission count is unknown\./);
  assertPageNoMatchV3(partialNetworkHtml, /no pre-submission transmission observed/);
  const unconfirmedFixture = fixtureAt("20261126-f1000000000000000000000000000006", "sbl-v3.14.0");
  unconfirmedFixture.leadArm.network[1].status = null;
  const unconfirmedHtml = renderReportV3PrintHtml(unconfirmedFixture);
  const multiVisitFixture = makeLegacyStoredReportV3();
  multiVisitFixture.provenance.scannerVersion = "sbl-v3.4.0";
  // Keep this original multi-visit print input independent of the current producer.
  multiVisitFixture.provenance.buildCommit = "deadbeef1234";
  multiVisitFixture.provenance.engineVersions.filterListsDigest = "lists-digest-v1";
  for (const arm of [multiVisitFixture.leadArm, ...multiVisitFixture.comparisonArms]) delete arm.keystrokes.discovery;
  multiVisitFixture.comparisonArms[0].probes.cookies = { status: "unavailable", reason: "cookie-read-failed" };
  const multiVisitHtml = renderReportV3PrintHtml(multiVisitFixture);
  assertPageMatchV3(multiVisitHtml, /2 of 2 visits measured\. 1 of 1 comparison available\./);
  assertPageMatchV3(multiVisitHtml, /Cookie difference withheld because the browser cookie jar could not be read/);
  assertPageMatchV3(multiVisitHtml, /configured with GPC on/);
  assertPageMatchV3(multiVisitHtml, /Sec-GPC was set to 1 on 1 of 2 recorded request rows/);
  assertPageMatchV3(multiVisitHtml, /The page reported GPC on/);
  const policyReport = fixtureAt("20261126-f1000000000000000000000000000009", "sbl-v3.32.0");
  policyReport.provenance.pageIdentityReduced = true;
  policyReport.leadArm.policy = {
    url: "https://shop.example/privacy", textLength: 1800, language: "en", fromIframe: false,
    mentionedEntities: [], unmentionedEntities: ["Google Analytics"], claims: []
  };
  policyReport.leadArm.beacons = [{
    platform: "Google Ads", product: "Google Ads tag", format: "google-ads",
    endpointHost: "www.google.com", firstPartyEndpoint: false, serverSideTagging: false,
    phases: ["passive-load"], events: ["Conversion"], scrollDepths: [], requests: 1,
    consentModeSignals: [], identifierCategories: ["email"], complete: true
  }];
  const policyHtml = renderReportV3PrintHtml(policyReport, { expiresAt: "2026-12-26T12:30:00.000Z" });
  assertPageMatchV3(policyHtml, /Check linked notices for 1 unmatched service name/);
  assertPageMatchV3(policyHtml, /Disregard that email label/);
  assertPageMatchV3(policyHtml, /Not fully read/);
  assertPageMatchV3(policyHtml, /stored address omits/);
  assertPageMatchV3(policyHtml, /online copy expires at 2026-12-26T12:30:00.000Z/);
  assertPageNoMatchV3(policyHtml, /\/v3\/reports\//);
  const pixelReport = structuredClone(policyReport);
  pixelReport.leadArm.policy!.claims = [{ kind: "honors-gpc", quote: "Our privacy choices honor GPC." }];
  pixelReport.leadArm.beacons[0].events = ["Remarketing"];
  const pixelHtml = renderReportV3PrintHtml(pixelReport);
  assertPageMatchV3(pixelHtml, /Not fully read/);
  assertPageMatchV3(pixelHtml, /Our privacy choices honor GPC/);
  assertPageNoMatchV3(pixelHtml, /Remarketing/);
  assertPageMatchV3(multiVisitHtml, /Visit 2[^<]*Findings/);
  assertPageMatchV3(multiVisitHtml, /Visit 2 check coverage/);
  assertPageMatchV3(multiVisitHtml, /Baseline · Key Observed Behaviors/);
  const olderNotice = /recorded by an older or unrecognized scanner version/;
  assertPageMatchV3(olderHtml, olderNotice, "the older-report fixture must reach the older-report branch");
  assertPageNoMatchV3(currentHtml, olderNotice, "the current fixture must not reach the older-report branch");
  assertPageNoMatchV3(
    partialTypingHtml,
    /0 eligible input fields/i,
    "the partial-typing drift fixture must not state 0 eligible input fields when a frame could not be checked"
  );

  // History: each row is the current fixture's hash under that renderer
  // version. The v2 and v3 rows were taken when the fixture still named
  // sbl-v3.1.0; they stay as they were. v5 stepped the PDF cache key after
  // tightening embedded/base64 URL redaction so pre-fix v4 cached PDFs (whose
  // footer Canonical SHA-256 changed on affected reports) cannot be served.
  // v6 stepped the PDF cache key after #352 stopped printing "0 eligible input
  // fields" when the typing test had an unchecked frame.
  // v7 stepped the PDF cache key after F03 excluded filter-list-only domains
  // from corporate group counts and F06 projected non-comparable deltas to null.
  // v8 includes measurement counts, unavailable visits, reasons and comparison limits.
  // v9 retires cached PDFs that could attribute whole-scan proxy losses to
  // individual visits or print comparisons without verified scrolling.
  // It separates configured GPC settings from request and page observations.
  // Its footer identifies the redacted source and probe order follows the
  // canonical JSON used for both preview and PDF.
  // v10 separates filter-list coverage from the total request count.
  // v11 marks lower bounds in the entity heading and table for partial captures.
  // v12 qualifies totals when a recorded request lacks evidence of delivery.
  // v13 distinguishes a failed field readback from an untested form.
  // v14 identifies discovery bounds, exclusions and recipient scope.
  // v15 states that an incomplete test has an unknown transmission count.
  // v16 keeps coverage limits and the source digest together on paper.
  // v17 adds the canonical public JSON digest and identifies the hash inputs.
  // v18 explains disabled typing once. Only the disabled fixture changes.
  // v19 identifies the document or worker scope of the auxiliary event limit.
  // v20 separates same-site analytics observations from the third-party tracking count.
  // v23 qualifies incomplete beacon rows and older short policy reads.
  // v24 withholds short v3.31 policy reads and flags ungrouped legacy Zaraz posts.
  // v25 prints every visit's findings, coverage, scope and availability.
  // v26 names a reject control in settings. These nine fixtures don't contain one.
  // v27 includes the approved report-use paragraph in every printout.
  // v28 qualifies unconfirmed socket attempts, covered separately in v3-count-confidence.
  // v29 identifies uncertain consent and policy searches on older visits.
  // v30 omits ambiguous default pixel events and distinguishes missing event names.
  // v31 keeps each coverage heading with its visit and the footer with the last block.
  // v32 uses measured network cutoffs, document scope and shared service qualifications.
  const PINNED_PDF_HTML_BY_VERSION: Record<string, string> = {
    v2: "36c5e99f4d8c45a51e32eb812d42cc24d8f0650578b80f89d925cebeae20e91d",
    v3: "333370f4c7e237a3053dffb75e8702db30eee48b16b9fa3560975470f32ae845",
    v4: "fea75ecb53b821dd127141e0d714854ef5af4091c0e50ff54c37510e1e816cef",
    v5: "fea75ecb53b821dd127141e0d714854ef5af4091c0e50ff54c37510e1e816cef",
    v6: "fea75ecb53b821dd127141e0d714854ef5af4091c0e50ff54c37510e1e816cef",
    v7: "fea75ecb53b821dd127141e0d714854ef5af4091c0e50ff54c37510e1e816cef",
    v8: "27bc630a8e465a432a79bdf03b1eb3be3bb41532403f969442508c401a64f201",
    v9: "0d0a60d94088a6323d2d6c10a62362863b16e0a39f43fd1732c0e51a3abb3dbd",
    v10: "2d5d05bfa4e979be30495cec2b659b5a63fca612a89ef0c7f9c97b9f841f9a60",
    v11: "2d5d05bfa4e979be30495cec2b659b5a63fca612a89ef0c7f9c97b9f841f9a60",
    v12: "2d5d05bfa4e979be30495cec2b659b5a63fca612a89ef0c7f9c97b9f841f9a60",
    v13: "2d5d05bfa4e979be30495cec2b659b5a63fca612a89ef0c7f9c97b9f841f9a60",
    v14: "f5cce429960851f423ac81d65e802ef202153500467db7891cd54459f579856a",
    v15: "f5cce429960851f423ac81d65e802ef202153500467db7891cd54459f579856a",
    v16: "23c9c908356764250b8e523fddfb68a1e372597ca039db01456447b07c88fa08",
    v17: "c3ee88885f8ef7819896a914cbd8800e07232df99be3fd35882202fbeae99a77",
    v18: "c3ee88885f8ef7819896a914cbd8800e07232df99be3fd35882202fbeae99a77",
    v19: "c3ee88885f8ef7819896a914cbd8800e07232df99be3fd35882202fbeae99a77",
    v20: "e12291860896f8095982df28fb96cf8d31396c9a0e518949e021be4b8aecb9fe",
    v21: "e12291860896f8095982df28fb96cf8d31396c9a0e518949e021be4b8aecb9fe",
    v22: "e12291860896f8095982df28fb96cf8d31396c9a0e518949e021be4b8aecb9fe",
    v23: "e12291860896f8095982df28fb96cf8d31396c9a0e518949e021be4b8aecb9fe",
    v24: "e12291860896f8095982df28fb96cf8d31396c9a0e518949e021be4b8aecb9fe",
    v25: "d812d46693b278d3e7096267817d4e82f3bd94075dc0ae9ecebad09b16504b64",
    v26: "d812d46693b278d3e7096267817d4e82f3bd94075dc0ae9ecebad09b16504b64",
    v27: "b0a14ffde8c6e0a2d988f4d2c97e167f4e71363b544e18c34254ab4be1ce807c",
    v28: "b0a14ffde8c6e0a2d988f4d2c97e167f4e71363b544e18c34254ab4be1ce807c",
    v29: "680f296328adb4bf6129a7ab5ffce9fbc24138b88c30aeae5c2597ce9c7040e2",
    v30: "680f296328adb4bf6129a7ab5ffce9fbc24138b88c30aeae5c2597ce9c7040e2",
    v31: "654472fffa8b091dc0a16482aa20a932864217c0d815984644ead32d9ae4cdee",
    v32: "2193911cc7de646ed3115033d0881c5d870b5c5f26139178a1483e9296fc1383",
    v33: "5f3fa4b270d3da87da5c222de8c29a4ce1aa89de4049629504a5a8c24647905e",
    v34: "4ee7579a005407e0597bb3b4e442eb8c3ae7aed48ba49441e54e8f2a598a4b18"
  };
  const PINNED_OLDER_REPORT_PDF_HTML_BY_VERSION: Record<string, string> = {
    v4: "5f59b05d984681baf4b538219a0cb4257c0d14985e66937b83007856be9c0cba",
    v5: "5f59b05d984681baf4b538219a0cb4257c0d14985e66937b83007856be9c0cba",
    v6: "5f59b05d984681baf4b538219a0cb4257c0d14985e66937b83007856be9c0cba",
    v7: "5f59b05d984681baf4b538219a0cb4257c0d14985e66937b83007856be9c0cba",
    v8: "2681516ce710dcfc87f19ab150401245daa8770d280f4c1d7c62f2dbb67f27e9",
    v9: "2df85a0012c0ba28fe574c9885f11e00b7a658f4e87c861763fd490a27a2df91",
    v10: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v11: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v12: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v13: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v14: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v15: "d836c8f1d602cf2188f4ba0c515f19f06c8a2d9025a2c85e39024929cc3fee33",
    v16: "e37726534063041c04351346de525f4b69f541b8ee0dcc147338bf0b0f5b5df1",
    v17: "51ad7f80660d5b7386e77b1a398b169762066eba7a40366c4e5751d62f6a1112",
    v18: "51ad7f80660d5b7386e77b1a398b169762066eba7a40366c4e5751d62f6a1112",
    v19: "51ad7f80660d5b7386e77b1a398b169762066eba7a40366c4e5751d62f6a1112",
    v20: "47809884cc366c8cdd387d3964813f4cc9495ea125b7f96c4460a3462cb71346",
    v21: "855efdfd1c923879672f0e95bdd68b12d18f468086723a566eb8685f37bccdfa",
    v22: "855efdfd1c923879672f0e95bdd68b12d18f468086723a566eb8685f37bccdfa",
    v23: "855efdfd1c923879672f0e95bdd68b12d18f468086723a566eb8685f37bccdfa",
    v24: "855efdfd1c923879672f0e95bdd68b12d18f468086723a566eb8685f37bccdfa",
    v25: "90caae5e56053d8cf310ff065b415314a42534b13c5f879623eb701a183f8c34",
    v26: "90caae5e56053d8cf310ff065b415314a42534b13c5f879623eb701a183f8c34",
    v27: "bae72c093e2668dd8e09b3dcdfe6a00418ec6ea32075df1581e01cc003aa360b",
    v28: "bae72c093e2668dd8e09b3dcdfe6a00418ec6ea32075df1581e01cc003aa360b",
    v29: "67d35ffc169fa17f0e531902efde36491a34b996ae125292e509416294b58df8",
    v30: "67d35ffc169fa17f0e531902efde36491a34b996ae125292e509416294b58df8",
    v31: "3fd626ade40e65fc15d1c71a7254593759b7298a716e0b00c218d66ce61e7738",
    v32: "cb45ec5a0739c782d1dc340f9ac2121c853220a63abefa5570e4bc5efecda1eb",
    v33: "091f15d34d414e3ed16b21fc82614619b2b009167fee2304c685a1d5e2e322b7",
    v34: "55c05b8c8393582b4433aa689515ea5567e7eb9aaf0c6f2feea98a4ea62cc93e"
  };
  const PINNED_PARTIAL_TYPING_PDF_HTML_BY_VERSION: Record<string, string> = {
    v6: "0f664dac5f3a0dcdd538303f2c15bf1db3a25d6219522f985570f96aeb2a302a",
    v7: "0f664dac5f3a0dcdd538303f2c15bf1db3a25d6219522f985570f96aeb2a302a",
    v8: "48d80e57d716163433ea7cfef44207352b710492c2c91682dfe702c408777fc2",
    v9: "a6dab8591e3f1fb81dddea3694177f13293f32fb8dbb80e0354678ab60f9e73a",
    v10: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v11: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v12: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v13: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v14: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v15: "fb2ee3d3fda5c7ca7c6adeb46a42f9f976e2763809e85918e8ec609081d47b93",
    v16: "095137cb0e30d71654cac6c0881be4ddffa5c7fddfd69dcb1fd9c97d260d698e",
    v17: "a0b7e8283cb9e960f13cb4493c996a0c2e780fc9707367eb0387bf3174a59fec",
    v18: "a0b7e8283cb9e960f13cb4493c996a0c2e780fc9707367eb0387bf3174a59fec",
    v19: "a0b7e8283cb9e960f13cb4493c996a0c2e780fc9707367eb0387bf3174a59fec",
    v20: "21a82109e7b960ed56baf9e33f0ea40d8e86f5c725dd6db6db36c6f0ce2bbd28",
    v21: "21a82109e7b960ed56baf9e33f0ea40d8e86f5c725dd6db6db36c6f0ce2bbd28",
    v22: "21a82109e7b960ed56baf9e33f0ea40d8e86f5c725dd6db6db36c6f0ce2bbd28",
    v23: "21a82109e7b960ed56baf9e33f0ea40d8e86f5c725dd6db6db36c6f0ce2bbd28",
    v24: "21a82109e7b960ed56baf9e33f0ea40d8e86f5c725dd6db6db36c6f0ce2bbd28",
    v25: "299c83d1a67ae3298de8fb79ba2b1d286eb05866e79f0bca2b778fba1a7dd4ef",
    v26: "299c83d1a67ae3298de8fb79ba2b1d286eb05866e79f0bca2b778fba1a7dd4ef",
    v27: "bb451631b940ca2648364b2e953d27b980808e8120f33163322047fe144d629f",
    v28: "bb451631b940ca2648364b2e953d27b980808e8120f33163322047fe144d629f",
    v29: "0d24952c4aaef83dc8d2d95fae59ae3b8cf4be8cb8352e35eac47817cff4cd33",
    v30: "0d24952c4aaef83dc8d2d95fae59ae3b8cf4be8cb8352e35eac47817cff4cd33",
    v31: "a378dbc53cd9a7a3e1220294a90d5a3499ee0c7b0804f46d26613736663e8b5d",
    v32: "145d7e681183858c8a45245eba6e16194bdf28b469677d647a1b4a7a884ada17",
    v33: "7f131d6eec608128099200eab9f04c7a85532a4ee00aa489a3d9c3e2b95e8225",
    v34: "aef0fe0f99aea1c9a9c007885c5a3f620dc1e4aadae51085ef73c6a50ceac4de"
  };
  const PINNED_PARTIAL_NETWORK_PDF_HTML_BY_VERSION: Record<string, string> = {
    v11: "993720a28d84fd929ec8c7581400aa9d5891f1535584062c35b885d83672fa2e",
    v12: "993720a28d84fd929ec8c7581400aa9d5891f1535584062c35b885d83672fa2e",
    v13: "993720a28d84fd929ec8c7581400aa9d5891f1535584062c35b885d83672fa2e",
    v14: "df5fe98179b2f6c5583425bb2ae314c7b222ad85585dd8616c0ecc7289b976a7",
    v15: "1a7d60fba860afe75816f63672433b29fb218e20c4e5738d505e7baf4ad90e4f",
    v16: "45a667801c9b96da5d9f80b6b2274f20c16cc46ec75ea71ef2498f2281956859",
    v17: "afd276d8cbff892c6c12bdc442314c7b7a6fa2137f6713c8ee05a007b510903c",
    v18: "afd276d8cbff892c6c12bdc442314c7b7a6fa2137f6713c8ee05a007b510903c",
    v19: "afd276d8cbff892c6c12bdc442314c7b7a6fa2137f6713c8ee05a007b510903c",
    v20: "4d710588edca795caa51db6cfebc692da41809a8e0492d899a5b0068931afd5a",
    v21: "4d710588edca795caa51db6cfebc692da41809a8e0492d899a5b0068931afd5a",
    v22: "4d710588edca795caa51db6cfebc692da41809a8e0492d899a5b0068931afd5a",
    v23: "4d710588edca795caa51db6cfebc692da41809a8e0492d899a5b0068931afd5a",
    v24: "4d710588edca795caa51db6cfebc692da41809a8e0492d899a5b0068931afd5a",
    v25: "2e10d77593c9b591067d6546995c9ea4221555ef26aaa8cca07f3816888cf54a",
    v26: "2e10d77593c9b591067d6546995c9ea4221555ef26aaa8cca07f3816888cf54a",
    v27: "e10e4072b43d5011921f32e66449e40692110b0951c93ac2c02ebcbe66030355",
    v28: "e10e4072b43d5011921f32e66449e40692110b0951c93ac2c02ebcbe66030355",
    v29: "4c85e67ba279c2cd1d4c392359194eb98204e95a6ae5fb3dd65f03304dbad957",
    v30: "4c85e67ba279c2cd1d4c392359194eb98204e95a6ae5fb3dd65f03304dbad957",
    v31: "d441f9be5e830134ac5017abf9858dea9ae916605c8a4af47c4885ff58c19c2e",
    v32: "56e8a80a0740a0490a672d7ca9b0e0bd480cf10c0d3169916b2d605beef62dc4",
    v33: "2a92752c94776b954c0cc68dd1d823914d56f9e946d93e719c0873f48ef86ef4",
    v34: "c77ee40b9c84500f4b2374505446be5e0679f201ee6c492da2bb817868d047b1"
  };
  const PINNED_UNCONFIRMED_PDF_HTML_BY_VERSION: Record<string, string> = {
    v12: "298a54c25644eb45434a3e07c32f4b950ac1b1ad45c63148dab7da733b1da76e",
    v13: "298a54c25644eb45434a3e07c32f4b950ac1b1ad45c63148dab7da733b1da76e",
    v14: "4d260d68717bfd804f0cb30f12856b64e8109bf62d7047706054fc0690052f4f",
    v15: "4d260d68717bfd804f0cb30f12856b64e8109bf62d7047706054fc0690052f4f",
    v16: "fca8ea157460ed5e3f727bed6b4ab319cbf51a28867b672757545af2dd6d61fd",
    v17: "80f5f8b66f262d2e3032b4f8c8cdd2e67b67aef17c17afaf3252f968d196360d",
    v18: "80f5f8b66f262d2e3032b4f8c8cdd2e67b67aef17c17afaf3252f968d196360d",
    v19: "80f5f8b66f262d2e3032b4f8c8cdd2e67b67aef17c17afaf3252f968d196360d",
    v20: "fb086dda54bcff73882ada986b2a6e05d99fd5c984361839c17e57b7331e8f11",
    v21: "fb086dda54bcff73882ada986b2a6e05d99fd5c984361839c17e57b7331e8f11",
    v22: "fb086dda54bcff73882ada986b2a6e05d99fd5c984361839c17e57b7331e8f11",
    v23: "fb086dda54bcff73882ada986b2a6e05d99fd5c984361839c17e57b7331e8f11",
    v24: "fb086dda54bcff73882ada986b2a6e05d99fd5c984361839c17e57b7331e8f11",
    v25: "def39aa95a122e15989d8663d6009a150a335aa2f9fe8c2412adaff441854402",
    v26: "def39aa95a122e15989d8663d6009a150a335aa2f9fe8c2412adaff441854402",
    v27: "74ca32d6b5fff5063ec349001f874b168ad51cce6a62b87e10d6979bd7941a29",
    v28: "74ca32d6b5fff5063ec349001f874b168ad51cce6a62b87e10d6979bd7941a29",
    v29: "c1e6721dd42f769b10ab01c81d161bc7232c5803a97becc93bf48ffa269ac735",
    v30: "c1e6721dd42f769b10ab01c81d161bc7232c5803a97becc93bf48ffa269ac735",
    v31: "19bd46139fc796fdbc1a446827df0568d4ccd09e06917d1560229a71c1ba55b9",
    v32: "c36e152f2c7b9f7e4efa93c823752895f9be7de9dac3c0624dfce1dfeff87c7f",
    v33: "b09c058027de012a99dcffac3683e13882e50446542089ec229fdaebcab66c50",
    v34: "b09c058027de012a99dcffac3683e13882e50446542089ec229fdaebcab66c50"
  };
  const PINNED_MULTI_VISIT_PDF_HTML_BY_VERSION: Record<string, string> = {
    v8: "ee2ffe98c471920a8baff38cebec87b5483801191619f1d2b7cd763d515457cd",
    v9: "2c92604bcaedc44d1195915ecc57221ba3dc21c4980738935a637a4408c41c86",
    v10: "b8bf2ce52e2d9c5f1b3df48de2a4f9d8a03331579155ad0802ed492c27123fbe",
    v11: "b8bf2ce52e2d9c5f1b3df48de2a4f9d8a03331579155ad0802ed492c27123fbe",
    v12: "b8bf2ce52e2d9c5f1b3df48de2a4f9d8a03331579155ad0802ed492c27123fbe",
    v13: "b8bf2ce52e2d9c5f1b3df48de2a4f9d8a03331579155ad0802ed492c27123fbe",
    v14: "3199789949d2ab2d6df81cea42d1597638ba2513510d9919c0ae9b1cf4f20828",
    v15: "3199789949d2ab2d6df81cea42d1597638ba2513510d9919c0ae9b1cf4f20828",
    v16: "f821dc8dd9a499ce398f8945abeb0a48f701b7d458fa2c34f4789bd4e2f437ea",
    v17: "b743eceeff034dc7fd60eb9915dec5b1a0972ed1872ab001621162414c7b0245",
    v18: "b743eceeff034dc7fd60eb9915dec5b1a0972ed1872ab001621162414c7b0245",
    v19: "b743eceeff034dc7fd60eb9915dec5b1a0972ed1872ab001621162414c7b0245",
    v20: "709eefaeeb0afc60307ef5d5becba002776b53bea5594f262a77b4f81dfa344c",
    v21: "709eefaeeb0afc60307ef5d5becba002776b53bea5594f262a77b4f81dfa344c",
    v22: "709eefaeeb0afc60307ef5d5becba002776b53bea5594f262a77b4f81dfa344c",
    v23: "709eefaeeb0afc60307ef5d5becba002776b53bea5594f262a77b4f81dfa344c",
    v24: "709eefaeeb0afc60307ef5d5becba002776b53bea5594f262a77b4f81dfa344c",
    v25: "67bb131db30b6361946f459fe6b011bee3e27f9b172c52d544ea28bb93e7ca88",
    v26: "67bb131db30b6361946f459fe6b011bee3e27f9b172c52d544ea28bb93e7ca88",
    v27: "fceda741d86304a29470c1a728cc1c170aa83758a15371aac884b674d9ba0f4b",
    v28: "fceda741d86304a29470c1a728cc1c170aa83758a15371aac884b674d9ba0f4b",
    v29: "4afaa889668fc8522eb14e8334be88919c69528eae5d17e6df568768d2448077",
    v30: "4afaa889668fc8522eb14e8334be88919c69528eae5d17e6df568768d2448077",
    v31: "a88a750784f60f920ede944ca5965279fbf24989a51fcd2084a47b1c951f8938",
    v32: "3ae69254958ea6cd34150f33e6bebbd51824005d29956fac9105bef437f7667f",
    v33: "330522e50e20846115f99f58f4d4925a17fd71247f7691baa8bbcecadb339051",
    v34: "3e763175888addfc989feabd5f21d82aac2e77e94b4a3e8d1dc764fb8086165d"
  };
  const PINNED_DISABLED_TYPING_PDF_HTML_BY_VERSION: Record<string, string> = {
    v17: "aa7402012822d05b49e88a717d05e5eaadf0a9905a6ab0c2b06350c30a1950aa",
    v18: "7595f9816809e8c172425df75bd4cb9235717c9c7516b112f7e0664d64d90812",
    v19: "7595f9816809e8c172425df75bd4cb9235717c9c7516b112f7e0664d64d90812",
    v20: "7bb19f428fdd059fbb49f1f76fbff248484d18a68b5c56db536a5347696ed32d",
    v21: "7bb19f428fdd059fbb49f1f76fbff248484d18a68b5c56db536a5347696ed32d",
    v22: "7bb19f428fdd059fbb49f1f76fbff248484d18a68b5c56db536a5347696ed32d",
    v23: "7bb19f428fdd059fbb49f1f76fbff248484d18a68b5c56db536a5347696ed32d",
    v24: "7bb19f428fdd059fbb49f1f76fbff248484d18a68b5c56db536a5347696ed32d",
    v25: "329be754b2212e7fc0488b6f308b95c2d9452dee4a11ec22e0ad8bf645b5067e",
    v26: "329be754b2212e7fc0488b6f308b95c2d9452dee4a11ec22e0ad8bf645b5067e",
    v27: "217b7bef2126909b2d6dd500d7a226a172381b13843d2b0badd9d2d73fd969a3",
    v28: "217b7bef2126909b2d6dd500d7a226a172381b13843d2b0badd9d2d73fd969a3",
    v29: "217b7bef2126909b2d6dd500d7a226a172381b13843d2b0badd9d2d73fd969a3",
    v30: "217b7bef2126909b2d6dd500d7a226a172381b13843d2b0badd9d2d73fd969a3",
    v31: "4e1f4fd053688a1b69f687afbdbc0df3cc72dd13bb7529296b297631b6d8412c",
    v32: "193c982c71ecfe361d0f95dce882c41e4175673277258b8fae0e3b3942495cdb",
    v33: "8c58c3559ac26aa7b5ac7c59cb9efcd1b27552a9bb986c135522760e5229e675",
    v34: "9cee3596e5ef651d131c7a25eab3a2f9a9dd15d5ceda5d959e1f74d991e8ff84"
  };
  const PINNED_EVENT_LIMIT_PDF_HTML_BY_VERSION: Record<string, string> = {
    v18: "180551c163978ef98c829cbb9578fff9c3c7e8165a446e52decbbcfe4847803b",
    v19: "2f45130bc557cb70b7fc4722daee382bfba36b0dc3eac229e0124fe43cd59070",
    v20: "c0117d5e5e15d93f14de8b450c58d22eec628db31889e71ff927433b0fe53915",
    v21: "c0117d5e5e15d93f14de8b450c58d22eec628db31889e71ff927433b0fe53915",
    v22: "c0117d5e5e15d93f14de8b450c58d22eec628db31889e71ff927433b0fe53915",
    v23: "c0117d5e5e15d93f14de8b450c58d22eec628db31889e71ff927433b0fe53915",
    v24: "c0117d5e5e15d93f14de8b450c58d22eec628db31889e71ff927433b0fe53915",
    v25: "edbe644d2762d5d24de090dcb2671dbd6c10b2d446c73aa14a6db3fcc55010c3",
    v26: "edbe644d2762d5d24de090dcb2671dbd6c10b2d446c73aa14a6db3fcc55010c3",
    v27: "f1f7e5e443fdde672c4d09ce7e51d63073de91092078252c0091cfbe7704758a",
    v28: "f1f7e5e443fdde672c4d09ce7e51d63073de91092078252c0091cfbe7704758a",
    v29: "f1f7e5e443fdde672c4d09ce7e51d63073de91092078252c0091cfbe7704758a",
    v30: "f1f7e5e443fdde672c4d09ce7e51d63073de91092078252c0091cfbe7704758a",
    v31: "33f374e484860957cf90ff0bd2bbef40781c3ebc50adbba4a708747d21a088a3",
    v32: "5a34829a5f051b29ae9aa19bb3e867b40cec58944162143d5ca3ea725a113621",
    v33: "546a6ee7e9bc119aa829562ec3709199c8f58e5abdcff9ef67a3369f7aced8e8",
    v34: "d67cffe2dd9184d695f86a1415d27bfb68c2a96886233c96240998a278904e1f"
  };
  const PINNED_POLICY_PDF_HTML_BY_VERSION: Record<string, string> = {
    v25: "c6e76d0bc58dce3ba44f0e3bcc847acfad648ac381216dc06c981ba08292d4df",
    v26: "c6e76d0bc58dce3ba44f0e3bcc847acfad648ac381216dc06c981ba08292d4df",
    v27: "901f5fb6d52719b2dd1168783067250717d399032c5ff1f81571528572e958b4",
    v28: "901f5fb6d52719b2dd1168783067250717d399032c5ff1f81571528572e958b4",
    v29: "901f5fb6d52719b2dd1168783067250717d399032c5ff1f81571528572e958b4",
    v30: "901f5fb6d52719b2dd1168783067250717d399032c5ff1f81571528572e958b4",
    v31: "1d70a383bbdf5b8ad87abb7601ea51e5b5bddee0c15df309324dc53a15dfdd0c",
    v32: "bf4d3232d9480168f2f147c1c2cff7a31edb303128f5c3a17370def97a53f2c8",
    v33: "369acf9b883834e9fc203a5efcd1ca82d26af0350b4705c7764f1e2e84843cb6",
    v34: "2e3c3088f4d39cb432ba6395718a3f956cd0b7e2f33c52458ae8229492368cc9"
  };
  const PINNED_PIXEL_PDF_HTML_BY_VERSION: Record<string, string> = {
    v30: "d8b8a599faf08125c9e2d660f1c6b7f0ce73623c8b1fc86d7b2f8a4a03af697d",
    v31: "5695babcee2a00bbf03d9f0643b900bbd6bcac3f2bc2fc2bbcfcafe04ec96596",
    v32: "5acaa62939b891dd8bd9c2b375f8cbf3c08515ec2aa270bd6bdaa7b1a03bd5ff",
    v33: "e4438c4d03f42d22b89fab417d368ae8314aea96966a661bfad28df607a870a9",
    v34: "fab76a6265452c3e14672443dc13acd8f41b7b04b25dc9912efc3886f274bbb7"
  };
  // Every version ever used has a row, and the list the expiry prune reads ends
  // with the current version, so a renderer step cannot skip either.
  assert.deepEqual(Object.keys(PINNED_PDF_HTML_BY_VERSION), [...PDF_RENDERER_VERSIONS_EVER_USED_V3]);
  assert.equal(PDF_RENDERER_VERSIONS_EVER_USED_V3.at(-1), PDF_RENDERER_VERSION_V3);

  const sha256 = (html: string) => createHash("sha256").update(html, "utf8").digest("hex");
  assert.equal(sha256(pixelHtml), PINNED_PIXEL_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3]);
  assert.equal(sha256(policyHtml), PINNED_POLICY_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3]);
  assert.equal(sha256(eventLimitHtml), PINNED_EVENT_LIMIT_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3]);
  assert.equal(
    sha256(currentHtml),
    PINNED_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
  assert.equal(
    sha256(olderHtml),
    PINNED_OLDER_REPORT_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Older-report PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
  assert.equal(
    sha256(disabledHtml),
    PINNED_DISABLED_TYPING_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Disabled-typing PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
  assert.equal(
    sha256(partialTypingHtml),
    PINNED_PARTIAL_TYPING_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Partial-typing PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
  assert.equal(
    sha256(partialNetworkHtml),
    PINNED_PARTIAL_NETWORK_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Partial-network PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
  assert.equal(
    sha256(unconfirmedHtml),
    PINNED_UNCONFIRMED_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Unconfirmed-delivery PDF HTML changed under renderer ${PDF_RENDERER_VERSION_V3}`
  );
  assert.equal(
    sha256(multiVisitHtml),
    PINNED_MULTI_VISIT_PDF_HTML_BY_VERSION[PDF_RENDERER_VERSION_V3],
    `Multi-visit PDF HTML changed while PDF_RENDERER_VERSION_V3 stayed ${PDF_RENDERER_VERSION_V3}; bump PDF_RENDERER_VERSION_V3 and update the pin`
  );
});

test("typing test wording says typed values did not stay in the field when input readback fails", () => {
  const readbackReport = makeSyntheticReportV3({
    reportId: "20261126-f2000000000000000000000000000001"
  });
  readbackReport.leadArm.keystrokes.fieldsTyped = 0;
  readbackReport.leadArm.keystrokes.leaks = [];
  readbackReport.leadArm.summary.keystrokeLeaksCount = 0;
  readbackReport.leadArm.probes.keystrokes = {
    status: "skipped",
    reason: "input-readback-failed"
  };

  const viewHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: readbackReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(
    viewHtml,
    /No eligible input fields were exercised/i,
    "readback failure must not print under No eligible input fields were exercised"
  );
  assertPageMatchV3(
    viewHtml,
    /The typing test could not finish because the test values it typed did not stay in the form fields\./
  );

  const pdfHtml = renderReportV3PrintHtml(readbackReport);
  assertPageNoMatchV3(
    pdfHtml,
    /0 eligible input fields/i,
    "PDF readback failure must not blame 0 eligible input fields"
  );
  assertPageMatchV3(
    pdfHtml,
    /The typing test: could not finish because the test values it typed did not stay in the form fields\./
  );

  // Confirm ordinary no-eligible-input-fields still uses the eligible-fields wording.
  const noFieldsReport = makeSyntheticReportV3({
    reportId: "20261126-f2000000000000000000000000000002"
  });
  noFieldsReport.leadArm.keystrokes.fieldsTyped = 0;
  noFieldsReport.leadArm.keystrokes.leaks = [];
  noFieldsReport.leadArm.summary.keystrokeLeaksCount = 0;
  noFieldsReport.leadArm.probes.keystrokes = {
    status: "skipped",
    reason: "no-eligible-input-fields"
  };
  const noFieldsHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: noFieldsReport,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(noFieldsHtml, /No eligible input fields were exercised during this visit/);
});

test("public view builds arms field by field without forwarding unknown keys and CLI refuses any dark-patterns rule prefix", async () => {
  const report = makeLegacyStoredReportV3();
  (report.leadArm as Record<string, unknown>).unexpectedArmField = "must-not-pass-through";
  (report.leadArm.consent as Record<string, unknown>).unexpectedConsentField = "must-not-pass-through";
  (report.comparisonArms[0] as Record<string, unknown>).unexpectedComparisonArmField = "must-not-pass-through";

  const pub = toPublicScanReportV3(report);
  assert.equal("unexpectedArmField" in pub.leadArm, false, "toPublicScanReportV3 must not forward unknown leadArm keys");
  assert.equal("unexpectedConsentField" in pub.leadArm.consent, false, "toPublicScanReportV3 must not forward unknown consent keys");
  assert.equal(
    "unexpectedComparisonArmField" in pub.comparisonArms[0],
    false,
    "toPublicScanReportV3 must not forward unknown comparisonArm keys"
  );
  assert.deepEqual(validateScanReportV3(pub), []);
  assert.equal(pub.leadArm.armId, report.leadArm.armId);
  assert.equal(pub.comparisonArms[0].armId, report.comparisonArms[0].armId);

  const retiredVariants = [
    "dark-patterns<10",
    "dark-patterns=0",
    "dark-patterns<=5",
    "dark-patterns>0",
    "dark-patterns>=35",
    "dark-patterns",
    "dark-patterns-score"
  ];
  for (const rule of retiredVariants) {
    const violations = evaluateFailOnRulesV3(pub, null, [rule]);
    assert.equal(violations.length, 1, `expected single invalid-rule violation for ${rule}`);
    assert.equal(violations[0].kind, "invalid-rule", `expected invalid-rule kind for ${rule}`);
    assert.match(violations[0].message, /retired/i, `expected retired message for ${rule}, got ${violations[0].message}`);
  }

  let stderr = "";
  const exitCode = await runSblCli(["scan", "https://news.example/", "--fail-on", "dark-patterns<10"], {
    scanImpl: async () => pub,
    closeBrowserImpl: async () => {},
    stdout: () => {},
    stderr: (s) => { stderr += s; }
  });
  assert.equal(exitCode, 1, `dark-patterns<10 must exit 1 (retired rule), got ${exitCode}: ${stderr}`);
  assertPageMatchV3(stderr, /retired/i);
  assertPageNoMatchV3(stderr, /Policy gate failed/i);
});

test("corpus KPI cards show Unknown when every row has unknown status and show current-rule denominator on sGTM/CNAME card", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    const { D1ReportIndexStoreV3 } = await import("./v3/storage/report-index");
    const store = new D1ReportIndexStoreV3({
      exec: (sql: string) => { sqlite.exec(sql); },
      run: (sql: string, params: readonly unknown[] = []) => {
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await store.init();

    // 1. Two rows with load_outcome='ok' and NULL coverage statuses (pre-migration rows whose status is unknown, not failed)
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, keystroke_fields_typed, r2_key, report_digest
    ) VALUES
      ('20261118-aaaa0000000000000000000000000001', 'alpha.example', 'https://alpha.example/',
       '2026-11-18T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 12, 5, 3, 4, 2, 1,
       'v3/reports/20261118-aaaa0000000000000000000000000001.json', '${"a".repeat(64)}'),
      ('20261118-aaaa0000000000000000000000000002', 'beta.example', 'https://beta.example/',
       '2026-11-18T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 8, 5, 6, 3, 1,
       'v3/reports/20261118-aaaa0000000000000000000000000002.json', '${"b".repeat(64)}')`);

    const unknownStats = await store.getCorpusOverviewStats();
    const unknownExplorer = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialStats: unknownStats
    });
    const unknownDeep = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialStats: unknownStats
    });
    for (const [label, html] of [
      ["CorpusExplorerV3", unknownExplorer],
      ["DeepCorpusSection", unknownDeep]
    ] as const) {
      assertPageNoMatchV3(html, /Not measured/, `${label} must not print Not measured when every row has unknown status`);
      assertPageNoMatchV3(html, /0 of 2 sites loaded with complete network logs/, `${label} must not print 0 of 2 sites loaded with complete network logs when every row has unknown status`);
      assertPageNoMatchV3(html, /Not tested/, `${label} must not print Not tested when every row has unknown status`);
      assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Median third-party domains/);
      assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions/);
      assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz/);
    }

    // 2. Add one current-rule site so 1 of 3 sites has current-rule derived counts; sGTM/CNAME card must state denominator
    const currentRep = makeSyntheticReportV3({
      reportId: "20261127-aaaa0000000000000000000000000003",
      canonicalDomain: "gamma.example",
      finalUrl: "https://gamma.example/"
    });
    currentRep.leadArm.probes.adblockLists = { status: "complete" };
    currentRep.leadArm.beacons = [
      {
        platform: "Google Analytics 4",
        product: "Google Analytics 4",
        format: "ga4",
        endpointHost: "metrics.gamma.example",
        firstPartyEndpoint: true,
        serverSideTagging: true,
        events: ["page_view"],
        scrollDepths: [],
        identifierCategories: [],
        consentModeSignals: [],
        requests: 1,
        phases: ["passive-load"],
        complete: true
      }
    ];
    await store.indexReport(currentRep, { r2Key: reportBlobKeyV3(currentRep.reportId), visibility: "corpus" });
    const mixedStats = await store.getCorpusOverviewStats();
    const mixedExplorer = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialStats: mixedStats
    });
    const mixedDeep = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialStats: mixedStats
    });
    assertPageMatchV3(mixedExplorer, /Network logs · 1\/1 complete · 2 excluded\. Only analytics messages the scanner could read are counted\. Tracking aliases \(CNAME\) · 0\/1 complete · 2 excluded/);
    assertPageMatchV3(mixedDeep, /Network logs · 1\/1 complete · 2 excluded\. Only analytics messages the scanner could read are counted\. Tracking aliases \(CNAME\) · 0\/1 complete · 2 excluded/);
  } finally {
    sqlite.close();
  }
});

test("third-parties highlight counts the same contacted third-party rows and dev-mode shares the single tracking rule", async () => {
  const { buildInitiatorCausalityTreeV3, buildPhaseTimelineV3 } = await import("./v3/dev-mode");
  const report = makeSyntheticReportV3({
    reportId: "20261127-bbbb0000000000000000000000000001",
    canonicalDomain: "shop.example"
  });
  // First-party request that matches Shields standard + aggressive: must NOT inflate highlight or tracking counts
  report.leadArm.probes.adblockLists = { status: "complete" };
  report.leadArm.network[0].thirdParty = false;
  report.leadArm.network[0].shields.matched = true;
  report.leadArm.network[0].shields.shouldBlockStandard = true;
  report.leadArm.network[0].shields.shouldBlockAggressive = true;
  report.leadArm.network[0].shields.blocked = false;
  // network[1] is contacted third-party analytics matching standard + aggressive (counts = 1)
  // Add: (1) third-party tag-manager without list match -> MUST count under single rule
  //      (2) third-party cdn with shouldBlockStandard=true, shouldBlockAggressive=false -> MUST NOT count under single rule
  //      (3) blocked third-party tracker -> MUST NOT count as contacted tracking
  const base3p = report.leadArm.network[1];
  report.leadArm.network.push(
    {
      ...structuredClone(base3p),
      id: 3,
      url: "https://tags.manager.example/container.js",
      domain: "tags.manager.example",
      registrableDomain: "manager.example",
      entity: {
        entity: "Example Tag Manager",
        parentOrg: "Example Corp",
        category: "tag-manager",
        region: "US",
        confidence: "curated",
        matchedDomain: "manager.example"
      },
      shields: {
        ...base3p.shields,
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null
      }
    },
    {
      ...structuredClone(base3p),
      id: 4,
      url: "https://assets.cdn.example/widget.js",
      domain: "assets.cdn.example",
      registrableDomain: "cdn.example",
      entity: {
        entity: "Example CDN",
        parentOrg: "Example CDN Corp",
        category: "other",
        region: "US",
        confidence: "curated",
        matchedDomain: "cdn.example"
      },
      shields: {
        ...base3p.shields,
        matched: true,
        shouldBlockStandard: true,
        shouldBlockAggressive: false,
        blocked: false,
        rule: "||cdn.example/widget.js^"
      }
    },
    {
      ...structuredClone(base3p),
      id: 5,
      url: "https://blocked.tracker.example/pixel.js",
      domain: "blocked.tracker.example",
      registrableDomain: "tracker.example",
      shields: {
        ...base3p.shields,
        matched: true,
        shouldBlockStandard: true,
        shouldBlockAggressive: true,
        blocked: true
      }
    }
  );

  const summary = buildArmSummaryV3({
    network: report.leadArm.network,
    websockets: report.leadArm.websockets,
    serviceWorkers: report.leadArm.serviceWorkers,
    cookies: report.leadArm.cookies,
    storage: report.leadArm.storage,
    beacons: report.leadArm.beacons,
    cnameCloaks: report.leadArm.cnameCloaks,
    fingerprinting: report.leadArm.fingerprinting,
    keystrokes: report.leadArm.keystrokes,
    consent: report.leadArm.consent,
    firstPartyDomain: report.canonicalDomain
  });
  report.leadArm.summary = summary;
  // Expected contacted third-party tracking requests: network[1] (analytics+agg) + id 3 (tag-manager) = 2
  assert.equal(summary.trackingRequests, 2);

  // Waterfall and initiator tree must match the exact same single rule (2, not 3 or 4)
  const timeline = buildPhaseTimelineV3(report.leadArm);
  assert.equal(
    timeline[0].trackingRequests,
    2,
    `waterfall must share single tracking rule (expected 2, got ${timeline[0].trackingRequests})`
  );
  const tree = buildInitiatorCausalityTreeV3(report.leadArm);
  const totalTreeTracking = tree.reduce((sum, node) => sum + node.trackingRequests, 0);
  assert.equal(
    totalTreeTracking,
    2,
    `initiator tree must share single tracking rule (expected 2, got ${totalTreeTracking})`
  );
  const allTreeEntities = tree.flatMap((n) => n.entities);
  assert.equal(
    allTreeEntities.find((e) => e.entity === "Example Tag Manager")?.trackingRequests,
    1,
    "dev-mode must count tag-manager category under the single tracking rule"
  );
  assert.equal(
    allTreeEntities.find((e) => e.entity === "Example CDN")?.trackingRequests,
    0,
    "dev-mode must not count standard-only non-tracking category under the single tracking rule"
  );

  // Highlight detail must count contacted third-party rows consistently across all three numbers:
  // tracking=2, standard=2 (id 2 + id 4; NOT id 1 first-party or id 5 blocked), aggressive=1 (id 2 only; NOT id 1 or id 5)
  const hl = buildReportHighlightsV3(report.leadArm, report.canonicalDomain).find((h) => h.id === "third-party-footprint");
  assert.ok(hl);
  assert.match(
    hl.detail,
    /2 of 4 contacted requests were third-party requests that matched a tracking service or a Brave Shields filter rule \(Brave Shields matched 2 standard \/ 1 aggressive of the third-party requests\)\./,
    `highlight numbers must count the same contacted third-party rows, got: ${hl.detail}`
  );
});

test("derived counts drift guard pins counts, parent attribution, coverage and page eligibility for each version", async () => {
  const fixedFixture = makeSyntheticReportV3({
    reportId: "20261127-dc000000000000000000000000000001",
    scannedAt: "2026-11-27T12:00:00.000Z",
    canonicalDomain: "shop.example",
    targetUrl: "https://shop.example/",
    finalUrl: "https://shop.example/"
  });
  fixedFixture.leadArm.probes.adblockLists = { status: "complete" };
  // Network: 1P list match (excluded), 3P analytics+agg (counted), 3P tag-manager (counted), 3P standard-only other (excluded), blocked 3P (excluded)
  fixedFixture.leadArm.network[0].shields.matched = true;
  fixedFixture.leadArm.network[0].shields.shouldBlockStandard = true;
  fixedFixture.leadArm.network[0].shields.shouldBlockAggressive = true;
  const base3p = fixedFixture.leadArm.network[1];
  fixedFixture.leadArm.network.push(
    {
      ...structuredClone(base3p),
      id: 3,
      url: "https://tags.manager.example/gtm.js",
      domain: "tags.manager.example",
      registrableDomain: "manager.example",
      entity: {
        entity: "Example Tag Manager",
        parentOrg: "Example Corp",
        category: "tag-manager",
        region: "US",
        confidence: "curated",
        matchedDomain: "manager.example"
      },
      shields: { ...base3p.shields, matched: false, shouldBlockStandard: false, shouldBlockAggressive: false, blocked: false, rule: null, list: null }
    },
    {
      ...structuredClone(base3p),
      id: 4,
      url: "https://assets.other.example/lib.js",
      domain: "assets.other.example",
      registrableDomain: "other.example",
      entity: {
        entity: "Example Assets",
        parentOrg: "Example Assets Corp",
        category: "other",
        region: "US",
        confidence: "curated",
        matchedDomain: "other.example"
      },
      shields: { ...base3p.shields, matched: true, shouldBlockStandard: true, shouldBlockAggressive: false, blocked: false }
    },
    {
      ...structuredClone(base3p),
      id: 5,
      url: "https://blocked.tracker.example/p.js",
      domain: "blocked.tracker.example",
      registrableDomain: "tracker.example",
      shields: { ...base3p.shields, matched: true, shouldBlockStandard: true, shouldBlockAggressive: true, blocked: true }
    }
  );
  // CNAME: apex (excluded), www (excluded), non-tracking CDN (excluded), tracking CNAME (counted)
  fixedFixture.leadArm.cnameCloaks = [
    {
      host: "shop.example",
      cnameChain: ["shop.example", "edge.adnetwork.example"],
      targetDomain: "adnetwork.example",
      entity: { entity: "Example Ad Network", parentOrg: "Example Ad Corp", category: "advertising", region: "EU", confidence: "cname-uncloaked", matchedDomain: "adnetwork.example" },
      shieldsMatched: true,
      requestCount: 1
    },
    {
      host: "www.shop.example",
      cnameChain: ["www.shop.example", "edge.adnetwork.example"],
      targetDomain: "adnetwork.example",
      entity: { entity: "Example Ad Network", parentOrg: "Example Ad Corp", category: "advertising", region: "EU", confidence: "cname-uncloaked", matchedDomain: "adnetwork.example" },
      shieldsMatched: true,
      requestCount: 1
    },
    {
      host: "static.shop.example",
      cnameChain: ["static.shop.example", "edge.cdn.example"],
      targetDomain: "cdn.example",
      entity: { entity: "Example CDN", parentOrg: "Example CDN Corp", category: "cdn-infra", region: "US", confidence: "cname-uncloaked", matchedDomain: "cdn.example" },
      shieldsMatched: false,
      requestCount: 1
    },
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "edge.adnetwork.example"],
      targetDomain: "adnetwork.example",
      entity: { entity: "Example Ad Network", parentOrg: "Example Ad Corp", category: "advertising", region: "EU", confidence: "cname-uncloaked", matchedDomain: "adnetwork.example" },
      shieldsMatched: true,
      requestCount: 1
    }
  ];
  // Beacons: 1P GA4 (sGTM=true), 1P Segment proxy (sGTM=false), 3P Meta Pixel (sGTM=false)
  fixedFixture.leadArm.beacons = [
    {
      platform: "Google Analytics 4",
      product: "Google Analytics 4",
      format: "ga4",
      endpointHost: "metrics.shop.example",
      firstPartyEndpoint: true,
      serverSideTagging: true,
      events: ["page_view"],
      scrollDepths: [],
      identifierCategories: [],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    },
    {
      platform: "Twilio Segment",
      product: "Segment",
      format: "segment",
      endpointHost: "events.shop.example",
      firstPartyEndpoint: true,
      serverSideTagging: true, // stale stored flag must be ignored by isServerSideTaggingBeaconV3
      events: ["page"],
      scrollDepths: [],
      identifierCategories: [],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    },
    {
      platform: "Meta Pixel",
      product: "Meta Pixel",
      format: "meta-pixel",
      endpointHost: "pixel.thirdparty.example",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      events: ["PageView"],
      scrollDepths: [],
      identifierCategories: [],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    }
  ];
  // Fingerprinting: lone WebGPU (excluded), document-cookie-writes (excluded), canvas (counted)
  fixedFixture.leadArm.fingerprinting = [
    { kind: "webgpu", count: 1, realms: ["main"], apis: ["webgpu.requestAdapter"], scriptDomains: [], evidence: {} },
    { kind: "document-cookie-writes", count: 3, realms: ["main"], apis: ["document.cookie"], scriptDomains: [], evidence: {} },
    { kind: "canvas", count: 2, realms: ["main"], apis: ["canvas2d.toDataURL"], scriptDomains: [], evidence: {} }
  ];

  const db = new DatabaseSync(":memory:");
  const store = fixtureReportIndex(db);
  try {
    await store.init();
    await store.indexReport(fixedFixture, { r2Key: reportBlobKeyV3(fixedFixture.reportId), visibility: "corpus" });
    const row = await store.getReportMeta(fixedFixture.reportId);
    assert.ok(row);
    const derived = {
      cnameCloaksCount: row.cnameCloaksCount,
      serverSideTaggingEndpoints: row.serverSideTaggingEndpoints,
      fingerprintKindsCount: row.fingerprintKindsCount,
      trackingRequests: row.trackingRequests
    };
    assert.deepEqual(derived, {
      cnameCloaksCount: 1,
      serverSideTaggingEndpoints: 1,
      fingerprintKindsCount: 1,
      trackingRequests: 2
    });
    const parents = (id: string) => db.prepare(
      "SELECT entity, parent_org FROM report_entities WHERE report_id = ? ORDER BY entity"
    ).all(id).map(r => [r.entity, r.parent_org]);
    const listed = makeSyntheticReportV3({ reportId: "20261127-dc000000000000000000000000000003" });
    listed.leadArm.probes.cname = { status: "partial", reason: "host-cap-reached" };
    Object.assign(listed.leadArm.network[1], { domain: "listed.example", registrableDomain: "listed.example", url: "https://listed.example/" });
    listed.leadArm.network[1].entity = {
      entity: "listed.example", parentOrg: "listed.example", category: "analytics", region: "US",
      confidence: "shields-list", matchedDomain: "listed.example"
    };
    await store.indexReport(listed, { r2Key: reportBlobKeyV3(listed.reportId), visibility: "corpus" });
    const listRow = await store.getReportMeta(listed.reportId);
    assert.ok(listRow);
    assert.deepEqual(parents(listed.reportId), [["listed.example", ""]]);
    const documents = [];
    for (const [minor, bytes, cookies, expected] of [
      [22, 2048, 0, "page-unverified"], [23, 2048, 0, "ok"],
      [23, 2048, 1, "page-unverified"], [23, 2049, 1, "ok"]
    ] as const) {
      const reportId = "20261127-dc00000000000000000000000000000" + (4 + documents.length);
      const small = makeSyntheticReportV3({ reportId });
      small.provenance.scannerVersion = `sbl-v3.${minor}.0`;
      small.leadArm.network = [{ ...small.leadArm.network[0], encodedBytes: bytes, responseHeaders: { setCookieCount: cookies } }];
      await store.indexReport(small, { r2Key: reportBlobKeyV3(reportId), visibility: "corpus" });
      const meta = await store.getReportMeta(reportId);
      assert.equal(meta?.loadOutcome, expected);
      documents.push(meta.loadOutcome);
    }
    const projection = {
      ...derived, distinctParentOrgs: row.distinctParentOrgs, entities: parents(row.reportId),
      listParentCount: listRow.distinctParentOrgs, listEntities: parents(listRow.reportId),
      cnameCoverage: [row.cnameProbeStatus, listRow.cnameProbeStatus], documents
    };
    const actualSha256 = createHash("sha256").update(JSON.stringify(projection), "utf8").digest("hex");
    const PINNED_DERIVED_COUNTS_BY_VERSION: Record<string, string> = {
      "v3.1": "d784f7a24953fc602baf686f6a6e8a8c86a63e8c11bc7bd0369128249752e130",
      // v3.2 stepped DERIVED_COUNTS_VERSION_V3 for F03/F10 so upgraded existing
      // installations re-index distinct_parent_orgs (identified corporate owners
      // only) and cname_probe_status while keeping the 4 legacy counters unchanged.
      "v3.2": "d784f7a24953fc602baf686f6a6e8a8c86a63e8c11bc7bd0369128249752e130",
      // v3.3 stepped DERIVED_COUNTS_VERSION_V3 for F03 so upgraded existing
      // installations re-index report_entities.parent_org to exclude
      // non-identified domain placeholders while keeping all 4 legacy counters unchanged.
      "v3.3": "d784f7a24953fc602baf686f6a6e8a8c86a63e8c11bc7bd0369128249752e130",
      // Re-evaluate page subject eligibility without changing the four counters.
      "v3.4": "d784f7a24953fc602baf686f6a6e8a8c86a63e8c11bc7bd0369128249752e130",
      // Recheck lone documents with cookie headers, including version 3.23.
      // This version now pins the wider projection. Earlier pins used the four counters only.
      "v3.5": "b5ff6322683fa71bfbe6e20694df951d8ce8ef79756919389a93649805f44720"
    };
    assert.equal(
      actualSha256,
      PINNED_DERIVED_COUNTS_BY_VERSION[DERIVED_COUNTS_VERSION_V3],
      `Derived counts changed while DERIVED_COUNTS_VERSION_V3 stayed ${DERIVED_COUNTS_VERSION_V3}; bump DERIVED_COUNTS_VERSION_V3 and update the pin`
    );

    // Sibling fixture keeping the v3.1 hash pin intact while exercising a
    // non-tracking (cdn-infra) CNAME cloak matched by Brave Shields lists.
    const withListMatchedCdn = structuredClone(fixedFixture);
    withListMatchedCdn.reportId = "20261127-dc000000000000000000000000000002";
    withListMatchedCdn.leadArm.cnameCloaks.push({
      host: "cdn-matched.shop.example",
      cnameChain: ["cdn-matched.shop.example", "edge.cdn.example"],
      targetDomain: "cdn.example",
      entity: {
        entity: "Example CDN",
        parentOrg: "Example CDN Corp",
        category: "cdn-infra",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "cdn.example"
      },
      shieldsMatched: true,
      requestCount: 1
    });
    await store.indexReport(withListMatchedCdn, {
      r2Key: reportBlobKeyV3(withListMatchedCdn.reportId),
      visibility: "corpus"
    });
    const listMatchedRow = await store.getReportMeta(withListMatchedCdn.reportId);
    assert.ok(listMatchedRow);
    assert.deepEqual(
      {
        cnameCloaksCount: listMatchedRow.cnameCloaksCount,
        serverSideTaggingEndpoints: listMatchedRow.serverSideTaggingEndpoints,
        fingerprintKindsCount: listMatchedRow.fingerprintKindsCount,
        trackingRequests: listMatchedRow.trackingRequests
      },
      {
        cnameCloaksCount: 2,
        serverSideTaggingEndpoints: 1,
        fingerprintKindsCount: 1,
        trackingRequests: 2
      }
    );
  } finally {
    db.close();
  }
});

test("Calling Scripts column prints No script attributed instead of inline / unknown, and watch-diff uses readback wording when typed values did not stay", () => {
  // (a) ReportViewV3 Calling Scripts column for unattributed WebGL, audio, and WebRTC signals
  const fpReport = makeSyntheticReportV3({
    reportId: "20261127-e1000000000000000000000000000001"
  });
  fpReport.leadArm.fingerprinting = [
    { kind: "webgl", count: 2, realms: ["main"], apis: ["webgl.readPixels"], scriptDomains: [], evidence: {} },
    { kind: "audio", count: 1, realms: ["main"], apis: ["OfflineAudioContext.startRendering"], scriptDomains: [], evidence: {} },
    { kind: "webrtc", count: 1, realms: ["main"], apis: ["RTCPeerConnection.createOffer"], scriptDomains: [], evidence: {} },
    { kind: "canvas", count: 1, realms: ["main"], apis: ["canvas2d.toDataURL"], scriptDomains: ["fp.example"], evidence: {} }
  ];
  const fpHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: fpReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(fpHtml, /inline\s*\/\s*unknown/i, "Calling Scripts must not claim inline / unknown");
  const attributedMatches = fpHtml.match(/No script attributed/g) ?? [];
  assert.equal(attributedMatches.length, 3, `expected 3 unattributed rows to print No script attributed, got ${attributedMatches.length}`);
  assertPageMatchV3(fpHtml, /fp\.example/);

  // (b) watch-diff keystroke comparability uses readback wording instead of claiming no eligible input field
  const makeKeystrokeReport = (
    reportId: string,
    scannedAt: string,
    fieldsTyped: number,
    probe: { status: "complete" | "partial" | "skipped"; reason?: string }
  ) => {
    const rep = makeSyntheticReportV3({ reportId, scannedAt });
    rep.leadArm.keystrokes.fieldsTyped = fieldsTyped;
    rep.leadArm.keystrokes.leaks = [];
    rep.leadArm.summary.keystrokeLeaksCount = 0;
    rep.leadArm.probes.keystrokes = probe;
    return rep;
  };

  const bothReadbackPrev = makeKeystrokeReport(
    "20261127-e1000000000000000000000000000002",
    "2026-11-27T01:00:00.000Z",
    0,
    { status: "skipped", reason: "input-readback-failed" }
  );
  const bothReadbackCurr = makeKeystrokeReport(
    "20261127-e1000000000000000000000000000003",
    "2026-11-27T02:00:00.000Z",
    0,
    { status: "skipped", reason: "input-readback-failed" }
  );
  const bothReadbackDiff = diffScanReportsV3(bothReadbackPrev, bothReadbackCurr);
  assert.equal(bothReadbackDiff.comparability.families.keystrokes.status, "insufficient-evidence");
  const bothReasons = bothReadbackDiff.comparability.families.keystrokes.reasons.join(" ");
  assert.doesNotMatch(bothReasons, /neither visit exercised an eligible input field/i);
  assert.match(bothReasons, /the typing test could not run in either visit because the typed values did not stay in the field/i);

  const noFieldsCurr = makeKeystrokeReport(
    "20261127-e1000000000000000000000000000004",
    "2026-11-27T03:00:00.000Z",
    0,
    { status: "skipped", reason: "no-eligible-input-fields" }
  );
  const mixedZeroDiff = diffScanReportsV3(bothReadbackPrev, noFieldsCurr);
  const mixedZeroReasons = mixedZeroDiff.comparability.families.keystrokes.reasons.join(" ");
  assert.doesNotMatch(mixedZeroReasons, /neither visit exercised an eligible input field/i);
  assert.match(mixedZeroReasons, /the typing test could not run in the baseline visit because the typed values did not stay in the field/i);

  const typedBaseline = makeKeystrokeReport(
    "20261127-e1000000000000000000000000000005",
    "2026-11-27T01:00:00.000Z",
    1,
    { status: "complete" }
  );
  const typedToReadbackDiff = diffScanReportsV3(typedBaseline, bothReadbackCurr);
  const typedToReadbackReasons = typedToReadbackDiff.comparability.families.keystrokes.reasons.join(" ");
  assert.doesNotMatch(typedToReadbackReasons, /typed into 0 fields/i);
  assert.match(typedToReadbackReasons, /the typing test could not run in the current visit because the typed values did not stay in the field/i);

  const readbackToTypedDiff = diffScanReportsV3(bothReadbackPrev, makeKeystrokeReport(
    "20261127-e1000000000000000000000000000006",
    "2026-11-27T04:00:00.000Z",
    1,
    { status: "complete" }
  ));
  const readbackToTypedReasons = readbackToTypedDiff.comparability.families.keystrokes.reasons.join(" ");
  assert.doesNotMatch(readbackToTypedReasons, /typed into 0 fields/i);
  assert.match(readbackToTypedReasons, /the typing test could not run in the baseline visit because the typed values did not stay in the field/i);

  // Confirm ordinary no-eligible-input-fields pair still reports that neither visit exercised an eligible input field.
  const bothNoFieldsDiff = diffScanReportsV3(
    makeKeystrokeReport("20261127-e1000000000000000000000000000007", "2026-11-27T01:00:00.000Z", 0, {
      status: "skipped",
      reason: "no-eligible-input-fields"
    }),
    noFieldsCurr
  );
  assert.match(
    bothNoFieldsDiff.comparability.families.keystrokes.reasons.join(" "),
    /neither visit exercised an eligible input field/i
  );
});

test("filter-list digest change or unavailable filter engine excludes list-attributed entities while keeping curated entity changes", () => {
  const makeBaseReport = (reportId: string, scannedAt: string, filterListsDigest: string) => {
    const rep = makeSyntheticReportV3({ reportId, scannedAt });
    rep.provenance.engineVersions.filterListsDigest = filterListsDigest;
    rep.leadArm.probes.adblockLists = { status: "complete" };
    rep.leadArm.policy = {
      url: "https://shop.example/privacy",
      fromIframe: false,
      language: "en",
      textLength: 4000,
      claims: [],
      mentionedEntities: ["Google Analytics"],
      unmentionedEntities: []
    };
    return rep;
  };

  const makeListAttributedRequest = (id: number, host: string) => ({
    ...makeSyntheticReportV3().leadArm.network[1],
    id,
    url: `https://${host}/pixel.js`,
    domain: host,
    registrableDomain: host,
    entity: {
      entity: host,
      parentOrg: host,
      category: "other" as const,
      region: "GLOBAL" as const,
      confidence: "shields-list" as const,
      matchedDomain: host
    }
  });

  const makeCuratedRequest = (id: number, host: string, entityName: string, parentOrg: string) => ({
    ...makeSyntheticReportV3().leadArm.network[1],
    id,
    url: `https://${host}/collect`,
    domain: host,
    registrableDomain: host,
    entity: {
      entity: entityName,
      parentOrg,
      category: "advertising" as const,
      region: "US" as const,
      confidence: "curated" as const,
      matchedDomain: host
    }
  });

  // 1. Filter-list digest change where a host gains a shields-list entity -> no entity regression, no added entity, no new-entities failure.
  const prev = makeBaseReport("20261201-a1000000000000000000000000000001", "2026-12-01T01:00:00.000Z", "lists-v1");
  const currListOnly = makeBaseReport("20261201-a1000000000000000000000000000002", "2026-12-01T02:00:00.000Z", "lists-v2");
  currListOnly.leadArm.network.push(makeListAttributedRequest(10, "listonly.example"));
  currListOnly.leadArm.summary = buildArmSummaryV3(currListOnly.leadArm);

  const listOnlyDiff = diffScanReportsV3(prev, currListOnly);
  assert.equal(listOnlyDiff.comparability.status, "partial");
  assert.equal(listOnlyDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.equal(listOnlyDiff.comparability.families.entities.status, "comparable");
  assert.ok(
    listOnlyDiff.comparability.notes.some((n) => /third parties identified only by a filter list are left out/i.test(n)),
    `expected context note explaining list-attributed entity exclusion, got ${JSON.stringify(listOnlyDiff.comparability.notes)}`
  );
  assert.deepEqual(listOnlyDiff.entitiesAdded, [], "list-attributed entity must not be reported as added on list digest change");
  assert.deepEqual(listOnlyDiff.entitiesRemoved, [], "list-attributed entity must not be reported as removed on list digest change");
  assert.equal(listOnlyDiff.regressions.length, 0, `list-only entity must not trigger regression: ${JSON.stringify(listOnlyDiff.regressions)}`);
  assert.deepEqual(
    evaluateFailOnRulesV3(currListOnly, listOnlyDiff, ["new-entities"]),
    [],
    "--fail-on new-entities must not fail for a list-attributed entity after a filter-list change"
  );
  assertPageNoMatchV3(formatDiffMarkdownV3(listOnlyDiff), /listonly\.example/);

  const pass = evaluatePolicyGatesV3(currListOnly, listOnlyDiff, ["new-entities"]);
  assert.match(pass.notes?.[0] ?? "", /filter lists changed/);
  assert.deepEqual(reportToSarifV3(currListOnly, listOnlyDiff, undefined, pass).runs[0].properties?.policy?.notes, pass.notes);
  const spike = structuredClone(currListOnly);
  for (let i = 0; i < 8; i++) {
    spike.leadArm.network.push(makeCuratedRequest(15 + i, `added${i}.example`, `Company ${i}`, `Parent ${i}`));
  }
  spike.leadArm.summary = buildArmSummaryV3(spike.leadArm);
  const changed = diffScanReportsV3(prev, spike);
  assert.equal(changed.entitiesAdded.length, 8);
  assert.match(changed.regressions.find(r => r.kind === "third-party-domain-spike")?.detail ?? "", /and 2 more/);
  assert.equal(evaluatePolicyGatesV3(spike, changed, ["new-entities"]).notes, undefined);

  // 2. Same list-change pair with a curated entity ALSO added -> curated entity IS reported, list-attributed is NOT.
  const currWithCurated = structuredClone(currListOnly);
  currWithCurated.reportId = "20261201-a1000000000000000000000000000003";
  currWithCurated.leadArm.network.push(makeCuratedRequest(11, "curated.example", "Curated Tracker", "Curated Corp"));
  currWithCurated.leadArm.summary = buildArmSummaryV3(currWithCurated.leadArm);

  const withCuratedDiff = diffScanReportsV3(prev, currWithCurated);
  assert.deepEqual(withCuratedDiff.entitiesAdded, ["Curated Tracker"]);
  assert.ok(
    withCuratedDiff.regressions.some((r) => r.kind === "new-tracking-entities" && r.detail.includes("Curated Tracker") && !r.detail.includes("listonly.example")),
    `expected curated entity regression without list-attributed host, got ${JSON.stringify(withCuratedDiff.regressions)}`
  );
  const newEntityViolations = evaluateFailOnRulesV3(currWithCurated, withCuratedDiff, ["new-entities"]);
  assert.equal(newEntityViolations.length, 1);
  assert.equal(newEntityViolations[0].kind, "policy-violation");
  assert.match(newEntityViolations[0].message, /Curated Tracker/);
  assert.doesNotMatch(newEntityViolations[0].message, /listonly\.example/);

  // 3. Filter engine did not load in one visit -> list-attributed entity neither added nor removed, while curated still works.
  const prevEngineDown = makeBaseReport("20261201-a1000000000000000000000000000004", "2026-12-01T01:00:00.000Z", "lists-v1");
  prevEngineDown.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const currEngineUp = makeBaseReport("20261201-a1000000000000000000000000000005", "2026-12-01T02:00:00.000Z", "lists-v1");
  currEngineUp.leadArm.network.push(makeListAttributedRequest(12, "engine-only.example"));
  currEngineUp.leadArm.summary = buildArmSummaryV3(currEngineUp.leadArm);

  const engineUpDiff = diffScanReportsV3(prevEngineDown, currEngineUp);
  assert.deepEqual(engineUpDiff.entitiesAdded, [], "list-attributed entity must not read as added when baseline filter engine was unavailable");
  assert.deepEqual(engineUpDiff.entitiesRemoved, []);
  assert.equal(engineUpDiff.regressions.length, 0);
  assert.deepEqual(evaluateFailOnRulesV3(currEngineUp, engineUpDiff, ["new-entities"]), []);
  assert.ok(
    engineUpDiff.comparability.notes.some((n) => /Brave Shields filter-list matching was unavailable/i.test(n)),
    `expected context note when filter engine unavailable, got ${JSON.stringify(engineUpDiff.comparability.notes)}`
  );

  // Reverse direction: current engine unavailable must not report baseline list-attributed entity as removed.
  const prevWithList = makeBaseReport("20261201-a1000000000000000000000000000006", "2026-12-01T01:00:00.000Z", "lists-v1");
  prevWithList.leadArm.network.push(makeListAttributedRequest(13, "engine-only.example"));
  prevWithList.leadArm.summary = buildArmSummaryV3(prevWithList.leadArm);
  const currEngineDown = makeBaseReport("20261201-a1000000000000000000000000000007", "2026-12-01T02:00:00.000Z", "lists-v1");
  currEngineDown.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };

  const engineDownDiff = diffScanReportsV3(prevWithList, currEngineDown);
  assert.deepEqual(engineDownDiff.entitiesAdded, []);
  assert.deepEqual(engineDownDiff.entitiesRemoved, [], "list-attributed entity must not read as removed when current filter engine was unavailable");

  // 4. Control: identical filter-list digest and both engines available -> list-attributed entity IS reported.
  const currSameLists = makeBaseReport("20261201-a1000000000000000000000000000008", "2026-12-01T02:00:00.000Z", "lists-v1");
  currSameLists.leadArm.network.push(makeListAttributedRequest(14, "listonly.example"));
  currSameLists.leadArm.summary = buildArmSummaryV3(currSameLists.leadArm);
  const sameListsDiff = diffScanReportsV3(prev, currSameLists);
  assert.deepEqual(sameListsDiff.entitiesAdded, ["listonly.example"]);
});

test("missing consent click time keeps controls checked, prints click-time sentence only on clicked visits, keeps observe-only wording distinct, and withholds consent diffs", () => {
  // 1. Clicked consent arm whose CDP click time was unavailable (control search still completed)
  const missingClockReport = makeSyntheticReportV3({
    reportId: "20261201-b2000000000000000000000000000001",
    scannedAt: "2026-12-01T02:00:00.000Z"
  });
  missingClockReport.leadArm.conditions.consentMode = "reject-all";
  missingClockReport.leadArm.probes.consent = { status: "complete" };
  missingClockReport.leadArm.consent = {
    mode: "reject-all",
    banner: {
      detected: true,
      cmp: "OneTrust",
      hasFirstLayerAccept: true,
      hasFirstLayerReject: false,
      hasSettingsEntry: true
    },
    interaction: {
      attempted: true,
      clicked: true,
      layer: 2
    },
    verification: {
      tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
      gpp: { present: false, applicableSections: [], state: "unavailable" },
      usp: { present: false, optOutSale: null },
      googleConsentMode: [],
      cmpCookies: [],
      consistency: "unavailable",
      reason: "consent-click-time-unavailable"
    }
  };
  assert.deepEqual(validateScanReportV3(missingClockReport), []);

  const missingClockHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: missingClockReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(missingClockHtml, /Check did not finish|not checked completely|Consent check partial/i);
  assertPageMatchV3(missingClockHtml, /Accept control: Found/);
  assertPageMatchV3(missingClockHtml, /Reject control: Not detected by this scanner/);
  assertPageMatchV3(missingClockHtml, /The choice could not be verified because the click time could not be read/);

  const missingClockPdf = renderReportV3PrintHtml(missingClockReport);
  assertPageNoMatchV3(missingClockPdf, /did not finish|not checked completely/i);
  assertPageMatchV3(missingClockPdf, /accept control found, reject control not detected by this scanner/);
  assertPageMatchV3(missingClockPdf, /The choice could not be verified because the click time could not be read\./);

  const missingClockMd = formatReportMarkdownV3(missingClockReport);
  assertPageNoMatchV3(missingClockMd, /Check did not finish|not checked completely/i);
  assertPageMatchV3(missingClockMd, /accept: found, reject: not detected by this scanner/);
  assertPageMatchV3(missingClockMd, /The choice could not be verified because the click time could not be read/);

  // The scanner found the button under settings. This says nothing about verification.
  missingClockReport.leadArm.consent.banner.secondLayerRejectDetected = true;
  assert.deepEqual(validateScanReportV3(missingClockReport), []);
  const fromSettings = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: missingClockReport, initialTab: "privacy-signals"
  });
  assertPageMatchV3(fromSettings, /Reject control: Found in settings/);
  assertPageMatchV3(fromSettings, /The choice could not be verified/);
  assertPageMatchV3(renderReportV3PrintHtml(missingClockReport), /reject control found in settings/);
  assertPageMatchV3(formatReportMarkdownV3(missingClockReport), /reject: found in settings/);
  Object.assign(missingClockReport.leadArm.consent.banner, { secondLayerRejectDetected: "false" });
  assert.ok(validateScanReportV3(missingClockReport).some(issue => issue.includes("secondLayerRejectDetected")));
  delete missingClockReport.leadArm.consent.banner.secondLayerRejectDetected;

  // 2. Observe-only visit keeps its own wording and never prints the missing-click-time sentence or raw "Verification: unavailable"
  const observeReport = makeSyntheticReportV3({
    reportId: "20261201-b2000000000000000000000000000002",
    scannedAt: "2026-12-01T01:00:00.000Z"
  });
  observeReport.leadArm.conditions.consentMode = "observe";
  observeReport.leadArm.consent.mode = "observe";
  observeReport.leadArm.consent.interaction = { attempted: false, clicked: false, layer: null };
  observeReport.leadArm.consent.verification.consistency = "unavailable";
  delete observeReport.leadArm.consent.verification.reason;

  const observeHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: observeReport,
    initialTab: "privacy-signals"
  });
  assertPageNoMatchV3(observeHtml, /the choice could not be verified because the click time could not be read/i);
  assertPageNoMatchV3(observeHtml, /Verification:\s*unavailable/i);
  assertPageMatchV3(observeHtml, /Verification: not checked \(observe-only visit\)/);

  const observePdf = renderReportV3PrintHtml(observeReport);
  assertPageNoMatchV3(observePdf, /the choice could not be verified because the click time could not be read/i);

  const observeMd = formatReportMarkdownV3(observeReport);
  assertPageNoMatchV3(observeMd, /the choice could not be verified because the click time could not be read/i);

  // 3. A visit with an unverified choice cannot support a post-choice comparison.
  const verifiedBaseline = structuredClone(missingClockReport);
  verifiedBaseline.reportId = "20261201-b2000000000000000000000000000003";
  verifiedBaseline.scannedAt = "2026-12-01T01:00:00.000Z";
  verifiedBaseline.leadArm.consent.interaction.clickedAtMs = 400;
  verifiedBaseline.leadArm.consent.verification.consistency = "verified";
  delete verifiedBaseline.leadArm.consent.verification.reason;

  const consentDiff = diffScanReportsV3(verifiedBaseline, missingClockReport);
  assert.equal(consentDiff.comparability.status, "insufficient-evidence");
  assert.equal(consentDiff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(consentDiff.comparability.families.consent.status, "insufficient-evidence");
  assert.match(
    consentDiff.comparability.families.consent.reasons.join(" "),
    /the choice could not be verified in the current visit because the click time could not be read/i
  );

  // Two observe-only visits keep consent family comparable.
  const observeCurr = structuredClone(observeReport);
  observeCurr.reportId = "20261201-b2000000000000000000000000000004";
  observeCurr.scannedAt = "2026-12-01T03:00:00.000Z";
  const observeDiff = diffScanReportsV3(observeReport, observeCurr);
  assert.equal(observeDiff.comparability.families.consent.status, "comparable");
});

test("shared corpus summary cards cover all-unknown, mixed, partial-network typing test, all-known, and old-snapshot stats in both CorpusExplorerV3 and DeepCorpusSection", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { D1ReportIndexStoreV3 } = await import("./v3/storage/report-index");

  const renderBoth = (stats: import("./v3/schema").CorpusOverviewStatsV3) => ({
    explorer: renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialStats: stats
    }),
    deep: renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
      initialStats: stats
    })
  });

  // 1. Old static snapshot stats lacking new status fields -> every metric card reads Unknown (including typing test)
  const oldSnapshotStats: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 19,
    distinctSites: 19,
    medianThirdPartyDomains: 12,
    sitesWithKeystrokeLeaks: 0,
    sitesWithKeystrokeProbeExercised: 9,
    sitesWithCnameCloaks: 2,
    sitesWithServerSideTagging: 1,
    topEntities: [],
    topParentOrgs: []
  };
  const oldSnapRendered = renderBoth(oldSnapshotStats);
  for (const [name, html] of Object.entries(oldSnapRendered)) {
    assertPageNoMatchV3(html, /Tested on 9\/19/, `${name} must not print old snapshot typing denominator`);
    assertPageNoMatchV3(html, /Not tested|Not measured|Needs current-rule index/, `${name} must treat old snapshot as Unknown`);
    assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Median third-party domains<\/div><div class="kpiSub">Coverage status unknown/);
    assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div><div class="kpiSub">Coverage status unknown/);
    assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz<\/div><div class="kpiSub">Coverage status unknown/);
  }

  // 2. Live SQLite mix: 2 pre-migration NULL-status rows + 1 known bot-wall row + 1 partial-network typed row + 1 complete leak row
  const sqlite = new DatabaseSync(":memory:");
  try {
    const store = new D1ReportIndexStoreV3({
      exec: (sql: string) => { sqlite.exec(sql); },
      run: (sql: string, params: readonly unknown[] = []) => {
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await store.init();

    // Two pre-migration rows with NULL network_probe_status and NULL derived_counts_version
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, keystroke_fields_typed, r2_key, report_digest
    ) VALUES
      ('20261118-cc000000000000000000000000000001', 'legacy1.example', 'https://legacy1.example/',
       '2026-11-18T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 12, 5, 3, 4, 2, 1,
       'v3/reports/20261118-cc000000000000000000000000000001.json', '${"a".repeat(64)}'),
      ('20261118-cc000000000000000000000000000002', 'legacy2.example', 'https://legacy2.example/',
       '2026-11-18T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 8, 5, 6, 3, 1,
       'v3/reports/20261118-cc000000000000000000000000000002.json', '${"b".repeat(64)}')`);

    // Add 1 known bot-wall row beside the 2 unknown rows (mixed with 0 measured / 0 typed)
    const blockedRep = makeSyntheticReportV3({
      reportId: "20261201-cc000000000000000000000000000003",
      canonicalDomain: "blocked-mix.example",
      finalUrl: "https://blocked-mix.example/"
    });
    blockedRep.leadArm.loadOutcome = "bot-wall";
    blockedRep.leadArm.keystrokes.fieldsTyped = 0;
    blockedRep.leadArm.keystrokes.leaks = [];
    blockedRep.leadArm.summary.keystrokeLeaksCount = 0;
    await store.indexReport(blockedRep, { r2Key: reportBlobKeyV3(blockedRep.reportId), visibility: "corpus" });

    const mixedZeroStats = await store.getCorpusOverviewStats();
    assert.equal(mixedZeroStats.distinctSites, 3);
    assert.equal(mixedZeroStats.knownNetworkStatusSites, 1);
    assert.equal(mixedZeroStats.measuredNetworkSites, 0);
    assert.equal(mixedZeroStats.knownKeystrokeStatusSites, 1);
    assert.equal(mixedZeroStats.sitesWithKeystrokeProbeExercised, 0);
    const mixedZeroRendered = renderBoth(mixedZeroStats);
    for (const [name, html] of Object.entries(mixedZeroRendered)) {
      assertPageNoMatchV3(html, /Not measured/, `${name} must not print Not measured over unknown rows`);
      assertPageNoMatchV3(html, /Not tested/, `${name} must not print Not tested over unknown rows`);
      assertPageNoMatchV3(html, /0 of 3 sites loaded with complete network logs/, `${name} must not blame unknown rows as 0/3 complete`);
      assertPageMatchV3(html, /0 of 1 site loaded with complete network logs\. Capture status unknown for 2 other sites\./);
      assertPageMatchV3(html, /0 complete · 0 partial · 1 untested · 2 unknown/);
    }

    // Add 1 partial-network visit that typed into 1 field with 0 leaks -> the incomplete test is visible without a claim of absence.
    const partialKsRep = makeSyntheticReportV3({
      reportId: "20261201-cc000000000000000000000000000004",
      canonicalDomain: "partial-ks.example",
      finalUrl: "https://partial-ks.example/"
    });
    partialKsRep.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 5 };
    partialKsRep.leadArm.keystrokes.fieldsTyped = 1;
    partialKsRep.leadArm.keystrokes.leaks = [];
    partialKsRep.leadArm.summary.keystrokeLeaksCount = 0;
    await store.indexReport(partialKsRep, { r2Key: reportBlobKeyV3(partialKsRep.reportId), visibility: "corpus" });

    const partialKsStats = await store.getCorpusOverviewStats();
    assert.equal(partialKsStats.knownKeystrokeStatusSites, 2);
    assert.equal(partialKsStats.sitesWithKeystrokeProbeExercised, 1, "partial-network visit that typed a field must count as tested");
    assert.equal(partialKsStats.sitesWithKeystrokePartialCapture, 1);
    assert.equal(partialKsStats.sitesWithKeystrokeLeaks, 0);
    const partialKsRendered = renderBoth(partialKsStats);
    for (const [name, html] of Object.entries(partialKsRendered)) {
      assertPageNoMatchV3(html, /Not tested/, `${name} must not print Not tested when partial-network visit ran typing test`);
      assertPageMatchV3(
        html,
        /None seen<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div><div class="kpiSub">0 complete · 1 partial · 1 untested · 2 unknown/
      );
    }

    // Add 1 complete visit with 1 typing leak + 1 sGTM endpoint -> typing card prints "at least 1" and median prints known-status denominator
    const completeLeakRep = makeSyntheticReportV3({
      reportId: "20261201-cc000000000000000000000000000005",
      canonicalDomain: "complete-leak.example",
      finalUrl: "https://complete-leak.example/"
    });
    completeLeakRep.leadArm.keystrokes.fieldsTyped = 2;
    completeLeakRep.leadArm.keystrokes.leaks = [
      {
        domain: "collect.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        transport: "http-body",
        encoding: "raw",
        phase: "active-input"
      }
    ];
    completeLeakRep.leadArm.summary.keystrokeLeaksCount = 1;
    await store.indexReport(completeLeakRep, { r2Key: reportBlobKeyV3(completeLeakRep.reportId), visibility: "corpus" });

    const mixedCompleteStats = await store.getCorpusOverviewStats();
    assert.equal(mixedCompleteStats.distinctSites, 5);
    assert.equal(mixedCompleteStats.knownNetworkStatusSites, 3);
    assert.equal(mixedCompleteStats.measuredNetworkSites, 1);
    assert.equal(mixedCompleteStats.knownKeystrokeStatusSites, 3);
    assert.equal(mixedCompleteStats.sitesWithKeystrokeProbeExercised, 2);
    assert.equal(mixedCompleteStats.sitesWithKeystrokeLeaks, 1);
    assert.equal(mixedCompleteStats.sitesWithKeystrokePartialCapture, 1);
    const mixedCompleteRendered = renderBoth(mixedCompleteStats);
    for (const [name, html] of Object.entries(mixedCompleteRendered)) {
      assertPageMatchV3(html, /1 of 3 sites loaded with complete network logs\. Capture status unknown for 2 other sites\./, `${name} must show known-status denominator for median`);
      assertPageMatchV3(html, /at least 1<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div><div class="kpiSub">1 complete · 1 partial · 1 untested · 2 unknown/);
      assertPageMatchV3(html, /0\/1 complete · 0\/1 partial · 3 excluded\. Only analytics messages the scanner could read are counted\. Tracking aliases \(CNAME\) · 0\/1 complete · 0\/1 partial · 3 excluded/);
    }
  } finally {
    sqlite.close();
  }

  // 3. All-known stats: (a) 0 complete / 0 typed prints Not measured / Not tested in BOTH components; (b) old-rule prints plain wording (no "Needs current-rule index").
  const allKnownUnmeasured: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 2,
    distinctSites: 2,
    knownNetworkStatusSites: 2,
    measuredNetworkSites: 0,
    knownKeystrokeStatusSites: 2,
    sitesWithKeystrokePartialCapture: 0,
    derivedCountsCurrentSites: 0,
    medianThirdPartyDomains: 0,
    sitesWithKeystrokeLeaks: 0,
    sitesWithKeystrokeProbeExercised: 0,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };
  const allKnownUnmeasuredRendered = renderBoth(allKnownUnmeasured);
  for (const [name, html] of Object.entries(allKnownUnmeasuredRendered)) {
    assertPageMatchV3(html, /Not measured<\/div><div class="kpiLabel">Median third-party domains<\/div><div class="kpiSub">0 of 2 sites loaded with complete network logs/, `${name} must show Not measured for all-known unmeasured`);
    assertPageMatchV3(html, /Not tested<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div><div class="kpiSub">0 complete · 0 partial · 2 untested</, `${name} must show Not tested for all-known untested`);
    assertPageMatchV3(html, /Not measured<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz<\/div><div class="kpiSub">0 of 2 sites loaded with complete network logs/, `${name} must show Not measured on sGTM card for all-known unmeasured`);
  }

  const allKnownOldRules: import("./v3/schema").CorpusOverviewStatsV3 = {
    ...allKnownUnmeasured,
    measuredNetworkSites: 2,
    medianThirdPartyDomains: 6,
    sitesWithKeystrokeProbeExercised: 2,
    sitesWithKeystrokeLeaks: 1
  };
  const allKnownOldRulesRendered = renderBoth(allKnownOldRules);
  for (const [name, html] of Object.entries(allKnownOldRulesRendered)) {
    assertPageNoMatchV3(html, /Needs current-rule index/, `${name} must replace Needs current-rule index with plain words`);
    assertPageMatchV3(html, /Unknown<\/div><div class="kpiLabel">Sites with same-site GA4, Meta, TikTok or Zaraz<\/div><div class="kpiSub">Not counted under current rules/);
    assertPageMatchV3(html, />1<\/div><div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div><div class="kpiSub">2 complete · 0 partial · 0 untested</);
  }
});

test("--fail-on keystrokes requires exercise on readback-failed, disabled and no-eligible-input visits", async () => {
  const runGate = async (probe: { status: "complete" | "partial" | "skipped" | "unavailable"; reason?: string }, rule = "keystrokes") => {
    const rep = makeSyntheticReportV3();
    rep.leadArm.keystrokes.fieldsTyped = 0;
    rep.leadArm.keystrokes.leaks = [];
    rep.leadArm.summary.keystrokeLeaksCount = 0;
    if (rule === "keystrokes") {
      rep.leadArm.probes.keystrokes = probe;
      if (probe.reason === "probe-disabled") {
        rep.leadArm.conditions.activeInputProbe = false;
      }
    } else if (rule === "cname") {
      rep.leadArm.cnameCloaks = [];
      rep.leadArm.summary.cnameCloaksCount = 0;
      rep.leadArm.probes.cname = probe;
    }
    let stderr = "";
    const code = await runSblCli(["scan", "https://shop.example/", "--fail-on", rule], {
      scanImpl: async () => rep,
      closeBrowserImpl: async () => {},
      stdout: () => {},
      stderr: (s) => { stderr += s; }
    });
    return { code, stderr, violations: evaluateFailOnRulesV3(rep, null, [rule]) };
  };

  // 1. input-readback-failed -> exit 3 (insufficient evidence)
  const readback = await runGate({ status: "skipped", reason: "input-readback-failed" });
  assert.equal(readback.code, 3, `readback-failed visit must exit 3, got ${readback.code}: ${readback.stderr}`);
  assert.equal(readback.violations.length, 1);
  assert.equal(readback.violations[0].kind, "insufficient-evidence");

  // 2. probe-disabled -> exit 3 (insufficient evidence)
  const disabled = await runGate({ status: "skipped", reason: "probe-disabled" });
  assert.equal(disabled.code, 3, `typing-test-disabled visit must exit 3, got ${disabled.code}: ${disabled.stderr}`);
  assert.equal(disabled.violations.length, 1);
  assert.equal(disabled.violations[0].kind, "insufficient-evidence");

  // 3. A skipped visit cannot establish that a relevant field was exercised.
  const noFields = await runGate({ status: "skipped", reason: "no-eligible-input-fields" });
  assert.equal(noFields.code, 3);
  assert.equal(noFields.violations[0].kind, "insufficient-evidence");

  // 4. Other --fail-on rules also exit 3 when their check was skipped with a non-no-eligible-input-fields reason
  const skippedCname = await runGate({ status: "skipped", reason: "probe-disabled" }, "cname");
  assert.equal(skippedCname.code, 3, `skipped cname check must exit 3, got ${skippedCname.code}: ${skippedCname.stderr}`);
  assert.equal(skippedCname.violations[0].kind, "insufficient-evidence");
});

test("unprojected older-rule report recounts Tracking / Total Req from network rows in ReportViewV3 and sbl summary", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");

  const oldRuleReport = makeSyntheticReportV3({
    reportId: "20261201-d7000000000000000000000000000001"
  });
  oldRuleReport.provenance.scannerVersion = "sbl-v3.3.0";
  // First-party request matched by Shields list inflated stored trackingRequests under the older rule (2 instead of 1).
  oldRuleReport.leadArm.network[0].thirdParty = false;
  oldRuleReport.leadArm.network[0].shields.matched = true;
  oldRuleReport.leadArm.network[0].shields.shouldBlockStandard = true;
  oldRuleReport.leadArm.network[0].shields.shouldBlockAggressive = true;
  oldRuleReport.leadArm.probes.adblockLists = { status: "complete" };
  oldRuleReport.leadArm.summary = buildArmSummaryV3({ ...oldRuleReport.leadArm, firstPartyDomain: oldRuleReport.canonicalDomain });
  assert.equal(oldRuleReport.leadArm.summary.trackingRequests, 1);
  oldRuleReport.leadArm.summary.trackingRequests = 2;

  // 1. Web upload path (ReportViewV3 rendered directly without toPublicScanReportV3)
  const uploadHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: oldRuleReport
  });
  assertPageMatchV3(
    uploadHtml,
    />1 of 2<\/div><div class="kpiLabel">Requests classified as tracking<\/div>/,
    "ReportViewV3 Tracking / Total Req card must recount from network rows rather than showing stale summary.trackingRequests"
  );
  assertPageNoMatchV3(uploadHtml, />2 of 2<\/div><div class="kpiLabel">Requests classified as tracking<\/div>/);
  assertPageMatchV3(uploadHtml, /1 of 2 contacted requests were third-party requests that matched a tracking service or a Brave Shields filter rule/);
  assertPageMatchV3(uploadHtml, /2 requests · 1 tracking/);

  // 2. CLI `sbl summary <file>` path (formats raw JSON without toPublicScanReportV3)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sbl-j7-"));
  const reportFile = path.join(tmpDir, "old-rule-report.json");
  try {
    await fs.writeFile(reportFile, JSON.stringify(oldRuleReport), "utf8");
    let summaryOut = "";
    let summaryErr = "";
    const code = await runSblCli(["summary", reportFile], {
      stdout: (s) => { summaryOut += s; },
      stderr: (s) => { summaryErr += s; }
    });
    assert.equal(code, 0, `sbl summary failed: ${summaryErr}`);
    assertPageMatchV3(
      summaryOut,
      /\| Tracking \/ total requests \| \*\*1\*\* \/ 2 \|/,
      "sbl summary must recount tracking requests from network rows to match the highlight"
    );
    assertPageNoMatchV3(summaryOut, /\| Tracking \/ total requests \| \*\*2\*\* \/ 2 \|/);
    assertPageMatchV3(summaryOut, /1 of 2 contacted requests were third-party requests that matched a tracking service or a Brave Shields filter rule/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

/** The value text of the KPI card whose label is exactly `label`, or null. */
function kpiValueForLabelV3(html: string, label: string): string | null {
  const labelAt = html.indexOf(`<div class="kpiLabel">${label}</div>`);
  if (labelAt < 0) return null;
  const before = html.slice(0, labelAt);
  const valueAt = before.lastIndexOf('<div class="kpiValue">');
  if (valueAt < 0) return null;
  return before.slice(valueAt + '<div class="kpiValue">'.length, before.lastIndexOf("</div>"));
}

/** The Delta cell of a diff Markdown metric row, or null. */
function diffMarkdownCellV3(md: string, metric: string): string | null {
  const row = md.split("\n").find((line) => line.startsWith(`| ${metric} | `));
  return row ? row.slice(`| ${metric} | `.length, row.lastIndexOf(" |")) : null;
}

test("diff Markdown rows and SiteHistoryViewV3 delta cards print Not comparable instead of no change or numbers when their family is not comparable", () => {
  const prev = makeSyntheticReportV3({
    reportId: "20261201-e8000000000000000000000000000001",
    scannedAt: "2026-12-01T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261201-e8000000000000000000000000000002",
    scannedAt: "2026-12-01T02:00:00.000Z"
  });
  // Make network, cookies, and keystrokes each non-comparable while keeping identical counts (0 delta -> would have printed "no change"!).
  curr.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 3 };
  curr.leadArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 2 };
  curr.leadArm.keystrokes.fieldsTyped = 0;
  curr.leadArm.probes.keystrokes = { status: "skipped", reason: "input-readback-failed" };

  const diff = diffScanReportsV3(prev, curr);
  assert.equal(diff.comparability.status, "partial");
  assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.cookies.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.cname.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.fingerprinting.status, "comparable");

  const md = formatDiffMarkdownV3(diff);
  assert.equal(diffMarkdownCellV3(md, "Third-party domains"), "Not comparable");
  assert.equal(diffMarkdownCellV3(md, "Third-party requests"), "Not comparable");
  assert.equal(diffMarkdownCellV3(md, "Cookies"), "Not comparable");
  assert.equal(diffMarkdownCellV3(md, "Typing test transmissions"), "Not comparable");
  assert.equal(diffMarkdownCellV3(md, "CNAME cloaks"), "Not comparable");

  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: prev.canonicalDomain,
    history: [
      makeIndexedRowV3({ reportId: curr.reportId, canonicalDomain: curr.canonicalDomain, scannedAt: curr.scannedAt }),
      makeIndexedRowV3({ reportId: prev.reportId, canonicalDomain: prev.canonicalDomain, scannedAt: prev.scannedAt })
    ],
    initialDiff: diff
  });
  assert.equal(kpiValueForLabelV3(historyHtml, "Change in third-party domains"), "Not comparable");
  assert.equal(kpiValueForLabelV3(historyHtml, "Change in third-party requests"), "Not comparable");
  assert.equal(kpiValueForLabelV3(historyHtml, "Change in cookies"), "Not comparable");

  // Confirm when ONLY cookies is partial, network cards still print deltas while ONLY Cookies prints Not comparable.
  const cookiesOnlyCurr = makeSyntheticReportV3({
    reportId: "20261201-e8000000000000000000000000000003",
    scannedAt: "2026-12-01T03:00:00.000Z"
  });
  cookiesOnlyCurr.leadArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 1 };
  const cookiesOnlyDiff = diffScanReportsV3(prev, cookiesOnlyCurr);
  assert.equal(cookiesOnlyDiff.comparability.families.network.status, "comparable");
  assert.equal(cookiesOnlyDiff.comparability.families.cookies.status, "insufficient-evidence");
  const cookiesOnlyMd = formatDiffMarkdownV3(cookiesOnlyDiff);
  assert.equal(diffMarkdownCellV3(cookiesOnlyMd, "Third-party domains"), "no change");
  assert.equal(diffMarkdownCellV3(cookiesOnlyMd, "Cookies"), "Not comparable");
  const cookiesOnlyHistory = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: prev.canonicalDomain,
    history: [
      makeIndexedRowV3({ reportId: cookiesOnlyCurr.reportId, scannedAt: cookiesOnlyCurr.scannedAt }),
      makeIndexedRowV3({ reportId: prev.reportId, scannedAt: prev.scannedAt })
    ],
    initialDiff: cookiesOnlyDiff
  });
  assert.equal(kpiValueForLabelV3(cookiesOnlyHistory, "Change in third-party domains"), "no change");
  assert.equal(kpiValueForLabelV3(cookiesOnlyHistory, "Change in third-party requests"), "no change");
  assert.equal(kpiValueForLabelV3(cookiesOnlyHistory, "Change in cookies"), "Not comparable");
});

test("pre-v3.1 stored report withholds consent verdict, clicked labels, typing test, and fingerprinting across public view, page, PDF, Markdown, SARIF, and index while keeping recomputed and raw evidence", async () => {
  const buildFixture = (scannerVersion: string) => {
    const rep = makeSyntheticReportV3({
      reportId: "20261201-f9000000000000000000000000000001",
      canonicalDomain: "shop.example",
      targetUrl: "https://shop.example/",
      finalUrl: "https://shop.example/"
    });
    rep.provenance.scannerVersion = scannerVersion;
    // Raw evidence + older-rule inflated trackingRequests (2 instead of 1)
    rep.leadArm.probes.adblockLists = { status: "complete" };
    rep.leadArm.network[0].thirdParty = false;
    rep.leadArm.network[0].shields.matched = true;
    rep.leadArm.network[0].shields.shouldBlockStandard = true;
    rep.leadArm.network[0].shields.shouldBlockAggressive = true;
    rep.leadArm.summary.trackingRequests = 2;
    rep.leadArm.cookies = [
      {
        name: "sid",
        domain: "shop.example",
        registrableDomain: "shop.example",
        path: "/",
        thirdParty: false,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
        partitionKey: null,
        session: false,
        ttlDays: 30,
        setVia: "http",
        phase: "passive-load",
        entity: null
      }
    ];
    rep.leadArm.storage = [
      {
        area: "localStorage",
        origin: "https://shop.example",
        domain: "shop.example",
        thirdParty: false,
        keyOrStore: "cart_id",
        valueBytes: 12,
        phase: "passive-load",
        entity: null
      }
    ];
    rep.leadArm.summary.cookiesTotal = 1;
    rep.leadArm.summary.storageKeysTotal = 1;
    // Recomputable CNAME cloak + first-party sGTM beacon
    rep.leadArm.cnameCloaks = [
      {
        host: "metrics.shop.example",
        cnameChain: ["metrics.shop.example", "edge.adnetwork.example"],
        targetDomain: "adnetwork.example",
        entity: {
          entity: "Example Ad Network",
          parentOrg: "Example Ad Corp",
          category: "advertising",
          region: "EU",
          confidence: "cname-uncloaked",
          matchedDomain: "adnetwork.example"
        },
        shieldsMatched: true,
        requestCount: 2
      }
    ];
    rep.leadArm.summary.cnameCloaksCount = 1;
    rep.leadArm.beacons = [
      {
        platform: "Google Analytics 4",
        product: "Google Analytics 4",
        format: "ga4",
        endpointHost: "sgtm.shop.example",
        firstPartyEndpoint: true,
        serverSideTagging: true,
        events: ["page_view"],
        scrollDepths: [],
        identifierCategories: [],
        consentModeSignals: [],
        requests: 2,
        phases: ["passive-load"],
        complete: true
      }
    ];
    rep.leadArm.summary.beaconPlatforms = 1;
    rep.leadArm.summary.serverSideTaggingEndpoints = 1;
    // Replaced-rule findings: contradicted consent verdict + clicked-control label, typing test transmission, fingerprinting row
    rep.leadArm.conditions.consentMode = "reject-all";
    rep.leadArm.label = "Consent: Reject All clicked";
    rep.leadArm.consent = {
      mode: "reject-all",
      banner: {
        detected: true,
        cmp: "OneTrust",
        hasFirstLayerAccept: true,
        hasFirstLayerReject: false,
        hasSettingsEntry: true
      },
      interaction: {
        attempted: true,
        clicked: true,
        layer: 1,
        matchedText: "Save preferences",
        selector: "#save-prefs"
      },
      verification: {
        tcf: { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "granted" },
        gpp: { present: false, applicableSections: [], state: "unavailable" },
        usp: { present: false, optOutSale: null },
        googleConsentMode: [{ gcs: "G111", adStorage: "granted", analyticsStorage: "granted" }],
        cmpCookies: [{ cmp: "OneTrust", cookieName: "OptanonConsent", state: "granted" }],
        consistency: "contradicted"
      }
    };
    rep.leadArm.keystrokes = {
      fieldsTyped: 1,
      iframeFieldsTyped: 0,
      shadowDomFieldsTyped: 0,
      fieldTypes: ["email"],
      leaks: [
        {
          domain: "leak.tracker.example",
          registrableDomain: "tracker.example",
          thirdParty: true,
          transport: "http-body",
          encoding: "raw",
          phase: "active-input"
        }
      ]
    };
    rep.leadArm.summary.keystrokeLeaksCount = 1;
    rep.leadArm.fingerprinting = [
      {
        kind: "canvas",
        count: 3,
        realms: ["main"],
        apis: ["canvas2d.toDataURL"],
        scriptDomains: ["fp.tracker.example"],
        evidence: {}
      }
    ];
    rep.leadArm.summary.fingerprintKindsCount = 1;
    return rep;
  };

  const oldRep = buildFixture("sbl-v3.0.0");

  // 1. Public view
  const pub = toPublicScanReportV3(oldRep);
  assert.deepEqual(validateScanReportV3(pub), []);
  assert.equal(pub.leadArm.label, "Consent: Reject All requested");
  assert.equal(pub.leadArm.consent.interaction.clicked, false);
  assert.equal(pub.leadArm.consent.interaction.matchedText, undefined);
  assert.equal(pub.leadArm.consent.interaction.selector, undefined);
  assert.equal(pub.leadArm.consent.verification.consistency, "unavailable");
  assert.equal(pub.leadArm.consent.verification.reason, "recorded-by-older-scanner");
  assert.deepEqual(pub.leadArm.consent.verification.googleConsentMode, []);
  assert.deepEqual(pub.leadArm.consent.verification.cmpCookies, []);
  assert.equal(pub.leadArm.consent.banner.detected, true, "banner control presence facts stay");
  assert.deepEqual(pub.leadArm.keystrokes.leaks, []);
  assert.equal(pub.leadArm.keystrokes.fieldsTyped, 0);
  assert.equal(pub.leadArm.summary.keystrokeLeaksCount, 0);
  assert.deepEqual(pub.leadArm.probes.keystrokes, { status: "unavailable", reason: "recorded-by-older-scanner" });
  assert.deepEqual(pub.leadArm.fingerprinting, []);
  assert.equal(pub.leadArm.summary.fingerprintKindsCount, 0);
  assert.deepEqual(pub.leadArm.probes.fingerprinting, { status: "unavailable", reason: "recorded-by-older-scanner" });
  // Recomputed + raw evidence kept
  assert.equal(pub.leadArm.summary.trackingRequests, 1);
  assert.equal(pub.leadArm.cnameCloaks.length, 1);
  assert.equal(pub.leadArm.summary.cnameCloaksCount, 1);
  assert.equal(pub.leadArm.summary.serverSideTaggingEndpoints, 1);
  assert.equal(pub.leadArm.network.length, 2);
  assert.equal(pub.leadArm.cookies.length, 1);
  assert.equal(pub.leadArm.storage.length, 1);
  // Highlights carry one-sentence notice, zero old-rule findings, and keep recomputed findings
  assert.ok(pub.highlights.some((h) => h.id === "older-scanner-withheld" && h.detail === OLDER_SCANNER_WITHHELD_NOTICE_V3));
  assert.equal(pub.highlights.some((h) => h.id === "typing-test-transmission" || h.id === "fingerprinting-and-replay"), false);
  assert.ok(pub.highlights.some((h) => h.id === "cname-cloaking"));
  assert.ok(pub.highlights.some((h) => h.id === "server-side-tagging"));

  // 2. Report page (both projected and raw unprojected sbl-v3.0.0 input)
  for (const [label, input] of [
    ["projected", pub],
    ["unprojected", oldRep]
  ] as const) {
    const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report: input,
      initialTab: "privacy-signals"
    });
    assert.ok(pageHtml.includes(OLDER_SCANNER_WITHHELD_NOTICE_V3), `${label} page must show older-scanner notice`);
    assertPageNoMatchV3(
      pageHtml,
      /contradicted|Save preferences|#save-prefs|Reject All clicked|leak\.tracker\.example|fp\.tracker\.example|No eligible input fields were exercised/i,
      `${label} page must not expose replaced-rule findings`
    );
    assert.equal(kpiValueForLabelV3(pageHtml, "Typing test transmissions"), "Withheld");
    assert.equal(kpiValueForLabelV3(pageHtml, "Tracking aliases"), "1");
    assert.equal(kpiValueForLabelV3(pageHtml, "Elevated fingerprinting or replay signals"), "Withheld");
    assertPageMatchV3(pageHtml, /Fingerprinting signals \(Withheld\) · Typing test transmissions \(Withheld\)/);
    assertPageMatchV3(pageHtml, /Verification: withheld \(older or unrecognized scanner version\)/);
    assertPageMatchV3(pageHtml, /The typing test \(withheld\)/);
    assert.ok(
      pageHtml.includes("The typing test: withheld (older or unrecognized scanner version)"),
      `${label} page typing KPI must name an older or unrecognized scanner version`
    );
    assert.ok(
      pageHtml.includes("Typing test results are withheld because this visit was recorded by an older or unrecognized scanner version."),
      `${label} page typing section must name an older or unrecognized scanner version`
    );
    assertPageMatchV3(pageHtml, />1 of 2<\/div><div class="kpiLabel">Requests classified as tracking/);
    assertPageMatchV3(pageHtml, /metrics\.shop\.example/);
    assertPageMatchV3(pageHtml, /sgtm\.shop\.example/);
  }

  // 3. PDF print HTML
  const pdfHtml = renderReportV3PrintHtml(oldRep);
  assert.ok(pdfHtml.includes(OLDER_SCANNER_WITHHELD_NOTICE_V3), "PDF HTML must show older-scanner notice");
  assertPageNoMatchV3(
    pdfHtml,
    /contradicted|Save preferences|#save-prefs|leak\.tracker\.example|fp\.tracker\.example|not exercised \(0 eligible input fields/i
  );
  assertPageMatchV3(pdfHtml, /The typing test: withheld \(recorded by an older or unrecognized scanner version\)\./);
  assert.ok(
    pdfHtml.includes("withheld because this visit was recorded by an older or unrecognized scanner version"),
    "PDF check coverage lines must name an older or unrecognized scanner version"
  );
  assertPageMatchV3(pdfHtml, /metrics\.shop\.example/);
  assertPageMatchV3(pdfHtml, /sgtm\.shop\.example/);

  // 4. Markdown
  const md = formatReportMarkdownV3(oldRep);
  assert.ok(md.includes(OLDER_SCANNER_WITHHELD_NOTICE_V3), "Markdown must show older-scanner notice");
  assertPageNoMatchV3(md, /contradicted|Save preferences|#save-prefs|leak\.tracker\.example|fp\.tracker\.example|not tested \(0 fields\)/i);
  assertPageMatchV3(
    md,
    /\| Typing test transmissions \/ CNAME cloaks \/ Elevated fingerprinting kinds \| Withheld \(older or unrecognized scanner version\) \/ 1 \/ Withheld \(older or unrecognized scanner version\) \|/
  );
  assertPageMatchV3(md, /\| Tracking \/ total requests \| \*\*1\*\* \/ 2 \|/);
  assertPageMatchV3(md, /metrics\.shop\.example/);
  assertPageMatchV3(md, /sgtm\.shop\.example/);

  // 5. SARIF
  const sarif = reportToSarifV3(oldRep);
  const sarifRuleIds = new Set(sarif.runs[0].results.map((r) => r.ruleId));
  assert.equal(sarifRuleIds.has("SBL-KEYSTROKE-EXFIL"), false, "SARIF must omit SBL-KEYSTROKE-EXFIL on pre-v3.1 report");
  assert.equal(sarifRuleIds.has("SBL-FINGERPRINTING"), false, "SARIF must omit SBL-FINGERPRINTING on pre-v3.1 report");
  assert.equal(sarifRuleIds.has("SBL-CNAME-CLOAK"), true, "SARIF keeps recomputed CNAME result");
  assert.equal(sarifRuleIds.has("SBL-SGTM-ENDPOINT"), true, "SARIF keeps recomputed sGTM result");
  const olderSarifNote = sarif.runs[0].results.find((r) => r.ruleId === "SBL-OLDER-SCANNER");
  assert.ok(olderSarifNote, "SARIF must emit SBL-OLDER-SCANNER note on pre-v3.1 report");
  assert.equal(olderSarifNote.level, "note");
  assert.equal(olderSarifNote.message.text, OLDER_SCANNER_WITHHELD_NOTICE_V3);

  // 6. Index hydration must not stamp current-rule FP/keystroke counts from pre-v3.1 reports
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(oldRep, { r2Key: reportBlobKeyV3(oldRep.reportId), visibility: "corpus" });
    const row = await store.getReportMeta(oldRep.reportId);
    assert.ok(row);
    assert.equal(row.fingerprintKindsCount, 0);
    assert.equal(row.keystrokeLeaksCount, 0);
    assert.equal(row.keystrokeFieldsTyped, 0);
    assert.equal(row.derivedCountsVersion, undefined);
  } finally {
    close();
  }

  // 7. Control: sbl-v3.1.0 report with identical findings DOES emit them and omits the older-scanner notice
  const currentRep = buildFixture(SCANNER_V3_VERSION);
  const currentPub = toPublicScanReportV3(currentRep);
  assert.equal(currentPub.leadArm.consent.verification.consistency, "contradicted");
  assert.equal(currentPub.leadArm.keystrokes.leaks.length, 1);
  assert.equal(currentPub.leadArm.fingerprinting.length, 1);
  assert.equal(currentPub.highlights.some((h) => h.id === "older-scanner-withheld"), false);
  const currentSarifRules = new Set(reportToSarifV3(currentRep).runs[0].results.map((r) => r.ruleId));
  assert.equal(currentSarifRules.has("SBL-KEYSTROKE-EXFIL"), true);
  assert.equal(currentSarifRules.has("SBL-FINGERPRINTING"), true);
  assert.equal(currentSarifRules.has("SBL-OLDER-SCANNER"), false);
});

function makeCnameCloakFixtureV3(targetDomain: string, entityName: string, category: "other" | "analytics"): CnameCloakV3 {
  return {
    host: "metrics.shop.example",
    cnameChain: [targetDomain],
    targetDomain,
    entity: {
      entity: entityName,
      parentOrg: entityName,
      category,
      region: "GLOBAL",
      confidence: "cname-uncloaked" as const,
      matchedDomain: targetDomain
    },
    shieldsMatched: true,
    requestCount: 2
  };
}

test("L1: a CNAME cloak whose target only a filter list knows is not an added entity when the lists change or the engine is missing", () => {
  assert.equal(lookupEntityV3("collect.listonly.example"), null, "fixture target must not be in the curated catalog");
  assert.ok(lookupEntityV3("shop.eulerian.net"), "control target must be in the curated catalog");

  const buildPair = (cloak: ReturnType<typeof makeCnameCloakFixtureV3>, currentDigest: string) => {
    const previous = makeSyntheticReportV3({ reportId: "20261201-a1000000000000000000000000000001" });
    const current = makeSyntheticReportV3({ reportId: "20261202-a1000000000000000000000000000002", scannedAt: "2026-12-02T13:00:00.000Z" });
    current.provenance.engineVersions.filterListsDigest = currentDigest;
    current.leadArm.cnameCloaks = [cloak];
    return { previous, current };
  };

  const listOnly = makeCnameCloakFixtureV3("collect.listonly.example", "listonly.example", "other");

  // List change: the list-only cloak must not enter the entity sets.
  const changed = buildPair(listOnly, "b".repeat(64));
  const changedDiff = diffScanReportsV3(changed.previous, changed.current);
  assert.equal(changedDiff.comparability.families.entities.status, "comparable");
  assert.deepEqual(changedDiff.entitiesAdded, []);
  assert.equal(changedDiff.regressions.some((r) => r.kind === "new-tracking-entities"), false);
  assert.deepEqual(
    evaluateFailOnRulesV3(changed.current, changedDiff, ["new-entities"]).map((v) => v.kind),
    []
  );

  // Engine missing in the current visit: same result.
  const engineMissing = buildPair(listOnly, "a".repeat(64));
  engineMissing.current.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const engineDiff = diffScanReportsV3(engineMissing.previous, engineMissing.current);
  assert.deepEqual(engineDiff.entitiesAdded, []);

  // Control: equal list digests and a loaded engine report the list-only cloak.
  const same = buildPair(listOnly, "a".repeat(64));
  const sameDiff = diffScanReportsV3(same.previous, same.current);
  assert.deepEqual(sameDiff.entitiesAdded, ["listonly.example"]);
  assert.equal(sameDiff.regressions.some((r) => r.kind === "new-tracking-entities"), true);
  assert.deepEqual(
    evaluateFailOnRulesV3(same.current, sameDiff, ["new-entities"]).map((v) => v.kind),
    ["policy-violation"]
  );

  // A cloak whose target the curated catalog knows is still reported across a list change.
  const curated = buildPair(makeCnameCloakFixtureV3("shop.eulerian.net", "Eulerian", "analytics"), "b".repeat(64));
  const curatedDiff = diffScanReportsV3(curated.previous, curated.current);
  assert.deepEqual(curatedDiff.entitiesAdded, ["Eulerian"]);
  assert.equal(curatedDiff.regressions.some((r) => r.kind === "new-tracking-entities"), true);
  assert.deepEqual(
    evaluateFailOnRulesV3(curated.current, curatedDiff, ["new-entities"]).map((v) => v.kind),
    ["policy-violation"]
  );
});

test("L2: the filter-list comparability note appears only when the entities family is comparable", () => {
  const previous = makeSyntheticReportV3({ reportId: "20261201-a2000000000000000000000000000001" });
  const current = makeSyntheticReportV3({ reportId: "20261202-a2000000000000000000000000000002", scannedAt: "2026-12-02T13:00:00.000Z" });
  current.provenance.engineVersions.filterListsDigest = "b".repeat(64);

  const listsOnly = diffScanReportsV3(previous, current);
  assert.equal(listsOnly.comparability.families.entities.status, "comparable");
  assert.equal(listsOnly.comparability.notes.filter((n) => /still compared/.test(n)).length, 1);

  current.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 4 };
  const partialNetwork = diffScanReportsV3(previous, current);
  assert.equal(partialNetwork.comparability.families.entities.status, "insufficient-evidence");
  assert.deepEqual(partialNetwork.comparability.notes.filter((n) => /still compared/.test(n)), []);

  const scrollPrev = makeSyntheticReportV3({ reportId: "20261201-a2000000000000000000000000000003" });
  scrollPrev.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const scrollCurr = makeSyntheticReportV3({ reportId: "20261202-a2000000000000000000000000000004", scannedAt: "2026-12-02T13:00:00.000Z" });
  scrollCurr.leadArm.conditions = { ...scrollCurr.leadArm.conditions, scrollCheck: false };
  const scrollMismatch = diffScanReportsV3(scrollPrev, scrollCurr);
  assert.equal(scrollMismatch.comparability.families.entities.status, "insufficient-evidence");
  assert.deepEqual(scrollMismatch.comparability.notes.filter((n) => /still compared/.test(n)), []);
});

function chipTextV3(html: string, label: string): string | null {
  const start = html.indexOf(`${label}:`);
  if (start < 0) return null;
  const end = html.indexOf("</span>", start);
  return html.slice(start, end < 0 ? undefined : end);
}

function makeNoClickConsentReportV3(reportId: string): ScanReportV3 {
  const report = makeSyntheticReportV3({ reportId });
  report.leadArm.conditions.consentMode = "reject-all";
  report.leadArm.probes.consent = { status: "complete" };
  report.leadArm.consent = {
    mode: "reject-all",
    banner: { detected: true, cmp: "OneTrust", hasFirstLayerAccept: true, hasFirstLayerReject: false, hasSettingsEntry: true },
    interaction: { attempted: true, clicked: false, layer: null },
    verification: {
      tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
      gpp: { present: false, applicableSections: [], state: "unavailable" },
      usp: { present: false, optOutSale: null },
      googleConsentMode: [],
      cmpCookies: [],
      consistency: "unavailable"
    }
  };
  return report;
}

test("L3: a consent-mode visit with no click prints no click-time sentence, a baseline-only missing click time blocks the consent family, and the stored reason is a closed set", () => {
  const CLICK_TIME = "click time could not be read";
  const noClick = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000001");
  assert.deepEqual(validateScanReportV3(noClick), []);

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: noClick,
    initialTab: "privacy-signals"
  });
  const verificationChip = chipTextV3(pageHtml, "Verification");
  assert.ok(verificationChip);
  assert.equal(verificationChip.includes("no activation of the Reject All control"), true, verificationChip);
  assert.equal(pageHtml.includes(CLICK_TIME), false, "page must not print the click-time sentence when no control was clicked");
  assert.equal(renderReportV3PrintHtml(noClick).includes(CLICK_TIME), false, "PDF must not print the click-time sentence");
  assert.equal(formatReportMarkdownV3(noClick).includes(CLICK_TIME), false, "Markdown must not print the click-time sentence");

  // A stored reason alone never makes the sentence print: the visit must be a consent-mode visit with a click.
  const reasonNoClick = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000006");
  reasonNoClick.leadArm.consent.verification.reason = "consent-click-time-unavailable";
  assert.equal(isConsentClickTimeUnavailableV3(reasonNoClick.leadArm.consent), false, "no click: the click-time check must be false");
  const reasonObserve = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000007");
  reasonObserve.leadArm.consent.mode = "observe";
  reasonObserve.leadArm.consent.interaction = { attempted: false, clicked: true, layer: 1 };
  reasonObserve.leadArm.consent.verification.reason = "consent-click-time-unavailable";
  assert.equal(isConsentClickTimeUnavailableV3(reasonObserve.leadArm.consent), false, "observe mode: the click-time check must be false");
  const reasonClicked = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000008");
  reasonClicked.leadArm.consent.interaction = { attempted: true, clicked: true, layer: 1 };
  reasonClicked.leadArm.consent.verification.reason = "consent-click-time-unavailable";
  assert.equal(isConsentClickTimeUnavailableV3(reasonClicked.leadArm.consent), true, "a clicked consent-mode visit with the reason must be true");

  // Only the baseline visit lacks its click time.
  const baseline = makeNoClickConsentReportV3("20261201-a3000000000000000000000000000002");
  baseline.leadArm.consent.interaction = { attempted: true, clicked: true, layer: 1 };
  baseline.leadArm.consent.verification.reason = "consent-click-time-unavailable";
  const current = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000003");
  current.scannedAt = "2026-12-02T13:00:00.000Z";
  current.leadArm.consent.interaction = { attempted: true, clicked: true, layer: 1, clickedAtMs: 400 };
  current.leadArm.consent.verification.consistency = "verified";
  const diff = diffScanReportsV3(baseline, current);
  assert.equal(diff.comparability.families.consent.status, "insufficient-evidence");
  assert.deepEqual(diff.comparability.families.consent.reasons, [
    "Insufficient evidence for consent controls: the choice could not be verified in the baseline visit because the click time could not be read."
  ]);

  // The stored reason accepts only the two values the product writes (with
  // "recorded-by-older-scanner" permitted only on pre-v3.1 scanner versions).
  for (const [reason, scannerVersion] of [
    ["consent-click-time-unavailable", SCANNER_V3_VERSION],
    ["recorded-by-older-scanner", "sbl-v3.0.0"]
  ] as const) {
    const ok = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000004");
    ok.provenance.scannerVersion = scannerVersion;
    ok.leadArm.consent.verification.reason = reason;
    assert.deepEqual(validateScanReportV3(ok), [], reason);
  }
  for (const reason of [42, "other"] as unknown[]) {
    const bad = makeNoClickConsentReportV3("20261202-a3000000000000000000000000000005");
    (bad.leadArm.consent.verification as Record<string, unknown>).reason = reason;
    assert.equal(validateScanReportV3(bad).length > 0, true, `reason ${String(reason)} must fail validation`);
  }
});

test("L4: comparing passive sbl-v3.0.0 visits withholds typing, fingerprinting and consent but preserves network changes", () => {
  const OLDER_DIFF_REASON =
    "Insufficient evidence: at least one visit was recorded by an older or unrecognized scanner version, whose typing test, fingerprinting and consent rules have since changed.";
  const buildOlderPair = (withThirdPartyChange: boolean) => {
    const previous = makeSyntheticReportV3({ reportId: "20261101-a4000000000000000000000000000001", scannedAt: "2026-11-01T12:00:00.000Z" });
    const current = makeSyntheticReportV3({ reportId: "20261102-a4000000000000000000000000000002", scannedAt: "2026-11-02T13:00:00.000Z" });
    for (const r of [previous, current]) {
      r.provenance.scannerVersion = "sbl-v3.0.0";
      r.provenance.buildCommit = "a".repeat(40);
    }
    current.leadArm.fingerprinting = [
      { kind: "canvas", count: 3, realms: ["main"], apis: ["canvas.toDataURL"], scriptDomains: ["fp.tracker.example"], evidence: {} }
    ];
    current.leadArm.summary.fingerprintKindsCount = 1;
    current.leadArm.keystrokes.leaks = [
      {
        domain: "leak.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        transport: "http-body",
        encoding: "raw",
        phase: "active-input"
      }
    ];
    current.leadArm.summary.keystrokeLeaksCount = 1;
    if (withThirdPartyChange) {
      current.leadArm.summary.thirdPartyDomains = previous.leadArm.summary.thirdPartyDomains + 6;
    }
    return { previous, current };
  };

  const { previous, current } = buildOlderPair(false);
  const diff = diffScanReportsV3(previous, current);
  for (const family of ["keystrokes", "fingerprinting", "consent"] as const) {
    assert.equal(diff.comparability.families[family].status, "insufficient-evidence", family);
    assert.deepEqual(diff.comparability.families[family].reasons, [OLDER_DIFF_REASON], family);
  }
  assert.equal(diff.comparability.families.network.status, "comparable");
  assert.deepEqual(diff.regressions.map((r) => r.kind), []);
  assert.deepEqual(diff.improvements, []);

  const markdownRows = formatDiffMarkdownV3(diff)
    .split("\n")
    .filter((line) => line.startsWith("| Typing test transmissions |"));
  assert.deepEqual(markdownRows, ["| Typing test transmissions | Not comparable |"]);

  const regressionViolations = evaluateFailOnRulesV3(current, diff, ["regressions"]);
  assert.equal(regressionViolations.some((v) => v.kind === "policy-violation"), false);
  assert.equal(
    diffToSarifV3(diff).runs[0].results.some((r) => r.ruleId === "SBL-REGRESSION"),
    false
  );

  // The same older pair with a third-party domain change still reports the network regression.
  const withNetwork = buildOlderPair(true);
  const networkDiff = diffScanReportsV3(withNetwork.previous, withNetwork.current);
  assert.deepEqual(networkDiff.regressions.map((r) => r.kind), ["third-party-domain-spike"]);

  // The same passive pair recorded by the current scanner reports the three families.
  const control = buildOlderPair(false);
  control.previous.provenance.scannerVersion = SCANNER_V3_VERSION;
  control.current.provenance.scannerVersion = SCANNER_V3_VERSION;
  const controlDiff = diffScanReportsV3(control.previous, control.current);
  assert.deepEqual(controlDiff.regressions.map((r) => r.kind).sort(), ["new-fingerprint-signal", "new-keystroke-leak"]);
});

test("L5: typing test counts from rows indexed before the current derived-counts version render no chip, line or filter match", async () => {
  const oldRow = makeIndexedRowV3({
    reportId: "20261119-a5000000000000000000000000000001",
    canonicalDomain: "oldks.example",
    finalUrl: "https://oldks.example/",
    keystrokeLeaksCount: 2,
    derivedCountsVersion: undefined
  });
  const newRow = makeIndexedRowV3({
    reportId: "20261126-a5000000000000000000000000000002",
    canonicalDomain: "newks.example",
    finalUrl: "https://newks.example/",
    keystrokeLeaksCount: 2
  });
  const CHIP = "2 typing test";

  for (const [file, name] of [
    ["app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3"],
    ["app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection"]
  ] as const) {
    const oldHtml = renderTsxComponent(file, name, { initialItems: [oldRow] });
    assert.equal(oldHtml.includes(CHIP), false, `${name} must not render a typing test chip for an older row`);
    const newHtml = renderTsxComponent(file, name, { initialItems: [newRow] });
    assert.equal(newHtml.includes(CHIP), true, `${name} control: a current row renders its typing test chip`);
  }

  const renderSiteLine = async (snapshot: typeof oldRow) => {
    const sitePageMod = loadTsxModule<{
      default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
    }>("app/sites/[domain]/page.tsx", {
      "@/lib/corpus-overview": {
        entryEligibleForCorpusRollups: () => false,
        loadCorpusOverview: async () => ({
          entries: [
            {
              id: "2026-11-20-example-com",
              siteKey: "example.com",
              domain: "example.com",
              requestedUrl: "https://example.com/",
              scannedAt: snapshot.scannedAt,
              headline: "Contacted 4 third-party domains.",
              device: "desktop",
              thirdPartyRequests: 5,
              trackerRequests: 2,
              thirdPartyCookies: 1,
              requestEvidenceComplete: true,
              cookieEvidenceComplete: true,
              capped: false,
              runOutcome: "complete",
              consentMode: "passive",
              gpc: false,
              shieldsMode: "none",
              reportKind: "corpus",
              corpusCohort: { id: "v2-r2" },
              sinceLastScan: null
            }
          ]
        })
      },
      "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
      "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
      "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => snapshot }
    });
    const html = renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
    const start = html.indexOf("Measured ");
    assert.ok(start >= 0, "site page must render the deep snapshot line");
    return html.slice(start, html.indexOf("</p>", start));
  };
  assert.equal((await renderSiteLine(oldRow)).includes("typing test transmission"), false);
  assert.equal((await renderSiteLine(newRow)).includes("2 typing test transmissions"), true);

  // D1 filter: an older row with a stored count is left out.
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    const { D1ReportIndexStoreV3 } = await import("./v3/storage/report-index");
    const store = new D1ReportIndexStoreV3({
      exec: (sql: string) => { sqlite.exec(sql); },
      run: (sql: string, params: readonly unknown[] = []) => {
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await store.init();
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, keystroke_leaks_count, keystroke_fields_typed,
      network_probe_status, cookies_probe_status, adblock_lists_probe_status, r2_key, report_digest
    ) VALUES (
      '20261119-a5000000000000000000000000000001', 'oldks.example', 'https://oldks.example/',
      '2026-11-19T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 10, 4, 6, 3, 2, 1,
      'complete', 'complete', 'complete',
      'v3/reports/20261119-a5000000000000000000000000000001.json', '${"d".repeat(64)}'
    )`);
    const leakReport = makeSyntheticReportV3({
      reportId: "20261126-a5000000000000000000000000000002",
      canonicalDomain: "newks.example",
      finalUrl: "https://newks.example/"
    });
    leakReport.leadArm.keystrokes.leaks = [
      {
        domain: "leak.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        transport: "http-body",
        encoding: "raw",
        phase: "active-input"
      }
    ];
    leakReport.leadArm.summary = buildArmSummaryV3(leakReport.leadArm);
    await store.indexReport(leakReport, { r2Key: reportBlobKeyV3(leakReport.reportId), visibility: "corpus" });
    const filtered = await store.queryCorpus({ hasKeystrokeLeaks: true });
    assert.deepEqual(filtered.items.map((r) => r.canonicalDomain), ["newks.example"]);
  } finally {
    sqlite.close();
  }

  // Static snapshot filter: same rule.
  const snapshotFiltered = filterStaticCorpusSnapshotV3(
    { schemaVersion: 1 as const, generatedAt: "2026-11-27T00:00:00.000Z", stats: undefined as never, items: [oldRow, newRow] },
    { q: "", entity: "", parentOrg: "", sort: "newest", hasKeystrokes: true, hasCname: false, hasSgtm: false, hasFp: false }
  );
  assert.deepEqual(snapshotFiltered.map((r) => r.canonicalDomain), ["newks.example"]);
});

test("L6: an older report relabels only the arms the scanner labels by consent", () => {
  const rejectLead = makeSyntheticArmV3({
    armId: "baseline",
    label: "Consent: Reject All",
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "reject-all",
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: true
    }
  });
  const shieldsArm = makeSyntheticArmV3({
    armId: "shields-standard",
    label: "Brave Shields (Standard)",
    conditions: { ...rejectLead.conditions, shieldsMode: "standard", policyCheck: false }
  });
  const gpcArm = makeSyntheticArmV3({
    armId: "gpc-enabled",
    label: "Global Privacy Control (Sec-GPC: 1)",
    conditions: { ...rejectLead.conditions, gpcEnabled: true, policyCheck: false }
  });
  const acceptArm = makeSyntheticArmV3({
    armId: "consent-accept",
    label: "Consent: Accept All",
    conditions: { ...rejectLead.conditions, consentMode: "accept-all", policyCheck: false }
  });
  const report = makeSyntheticReportV3({
    reportId: "20261101-a6000000000000000000000000000001",
    leadArm: rejectLead,
    comparisonArms: [shieldsArm, gpcArm, acceptArm]
  });
  report.provenance.scannerVersion = "sbl-v3.0.0";

  const pub = toPublicScanReportV3(report);
  assert.equal(pub.leadArm.label, "Consent: Reject All requested");
  assert.deepEqual(
    pub.comparisonArms.map((arm) => [arm.armId, arm.label]),
    [
      ["shields-standard", "Brave Shields (Standard)"],
      ["gpc-enabled", "Global Privacy Control (Sec-GPC: 1)"],
      ["consent-accept", "Consent: Accept All requested"]
    ]
  );
});

function comparisonCardReasonV3(html: string, label: string): string | null {
  const start = html.indexOf(`<strong>${label}</strong>`);
  if (start < 0) return null;
  const end = html.indexOf("</button>", start);
  const card = html.slice(start, end < 0 ? undefined : end);
  const reasonStart = card.indexOf("Not compared (");
  if (reasonStart < 0) return null;
  return card.slice(reasonStart, card.indexOf("</span>", reasonStart));
}

test("L7: a comparison card names why it was not compared from both arms", () => {
  const conditions = makeSyntheticArmV3().conditions;
  const gpcArm = (overrides: Partial<ScanArmV3> = {}) =>
    makeSyntheticArmV3({
      armId: "gpc-enabled",
      label: "Global Privacy Control (Sec-GPC: 1)",
      ...overrides,
      conditions: { ...conditions, gpcEnabled: true, policyCheck: false, ...(overrides.conditions ?? {}) }
    });
  const renderCard = (report: ScanReportV3, label: string) =>
    comparisonCardReasonV3(
      renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab: "requests" }),
      label
    );

  // (1) A failed lead arm with a clean variant names the lead's load outcome.
  const failedLead = makeSyntheticReportV3({
    reportId: "20261202-a7000000000000000000000000000001",
    leadArm: makeSyntheticArmV3({ loadOutcome: "navigation-error", httpStatus: null }),
    comparisonArms: [gpcArm()]
  });
  assert.equal(
    renderCard(failedLead, "Global Privacy Control (Sec-GPC: 1)"),
    `Not compared (${formatLoadOutcomeV3("navigation-error")})`
  );

  // (2) An older report where an arm is a consent arm.
  const olderConsent = makeSyntheticReportV3({
    reportId: "20261101-a7000000000000000000000000000002",
    comparisonArms: [
      makeSyntheticArmV3({
        armId: "consent-accept",
        label: "Consent: Accept All",
        conditions: { ...conditions, consentMode: "accept-all", policyCheck: false }
      })
    ]
  });
  olderConsent.comparisonArms[0].consent = {
    ...olderConsent.comparisonArms[0].consent,
    mode: "accept-all",
    interaction: { attempted: true, clicked: true, layer: 1, clickedAtMs: 300 }
  };
  olderConsent.provenance.scannerVersion = "sbl-v3.0.0";
  assert.equal(renderCard(olderConsent, "Consent: Accept All requested"), "Not compared (older or unrecognized scanner version)");

  // (3) A consent-mode lead with no control clicked, and a variant that clicked.
  const rejectConditions = { ...conditions, consentMode: "reject-all" as const };
  const noClickLead = makeSyntheticArmV3({ conditions: rejectConditions });
  noClickLead.consent = { ...noClickLead.consent, mode: "reject-all", interaction: { attempted: true, clicked: false, layer: null } };
  const clickedGpc = gpcArm({ conditions: rejectConditions });
  clickedGpc.consent = {
    ...clickedGpc.consent,
    mode: "reject-all",
    interaction: { attempted: true, clicked: true, layer: 1, clickedAtMs: 300 }
  };
  const noClick = makeSyntheticReportV3({
    reportId: "20261202-a7000000000000000000000000000003",
    leadArm: noClickLead,
    comparisonArms: [clickedGpc]
  });
  assert.equal(renderCard(noClick, "Global Privacy Control (Sec-GPC: 1)"), "Not compared (no control clicked)");

  // (4) An older observe-only report whose variant capture was incomplete.
  const olderPartial = makeSyntheticReportV3({
    reportId: "20261101-a7000000000000000000000000000004",
    comparisonArms: [gpcArm({ probes: makeCompleteProbesV3({ network: { status: "partial", reason: "request-cap-reached", omittedCount: 3 } }) })]
  });
  olderPartial.provenance.scannerVersion = "sbl-v3.0.0";
  assert.equal(renderCard(olderPartial, "Global Privacy Control (Sec-GPC: 1)"), "Not compared (incomplete capture)");

  // (4) A current report whose lead capture was incomplete.
  const partialLead = makeSyntheticReportV3({
    reportId: "20261202-a7000000000000000000000000000005",
    leadArm: makeSyntheticArmV3({ probes: makeCompleteProbesV3({ network: { status: "partial", reason: "request-cap-reached", omittedCount: 3 } }) }),
    comparisonArms: [gpcArm()]
  });
  assert.equal(renderCard(partialLead, "Global Privacy Control (Sec-GPC: 1)"), "Not compared (incomplete capture)");

  // (1) A failed variant names its own load outcome.
  const failedVariant = makeSyntheticReportV3({
    reportId: "20261202-a7000000000000000000000000000006",
    comparisonArms: [gpcArm({ loadOutcome: "timeout" })]
  });
  assert.equal(
    renderCard(failedVariant, "Global Privacy Control (Sec-GPC: 1)"),
    `Not compared (${formatLoadOutcomeV3("timeout")})`
  );
});

function textAfterV3(html: string, marker: string, endMarker: string): string | null {
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const from = start + marker.length;
  const end = html.indexOf(endMarker, from);
  return html.slice(from, end < 0 ? undefined : end);
}

test("L8: a consent check cut by a late arm deadline names the time limit on the page, PDF and Markdown", () => {
  const buildReport = (consentProbe: ScanArmV3["probes"]["consent"], loadOutcome: ScanArmV3["loadOutcome"]) => {
    const report = makeSyntheticReportV3({ reportId: "20261202-a8000000000000000000000000000001" });
    report.leadArm.loadOutcome = loadOutcome;
    report.leadArm.probes = makeCompleteProbesV3(
      loadOutcome === "timeout"
        ? Object.fromEntries(
            Object.keys(makeCompleteProbesV3()).map((name) => [name, { status: "partial", reason: "arm-deadline-exceeded" }])
          )
        : {}
    );
    report.leadArm.probes.consent = consentProbe;
    report.leadArm.consent.banner = {
      detected: false,
      cmp: null,
      hasFirstLayerAccept: false,
      hasFirstLayerReject: false,
      hasSettingsEntry: false
    };
    return report;
  };
  const read = (report: ScanReportV3) => {
    const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report,
      initialTab: "privacy-signals"
    });
    const pdf = renderReportV3PrintHtml(report);
    const md = formatReportMarkdownV3(report);
    return {
      kpiValueLast: (() => {
        const before = page.slice(0, page.indexOf('<div class="kpiLabel">Consent Controls</div>'));
        return before.slice(before.lastIndexOf('<div class="kpiValue">') + '<div class="kpiValue">'.length, before.lastIndexOf("</div>"));
      })(),
      kpiSub: textAfterV3(page, '<div class="kpiLabel">Consent Controls</div><div class="kpiSub">', "</div>"),
      acceptChip: chipTextV3(page, "Accept control"),
      pdfCard: (() => {
        const before = pdf.slice(0, pdf.indexOf('<div class="lbl">Consent Controls</div>'));
        return before.slice(before.lastIndexOf('<div class="val">') + '<div class="val">'.length, before.lastIndexOf("</div>"));
      })(),
      pdfLine: textAfterV3(pdf, "Consent controls", "<"),
      mdRow: md.split("\n").find((line) => line.startsWith("| Consent controls |")) ?? null
    };
  };

  const deadline = read(buildReport({ status: "partial", reason: "arm-deadline-exceeded" }, "timeout"));
  assert.equal(deadline.kpiValueLast, "Incomplete");
  assert.equal(deadline.kpiSub, "The visit reached its time limit before finishing");
  assert.equal(deadline.acceptChip, "Accept control: The visit reached its time limit before finishing");
  assert.equal(deadline.pdfCard, "Incomplete");
  assert.equal(deadline.pdfLine, ": the visit reached its time limit before finishing.");
  assert.equal(deadline.mdRow, "| Consent controls | The visit reached its time limit before finishing |");

  // A partial consent check for another reason still reads "did not finish".
  const otherPartial = read(buildReport({ status: "partial", reason: "consent-probe-error" }, "timeout"));
  assert.equal(otherPartial.kpiSub, "Consent check did not finish");
  assert.equal(otherPartial.acceptChip, "Accept control: Check did not finish");
  assert.equal(otherPartial.pdfLine, ": the consent check did not finish during this visit.");
  assert.equal(otherPartial.mdRow, "| Consent controls | Check did not finish |");

  // A consent check that did not run still says so.
  const skipped = read(buildReport({ status: "skipped", reason: "arm-deadline-exceeded" }, "timeout"));
  assert.equal(skipped.kpiValueLast, "Not run");
  assert.equal(skipped.kpiSub, "Consent check did not run");
  assert.equal(skipped.pdfCard, "Not run");
  assert.equal(skipped.mdRow, "| Consent controls | Check did not run |");
});

test("L9: the selected Shields visit distinguishes a blocked attempt from no recorded requests", () => {
  // Reduced from the Creative Commons Shields Standard visit of 2026-12-17.
  const leadArm = makeSyntheticArmV3();
  const [doc, request] = leadArm.network;
  const blocked = {
    ...request, id: 3, url: "https://www.googletagmanager.com/gtag/js", domain: "www.googletagmanager.com",
    registrableDomain: "googletagmanager.com", method: "GET", resourceType: "script", entity: null,
    status: null, durationMs: null, protocol: null,
    shields: { ...request.shields, blocked: true, rule: "||googletagmanager.com^" }
  };
  const variant = makeSyntheticArmV3({
    armId: "shields-standard", conditions: { ...leadArm.conditions, shieldsMode: "standard" }, network: [doc, blocked]
  });
  const report = makeSyntheticReportV3({ leadArm, comparisonArms: [variant] });
  const original = JSON.stringify(report);
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report, initialArmId: variant.armId
  });
  assertPageMatchV3(html, /googletagmanager\.com\/gtag\/js[\s\S]*Blocked/);
  assertPageNoMatchV3(html, /No third-party HTTP requests recorded/);
  const emptyState = textAfterV3(html, "What started the requests?", "</section>");
  assert.ok(emptyState);
  assert.match(emptyState, /Shields blocked all recorded third-party HTTP requests/);
  assert.equal(variant.summary.thirdPartyDomains, 0);
  assert.equal(variant.summary.totalRequests, 1);
  assert.equal(JSON.stringify(report), original);
});

test("L10: the beacon identifier column is headed Contact-Data Fields on the page and PDF", () => {
  const report = makeSyntheticReportV3({ reportId: "20261202-aa000000000000000000000000000001" });
  report.leadArm.beacons = [
    {
      platform: "Meta Pixel",
      product: "Meta Pixel",
      format: "meta",
      endpointHost: "pixel.tracker.example",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      events: ["PageView"],
      scrollDepths: [],
      identifierCategories: ["date_of_birth", "gender", "external_id"],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    }
  ];
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab: "beacons" });
  const pdf = renderReportV3PrintHtml(report);
  for (const [surface, html] of [["page", page], ["PDF", pdf]] as const) {
    assert.equal(html.includes("<th>Contact-Data Fields</th>"), true, `${surface} must head the column Contact-Data Fields`);
    assert.equal(html.includes("Personal-Identifier"), false, `${surface} must not say Personal-Identifier`);
  }
});

test("L11: the Markdown summary row names what each of its three counts counts", () => {
  const md = formatReportMarkdownV3(makeSyntheticReportV3({ reportId: "20261202-ab000000000000000000000000000001" }));
  const row = md.split("\n").find((line) => line.includes(" / CNAME"));
  assert.ok(row);
  assert.equal(row.startsWith("| Typing test transmissions / CNAME cloaks / Elevated fingerprinting kinds | "), true, row);
});

test("L13: the older-scanner notice names what is not shown without claiming withheld labels or findings", () => {
  const NOTICE =
    "This visit was recorded by an older or unrecognized scanner version whose consent verification, typing test and fingerprinting rules have since changed, so results from those checks are not shown.";
  assert.equal(OLDER_SCANNER_WITHHELD_NOTICE_V3, NOTICE);

  const report = makeSyntheticReportV3({ reportId: "20261101-ac000000000000000000000000000001" });
  report.provenance.scannerVersion = "sbl-v3.0.0";
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assert.equal(page.includes(NOTICE), true, "page must print the notice");
  assert.equal(renderReportV3PrintHtml(report).includes(NOTICE), true, "PDF must print the notice");
  assert.equal(formatReportMarkdownV3(report).includes(NOTICE), true, "Markdown must print the notice");

  const highlight = toPublicScanReportV3(report).highlights.find((h) => h.id === "older-scanner-withheld");
  assert.equal(highlight?.title, "Recorded by an older or unrecognized scanner version");

  const sarif = reportToSarifV3(report);
  const rule = sarif.runs[0].tool.driver.rules?.find((r) => r.id === "SBL-OLDER-SCANNER");
  assert.equal(
    rule?.shortDescription?.text,
    "Report recorded by an older or unrecognized scanner version; results from rules changed since then are not shown"
  );
  // The rule text covers every version the rule fires on; the result names this report's withheld checks.
  assert.equal(rule?.fullDescription?.text, OLDER_SCANNER_RULE_DESCRIPTION_V3);
  assert.equal(sarif.runs[0].results.find((r) => r.ruleId === "SBL-OLDER-SCANNER")?.message.text, NOTICE);
});

function kpiSubForLabelV3(html: string, labelPattern: RegExp): string | null {
  const match = labelPattern.exec(html);
  if (!match) return null;
  return textAfterV3(html.slice(match.index), '<div class="kpiSub">', "</div>");
}

test("L14: the all-known corpus typing card counts every known-status site without claiming eligible inputs", () => {
  const stats: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 3,
    distinctSites: 3,
    knownNetworkStatusSites: 3,
    measuredNetworkSites: 3,
    knownKeystrokeStatusSites: 3,
    sitesWithKeystrokePartialCapture: 0,
    derivedCountsCurrentSites: 3,
    medianThirdPartyDomains: 4,
    sitesWithKeystrokeLeaks: 0,
    sitesWithKeystrokeProbeExercised: 1,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };
  const TYPING_LABEL = /<div class="kpiLabel">Sites with [Tt]yping [Tt]est [Tt]ransmissions<\/div>/;
  for (const [file, name] of [
    ["app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3"],
    ["app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection"]
  ] as const) {
    assert.equal(kpiSubForLabelV3(renderTsxComponent(file, name, { initialStats: stats }), TYPING_LABEL), "1 complete · 0 partial · 2 untested", name);
    const untested = renderTsxComponent(file, name, { initialStats: { ...stats, sitesWithKeystrokeProbeExercised: 0 } });
    assert.equal(kpiSubForLabelV3(untested, TYPING_LABEL), "0 complete · 0 partial · 3 untested", name);
  }
});

test("L15: the deep corpus intro names only the filters the section offers", () => {
  const html = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {});
  const intro = textAfterV3(html, "matching sites)</h2></div><p>", "</p>");
  assert.equal(
    intro,
    "Filter visits by corporate parent, vendor, same-site GA4, Meta, TikTok or Zaraz, tracking aliases (CNAME cloaking), typing test results or elevated fingerprinting or replay signals."
  );
  // Every named signal has a filter on the page, and no consent filter or sort exists.
  for (const control of ["Parent organization", "Vendor / entity", "Same-site GA4, Meta, TikTok or Zaraz", "CNAME cloaking", "Typing test transmissions", "Elevated fingerprinting or replay signals"]) {
    assert.equal(html.includes(control), true, control);
  }
  const controls = textAfterV3(html, "Search domain", "</section>") ?? "";
  assert.equal(/consent/i.test(controls.replace(/<[^>]*>/g, " ")), false, "no consent filter or sort is offered");
});

test("L16: the methodology page renders no em or en dash", () => {
  const html = renderTsxElement(
    React.createElement(loadTsxModule<{ default: () => React.ReactElement }>("app/methodology/page.tsx").default)
  );
  assert.equal(html.includes("never saved, shared, exported, or printed"), true);
  for (const dash of [String.fromCodePoint(0x2014), String.fromCodePoint(0x2013)]) {
    assert.equal(html.includes(dash), false, `methodology page must not render U+${dash.codePointAt(0)?.toString(16)}`);
  }
});

test("L17a: --fail-on keystrokes and fingerprinting on an sbl-v3.0.0 report give insufficient evidence, never a policy violation", () => {
  const report = makeSyntheticReportV3({ reportId: "20261101-ad000000000000000000000000000001" });
  report.provenance.scannerVersion = "sbl-v3.0.0";
  report.leadArm.keystrokes.leaks = [
    {
      domain: "leak.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      transport: "http-body",
      encoding: "raw",
      phase: "active-input"
    }
  ];
  report.leadArm.summary.keystrokeLeaksCount = 1;
  report.leadArm.fingerprinting = [
    { kind: "canvas", count: 3, realms: ["main"], apis: ["canvas.toDataURL"], scriptDomains: ["fp.tracker.example"], evidence: {} }
  ];
  report.leadArm.summary.fingerprintKindsCount = 1;
  const violations = evaluateFailOnRulesV3(report, null, ["keystrokes", "fingerprinting"]);
  assert.deepEqual(
    violations.map((v) => [v.rule, v.kind]),
    [
      ["keystrokes", "insufficient-evidence"],
      ["fingerprinting", "insufficient-evidence"]
    ]
  );
});

test("L17b: isPreV31ScannerVersionV3 over released, older, newer, empty, missing and unparseable versions", () => {
  const table: [string | undefined, boolean][] = [
    ["sbl-v3.0.0", true],
    ["sbl-v3.0.10", true],
    ["sbl-v3.1.0-rc.1", true],
    ["sbl-v3.1.0", false],
    ["sbl-v3.1.0+build", false],
    ["sbl-v3.10.0", false],
    ["sbl-v2.9.0", true],
    ["sbl-v4.0.0", false],
    ["", true],
    [undefined, true],
    ["scanner-build-1234", true]
  ];
  for (const [version, expected] of table) {
    assert.equal(isPreV31ScannerVersionV3(version), expected, `isPreV31ScannerVersionV3(${JSON.stringify(version)})`);
  }
  const missing = makeSyntheticReportV3({ reportId: "20261101-ae000000000000000000000000000001" });
  delete (missing.provenance as Partial<typeof missing.provenance>).scannerVersion;
  assert.equal(isPreV31ScannerVersionV3(missing.provenance.scannerVersion), true, "a report with no scannerVersion field");
});

test("history suppresses the cards if either visit ID matches a different capture time", () => {
  const previous = makeSyntheticReportV3({ reportId: "20261201-af000000000000000000000000000003", scannedAt: "2026-12-01T01:00:00.000Z" });
  const current = makeSyntheticReportV3({ reportId: "20261201-af000000000000000000000000000004", scannedAt: "2026-12-01T02:00:00.000Z" });
  const initialDiff = diffScanReportsV3(previous, current);
  for (const stale of [current, previous]) {
    const history = [current, previous].map(report => makeIndexedRowV3({
      reportId: report.reportId,
      scannedAt: report === stale ? "2026-12-01T01:30:00.000Z" : report.scannedAt
    }));
    const html = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
      domain: current.canonicalDomain, history, initialDiff
    });
    assertPageMatchV3(html, /does not match the selected snapshots/);
    assert.equal(kpiValueForLabelV3(html, "Change in third-party domains"), null);
  }
});

test("L17d: a diff with no cookies family reads Not comparable for cookies in Markdown and the history card", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261201-af000000000000000000000000000001", scannedAt: "2026-12-01T01:00:00.000Z" });
  const curr = makeSyntheticReportV3({ reportId: "20261201-af000000000000000000000000000002", scannedAt: "2026-12-01T02:00:00.000Z" });
  const diff = diffScanReportsV3(prev, curr);
  assert.equal(diff.comparability.families.network.status, "comparable");
  delete (diff.comparability.families as Partial<typeof diff.comparability.families>).cookies;

  assert.equal(diffMarkdownCellV3(formatDiffMarkdownV3(diff), "Cookies"), "Not comparable");
  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: prev.canonicalDomain,
    history: [
      makeIndexedRowV3({ reportId: curr.reportId, scannedAt: curr.scannedAt }),
      makeIndexedRowV3({ reportId: prev.reportId, scannedAt: prev.scannedAt })
    ],
    initialDiff: diff
  });
  assert.equal(kpiValueForLabelV3(historyHtml, "Change in cookies"), "Not comparable");
  assert.equal(kpiValueForLabelV3(historyHtml, "Change in third-party domains"), "no change");
});

test("L17e: a visit with no network rows keeps its stored tracking request count on the page and in the summary", () => {
  const report = makeSyntheticReportV3({ reportId: "20261202-b0000000000000000000000000000001" });
  report.leadArm.probes.adblockLists = { status: "complete" };
  report.leadArm.network = [];
  report.leadArm.summary = { ...report.leadArm.summary, trackingRequests: 3, totalRequests: 7 };
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assert.equal(kpiValueForLabelV3(page, "Requests classified as tracking"), "3 of 7");
  const md = formatReportMarkdownV3(report);
  assert.equal(md.split("\n").find((line) => line.startsWith("| Tracking / total requests |")), "| Tracking / total requests | **3** / 7 |");
});

test("L17f: the older public view does not carry the stored fingerprinting and typing test comparison deltas", () => {
  const older = makeLegacyStoredReportV3();
  older.provenance.scannerVersion = "sbl-v3.0.0";
  const [variant] = older.comparisonArms;
  variant.fingerprinting = [
    { kind: "canvas", count: 2, realms: ["main"], apis: ["canvas2d.toDataURL"], scriptDomains: [], evidence: {} },
    { kind: "audio", count: 1, realms: ["main"], apis: ["OfflineAudioContext.startRendering"], scriptDomains: [], evidence: {} }
  ];
  variant.keystrokes.leaks = [{
    domain: "tracker.example", registrableDomain: "tracker.example", thirdParty: true,
    transport: "http-body", encoding: "raw", phase: "active-input"
  }];
  variant.summary.fingerprintKindsCount = 2;
  variant.summary.keystrokeLeaksCount = 1;
  older.comparisons = older.comparisons.map((c) => ({ ...c, fingerprintKindsDelta: 2, keystrokeLeaksDelta: 1 }));
  const pub = toPublicScanReportV3(older);
  assert.deepEqual(
    pub.comparisons.map((c) => [c.fingerprintKindsDelta, c.keystrokeLeaksDelta]),
    [[null, null]]
  );
  // Control: a current report with complete exercised arms keeps them.
  const current = structuredClone(older);
  current.provenance.scannerVersion = SCANNER_V3_VERSION;
  current.leadArm.probes.fingerprinting = { status: "complete" };
  current.leadArm.probes.keystrokes = { status: "complete" };
  current.leadArm.keystrokes.fieldsTyped = 1;
  for (const arm of current.comparisonArms) {
    arm.probes.fingerprinting = { status: "complete" };
    arm.probes.keystrokes = { status: "complete" };
    arm.keystrokes.fieldsTyped = 1;
  }
  assert.deepEqual(
    toPublicScanReportV3(current).comparisons.map((c) => [c.fingerprintKindsDelta, c.keystrokeLeaksDelta]),
    [[2, 1]]
  );
});

test("L17g: a typed visit that timed out with complete network capture makes the corpus typing card a floor", async () => {
  const report = makeSyntheticReportV3({
    reportId: "20261202-b1000000000000000000000000000001",
    canonicalDomain: "timedout.example",
    finalUrl: "https://timedout.example/"
  });
  report.leadArm.loadOutcome = "timeout";
  report.leadArm.probes.network = { status: "complete" };
  report.leadArm.keystrokes.fieldsTyped = 1;
  report.leadArm.keystrokes.leaks = [
    {
      domain: "leak.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      transport: "http-body",
      encoding: "raw",
      phase: "active-input"
    }
  ];
  report.leadArm.summary = buildArmSummaryV3(report.leadArm);
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const stats = await store.getCorpusOverviewStats();
    assert.equal(stats.sitesWithKeystrokeLeaks, 1);
    assert.equal(stats.sitesWithKeystrokePartialCapture, 1);
    const html = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", { initialStats: stats });
    assert.equal(kpiValueForLabelV3(html, "Sites with Typing Test Transmissions"), "at least 1");
  } finally {
    close();
  }
});

test("L17h: the median counts complete network logs independently of scroll and page checks", () => {
  const stats: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 3,
    distinctSites: 3,
    knownNetworkStatusSites: 3,
    measuredNetworkSites: 2,
    knownKeystrokeStatusSites: 3,
    sitesWithKeystrokePartialCapture: 0,
    derivedCountsCurrentSites: 2,
    medianThirdPartyDomains: 5,
    sitesWithKeystrokeLeaks: 0,
    sitesWithKeystrokeProbeExercised: 1,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };
  const html = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", { initialStats: stats });
  assert.equal(kpiValueForLabelV3(html, "Median third-party domains"), "5");
  assert.equal(kpiSubForLabelV3(html, /<div class="kpiLabel">Median third-party domains<\/div>/), "2 of 3 sites loaded with complete network logs. The methodology also checks scrolling and page changes.");
});

test("older public view omits typing-test phase status and reason while keeping recorded network phase labels", () => {
  const older = makeSyntheticReportV3({ reportId: "20261203-c1000000000000000000000000000001" });
  older.provenance.scannerVersion = "sbl-v3.0.0";
  older.leadArm.phases = [
    { name: "passive-load", startedAtMs: 0, endedAtMs: 1_000, status: "completed" },
    { name: "consent-choice", startedAtMs: 1_000, endedAtMs: 1_500, status: "completed" },
    { name: "scroll-interaction", startedAtMs: 1_500, endedAtMs: 2_000, status: "completed" },
    {
      name: "active-input",
      startedAtMs: 2_000,
      endedAtMs: 2_100,
      status: "skipped",
      reason: "no-eligible-input-fields"
    },
    { name: "policy-check", startedAtMs: 2_100, endedAtMs: 2_500, status: "completed" }
  ];
  older.leadArm.network = [
    {
      ...older.leadArm.network[0],
      phase: "active-input"
    }
  ];

  const pub = toPublicScanReportV3(older);
  assert.equal(
    pub.leadArm.phases.some((p) => p.name === "active-input"),
    false,
    "older public view must omit active-input phase status/reason"
  );
  assert.equal(
    JSON.stringify(pub.leadArm.phases).includes("no-eligible-input-fields"),
    false,
    "older public view phases must not carry no-eligible-input-fields"
  );
  assert.equal(pub.leadArm.network[0].phase, "active-input", "network rows must keep their recorded phase label");

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report: older });
  assertPageMatchV3(pageHtml, /Phases: 4\/4 completed/);
  assertPageNoMatchV3(pageHtml, /no-eligible-input-fields/);
  // The waterfall keeps the phase's requests counted, with its status and timing withheld.
  assertPageMatchV3(pageHtml, /4\. Typing Test<\/strong> <span[^>]*>\(status withheld: older or unrecognized scanner version\)/);
  assertPageNoMatchV3(pageHtml, /4\. (?:Active Input Probe|Typing Test)<\/strong> <span[^>]*>\(\d+ms\)/);

  const pdfHtml = renderReportV3PrintHtml(older);
  assertPageNoMatchV3(pdfHtml, /no-eligible-input-fields/);
  assertPageNoMatchV3(pdfHtml, /4\. (?:Active Input Probe|Typing Test)/);
});

test("older public view strips beacon consentModeSignals and page prints none", () => {
  const older = makeSyntheticReportV3({ reportId: "20261203-c2000000000000000000000000000001" });
  older.provenance.scannerVersion = "sbl-v3.0.0";
  older.leadArm.beacons = [
    {
      platform: "Google Analytics 4",
      product: "GA4",
      format: "ga4-collect",
      endpointHost: "www.google-analytics.com",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      phases: ["passive-load"],
      events: ["page_view"],
      scrollDepths: [],
      consentModeSignals: [
        {
          gcs: "G111",
          adStorage: "granted",
          analyticsStorage: "granted",
          adUserData: "granted",
          adPersonalization: "granted",
          phase: "passive-load"
        }
      ],
      identifierCategories: [],
      requests: 1,
      complete: true
    }
  ];

  const pub = toPublicScanReportV3(older);
  assert.ok(
    pub.leadArm.beacons.every((b) => b.consentModeSignals.length === 0),
    "older public view must empty beacons[].consentModeSignals"
  );

  // The beacons tab prints each signal as "<gcs> (ad:<state>, an:<state>)".
  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: older,
    initialTab: "beacons"
  });
  assertPageMatchV3(pageHtml, /<strong>Google Analytics 4<\/strong>/, "the beacons tab must render the beacon row");
  assertPageNoMatchV3(pageHtml, /G111/);
  assertPageNoMatchV3(pageHtml, /\(ad:granted, an:granted\)/);

  // Control: current scanner preserves beacon consent-mode signals and the same tab prints them.
  const current = structuredClone(older);
  current.provenance.scannerVersion = SCANNER_V3_VERSION;
  assert.equal(toPublicScanReportV3(current).leadArm.beacons[0].consentModeSignals.length, 1);
  const currentHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: current,
    initialTab: "beacons"
  });
  assertPageMatchV3(currentHtml, /G111 \(ad:granted, an:granted\)/, "control: the beacons tab prints the signal format checked above");
});

test("validateScanReportV3 refuses recorded-by-older-scanner on current scanner versions and accepts it on pre-v3.1 reports", () => {
  const withProbeToken = makeSyntheticReportV3({ reportId: "20261203-c3000000000000000000000000000001" });
  withProbeToken.provenance.scannerVersion = SCANNER_V3_VERSION;
  withProbeToken.leadArm.probes.keystrokes = { status: "unavailable", reason: "recorded-by-older-scanner" };
  assert.ok(
    validateScanReportV3(withProbeToken).some((issue) => issue.includes("probes.keystrokes")),
    "current-version report with withheld probe token must fail validation"
  );

  const withVerificationToken = makeSyntheticReportV3({ reportId: "20261203-c3000000000000000000000000000002" });
  withVerificationToken.provenance.scannerVersion = SCANNER_V3_VERSION;
  withVerificationToken.leadArm.consent.verification.reason = "recorded-by-older-scanner";
  assert.ok(
    validateScanReportV3(withVerificationToken).some((issue) => issue.includes("consent.verification.reason")),
    "current-version report with withheld verification token must fail validation"
  );

  const olderWithBoth = structuredClone(withProbeToken);
  olderWithBoth.provenance.scannerVersion = "sbl-v3.0.0";
  olderWithBoth.leadArm.consent.verification.reason = "recorded-by-older-scanner";
  assert.deepEqual(validateScanReportV3(olderWithBoth), []);
});

test("corpus typing card says none seen when typing was partial despite complete network and ok load", async () => {
  const report = makeSyntheticReportV3({
    reportId: "20261203-c6000000000000000000000000000001",
    canonicalDomain: "partial-readback.example",
    finalUrl: "https://partial-readback.example/"
  });
  report.leadArm.loadOutcome = "ok";
  report.leadArm.probes.network = { status: "complete" };
  report.leadArm.probes.keystrokes = { status: "partial", reason: "input-readback-failed" };
  report.leadArm.keystrokes.fieldsTyped = 1;
  report.leadArm.keystrokes.leaks = [];
  report.leadArm.summary = buildArmSummaryV3(report.leadArm);

  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const stats = await store.getCorpusOverviewStats();
    assert.equal(stats.sitesWithKeystrokeLeaks, 0);
    assert.equal(stats.sitesWithKeystrokePartialCapture, 1, "partial typing test must count in sitesWithKeystrokePartialCapture");
    const html = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", { initialStats: stats });
    assert.equal(kpiValueForLabelV3(html, "Sites with Typing Test Transmissions"), "None seen");

    // Static snapshot missing partial-capture stat must degrade to Unknown, never a number.
    const snapshotWithoutStat: import("./v3/schema").CorpusOverviewStatsV3 = {
      ...stats,
      sitesWithKeystrokePartialCapture: undefined
    };
    const staticHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
      initialStats: snapshotWithoutStat
    });
    assert.equal(kpiValueForLabelV3(staticHtml, "Sites with Typing Test Transmissions"), "Unknown");
  } finally {
    close();
  }
});

test("list-change diff drops list-matched CNAME cloak whose catalog target is non-tracking cdn-infra", () => {
  const prev = makeSyntheticReportV3({
    reportId: "20261203-c7000000000000000000000000000001",
    scannedAt: "2026-12-03T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261203-c7000000000000000000000000000002",
    scannedAt: "2026-12-03T02:00:00.000Z"
  });
  prev.provenance.engineVersions.filterListsDigest = "lists-digest-old";
  curr.provenance.engineVersions.filterListsDigest = "lists-digest-new";
  curr.leadArm.cnameCloaks = [
    ...curr.leadArm.cnameCloaks,
    {
      host: "assets.shop.example",
      cnameChain: ["d123.cloudfront.net"],
      targetDomain: "cloudfront.net",
      entity: {
        entity: "Amazon CloudFront",
        parentOrg: "Amazon",
        category: "cdn-infra",
        region: "US",
        matchedDomain: "cloudfront.net",
        confidence: "cname-uncloaked"
      },
      shieldsMatched: true,
      requestCount: 2
    }
  ];

  const diff = diffScanReportsV3(prev, curr);
  assert.deepEqual(
    diff.entitiesAdded,
    [],
    "cdn-infra catalog cloak kept only by shieldsMatched must not appear as added entity on list change"
  );
});

test("diffScanReportsV3 marks entities insufficient-evidence and keeps the recorded entity lists when Shields-on lead arm sees a list change", () => {
  const prev = makeSyntheticReportV3({
    reportId: "20261203-c8000000000000000000000000000001",
    scannedAt: "2026-12-03T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261203-c8000000000000000000000000000002",
    scannedAt: "2026-12-03T02:00:00.000Z"
  });
  prev.leadArm.conditions.shieldsMode = "standard";
  curr.leadArm.conditions.shieldsMode = "standard";
  prev.provenance.engineVersions.filterListsDigest = "a".repeat(64);
  curr.provenance.engineVersions.filterListsDigest = "b".repeat(64);

  const catalogReq = {
    ...prev.leadArm.network[0],
    url: "https://static.criteo.net/js/ld/ld.js",
    domain: "static.criteo.net",
    registrableDomain: "criteo.net",
    thirdParty: true,
    entity: {
      entity: "Criteo",
      parentOrg: "Criteo",
      category: "advertising" as const,
      region: "EU" as const,
      matchedDomain: "criteo.net",
      confidence: "curated" as const
    },
    shields: { ...prev.leadArm.network[0].shields, matched: false, shouldBlockStandard: false, shouldBlockAggressive: false, blocked: false }
  };
  prev.leadArm.network = [catalogReq];
  curr.leadArm.network = [
    {
      ...catalogReq,
      shields: { ...catalogReq.shields, matched: true, shouldBlockStandard: true, shouldBlockAggressive: true, blocked: true }
    }
  ];

  const diff = diffScanReportsV3(prev, curr);
  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.deepEqual(diff.entitiesRemoved, ["Criteo"], "Shields-on list change keeps the recorded entitiesRemoved; the comparability flag governs");
  assert.deepEqual(diff.entitiesAdded, []);
});

test("list-change diff with empty network list and list-only entity in topEntities is not comparable and no reader surface prints the added entity", () => {
  const prev = makeSyntheticReportV3({
    reportId: "20261203-c9000000000000000000000000000001",
    scannedAt: "2026-12-03T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261203-c9000000000000000000000000000002",
    scannedAt: "2026-12-03T02:00:00.000Z"
  });
  prev.provenance.engineVersions.filterListsDigest = "a".repeat(64);
  curr.provenance.engineVersions.filterListsDigest = "b".repeat(64);
  prev.leadArm.network = [];
  prev.leadArm.summary = { ...prev.leadArm.summary, topEntities: [] };
  curr.leadArm.network = [];
  curr.leadArm.summary = {
    ...curr.leadArm.summary,
    topEntities: [
      {
        entity: "listonly.example",
        parentOrg: "listonly.example",
        category: "other",
        requests: 2,
        domains: 1
      }
    ]
  };

  const diff = diffScanReportsV3(prev, curr);
  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.deepEqual(diff.entitiesAdded, ["listonly.example"], "the recorded list stays; the comparability flag governs");
  assert.doesNotMatch(formatDiffMarkdownV3(diff), /listonly\.example/, "Markdown must not print the list-only entity on list change");
  const violations = evaluateFailOnRulesV3(curr, diff, ["new-entities"]);
  assert.deepEqual(violations.map((v) => v.kind), ["insufficient-evidence"]);
  assert.doesNotMatch(violations[0].message, /listonly\.example/);
});

test("serializePublicSeedReportV3 produces a public-view fixed point and refuses secret patterns", () => {
  const raw = makeLegacyStoredReportV3();
  const { report, serialized } = serializePublicSeedReportV3(raw);
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(serialized.includes("darkPatternScore"), false, "serialized seed must drop legacy score fields");

  // Fixed point: projecting and redacting again produces identical bytes.
  const reprojected = redactScanReportV3(toPublicScanReportV3(JSON.parse(serialized) as ScanReportV3, "seed"));
  assert.equal(JSON.stringify(reprojected), serialized, "seed report bytes must be a public-view fixed point");

  // Redacts secret patterns inside beacon event strings before serialization.
  const secretToken = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const redactedBeaconInput = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000001" });
  redactedBeaconInput.leadArm.beacons = [
    {
      platform: "Custom",
      product: "Custom",
      format: "generic",
      endpointHost: "collect.example.test",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      phases: ["passive-load"],
      events: [secretToken],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 1,
      complete: true
    }
  ];
  const scrubbedSeed = serializePublicSeedReportV3(redactedBeaconInput);
  assert.deepEqual(scrubbedSeed.report.leadArm.beacons[0].events, ["[redacted-token]"]);
  assert.equal(scrubbedSeed.serialized.includes(secretToken), false);

  // Defense-in-depth: still refuses a report if a forbidden secret pattern
  // appears in a non-prose structural field.
  const leaky = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000002" });
  leaky.provenance.egressRegion = secretToken;
  assert.throws(() => serializePublicSeedReportV3(leaky), /forbidden secret pattern/i);
});

test("committed seed guard refuses duplicate manifest entries and manifest scannedAt or canonicalDomain mismatches", async (t) => {
  const scratchDir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-guard-"));
  t.after(async () => {
    await rm(scratchDir, { recursive: true, force: true });
  });
  await cp(path.join(process.cwd(), "public", "v3"), scratchDir, { recursive: true });
  const manifestPath = path.join(scratchDir, "manifest.json");
  const originalManifestText = await readFile(manifestPath, "utf8");
  const originalManifest = JSON.parse(originalManifestText) as {
    schemaVersion: number;
    generatedAt: string;
    reports: Array<Record<string, unknown>>;
  };

  // 1. Duplicating a manifest entry must be refused.
  const dupManifest = {
    ...originalManifest,
    reports: [...originalManifest.reports, { ...originalManifest.reports[0] }]
  };
  await writeFile(manifestPath, JSON.stringify(dupManifest, null, 2), "utf8");
  const dupProblems = await verifyCommittedSeedDirV3(scratchDir);
  assert.ok(
    dupProblems.some((p) => /duplicate/i.test(p)),
    `guard must refuse duplicate manifest entries, got ${JSON.stringify(dupProblems)}`
  );

  // 2. Mismatched scannedAt must be refused.
  const badScannedAtManifest = {
    ...originalManifest,
    reports: originalManifest.reports.map((entry, idx) =>
      idx === 0 ? { ...entry, scannedAt: "1999-01-01T00:00:00.000Z" } : entry
    )
  };
  await writeFile(manifestPath, JSON.stringify(badScannedAtManifest, null, 2), "utf8");
  const scannedAtProblems = await verifyCommittedSeedDirV3(scratchDir);
  assert.ok(
    scannedAtProblems.some((p) => /scannedAt/i.test(p)),
    `guard must refuse mismatched scannedAt, got ${JSON.stringify(scannedAtProblems)}`
  );

  // 3. Mismatched canonicalDomain must be refused.
  const badDomainManifest = {
    ...originalManifest,
    reports: originalManifest.reports.map((entry, idx) =>
      idx === 0 ? { ...entry, canonicalDomain: "other-domain.example" } : entry
    )
  };
  await writeFile(manifestPath, JSON.stringify(badDomainManifest, null, 2), "utf8");
  const domainProblems = await verifyCommittedSeedDirV3(scratchDir);
  assert.ok(
    domainProblems.some((p) => /canonicalDomain/i.test(p)),
    `guard must refuse mismatched canonicalDomain, got ${JSON.stringify(domainProblems)}`
  );

  // 4. A committed seed that diverges under toPublicScanReportV3 must be refused.
  const firstEntry = originalManifest.reports[0] as { reportId: string; file: string; sha256: string; bytes: number };
  const firstPath = path.join(scratchDir, firstEntry.file);
  const originalFirstText = await readFile(firstPath, "utf8");
  const driftedReport = JSON.parse(originalFirstText) as ScanReportV3;
  driftedReport.leadArm.summary.distinctParentOrgs += 99;
  const driftedText = JSON.stringify(driftedReport);
  await writeFile(firstPath, driftedText, "utf8");
  const driftedManifest = {
    ...originalManifest,
    reports: originalManifest.reports.map((entry, idx) =>
      idx === 0
        ? {
            ...entry,
            sha256: createHash("sha256").update(driftedText, "utf8").digest("hex"),
            bytes: Buffer.byteLength(driftedText, "utf8"),
            reportDigest: reportV3Digest(driftedReport)
          }
        : entry
    )
  };
  await writeFile(manifestPath, JSON.stringify(driftedManifest, null, 2), "utf8");
  const driftProblems = await verifyCommittedSeedDirV3(scratchDir);
  assert.ok(
    driftProblems.some((p) => /public-view fixed point/i.test(p)),
    `guard must refuse a committed seed mutated by toPublicScanReportV3, got ${JSON.stringify(driftProblems)}`
  );

  // Restore scratch files and confirm clean pass.
  await writeFile(firstPath, originalFirstText, "utf8");
  await writeFile(manifestPath, originalManifestText, "utf8");
  assert.deepEqual(await verifyCommittedSeedDirV3(scratchDir), []);
});

test("service worker counts explain the attribution limits of the recording scanner", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.network[0].fromServiceWorker = true;
  const view = (version: string) => {
    report.provenance.scannerVersion = version;
    return renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab: "cookies" });
  };
  assertPageMatchV3(view("sbl-v3.30.0"), /used the request address/);
  assertPageMatchV3(view("sbl-v3.31.0"), /waiting worker update could hide responses/);
  assertPageMatchV3(view("sbl-v3.32.0"), /missing or ambiguous attribution stay unassigned/);
});

test("ReportViewV3 capitalizes Not tested in the typing KPI card and privacy-signals tab", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.keystrokes.fieldsTyped = 0;
  report.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialTab: "privacy-signals"
  });
  assert.equal(kpiValueForLabelV3(html, "Typing test transmissions"), "Not tested");
  assert.equal(kpiValueForLabelV3(html, "Tracking aliases"), "0");
  assert.equal(kpiValueForLabelV3(html, "Elevated fingerprinting or replay signals"), "0");
  assertPageMatchV3(html, /Typing test transmissions \(Not tested\)/);
  assertPageNoMatchV3(html, /Typing test transmissions \(not tested\)/);
});

test("ReportViewV3 separates observe-only verification withholding from TCF and GPP state on older reports", () => {
  const observeOlder = makeSyntheticReportV3();
  observeOlder.provenance.scannerVersion = "sbl-v3.0.0";
  observeOlder.leadArm.consent.mode = "observe";
  const observeHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: observeOlder,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(
    observeHtml,
    /Verification: not checked \(observe-only visit\); TCF and GPP readings withheld \(older or unrecognized scanner version\)/
  );
  assertPageNoMatchV3(observeHtml, /\(TCF:|GPP:/);

  const rejectOlder = makeSyntheticReportV3();
  rejectOlder.provenance.scannerVersion = "sbl-v3.0.0";
  rejectOlder.leadArm.consent.mode = "reject-all";
  const rejectHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: rejectOlder,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(rejectHtml, /Verification: withheld \(older or unrecognized scanner version\)/);
});

test("readback-failed typing test prints could-not-finish form-fields wording on page and PDF", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.keystrokes.fieldsTyped = 0;
  report.leadArm.keystrokes.leaks = [];
  report.leadArm.summary.keystrokeLeaksCount = 0;
  report.leadArm.probes.keystrokes = { status: "skipped", reason: "input-readback-failed" };

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(
    pageHtml,
    /The typing test could not finish because the test values it typed did not stay in the form fields\./
  );
  const pdfHtml = renderReportV3PrintHtml(report);
  assertPageMatchV3(
    pdfHtml,
    /The typing test: could not finish because the test values it typed did not stay in the form fields\./
  );
});

test("PDF cookies card marks long-lived (>30d) count with at least when cookie capture is partial", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.summary.cookiesTotal = 5;
  report.leadArm.summary.longLivedCookies = 2;
  report.leadArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached" };

  const pdfHtml = renderReportV3PrintHtml(report);
  assertPageMatchV3(pdfHtml, /at least 5 \(at least 2 &gt;30d\)/);
});

test("Markdown and PDF print Consent control detected when a consent control has no identified CMP", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.consent.banner = {
    detected: true,
    cmp: null,
    hasFirstLayerAccept: true,
    hasFirstLayerReject: false,
    hasSettingsEntry: true
  };
  const md = formatReportMarkdownV3(report);
  assertPageMatchV3(md, /\| Consent controls \| Consent control detected \(/);
  const pdfHtml = renderReportV3PrintHtml(report);
  assertPageMatchV3(pdfHtml, /<div class="val">Consent control detected<\/div>/);
});

test("Markdown summary row prints Withheld (older or unrecognized scanner version) for withheld typing and fingerprinting checks", () => {
  const older = makeSyntheticReportV3();
  older.provenance.scannerVersion = "sbl-v3.0.0";
  const md = formatReportMarkdownV3(older);
  assertPageMatchV3(
    md,
    /\| Typing test transmissions \/ CNAME cloaks \/ Elevated fingerprinting kinds \| Withheld \(older or unrecognized scanner version\) \/ 0 \/ Withheld \(older or unrecognized scanner version\) \|/
  );
});

test("fail-on insufficient-evidence messages use formatProbeNameV3 labels instead of raw check keys", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.keystrokes = { status: "partial", reason: "arm-deadline-exceeded" };
  const violations = evaluateFailOnRulesV3(report, null, ["keystrokes"]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].kind, "insufficient-evidence");
  assert.match(violations[0].message, /The typing test: partial \(/);
  assert.doesNotMatch(violations[0].message, /keystrokes check was/);
});

test("SARIF SBL-INCOMPLETE-SCAN rule uses plain visit-load and check-coverage wording", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.loadOutcome = "timeout";
  const sarif = reportToSarifV3(report);
  const rule = sarif.runs[0].tool.driver.rules.find((r) => r.id === "SBL-INCOMPLETE-SCAN");
  assert.ok(rule, "expected SBL-INCOMPLETE-SCAN rule");
  assert.equal(rule.shortDescription.text, "Incomplete evidence for one or more visit checks");
  assert.equal(
    rule.fullDescription.text,
    "A requested visit or check did not produce enough evidence. Missing observations cannot establish a clean result."
  );
  assert.equal(
    rule.help.text,
    "Check the visit outcome and check coverage before treating this result as complete."
  );
});

test("SARIF SBL-OLDER-SCANNER short description says rules changed since then", () => {
  const older = makeSyntheticReportV3();
  older.provenance.scannerVersion = "sbl-v3.0.0";
  const sarif = reportToSarifV3(older);
  const rule = sarif.runs[0].tool.driver.rules.find((r) => r.id === "SBL-OLDER-SCANNER");
  assert.ok(rule, "expected SBL-OLDER-SCANNER rule");
  assert.equal(
    rule.shortDescription.text,
    "Report recorded by an older or unrecognized scanner version; results from rules changed since then are not shown"
  );
});

test("SARIF SBL-OLDER-SCANNER rule text is true for every scanner version it fires on", () => {
  // The rule's descriptions are the same on every report the rule fires on,
  // from sbl-v3.0.0 to the last sbl-v3.1.x. On a sbl-v3.1.x report the
  // fingerprinting results are shown, so the rule may name fingerprinting only
  // beside the version before which it is withheld.
  for (const version of ["sbl-v3.0.0", "sbl-v3.1.4"]) {
    const report = makeSyntheticReportV3();
    report.provenance.scannerVersion = version;
    const sarif = reportToSarifV3(report);
    const rule = sarif.runs[0].tool.driver.rules.find((r) => r.id === "SBL-OLDER-SCANNER");
    assert.ok(rule, `expected SBL-OLDER-SCANNER rule on a ${version} report`);
    assert.match(rule.fullDescription.text, /consent verification and the typing test[^.]*before sbl-v3\.2\.0/);
    assert.match(rule.fullDescription.text, /fingerprinting[^.]*before sbl-v3\.1\.0/);
    // Before sbl-v3.1.0 the consent click result and beacon consent mode signals are withheld too.
    assert.match(rule.fullDescription.text, /result of the consent click[^.]*consent mode signals[^.]*before sbl-v3\.1\.0/);
    assert.doesNotMatch(rule.help.text, /fingerprinting/i);
  }
});

test("SARIF SBL-CNAME-CLOAK full description explains known tracking company and Brave Shields filter list", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["track.vendor.example"],
      targetDomain: "vendor.example",
      entity: {
        entity: "Vendor Analytics",
        parentOrg: "Vendor Corp",
        category: "analytics",
        region: "US",
        confidence: "curated",
        matchedDomain: "vendor.example"
      },
      requestCount: 1,
      shieldsMatched: true
    }
  ];
  const sarif = reportToSarifV3(report);
  const rule = sarif.runs[0].tool.driver.rules.find((r) => r.id === "SBL-CNAME-CLOAK");
  assert.ok(rule, "expected SBL-CNAME-CLOAK rule");
  assert.equal(
    rule.fullDescription.text,
    "A first-party DNS subdomain delegates via CNAME to a third-party tracking host: a known tracking company, or a host a Brave Shields filter list matches."
  );
});

test("watch-diff entity comparison notes name Brave Shields filter lists and entity catalog in plain prose", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  prev.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const unavailableDiff = diffScanReportsV3(prev, curr);
  assert.ok(
    unavailableDiff.comparability.notes.includes(
      "Brave Shields filter-list matching was unavailable in at least one visit, so third parties identified only by a filter list are left out of the entity comparison; third parties from the entity catalog are still compared."
    ),
    `unexpected notes: ${JSON.stringify(unavailableDiff.comparability.notes)}`
  );

  const prev2 = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000003" });
  const curr2 = makeSyntheticReportV3({ reportId: "20261203-e1000000000000000000000000000004", scannedAt: "2026-12-03T13:00:00.000Z" });
  prev2.provenance.engineVersions.filterListsDigest = "lists-a";
  curr2.provenance.engineVersions.filterListsDigest = "lists-b";
  const changedDiff = diffScanReportsV3(prev2, curr2);
  assert.ok(
    changedDiff.comparability.notes.includes(
      "The Brave Shields filter lists changed between visits, so third parties identified only by a filter list are left out of the entity comparison; third parties from the entity catalog are still compared."
    ),
    `unexpected notes: ${JSON.stringify(changedDiff.comparability.notes)}`
  );
});

test("watch-diff names Brave Shields filter lists when filter lists changed between visits", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e2000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e2000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  prev.provenance.engineVersions.filterListsDigest = "lists-a";
  curr.provenance.engineVersions.filterListsDigest = "lists-b";
  const diff = diffScanReportsV3(prev, curr);
  assert.ok(
    diff.comparability.families.cname.reasons.includes(
      "Not comparable: the Brave Shields filter lists changed between visits."
    ),
    `unexpected cname reasons: ${JSON.stringify(diff.comparability.families.cname.reasons)}`
  );
});

test("watch-diff names Brave Shields filter-list matching for unavailable baseline or current CNAME comparisons", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e3000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e3000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  prev.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const baseDiff = diffScanReportsV3(prev, curr);
  assert.ok(
    baseDiff.comparability.families.cname.reasons.includes(
      "Insufficient evidence for CNAME uncloaking: Brave Shields filter-list matching was unavailable in the baseline visit."
    ),
    `unexpected baseline cname reasons: ${JSON.stringify(baseDiff.comparability.families.cname.reasons)}`
  );

  const prev2 = makeSyntheticReportV3({ reportId: "20261203-e3000000000000000000000000000003" });
  const curr2 = makeSyntheticReportV3({ reportId: "20261203-e3000000000000000000000000000004", scannedAt: "2026-12-03T13:00:00.000Z" });
  curr2.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const currDiff = diffScanReportsV3(prev2, curr2);
  assert.ok(
    currDiff.comparability.families.cname.reasons.includes(
      "Insufficient evidence for CNAME uncloaking: Brave Shields filter-list matching was unavailable in the current visit."
    ),
    `unexpected current cname reasons: ${JSON.stringify(currDiff.comparability.families.cname.reasons)}`
  );
});

test("watch-diff entities reason names network capture for entity attribution", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e4000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e4000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  curr.leadArm.probes.network = { status: "partial", reason: "request-cap-reached" };
  const diff = diffScanReportsV3(prev, curr);
  assert.ok(
    diff.comparability.families.entities.reasons.some((r) =>
      r.includes("network capture (required for entity attribution)")
    ),
    `unexpected entities reasons: ${JSON.stringify(diff.comparability.families.entities.reasons)}`
  );
});

test("watch-diff new-cname-cloak alert names first-party subdomains and their tracking hosts", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e5000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e5000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  curr.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["track.vendor.example"],
      targetDomain: "vendor.example",
      entity: {
        entity: "Vendor Analytics",
        parentOrg: "Vendor Corp",
        category: "analytics",
        region: "US",
        confidence: "cname-uncloaked",
        matchedDomain: "vendor.example"
      },
      shieldsMatched: true,
      requestCount: 1
    }
  ];
  const diff = diffScanReportsV3(prev, curr);
  const reg = diff.regressions.find((r) => r.kind === "new-cname-cloak");
  assert.ok(reg, "expected new-cname-cloak regression");
  assert.equal(reg.title, "Newly observed CNAME tracking delegations (1)");
  assert.equal(reg.detail, "metrics.shop.example -> vendor.example (Vendor Analytics).");
});

test("watch-diff policy-disclosure regression uses plain privacy policy page phrasing", () => {
  const prev = makeSyntheticReportV3({ reportId: "20261203-e6000000000000000000000000000001" });
  const curr = makeSyntheticReportV3({ reportId: "20261203-e6000000000000000000000000000002", scannedAt: "2026-12-03T13:00:00.000Z" });
  prev.leadArm.policy = {
    url: "https://shop.example/privacy",
    language: "en",
    textLength: 500,
    fromIframe: false,
    claims: [],
    mentionedEntities: ["Google Analytics"],
    unmentionedEntities: []
  };
  curr.leadArm.policy = {
    url: "https://shop.example/privacy",
    language: "en",
    textLength: 500,
    fromIframe: false,
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: ["Google Analytics", "Meta Pixel"]
  };
  const diff = diffScanReportsV3(prev, curr);
  const reg = diff.regressions.find((r) => r.kind === "policy-disclosure-regression");
  assert.ok(reg, "expected policy-disclosure-regression alert");
  assert.equal(
    reg.title,
    "More observed tracking names were missing from the policy page the scanner read (0 -> 2)"
  );
});

test("formatArmProbeCountV3 returns Withheld for withheld older-scanner probes and Unavailable for other unavailable probes", () => {
  const older = toPublicScanReportV3(makeSyntheticReportV3({
    provenance: {
      ...makeSyntheticReportV3().provenance,
      scannerVersion: "sbl-v3.0.0"
    }
  }));
  assert.equal(formatArmProbeCountV3(older.leadArm, "keystrokes", 0), "Withheld");
  assert.equal(formatArmProbeCountV3(older.leadArm, "fingerprinting", 0), "Withheld");

  const unavailable = makeSyntheticReportV3();
  unavailable.leadArm.probes.fingerprinting = { status: "unavailable", reason: "probe-disabled" };
  assert.equal(formatArmProbeCountV3(unavailable.leadArm, "fingerprinting", 0), "Unavailable");
});

test("shields-unavailable highlight names Brave Shields filter lists in plain prose", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const highlights = buildReportHighlightsV3(report.leadArm, report.canonicalDomain);
  const hl = highlights.find((h) => h.id === "shields-unavailable");
  assert.ok(hl, "expected shields-unavailable highlight");
  assert.equal(hl.title, "Brave Shields filter-list matching was unavailable for this visit");
  assert.equal(
    hl.detail,
    "The Brave Shields filter lists did not load, so this Brave Shields visit did not run and nothing is reported as absent."
  );
});

test("partial-capture highlight names records omitted when omittedCount is positive", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 42 };
  const highlights = buildReportHighlightsV3(report.leadArm, report.canonicalDomain);
  const hl = highlights.find((h) => h.id === "partial-capture");
  assert.ok(hl, "expected partial-capture highlight");
  assert.match(hl.detail, /, 42 records omitted\)/);
});

test("adblock-lists-unavailable highlight and reason label name Brave Shields filter lists", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const highlights = buildReportHighlightsV3(report.leadArm, report.canonicalDomain);
  const hl = highlights.find((h) => h.id === "adblock-lists-unavailable");
  assert.ok(hl, "expected adblock-lists-unavailable highlight");
  assert.equal(
    hl.detail,
    "The Brave Shields filter lists did not load, so filter-list matching and tracking request counts are unavailable."
  );
  assert.equal(formatProbeReasonV3("adblock-engine-unavailable"), "the Brave Shields filter lists did not load");
});

test("formatProbeReasonV3 uses plain check prose for network-enable-failed, observer-read-timeout, and observer-summary-withheld", () => {
  assert.equal(
    formatProbeReasonV3("network-enable-failed"),
    "the browser's network recorder could not start"
  );
  assert.equal(
    formatProbeReasonV3("observer-read-timeout"),
    "the fingerprinting check ran out of time before its results could be read"
  );
  assert.equal(
    formatProbeReasonV3("observer-summary-withheld"),
    "a frame produced more fingerprinting events than the check can record"
  );
});

test("formatProbeReasonV3 explains worker-channel-unavailable in plain prose", () => {
  assert.equal(
    formatProbeReasonV3("worker-channel-unavailable"),
    "the scanner could not watch background workers for the whole visit, so worker activity may be missing"
  );
});

test("missing coverage status renders at least {n} on corpus, history, and site pages and preserves thousands separators on site page", async () => {
  const missingRow = makeIndexedRowV3({
    reportId: "20261203-e7000000000000000000000000000001",
    canonicalDomain: "example.com",
    loadOutcome: "ok",
    thirdPartyDomains: 1234,
    trackingRequests: 14,
    cookiesTotal: 5678,
    networkProbeStatus: undefined,
    cookiesProbeStatus: undefined,
    adblockListsProbeStatus: undefined
  });

  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "example.com",
    history: [missingRow]
  });
  assertPageMatchV3(historyHtml, />at least 1234<\/td>/);
  assertPageMatchV3(historyHtml, />at least 5678<\/td>/);

  const corpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [missingRow]
  });
  assertPageMatchV3(corpusHtml, />at least 1234<\/td>/);
  assertPageMatchV3(corpusHtml, />at least 5678<\/td>/);

  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [missingRow]
  });
  assertPageMatchV3(deepHtml, /<strong>at least 1234<\/strong>\s*<span[^>]*>third-party domains<\/span>/);
  assertPageMatchV3(deepHtml, /<strong>at least 5678<\/strong>\s*<span[^>]*>cookies<\/span>/);

  const renderSiteDeep = async (snapshot: ReturnType<typeof makeIndexedRowV3>) => {
    const sitePageMod = loadTsxModule<{
      default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
    }>("app/sites/[domain]/page.tsx", {
      "@/lib/corpus-overview": {
        entryEligibleForCorpusRollups: () => false,
        loadCorpusOverview: async () => ({
          entries: [
            {
              id: "2026-11-20-example-com",
              siteKey: "example.com",
              domain: "example.com",
              requestedUrl: "https://example.com/",
              scannedAt: "2026-11-20T00:00:00.000Z",
              headline: "Contacted 3 third-party domains.",
              device: "desktop",
              thirdPartyRequests: 5,
              trackerRequests: 2,
              thirdPartyCookies: 1,
              requestEvidenceComplete: true,
              cookieEvidenceComplete: true,
              capped: false,
              runOutcome: "complete",
              consentMode: "passive",
              gpc: false,
              shieldsMode: "none",
              reportKind: "corpus",
              corpusCohort: { id: "v2-r2" },
              sinceLastScan: null
            }
          ]
        })
      },
      "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
      "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
      "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => snapshot }
    });
    const html = renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
    const m = /<section[^>]*aria-labelledby="deep-inspection-title"[\s\S]*?<\/section>/.exec(html);
    assert.ok(m, "expected deep-inspection section");
    return m[0];
  };

  const missingSiteHtml = await renderSiteDeep(missingRow);
  assertPageMatchV3(missingSiteHtml, /<dd>at least 1,234<\/dd>/);
  assertPageMatchV3(missingSiteHtml, /<dd>at least 5,678<\/dd>/);

  const completeSiteHtml = await renderSiteDeep(
    makeIndexedRowV3({
      canonicalDomain: "example.com",
      thirdPartyDomains: 1234,
      cookiesTotal: 5678,
      networkProbeStatus: "complete",
      cookiesProbeStatus: "complete"
    })
  );
  assertPageMatchV3(completeSiteHtml, /<dd>1,234<\/dd>/);
  assertPageMatchV3(completeSiteHtml, /<dd>5,678<\/dd>/);
});

test("corpus KPI cards explain unknown-status counts in plain phrases", () => {
  const statsZero: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 3,
    distinctSites: 3,
    knownNetworkStatusSites: 1,
    measuredNetworkSites: 0,
    knownKeystrokeStatusSites: 1,
    sitesWithKeystrokeProbeExercised: 0,
    sitesWithKeystrokePartialCapture: 0,
    derivedCountsCurrentSites: 0,
    medianThirdPartyDomains: 0,
    sitesWithKeystrokeLeaks: 0,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };
  const zeroHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialStats: statsZero
  });
  assertPageMatchV3(zeroHtml, /0 of 1 site loaded with complete network logs\. Capture status unknown for 2 other sites\./);
  assertPageMatchV3(zeroHtml, /0 complete · 0 partial · 1 untested · 2 unknown/);

  const statsSome: import("./v3/schema").CorpusOverviewStatsV3 = {
    ...statsZero,
    totalReports: 5,
    distinctSites: 5,
    knownNetworkStatusSites: 3,
    measuredNetworkSites: 1,
    knownKeystrokeStatusSites: 3,
    sitesWithKeystrokeProbeExercised: 2,
    derivedCountsCurrentSites: 1,
    medianThirdPartyDomains: 4
  };
  const someHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialStats: statsSome
  });
  assertPageMatchV3(someHtml, /1 of 3 sites loaded with complete network logs\. Capture status unknown for 2 other sites\./);
  assertPageMatchV3(someHtml, /2 complete · 0 partial · 1 untested · 2 unknown/);
});

test("corpus sGTM/CNAME KPI card explains current-rule denominator in plain prose", () => {
  const stats: import("./v3/schema").CorpusOverviewStatsV3 = {
    totalReports: 5,
    distinctSites: 5,
    knownNetworkStatusSites: 3,
    measuredNetworkSites: 2,
    knownKeystrokeStatusSites: 3,
    sitesWithKeystrokeProbeExercised: 2,
    sitesWithKeystrokePartialCapture: 0,
    derivedCountsCurrentSites: 2,
    measuredCnameSites: 2,
    medianThirdPartyDomains: 4,
    sitesWithKeystrokeLeaks: 0,
    sitesWithCnameCloaks: 1,
    sitesWithServerSideTagging: 1,
    topEntities: [],
    topParentOrgs: []
  };
  const html = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialStats: stats
  });
  assertPageMatchV3(html, /Counted on 2 of 5 sites \(complete network logs under current rules\)\. Only analytics messages the scanner could read are counted\. Tracking aliases \(CNAME\) on 1\/2 complete checks\./);
});

test("corpus chips and site profile line qualify fingerprinting counts as elevated", async () => {
  const row = makeIndexedRowV3({
    reportId: "20261203-e8000000000000000000000000000001",
    canonicalDomain: "example.com",
    fingerprintKindsCount: 2
  });
  const corpusHtml = renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
    initialItems: [row]
  });
  assertPageMatchV3(corpusHtml, /2 elevated fingerprinting or replay/);

  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [row]
  });
  assertPageMatchV3(deepHtml, /2 elevated fingerprinting or replay/);

  const sitePageMod = loadTsxModule<{
    default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
  }>("app/sites/[domain]/page.tsx", {
    "@/lib/corpus-overview": {
      entryEligibleForCorpusRollups: () => false,
      loadCorpusOverview: async () => ({
        entries: [
          {
            id: "2026-11-20-example-com",
            siteKey: "example.com",
            domain: "example.com",
            requestedUrl: "https://example.com/",
            scannedAt: "2026-11-20T00:00:00.000Z",
            headline: "Contacted 3 third-party domains.",
            device: "desktop",
            thirdPartyRequests: 5,
            trackerRequests: 2,
            thirdPartyCookies: 1,
            requestEvidenceComplete: true,
            cookieEvidenceComplete: true,
            capped: false,
            runOutcome: "complete",
            consentMode: "passive",
            gpc: false,
            shieldsMode: "none",
            reportKind: "corpus",
            corpusCohort: { id: "v2-r2" },
            sinceLastScan: null
          }
        ]
      })
    },
    "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
    "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
    "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => row }
  });
  const siteHtml = renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
  assertPageMatchV3(siteHtml, /2 elevated fingerprinting signals observed/);
});

test("beacon-identifiers highlight lists each platform once when multiple beacons share a platform", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.beacons = [
    {
      platform: "Google Ads",
      product: "Google Ads Conversion",
      format: "query",
      endpointHost: "www.googleadservices.com",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      events: ["conversion"],
      scrollDepths: [],
      identifierCategories: ["email"],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    },
    {
      platform: "Google Ads",
      product: "Google Ads Remarketing",
      format: "query",
      endpointHost: "googleads.g.doubleclick.net",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      events: ["page_view"],
      scrollDepths: [],
      identifierCategories: ["phone"],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    },
    {
      platform: "Meta Pixel",
      product: "Meta Pixel",
      format: "query",
      endpointHost: "www.facebook.com",
      firstPartyEndpoint: false,
      serverSideTagging: false,
      events: ["PageView"],
      scrollDepths: [],
      identifierCategories: ["email"],
      consentModeSignals: [],
      requests: 1,
      phases: ["passive-load"],
      complete: true
    }
  ];
  const highlights = buildReportHighlightsV3(report.leadArm, report.canonicalDomain);
  const hl = highlights.find((h) => h.id === "beacon-identifiers");
  assert.ok(hl, "expected beacon-identifiers highlight");
  assert.equal(
    hl.detail,
    "Observed populated contact-data parameters on Google Ads, Meta Pixel requests (values never stored)."
  );
});

test("CLI pluralizes Invalid --fail-on rules when more than one invalid rule is supplied", () => {
  const report = makeSyntheticReportV3();
  const singleViolations = evaluateFailOnRulesV3(report, null, ["dark-patterns"]).filter(
    (v) => v.kind === "invalid-rule"
  );
  assert.equal(singleViolations.length, 1);
  assert.match(formatInvalidFailOnRulesStderrV3(singleViolations), /Invalid --fail-on rule:\n/);

  const multiViolations = evaluateFailOnRulesV3(report, null, [
    "dark-patterns",
    "dark-patterns-score"
  ]).filter((v) => v.kind === "invalid-rule");
  assert.equal(multiViolations.length, 2);
  assert.match(formatInvalidFailOnRulesStderrV3(multiViolations), /Invalid --fail-on rules:\n/);
});

test("phase waterfall labels the active-input phase as 4. Typing Test", async () => {
  const { buildPhaseTimelineV3 } = await import("./v3/dev-mode");
  const report = makeSyntheticReportV3();
  const timeline = buildPhaseTimelineV3(report.leadArm);
  const inputPhase = timeline.find((p) => p.phase === "active-input");
  assert.ok(inputPhase, "expected active-input phase in timeline");
  assert.equal(inputPhase.label, "4. Typing Test");

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report
  });
  assertPageMatchV3(pageHtml, /4\. Typing Test/);
  assertPageNoMatchV3(pageHtml, /4\. Active Input Probe/);
});

// Only the selected tab's panel is rendered, so a tab may name a panel in
// aria-controls only when that panel is in the markup.
test("both readers offer the linked response row, never the raw id or another response at the host", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const row = arm.network[1];
  row.id = 93;
  arm.beacons = summarizeBeaconEventsV3([{ url: row.url + "?v=2&en=page_view",
    method: row.method, phase: row.phase, thirdParty: row.thirdParty, responseRequestId: row.id }]);
  assert.equal(arm.beacons.length, 1);
  const render = () => [
    renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab: "beacons" }),
    renderTsxComponent("app/investigate/findings.tsx", "Findings", { report, visit: 0, root: "" })
  ];
  for (const html of render()) assert.ok(html.replaceAll("<!-- -->", "").includes("View 2xx response · row 2</button>"));
  delete arm.beacons[0].responseRequestId;
  for (const html of render()) assert.ok(!html.includes("View 2xx response"));
});

for (const tab of ["requests", "beacons", "cookies", "privacy-signals", "policy"] as const) {
  test(`report evidence tabs with ${tab} selected name only panels that are rendered`, () => {
    const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report: makeSyntheticReportV3(),
      initialTab: tab
    });
    const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
    const ids = new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]));
    const controls = [...html.matchAll(/\saria-controls="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(
      controls.filter((id) => !ids.has(id)),
      [],
      "every aria-controls must name an id present in the markup"
    );

    const panels = [...html.matchAll(/<[a-z]+\s[^>]*\brole="tabpanel"[^>]*>/g)].map((match) => match[0]);
    assert.equal(panels.length, 1, "exactly one tab panel is rendered");
    const tabs = [...html.matchAll(/<button\s[^>]*\brole="tab"[^>]*>/g)].map((match) => match[0]);
    const selected = tabs.filter((tag) => attribute(tag, "aria-selected") === "true");
    assert.equal(selected.length, 1, "exactly one tab is selected");
    assert.equal(attribute(selected[0], "id"), `v3-tab-${tab}`);
    assert.equal(attribute(panels[0], "aria-labelledby"), attribute(selected[0], "id"), "the panel is labelled by the selected tab");
    assert.equal(attribute(selected[0], "aria-controls"), attribute(panels[0], "id"), "the selected tab names the rendered panel");
  });
}

test("local print HTML export qualifies partial counts with at least and withholds failed/unavailable arms", () => {
  const { renderLocalSummaryHtmlV3 } = loadTsxModule<{
    renderLocalSummaryHtmlV3: (
      report: ScanReportV3,
      arm: ScanReportV3["leadArm"],
      highlights: readonly { title: string; detail: string }[]
    ) => string;
  }>("app/_components/v3/ReportViewV3.tsx");

  // Keep the original PBS Kids rendering case even when that site no longer
  // has a partial visit in the current snapshot.
  const partial = makeSyntheticReportV3();
  partial.leadArm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  partial.leadArm.summary.thirdPartyDomains = 3;
  partial.leadArm.summary.totalRequests = 199;
  const partialHtml = renderLocalSummaryHtmlV3(
    partial,
    partial.leadArm,
    buildReportHighlightsV3(partial.leadArm, partial.canonicalDomain)
  );
  assertPageMatchV3(partialHtml, /<span>Third-party domains<\/span><strong>at least 3<\/strong>/);
  assertPageMatchV3(partialHtml, /<span>Total Requests<\/span><strong>at least 199<\/strong>/);

  // Failed visit arm must print Not measured, never bare numeric 0
  const failedReport = makeSyntheticReportV3();
  failedReport.leadArm.loadOutcome = "http-error";
  failedReport.leadArm.httpStatus = 403;
  const failedHtml = renderLocalSummaryHtmlV3(
    failedReport,
    failedReport.leadArm,
    buildReportHighlightsV3(failedReport.leadArm, failedReport.canonicalDomain)
  );
  assertPageMatchV3(failedHtml, /<span>Third-party domains<\/span><strong>Not measured<\/strong>/);

  // Unavailable network probe must print Unavailable
  const unavailReport = makeSyntheticReportV3();
  unavailReport.leadArm.probes.network = { status: "unavailable", reason: "cdp-attach-failed" };
  const unavailHtml = renderLocalSummaryHtmlV3(
    unavailReport,
    unavailReport.leadArm,
    buildReportHighlightsV3(unavailReport.leadArm, unavailReport.canonicalDomain)
  );
  assertPageMatchV3(unavailHtml, /<span>Third-party domains<\/span><strong>Unavailable<\/strong>/);
});

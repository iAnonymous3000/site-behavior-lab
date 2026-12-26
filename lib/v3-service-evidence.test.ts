import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3, syntheticRedirectsV3 } from "./v3-test-fixtures";
import { formatReportMarkdownV3, verifyReportV3Json } from "./v3/cli/formatters";
import { attributeDomainV3, GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, reportV3Digest } from "./v3/redaction";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { loadReportV3, saveReportV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { entityFootprintRowsV3, openNodeSqliteReportIndex } from "./v3/storage/report-index";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

function reportWithCatalog() {
  const report = redactScanReportV3(makeSyntheticReportV3());
  report.provenance.engineVersions.entityCatalogDigest = GLOBAL_ENTITY_CATALOG_V3_STATS.digest;
  return report;
}

test("the reader, CLI, PDF and index use one service despite an unsupported count or invented row", async () => {
  const report = reportWithCatalog();
  assert.equal(report.leadArm.network.length, 2);
  assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, true);
  const supported = structuredClone(report.leadArm.summary);
  report.leadArm.summary.distinctEntities = 500;
  assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, false);
  assert.match(validateReportEvidenceV3(report, "reader")[0], /services.*lead visit/);
  Object.assign(report.leadArm.summary.topEntities[0], { entity: "Invented Service", requests: 950 });
  const raw = JSON.stringify(report);
  const check = verifyReportV3Json(raw, { expectedSha256: reportV3Digest(report) });
  assert.equal(check.digestMatched, true);
  assert.equal(check.ok, false);
  assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.summary, supported);
  assert.match(formatReportMarkdownV3(report), /1 entity \/ 1 parent organization/);
  const html = renderReportV3PrintHtml(report);
  assert.match(html, /1 entity \/ 1 parent organization/);
  assert.doesNotMatch(html, /Invented Service|500 entities/);
  const blobs: BlobStoreV3 = {
    getJson: async () => raw, putJson: async () => assert.fail("unexpected write"),
    putBinary: async () => assert.fail("unexpected write"), getBinary: async () => null, delete: async () => {}
  };
  await assert.rejects(saveReportV3(blobs, report), /summary.distinctEntities/);
  await assert.rejects(loadReportV3(blobs, report.reportId), /summary.distinctEntities/);
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(report, { r2Key: "example.json", visibility: "corpus" });
    assert.equal((await store.getReportMeta(report.reportId))?.distinctEntities, 1);
    assert.equal((await store.getEntityFootprint("Invented Service")).totalSites, 0);
    assert.equal((await store.getEntityFootprint("Google Analytics")).totalSites, 1);
  } finally { close(); }
  assert.equal(JSON.stringify(report), raw);
});

test("a comparison visit without a delta must support every top service field and both counts", () => {
  const report = reportWithCatalog();
  report.comparisonArms = [makeSyntheticArmV3({ armId: "second" })];
  assert.deepEqual(validateReportEvidenceV3(report), []);
  for (const edit of [
    { entity: "Substitute" }, { parentOrg: "False owner" }, { category: "other" },
    { requests: 950 }, { domains: 2 }, { domains: 0.5 }
  ]) {
    const copy = structuredClone(report);
    Object.assign(copy.comparisonArms[0].summary.topEntities[0], edit);
    assert.match(validateReportEvidenceV3(copy)[0], /comparisonArms\[0\]\.summary\.topEntities\[0\]/);
  }
  for (const key of ["distinctEntities", "distinctParentOrgs"] as const) {
    const copy = structuredClone(report);
    copy.comparisonArms[0].summary[key]++;
    assert.ok(validateReportEvidenceV3(copy)[0].startsWith("comparisonArms[0].summary." + key));
  }
  const request = report.comparisonArms[0].network[1];
  request.entity!.parentOrg = "False owner";
  report.comparisonArms[0].summary.topEntities[0].parentOrg = "False owner";
  assert.match(validateReportEvidenceV3(report)[0], /network\[1\].entity/);
});

test("all services count, even those outside the top 15 or tied at the cutoff", () => {
  const arm = makeSyntheticArmV3();
  const sample = arm.network[1];
  arm.network = Array.from({ length: 18 }, (_, id) => {
    const domain = `tracker${id}.example`;
    return { ...sample, id: id + 1, url: `https://${domain}/`, domain, registrableDomain: domain,
      entity: attributeDomainV3(domain, { shieldsMatched: true }) };
  });
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: "shop.example" });
  const report = reportWithCatalog();
  report.leadArm = arm;
  assert.equal(arm.summary.distinctEntities, 18);
  assert.equal(arm.summary.distinctParentOrgs, 0);
  assert.equal(arm.summary.topEntities.length, 15);
  const { entity, parentOrg, category, requests, domains } = entityFootprintRowsV3(report)[16];
  arm.summary.topEntities[14] = { entity, parentOrg, category, requests, domains };
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.deepEqual(toPublicScanReportV3(report).leadArm.summary.topEntities, arm.summary.topEntities);
  arm.summary.topEntities[14] = arm.summary.topEntities[0];
  assert.match(validateReportEvidenceV3(report)[0], /topEntities/);
});

test("redirect and CNAME contacts share one request, with bounded replay for the historical writer", () => {
  const report = reportWithCatalog();
  const arm = report.leadArm;
  const host = "collect.shop.example";
  const target = "www.google-analytics.com";
  const req = arm.network[0];
  arm.network = [{ ...req, domain: host, url: `https://${host}/`, ...syntheticRedirectsV3(`https://${target}/`) }];
  arm.cnameCloaks = [{
    host, cnameChain: [target], targetDomain: target, shieldsMatched: true, requestCount: 1,
    entity: { ...attributeDomainV3(target)!, confidence: "cname-uncloaked" }
  }];
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: "shop.example" });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.equal(arm.summary.topEntities[0].requests, 1);
  assert.equal(arm.summary.topEntities[0].domains, 2);
  arm.cnameCloaks[0].cnameChain = ["different.example"];
  assert.match(validateReportEvidenceV3(report)[0], /targetDomain/);
  arm.cnameCloaks[0].cnameChain = [target];
  arm.cnameCloaks.push(structuredClone(arm.cnameCloaks[0]));
  assert.match(validateReportEvidenceV3(report)[0], /host/);
  arm.cnameCloaks.pop();
  arm.summary.topEntities[0].requests = 2;
  assert.match(validateReportEvidenceV3(report)[0], /topEntities/);
  report.provenance.scannerVersion = "sbl-v3.6.0";
  delete arm.network[0].redirectHops;
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.equal(toPublicScanReportV3(report).leadArm.summary.topEntities[0].requests, 2);
  arm.cnameCloaks[0].requestCount = 99;
  arm.summary.topEntities[0].requests = 100;
  assert.match(validateReportEvidenceV3(report)[0], /requestCount/);
});

test("a different catalog cannot manufacture extra services or credit a redirect twice", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  Object.assign(arm.network[1], syntheticRedirectsV3("https://criteo.com/"));
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: "shop.example" });
  const redirected = arm.summary.topEntities.find(row => row.entity === "Criteo")!;
  Object.assign(redirected, { entity: "Historical service", parentOrg: "Historical owner" });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.deepEqual(toPublicScanReportV3(report).leadArm.summary.topEntities, arm.summary.topEntities);
  const rows = entityFootprintRowsV3(report);
  assert.equal(rows.some(row => row.entity === "Criteo"), false);
  assert.ok(rows.some(row => row.entity === "Historical service" && row.requestIds === undefined));
  arm.summary.distinctParentOrgs--;
  assert.match(validateReportEvidenceV3(report)[0], /distinctParentOrgs/);
  arm.summary.distinctParentOrgs++;
  redirected.requests++;
  assert.match(validateReportEvidenceV3(report)[0], /topEntities/);
  redirected.requests--;
  arm.summary.topEntities.find(row => row.entity === "Google Analytics")!.domains++;
  assert.match(validateReportEvidenceV3(report)[0], /topEntities/);
});

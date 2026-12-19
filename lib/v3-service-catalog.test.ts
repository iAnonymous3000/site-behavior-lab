import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageMatchV3, renderTsxComponent } from "./v3-test-render";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { GLOBAL_ENTITY_CATALOG_V3, GLOBAL_ENTITY_CATALOG_V3_STATS, lookupEntityV3 } from "./v3/entity-catalog";
import { PUBLISHED_CATALOG_DIGEST_V3, PUBLISHED_CATALOG_V3 } from "./v3/published-catalog";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { readerNoticesV3 } from "./v3/reader-notices";
import { isTrackingServiceCategoryV3 } from "./v3/schema";
import { countThirdPartyTrackingRequestsV3 } from "./v3/summary-evidence";

test("every current suffix has one label, specific hosts win, and neutral infrastructure does not imply tracking", () => {
  const domains = new Set<string>();
  for (const row of GLOBAL_ENTITY_CATALOG_V3) {
    for (const domain of row.suffixes) {
      assert.match(domain, /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
      assert.equal(domains.has(domain), false, domain);
      domains.add(domain);
      assert.equal(lookupEntityV3(domain)?.entity, row.entity, domain);
    }
  }
  assert.equal(domains.size, GLOBAL_ENTITY_CATALOG_V3_STATS.domains);
  assert.equal(lookupEntityV3("analytics.google.com")?.category, "analytics");
  assert.equal(lookupEntityV3("www.google.com")?.category, "other");
  assert.equal(lookupEntityV3("ep1.adtrafficquality.google")?.parentOrg, "Alphabet");
  assert.equal(lookupEntityV3("cloudfront.net.example"), null);
  assert.equal(lookupEntityV3("notgoogle.com"), null);
  for (const domain of ["cdn.shopify.com", "foo.akamaized.net", "akam.net", "static.fbcdn.net", "twimg.com",
    "pinimg.com", "alicdn.com", "yastatic.net", "mlstatic.com", "redditstatic.com", "shopifycloud.com"]) {
    const entity = lookupEntityV3(domain);
    assert.ok(entity);
    assert.ok(["other", "cdn-infra"].includes(entity.category), domain);
    assert.equal(isTrackingServiceCategoryV3(entity.category), false, domain);
    const request = makeSyntheticReportV3().leadArm.network[0];
    const fixture = {
      ...request, thirdParty: true, domain, entity, redirectChain: [], fromServiceWorker: false,
      shields: { ...request.shields, blocked: false, shouldBlockAggressive: false }
    };
    assert.equal(countThirdPartyTrackingRequestsV3([fixture]), 0, domain);
    fixture.shields.shouldBlockAggressive = true;
    assert.equal(countThirdPartyTrackingRequestsV3([fixture]), 1, "an independent list match still counts");
  }
});

test("affiliate operators and monitoring services stay distinct", () => {
  for (const [domain, parent] of Object.entries({
    "s-cs.rmp.rakuten.com": "Rakuten", "rmtag.com": "Rakuten", "criteo.net": "Criteo",
    "impactcdn.com": "impact.com", "emjcd.com": "Publicis Groupe", "anrdoezrs.net": "Publicis Groupe",
    "awin1.com": "Awin", "shareasale.com": "Awin", "lux.speedcurve.com": "Palo Alto Networks",
    "akstat.io": "Akamai"
  })) assert.equal(lookupEntityV3(domain)?.parentOrg, parent, domain);
  assert.equal(lookupEntityV3("s-cs.rmp.rakuten.com")?.category, "other");
});

test("the archived suffix table reproduces the published digest and cannot label new measurements", () => {
  const rows = PUBLISHED_CATALOG_V3.flatMap(([name, owner, category, region, suffixes]) =>
    suffixes.map(host => [host, name, owner, category, region])
  ).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  assert.equal(new Set(rows.map(row => row[0])).size, rows.length);
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"), PUBLISHED_CATALOG_DIGEST_V3);
  assert.notEqual(GLOBAL_ENTITY_CATALOG_V3_STATS.digest, PUBLISHED_CATALOG_DIGEST_V3);
  for (const [domain, entity] of rows) {
    assert.equal(lookupEntityV3(domain, PUBLISHED_CATALOG_DIGEST_V3)?.entity, entity);
  }
  assert.equal(lookupEntityV3("cdn.shopify.com", "unknown"), null);
  const report = makeSyntheticReportV3();
  const request = report.leadArm.network[0];
  request.redirectChain = ["https://cdn.shopify.com/asset"];
  request.thirdParty = false;
  assert.equal(countThirdPartyTrackingRequestsV3([request], "shop.example", PUBLISHED_CATALOG_DIGEST_V3), 1);
  assert.equal(countThirdPartyTrackingRequestsV3([request], "shop.example"), 0);
});

test("known attribution corrections travel with historical reader and export views", () => {
  const report = makeSyntheticReportV3();
  report.provenance.engineVersions.entityCatalogDigest = PUBLISHED_CATALOG_DIGEST_V3;
  for (const [domain, notice] of [["s-cs.rmp.rakuten.com", /Disregard the Publicis attribution/],
    ["lux.speedcurve.com", /SpeedCurve request was incorrectly attributed/]] as const) {
    const req = report.leadArm.network[0];
    req.domain = domain;
    req.url = "https://" + domain + "/";
    req.entity = lookupEntityV3(domain, PUBLISHED_CATALOG_DIGEST_V3);
    const original = JSON.stringify(report);
    assertPageMatchV3(formatReportMarkdownV3(report), notice);
    assertPageMatchV3(renderReportV3PrintHtml(report), notice);
    assertPageMatchV3(renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report }), notice);
    assert.equal(JSON.stringify(report), original);
    req.entity = lookupEntityV3(domain);
    assert.deepEqual(readerNoticesV3(report), []);
  }
});

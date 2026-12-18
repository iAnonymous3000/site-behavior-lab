import assert from "node:assert/strict";
import test from "node:test";
import { makeLegacyStoredReportV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { describeVisitComparisonsV3 } from "./v3/comparison-presentation";
import { lookupEntityV3 } from "./v3/entity-catalog";
import { analyzePolicyTextV3 } from "./v3/probes/policy-probe";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { buildComparisonDeltaV3 } from "./v3/scanner/summary";

function policy(text: string, observedEntities: string[], truncated = false) {
  const result = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: text + " We keep order information until your order has shipped.".repeat(9),
    observedEntities, truncated
  });
  assert.ok(result);
  return result;
}

test("a shared brand or a sibling service does not establish a service name match", () => {
  const google = ["Google Analytics", "Google Tag Manager", "Google Ads / DoubleClick"];
  for (const text of ["We use Google Fonts.", "Our provider is Google.", "Google and GA41."]) {
    assert.deepEqual(policy(text, google).mentionedEntities, []);
    assert.deepEqual(policy(text, ["Google Analytics"]).unmentionedEntities, ["Google Analytics"]);
  }
  assert.deepEqual(policy("We use Google Analytics.", google).mentionedEntities, ["Google Analytics"]);
  assert.deepEqual(policy("We use GA4, GTM and DoubleClick.", google).mentionedEntities, [...google].sort());
  assert.deepEqual(policy("We use Microsoft Clarity.", ["LinkedIn", "Microsoft Advertising", "Microsoft Clarity"]).mentionedEntities,
    ["Microsoft Clarity"]);
  assert.deepEqual(policy("We use HubSpot.", ["HubSpot", "Clearbit"]).mentionedEntities, ["HubSpot"]);
  assert.deepEqual(policy("Meta Pixel.", ["Meta Pixel / Facebook", "WhatsApp"]).mentionedEntities, ["Meta Pixel / Facebook"]);
  assert.deepEqual(policy("Google Fonts.", google, true).unmentionedEntities, []);
});

test("all unmatched names survive export, including changes above 30, while historical limits stay explicit", () => {
  const names = Array.from({ length: 36 }, (_, i) => `Vendor ${i + 1}`);
  const baseline = makeSyntheticReportV3();
  const current = makeSyntheticReportV3({ reportId: "20261216-22222222222222222222222222222222", scannedAt: "2026-12-16T00:00:00.000Z" });
  baseline.leadArm.policy = policy("Privacy notice.", names.slice(0, 31));
  current.leadArm.policy = policy("Privacy notice.", [...names, ...names]);
  const json = serializeV3ReportForDownload(current);
  assert.deepEqual(verifyReportV3Json(json).issues, []);
  const reopened = JSON.parse(json);
  assert.equal(reopened.leadArm.policy.unmentionedEntities.length, 36);
  const result = reportToSarifV3(reopened).runs[0].results.find(r => r.ruleId === "SBL-POLICY-GAP");
  assert.deepEqual(result?.properties?.unmentionedEntities, current.leadArm.policy.unmentionedEntities);
  const diff = diffScanReportsV3(baseline, reopened);
  assert.ok(diff.regressions.some(r => r.kind === "policy-disclosure-regression" && r.title.includes("31 -> 36")));

  delete baseline.leadArm.policy.nameMatching;
  assert.equal(diffScanReportsV3(baseline, current).comparability.families.policy.status, "insufficient-evidence");
  delete current.leadArm.policy.nameMatching;
  baseline.leadArm.policy.unmentionedEntities.length = 30;
  assert.match(toPublicScanReportV3(baseline, "display").highlights.find(h => h.category === "policy")!.title, /at least 30/);
  assert.equal(diffScanReportsV3(baseline, current).comparability.families.policy.status, "insufficient-evidence");
});

test("a DNS coverage gap cannot remove a service from an otherwise valid comparison", () => {
  const report = makeLegacyStoredReportV3();
  const variant = report.comparisonArms[0];
  const arm = report.leadArm;
  const host = "metrics.news.example";
  for (const visit of [arm, variant]) visit.network[1].redirectChain = [`https://${host}/redirect`];
  arm.cnameCloaks = [{
    host, cnameChain: ["criteo.com"], targetDomain: "criteo.com", requestCount: 1,
    entity: { ...lookupEntityV3("criteo.com")!, confidence: "cname-uncloaked" }, shieldsMatched: true
  }];
  arm.summary.cnameCloaksCount = 1;
  const compare = () => buildComparisonDeltaV3(arm, variant, "gpc", report.canonicalDomain);
  assert.ok(compare().entitiesRemoved.includes("Criteo"));
  variant.probes.cname = { status: "partial", reason: "host-cap-reached", omittedCount: 1 };
  report.comparisons = [compare()];
  const delta = toPublicScanReportV3(report).comparisons[0];
  assert.equal(delta.entitiesWithheld, true);
  assert.deepEqual(delta.entitiesRemoved, []);
  assert.equal(delta.requestsDelta, 0);
  assert.match(describeVisitComparisonsV3(report).rows[0].note, /alias check was incomplete/);
});

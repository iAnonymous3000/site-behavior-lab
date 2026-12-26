import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3, syntheticRedirectsV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, storedReportV3Digest } from "./v3/redaction";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { buildArmSummaryV3, buildComparisonDeltaV3 } from "./v3/scanner/summary";
import type { ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

function assertRejected(report: ScanReportV3, field: RegExp, reader: RegExp) {
  const result = verifyReportV3Json(JSON.stringify(report), { expectedSha256: storedReportV3Digest(report) });
  assert.equal(result.digestMatched, true);
  assert.equal(result.ok, false);
  assert.match(result.issues.join(" "), field);
  assert.match(validateReportEvidenceV3(report, "reader").join(" "), reader);
  assert.ok(reportToSarifV3(report).runs[0].results.some(row => row.ruleId === "SBL-INCOMPLETE-SCAN"));
}

test("a top-level HTTP error cannot certify a successful visit, even when its digest matches", () => {
  const before = redactScanReportV3(makeSyntheticReportV3());
  const after = structuredClone(before);
  after.scannedAt = "2026-11-27T12:00:00.000Z";
  after.reportId = "20261216-1122334455667788";
  after.leadArm.httpStatus = after.leadArm.network[0].status = 403;
  assertRejected(after, /leadArm\.loadOutcome/, /HTTP 403.*lead visit/);
  const rules = ["keystrokes", "cname", "sgtm", "beacon-pii", "fingerprinting", "third-parties>5"];
  const policy = evaluatePolicyGatesV3(after, null, rules);
  assert.deepEqual(policy.decisions.map(d => d.kind), rules.map(() => "insufficient-evidence"));
  assert.equal(toPublicScanReportV3(after).highlights[0].id, "visit-incomplete");
  assert.equal(diffScanReportsV3(before, after).comparability.status, "insufficient-evidence");
  for (const outcome of ["http-error", "bot-wall", "consent-wall", "timeout"] as const) {
    after.leadArm.loadOutcome = outcome;
    assert.deepEqual(validateReportEvidenceV3(after), []);
  }
});

test("status validation separates top-level responses from subresource errors and absent responses", () => {
  const arm = makeSyntheticArmV3({ armId: "other" });
  const report = makeSyntheticReportV3({ comparisonArms: [arm] });
  arm.network[1].status = 503;
  for (const status of [200, 304, null]) {
    arm.httpStatus = status;
    assert.deepEqual(validateReportEvidenceV3(report), []);
  }
  for (const status of [undefined, 0, -1, 200.1, "200", 1000]) {
    Object.assign(arm, { httpStatus: status });
    assert.match(validateReportEvidenceV3(report).join(" "), /comparisonArms\[0\]\.httpStatus/);
  }
  arm.httpStatus = 503;
  assert.match(validateReportEvidenceV3(report).join(" "), /comparisonArms\[0\]\.loadOutcome/);
});

test("recomputed totals cannot turn contradictory party labels into either a violation or a pass", () => {
  const before = redactScanReportV3(makeSyntheticReportV3());
  for (const duplicate of [true, false]) {
    const after = structuredClone(before);
    after.scannedAt = "2026-11-27T12:00:00.000Z";
    after.reportId = "20261216-1122334455667788";
    const arm = after.leadArm;
    if (duplicate) arm.network.push({ ...arm.network[0], id: 3, thirdParty: true });
    else arm.network[1].thirdParty = false;
    arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: after.canonicalDomain });
    assert.equal(arm.summary.thirdPartyDomains, duplicate ? 2 : 0);
    assertRejected(after, /leadArm\.network\[\d+\]\.thirdParty/, /first-party and third-party labels/);
    const gates = evaluatePolicyGatesV3(after, null, ["third-parties>0", "third-parties>1"]);
    assert.ok(gates.decisions.every(d => d.kind === "insufficient-evidence"));
    assert.equal(diffScanReportsV3(before, after).comparability.families.network.status, "insufficient-evidence");
  }
});

test("a contradictory party label cannot create a new service regression", () => {
  const before = makeSyntheticReportV3();
  const arm = before.leadArm;
  arm.network.push({
    ...arm.network[0], id: 3,
    entity: { ...arm.network[1].entity!, entity: "Test CDN", category: "cdn-infra", matchedDomain: "shop.example" }
  });
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: before.canonicalDomain });
  assert.deepEqual(validateReportEvidenceV3(before), []);
  const after = structuredClone(before);
  after.scannedAt = "2026-11-27T12:00:00.000Z";
  after.reportId = "20261216-1122334455667788";
  after.leadArm.network[2].thirdParty = true;
  after.leadArm.summary = buildArmSummaryV3({ ...after.leadArm, firstPartyDomain: after.canonicalDomain });
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.cookies.status, "comparable");
  assert.deepEqual(diff.regressions, []);
  assert.equal(evaluatePolicyGatesV3(after, diff, ["new-entities"]).decisions[0].kind, "insufficient-evidence");
});

test("party labels are checked within each modern visit, independently of the target and redacted keys", () => {
  const arm = makeSyntheticArmV3({ armId: "other" });
  arm.conditions.shieldsMode = "standard";
  const report = makeSyntheticReportV3({ targetUrl: "https://start.example/", comparisonArms: [arm] });
  Object.assign(arm.network[0], syntheticRedirectsV3(report.targetUrl));
  const refresh = () => {
    arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
    report.comparisons = [buildComparisonDeltaV3(report.leadArm, arm, "shields-standard")];
  };
  refresh();
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.equal(toPublicScanReportV3(report).comparisons.length, 1);
  arm.network[1].thirdParty = false;
  refresh();
  assert.match(validateReportEvidenceV3(report).join(" "), /comparisonArms\[0\]\.network\[1\]\.thirdParty/);
  assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
  const gates = evaluatePolicyGatesV3(report, null, ["third-parties>5"], "all");
  assert.deepEqual(gates.decisions.map(d => d.kind), ["pass", "insufficient-evidence"]);
  report.provenance.scannerVersion = "sbl-v3.3.0";
  delete arm.network[0].redirectHops;
  assert.deepEqual(validateReportEvidenceV3(report), []);
  report.provenance.scannerVersion = "sbl-v3.5.0";
  arm.network[1].thirdParty = true;
  for (const req of arm.network) req.registrableDomain = "redacted-sentinel.example";
  refresh();
  assert.deepEqual(validateReportEvidenceV3(report), []);
});

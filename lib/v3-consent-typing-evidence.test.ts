import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, formatReportMarkdownV3, verifyReportV3Json } from "./v3/cli/formatters";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, storedReportV3Digest } from "./v3/redaction";
import { describeConsentEvidenceV3 } from "./v3/report-evidence";
import type { ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

function choice() {
  const report = redactScanReportV3(makeSyntheticReportV3());
  const { consent, conditions } = report.leadArm;
  consent.mode = conditions.consentMode = "reject-all";
  consent.banner.hasFirstLayerReject = true;
  consent.interaction = { attempted: true, clicked: true, layer: 1, clickedAtMs: 1300 };
  consent.verification.consistency = "inconclusive";
  return report;
}

function verify(report: ScanReportV3) {
  return verifyReportV3Json(JSON.stringify(report), { expectedSha256: storedReportV3Digest(report) });
}

test("matching digests cannot support a consent conflict without an opposing signal", () => {
  const report = choice();
  const { verification } = report.leadArm.consent;
  assert.deepEqual(verify(report).issues, []);
  verification.consistency = "contradicted";
  for (const candidate of [report, JSON.parse(serializeV3ReportForDownload(toPublicScanReportV3(report)))]) {
    const result = verify(candidate);
    assert.equal(result.digestMatched, true);
    assert.equal(result.ok, false);
    assert.match(result.issues.join(), /leadArm\.consent\.verification\.consistency/);
    assert.match(validateReportEvidenceV3(candidate, "reader")[0], /consent result for the lead visit/);
    assert.doesNotMatch(formatReportMarkdownV3(candidate), /flagged a conflict/);
    assert.doesNotMatch(renderReportV3PrintHtml(candidate), /flagged a conflict/);
  }
  verification.googleConsentMode = [{ adStorage: "granted", analyticsStorage: "granted", startedAtMs: 1599 }];
  assert.equal(verify(report).ok, false);
  verification.googleConsentMode[0].startedAtMs = 1600;
  assert.deepEqual(verify(report).issues, []);
  assert.match(describeConsentEvidenceV3(report.leadArm.consent), /flagged a conflict/);
  verification.consistency = "verified";
  assert.equal(verify(report).ok, false);
});

test("a modern consent judgment needs both a recorded choice and the corresponding evidence", () => {
  const report = choice();
  const { consent } = report.leadArm;
  consent.verification.cmpCookies = [{ cmp: "OneTrust", cookieName: "OptanonConsent", state: "denied" }];
  consent.verification.consistency = "verified";
  assert.deepEqual(verify(report).issues, []);
  for (const change of [
    (r: ScanReportV3) => { r.leadArm.conditions.consentMode = "accept-all"; },
    (r: ScanReportV3) => { r.leadArm.consent.interaction.attempted = false; },
    (r: ScanReportV3) => { r.leadArm.consent.interaction.layer = null; },
    (r: ScanReportV3) => { delete r.leadArm.consent.interaction.clickedAtMs; },
    (r: ScanReportV3) => { r.leadArm.consent.verification.consistency = "inconclusive"; },
    (r: ScanReportV3) => { r.leadArm.consent.verification.cmpCookies = []; }
  ]) {
    const copy = structuredClone(report);
    change(copy);
    assert.match(verify(copy).issues.join(), /leadArm\.consent\./);
  }
  assert.match(describeConsentEvidenceV3({
    ...consent, interaction: { ...consent.interaction, attempted: false }
  }), /cannot confirm/);
  const passive = makeSyntheticArmV3({ armId: "second" });
  passive.consent.verification.consistency = "verified";
  report.comparisonArms = [passive];
  assert.match(validateReportEvidenceV3(report)[0], /comparisonArms\[0\]\.consent\.verification/);
});

test("interrupted consent, unavailable click clocks and historical interpretations remain readable", () => {
  const report = choice();
  const { consent } = report.leadArm;
  report.leadArm.probes.consent = { status: "partial", reason: "arm-deadline-exceeded" };
  consent.verification.consistency = "unavailable";
  assert.deepEqual(verify(report).issues, []);
  delete consent.interaction.clickedAtMs;
  consent.verification.reason = "consent-click-time-unavailable";
  assert.deepEqual(verify(report).issues, []);
  assert.match(describeConsentEvidenceV3(consent), /click time could not be read/);
  const historical = choice();
  historical.provenance.scannerVersion = "sbl-v3.5.0";
  historical.leadArm.consent.verification.consistency = "verified";
  historical.leadArm.consent.verification.cmpCookies = [{ cmp: "TCF v2", cookieName: "euconsent-v2", state: "denied" }];
  assert.deepEqual(verify(historical).issues, []);
});

test("a complete typing test needs an exercised field in each modern visit", () => {
  const report = redactScanReportV3(makeSyntheticReportV3());
  const arm = report.leadArm;
  arm.keystrokes.fieldsTyped = 0;
  arm.keystrokes.fieldTypes = [];
  const result = verify(report);
  assert.equal(result.digestMatched, true);
  assert.equal(result.ok, false);
  assert.match(result.issues.join(), /leadArm\.keystrokes\.fieldsTyped/);
  const gate = () => evaluatePolicyGatesV3(report, null, ["keystrokes"]).decisions[0].kind;
  assert.equal(gate(), "insufficient-evidence");
  const second = structuredClone(arm);
  second.armId = "second";
  const pair = makeSyntheticReportV3({ comparisonArms: [second] });
  assert.match(validateReportEvidenceV3(pair, "reader")[0], /typing test for comparison visit 1/);
  arm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  assert.deepEqual(verify(report).issues, []);
  const ifPresent = () => evaluatePolicyGatesV3(report, null, ["keystrokes-if-present"]).decisions[0].kind;
  assert.equal(gate(), "insufficient-evidence");
  assert.equal(ifPresent(), "pass");
  arm.probes.keystrokes = { status: "partial", reason: "input-frame-unchecked" };
  assert.deepEqual(verify(report).issues, []);
  assert.equal(gate(), "insufficient-evidence");
  assert.equal(ifPresent(), "insufficient-evidence");
});

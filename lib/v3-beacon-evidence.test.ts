import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3 } from "./v3/redaction";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

function visit(...hosts: string[]) {
  const [page, template] = makeSyntheticArmV3().network;
  const requests = hosts.map((domain, i) => ({
    ...template, id: i + 2, domain, registrableDomain: "shop.example", thirdParty: false, entity: null,
    url: `https://${domain}/g/collect?v=2&tid=G-FIXTURE1&en=page_view&email=synthetic`
  }));
  const beacons = summarizeBeaconEventsV3(requests);
  assert.equal(beacons.length, hosts.length);
  const leadArm = makeSyntheticArmV3({ network: [page, ...requests], beacons });
  return redactScanReportV3(makeSyntheticReportV3({ leadArm }));
}

const rules = ["sgtm", "beacon-pii"];

test("CLI and SARIF report beacon fields without asserting delivery", () => {
  const report = visit("metrics.shop.example");
  const finding = () => {
    const gate = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
    assert.equal(gate.decisions[0].kind, "policy-violation");
    assert.equal(gate.decisions[0].message, "Beacon requests included personal-identifier fields (email).");
    const [run] = reportToSarifV3(report, null, undefined, gate).runs;
    const rule = run.tool.driver.rules.find(row => row.id === "SBL-BEACON-PII");
    assert.equal(rule?.shortDescription.text, "Tracking beacon request includes personal-identifier fields");
    const matches = run.results.filter(row => row.ruleId === "SBL-BEACON-PII");
    assert.equal(matches.length, 1);
    return matches[0].partialFingerprints;
  };
  const responded = finding();
  Object.assign(report.leadArm.network[1], { status: null, protocol: null, durationMs: null });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.deepEqual(finding(), responded);
});

test("a matching file digest cannot establish a beacon without a positive request count", () => {
  const report = visit("metrics.shop.example");
  const beacon = report.leadArm.beacons[0];
  assert.deepEqual(beacon.identifierCategories, ["email"]);
  assert.deepEqual(verifyReportV3Json(JSON.stringify(report)).issues, []);
  for (const requests of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "1", null, undefined]) {
    Object.assign(beacon, { requests });
    const raw = JSON.stringify(report);
    const result = verifyReportV3Json(raw, { expectedSha256: createHash("sha256").update(raw).digest("hex") });
    assert.equal(result.digestMatched, true);
    assert.equal(result.ok, false);
    assert.match(result.issues.join(), /leadArm\.beacons\[0\]\.requests/);
    const policy = evaluatePolicyGatesV3(report, null, rules);
    assert.deepEqual(policy.decisions.map(d => d.kind), ["insufficient-evidence", "insufficient-evidence"]);
    const findings = reportToSarifV3(report, null, undefined, policy).runs[0].results;
    assert.deepEqual(findings.map(f => f.ruleId), ["SBL-INCOMPLETE-SCAN"]);
    assert.deepEqual(findings[0].properties?.policyRules, rules);
    assert.equal(JSON.stringify(report), raw);
  }
  beacon.requests = Number.MAX_SAFE_INTEGER;
  assert.match(validateReportEvidenceV3(report).join(), /beacons\[0\].*request/);
  beacon.requests = 1;
  report.leadArm.beacons.push({ ...beacon, platform: "different" });
  assert.match(validateReportEvidenceV3(report).join(), /beacons\[1\].*request/);
});

test("invalid identifier categories cannot supply a clean result or an unsupported accusation", () => {
  const report = visit("metrics.shop.example");
  const beacon = report.leadArm.beacons[0];
  for (const identifierCategories of [["unknown"], null, "email", [1], ["email", "private-value"]]) {
    Object.assign(beacon, { identifierCategories });
    const issue = validateReportEvidenceV3(report, "reader")[0];
    assert.match(issue, /beacons\[0\]\.identifierCategories/);
    assert.doesNotMatch(issue, /private-value/);
    assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "insufficient-evidence");
    assert.deepEqual(reportToSarifV3(report).runs[0].results.map(f => f.ruleId), ["SBL-INCOMPLETE-SCAN"]);
  }
  beacon.identifierCategories = ["date_of_birth", "gender", "external_id"];
  assert.deepEqual(validateReportEvidenceV3(report), []);
  assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "pass");
});

test("a bad group leaves separate confirmed findings visible and prevents a false comparison", () => {
  const report = visit("a.shop.example", "b.shop.example");
  report.leadArm.beacons[0].requests = 0;
  const policy = evaluatePolicyGatesV3(report, null, rules);
  assert.deepEqual(policy.decisions.map(d => d.kind), ["policy-violation", "policy-violation"]);
  const findings = reportToSarifV3(report, null, undefined, policy).runs[0].results;
  assert.deepEqual(findings.map(f => f.ruleId), ["SBL-INCOMPLETE-SCAN", "SBL-SGTM-ENDPOINT", "SBL-BEACON-PII"]);
  for (const finding of findings.slice(1)) assert.match(finding.message.text, /b\.shop\.example/);
  const display = toPublicScanReportV3(report, "display").leadArm;
  assert.equal(display.probes.beacons.status, "partial");
  assert.deepEqual(display.beacons.map(b => b.endpointHost), ["b.shop.example"]);
  assert.equal(display.summary.serverSideTaggingEndpoints, 1);
  assert.equal(toPublicScanReportV3(report).leadArm.beacons[0].requests, 0);
  const html = renderReportV3PrintHtml(report);
  assert.doesNotMatch(html, /<td>a\.shop\.example<\/td>/);
  assert.match(html, /<td>b\.shop\.example<\/td>/);
  const clean = visit();
  report.reportId = "20261127-11112222333344445555666677778888";
  report.scannedAt = "2026-11-27T12:00:00.000Z";
  const diff = diffScanReportsV3(clean, report);
  assert.equal(diff.comparability.families.beacons.status, "insufficient-evidence");
  assert.deepEqual(diff.regressions, []);
});

test("a malformed comparison group cannot use a decoder gap to pass the endpoint check", () => {
  const arm = visit("metrics.shop.example").leadArm;
  arm.armId = "second";
  arm.beacons[0].requests = 0;
  arm.probes.beacons = { status: "partial", reason: "beacon-decoding-incomplete" };
  const report = makeSyntheticReportV3({ comparisonArms: [arm] });
  assert.match(validateReportEvidenceV3(report)[0], /comparisonArms\[0\]\.beacons\[0\]\.requests/);
  const policy = evaluatePolicyGatesV3(report, null, ["sgtm"], "all");
  assert.deepEqual(policy.decisions.map(d => d.kind), ["pass", "insufficient-evidence"]);
  const findings = reportToSarifV3(report, null, undefined, policy).runs[0].results;
  assert.deepEqual(findings.map(f => [f.ruleId, f.properties?.armId]), [["SBL-INCOMPLETE-SCAN", "second"]]);
});

test("a historical Zaraz POST without a group cannot establish the absence of contact fields", () => {
  const [document, row] = makeSyntheticArmV3().network;
  const request = { ...row, url: "https://shop.example/cdn-cgi/zaraz/t", domain: "shop.example",
    registrableDomain: "shop.example", thirdParty: false, entity: null, method: "POST" };
  const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network: [document, request], beacons: [] }) });
  report.provenance.scannerVersion = "sbl-v3.30.0";
  const original = JSON.stringify(report);
  const display = toPublicScanReportV3(report, "display").leadArm;
  assert.equal(display.probes.beacons.reason, "payload-inspection-incomplete");
  assert.deepEqual(display.beacons, []);
  assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "insufficient-evidence");
  assert.equal(JSON.stringify(report), original);
  for (const method of ["GET", "OPTIONS"]) {
    report.leadArm.network[1].method = method;
    assert.equal(toPublicScanReportV3(report, "display").leadArm.probes.beacons.status, "complete");
  }
});

test("an unread body cannot clear the contact gate and recognized Zaraz fields never retain values", () => {
  const fixture = (url: string, postData: string, incompleteBody = false) => {
    const beacons = summarizeBeaconEventsV3([{ url, method: "POST", postData, incompleteBody,
      thirdParty: !url.includes("shop.example"), phase: "passive-load" }]);
    const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ beacons }) });
    assert.equal(beacons.length, 1);
    assert.doesNotMatch(JSON.stringify(report), /fixture@example|example-event/);
    return report;
  };
  const gate = (r: ReturnType<typeof fixture>) => evaluatePolicyGatesV3(r, null, ["beacon-pii"]).decisions[0].kind;
  const zaraz = "https://shop.example/cdn-cgi/zaraz/t";
  const email = fixture(zaraz, JSON.stringify({ client: { __zarazTrack: "example-event", email: "fixture@example.org" } }));
  assert.deepEqual(email.leadArm.beacons[0].identifierCategories, ["email"]);
  assert.equal(gate(email), "policy-violation");
  const fieldOnly = fixture(zaraz, '{"client":{"email":"fixture@example.org"}}');
  assert.deepEqual(fieldOnly.leadArm.beacons[0].events, []);
  assert.equal(fieldOnly.leadArm.beacons[0].complete, false);
  assert.equal(gate(fieldOnly), "policy-violation");
  assert.equal(gate(fixture(zaraz, '{"system":{},"client":{"email":"fixture@example.org","email":""}}')),
    "insufficient-evidence");
  assert.equal(gate(fixture(zaraz, '{"client":{"__zarazTrack":"example-event","fields":[{"phone":"555"}]}}')), "policy-violation");
  assert.equal(gate(fixture(zaraz, '{"system":{}}', true)), "insufficient-evidence");
  const clean = fixture(zaraz, '{"system":{}, "client":{"email":"  "}}');
  assert.equal(gate(clean), "pass");
  clean.provenance.scannerVersion = "sbl-v3.30.0";
  assert.equal(gate(clean), "insufficient-evidence");
  assert.equal(toPublicScanReportV3(clean, "display").leadArm.beacons[0].complete, false);
  assert.equal(clean.leadArm.beacons[0].complete, true);
  const clarity = fixture("https://c.clarity.ms/collect", "opaque");
  assert.equal(gate(clarity), "insufficient-evidence");
  assert.equal(clarity.leadArm.beacons[0].complete, false);
  const unread = visit("metrics.shop.example");
  Object.assign(unread.leadArm.beacons[0], { complete: false, events: [], identifierCategories: [] });
  const row = renderReportV3PrintHtml(unread).split("<tr>").find(line => line.includes(">metrics.shop.example<"));
  assert.match(row ?? "", /<td>Not fully read<\/td><td>Not fully read<\/td>/);
});

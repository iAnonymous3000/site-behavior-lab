import assert from "node:assert/strict";
import { test } from "node:test";
import { makeCompleteProbesV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { toPublicScanReportV3 } from "./v3/public-report";
import { summarizeBeaconEventsV3, type BeaconInputV3 } from "./v3/probes/beacons";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { resolveNetworkCoverageV3 } from "./v3/scanner/probe-coverage";
import type { BeaconEventSummaryV3, ProbeCoverageV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

const email = "fixture@example.invalid";
const message = JSON.stringify({ event: "Page View", properties: { email } });
const data = Buffer.from(message).toString("base64");
const mixpanel: BeaconInputV3 = {
  url: "https://api.mixpanel.com/track", method: "POST", phase: "passive-load",
  thirdParty: true, contentType: "application/x-www-form-urlencoded"
};
const form = (params: Record<string, string>): BeaconInputV3 => ({
  ...mixpanel, postData: new URLSearchParams(params).toString()
});
const unreadable = form({ data: "unreadable" });
const observed = form({ data, verbose: "1" });

function visit(beacons: BeaconEventSummaryV3[], probe: ProbeCoverageV3 = { status: "complete" }) {
  const [document, request] = makeSyntheticArmV3().network;
  const requests = Array.from({ length: beacons[0].requests }, (_, i) => ({
    ...request, id: i + 2, url: mixpanel.url, domain: "api.mixpanel.com", registrableDomain: "mixpanel.com", entity: null
  }));
  const arm = makeSyntheticArmV3({
    network: [document, ...requests], beacons, probes: makeCompleteProbesV3({ beacons: probe }),
    policy: {
      url: "https://shop.example/privacy", textLength: 1500, language: "en", fromIframe: false,
      claims: [], mentionedEntities: [], unmentionedEntities: []
    }
  });
  return makeSyntheticReportV3({ leadArm: arm });
}

function coverage(beacons: BeaconEventSummaryV3[], incompleteBeaconPayload = false) {
  const input = {
    beacons, incompleteBeaconPayload, omittedRequests: 0, omittedWs: 0, omittedActiveInputWs: 0,
    omittedRedirectHops: 0, cacheDisableFailed: false, hasUnobservedWorkers: false,
    workerChannelUnavailable: false, fieldsTyped: 1
  };
  return resolveNetworkCoverageV3(makeCompleteProbesV3(), input);
}

test("Mixpanel data is independent of form parameter order and preserves the other accepted encodings", () => {
  const expected = summarizeBeaconEventsV3([observed]);
  assert.deepEqual(expected[0].identifierCategories, ["email"]);
  assert.equal(expected[0].complete, true);
  for (const input of [
    form({ verbose: "1", data }), form({ verbose: "1", data, ip: "0" }),
    form({ verbose: "1", data: message }), { ...mixpanel, postData: data },
    { ...mixpanel, postData: message, contentType: "application/json" },
    { ...mixpanel, url: mixpanel.url + "?" + new URLSearchParams({ verbose: "1", data }) }
  ]) {
    const rows = summarizeBeaconEventsV3([input]);
    assert.deepEqual(rows, expected);
    assert.equal(JSON.stringify(rows).includes(email), false);
    assert.equal(JSON.stringify(rows).includes(data), false);
  }
  const [literal] = summarizeBeaconEventsV3([{
    ...mixpanel, contentType: "application/json", postData: JSON.stringify({ event: "view&data=" + data + "&" })
  }]);
  assert.deepEqual(literal.identifierCategories, []);
  const before = visit(summarizeBeaconEventsV3([form({ verbose: "1", data })]));
  const after = visit(expected);
  after.reportId = "20261127-11112222333344445555666677778888";
  after.scannedAt = "2026-11-27T12:00:00.000Z";
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.families.beacons.status, "comparable");
  assert.deepEqual(diff.regressions, []);
  for (const report of [before, after]) {
    assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
  }
});

test("an unreadable beacon prevents a clean contact-field verdict, without affecting endpoint checks", () => {
  const beacons = summarizeBeaconEventsV3([unreadable]);
  assert.equal(beacons[0].complete, false);
  const partial = { status: "partial" as const, reason: "beacon-decoding-incomplete" };
  assert.deepEqual(coverage(beacons), makeCompleteProbesV3({ beacons: partial }));
  assert.deepEqual(coverage(beacons, true).beacons, { status: "partial", reason: "payload-inspection-incomplete" });
  for (const probe of [{ status: "complete" as const }, partial]) {
    const report = visit(beacons, probe);
    assert.deepEqual(validateReportEvidenceV3(report), []);
    const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii", "sgtm", "keystrokes", "third-parties>10"]);
    assert.deepEqual(policy.decisions.map(d => d.kind), ["insufficient-evidence", "pass", "pass", "pass"]);
    assert.deepEqual(toPublicScanReportV3(report).leadArm.probes.beacons, probe);
    assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.probes.beacons, partial);
    for (const gate of [undefined, policy]) {
      const findings = reportToSarifV3(report, null, undefined, gate).runs[0].results;
      assert.deepEqual(findings.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
      assert.deepEqual(findings[0].properties?.beaconsProbe, partial);
      assert.deepEqual(findings[0].properties?.policyRules, gate ? ["beacon-pii"] : undefined);
    }
    const mixed = summarizeBeaconEventsV3([unreadable, observed]);
    assert.equal(mixed[0].complete, false);
    assert.equal(evaluatePolicyGatesV3(visit(mixed, probe), null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
  }
});

test("an incomplete saved beacon cannot supply the negative side of a new contact-data regression", () => {
  const saved = visit(summarizeBeaconEventsV3([unreadable]));
  const current = visit(summarizeBeaconEventsV3([observed]));
  current.reportId = "20261127-11112222333344445555666677778888";
  current.scannedAt = "2026-11-27T12:00:00.000Z";
  const bytes = JSON.stringify(saved);
  for (const [before, after] of [[saved, current], [current, saved]]) {
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.families.beacons.status, "insufficient-evidence");
    assert.equal(diff.comparability.families.network.status, "comparable");
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(evaluatePolicyGatesV3(after, diff, ["regressions"]).decisions.map(d => d.kind), ["insufficient-evidence"]);
  }
  assert.equal(JSON.stringify(saved), bytes);
  const clean = visit(summarizeBeaconEventsV3([form({ data: JSON.stringify({ event: "Page View" }) })]));
  assert.deepEqual(diffScanReportsV3(clean, current).regressions.map(r => r.kind), ["new-beacon-identifiers"]);
});

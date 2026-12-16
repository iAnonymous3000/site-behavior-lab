import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { diffToSarifV3, reportToSarifV3 } from "./v3/cli/sarif";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import type { ScanArmV3 } from "./v3/schema";

function visit(armId: string, sends: number) {
  const arm = makeSyntheticArmV3({ armId });
  arm.keystrokes.leaks = Array.from({ length: sends }, (): ScanArmV3["keystrokes"]["leaks"][number] => ({
    domain: "tracker.example", registrableDomain: "tracker.example", thirdParty: true,
    transport: "http-body", encoding: "plain-email", phase: "active-input"
  }));
  arm.summary.keystrokeLeaksCount = sends;
  return arm;
}

test("all-visit SARIF labels actual observations and keeps fingerprints stable across visit order", () => {
  const report = makeSyntheticReportV3({
    leadArm: visit("baseline", 1),
    comparisonArms: [visit("gpc-enabled", 2), visit("shields-standard", 1)]
  });
  report.comparisonArms[0].finalUrl = "https://shop.example/gpc?private-key=secret#private-fragment";
  const [lead] = reportToSarifV3(report).runs;
  assert.equal(lead.results.length, 1);
  assert.equal(lead.properties, undefined);
  const run = () => reportToSarifV3(report, null, "scan.json",
    evaluatePolicyGatesV3(report, null, ["keystrokes"], "all")).runs[0];
  const all = run();
  assert.deepEqual(all.results.map(r => r.properties?.armId), ["baseline", "gpc-enabled", "gpc-enabled", "shields-standard"]);
  assert.deepEqual(all.tool.driver.rules.map(r => r.id), ["SBL-KEYSTROKE-EXFIL"]);
  assert.equal(all.properties?.policy.decisions.length, 3);
  assert.equal(all.results[1].properties?.targetUrl, "https://shop.example/gpc");
  assert.doesNotMatch(JSON.stringify(all), /private-key|private-fragment/);
  assert.match(report.comparisonArms[0].finalUrl, /private-key/);
  for (const result of all.results) {
    assert.ok(result.message.text.startsWith(`[${result.properties?.armId}]`));
    assert.deepEqual(result.properties?.policyRules, ["keystrokes"]);
    assert.equal(result.locations[0].physicalLocation.artifactLocation.uri, "scan.json");
  }
  const hashes = (r: typeof all) => r.results.map(item => item.partialFingerprints.primaryLocationLineHash);
  assert.equal(new Set(hashes(all)).size, 4);
  assert.equal(hashes(all)[0], hashes(lead)[0]);
  report.comparisonArms.reverse();
  assert.deepEqual(hashes(run()).sort(), hashes(all).sort());
  assert.deepEqual(hashes(reportToSarifV3(report, null, undefined, { scope: "all", decisions: [] }).runs[0]).sort(),
    hashes(all).sort());
});

test("SARIF surfaces threshold failures, partial checks and missing visits without duplicating covered warnings", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.keystrokes = { status: "partial", reason: "input-readback-failed" };
  const policy = evaluatePolicyGatesV3(report, null, ["third-parties>0", "keystrokes", "keystrokes"], "all", ["gpc-enabled"]);
  const [run] = reportToSarifV3(report, null, undefined, policy).runs;
  assert.deepEqual(run.results.map(r => [r.properties?.armId, r.ruleId, r.level]), [
    ["baseline", "SBL-POLICY-VIOLATION", "error"],
    ["baseline", "SBL-INCOMPLETE-SCAN", "warning"],
    ["gpc-enabled", "SBL-INCOMPLETE-SCAN", "warning"]
  ]);
  assert.match(run.results[0].message.text, /third-parties>0/);
  assert.match(run.results[1].message.text, /typed test values did not remain/);
  assert.match(run.results[2].message.text, /requested visit was not recorded/);
  const lead = report.leadArm;
  lead.probes.keystrokes.reason = "typing-dispatch-unconfirmed";
  lead.probes.fingerprinting = { status: "partial" };
  const gates = evaluatePolicyGatesV3(report, null, ["keystrokes", "fingerprinting"]);
  const warnings = reportToSarifV3(report, null, undefined, gates).runs[0].results;
  assert.deepEqual(warnings.map(r => r.properties?.policyRules), [["keystrokes"], ["fingerprinting"]]);
});

test("one network omission carries every affected policy rule", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network.omittedCount = 1;
  const rules = ["keystrokes", "cname", "third-parties>10"];
  const policy = evaluatePolicyGatesV3(report, null, rules);
  const [run] = reportToSarifV3(report, null, undefined, policy).runs;
  assert.deepEqual(run.results.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
  assert.match(run.results[0].message.text, /incomplete \(1 omitted\)/);
  assert.deepEqual(run.results[0].properties?.policyRules, rules);
});

test("SARIF attaches baseline decisions once to the lead comparison and excludes unrelated gaps", () => {
  const baseline = makeSyntheticReportV3({ reportId: "20261126-99999999111111113333333344444444" });
  const report = makeSyntheticReportV3({ leadArm: visit("baseline", 1), comparisonArms: [visit("gpc-enabled", 1)] });
  report.leadArm.probes.fingerprinting.status = "partial";
  report.leadArm.probes.cookies.status = "partial";
  const diff = diffScanReportsV3(baseline, report);
  const policy = evaluatePolicyGatesV3(report, diff, ["regressions"], "all");
  const [scan] = reportToSarifV3(report, diff, undefined, policy).runs;
  const [standalone] = diffToSarifV3(diff, undefined, { ...policy, scope: "lead" }).runs;
  assert.deepEqual(scan.properties?.policy.decisions.map(d => [d.armId, d.kind]), [
    [null, "policy-violation"], [null, "insufficient-evidence"]
  ]);
  assert.equal(scan.results.filter(r => r.ruleId === "SBL-REGRESSION").length, 1);
  assert.equal(scan.results.length, standalone.results.length + 2);
  assert.deepEqual(standalone.results.find(r => r.properties?.family === "fingerprinting")?.properties?.policyRules, ["regressions"]);
  assert.equal(standalone.results.find(r => r.properties?.family === "cookies")?.properties?.policyRules, undefined);
  const missing = evaluatePolicyGatesV3(report, null, ["regressions"], "all");
  const gaps = reportToSarifV3(report, null, undefined, missing).runs[0].results
    .filter(r => r.ruleId === "SBL-DIFF-INSUFFICIENT-EVIDENCE");
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].message.text, /requires --diff/);
});

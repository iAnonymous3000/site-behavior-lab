import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, formatDiffMarkdownV3, formatReportMarkdownV3 } from "./v3/cli/formatters";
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

function readbackVisit(sends: number) {
  const arm = visit("baseline", sends);
  arm.keystrokes.countingUnit = "request-or-frame";
  arm.keystrokes.fieldsTyped = 0;
  arm.keystrokes.fieldTypes = [];
  arm.probes.keystrokes = { status: sends ? "partial" : "skipped", reason: "input-readback-failed", omittedCount: 1 };
  return makeSyntheticReportV3({ leadArm: arm });
}

test("a transmission before the field cleared survives partial coverage in Markdown, policy and SARIF", () => {
  const report = readbackVisit(1);
  const policy = evaluatePolicyGatesV3(report, null, ["keystrokes"]);
  assert.equal(policy.decisions[0].kind, "policy-violation");
  const markdown = formatReportMarkdownV3(report);
  assert.match(markdown, /Typing test transmissions .*\| at least 1 /);
  assert.doesNotMatch(markdown, /not tested|0 fields/i);
  for (const gate of [undefined, policy]) {
    const { results } = reportToSarifV3(report, null, undefined, gate).runs[0];
    assert.equal(results.length, 2);
    const warning = results.find(r => r.ruleId === "SBL-INCOMPLETE-SCAN");
    assert.deepEqual(warning?.properties?.keystrokesProbe, report.leadArm.probes.keystrokes);
    assert.equal(warning?.level, "warning");
    const finding = results.find(r => r.ruleId === "SBL-KEYSTROKE-EXFIL");
    assert.equal(finding?.level, "error");
    assert.deepEqual(finding?.properties?.policyRules, gate && ["keystrokes"]);
  }
  report.provenance.scannerVersion = "sbl-v3.1.0";
  assert.match(formatReportMarkdownV3(report), /Withheld \(older or unrecognized scanner version\)/);
  assert.doesNotMatch(JSON.stringify(reportToSarifV3(report)), /SBL-KEYSTROKE-EXFIL|tracker\.example/);
  const skipped = readbackVisit(0);
  assert.match(formatReportMarkdownV3(skipped), /not tested \(0 fields\)/);
  assert.equal(evaluatePolicyGatesV3(skipped, null, ["keystrokes"]).decisions[0].kind, "insufficient-evidence");
});

test("watch comparisons with a transmission and failed readback never infer a regression or an untested visit", () => {
  const observed = readbackVisit(1);
  observed.reportId = "20261126-11112222333344445555666677778889";
  for (const other of [makeSyntheticReportV3(), readbackVisit(0), readbackVisit(2)]) {
    for (const [before, after] of [[observed, other], [other, observed]]) {
      const diff = diffScanReportsV3(before, { ...after, scannedAt: "2026-11-27T12:00:00.000Z" });
      assert.equal(diff.comparability.families.keystrokes.status, "insufficient-evidence");
      assert.ok(!diff.regressions.some(r => r.kind === "new-keystroke-leak"));
      const markdown = formatDiffMarkdownV3(diff);
      assert.match(markdown, /Typing test transmissions \| Not comparable/);
      const where = other.leadArm.keystrokes.leaks.length ? "both visits" :
        before === observed ? "the baseline visit" : "the current visit";
      for (const text of [markdown, JSON.stringify(diffToSarifV3(diff))]) {
        assert.ok(text.includes(`at least one pre-submission transmission in ${where}`));
        assert.match(text, /did not remain|did not stay/);
        assert.doesNotMatch(text, /could not run|0 fields|not tested/i);
      }
    }
  }
});

test("lead-only SARIF paths are URI paths, and repeated results and visit IDs remain distinct", () => {
  const report = makeSyntheticReportV3({ leadArm: visit("baseline", 2), comparisonArms: [visit("baseline", 1)] });
  const [lead] = reportToSarifV3(report, null, "folder/a b#%?.json").runs;
  assert.equal(lead.results.length, 2);
  assert.equal(lead.results[0].locations[0].physicalLocation.artifactLocation.uri, "folder/a%20b%23%25%3F.json");
  const [all] = reportToSarifV3(report, null, undefined, { scope: "all", decisions: [] }).runs;
  assert.deepEqual(all.results.map(r => r.properties?.armIndex), [0, 0, 1]);
  assert.equal(new Set(all.results.map(r => r.partialFingerprints.primaryLocationLineHash)).size, 3);
});

test("SARIF identifies a missing named typing scenario and a failed WebSocket observer", () => {
  const report = makeSyntheticReportV3();
  const { probes } = report.leadArm;
  probes.websockets = { status: "unavailable", reason: "cdp-attach-failed" };
  assert.match(reportToSarifV3(report).runs[0].results[0].message.text, /WebSocket/);
  probes.websockets = { status: "complete" };
  probes.keystrokes = { status: "skipped", reason: "input-scenario-missing" };
  report.leadArm.keystrokes.fieldsTyped = 0;
  assert.match(reportToSarifV3(report).runs[0].results[0].message.text, /scenario/);
});

test("all-visit SARIF labels actual observations and keeps fingerprints stable across visit order", () => {
  const report = makeSyntheticReportV3({
    leadArm: visit("baseline", 1),
    comparisonArms: [visit("gpc-enabled", 2), visit("shields-standard", 1)]
  });
  report.comparisonArms[0].finalUrl = "https://shop.example/gpc?private-key=secret#private-fragment";
  const [lead] = reportToSarifV3(report).runs;
  assert.equal(lead.results.length, 1);
  assert.deepEqual(lead.properties, { reportId: report.reportId, scannedAt: report.scannedAt, finalUrl: "https://shop.example/" });
  const run = () => reportToSarifV3(report, null, "scan.json",
    evaluatePolicyGatesV3(report, null, ["keystrokes"], "all")).runs[0];
  const all = run();
  assert.deepEqual(all.results.map(r => r.properties?.armId), ["baseline", "gpc-enabled", "gpc-enabled", "shields-standard"]);
  assert.deepEqual(all.tool.driver.rules.map(r => r.id), ["SBL-KEYSTROKE-EXFIL"]);
  assert.equal(all.properties?.policy?.decisions.length, 3);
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
  report.scannedAt = "2026-11-27T12:00:00.000Z";
  const diff = diffScanReportsV3(baseline, report);
  const policy = evaluatePolicyGatesV3(report, diff, ["regressions"], "all");
  const [scan] = reportToSarifV3(report, diff, undefined, policy).runs;
  const [standalone] = diffToSarifV3(diff, undefined, { ...policy, scope: "lead" }).runs;
  assert.deepEqual(scan.properties?.policy?.decisions.map(d => [d.armId, d.kind]), [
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

test("SARIF keeps probe gaps separate from alerts and from the policy exit status", () => {
  const arm = visit("gpc-enabled", 0);
  arm.probes.policy = { status: "partial", reason: "policy-private-value", omittedCount: 3 };
  arm.probes.cname = { status: "skipped" };
  arm.probes.fingerprinting = { status: "unavailable" };
  Object.assign(arm.probes, { "private-field": { status: "unavailable" } });
  arm.probes.beacons = { status: "partial", reason: "beacon-decoding-incomplete" };
  const report = makeSyntheticReportV3({ leadArm: visit("baseline", 0), comparisonArms: [arm] });
  const [lead] = reportToSarifV3(report).runs;
  assert.deepEqual(lead.properties, { reportId: report.reportId, scannedAt: report.scannedAt, finalUrl: "https://shop.example/" });
  const [all] = reportToSarifV3(report, null, "scan.json", evaluatePolicyGatesV3(report, null, [], "all")).runs;
  assert.deepEqual(all.results.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
  assert.doesNotMatch(JSON.stringify(all), /policy-private-value|private-field/);
  const gaps = all.properties?.incompleteChecks;
  assert.ok(Array.isArray(gaps));
  assert.equal(gaps.length, 3);
  assert.ok(gaps.every(g => g.armIndex === 1 && g.armId === "gpc-enabled"));
  assert.deepEqual(gaps.map(g => g.probe).sort(), ["beacons", "fingerprinting", "policy"]);
  assert.equal(gaps.find(g => g.probe === "policy")?.omittedCount, 3);
  assert.equal(gaps.find(g => g.probe === "fingerprinting")?.status, "unavailable");
  assert.match(gaps.find(g => g.probe === "beacons")?.reason ?? "", /decode|inspect|read|analytics/i);
});

test("Markdown treats off-line report labels as single-line text", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const label = "<img src=x>|[go](https://bad.invalid/)\n# title";
  report.provenance.egressRegion = "x`" + label + "`";
  arm.consent.banner.cmp = "CMP " + label;
  arm.probes.adblockLists = { status: "partial", omittedCount: 2 };
  arm.network[1].shields.list = "List " + label;
  const md = formatReportMarkdownV3(report);
  assert.match(md, /CMP &lt;img/);
  assert.match(md, /List &lt;img/);
  assert.match(md, /2 omitted/);
  assert.doesNotMatch(md, /<img|\[go\]\(|\n# title/);
});

test("a fingerprinting policy failure raises only the elevated SARIF result and identifies the redacted visit", () => {
  const report = makeSyntheticReportV3({ finalUrl: "https://shop.example/?token=private-value#private-fragment" });
  report.leadArm.fingerprinting = [{
    kind: "canvas", count: 1, realms: ["main"], apis: ["canvas2d.toDataURL"],
    scriptDomains: ["fp.example.com"], evidence: {}
  }];
  report.leadArm.loadOutcome = "bot-wall";
  const gates = evaluatePolicyGatesV3(report, null, ["fingerprinting"]);
  assert.match(gates.decisions[0].message, /blocked by a challenge/);
  const result = (gate: boolean) => reportToSarifV3(report, null, undefined, gate ? gates : undefined).runs[0];
  const before = result(false);
  const after = result(true);
  const fp = (run: typeof before) => run.results.find(r => r.ruleId === "SBL-FINGERPRINTING");
  assert.equal(fp(before)?.level, "warning");
  assert.equal(fp(after)?.level, "error");
  assert.deepEqual(fp(after)?.partialFingerprints, fp(before)?.partialFingerprints);
  assert.equal(after.properties?.reportId, report.reportId);
  assert.doesNotMatch(JSON.stringify(after), /private-value|private-fragment/);
});

test("lead coverage stays under the lead summary before per-visit questions", () => {
  const report = makeSyntheticReportV3({ comparisonArms: [visit("gpc-enabled", 0)] });
  report.leadArm.probes.policy = { status: "partial", reason: "policy-private-value", omittedCount: 1 };
  const md = formatReportMarkdownV3(report);
  assert.match(md, /Check coverage notes:[\s\S]*## Visit comparisons[\s\S]*## Visit 2 · Questions to check/);
  assert.doesNotMatch(md.split("## Visit 2 · Questions to check")[1], /Check coverage notes:|Top Recorded Request Initiators/);
});

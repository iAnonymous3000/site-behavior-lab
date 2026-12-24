import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { runSblCli, type CliOutputFormatV3 } from "./v3/cli";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { reportToSarifV3, type SarifLogV210 } from "./v3/cli/sarif";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { formatProbeReasonV3, type ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

async function scan(report: ScanReportV3, format: CliOutputFormatV3, ...flags: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runSblCli(["scan", report.targetUrl, "--format", format, ...flags], {
    scanImpl: async () => report,
    closeBrowserImpl: async () => {},
    stdout: s => { stdout += s; },
    stderr: s => { stderr += s; }
  });
  return { code, stdout, stderr };
}

for (const reason of [
  "payload-inspection-incomplete",
  "websocket-cap-reached",
  "websocket-frame-cap-reached",
  "typing-cname-unresolved",
  "typing-dispatch-unconfirmed"
]) {
  test(`SARIF explains ${reason} once with or without a typing gate`, () => {
    const report = makeSyntheticReportV3();
    const probe = { status: "partial" as const, reason, ...(reason.startsWith("websocket") ? { omittedCount: 2 } : {}) };
    report.leadArm.probes.keystrokes = probe;
    assert.deepEqual(validateReportEvidenceV3(report), []);
    const policy = evaluatePolicyGatesV3(report, null, ["keystrokes", "keystrokes"]);
    assert.ok(policy.decisions.every(d => d.kind === "insufficient-evidence"));
    for (const gate of [undefined, policy]) {
      const [run] = reportToSarifV3(report, null, undefined, gate).runs;
      assert.deepEqual(run.results.map(r => [r.ruleId, r.level]), [["SBL-INCOMPLETE-SCAN", "warning"]]);
      const [warning] = run.results;
      assert.match(warning.message.text, /typing test/i);
      assert.ok(warning.message.text.includes(formatProbeReasonV3(reason)!));
      assert.deepEqual(warning.properties?.keystrokesProbe, probe);
      assert.deepEqual(warning.properties?.policyRules, gate ? ["keystrokes"] : undefined);
    }
  });
}

test("passive omissions, skipped typing and withheld legacy results do not trigger typing warnings", () => {
  const report = makeSyntheticReportV3();
  const { probes } = report.leadArm;
  probes.websockets = { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 };
  probes.beacons = { status: "partial", reason: "payload-inspection-incomplete" };
  const rules = () => reportToSarifV3(report).runs[0].results.map(r => r.ruleId);
  assert.deepEqual(rules(), []);
  probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  assert.deepEqual(rules(), []);
  report.provenance.scannerVersion = "sbl-v3.1.0";
  probes.keystrokes = { status: "partial", reason: "payload-inspection-incomplete" };
  assert.deepEqual(rules(), ["SBL-OLDER-SCANNER"]);
});

test("one visit warning carries both the typing and network gaps with their affected gates", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 4 };
  report.leadArm.probes.keystrokes = { status: "partial", reason: "websocket-frame-cap-reached", omittedCount: 2 };
  const rules = ["keystrokes", "third-parties>10"];
  const policy = evaluatePolicyGatesV3(report, null, rules);
  const [run] = reportToSarifV3(report, null, undefined, policy).runs;
  assert.deepEqual(run.results.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
  const [warning] = run.results;
  assert.match(warning.message.text, /network capture.*typing test.*WebSocket frame/);
  assert.deepEqual(warning.properties?.policyRules, rules);
  assert.deepEqual(warning.properties?.networkProbe, report.leadArm.probes.network);
  assert.deepEqual(warning.properties?.keystrokesProbe, report.leadArm.probes.keystrokes);
});

test("a typing coverage gap is informational by default and agrees with the gated CLI across formats", async () => {
  const report = makeSyntheticReportV3();
  const probe = { status: "partial" as const, reason: "payload-inspection-incomplete" };
  report.leadArm.probes.keystrokes = probe;
  const plain = await scan(report, "sarif");
  assert.equal(plain.code, 0);
  assert.equal(plain.stderr, "");
  assert.deepEqual((JSON.parse(plain.stdout) as SarifLogV210).runs[0].results.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
  for (const format of ["json", "markdown", "sarif"] as const) {
    const { code, stdout, stderr } = await scan(report, format, "--fail-on", "keystrokes");
    assert.equal(code, 3, stderr);
    assert.ok(stderr.includes(formatProbeReasonV3(probe.reason)!));
    if (format === "json") {
      const { leadArm } = JSON.parse(stdout) as ScanReportV3;
      assert.deepEqual(leadArm.probes.keystrokes, probe);
      assert.equal(leadArm.summary.keystrokeLeaksCount, 0);
    } else {
      assert.ok(stdout.includes(formatProbeReasonV3(probe.reason)!));
    }
  }
});

test("a comparison visit keeps both a confirmed send and the gap without making the gap a policy violation", async () => {
  const gpc = makeSyntheticArmV3({ armId: "gpc-enabled" });
  gpc.conditions.gpcEnabled = gpc.gpcPageReadback = true;
  gpc.network[0].requestHeaders.secGpc = "1";
  gpc.probes.keystrokes = { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 };
  gpc.network[1].phase = "active-input";
  gpc.keystrokes.leaks.push({
    domain: "www.google-analytics.com", registrableDomain: "google-analytics.com", thirdParty: true,
    transport: "http-body", encoding: "plain", phase: "active-input"
  });
  gpc.summary = buildArmSummaryV3(gpc);
  const report = makeSyntheticReportV3({ comparisonArms: [gpc] });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const gates = ["--compare", "gpc", "--fail-on", "keystrokes"];
  const lead = await scan(report, "sarif", ...gates);
  assert.equal(lead.code, 0, lead.stderr);
  assert.deepEqual((JSON.parse(lead.stdout) as SarifLogV210).runs[0].results, []);
  const all = await scan(report, "sarif", ...gates, "--scope", "all");
  assert.equal(all.code, 2, all.stderr);
  const [run] = (JSON.parse(all.stdout) as SarifLogV210).runs;
  assert.deepEqual(run.results.map(r => [r.properties?.armId, r.ruleId, r.level, r.properties?.policyRules]), [
    ["gpc-enabled", "SBL-INCOMPLETE-SCAN", "warning", undefined],
    ["gpc-enabled", "SBL-KEYSTROKE-EXFIL", "error", ["keystrokes"]]
  ]);
  assert.deepEqual(run.properties?.policy?.decisions.map(d => d.kind), ["pass", "policy-violation"]);
});

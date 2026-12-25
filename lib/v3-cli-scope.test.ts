import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { agentTypingObservation } from "./v3/agent-reports";
import { evaluateFailOnRulesV3, evaluatePolicyGatesV3, formatReportMarkdownV3 } from "./v3/cli/formatters";
import { runSblCli } from "./v3/cli";
import type { SarifLogV210 } from "./v3/cli/sarif";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import type { ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

// A direct observation can survive even when no comparison delta was published.
function visits() {
  const gpc = makeSyntheticArmV3({ armId: "gpc-enabled", label: "Global Privacy Control" });
  gpc.conditions.gpcEnabled = gpc.gpcPageReadback = true;
  gpc.network[0].requestHeaders.secGpc = "1";
  const report = makeSyntheticReportV3({ comparisonArms: [gpc] });
  return { report, gpc };
}

async function scan(report: ScanReportV3, ...flags: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runSblCli(["scan", report.targetUrl, "--format", "sarif", "--compare", "gpc", ...flags], {
    scanImpl: async () => report,
    closeBrowserImpl: async () => {},
    stdout: s => { stdout += s; },
    stderr: s => { stderr += s; }
  });
  const run = (JSON.parse(stdout) as SarifLogV210).runs[0];
  return { code, stderr, run, policy: run.properties?.policy };
}

test("scan gates the lead by default and identifies a comparison-only transmission with --scope all", async () => {
  const { report, gpc } = visits();
  gpc.network[1].phase = "active-input";
  gpc.keystrokes.leaks.push({
    domain: "www.google-analytics.com", registrableDomain: "google-analytics.com", thirdParty: true,
    phase: "active-input", transport: "http-body", encoding: "plain"
  });
  gpc.summary = buildArmSummaryV3(gpc);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  for (const flags of [[], ["--scope", "lead"]]) {
    const lead = await scan(report, ...flags, "--fail-on", "keystrokes");
    assert.equal(lead.code, 0, lead.stderr);
    assert.deepEqual(lead.policy, {
      scope: "lead", decisions: [{ rule: "keystrokes", armId: "baseline", kind: "pass" }]
    });
    assert.equal(lead.run.results.length, 0);
  }
  const all = await scan(report, "--scope", "all", "--fail-on", "keystrokes");
  assert.equal(all.code, 2, all.stderr);
  assert.match(all.stderr, /\[keystrokes\] \[gpc-enabled\]/);
  assert.deepEqual(all.policy, { scope: "all", decisions: [
    { rule: "keystrokes", armId: "baseline", kind: "pass" },
    { rule: "keystrokes", armId: "gpc-enabled", kind: "policy-violation" }
  ] });
  assert.ok(all.run.results.some(r => r.ruleId === "SBL-KEYSTROKE-EXFIL" && r.properties?.armId === gpc.armId));
  const informational = await scan(report, "--scope", "all");
  assert.equal(informational.code, 0);
  assert.ok(informational.run.results.some(r => r.ruleId === "SBL-KEYSTROKE-EXFIL"));
});

test("each single-visit gate reads its own evidence and confirmed findings outrank other gaps", async () => {
  const { report, gpc } = visits();
  const lead = report.leadArm;
  lead.network = [lead.network[0]];
  lead.summary = buildArmSummaryV3(lead);
  gpc.beacons.push({
    platform: "Google Analytics 4", product: "GA4", format: "ga4", endpointHost: "metrics.shop.example",
    firstPartyEndpoint: true, serverSideTagging: true, phases: ["passive-load"], events: ["page_view"],
    scrollDepths: [], consentModeSignals: [], identifierCategories: ["email"], requests: 1, complete: true
  });
  gpc.cnameCloaks.push({
    host: "metrics.shop.example", targetDomain: "google-analytics.com",
    cnameChain: ["metrics.shop.example", "google-analytics.com"], entity: gpc.network[1].entity!,
    requestCount: 1, shieldsMatched: true
  });
  gpc.fingerprinting.push({ kind: "canvas", count: 1, realms: ["main"], apis: [], scriptDomains: [], evidence: {} });
  gpc.probes.keystrokes = { status: "partial", reason: "typing-dispatch-unconfirmed" };
  gpc.summary = buildArmSummaryV3(gpc);
  const findings = ["cname", "sgtm", "fingerprinting", "beacon-pii", "third-parties>0"];
  const rules = ["keystrokes", ...findings];
  const result = await scan(report, "--scope", "all", "--fail-on", rules.join(","));
  assert.equal(result.code, 2, result.stderr);
  assert.deepEqual(result.policy?.decisions.filter(d => d.armId === "baseline").map(d => d.kind), rules.map(() => "pass"));
  assert.deepEqual(result.policy?.decisions.filter(d => d.armId === gpc.armId).map(d => [d.rule, d.kind]), [
    ["keystrokes", "insufficient-evidence"], ...findings.map(rule => [rule, "policy-violation"])
  ]);
  for (const rule of rules) {
    assert.ok(result.run.results.some(r => r.properties?.armId === gpc.armId && r.properties.policyRules?.includes(rule)), rule);
  }
  gpc.summary.thirdPartyDomains = 0;
  assert.equal(evaluateFailOnRulesV3(report, null, ["third-parties>0"], "all")[0]?.kind, "insufficient-evidence");
});

test("a missing load, empty trace or cache gap cannot earn a zero or a typing pass", async () => {
  for (const gap of ["initial phase", "response", "network", "cache"]) {
    const report = makeSyntheticReportV3();
    const arm = report.leadArm;
    if (gap === "initial phase") arm.phases[0].status = "failed";
    if (gap === "response") arm.httpStatus = 206;
    if (gap === "network") {
      arm.network = [];
      arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
    }
    if (gap === "cache") arm.probes.beacons = { status: "partial", reason: "cache-disable-failed" };
    assert.deepEqual(validateReportEvidenceV3(report), [], gap);
    assert.equal(agentTypingObservation(report).observedTransmissions, null, gap);
    assert.match(formatReportMarkdownV3(report), /Unknown \(1 field\)/, gap);
    const result = await scan(report, "--fail-on", "keystrokes");
    assert.equal(result.code, 3, gap);
    assert.equal(result.policy?.decisions[0].kind, "insufficient-evidence");
    arm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
    arm.keystrokes.fieldsTyped = 0;
    arm.keystrokes.fieldTypes = [];
    assert.equal(evaluatePolicyGatesV3(report, null, ["keystrokes-if-present"]).decisions[0].kind, "insufficient-evidence", gap);
  }
});

test("missing or incomplete checks cannot silently pass all-visit gates", async () => {
  const { report, gpc } = visits();
  for (const probe of [
    { status: "complete", omittedCount: 1 },
    { status: "complete", reason: "observer-read-timeout" },
    { status: "skipped", reason: "probe-disabled" }
  ] as const) {
    gpc.probes.keystrokes = probe;
    const result = await scan(report, "--scope", "all", "--fail-on", "keystrokes");
    assert.equal(result.code, 3, result.stderr);
    assert.equal(result.policy?.decisions[1].kind, "insufficient-evidence");
    assert.ok(result.run.results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN" && r.properties?.armId === gpc.armId));
  }
  gpc.probes.keystrokes = { status: "complete" };
  gpc.probes.network = { status: "complete", omittedCount: 1 };
  const omitted = await scan(report, "--scope", "all", "--fail-on", "keystrokes");
  assert.equal(omitted.code, 3);
  assert.match(omitted.stderr, /incomplete \(1 record omitted\)/);
  assert.ok(omitted.run.results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN" && r.properties?.armId === gpc.armId));
  gpc.probes.network = { status: "complete" };
  gpc.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  gpc.keystrokes.fieldsTyped = 0;
  gpc.keystrokes.fieldTypes = [];
  const untested = await scan(report, "--scope", "all", "--fail-on", "keystrokes");
  assert.equal(untested.code, 3);
  assert.equal(untested.policy?.decisions[1].kind, "insufficient-evidence");
  const optional = await scan(report, "--scope", "all", "--fail-on", "keystrokes-if-present");
  assert.equal(optional.code, 0);
  assert.deepEqual(optional.policy!.decisions[1], { armId: gpc.armId, rule: "keystrokes-if-present", kind: "pass" });
  const named = await scan(report, "--typing-scenario", "signup");
  assert.equal(named.code, 3);
  assert.match(named.stderr, /requested typing scenario/);
  report.comparisonArms = [];
  const missing = await scan(report, "--scope", "all", "--fail-on", "keystrokes");
  assert.equal(missing.code, 3);
  assert.match(missing.stderr, /gpc-enabled.*not recorded/);
  assert.ok(missing.run.results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN" && r.properties?.armId === gpc.armId));
});

test("baseline rules run once per lead pair and SARIF records the same decisions for scan and diff", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-scope-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = path.join(dir, "before.json");
  const after = path.join(dir, "after.json");
  const { report, gpc } = visits();
  report.leadArm.policy = {
    url: "https://shop.example/privacy", language: "en", textLength: 1500, fromIframe: false,
    claims: [], mentionedEntities: ["Google Analytics"], unmentionedEntities: []
  };
  await writeFile(before, JSON.stringify(report));
  report.reportId = "20261216-10101010101010101010101010101010";
  report.scannedAt = "2026-12-16T17:00:00.000Z";
  gpc.probes.keystrokes = { status: "partial" };
  const baselineRules = ["regressions", "new-entities"];
  const result = await scan(report, "--scope", "all", "--diff", before, "--fail-on", baselineRules.join(","));
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.policy?.decisions, baselineRules.map(rule => ({ rule, kind: "pass", armId: null })));
  report.leadArm.probes.keystrokes = { status: "partial" };
  await writeFile(after, JSON.stringify(report));
  const gaps = await scan(report, "--scope", "all", "--diff", before, "--fail-on", "keystrokes", "--fail-on-insufficient-evidence");
  assert.equal(gaps.code, 3);
  assert.deepEqual(gaps.policy?.decisions.map(d => d.rule), ["keystrokes", "keystrokes", "comparability"]);
  let output = "";
  const code = await runSblCli(["diff", before, after, "--fail-on-regression", "--format", "sarif"], {
    stdout: s => { output += s; }, stderr: () => {}
  });
  assert.equal(code, 3);
  const [diff] = (JSON.parse(output) as SarifLogV210).runs;
  assert.ok(diff.results.length);
  assert.ok(diff.results.every(r => r.locations[0].physicalLocation.artifactLocation.uri === "after.json"));
  assert.deepEqual(diff.properties?.policy, {
    scope: "lead", decisions: [{ rule: "regressions", armId: null, kind: "insufficient-evidence" }]
  });
  assert.equal(evaluatePolicyGatesV3(report, null, baselineRules, "all").decisions.length, 2);
});

test("invalid or missing scope fails before opening a browser", async () => {
  for (const args of [[], ["invalid"], ["--fail-on", "keystrokes"]]) {
    let started = false;
    let stderr = "";
    const code = await runSblCli(["scan", "https://shop.example/", "--scope", ...args], {
      scanImpl: async () => { started = true; return makeSyntheticReportV3(); },
      stderr: s => { stderr += s; }
    });
    assert.equal(code, 1);
    assert.equal(started, false);
    assert.match(stderr, args[0] === "invalid" ? /Invalid --scope value/ : /--scope requires a value/);
  }
});

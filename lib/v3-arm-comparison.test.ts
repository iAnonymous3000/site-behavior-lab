import assert from "node:assert/strict";
import test from "node:test";
import { makeLegacyStoredReportV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderTsxComponent } from "./v3-test-render";
import { evaluateFailOnRulesV3, formatReportMarkdownV3, verifyReportV3Json } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { describeGpcEvidenceV3, describeVisitComparisonsV3 } from "./v3/comparison-presentation";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3 } from "./v3/redaction";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { buildArmSummaryV3, buildComparisonDeltaV3, canCompareArmsV3, resolveArmComparisonsV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanArmV3, type ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

function recordChoice(arm: ScanArmV3, mode: "accept-all" | "reject-all") {
  arm.conditions.consentMode = arm.consent.mode = mode;
  arm.consent.interaction = { attempted: true, clicked: true, clickedAtMs: 1300, layer: mode === "accept-all" ? 1 : 2 };
  arm.consent.verification.consistency = "verified";
  arm.consent.verification.tcf = {
    present: true, gdprApplies: true, eventStatus: "useractioncomplete",
    state: mode === "accept-all" ? "granted" : "denied"
  };
}

function turnOffGpc(arm: ScanArmV3) {
  arm.conditions.gpcEnabled = arm.gpcPageReadback = false;
  delete arm.network[0].requestHeaders.secGpc;
}

function render(report: ScanReportV3) {
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  const markdown = formatReportMarkdownV3(report);
  const pdf = renderReportV3PrintHtml(report);
  return {
    card: page.match(/<strong>Global Privacy Control[^]*?<\/button>/)?.[0] ?? "",
    markdownRows: markdown.split("\n").filter((line) => line.startsWith("| gpc |")),
    pdfRows: pdf.match(/<tr><td>gpc<\/td>.*?<\/tr>/g) ?? []
  };
}

function assertWithheld(report: ScanReportV3, reason: string) {
  const { card, markdownRows, pdfRows } = render(report);
  assert.ok(card.includes(`Not compared (${reason})`), card);
  assert.doesNotMatch(card, /Requests:/);
  assert.deepEqual(markdownRows, []);
  assert.deepEqual(pdfRows, []);
}

test("a requested scroll needs one clean completion in each visit across all report readers", () => {
  for (const side of ["lead", "variant"]) {
    for (const outcome of ["missing", "duplicate", "partial", "failed", "skipped", "contradictory"] as const) {
      const report = makeLegacyStoredReportV3();
      const arm = side === "lead" ? report.leadArm : report.comparisonArms[0];
      const scroll = arm.phases.find((phase) => phase.name === "scroll-interaction")!;
      if (outcome === "missing") arm.phases = arm.phases.filter((phase) => phase !== scroll);
      else if (outcome === "duplicate") arm.phases.push({ ...scroll });
      else if (outcome === "contradictory") scroll.reason = "scroll-timeout";
      else scroll.status = outcome;
      const bytes = JSON.stringify(report);
      assert.equal(canCompareArmsV3(report.leadArm, report.comparisonArms[0]), false);
      assert.equal(verifyReportV3Json(bytes).ok, false);
      assertWithheld(report, "incomplete scroll check");
      const projected = toPublicScanReportV3(report);
      assert.deepEqual(projected.comparisons, []);
      assert.equal(projected.highlights.some(h => h.id === "incomplete-scroll"), side === "lead");
      assert.deepEqual(toPublicScanReportV3(projected), projected);
      assert.equal(JSON.stringify(report), bytes);
    }
  }
  const disabled = makeLegacyStoredReportV3();
  for (const arm of [disabled.leadArm, ...disabled.comparisonArms]) {
    arm.conditions.scrollCheck = false;
    arm.phases.find(p => p.name === "scroll-interaction")!.status = "skipped";
  }
  assert.equal(toPublicScanReportV3(disabled).comparisons.length, 1);
});

test("a document replacement blocks both visit comparisons and changes over time", () => {
  for (const reason of ["document-changed", "document-unverified"] as const) {
    const before = makeLegacyStoredReportV3();
    const after = structuredClone(before);
    after.reportId = "20261214-1234567890abcdef1234567890abcdef";
    after.scannedAt = "2026-12-14T12:00:00.000Z";
    after.leadArm.gpcPageReadback = null;
    after.leadArm.gpcPageReadbackReason = reason;
    assert.deepEqual(toPublicScanReportV3(after).comparisons, []);
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    for (const family of Object.values(diff.comparability.families)) {
      assert.match(family.reasons.join(" "), /tied to one document/);
    }
    assert.deepEqual(diff.regressions, []);
    const rules = evaluateFailOnRulesV3(after, diff, ["third-parties>100", "third-parties>0", "regressions"]);
    assert.deepEqual(rules.map(rule => rule.kind), ["insufficient-evidence", "policy-violation", "insufficient-evidence"]);
    assert.match(rules[0].message, /tied to one document/);
    const warning = reportToSarifV3(after).runs[0].results.find(r => r.ruleId === "SBL-INCOMPLETE-SCAN");
    assert.match(warning!.message.text, /tied to one document/);
    assert.doesNotMatch(warning!.message.text, /network capture|scroll check/);
  }
});

test("a GPC timeout alone does not invalidate unrelated CLI checks on a single page", () => {
  const report = makeLegacyStoredReportV3();
  report.leadArm.gpcPageReadback = null;
  report.leadArm.gpcPageReadbackReason = "read-timeout";
  assert.deepEqual(evaluateFailOnRulesV3(report, null, ["third-parties>100"]), []);
  assert.equal(reportToSarifV3(report).runs[0].results.some(r => r.ruleId === "SBL-INCOMPLETE-SCAN"), false);
});

test("an incomplete scroll blocks temporal claims and clean gate results without hiding observed violations", () => {
  const before = makeLegacyStoredReportV3();
  const after = structuredClone(before);
  after.reportId = "20261212-1234567890abcdef1234567890abcdef";
  after.scannedAt = "2026-12-12T12:00:00.000Z";
  after.leadArm.phases.find(p => p.name === "scroll-interaction")!.status = "partial";
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.status, "insufficient-evidence");
  for (const family of Object.values(diff.comparability.families)) {
    assert.equal(family.status, "insufficient-evidence");
    assert.match(family.reasons.join(" "), /scroll check did not finish/);
  }
  assert.deepEqual(diff.regressions, []);
  const rules = evaluateFailOnRulesV3(after, diff, ["third-parties>100", "third-parties>0", "regressions"]);
  assert.deepEqual(rules.map(rule => rule.kind), ["insufficient-evidence", "policy-violation", "insufficient-evidence"]);
  const warning = reportToSarifV3(after).runs[0].results.find(r => r.ruleId === "SBL-INCOMPLETE-SCAN");
  assert.match(warning!.message.text, /scroll check did not finish/);
  assert.doesNotMatch(warning!.message.text, /network capture/);
});

test("public views suppress ambiguous historical network counts without mutating stored evidence", () => {
  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.5.0";
  for (const reason of ["proxy-capture-limit-reached", "proxy-upstream-failure",
    "proxy-non-public-target-blocked", "request-cap-reached", "worker-requests-unobserved"]) {
    for (const arm of [report.leadArm, ...report.comparisonArms]) {
      arm.probes.network = { status: "partial", reason, omittedCount: 72 };
    }
    report.highlights = [{ id: "partial-capture", severity: "info", category: "third-parties",
      title: "Partial capture", detail: "72 records omitted" }];
    const bytes = JSON.stringify(report);
    const download = toPublicScanReportV3(report);
    assert.equal(download.leadArm.probes.network.omittedCount, 72);
    const projected = toPublicScanReportV3(download, "display");
    for (const arm of [projected.leadArm, ...projected.comparisonArms]) {
      assert.deepEqual(arm.probes.network, { status: "partial", reason });
    }
    assert.deepEqual(projected.comparisons, []);
    assert.deepEqual(toPublicScanReportV3(projected), projected);
    for (const text of [
      JSON.stringify(projected.highlights), renderReportV3PrintHtml(report), formatReportMarkdownV3(report),
      renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report })
    ]) assert.doesNotMatch(text, /72 (?:record|omitted)/);
    assert.equal(JSON.stringify(report), bytes);
  }
  const current = makeLegacyStoredReportV3();
  current.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 7 };
  assert.equal(toPublicScanReportV3(current).leadArm.probes.network.omittedCount, 7);
});

test("a stored delta must identify one unambiguous pair with the report's lead arm", () => {
  const report = makeLegacyStoredReportV3();
  const [delta] = report.comparisons;
  report.comparisons = [{ ...delta, baselineArmId: "different-lead" }];
  assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
  assertWithheld(report, "no unique comparison recorded");
  report.comparisons = [];
  assertWithheld(report, "no unique comparison recorded");
  report.comparisons = [delta, { ...delta, requestsDelta: 47 }];
  assert.equal(resolveArmComparisonsV3(report)[0].reason, "ambiguous comparison");
  assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
  assertWithheld(report, "no unique comparison recorded");
  report.comparisons = [delta];
  report.comparisonArms.push({ ...report.comparisonArms[0], label: "Duplicate arm" });
  assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
  assertWithheld(report, "ambiguous comparison");
});

test("public deltas must match the selected conditions and the recorded request totals", () => {
  for (const patch of [
    { axis: "shields-standard" as const }, { axis: "consent-accept" as const },
    { requestsDelta: 47 }, { thirdPartyRequestsDelta: -1 }, { thirdPartyDomainsDelta: 23 }
  ]) {
    const report = makeLegacyStoredReportV3();
    Object.assign(report.comparisons[0], patch);
    const stored = structuredClone(report);
    assert.deepEqual(toPublicScanReportV3(report).comparisons, [], JSON.stringify(patch));
    assertWithheld(report, "no unique comparison recorded");
    assert.deepEqual(report, stored);
  }
});

test("a second visit with the lead ID cannot replace the baseline or supply its missing cookie evidence", () => {
  const report = makeLegacyStoredReportV3();
  const duplicate = structuredClone(report.leadArm);
  report.leadArm.probes.cookies = { status: "unavailable", reason: "cookie-read-failed" };
  report.comparisonArms.push(duplicate);
  assert.deepEqual(validateScanReportV3(report), []);
  const stored = structuredClone(report);
  assert.ok(resolveArmComparisonsV3(report).every(({ delta }) => !delta));
  const projected = toPublicScanReportV3(report);
  assert.deepEqual(projected.comparisons, []);
  assert.equal(projected.comparisonArms.length, 2);
  assert.equal(projected.leadArm.probes.cookies.status, "unavailable");
  assert.deepEqual(toPublicScanReportV3(projected), projected);
  assertWithheld(report, "ambiguous comparison");
  assert.deepEqual(report, stored);
});

test("mixed arms retain their own ordering and an ambiguous pair does not suppress a valid one", () => {
  const report = makeLegacyStoredReportV3();
  const [gpc] = report.comparisons;
  const shields = makeSyntheticArmV3({ armId: "shields-standard", label: "Brave Shields (Standard)" });
  shields.finalUrl = report.leadArm.finalUrl;
  shields.network[0] = structuredClone(report.leadArm.network[0]);
  shields.conditions.shieldsMode = "standard";
  report.comparisonArms.push(shields);
  report.comparisons.unshift({ ...gpc, axis: "shields-standard", variantArmId: shields.armId });
  assert.deepEqual(resolveArmComparisonsV3(report).map(({ delta }) => delta?.axis), ["gpc", "shields-standard"]);
  assert.deepEqual(toPublicScanReportV3(report).comparisons.map((delta) => delta.axis), ["shields-standard", "gpc"]);
  report.comparisons.push({ ...gpc });
  assert.deepEqual(toPublicScanReportV3(report).comparisons.map((delta) => delta.axis), ["shields-standard"]);
  const [shieldsDelta] = toPublicScanReportV3(report).comparisons;
  assert.equal(shieldsDelta.axis, "shields-standard");
  report.comparisons.pop();
  report.comparisonArms.unshift(structuredClone(report.comparisonArms[0]));
  assert.deepEqual(toPublicScanReportV3(report).comparisons, [shieldsDelta]);
  assert.deepEqual(resolveArmComparisonsV3(report).flatMap(({ delta }) => delta ? [delta.axis] : []), ["shields-standard"]);
});

test("a cache failure and a missed consent action both explain a withheld delta", () => {
  const report = makeLegacyStoredReportV3();
  const arm = report.comparisonArms[0];
  report.leadArm.probes.network = { status: "partial", reason: "cache-disable-failed" };
  arm.conditions.consentMode = "reject-all";
  arm.consent.mode = "reject-all";
  arm.consent.interaction = { attempted: true, clicked: false, layer: null };
  assert.equal(canCompareArmsV3(report.leadArm, arm), false);
  assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
  assertWithheld(report, "browser HTTP cache parity could not be enforced, no control clicked");
  report.leadArm.probes.network = { status: "complete" };
  report.leadArm.probes.beacons = { status: "partial", reason: "cache-disable-failed" };
  arm.consent.interaction = { attempted: true, clicked: true, layer: 1 };
  assert.equal(canCompareArmsV3(report.leadArm, arm), false);
  assertWithheld(report, "browser HTTP cache parity could not be enforced, consent action or signals unverified");
});

test("historical click withholding respects the scanner version without hiding observe-only comparisons", () => {
  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.0.0";
  assert.match(render(report).card, /Requests: no change/);
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    arm.conditions.consentMode = "accept-all";
    arm.consent.mode = "accept-all";
    arm.consent.interaction = { attempted: true, clicked: true, layer: 1 };
  }
  for (const version of ["sbl-v3.0.0", "unknown"]) {
    report.provenance.scannerVersion = version;
    assertWithheld(report, "older or unrecognized scanner version");
  }
  for (const version of ["sbl-v3.1.0", "sbl-v3.5.0"]) {
    report.provenance.scannerVersion = version;
    assertWithheld(report, "older or unrecognized scanner version");
  }
  assert.equal(report.leadArm.consent.interaction.clicked, true);
});

test("GPC requires the intended page, interaction plan, navigation headers and page signal", () => {
  const report = makeLegacyStoredReportV3();
  const [variant] = report.comparisonArms;
  assert.equal(canCompareArmsV3(report.leadArm, variant, "gpc"), true);
  assert.equal(canCompareArmsV3(report.leadArm, variant, "shields-standard"), false);
  for (const alter of [
    (a: ScanArmV3) => { a.finalUrl = "https://different.example/"; },
    (a: ScanArmV3) => { a.finalUrl += "wall"; },
    (a: ScanArmV3) => { a.conditions.activeInputProbe = false; },
    (a: ScanArmV3) => { a.network[0].url += "elsewhere"; },
    (a: ScanArmV3) => { a.network[0].fromServiceWorker = true; },
    (a: ScanArmV3) => { delete a.network[0].requestHeaders.secGpc; a.network[1].requestHeaders.secGpc = "1"; },
    (a: ScanArmV3) => { a.gpcPageReadback = false; },
    (a: ScanArmV3) => { a.gpcPageReadback = null; },
    (a: ScanArmV3) => { delete a.gpcPageReadback; }
  ]) {
    const copy = structuredClone(report);
    alter(copy.comparisonArms[0]);
    assert.equal(canCompareArmsV3(copy.leadArm, copy.comparisonArms[0], "gpc"), false);
    assert.deepEqual(toPublicScanReportV3(copy).comparisons, []);
    assert.equal(verifyReportV3Json(JSON.stringify(copy)).ok, false);
  }
  report.leadArm.network[0].requestHeaders.secGpc = "1";
  assertWithheld(report, "GPC evidence missing or inconsistent");
  turnOffGpc(report.leadArm);
  report.provenance.scannerVersion = "sbl-v3.5.0";
  delete variant.gpcPageReadback;
  delete report.leadArm.gpcPageReadback;
  assert.equal(toPublicScanReportV3(report).comparisons.length, 1);
  assert.match(render(report).card, /page signal was not recorded/);
  delete variant.network[0].requestHeaders.secGpc;
  assertWithheld(report, "GPC evidence missing or inconsistent");
});

test("unavailable GPC readings carry a fixed reason through public JSON and report readers", () => {
  const report = makeLegacyStoredReportV3();
  const [variant] = report.comparisonArms;
  variant.gpcPageReadback = null;
  for (const [reason, explanation] of [
    ["read-timeout", /GPC check timed out/],
    ["evaluation-failed", /browser could not complete/],
    ["missing-property", /did not expose a GPC signal/],
    ["non-boolean", /invalid GPC value/],
    ["property-error", /raised an error/],
    ["document-changed", /page changed during the visit/],
    ["document-unverified", /could not verify which page/]
  ] as const) {
    variant.gpcPageReadbackReason = reason;
    const projected = toPublicScanReportV3(redactScanReportV3(report));
    assert.deepEqual(validateScanReportV3(projected), []);
    assert.equal(projected.comparisonArms[0].gpcPageReadbackReason, reason);
    assert.deepEqual(projected.comparisons, []);
    assert.match(describeGpcEvidenceV3(projected.comparisonArms[0]), explanation);
  }
  report.leadArm.gpcPageReadback = null;
  report.leadArm.gpcPageReadbackReason = "read-timeout";
  variant.gpcPageReadbackReason = "document-changed";
  for (const text of [render(report).card, formatReportMarkdownV3(report), renderReportV3PrintHtml(report)]) {
    assert.match(text, /page changed during the visit/);
  }
  assert.match(formatReportMarkdownV3(report), /GPC check timed out/);
});

test("GPC diagnostics cannot contain raw errors or contradict an observed or omitted reading", () => {
  const report = makeLegacyStoredReportV3();
  const arm = report.leadArm;
  function rejected() {
    assert.match(validateScanReportV3(report).join(" "), /leadArm\.gpcPageReadbackReason/);
    assert.equal(Object.hasOwn(toPublicScanReportV3(report).leadArm, "gpcPageReadbackReason"), false);
  }
  arm.gpcPageReadbackReason = "read-timeout";
  for (const value of [true, false, undefined]) {
    arm.gpcPageReadback = value;
    rejected();
  }
  arm.gpcPageReadback = null;
  for (const reason of ["<script>private error</script>", "constructor", "__proto__", null, ["read-timeout"]]) {
    Object.assign(arm, { gpcPageReadbackReason: reason });
    rejected();
    assert.match(describeGpcEvidenceV3(arm), /The page signal was not recorded/);
  }
  delete arm.gpcPageReadbackReason;
  assert.deepEqual(validateScanReportV3(report), []);
  assert.match(describeGpcEvidenceV3(arm), /The page signal was not recorded/);
});

test("named comparisons isolate the intervention while allowing a lead-only policy read", () => {
  for (const axis of ["gpc", "shields-standard", "shields-aggressive", "consent-accept", "consent-reject"] as const) {
    const report = makeLegacyStoredReportV3();
    const [arm] = report.comparisonArms;
    report.comparisons[0].axis = axis;
    if (axis !== "gpc") turnOffGpc(arm);
    if (axis === "shields-standard") arm.conditions.shieldsMode = "standard";
    if (axis === "shields-aggressive") arm.conditions.shieldsMode = "aggressive";
    if (axis === "consent-accept" || axis === "consent-reject") {
      recordChoice(arm, axis === "consent-accept" ? "accept-all" : "reject-all");
    }
    assert.notEqual(report.leadArm.conditions.policyCheck, arm.conditions.policyCheck);
    assert.equal(toPublicScanReportV3(report).comparisons[0]?.axis, axis);
    assert.ok(verifyReportV3Json(JSON.stringify(report)).ok);
    for (const change of [
      { device: "mobile" }, { scrollCheck: false },
      ...(axis === "gpc" ? [] : [{ gpcEnabled: true }]),
      ...(axis.startsWith("shields-") ? [] : [{ shieldsMode: "aggressive" }])
    ]) {
      const mixed = structuredClone(report);
      Object.assign(mixed.comparisonArms[0].conditions, change);
      assert.deepEqual(toPublicScanReportV3(mixed).comparisons, [], JSON.stringify({ axis, change }));
      assert.equal(verifyReportV3Json(JSON.stringify(mixed)).ok, false);
      if (axis === "gpc") assertWithheld(mixed, "shieldsMode" in change
        ? "no unique comparison recorded" : "different device or interaction settings");
    }
    if (!axis.startsWith("consent-")) {
      arm.conditions.consentMode = arm.consent.mode = "accept-all";
      arm.consent.interaction = { attempted: true, clicked: true, layer: 1 };
      assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
      assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, false);
    }
  }
});

test("consent comparisons require consistent modes, attempts and clicks in both visits", () => {
  const report = makeLegacyStoredReportV3();
  const [arm] = report.comparisonArms;
  turnOffGpc(arm);
  recordChoice(arm, "reject-all");
  report.comparisons[0].axis = "consent-reject";
  assert.equal(toPublicScanReportV3(report).comparisons.length, 1);
  for (const change of [
    (r: ScanReportV3) => { delete r.comparisonArms[0].consent.interaction.clickedAtMs; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.verification.consistency = "inconclusive"; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.verification.consistency = "contradicted"; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.verification.tcf.state = "granted"; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.verification.tcf.present = false; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.mode = "accept-all"; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.interaction.attempted = false; },
    (r: ScanReportV3) => { r.comparisonArms[0].consent.interaction.layer = null; },
    (r: ScanReportV3) => { r.comparisonArms[0].probes.consent = { status: "partial" }; },
    (r: ScanReportV3) => { r.leadArm.consent.interaction = { attempted: true, clicked: true, layer: 1 }; }
  ]) {
    const bad = structuredClone(report);
    change(bad);
    assert.deepEqual(validateScanReportV3(bad), []);
    assert.deepEqual(toPublicScanReportV3(bad).comparisons, []);
    assert.equal(verifyReportV3Json(JSON.stringify(bad)).ok, false);
    assert.doesNotMatch(formatReportMarkdownV3(bad), /\| consent-reject \|/);
    assert.doesNotMatch(renderReportV3PrintHtml(bad), /<td>consent-reject<\/td>/);
  }
});

test("a measured zero survives alongside an unavailable cookie delta across all three renderers", () => {
  const report = makeLegacyStoredReportV3();
  report.comparisonArms[0].probes.cookies = { status: "unavailable", reason: "cookie-read-failed" };
  const [projected] = toPublicScanReportV3(report).comparisons;
  assert.equal(projected.requestsDelta, 0);
  assert.equal(projected.cookiesDelta, null);
  const { card, markdownRows, pdfRows } = render(report);
  assert.match(card, /Requests: no change.*Cookies: Not comparable/);
  assert.deepEqual(markdownRows, ["| gpc | no change | no change | Not comparable | 0 |"]);
  assert.equal(pdfRows.length, 1);
  assert.match(pdfRows[0], /no change.*no change.*Not comparable/);
});

test("pre-3.4 files keep the old typing subtraction but never present a skipped test as a measured zero", () => {
  const report = makeLegacyStoredReportV3();
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    arm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
    arm.keystrokes.fieldsTyped = 0;
    arm.keystrokes.fieldTypes = [];
  }
  for (const version of ["sbl-v3.2.0", "sbl-v3.3.0"]) {
    report.provenance.scannerVersion = version;
    report.comparisons[0].keystrokeLeaksDelta = 0;
    assert.deepEqual(validateReportEvidenceV3(report), []);
    assert.ok(verifyReportV3Json(JSON.stringify(report)).ok);
    const projected = toPublicScanReportV3(report);
    assert.equal(projected.comparisons[0].keystrokeLeaksDelta, null);
    assert.deepEqual(validateReportEvidenceV3(projected), []);
    assert.equal(report.comparisons[0].keystrokeLeaksDelta, 0);
    report.comparisons[0].keystrokeLeaksDelta = 1;
    assert.match(validateReportEvidenceV3(report).join(), /keystrokeLeaksDelta/);
  }
  report.provenance.scannerVersion = "sbl-v3.4.0";
  report.comparisons[0].keystrokeLeaksDelta = 0;
  assert.match(validateReportEvidenceV3(report).join(), /keystrokeLeaksDelta/);
});

test("a stored cookie difference needs the measurements in both visits, even with a matching digest", () => {
  const report = makeLegacyStoredReportV3();
  const [arm] = report.comparisonArms;
  const [row] = report.comparisons;
  arm.cookies.push({ ...arm.cookies[0], name: "another" });
  arm.summary = buildArmSummaryV3(arm);
  assert.equal(arm.summary.cookiesTotal, 2);
  row.cookiesDelta = 1;
  const valid = render(report);
  assert.match(valid.card, /Cookies: \+1/);
  assert.match(valid.markdownRows[0], /\| \+1 \|/);
  assert.match(valid.pdfRows[0] ?? "", />\+1</);
  assert.ok(verifyReportV3Json(JSON.stringify(report)).ok);

  row.cookiesDelta = 47;
  const bytes = JSON.stringify(report);
  const digest = verifyReportV3Json(bytes).digest;
  assert.ok(digest);
  const verification = verifyReportV3Json(bytes, { expectedSha256: digest });
  assert.equal(verification.digestMatched, true);
  assert.equal(verification.ok, false);
  assert.match(verification.issues.join(", "), /comparisons\[0\]\.cookiesDelta/);
  const projected = toPublicScanReportV3(report);
  assert.equal(projected.comparisons[0].cookiesDelta, null);
  assert.deepEqual(toPublicScanReportV3(projected), projected);
  assert.ok(verifyReportV3Json(JSON.stringify(projected)).ok);
  const withheld = render(report);
  assert.match(withheld.card, /Requests: no change.*Cookies: Not comparable/);
  assert.match(withheld.markdownRows[0], /\| Not comparable \|/);
  assert.match(withheld.pdfRows[0] ?? "", />Not comparable</);
  assert.equal(JSON.stringify(report), bytes);
});

test("the live and offline validators reject a missing withheld marker even with two empty lists", () => {
  const report = makeLegacyStoredReportV3();
  const arm = report.comparisonArms[0];
  arm.probes.cname = { status: "partial", reason: "host-cap-reached" };
  const delta = buildComparisonDeltaV3(report.leadArm, arm, "gpc", report.canonicalDomain);
  report.comparisons = [delta];
  assert.ok(delta.entitiesWithheld);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  delete delta.entitiesWithheld;
  assert.match(validateReportEvidenceV3(report).join(), /comparisons\[0\]/);
  assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, false);
});

test("blocked and entity claims must match observations in the selected visits", () => {
  for (const patch of [{ shieldsBlockedCount: 23 }, { entitiesAdded: ["Imaginary"] }, { entitiesRemoved: ["Google Analytics"] }]) {
    const report = makeLegacyStoredReportV3();
    Object.assign(report.comparisons[0], patch);
    assert.match(validateReportEvidenceV3(report).join(), /comparisons\[0\]/);
    assert.deepEqual(toPublicScanReportV3(report).comparisons, []);
    assertWithheld(report, "no unique comparison recorded");
    assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, false);
  }
});

test("a redirected subresource matching the selected Shields mode without a block is explained across readers", () => {
  const leadArm = makeSyntheticArmV3();
  const arm = makeSyntheticArmV3({ armId: "shields-standard", label: "Shields Standard" });
  arm.conditions.shieldsMode = "standard";
  arm.probes.adblockLists = { status: "complete" };
  arm.network[1].redirectChain = ["https://shop.example/link"];
  const delta = buildComparisonDeltaV3(leadArm, arm, "shields-standard");
  const report = makeSyntheticReportV3({ leadArm, comparisonArms: [arm], comparisons: [delta] });
  const warning = /A redirected request matched a blocking rule for this Shields mode, but the scanner recorded no block for it/;
  const comparison = describeVisitComparisonsV3(report);
  assert.doesNotMatch(comparison.baseline.description, warning);
  assert.match(comparison.rows[0].visit.description, warning);
  assert.equal(comparison.rows[0].visit.partial, false);
  assert.equal(comparison.rows[0].delta?.shieldsBlockedCount, 0);
  assert.equal(comparison.rows[0].delta?.requestsDelta, 0);
  for (const text of [
    renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report }),
    formatReportMarkdownV3(report), renderReportV3PrintHtml(report)
  ]) assert.match(text, warning);
});

test("the Shields redirect warning needs an eligible row and the active blocking rule", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const row = arm.network[1];
  const description = () => describeVisitComparisonsV3(report).baseline.description;
  const warning = /A redirected request matched/;
  const unblocked = () => /recorded row matched the aggressive rules without a recorded block/i.test(
    renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report })
  );
  arm.probes.adblockLists = { status: "complete" };
  row.redirectChain = ["https://shop.example/start"];
  assert.doesNotMatch(description(), warning, "Shields off");
  arm.conditions.shieldsMode = "standard";
  row.shields.shouldBlockStandard = false;
  assert.doesNotMatch(description(), warning, "aggressive-only rule");
  arm.conditions.shieldsMode = "aggressive";
  assert.match(description(), warning);
  assert.ok(unblocked());
  for (const patch of [
    { redirectChain: [] }, { resourceType: "document" }, { fromServiceWorker: true },
    { shields: { ...row.shields, blocked: true } },
    { shields: { ...row.shields, matched: false } },
    { shields: { ...row.shields, shouldBlockAggressive: false } }
  ]) {
    arm.network[1] = { ...row, ...patch };
    assert.doesNotMatch(description(), warning);
    assert.equal(unblocked(), "redirectChain" in patch, JSON.stringify(patch));
  }
  arm.network[1] = row;
  arm.probes.adblockLists = { status: "unavailable" };
  assert.doesNotMatch(description(), warning);
  delete arm.probes.adblockLists;
  assert.doesNotMatch(description(), warning);
});

test("historical final-hop comparisons survive reopening, current ones require recorded redirect contacts", () => {
  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.3.0";
  report.comparisonArms[0].network[0].redirectChain = ["https://doubleclick.net/redirect"];
  const stored = redactScanReportV3(report);
  const historical = toPublicScanReportV3(stored);
  assert.equal(historical.comparisons.length, 1);
  assert.deepEqual(historical.comparisons[0].entitiesAdded, []);
  assert.deepEqual(toPublicScanReportV3(historical), historical);
  assert.ok(verifyReportV3Json(JSON.stringify(stored)).ok);
  stored.provenance.scannerVersion = "sbl-v3.4.0";
  assert.deepEqual(toPublicScanReportV3(stored).comparisons, []);
  assert.equal(verifyReportV3Json(JSON.stringify(stored)).ok, false);
});

test("3.6 to 3.28 archives replay the two storage permissions without endorsing a conflicting four-signal verdict", () => {
  for (const version of ["sbl-v3.6.0", "sbl-v3.22.0", "sbl-v3.28.1"]) {
    const report = makeLegacyStoredReportV3();
    report.provenance.scannerVersion = version;
    const [arm] = report.comparisonArms;
    turnOffGpc(arm);
    recordChoice(arm, "reject-all");
    const evidence = arm.consent.verification;
    evidence.tcf = { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" };
    evidence.googleConsentMode = [{
      adStorage: "denied", analyticsStorage: "denied", adUserData: "granted", adPersonalization: "denied", startedAtMs: 1700
    }];
    report.comparisons[0].axis = "consent-reject";
    const raw = JSON.stringify(report);
    assert.deepEqual(validateReportEvidenceV3(report), [], version);
    assert.ok(verifyReportV3Json(raw).ok, version);
    const view = toPublicScanReportV3(report, "display");
    assert.equal(view.comparisons.length, 0);
    assert.equal(view.comparisonArms[0].consent.verification.consistency, "unavailable");
    assert.equal(resolveArmComparisonsV3(report)[0].delta, null);
    assert.equal(JSON.stringify(report), raw);

    evidence.googleConsentMode[0].startedAtMs = 1301;
    assert.match(validateReportEvidenceV3(report).join(), /consent.verification.consistency/);
    evidence.googleConsentMode[0].startedAtMs = 1700;
    report.comparisons[0].requestsDelta++;
    assert.match(validateReportEvidenceV3(report).join(), /comparisons/);
    report.comparisons[0].requestsDelta--;
    report.provenance.scannerVersion = "sbl-v3.29.0";
    assert.match(validateReportEvidenceV3(report).join(), /consent.verification.consistency/);
    evidence.googleConsentMode[0].adUserData = "denied";
    assert.deepEqual(validateReportEvidenceV3(report), []);
    assert.equal(resolveArmComparisonsV3(report)[0].delta?.axis, "consent-reject");
  }
});

test("3.4 to 3.28 typing deltas require the original probes and arithmetic, then project to unknown on missing coverage", () => {
  for (const version of ["sbl-v3.4.0", "sbl-v3.6.0", "sbl-v3.28.0"]) {
    const report = makeLegacyStoredReportV3();
    report.provenance.scannerVersion = version;
    const arm = report.comparisonArms[0];
    const delta = report.comparisons[0];
    arm.probes.websockets = { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 };
    delta.keystrokeLeaksDelta = 0;
    const raw = JSON.stringify(report);
    assert.deepEqual(validateReportEvidenceV3(report), [], version);
    assert.ok(verifyReportV3Json(raw).ok);
    assert.equal(toPublicScanReportV3(report).comparisons[0].keystrokeLeaksDelta, null);
    assert.equal(resolveArmComparisonsV3(report)[0].delta?.keystrokeLeaksDelta, null);
    assert.equal(JSON.stringify(report), raw);
    delta.keystrokeLeaksDelta = 1;
    assert.match(validateReportEvidenceV3(report).join(), /keystrokeLeaksDelta/);
    delta.keystrokeLeaksDelta = 0;
    arm.probes.keystrokes = { status: "partial", reason: "input-readback-failed" };
    assert.match(validateReportEvidenceV3(report).join(), /keystrokeLeaksDelta/);
    arm.probes.keystrokes = { status: "complete" };
    report.provenance.scannerVersion = "sbl-v3.29.0";
    assert.match(validateReportEvidenceV3(report).join(), /keystrokeLeaksDelta/);
    delta.keystrokeLeaksDelta = null;
    assert.deepEqual(validateReportEvidenceV3(report), []);
  }
});

test("archived cookie-only decisions stay verifiable without presenting a fresh verdict or comparison", () => {
  for (const [cmp, cookieName] of [["OneTrust", "OptanonConsent"], ["Cookiebot", "CookieConsent"]]) {
    const report = makeLegacyStoredReportV3();
    report.provenance.scannerVersion = "sbl-v3.29.0";
    report.comparisons[0].axis = "consent-reject";
    const [arm] = report.comparisonArms;
    turnOffGpc(arm);
    recordChoice(arm, "reject-all");
    const evidence = arm.consent.verification;
    evidence.tcf = { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" };
    evidence.googleConsentMode = [];
    evidence.cmpCookies = [{ cmp, cookieName, state: "denied" }];
    const wire = JSON.stringify(report);
    assert.deepEqual(validateReportEvidenceV3(report), []);
    assert.ok(verifyReportV3Json(wire).ok);
    assert.equal(resolveArmComparisonsV3(report)[0].delta, null);
    const view = toPublicScanReportV3(report, "display");
    assert.equal(view.comparisons.length, 0);
    assert.equal(view.comparisonArms[0].consent.verification.consistency, "unavailable");
    assert.equal(view.comparisonArms[0].consent.interaction.clicked, true);
    assert.equal(JSON.stringify(report), wire);
    report.provenance.scannerVersion = "sbl-v3.30.0";
    assert.deepEqual(validateReportEvidenceV3(report), []);
    assert.equal(resolveArmComparisonsV3(report)[0].delta?.axis, "consent-reject");
    assert.equal(toPublicScanReportV3(report, "display").comparisonArms[0].consent.verification.consistency, "verified");
  }
});

test("invalid signal and cookie array members cannot enter historical replay", () => {
  const report = makeLegacyStoredReportV3();
  report.provenance.scannerVersion = "sbl-v3.28.0";
  for (const field of ["googleConsentMode", "cmpCookies"] as const) {
    for (const bad of [null, 1, [], {}, { adStorage: "granted", analyticsStorage: "denied", adUserData: 1 }]) {
      const copy = structuredClone(report);
      Object.assign(copy.leadArm.consent.verification, { [field]: [bad] });
      assert.ok(validateReportEvidenceV3(copy).some(issue => issue.includes(field)));
      assert.equal(verifyReportV3Json(JSON.stringify(copy)).ok, false);
    }
  }
});

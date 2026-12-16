import assert from "node:assert/strict";
import test from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { buildArmSummaryV3, canCompareArmsV3 } from "./v3/scanner/summary";
import type { ScanArmV3, ScanReportV3 } from "./v3/schema";

function visits() {
  const before = makeSyntheticReportV3();
  before.leadArm.policy = {
    url: "https://shop.example/privacy", language: "en", textLength: 500, fromIframe: false,
    claims: [], mentionedEntities: ["Google Analytics"], unmentionedEntities: []
  };
  const after = structuredClone(before);
  after.reportId = "20261216-22222222222222222222222222222222";
  after.scannedAt = "2026-12-16T12:00:00.000Z";
  after.leadArm.fingerprinting = [{
    kind: "canvas", count: 4, realms: ["main"], apis: ["toDataURL"], scriptDomains: ["cdn.example"], evidence: {}
  }];
  after.leadArm.summary.fingerprintKindsCount = 1;
  return { before, after };
}

function assertWithheld(a: ScanReportV3, b: ScanReportV3, reason: RegExp) {
  for (const [previous, current] of [[a, b], [b, a]]) {
    assert.equal(canCompareArmsV3(previous.leadArm, current.leadArm), false);
    const diff = diffScanReportsV3(previous, current);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    assert.match(diff.comparability.reasons.join(" "), reason);
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diff.improvements, []);
    assert.deepEqual(evaluateFailOnRulesV3(current, diff, ["regressions"]).map(v => v.kind), ["insufficient-evidence"]);
  }
}

test("repeat GPC-on visits require the signal on the page and the navigation request", () => {
  const { before, after } = visits();
  for (const { leadArm } of [before, after]) {
    leadArm.conditions.gpcEnabled = leadArm.gpcPageReadback = true;
    leadArm.network[0].requestHeaders.secGpc = "1";
    leadArm.network[1].requestHeaders.secGpc = "1";
  }
  assert.equal(canCompareArmsV3(before.leadArm, after.leadArm), true);
  assert.equal(diffScanReportsV3(before, after).regressions[0]?.kind, "new-fingerprint-signal");
  for (const breakSignal of [
    (arm: ScanArmV3) => { arm.gpcPageReadback = null; arm.gpcPageReadbackReason = "read-timeout"; },
    (arm: ScanArmV3) => { arm.gpcPageReadback = false; },
    (arm: ScanArmV3) => { delete arm.network[0].requestHeaders.secGpc; },
    (arm: ScanArmV3) => { arm.network[0].url += "not-the-measured-page"; }
  ]) {
    const changed = structuredClone(after);
    breakSignal(changed.leadArm);
    assertWithheld(before, changed, /GPC/);
  }
  for (const report of [before, after]) {
    report.provenance.scannerVersion = "sbl-v3.5.0";
    delete report.leadArm.gpcPageReadback;
  }
  assertWithheld(before, after, /GPC/);
});

test("older passive evidence can show a network change but cannot prove a requested consent control took effect", () => {
  for (const version of ["sbl-v3.0.0", "sbl-v3.5.0"]) {
    const { before, after } = visits();
    before.provenance.scannerVersion = after.provenance.scannerVersion = version;
    const arm = after.leadArm;
    for (let i = 0; i < 5; i++) {
      const host = `tracking-${i}.example`;
      arm.network.push({ ...arm.network[1], id: i + 3, url: `https://${host}/`, domain: host, registrableDomain: host, entity: null });
    }
    arm.summary = buildArmSummaryV3(arm);
    assert.ok(diffScanReportsV3(before, after).regressions.some(r => r.kind === "third-party-domain-spike"));
    for (const { leadArm } of [before, after]) {
      leadArm.conditions.consentMode = leadArm.consent.mode = "reject-all";
      leadArm.consent.interaction = { attempted: true, clicked: true, clickedAtMs: 1300, layer: 1 };
      leadArm.consent.verification.consistency = "verified";
      leadArm.consent.verification.tcf = { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "denied" };
    }
    // The old scanner could record a dispatched click without establishing activation.
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    assert.match(diff.comparability.reasons.join(" "), /activation/);
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diffScanReportsV3(after, before).improvements, []);
  }
});

test("a saved consent setting alone cannot establish a post-choice comparison", () => {
  const { before, after } = visits();
  for (const { leadArm } of [before, after]) {
    const { consent } = leadArm;
    leadArm.conditions.consentMode = consent.mode = "accept-all";
    consent.interaction = { attempted: true, clicked: true, clickedAtMs: 1300, layer: 1 };
    consent.verification.consistency = "verified";
    consent.verification.tcf = { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "granted" };
  }
  assert.equal(diffScanReportsV3(before, after).comparability.status, "comparable");
  for (const breakChoice of [
    (arm: ScanArmV3) => { arm.consent.interaction = { attempted: true, clicked: false, layer: null }; },
    (arm: ScanArmV3) => { arm.consent.verification.tcf.state = "denied"; },
    (arm: ScanArmV3) => { arm.consent.verification.consistency = "inconclusive"; },
    (arm: ScanArmV3) => { arm.probes.consent.omittedCount = 1; }
  ]) {
    const changed = structuredClone(after);
    breakChoice(changed.leadArm);
    assertWithheld(before, changed, /consent/);
  }
});

test("different final pages block repeat claims but equivalent staging and production paths remain comparable", () => {
  const { before, after } = visits();
  after.finalUrl = after.leadArm.finalUrl = "https://shop.example/?view=another#section";
  assert.equal(diffScanReportsV3(before, after).comparability.status, "comparable");
  after.finalUrl = after.leadArm.finalUrl = "https://shop.example/login";
  assertWithheld(before, after, /final pages/);
  after.finalUrl = after.leadArm.finalUrl = "https://staging.shop.example/";
  assertWithheld(before, after, /final pages/);
  after.targetUrl = after.finalUrl;
  after.canonicalDomain = "staging.shop.example";
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.status, "comparable");
  assert.match(diff.comparability.notes.join(" "), /different domains/);
  assert.equal(diff.regressions[0]?.kind, "new-fingerprint-signal");
  after.finalUrl = after.leadArm.finalUrl = "https://staging.shop.example/login";
  assertWithheld(before, after, /final pages/);
});

test("a different scroll or typing setting cannot produce a new fingerprint regression", () => {
  for (const condition of ["scrollCheck", "activeInputProbe"] as const) {
    const { before, after } = visits();
    after.leadArm.conditions[condition] = false;
    assertWithheld(before, after, /settings differed/);
  }
});

test("a complete status cannot erase omitted rows or a coverage reason, and independent evidence survives", () => {
  const { before, after } = visits();
  after.leadArm.probes.fingerprinting.omittedCount = 1;
  const fp = diffScanReportsV3(before, after);
  assert.deepEqual(fp.regressions, []);
  assert.match(fp.comparability.families.fingerprinting.reasons.join(" "), /1 omitted/);
  assert.equal(fp.comparability.families.network.status, "comparable");
  after.leadArm.probes.fingerprinting.omittedCount = 0;
  after.leadArm.probes.network.reason = "request-cap-reached";
  const gap = diffScanReportsV3(before, after);
  for (const name of ["network", "keystrokes", "cname", "beacons", "entities", "policy"] as const) {
    assert.equal(gap.comparability.families[name].status, "insufficient-evidence", name);
  }
  assert.equal(gap.comparability.families.cookies.status, "comparable");
  assert.equal(gap.regressions[0]?.kind, "new-fingerprint-signal");
});

test("contradictory request totals cannot create a spike or an improvement in a raw report diff", () => {
  const { before, after } = visits();
  const summary = after.leadArm.summary;
  summary.totalRequests += 5;
  summary.thirdPartyRequests += 5;
  summary.thirdPartyDomains += 5;
  for (const [a, b] of [[before, after], [after, before]]) {
    const diff = diffScanReportsV3(a, b);
    assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
    assert.equal(diff.metrics.totalRequestsDelta, 0);
    assert.equal(diff.metrics.thirdPartyRequestsDelta, 0);
    assert.equal(diff.metrics.thirdPartyDomainsDelta, 0);
    assert.equal(diff.regressions.some(r => r.kind === "third-party-domain-spike"), false);
    assert.equal(diff.improvements.some(s => s.includes("Third-party domains")), false);
  }
});

test("cookie deltas follow the retained rows while a contradictory summary withholds only that family", () => {
  for (const field of ["cookiesTotal", "longLivedCookies"] as const) {
    const { before, after } = visits();
    after.leadArm.summary[field] += 4;
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.families.cookies.status, "insufficient-evidence");
    assert.equal(diff.metrics.cookiesDelta, 0);
    assert.equal(diff.metrics.longLivedCookiesDelta, 0);
    assert.equal(diff.regressions[0]?.kind, "new-fingerprint-signal");
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3, syntheticRedirectsV3 } from "./v3-test-fixtures";
import { evaluateFailOnRulesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { redactScanReportV3, reportV3Digest } from "./v3/redaction";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { toPublicScanReportV3 } from "./v3/public-report";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { SCANNER_V3_VERSION } from "./v3/scanner/version";
import { loadReportV3, saveReportV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

test("an HTTP typing report needs an eligible phase, observed host and matching recipient", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.keystrokes.countingUnit = "request-or-frame";
  const row = arm.network[1];
  row.phase = "active-input";
  arm.keystrokes.leaks = [{
    phase: "active-input", transport: "http-body", domain: row.domain, registrableDomain: row.registrableDomain,
    thirdParty: true, encoding: "plain"
  }];
  arm.summary.keystrokeLeaksCount = 1;
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const dotted = structuredClone(report);
  const target = dotted.leadArm.network[1];
  target.url = target.url.replace(target.domain, target.domain + ".");
  target.domain += ".";
  assert.deepEqual(validateReportEvidenceV3(dotted), []);
  assert.ok(target.domain.endsWith("."));
  target.domain += ".";
  assert.match(validateReportEvidenceV3(dotted).join(" "), /keystrokes\.leaks/);
  const plain = structuredClone(report);
  const pending = plain.leadArm.network[1];
  pending.url = pending.url.replace(/^https:/, "http:");
  pending.status = null;
  assert.match(validateReportEvidenceV3(plain).join(" "), /keystrokes\.leaks/);
  plain.provenance.scannerVersion = "sbl-v3.30.0";
  const wire = JSON.stringify(plain);
  assert.deepEqual(validateReportEvidenceV3(plain), []);
  assert.ok(verifyReportV3Json(wire).ok);
  const displayed = toPublicScanReportV3(plain, "display").leadArm;
  assert.equal(displayed.summary.keystrokeLeaksCount, 0);
  assert.deepEqual(displayed.keystrokes.leaks, []);
  assert.equal(displayed.probes.keystrokes.reason, "typing-dispatch-unconfirmed");
  assert.equal(evaluateFailOnRulesV3(plain, null, ["keystrokes"])[0]?.kind, "insufficient-evidence");
  assert.ok(!reportToSarifV3(plain).runs[0].results.some(r => r.ruleId === "SBL-KEYSTROKE-EXFIL"));
  assert.equal(JSON.stringify(plain), wire);
  const leak = arm.keystrokes.leaks[0];
  for (const patch of [
    { transport: "invalid" }, { phase: "other" }, { phase: "passive-load" },
    { domain: "different.example" }, { thirdParty: false }, { cnameTarget: "unsupported.example" }
  ]) {
    const invalid = structuredClone(report);
    Object.assign(invalid.leadArm.keystrokes.leaks[0], patch);
    assert.match(validateReportEvidenceV3(invalid).join(" "), /keystrokes\.leaks/);
    assert.equal(verifyReportV3Json(JSON.stringify(invalid)).ok, false);
  }
  const preflight = structuredClone(report);
  preflight.leadArm.network[1].method = "OPTIONS";
  assert.match(validateReportEvidenceV3(preflight).join(" "), /matching active-input/);
  preflight.leadArm.keystrokes.leaks[0].transport = "http-url";
  assert.deepEqual(validateReportEvidenceV3(preflight), []);
  arm.keystrokes.leaks.push(leak);
  arm.summary.keystrokeLeaksCount = 2;
  assert.match(validateReportEvidenceV3(report).join(" "), /leaks\[1\]/);
  arm.keystrokes.leaks = [];
  arm.summary.keystrokeLeaksCount = 0;
  arm.conditions.activeInputProbe = false;
  assert.match(validateReportEvidenceV3(report).join(" "), /typing disabled/);
});

test("a truncated policy cannot certify a disclosure change or complete coverage", () => {
  const before = makeSyntheticReportV3();
  before.leadArm.policy = {
    url: "https://shop.example/privacy", language: "en", textLength: 500, fromIframe: false,
    claims: [], mentionedEntities: ["Google Analytics"], unmentionedEntities: []
  };
  const after = structuredClone(before);
  after.reportId = "20261218-11223344556677889900aabbccddeeff";
  after.scannedAt = "2026-12-18T12:00:00.000Z";
  after.leadArm.policy = { ...before.leadArm.policy, truncated: true, mentionedEntities: [], unmentionedEntities: ["Google Analytics"] };
  assert.match(validateReportEvidenceV3(after).join(" "), /policy\.truncated/);
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.families.policy.status, "insufficient-evidence");
  assert.match(diff.comparability.families.policy.reasons.join(" "), /policy was truncated/);
  assert.ok(!diff.regressions.some(r => r.kind === "policy-disclosure-regression"));
});

test("current typing reports preserve discovery and credible field counts across every arm", () => {
  const report = makeSyntheticReportV3({ comparisonArms: [makeSyntheticArmV3({ armId: "other" })] });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    const original = structuredClone(arm.keystrokes);
    delete arm.keystrokes.discovery;
    assert.match(validateReportEvidenceV3(report).join(" "), /discovery is required/);
    assert.equal(verifyReportV3Json(JSON.stringify(report), { expectedSha256: reportV3Digest(report) }).ok, false);
    arm.keystrokes = original;
    for (const field of ["iframeFieldsTyped", "shadowDomFieldsTyped", "fieldsTyped"] as const) {
      for (const value of [1.5, 7, ...(field === "fieldsTyped" ? [] : [2])]) {
        const prior = original[field];
        arm.keystrokes[field] = value;
        assert.match(validateReportEvidenceV3(report).join(" "), /six-attempt limit/);
        arm.keystrokes[field] = prior;
      }
    }
  }
  report.provenance.scannerVersion = "sbl-v3.21.0";
  delete report.leadArm.keystrokes.discovery;
  assert.deepEqual(validateReportEvidenceV3(report), []);
});

test("identical request rows cannot support a new five-domain spike even with a matching file digest", () => {
  const before = redactScanReportV3(makeSyntheticReportV3());
  const after = structuredClone(before);
  after.reportId = "20261216-1122334455667788";
  assert.equal(verifyReportV3Json(JSON.stringify(after)).ok, true);
  for (const key of ["totalRequests", "thirdPartyRequests", "thirdPartyDomains"] as const) {
    after.leadArm.summary[key] += 5;
  }
  const check = verifyReportV3Json(JSON.stringify(after), { expectedSha256: reportV3Digest(after) });
  assert.equal(check.digestMatched, true);
  assert.equal(check.ok, false);
  assert.match(check.issues.join(", "), /leadArm\.summary\.thirdPartyDomains/);
  assert.match(validateReportEvidenceV3(after, "reader")[0], /request total for the lead visit .*summary says 7, but the evidence supports 2/);
  for (const [a, b] of [[before, after], [after, before]]) {
    const diff = diffScanReportsV3(a, { ...b, scannedAt: "2026-11-27T12:00:00.000Z" });
    assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
    assert.equal(diff.metrics.thirdPartyDomainsDelta, 0);
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diff.improvements, []);
  }
  for (const threshold of [2, 50]) {
    const rules = evaluateFailOnRulesV3(after, null, [`third-parties>${threshold}`]);
    assert.deepEqual(rules.map(r => r.kind), ["insufficient-evidence"]);
  }
});

test("each modern visit must support its own counts, even without a comparison row", () => {
  const report = makeSyntheticReportV3({ comparisonArms: [makeSyntheticArmV3({ armId: "second" })] });
  assert.deepEqual(validateReportEvidenceV3(report), []);
  for (const field of [
    "totalRequests", "thirdPartyRequests", "thirdPartyDomains", "shieldsMatchedRequests",
    "shieldsBlockedStandard", "shieldsBlockedAggressive", "cookiesTotal", "thirdPartyCookies",
    "longLivedCookies", "partitionedCookies", "storageKeysTotal", "websocketsTotal",
    "serviceWorkersTotal", "beaconPlatforms", "fingerprintKindsCount", "keystrokeLeaksCount",
    "trackingRequests", "cnameCloaksCount", "serverSideTaggingEndpoints"
  ] as const) {
    const copy = structuredClone(report);
    copy.comparisonArms[0].summary[field]++;
    const errors = validateReportEvidenceV3(copy);
    assert.equal(errors.length, 1, field);
    assert.ok(errors[0].startsWith(`comparisonArms[0].summary.${field}`), errors[0]);
  }
  report.leadArm.network = [];
  assert.ok(validateReportEvidenceV3(report).some(issue => issue.startsWith("leadArm.summary.totalRequests")));
  report.provenance.scannerVersion = "sbl-v3.3.0";
  assert.deepEqual(validateReportEvidenceV3(report), []);
});

test("a comparison landing on another site uses that visit's first party for redirect counts", () => {
  const arm = makeSyntheticArmV3({ armId: "second", finalUrl: "https://other.example/" });
  const document = arm.network[0];
  document.domain = document.registrableDomain = "other.example";
  document.url = arm.finalUrl;
  Object.assign(document, syntheticRedirectsV3("https://www.other.example/about"));
  assert.deepEqual(validateReportEvidenceV3(makeSyntheticReportV3({ comparisonArms: [arm] })), []);
  document.redirectChain = ["https://shop.example/about"];
  const errors = validateReportEvidenceV3(makeSyntheticReportV3({ comparisonArms: [arm] }));
  assert.ok(errors.some(issue => issue.startsWith("comparisonArms[0].summary.thirdPartyDomains")));
});

test("only a different historical catalog can leave tracking attribution for a redirect unresolved", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.probes.adblockLists = { status: "complete" };
  Object.assign(arm.network[0], syntheticRedirectsV3("https://www.google-analytics.com/", "https://criteo.com/"));
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
  assert.equal(arm.summary.trackingRequests, 2);
  const trackingIssues = () => validateReportEvidenceV3(report).filter(issue => issue.includes("trackingRequests"));
  for (const count of [0, 1, 2, 3]) {
    arm.summary.trackingRequests = count;
    report.provenance.engineVersions.entityCatalogDigest = "older-catalog";
    assert.equal(trackingIssues().length, count === 1 || count === 2 ? 0 : 1);
    if (count === 1 || count === 2) {
      const json = toPublicScanReportV3(report, "json");
      assert.equal(json.leadArm.summary.trackingRequests, count);
      const display = toPublicScanReportV3(report, "display");
      assert.equal(display.leadArm.summary.trackingRequests, 1);
      assert.equal(display.leadArm.probes.adblockLists?.status, "partial");
    }
    report.provenance.engineVersions.entityCatalogDigest = GLOBAL_ENTITY_CATALOG_V3_STATS.digest;
    assert.equal(trackingIssues().length, count === 2 ? 0 : 1);
  }
});

test("persistence and readback reject a contradictory modern report without rewriting it", async () => {
  const report = makeSyntheticReportV3();
  report.leadArm.summary.totalRequests++;
  const original = JSON.stringify(report);
  const store: BlobStoreV3 = {
    getJson: async () => original,
    putJson: async () => assert.fail("unexpected write"),
    putBinary: async () => assert.fail("unexpected write"),
    getBinary: async () => null,
    delete: async () => assert.fail("unexpected delete")
  };
  await assert.rejects(saveReportV3(store, report), /leadArm\.summary\.totalRequests/);
  await assert.rejects(loadReportV3(store, report.reportId), /leadArm\.summary\.totalRequests/);
  assert.equal(JSON.stringify(report), original);
});

test("a change in measurement rules cannot establish a site regression", () => {
  const match = /^sbl-v3\.(\d+)\.\d+$/.exec(SCANNER_V3_VERSION);
  assert.ok(match && Number(match[1]) > 6, SCANNER_V3_VERSION);
  const current = makeSyntheticReportV3({ reportId: "20261216-1122334455667788", scannedAt: "2026-12-16T00:00:00.000Z" });
  for (let minor = 6; minor < Number(match[1]); minor++) {
    const previous = `sbl-v3.${minor}.0`;
    const older = makeSyntheticReportV3();
    older.provenance.scannerVersion = previous;
    const diff = diffScanReportsV3(older, current);
    assert.equal(diff.comparability.status, "insufficient-evidence", previous);
    assert.match(diff.comparability.reasons.join(" "), /scanner version changed/, previous);
    assert.deepEqual(diff.regressions, [], previous);
    assert.deepEqual(diff.improvements, [], previous);
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fixtureReceiptV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { investigationQuestions } from "./v3/investigation-questions";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { submitV3RuntimeScan } from "./v3/client-scan";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, storedReportV3Digest } from "./v3/redaction";
import type { ScanReportV3 } from "./v3/schema";
import { loadReportV3, saveReportV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { recordedCookieCountsV3, validateReportEvidenceV3 } from "./v3/summary-evidence";

function browserRead(report: ScanReportV3) {
  return submitV3RuntimeScan({
    targetUrl: report.targetUrl,
    form: {
      device: "desktop", region: "auto", gpcEnabled: false, compareGpc: false, activeInputProbe: true,
      compareShields: false, shieldsStrength: "standard", compareConsent: false, accessKey: ""
    },
    gpcComparisonEnabled: false, shieldsComparisonEnabled: false, consentComparisonEnabled: false,
    scannerRequiresAccessKey: false, turnstileRequired: false, turnstileToken: "",
    resolveApiUrl: path => "https://scan.example" + path,
    fetcher: async (_, init) => Response.json(fixtureReceiptV3(
      { ...report, scannedAt: new Date().toISOString() }, JSON.parse(String(init.body)).requestId
    ))
  });
}

test("matching counts and trusted digests cannot verify contradictory cookies in either visit", () => {
  for (const patch of [
    { session: true }, { session: false, ttlDays: null },
    { httpOnly: true, setVia: "js" }, { httpOnly: true, setVia: "unknown" },
    { httpOnly: false, setVia: "http" }, { phase: "policy-check" }
  ]) {
    const report = redactScanReportV3(makeSyntheticReportV3());
    const arm = report.leadArm;
    Object.assign(arm.cookies[0], patch);
    Object.assign(arm.summary, recordedCookieCountsV3(arm));
    const raw = JSON.stringify(report);
    for (const json of [raw, serializeV3ReportForDownload(toPublicScanReportV3(report))]) {
      const result = verifyReportV3Json(json, { expectedSha256: storedReportV3Digest(JSON.parse(json)) });
      assert.equal(result.digestMatched, true);
      assert.equal(result.ok, false);
      assert.match(result.issues.join(", "), /leadArm\.cookies\[0\]/);
    }
    assert.match(validateReportEvidenceV3(report, "reader")[0], /cookie details for the lead visit/);
    assert.equal(JSON.stringify(report), raw);
  }
  const second = makeSyntheticArmV3({ armId: "second" });
  second.cookies[0].session = true;
  const report = makeSyntheticReportV3({ comparisonArms: [second] });
  assert.match(validateReportEvidenceV3(report)[0], /comparisonArms\[0\]\.cookies\[0\]\.ttlDays/);
});

test("bad cookie metadata fails before display without repeating supplied values", () => {
  const invalid = {
    ttlDays: [-1, "400"], session: [0], secure: ["yes"], httpOnly: [null], thirdParty: ["false"],
    phase: ["invented"], setVia: ["script"], registrableDomain: [null], path: [null], sameSite: [false],
    partitionKey: [false, {}, "", "null", "file:///local", "https://user@shop.example", "https://shop.example/private"]
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of [...values, undefined]) {
      const report = redactScanReportV3(makeSyntheticReportV3());
      Object.assign(report.leadArm.cookies[0], { [key]: value });
      const raw = JSON.stringify(report);
      const expectedSha256 = createHash("sha256").update(raw).digest("hex");
      const result = verifyReportV3Json(raw, { expectedSha256 });
      assert.equal(result.digestMatched, true);
      assert.equal(result.ok, false);
      const issue = validateReportEvidenceV3(report, "reader")[0];
      assert.ok(issue.startsWith("leadArm.cookies[0]." + key), issue);
      assert.doesNotMatch(issue, /shop\.example|private|user@/);
    }
  }
});

test("verify cookie attribution within one jar, without assuming that the final site set the cookies", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const first = arm.cookies[0];
  first.thirdParty = true;
  first.setVia = "unknown";
  first.ttlDays = 0;
  arm.cookies.push({ ...first, name: "other", session: true, ttlDays: null, partitionKey: "https://shop.example" });
  Object.assign(arm.summary, recordedCookieCountsV3(arm));
  assert.deepEqual(validateReportEvidenceV3(report), []);
  arm.cookies[1].thirdParty = false;
  Object.assign(arm.summary, recordedCookieCountsV3(arm));
  assert.match(validateReportEvidenceV3(report)[0], /cookies\[1\]\.thirdParty/);
  for (const row of arm.cookies) row.registrableDomain = row.domain = "redacted-sentinel.example";
  assert.deepEqual(validateReportEvidenceV3(report), []);
});

test("phase checks preserve skipped input, interrupted visits, historical setters and withheld partitions", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const cookie = arm.cookies[0];
  cookie.phase = "active-input";
  arm.phases.find(p => p.name === cookie.phase)!.status = "skipped";
  assert.deepEqual(validateReportEvidenceV3(report), []);
  arm.phases = arm.phases.filter(p => p.name !== cookie.phase);
  assert.match(validateReportEvidenceV3(report)[0], /cookies\[0\]\.phase/);
  arm.phases = [];
  assert.match(validateReportEvidenceV3(report)[0], /cookies\[0\]\.phase/);
  arm.loadOutcome = "timeout";
  assert.deepEqual(validateReportEvidenceV3(report), []);
  arm.loadOutcome = "ok";
  report.provenance.scannerVersion = "sbl-v3.3.0";
  for (const partitionKey of ["[invalid-origin]", "[redacted-origin]", "https://redacted-sentinel.example"]) {
    cookie.partitionKey = partitionKey;
    assert.equal(cookie.setVia, "js");
    assert.deepEqual(validateReportEvidenceV3(report), []);
  }
});

test("browser submission and durable storage reject inconsistent cookies before publishing", async () => {
  const report = redactScanReportV3(makeSyntheticReportV3());
  assert.equal((await browserRead(report)).reportId, report.reportId);
  report.leadArm.cookies[0].session = true;
  const raw = JSON.stringify(report);
  const blobs: BlobStoreV3 = {
    getJson: async () => raw, putJson: async () => assert.fail("unexpected write"),
    getBinary: async () => null, putBinary: async () => assert.fail("unexpected write"), delete: async () => {}
  };
  const badCookie = /leadArm\.cookies\[0\]\.ttlDays/;
  await assert.rejects(browserRead(report), badCookie);
  await assert.rejects(saveReportV3(blobs, report), badCookie);
  await assert.rejects(loadReportV3(blobs, report.reportId), badCookie);
});

test("a rounded zero expiry is still non-session evidence, including in a partial capture", () => {
  const arm = makeSyntheticArmV3();
  const short = { ...arm.cookies[0], session: false, ttlDays: 0, thirdParty: true };
  arm.cookies = [short, { ...short, session: true, ttlDays: null }];
  const answer = () => investigationQuestions(arm, "/leadArm", true).find(q => q.topic === "storage")!.answer;
  assert.match(answer(), /^1 cookie .*1 third-party cookie/);
  arm.probes.cookies = { status: "partial", reason: "cookie-cap-reached" };
  assert.match(answer(), /^At least 1 cookie/);
  arm.cookies = [];
  assert.match(answer(), /unknown/);
});

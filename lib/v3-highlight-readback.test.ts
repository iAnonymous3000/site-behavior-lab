import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import { createFsBlobStoreV3, loadReportV3, saveReportV3 } from "./v3/storage/blob-store";

test("long policy links survive saving, public readback and JSON download with one verified digest", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "sbl-highlight-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createFsBlobStoreV3(directory);
  for (const [historical, textLength] of [[false, 500], [true, 500], [true, 4500]] as const) {
    const report = makeSyntheticReportV3();
    if (historical) {
      report.provenance.scannerVersion = "sbl-v3.0.0";
      report.provenance.acquisition = "ci-corpus";
    }
    const url = "https://shop.example/privacy" + "/international-privacy-notices".repeat(historical ? 14 : 11);
    report.leadArm.policy = {
      url: url + "?session=private-query#private-fragment",
      language: "en", textLength, fromIframe: false,
      claims: [], mentionedEntities: [], unmentionedEntities: ["Google Analytics"]
    };
    const projected = toPublicScanReportV3(redactScanReportV3(report));
    const key = await saveReportV3(store, projected);
    const stored = await loadReportV3(store, report.reportId);
    assert.ok(stored);
    const expectedSha256 = storedReportV3Digest(stored);
    const reopened = toPublicScanReportV3(stored);
    assert.equal(reopened.leadArm.policy?.url, url);
    const highlight = reopened.highlights.find(h => h.id === "policy-unmentioned-entities");
    if (historical) {
      assert.ok(reopened.highlights.some(h => h.id === "older-scanner-withheld"));
      assert.equal(reopened.leadArm.probes.keystrokes.reason, "recorded-by-older-scanner");
    }
    if (historical && textLength === 500) {
      assert.equal(highlight, undefined);
      assert.equal(toPublicScanReportV3(stored, "display").leadArm.probes.policy.reason, "policy-coverage-unverified");
    } else {
      assert.ok(highlight && highlight.detail.length <= 400);
      assert.match(highlight.detail, /Google Analytics/);
      assert.match(highlight.detail, /The policy may use a different name or describe a category of services\./);
    }
    const downloaded = serializeV3ReportForDownload(reopened);
    for (const json of [await store.getJson(key), JSON.stringify(reopened), downloaded]) {
      assert.ok(json);
      assert.doesNotMatch(json, /private-query|private-fragment/);
      assert.deepEqual(verifyReportV3Json(json, { expectedSha256 }).issues, []);
    }
    assert.equal(storedReportV3Digest(toPublicScanReportV3(JSON.parse(downloaded))), expectedSha256);
  }
});

test("a long private query cannot displace the finding from a saved policy highlight", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.policy = {
    url: "https://shop.example/privacy?session=" + "private-query".repeat(50),
    language: "en", textLength: 500, fromIframe: false,
    claims: [], mentionedEntities: [], unmentionedEntities: ["Google Analytics"]
  };
  const { report: stored, serialized } = serializePublicSeedReportV3(report);
  assert.doesNotMatch(serialized, /private-query/);
  assert.match(stored.highlights.find(h => h.category === "policy")?.detail ?? "", /Google Analytics/);
  assert.equal(storedReportV3Digest(toPublicScanReportV3(stored)), storedReportV3Digest(stored));
});

test("rebuilt typing highlights respect the saved detail limit without losing recipients", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.keystrokes.leaks = [1, 2, 3, 4].map(n => ({
    domain: `${"a".repeat(52)}.${"b".repeat(52)}.tracker${n}.example`,
    registrableDomain: `tracker${n}.example`,
    thirdParty: true, transport: "http-body", encoding: "plain", phase: "active-input"
  }));
  report.leadArm.summary.keystrokeLeaksCount = 4;
  const stored = redactScanReportV3(toPublicScanReportV3(report));
  const digest = storedReportV3Digest(stored);
  stored.highlights = [];
  const reopened = toPublicScanReportV3(stored);
  assert.equal(reopened.leadArm.keystrokes.leaks.length, 4);
  assert.ok(reopened.highlights.some(h => h.id === "typing-test-transmission"));
  assert.equal(storedReportV3Digest(reopened), digest);
});

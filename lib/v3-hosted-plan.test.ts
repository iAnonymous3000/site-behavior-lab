import assert from "node:assert/strict";
import test from "node:test";
import { parseHostedScanPlan } from "./v3/hosted-scan-plan";
import { canonicalJsonV3 } from "./v3/canonical-json";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule } from "./v3-test-render";
import { scanLimitStateForTests } from "./scan-limits";

const url = "https://shop.example/";
const parse = (o: object) => parseHostedScanPlan(JSON.stringify({ url, ...o }), false);

test("hosted plans preserve explicit switches, default to observation and never infer typing", () => {
  const implicit = parse({});
  assert.ok(implicit.ok);
  assert.deepEqual(implicit.request, {
    url, device: "desktop", gpcEnabled: false, shieldsMode: "off", consentMode: "observe",
    scrollCheck: true, activeInputProbe: false, policyCheck: true, comparisons: [], acquisition: "live-api"
  });
  const explicit = parse({ activeInputProbe: true, gpcEnabled: true, scrollCheck: false, policyCheck: false, comparisons: ["gpc"] });
  assert.ok(explicit.ok);
  assert.deepEqual(explicit.request, { ...implicit.request, activeInputProbe: true, gpcEnabled: true, scrollCheck: false, policyCheck: false });
});

test("the admission gate preserves the public refusal reason without echoing submitted data", () => {
  for (const [body, message, cause] of [
    ["{", "Request body must be valid JSON.", "request-rejected"],
    ['{"url":"first","u\\u0072l":"second"}', "Request body must use unique field names.", "request-rejected"],
    [JSON.stringify({ url: "file:///example" }), "Only HTTP and HTTPS URLs can be scanned.", "invalid-url"],
    [JSON.stringify({ url: "https://user:secret@shop.example/" }), "Credentials in URLs are not supported.", "invalid-url"]
  ] as const) {
    assert.deepEqual(parseHostedScanPlan(body, false), { ok: false, message, cause, status: 400 });
  }
});

test("malformed or interactive hosted plans stop before slots, setup, storage and dispatch", async () => {
  let setups = 0;
  const { POST } = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext() { setups++; throw new Error("unexpected"); } }
  });
  const inputs = [
    ...["gpcEnabled", "activeInputProbe", "scrollCheck", "policyCheck"].flatMap(key =>
      ["false", 0, 1, null, [], {}].map(v => ({ [key]: v }))),
    { requestId: null }, { requestId: "" }, { requestId: "x".repeat(32) },
    { comparisons: "gpc" }, { comparisons: ["gpc", "unknown"] }, { comparisons: ["consent-reject"] },
    { consentMode: "accept-all" }, { compareConsent: true }, { compareGpc: true }, { comparisons: ["consent-accept"] },
    { device: "other" }, { visibility: null }, { region: "elsewhere" }, { policyChek: false }, { shieldsMode: 1 }
  ];
  const before = scanLimitStateForTests();
  for (const data of [...inputs.map(o => JSON.stringify({ url, ...o })),
    '{"url":"https://shop.example","activeInputProbe":false,"active\\u0049nputProbe":true}']) {
    assert.equal(parseHostedScanPlan(data, true).ok, false);
    const response = await POST(new Request(url + "api/v3/scan", { method: "POST", headers: { "content-type": "application/json" }, body: data }));
    assert.equal(response.status, 400, data);
  }
  assert.equal(setups, 0);
  assert.deepEqual(scanLimitStateForTests(), before);
});

test("verification accepts only finite evidence and actual HTTP status codes or null", () => {
  assert.throws(() => canonicalJsonV3({ sample: [Number.POSITIVE_INFINITY] }), /finite/);
  const report = makeSyntheticReportV3();
  const row = report.leadArm.network[0];
  assert.ok(row);
  const original = JSON.stringify(report);
  for (const status of [0, 99, 1000, 200.5, "200", false, undefined]) {
    Object.assign(row, { status });
    const verified = verifyReportV3Json(JSON.stringify(report));
    assert.equal(verified.ok, false);
    assert.match(verified.issues.join(" "), /status/);
  }
  const invalid = '{"unused":1e999,' + original.slice(1);
  assert.equal(verifyReportV3Json(invalid).ok, false);
});

test("verification rejects ambiguous keys before digest checks at every depth", () => {
  const doc = JSON.stringify(makeSyntheticReportV3());
  const result = verifyReportV3Json(doc);
  assert.ok(result.ok && result.digest);
  assert.ok(verifyReportV3Json("  "+doc, { expectedSha256: result.digest }).ok);
  for (const bad of ['{"report\\u0049d":"old",'+doc.slice(1), doc.replace('"probes":{', '"probes":{"network":null,')]) {
    assert.notEqual(doc, bad);
    const verified = verifyReportV3Json(bad, { expectedSha256: result.digest });
    assert.equal(verified.ok, false);
    assert.match(verified.issues.join(" "), /duplicate-key/);
  }
  const ambiguous = '{"reports":[],"reports":[{"reportId":"'+result.reportId+'","sha256":"'+result.rawDigest+'"}]}';
  assert.equal(verifyReportV3Json(doc, { manifestJson: ambiguous }).manifestMatched, false);
  assert.equal(verifyReportV3Json(doc, { expectedSha256: "" }).ok, false);
});

test("a stale page or a producer change after health is refused before admission", async () => {
  const requestId = "a".repeat(32);
  const expectedScannerVersion = makeSyntheticReportV3().provenance.scannerVersion;
  const binding = { requestId, receiptVersion: 1, expectedScannerVersion };
  assert.ok(parse(binding).ok);
  assert.ok(parse({}).ok);
  const before = scanLimitStateForTests();
  let setups = 0;
  const { POST } = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext() { setups++; throw new Error("unexpected"); } }
  });
  for (const stale of [{ requestId }, { receiptVersion: 1, expectedScannerVersion },
    { ...binding, receiptVersion: "1" }, { ...binding, receiptVersion: 2 },
    { ...binding, expectedScannerVersion: "sbl-v3.22.0" }, { ...binding, expectedScannerVersion: "sbl-v3.24.0" },
    { ...binding, expectedScannerVersion: "sbl-v3.25.0" }, { ...binding, expectedScannerVersion: "sbl-v3.26.0" },
    { ...binding, expectedScannerVersion: "sbl-v3.27.2" }]) {
    assert.equal(parse(stale).ok, false);
    const response = await POST(new Request(url + "api/v3/scan", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, ...stale })
    }));
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /No visit started/);
  }
  assert.equal(setups, 0);
  assert.deepEqual(scanLimitStateForTests(), before);
});

test("the verifier names the matched identity without conflating canonical JSON and file bytes", () => {
  const report = makeSyntheticReportV3();
  const file = JSON.stringify(report, null, 2) + "\n";
  const result = verifyReportV3Json(file);
  assert.ok(result.ok && result.digest && result.rawDigest);
  assert.notEqual(result.digest, result.rawDigest);
  assert.equal(result.matchedDigestKind, null);
  assert.equal(verifyReportV3Json(file, { expectedSha256: result.digest }).matchedDigestKind, "canonical");
  assert.equal(verifyReportV3Json(file, { expectedSha256: result.rawDigest }).matchedDigestKind, "raw");
  assert.equal(verifyReportV3Json(canonicalJsonV3(report), { expectedSha256: result.digest }).matchedDigestKind, "both");
  for (const expectedSha256 of ["", "0".repeat(64), "bad"]) {
    const failed = verifyReportV3Json(file, { expectedSha256 });
    assert.equal(failed.ok, false);
    assert.equal(failed.digestMatched, false);
    assert.equal(failed.matchedDigestKind, "none");
  }
});

test("hosted scans reject unsupported site keys before admitting any visit", () => {
  for (const url of ["https://[2606:4700:4700::1111]/", "http://my_bucket.s3.amazonaws.com/", "https://my_site.pages.dev/"]) {
    const result = parse({ url });
    assert.equal(result.ok, false);
  }
  for (const url of ["example.org:8443", "https://münchen.de.", "https://8.8.8.8"]) assert.equal(parse({ url }).ok, true);
});

test("verification refuses broken request, beacon and provenance fields without throwing", () => {
  for (const version of ["sbl-v3.24.0", makeSyntheticReportV3().provenance.scannerVersion]) {
    const original = makeSyntheticReportV3();
    original.provenance.scannerVersion = version;
    const edits: Array<(r: typeof original) => void> = [
      r => { r.leadArm.network[0].encodedBytes = -1; },
      r => { r.leadArm.network[0].id = r.leadArm.network[1].id; },
      r => { Reflect.deleteProperty(r.leadArm.network[0].shields, "matched"); },
      r => { Reflect.deleteProperty(r.leadArm.network[0], "redirectChain"); },
      r => { Object.assign(r.leadArm.network[0], { redirectChain: [null] }); },
      r => { Object.assign(r.leadArm, { beacons: [{}] }); },
      r => { r.provenance.engineVersions.filterListsDigest = "zz"; },
      r => { r.provenance.buildCommit = "not a commit"; }
    ];
    assert.equal(verifyReportV3Json(JSON.stringify(original)).ok, true);
    for (const edit of edits) {
      const report = structuredClone(original);
      edit(report);
      const verified = verifyReportV3Json(JSON.stringify(report));
      assert.equal(verified.ok, false);
      assert.ok(verified.issues.length);
    }
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticReportV3, syntheticRedirectsV3 } from "./v3-test-fixtures";
import { assertNoUnredactedSecretsV3, redactScanReportV3, redactUrlV3, storedReportV3Digest } from "./v3/redaction";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { findingsV3 } from "./v3/findings";
import { toPublicScanReportV3 } from "./v3/public-report";

const origin = "https://shop.example";
const plants = [
  ["article", "2000-01-01"], ["year", "01-30-2000"], ["lookup", "202-555-0143"],
  ["call", "+1 (202) 555-0143"], ["doc", "000-00-0000"], ["ref", "A1234567"],
  ["people", "sample-person"], ["patients", "abc9"], ["user", "Ada Sample"],
  ["id", "012345678"], ["member", "2025550143"], ["account", "name@example.invalid"],
  ["callback", "https://shop.example/patients/short-code"], ["first", "ssn=000-00-0000"],
  ["users", "short-code/follow-up"], ["record", "2000/01/01"]
];

test("synthetic private path segments are masked before persistence, including nested and encoded forms", () => {
  for (const [context, value] of plants) for (const depth of [0, 1, 2, 3]) {
    let encoded = value;
    for (let i = 0; i < depth; i++) encoded = encodeURIComponent(encoded).replaceAll("-", "%2D");
    const result = redactUrlV3(origin + "/" + context + "/" + encoded + "?q=private");
    assert.ok(result.startsWith(origin + "/" + context + "/[redacted-"), context + " at encoding depth " + depth);
    assert.doesNotMatch(result, /2000|555|000-00|A1234567|sample-person|abc9|short-code|Ada|012345678|name@/);
    assert.equal(redactUrlV3(result), result);
  }
});

test("public routes, short product codes and legal citations remain distinguishable", () => {
  for (const route of ["/account/settings", "/product/AX-128", "/help-center", "/articles/2026/12",
    "/legal/42-USC-1983", "/release/v3.39.0", "/privacy-policy", "/css/main-v2.css", "/robots.txt"]) {
    assert.equal(redactUrlV3(origin + route), origin + route);
  }
  // Dates are indistinguishable from dates of birth. A date in an article
  // slug is deliberately lost too. Arbitrary unlabelled words can remain.
  assert.equal(redactUrlV3(origin + "/news/2026-12-27"), origin + "/news/[redacted-token]");
  assert.equal(redactUrlV3(origin + "/notes/plain-word"), origin + "/notes/plain-word");
});

test("an older original remains intact while nested paths disappear in each public projection", () => {
  const report = makeSyntheticReportV3();
  report.provenance.scannerVersion = "sbl-v3.38.0";
  const arm = report.leadArm;
  const r = arm.network[0];
  const phone = origin + "/lookup/202-555-0143";
  const named = origin + "/people/sample-person";
  report.targetUrl = phone;
  report.finalUrl = arm.finalUrl = r.url = named;
  Object.assign(r, syntheticRedirectsV3(origin + "/id/000-00-0000"));
  r.shields.rewrittenUrl = origin + "/doc/A1234567";
  r.initiator = { type: "script", scriptUrl: origin + "/user/abc9",
    callStack: [{ url: named, domain: "shop.example", functionName: "load " + phone }] };
  r.responseHeaders.cacheControl = "test=" + phone;
  r.responseHeaders.referrerPolicy = "test /patients/sample-person";
  report.highlights[0].detail = "Opened " + origin + "/record/2000-01-01";
  if (arm.cookies.length) arm.cookies[0].path = "/user/abc9";
  const original = storedReportV3Digest(report);
  const cleaned = redactScanReportV3(report);
  assert.deepEqual(redactScanReportV3(cleaned), cleaned);
  assertNoUnredactedSecretsV3(cleaned);
  const display = toPublicScanReportV3(cleaned, "display");
  for (const view of [cleaned, display, findingsV3(display), formatReportMarkdownV3(display),
    renderReportV3PrintHtml(cleaned)]) {
    assert.doesNotMatch(JSON.stringify(view), /sample-person|202-555-0143|000-00-0000|2000-01-01|A1234567|abc9/);
  }
  assert.equal(storedReportV3Digest(report), original);
  assert.notEqual(storedReportV3Digest(cleaned), original);
});

test("embedded route words survive without exempting assignments, identifiers or deeper labels", () => {
  const report = makeSyntheticReportV3();
  const cases = [
    ["cache:/account/settings?remove=sensitive", "cache:/account/settings"],
    ["cache:/account/profile/help", "cache:/account/profile/help"],
    ["cache:/account/settings-other", "[redacted-token]"],
    ["cache:/account/profile/hidden-name", "[redacted-token]"],
    ["cache:/account%2Fprofile%2Fhidden-name", "[redacted-token]"],
    ["cache:/u/hidden-name", "[redacted-token]"],
    ["account=settings", "[redacted-token]"]
  ];
  report.leadArm.storage = cases.map(([keyOrStore]) => ({
    origin, domain: "shop.example", thirdParty: false, area: "cacheStorage",
    keyOrStore, valueBytes: 12, phase: "passive-load", entity: null
  }));
  const clean = redactScanReportV3(report);
  assert.deepEqual(clean.leadArm.storage.map(entry => entry.keyOrStore), cases.map(([, expected]) => expected));
  assert.deepEqual(redactScanReportV3(clean), clean);
});

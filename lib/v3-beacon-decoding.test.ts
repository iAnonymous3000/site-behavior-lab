import assert from "node:assert/strict";
import { test } from "node:test";
import { partyKey } from "./domain-utils";
import { makeCompleteProbesV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { toPublicScanReportV3 } from "./v3/public-report";
import { MAX_BEACON_BODY_CHARS, summarizeBeaconEventsV3, type BeaconInputV3 } from "./v3/probes/beacons";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { resolveNetworkCoverageV3 } from "./v3/scanner/probe-coverage";
import type { BeaconEventSummaryV3, ProbeCoverageV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

test("pixel route boundaries are separate from event evidence and delivery", () => {
  const decode = (url: string, method: string, postData?: string) =>
    summarizeBeaconEventsV3([{url, method, postData, phase:"passive-load", thirdParty:true}]);
  for (const [format, hosts, paths, methods] of [
    ["meta-pixel", ["facebook.com","www.facebook.com"], ["/tr"], ["GET","POST"]],
    ["x-adsct", ["analytics.twitter.com","us.analytics.twitter.com","t.co"], ["/i/adsct","/1/i/adsct"], ["GET","POST"]],
    ["tiktok-pixel", ["analytics.tiktok.com","business-api.tiktok.com","a.analytics.tiktok.com"],
      ["/api/v2/pixel","/api/v2/pixel/batch","/api/v2/pixel/track"], ["POST"]]
  ] as const) {
    for (const host of hosts) for (const route of paths) {
      const url = "https://" + host + route;
      for (const method of ["GET","POST","HEAD","OPTIONS","PUT"]) {
        for (const path of [url, url + "/", url.toUpperCase() + "?test=1"]) {
          const result = decode(path, method);
          if (!(methods as readonly string[]).includes(method)) assert.deepEqual(result, []);
          else {
            assert.equal(result[0].format, format);
            assert.deepEqual(result[0].events, []);
            assert.equal(result[0].responseRequestId, undefined);
          }
        }
      }
      for (const path of [url + "//", url + "-settings", url + "/config", "https://" + host + ".invalid" + route]) {
        assert.deepEqual(decode(path, "POST"), []);
      }
    }
  }
  assert.deepEqual(decode("https://sub.t.co/i/adsct", "GET"), []);
  assert.deepEqual(decode("https://facebook.com/tr/?ev=Purchase", "GET")[0].events, ["Purchase"]);
  assert.deepEqual(decode("https://t.co/i/adsct?tw_order_quantity=1", "GET")[0].events, ["Purchase"]);
  assert.deepEqual(decode("https://analytics.tiktok.com/api/v2/pixel/track", "POST", '{"event":"Purchase"}')[0].events, ["Purchase"]);
});

test("an opaque Meta or Adobe POST preserves query evidence but cannot rule out fields in the body", () => {
  for (const url of ["https://www.facebook.com/tr/?id=123&ev=Purchase&ud[em]=fixture",
    "https://shop.example/b/ss/rsid/1/JS-2.22.0/s1?email=fixture"]) {
    const base = { url, method: "POST", phase: "passive-load" as const, thirdParty: true };
    for (const postData of ['{"field":"a=b"}', "unparsed", "field=%zz"]) {
      const [row] = summarizeBeaconEventsV3([{ ...base, postData }]);
      assert.equal(row.complete, false);
      assert.ok(row.identifierCategories.length);
      if (url.includes("/b/ss/")) assert.deepEqual(row.events, []);
    }
    assert.equal(summarizeBeaconEventsV3([{ ...base, postData: "ev=Lead" }])[0].complete, true);
  }
});

const email = "fixture@example.invalid";
const message = JSON.stringify({ event: "Page View", properties: { email } });
const data = Buffer.from(message).toString("base64");
const mixpanel: BeaconInputV3 = {
  url: "https://api.mixpanel.com/track", method: "POST", phase: "passive-load",
  thirdParty: true, contentType: "application/x-www-form-urlencoded"
};
const form = (params: Record<string, string>): BeaconInputV3 => ({
  ...mixpanel, postData: new URLSearchParams(params).toString()
});
const unreadable = form({ data: "unreadable" });
const observed = form({ data, verbose: "1" });

function visit(beacons: BeaconEventSummaryV3[], probe: ProbeCoverageV3 = { status: "complete" }, url = mixpanel.url) {
  const [document, request] = makeSyntheticArmV3().network;
  const domain = new URL(url).hostname;
  const requests = Array.from({ length: beacons[0]?.requests ?? 1 }, (_, i) => ({
    ...request, id: i + 2, url, domain, registrableDomain: partyKey(domain), thirdParty: domain !== "shop.example", entity: null
  }));
  const arm = makeSyntheticArmV3({
    network: [document, ...requests], beacons, probes: makeCompleteProbesV3({ beacons: probe }),
    policy: {
      url: "https://shop.example/privacy", textLength: 1500, language: "en", fromIframe: false,
      claims: [], mentionedEntities: [], unmentionedEntities: []
    }
  });
  return makeSyntheticReportV3({ leadArm: arm });
}

function coverage(beacons: BeaconEventSummaryV3[], incompleteBeaconPayload = false) {
  const input = {
    beacons, incompleteBeaconPayload, omittedRequests: 0, omittedWs: 0, omittedActiveInputWs: 0,
    omittedRedirectHops: 0, cacheDisableFailed: false, hasUnobservedWorkers: false,
    workerChannelUnavailable: false, fieldsTyped: 1
  };
  return resolveNetworkCoverageV3(makeCompleteProbesV3(), input);
}

test("Mixpanel data is independent of form parameter order and preserves the other accepted encodings", () => {
  const expected = summarizeBeaconEventsV3([observed]);
  assert.deepEqual(expected[0].identifierCategories, ["email"]);
  assert.equal(expected[0].complete, true);
  for (const input of [
    form({ verbose: "1", data }), form({ verbose: "1", data, ip: "0" }),
    form({ verbose: "1", data: message }), { ...mixpanel, postData: data },
    { ...mixpanel, postData: message, contentType: "application/json" },
    { ...mixpanel, url: mixpanel.url + "?" + new URLSearchParams({ verbose: "1", data }) }
  ]) {
    const rows = summarizeBeaconEventsV3([input]);
    assert.deepEqual(rows, expected);
    assert.equal(JSON.stringify(rows).includes(email), false);
    assert.equal(JSON.stringify(rows).includes(data), false);
  }
  const [literal] = summarizeBeaconEventsV3([{
    ...mixpanel, contentType: "application/json", postData: JSON.stringify({ event: "view&data=" + data + "&" })
  }]);
  assert.deepEqual(literal.identifierCategories, []);
  const before = visit(summarizeBeaconEventsV3([form({ verbose: "1", data })]));
  const after = visit(expected);
  after.reportId = "20261127-11112222333344445555666677778888";
  after.scannedAt = "2026-11-27T12:00:00.000Z";
  const diff = diffScanReportsV3(before, after);
  assert.equal(diff.comparability.families.beacons.status, "comparable");
  assert.deepEqual(diff.regressions, []);
  for (const report of [before, after]) {
    assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
  }
});

test("an unreadable beacon prevents a clean contact-field verdict, without affecting endpoint checks", () => {
  const beacons = summarizeBeaconEventsV3([unreadable]);
  assert.equal(beacons[0].complete, false);
  const partial = { status: "partial" as const, reason: "beacon-decoding-incomplete" };
  assert.deepEqual(coverage(beacons), makeCompleteProbesV3({ beacons: partial }));
  assert.deepEqual(coverage(beacons, true).beacons, { status: "partial", reason: "payload-inspection-incomplete" });
  for (const probe of [{ status: "complete" as const }, partial]) {
    const report = visit(beacons, probe);
    assert.deepEqual(validateReportEvidenceV3(report), []);
    const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii", "sgtm", "keystrokes", "third-parties>10"]);
    assert.deepEqual(policy.decisions.map(d => d.kind), ["insufficient-evidence", "pass", "pass", "pass"]);
    assert.deepEqual(toPublicScanReportV3(report).leadArm.probes.beacons, probe);
    assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.probes.beacons, partial);
    for (const gate of [undefined, policy]) {
      const findings = reportToSarifV3(report, null, undefined, gate).runs[0].results;
      assert.deepEqual(findings.map(r => r.ruleId), ["SBL-INCOMPLETE-SCAN"]);
      assert.deepEqual(findings[0].properties?.beaconsProbe, partial);
      assert.deepEqual(findings[0].properties?.policyRules, gate ? ["beacon-pii"] : undefined);
    }
    const mixed = summarizeBeaconEventsV3([unreadable, observed]);
    assert.equal(mixed[0].complete, false);
    assert.equal(evaluatePolicyGatesV3(visit(mixed, probe), null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
  }
});

test("an incomplete saved beacon cannot supply the negative side of a new contact-data regression", () => {
  const saved = visit(summarizeBeaconEventsV3([unreadable]));
  const current = visit(summarizeBeaconEventsV3([observed]));
  current.reportId = "20261127-11112222333344445555666677778888";
  current.scannedAt = "2026-11-27T12:00:00.000Z";
  const bytes = JSON.stringify(saved);
  for (const [before, after] of [[saved, current], [current, saved]]) {
    const diff = diffScanReportsV3(before, { ...after, scannedAt: "2026-11-28T12:00:00.000Z" });
    assert.equal(diff.comparability.families.beacons.status, "insufficient-evidence");
    assert.equal(diff.comparability.families.network.status, "comparable");
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(evaluatePolicyGatesV3(after, diff, ["regressions"]).decisions.map(d => d.kind), ["insufficient-evidence"]);
  }
  assert.equal(JSON.stringify(saved), bytes);
  const clean = visit(summarizeBeaconEventsV3([form({ data: JSON.stringify({ event: "Page View" }) })]));
  assert.deepEqual(diffScanReportsV3(clean, current).regressions.map(r => r.kind), ["new-beacon-identifiers"]);
});

function checkContacts(url: string, body: unknown, expected: string[]) {
  const input: BeaconInputV3 = {
    url, method: "POST", phase: "passive-load", thirdParty: true, contentType: "application/json",
    postData: JSON.stringify(body)
  };
  const rows = summarizeBeaconEventsV3([input]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].complete, true);
  assert.deepEqual(rows[0].identifierCategories, expected);
  const report = visit(rows, coverage(rows).beacons, url);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
  assert.equal(policy.decisions[0].kind, expected.length ? "policy-violation" : "pass");
  const sarif = reportToSarifV3(report, null, undefined, policy);
  assert.deepEqual(sarif.runs[0].results.map(r => r.ruleId), expected.length ? ["SBL-BEACON-PII"] : []);
  const serialized = JSON.stringify({ report, policy, sarif });
  for (const value of [email, "fixture-phone", "fixture-name"]) assert.equal(serialized.includes(value), false);
  return report;
}

function contactChanges(before: ReturnType<typeof visit>, after: ReturnType<typeof visit>) {
  const diff = diffScanReportsV3(before, {
    ...after, reportId: "20261127-11112222333344445555666677778888", scannedAt: "2026-11-27T12:00:00.000Z"
  });
  assert.equal(diff.comparability.families.beacons.status, "comparable");
  return diff.regressions.map(r => r.kind);
}

test("preflights cannot add contact fields, events or uncertainty to an observed request", () => {
  for (const url of [
    "https://api.segment.io/v1/identify", "https://c.clarity.ms/collect",
    "https://www.facebook.com/tr/?id=123&ev=Purchase&ud[em]=fixture",
    "https://shop.example/b/ss/rsid/1/JS-2.22.0/s1?email=fixture",
    "https://www.google-analytics.com/g/collect?v=2&en=purchase&gcs=G111"
  ]) {
    const preflight = { ...mixpanel, url, method: "options" };
    assert.deepEqual(summarizeBeaconEventsV3([preflight]), [], url);
  }
  const request = { ...mixpanel, url: "https://api.segment.io/v1/identify", postData: '{"anonymousId":"a"}' };
  const rows = summarizeBeaconEventsV3([{ ...request, method: "OPTIONS", postData: null }, request]);
  assert.deepEqual(rows, summarizeBeaconEventsV3([request]));
  assert.equal(rows[0].requests, 1);
  assert.equal(coverage(rows).beacons.status, "complete");
});

test("unrelated routes and invalid proxy messages cannot supply events or contact fields", () => {
  for (const [url, body] of [
    ["https://shop.example/assets/b/ss/logo.svg?email=fixture", null],
    ["https://shop.example/b/ss/guide/1.css", null],
    ["https://shop.example/2/httpapi", { events: [null, { event_type: " ", user_properties: { email } }] }],
    ["https://shop.example/v1/batch", { batch: [{ traits: { email } }] }],
    ["https://shop.example/capture", { api_key: "phc_fixture", batch: [] }],
    ["https://shop.example/capture", { event: "$identify", properties: { email, api_key: "phc_fixture" } }]
  ] as const) {
    const input = { ...mixpanel, url, thirdParty: false, postData: body && JSON.stringify(body) };
    assert.deepEqual(summarizeBeaconEventsV3([input]), [], url);
  }
});

test("empty batches, unreadable bodies and partially readable batches have distinct outcomes", () => {
  for (const [url, wrap, first, second, expected] of [
    ["https://api2.amplitude.com/2/httpapi", "events", { event_type: "page_view" }, { user_properties: { email } }, "page_view"],
    ["https://api.segment.io/v1/batch", "batch", { type: "page" }, { traits: { email } }, "page"],
    [mixpanel.url, "", { event: "Page View" }, { properties: { email } }, "page_view"],
    ["https://us.i.posthog.com/batch/", "batch", { event: "$pageview" }, { properties: { email } }, "page_view"]
  ] as const) {
    const body = (items: unknown[]) => JSON.stringify(wrap ? { [wrap]: items } : items);
    const decode = (postData: string) => summarizeBeaconEventsV3([{ ...mixpanel, url, postData }]);
    assert.deepEqual(decode(body([])), [], url);
    const truncated = decode('{"events":');
    assert.deepEqual(truncated[0].events, []);
    assert.equal(truncated[0].complete, false);
    const partial = decode(body([first, second]));
    assert.deepEqual(partial[0].events, [expected]);
    assert.deepEqual(partial[0].identifierCategories, ["email"]);
    assert.equal(partial[0].complete, false);
    assert.equal(JSON.stringify(partial).includes(email), false);
    for (const [rows, kind] of [[truncated, "insufficient-evidence"], [partial, "policy-violation"]] as const) {
      const report = visit(rows, coverage(rows).beacons, url);
      assert.deepEqual(validateReportEvidenceV3(report), []);
      assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, kind);
    }
  }
});

test("unmatched proxy items cannot supply contact data to valid siblings", () => {
  for (const [path, body] of [
    ["/2/httpapi", { events: [{ event_type: "page_view" }, { user_properties: { email } }] }],
    ["/v1/batch", { batch: [{ type: "page", anonymousId: "a" }, { traits: { email } }] }],
    ["/capture/", [{ api_key: "phc_fixture", event: "$pageview" }, { event: "$identify", properties: { email } }]]
  ] as const) {
    const [row] = summarizeBeaconEventsV3([{
      ...mixpanel, url: "https://shop.example" + path, thirdParty: false, postData: JSON.stringify(body)
    }]);
    assert.deepEqual(row.identifierCategories, []);
    assert.equal(row.complete, false);
    assert.equal(row.events.length, 1);
  }
});

test("Pinterest contact evidence requires a populated value among all matching keys", () => {
  const get = (query: string) => summarizeBeaconEventsV3([{
    ...mixpanel, method: "GET", url: "https://ct.pinterest.com/v3/?event=checkout&" + query
  }])[0].identifierCategories;
  assert.deepEqual(get("pd[em]=%20"), []);
  assert.deepEqual(get("pd[em]=&pd[em]=fixture"), ["email"]);
});

const meta: BeaconInputV3 = {
  url: "https://www.facebook.com/tr/", method: "POST", phase: "passive-load",
  thirdParty: true, contentType: "multipart/form-data; boundary=fixture"
};
const metaPart = (name: string, value: string) =>
  `--fixture\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const metaEvent = metaPart("id", "123") + metaPart("ev", "Purchase");
const metaEmail = metaPart("ud[em]", email);
const endForm = "--fixture--\r\n";

function metaVisit(postData: string, options: Partial<BeaconInputV3> = {}) {
  const input = { ...meta, postData, ...options };
  const rows = summarizeBeaconEventsV3([input]);
  const report = visit(rows, coverage(rows).beacons, input.url);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const gate = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
  const sarif = reportToSarifV3(report, null, undefined, gate);
  assert.doesNotMatch(JSON.stringify({ report, gate, sarif }), /fixture@example|fixture-phone/);
  return { report, rows, decision: gate.decisions[0].kind, rules: sarif.runs[0].results.map(r => r.ruleId) };
}

test("Meta multipart and URL-encoded fields give the same events, contact verdict and comparison", () => {
  const encoded = metaVisit(new URLSearchParams({ id: "123", ev: "Purchase", "ud[em]": email }).toString(),
    { contentType: "application/x-www-form-urlencoded" });
  for (const contentType of [meta.contentType, null, 'Multipart/Form-Data; boundary="fixture"', "text/plain"]) {
    const actual = metaVisit(metaEvent + metaEmail + endForm, { contentType });
    assert.deepEqual(actual.rows, encoded.rows);
    assert.equal(actual.decision, "policy-violation");
    assert.deepEqual(actual.rules, ["SBL-BEACON-PII"]);
    assert.deepEqual(contactChanges(actual.report, encoded.report), []);
  }
});

test("Meta multipart values cannot supply additional events or contact fields from a nested URL", () => {
  const link = metaPart("dl", "https://shop.example/?q=1&ev=Lead&ud[ph]=fixture-phone");
  const clean = metaVisit(metaEvent + link + metaPart("ud[em]", " ") + endForm);
  assert.equal(clean.decision, "pass");
  assert.deepEqual(clean.rules, []);
  assert.deepEqual(clean.rows[0].events, ["Purchase"]);
  const actual = metaVisit(metaEvent + link + metaEmail + endForm);
  assert.deepEqual(actual.rows[0].identifierCategories, ["email"]);
  assert.deepEqual(contactChanges(clean.report, actual.report), ["new-beacon-identifiers"]);
});

test("incomplete Meta multipart bodies retain closed fields and withhold unsupported negative verdicts", () => {
  const cut = metaVisit(metaEvent + metaEmail + "--fixture-");
  assert.equal(cut.decision, "insufficient-evidence");
  assert.deepEqual(cut.rules, ["SBL-INCOMPLETE-SCAN"]);
  assert.deepEqual(cut.rows[0].events, ["Purchase"]);
  assert.deepEqual(cut.rows[0].identifierCategories, []);
  const positive = metaVisit(metaEvent + metaEmail + metaPart("ud[ph]", "fixture-phone"));
  assert.equal(positive.rows[0].complete, false);
  assert.deepEqual(positive.rows[0].identifierCategories, ["email"]);
  assert.equal(positive.decision, "policy-violation");
  const file = metaPart("ud[ph]", "fixture-phone").replace('name="ud[ph]"', 'name="ud[ph]"; filename="test.txt"');
  const unsupported = metaVisit(metaEvent + file + metaEmail + endForm);
  assert.equal(unsupported.rows[0].complete, false);
  assert.deepEqual(unsupported.rows[0].identifierCategories, ["email"]);
  assert.equal(unsupported.decision, "policy-violation");
  for (const contentType of ["multipart/form-data", "multipart/form-data; boundary=other"]) {
    assert.equal(metaVisit(metaEvent + metaEmail + endForm, { contentType }).decision, "insufficient-evidence");
  }
});

test("multipart fields require a recognized Meta endpoint and cannot establish a proxy on their own", () => {
  const body = metaEvent + metaPart("dl", "https://shop.example/?q=1&id=123&ev=Lead&q=2") + metaEmail + endForm;
  for (const contentType of [meta.contentType, null]) {
    const proxy = { ...meta, thirdParty: false, contentType, postData: body };
    for (const url of ["https://shop.example/tr", "https://shop.example/tr?id=123"]) {
      assert.deepEqual(summarizeBeaconEventsV3([{ ...proxy, url }]), []);
    }
    const [matched] = summarizeBeaconEventsV3([{ ...proxy, url: "https://shop.example/tr?id=123&ev=Purchase" }]);
    assert.equal(matched.serverSideTagging, true);
    assert.deepEqual(matched.identifierCategories, ["email"]);
  }
});

test("a contact array requires a populated value before it can trigger a finding or regression", () => {
  const pixel = (value: unknown, expected: string[]) => checkContacts(
    "https://analytics.tiktok.com/api/v2/pixel", { event: "PageView", user: { email: value } }, expected
  );
  const empty = pixel([], []);
  const blank = pixel(["", "  ", null], []);
  const populated = pixel([null, "", email], ["email"]);
  assert.deepEqual(contactChanges(empty, blank), []);
  assert.deepEqual(contactChanges(blank, populated), ["new-beacon-identifiers"]);
  checkContacts("https://api.segment.io/v1/i", {
    type: "identify", traits: { email: [null], phone: [{}], first_name: [{ id: "metadata" }], address: [false, []] }
  }, []);
});

const ga4Url = "https://www.google-analytics.com/g/collect?v=2&tid=G-FIXTURE";
function ga4Visit(params: URLSearchParams, batch = false) {
  const event = "en=sign_up&" + params;
  const rows = summarizeBeaconEventsV3([{
    url: batch ? ga4Url : ga4Url + "&" + event, method: batch ? "POST" : "GET",
    postData: batch ? "en=page_view\r\n" + event : null, thirdParty: true, phase: "passive-load"
  }]);
  assert.equal(rows[0].complete, true);
  assert.deepEqual(rows[0].events, batch ? ["page_view", "sign_up"] : ["sign_up"]);
  const report = visit(rows, coverage(rows).beacons, ga4Url.split("?")[0]);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
  const sarif = reportToSarifV3(report, null, undefined, policy);
  assert.doesNotMatch(JSON.stringify({ report, policy, sarif }), /fixture(@|%40)example|fixture-(phone|name|street)/);
  return { report, ids: rows[0].identifierCategories, decision: policy.decisions[0].kind, rules: sarif.runs[0].results.map(r => r.ruleId) };
}

test("GA4 event parameters and user properties agree with direct fields in queries and batched events", () => {
  const direct = ga4Visit(new URLSearchParams({ email }));
  for (const prefix of ["ep.", "up."]) {
    for (const batch of [false, true]) {
      const params = new URLSearchParams({ [prefix + "email"]: " " });
      const empty = ga4Visit(params, batch);
      assert.equal(empty.decision, "pass");
      params.append(prefix + "email", email);
      const populated = ga4Visit(params, batch);
      assert.deepEqual(populated.ids, ["email"]);
      assert.equal(populated.decision, "policy-violation");
      assert.deepEqual(populated.rules, ["SBL-BEACON-PII"]);
      assert.deepEqual(contactChanges(populated.report, direct.report), []);
      assert.deepEqual(contactChanges(empty.report, populated.report), ["new-beacon-identifiers"]);
    }
  }
});

test("only exact GA4 long-form contact keys can add categories", () => {
  const fields = new URLSearchParams({
    "up.hashed_email": email, "ep.phone_number": "fixture-phone",
    "up.first_name": "fixture-name", "ep.street_address": "fixture-street"
  });
  assert.deepEqual(ga4Visit(fields, true).ids, ["email", "phone", "name", "address"]);
  const near = new URLSearchParams({
    "ep.email_opt_in": "yes", "up.email_count": "1", "ep.em": email, "up.fn": "fixture-name",
    "epn.email": email, "ep.up.email": email, "other.ep.email": email, "ep.email ": email,
    "ep.url": "https://shop.example/?q=1&up.email=" + email
  });
  assert.equal(ga4Visit(near).decision, "pass");
  const [other] = summarizeBeaconEventsV3([{ ...mixpanel, url: "https://www.google.com/pagead/conversion/123/?" + fields }]);
  assert.deepEqual(other.identifierCategories, []);
});

test("Google Ads scripts can deliver a conversion beacon or just load the library", () => {
  const script = (url: string) => ({ url, method: "GET", resourceType: "script", phase: "passive-load" as const, thirdParty: true });
  const base = "https://www.googleadservices.com/pagead/";
  for (const path of ["conversion_async.js", "conversion.js?label=Lead&email=fixture", "conversion-help",
    "conversion/123.js", "1p-conversion/docs", "viewthroughconversion/123/help"]) {
    assert.deepEqual(summarizeBeaconEventsV3([script(base + path)]), [], path);
  }
  const rows = summarizeBeaconEventsV3([
    script(base + "conversion_async.js"),
    { ...script(base + "conversion/123/"), method: "OPTIONS" },
    script("https://www.googleadservices.com.example/pagead/conversion/123/"),
    script("https://googleads.g.doubleclick.net/pagead/viewthroughconversion/971225648/")
  ]);
  assert.deepEqual(rows.map(r => [r.endpointHost, r.events]), [["googleads.g.doubleclick.net", []]]);
  for (const url of [base + "conversion/123?label=Lead", "https://www.google.com/pagead/1p-conversion/123/?label=Lead"]) {
    const [row] = summarizeBeaconEventsV3([{ ...script(url), method: "POST" }]);
    assert.deepEqual(row.events, ["Conversion"]);
  }
});

const adsRemarketing = "https://www.google.com/rmkt/collect/417091839/";
const adsUserList = "https://www.google.com/pagead/1p-user-list/417091839/";

const pixelCases = [
  ["Google Ads", "https://www.google.com/pagead/conversion/123/", "label=Lead", "Conversion", "Remarketing"],
  ["X", "https://analytics.twitter.com/i/adsct", "tw_order_quantity=1", "Purchase", "Conversion tracking"],
  ["LinkedIn", "https://px.ads.linkedin.com/collect/", "conversionId=456", "Conversion", "PageView"],
  ["Snap", "https://tr.snapchat.com/p", "ev=PURCHASE", "PURCHASE", "PAGE_VIEW"],
  ["Pinterest", "https://ct.pinterest.com/v3/", "event=checkout", "checkout", "pagevisit"],
  ["Bing", "https://bat.bing.com/action/0", "evt=pageLoad", "PageLoad", "PageLoad"],
  ["Reddit", "https://alb.reddit.com/rp.gif", "event=Lead", "Lead", "PageVisit"]
] as const;

function pixelVerdict(input: BeaconInputV3) {
  const rows = summarizeBeaconEventsV3([input]);
  assert.equal(rows.length, 1);
  const report = visit(rows, coverage(rows).beacons, input.url.split("?")[0]);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
  assert.ok(!JSON.stringify({ report, policy }).includes(email));
  const [{ events, complete, identifierCategories: ids }] = rows;
  return { events, complete, ids, decision: policy.decisions[0].kind };
}

for (const [platform, endpoint, fields, event, fallback] of pixelCases) {
  test(`${platform} only reports supported events and withholds ambiguous historical defaults`, () => {
    const rows = summarizeBeaconEventsV3([hit(endpoint)]);
    assert.equal(rows[0].requests, 1);
    assert.deepEqual(rows[0].events, []);
    const explicit = summarizeBeaconEventsV3([hit(endpoint + "?" + fields)]);
    assert.deepEqual(explicit[0].events, [event]);
    const report = visit(explicit, coverage(explicit).beacons, endpoint);
    assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.beacons[0].events, [event]);
    report.provenance.scannerVersion = "sbl-v3.32.0";
    const retained = fallback === event ? [] : [event];
    report.leadArm.beacons[0].events = [fallback, ...retained];
    const recorded = structuredClone(report);
    const view = toPublicScanReportV3(report, "display").leadArm.beacons[0];
    assert.deepEqual(view.events, platform === "X" ? [] : retained);
    assert.equal(view.requests, 1);
    assert.deepEqual(toPublicScanReportV3(report, "json").leadArm.beacons[0].events, [fallback, ...retained]);
    assert.deepEqual(report, recorded);
  });

  test(`${platform} keeps URL evidence when a pixel body cannot be read`, () => {
    const input = { ...mixpanel, url: endpoint, contentType: "application/octet-stream", postData: "email=" + email };
    const partial = { complete: false, ids: [], decision: "insufficient-evidence" };
    assert.deepEqual(pixelVerdict(input), { ...partial, events: [] });
    const url = endpoint + "?" + fields;
    assert.deepEqual(pixelVerdict({ ...input, url }), { ...partial, events: [event] });
    assert.deepEqual(pixelVerdict({ ...input, url: url + "&email=" + email }), {
      events: [event], complete: false, ids: ["email"], decision: "policy-violation"
    });
    assert.deepEqual(pixelVerdict({ ...input, method: "GET", postData: null }), {
      events: [], complete: true, ids: [], decision: "pass"
    });
  });

  test(`${platform} reads explicit form fields without interpreting links inside them`, () => {
    const input = { ...mixpanel, url: endpoint, contentType: "application/x-www-form-urlencoded; charset=utf-8" };
    const link = new URLSearchParams({ link: "https://example.test/?q=1&email=" + email, email: " " });
    assert.deepEqual(pixelVerdict({ ...input, postData: fields + "&" + link }), {
      events: [event], complete: true, ids: [], decision: "pass"
    });
    assert.deepEqual(pixelVerdict({ ...input, postData: fields + "&email=&email=" + encodeURIComponent(email) }), {
      events: [event], complete: true, ids: ["email"], decision: "policy-violation"
    });
  });
}

test("malformed Snap bodies cannot manufacture a page view or a clean verdict", () => {
  const url = "https://tr.snapchat.com/p";
  const input = { ...mixpanel, url, contentType: "application/json" };
  for (const postData of ['{"ev":"PURCHASE","email":', "[]", "invalid", " ".repeat(MAX_BEACON_BODY_CHARS + 1)]) {
    assert.deepEqual(pixelVerdict({ ...input, postData }), {
      events: [], complete: false, ids: [], decision: "insufficient-evidence"
    });
  }
  assert.deepEqual(pixelVerdict({ ...input, postData: JSON.stringify({ event_type: "PURCHASE", email }) }), {
    events: ["PURCHASE"], complete: true, ids: ["email"], decision: "policy-violation"
  });
  const rows = summarizeBeaconEventsV3([
    { ...input, postData: JSON.stringify({ ev: "PURCHASE", email }) },
    { ...input, postData: '{"ev":' }
  ]);
  assert.deepEqual(rows.map(r => [r.requests, r.events, r.identifierCategories, r.complete]),
    [[2, ["PURCHASE"], ["email"], false]]);
  const report = visit(rows, coverage(rows).beacons, url);
  assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
});

test("invalid or truncated pixel forms cannot establish a contact field", () => {
  const input = { ...mixpanel, url: "https://ct.pinterest.com/v3/?event=checkout" };
  for (const data of [
    { postData: "unreadable" }, { postData: "email=%GG" }, { postData: "email=%DF" },
    { postData: "email=" + email, incompleteBody: true },
    { postData: "email=" + email + "x".repeat(MAX_BEACON_BODY_CHARS) }
  ]) {
    assert.deepEqual(pixelVerdict({ ...input, ...data }), {
      events: ["checkout"], complete: false, ids: [], decision: "insufficient-evidence"
    });
  }
  assert.deepEqual(pixelVerdict({ ...input, postData: "pd%5Bem%5D=" + email }), {
    events: ["checkout"], complete: true, ids: ["email"], decision: "policy-violation"
  });
});

test("Google Ads remarketing and user-list requests require matching hosts, paths and methods", () => {
  const post = { ...mixpanel, url: adsRemarketing + "?label=Lead" };
  const get = { ...mixpanel, url: adsUserList + "?label=Lead", method: "GET" };
  const rows = summarizeBeaconEventsV3([post, get]);
  assert.deepEqual(rows.map(r => [r.format, r.requests, r.events, r.complete]),
    [["google-ads", 2, ["Remarketing request", "User list request"], true]]);
  assert.deepEqual(summarizeBeaconEventsV3([get, post]), rows);
  for (const input of [post, get]) {
    for (const url of [
      input.url.replace("www.google.com", "www.google.com.example"), input.url.replace("www.google.com", "google.com"),
      input.url.replace("/417091839/", "/docs/"), input.url.replace("/417091839/", "/417091839/help")
    ]) assert.deepEqual(summarizeBeaconEventsV3([{ ...input, url }]), []);
    for (const method of [undefined, "OPTIONS", input.method === "GET" ? "POST" : "GET"]) {
      assert.deepEqual(summarizeBeaconEventsV3([{ ...input, method }]), []);
    }
  }
});

test("uninspected Google Ads bodies prevent a clean verdict but preserve confirmed query evidence", () => {
  for (const [query, expected] of [["", "insufficient-evidence"], ["?email=" + email, "policy-violation"]]) {
    const rows = summarizeBeaconEventsV3([{
      ...mixpanel, url: adsRemarketing + query, contentType: "application/octet-stream", postData: "unreadable"
    }]);
    assert.equal(rows[0]?.complete, false);
    const report = visit(rows, coverage(rows).beacons, adsRemarketing);
    assert.deepEqual(validateReportEvidenceV3(report), []);
    const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii"]);
    assert.equal(policy.decisions[0].kind, expected);
    assert.equal(JSON.stringify({ report, policy }).includes(email), false);
  }
});

const adobeHost = "https://edge.adobedc.net";
const adobeEvent = (id: string) => ({ xdm: { eventType: "web.webpagedetails.pageViews", identityMap: { email: [{ id }] } } });
const adobeRequest = (path: string, postData: string, host = adobeHost): BeaconInputV3 => ({
  url: host + path, thirdParty: host === adobeHost, method: "POST", phase: "passive-load", contentType: "application/json", postData
});

test("Adobe Edge collect and interact recognize the same XDM fields and event labels", () => {
  const positive = { events: [adobeEvent(email), { xdm: { eventType: "web.webinteraction.linkClicks" } }] };
  const collected = checkContacts(adobeHost + "/ee/v2/collect", positive, ["email"]);
  assert.deepEqual(collected.leadArm.beacons[0].events, ["link_click", "page_view"]);
  const interacted = checkContacts(adobeHost + "/ee/va6/v1/interact", positive, ["email"]);
  assert.deepEqual(contactChanges(collected, interacted), []);
  const empty = checkContacts(adobeHost + "/ee/v2/collect/", { events: [adobeEvent(" ")] }, []);
  assert.deepEqual(contactChanges(empty, collected), ["new-beacon-identifiers"]);
});

test("a preflight never adds a second Adobe request or an incomplete event", () => {
  for (const path of ["/ee/v1/interact", "/ee/va6/v1/interact", "/ee/v2/collect"]) {
    const post = adobeRequest(path, JSON.stringify({ events: [adobeEvent("")] }));
    const options = { ...post, method: "OPTIONS", postData: undefined };
    const rows = summarizeBeaconEventsV3([options, post]);
    assert.deepEqual(rows.map(row => [row.requests, row.events, row.complete]), [[1, ["page_view"], true]]);
    assert.deepEqual(coverage(rows).beacons, { status: "complete" });
    assert.deepEqual(summarizeBeaconEventsV3([options, { ...post, method: "GET" }]), []);
  }
});

test("Adobe proxy detection requires a matching path and payload", () => {
  const proxy = (path: string, body: unknown) => summarizeBeaconEventsV3([
    adobeRequest(path, JSON.stringify(body), "https://shop.example")
  ]);
  const event = { events: [adobeEvent(email)] };
  for (const path of ["/ee/v2/collect-data", "/ee/v1/interact-settings", "/ee/v2/interact/help", "/docs/ee/v1/interact"]) {
    assert.deepEqual(proxy(path, event), [], path);
  }
  for (const path of ["/ee/v2/collect", "/ee/v1/interact"]) {
    assert.deepEqual(proxy(path, { user: { email } }), []);
    assert.deepEqual(proxy(path, { events: [{ type: "settings" }] }), []);
    assert.deepEqual(proxy(path, event)[0].identifierCategories, ["email"]);
  }
});

test("unreadable Adobe Edge collection data cannot establish a clean contact verdict", () => {
  for (const postData of ['{"events":[', JSON.stringify({ pad: "x".repeat(MAX_BEACON_BODY_CHARS), events: [adobeEvent(email)] })]) {
    const input = adobeRequest("/ee/v2/collect", postData);
    const rows = summarizeBeaconEventsV3([input]);
    assert.equal(rows[0]?.complete, false);
    assert.deepEqual(rows[0].identifierCategories, []);
    assert.ok(!rows[0].events.includes("interact"));
    const report = visit(rows, coverage(rows).beacons, input.url);
    assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "insufficient-evidence");
  }
  const retained = adobeRequest("/ee/v2/collect", JSON.stringify({ events: [adobeEvent(email)] }));
  const rows = summarizeBeaconEventsV3([{ ...retained, incompleteBody: true }]);
  assert.equal(rows[0].complete, false);
  assert.deepEqual(rows[0].identifierCategories, ["email"]);
  const report = visit(rows, coverage(rows).beacons, retained.url);
  assert.equal(evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind, "policy-violation");
});

test("Adobe identity maps require a populated ID, even when an entry has other metadata", () => {
  const adobe = (entries: unknown[], expected: string[]) => checkContacts("https://edge.adobedc.net/ee/v1/interact", {
    events: [{ xdm: { eventType: "web.webpagedetails.pageViews", identityMap: { email: entries } } }]
  }, expected);
  const blank = adobe([null, {}, { id: null }, { id: " ", authenticatedState: "ambiguous" }], []);
  adobe([{ metadata: { id: email } }, { authenticatedState: "authenticated" }], []);
  assert.deepEqual(contactChanges(adobe([], []), blank), []);
  assert.deepEqual(contactChanges(blank, adobe([{ id: "" }, { id: email }], ["email"])), ["new-beacon-identifiers"]);
});

test("Mixpanel contact keys on profile updates agree with direct email fields without scanning unrelated data", () => {
  const url = "https://api.mixpanel.com/engage/";
  const profile = { $token: "sample", $distinct_id: "demo" };
  const reserved = checkContacts(url, { ...profile, $set: { $email: email } }, ["email"]);
  const direct = checkContacts(url, { ...profile, $set: { email } }, ["email"]);
  assert.deepEqual(contactChanges(reserved, direct), []);
  checkContacts(url, [{ ...profile, $set_once: { $email: email, $phone: "fixture-phone", $first_name: "fixture-name" } }],
    ["email", "phone", "name"]);
  checkContacts(url, { ...profile, $set: { $name: "fixture-name" } }, ["name"]);
  checkContacts(url, { ...profile, $set: { $last_name: "fixture-name" } }, ["name"]);
  checkContacts(url, { ...profile, $set: { $email: " ", $phone: [null] }, $unset: ["$email"], metadata: { $email: email } }, []);
  checkContacts(mixpanel.url, { event: "Page View", properties: { $name: "fixture-name" }, $set: { $email: email } }, []);
});

test("PostHog profile writes in individual and batched messages agree with direct contact fields", () => {
  const url = "https://us.i.posthog.com/capture/";
  const event = { api_key: "phc_example", event: "$identify" };
  const nested = checkContacts(url, { ...event, properties: { $set: { email } } }, ["email"]);
  const direct = checkContacts(url, { ...event, properties: { email } }, ["email"]);
  assert.deepEqual(contactChanges(nested, direct), []);
  checkContacts("https://us.i.posthog.com/batch/", {
    batch: [{ ...event, properties: { $set_once: { email, phone: "fixture-phone" } } }]
  }, ["email", "phone"]);
  checkContacts(url, { ...event, properties: { $set: { email: [] }, nested: { email }, $unset: ["email"] } }, []);
  checkContacts(url, { ...event, properties: { $set: {} } }, []);
  checkContacts("https://us.i.posthog.com/s/", { event: "$snapshot", properties: { $set: { email } } }, []);
});

function pixelRequest(path: string, body: unknown, method = "POST") {
  const url = "https://shop.example/api/v2/" + path;
  const rows = summarizeBeaconEventsV3([{
    url, method, phase: "passive-load", thirdParty: false, contentType: "application/json", postData: JSON.stringify(body)
  }]);
  const report = visit(rows, coverage(rows).beacons, url);
  assert.deepEqual(validateReportEvidenceV3(report), []);
  const policy = evaluatePolicyGatesV3(report, null, ["sgtm", "beacon-pii"]);
  const rules = reportToSarifV3(report, null, undefined, policy).runs[0].results.map(r => r.ruleId);
  return { rows, rules, decisions: policy.decisions.map(d => d.kind) };
}

test("similar routes and unrelated JSON cannot establish a first-party TikTok event or contact field", () => {
  const negative = { rows: [], rules: [], decisions: ["pass", "pass"] };
  for (const path of ["pixel-settings", "pixels", "pixelated", "pixel/batch-backup", "pixel/preferences"]) {
    assert.deepEqual(pixelRequest(path, { event: "AddToCart", user: { email } }), negative, path);
  }
  for (const body of [
    {}, { user: { email } }, { type: "Contact", user: { email } }, { batch: [{ event: "SaveAccount" }] },
    { event: "SaveAccount", pixel_code: " " }
  ]) {
    assert.deepEqual(pixelRequest("pixel", body), negative);
  }
  assert.deepEqual(pixelRequest("pixel", { event: "AddToCart" }, "PUT"), negative);
});

test("supported TikTok events retain their contact evidence without borrowing fields from an unrelated batch item", () => {
  for (const [path, body] of [
    ["pixel", { event: "AddToCart" }],
    ["pixel/", { data: [{ event_type: "AddToCart" }] }],
    ["pixel/batch/", { batch: [{ event: "AddToCart" }, { type: "settings", user: { email } }] }],
    ["pixel/track", [{ event: "AddToCart" }]]
  ] as const) {
    const { rows, rules, decisions } = pixelRequest(path, body);
    assert.deepEqual(rows.map(r => r.events), [["AddToCart"]]);
    assert.deepEqual(rules, ["SBL-SGTM-ENDPOINT"]);
    assert.deepEqual(decisions, ["policy-violation", "pass"]);
  }
  const tracked = pixelRequest("pixel/batch", { batch: [{ event: "ViewContent", context: { user: { email } } }] });
  assert.deepEqual(tracked.decisions, ["policy-violation", "policy-violation"]);
  assert.equal(JSON.stringify(tracked).includes(email), false);
  const custom = pixelRequest("pixel", { event: "UnlistedEvent", pixel_code: "fixture-pixel" });
  assert.deepEqual(custom.rows[0].events, ["custom event"]);
  assert.doesNotMatch(JSON.stringify(custom), /UnlistedEvent|fixture-pixel/);
  const direct = checkContacts("https://analytics.tiktok.com/api/v2/pixel/batch", {
    events: [{ event: "UnlistedEvent", user: { email } }]
  }, ["email"]);
  assert.deepEqual(direct.leadArm.beacons[0].events, ["custom event"]);
});

test("Amplitude identify operations retain populated profile fields and ignore removals and metadata", () => {
  const identify = (user_properties: unknown, expected: string[], event_type = "$identify") => checkContacts(
    "https://api2.amplitude.com/2/httpapi", { api_key: "fixture", events: [{ device_id: "sample", event_type, user_properties }] },
    expected
  );
  const direct = identify({ email }, ["email"]);
  assert.deepEqual(direct.leadArm.beacons[0].events, ["identify"]);
  for (const key of ["$set", "$setOnce"]) {
    const write = identify({ [key]: { email } }, ["email"]);
    assert.deepEqual(contactChanges(write, direct), []);
    identify({ [key]: { email: " ", phone: [null] } }, []);
  }
  identify({ $unset: { email: "-" }, metadata: { email } }, []);
  identify({ $set: { email } }, [], "Unrelated");
});

test("Segment identify traits retain camel-case names and street addresses in direct and batched writes", () => {
  const profile = { firstName: "fixture-name", lastName: "fixture-name", address: { street: "fixture-street" } };
  const direct = checkContacts("https://api.segment.io/v1/identify", {
    anonymousId: "sample", traits: profile
  }, ["name", "address"]);
  const existing = checkContacts("https://api.segment.io/v1/i", {
    anonymousId: "sample", traits: { first_name: "fixture-name", street_address: "fixture-street" }
  }, ["name", "address"]);
  assert.deepEqual(contactChanges(direct, existing), []);
  checkContacts("https://api.segment.io/v1/batch", {
    batch: [{ type: "identify", anonymousId: "sample", traits: profile }]
  }, ["name", "address"]);
  for (const field of ["lastName", "name"]) {
    checkContacts("https://api.segment.io/v1/i", { anonymousId: "sample", traits: { [field]: "fixture-name" } }, ["name"]);
  }
  checkContacts("https://api.segment.io/v1/identify", {
    anonymousId: "sample", traits: { firstName: "", lastName: " ", address: { street: " ", country: "US" } }
  }, []);
  checkContacts("https://api.segment.io/v1/b", {
    batch: [{ type: "group", traits: { name: "Example Group" } }, { type: "track", properties: profile }]
  }, []);
  assert.equal(JSON.stringify(direct).includes("fixture-street"), false);
});

test("Segment short and long endpoint names supply matching event labels when the body omits type", () => {
  for (const [path, expected] of [["i", "identify"], ["identify", "identify"], ["p", "page"], ["page", "page"]]) {
    const report = checkContacts("https://api.segment.io/v1/" + path, { anonymousId: "sample", name: "Cart" }, []);
    assert.deepEqual(report.leadArm.beacons[0].events, [expected]);
  }
});

const ads = "https://www.google.com/pagead/1p-user-list/123/";
const hit = (url: string): BeaconInputV3 => ({ url, method: "GET", phase: "passive-load", thirdParty: true });

test("an Ads envelope reports only populated fields, never a version or diagnostic code", () => {
  for (const [em, expected] of [
    ["tv.1", []], ["null", []], ["undefined", []], ["tv.1~em.e1~em.e0~em.e3~pn.e2", []],
    ["tv.1~em.~pn.sample", ["phone"]], ["tv.1~em.sample~fn0.sample~ln1.sample", ["email", "name"]],
    ["tv.1~em.null~pn.undefined~ln.sample", ["name"]]
  ] as const) {
    const [row] = summarizeBeaconEventsV3([hit(ads + "?em=" + encodeURIComponent(em))]);
    assert.deepEqual(row.identifierCategories, expected);
    assert.equal(row.complete, true);
    assert.ok(!JSON.stringify(row).includes("sample"));
  }
  const [unknown] = summarizeBeaconEventsV3([hit(ads + "?em=tv.2~em.future&phone=sample")]);
  assert.equal(unknown.complete, false);
  assert.deepEqual(unknown.identifierCategories, ["phone"]);
});

test("stored Ads email labels remain in original evidence but cannot support a current finding or a pass", () => {
  const rows = summarizeBeaconEventsV3([hit(ads + "?em=tv.1~em.sample")]);
  const r = visit(rows, coverage(rows).beacons, ads);
  r.provenance.scannerVersion = "sbl-v3.32.0";
  const shown = toPublicScanReportV3(r, "display");
  assert.deepEqual(shown.leadArm.beacons[0].identifierCategories, []);
  assert.equal(shown.leadArm.probes.beacons.status, "partial");
  assert.ok(!shown.highlights.some(h => h.id === "beacon-identifiers"));
  assert.ok(!toPublicScanReportV3(r, "json").highlights.some(h => h.id === "beacon-identifiers"));
  assert.deepEqual(rows[0].identifierCategories, ["email"]);
  const gate = evaluatePolicyGatesV3(r, null, ["beacon-pii"]);
  assert.equal(gate.decisions[0].kind, "insufficient-evidence");
  assert.ok(!reportToSarifV3(r, null, undefined, gate).runs[0].results.some(f => f.ruleId === "SBL-BEACON-PII"));
  r.provenance.scannerVersion = "sbl-v3.33.0";
  assert.deepEqual(toPublicScanReportV3(r, "display").leadArm.beacons[0].identifierCategories, ["email"]);
});

test("opaque Google collection routes are coverage gaps, including in stored visits", () => {
  for (const url of ["https://www.google-analytics.com/g/s/collect", "https://region.analytics.google.com/g/s/collect",
    "https://www.google.com/ccm/collect", "https://ad.doubleclick.net/ccm/s/collect",
    "https://www.googleadservices.com/ccm/conversion/12/", "https://www.google.com/pagead/form-data/123",
    "https://www.google.com/ccm/form-data/123"]) {
    let unread = false;
    const rows = summarizeBeaconEventsV3([hit(url)], () => { unread = true; });
    if (url.includes("/g/s/")) assert.ok(unread && !rows.length);
    else assert.ok(rows.length && !rows[0].complete && rows[0].events[0] === "Collection request");
    const r = visit([], { status: "complete" }, url);
    r.provenance.scannerVersion = "sbl-v3.32.0";
    assert.equal(toPublicScanReportV3(r, "display").leadArm.probes.beacons.status, "partial");
    for (const control of [{ ...hit(url), method: "OPTIONS" }, hit(url.replace(".com/", ".com.invalid/").replace(".net/", ".net.invalid/"))]) {
      assert.deepEqual(summarizeBeaconEventsV3([control], () => assert.fail("not a candidate")), []);
    }
  }
});

test("consent compaction keeps late contradictory votes and reports partial coverage", () => {
  const url = "https://www.google-analytics.com/g/collect?v=2&en=purchase&gcs=G111";
  const events = Array.from({ length: 2000 }, (_, i) => ({ ...hit(url), startedAtMs: i }));
  const [row] = summarizeBeaconEventsV3([...events, { ...hit(url.replace("G111", "G100")), startedAtMs: 2001 }, events[11]]);
  assert.equal(row.requests, 2002);
  assert.equal(row.complete, false);
  assert.equal(coverage([row]).beacons.status, "partial");
  assert.deepEqual(row.consentModeSignals.map(s => [s.gcs, s.startedAtMs]), [["G111", 1999], ["G100", 2001]]);
});

test("vendor-like traffic off the named service hosts receives a pattern label in both columns", () => {
  for (const [name, route, payload] of [
    ["Segment", "segment.io.invalid/v1/t", { event: "Page", anonymousId: "a" }],
    ["PostHog", "example.test/e", { event: "Page", api_key: "phc_sample" }],
    ["Amplitude", "notamplitude.com/2/httpapi", { events: [{ event_type: "page_view" }], api_key: "sample" }]
  ] as const) {
    const [row] = summarizeBeaconEventsV3([{ ...mixpanel, url: "https://" + route, postData: JSON.stringify(payload) }]);
    assert.equal(row.platform, name + " request pattern");
    assert.equal(row.product, row.platform);
  }
});

test("vendor-specific wire fields expose only categories, and empty placeholders do not count", () => {
  const tiktok = "https://analytics.tiktok.com/api/v2/pixel";
  checkContacts(tiktok, { event: "Purchase", context: { user: { auto_email: email, auto_phone_number: "fixture" } } }, ["email", "phone"]);
  for (const key of ["Purchase", "Lead", "Schedule", "StartTrial", "SubmitApplication", "CustomizeProduct", "FindLocation", "ApplicationApproval"]) {
    const [row] = summarizeBeaconEventsV3([{ ...mixpanel, url: tiktok, postData: JSON.stringify({ event: key }) }]);
    assert.deepEqual(row.events, [key]);
  }
  for (const url of ["https://www.facebook.com/tr/?id=123&ev=PageView&udff[em]=fixture",
    "https://ct.pinterest.com/v3/?pd=" + encodeURIComponent(JSON.stringify({ em: "fixture" })),
    "https://tr.snapchat.com/p?u_hem=fixture"]) {
    const [row] = summarizeBeaconEventsV3([hit(url)]);
    assert.deepEqual(row.identifierCategories, ["email"]);
    assert.ok(!JSON.stringify(row).includes("fixture"));
  }
  assert.deepEqual(summarizeBeaconEventsV3([hit("https://tr.snapchat.com/p?u_hpn=fixture")])[0].identifierCategories, ["phone"]);
  assert.equal(summarizeBeaconEventsV3([hit("https://t.co/1/i/adsct")])[0].format, "x-adsct");
  for (const empty of ["null", "UNDEFINED", " ", "d41d8cd98f00b204e9800998ecf8427e",
    "2BE88CA4242C76E8253AC62474851065032D6833", "eb045d78d273107348b0300c01d29b7552d622abbc6faf81b3ec55359aa9950c"]) {
    const [row] = summarizeBeaconEventsV3([hit("https://www.facebook.com/tr/?id=123&ev=PageView&ud[em]=" + empty)]);
    assert.deepEqual(row.identifierCategories, []);
    checkContacts(tiktok, { event: "Purchase", context: { user: { email: [empty] } } }, []);
  }
});

test("a bare Snap request and unsafe event names never invent a page visit", () => {
  const [snap] = summarizeBeaconEventsV3([hit("https://tr.snapchat.com/cm/")]);
  assert.deepEqual(snap.events, []);
  for (const endpoint of ["https://ct.pinterest.com/v3/", "https://alb.reddit.com/rp.gif"]) {
    const [row] = summarizeBeaconEventsV3([hit(endpoint + "?event=" + encodeURIComponent("private@example.test"))]);
    assert.deepEqual(row.events, ["custom event"]);
    assert.doesNotMatch(JSON.stringify(row), /private/);
  }
});

test("unreadable event and identity structures cannot earn a clean contact verdict", () => {
  const tok = "https://analytics.tiktok.com/api/v2/pixel";
  const snap = "https://tr.snapchat.com/p";
  const sdk = adobeHost + "/ee/v2/collect";
  const verdict = (url: string, body: unknown) => pixelVerdict({
    ...mixpanel, url, method: "POST", contentType: "application/json", postData: JSON.stringify(body)
  });
  const opaque = (url: string, body: unknown) => {
    const row = verdict(url, body);
    assert.equal(row.complete, false);
    assert.equal(row.decision, "insufficient-evidence");
    assert.deepEqual(row.ids, []);
  };
  for (const body of [
    {}, { foo: 1 }, { event: "Purchase", batch: {} }, { event: "Purchase", context: "opaque" },
    { event: "Purchase", context: { user: ["value"] } },
    { batch: [{ batch: [{ batch: [{ event: "Purchase" }] }] }] },
    ...[[], "unknown", { email: 1 }, { email: {} }, { phone: [["value"]] }].map(user => ({ event: "Purchase", user }))
  ]) opaque(tok, body);
  for (const body of [{}, { other: 1 }, { ev: "PURCHASE", user: { email } }, { u_hem: {} }]) opaque(snap, body);
  for (const item of [{}, { xdm: null }, { xdm: { identityMap: [] } },
    { xdm: { identityMap: { email: "opaque" } } }, { xdm: { identityMap: { email: [{ id: 3 }] } } }]) {
    opaque(sdk, { events: [item] });
  }
  assert.equal(verdict(sdk, { events: [] }).decision, "pass");
  for (const row of [
    verdict(tok, { batch: [{ event: "Purchase", user: { email } }, {}] }),
    verdict(snap, { ev: "PURCHASE", u_hem: email, user: {} }),
    verdict(sdk, { events: [adobeEvent(email), {}] })
  ]) {
    assert.deepEqual(row.ids, ["email"]);
    assert.equal(row.complete, false);
    assert.equal(row.decision, "policy-violation");
  }
});

test("X order fields require the same positive decimal spelling in both generations", () => {
  for (const key of ["tw_sale_amount", "tw_order_quantity"]) {
    for (const raw of ["", "0", "0.00", "-1", "not-a-number", "Infinity", "0x10", "0b1", "1e9", "1", ".50", "49.99"]) {
      const url = "https://analytics.twitter.com/i/adsct?" + new URLSearchParams({ [key]: raw });
      const [row] = summarizeBeaconEventsV3([hit(url)]);
      assert.deepEqual(row.events, ["1", ".50", "49.99"].includes(raw) ? ["Purchase"] : []);
    }
  }
});

test("older body summaries cannot clear contact checks", () => {
  for (const [url, body] of [
    ["https://analytics.tiktok.com/api/v2/pixel", { event: "Purchase" }],
    ["https://tr.snapchat.com/p", { ev: "PURCHASE" }],
    [adobeHost + "/ee/v2/collect", { events: [{ xdm: { eventType: "view" } }] }]
  ] as const) {
    const rows = summarizeBeaconEventsV3([{
      ...mixpanel, url, contentType: "application/json", postData: JSON.stringify(body)
    }]);
    const report = visit(rows, coverage(rows).beacons, url);
    const gate = () => evaluatePolicyGatesV3(report, null, ["beacon-pii"]).decisions[0].kind;
    report.provenance.scannerVersion = "sbl-v3.33.0";
    assert.equal(gate(), "pass");
    report.provenance.scannerVersion = "sbl-v3.32.0";
    assert.equal(gate(), "insufficient-evidence");
    assert.equal(toPublicScanReportV3(report, "display").leadArm.beacons[0].complete, false);
    assert.equal(rows[0].complete, true);
    rows[0].identifierCategories = ["email"];
    assert.equal(gate(), "policy-violation");
  }
});

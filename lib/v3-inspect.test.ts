import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "./report-resource-limits";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { validateScanReportV3 } from "./v3/schema";
import { redactScanReportV3 } from "./v3/redaction";
import {
  compareInspections, filterRequests, groupDestinations, inspectRequests, inspectionNotes, label,
  openInspectionFile, prepareInspection
} from "./v3/inspect";

test("old redirect addresses stay readable without borrowing the last response, new steps are bounded and ordered", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const row = arm.network[0];
  row.redirectChain = ["https://shop.example/start"];
  const notes = () => inspectionNotes(arm, 0, inspectRequests(report, arm)).selected.find(d => d.position === 1);
  const version = report.provenance.scannerVersion;
  const issues = () => validateScanReportV3(report).join(" ");
  assert.match(issues(), /missing redirect hop/);
  report.provenance.scannerVersion = "sbl-v3.37.0";
  assert.equal(issues(), "");
  assert.deepEqual(notes()?.redirects, ["Method, status and body unknown"]);
  const hop = { method: "POST", status: 303, cached: false } as const;
  row.redirectHops = [hop];
  assert.match(issues(), /redirectHops/);
  report.provenance.scannerVersion = version;
  assert.equal(issues(), "");
  assert.deepEqual(notes()?.redirects, ["POST · HTTP 303"]);
  row.redirectHops.push(hop);
  assert.match(issues(), /redirectHops/);
  for (const invalid of [{ status: 200 }, { status: "302" }, { method: "private-test-value" },
    { cached: 1 }, { body: "private-test-value" }]) {
    row.redirectHops = [Object.assign({ ...hop }, invalid)];
    assert.match(issues(), /redirectHops/);
    assert.doesNotMatch(JSON.stringify(redactScanReportV3(report)), /private-test-value/);
  }
});

test("historical comparison recovery is bounded to a fixed set of original file digests", () => {
  const bytes = readFileSync("lib/v3/archived-v30-files.json");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "049aa4fa63f61ee1cc241117bf4b7e178f21d502490ce46e872dc604e1919e27");
  const originals: string[] = JSON.parse(bytes.toString());
  assert.equal(new Set(originals).size, 60);
  const report = makeSyntheticReportV3();
  report.provenance.scannerVersion = "sbl-v3.0.0";
  report.reportId = "20261126-03c6667c5d53ccf081da21338e945c35";
  report.comparisons = [{ variantArmId: "missing" } as typeof report.comparisons[number]];
  const hash = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  assert.throws(() => prepareInspection(report, hash), /Inconsistent evidence/);
  assert.throws(() => prepareInspection(report), /Inconsistent evidence/);
});

test("local inspection preserves every published visit, row and original position without changing stored evidence", () => {
  const dir = join(process.cwd(), "public", "v3");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.ok(manifest.reports.length);
  for (const entry of manifest.reports) {
    const original = JSON.parse(readFileSync(join(dir, entry.file), "utf8"));
    const before = JSON.stringify(original);
    const report = prepareInspection(original);
    assert.equal(report.comparisonArms.length, original.comparisonArms.length);
    for (const [index, arm] of [report.leadArm, ...report.comparisonArms].entries()) {
      const rows = inspectRequests(report, arm);
      assert.equal(rows.length, (index ? original.comparisonArms[index - 1] : original.leadArm).network.length);
      assert.equal(new Set(rows.map(row => row.index)).size, rows.length);
      assert.ok(rows.every((r, i) => r.request === arm.network[r.index] &&
        (!i || rows[i - 1].request.startedAtMs <= r.request.startedAtMs)));
      assert.equal(groupDestinations(rows).reduce((total, group) => total + group.rows.length, 0), rows.length);
    }
    assert.equal(JSON.stringify(original), before);
  }
});

test("the reader checks exact binary bytes, duplicate keys, size, cancellation and UTF-8 before display", async () => {
  const source = makeSyntheticReportV3();
  const text = "  " + JSON.stringify(source) + "\n";
  const signal = new AbortController().signal;
  const file = new Blob([text]);
  const opened = await openInspectionFile(file, signal);
  assert.equal(opened.sha256, createHash("sha256").update(text).digest("hex"));
  assert.equal(opened.report.reportId, source.reportId);
  const invalid = [
    new Blob(), new Blob(["{}"]), new Blob([text.replace("{", '{"schemaVersion":3,')]),
    new Blob([text, new Uint8Array([0xff])])
  ];
  for (const f of invalid) await assert.rejects(openInspectionFile(f, signal));
  let read = false;
  const tooLarge = { size: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES + 1, arrayBuffer: async () => {
    read = true;
    return file.arrayBuffer();
  } };
  await assert.rejects(openInspectionFile(tooLarge, signal));
  await assert.rejects(openInspectionFile({ ...tooLarge, size: 1 }, AbortSignal.abort()));
  assert.equal(read, false);
  await assert.rejects(openInspectionFile({ ...tooLarge, size: file.size + 1 }, signal));
  assert.equal(read, true);
});

test("the reader rejects malformed additional fields before rendering and leaves unavailable coordinates out of interpretation", () => {
  for (const change of [
    { status: "200" }, { id: 2 }, { id: -1 }, { startedAtMs: -1 }, { durationMs: Infinity },
    { redirectChain: [null] }, { redirectChain: Array(33).fill("https://example.org/") },
    { responseHeaders: { setCookieCount: -1 } }, { shields: { blocked: false } },
    { initiator: { type: "script", callStack: [{ url: "safe", line: {} }] } },
    { phase: "not-a-visit-phase" }, { thirdParty: "true" }
  ]) {
    const source = makeSyntheticReportV3();
    Object.assign(source.leadArm.network[0], change);
    assert.throws(() => prepareInspection(source));
  }
  assert.equal(label("real\u202Emoc\n"), "real�moc�");
  assert.equal(label(null), "");
});

test("filters retain repeats and distinguish redirects, blocked attempts, local responses and missing delivery evidence", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const [own, remote] = arm.network;
  own.startedAtMs = 30;
  own.redirectChain = ["https://redirect.example.net/path?private=do-not-export"];
  remote.startedAtMs = 20;
  remote.responseHeaders.setCookieCount = 2;
  arm.network.push(
    { ...remote, id: 3, fromServiceWorker: true },
    { ...remote, id: 4, shields: { ...remote.shields, blocked: true } },
    { ...remote, id: 5, responseHeaders: {}, encodedBytes: 0, status: null },
    { ...remote, id: 6, phase: "scroll-interaction", durationMs: null, encodedBytes: 100, status: null }
  );
  const rows = inspectRequests(report, arm);
  assert.deepEqual(rows.map(r => r.index), [1, 2, 3, 4, 5, 0]);
  assert.deepEqual(rows.map(r => r.result), ["Response", "Service worker", "Blocked", "Unconfirmed", "No status", "Response"]);
  assert.equal(groupDestinations(rows)[0].rows.length, 5);
  assert.equal(filterRequests(rows, "  Google Analytics ", "Third party", "scroll-interaction").length, 1);
  assert.equal(filterRequests(rows, "redirect.example.net", "Redirects", "")[0].viaThirdParty, true);
  assert.equal(filterRequests(rows, "", "Third party", "").length, 6);
  assert.equal(filterRequests(rows, "do-not-export", "All", "").length, 0);
  assert.equal(filterRequests(rows, "", "No service label", "").length, 1);
  assert.equal(filterRequests(rows, "", "Blocked", "")[0].index, 3);
  assert.equal(filterRequests(rows, "", "Set-Cookie", "").length, 4);

  const notes = inspectionNotes(arm, 2, rows);
  assert.equal(notes.visit, 3);
  assert.deepEqual(notes.selected.map(d => d.position), [2, 3, 4, 5, 6, 1]);
  assert.doesNotMatch(JSON.stringify(notes), /https?:|do-not-export|example|google|easyprivacy|\.js|Set-Cookie/i);
});

test("the click clock is optional, bounded to its own visit and distinct from proof of causality", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const activation = arm.consent.interaction;
  assert.ok(inspectRequests(report, arm).every(r => r.timing === null));
  arm.consent.mode = "reject-all";
  Object.assign(activation, { attempted: true, clicked: true, layer: 1, clickedAtMs: 100 });
  assert.deepEqual(inspectRequests(report, arm).map(r => r.timing), ["Before click sample", "After click sample"]);
  activation.clickedAtMs = arm.durationMs + 1;
  assert.ok(inspectRequests(report, arm).every(r => r.timing === null));
});

test("file comparison refuses the same report and suppresses only unsupported metric families for independent visits", () => {
  const before = prepareInspection(makeSyntheticReportV3());
  const refused = compareInspections(before, before);
  assert.match(refused.comparability.reasons.join(" "), /same report/);
  assert.equal(refused.requests, null);
  assert.equal(refused.cookies, null);
  assert.equal(refused.entitiesAdded, null);

  const after = prepareInspection(makeSyntheticReportV3({
    reportId: "20261127-44442222333344445555666677778888", scannedAt: "2026-11-27T11:22:00.000Z"
  }));
  assert.equal(compareInspections(before, after).cookies, 0);
  after.leadArm.probes.cookies = { status: "partial", omittedCount: 1 };
  const partial = compareInspections(before, after);
  assert.equal(partial.requests, 0);
  assert.equal(partial.cookies, null);
  assert.ok(partial.comparability.families.cookies.reasons.length);
});

test("only earlier Shields preflights are identified as local and excluded from contacts", () => {
  for (const [version, mode, simulated] of [
    ["sbl-v3.32.0", "standard", true], ["sbl-v3.33.0", "standard", false], ["sbl-v3.32.0", "off", false]
  ] as const) {
    const source = makeSyntheticReportV3();
    source.provenance.scannerVersion = version;
    const arm = source.leadArm;
    arm.conditions.shieldsMode = mode;
    const before = arm.network.length;
    const check = arm.network[before - 1];
    check.method = "OPTIONS";
    check.initiator = { type: "preflight" };
    check.status = 204;
    const display = prepareInspection(source);
    const visit = display.leadArm;
    assert.equal(visit.network.length, before);
    assert.equal(!!visit.network[before - 1].preflightAnsweredLocally, simulated);
    assert.equal(check.preflightAnsweredLocally, undefined);
    if (simulated) {
      assert.equal(visit.probes.network.status, "partial");
      assert.equal(visit.probes.network.simulatedPreflights, 1);
      assert.equal(visit.summary.totalRequests, before - 1);
      assert.equal(inspectRequests(display, visit).find(r => r.index === before - 1)?.result, "Local permission check");
    }
  }
});

test("an older ping to a list-only alias leaves traffic visible but cannot identify a recipient", async () => {
  const { qualifyRecordedVisitV3 } = await import("./v3/page-subject");
  const { readerNoticesV3 } = await import("./v3/reader-notices");
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const host = "metrics.shop.example", target = "edge.example.net";
  const row = { ...arm.network[0], id: 21, resourceType: "ping", method: "POST", domain: host, url: "https://" + host + "/b" };
  arm.network.push(row);
  arm.cnameCloaks = [{ host, targetDomain: target, cnameChain: [target], requestCount: 1, shieldsMatched: true,
    entity: { entity: "example.net", parentOrg: "example.net", category: "other", region: "GLOBAL",
      confidence: "cname-uncloaked", matchedDomain: "example.net" } }];
  arm.keystrokes.leaks = [{ domain: host, registrableDomain: "shop.example", thirdParty: false,
    cnameTarget: target, transport: "http-body", phase: "active-input", encoding: "plain" }];
  const saved = JSON.stringify(arm);
  const display = qualifyRecordedVisitV3(arm, "sbl-v3.32.0");
  assert.equal(display.network.length, arm.network.length);
  assert.equal(display.probes.cname.reason, "alias-filter-unverified");
  assert.equal(display.summary.cnameCloaksCount, 0);
  assert.equal(display.keystrokes.leaks.length, 0);
  assert.match(readerNoticesV3({ ...report, leadArm: display }).join(" "), /generic rule/);
  assert.equal(JSON.stringify(arm), saved);
  assert.equal(qualifyRecordedVisitV3(arm, "sbl-v3.33.0").cnameCloaks.length, 1);
  arm.cnameCloaks[0].entity.category = "analytics";
  assert.equal(qualifyRecordedVisitV3(arm, "sbl-v3.32.0").cnameCloaks.length, 1);
});

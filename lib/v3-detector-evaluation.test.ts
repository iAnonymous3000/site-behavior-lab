import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { countDetectorCases, evaluateV3Detectors } from "./v3-detector-evaluation";
import * as beacons from "./v3/probes/beacons";
import * as typing from "./v3/probes/keystroke-probe";

test("the complete reference and prediction table counts each observation exactly once", () => {
  const signals = ["present", "absent", "unknown"] as const;
  const table = signals.flatMap((expected) => signals.map((observed) => ({ expected, observed })));
  assert.deepEqual(countDetectorCases(table), {
    total: 9, scored: 4, truePositive: 1, falsePositive: 1, trueNegative: 1, falseNegative: 1,
    unknownReference: 3, unknownPrediction: 2
  });
});

test("the current detectors recognize the labeled requests and reject their near misses", () => {
  const report = evaluateV3Detectors();
  assert.equal(new Set(report.cases.map((row) => row.id)).size, 154);
  assert.equal(report.cases.length, 154);
  assert.deepEqual(report.cases.find(row => row.id === "websocket-binary-gzip-sent")?.labels, ["websocket:plain-email"]);
  assert.deepEqual(report.cases.find(row => row.id === "google-viewthrough")?.labels, ["google-ads"]);
  assert.equal(report.cases.find(row => row.id === "websocket-binary-gzip-other")?.incompleteInspection, false);
  assert.deepEqual(report.cases.find(row => row.id === "email-form-sent")?.labels, ["http-body:url-encoded-email"]);
  const covered = report.cases.filter((row) => row.group !== "limited");
  assert.deepEqual(covered.filter((row) => row.observed !== row.expected), []);
  for (const row of covered) {
    if (row.expectedLabel) assert.deepEqual(row.labels, [row.expectedLabel], row.id);
  }
  for (const summary of report.summaries) {
    const counts = countDetectorCases(covered.filter((row) => row.detector === summary.detector));
    const expected = { typing: [23, 24], beacon: [29, 30], contact: [19, 20] };
    assert.deepEqual([counts.truePositive, counts.trueNegative], expected[summary.detector]);
    assert.deepEqual(summary.wrongLabels, []);
  }
  assert.doesNotMatch(JSON.stringify(report), /sblcanary|@example\.invalid|https?:\/\//);
});

test("digest formats, Meta events and populated contact categories have distinct references", () => {
  const cases = new Map(evaluateV3Detectors().cases.map(row => [row.id, row]));
  for (const format of ["base64", "base64url"]) {
    for (const body of ["json", "form"]) {
      const prefix = `email-sha256-${format}-${body}`;
      assert.deepEqual(cases.get(prefix + "-sent")?.labels, [`http-body:sha256-${format}-email`]);
      assert.deepEqual(cases.get(prefix + "-other")?.labels, []);
    }
  }
  for (const id of ["meta-multipart", "meta-multipart-link"]) {
    assert.deepEqual(cases.get(id)?.labels, ["meta-pixel:Purchase"]);
  }
  assert.deepEqual(cases.get("meta-multipart-email")?.labels, ["email"]);
  assert.deepEqual(cases.get("meta-multipart-blank")?.labels, []);
  assert.deepEqual(cases.get("meta-multipart-nested-link")?.labels, []);
});

test("missing captures, incomplete decoding and bounded inspection remain distinct from observed negatives", () => {
  const rows = evaluateV3Detectors().cases.filter((row) => row.group === "limited");
  assert.deepEqual(rows.map((row) => [row.id, row.expected]), [
    ["late-body", "present"], ["beyond-large-text", "present"],
    ["plain-524288-sent", "present"], ["plain-524288-other", "absent"],
    ["plain-524289-sent", "present"], ["plain-524289-other", "absent"], ["missing-body", "unknown"],
    ["over-limit", "present"], ["truncated-json", "unknown"]
  ]);
  assert.equal(rows.find((row) => row.id === "over-limit")?.observed, "unknown");
  assert.equal(rows.find((row) => row.id === "missing-body")?.incompleteInspection, true);
  const late = rows.find((row) => row.id === "late-body");
  assert.equal(late?.observed, "present");
  assert.deepEqual(late?.labels, ["http-body:plain"]);
  assert.equal(late?.incompleteInspection, true);
  const beyond = rows.find(row => row.id === "beyond-large-text");
  assert.equal(beyond?.observed, "present");
  assert.deepEqual(beyond?.labels, ["http-body:plain"]);
  assert.equal(beyond?.incompleteInspection, true);
  assert.equal(countDetectorCases(rows).unknownReference, 2);
  const edge = rows.filter(row => row.id.startsWith("plain-"));
  assert.deepEqual(edge.map(row => row.observed), ["present", "absent", "absent", "absent"]);
  assert.deepEqual(edge[0].labels, ["http-body:plain"]);
  assert.ok(edge.every(row => row.incompleteInspection));
  assert.equal(countDetectorCases(rows).trueNegative, 2);
  assert.equal(countDetectorCases(rows).falseNegative, 1);
});

test("disabling both production probes loses every in-scope positive without changing the reference", (t) => {
  const before = evaluateV3Detectors();
  const reference = (report: typeof before) => report.cases.map(({ id, expected, expectedLabel }) => [id, expected, expectedLabel]);
  t.mock.method(typing, "detectKeystrokeLeaksV3", () => []);
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => []);
  const disabled = evaluateV3Detectors();
  assert.deepEqual(reference(disabled), reference(before));
  const counts = countDetectorCases(disabled.cases.filter((row) => row.group !== "limited"));
  assert.equal(counts.falseNegative, 52);
  assert.equal(counts.unknownPrediction, 39, "No decoded messages give no evidence about their contact fields");
  assert.equal(counts.truePositive, 0);
});

test("fabricated positive responses create false alarms and cannot pass the event label comparison", (t) => {
  t.mock.method(typing, "detectKeystrokeLeaksV3", () => [{ transport: "http-url", encoding: "plain" }]);
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => [{
    format: "unknown", events: ["noise"], complete: true, identifierCategories: ["email"]
  }]);
  const report = evaluateV3Detectors();
  const counts = countDetectorCases(report.cases.filter((row) => row.group !== "limited"));
  assert.equal(counts.falsePositive, 74);
  assert.equal(counts.trueNegative, 0);
  const wrongLabels = report.summaries.find((row) => row.detector === "beacon")?.wrongLabels;
  assert.equal(wrongLabels?.length, 30, "29 ordinary signals plus the fabricated label on an over-limit body");
  assert.ok(wrongLabels?.includes("over-limit"));
});

test("an extra nested event is a wrong label and external IDs alone are not contact fields", t => {
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => [{
    format: "meta-pixel", events: ["Purchase", "Lead"], complete: true, identifierCategories: ["external_id"]
  }]);
  const report = evaluateV3Detectors();
  assert.ok(report.summaries.find(row => row.detector === "beacon")?.wrongLabels.includes("meta-multipart-link"));
  assert.equal(report.cases.find(row => row.id === "meta-multipart-email")?.observed, "absent");
});

test("an unrelated endpoint misclassified without a named event still counts as a false alarm", (t) => {
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => [{
    format: "tiktok-pixel", events: [], complete: true, identifierCategories: []
  }]);
  const settings = evaluateV3Detectors().cases.find(row => row.id === "pixel-settings")!;
  assert.equal(countDetectorCases([settings]).falsePositive, 1);
});

test("the offline panel fingerprints loaded project code, including schema and decoders", () => {
  const result = JSON.parse(execFileSync(process.execPath, ["scripts/evaluate-v3-detectors.mjs"], { encoding: "utf8" }));
  assert.deepEqual(result.cases, JSON.parse(JSON.stringify(evaluateV3Detectors().cases)));
  for (const name of ["lib/v3/schema.ts", "lib/v3-detector-evaluation.ts", "lib/multipart-form-data.ts", "lib/strict-json.ts"]) {
    assert.equal(result.sourceSha256[name], createHash("sha256").update(readFileSync(name)).digest("hex"));
    assert.match(result.compiledSha256[name.replace(/\.ts$/, ".js")], /^[0-9a-f]{64}$/);
  }
  assert.ok(!Object.keys(result.sourceSha256).some(name => name.includes(".test.") || !name.startsWith("lib/")));
});

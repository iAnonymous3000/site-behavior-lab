import assert from "node:assert/strict";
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
  assert.equal(new Set(report.cases.map((row) => row.id)).size, 79);
  assert.equal(report.cases.length, 79);
  assert.deepEqual(report.cases.find(row => row.id === "email-form-sent")?.labels, ["http-body:url-encoded-email"]);
  const covered = report.cases.filter((row) => row.group !== "limited");
  assert.deepEqual(covered.filter((row) => row.observed !== row.expected), []);
  for (const row of covered) {
    if (row.expectedLabel) assert.deepEqual(row.labels, [row.expectedLabel], row.id);
  }
  for (const summary of report.summaries) {
    const counts = countDetectorCases(covered.filter((row) => row.detector === summary.detector));
    const expected = { typing: [17, 17], beacon: [13, 12], contact: [8, 8] };
    assert.deepEqual([counts.truePositive, counts.trueNegative], expected[summary.detector]);
    assert.deepEqual(summary.wrongLabels, []);
  }
  assert.doesNotMatch(JSON.stringify(report), /sblcanary|@example\.invalid|https?:\/\//);
});

test("missing captures, incomplete decoding and bounded inspection remain distinct from observed negatives", () => {
  const rows = evaluateV3Detectors().cases.filter((row) => row.group === "limited");
  assert.deepEqual(rows.map((row) => [row.id, row.expected]), [
    ["late-body", "present"], ["missing-body", "unknown"],
    ["over-limit", "present"], ["truncated-json", "unknown"]
  ]);
  assert.equal(rows.find((row) => row.id === "over-limit")?.observed, "unknown");
  assert.equal(rows.find((row) => row.id === "missing-body")?.incompleteInspection, true);
  const late = rows.find((row) => row.id === "late-body");
  if (late?.observed !== "present") assert.equal(late?.incompleteInspection, true);
  assert.equal(countDetectorCases(rows).unknownReference, 2);
  // The known canary beyond the inspection bound is retained in the output.
  // Never require that a future implementation continue missing it.
  assert.equal(countDetectorCases(rows).trueNegative, 0);
});

test("disabling both production probes loses every in-scope positive without changing the reference", (t) => {
  const before = evaluateV3Detectors();
  const reference = (report: typeof before) => report.cases.map(({ id, expected, expectedLabel }) => [id, expected, expectedLabel]);
  t.mock.method(typing, "detectKeystrokeLeaksV3", () => []);
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => []);
  const disabled = evaluateV3Detectors();
  assert.deepEqual(reference(disabled), reference(before));
  const counts = countDetectorCases(disabled.cases.filter((row) => row.group !== "limited"));
  assert.equal(counts.falseNegative, 30);
  assert.equal(counts.unknownPrediction, 16, "No decoded messages give no evidence about their contact fields");
  assert.equal(counts.truePositive, 0);
});

test("fabricated positive responses create false alarms and cannot pass the event label comparison", (t) => {
  t.mock.method(typing, "detectKeystrokeLeaksV3", () => [{ transport: "http-url", encoding: "plain" }]);
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => [{
    format: "unknown", events: ["noise"], complete: true, identifierCategories: ["email"]
  }]);
  const report = evaluateV3Detectors();
  const counts = countDetectorCases(report.cases.filter((row) => row.group !== "limited"));
  assert.equal(counts.falsePositive, 37);
  assert.equal(counts.trueNegative, 0);
  const wrongLabels = report.summaries.find((row) => row.detector === "beacon")?.wrongLabels;
  assert.equal(wrongLabels?.length, 14, "13 ordinary events plus the fabricated label on an over-limit body");
  assert.ok(wrongLabels?.includes("over-limit"));
});

test("an unrelated endpoint misclassified without a named event still counts as a false alarm", (t) => {
  t.mock.method(beacons, "summarizeBeaconEventsV3", () => [{
    format: "tiktok-pixel", events: [], complete: true, identifierCategories: []
  }]);
  const settings = evaluateV3Detectors().cases.find(row => row.id === "pixel-settings")!;
  assert.equal(countDetectorCases([settings]).falsePositive, 1);
});

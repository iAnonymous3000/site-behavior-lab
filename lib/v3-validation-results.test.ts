import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { evaluateV3Detectors } from "./v3-detector-evaluation";
import { loadTsxModule, renderTsxElement } from "./v3-test-render";
import { auditV3Coverage } from "./v3/measurement-coverage";
import { SCANNER_V3_VERSION } from "./v3/scanner/version";

test("the public validation section distinguishes decoder cases, eligible baselines and repeated visits", () => {
  const read = (file: string) => readFileSync("public/v3/" + file);
  const sample = auditV3Coverage(read("manifest.json"), read);
  const panel = evaluateV3Detectors();
  const controls = panel.cases.filter(row => row.group !== "limited");
  const { ValidationResults } = loadTsxModule<{ ValidationResults: React.FC }>(
    "app/methodology/validation-results.tsx", {
      "@/lib/v3-detector-evaluation": { evaluateV3Detectors: () => panel },
      "@/lib/v3/measurement-coverage": { auditV3Coverage: () => sample }
    }
  );
  const render = () => renderTsxElement(React.createElement(ValidationResults));
  const html = render();
  assert.ok(html.includes(`Controlled tests · <code>${SCANNER_V3_VERSION}</code>`));
  assert.ok(html.includes(`Published examples · <code>${sample.scannerVersion}</code>`));
  assert.ok(html.includes(`${controls.length} of ${controls.length} examples`));
  assert.equal(html.split("<dt>").length - 1, sample.coverage.length);
  for (const row of sample.coverage) assert.ok(html.includes(`${row.coveredBaselines} of ${sample.baselines}</dd>`));
  assert.equal(html.includes("No site in this sample"), sample.candidateTriplets === 0);

  // A detected event with the wrong label is a miss. A complete policy
  // retrieval alone cannot support a comparison with the network log.
  const event = controls.find(row => row.expectedLabel)!;
  event.labels = ["wrong-event"];
  const policy = sample.coverage.find(row => row.family === "policy")!;
  policy.reported.complete = 3;
  policy.coveredBaselines = 2;
  const changed = render();
  assert.ok(changed.includes(`${controls.length - 1} of ${controls.length} examples`));
  assert.ok(changed.includes("read 3 policies. Only 2 visits"));
});

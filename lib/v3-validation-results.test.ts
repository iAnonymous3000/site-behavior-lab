import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { summarizeRepeatabilitySnapshot } from "./v3-repeatability-snapshot";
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
  if (sample.selection) {
    assert.ok(html.includes(`We published ${sample.baselines} of ${sample.selection.attempted} attempted`));
    for (const { host, reason } of sample.selection.omitted) assert.ok(html.includes(host + " (" + reason + ")"));
  }
  assert.ok(html.includes(`Controlled tests · <code>${SCANNER_V3_VERSION}</code>`));
  assert.ok(html.includes(`Published examples · <code>${sample.scannerVersion}</code>`));
  assert.ok(html.includes(`${controls.length} of ${controls.length} examples`));
  assert.equal(html.split("<dt>").length - 1, sample.coverage.length);
  for (const row of sample.coverage) assert.ok(html.includes(`${row.coveredBaselines} of ${sample.baselines}</dd>`));
  assert.equal(html.includes("No site in this sample"), sample.candidateTriplets === 0);
  assert.equal(html.includes("The typing test was switched off"), sample.typingOff);

  // This dated development sample is independent of future seed rotations.
  const bytes = readFileSync("research/v3-fieldwork/examples-2026-12-17.json");
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "73f1504f212d1cbbc9799b1732f3431eb957b8153267d6405653361091b1663f");
  const snapshot = JSON.parse(bytes.toString("utf8"));
  const result = summarizeRepeatabilitySnapshot(snapshot);
  assert.equal(result.sites, 27);
  assert.equal(snapshot.buildCommit, "10dc5829f0a5110ace4fd813f575cd38a3375bcc");
  assert.equal(snapshot.planSha256, "077957e5d12dcbfe0ee89d3eacc95d9e430bc39d6d709e1cf885b7df2b348c3c");
  assert.equal(snapshot.manifestSha256, "941317ca8f00f3b7e59e81ce13a278e52dfcf441619a9c487c44e55f412df810");
  assert.ok(html.includes(`<strong>${result.eligible} of ${result.sites} sites</strong>`));
  assert.ok(html.includes(`<strong>${result.changedRequests}</strong> <span>sites varied in total requests`));
  assert.ok(html.includes(`<strong>${result.varyingDomains}</strong> <span>sites varied in third-party domains`));
  assert.equal(html.split("Excluded · ").length - 1, result.sites - result.eligible);
  assert.equal(html.split("<td>None recorded</td>").length - 1, result.allEmpty);
  assert.equal(html.split("<td>Same set</td>").length - 1, result.stableNonempty);
  assert.equal(html.split("<td>Changed</td>").length - 1, result.varyingDomains);
  for (const site of snapshot.sites) {
    assert.ok(html.includes(`<th scope="row">${site.domain}</th>`));
    if (site.network.metrics) {
      const counts = site.network.metrics.visits.map((visit: { totalRequests: number }) => visit.totalRequests);
      assert.ok(html.includes(`<th scope="row">${site.domain}</th><td>${counts.join(" / ")}</td>`));
    }
  }

  // A detected event with the wrong label is a miss. A complete policy
  // retrieval alone cannot support a comparison with the network log.
  const event = controls.find(row => row.expectedLabel)!;
  event.labels = ["wrong-event"];
  const network = sample.coverage.find(row => row.family === "network")!;
  network.reported.complete = 7;
  network.coveredBaselines = 5;
  const policy = sample.coverage.find(row => row.family === "policy")!;
  policy.reported.complete = 3;
  policy.coveredBaselines = 2;
  const changed = render();
  assert.ok(changed.includes(`${controls.length - 1} of ${controls.length} examples`));
  assert.ok(changed.includes("recorded 7 complete network logs. Only 5 visits"));
  assert.ok(changed.includes("read 3 policies. Only 2 visits"));
});

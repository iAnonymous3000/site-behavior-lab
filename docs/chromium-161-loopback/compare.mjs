import { compareValidatedPanel } from "../../scripts/toolchain-canary-lib.mjs";
import fs from "node:fs";
import assert from "node:assert/strict";
const data = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const [a, b, target] = process.argv.slice(2);
const left = data(a),
  right = data(b),
  panel = data(new URL("../../scripts/fixtures/toolchain-canary-panel.json", import.meta.url));
// Recorded before the final run. A common regression on both builds must
// also fail, even if the two sets of medians happen to match.
const expectedCounts = {
  "empty": [1, 0, 0, 0, 0, 0, 0, 0, 0],
  "first-party": [3, 0, 0, 0, 2, 0, 0, 1, 0],
  "cross-frame": [6, 4, 0, 1, 0, 0, 0, 0, 0],
  "storage-canvas": [1, 0, 0, 0, 0, 0, 2, 1, 0],
  "worker-scroll": [5, 0, 0, 0, 0, 0, 0, 0, 0]
};
const metrics = ["totalRequests", "thirdPartyRequests", "knownTrackerRequests", "thirdPartyDomains",
  "cookies", "thirdPartyCookies", "storageEntries", "fingerprintEvents", "shieldsBlockedRequests"];
const cases = left.cases.map((id) => ({ id }));
assert.equal(left.expectedBuild, "0ce2096a6f2ff3ea41c8697b0f21faf50d785d38");
assert.match(right.expectedBuild, /^[0-9a-f]{40}$/);
assert.notEqual(right.expectedBuild, left.expectedBuild);
assert.deepEqual(left.cases, ["empty", "first-party", "cross-frame", "storage-canvas", "worker-scroll"]);
assert.deepEqual(left.cases, right.cases);
assert.equal(left.platform, right.platform);
assert.equal(left.arch, right.arch);
assert.equal(left.order, "forward");
assert.equal(right.order, "reverse");
assert.equal(new Set([...left.runs, ...right.runs].map((r) => r.wireSha256)).size, 30);
for (const s of [left, right]) {
  assert.equal(s.kind, "controlled-loopback-only");
  assert.deepEqual(s.metricTolerances, panel.metricTolerances);
  assert.equal(s.runs.length, 15);
  const versions = s.runs[0].provenance.engineVersions;
  assert.deepEqual(
    [s.runtime, versions.playwright, versions.chromium],
    s === left ? ["v26.15.0", "1.65.1", "159.0.8154.6"] : ["v26.15.1", "1.66.1", "161.0.8219.4"]
  );
  for (const [i, r] of s.runs.entries()) {
    assert.equal(r.caseId, s.cases[s === left ? Math.floor(i / 3) : 4 - Math.floor(i / 3)]);
    assert.equal(r.repetition, 1 + (i % 3));
    assert.deepEqual(r.provenance, s.runs[0].provenance);
    assert.match(r.wireSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(r.counts).sort(), Object.keys(panel.metricTolerances).sort());
    assert.ok(Object.values(r.counts).every((n) => Number.isSafeInteger(n) && n >= 0));
    assert.equal(r.provenance.buildCommit, s.expectedBuild);
    assert.equal(r.provenance.egressRegion, "local");
    assert.deepEqual(r.conditions, {
      ...panel.conditions, shieldsMode: "off", scrollCheck: true, activeInputProbe: true, policyCheck: true
    });
    assert.deepEqual(metrics.map(key => r.counts[key]), expectedCounts[r.caseId]);
    assert.deepEqual(r.qualityFacts.captureLoss, r.caseId === "first-party" ? [] : [
      { family: "keystrokes", kind: "skipped", detail: "no-eligible-input-fields" },
      { family: "policy", kind: "unavailable", detail: "no-policy-link-found" }
    ]);
    assert.deepEqual(r.paths, left.runs.find((k) => k.caseId === r.caseId).paths);
    assert.deepEqual(r.qualityFacts, left.runs.find((k) => k.caseId === r.caseId).qualityFacts);
  }
}
const normalize = (s) => {
  const p = structuredClone(s.runs[0].provenance);
  delete p.buildCommit;
  delete p.engineVersions.chromium;
  delete p.engineVersions.playwright;
  return p;
};
assert.deepEqual(normalize(left), normalize(right));
const verdict = compareValidatedPanel(left, right, { ...panel, cases });
console.log(
  verdict.outcome,
  verdict.results.length,
  verdict.excluded,
  verdict.noted.length,
  verdict.results.filter((r) => r.delta !== 0).length
);

assert.equal(verdict.outcome, "pass");
assert.equal(verdict.results.length, 45);
assert.ok(verdict.results.every((r) => r.delta === 0 && r.baselineSpread === 0 && r.candidateSpread === 0));

fs.writeFileSync(target, JSON.stringify({ kind: "controlled-loopback-only", ...verdict }, null, 2) + "\n", {
  flag: "wx"
});

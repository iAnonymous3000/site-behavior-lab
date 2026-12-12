#!/usr/bin/env node
// Exercise the release controllers using fixture Git histories, local browser
// origins, synthetic GitHub responses and temporary stores. No live tokens,
// workflow dispatches or provider writes. Production evidence is checked
// separately by the read-only production job during release dispatch.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { describeLane, runLane, stopLanesOnSignal } from "./unit-test-lanes.mjs";

const suites = [
  "v3-independent-observations", "fv-v3-comparisons", "v3-landing-runtime-fixes",
  "v3-seed-history", "scan-disclosure", "privacy-page",
  "v1-release-contract", "v1-release-binding", "release-exact-promotion", "release-evidence"
];
const files = [
  ...suites.map(id => `.unit-test-dist/lib/${id}.test.js`),
  "scripts/verify-release-production.test.mjs", "scripts/verify-release-sources.test.mjs"
];
assert.equal(process.versions.node, readFileSync(".node-version", "utf8").trim());
for (const id of suites) readFileSync(`lib/${id}.test.ts`);
// A file dropped from the compiler input must not pass via stale output.
rmSync(".unit-test-dist", { recursive: true, force: true });
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.test.json"], { stdio: "inherit" });
stopLanesOnSignal();
// Require a completed summary and real tests in every named file. Node's
// aggregate success alone also accepts skips, todos and empty suites.
const result = await runLane(files, 1, { requireRealTests: true });
console.log(describeLane("Release rehearsal", result));
assert.ok(result.ok, "A required release rehearsal suite failed or did not finish");
console.log(`Rehearsal passed across ${files.length} suites. No release authority exercised.`);

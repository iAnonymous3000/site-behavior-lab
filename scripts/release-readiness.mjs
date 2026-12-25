#!/usr/bin/env node
// Report or gate on release-1.0 readiness from RELEASE_READINESS.json.
//
//   --report  print every gate's status and reasons; always exits 0
//   --check   exit 1 unless EVERY gate passes (the mode the 1.0 policy
//             widening wires into the release workflow)
import { evaluateReleaseReadiness } from "./release-readiness-lib.mjs";

const args = process.argv.slice(2);
const mode = args.shift();
if ((mode !== "--report" && mode !== "--check") || args.length) {
  if (args.some(arg => /^--live-artifact-context(?:-sha256)?(?:=|$)/.test(arg))) {
    console.error("investigative-v1 does not read live artifact context. These options belong to the separate research contract.");
  }
  console.error("Usage: node scripts/release-readiness.mjs --report|--check");
  process.exit(1);
}

const result = evaluateReleaseReadiness(
  process.cwd(),
  Date.now(),
  {
    requireV1Profile: true,
    releaseTagGovernanceReceiptSha256:
      process.env.RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256
  }
);
for (const problem of result.manifestProblems) {
  console.log(`::error title=Release readiness::${problem}`);
}
const scope = new Map([
  ["decisions-approved", "The original approval dates precede the November revisions. The maintainer delegated retention of the contract shipped in 1.0.0."],
  ["published-corpus-consistency", "Checks the historical v1 and v2 corpus only. The v3 sample is separate."],
  ["release-receipt-archive", "Checks the integrity of historical releases only."],
  ["durable-soak", "Checks the approved disabled feature scope. No durable recovery exercise is claimed."]
]);
for (const gate of result.gates) {
  console.log(`${gate.status === "pass" ? "PASS" : "FAIL"} ${gate.id}: ${gate.title}`);
  if (scope.has(gate.id)) console.log(`  - ${scope.get(gate.id)}`);
  for (const reason of gate.reasons) console.log(`  - ${reason}`);
}
// A deferred gate is neither a pass nor a failure. Name each one, so a reader
// of this report cannot take a shorter gate list for a verified protection.
const deferredGates = result.deferredGates ?? [];
for (const gate of deferredGates) {
  console.log(`DEFERRED ${gate.id}: ${gate.title}`);
  console.log(`  - deferred to ${gate.deferredTo}; this release does not require it and this check did not verify it`);
}
if (result.manifestProblems.length) {
  console.log("\nRelease 1.0 readiness: NOT READY (invalid manifest, no gates evaluated).");
} else if (result.ready) {
  console.log(`\nRelease 1.0 evidence controls satisfied (${result.gates.length}/${result.gates.length} gates pass).`);
} else {
  const failing = result.gates.filter((gate) => gate.status !== "pass").length;
  console.log(`\nRelease 1.0 readiness: NOT READY (${failing} of ${result.gates.length} gates unsatisfied; these may share missing prerequisites).`);
}
if (deferredGates.length > 0) {
  console.log(`${deferredGates.length} deferred gate(s) are not counted above and establish nothing for this release: ${deferredGates.map((gate) => gate.id).join(", ")}.`);
}
console.log("The count covers evidence controls only. It does not measure product quality, detector accuracy or release authorization.");
console.log("Release also requires exact CI runs, verified deployments, completed live checks and approval. See docs/v1-release-qualification.md for the current evidence boundaries and release sequence.");
if (mode === "--check" && !result.ready) process.exit(1);

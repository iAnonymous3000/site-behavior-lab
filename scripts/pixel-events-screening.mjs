#!/usr/bin/env node

/**
 * Feasibility screen for a `pixel-events` calibration study.
 *
 * NOT A STUDY AND NOT A FRAME. This runs before any preregistration exists, to
 * answer one question: is a study worth collecting at all? It is allowed to see
 * detector output precisely because nothing it produces may become the frame.
 * The pre-qualification sweep that selects a SEALED frame is a different pass.
 *
 *   node node_modules/typescript/bin/tsc -p tsconfig.test.json --outDir .unit-test-dist
 *   SITE_BEHAVIOR_LAB_BUILD_COMMIT=$(git rev-parse HEAD) \
 *   SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION=1 \
 *     node scripts/pixel-events-screening.mjs candidates.json out.json
 *
 * Hosted scans observe consent. The accept-all screen uses the calibration runtime.
 *
 * It is plain JS over the COMPILED build, never tsx. esbuild wraps serialized
 * functions with __name, which breaks the bounded page collector injected into
 * the page. Under tsx every case fails as capture-loss:page-subject-validity,
 * which reads exactly like "the open web refuses this scanner" and is not.
 */

import { createHash } from "node:crypto";
import { readFileSync, openSync, writeSync, fsyncSync, closeSync } from "node:fs";
import { detectorPredictionFromRun } from "./calibration-study-lib.mjs";

const ARM = { device: "desktop", gpcEnabled: false, consentMode: "accept-all" };

if (import.meta.main) {
  const runtime = await import("../.unit-test-dist/lib/calibration-scan-runtime.js");
  try {
    await screenPixelCandidates(process.argv[2], process.argv[3], runtime);
  } catch (error) {
    console.error(error.code === "EEXIST"
      ? "Screening stopped. The output file already exists."
      : "Screening could not finish. Check the inputs and any partial output.");
    process.exitCode = 1;
  }
}

export async function screenPixelCandidates(candidatesPath, outPath, runtime) {
  const bytes = readFileSync(candidatesPath);
  const candidates = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(candidates) || !candidates.length ||
      candidates.some(c => typeof c?.url !== "string" || !c.url.trim())) {
    throw new Error("A nonempty candidate list is required.");
  }
  // Keep URLs and free-form strata in the private input. An ordinal and the
  // input digest identify each visit without copying them into logs or rows.
  const candidatesSha256 = createHash("sha256").update(bytes).digest("hex");
  const rows = [];
  const out = openSync(outPath, "wx", 0o600);
  let failures = 0;
  try {
    for (const [index, candidate] of candidates.entries()) {
      const started = Date.now();
      let row;
      try {
        const scanned = await runtime.scanCalibrationCase({ url: candidate.url, ...ARM }, "pixel-events");
        row = classify(scanned.report);
      } catch {
        failures++;
        row = {
          served: false, notServedReason: "screen-error", armed: false, notArmedReason: null,
          scoreable: false, fired: null, platforms: [], httpStatus: null, controlActivated: null, qualityReasons: []
        };
      }
      rows.push({ caseNumber: index + 1, elapsedMs: Date.now() - started, ...row });
      console.log(`[${index + 1}/${candidates.length}] ${row.served ? (row.armed ? "verified" : row.notArmedReason) : row.notServedReason}`);
      // Each checkpoint appends one row to the in-memory array. The serialized
      // document only grows. Write to the originally reserved file descriptor.
      const data = Buffer.from(JSON.stringify({ arm: ARM, candidatesSha256, planned: candidates.length, rows }, null, 2) + "\n");
      for (let at = 0; at < data.length;) {
        const written = writeSync(out, data, at, data.length - at, at);
        if (written === 0) throw new Error("Could not save screening results.");
        at += written;
      }
      fsyncSync(out);
    }
  } finally {
    try { closeSync(out); } finally { await runtime.closeCalibrationBrowser(); }
  }
  if (failures === candidates.length) {
    console.error("Every screening attempt failed. No study inference is available.");
    throw new Error("Every screening attempt failed.");
  }
  report(rows);
}

function classify(report) {
  const run = report?.run;
  const outcome = run?.quality?.run?.outcome;
  const served = outcome === "complete";
  const consent = run?.evidence?.consent;
  const controlActivated = consent?.controlActivated ?? null;
  const armed = served && controlActivated === true && consent.choiceState === "verified";
  const prediction = armed ? detectorPredictionFromRun(run, "pixel-events") : null;
  const scoreable = prediction?.outcome === "complete";
  const pixels = run?.evidence?.pixelEvents ?? [];
  return {
    served,
    notServedReason: served ? null : !run ? "no-run" : `run-${outcome ?? "unknown"}`,
    armed,
    controlActivated,
    notArmedReason: armed ? null : !consent ? "no-consent-evidence"
      : controlActivated === false ? "no-control-activated" : `choice-${consent.choiceState ?? "unknown"}`,
    scoreable,
    fired: scoreable ? prediction.value === "detected" : null,
    platforms: pixels.map(entry => entry.platform ?? "?"),
    httpStatus: run?.qualityFacts?.status ?? null,
    qualityReasons: run?.quality?.run?.reasons ?? []
  };
}


function report(all) {
  const served = all.filter((r) => r.served);
  const armed = all.filter((r) => r.armed);
  const scoreable = all.filter((r) => r.scoreable);
  const fired = scoreable.filter((r) => r.fired);
  const pct = (n, d) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

  console.log("\n=== screening result ===");
  console.log(`candidates          ${all.length}`);
  console.log(`served a page       ${served.length}  ${pct(served.length, all.length)}`);
  console.log(`accept-all verified ${armed.length}  ${pct(armed.length, served.length)} of served`);
  console.log(`scoreable           ${scoreable.length}  ${pct(scoreable.length, all.length)} of candidates`);
  console.log(`pixel signals       ${fired.length}  ${pct(fired.length, scoreable.length)} of scoreable`);

  const tally = (key, list) => {
    const counts = new Map();
    for (const row of list) counts.set(row[key] ?? "?", (counts.get(row[key] ?? "?") ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join("  ");
  };
  const reasons = new Map();
  for (const row of all.filter((r) => !r.served)) {
    for (const reason of row.qualityReasons) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  console.log(`\nnot served: ${tally("notServedReason", all.filter((r) => !r.served))}`);
  console.log(`  reasons:  ${[...reasons].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join("  ") || "(none)"}`);
  console.log(`not armed:  ${tally("notArmedReason", served.filter((r) => !r.armed))}`);

  // Pixels seen regardless of the consent gate, to separate "the arm could not
  // complete" from "the detector had nothing to find".
  const firedAnywhere = served.filter((r) => r.platforms.length > 0);
  console.log(`\npixels present on served pages (ignoring the consent gate): ${firedAnywhere.length} / ${served.length}`);
  for (const row of firedAnywhere) console.log(`   case ${row.caseNumber}  ${row.platforms.join(",")}`);

  console.log("Screening describes recorded pixel signals. Only independent evidence can establish reference prevalence.");
}

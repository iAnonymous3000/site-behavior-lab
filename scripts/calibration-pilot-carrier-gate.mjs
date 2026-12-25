#!/usr/bin/env node
/**
 * Repository gate: every committed pilot frame must derive from the carrier
 * it names.
 *
 * Run manually with full history and an up-to-date origin/main. The
 * calibration suite checks the file layout in the checkout. This command
 * also reads the carrier commit and re-derives the frame and tasks.
 * A successful run with no frames establishes no carrier provenance.
 */

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasPilotFrame, verifyPilotCarrier } from "./calibration-v4-pilot-carrier-lib.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const calibrationRoot = path.join(repoRoot, "calibration");
const upstreamRef = process.env.CALIBRATION_PILOT_UPSTREAM_REF ?? "origin/main";

const problems = [];
const verified = [];
const studyDirs = existsSync(calibrationRoot)
  ? readdirSync(calibrationRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  : [];

for (const name of studyDirs) {
  const studyDir = path.posix.join("calibration", name);
  try {
    if (!hasPilotFrame({ rootDir: repoRoot, studyDir })) continue;
    const result = verifyPilotCarrier({ rootDir: repoRoot, studyDir, upstreamRef });
    // Say WHICH links exist and what was not established. A directory holding
    // only a frame and one holding a full chain used to print the same line,
    // so a reader could not tell a checked chain from an absent one, and the
    // deliberately unverified parts were reported to nobody.
    const chain = result.chain ?? {};
    const links = ["authorization", "resolvedLabels", "sizing"].filter((name) => chain[name]);
    const caveats = [];
    if (chain.resolvedLabels) {
      caveats.push("label VALUES are attested by the reveal, not re-checked here (no ciphertext is committed)");
    }
    if (chain.authorization) {
      caveats.push("the original records are needed to authenticate each reviewer and check the envelope bytes");
    }
    if (chain.sizing) {
      caveats.push("the sizing arithmetic and its swept pool are not verified here");
    }
    verified.push(
      `${studyDir}: ${result.cases} cases re-derived from ${result.carrier}` +
        (links.length > 0 ? `; chain bound: ${links.join(", ")}` : "; no chain artifacts committed yet") +
        (caveats.length > 0 ? `\n    NOT established here: ${caveats.join("; ")}` : "")
    );
  } catch (error) {
    problems.push(`${studyDir}: ${error.message}`);
  }
}

for (const line of verified) console.log(`pilot carrier ok - ${line}`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`::error::pilot carrier gate: ${problem}`);
  process.exit(1);
}
console.log(
  verified.length > 0
    ? `pilot carrier gate: ${verified.length} committed frame(s) verified`
    : "pilot carrier gate: no committed pilot frames"
);

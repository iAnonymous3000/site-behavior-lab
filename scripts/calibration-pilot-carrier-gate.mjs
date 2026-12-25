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
import { checkCommittedPilot, hasPilotFrame, requireCleanPilotFiles } from "./calibration-v4-pilot-carrier-lib.mjs";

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
    verified.push(checkCommittedPilot({ rootDir: repoRoot, studyDir, upstreamRef }));
  } catch (error) {
    problems.push(`${studyDir}: ${error.message}`);
  }
}

// Also detect a tracked pilot directory removed in full from the working tree.
if (!problems.length) {
  try {
    requireCleanPilotFiles(repoRoot);
  } catch (error) {
    problems.push(error.message);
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

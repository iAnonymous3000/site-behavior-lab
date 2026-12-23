import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import manifest from "../package.json";
import { detectorCalibrationRuntimeDigest, type DetectorCalibrationRuntimeIdentity } from "./detector-calibration";
import { NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";

// Produce matching synthetic studies under the checked-out toolchain. Drift
// tests change one field at a time. No browser or container is launched.
const dockerfile = readFileSync("Dockerfile", "utf8");
const base = /^FROM mcr\.microsoft\.com\/playwright:[^@\s]+@(sha256:[0-9a-f]{64}) AS playwright-base$/m.exec(dockerfile);
const browser = /"Google Chrome for Testing ([0-9.]+)"/.exec(dockerfile);
assert.ok(base && browser, "expected pinned Playwright image and Chromium version");
export const calibrationBaseImage = { line: base[0], digest: base[1] };
export const calibrationNodeVersion = manifest.engines.node;
const browserVersion = browser[1];

export function runtimeIdentity(): DetectorCalibrationRuntimeIdentity {
  const declared = {
    observer: "node-playwright",
    automation: "playwright-chromium",
    nodeVersion: calibrationNodeVersion,
    playwrightVersion: NODE_PLAYWRIGHT_VERSION,
    browserName: "chromium",
    browserVersion,
    operatingSystem: "linux",
    architecture: "x64"
  } as const;
  return { ...declared, runtimeDigest: detectorCalibrationRuntimeDigest(declared) };
}

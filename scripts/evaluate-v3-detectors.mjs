#!/usr/bin/env node
// node scripts/evaluate-v3-detectors.mjs > /tmp/v3-detector-cases.json
// Compile only this exercise and its production dependencies from the checkout.
// No existing build, scan, network access or credentials are needed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const panel = "lib/v3-detector-evaluation.ts";
const sourceSha256 = Object.fromEntries(
  [panel, "lib/v3/probes/keystroke-probe.ts", "lib/v3/probes/beacons.ts"].map((name) => [
    name, createHash("sha256").update(readFileSync(path.join(root, name))).digest("hex")
  ])
);
const scratch = mkdtempSync(path.join(tmpdir(), "sbl-v3-detectors-"));
try {
  const config = path.join(scratch, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: path.join(root, "tsconfig.test.json"),
    compilerOptions: { outDir: scratch, typeRoots: [path.join(root, "node_modules/@types")] },
    include: [path.join(root, panel)]
  }));
  execFileSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", config], {
    cwd: root, stdio: "inherit"
  });
  const output = execFileSync(process.execPath, [path.join(scratch, "lib/v3-detector-evaluation.js")], {
    cwd: root, encoding: "utf8", env: { ...process.env, NODE_PATH: path.join(root, "node_modules") }
  });
  console.log(JSON.stringify({
    use: "Regression checks on known examples. These counts cannot estimate detector error rates on unseen traffic.",
    sourceSha256,
    ...JSON.parse(output)
  }, null, 2));
} finally {
  rmSync(scratch, { force: true, recursive: true });
}

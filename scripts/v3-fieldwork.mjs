#!/usr/bin/env node
// Compile from this checkout into scratch space. No reuse of a stale CLI.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(path.join(tmpdir(), "sbl-fieldwork-build-"));
try {
  process.chdir(root);
  symlinkSync(path.join(root, "node_modules"), path.join(scratch, "node_modules"), "dir");
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "research/v3-fieldwork", "--outDir", scratch], {
    stdio: ["ignore", 2, 2]
  });
  const { runFieldwork } = createRequire(import.meta.url)(path.join(scratch, "research/v3-fieldwork/run.js"));
  await runFieldwork(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { force: true, recursive: true });
}

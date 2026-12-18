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
  const load = createRequire(import.meta.url);
  const compiled = path.join(scratch, "research/v3-fieldwork");
  if (process.argv[2] === "--rehearse-consent") {
    if (process.argv.length !== 3) throw new Error("The offline consent rehearsal accepts no inputs");
    const { rehearseConsent } = load(path.join(compiled, "consent-rehearsal.js"));
    console.log(JSON.stringify(rehearseConsent(), null, 2));
  } else {
    const { runFieldwork } = load(path.join(compiled, "run.js"));
    await runFieldwork(process.argv.slice(2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { force: true, recursive: true });
}

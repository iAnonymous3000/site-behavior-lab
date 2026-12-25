#!/usr/bin/env node
// Compile from this checkout into scratch space. No reuse of a stale CLI.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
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
  if (process.argv[2] === "--controlled-pairs") {
    if (process.argv.length !== 3) throw new Error("The loopback comparison accepts no targets or other inputs");
    process.env.SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX = "1";
    const { controlledPairs } = load(path.join(compiled, "controlled-pairs.js"));
    const sources = ["research/v3-fieldwork/controlled-pairs.ts", "research/v3-fieldwork/loopback.ts"];
    const fixtureSha256 = Object.fromEntries(sources.map(file => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));
    console.log(JSON.stringify({ fixtureSha256, ...await controlledPairs() }, null, 2));
  } else if (process.argv[2] === "--rehearse-consent") {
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

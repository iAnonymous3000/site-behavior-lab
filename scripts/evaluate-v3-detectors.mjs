#!/usr/bin/env node
// node scripts/evaluate-v3-detectors.mjs > /tmp/v3-detector-cases.json
// Compile only this exercise and its production dependencies from the checkout.
// No existing build, scan, network access or credentials are needed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const panel = "lib/v3-detector-evaluation.ts";
const sha256 = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const scratch = mkdtempSync(path.join(tmpdir(), "sbl-v3-detectors-"));
try {
  const config = path.join(scratch, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: path.join(root, "tsconfig.test.json"),
    compilerOptions: { outDir: scratch, typeRoots: [path.join(root, "node_modules/@types")] },
    files: [path.join(root, panel)], include: []
  }));
  execFileSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", config], {
    cwd: root, stdio: "inherit"
  });
  // Capture the CommonJS modules actually loaded, including lazy decoders.
  // Type-only dependencies and unrelated test roots are not runtime inputs.
  const evaluate = `
    const results = require(process.argv[1]).evaluateV3Detectors();
    console.log(JSON.stringify({ results, modules: Object.keys(require.cache) }));
  `;
  const output = execFileSync(process.execPath, ["-e", evaluate, path.join(scratch, panel.replace(/\.ts$/, ".js"))], {
    cwd: root, encoding: "utf8", env: { ...process.env, NODE_PATH: path.join(root, "node_modules") }
  });
  const { results, modules } = JSON.parse(output);
  const base = realpathSync(scratch) + path.sep;
  const sourceSha256 = {};
  const compiledSha256 = {};
  for (const file of modules.filter(name => name.startsWith(base)).sort()) {
    const compiled = file.slice(base.length).split(path.sep).join("/");
    const source = compiled.replace(/\.js$/, ".ts");
    sourceSha256[source] = sha256(path.join(root, source));
    compiledSha256[compiled] = sha256(file);
  }
  if (!sourceSha256[panel]) throw new Error("Detector evaluation module was not recorded.");
  console.log(JSON.stringify({
    use: "Regression checks on known examples. These counts cannot estimate detector error rates on unseen traffic.",
    sourceSha256,
    compiledSha256,
    ...results
  }, null, 2));
} finally {
  rmSync(scratch, { force: true, recursive: true });
}

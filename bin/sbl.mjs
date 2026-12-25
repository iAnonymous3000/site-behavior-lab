#!/usr/bin/env node
// Publish complete builds only. A reader never takes a lock, changes an
// existing generation or shares an output directory with npm test.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, ".sbl-cli");
const ENTRY = "lib/v3/cli/index.js";
const COMPILER = "node_modules/typescript/bin/tsc";

function fingerprint(root, sources) {
  const hash = createHash("sha256");
  function add(name) {
    const bytes = readFileSync(path.join(root, name));
    hash.update(JSON.stringify([name, bytes.length])).update(bytes);
  }
  function tree(subdir) {
    for (const entry of readdirSync(path.join(root, subdir), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const relative = subdir ? subdir + "/" + entry.name : entry.name;
      if (entry.isDirectory()) tree(relative);
      else if (sources && (!/\.(?:ts|json)$/.test(entry.name) || entry.name.endsWith(".test.ts"))) continue;
      else if (entry.isFile()) add(relative);
      else throw Error("The CLI build requires regular files.");
    }
  }
  if (sources) {
    for (const name of ["bin/sbl.mjs", "tsconfig.json", "tsconfig.test.json", "tsconfig.cli.json",
      "tools/adblock-wasm/reproducibility-contract.json", "package.json", "package-lock.json", "node_modules/typescript/package.json", COMPILER]) add(name);
  }
  tree(sources ? "lib" : "");
  return hash.digest("hex");
}

function ready(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const item of entries) {
    const match = /^([a-f0-9]{64})(?:-[a-zA-Z0-9]+)?$/.exec(item.name);
    if (!item.isDirectory() || !match) continue;
    const dir = path.join(directory, item.name);
    const cli = path.join(dir, ENTRY);
    try {
      if (lstatSync(cli).isFile() && fingerprint(dir, false) === match[1]) return cli;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function resolveCli() {
  const input = fingerprint(ROOT, true);
  const directory = path.join(CACHE, input);
  const cached = ready(directory);
  if (cached) return cached;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(path.join(directory, ".building-"));
  try {
    const result = spawnSync(process.execPath, [
      path.join(ROOT, COMPILER), "-p", "tsconfig.cli.json", "--noEmitOnError", "--outDir", staging
    ], { cwd: ROOT, stdio: ["ignore", 2, 2] });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("CLI compilation failed. No new build was published.");
    if (!lstatSync(path.join(staging, ENTRY)).isFile()) throw Error("Missing compiled CLI entrypoint.");
    if (input !== fingerprint(ROOT, true)) throw Error("Sources changed during compilation. Run the command again.");
    const output = fingerprint(staging, false);
    let target = path.join(directory, output);
    try {
      renameSync(staging, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      const winner = ready(directory);
      if (winner) return winner;
      // Keep a damaged generation isolated. Never unlink a sibling's files.
      target += "-" + staging.slice(-6);
      renameSync(staging, target);
    }
    return path.join(target, ENTRY);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// This process owns the CLI browser. Require Chromium's sandbox even if
// the caller inherited a development server's environment. Never relaunch
// without it after a failed start.
process.env.SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX = "1";
const require = createRequire(import.meta.url);
const { runSblCli } = require(resolveCli());

runSblCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });

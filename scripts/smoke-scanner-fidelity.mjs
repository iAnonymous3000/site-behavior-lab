#!/usr/bin/env node
// Opt-in live v3 smoke. Check properties of the instrument on real page
// shapes, never a particular site's counts, consent choices or policy links.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectFidelityAttempts, fidelityCheckpoint, fidelityGate } from "./scanner-fidelity-response.mjs";
import { boundedInteger, censoredFamilyTally, scannerFidelitySitesOf, selectShard } from "./scanner-fidelity-study-lib.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.SCANNER_FIDELITY_BASE_URL?.trim() || "http://127.0.0.1:3000";
const SITES_FILE = process.env.SCANNER_FIDELITY_SITES?.trim() || "public/scanner-fidelity-sites.json";
const OUTPUT_FILE = process.env.SCANNER_FIDELITY_OUTPUT?.trim() || "";
const MODE = process.env.SCANNER_FIDELITY_MODE?.trim() || "single";
const DEVICE = process.env.SCANNER_FIDELITY_DEVICE?.trim() || "desktop";
const EXPECTED_BUILD_COMMIT = process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT?.trim().toLowerCase() || "";
const REPETITIONS = boundedInteger(process.env.SCANNER_FIDELITY_REPETITIONS, 1, {
  min: 1,
  max: 5,
  label: "SCANNER_FIDELITY_REPETITIONS"
});
const SHARD_COUNT = boundedInteger(process.env.SCANNER_FIDELITY_SHARD_COUNT, 1, {
  min: 1,
  max: 32,
  label: "SCANNER_FIDELITY_SHARD_COUNT"
});
const SHARD_INDEX = boundedInteger(process.env.SCANNER_FIDELITY_SHARD_INDEX, 0, {
  min: 0,
  max: SHARD_COUNT - 1,
  label: "SCANNER_FIDELITY_SHARD_INDEX"
});
const MIN_REPEATABLE_TARGETS = boundedInteger(process.env.SCANNER_FIDELITY_MIN_REPEATABLE_TARGETS, 0, {
  min: 0,
  max: 1000,
  label: "SCANNER_FIDELITY_MIN_REPEATABLE_TARGETS"
});
const MODES = new Set(["single", "shields", "gpc"]);
if (!MODES.has(MODE)) {
  throw new Error("SCANNER_FIDELITY_MODE must be single, shields, or gpc.");
}
if (DEVICE !== "desktop" && DEVICE !== "mobile") {
  throw new Error("SCANNER_FIDELITY_DEVICE must be desktop or mobile.");
}

if (!/^[a-f0-9]{40}$/.test(EXPECTED_BUILD_COMMIT)) {
  throw new Error("Set SITE_BEHAVIOR_LAB_BUILD_COMMIT to the full expected scanner commit before scanning.");
}
const base = new URL(BASE);
if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
  throw new Error("SCANNER_FIDELITY_BASE_URL must be an HTTP(S) origin.");
}
const sitesBytes = readFileSync(path.resolve(rootDir, SITES_FILE));
const allSites = scannerFidelitySitesOf(JSON.parse(sitesBytes.toString("utf8")));
const sites = selectShard(allSites, SHARD_INDEX, SHARD_COUNT);
for (const site of sites) {
  if (!URL.canParse(site.url)) throw new Error("Invalid fidelity target URL.");
  const target = new URL(site.url);
  if (target.protocol !== "https:" || target.username || target.password || /[?#]/.test(site.url)) {
    throw new Error("Use public HTTPS targets without credentials, query strings or fragments.");
  }
  site.url = target.href;
}
if (!sites.length || new Set(sites.map(({ url }) => url)).size !== sites.length) {
  throw new Error("The selected shard must contain distinct targets.");
}
if (MIN_REPEATABLE_TARGETS > sites.length || (MIN_REPEATABLE_TARGETS && REPETITIONS < 2)) {
  throw new Error("The repeatable target threshold is impossible with this shard and repetition count.");
}
const output = OUTPUT_FILE && path.resolve(OUTPUT_FILE);
if (output) {
  const publicDir = realpathSync(path.join(rootDir, "public"));
  const directory = realpathSync(path.dirname(output));
  if (directory === publicDir || directory.startsWith(`${publicDir}${path.sep}`)) {
    throw new Error("Scanner fidelity diagnostics must stay outside public/.");
  }
  if (existsSync(output)) throw new Error("Scanner fidelity diagnostics need a new file.");
}

if (process.env.SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY !== "1") {
  execFileSync(process.execPath, [path.join(rootDir, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.schema.json"], {
    cwd: rootDir, stdio: "inherit"
  });
}
const { checkFidelityScannerV3, scanFidelityV3 } = createRequire(import.meta.url)(path.join(rootDir, "dist", "schema", "lib", "scanner-fidelity-v3.js"));
console.log(
  `Scanner fidelity v3: ${sites.length}/${allSites.length} targets, shard ${SHARD_INDEX + 1}/${SHARD_COUNT}, ` +
  `${REPETITIONS} repetition(s), mode=${MODE}, device=${DEVICE}, via ${base.origin}`
);
const attempts = [];
const save = output ? fidelityCheckpoint(output) : null;
const diagnostics = {
  kind: "scanner-fidelity-v3", startedAt: new Date().toISOString(),
  origin: base.origin, expectedBuildCommit: EXPECTED_BUILD_COMMIT,
  sitesFileDigest: createHash("sha256").update(sitesBytes).digest("hex"),
  shardIndex: SHARD_INDEX, shardCount: SHARD_COUNT, selectedTargets: sites.length,
  mode: MODE, device: DEVICE, repetitions: REPETITIONS, attempts
};
const checkpoint = () => save?.({ ...diagnostics, incomplete: true, completedAt: null, gate: null });
checkpoint();
await checkFidelityScannerV3(base.origin, EXPECTED_BUILD_COMMIT);
await collectFidelityAttempts(sites, REPETITIONS, site => scanFidelityV3({
  origin: base.origin, url: site.url, mode: MODE, device: DEVICE, expectedBuildCommit: EXPECTED_BUILD_COMMIT
}), record => {
  attempts.push(record);
  checkpoint();
  console.log(`${record.outcome} target ${Math.ceil(attempts.length / REPETITIONS)} repetition ${record.repetition}`);
});

const gate = fidelityGate(attempts, sites.length, REPETITIONS, MIN_REPEATABLE_TARGETS);
console.log(`${gate.answeredTargets}/${sites.length} targets answered, ${gate.repeatableTargets} eligible for repeats`);
for (const [family, count] of censoredFamilyTally({ attempts })) {
  console.log(`${count}/${gate.answeredRuns} reports with partial or unavailable ${family}`);
}
if (save) {
  save({ ...diagnostics, incomplete: false, completedAt: new Date().toISOString(), gate });
  console.log("Wrote private diagnostics.");
}
for (const reason of gate.reasons) console.error(`GATE FAIL ${reason}`);
console.log(`Scanner fidelity ${gate.outcome}`);
if (gate.outcome === "fail") process.exitCode = 1;

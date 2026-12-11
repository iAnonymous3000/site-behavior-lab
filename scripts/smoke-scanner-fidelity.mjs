#!/usr/bin/env node
// Opt-in live v3 smoke. Check properties of the instrument on real page
// shapes, never a particular site's counts, consent choices or policy links.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attemptRecord, attemptScanRequest, fidelityGate } from "./scanner-fidelity-response.mjs";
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
const MODES = new Set(["single", "shields", "gpc", "consent"]);
if (!MODES.has(MODE)) {
  throw new Error("SCANNER_FIDELITY_MODE must be single, shields, gpc, or consent.");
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
const { scanFidelityV3 } = createRequire(import.meta.url)(path.join(rootDir, "dist", "schema", "lib", "scanner-fidelity-v3.js"));
console.log(
  `Scanner fidelity v3: ${sites.length}/${allSites.length} targets, shard ${SHARD_INDEX + 1}/${SHARD_COUNT}, ` +
  `${REPETITIONS} repetition(s), mode=${MODE}, device=${DEVICE}, via ${base.origin}`
);
const attempts = [];
const startedAt = new Date().toISOString();
for (const site of sites) {
  for (let repetition = 1; repetition <= REPETITIONS; repetition++) {
    const result = await attemptScanRequest(() => scanFidelityV3({
      origin: base.origin, url: site.url, mode: MODE, device: DEVICE, expectedBuildCommit: EXPECTED_BUILD_COMMIT
    }));
    const record = attemptRecord(site, repetition, result);
    attempts.push(record);
    console.log(`${record.outcome} ${site.url} repetition ${repetition} ${record.reason ?? ""}`);
  }
}

const gate = fidelityGate(attempts, sites.length, REPETITIONS, MIN_REPEATABLE_TARGETS);
console.log(`${gate.answeredTargets}/${sites.length} targets answered, ${gate.repeatableTargets} eligible for repeats`);
for (const [family, count] of censoredFamilyTally({ attempts })) {
  console.log(`${count}/${gate.answeredRuns} reports with partial or unavailable ${family}`);
}
if (output) {
  const diagnostics = {
    kind: "scanner-fidelity-v3",
    startedAt, completedAt: new Date().toISOString(),
    origin: base.origin, expectedBuildCommit: EXPECTED_BUILD_COMMIT,
    sitesFileDigest: createHash("sha256").update(sitesBytes).digest("hex"),
    shardIndex: SHARD_INDEX, shardCount: SHARD_COUNT, selectedTargets: sites.length,
    mode: MODE, device: DEVICE, repetitions: REPETITIONS, attempts, gate
  };
  writeFileSync(output, `${JSON.stringify(diagnostics, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(`Wrote private diagnostics to ${output}`);
}
for (const reason of gate.reasons) console.error(`GATE FAIL ${reason}`);
console.log(`Scanner fidelity ${gate.outcome}`);
if (gate.outcome === "fail") process.exitCode = 1;

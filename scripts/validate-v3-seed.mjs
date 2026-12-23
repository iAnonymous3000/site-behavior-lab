// Runs offline in the publisher job. Only verified report bytes are inputs
// to the index. Never copy a downloaded manifest, snapshot or aggregate.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { assertObservationOnlySeed, buildCorpusSnapshotV3, curatedSelection, parseArgs, resolveTargets } from "./seed-v3-corpus.mjs";

const require = createRequire(import.meta.url);
const { parseStrictJson } = require("../.unit-test-dist/lib/strict-json.js");
const { validateScanReportV3 } = require("../.unit-test-dist/lib/v3/schema.js");
const { reportIssuesAfterSchemaV3 } = require("../.unit-test-dist/lib/v3/summary-evidence.js");
const { SCANNER_V3_VERSION } = require("../.unit-test-dist/lib/v3/scanner/version.js");
const { qualifyPageSubjectV3 } = require("../.unit-test-dist/lib/v3/page-subject.js");
const { assertNoUnredactedSecretsV3, reportV3Digest, serializePublicSeedReportV3 } = require("../.unit-test-dist/lib/v3/redaction.js");
const { reportBlobKeyV3 } = require("../.unit-test-dist/lib/v3/storage/blob-store.js");
const { openNodeSqliteReportIndex, entityFootprintRowsV3 } = require("../.unit-test-dist/lib/v3/storage/report-index.js");

function readRegular(file, limit) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error("Expected a bounded, regular seed file.");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
}

export async function validateSeedBundle(srcDir, targets) {
  if (!/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? "")) throw new Error("Expected the publisher's source revision.");
  if (!lstatSync(srcDir).isDirectory() || !lstatSync(path.join(srcDir, "reports")).isDirectory()) {
    throw new Error("Invalid seed directory.");
  }
  const input = parseStrictJson(readRegular(path.join(srcDir, "manifest.json"), 1024 * 1024));
  if (input?.schemaVersion !== 1 || !Array.isArray(input.reports) || !input.reports.length || input.reports.length > 50) {
    throw new Error("Invalid v3 seed manifest.");
  }
  const { store: memIndex, close } = await openNodeSqliteReportIndex(":memory:");
  const generatedAt = new Date().toISOString();
  const reports = [];
  const files = new Map();
  const entries = [];
  let totalBytes = 0;
  try {
    for (const entry of input.reports) {
      const id = entry?.reportId;
      if (typeof id !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(id) || files.has(id) || entry.file !== `reports/${id}.json`) {
        throw new Error("Invalid or duplicate report in manifest.");
      }
      const raw = readRegular(path.join(srcDir, entry.file), 25 * 1024 * 1024 - totalBytes);
      const bytes = Buffer.byteLength(raw, "utf8");
      totalBytes += bytes;
      if (totalBytes > 25 * 1024 * 1024) throw new Error("v3 seed bundle exceeds 25 MiB cap.");
      const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
      if (sha256 !== entry.sha256 || bytes !== entry.bytes) throw new Error("Seed byte count or SHA-256 mismatch.");
      const report = parseStrictJson(raw);
      if (validateScanReportV3(report).length || reportIssuesAfterSchemaV3(report).length) {
        throw new Error("Seed schema or derived evidence mismatch.");
      }
      assertObservationOnlySeed(report);
      for (const arm of [report.leadArm, ...report.comparisonArms]) {
        if (qualifyPageSubjectV3(arm, SCANNER_V3_VERSION).loadOutcome !== arm.loadOutcome) {
          throw new Error("Recorded page outcome is unsupported by the captured response.");
        }
      }
      if (report.provenance.buildCommit !== process.env.GITHUB_SHA ||
          report.provenance.scannerVersion !== SCANNER_V3_VERSION ||
          report.reportId !== id || report.leadArm.loadOutcome !== "ok") {
        throw new Error("Seed report does not match this producer, manifest or page outcome.");
      }
      assertNoUnredactedSecretsV3(report);
      if (serializePublicSeedReportV3(report).serialized !== raw) throw new Error("Report does not match the public projection.");
      const { canonicalDomain, scannedAt } = report;
      const { entityCount, beaconCount } = memIndex.expectedChildRowCounts(report);
      const reportDigest = reportV3Digest(report);
      if (entry.reportDigest !== reportDigest || entry.entityCount !== entityCount || entry.beaconCount !== beaconCount ||
          entry.canonicalDomain !== canonicalDomain || entry.scannedAt !== scannedAt) {
        throw new Error("Manifest metadata does not agree with the report.");
      }
      await memIndex.indexReport(report, { r2Key: reportBlobKeyV3(id), visibility: "corpus" });
      reports.push(report);
      files.set(id, raw);
      entries.push({ reportId: id, canonicalDomain, scannedAt, file: entry.file, sha256, bytes, reportDigest, entityCount, beaconCount });
    }
    const snapshot = await buildCorpusSnapshotV3(memIndex, reports, generatedAt, entityFootprintRowsV3);
    const snapshotRaw = JSON.stringify(snapshot);
    if (Buffer.byteLength(snapshotRaw, "utf8") > 1024 * 1024) throw new Error("corpus-snapshot.json exceeds 1 MiB cap.");
    const manifest = { schemaVersion: 1, generatedAt, reports: entries };
    if (targets) manifest.selection = curatedSelection(targets, reports);
    return { manifest, snapshotRaw, files };
  } finally {
    close();
  }
}

async function main() {
  const targets = await resolveTargets(parseArgs(["--public-seed", "--limit", process.env.SEED_LIMIT]));
  const { manifest, snapshotRaw, files } = await validateSeedBundle(path.join(process.env.RUNNER_TEMP, "v3-seed"), targets);
  const destDir = path.resolve("public", "v3");
  const destReports = path.join(destDir, "reports");
  rmSync(destReports, { recursive: true, force: true });
  mkdirSync(destReports, { recursive: true });
  for (const [id, raw] of files) writeFileSync(path.join(destReports, `${id}.json`), raw);
  writeFileSync(path.join(destDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(path.join(destDir, "corpus-snapshot.json"), snapshotRaw);
  const omissions = manifest.selection.omitted.map(entry => entry.host).join(", ");
  const selection = `Published ${files.size} of ${targets.length} attempted homepages.` +
    (omissions ? ` No publishable report for ${omissions}.` : "");
  writeFileSync(path.join(process.env.RUNNER_TEMP, "seed-summary.txt"), selection + "\n");
  console.log(`Verified ${files.size} reports and rebuilt the public corpus.`);
}

if (import.meta.main) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

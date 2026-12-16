import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import { hydrateV3SeedCorpus, loadServableReportV3 } from "./v3/runtime/store-context";
import {
  createFsBlobStoreV3, createLayeredBlobStoreV3, createReadOnlySeedBlobStoreV3,
  reportBlobKeyV3, reportDigestBlobKeyV3, SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
  seedManifestWatermarkBlobKeyV3, writeSharedSeedWatermarkV3, type BlobStoreV3
} from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

const generation = "2026-11-27T00:00:00.000Z";
const newer = "2026-11-28T00:00:00.000Z";

async function fixture(t: TestContext) {
  const seedDir = await mkdtemp(path.join(tmpdir(), "sbl-seed-freshness-"));
  const primary = createFsBlobStoreV3(path.join(seedDir, "primary"));
  const { store: reportIndex, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(async () => {
    close();
    await rm(seedDir, { recursive: true, force: true });
  });
  const { report, serialized } = serializePublicSeedReportV3(makeSyntheticReportV3());
  const { reportId, scannedAt, canonicalDomain } = report;
  const file = `reports/${reportId}.json`;
  const sha256 = createHash("sha256").update(serialized).digest("hex");
  await mkdir(path.join(seedDir, "reports"));
  await writeFile(path.join(seedDir, file), serialized);
  await writeFile(path.join(seedDir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, generatedAt: generation, reports: [{ reportId, scannedAt, canonicalDomain, file, sha256 }]
  }));
  const read = (blobStore: BlobStoreV3 = primary, id = reportId) =>
    loadServableReportV3({ seedDir, reportIndex, blobStore }, id);
  return { seedDir, primary, reportIndex, report, reportId, read };
}

for (const indexed of [true, false]) {
  test(`a retired seed stays unavailable through missing shared reads and recovery (indexed=${indexed})`, async (t) => {
    const { primary, reportIndex, report, reportId, read } = await fixture(t);
    if (indexed) await reportIndex.indexReport(report, { visibility: "corpus", r2Key: reportBlobKeyV3(reportId) });
    assert.equal((await read())?.report.reportId, reportId, "a local store with no shared generation is valid");
    assert.ok(await writeSharedSeedWatermarkV3(primary, generation, [reportId]));
    assert.ok(await writeSharedSeedWatermarkV3(primary, newer, []));
    // A paused older writer updates only the legacy key. The immutable generation still wins.
    await primary.putJson(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, JSON.stringify({
      schemaVersion: 1, effectiveAt: generation, manifestReportIds: [reportId]
    }));
    assert.equal(await read(), null);
    const key = seedManifestWatermarkBlobKeyV3(newer, []);
    const unavailable = async () => { throw new Error("metadata read timed out"); };
    const failures: BlobStoreV3[] = [
      { ...primary, listKeys: unavailable, getJson: unavailable },
      { ...primary, listKeys: unavailable },
      { ...primary, listKeys: async () => ({ keys: [key], cursor: "more" }) },
      { ...primary, getJson: (k) => k === key ? unavailable() : primary.getJson(k) },
      { ...primary, getJson: (k) => k === key ? Promise.resolve(null) : primary.getJson(k) },
      { ...primary, getJson: (k) => k === key ? Promise.resolve("{broken") : primary.getJson(k) }
    ];
    for (const failure of failures) await assert.rejects(read(failure), { status: 503 });
    assert.equal(await read(), null, "after recovery the retirement still applies");
  });
}

test("a legacy metadata outage cannot undo a newer same-ID correction or block independent reports", async (t) => {
  const { reportIndex, report, reportId, read, primary } = await fixture(t);
  await reportIndex.indexReport(report, { visibility: "corpus", r2Key: reportBlobKeyV3(reportId) });
  const corrected = serializePublicSeedReportV3({ ...report, finalUrl: "https://shop.example/corrected" });
  const digest = storedReportV3Digest(corrected.report);
  await primary.putJson(reportDigestBlobKeyV3(reportId, digest), corrected.serialized);
  await primary.putJson(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, JSON.stringify({
    schemaVersion: 1, effectiveAt: newer, manifestReportIds: [reportId], manifestReportDigests: { [reportId]: digest }
  }));
  assert.equal((await read())?.report.finalUrl, corrected.report.finalUrl);
  const failing = {
    ...primary,
    async getJson(key: string) {
      if (key === SEED_MANIFEST_WATERMARK_BLOB_KEY_V3) throw new Error("legacy metadata unavailable");
      return primary.getJson(key);
    }
  };
  await assert.rejects(read(failing), { status: 503 });
  const otherId = "20261126-22223333444455556666777788889999";
  const other = serializePublicSeedReportV3(makeSyntheticReportV3({ reportId: otherId }));
  const r2Key = reportBlobKeyV3(otherId);
  await primary.putJson(r2Key, other.serialized);
  await reportIndex.indexReport(other.report, { visibility: "corpus", r2Key });
  assert.equal((await read(failing, otherId))?.report.reportId, otherId);
  assert.equal((await read())?.report.finalUrl, corrected.report.finalUrl);
});

test("failed freshness checks block the layered fallback and stale cold hydration", async (t) => {
  const { seedDir, primary, reportIndex, reportId, read } = await fixture(t);
  const fail = async () => { throw new Error("metadata unavailable"); };
  const layered = createLayeredBlobStoreV3(primary, createReadOnlySeedBlobStoreV3(seedDir), {
    shouldSuppressFallback: fail
  });
  await assert.rejects(layered.getJson(reportBlobKeyV3(reportId)), /metadata unavailable/);
  const check = t.mock.method(reportIndex, "getSeedManifestWatermark", fail);
  await assert.rejects(read(), { status: 503 });
  check.mock.restore();
  const result = await hydrateV3SeedCorpus(reportIndex, seedDir, { ...primary, listKeys: fail });
  assert.equal(result.rejected, 1);
  assert.equal(await reportIndex.getReportMeta(reportId), null);
  assert.equal(await primary.getJson(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3), null);
  assert.equal((await hydrateV3SeedCorpus(reportIndex, seedDir, primary)).hydrated, 1);
});

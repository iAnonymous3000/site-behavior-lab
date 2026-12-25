import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { currentSeedGenerationV3 } from "./v3/runtime/seed-freshness";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import {
  getV3RuntimeContext,
  hydrateV3SeedCorpus,
  loadServableReportV3,
  resetV3RuntimeContextForTests
} from "./v3/runtime/store-context";
import {
  createFsBlobStoreV3, createLayeredBlobStoreV3, createReadOnlySeedBlobStoreV3,
  reportBlobKeyV3, reportDigestBlobKeyV3, SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
  readSharedSeedWatermarkV3, seedManifestWatermarkBlobKeyV3, writeSharedSeedWatermarkV3, type BlobStoreV3
} from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

const generation = "2026-11-27T00:00:00.000Z";
const newer = "2026-11-28T00:00:00.000Z";

test("arrivals during a lookup share a fresh subsequent read, including across a withdrawal", async () => {
  const held = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  const old = JSON.stringify({ schemaVersion: 1, effectiveAt: generation, manifestReportIds: ["20261127-0123456789abcdef"] });
  const withdrawn = JSON.stringify({ schemaVersion: 1, effectiveAt: newer, manifestReportIds: [] });
  let reads = 0;
  const store = { async getJson() {
    if (++reads === 1) {
      started.resolve();
      return held.promise;
    }
    if (reads === 3) throw new Error("unavailable");
    return withdrawn;
  } };
  const before = currentSeedGenerationV3(store);
  await started.promise;
  const first = currentSeedGenerationV3(store);
  assert.notEqual(first, before);
  await new Promise<void>(resolve => setImmediate(resolve));
  const later = currentSeedGenerationV3(store);
  assert.equal(first, later);
  held.resolve(old);
  assert.equal((await before)?.effectiveAt, generation);
  assert.deepEqual((await later)?.manifestReportIds, []);
  assert.equal(reads, 2);
  await assert.rejects(currentSeedGenerationV3(store), /unavailable/);
  assert.equal((await currentSeedGenerationV3(store))?.effectiveAt, newer);
  assert.equal(reads, 4);
});

test("a stalled seed read does not prevent a fresh lookup and cannot replace its result", async () => {
  const held = Promise.withResolvers<null>();
  const started = Promise.withResolvers<void>();
  let reads = 0;
  const store = { async getJson() {
    if (++reads === 1) {
      started.resolve();
      return held.promise;
    }
    return JSON.stringify({ schemaVersion: 1, effectiveAt: newer, manifestReportIds: [] });
  } };
  const first = currentSeedGenerationV3(store);
  await started.promise;
  assert.equal((await currentSeedGenerationV3(store))?.effectiveAt, newer);
  held.resolve(null);
  assert.equal(await first, null);
  assert.equal((await currentSeedGenerationV3(store))?.effectiveAt, newer);
  assert.equal(reads, 3);
});

test("seed freshness crosses 5,000 generations, including ties and a stale compatibility pointer", async () => {
  const base = Date.parse(generation);
  const objects = new Map<string, string>();
  const add = (offset: number, ids: string[]) => {
    const effectiveAt = new Date(base + offset).toISOString();
    const key = seedManifestWatermarkBlobKeyV3(effectiveAt, ids);
    objects.set(key, JSON.stringify({ schemaVersion: 1, effectiveAt, manifestReportIds: ids }));
    return key;
  };
  for (let n = 0; n < 5_001; n++) add(n, []);
  const keys = [...objects.keys()].sort();
  const bounds: (string | undefined)[] = [];
  const store: Pick<BlobStoreV3, "getJson" | "listKeys"> = {
    getJson: async key => objects.get(key) ?? null,
    listKeys: async (prefix, { startAfter, limit = 1_000, cursor } = {}) => {
      bounds.push(startAfter);
      const matching = keys.filter(k => k.startsWith(prefix) && k > (cursor ?? startAfter ?? ""));
      const page = matching.slice(0, limit);
      return { keys: page, cursor: page.length < matching.length ? page.at(-1) : undefined };
    }
  };
  const latest = () => readSharedSeedWatermarkV3(store, { requireComplete: true });
  const expected = new Date(base + 5_000).toISOString();
  assert.equal((await latest())?.effectiveAt, expected);
  assert.equal(bounds.length, 6);
  bounds.length = 0;
  objects.set(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, objects.get(keys[4_999])!);
  assert.equal((await latest())?.effectiveAt, expected);
  assert.equal(bounds.length, 1);
  assert.ok(bounds[0] && bounds[0] < keys[4_999] && bounds[0] > keys[4_998]);
  objects.set(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, objects.get(keys.at(-1)!)!);
  keys.push(add(5_000, ["20261127-0123456789abcdef"]));
  keys.sort();
  assert.deepEqual(await latest(), JSON.parse(objects.get(keys.at(-1)!)!));
  objects.delete(keys.at(-1)!);
  await assert.rejects(latest, /could not be verified/);
});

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
  test(`a shared correction must verify before serving and keeps the indexed deadline (indexed=${indexed})`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(newer) });
    const { seedDir, report, reportId } = await fixture(t);
    const ctx = await getV3RuntimeContext({
      SITE_BEHAVIOR_LAB_V3_DATA_DIR: path.join(seedDir, "runtime"),
      SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir,
      SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem"
    });
    try {
      assert.equal(await ctx.ensureSeedCorpus?.(), null);
      const r2Key = reportBlobKeyV3(reportId);
      const expiresAt = "2026-11-28T01:00:00.000Z";
      if (indexed) await ctx.reportIndex.indexReport(report, { visibility: "corpus", r2Key, expiresAt });
      else await ctx.reportIndex.deleteReportRows(reportId);
      const read = () => loadServableReportV3(ctx, reportId);
      assert.equal((await read())?.report.finalUrl, report.finalUrl);

      const replacement = serializePublicSeedReportV3({ ...report, finalUrl: "https://shop.example/replacement" });
      const digest = storedReportV3Digest(replacement.report);
      const key = reportDigestBlobKeyV3(reportId, digest);
      assert.ok(await writeSharedSeedWatermarkV3(ctx.blobStore, newer, [reportId], { [reportId]: digest }));
      assert.equal(await ctx.blobStore.getJson(r2Key), null, "the layered store must suppress the superseded file");
      assert.equal(await read(), null, "missing corrected bytes cannot revive the old seed");
      const legacyDigestKey = reportDigestBlobKeyV3(reportId, digest, "v3/reports/");
      await ctx.blobStore.putJson(legacyDigestKey, replacement.serialized);
      assert.equal((await read())?.report.finalUrl, replacement.report.finalUrl, "read previous digest locations during rollout");
      // A mismatched permanent object must not be hidden by a valid legacy copy.
      await ctx.blobStore.putJson(key, JSON.stringify(report));
      await assert.rejects(read(), /integrity mismatch against newer shared watermark/);
      await ctx.blobStore.putJson(key, replacement.serialized);
      await ctx.blobStore.delete(legacyDigestKey);
      const current = await read();
      assert.equal(current?.report.finalUrl, replacement.report.finalUrl);
      assert.equal(current?.expiresAt, indexed ? expiresAt : null);
      if (indexed) assert.equal(await loadServableReportV3(ctx, reportId, Date.parse(expiresAt)), null);
    } finally {
      await resetV3RuntimeContextForTests();
    }
  });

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
  const correctedKey = reportDigestBlobKeyV3(reportId, digest);
  await reportIndex.indexReport(corrected.report, { visibility: "corpus", r2Key: correctedKey });
  const withMissingCorrection = (get: () => Promise<null>): BlobStoreV3 => ({
    ...primary,
    getJson: key => key === correctedKey ? get() : primary.getJson(key)
  });
  await assert.rejects(read(withMissingCorrection(async () => { throw new Error("report unavailable"); })), /report unavailable/);
  assert.equal(await read(withMissingCorrection(async () => null)), null);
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

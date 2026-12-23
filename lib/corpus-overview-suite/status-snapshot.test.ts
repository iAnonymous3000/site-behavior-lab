import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadStatusSnapshot, loadV3CorpusStatus } from "../status-snapshot-server";
import { archiveStatus, corpusFreshnessCounts, readStatusManifestV3, readStatusSnapshot, verifyStatusSource } from "../status-snapshot";
import { PUBLIC_STATUS_MAX_CORPUS_AGE_MS } from "../public-status";
import type { V3SeedManifestV3 } from "../v3/storage/blob-store";

const manifestBytes = readFileSync("public/v3/manifest.json");
const manifest: V3SeedManifestV3 = JSON.parse(manifestBytes.toString("utf8"));
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("published status derives its counts and installed inputs from committed evidence", async () => {
  const snapshot = await loadStatusSnapshot();
  assert.equal("scanRankingSentence" in snapshot, false);
  const lists = JSON.parse(readFileSync("lib/adblock-wasm/brave-default-filters.meta.json", "utf8"));
  const stats = JSON.parse(readFileSync("public/corpus-stats.json", "utf8"));
  assert.equal(snapshot.filterFetchedAt, lists.fetchedAt);
  assert.equal(snapshot.filterManifestDigest, lists.manifestDigest);
  assert.equal(snapshot.filterSourceCount, lists.sourceCount);
  assert.equal(snapshot.aggregateCohortId, stats.primaryCohortId);
  assert.equal(snapshot.siteCount, stats.sampleSize);
  // The date /status prints for the aggregate cohort is the one the artifact
  // records for that cohort. A keyless ({label}-generalized) row that the
  // builder never records could otherwise date the cohort by itself. This
  // also ties the snapshot to the builder's other population rules
  // (runInCorpusDistributionPopulation against entryEligibleForCorpusRollups),
  // so a future divergence there turns this red too, which is intended.
  const primaryCohort = stats.cohorts.find((cohort: { id: string }) => cohort.id === stats.primaryCohortId);
  assert.equal(snapshot.latestAggregateEvidence, primaryCohort?.latestRunAt ?? null);
  assert.equal(snapshot.aggregateSiteDates.length, snapshot.siteCount);
  assert.equal(archiveStatus(snapshot, Date.parse(snapshot.latestEligibleEvidence!)), "archived");
  assert.ok(snapshot.v1ReportCount + snapshot.v2ReportCount > 0);
  const bySite = new Map<string, string>();
  for (const { file } of manifest.reports) {
    const { canonicalDomain, scannedAt } = JSON.parse(readFileSync(path.join("public/v3", file), "utf8"));
    if (!bySite.has(canonicalDomain) || Date.parse(scannedAt) > Date.parse(bySite.get(canonicalDomain)!)) {
      bySite.set(canonicalDomain, scannedAt);
    }
  }
  const siteDates = [...bySite.values()].sort();
  assert.deepEqual(snapshot.v3Corpus, {
    siteCount: bySite.size, reportCount: manifest.reports.length,
    oldestScannedAt: siteDates[0], latestScannedAt: siteDates.at(-1), siteDates,
    manifestSha256: digest(manifestBytes)
  });
  assert.deepEqual(readStatusSnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot);

  for (const change of [
    { schemaVersion: 2 }, { siteCount: -1 }, { siteCount: snapshot.siteCount + 1 },
    { sourceRevision: "latest" }, { filterManifestDigest: "unverified" },
    { categoryCohortCount: null }, { newerEligibleOutsideAggregate: "yes" },
    { aggregateSiteDates: [null] }, { v3Corpus: undefined },
    ...[{ siteCount: 0 }, { reportCount: 0 }, { siteDates: [] }, { latestScannedAt: "invalid" },
      { oldestScannedAt: null }, { manifestSha256: "unknown" }].map((change) => ({ v3Corpus: { ...snapshot.v3Corpus, ...change } }))
  ]) assert.throws(() => readStatusSnapshot({ ...snapshot, ...change }));
  for (const absent of [null, [], {}, "offline"]) assert.throws(() => readStatusSnapshot(absent));

  const sourceRevision = "a".repeat(40);
  const published = { ...snapshot, sourceRevision };
  verifyStatusSource(published, sourceRevision, manifestBytes);
  assert.throws(() => verifyStatusSource(published, "b".repeat(40), manifestBytes), /Status source mismatch/);
  assert.throws(() => verifyStatusSource({ ...published, sourceRevision: null }, null, manifestBytes), /Status source mismatch/);
  assert.throws(() => verifyStatusSource(published, sourceRevision), /Missing v3 manifest/);
  // Even equivalent JSON is a different published artifact.
  assert.throws(() => verifyStatusSource(published, sourceRevision, Buffer.concat([manifestBytes, Buffer.from(" ")])), /disagree/);
  // Shape, order, counts and digest still match. Recomputing the dates must expose the substitution.
  const dates = siteDates.map((date) => new Date(Date.parse(date) + 10_000).toISOString());
  const forged = readStatusSnapshot({ ...published, v3Corpus: {
    ...snapshot.v3Corpus, siteDates: dates, oldestScannedAt: dates[0], latestScannedAt: dates.at(-1)
  } });
  assert.throws(() => verifyStatusSource(forged, sourceRevision, manifestBytes), /disagree/);
  const unavailable = readStatusSnapshot({ ...published, v3Corpus: null });
  verifyStatusSource(unavailable, sourceRevision);
  assert.equal(unavailable.v3Corpus, null);
  assert.equal(unavailable.latestAggregateEvidence, primaryCohort?.latestRunAt ?? null);
});

test("archive status checks the cohort dates without expiring historical visits", () => {
  const older = "2026-02-14T10:00:00.000Z";
  const newest = "2026-03-15T10:00:00.000Z";
  const later = "2026-03-18T10:00:00.000Z";
  const now = Date.parse(newest) + 100 * PUBLIC_STATUS_MAX_CORPUS_AGE_MS;
  const cohort = {
    siteCount: 2, aggregateSiteDates: [newest, older],
    latestAggregateEvidence: newest, latestEligibleEvidence: newest, newerEligibleOutsideAggregate: false
  };
  assert.equal(archiveStatus(cohort, Date.parse(newest)), "archived");
  assert.equal(archiveStatus(cohort, now), "archived");
  assert.equal(archiveStatus({ ...cohort, latestEligibleEvidence: later, newerEligibleOutsideAggregate: true }, now), "archived");
  for (const time of [null, NaN, Date.parse(older)]) assert.equal(archiveStatus(cohort, time), "unknown");
  for (const change of [
    { siteCount: 0, aggregateSiteDates: [] }, { siteCount: 1 },
    { aggregateSiteDates: [newest, "2026-02-30T10:00:00.000Z"] }, { aggregateSiteDates: [later, older] },
    { latestAggregateEvidence: null }, { latestEligibleEvidence: null }, { latestEligibleEvidence: older },
    { latestEligibleEvidence: later }, { newerEligibleOutsideAggregate: true }
  ]) assert.equal(archiveStatus({ ...cohort, ...change }, now), "unknown");
});

test("v3 counts repeat visits once per site and never substitutes the publication date", () => {
  const older = "2026-03-01T00:00:00.000Z";
  const old = "2026-03-03T00:00:00.000Z";
  const now = "2026-03-20T00:00:00.000Z";
  function row(i: number, canonicalDomain: string, scannedAt: string) {
    const reportId = `${scannedAt.slice(0, 10).replaceAll("-", "")}-${i.toString().repeat(32)}`;
    return { ...manifest.reports[0], reportId, canonicalDomain, scannedAt, file: `reports/${reportId}.json` };
  }
  const reports = [row(1, "a.test", now), row(2, "a.test", older), row(3, "b.test", old), row(4, "c.test", old)];
  const encode = (entries: unknown[]) => Buffer.from(JSON.stringify({ schemaVersion: 1, generatedAt: "2099-10-10T00:00:00.000Z", reports: entries }));
  for (const rows of [reports, [...reports].reverse()]) {
    const bytes = encode(rows);
    const { summary } = readStatusManifestV3(bytes);
    assert.deepEqual(summary, { reportCount: 4, siteCount: 3, siteDates: [old, old, now],
      oldestScannedAt: old, latestScannedAt: now, manifestSha256: digest(bytes) });
    assert.deepEqual(corpusFreshnessCounts(summary.siteDates, Date.parse(now)), { current: 1, stale: 2, unknown: 0 });
    assert.deepEqual(corpusFreshnessCounts(summary.siteDates, null), { current: 0, stale: 0, unknown: 3 });
  }
  for (const invalid of [[], [...reports, reports[0]], [reports[0], null],
    [{ ...reports[0], scannedAt: "2026-02-30T12:00:00.000Z" }], [{ ...reports[0], canonicalDomain: "A.test" }],
    [{ ...reports[0], file: "../unexpected.json" }]]) {
    assert.throws(() => readStatusManifestV3(encode(invalid)));
  }
  assert.throws(() => readStatusManifestV3(Buffer.from('{"schemaVersion":1,"reports":[],"reports":[]}')), /duplicate-key/);
});

test("an unverified v3 report invalidates the population instead of silently shrinking it", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "status-v3-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "reports"));
  const [first, other] = [...manifest.reports].sort((a, b) => a.bytes! - b.bytes!);
  const publish = (rows: unknown[]) => writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ ...manifest, reports: rows }));
  assert.equal(await loadV3CorpusStatus(root), null);
  publish([first, other]);
  writeFileSync(path.join(root, first.file), readFileSync(path.join("public/v3", first.file)));
  assert.equal(await loadV3CorpusStatus(root), null);
  writeFileSync(path.join(root, other.file), readFileSync(path.join("public/v3", other.file)));
  assert.equal((await loadV3CorpusStatus(root))?.reportCount, 2);
  for (const change of [{ canonicalDomain: "unrelated.test" }, { scannedAt: "2020-01-01T00:00:00.000Z" },
    { reportDigest: "0".repeat(64) }, { bytes: 1 }, { sha256: "0".repeat(64) }]) {
    publish([first, { ...other, ...change }]);
    assert.equal(await loadV3CorpusStatus(root), null);
  }
  // Insert one duplicate at the root. A last-key-wins parser would still
  // see the manifest's date, so only strict duplicate detection can reject it.
  const original = readFileSync(path.join("public/v3", other.file), "utf8").trimStart();
  assert.equal(original[0], "{");
  const duplicate = Buffer.from('{"scannedAt":"bogus",' + original.slice(1));
  assert.equal(JSON.parse(duplicate.toString("utf8")).scannedAt, other.scannedAt);
  writeFileSync(path.join(root, other.file), duplicate);
  publish([first, { ...other, sha256: digest(duplicate), bytes: duplicate.byteLength }]);
  assert.equal(await loadV3CorpusStatus(root), null);
});

test("a fresh site cannot hide older, invalid, or future-dated observations", () => {
  const now = Date.parse("2026-09-07T12:00:00Z");
  const date = (offset: number) => new Date(now + offset).toISOString();
  assert.deepEqual(corpusFreshnessCounts([
    date(0), date(-PUBLIC_STATUS_MAX_CORPUS_AGE_MS),
    date(-PUBLIC_STATUS_MAX_CORPUS_AGE_MS - 1), "invalid", date(120_000)
  ], now), { current: 2, stale: 1, unknown: 2 });
  assert.deepEqual(corpusFreshnessCounts([], now), { current: 0, stale: 0, unknown: 0 });
});

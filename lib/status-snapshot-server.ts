import { readFile } from "node:fs/promises";
import path from "node:path";
import adblockMetadata from "./adblock-wasm/brave-default-filters.meta.json";
import { entryEligibleForCorpusRollups, loadCorpusOverview } from "./corpus-overview";
import { currentScanRankingSentence, loadCommittedCorpusStats } from "./current-scan-cohort";
import { buildCategoryEvidencePages } from "./directory-view";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";
import { parseStrictJson } from "./strict-json";
import { trackerCatalogMetadata } from "./tracker-catalog";
import { storedReportV3Digest } from "./v3/redaction";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";
import { readVerifiedSeedReportJsonV3 } from "./v3/storage/blob-store";

import { readStatusManifestV3, readStatusSnapshot, type V3CorpusStatus } from "./status-snapshot";

/** An unreadable row could be the oldest site's only visit. Never silently drop it. */
export async function loadV3CorpusStatus(directory = path.join(process.cwd(), "public", "v3")): Promise<V3CorpusStatus | null> {
  try {
    const { reports, summary } = readStatusManifestV3(await readFile(path.join(directory, "manifest.json")));
    for (const entry of reports) {
      const raw = await readVerifiedSeedReportJsonV3(directory, entry);
      if (!raw || Buffer.byteLength(raw) !== entry.bytes) return null;
      const report = parseStrictJson(raw) as ScanReportV3;
      if (validateScanReportV3(report).length || report.reportId !== entry.reportId ||
          report.canonicalDomain !== entry.canonicalDomain || report.scannedAt !== entry.scannedAt ||
          storedReportV3Digest(report) !== entry.reportDigest) return null;
    }
    return summary;
  } catch {
    // Missing or malformed seed evidence must not borrow a date from the archive.
    return null;
  }
}

export async function loadStatusSnapshot() {
  const overview = await loadCorpusOverview();
  // The card's own sentence reports `siteCount`, which counts only the
  // aggregate cohort. Dating it from any eligible row would certify the
  // freshness of the aggregates using a report those aggregates exclude, so
  // the timestamp is scoped to the same cohort the number describes. That
  // scope is stated in the copy, and eligible evidence newer than this
  // cohort's is disclosed with its own derived date: without it, this card
  // and the directory can date the corpus three days apart on one build.
  const aggregateCohortId = overview.aggregateCohort?.id ?? null;
  const eligibleEntries = overview.entries.filter(
    (entry) => entryEligibleForCorpusRollups(entry) && Number.isFinite(Date.parse(entry.scannedAt))
  );
  const newestEligibleScannedAt = (entries: typeof eligibleEntries): string | null =>
    entries
      .map((entry) => entry.scannedAt)
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;
  const latestAggregateEvidence = newestEligibleScannedAt(
    eligibleEntries.filter((entry) => entry.corpusCohort.id === aggregateCohortId)
  );
  const latestEligibleEvidence = newestEligibleScannedAt(eligibleEntries);
  const newerEligibleOutsideAggregate =
    latestEligibleEvidence !== null &&
    (latestAggregateEvidence === null ||
      Date.parse(latestEligibleEvidence) > Date.parse(latestAggregateEvidence));
  // "Most committed pages rank against a different cohort than this one" is a
  // corpus-state fact, not a timeless one: one generation flip or one large
  // refresh can invert it. Derive it from the same entries the card counts so
  // corpus churn changes the sentence instead of falsifying it.
  const committedPagesOnAggregateCohort = overview.entries.filter(
    (entry) => entry.corpusCohort.id === aggregateCohortId
  ).length;
  const mostPagesRankElsewhere = committedPagesOnAggregateCohort * 2 < overview.entries.length;
  // Category medians are published one cohort per category and can land on
  // several cohorts during a methodology migration, so the aggregate cohort
  // above is not the whole published corpus. The homepage counts them from
  // exactly these pages; deriving the count here the same way keeps the two
  // surfaces from telling the reader different things.
  const categoryCohortCount = new Set(
    buildCategoryEvidencePages(overview.entries).map((category) => category.cohort.id)
  ).size;
  // The historical ranking rule depends on the v2 producer tuple and
  // the committed cohorts. It does not describe public v3 scans.
  const scanRankingSentence = currentScanRankingSentence(
    await loadCommittedCorpusStats(),
    aggregateCohortId
  );

  const datesBySite = new Map<string, string>();
  for (const entry of eligibleEntries) {
    if (entry.corpusCohort.id !== aggregateCohortId || entry.siteKey === null) continue;
    const previous = datesBySite.get(entry.siteKey);
    if (!previous || Date.parse(entry.scannedAt) > Date.parse(previous)) datesBySite.set(entry.siteKey, entry.scannedAt);
  }
  return readStatusSnapshot({
    schemaVersion: 1,
    sourceRevision: process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_BUILD_COMMIT || null,
    v3Corpus: await loadV3CorpusStatus(),
    aggregateCohortId, latestAggregateEvidence, latestEligibleEvidence,
    newerEligibleOutsideAggregate, mostPagesRankElsewhere, categoryCohortCount,
    categoriesUseAggregateCohort: categoryCohortCount === 1 && buildCategoryEvidencePages(overview.entries).every((category) => category.cohort.id === aggregateCohortId),
    scanRankingSentence, siteCount: overview.siteCount, coverageSiteCount: overview.coverageSiteCount,
    v1ReportCount: overview.entries.filter((entry) => entry.corpusCohort.schemaVersion === 1).length,
    v2ReportCount: overview.entries.filter((entry) => entry.corpusCohort.schemaVersion === 2).length,
    aggregateSiteDates: [...datesBySite.values()],
    filterFetchedAt: adblockMetadata.fetchedAt, filterSourceCount: adblockMetadata.sourceCount,
    filterManifestDigest: adblockMetadata.manifestDigest,
    playwrightVersion: NODE_PLAYWRIGHT_VERSION, adblockEngineVersion: NODE_ADBLOCK_ENGINE_VERSION,
    catalogVersion: trackerCatalogMetadata.version, catalogEntries: trackerCatalogMetadata.entries
  });
}

import { createPdfCleanupV3 } from "../storage/pdf-cleanup";
import { parseStrictJson } from "../../strict-json";
import { storedReportV3Digest } from "../redaction";
import { canonicalReportExpiryV3 } from "../report-expiry";
import { DERIVED_COUNTS_VERSION_V3, type ScanReportV3 } from "../schema";
import { validateReportEvidenceV3 } from "../summary-evidence";
import {
  expiringRetentionBlobKeyV3,
  isValidReportBlobKeyForIdV3,
  readSeedManifestV3,
  readSharedSeedWatermarkV3,
  readVerifiedSeedReportJsonV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  SHARE_REPORT_PREFIX_V3,
  writeSharedSeedWatermarkV3,
  type BlobStoreV3,
  type V3SeedManifestEntryV3,
  type V3SeedManifestV3
} from "../storage/blob-store";
import {
  isPendingReportDigestV3,
  type D1ReportIndexStoreV3,
  type IndexedReportVisibilityV3
} from "../storage/report-index";

async function hasPrimaryReportBlobV3(
  primaryBlobStore: Pick<BlobStoreV3, "getJson">,
  reportId: string,
  r2Key?: string
): Promise<boolean> {
  const legacyKey = reportBlobKeyV3(reportId);
  if (r2Key && r2Key !== legacyKey && isValidReportBlobKeyForIdV3(reportId, r2Key)) {
    const atDigestKey = await primaryBlobStore.getJson(r2Key);
    if (atDigestKey !== null) return true;
  }
  const atLegacyKey = await primaryBlobStore.getJson(legacyKey);
  return atLegacyKey !== null;
}

const MANIFEST_SHA256_RE = /^[a-f0-9]{64}$/i;
// Each in-flight read can hold a complete report. Bound both memory and
// object-store concurrency independently of the size of the seed manifest.
const COLD_SEED_BATCH_SIZE = 6;

function canFastSkipSeedEntryV3(
  entry: V3SeedManifestEntryV3,
  existing: {
    visibility: IndexedReportVisibilityV3;
    reportDigest: string;
    r2Key: string;
    expiresAt: string | null;
    entityCount: number;
    beaconCount: number;
    cnameProbeStatus: string | null;
    derivedCountsVersion: string | null;
  } | undefined,
  indexDerivedVersionCurrent: boolean
): boolean {
  if (!indexDerivedVersionCurrent) {
    return false;
  }
  if (!existing || existing.visibility !== "corpus" || isPendingReportDigestV3(existing.reportDigest)) {
    return false;
  }
  // Rehydrate old digest keys from the verified manifest before the bucket
  // backstop expires. Unmodified bundled seeds need no object-store copy.
  if (existing.expiresAt === null && existing.r2Key.startsWith(SHARE_REPORT_PREFIX_V3) &&
      existing.r2Key !== reportBlobKeyV3(entry.reportId)) return false;
  // Never fast-skip rows upgraded from pre-F10 schemas where `cname_probe_status`
  // is still NULL or where `derived_counts_version` belongs to an older version.
  // Historical pre-v3.1 rows intentionally keep `derivedCountsVersion === null`
  // while carrying a non-null `cnameProbeStatus` once hydrated under the current version.
  if (existing.cnameProbeStatus === null) {
    return false;
  }
  if (
    existing.derivedCountsVersion !== null &&
    existing.derivedCountsVersion !== DERIVED_COUNTS_VERSION_V3
  ) {
    return false;
  }
  if (
    typeof entry.file !== "string" ||
    entry.file !== `reports/${entry.reportId}.json` ||
    !MANIFEST_SHA256_RE.test(entry.sha256) ||
    typeof entry.reportDigest !== "string" ||
    !MANIFEST_SHA256_RE.test(entry.reportDigest) ||
    !Number.isSafeInteger(entry.entityCount) ||
    (entry.entityCount as number) < 0 ||
    !Number.isSafeInteger(entry.beaconCount) ||
    (entry.beaconCount as number) < 0
  ) {
    return false;
  }
  return (
    existing.reportDigest === entry.reportDigest.toLowerCase() &&
    existing.entityCount === entry.entityCount &&
    existing.beaconCount === entry.beaconCount
  );
}

export function resolveManifestEffectiveTimeMsV3(manifest: V3SeedManifestV3): number {
  let maxMs = Date.parse(manifest.generatedAt);
  for (const entry of manifest.reports) {
    if (!entry || typeof entry.scannedAt !== "string") continue;
    const scannedMs = Date.parse(entry.scannedAt);
    if (Number.isFinite(scannedMs) && (!Number.isFinite(maxMs) || scannedMs > maxMs)) {
      maxMs = scannedMs;
    }
  }
  return maxMs;
}

type SeedPrimaryStore = Pick<BlobStoreV3, "getJson" | "putJson" | "delete"> & Partial<Pick<BlobStoreV3, "listKeys">>;
type SeedCounts = { hydrated: number; skipped: number; rejected: number };

/**
 * Idempotently hydrate committed redacted v3 reports from `public/v3/manifest.json`
 * into `reportIndex`. Verifies each file's SHA-256 and v3 schema before indexing.
 *
 * When a manifest entry records `reportDigest`, `entityCount`, and `beaconCount`
 * and the existing `corpus` index row already matches all three, hydration skips
 * disk reads, JSON parsing, canonical digesting, and primary-store reads.
 *
 * When an already-indexed `corpus` report's canonical digest changed or
 * `primaryBlobStore` holds stale JSON bytes for it, this refreshes primary
 * storage, evicts any cached PDFs for that report, and updates the index row.
 * Existing non-corpus rows (`public` / `unlisted`) sharing a report ID are
 * skipped so their visibility, expiry, and stored blobs stay untouched.
 *
 * When a refresh replaces seed report IDs and `primaryBlobStore` is available,
 * orphaned `corpus` rows absent from the current manifest and backed by no
 * primary JSON blob are retired alongside any stale cached PDFs so persistent
 * indexes do not retain dangling 404 rows.
 */
export async function hydrateV3SeedCorpus(
  reportIndex: D1ReportIndexStoreV3,
  seedDir: string,
  primaryBlobStore?: SeedPrimaryStore
): Promise<SeedCounts> {
  const { hydrated, skipped, rejected } = await runSeedHydration(reportIndex, seedDir, primaryBlobStore);
  return { hydrated, skipped, rejected };
}

// Skipped rows can mean either a verified warm index or an obsolete bundle.
// Preserve the existing maintenance counts while telling the runtime which.
export async function runSeedHydration(
  reportIndex: D1ReportIndexStoreV3,
  seedDir: string,
  primaryBlobStore?: SeedPrimaryStore
): Promise<SeedCounts & { complete: boolean }> {
  const removePdfs = primaryBlobStore && createPdfCleanupV3(primaryBlobStore, "seed");
  const manifest = await readSeedManifestV3(seedDir);
  if (!manifest || manifest.reports.length === 0) {
    return { hydrated: 0, skipped: 0, rejected: 0, complete: manifest !== null };
  }

  const effectiveManifestMs = resolveManifestEffectiveTimeMsV3(manifest);
  const effectiveManifestIso = Number.isFinite(effectiveManifestMs)
    ? new Date(effectiveManifestMs).toISOString()
    : null;
  const [indexWatermarkIso, indexDerivedVersion, indexSharedWatermarkPublishedIso] = await Promise.all([
    reportIndex.getSeedManifestWatermark(),
    reportIndex.getSeedDerivedCountsVersion(),
    primaryBlobStore && typeof reportIndex.getSeedSharedWatermarkPublishedAt === "function"
      ? reportIndex.getSeedSharedWatermarkPublishedAt()
      : Promise.resolve(null)
  ]);
  const indexWatermarkMs = indexWatermarkIso ? Date.parse(indexWatermarkIso) : Number.NaN;
  const indexSharedWatermarkPublishedMs = indexSharedWatermarkPublishedIso
    ? Date.parse(indexSharedWatermarkPublishedIso)
    : Number.NaN;
  const indexDerivedVersionCurrent = indexDerivedVersion === DERIVED_COUNTS_VERSION_V3;
  const sharedWatermarkAlreadyPublished =
    !primaryBlobStore ||
    (Number.isFinite(indexSharedWatermarkPublishedMs) &&
      Number.isFinite(effectiveManifestMs) &&
      indexSharedWatermarkPublishedMs === effectiveManifestMs);

  // Warm fast-skip: when this index already recorded this exact manifest
  // generation, its shared storage watermark (if backed by primary storage),
  // AND derived-count version, every manifest row already matches its digest,
  // derived fields, and child counts, and no superseded corpus rows exist to
  // retire, return without hitting disk, primary storage, or SQL writes.
  if (
    indexDerivedVersionCurrent &&
    sharedWatermarkAlreadyPublished &&
    Number.isFinite(indexWatermarkMs) &&
    Number.isFinite(effectiveManifestMs) &&
    indexWatermarkMs === effectiveManifestMs
  ) {
    const existingFastCheck = await reportIndex.listIndexedReportStates();
    const manifestIdsFast = new Set(
      manifest.reports
        .filter((e): e is V3SeedManifestEntryV3 => Boolean(e) && typeof e.reportId === "string")
        .map((e) => e.reportId)
    );
    const allFastSkippable =
      manifest.reports.length > 0 &&
      manifest.reports.every((entry) => {
        if (!entry || typeof entry.reportId !== "string" || typeof entry.sha256 !== "string") return false;
        const existing = existingFastCheck.get(entry.reportId);
        return (
          (existing && existing.visibility !== "corpus") ||
          canFastSkipSeedEntryV3(entry, existing, indexDerivedVersionCurrent)
        );
      });
    const hasSupersededCorpusRow = [...existingFastCheck.entries()].some(
      ([id, state]) =>
        state.visibility === "corpus" &&
        !manifestIdsFast.has(id) &&
        !isPendingReportDigestV3(state.reportDigest)
    );
    if (allFastSkippable && !hasSupersededCorpusRow) {
      return { hydrated: 0, skipped: manifest.reports.length, rejected: 0, complete: true };
    }
  }

  const sharedWatermark = primaryBlobStore
    ? await readSharedSeedWatermarkV3(primaryBlobStore, { requireComplete: true }).catch(() => undefined)
    : null;
  if (sharedWatermark === undefined) {
    // No writes or retirement until a retry can establish the latest generation.
    return { hydrated: 0, skipped: 0, rejected: manifest.reports.length, complete: false };
  }
  const sharedWatermarkMs = sharedWatermark ? Date.parse(sharedWatermark.effectiveAt) : Number.NaN;
  const watermarkMs =
    Number.isFinite(indexWatermarkMs) && Number.isFinite(sharedWatermarkMs)
      ? Math.max(indexWatermarkMs, sharedWatermarkMs)
      : Number.isFinite(indexWatermarkMs)
        ? indexWatermarkMs
        : sharedWatermarkMs;

  const isSupersededByNewerManifest = async (): Promise<boolean> => {
    if (!Number.isFinite(effectiveManifestMs)) return true;
    const latestIndexIso = await reportIndex.getSeedManifestWatermark();
    if (latestIndexIso && Date.parse(latestIndexIso) > effectiveManifestMs) return true;
    if (primaryBlobStore) {
      const latestShared = await readSharedSeedWatermarkV3(primaryBlobStore, { requireComplete: true });
      if (latestShared && Date.parse(latestShared.effectiveAt) > effectiveManifestMs) return true;
    }
    return false;
  };

  // Never let an older container booting during an overlapping deployment
  // re-insert retired entries or delete the promoted manifest's corpus rows.
  if (Number.isFinite(watermarkMs) && (!Number.isFinite(effectiveManifestMs) || effectiveManifestMs < watermarkMs)) {
    // Sync a newer shared watermark from primary object storage into a local
    // SQLite index and retire any unbacked local seed rows not in the newer manifest.
    if (sharedWatermark && Number.isFinite(sharedWatermarkMs)) {
      await reportIndex.updateSeedManifestWatermark(sharedWatermark.effectiveAt);
      const allowedIds = new Set(sharedWatermark.manifestReportIds);
      const localStates = await reportIndex.listIndexedReportStates();
      for (const [reportId, state] of localStates.entries()) {
        if (state.visibility !== "corpus" || allowedIds.has(reportId) || isPendingReportDigestV3(state.reportDigest)) {
          continue;
        }
        const rowScannedMs = Date.parse(state.scannedAt);
        if (Number.isFinite(rowScannedMs) && rowScannedMs > sharedWatermarkMs) continue;
        try {
          if (await hasPrimaryReportBlobV3(primaryBlobStore!, reportId, state.r2Key)) continue;
          await reportIndex.retireSupersededSeedRowIfCurrent(reportId, sharedWatermark.effectiveAt);
        } catch {
          // Transient storage error: keep row intact for retry.
        }
      }
    }
    return { hydrated: 0, skipped: manifest.reports.length, rejected: 0, complete: false };
  }

  const [existingStates, expiredCorpus] = await Promise.all([
    reportIndex.listIndexedReportStates(),
    reportIndex.listExpiredCorpusReports()
  ]);
  const allManifestReportIds = manifest.reports
    .filter((e): e is V3SeedManifestEntryV3 => Boolean(e) && typeof e.reportId === "string")
    .map((e) => e.reportId);
  const allManifestReportDigests: Record<string, string> = {};
  for (const e of manifest.reports) {
    if (!e || typeof e.reportId !== "string") continue;
    if (typeof e.reportDigest === "string" && /^[a-f0-9]{64}$/i.test(e.reportDigest)) {
      allManifestReportDigests[e.reportId] = e.reportDigest.toLowerCase();
    } else {
      const existingDigest = existingStates.get(e.reportId)?.reportDigest;
      if (existingDigest && !isPendingReportDigestV3(existingDigest) && /^[a-f0-9]{64}$/i.test(existingDigest)) {
        allManifestReportDigests[e.reportId] = existingDigest.toLowerCase();
      }
    }
  }
  const manifestReportIds = new Set<string>();
  let indexWatermarkPromoted = false;
  let hydrated = 0;
  let skipped = 0;
  let rejected = 0;

  const prepareEntry = async (entry: V3SeedManifestEntryV3) => {
    if (!entry || typeof entry.reportId !== "string" || typeof entry.sha256 !== "string") {
      rejected += 1;
      return null;
    }
    manifestReportIds.add(entry.reportId);
    const existing = existingStates.get(entry.reportId);
    if (!existing && expiredCorpus.has(entry.reportId)) {
      skipped += 1;
      return null;
    }
    if (existing && existing.visibility !== "corpus") {
      skipped += 1;
      return null;
    }
    if (canFastSkipSeedEntryV3(entry, existing, indexDerivedVersionCurrent)) {
      skipped += 1;
      return null;
    }
    try {
      const raw = await readVerifiedSeedReportJsonV3(seedDir, entry);
      if (raw === null) {
        rejected += 1;
        return null;
      }
      const report = parseStrictJson(raw) as ScanReportV3;
      if (report.reportId !== entry.reportId || validateReportEvidenceV3(report).length > 0) {
        rejected += 1;
        return null;
      }
      const legacyKey = reportBlobKeyV3(report.reportId);
      // Hydration copies the manifest-verified bytes verbatim. Bind the shared
      // key, watermark and index to that same payload across redactor upgrades.
      const expectedDigest = storedReportV3Digest(report);
      if (entry.reportDigest !== undefined && entry.reportDigest.toLowerCase() !== expectedDigest) {
        rejected += 1;
        return null;
      }
      allManifestReportDigests[report.reportId] = expectedDigest;
      const primaryLegacyRaw = primaryBlobStore ? await primaryBlobStore.getJson(legacyKey) : null;
      const prevSharedDigest = sharedWatermark?.manifestReportDigests?.[report.reportId];
      const sharedDigestCorrection = Boolean(
        sharedWatermark &&
          Number.isFinite(sharedWatermarkMs) &&
          effectiveManifestMs > sharedWatermarkMs &&
          sharedWatermark.manifestReportIds.includes(report.reportId) &&
          (!prevSharedDigest || prevSharedDigest !== expectedDigest)
      );
      return { report, raw, expectedDigest, existing, legacyKey, primaryLegacyRaw, sharedDigestCorrection };
    } catch {
      rejected += 1;
      return null;
    }
  };

  type PreparedEntry = NonNullable<Awaited<ReturnType<typeof prepareEntry>>>;
  const writeEntry = async (prepared: PreparedEntry): Promise<boolean> => {
    const { report, raw, expectedDigest, existing, legacyKey, primaryLegacyRaw, sharedDigestCorrection } = prepared;
    try {
      const expiresAt = canonicalReportExpiryV3(existing?.expiresAt);
      const digestKey = reportDigestBlobKeyV3(
        report.reportId, expectedDigest, expiresAt === null ? undefined : SHARE_REPORT_PREFIX_V3
      );
      const expectedState = reportIndex.expectedDerivedState(report);
      const existingPending = existing !== undefined && isPendingReportDigestV3(existing.reportDigest);
      const countsMatch =
        existing !== undefined &&
        existing.entityCount === expectedState.entityCount &&
        existing.beaconCount === expectedState.beaconCount;
      const digestMatches = existing !== undefined && existing.reportDigest === expectedDigest;
      const derivedMatch =
        existing !== undefined &&
        existing.cnameProbeStatus === expectedState.cnameProbeStatus &&
        existing.derivedCountsVersion === expectedState.derivedCountsVersion &&
        existing.distinctParentOrgs === expectedState.distinctParentOrgs;

      let needsPrimarySync = false;
      let useDigestKey = false;
      if (primaryBlobStore) {
        const existingUsesDigestKey = Boolean(existing?.r2Key && existing.r2Key !== legacyKey);
        const digestCorrection = existing !== undefined && !digestMatches;
        if (primaryLegacyRaw !== null || digestCorrection || existingUsesDigestKey || sharedDigestCorrection) {
          const existingDigestRaw = await primaryBlobStore.getJson(digestKey);
          if (existingDigestRaw !== raw) {
            needsPrimarySync = true;
          }
          useDigestKey = true;
        }
      }
      const targetR2Key = useDigestKey ? digestKey : legacyKey;
      const r2KeyMatch = existing !== undefined && existing.r2Key === targetR2Key;
      const needsIndex = !existing || existingPending || !countsMatch || !digestMatches || !derivedMatch || !r2KeyMatch;

      if (!needsIndex && !needsPrimarySync) {
        skipped += 1;
        return true;
      }
      // Re-check manifest generation immediately before any primary or index mutation
      // so an older hydration paused mid-boot cannot overwrite a newer promotion.
      if (effectiveManifestIso && (await isSupersededByNewerManifest())) {
        return false;
      }
      if (primaryBlobStore && needsPrimarySync) {
        // Upload the immutable digest-addressed blob BEFORE advancing any index
        // watermark or mutating index rows so a failed upload never leaves the
        // index or shared watermark pointing at an un-uploaded digest and the
        // previously published report stays readable.
        await primaryBlobStore.putJson(targetR2Key, raw);
        if (expiresAt === null) {
          await primaryBlobStore.delete(expiringRetentionBlobKeyV3(report.reportId)).catch(() => {});
        }
      }
      // Promote the index manifest watermark only after any required blob upload
      // for this entry succeeded, and immediately before mutating index rows so
      // paused older writers sharing D1 are fenced out on the same reportId.
      if (
        !indexWatermarkPromoted &&
        effectiveManifestIso &&
        (!Number.isFinite(indexWatermarkMs) || effectiveManifestMs > indexWatermarkMs)
      ) {
        await reportIndex.updateSeedManifestWatermark(effectiveManifestIso);
        indexWatermarkPromoted = true;
      }
      if (primaryBlobStore && (existing !== undefined || needsPrimarySync)) {
        await removePdfs?.(report.reportId, existing?.reportDigest);
      }
      if (needsIndex) {
        // When an existing corpus row already has matching parent and child rows
        // and only its digest changed, update report_digest in place to preserve
        // expires_at and avoid rewriting child tables; otherwise run full repair
        // while still preserving any existing finite corpus expiry.
        const updatedInPlace =
          existing !== undefined && !existingPending && countsMatch && derivedMatch
            ? await reportIndex.updateCorpusDigestIfConsistent(
                report,
                targetR2Key,
                existing.reportDigest,
                effectiveManifestIso ?? undefined
              )
            : false;
        if (!updatedInPlace) {
          if (effectiveManifestIso) {
            const indexed = await reportIndex.indexSeedReportIfCurrent(
              report,
              {
                r2Key: targetR2Key,
                visibility: "corpus",
                expiresAt
              },
              effectiveManifestIso
            );
            if (!indexed) {
              return false;
            }
          } else {
            await reportIndex.indexReport(report, {
              r2Key: targetR2Key,
              source: "verified-seed",
              visibility: "corpus",
              expiresAt
            });
          }
        }
      }
      if (
        primaryBlobStore &&
        useDigestKey &&
        primaryLegacyRaw !== null &&
        primaryLegacyRaw !== raw &&
        (!effectiveManifestIso || !(await isSupersededByNewerManifest()))
      ) {
        // Refresh only a pre-existing stale copy for older readers during
        // rollout. The verified permanent copy above outlives this cache.
        await primaryBlobStore.putJson(legacyKey, raw).catch(() => {});
      }
      existingStates.set(report.reportId, {
        visibility: "corpus",
        scannedAt: report.scannedAt,
        reportDigest: expectedDigest,
        expiresAt,
        entityCount: expectedState.entityCount,
        beaconCount: expectedState.beaconCount,
        cnameProbeStatus: expectedState.cnameProbeStatus,
        derivedCountsVersion: expectedState.derivedCountsVersion,
        distinctParentOrgs: expectedState.distinctParentOrgs,
        r2Key: targetR2Key
      });
      hydrated += 1;
    } catch {
      rejected += 1;
    }
    return true;
  };

  // A cold SQLite index normally needs only verified local rows. Read the
  // primary keys concurrently, then re-check the shared generation *after*
  // all reads in the batch, immediately before one fenced local transaction.
  // Never reuse a generation check across transactions or blob mutations.
  // Keep duplicate IDs, D1, existing rows and repairs on the ordered path.
  const batchSize = primaryBlobStore && effectiveManifestIso && reportIndex.supportsAtomicSeedBatches &&
    new Set(allManifestReportIds).size === manifest.reports.length
    ? COLD_SEED_BATCH_SIZE : 1;
  const superseded = () => ({
    hydrated, skipped: manifest.reports.length - hydrated - rejected, rejected, complete: false
  });
  for (let i = 0; i < manifest.reports.length; i += batchSize) {
    const batch = manifest.reports.slice(i, i + batchSize);
    const prepared = (await Promise.all(batch.map(prepareEntry))).filter((entry) => entry !== null);
    if (
      batchSize > 1 && effectiveManifestIso && prepared.length > 0 &&
      prepared.every(({ existing, primaryLegacyRaw, sharedDigestCorrection }) =>
        !existing && !sharedDigestCorrection && primaryLegacyRaw === null
      )
    ) {
      const rows = prepared.map(({ report, legacyKey }) => ({ report, r2Key: legacyKey }));
      try {
        if (await isSupersededByNewerManifest()) return superseded();
        const inserted = await reportIndex.insertNewSeedsIfCurrent(rows, effectiveManifestIso);
        if (inserted === null) return superseded();
        indexWatermarkPromoted = true;
        hydrated += inserted;
        skipped += rows.length - inserted;
      } catch {
        // The entire local transaction rolled back. Do not advertise this
        // generation as complete; a retry can safely recover the missing rows.
        rejected += rows.length;
      }
    } else {
      for (const entry of prepared) {
        if (!(await writeEntry(entry))) return superseded();
      }
    }
  }

  let retirementFailed = false;
  // Retire superseded committed seed rows (no longer in manifest.json, no newer
  // than this manifest, and backed by no JSON blob in primary storage). Guarded
  // on hydrated + skipped > 0 so a broken manifest never wipes live rows, and
  // fail-closed on storage errors or a concurrently promoted newer manifest.
  if (primaryBlobStore && (hydrated > 0 || skipped > 0) && effectiveManifestIso) {
    for (const [reportId, state] of existingStates.entries()) {
      if (state.visibility !== "corpus" || manifestReportIds.has(reportId)) {
        continue;
      }
      if (isPendingReportDigestV3(state.reportDigest)) {
        continue;
      }
      const rowScannedMs = Date.parse(state.scannedAt);
      if (Number.isFinite(rowScannedMs) && rowScannedMs > effectiveManifestMs) {
        continue;
      }
      try {
        if (await isSupersededByNewerManifest()) {
          break;
        }
        if (await hasPrimaryReportBlobV3(primaryBlobStore, reportId, state.r2Key)) {
          continue;
        }
        // Keep the row as a retry pointer until its cache cleanup
        // succeeds. The guarded retirement still checks the generation.
        await removePdfs?.(reportId, state.reportDigest);
        if (await isSupersededByNewerManifest()) return superseded();
        await reportIndex.retireSupersededSeedRowIfCurrent(reportId, effectiveManifestIso);
      } catch {
        // Retry the row without delaying the shared withdrawal watermark.
        retirementFailed = true;
      }
    }
  }

  if (effectiveManifestIso && rejected === 0 && (hydrated > 0 || skipped > 0)) {
    if (await isSupersededByNewerManifest()) return superseded();
    if (!indexWatermarkPromoted && (!Number.isFinite(indexWatermarkMs) || effectiveManifestMs > indexWatermarkMs)) {
      await reportIndex.updateSeedManifestWatermark(effectiveManifestIso);
    }
    if (
      primaryBlobStore &&
      (!Number.isFinite(sharedWatermarkMs) || effectiveManifestMs >= sharedWatermarkMs)
    ) {
      const published = await writeSharedSeedWatermarkV3(
        primaryBlobStore,
        effectiveManifestIso,
        allManifestReportIds,
        allManifestReportDigests
      );
      if (!published) return { hydrated, skipped, rejected, complete: false };
      if (typeof reportIndex.updateSeedSharedWatermarkPublishedAt === "function") {
        await reportIndex.updateSeedSharedWatermarkPublishedAt(effectiveManifestIso);
      }
    }
    if (!indexDerivedVersionCurrent) {
      await reportIndex.updateSeedDerivedCountsVersion(DERIVED_COUNTS_VERSION_V3);
    }
  }

  return { hydrated, skipped, rejected, complete: rejected === 0 && !retirementFailed };
}

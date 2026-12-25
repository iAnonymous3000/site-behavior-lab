import { isDeepStrictEqual } from "node:util";
import { sha256Hex } from "../../sha256";
import { parseShareLeaseV3, type ShareLeaseV3 } from "../storage/share-lease";
import { assertNoUnredactedSecretsV3, redactScanReportV3, storedReportV3Digest } from "../redaction";
import { isReportLiveV3, parseReportExpiryMsV3 } from "../report-expiry";
import type { ScanReportV3 } from "../schema";
import type { V3SharePolicy } from "../share-retention";
import {
  createReadOnlySeedBlobStoreV3,
  expiringRetentionBlobKeyV3,
  isValidReportBlobKeyForIdV3,
  loadReportAtKeyV3,
  loadReportV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  SHARE_REPORT_PREFIX_V3,
  CORPUS_REPORT_PREFIX_V3,
  V3_REPORT_RETENTION_MS,
  type BlobStoreV3
} from "../storage/blob-store";
import {
  isPendingReportDigestV3,
  type D1ReportIndexStoreV3,
  type IndexedReportRowV3,
  type IndexedReportVisibilityV3
} from "../storage/report-index";
import { inspectLocalSeedManifestFreshnessV3 } from "./seed-freshness";

type ReportReadContext = {
  blobStore: BlobStoreV3;
  reportIndex: D1ReportIndexStoreV3;
  seedDir: string | null;
  sharePolicy?: V3SharePolicy | null;
};

type SeedActivity = { readonly seedPass?: Promise<void> };

// v1.0.0 already wrote an expiry lease for every live share. Only older
// reports can legitimately need the unleased seven-day fallback. Without
// this boundary an incomplete restore can resurrect a short or refused save.
const LEASE_REQUIRED_FROM_UTC_DAY = "20261212";

export type ServableReportV3 = {
  report: ScanReportV3;
  /** Set only after checking a corpus digest and preserving its content through redaction. */
  verifiedDigest?: string;
  /** The index row's visibility; corpus for a committed seed read with no row; null for any other read with no row. */
  visibility: IndexedReportVisibilityV3 | null;
  /** Effective finite expiry timestamp (ISO-8601), or null for permanent reports. */
  expiresAt: string | null;
};

/**
 * Compute `Cache-Control` for a v3 report response so shared caches never serve
 * an expiring public report past its retention deadline.
 */
export function reportResponseCacheControlV3(
  visibility: IndexedReportVisibilityV3 | null,
  expiresAt: string | null,
  permanentMaxAgeSec: number,
  nowMs = Date.now()
): string {
  const isPublic = visibility === "corpus" || visibility === "public";
  if (!isPublic) return "private, no-store";
  if (expiresAt === null) {
    return `public, max-age=${permanentMaxAgeSec}`;
  }
  const expiresAtMs = parseReportExpiryMsV3(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return "private, no-store";
  const remainingSec = Math.floor((expiresAtMs - nowMs) / 1_000);
  if (remainingSec <= 0) return "private, no-store";
  const boundedMaxAge = Math.min(permanentMaxAgeSec, remainingSec);
  return `public, max-age=${boundedMaxAge}, must-revalidate`;
}

async function loadIndexedPrimaryReportV3(
  blobStore: BlobStoreV3,
  reportId: string,
  r2Key: string
): Promise<ScanReportV3 | null> {
  const legacyKey = reportBlobKeyV3(reportId);
  if (r2Key && r2Key !== legacyKey && isValidReportBlobKeyForIdV3(reportId, r2Key)) {
    // Previous deployments stored immutable corrections alongside expiring
    // reports. Only an absent object permits fallback. The caller verifies
    // the ID and digest even when an earlier generation supplies the bytes.
    const suffix = r2Key.slice(r2Key.lastIndexOf("/") + 1);
    for (const prefix of [CORPUS_REPORT_PREFIX_V3, SHARE_REPORT_PREFIX_V3]) {
      const stored = await loadReportAtKeyV3(blobStore, reportId, prefix + suffix);
      if (stored !== null) return stored;
    }
  }
  return loadReportV3(blobStore, reportId);
}

// The shared digest is authoritative for a corrected ID, with or without a
// local index row. Missing or mismatched bytes must not reveal the old copy.
async function loadSharedCorrectionV3(
  blobStore: BlobStoreV3,
  reportId: string,
  digest: string,
  expiresAt: string | null
): Promise<ServableReportV3 | null> {
  const authoritativeKey = reportDigestBlobKeyV3(reportId, digest);
  const storedNewer = await loadIndexedPrimaryReportV3(blobStore, reportId, authoritativeKey);
  if (storedNewer && storedNewer.reportId === reportId && storedReportV3Digest(storedNewer) === digest) {
    return { report: storedNewer, visibility: "corpus", expiresAt, verifiedDigest: digest };
  }
  if (storedNewer) {
    throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against newer shared watermark.`);
  }
  return null;
}

async function loadIndexedCorpusReportV3(
  ctx: ReportReadContext,
  seedDir: string,
  reportId: string,
  meta: IndexedReportRowV3
): Promise<ServableReportV3 | null> {
  // A manifest-verified committed seed file is the canonical copy for a live
  // corpus row when it matches the indexed digest (or when our local manifest
  // is current and primary storage is unavailable/stale). Never serve an older
  // container's local seed file over a newer promoted digest for the same ID.
  const freshness = await inspectLocalSeedManifestFreshnessV3(seedDir, reportId, {
    reportIndex: ctx.reportIndex,
    blobStore: ctx.blobStore
  });
  if (freshness.retiredBySharedWatermark) {
    return null;
  }
  // If a newer shared manifest corrected this same reportId while our local
  // SQLite index still holds the older digest, read the newer digest-addressed
  // bytes from shared storage and verify against the newer shared digest
  // instead of serving stale local seed bytes.
  if (freshness.sharedExpectedDigest && freshness.sharedExpectedDigest !== meta.reportDigest) {
    return loadSharedCorrectionV3(ctx.blobStore, reportId, freshness.sharedExpectedDigest, meta.expiresAt);
  }
  const seed = !freshness.supersededForReport
    ? await loadReportV3(createReadOnlySeedBlobStoreV3(seedDir, freshness.localManifest), reportId)
    : null;
  if (seed && !isPendingReportDigestV3(meta.reportDigest) && storedReportV3Digest(seed) === meta.reportDigest) {
    return { report: seed, visibility: "corpus", expiresAt: meta.expiresAt, verifiedDigest: meta.reportDigest };
  }
  if (!isPendingReportDigestV3(meta.reportDigest)) {
    try {
      const stored = await loadIndexedPrimaryReportV3(ctx.blobStore, reportId, meta.r2Key);
      if (stored && stored.reportId === reportId && storedReportV3Digest(stored) === meta.reportDigest) {
        return { report: stored, visibility: "corpus", expiresAt: meta.expiresAt, verifiedDigest: meta.reportDigest };
      }
      if (seed && !freshness.manifestOlder) {
        return { report: seed, visibility: "corpus", expiresAt: meta.expiresAt };
      }
      if (stored) {
        throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against index metadata.`);
      }
    } catch (err) {
      if (seed && !freshness.manifestOlder) {
        return { report: seed, visibility: "corpus", expiresAt: meta.expiresAt };
      }
      throw err;
    }
    return null;
  }
  if (seed && !freshness.manifestOlder) {
    return { report: seed, visibility: "corpus", expiresAt: meta.expiresAt };
  }
  return null;
}

// Binds a completed, uncapped save to the original bytes and deadline. This
// detects mismatched records, it does not authenticate the storage provider.
export function shareCommitV3(stored: ScanReportV3, expiresAt: string): string {
  return shareCommitFromDigest(stored.reportId, expiresAt, storedReportV3Digest(stored));
}

export function shareCommitFromDigest(reportId: string, expiresAt: string, digest: string): string {
  return sha256Hex(JSON.stringify([reportId, expiresAt, digest]));
}

// A pending write is never a receipt. Capped saves require the index,
// completed uncapped saves bind both readers to the same bytes and time.
async function readShareLeaseV3(
  blobStore: BlobStoreV3, reportId: string, nowMs: number
): Promise<Pick<ShareLeaseV3, "expires" | "requiresIndex" | "commit"> | null> {
  const raw = await blobStore.getJson(expiringRetentionBlobKeyV3(reportId));
  if (raw === null) {
    return reportId.slice(0, 8) < LEASE_REQUIRED_FROM_UTC_DAY ? { expires: Infinity } : null;
  }
  const lease = parseShareLeaseV3(raw, reportId);
  return lease && !lease.pending && lease.expires > nowMs ? lease : null;
}

async function loadUnindexedShareV3(
  ctx: ReportReadContext,
  reportId: string,
  nowMs: number
): Promise<ServableReportV3 | null> {
  if (ctx.sharePolicy?.maxCount != null) return null;
  // Cleanup removes JSON before its lease. Read the lease first so a
  // concurrent cleanup cannot make a short-lived report look unleased.
  const lease = await readShareLeaseV3(ctx.blobStore, reportId, nowMs);
  if (!lease || lease.requiresIndex) return null;
  const leaseExpiryMs = lease.expires;
  const stored = await loadReportV3(ctx.blobStore, reportId);
  if (!stored) return null;
  if (lease.commit && lease.commit !== shareCommitV3(stored, new Date(leaseExpiryMs).toISOString())) return null;
  const servedUntilMs = Math.min(leaseExpiryMs, Date.parse(stored.scannedAt) + V3_REPORT_RETENTION_MS);
  if (!(servedUntilMs > nowMs)) return null;
  return { report: stored, visibility: null, expiresAt: new Date(servedUntilMs).toISOString() };
}

async function loadVerifiedReportV3(
  ctx: ReportReadContext,
  reportId: string,
  nowMs: number,
  state: SeedActivity | undefined
): Promise<ServableReportV3 | null> {
  const nowIso = new Date(nowMs).toISOString();
  const beforeRead = state?.seedPass;
  let meta = await ctx.reportIndex.getReportMeta(reportId);
  const pending = beforeRead ?? state?.seedPass;
  if (meta?.visibility === "corpus" && pending) {
    // Hydration may replace this digest or withdraw this row. Independent
    // indexed shares and unindexed reads keep their own verification below.
    await pending;
    meta = await ctx.reportIndex.getReportMeta(reportId);
  }
  if (meta) {
    if (!isReportLiveV3(meta.expiresAt, nowMs)) return null;
    if (meta.visibility === "corpus" && ctx.seedDir) {
      return loadIndexedCorpusReportV3(ctx, ctx.seedDir, reportId, meta);
    }
    if (isPendingReportDigestV3(meta.reportDigest)) return null;
    const checkLease = meta.visibility !== "corpus" && meta.expiresAt !== null;
    const [stored, lease] = await Promise.all([
      loadIndexedPrimaryReportV3(ctx.blobStore, reportId, meta.r2Key),
      checkLease ? readShareLeaseV3(ctx.blobStore, reportId, nowMs) : null
    ]);
    if (checkLease) {
      if (!lease || (lease.expires !== Infinity && lease.expires !== parseReportExpiryMsV3(meta.expiresAt))) return null;
      if (lease.commit && lease.commit !== shareCommitFromDigest(reportId, new Date(lease.expires).toISOString(), meta.reportDigest)) return null;
    }
    if (!stored) {
      console.error("An indexed v3 report is missing from storage.");
      return null;
    }
    if (stored.reportId !== reportId || storedReportV3Digest(stored) !== meta.reportDigest) {
      throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against index metadata.`);
    }
    return { report: stored, visibility: meta.visibility, expiresAt: meta.expiresAt,
      ...(meta.visibility === "corpus" ? { verifiedDigest: meta.reportDigest } : {}) };
  }
  if (
    typeof ctx.reportIndex.isCorpusReportExpired === "function" &&
    (await ctx.reportIndex.isCorpusReportExpired(reportId, nowIso))
  ) {
    return null;
  }
  if (ctx.seedDir) {
    const freshness = await inspectLocalSeedManifestFreshnessV3(ctx.seedDir, reportId, {
      reportIndex: ctx.reportIndex,
      blobStore: ctx.blobStore
    });
    if (freshness.retiredBySharedWatermark) {
      return null;
    }
    if (freshness.sharedExpectedDigest) {
      return loadSharedCorrectionV3(ctx.blobStore, reportId, freshness.sharedExpectedDigest, null);
    }
    if (!freshness.supersededForReport && !freshness.manifestOlder) {
      const seed = await loadReportV3(createReadOnlySeedBlobStoreV3(ctx.seedDir, freshness.localManifest), reportId);
      if (seed) return { report: seed, visibility: "corpus", expiresAt: null };
    }
  }
  return loadUnindexedShareV3(ctx, reportId, nowMs);
}

/**
 * Bind reads to the active seed pass for their index. Only verified, redacted
 * reports leave this module. An unindexed share also needs a valid retention
 * window, and a capped share always requires a committed row.
 */
export function createReportReaderV3(
  seedActivity: (index: D1ReportIndexStoreV3) => SeedActivity | undefined
) {
  return async function loadServableReportV3(
    ctx: ReportReadContext,
    reportId: string,
    nowMs = Date.now()
  ): Promise<ServableReportV3 | null> {
    const stored = await loadVerifiedReportV3(ctx, reportId, nowMs, seedActivity(ctx.reportIndex));
    if (!stored) return null;
    // Apply current privacy rules to every read, including older and unindexed
    // reports, only after checking the original payload and retention metadata.
    const report = redactScanReportV3(stored.report);
    assertNoUnredactedSecretsV3(report);
    // The index authenticates the original object. A changed projection
    // cannot inherit its digest or a link to different publication bytes.
    if (stored.verifiedDigest && !isDeepStrictEqual(stored.report, report)) {
      return { report, visibility: stored.visibility, expiresAt: stored.expiresAt };
    }
    return { ...stored, report };
  };
}

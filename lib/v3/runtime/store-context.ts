/**
 * Shared Node runtime context for Site Behavior Lab v3 API routes and CLI.
 *
 * Resolves:
 *  - `BlobStoreV3`: S3-compatible Cloudflare R2 when R2 env vars are configured,
 *    otherwise local filesystem store under `SITE_BEHAVIOR_LAB_V3_DATA_DIR`
 *    (default `<SITE_BEHAVIOR_LAB_REPORT_STORE_DIR>/v3` or `.sbl-v3-data`).
 *    Layered with a read-only fallback over committed redacted seed reports in
 *    `public/v3/` when present so cold containers serve seeded corpus reports.
 *  - `D1ReportIndexStoreV3`: Cloudflare D1 over HTTP REST when
 *    `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_D1_DATABASE_ID` +
 *    `CLOUDFLARE_D1_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) are configured,
 *    otherwise local `node:sqlite` metadata index (`v3-index.sqlite`).
 *    Idempotently hydrates committed seed reports from `public/v3/manifest.json`
 *    on cold start unless disabled via `SITE_BEHAVIOR_LAB_V3_SEED_DIR=none`.
 *  - Optional Cloudflare Browser Rendering REST API credentials for offloaded
 *    PDF generation.
 *  - Optional signed HMAC regional worker upstreams (`SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON`).
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { PublicFacingError } from "../../public-errors";
import type { CloudflareBrowserRenderingConfig } from "../pdf/browser-rendering-pdf";
import { assertNoUnredactedSecretsV3, redactScanReportV3, storedReportV3Digest } from "../redaction";
import type { ScanReportV3 } from "../schema";
import { resolveV3SharePolicy, type V3SharePolicy } from "../share-retention";
import {
  createFsBlobStoreV3,
  createLayeredBlobStoreV3,
  createReadOnlySeedBlobStoreV3,
  createS3R2BlobStoreV3,
  expiringRetentionBlobKeyV3,
  isValidReportBlobKeyForIdV3,
  loadReportAtKeyV3,
  loadReportV3,
  readSeedManifestV3,
  readSharedSeedWatermarkV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  saveReportV3,
  V3_REPORT_RETENTION_MS,
  type BlobStoreV3,
  type SharedSeedManifestWatermarkV3,
  type V3SeedManifestEntryV3,
  type V3SeedManifestV3
} from "../storage/blob-store";
import { canonicalReportExpiryV3, isReportLiveV3, parseReportExpiryMsV3 } from "../report-expiry";
import {
  isPendingReportDigestV3,
  openCloudflareD1HttpReportIndex,
  openNodeSqliteReportIndex,
  type CloudflareD1HttpConfigV3,
  type D1ReportIndexStoreV3,
  type IndexedReportVisibilityV3
} from "../storage/report-index";
import { resolveManifestEffectiveTimeMsV3, runSeedHydration } from "./seed-corpus";
import type { RegionalWorkerUpstreamConfigV3 } from "./worker-dispatch";

export { hydrateV3SeedCorpus } from "./seed-corpus";
export type { V3SeedManifestEntryV3, V3SeedManifestV3 };

export type V3RuntimeContext = {
  blobStore: BlobStoreV3;
  reportIndex: D1ReportIndexStoreV3;
  indexBackend: "d1-http" | "sqlite";
  /** Null disables new shares on invalid settings, while existing deadlines still apply. */
  sharePolicy: V3SharePolicy | null;
  seedDir: string | null;
  /** Retry an incomplete boot on demand. Only corpus reads require all seeds. */
  ensureSeedCorpus?: () => Promise<{ retryAfterSeconds: number } | null>;
  browserRendering?: CloudflareBrowserRenderingConfig;
  regionalUpstreams: RegionalWorkerUpstreamConfigV3[];
  dataDir: string;
  /** Wait for work using this index before releasing the underlying connection. */
  close: () => void | Promise<void>;
};

// Keep background work attached to its index, including when an environment
// change opens a replacement. Test doubles and local CLI stores have no work.
type RuntimeMaintenance = {
  seedPass?: Promise<void>;
  prunes: Set<Promise<number>>;
  closing?: Promise<void>;
};
const maintenance = new WeakMap<D1ReportIndexStoreV3, RuntimeMaintenance>();

let cachedContextPromise: Promise<V3RuntimeContext> | null = null;
let cachedDataDirKey: string | null = null;
let nextExpiredPruneAtMs = 0;
// The pass now running, if any. A newer pass or a test reset replaces it, and
// a replaced pass writes nothing when it ends.
let expiredPruneInFlight: { startedAtMs: number } | null = null;
const EXPIRED_PRUNE_INTERVAL_MS = 10 * 60_000;
const EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS = 60_000;

/**
 * Throttled, best-effort cleanup of expired non-corpus v3 reports (both blobs
 * and metadata rows). Serving checks the deadline independently of cleanup.
 */
export async function maybePruneExpiredV3Reports(ctx: V3RuntimeContext, nowMs = Date.now()): Promise<number> {
  const state = maintenance.get(ctx.reportIndex);
  // Startup schedules a pass after hydration. An early save must not start
  // cleanup while the seed pass is still reading or updating the same rows.
  if (state?.seedPass || state?.closing) return 0;
  // One pass at a time; a call while a pass runs starts nothing, unless that
  // pass started a whole interval ago, when it is treated as abandoned.
  if (expiredPruneInFlight && nowMs - expiredPruneInFlight.startedAtMs < EXPIRED_PRUNE_INTERVAL_MS) return 0;
  if (nowMs < nextExpiredPruneAtMs) return 0;
  const pass = { startedAtMs: nowMs };
  expiredPruneInFlight = pass;
  let task: Promise<number> | undefined;
  try {
    task = ctx.reportIndex.pruneExpiredReports(ctx.blobStore, new Date(nowMs).toISOString(), 100);
    state?.prunes.add(task);
    const removed = await task;
    if (expiredPruneInFlight === pass) nextExpiredPruneAtMs = nowMs + EXPIRED_PRUNE_INTERVAL_MS;
    return removed;
  } catch {
    // A pass that threw is tried again after a short backoff.
    if (expiredPruneInFlight === pass) nextExpiredPruneAtMs = nowMs + EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS;
    return 0;
  } finally {
    if (task) state?.prunes.delete(task);
    if (expiredPruneInFlight === pass) expiredPruneInFlight = null;
  }
}

/**
 * Saves a newly scanned report, then indexes it, and returns the saved
 * report's key. If indexing fails, try to remove any partial rows and the
 * saved report before propagating the original error. The expiry lease lets
 * cleanup retry a failed rollback of an expiring report. Use this only
 * for a report id made for this scan: if the id already names a stored
 * report, the removal deletes that report.
 */
export async function persistFreshReportV3(
  stores: Pick<V3RuntimeContext, "blobStore" | "reportIndex">,
  report: ScanReportV3,
  meta: { visibility: IndexedReportVisibilityV3; expiresAt?: string | null; maxCount?: number | null }
): Promise<string> {
  const leaseKey = expiringRetentionBlobKeyV3(report.reportId);
  const targetKey = reportBlobKeyV3(report.reportId);
  const expiresAt = canonicalReportExpiryV3(meta.expiresAt);
  let wroteLease = false;
  let saveAttempted = false;
  let r2Key: string | null = null;
  try {
    // Write the durable expiry lease BEFORE writing report JSON so a crash or
    // failed rollback can never strand an expiring blob outside cleanup.
    if (expiresAt !== null) {
      await stores.blobStore.putJson(
        leaseKey,
        JSON.stringify({
          reportId: report.reportId,
          expiresAt,
          // A refused save must stay unreadable even if rollback fails and
          // an operator subsequently removes the cap.
          ...(meta.maxCount != null ? { requiresIndex: true } : {})
        })
      );
      wroteLease = true;
    }
    const cleanReport = redactScanReportV3(report);
    saveAttempted = true;
    r2Key = await saveReportV3(stores.blobStore, cleanReport);
    if (expiresAt === null) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    await stores.reportIndex.indexReport(cleanReport, { r2Key, ...meta, expiresAt });
  } catch (error) {
    await stores.reportIndex.deleteReportRows(report.reportId).catch(() => {});
    let reportDeleted = !saveAttempted;
    if (saveAttempted) {
      try {
        await stores.blobStore.delete(r2Key ?? targetKey);
        reportDeleted = true;
      } catch {
        reportDeleted = false;
      }
    }
    // Keep the retention lease whenever report JSON deletion failed so a
    // subsequent post-expiry cleanup removes every remaining object.
    if (wroteLease && reportDeleted) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    throw error;
  }
  return r2Key;
}

export { V3_REPORT_RETENTION_MS };

// v1.0.0 already wrote an expiry lease for every live share. Only older
// reports can legitimately need the unleased seven-day fallback. Without
// this boundary an incomplete restore can resurrect a short or refused save.
const LEASE_REQUIRED_FROM_UTC_DAY = "20261212";

export type ServableReportV3 = {
  report: ScanReportV3;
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

/**
 * The one rule for what a read by report id may serve. With an index row: the
 * stored report while the row is live. With no row, because the index write
 * never finished or the index itself was lost (an index on a container's own
 * disk keeps no row across containers; each new one indexes only the committed
 * seed reports, best effort): a committed seed report, read
 * from the seed files and checked against the manifest's digest, or else a
 * stored report inside both its saved lease and the scan-time fallback window.
 * Capped shares require a committed row for admission.
 * Anything else is not found. An index or storage read error rejects.
 */
async function inspectLocalSeedManifestFreshnessV3(
  seedDir: string,
  reportId: string,
  sources: {
    reportIndex?: Pick<D1ReportIndexStoreV3, "getSeedManifestWatermark">;
    blobStore?: Pick<BlobStoreV3, "getJson"> & Partial<Pick<BlobStoreV3, "listKeys">>;
  }
): Promise<{
  localManifest: V3SeedManifestV3 | null;
  retiredBySharedWatermark: boolean;
  supersededForReport: boolean;
  manifestOlder: boolean;
  sharedExpectedDigest: string | null;
}> {
  const localManifest = await readSeedManifestV3(seedDir);
  if (!localManifest) {
    return {
      localManifest,
      retiredBySharedWatermark: false,
      supersededForReport: false,
      manifestOlder: false,
      sharedExpectedDigest: null
    };
  }
  const inLocalManifest = localManifest.reports.some(
    (entry) => Boolean(entry) && typeof entry.reportId === "string" && entry.reportId === reportId
  );
  const localEffectiveMs = resolveManifestEffectiveTimeMsV3(localManifest);
  if (!Number.isFinite(localEffectiveMs)) {
    return {
      localManifest,
      retiredBySharedWatermark: false,
      supersededForReport: false,
      manifestOlder: false,
      sharedExpectedDigest: null
    };
  }

  let sharedWatermark: SharedSeedManifestWatermarkV3 | null = null;
  let indexWatermarkIso: string | null = null;
  try {
    if (sources.blobStore) {
      sharedWatermark = await readSharedSeedWatermarkV3(sources.blobStore, { requireComplete: true });
    }
    if (typeof sources.reportIndex?.getSeedManifestWatermark === "function") {
      indexWatermarkIso = await sources.reportIndex.getSeedManifestWatermark();
    }
  } catch {
    // A valid local digest proves the bytes, not that this seed is still
    // published. Independent reports do not rely on a local seed fallback.
    if (inLocalManifest) {
      throw new PublicFacingError("The current version of this report could not be verified. Try again later.", 503);
    }
  }
  const sharedMs = sharedWatermark ? Date.parse(sharedWatermark.effectiveAt) : Number.NaN;
  const indexMs = indexWatermarkIso ? Date.parse(indexWatermarkIso) : Number.NaN;

  const sharedNewer = Number.isFinite(sharedMs) && sharedMs > localEffectiveMs;
  const indexNewer = Number.isFinite(indexMs) && indexMs > localEffectiveMs;
  const manifestOlder = sharedNewer || indexNewer;
  // A newer shared seed manifest can retire a report only when that report
  // belonged to our older local seed manifest; operator-published corpus
  // reports that never belonged to either seed manifest stay servable.
  const retiredBySharedWatermark =
    inLocalManifest && sharedNewer && !sharedWatermark!.manifestReportIds.includes(reportId);
  const rawSharedDigest = sharedNewer ? sharedWatermark?.manifestReportDigests?.[reportId] : undefined;
  const sharedExpectedDigest =
    typeof rawSharedDigest === "string" && /^[a-f0-9]{64}$/i.test(rawSharedDigest)
      ? rawSharedDigest.toLowerCase()
      : null;
  const supersededForReport = sharedNewer ? retiredBySharedWatermark : indexNewer;

  return {
    localManifest,
    retiredBySharedWatermark,
    supersededForReport,
    manifestOlder,
    sharedExpectedDigest
  };
}

async function loadIndexedPrimaryReportV3(
  blobStore: BlobStoreV3,
  reportId: string,
  r2Key: string
): Promise<ScanReportV3 | null> {
  const legacyKey = reportBlobKeyV3(reportId);
  if (r2Key && r2Key !== legacyKey && isValidReportBlobKeyForIdV3(reportId, r2Key)) {
    const atDigestKey = await loadReportAtKeyV3(blobStore, reportId, r2Key);
    if (atDigestKey !== null) return atDigestKey;
  }
  return loadReportV3(blobStore, reportId);
}

export async function loadServableReportV3(
  ctx: Pick<V3RuntimeContext, "blobStore" | "reportIndex" | "seedDir"> & Partial<Pick<V3RuntimeContext, "sharePolicy">>,
  reportId: string,
  nowMs = Date.now()
): Promise<ServableReportV3 | null> {
  const stored = await loadVerifiedReportV3(ctx, reportId, nowMs);
  if (!stored) return null;
  // Apply current privacy rules to every read, including older and unindexed
  // reports, only after checking the original payload and retention metadata.
  const report = redactScanReportV3(stored.report);
  assertNoUnredactedSecretsV3(report);
  return { ...stored, report };
}

async function loadVerifiedReportV3(
  ctx: Pick<V3RuntimeContext, "blobStore" | "reportIndex" | "seedDir"> & Partial<Pick<V3RuntimeContext, "sharePolicy">>,
  reportId: string,
  nowMs: number
): Promise<ServableReportV3 | null> {
  const nowIso = new Date(nowMs).toISOString();
  const state = maintenance.get(ctx.reportIndex);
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
      // A manifest-verified committed seed file is the canonical copy for a live
      // corpus row when it matches the indexed digest (or when our local manifest
      // is current and primary storage is unavailable/stale). Never serve an older
      // container's local seed file over a newer promoted digest for the same ID.
      const freshness = await inspectLocalSeedManifestFreshnessV3(ctx.seedDir, reportId, {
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
        const authoritativeKey = reportDigestBlobKeyV3(reportId, freshness.sharedExpectedDigest);
        const storedNewer = await loadIndexedPrimaryReportV3(ctx.blobStore, reportId, authoritativeKey);
        if (
          storedNewer &&
          storedNewer.reportId === reportId &&
          storedReportV3Digest(storedNewer) === freshness.sharedExpectedDigest
        ) {
          return { report: storedNewer, visibility: "corpus", expiresAt: meta.expiresAt };
        }
        if (storedNewer) {
          throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against newer shared watermark.`);
        }
        return null;
      }
      const seed = !freshness.supersededForReport
        ? await loadReportV3(createReadOnlySeedBlobStoreV3(ctx.seedDir, freshness.localManifest), reportId)
        : null;
      if (seed && !isPendingReportDigestV3(meta.reportDigest) && storedReportV3Digest(seed) === meta.reportDigest) {
        return { report: seed, visibility: "corpus", expiresAt: meta.expiresAt };
      }
      if (!isPendingReportDigestV3(meta.reportDigest)) {
        try {
          const stored = await loadIndexedPrimaryReportV3(ctx.blobStore, reportId, meta.r2Key);
          if (stored && stored.reportId === reportId && storedReportV3Digest(stored) === meta.reportDigest) {
            return { report: stored, visibility: "corpus", expiresAt: meta.expiresAt };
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
    if (isPendingReportDigestV3(meta.reportDigest)) return null;
    const stored = await loadIndexedPrimaryReportV3(ctx.blobStore, reportId, meta.r2Key);
    if (!stored) return null;
    if (stored.reportId !== reportId || storedReportV3Digest(stored) !== meta.reportDigest) {
      throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against index metadata.`);
    }
    return { report: stored, visibility: meta.visibility, expiresAt: meta.expiresAt };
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
      const authoritativeKey = reportDigestBlobKeyV3(reportId, freshness.sharedExpectedDigest);
      const storedNewer = await loadIndexedPrimaryReportV3(ctx.blobStore, reportId, authoritativeKey);
      if (
        storedNewer &&
        storedNewer.reportId === reportId &&
        storedReportV3Digest(storedNewer) === freshness.sharedExpectedDigest
      ) {
        return { report: storedNewer, visibility: "corpus", expiresAt: null };
      }
      if (storedNewer) {
        throw new Error(`Stored ScanReportV3 ${reportId} integrity mismatch against newer shared watermark.`);
      }
      return null;
    }
    if (!freshness.supersededForReport && !freshness.manifestOlder) {
      const seed = await loadReportV3(createReadOnlySeedBlobStoreV3(ctx.seedDir, freshness.localManifest), reportId);
      if (seed) return { report: seed, visibility: "corpus", expiresAt: null };
    }
  }
  // An unindexed share is outside the count and may be an unfinished save.
  if (ctx.sharePolicy?.maxCount != null) return null;
  // Cleanup removes JSON before its lease. Read the lease first so a
  // concurrent cleanup cannot make a short-lived report look unleased.
  let leaseExpiryMs = Infinity;
  const rawLease = await ctx.blobStore.getJson(expiringRetentionBlobKeyV3(reportId));
  if (rawLease === null && reportId.slice(0, 8) >= LEASE_REQUIRED_FROM_UTC_DAY) return null;
  if (rawLease !== null) {
    let lease: { reportId?: unknown; requiresIndex?: unknown; expiresAt?: unknown } | null;
    try {
      lease = JSON.parse(rawLease);
    } catch {
      return null;
    }
    if (lease?.reportId !== reportId || lease.requiresIndex !== undefined || typeof lease.expiresAt !== "string") return null;
    leaseExpiryMs = parseReportExpiryMsV3(lease.expiresAt);
    if (!(leaseExpiryMs > nowMs)) return null;
  }
  const stored = await loadReportV3(ctx.blobStore, reportId);
  if (!stored) return null;
  const servedUntilMs = Math.min(leaseExpiryMs, Date.parse(stored.scannedAt) + V3_REPORT_RETENTION_MS);
  if (!(servedUntilMs > nowMs)) return null;
  return { report: stored, visibility: null, expiresAt: new Date(servedUntilMs).toISOString() };
}

export function resolveV3DataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SITE_BEHAVIOR_LAB_V3_DATA_DIR?.trim();
  if (configured) return path.resolve(configured);
  // Inside the production Docker / Cloudflare Container image (`USER pwuser`),
  // `/app` is read-only while `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR` is writable
  // and backed by the container volume. Store v3 state under `<report-store>/v3`.
  const reportStoreDir = env.SITE_BEHAVIOR_LAB_REPORT_STORE_DIR?.trim();
  if (reportStoreDir) return path.join(path.resolve(reportStoreDir), "v3");
  return path.resolve(process.cwd(), ".sbl-v3-data");
}

export function resolveV3SeedDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.SITE_BEHAVIOR_LAB_V3_SEED_DIR?.trim();
  if (configured) {
    if (/^(?:0|false|none|off)$/i.test(configured)) return null;
    const resolved = path.resolve(configured);
    return existsSync(path.join(resolved, "manifest.json")) ? resolved : null;
  }

  const bases = [process.cwd()];
  if (typeof __dirname === "string" && __dirname.length > 0) {
    bases.push(__dirname);
  }
  for (const start of bases) {
    let dir = path.resolve(start);
    for (let depth = 0; depth < 6; depth += 1) {
      const candidate = path.join(dir, "public", "v3");
      if (existsSync(path.join(candidate, "manifest.json"))) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

export function resolveD1HttpConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CloudflareD1HttpConfigV3 | undefined {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const databaseId = env.CLOUDFLARE_D1_DATABASE_ID?.trim();
  const apiToken = env.CLOUDFLARE_D1_API_TOKEN?.trim() || env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !databaseId || !apiToken) return undefined;
  return {
    accountId,
    databaseId,
    apiToken,
    endpointBase: env.CLOUDFLARE_API_BASE_URL?.trim() || undefined
  };
}

export function resolveBlobStoreFromEnv(env: NodeJS.ProcessEnv = process.env): BlobStoreV3 {
  const backend = env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND?.trim().toLowerCase() ?? "";
  const endpoint = env.SITE_BEHAVIOR_LAB_R2_ENDPOINT?.trim() ?? "";
  const bucket = env.SITE_BEHAVIOR_LAB_R2_BUCKET?.trim() ?? "";
  const accessKeyId = env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY?.trim() ?? "";

  // Honor explicit backend selection first so shipped filesystem examples
  // (which include a default SITE_BEHAVIOR_LAB_R2_BUCKET placeholder) keep
  // working while explicit R2 or partial R2 credentials fail closed.
  if (backend === "filesystem") {
    return createFsBlobStoreV3(path.join(resolveV3DataDir(env), "blobs"));
  }
  if (backend === "r2") {
    const missing: string[] = [];
    if (!endpoint) missing.push("SITE_BEHAVIOR_LAB_R2_ENDPOINT");
    if (!bucket) missing.push("SITE_BEHAVIOR_LAB_R2_BUCKET");
    if (!accessKeyId) missing.push("SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID");
    if (!secretAccessKey) missing.push("SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY");
    if (missing.length > 0) {
      throw new Error(
        `SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2 requires complete R2 configuration; missing ${missing.join(", ")}.`
      );
    }
    return createS3R2BlobStoreV3({ endpoint, bucket, accessKeyId, secretAccessKey });
  }
  if (backend !== "") {
    throw new Error(
      `Unsupported SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND="${backend}" (expected "filesystem" or "r2").`
    );
  }

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return createS3R2BlobStoreV3({ endpoint, bucket, accessKeyId, secretAccessKey });
  }
  // When backend is unset, active R2 connection/credential vars without the
  // complete quartet must fail closed rather than silently writing to disk.
  if (endpoint || accessKeyId || secretAccessKey) {
    const missing: string[] = [];
    if (!endpoint) missing.push("SITE_BEHAVIOR_LAB_R2_ENDPOINT");
    if (!bucket) missing.push("SITE_BEHAVIOR_LAB_R2_BUCKET");
    if (!accessKeyId) missing.push("SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID");
    if (!secretAccessKey) missing.push("SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY");
    throw new Error(
      `Partial R2 configuration detected (missing ${missing.join(", ")}); complete all four SITE_BEHAVIOR_LAB_R2_* variables or set SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=filesystem.`
    );
  }
  return createFsBlobStoreV3(path.join(resolveV3DataDir(env), "blobs"));
}

export function resolveBrowserRenderingFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CloudflareBrowserRenderingConfig | undefined {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = env.CLOUDFLARE_BROWSER_RENDERING_API_TOKEN?.trim() || env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) return undefined;
  return {
    accountId,
    apiToken,
    endpointBase: env.CLOUDFLARE_API_BASE_URL?.trim() || undefined
  };
}

export function resolveRegionalUpstreamsFromEnv(
  env: NodeJS.ProcessEnv = process.env
): RegionalWorkerUpstreamConfigV3[] {
  const raw = env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: RegionalWorkerUpstreamConfigV3[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (
        (obj.region === "us-east" || obj.region === "eu-central" || obj.region === "ap-northeast") &&
        typeof obj.endpointUrl === "string" &&
        /^https:\/\//i.test(obj.endpointUrl) &&
        typeof obj.hmacSecret === "string" &&
        obj.hmacSecret.length >= 16
      ) {
        valid.push({
          region: obj.region,
          endpointUrl: obj.endpointUrl,
          hmacSecret: obj.hmacSecret,
          timeoutMs: typeof obj.timeoutMs === "number" ? obj.timeoutMs : undefined
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

const SEED_RETRY_DELAY_MS = 30_000;

// Keep a failed seed load separate from a failed runtime. Reports and scans
// can still use the same open store. Concurrent corpus readers join one pass
// and never see the intermediate rows of a failed or running hydration.
function createSeedCorpusCheck(
  reportIndex: D1ReportIndexStoreV3,
  seedDir: string,
  primaryBlobStore: BlobStoreV3,
  state: RuntimeMaintenance
): NonNullable<V3RuntimeContext["ensureSeedCorpus"]> {
  let ready = false;
  let retryAt = 0;
  return async () => {
    if (state.closing) return { retryAfterSeconds: 1 };
    if (!ready && Date.now() >= retryAt) {
      state.seedPass ??= Promise.allSettled(state.prunes)
        .then(() => runSeedHydration(reportIndex, seedDir, primaryBlobStore))
        .then(({ complete }) => { ready = complete; })
        .catch(() => { ready = false; })
        .finally(() => {
          if (!ready) retryAt = Date.now() + SEED_RETRY_DELAY_MS;
          state.seedPass = undefined;
        });
      await state.seedPass;
    }
    return ready ? null : { retryAfterSeconds: Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)) };
  };
}

export async function getV3RuntimeContext(env: NodeJS.ProcessEnv = process.env): Promise<V3RuntimeContext> {
  const dataDir = resolveV3DataDir(env);
  const seedDir = resolveV3SeedDir(env);
  const d1Config = resolveD1HttpConfigFromEnv(env);
  const envKey = [
    dataDir,
    seedDir ?? "",
    env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ENDPOINT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_BUCKET ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID ? "r2ak" : "",
    env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY ? "r2sk" : "",
    env.CLOUDFLARE_ACCOUNT_ID ?? "",
    env.CLOUDFLARE_D1_DATABASE_ID ?? "",
    env.CLOUDFLARE_D1_API_TOKEN ? "d1tok" : env.CLOUDFLARE_API_TOKEN ? "cftok" : "",
    env.CLOUDFLARE_API_BASE_URL ?? "",
    env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON ?? ""
  ].join("|");

  if (cachedContextPromise && cachedDataDirKey === envKey) {
    return cachedContextPromise;
  }

  const previous = cachedContextPromise;
  cachedDataDirKey = envKey;
  cachedContextPromise = (async () => {
    if (previous) {
      try {
        await (await previous).close();
      } catch {}
    }

    // Validate the selected blob store BEFORE creating or opening a local
    // SQLite file so misconfigured explicit R2 settings fail closed with zero
    // local disk side effects.
    const primaryBlobStore = resolveBlobStoreFromEnv(env);
    const indexBackend: "d1-http" | "sqlite" = d1Config ? "d1-http" : "sqlite";
    const { store: reportIndex, close } = d1Config
      ? await openCloudflareD1HttpReportIndex(d1Config)
      : await openNodeSqliteReportIndex(path.join(dataDir, "v3-index.sqlite"));

    const blobStore = seedDir
      ? createLayeredBlobStoreV3(primaryBlobStore, createReadOnlySeedBlobStoreV3(seedDir), {
          shouldSuppressFallback: async (key) => {
            const m = /^v3\/reports\/(\d{8}-[a-f0-9]{16,64})(?:\.[a-f0-9]{64})?\.json$/.exec(key);
            if (!m) return false;
            const freshness = await inspectLocalSeedManifestFreshnessV3(seedDir, m[1], {
              reportIndex,
              blobStore: primaryBlobStore
            });
            return freshness.supersededForReport || freshness.manifestOlder;
          }
        })
      : primaryBlobStore;

    const state: RuntimeMaintenance = { prunes: new Set() };
    maintenance.set(reportIndex, state);
    const ensureSeedCorpus = seedDir ? createSeedCorpusCheck(reportIndex, seedDir, primaryBlobStore, state) : undefined;

    const runtimeCtx: V3RuntimeContext = {
      blobStore,
      reportIndex,
      indexBackend,
      sharePolicy: resolveV3SharePolicy(env, indexBackend),
      seedDir,
      ensureSeedCorpus,
      browserRendering: resolveBrowserRenderingFromEnv(env),
      regionalUpstreams: resolveRegionalUpstreamsFromEnv(env),
      dataDir,
      close() {
        if (cachedContextPromise === opening) cachedDataDirKey = null;
        state.closing ??= Promise.allSettled([state.seedPass, ...state.prunes]).then(() => close());
        return state.closing;
      }
    };
    // Opening a store is sufficient for scans and independent shares. Only
    // callers that need the complete corpus join the initial pass or retry.
    if (ensureSeedCorpus) void ensureSeedCorpus().then(() => maybePruneExpiredV3Reports(runtimeCtx));
    else void maybePruneExpiredV3Reports(runtimeCtx);
    return runtimeCtx;
  })();

  const opening = cachedContextPromise;
  opening.catch(() => {
    if (cachedContextPromise !== opening) return;
    cachedContextPromise = null;
    cachedDataDirKey = null;
  });

  return cachedContextPromise;
}

/**
 * Open a strictly local filesystem + SQLite v3 runtime context for CLI
 * `--index`, ignoring any Cloudflare D1 or R2 credentials present in the shell
 * environment so local CLI scans never write to shared remote storage.
 */
export async function openLocalV3RuntimeContext(
  env: NodeJS.ProcessEnv = process.env
): Promise<V3RuntimeContext> {
  const dataDir = resolveV3DataDir(env);
  const { store: reportIndex, close } = await openNodeSqliteReportIndex(
    path.join(dataDir, "v3-index.sqlite")
  );
  const blobStore = createFsBlobStoreV3(path.join(dataDir, "blobs"));
  return {
    blobStore,
    reportIndex,
    indexBackend: "sqlite",
    sharePolicy: resolveV3SharePolicy({ ...env, SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem" }, "sqlite"),
    seedDir: null,
    regionalUpstreams: [],
    dataDir,
    close
  };
}

/** Forget every earlier prune pass, so a test does not depend on the tests before it. */
export function resetV3ExpiredPruneForTests(): void {
  nextExpiredPruneAtMs = 0;
  expiredPruneInFlight = null;
}

export async function resetV3RuntimeContextForTests(): Promise<void> {
  if (!cachedContextPromise) return;
  const p = cachedContextPromise;
  cachedContextPromise = null;
  cachedDataDirKey = null;
  try {
    const ctx = await p;
    await ctx.close();
  } catch {}
}

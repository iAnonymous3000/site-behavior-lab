import { PublicFacingError } from "../../public-errors";
import {
  createLayeredBlobStoreV3,
  createReadOnlySeedBlobStoreV3,
  readSeedManifestV3,
  readSharedSeedWatermarkV3,
  type BlobStoreV3,
  type SharedSeedManifestWatermarkV3,
  type V3SeedManifestV3
} from "../storage/blob-store";
import type { D1ReportIndexStoreV3 } from "../storage/report-index";
import { resolveManifestEffectiveTimeMsV3 } from "./seed-corpus";

type GenerationSource = Pick<BlobStoreV3, "getJson" | "listKeys">;
type Batch = { queued: boolean; result: Promise<SharedSeedManifestWatermarkV3 | null> };
const pending = new WeakMap<GenerationSource, Batch>();
const MAX_BATCH_WAIT_MS = 100;

// A withdrawal may have happened since an in-flight read began. Collect
// later callers for the next read instead. Bound the extra queue time so
// even a stalled lookup cannot block later generations.
export function currentSeedGenerationV3(store: GenerationSource) {
  const prior = pending.get(store);
  if (prior?.queued) return prior.result;
  const ready = new Promise<void>(resolve => {
    if (!prior) {
      setImmediate(resolve);
      return;
    }
    const timer = setTimeout(resolve, MAX_BATCH_WAIT_MS);
    const start = () => { clearTimeout(timer); resolve(); };
    void prior.result.then(start, start);
  });
  const batch: Batch = {
    queued: true,
    result: ready.then(async () => {
      batch.queued = false;
      try {
        return await readSharedSeedWatermarkV3(store, { requireComplete: true });
      } finally {
        if (pending.get(store) === batch) pending.delete(store);
      }
    })
  };
  pending.set(store, batch);
  return batch.result;
}

/** Verify the generation on each read, even when the local file digest matches. */
export async function inspectLocalSeedManifestFreshnessV3(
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
      sharedWatermark = await currentSeedGenerationV3(sources.blobStore);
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

/** Layered blob reads use the same withdrawal and correction checks as direct reads. */
export function withVerifiedSeedFallbackV3(
  primaryBlobStore: BlobStoreV3,
  reportIndex: Pick<D1ReportIndexStoreV3, "getSeedManifestWatermark">,
  seedDir: string
): BlobStoreV3 {
  return createLayeredBlobStoreV3(primaryBlobStore, createReadOnlySeedBlobStoreV3(seedDir), {
    shouldSuppressFallback: async (key) => {
      const m = /^v3\/reports\/(\d{8}-[a-f0-9]{16,64})(?:\.[a-f0-9]{64})?\.json$/.exec(key);
      if (!m) return false;
      const freshness = await inspectLocalSeedManifestFreshnessV3(seedDir, m[1], {
        reportIndex,
        blobStore: primaryBlobStore
      });
      return freshness.supersededForReport || freshness.manifestOlder;
    }
  });
}

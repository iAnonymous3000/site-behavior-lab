import { assertSafeReportIdV3, deleteCachedReportPdfsV3, type BlobStoreV3 } from "./blob-store";
import { PDF_RENDERER_VERSIONS_EVER_USED_V3 } from "../pdf-renderer-version";

type PdfStore = Pick<BlobStoreV3, "delete" | "listKeys">;
const prefix = "v3/pdfs/";
const pageLimit = 1_000;

// Scope a snapshot to one maintenance pass. No persistent caches for new
// expiring links, but an older renderer may have left a PDF. Match the ID
// boundary exactly, including for historical IDs with a shorter suffix.
async function inventory(store: PdfStore) {
  if (!store.listKeys) return null;
  const reports = new Map<string, Set<string>>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 8; page++) {
    const result = await store.listKeys(prefix, { cursor, limit: pageLimit });
    if (result.keys.length > pageLimit) throw Error("Oversized PDF inventory");
    for (const key of result.keys) {
      const id = /^v3\/pdfs\/(?:v[0-9]+\/)?(\d{8}-[a-f0-9]{16,64})(?:-[a-f0-9]{64})?\.pdf$/.exec(key)?.[1];
      if (!id) continue;
      let keys = reports.get(id);
      if (!keys) reports.set(id, keys = new Set());
      keys.add(key);
    }
    if (!result.cursor) return reports;
    if (seen.has(result.cursor) || !result.keys.length) throw Error("Incomplete PDF inventory");
    seen.add(result.cursor);
    cursor = result.cursor;
  }
  // An unusually large cache still gets the narrower per-report lookup.
  // A partial snapshot never authorizes dropping the cleanup record.
  return null;
}

// A failed shared listing says nothing about the current row. A retry
// consumes the same pass budget as the first request.
export class PdfInventoryUnavailable extends Error {}

async function readInventory(store: PdfStore) {
  try { return await inventory(store); }
  catch {
    try { return await inventory(store); }
    catch { throw new PdfInventoryUnavailable("PDF inventory unavailable"); }
  }
}

export function createPdfCleanupV3(store: PdfStore, mode: "expired" | "seed" = "expired") {
  let snapshot: ReturnType<typeof inventory> | undefined;
  return async (reportId: string, reportDigest?: string): Promise<boolean> => {
    assertSafeReportIdV3(reportId);
    const attempt = snapshot ??= readInventory(store);
    const files = await attempt.catch(error => {
      if (attempt === snapshot) snapshot = undefined;
      throw error;
    });
    if (!files) {
      await deleteCachedReportPdfsV3(store, reportId, { reportDigest });
      return false;
    }
    const found = new Set(files.get(reportId));
    if (mode === "seed" && store.listKeys) {
      // Only permanent corpus reports can acquire a new PDF during the
      // pass. During rollout either of the last two renderers can write.
      for (const version of PDF_RENDERER_VERSIONS_EVER_USED_V3.slice(-2)) {
        const stem = prefix + version + "/" + reportId + "-";
        const listed = await store.listKeys(stem, { limit: pageLimit });
        if (listed.cursor || listed.keys.length > pageLimit) throw Error("Incomplete seed PDF list");
        for (const key of listed.keys) {
          if (key.startsWith(stem) && /^[a-f0-9]{64}\.pdf$/.test(key.slice(stem.length))) found.add(key);
        }
      }
    }
    const keys = [...found];
    for (let i = 0; i < keys.length; i += 4) {
      // Drain the entire batch before yielding control to the next report.
      const results = await Promise.allSettled(keys.slice(i, i + 4).map(key => store.delete(key)));
      const failed = results.find(r => r.status === "rejected");
      if (failed) throw failed.reason;
    }
    return keys.length > 0;
  };
}

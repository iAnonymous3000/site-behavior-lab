/**
 * Lightweight server-side reader for committed `public/v3/corpus-snapshot.json`
 * used to enrich static site profiles (`/sites/[domain]`) with deep multi-arm
 * signal summaries and links to interactive reports.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { siteProfileKey } from "../site-profile";
import type { IndexedReportRowV3 } from "./schema";

type PublicSeedSnapshotFile = {
  schemaVersion?: number;
  items?: IndexedReportRowV3[];
};

let cachedByDomain: ReadonlyMap<string, IndexedReportRowV3> | null = null;

// Profile aliases can name the same site. Keep the original row for the v3
// history link, whose route uses the scanner's canonical domain verbatim.
export function indexSeededV3Profiles(items: readonly IndexedReportRowV3[]): ReadonlyMap<string, IndexedReportRowV3> {
  const index = new Map<string, IndexedReportRowV3>();
  for (const item of items) {
    const key = typeof item?.canonicalDomain === "string" ? siteProfileKey(item.canonicalDomain) : null;
    if (!key) continue;
    const previous = index.get(key);
    if (!previous || item.scannedAt > previous.scannedAt ||
        (item.scannedAt === previous.scannedAt && item.reportId > previous.reportId)) {
      index.set(key, item);
    }
  }
  return index;
}

function loadSeedSnapshotMap(): ReadonlyMap<string, IndexedReportRowV3> {
  if (cachedByDomain) return cachedByDomain;
  const filePath = path.join(process.cwd(), "public", "v3", "corpus-snapshot.json");
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as PublicSeedSnapshotFile;
      if (parsed?.schemaVersion === 1 && Array.isArray(parsed.items)) {
        cachedByDomain = indexSeededV3Profiles(parsed.items);
        return cachedByDomain;
      }
    } catch {
      // Ignore corrupt/missing optional snapshot; site profiles render normally without it.
    }
  }
  cachedByDomain = new Map();
  return cachedByDomain;
}

export function findSeededV3SiteSnapshot(canonicalDomain: string): IndexedReportRowV3 | null {
  const key = siteProfileKey(canonicalDomain);
  return key ? loadSeedSnapshotMap().get(key) ?? null : null;
}

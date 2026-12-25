/**
 * Lightweight server-side reader for committed `public/v3/corpus-snapshot.json`
 * used to enrich static site profiles (`/sites/[domain]`) with deep multi-arm
 * signal summaries and links to interactive reports.
 */

import { getPublicSuffix } from "tldts";
import { V3_REPORT_ID_RE } from "./report-id";
import { existsSync, readFileSync } from "node:fs";
import { parseStrictJson } from "../strict-json";
import path from "node:path";
import { safeParseUrl } from "../report-url";
import { siteProfileKey } from "../site-profile";
import { scanDate } from "../status-snapshot-v3";
import { redactUrlV3 } from "./redaction";
import type { IndexedReportRowV3 } from "./schema";
import type { HomeLibrary, HomepageDiscovery, HomeSite, PublishedVisit } from "../homepage-discovery";

type PublicSeedSnapshotFile = {
  schemaVersion?: number;
  items?: IndexedReportRowV3[];
};

let cachedByDomain: ReadonlyMap<string, IndexedReportRowV3> | null = null;

// Compare visits, never their publication dates. A tie or an unknown date
// cannot support a claim that the seeded report is newer than the archive.
export function isNewerSeededV3Report(
  snapshot: Pick<IndexedReportRowV3, "scannedAt"> | null | undefined,
  archivedAt: string | null | undefined
): boolean {
  return !!snapshot && scanDate(snapshot.scannedAt) && !!archivedAt &&
    Date.parse(snapshot.scannedAt) > Date.parse(archivedAt);
}

// A snapshot address is display evidence, never a navigation target. Keep
// generalized paths, but do not serialize an unredacted URL into the page.
function publishedSiteKey(row: IndexedReportRowV3): string | null {
  if (row?.visibility !== "corpus" || !scanDate(row.scannedAt) ||
      typeof row.reportId !== "string" || !V3_REPORT_ID_RE.test(row.reportId) ||
      typeof row.canonicalDomain !== "string" || typeof row.finalUrl !== "string" ||
      !/^https?:\/\//.test(row.finalUrl) || /[?#\s\\]/.test(row.finalUrl)) return null;
  const url = safeParseUrl(row.finalUrl);
  if (!url || url.username || url.password || redactUrlV3(row.finalUrl) !== url.href) return null;
  const key = siteProfileKey(row.canonicalDomain);
  return key && siteProfileKey(url.hostname) === key ? key : null;
}

// Profile aliases can name the same site. Keep the original row for the v3
// history link, whose route uses the scanner's canonical domain verbatim.
export function indexSeededV3Profiles(items: readonly IndexedReportRowV3[]): ReadonlyMap<string, IndexedReportRowV3> {
  const index = new Map<string, IndexedReportRowV3>();
  for (const item of items) {
    const key = publishedSiteKey(item);
    if (!key) continue;
    const previous = index.get(key);
    if (!previous || item.scannedAt > previous.scannedAt ||
        (item.scannedAt === previous.scannedAt && item.reportId > previous.reportId)) {
      index.set(key, item);
    }
  }
  return index;
}

export function loadSeedSnapshotMap(): ReadonlyMap<string, IndexedReportRowV3> {
  if (cachedByDomain) return cachedByDomain;
  const filePath = path.join(process.cwd(), "public", "v3", "corpus-snapshot.json");
  if (existsSync(filePath)) {
    try {
      const parsed = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(filePath))) as PublicSeedSnapshotFile;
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

/** Keep the archive figures bound to their original reports. Only the scan
 * suggestions and the sample link combine the two publication timelines. */
export function homeLibrary(
  archive: HomepageDiscovery,
  published = loadSeedSnapshotMap()
): HomeLibrary {
  const sites = new Map<string, HomeSite>(archive.knownSites.map(site => [site.domain, site]));
  let sample: PublishedVisit | null = null;
  for (const [domain, row] of published) {
    const older = sites.get(domain);
    if (publishedSiteKey(row) !== domain ||
        (older && !isNewerSeededV3Report(row, older.scannedAt))) continue;
    const visit: PublishedVisit = {
      domain,
      canonicalDomain: row.canonicalDomain,
      latestReportId: row.reportId,
      finalUrl: row.finalUrl,
      scannedAt: row.scannedAt,
      ...(row.networkProbeStatus !== "complete" && { incompleteNetwork: true }),
      ...(older && { archiveId: older.latestReportId, archivedAt: older.scannedAt })
    };
    sites.set(domain, visit);
    if (row.loadOutcome === "ok" && row.networkProbeStatus === "complete" &&
        (!sample || visit.scannedAt > sample.scannedAt ||
          (visit.scannedAt === sample.scannedAt && visit.latestReportId > sample.latestReportId))) {
      sample = visit;
    }
  }
  return { ...archive, knownSites: [...sites.values()].map(withHostScope), sample };
}

/** A report on a public suffix does not describe independently registered sites below it. */
export function withHostScope<T extends { domain: string }>(site: T): T & { hostOnly?: boolean } {
  return getPublicSuffix(site.domain, { allowPrivateDomains: true }) === site.domain
    ? { ...site, hostOnly: true }
    : site;
}

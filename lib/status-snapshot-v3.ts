import type { V3SeedManifestEntryV3 } from "./v3/storage/blob-store";

// Shared with the Node operations monitor, which loads this file without a TS build.
export type V3CorpusStatus = {
  reportCount: number;
  siteCount: number;
  /** Ascending, one newest scan per canonical domain. Equal dates can belong to different sites. */
  siteDates: string[];
  oldestScannedAt: string;
  latestScannedAt: string;
  manifestSha256: string;
};

const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const scanDate = (value: unknown): value is string =>
  typeof value === "string" && value.length === 24 && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

/** Derive both ends of the range from observations. Publication time never dates a scan. */
export function summarizeStatusManifestV3(manifest: unknown, manifestSha256: string): {
  reports: V3SeedManifestEntryV3[]; summary: V3CorpusStatus;
} {
  if (!digest(manifestSha256) || !manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      !("schemaVersion" in manifest) || manifest.schemaVersion !== 1 ||
      !("reports" in manifest) || !Array.isArray(manifest.reports) || !manifest.reports.length) {
    throw new Error("Missing v3 publication evidence");
  }
  const ids = new Set<string>();
  const newest = new Map<string, string>();
  for (const entry of manifest.reports) {
    if (!entry || typeof entry.reportId !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(entry.reportId) ||
        ids.has(entry.reportId) || entry.file !== `reports/${entry.reportId}.json` ||
        typeof entry.canonicalDomain !== "string" || entry.canonicalDomain.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(entry.canonicalDomain) ||
        !scanDate(entry.scannedAt) || !digest(entry.sha256) || !digest(entry.reportDigest) ||
        typeof entry.bytes !== "number" || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) {
      throw new Error("Invalid v3 publication evidence");
    }
    ids.add(entry.reportId);
    if (entry.scannedAt > (newest.get(entry.canonicalDomain) ?? "")) newest.set(entry.canonicalDomain, entry.scannedAt);
  }
  const siteDates = [...newest.values()].sort();
  return {
    reports: manifest.reports,
    summary: {
      reportCount: ids.size, siteCount: newest.size, siteDates,
      oldestScannedAt: siteDates[0], latestScannedAt: siteDates[siteDates.length - 1],
      manifestSha256
    }
  };
}

export function validV3Corpus(candidate: unknown): candidate is V3CorpusStatus {
  const value = candidate as Partial<V3CorpusStatus> | null;
  if (Array.isArray(value) || !Array.isArray(value?.siteDates)) return false;
  const dates = value.siteDates;
  return typeof value.reportCount === "number" && Number.isSafeInteger(value.reportCount) && value.reportCount >= dates.length &&
    value.siteCount === dates.length && dates.length > 0 && digest(value.manifestSha256) &&
    value.oldestScannedAt === dates[0] && value.latestScannedAt === dates[dates.length - 1] &&
    dates.every((date, index) => scanDate(date) && (index === 0 || dates[index - 1] <= date));
}

export function statusMatchesManifestV3(value: unknown, summary: V3CorpusStatus): value is V3CorpusStatus {
  return validV3Corpus(value) && value.manifestSha256 === summary.manifestSha256 &&
    value.reportCount === summary.reportCount && value.siteCount === summary.siteCount &&
    value.oldestScannedAt === summary.oldestScannedAt && value.latestScannedAt === summary.latestScannedAt &&
    value.siteDates.every((date, index) => date === summary.siteDates[index]);
}

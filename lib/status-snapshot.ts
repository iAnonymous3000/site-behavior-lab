import { freshnessState, PUBLIC_STATUS_MAX_CLOCK_SKEW_MS, PUBLIC_STATUS_MAX_CORPUS_AGE_MS } from "./public-status";
import { sha256BytesHex } from "./sha256";
import { parseStrictJson } from "./strict-json";
import { scanDate, statusMatchesManifestV3, summarizeStatusManifestV3, validV3Corpus, type V3CorpusStatus } from "./status-snapshot-v3";
export type { V3CorpusStatus } from "./status-snapshot-v3";

export function readStatusManifestV3(bytes: Uint8Array) {
  const manifest = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), 1024 * 1024);
  return summarizeStatusManifestV3(manifest, sha256BytesHex(bytes));
}

/** Public build evidence only; scan records and private operations never enter this response. */
export type StatusSnapshot = {
  schemaVersion: 1;
  sourceRevision: string | null;
  v3Corpus: V3CorpusStatus | null;
  // These existing aggregate fields describe the archived v1/v2 report population only.
  aggregateCohortId: string | null;
  latestAggregateEvidence: string | null;
  latestEligibleEvidence: string | null;
  newerEligibleOutsideAggregate: boolean;
  mostPagesRankElsewhere: boolean;
  categoryCohortCount: number;
  categoriesUseAggregateCohort: boolean;
  scanRankingSentence: string;
  siteCount: number;
  coverageSiteCount: number;
  v1ReportCount: number;
  v2ReportCount: number;
  aggregateSiteDates: string[];
  filterFetchedAt: string;
  filterSourceCount: number;
  filterManifestDigest: string;
  playwrightVersion: string;
  adblockEngineVersion: string;
  catalogVersion: string;
  catalogEntries: number;
};

export function readStatusSnapshot(value: unknown): StatusSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid status snapshot");
  const v = value as Record<string, unknown>;
  const countKeys = ["categoryCohortCount", "siteCount", "coverageSiteCount", "v1ReportCount", "v2ReportCount", "filterSourceCount", "catalogEntries"];
  const textKeys = ["scanRankingSentence", "filterFetchedAt", "playwrightVersion", "adblockEngineVersion", "catalogVersion"];
  const nullableTextKeys = ["aggregateCohortId", "latestAggregateEvidence", "latestEligibleEvidence"];
  if (v.schemaVersion !== 1 ||
      !(v.v3Corpus === null || validV3Corpus(v.v3Corpus)) ||
      !(v.sourceRevision === null || typeof v.sourceRevision === "string" && /^[a-f0-9]{40}$/.test(v.sourceRevision)) ||
      !countKeys.every((key) => Number.isSafeInteger(v[key]) && (v[key] as number) >= 0) ||
      !textKeys.every((key) => typeof v[key] === "string" && (v[key] as string).length > 0 && (v[key] as string).length <= 4096) ||
      !nullableTextKeys.every((key) => v[key] === null || typeof v[key] === "string" && (v[key] as string).length <= 4096) ||
      !["newerEligibleOutsideAggregate", "mostPagesRankElsewhere", "categoriesUseAggregateCohort"].every((key) => typeof v[key] === "boolean") ||
      typeof v.filterManifestDigest !== "string" || !/^[a-f0-9]{64}$/.test(v.filterManifestDigest) ||
      !Array.isArray(v.aggregateSiteDates) || v.aggregateSiteDates.length !== v.siteCount ||
      !v.aggregateSiteDates.every((date) => typeof date === "string" && date.length <= 64)) {
    throw new Error("Invalid status snapshot");
  }
  return value as StatusSnapshot;
}

/** Bind a refresh to its publisher and the manifest actually served by that publisher. */
export function verifyStatusSource(snapshot: StatusSnapshot, revision: unknown, manifestBytes?: Uint8Array): void {
  if (!snapshot.sourceRevision || snapshot.sourceRevision === "0".repeat(40) || snapshot.sourceRevision !== revision) {
    throw new Error("Status source mismatch");
  }
  const actual = snapshot.v3Corpus;
  if (actual === null) return;
  if (!manifestBytes) throw new Error("Missing v3 manifest");
  const { summary } = readStatusManifestV3(manifestBytes);
  if (!statusMatchesManifestV3(actual, summary)) {
    throw new Error("Status dates disagree with the published v3 manifest");
  }
}

/** Historical dates must agree with the cohort, but never expire on a refresh timer. */
export function archiveStatus(
  snapshot: Pick<StatusSnapshot, "siteCount" | "aggregateSiteDates" | "latestAggregateEvidence" |
    "latestEligibleEvidence" | "newerEligibleOutsideAggregate">,
  verifiedNow: number | null
): "archived" | "unknown" {
  const { siteCount, aggregateSiteDates, latestAggregateEvidence, latestEligibleEvidence } = snapshot;
  if (verifiedNow === null || !Number.isFinite(verifiedNow) || !siteCount || aggregateSiteDates.length !== siteCount ||
      !scanDate(latestEligibleEvidence) || Date.parse(latestEligibleEvidence) > verifiedNow + PUBLIC_STATUS_MAX_CLOCK_SKEW_MS ||
      !scanDate(latestAggregateEvidence) || latestAggregateEvidence > latestEligibleEvidence ||
      snapshot.newerEligibleOutsideAggregate !== (latestEligibleEvidence > latestAggregateEvidence)) return "unknown";
  let newest = "";
  for (const date of aggregateSiteDates) {
    if (!scanDate(date)) return "unknown";
    if (date > newest) newest = date;
  }
  return newest === latestAggregateEvidence ? "archived" : "unknown";
}

/** One newest observation per distinct site in the named population. */
export function corpusFreshnessCounts(dates: readonly string[], nowMs: number | null = Date.now()) {
  if (nowMs === null) return { current: 0, stale: 0, unknown: dates.length };
  const counts = { current: 0, stale: 0, unknown: 0 };
  for (const date of dates) counts[freshnessState(date, PUBLIC_STATUS_MAX_CORPUS_AGE_MS, nowMs)]++;
  return counts;
}

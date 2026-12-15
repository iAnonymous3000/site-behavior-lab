import { hasCurrentDerivedCountsV3, type IndexedReportRowV3 } from "./schema";

/**
 * Format a numeric count for an indexed corpus/history row gated on load outcome
 * and probe coverage so failed visits never read as zero and partial visits read
 * "at least N".
 */
export function formatIndexedCountV3(
  row: Pick<
    IndexedReportRowV3,
    "loadOutcome" | "networkProbeStatus" | "cookiesProbeStatus" | "adblockListsProbeStatus" | "derivedCountsVersion"
  >,
  family: "network" | "cookies" | "lists",
  count: number,
  options?: { formatNumber?: (n: number) => string }
): string {
  const formatted = options?.formatNumber ? options.formatNumber(count) : String(count);
  if (family === "lists") {
    if (row.networkProbeStatus === "unavailable" || row.adblockListsProbeStatus === "unavailable") {
      return "Unavailable";
    }
    if (row.loadOutcome !== "ok" && row.loadOutcome !== "timeout") return "Not measured";
    if (!hasCurrentDerivedCountsV3(row)) return "Unknown";
    if (!row.networkProbeStatus || !row.adblockListsProbeStatus) return "Unknown";
    if (
      row.networkProbeStatus === "partial" ||
      row.adblockListsProbeStatus === "partial" ||
      row.loadOutcome === "timeout"
    ) {
      return `at least ${formatted}`;
    }
    if (row.networkProbeStatus === "complete" && row.adblockListsProbeStatus === "complete") {
      return formatted;
    }
    return "Unknown";
  }
  const probeStatus = family === "network" ? row.networkProbeStatus : row.cookiesProbeStatus;
  if (probeStatus === "unavailable") return "Unavailable";
  if (row.loadOutcome !== "ok" && row.loadOutcome !== "timeout") return "Not measured";
  if (!probeStatus || probeStatus === "partial" || row.loadOutcome === "timeout") {
    return `at least ${formatted}`;
  }
  if (probeStatus === "complete") {
    return formatted;
  }
  return "Unknown";
}

export function formatDeltaV3(value: number | null): string {
  if (value === null) return "Not comparable";
  if (value === 0) return "no change";
  return value > 0 ? `+${value}` : String(value);
}

import {
  hasCurrentDerivedCountsV3,
  isAdblockListsUnavailableV3,
  type BeaconEventSummaryV3,
  type IndexedReportRowV3,
  type ProbeCoverageStatus,
  type ProbeCoverageV3,
  type ScanArmV3
} from "./schema";

/** A completion flag cannot erase recorded omissions or an incomplete check's reason. */
export function countProbeStatusV3(probe?: ProbeCoverageV3): ProbeCoverageStatus | undefined {
  return probe?.status === "complete" && (probe.reason || (probe.omittedCount ?? 0) !== 0)
    ? "partial"
    : probe?.status;
}

/** A fully captured message can still be unreadable. Older reports recorded
 * this only on the decoded row. Preserve the original report and prior gaps. */
export function resolveBeaconCoverageV3(
  probe: ProbeCoverageV3,
  beacons: readonly BeaconEventSummaryV3[]
): ProbeCoverageV3 {
  if (probe?.status !== "complete" || probe.reason || probe.omittedCount) return probe;
  return beacons.some(beacon => beacon.complete !== true)
    ? { status: "partial", reason: "beacon-decoding-incomplete" }
    : probe;
}

type Status = ProbeCoverageStatus | undefined;

function countDisplay(load: IndexedReportRowV3["loadOutcome"], ...statuses: Status[]) {
  const label = statuses.includes("unavailable") ? "Unavailable"
    : load !== "ok" && load !== "timeout" ? "Not measured"
    : statuses.includes("skipped") ? "Not run"
    : statuses.some(status => status !== "complete" && status !== "partial") ? "Unknown"
    : null;
  const partial = !label && (load === "timeout" || statuses.includes("partial"));
  const format = (count: number, formatNumber: (n: number) => string = String) =>
    label ?? (partial ? `at least ${formatNumber(count)}` : formatNumber(count));
  return { label, partial, format };
}

// A list-based numerator needs both checks. Its denominator needs only the
// network capture. Cookies and other independent checks keep their own status.
const NETWORK_DEPENDENT_PROBES = new Set(["adblockLists", "beacons", "cname", "keystrokes"]);

export function armCountDisplayV3(arm: ScanArmV3, name: keyof ScanArmV3["probes"]) {
  const status = name === "adblockLists" && isAdblockListsUnavailableV3(arm)
    ? "unavailable" : countProbeStatusV3(arm.probes[name]);
  return NETWORK_DEPENDENT_PROBES.has(name)
    ? countDisplay(arm.loadOutcome, status, countProbeStatusV3(arm.probes.network))
    : countDisplay(arm.loadOutcome, status);
}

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
  const { loadOutcome, networkProbeStatus, cookiesProbeStatus, adblockListsProbeStatus } = row;
  if (family === "lists") {
    const display = countDisplay(loadOutcome, networkProbeStatus, adblockListsProbeStatus);
    return display.label ?? (hasCurrentDerivedCountsV3(row) ? display.format(count, options?.formatNumber) : "Unknown");
  }
  // Older indexes retain observed network and cookie totals without coverage.
  // They support a floor, but never an exact total.
  const status = family === "network" ? networkProbeStatus : cookiesProbeStatus;
  return countDisplay(loadOutcome, status ?? "partial").format(count, options?.formatNumber);
}

export function formatDeltaV3(value: number | null): string {
  if (value === null) return "Not comparable";
  if (value === 0) return "no change";
  return value > 0 ? `+${value}` : String(value);
}

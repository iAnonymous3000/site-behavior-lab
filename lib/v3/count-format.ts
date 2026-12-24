import {
  REQUIRED_PROBES,
  formatProbeReasonV3,
  hasIncompleteScrollV3,
  hasUnverifiedDocumentV3,
  beaconEvidenceIssueV3,
  hasCurrentDerivedCountsV3,
  hasCurrentTypingCountsV3,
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

/** Only public probe names and reason labels may appear in export metadata. */
export function probeCoverageNotesV3(probes: ScanArmV3["probes"]) {
  return [...REQUIRED_PROBES, "adblockLists" as const].flatMap(probe => {
    const reading = probes[probe];
    const status = countProbeStatusV3(reading);
    if (!reading || !status || status === "complete") return [];
    return [{
      probe, status, reason: formatProbeReasonV3(reading.reason),
      ...(reading.omittedCount ? { omittedCount: reading.omittedCount } : {})
    }];
  });
}

/** A fully captured message can still be unreadable. Older reports recorded
 * this only on the decoded row. Preserve the original report and prior gaps. */
export function resolveBeaconCoverageV3(
  probe: ProbeCoverageV3,
  beacons: readonly BeaconEventSummaryV3[]
): ProbeCoverageV3 {
  // An invalid group cannot even establish its endpoint. Ordinary decoder
  // gaps, by contrast, can still support the endpoint check.
  if ((probe?.status === "complete" || (probe?.status === "partial" && probe.reason === "beacon-decoding-incomplete")) &&
      beacons.some(beaconEvidenceIssueV3)) {
    return { ...probe, status: "partial", reason: "beacon-evidence-invalid" };
  }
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
    label ?? (partial ? (count > 0 ? `at least ${formatNumber(count)}` : "Unknown") : formatNumber(count));
  return { label, partial, format };
}

// A list-based numerator needs both checks. Its denominator needs only the
// network capture. Cookies and other independent checks keep their own status.
const NETWORK_DEPENDENT_PROBES = new Set(["adblockLists", "beacons", "cname", "keystrokes"]);

export function fingerprintCoverageV3(arm: ScanArmV3): ProbeCoverageV3 {
  const probe = arm.probes.fingerprinting;
  return countProbeStatusV3(probe) === "complete" && hasUnverifiedDocumentV3(arm)
    ? { status: "partial", reason: "unreadable-frame" } : probe;
}

export function armCountDisplayV3(arm: ScanArmV3, name: keyof ScanArmV3["probes"]) {
  const status = name === "adblockLists" && isAdblockListsUnavailableV3(arm)
    ? "unavailable" : countProbeStatusV3(name === "fingerprinting" ? fingerprintCoverageV3(arm) : arm.probes[name]);
  return NETWORK_DEPENDENT_PROBES.has(name)
    ? countDisplay(arm.loadOutcome, status, countProbeStatusV3(arm.probes.network))
    : countDisplay(arm.loadOutcome, status);
}

/** The PDF and command-line summaries use the same service totals and coverage limit. */
// Missing alias checks can add services or owners. A recorded HTTP count
// remains useful even when the alias probe did not run.
export function serviceCountDisplayV3(arm: ScanArmV3) {
  const network = armCountDisplayV3(arm, "network");
  return network.label || countProbeStatusV3(arm.probes.cname) === "complete"
    ? network : countDisplay(arm.loadOutcome, "partial");
}

export function trackingCountDisplayV3(arm: ScanArmV3) {
  const lists = armCountDisplayV3(arm, "adblockLists");
  return lists.label || !hasIncompleteScrollV3(arm) ? lists : countDisplay(arm.loadOutcome, "partial");
}

export function formatEntityCountsV3(arm: ScanArmV3): string {
  const network = serviceCountDisplayV3(arm);
  if (network.label) return network.label;
  const { distinctEntities, distinctParentOrgs } = arm.summary;
  return `${network.format(distinctEntities)} ${distinctEntities === 1 ? "entity" : "entities"} / ` +
    `${network.format(distinctParentOrgs)} parent ${distinctParentOrgs === 1 ? "organization" : "organizations"}`;
}

/**
 * Format a numeric count for an indexed corpus/history row gated on load outcome
 * and probe coverage. Only a positive partial count provides a useful floor.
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

/** Shared by corpus badges and the published visit on each site profile. */
export function indexedSignalsV3(row: IndexedReportRowV3) {
  if (!hasCurrentDerivedCountsV3(row) || (row.loadOutcome !== "ok" && row.loadOutcome !== "timeout")) return null;

  // Missing coverage in older rows supports only a lower bound. An explicit
  // skipped or unavailable check cannot establish a measurement.
  const network = row.networkProbeStatus ?? "partial";
  function positiveCount(value: number, status: Status) {
    const display = countDisplay(row.loadOutcome, network, status ?? "partial");
    return value > 0 && !display.label ? display.format(value) : null;
  }
  const typing = hasCurrentTypingCountsV3(row) ? positiveCount(row.keystrokeLeaksCount, row.keystrokeProbeStatus) : null;
  const cname = positiveCount(row.cnameCloaksCount, row.cnameProbeStatus);
  const analytics = row.serverSideTaggingEndpoints > 0 && !countDisplay(row.loadOutcome, network).label;
  // The index has no fingerprinting coverage flag. Report only observations,
  // since network coverage cannot tell us how many scripts were inspected.
  const fingerprinting = row.fingerprintKindsCount > 0 ? row.fingerprintKindsCount : null;
  return typing || cname || analytics || fingerprinting ? { typing, cname, analytics, fingerprinting } : null;
}

export function formatDeltaV3(value: number | null): string {
  if (value === null) return "Not comparable";
  if (value === 0) return "no change";
  return value > 0 ? `+${value}` : String(value);
}

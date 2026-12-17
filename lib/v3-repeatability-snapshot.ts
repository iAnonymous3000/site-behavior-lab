// Check the published arithmetic without the private reports or browser receipts.
// A consistent summary cannot authenticate how the visits were made.
import { scanDate } from "./status-snapshot-v3";

const counts = ["totalRequests", "thirdPartyRequests", "thirdPartyDomains"] as const;
const failures = new Set(["refused", "timeout", "scan-failed"]);
const exclusions = new Set([
  "isolation-unconfirmed", "visit-duration-inconsistent", "phase-timing-inconsistent", "target-changed",
  "producer-or-conditions-changed", "multiple-arms", "off-site-destination", "nonstandard-baseline"
]);
const networkGaps = new Set(["load", "document-changed", "document-unverified", "no-requests", "scroll", "cache", "network"]);

function check(valid: unknown, field: string): asserts valid {
  if (!valid) throw new Error(`Invalid repeatability snapshot: ${field}`);
}

function fields<K extends string>(value: unknown, ...keys: K[]) {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), keys.join(", "));
  return value as Record<K, unknown>;
}

function triplet(value: unknown): unknown[] {
  check(Array.isArray(value) && value.length === 3, "expected three entries");
  return [value[0], value[1], value[2]];
}

function reasons(value: unknown): string[] {
  check(Array.isArray(value) && value.every(reason => typeof reason === "string" && reason.trim()) &&
    new Set(value).size === value.length, "reasons");
  return value;
}

function count(value: unknown): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0, "count");
  return value;
}

function verifyMetrics(value: unknown, slots: number[]) {
  const metrics = fields(value, "visits", "ranges", "pairs", "minimumJaccard");
  const visits = triplet(metrics.visits).map((item, index) => {
    const row = fields(item, "slot", ...counts);
    const totalRequests = count(row.totalRequests);
    const thirdPartyRequests = count(row.thirdPartyRequests);
    const thirdPartyDomains = count(row.thirdPartyDomains);
    // One request can visit more than one third-party domain through redirects.
    check(row.slot === slots[index] && totalRequests > 0 && thirdPartyRequests <= totalRequests &&
      (thirdPartyRequests === 0) === (thirdPartyDomains === 0), "visit");
    return { totalRequests, thirdPartyRequests, thirdPartyDomains };
  });
  const ranges = fields(metrics.ranges, ...counts);
  for (const key of counts) {
    const values = visits.map(visit => visit[key]);
    check(ranges[key] === Math.max(...values) - Math.min(...values), key + " range");
  }

  const pairs = triplet(metrics.pairs);
  const sizes = visits.map(visit => visit.thirdPartyDomains);
  let minimum = 1;
  const [ab, ac, bc] = [[0, 1], [0, 2], [1, 2]].map(([a, b], index) => {
    const pair = fields(pairs[index], "fromSlot", "toSlot", "common", "added", "removed", "union", "bothEmpty", "jaccard");
    const common = count(pair.common);
    const union = count(pair.union);
    check(pair.fromSlot === slots[a] && pair.toSlot === slots[b] && common <= Math.min(sizes[a], sizes[b]) &&
      pair.removed === sizes[a] - common && pair.added === sizes[b] - common && union === sizes[a] + pair.added, "pair");
    const score = union === 0 ? 1 : common / union;
    check(pair.bothEmpty === (union === 0) && pair.jaccard === score, "pair similarity");
    minimum = Math.min(minimum, score);
    return common;
  });
  // Intersections must be possible together, e.g. A=B and A=C imply B=C.
  check(ab - sizes[0] + ac <= bc && ab - sizes[1] + bc <= ac && ac - sizes[2] + bc <= ab, "inconsistent intersections");
  check(metrics.minimumJaccard === minimum, "minimum Jaccard");
  return { range: count(ranges.totalRequests), stable: minimum === 1, empty: sizes.every(n => n === 0) };
}

export function summarizeRepeatabilitySnapshot(value: unknown) {
  const hashes = ["manifestSha256", "planSha256", "ledgerSha256", "producerAndConditionsSha256"] as const;
  const data = fields(value, "schemaVersion", "scannerVersion", "buildCommit", "startedAt", "finishedAt", ...hashes, "sites");
  check(data.schemaVersion === 1 && typeof data.scannerVersion === "string" && /^sbl-v3\.\d+\.\d+$/.test(data.scannerVersion) &&
    typeof data.buildCommit === "string" && /^[a-f0-9]{40}$/.test(data.buildCommit) &&
    hashes.every(key => typeof data[key] === "string" && /^[a-f0-9]{64}$/.test(data[key])), "provenance");
  check(scanDate(data.startedAt) && scanDate(data.finishedAt) && data.startedAt < data.finishedAt, "time window");
  check(Array.isArray(data.sites) && data.sites.length > 0, "sites");
  const sites = data.sites.length;
  const domains = new Set<string>();
  let eligible = 0, recorded = 0, missing = 0, failed = 0;
  let stableRequests = 0, stableDomains = 0, allEmpty = 0, largestRange = 0;
  for (const [index, item] of data.sites.entries()) {
    const site = fields(item, "domain", "attempts", "network");
    const domain = site.domain;
    check(typeof domain === "string" && domain.length <= 253 && domain.includes(".") &&
      domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) && !domains.has(domain), "domain");
    domains.add(domain);
    const network = fields(site.network, "eligible", "reasons", "metrics");
    const siteReasons = reasons(network.reasons);
    const excluded = siteReasons.length > 0;
    check(network.eligible === !excluded && (network.metrics === null) === excluded, "network eligibility");
    const visitReasons = new Set<string>();
    let incomplete = false;
    const slots = triplet(site.attempts).map((attempt, round) => {
      const { slot, status, reasons: gaps } = fields(attempt, "slot", "status", "reasons");
      const expected = round * sites + index + 1;
      check(slot === expected && typeof status === "string", "attempt");
      const issues = reasons(gaps);
      check(issues.every(reason => networkGaps.has(reason)) && (status === "recorded" || !issues.length), "network gaps");
      check(excluded || (status === "recorded" && !issues.length), "ineligible attempt");
      if (status !== "recorded") {
        incomplete = true;
        visitReasons.add(status);
      }
      for (const issue of issues) visitReasons.add(issue);
      if (status === "recorded") recorded++;
      else if (status === "missing") missing++;
      else if (failures.has(status)) failed++;
      else check(exclusions.has(status), "status");
      return expected;
    });
    if (excluded) {
      if (incomplete) visitReasons.add("incomplete");
      else if (siteReasons.includes("destination-changed")) visitReasons.add("destination-changed");
      else if (!visitReasons.size) visitReasons.add("pair-incomparable");
      check(siteReasons.length === visitReasons.size && siteReasons.every(reason => visitReasons.has(reason)), "site reasons");
      continue;
    }
    const { range, stable, empty } = verifyMetrics(network.metrics, slots);
    eligible++;
    if (!range) stableRequests++;
    if (stable) stableDomains++;
    if (empty) allEmpty++;
    largestRange = Math.max(largestRange, range);
  }
  return {
    sites, eligible, planned: sites * 3, recorded, missing, failed, stableRequests, stableDomains, allEmpty,
    stableNonempty: stableDomains - allEmpty, varyingDomains: eligible - stableDomains,
    largestRange, changedRequests: eligible - stableRequests
  };
}

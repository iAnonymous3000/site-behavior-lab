// Offline rehearsal. An ordered list of targets assigns three consecutive
// slots to each target. Derive every denominator from that list, never from
// the reports that survived acquisition.
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { partyKey } from "../../lib/domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../../lib/report-resource-limits";
import { extractThirdPartyRedirectHopsV3 } from "../../lib/v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "../../lib/v3/schema";
import { candidateTriplet, checkBaseline, compareTriplet, families, gaps, parse, sha256, visitIdentity, visitPairs } from "./coverage";

function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    isDeepStrictEqual(Object.keys(value).sort(), keys.sort());
}

function targetsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error("Missing planned targets");
  const sites = new Set<string>();
  for (const address of value) {
    if (typeof address !== "string" || !URL.canParse(address)) throw new Error("Invalid target");
    const url = new URL(address);
    const site = partyKey(url.hostname);
    if (address !== url.origin + "/" || url.protocol !== "https:" || sites.has(site)) {
      throw new Error("Expected one canonical HTTPS homepage per site");
    }
    sites.add(site);
  }
  return value;
}

// checkBaseline already recomputed the counts. Recover just the set membership
// here, including contacted redirect hops even when the last hop was blocked.
function contactedDomains(report: ScanReportV3) {
  const domains = new Set<string>();
  for (const request of report.leadArm.network) {
    if (request.fromServiceWorker) continue;
    for (const hop of extractThirdPartyRedirectHopsV3(request, report.canonicalDomain)) {
      domains.add(hop.registrableDomain);
    }
    if (request.thirdParty && !request.shields.blocked) domains.add(request.registrableDomain);
  }
  if (domains.has("") || domains.size !== report.leadArm.summary.thirdPartyDomains) {
    throw new Error("Contacted domains disagree with the baseline summary");
  }
  return domains;
}

function measureNetwork(group: ScanReportV3[], firstSlot: number) {
  const visits = group.map(({ leadArm: { summary } }, i) => ({
    slot: firstSlot + i, totalRequests: summary.totalRequests,
    thirdPartyRequests: summary.thirdPartyRequests, thirdPartyDomains: summary.thirdPartyDomains
  }));
  const range = (key: "totalRequests" | "thirdPartyRequests" | "thirdPartyDomains") => {
    const values = visits.map(visit => visit[key]);
    return Math.max(...values) - Math.min(...values);
  };
  const sets = group.map((report, i) => ({ slot: firstSlot + i, domains: contactedDomains(report) }));
  const pairs = visitPairs(sets).map(([before, after]) => {
    const common = before.domains.intersection(after.domains).size;
    const added = after.domains.size - common, removed = before.domains.size - common;
    const union = common + added + removed;
    return {
      fromSlot: before.slot, toSlot: after.slot, common, added, removed, union,
      bothEmpty: union === 0, jaccard: union === 0 ? 1 : common / union
    };
  });
  return {
    visits, pairs, minimumJaccard: Math.min(...pairs.map(pair => pair.jaccard)),
    ranges: {
      totalRequests: range("totalRequests"), thirdPartyRequests: range("thirdPartyRequests"),
      thirdPartyDomains: range("thirdPartyDomains")
    }
  };
}

export function auditAttemptLedger(planBytes: Buffer, ledgerBytes: Buffer, read: (file: string) => Buffer) {
  const plan = parse(planBytes, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES);
  const ledger = parse(ledgerBytes, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES);
  if (!exact(plan, "targets", "producerAndConditionsSha256") ||
      typeof plan.producerAndConditionsSha256 !== "string" || !/^[a-f0-9]{64}$/.test(plan.producerAndConditionsSha256)) {
    throw new Error("Invalid visit plan");
  }
  const targets = targetsOf(plan.targets);
  if (!exact(ledger, "planSha256", "attempts") || ledger.planSha256 !== sha256(planBytes) || !Array.isArray(ledger.attempts)) {
    throw new Error("Attempt ledger does not bind the exact plan");
  }
  const planned = targets.length * 3;
  const slots = new Map<number, Record<string, unknown>>();
  let previous = 0;
  for (const entry of ledger.attempts) {
    if ((!exact(entry, "slot", "failure") && !exact(entry, "slot", "reportId", "sha256")) ||
        typeof entry.slot !== "number" || !Number.isSafeInteger(entry.slot) || entry.slot <= previous || entry.slot > planned) {
      throw new Error("Invalid, repeated or out-of-order attempt slot");
    }
    slots.set(entry.slot, entry);
    previous = entry.slot;
  }

  const seen = new Set<string>();
  let lastScan = "";
  const sites = targets.map((target, index) => {
    const group: ScanReportV3[] = [];
    const attempts = [1, 2, 3].map(repeat => {
      const slot = index * 3 + repeat;
      const entry = slots.get(slot);
      if (!entry) return { slot, status: "missing" };
      if ("failure" in entry) {
        const failure = entry.failure;
        if (failure !== "refused" && failure !== "timeout" && failure !== "scan-failed") {
          throw new Error("Unrecognized failure code");
        }
        return { slot, status: failure };
      }
      const id = entry.reportId;
      if (typeof id !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(id) || seen.has(id)) {
        throw new Error("Invalid or reused report ID");
      }
      seen.add(id);
      const bytes = read("reports/" + id + ".json");
      if (sha256(bytes) !== entry.sha256) throw new Error("Report digest mismatch");
      const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
      if (validateScanReportV3(report).length || report.reportId !== id ||
          new Date(report.scannedAt).toISOString() !== report.scannedAt || report.scannedAt <= lastScan) {
        throw new Error("Invalid or out-of-order report");
      }
      lastScan = report.scannedAt;
      if (report.targetUrl !== target) return { slot, status: "target-changed" };
      if (visitIdentity(report) !== plan.producerAndConditionsSha256) return { slot, status: "producer-or-conditions-changed" };
      if (report.comparisonArms.length || report.comparisons.length) return { slot, status: "multiple-arms" };
      checkBaseline(report, "cli");
      group.push(report);
      const excluded = families.flatMap(family => {
        const missing = gaps(report, family);
        return missing.length ? [{ family, missing }] : [];
      });
      return { slot, status: "recorded", excluded };
    });
    const reason = group.length < 3 ? "incomplete" : candidateTriplet(group) ? null : "destination-changed";
    const pairs = reason ? [] : compareTriplet(group);
    const comparable = families.filter(family => !reason &&
      attempts.every(row => !row.excluded?.some(item => item.family === family)) &&
      pairs.every(pair => pair.families[family].status === "comparable"));
    const firstSlot = index * 3 + 1;
    const eligible = comparable.includes("network");
    const reasons = [...new Set([
      ...(reason ? [reason] : []),
      ...attempts.flatMap(row => row.status === "recorded"
        ? row.excluded?.find(item => item.family === "network")?.missing ?? [] : [row.status]),
      ...pairs.flatMap(pair => pair.families.network.reasons)
    ])];
    const network = { eligible, reasons, metrics: eligible ? measureNetwork(group, firstSlot) : null };
    return { firstSlot, attempts, reason, comparable, network };
  });
  return {
    scope: "Offline checks only. No proof of freshness, preregistration, independent visits or repeatability.",
    planSha256: ledger.planSha256, ledgerSha256: sha256(ledgerBytes), planned,
    missing: planned - slots.size, failed: slots.size - seen.size, reports: seen.size,
    networkEligibleSites: sites.filter(site => site.network.eligible).length, sites
  };
}

if (require.main === module) {
  const [plan, ledger, ...extra] = process.argv.slice(2);
  if (!plan || !ledger || extra.length) throw new Error("Usage: attempt-ledger.js <plan.json> <ledger.json>");
  const result = auditAttemptLedger(readFileSync(plan), readFileSync(ledger),
    file => readFileSync(path.join(path.dirname(ledger), file)));
  console.log(JSON.stringify(result, null, 2));
}

/** Counts based on retained visit observations, independent of the current entity catalog. */
import { partyKey } from "../domain-utils";
import {
  countElevatedFingerprintKindsV3,
  isPreV34ScannerVersionV3,
  validateScanReportV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

export function normalizeFirstPartyRegV3(
  firstPartyDomain: string | null | undefined,
  network: readonly NetworkRequestV3[]
): string | null {
  if (typeof firstPartyDomain === "string" && firstPartyDomain.trim()) {
    return partyKey(firstPartyDomain.trim().toLowerCase()).toLowerCase();
  }
  for (const req of network) {
    if (!req.thirdParty && req.registrableDomain) {
      return req.registrableDomain.toLowerCase();
    }
  }
  return null;
}

type ContactedRedirectHopV3 = {
  host: string;
  registrableDomain: string;
};

/**
 * Extract unique third-party hosts that were already contacted in a request's
 * redirect chain before the final hop (e.g., a third-party tracker GET/POST
 * that answered with a 302 redirect back to the first-party site).
 */
export function extractThirdPartyRedirectHopsV3(
  req: Pick<NetworkRequestV3, "domain" | "registrableDomain" | "thirdParty" | "redirectChain">,
  firstPartyReg: string | null
): ContactedRedirectHopV3[] {
  if (!Array.isArray(req.redirectChain) || req.redirectChain.length === 0) return [];
  const hops: ContactedRedirectHopV3[] = [];
  const seenHosts = new Set<string>();
  const finalHost = req.domain.toLowerCase();
  for (const hopUrl of req.redirectChain) {
    if (typeof hopUrl !== "string" || !hopUrl) continue;
    let host = "";
    try {
      const parsed = new URL(hopUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      host = parsed.hostname.toLowerCase();
    } catch {
      continue;
    }
    if (!host || seenHosts.has(host)) continue;
    const reg = partyKey(host).toLowerCase();
    if (!reg) continue;
    const isThirdPartyHop = firstPartyReg
      ? reg !== firstPartyReg
      : !req.thirdParty
        ? host !== finalHost && reg !== req.registrableDomain.toLowerCase()
        : false;
    if (!isThirdPartyHop) continue;
    seenHosts.add(host);
    hops.push({ host, registrableDomain: reg });
  }
  return hops;
}

/**
 * Recompute contacted network totals from stored request observations using
 * one canonical rule (including contacted third-party redirect hops, excluding
 * blocked and Service-Worker-fulfilled page rows). Used both when building arm
 * summaries and when normalizing temporal diffs over stored request lists so a
 * counting-rule revision never mimics new site behavior.
 */
export function recomputeContactedNetworkCountsV3(
  network: readonly NetworkRequestV3[],
  firstPartyDomain?: string | null
): { totalRequests: number; thirdPartyRequests: number; thirdPartyDomains: number } {
  const firstPartyReg = normalizeFirstPartyRegV3(firstPartyDomain, network);
  const thirdPartyDomains = new Set<string>();
  let totalRequests = 0;
  let thirdPartyRequests = 0;

  for (const req of network) {
    if (req.fromServiceWorker) continue;
    const redirectHops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
    if (req.shields.blocked && redirectHops.length === 0) continue;
    totalRequests += 1;
    for (const hop of redirectHops) {
      thirdPartyDomains.add(hop.registrableDomain);
    }
    const finalThirdPartyContact = !req.shields.blocked && req.thirdParty;
    if (finalThirdPartyContact) {
      thirdPartyDomains.add(req.registrableDomain);
    }
    if (finalThirdPartyContact || redirectHops.length > 0) {
      thirdPartyRequests += 1;
    }
  }
  return {
    totalRequests,
    thirdPartyRequests,
    thirdPartyDomains: thirdPartyDomains.size
  };
}

type RecordedRows = {
  [K in "network" | "cookies" | "storage" | "websockets" | "serviceWorkers" | "beacons" | "fingerprinting"]:
    Readonly<ScanArmV3[K]>;
} & Pick<ScanArmV3, "keystrokes">;

export function recordedCookieCountsV3(arm: Pick<RecordedRows, "cookies">) {
  return {
    cookiesTotal: arm.cookies.length,
    thirdPartyCookies: arm.cookies.filter(c => c.thirdParty).length,
    longLivedCookies: arm.cookies.filter(c => c.ttlDays !== null && c.ttlDays > 30).length,
    partitionedCookies: arm.cookies.filter(c => c.partitionKey !== null).length
  };
}

/** Use the stored decisions and observations. Reclassifying a tracker today
 * could rewrite a historical result after a list or catalog update. */
export function recordedVisitCountsV3(arm: RecordedRows) {
  let shieldsMatchedRequests = 0;
  let shieldsBlockedStandard = 0;
  let shieldsBlockedAggressive = 0;
  for (const req of arm.network) {
    if (req.fromServiceWorker) continue;
    if (req.shields.matched) shieldsMatchedRequests++;
    if (req.shields.shouldBlockStandard) shieldsBlockedStandard++;
    if (req.shields.shouldBlockAggressive) shieldsBlockedAggressive++;
  }
  return {
    shieldsMatchedRequests,
    shieldsBlockedStandard,
    shieldsBlockedAggressive,
    ...recordedCookieCountsV3(arm),
    storageKeysTotal: arm.storage.length,
    websocketsTotal: arm.websockets.length,
    serviceWorkersTotal: arm.serviceWorkers.length,
    beaconPlatforms: new Set(arm.beacons.map(b => b.platform)).size,
    fingerprintKindsCount: countElevatedFingerprintKindsV3(arm.fingerprinting),
    keystrokeLeaksCount: arm.keystrokes.leaks.length
  };
}

export function recordedNetworkCounts(arm: ScanArmV3, canonicalDomain: string) {
  // A comparison visit can land on a different site from the lead visit.
  // The scanner establishes first-party status separately in each visit.
  const url = URL.canParse(arm.finalUrl) ? new URL(arm.finalUrl) : null;
  const site = url && /^https?:$/.test(url.protocol) ? url.hostname : canonicalDomain;
  return recomputeContactedNetworkCountsV3(arm.network, site);
}

const NETWORK_TOTALS = ["totalRequests", "thirdPartyRequests", "thirdPartyDomains"] as const;

export function validNetworkTotalsV3(arm: ScanArmV3, canonicalDomain: string, legacy: boolean) {
  // Pre-3.4 reports used another redirect rule and can lack individual rows.
  const expected = legacy ? arm.summary : recordedNetworkCounts(arm, canonicalDomain);
  return NETWORK_TOTALS.every(key => Number.isSafeInteger(arm.summary[key]) &&
    arm.summary[key] >= 0 && arm.summary[key] === expected[key]);
}

export function networkSummaryMatchesV3(report: ScanReportV3, arm: ScanArmV3): boolean {
  return validNetworkTotalsV3(arm, report.canonicalDomain, isPreV34ScannerVersionV3(report.provenance.scannerVersion));
}

function describeMismatch(visit: string, field: string, reported: number, expected: number) {
  const label = field === "totalRequests" ? "request total" :
    field === "thirdPartyRequests" ? "third-party request count" :
    field === "thirdPartyDomains" ? "third-party domain count" :
    field.replace(/([A-Z])/g, " $1").toLowerCase();
  return `The ${label} for ${visit} does not match the recorded observations. The summary says ${reported}, but the evidence supports ${expected}.`;
}

/** Only call on structurally valid reports, before any public projection. */
export function summaryIssuesV3(report: ScanReportV3, format: "field" | "reader" = "field"): string[] {
  if (isPreV34ScannerVersionV3(report.provenance.scannerVersion)) return [];
  const issues: string[] = [];
  for (const [i, arm] of [report.leadArm, ...report.comparisonArms].entries()) {
    const path = i === 0 ? "leadArm" : `comparisonArms[${i - 1}]`;
    const expected = { ...recordedNetworkCounts(arm, report.canonicalDomain), ...recordedVisitCountsV3(arm) };
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (arm.summary[key] !== expected[key]) {
        issues.push(format === "reader"
          ? describeMismatch(i === 0 ? "the lead visit" : `comparison visit ${i}`, key, arm.summary[key], expected[key])
          : `${path}.summary.${key} must match the recorded observations (expected ${expected[key]}).`);
      }
    }
  }
  return issues;
}

export function validateReportEvidenceV3(value: unknown, format: "field" | "reader" = "field"): string[] {
  const issues = validateScanReportV3(value);
  return issues.length ? issues : summaryIssuesV3(value as ScanReportV3, format);
}

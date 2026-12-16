/** Check stored summaries against the observations they describe. */
import {
  extractThirdPartyRedirectHopsV3,
  normalizeFirstPartyRegV3,
  serviceEvidenceIssueV3,
  visitFirstPartyV3
} from "./entity-evidence";
import {
  countElevatedFingerprintKindsV3,
  isPreV34ScannerVersionV3,
  validateScanReportV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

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
  return recomputeContactedNetworkCountsV3(arm.network, visitFirstPartyV3(arm, canonicalDomain));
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

function cookieEvidenceIssue(arm: ScanArmV3): string | null {
  if (!arm.cookies.length) return null;
  // Each jar was classified against one site. The page can navigate between
  // the snapshot and the reported final URL, so compare only within this jar.
  const parties = new Map<string, boolean>();
  const recorded = arm.loadOutcome === "ok" && arm.probes.cookies.status === "complete"
    ? new Set(arm.phases.map(phase => phase.name)) : null;
  for (const [i, cookie] of arm.cookies.entries()) {
    // The final jar is read after input and before policy. CDP can use the
    // current phase even when the interaction itself was skipped or partial.
    if (cookie.phase === "policy-check" || (recorded && !recorded.has(cookie.phase))) {
      return `cookies[${i}].phase must identify a visit phase at or before cookie collection`;
    }
    if (cookie.session !== (cookie.ttlDays === null)) {
      return `cookies[${i}].ttlDays must be null exactly for session cookies`;
    }
    // Older scans also recorded script attribution for non-HttpOnly cookies.
    // Only HttpOnly allowed either writer to attribute the setter to HTTP.
    if (cookie.httpOnly !== (cookie.setVia === "http")) {
      return `cookies[${i}].setVia conflicts with the recorded HttpOnly flag`;
    }
    const domain = cookie.registrableDomain;
    if (domain.includes("redacted-sentinel")) continue;
    if (parties.has(domain) && parties.get(domain) !== cookie.thirdParty) {
      return `cookies[${i}].thirdParty conflicts with another cookie for the same site`;
    }
    parties.set(domain, cookie.thirdParty);
  }
  return null;
}

/** Only call on structurally valid reports, before any public projection. */
export function summaryIssuesV3(report: ScanReportV3, format: "field" | "reader" = "field"): string[] {
  if (isPreV34ScannerVersionV3(report.provenance.scannerVersion)) return [];
  const issues: string[] = [];
  for (const [i, arm] of [report.leadArm, ...report.comparisonArms].entries()) {
    const path = i === 0 ? "leadArm" : `comparisonArms[${i - 1}]`;
    const visit = i === 0 ? "the lead visit" : `comparison visit ${i}`;
    const cookieIssue = cookieEvidenceIssue(arm);
    if (cookieIssue) issues.push(format === "reader"
      ? `The cookie details for ${visit} conflict with the recorded observations.`
      : `${path}.${cookieIssue}.`);
    const expected = { ...recordedNetworkCounts(arm, report.canonicalDomain), ...recordedVisitCountsV3(arm) };
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (arm.summary[key] !== expected[key]) {
        issues.push(format === "reader"
          ? describeMismatch(visit, key, arm.summary[key], expected[key])
          : `${path}.summary.${key} must match the recorded observations (expected ${expected[key]}).`);
      }
    }
    const serviceIssue = serviceEvidenceIssueV3(report, arm);
    if (serviceIssue) {
      issues.push(format === "reader"
        ? `The identified services or their counts for ${visit} do not match the recorded requests and aliases.`
        : `${path}.${serviceIssue} must match the recorded service evidence.`);
    }
  }
  return issues;
}

export function validateReportEvidenceV3(value: unknown, format: "field" | "reader" = "field"): string[] {
  const issues = validateScanReportV3(value);
  return issues.length ? issues : summaryIssuesV3(value as ScanReportV3, format);
}

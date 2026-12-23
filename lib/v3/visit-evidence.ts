/** Check stored summaries against the observations they describe. */
import { unansweredPlainHttpV3 } from "./typing-evidence";
import { partyKey } from "../domain-utils";
import {
  extractThirdPartyRedirectHopsV3,
  normalizeFirstPartyRegV3,
  serviceEvidenceIssueV3,
  visitFirstPartyV3
} from "./entity-evidence";
import { attributeDomainV3, hasEntityCatalogV3, isTrackingCategoryV3 } from "./entity-catalog";
import { checkedConsentSignalsV3 } from "./probes/consent-probe";
import { filterTrackingCnameCloaksV3 } from "./cname-hosts";
import {
  countElevatedFingerprintKindsV3,
  hasInconsistentLoadV3,
  isServerSideTaggingBeaconV3,
  isPreV34ScannerVersionV3,
  isPreV36ScannerVersionV3,
  isPreV329ScannerVersionV3,
  isPreV331ScannerVersionV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

export const UNCONFIRMED_DELIVERY_NOTE_V3 =
  "The totals include requests for which delivery to the final server is unconfirmed.";

/** A request can lack a recorded response even if it was sent. On a
 * redirect chain the saved headers can belong to an earlier response. */
export function hasUnconfirmedDeliveryV3(req: NetworkRequestV3): boolean {
  return !req.preflightAnsweredLocally && !req.shields.blocked && !req.fromServiceWorker && !req.status &&
    !req.encodedBytes && (Boolean(req.redirectChain?.length) || Object.keys(req.responseHeaders ?? {}).length === 0);
}

/** A blocked destination can still have a contacted third-party redirect.
 * A response fulfilled by a service worker is not a server contact. */
export function contactedRequestV3(req: NetworkRequestV3, firstPartyReg: string | null) {
  if (req.fromServiceWorker || req.preflightAnsweredLocally) return null;
  const redirectHops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
  if (req.shields.blocked && redirectHops.length === 0) return null;
  const finalThirdPartyContact = !req.shields.blocked && req.thirdParty;
  return { redirectHops, finalThirdPartyContact, thirdParty: finalThirdPartyContact || redirectHops.length > 0 };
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
    const contact = contactedRequestV3(req, firstPartyReg);
    if (!contact) continue;
    totalRequests += 1;
    for (const hop of contact.redirectHops) {
      thirdPartyDomains.add(hop.registrableDomain);
    }
    if (contact.finalThirdPartyContact) {
      thirdPartyDomains.add(req.registrableDomain);
    }
    if (contact.thirdParty) thirdPartyRequests += 1;
  }
  return {
    totalRequests,
    thirdPartyRequests,
    thirdPartyDomains: thirdPartyDomains.size
  };
}

function hasTrackingRedirectHopV3(
  req: NetworkRequestV3,
  firstPartyReg: string | null,
  catalogDigest?: string
): boolean {
  const hops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
  for (const hop of hops) {
    const hopEntity = attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain, catalogDigest });
    if (hopEntity && isTrackingCategoryV3(hopEntity.category)) return true;
  }
  return false;
}

export function isFinalHopTrackingV3(req: NetworkRequestV3): boolean {
  return !req.preflightAnsweredLocally && !req.fromServiceWorker && !req.shields.blocked && req.thirdParty &&
    (req.shields.shouldBlockAggressive || Boolean(req.entity && isTrackingCategoryV3(req.entity.category)));
}

/** A request can contact a tracker before a first-party or blocked final hop. */
export function isThirdPartyTrackingRequestV3(
  req: NetworkRequestV3,
  firstPartyReg?: string | null,
  catalogDigest?: string
): boolean {
  return !req.fromServiceWorker &&
    (isFinalHopTrackingV3(req) || hasTrackingRedirectHopV3(req, firstPartyReg ?? null, catalogDigest));
}

/** Count contacted third-party tracking requests, excluding first-party list matches. */
export function countThirdPartyTrackingRequestsV3(
  network: readonly NetworkRequestV3[],
  firstPartyDomain?: string | null,
  catalogDigest?: string
): number {
  const firstPartyReg = normalizeFirstPartyRegV3(firstPartyDomain, network);
  let trackingRequests = 0;
  for (const req of network) {
    if (isThirdPartyTrackingRequestV3(req, firstPartyReg, catalogDigest)) trackingRequests += 1;
  }
  return trackingRequests;
}

// A redirect may have contributed to the original tracking count even
// when the final request went back to the first party. Only the original
// catalog can resolve that hop. Keep independently known matches as a floor.
export function trackingCoverageV3(arm: ScanArmV3, site: string | null, catalogDigest: string) {
  const probe = arm.probes.adblockLists;
  if (probe?.status !== "complete" || hasEntityCatalogV3(catalogDigest)) return probe;
  const uncertain = arm.network.some(req =>
    !req.fromServiceWorker && !isFinalHopTrackingV3(req) && extractThirdPartyRedirectHopsV3(req, site).length > 0
  );
  return uncertain ? { ...probe, status: "partial" as const, reason: "redirect-catalog-unavailable" } : probe;
}

// Final hops carry the recorded decision. Redirects carry only their URLs,
// so after a catalog change they can widen the range by at most one per row.
export function trackingCountSupported(report: ScanReportV3, arm: ScanArmV3, site: string | null): boolean {
  const count = arm.summary.trackingRequests;
  if (!Number.isSafeInteger(count)) return false;
  const catalogDigest = report.provenance.engineVersions.entityCatalogDigest;
  if (hasEntityCatalogV3(catalogDigest)) {
    return count === countThirdPartyTrackingRequestsV3(arm.network, site, catalogDigest);
  }
  let known = 0;
  let uncertain = 0;
  for (const req of arm.network) {
    if (isFinalHopTrackingV3(req)) known++;
    else if (!req.fromServiceWorker && extractThirdPartyRedirectHopsV3(req, site).length) uncertain++;
  }
  return known <= count && count <= known + uncertain;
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
export function recordedShieldsCountsV3(arm: Pick<RecordedRows, "network">) {
  let shieldsMatchedRequests = 0;
  let shieldsBlockedStandard = 0;
  let shieldsBlockedAggressive = 0;
  for (const req of arm.network) {
    if (req.fromServiceWorker || req.preflightAnsweredLocally) continue;
    if (req.shields.matched) shieldsMatchedRequests++;
    if (req.shields.shouldBlockStandard) shieldsBlockedStandard++;
    if (req.shields.shouldBlockAggressive) shieldsBlockedAggressive++;
  }
  return {
    shieldsMatchedRequests,
    shieldsBlockedStandard,
    shieldsBlockedAggressive
  };
}

export function recordedVisitCountsV3(arm: RecordedRows) {
  return {
    ...recordedShieldsCountsV3(arm),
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

// The collector reclassifies every request against one site on navigation.
// Use the recorded keys within this visit, never the requested URL or today's
// domain rules. Redaction can collapse distinct sites to the same placeholder.
export function networkPartyIssueV3(arm: ScanArmV3): string | null {
  const usable = (key: string) => key && !key.includes("redacted-sentinel");
  const first = arm.network.find(req => !req.thirdParty && usable(req.registrableDomain))?.registrableDomain;
  if (!first) return null;
  const conflict = arm.network.findIndex(({ registrableDomain: key, thirdParty }) =>
    usable(key) && thirdParty !== (key !== first));
  return conflict < 0 ? null : `network[${conflict}].thirdParty conflicts with the recorded first-party site`;
}

export function validNetworkTotalsV3(arm: ScanArmV3, canonicalDomain: string, legacy: boolean) {
  // Pre-3.4 reports used another redirect rule and can lack individual rows.
  if (!legacy && networkPartyIssueV3(arm)) return false;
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
  // An attempt is a separate observation from the final jar. Check
  // references inside this visit only. Do not turn one into a setter.
  if (arm.cookies.some(cookie => cookie.observations)) {
    const rows = new Map<number, NetworkRequestV3 | null>();
    for (const row of arm.network) rows.set(row.id, rows.has(row.id) ? null : row);
    const names = new Set<string>();
    const shared = new Set<string>();
    const key = (c: ScanArmV3["cookies"][number]) => JSON.stringify([c.domain, c.name]);
    for (const cookie of arm.cookies) {
      const k = key(cookie);
      if (names.has(k)) shared.add(k);
      names.add(k);
    }
    const budget = new Map<number, number>();
    let scripts = arm.fingerprinting.find(row => row.kind === "document-cookie-writes")?.count ?? 0;
    const phases = arm.phases.map(p => p.name);
    for (const [i, cookie] of arm.cookies.entries()) {
      const observed = cookie.observations;
      if (!observed) continue;
      const field = `cookies[${i}].observations`;
      if (observed.changedIn && (!phases.includes(cookie.phase) || phases.indexOf(observed.changedIn) < phases.indexOf(cookie.phase))) {
        return `${field} has a change before the first observation or outside the visit`;
      }
      if (!observed.scriptAttempt && !observed.responseId) continue;
      if (cookie.partitionKey !== null || shared.has(key(cookie)) || !/^[a-zA-Z0-9_.-]{1,80}$/.test(cookie.name)) {
        return `${field} has an ambiguous cookie identity`;
      }
      if (observed.scriptAttempt && (cookie.httpOnly || !Number.isSafeInteger(scripts) || --scripts < 0)) {
        return `${field} lacks a supported script attempt`;
      }
      if (observed.responseId) {
        const row = rows.get(observed.responseId);
        const count = row?.responseHeaders?.setCookieCount;
        const used = (budget.get(observed.responseId) ?? 0) + 1;
        if (!row || row.shields.blocked || row.fromServiceWorker || !Array.isArray(row.redirectChain) || row.redirectChain.length ||
            !row.status || !Number.isInteger(row.status) || row.status < 100 || row.status > 999 ||
            row.domain !== cookie.domain || !Number.isSafeInteger(count) || (count ?? 0) < used ||
            row.responseHeaders.blockedSetCookieCount) return `${field} lacks a matching direct response`;
        budget.set(observed.responseId, used);
      }
    }
  }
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

/** Only for replaying what a stored writer asserted. Neither display nor
 * new comparisons can use a legacy verdict to discount a v2 permission. */
export function consentReplayArmV3(arm: ScanArmV3, version: string): ScanArmV3 {
  const { consent } = arm;
  const { verification } = consent;
  if (isPreV36ScannerVersionV3(version) || !isPreV329ScannerVersionV3(version) ||
      !Array.isArray(verification.googleConsentMode) || verification.googleConsentMode.some(s => !s) ||
      !verification.googleConsentMode.some(s => s.adUserData !== undefined || s.adPersonalization !== undefined)) return arm;
  const googleConsentMode = verification.googleConsentMode.map(({ adUserData, adPersonalization, ...recorded }) => recorded);
  return { ...arm, consent: { ...consent, verification: { ...verification, googleConsentMode } } };
}

function consentEvidenceIssue(arm: ScanArmV3): string | null {
  const { mode, interaction, verification } = arm.consent;
  const { attempted, clicked, layer, clickedAtMs } = interaction;
  if (mode !== arm.conditions.consentMode) return "consent.mode";
  if ((mode === "observe" && attempted) ||
      (clicked && (!attempted || !(layer === 1 || (mode === "reject-all" && layer === 2)))) ||
      (!clicked && (layer !== null || clickedAtMs !== undefined)) ||
      (clickedAtMs !== undefined && (!Number.isFinite(clickedAtMs) || clickedAtMs < 0 || clickedAtMs > arm.durationMs))) {
    return "consent.interaction";
  }
  // A deadline can leave a witnessed click without a completed signal read.
  // Only replay judgments actually recorded by the scanner.
  if (verification.consistency === "unavailable") {
    return verification.reason === "consent-click-time-unavailable" && (!clicked || clickedAtMs !== undefined)
      ? "consent.verification.reason" : null;
  }
  return clicked && clickedAtMs !== undefined &&
    checkedConsentSignalsV3(mode, verification, clickedAtMs, verification.consistency)
    ? null : "consent.verification.consistency";
}

/** No eligible fields is a skipped test, not a completed inspection. */
export function hasEmptyCompleteTypingV3(arm: ScanArmV3): boolean {
  return arm.probes.keystrokes.status === "complete" &&
    (!Number.isSafeInteger(arm.keystrokes.fieldsTyped) || arm.keystrokes.fieldsTyped < 1);
}

// Redaction removes request values. The remaining evidence can establish
// that enough requests existed at this host, never recover the deleted bytes.
function trafficIssue(arm: ScanArmV3, site: string, version: string): string | null {
  const typing = arm.keystrokes;
  if (!arm.conditions.activeInputProbe && (typing.fieldsTyped || typing.iframeFieldsTyped || typing.shadowDomFieldsTyped ||
      typing.leaks.length || typing.fieldTypes.length || arm.probes.keystrokes.status === "complete")) {
    return "keystrokes cannot report activity or complete coverage with typing disabled";
  }
  if (arm.policy?.truncated && arm.probes.policy.status === "complete") {
    return "policy.truncated requires incomplete policy coverage";
  }
  if (!arm.beacons.length && !typing.leaks.length) return null;
  const preflights = new Map<string, number>();
  const targets = new Map<string, { requests: number; phases: Set<string>; typing: number }>();
  const legacy = isPreV331ScannerVersionV3(version);
  const typingEligible = (row: NetworkRequestV3) => legacy || !unansweredPlainHttpV3(row.url, row.status);
  // Preserve recorded spellings. Detectors may omit a final DNS root dot.
  const endpoint = (thirdParty: boolean, host: string) => `${thirdParty}:${host.replace(/\.$/, "")}`;
  function add(host: string, thirdParty: boolean, row: NetworkRequestV3, redirect = false) {
    const key = endpoint(thirdParty, host);
    const data = targets.get(key) ?? { requests: 0, phases: new Set<string>(), typing: 0 };
    data.requests++;
    data.phases.add(row.phase);
    if (row.phase === "active-input" && (redirect || typingEligible(row))) data.typing++;
    targets.set(key, data);
  }
  for (const row of arm.network) {
    // A refused preflight can itself disclose a query. It cannot support
    // a POST body, an analytics event or a second transmission.
    if (row.method === "OPTIONS") {
      if (row.phase === "active-input" && !row.shields.blocked && !row.fromServiceWorker && typingEligible(row)) {
        const key = endpoint(row.thirdParty, row.domain);
        preflights.set(key, (preflights.get(key) ?? 0) + 1);
      }
      continue;
    }
    if (!row.shields.blocked && !row.fromServiceWorker) add(row.domain, row.thirdParty, row);
    for (const address of row.redirectChain ?? []) {
      if (typeof address !== "string" || !URL.canParse(address)) continue;
      const url = new URL(address);
      if (/^https?:$/.test(url.protocol)) add(url.hostname, partyKey(url.hostname) !== site, row, true);
    }
  }
  for (const [i, beacon] of arm.beacons.entries()) {
    const match = targets.get(endpoint(!beacon.firstPartyEndpoint, beacon.endpointHost));
    if (!match || match.requests < beacon.requests || !Array.isArray(beacon.phases) ||
        !beacon.phases.length || beacon.phases.length > beacon.requests || beacon.phases.some(phase => !match.phases.has(phase))) {
      return `beacons[${i}] requires matching requests at the recorded endpoint and phases`;
    }
    match.requests -= beacon.requests;
  }
  for (const [i, leak] of typing.leaks.entries()) {
    if (leak.transport === "websocket-url" || leak.transport === "websocket") continue;
    const key = endpoint(leak.thirdParty, leak.domain);
    const match = targets.get(key);
    const options = leak.transport === "http-url" && !leak.additionalMatches?.some(m => m.transport !== "http-url")
      ? preflights.get(key) ?? 0 : 0;
    const alias = leak.thirdParty === false && leak.cnameTarget &&
      arm.cnameCloaks.some(c => endpoint(false, c.host) === key && c.targetDomain === leak.cnameTarget);
    if ((!match?.typing && !options) || leak.phase !== "active-input" || !(alias || (leak.thirdParty === true && !leak.cnameTarget)) ||
        partyKey(leak.domain) !== leak.registrableDomain) {
      return `keystrokes.leaks[${i}] requires a matching active-input request and recipient`;
    }
    // Older grouped reports could retain multiple encodings of one request.
    if (typing.countingUnit === "request-or-frame") {
      if (options) preflights.set(key, options - 1);
      else if (match) match.typing--;
    }
  }
  return null;
}

/** Only call on structurally valid reports, before any public projection. */
export function summaryIssuesV3(report: ScanReportV3, format: "field" | "reader" = "field"): string[] {
  const legacy = isPreV34ScannerVersionV3(report.provenance.scannerVersion);
  const issues: string[] = [];
  for (const [i, arm] of [report.leadArm, ...report.comparisonArms].entries()) {
    const path = i === 0 ? "leadArm" : `comparisonArms[${i - 1}]`;
    const visit = i === 0 ? "the lead visit" : `comparison visit ${i}`;
    if (hasInconsistentLoadV3(arm)) issues.push(format === "reader"
      ? `The page returned HTTP ${arm.httpStatus} during ${visit}, but the visit is marked successful.`
      : `${path}.loadOutcome cannot be ok with HTTP ${arm.httpStatus}.`);
    if (legacy) continue;
    const partyIssue = networkPartyIssueV3(arm);
    if (partyIssue) issues.push(format === "reader"
      ? `The first-party and third-party labels for ${visit} conflict with each other.`
      : `${path}.${partyIssue}.`);
    // Version 3.6 introduced the current consent evidence rules. Earlier
    // archives can also report complete typing coverage without a field.
    if (!isPreV36ScannerVersionV3(report.provenance.scannerVersion)) {
      const consentIssue = consentEvidenceIssue(consentReplayArmV3(arm, report.provenance.scannerVersion));
      if (consentIssue) issues.push(format === "reader"
        ? `The consent result for ${visit} conflicts with the recorded choice or signals.`
        : `${path}.${consentIssue} must match the recorded consent choice and signals.`);
      if (hasEmptyCompleteTypingV3(arm)) {
        issues.push(format === "reader"
          ? `The typing test for ${visit} is marked complete without a valid count of tested fields.`
          : `${path}.keystrokes.fieldsTyped must be a positive integer for a complete typing test.`);
      }
    }
    const cookieIssue = cookieEvidenceIssue(arm);
    if (cookieIssue) issues.push(format === "reader"
      ? `The cookie details for ${visit} conflict with the recorded observations.`
      : `${path}.${cookieIssue}.`);
    const serviceIssue = serviceEvidenceIssueV3(report, arm);
    if (serviceIssue) {
      issues.push(format === "reader"
        ? `The identified services or their counts for ${visit} do not match the recorded requests and aliases.`
        : `${path}.${serviceIssue} must match the recorded service evidence.`);
    }
    const site = visitFirstPartyV3(arm, report.canonicalDomain);
    const traffic = trafficIssue(arm, site, report.provenance.scannerVersion);
    if (traffic) issues.push(format === "reader"
      ? `The reported activity for ${visit} conflicts with the recorded requests, settings or coverage.`
      : `${path}.${traffic}.`);
    const expected = {
      ...recomputeContactedNetworkCountsV3(arm.network, site),
      ...recordedVisitCountsV3(arm),
      serverSideTaggingEndpoints: arm.beacons.filter(isServerSideTaggingBeaconV3).length,
      cnameCloaksCount: filterTrackingCnameCloaksV3(arm.cnameCloaks, site).length
    };
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (arm.summary[key] !== expected[key]) {
        issues.push(format === "reader"
          ? describeMismatch(visit, key, arm.summary[key], expected[key])
          : `${path}.summary.${key} must match the recorded observations (expected ${expected[key]}).`);
      }
    }
    if (!trackingCountSupported(report, arm, site)) {
      issues.push(format === "reader"
        ? `The tracking request count for ${visit} does not match the recorded requests and redirects.`
        : `${path}.summary.trackingRequests must match the recorded requests and redirects.`);
    }
  }
  return issues;
}

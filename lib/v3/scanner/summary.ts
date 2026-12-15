/**
 * Pure summary, comparison-delta, and behavior-first highlight builders for
 * Site Behavior Lab v3 reports.
 *
 * Replaces the old boilerplate Shields-delta-only headline with site-behavior-
 * first highlights ordered by recorded observations (the typing test,
 * CNAME uncloaking, server-side tagging, fingerprinting/replay,
 * long-lived third-party tracking, policy checks).
 */

import { partyKey } from "../../domain-utils";
import { checkedConsentSignalsV3 } from "../probes/consent-probe";
import {
  attributeDomainV3,
  hasIdentifiedCorporateOwnerV3,
  isTrackingCategoryV3,
  lookupEntityV3
} from "../entity-catalog";
import {
  beaconDisplayNamesV3,
  countElevatedFingerprintKindsV3,
  filterTrackingCnameCloaksV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasCurrentDerivedCountsV3,
  hasIncompleteScrollV3,
  hasUnverifiedDocumentV3,
  inferFirstPartySiteDomainV3,
  isAdblockListsUnavailableV3,
  isPreV31ScannerVersionV3,
  isPreV34ScannerVersionV3,
  isPreV36ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isSingleWebgpuProbeOnlyV3,
  isTypingTestWithheldV3,
  isWithheldOlderScannerProbeV3,
  OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3,
  OLDER_SCANNER_WITHHELD_NOTICE_V3,
  type ArmSummaryV3,
  BeaconEventSummaryV3,
  CnameCloakV3,
  ComparisonAxisV3,
  ComparisonDeltaV3,
  ConsentSummaryV3,
  CookieRecordV3,
  FingerprintDetectionV3,
  IndexedReportRowV3,
  KeystrokeSummaryV3,
  NetworkRequestV3,
  ProbeCoverageV3,
  ProbeName,
  ReportHighlightV3,
  ScanArmV3,
  ScanReportV3,
  ServiceWorkerRecordV3,
  StorageRecordV3,
  WebSocketRecordV3
} from "../schema";

export type ArmEntityRollupV3 = {
  entity: string;
  parentOrg: string;
  category: NonNullable<NetworkRequestV3["entity"]>["category"];
  requests: number;
  domains: number;
};

function normalizeFirstPartyRegV3(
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

type ArmEntityRollupWithOwnershipV3 = ArmEntityRollupV3 & {
  identifiedParentOrg: boolean;
};

function extractAllArmEntitiesInternalV3(input: {
  network: readonly NetworkRequestV3[];
  cnameCloaks: readonly CnameCloakV3[];
  firstPartyDomain?: string | null;
  excludeListAttributed?: boolean;
}): ArmEntityRollupWithOwnershipV3[] {
  const firstPartyReg = normalizeFirstPartyRegV3(input.firstPartyDomain, input.network);
  const allTrackingCnameCloaks = filterTrackingCnameCloaksV3(input.cnameCloaks, input.firstPartyDomain);
  // Every stored cloak carries confidence "cname-uncloaked", so a cloak whose
  // target only a filter list attributed is told apart by the curated catalog.
  const trackingCnameCloaks = input.excludeListAttributed
    ? allTrackingCnameCloaks.filter((c) => {
        const entry = lookupEntityV3(c.targetDomain);
        return entry !== null && isTrackingCategoryV3(entry.category);
      })
    : allTrackingCnameCloaks;
  const cloakedHosts = new Set(allTrackingCnameCloaks.map((c) => c.host.toLowerCase()));
  const entities = new Map<
    string,
    {
      entity: string;
      parentOrg: string;
      category: NonNullable<NetworkRequestV3["entity"]>["category"];
      requests: number;
      domains: Set<string>;
      identifiedParentOrg: boolean;
    }
  >();

  const recordEntity = (
    entity: NonNullable<NetworkRequestV3["entity"]>,
    domain: string,
    seenForRequest: Set<string>,
    identifiedParentOrg: boolean
  ) => {
    const existing = entities.get(entity.entity);
    if (existing) {
      if (!seenForRequest.has(entity.entity)) {
        existing.requests += 1;
        seenForRequest.add(entity.entity);
      }
      existing.domains.add(domain);
      if (identifiedParentOrg) existing.identifiedParentOrg = true;
    } else {
      seenForRequest.add(entity.entity);
      entities.set(entity.entity, {
        entity: entity.entity,
        parentOrg: entity.parentOrg,
        category: entity.category,
        requests: 1,
        domains: new Set([domain]),
        identifiedParentOrg
      });
    }
  };

  for (const req of input.network) {
    if (req.fromServiceWorker) continue;
    const seenForRequest = new Set<string>();
    if (!req.shields.blocked && !cloakedHosts.has(req.domain.toLowerCase()) && req.entity) {
      if (!(input.excludeListAttributed && req.entity.confidence === "shields-list")) {
        if (req.thirdParty || isTrackingCategoryV3(req.entity.category)) {
          recordEntity(req.entity, req.domain, seenForRequest, hasIdentifiedCorporateOwnerV3(req.entity));
        }
      }
    }
    const redirectHops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
    for (const hop of redirectHops) {
      if (cloakedHosts.has(hop.host)) continue;
      const hopEntity = attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain });
      if (!hopEntity) continue;
      recordEntity(hopEntity, hop.host, seenForRequest, hasIdentifiedCorporateOwnerV3(hopEntity));
    }
  }

  for (const cloak of trackingCnameCloaks) {
    const identifiedParentOrg = hasIdentifiedCorporateOwnerV3(cloak.entity, cloak.targetDomain);
    const existing = entities.get(cloak.entity.entity);
    if (existing) {
      existing.requests += cloak.requestCount;
      existing.domains.add(cloak.host);
      if (identifiedParentOrg) existing.identifiedParentOrg = true;
    } else {
      entities.set(cloak.entity.entity, {
        entity: cloak.entity.entity,
        parentOrg: cloak.entity.parentOrg,
        category: cloak.entity.category,
        requests: cloak.requestCount,
        domains: new Set([cloak.host]),
        identifiedParentOrg
      });
    }
  }

  return [...entities.values()]
    .map((e) => ({
      entity: e.entity,
      parentOrg: e.parentOrg,
      category: e.category,
      requests: e.requests,
      domains: e.domains.size,
      identifiedParentOrg: e.identifiedParentOrg
    }))
    .sort((a, b) => b.requests - a.requests || a.entity.localeCompare(b.entity));
}

export type ArmEntityWithOwnershipV3 = ArmEntityRollupV3 & {
  identifiedParentOrg: boolean;
};

/**
 * Extract the COMPLETE deduplicated entity list for a scan arm together with
 * whether each entity's `parentOrg` represents an identified corporate owner
 * (as opposed to a domain placeholder from filter-list matching or a list-only
 * CNAME target).
 */
export function extractAllArmEntitiesWithOwnershipV3(input: {
  network: readonly NetworkRequestV3[];
  cnameCloaks: readonly CnameCloakV3[];
  firstPartyDomain?: string | null;
  excludeListAttributed?: boolean;
}): ArmEntityWithOwnershipV3[] {
  return extractAllArmEntitiesInternalV3(input);
}

/**
 * Extract the COMPLETE deduplicated entity list for a scan arm (including
 * CNAME-uncloaked trackers and third-party redirect hops, deduplicated so an
 * uncloaked host isn't counted twice under a shields-list fallback).
 */
export function extractAllArmEntitiesV3(input: {
  network: readonly NetworkRequestV3[];
  cnameCloaks: readonly CnameCloakV3[];
  firstPartyDomain?: string | null;
  excludeListAttributed?: boolean;
}): ArmEntityRollupV3[] {
  return extractAllArmEntitiesInternalV3(input).map(({ entity, parentOrg, category, requests, domains }) => ({
    entity,
    parentOrg,
    category,
    requests,
    domains
  }));
}

/**
 * Count distinct corporate parent organizations whose ownership is actually
 * identified in the curated catalog (excluding domain placeholders minted from
 * filter-list matches or list-only CNAME attributions).
 */
export function countIdentifiedParentOrgsV3(input: {
  network: readonly NetworkRequestV3[];
  cnameCloaks: readonly CnameCloakV3[];
  firstPartyDomain?: string | null;
}): number {
  const all = extractAllArmEntitiesInternalV3(input);
  return new Set(all.filter((e) => e.identifiedParentOrg).map((e) => e.parentOrg)).size;
}

function hasTrackingRedirectHopV3(
  req: NetworkRequestV3,
  firstPartyReg: string | null
): boolean {
  const hops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
  for (const hop of hops) {
    const hopEntity = attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain });
    if (hopEntity && isTrackingCategoryV3(hopEntity.category)) return true;
  }
  return false;
}

/** Single canonical predicate for a contacted third-party tracking request. */
export function isThirdPartyTrackingRequestV3(
  req: NetworkRequestV3,
  firstPartyReg?: string | null
): boolean {
  if (req.fromServiceWorker) return false;
  if (!req.shields.blocked && req.thirdParty) {
    if (req.entity) {
      if (isTrackingCategoryV3(req.entity.category) || req.shields.shouldBlockAggressive) return true;
    } else if (req.shields.shouldBlockAggressive) {
      return true;
    }
  }
  return hasTrackingRedirectHopV3(req, firstPartyReg ?? null);
}

/** Count contacted third-party tracking requests, excluding first-party list matches. */
export function countThirdPartyTrackingRequestsV3(
  network: readonly NetworkRequestV3[],
  firstPartyDomain?: string | null
): number {
  const firstPartyReg = normalizeFirstPartyRegV3(firstPartyDomain, network);
  let trackingRequests = 0;
  for (const req of network) {
    if (isThirdPartyTrackingRequestV3(req, firstPartyReg)) trackingRequests += 1;
  }
  return trackingRequests;
}

export function buildArmSummaryV3(input: {
  network: readonly NetworkRequestV3[];
  websockets: readonly WebSocketRecordV3[];
  serviceWorkers: readonly ServiceWorkerRecordV3[];
  cookies: readonly CookieRecordV3[];
  storage: readonly StorageRecordV3[];
  beacons: readonly BeaconEventSummaryV3[];
  cnameCloaks: readonly CnameCloakV3[];
  fingerprinting: readonly FingerprintDetectionV3[];
  keystrokes: KeystrokeSummaryV3;
  consent: ConsentSummaryV3;
  firstPartyDomain?: string | null;
}): ArmSummaryV3 {
  const firstPartyReg = normalizeFirstPartyRegV3(input.firstPartyDomain, input.network);
  const contacts = recomputeContactedNetworkCountsV3(input.network, input.firstPartyDomain);
  let trackingRequests = 0;
  let shieldsMatchedRequests = 0;
  let shieldsBlockedStandard = 0;
  let shieldsBlockedAggressive = 0;

  for (const req of input.network) {
    if (req.fromServiceWorker) continue;
    if (req.shields.matched) shieldsMatchedRequests += 1;
    if (req.shields.shouldBlockStandard) shieldsBlockedStandard += 1;
    if (req.shields.shouldBlockAggressive) shieldsBlockedAggressive += 1;
    if (isThirdPartyTrackingRequestV3(req, firstPartyReg)) trackingRequests += 1;
  }

  const trackingCnameCloaks = filterTrackingCnameCloaksV3(input.cnameCloaks, input.firstPartyDomain);
  const allEntitiesWithOwnership = extractAllArmEntitiesInternalV3({
    network: input.network,
    cnameCloaks: trackingCnameCloaks,
    firstPartyDomain: input.firstPartyDomain
  });
  const parentOrgs = new Set(
    allEntitiesWithOwnership.filter((e) => e.identifiedParentOrg).map((e) => e.parentOrg)
  );
  const topEntities = allEntitiesWithOwnership
    .slice(0, 15)
    .map(({ entity, parentOrg, category, requests, domains }) => ({
      entity,
      parentOrg,
      category,
      requests,
      domains
    }));

  const thirdPartyCookies = input.cookies.filter((c) => c.thirdParty).length;
  const longLivedCookies = input.cookies.filter((c) => c.ttlDays !== null && c.ttlDays > 30).length;
  const partitionedCookies = input.cookies.filter((c) => c.partitionKey !== null).length;
  const serverSideTaggingEndpoints = input.beacons.filter((b) => isServerSideTaggingBeaconV3(b)).length;
  // Plain JS document.cookie writes, routine UA-CH Client Hints calls, and
  // lone WebGPU capability checks remain in telemetry for inspection, but must
  // NOT inflate active fingerprinting counts.
  const fingerprintKindsCount = countElevatedFingerprintKindsV3(input.fingerprinting);

  return {
    ...contacts,
    trackingRequests,
    shieldsMatchedRequests,
    shieldsBlockedStandard,
    shieldsBlockedAggressive,
    distinctEntities: allEntitiesWithOwnership.length,
    distinctParentOrgs: parentOrgs.size,
    cookiesTotal: input.cookies.length,
    thirdPartyCookies,
    longLivedCookies,
    partitionedCookies,
    storageKeysTotal: input.storage.length,
    websocketsTotal: input.websockets.length,
    serviceWorkersTotal: input.serviceWorkers.length,
    beaconPlatforms: new Set(input.beacons.map((b) => b.platform)).size,
    serverSideTaggingEndpoints,
    cnameCloaksCount: trackingCnameCloaks.length,
    fingerprintKindsCount,
    keystrokeLeaksCount: input.keystrokes.leaks.length,
    topEntities
  };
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

function armHasCacheDisableFailureV3(arm: ScanArmV3): boolean {
  return Object.values(arm.probes).some((probe) => probe?.reason === "cache-disable-failed");
}

function completeProbe(probe: ProbeCoverageV3): boolean {
  return probe.status === "complete" && !probe.reason && (probe.omittedCount ?? 0) === 0;
}

/** Per-family comparability gates for arm-to-arm comparison deltas. */
export function areArmComparisonFamiliesComparableV3(
  baseline: ScanArmV3,
  variant: ScanArmV3
): {
  cookies: boolean;
  beacons: boolean;
  fingerprinting: boolean;
  keystrokes: boolean;
} {
  if (armHasCacheDisableFailureV3(baseline) || armHasCacheDisableFailureV3(variant)) {
    return { cookies: false, beacons: false, fingerprinting: false, keystrokes: false };
  }
  const complete = (name: ProbeName) => completeProbe(baseline.probes[name]) && completeProbe(variant.probes[name]);
  const cookies = complete("cookies");
  const beacons = complete("network") && complete("beacons");
  const fingerprinting = complete("fingerprinting");
  const keystrokes = complete("network") && complete("keystrokes") && [baseline, variant].every((arm) =>
    arm.conditions.activeInputProbe && Number.isSafeInteger(arm.keystrokes.fieldsTyped) && arm.keystrokes.fieldsTyped > 0
  );
  return { cookies, beacons, fingerprinting, keystrokes };
}

function comparisonEntitiesV3(arm: ScanArmV3, canonicalDomain?: string | null, legacy = false) {
  // Before v3.4 the scanner attributed the final hop only. Applying today's
  // redirect rule here would change the meaning of stored comparisons.
  const entities = extractAllArmEntitiesV3({
    network: legacy ? arm.network.map((r) => r.redirectChain?.length ? { ...r, redirectChain: [] } : r) : arm.network,
    cnameCloaks: arm.cnameCloaks,
    firstPartyDomain: inferFirstPartySiteDomainV3({ canonicalDomain, finalUrl: arm.finalUrl })
  });
  const recorded = legacy && !arm.network.length && !entities.length ? arm.summary.topEntities : entities;
  return new Set(recorded.map((e) => e.entity));
}

export function buildComparisonDeltaV3(
  baseline: ScanArmV3,
  variant: ScanArmV3,
  axis: ComparisonAxisV3,
  canonicalDomain?: string | null
): ComparisonDeltaV3 {
  return comparisonDeltaV3(
    baseline, variant, axis,
    comparisonEntitiesV3(baseline, canonicalDomain),
    comparisonEntitiesV3(variant, canonicalDomain)
  );
}

function comparisonDeltaV3(
  baseline: ScanArmV3,
  variant: ScanArmV3,
  axis: ComparisonAxisV3,
  baseEntities: Set<string>,
  variantEntities: Set<string>
): ComparisonDeltaV3 {
  const entitiesRemoved = [...baseEntities].filter((e) => !variantEntities.has(e)).sort();
  const entitiesAdded = [...variantEntities].filter((e) => !baseEntities.has(e)).sort();
  const shieldsBlockedCount = variant.network.filter((r) => r.shields.blocked).length;

  const comparable = areArmComparisonFamiliesComparableV3(baseline, variant);
  return {
    baselineArmId: baseline.armId,
    variantArmId: variant.armId,
    axis,
    requestsDelta: variant.summary.totalRequests - baseline.summary.totalRequests,
    thirdPartyRequestsDelta: variant.summary.thirdPartyRequests - baseline.summary.thirdPartyRequests,
    thirdPartyDomainsDelta: variant.summary.thirdPartyDomains - baseline.summary.thirdPartyDomains,
    cookiesDelta: comparable.cookies ? variant.summary.cookiesTotal - baseline.summary.cookiesTotal : null,
    beaconsDelta: comparable.beacons ? variant.summary.beaconPlatforms - baseline.summary.beaconPlatforms : null,
    fingerprintKindsDelta: comparable.fingerprinting
      ? variant.summary.fingerprintKindsCount - baseline.summary.fingerprintKindsCount
      : null,
    keystrokeLeaksDelta: comparable.keystrokes
      ? variant.summary.keystrokeLeaksCount - baseline.summary.keystrokeLeaksCount
      : null,
    entitiesRemoved,
    entitiesAdded,
    shieldsBlockedCount
  };
}

export function isPartialNetworkCoverageV3(arm: ScanArmV3): boolean {
  return arm.probes.network.status === "partial" || arm.loadOutcome === "timeout";
}

export function isVisitMeasuredV3(arm: ScanArmV3): boolean {
  return arm.loadOutcome === "ok" && arm.probes.network.status !== "unavailable";
}

export function formatCountWithCoverageV3(count: number, incomplete: boolean): string {
  return incomplete ? `at least ${count}` : String(count);
}

const NETWORK_DEPENDENT_PROBES = new Set<ProbeName>(["network", "beacons", "cname", "keystrokes"]);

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

/**
 * Format a numeric metric on a ScanArmV3 gated on load outcome and probe status.
 */
export function formatArmProbeCountV3(
  arm: ScanArmV3,
  probeName: ProbeName,
  count: number,
  options?: { notRunLabel?: string; forceNotRun?: boolean }
): string {
  const probe = arm.probes[probeName];
  if (isWithheldOlderScannerProbeV3(probe)) {
    return "Withheld";
  }
  const networkDep = NETWORK_DEPENDENT_PROBES.has(probeName);
  if (probe.status === "unavailable" || (networkDep && arm.probes.network.status === "unavailable")) {
    return "Unavailable";
  }
  if (arm.loadOutcome !== "ok" && arm.loadOutcome !== "timeout") {
    return "Not measured";
  }
  if (options?.forceNotRun || probe.status === "skipped") {
    return options?.notRunLabel ?? "Not run";
  }
  const partial =
    probe.status === "partial" ||
    arm.loadOutcome === "timeout" ||
    (networkDep && arm.probes.network.status === "partial");
  return formatCountWithCoverageV3(count, partial);
}

// Public evidence retains origin and path. Query values and fragments are not comparable.
function destination(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^(https|http):$/.test(parsed.protocol) ? parsed.origin + parsed.pathname : null;
  } catch {
    return null;
  }
}

function gpcObserved(arm: ScanArmV3, historical: boolean): boolean {
  const enabled = arm.conditions.gpcEnabled;
  if ((!historical || arm.gpcPageReadback !== undefined) && arm.gpcPageReadback !== enabled) return false;
  // A subresource or later iframe cannot stand in for the first document.
  const doc = arm.network.find((r) => r.resourceType === "document" && !r.initiator?.workerType);
  if (!doc || doc.phase !== "passive-load" || doc.shields.blocked || doc.fromServiceWorker ||
      !doc.requestHeaders || destination(doc.url) !== destination(arm.finalUrl)) return false;
  return enabled ? doc.requestHeaders.secGpc === "1" : doc.requestHeaders.secGpc === undefined;
}

/** A failed load preempts checks that may never have run. Otherwise keep independent blockers. */
function armComparisonBlockerV3(baseline: ScanArmV3, variant: ScanArmV3, historical: boolean): string | null {
  if (variant.loadOutcome !== "ok") return formatLoadOutcomeV3(variant.loadOutcome);
  if (baseline.loadOutcome !== "ok") return formatLoadOutcomeV3(baseline.loadOutcome);

  const arms = [baseline, variant];
  const reasons: string[] = [];
  if (arms.some(hasIncompleteScrollV3)) reasons.push("incomplete scroll check");
  if (arms.some(armHasCacheDisableFailureV3)) {
    reasons.push(formatProbeReasonV3("cache-disable-failed") ?? "cache settings unavailable");
  }
  if (arms.some(({ probes }) => !completeProbe(probes.network) && probes.network.reason !== "cache-disable-failed")) {
    reasons.push("incomplete capture");
  }
  if (arms.some((arm) => arm.conditions.shieldsMode !== "off" &&
    (isAdblockListsUnavailableV3(arm) || (arm.probes.adblockLists && !completeProbe(arm.probes.adblockLists))))) {
    reasons.push("filter lists unavailable");
  }
  const choices = arms.filter((arm) => arm.conditions.consentMode !== "observe");
  if (historical && choices.length) reasons.push("older or unrecognized scanner version");
  else if (choices.some((arm) => !arm.consent.interaction.clicked)) reasons.push("no control clicked");
  else if (!arms.every(matchesConsentChoice)) reasons.push("consent action or signals unverified");
  const target = destination(baseline.finalUrl);
  if (!target || target !== destination(variant.finalUrl)) reasons.push("different or unknown final pages");
  const from = baseline.conditions;
  const to = variant.conditions;
  if (from.activeInputProbe !== to.activeInputProbe || from.device !== to.device || from.scrollCheck !== to.scrollCheck) {
    reasons.push("different device or interaction settings");
  }
  if (arms.some(hasUnverifiedDocumentV3)) {
    reasons.push("visit could not be tied to one document");
  } else if ((from.gpcEnabled || to.gpcEnabled) && !arms.every((arm) => gpcObserved(arm, historical))) {
    reasons.push("GPC evidence missing or inconsistent");
  }
  return reasons.length ? reasons.join(", ") : null;
}

export function canCompareArmsV3(baseline: ScanArmV3, variant: ScanArmV3, axis?: ComparisonAxisV3): boolean {
  return armComparisonBlockerV3(baseline, variant, false) === null &&
    (axis === undefined || matchesIntervention(baseline, variant, axis));
}

function matchesConsentChoice(arm: ScanArmV3): boolean {
  const { mode, interaction } = arm.consent;
  if (mode !== arm.conditions.consentMode) return false;
  if (mode === "observe") return !interaction.attempted && !interaction.clicked && interaction.layer === null;
  // Activation plus a settled signal supports comparison, never a compliance claim.
  return completeProbe(arm.probes.consent) && interaction.attempted && interaction.clicked &&
    typeof interaction.clickedAtMs === "number" && interaction.clickedAtMs <= arm.durationMs &&
    checkedConsentSignalsV3(mode, arm.consent.verification, interaction.clickedAtMs) &&
    (interaction.layer === 1 || (mode === "reject-all" && interaction.layer === 2));
}

/** A named intervention must change its own setting in otherwise comparable visits. */
function matchesIntervention(baseline: ScanArmV3, variant: ScanArmV3, axis: ComparisonAxisV3): boolean {
  if (axis === "custom" || axis === "temporal") return true;
  const from = baseline.conditions;
  const to = variant.conditions;
  // The scanner disables the policy read on comparison arms after the visit.
  const sameGpc = from.gpcEnabled === to.gpcEnabled;
  const sameShields = from.shieldsMode === to.shieldsMode;
  const sameConsent = from.consentMode === to.consentMode;
  switch (axis) {
    case "gpc": return sameShields && sameConsent && !from.gpcEnabled && to.gpcEnabled;
    case "shields-standard": return sameGpc && sameConsent && !sameShields && to.shieldsMode === "standard";
    case "shields-aggressive": return sameGpc && sameConsent && !sameShields && to.shieldsMode === "aggressive";
    case "consent-accept": return sameGpc && sameShields && !sameConsent && to.consentMode === "accept-all";
    case "consent-reject": return sameGpc && sameShields && !sameConsent && to.consentMode === "reject-all";
    default: return false;
  }
}

function comparisonEvidenceV3(arm: ScanArmV3, canonicalDomain: string, legacy: boolean) {
  const summary = arm.summary;
  // Older report summaries used a different request-counting rule and can
  // lack individual observations. Keep those recorded totals as the inputs.
  const counts = legacy ? summary : recomputeContactedNetworkCountsV3(
    arm.network, inferFirstPartySiteDomainV3({ canonicalDomain, finalUrl: arm.finalUrl })
  );
  return {
    requests: (["totalRequests", "thirdPartyRequests", "thirdPartyDomains"] as const)
      .every((field) => Number.isSafeInteger(summary[field]) && summary[field] >= 0 && summary[field] === counts[field]),
    entities: comparisonEntitiesV3(arm, canonicalDomain, legacy),
    cookies: summary.cookiesTotal === arm.cookies.length,
    beacons: summary.beaconPlatforms === new Set(arm.beacons.map((b) => b.platform)).size,
    fingerprinting: summary.fingerprintKindsCount === countElevatedFingerprintKindsV3(arm.fingerprinting),
    keystrokes: summary.keystrokeLeaksCount === arm.keystrokes.leaks.length
  };
}

function sameEntities(stored: string[], expected: string[]): boolean {
  if (stored.length !== expected.length || stored.some((name) => typeof name !== "string" || !name.trim())) return false;
  const names = new Set(stored);
  return names.size === stored.length && expected.every((name) => names.has(name));
}

/** Match a stored delta to a unique pair and keep only claims supported by both visits. */
export function resolveArmComparisonsV3(report: ScanReportV3) {
  const { leadArm, comparisonArms, comparisons } = report;
  const olderScanner = isPreV31ScannerVersionV3(report.provenance.scannerVersion);
  const legacy = isPreV34ScannerVersionV3(report.provenance.scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(report.provenance.scannerVersion);
  let base: ReturnType<typeof comparisonEvidenceV3> | undefined;
  const ids = new Set([leadArm.armId]);
  const duplicates = new Set<string>();
  for (const { armId } of comparisonArms) {
    if (ids.has(armId)) duplicates.add(armId);
    ids.add(armId);
  }
  const byVariant = new Map<string, ComparisonDeltaV3 | null>();
  for (const delta of comparisons) {
    if (delta.baselineArmId !== leadArm.armId) continue;
    byVariant.set(delta.variantArmId, byVariant.has(delta.variantArmId) ? null : delta);
  }
  return comparisonArms.map((arm) => {
    const blocker = armComparisonBlockerV3(leadArm, arm, isPreV36ScannerVersionV3(report.provenance.scannerVersion));
    if (blocker) return { arm, delta: null, reason: blocker };
    const delta = byVariant.get(arm.armId);
    if (duplicates.has(leadArm.armId) || duplicates.has(arm.armId) || delta === null) {
      return { arm, delta: null, reason: "ambiguous comparison" };
    }
    if (!delta) return { arm, delta: null, reason: "no unique comparison recorded" };
    base ??= comparisonEvidenceV3(leadArm, report.canonicalDomain, legacy);
    const visit = comparisonEvidenceV3(arm, report.canonicalDomain, legacy);
    const expected = comparisonDeltaV3(leadArm, arm, delta.axis, base.entities, visit.entities);
    if (!matchesIntervention(leadArm, arm, delta.axis) ||
        !base.requests || !visit.requests ||
        delta.requestsDelta !== expected.requestsDelta ||
        delta.thirdPartyRequestsDelta !== expected.thirdPartyRequestsDelta ||
        delta.thirdPartyDomainsDelta !== expected.thirdPartyDomainsDelta ||
        delta.shieldsBlockedCount !== expected.shieldsBlockedCount ||
        !sameEntities(delta.entitiesAdded, expected.entitiesAdded) ||
        !sameEntities(delta.entitiesRemoved, expected.entitiesRemoved)) {
      return { arm, delta: null, reason: "comparison contradicts the recorded visits" };
    }
    // Nullable families may fail independently. Never supply a missing value
    // or turn an unsupported claim into a measured zero.
    const supported: ComparisonDeltaV3 = {
      ...expected,
      cookiesDelta: base.cookies && visit.cookies && delta.cookiesDelta === expected.cookiesDelta ? delta.cookiesDelta : null,
      beaconsDelta: base.beacons && visit.beacons && delta.beaconsDelta === expected.beaconsDelta ? delta.beaconsDelta : null,
      fingerprintKindsDelta: !olderScanner && base.fingerprinting && visit.fingerprinting &&
        delta.fingerprintKindsDelta === expected.fingerprintKindsDelta ? delta.fingerprintKindsDelta : null,
      keystrokeLeaksDelta: !typingWithheld && base.keystrokes && visit.keystrokes &&
        delta.keystrokeLeaksDelta === expected.keystrokeLeaksDelta ? delta.keystrokeLeaksDelta : null,
      entitiesAdded: [...delta.entitiesAdded],
      entitiesRemoved: [...delta.entitiesRemoved]
    };
    return { arm, delta: supported, reason: null };
  });
}

export function formatDeltaV3(value: number | null): string {
  if (value === null) return "Not comparable";
  if (value === 0) return "no change";
  return value > 0 ? `+${value}` : String(value);
}

/** Generate site-behavior-first highlights gated on load outcome and probe status. */
export function buildReportHighlightsV3(
  leadArm: ScanArmV3,
  canonicalDomain?: string | null,
  historicalJson = false
): ReportHighlightV3[] {
  const highlights: ReportHighlightV3[] = [];
  const s = leadArm.summary;
  const netStatus = leadArm.probes.network.status;

  const fingerprintingWithheld = leadArm.probes.fingerprinting.reason === "recorded-by-older-scanner";
  if (
    fingerprintingWithheld ||
    leadArm.probes.keystrokes.reason === "recorded-by-older-scanner" ||
    leadArm.consent.verification.reason === "recorded-by-older-scanner"
  ) {
    highlights.push({
      id: "older-scanner-withheld",
      severity: "info",
      category: "third-parties",
      title: "Recorded by an older or unrecognized scanner version",
      // Name only what is withheld: before sbl-v3.1.0 all three checks, from
      // sbl-v3.1.0 to sbl-v3.2.0 consent verification and the typing test
      // (the public view withholds both below the same version).
      detail: fingerprintingWithheld ? OLDER_SCANNER_WITHHELD_NOTICE_V3 : OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3
    });
  }

  if (leadArm.probes.network.reason === "adblock-engine-unavailable") {
    highlights.push({
      id: "shields-unavailable",
      severity: "info",
      category: "third-parties",
      title: "Brave Shields filter-list matching was unavailable for this visit",
      detail: "The Brave Shields filter lists did not load, so this Brave Shields visit did not run and nothing is reported as absent."
    });
    return highlights;
  }

  if (leadArm.loadOutcome !== "ok") {
    const pageTextUnverified =
      leadArm.loadOutcome === "page-unverified" ||
      leadArm.phases.some((p) => p.reason === "page-subject-unverified");
    const title = pageTextUnverified
      ? "Page text could not be read, so the site was not verified"
      : leadArm.loadOutcome === "bot-wall"
        ? "Visit hit a challenge or block page, so the site was not measured"
        : leadArm.loadOutcome === "consent-wall"
          ? "Visit hit a blocking consent interstitial, so the site was not measured"
          : leadArm.loadOutcome === "http-error"
            ? `Page returned HTTP ${leadArm.httpStatus ?? "error"}, so the site was not measured`
            : leadArm.loadOutcome === "timeout"
              ? "Visit timed out before completing"
              : leadArm.loadOutcome === "unavailable"
                ? "Visit could not run because a required check was unavailable"
                : "Page did not load, so the site was not measured";
    const detail = pageTextUnverified
      ? "The page responded, but its text could not be read before verification timed out, so no claim of absence can be made from this visit."
      : leadArm.loadOutcome === "timeout" && netStatus !== "unavailable" && s.thirdPartyDomains > 0
        ? `Partial capture before timeout recorded at least ${s.thirdPartyDomains} third-party ${plural(s.thirdPartyDomains, "domain")} across at least ${s.totalRequests} requests.`
        : `Visit did not complete: ${formatLoadOutcomeV3(leadArm.loadOutcome)}${leadArm.httpStatus !== null ? ` (HTTP ${leadArm.httpStatus})` : ""}. No claim of absence can be made from this visit.`;
    highlights.push({
      id: "visit-incomplete",
      severity: "info",
      category: "third-parties",
      title,
      detail
    });
    return highlights;
  }

  if (netStatus === "unavailable") {
    highlights.push({
      id: "network-unavailable",
      severity: "info",
      category: "third-parties",
      title: "Network capture was unavailable for this visit",
      detail: `The network collector could not record requests (${formatProbeReasonV3(leadArm.probes.network.reason) ?? "network capture was unavailable"}), so network-based checks did not run.`
    });
    return highlights;
  }

  const unverifiedDocument = hasUnverifiedDocumentV3(leadArm);
  if (unverifiedDocument) {
    highlights.push({
      id: "unverified-document",
      severity: "info",
      category: "third-parties",
      title: "The scanner could not tie this visit to one page",
      detail: "The observations may span different pages. This visit cannot support a comparison or establish that an activity was absent."
    });
  }
  const incompleteScroll = hasIncompleteScrollV3(leadArm);
  if (incompleteScroll) {
    highlights.push({
      id: "incomplete-scroll",
      severity: "info",
      category: "third-parties",
      title: "The scroll check did not finish",
      detail: "The scanner could have missed requests that start farther down the page. This visit cannot support a comparison."
    });
  }
  const partialNetwork = netStatus === "partial";
  const adblockUnavailable = isAdblockListsUnavailableV3(leadArm);
  if (partialNetwork) {
    const omitted = leadArm.probes.network.omittedCount;
    highlights.push({
      id: "partial-capture",
      severity: "info",
      category: "third-parties",
      title: "Partial network capture recorded during this visit",
      detail: `Network capture was incomplete (${formatProbeReasonV3(leadArm.probes.network.reason) ?? "capture did not finish"}${typeof omitted === "number" && omitted > 0 ? `, ${omitted} records omitted` : ""}), so counts are lower bounds and no absence is stated.`
    });
  }
  if (adblockUnavailable) {
    highlights.push({
      id: "adblock-lists-unavailable",
      severity: "info",
      category: "third-parties",
      title: "Brave Shields filter lists were unavailable for this visit",
      detail: "The Brave Shields filter lists did not load, so filter-list matching and tracking request counts are unavailable."
    });
  }

  if (
    leadArm.keystrokes.leaks.length > 0 &&
    leadArm.probes.keystrokes.status !== "unavailable" &&
    leadArm.probes.keystrokes.status !== "skipped"
  ) {
    const recipients = [...new Set(leadArm.keystrokes.leaks.map((l) => l.cnameTarget ?? l.domain))];
    highlights.push({
      id: "typing-test-transmission",
      severity: "critical",
      category: "keystrokes",
      title: `The typing test recorded typed input sent before submission to ${recipients.length} ${plural(recipients.length, "recipient")}`,
      detail: `A test value typed into a form field appeared in ${[...new Set(leadArm.keystrokes.leaks.map((l) => l.transport))].join(", ")} requests to ${recipients.slice(0, 4).join(", ")} before submission.`
    });
  }

  const siteDomain = inferFirstPartySiteDomainV3({
    canonicalDomain,
    finalUrl: leadArm.finalUrl
  });
  const trackingCnameCloaks = filterTrackingCnameCloaksV3(leadArm.cnameCloaks, siteDomain);
  if (
    trackingCnameCloaks.length > 0 &&
    leadArm.probes.cname.status !== "unavailable" &&
    leadArm.probes.cname.status !== "skipped"
  ) {
    const names = [...new Set(trackingCnameCloaks.map((c) => c.entity.entity))];
    highlights.push({
      id: "cname-cloaking",
      severity: "high",
      category: "cname-cloaking",
      title: `${trackingCnameCloaks.length} first-party ${plural(trackingCnameCloaks.length, "subdomain")} resolved via CNAME to third-party tracking hosts`,
      detail: `DNS CNAME resolution linked ${trackingCnameCloaks.map((c) => c.host).slice(0, 3).join(", ")} to ${names.slice(0, 4).join(", ")}.`
    });
  }

  if (leadArm.probes.beacons.status !== "unavailable" && leadArm.probes.beacons.status !== "skipped") {
    const piiBeacons = leadArm.beacons.filter(
      (b) => getContactIdentifierCategoriesV3(b.identifierCategories).length > 0
    );
    if (piiBeacons.length > 0) {
      const categories = [
        ...new Set(piiBeacons.flatMap((b) => getContactIdentifierCategoriesV3(b.identifierCategories)))
      ];
      highlights.push({
        id: "beacon-identifiers",
        severity: "high",
        category: "beacons",
        title: `Tracking beacons attached personal-identifier fields (${categories.join(", ")})`,
        detail: `Observed populated contact-data parameters on ${[...new Set(piiBeacons.map((b) => historicalJson ? b.platform : beaconDisplayNamesV3(b).platform))].slice(0, 4).join(", ")} requests (values never stored).`
      });
    }

    const sgtmBeacons = leadArm.beacons.filter((b) => isServerSideTaggingBeaconV3(b));
    if (sgtmBeacons.length > 0) {
      highlights.push(historicalJson ? {
        id: "server-side-tagging",
        severity: "high",
        category: "server-side-tagging",
        title: `First-party server-side tagging detected on ${sgtmBeacons.length} ${plural(sgtmBeacons.length, "endpoint")}`,
        detail: `First-party hosts (${sgtmBeacons.map((b) => b.endpointHost).slice(0, 3).join(", ")}) carried ${sgtmBeacons.map((b) => b.product).slice(0, 3).join(", ")}.`
      } : {
        id: "server-side-tagging",
        severity: "info",
        category: "beacons",
        title: "First-party requests matched analytics patterns",
        detail: `${[...new Set(sgtmBeacons.map((b) => b.endpointHost))].slice(0, 3).join(", ")} matched ${[...new Set(sgtmBeacons.map((b) => beaconDisplayNamesV3(b).product))].slice(0, 3).join(", ")}. The browser cannot confirm server processing or forwarding.`
      });
    }
  }

  if (leadArm.probes.fingerprinting.status !== "unavailable" && leadArm.probes.fingerprinting.status !== "skipped") {
    const replayFp = leadArm.fingerprinting.filter(
      (f) =>
        (f.kind === "canvas" ||
          f.kind === "webgl" ||
          f.kind === "audio" ||
          f.kind === "webgpu" ||
          f.kind === "mutation-observer-replay") &&
        !isSingleWebgpuProbeOnlyV3(f)
    );
    if (replayFp.length > 0) {
      highlights.push({
        id: "fingerprinting-and-replay",
        severity: "high",
        category: "fingerprinting",
        title: `${replayFp.length} high-entropy fingerprinting or DOM-replay ${plural(replayFp.length, "signal")} observed`,
        detail: `Detected ${replayFp.map((f) => f.kind).join(", ")} across ${[...new Set(replayFp.flatMap((f) => f.realms))].join(", ")}.`
      });
    }
  }

  if (
    leadArm.policy &&
    !leadArm.policy.truncated &&
    leadArm.policy.unmentionedEntities.length > 0 &&
    completeProbe(leadArm.probes.policy) &&
    completeProbe(leadArm.probes.network) &&
    (historicalJson || completeProbe(leadArm.probes.cname))
  ) {
    highlights.push({
      id: "policy-unmentioned-entities",
      severity: "medium",
      category: "policy",
      title: historicalJson
        ? `${leadArm.policy.unmentionedEntities.length} observed tracking ${plural(leadArm.policy.unmentionedEntities.length, "company", "companies")} not found in the page that was read`
        : `The scanner did not find ${leadArm.policy.unmentionedEntities.length} observed tracking ${plural(leadArm.policy.unmentionedEntities.length, "name")} in the policy page it read.`,
      detail: `Not found in ${leadArm.policy.url}: ${leadArm.policy.unmentionedEntities.slice(0, 5).join(", ")}.` +
        (historicalJson ? "" : " The policy may use a different name or describe a category of services.")
    });
  }

  if (s.thirdPartyDomains > 0) {
    const domainCount = formatCountWithCoverageV3(s.thirdPartyDomains, partialNetwork);
    const identifiedParentOrgs =
      leadArm.network.length > 0 || leadArm.cnameCloaks.length > 0
        ? countIdentifiedParentOrgsV3({
            network: leadArm.network,
            cnameCloaks: trackingCnameCloaks,
            firstPartyDomain: siteDomain
          })
        : s.distinctParentOrgs;
    const orgCount = formatCountWithCoverageV3(identifiedParentOrgs, partialNetwork);
    const thirdPartyTracking =
      leadArm.network.length > 0 ? countThirdPartyTrackingRequestsV3(leadArm.network, siteDomain) : s.trackingRequests;
    const thirdPartyStandard =
      leadArm.network.length > 0
        ? leadArm.network.filter((r) => !r.shields.blocked && !r.fromServiceWorker && r.thirdParty && r.shields.shouldBlockStandard).length
        : s.shieldsBlockedStandard;
    const thirdPartyAggressive =
      leadArm.network.length > 0
        ? leadArm.network.filter((r) => !r.shields.blocked && !r.fromServiceWorker && r.thirdParty && r.shields.shouldBlockAggressive).length
        : s.shieldsBlockedAggressive;
    const trackingCount = formatCountWithCoverageV3(thirdPartyTracking, partialNetwork);
    const totalCount = formatCountWithCoverageV3(s.totalRequests, partialNetwork);
    const ownershipSuffix =
      identifiedParentOrgs > 0
        ? ` across ${orgCount} corporate ${plural(identifiedParentOrgs, "group")}`
        : " (no identified corporate groups)";
    highlights.push({
      id: "third-party-footprint",
      severity: s.thirdPartyDomains >= 25 ? "medium" : "info",
      category: "third-parties",
      title: `Contacted ${domainCount} third-party ${plural(s.thirdPartyDomains, "domain")}${ownershipSuffix}`,
      detail: adblockUnavailable
        ? `Recorded ${totalCount} total requests; Brave Shields filter-list matching was unavailable during this visit.`
        : `${trackingCount} of ${totalCount} contacted requests were third-party requests that matched a tracking service or a Brave Shields filter rule (Brave Shields matched ${thirdPartyStandard} standard / ${thirdPartyAggressive} aggressive of the third-party requests).`
    });
  } else if (completeProbe(leadArm.probes.network) && !incompleteScroll && !unverifiedDocument) {
    const cookieStatus = leadArm.probes.cookies.status;
    const cookieClause =
      cookieStatus === "complete"
        ? ` and ${s.cookiesTotal} ${plural(s.cookiesTotal, "cookie")}.`
        : cookieStatus === "partial"
          ? ` and at least ${s.cookiesTotal} ${plural(s.cookiesTotal, "cookie")}.`
          : cookieStatus === "unavailable"
            ? "; cookie capture was unavailable."
            : ".";
    highlights.push({
      id: "minimal-footprint",
      severity: "info",
      category: "third-parties",
      title: historicalJson && !leadArm.websockets.some((ws) => ws.thirdParty)
        ? "No third-party domains contacted during this visit"
        : "No third-party HTTP requests recorded during this visit",
      detail: `Recorded ${s.totalRequests} first-party ${plural(s.totalRequests, "request")}${cookieClause}` +
        (leadArm.websockets.some((ws) => ws.thirdParty) ? " A separate third-party WebSocket was recorded." : "")
    });
  }

  return highlights;
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return n === 1 ? singular : pluralForm;
}

/**
 * Pure summary, comparison-delta, and behavior-first highlight builders for
 * Site Behavior Lab v3 reports.
 *
 * Replaces the old boilerplate Shields-delta-only headline with site-behavior-
 * first highlights ordered by recorded observations (the typing test,
 * CNAME uncloaking, server-side tagging, fingerprinting/replay,
 * long-lived third-party tracking, policy checks).
 */

import { typingEvidenceV3, typingTransportLabelV3 } from "../typing-evidence";
import { canCheckPolicyNames } from "../coverage";
import {
  countThirdPartyTrackingRequestsV3,
  hasUnconfirmedDeliveryV3,
  networkPartyIssueV3,
  recomputeContactedNetworkCountsV3,
  recordedVisitCountsV3,
  validNetworkTotalsV3
} from "../visit-evidence";
export {
  countThirdPartyTrackingRequestsV3,
  isThirdPartyTrackingRequestV3,
  recomputeContactedNetworkCountsV3
} from "../visit-evidence";
import {
  extractAllArmEntitiesV3,
  extractAllArmEntitiesWithOwnershipV3,
  normalizeFirstPartyRegV3,
  summarizeArmEntitiesV3,
  visitFirstPartyV3
} from "../entity-evidence";
export {
  extractAllArmEntitiesV3,
  extractThirdPartyRedirectHopsV3
} from "../entity-evidence";
import { MAX_HIGHLIGHT_DETAIL_CHARS_V3 } from "../highlight-limits";
import { trackingCountDisplayV3, armCountDisplayV3, countProbeStatusV3, resolveBeaconCoverageV3 } from "../count-format";
import { checkedConsentSignalsV3 } from "../probes/consent-probe";
import { filterTrackingCnameCloaksV3, inferFirstPartySiteDomainV3 } from "../cname-hosts";
import {
  beaconDisplayNamesV3,
  beaconEvidenceIssueV3,
  countElevatedFingerprintKindsV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasIncompleteScrollV3,
  sameFinalPageV3,
  hasInconsistentLoadV3,
  hasUnverifiedDocumentV3,
  haveComparableTypingCountsV3,
  isAdblockListsUnavailableV3,
  isPreV31ScannerVersionV3,
  isPreV34ScannerVersionV3,
  visitEvidenceGapsV3,
  hasSimulatedPreflightsV3,
  isPreV36ScannerVersionV3,
  withholdConsentVerdictV3,
  isPreV323ScannerVersionV3,
  isPreV333ScannerVersionV3,
  isPreV334ScannerVersionV3,
  confirmedWebSocketHostV3,
  isServerSideTaggingBeaconV3,
  isElevatedFingerprintDetectionV3,
  isTypingTestWithheldV3,
  isWithheldOlderScannerProbeV3,
  OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3,
  OLDER_SCANNER_WITHHELD_NOTICE_V3,
  policyNamesMayBeCappedV3,
  type ArmSummaryV3,
  BeaconEventSummaryV3,
  CnameCloakV3,
  ComparisonAxisV3,
  ComparisonDeltaV3,
  ConsentSummaryV3,
  CookieRecordV3,
  FingerprintDetectionV3,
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
  catalogDigest?: string;
}): ArmSummaryV3 {
  const firstPartyReg = normalizeFirstPartyRegV3(input.firstPartyDomain, input.network);
  const contacts = recomputeContactedNetworkCountsV3(input.network, input.firstPartyDomain);
  const trackingRequests = countThirdPartyTrackingRequestsV3(input.network, firstPartyReg, input.catalogDigest);
  const recorded = recordedVisitCountsV3(input);

  const trackingCnameCloaks = filterTrackingCnameCloaksV3(input.cnameCloaks, input.firstPartyDomain);
  const entities = extractAllArmEntitiesWithOwnershipV3(input);
  return {
    ...contacts,
    trackingRequests,
    ...recorded,
    ...summarizeArmEntitiesV3(entities),
    serverSideTaggingEndpoints: input.beacons.filter(isServerSideTaggingBeaconV3).length,
    cnameCloaksCount: trackingCnameCloaks.length
  };
}

export function armHasCacheDisableFailureV3(arm: ScanArmV3): boolean {
  return Object.values(arm.probes).some((probe) => probe?.reason === "cache-disable-failed");
}

export function isCompleteProbeV3(probe: ProbeCoverageV3 | undefined): boolean {
  return countProbeStatusV3(probe) === "complete";
}

export function hasIncompleteFilterListsV3(arm: ScanArmV3): boolean {
  return isAdblockListsUnavailableV3(arm) ||
    (arm.probes.adblockLists !== undefined && !isCompleteProbeV3(arm.probes.adblockLists));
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
  const complete = (name: ProbeName) => isCompleteProbeV3(baseline.probes[name]) && isCompleteProbeV3(variant.probes[name]);
  const cookies = complete("cookies");
  const beacons = complete("network") && [baseline, variant].every(arm =>
    isCompleteProbeV3(resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons))
  );
  const fingerprinting = complete("fingerprinting");
  const keystrokes = complete("network") && complete("keystrokes") &&
    haveComparableTypingCountsV3(baseline.keystrokes, variant.keystrokes) &&
    [baseline, variant].every(arm => typingEvidenceV3(arm).covered);
  return { cookies, beacons, fingerprinting, keystrokes };
}

function comparisonEntitiesV3(arm: ScanArmV3, canonicalDomain?: string | null, legacy = false, catalogDigest?: string) {
  // Before v3.4 the scanner attributed the final hop only. Applying today's
  // redirect rule here would change the meaning of stored comparisons.
  const entities = extractAllArmEntitiesV3({
    catalogDigest,
    network: legacy ? arm.network.map((r) => r.redirectChain?.length ? { ...r, redirectChain: [] } : r) : arm.network,
    cnameCloaks: arm.cnameCloaks,
    firstPartyDomain: legacy ? inferFirstPartySiteDomainV3({ canonicalDomain, finalUrl: arm.finalUrl }) : visitFirstPartyV3(arm, canonicalDomain ?? "")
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
  // A missing DNS answer can make a service disappear from just one visit.
  // Keep unrelated request and cookie deltas available.
  const aliasesComplete = isCompleteProbeV3(baseline.probes.cname) && isCompleteProbeV3(variant.probes.cname);
  const entitiesRemoved = aliasesComplete ? [...baseEntities].filter((e) => !variantEntities.has(e)).sort() : [];
  const entitiesAdded = aliasesComplete ? [...variantEntities].filter((e) => !baseEntities.has(e)).sort() : [];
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
    ...(!aliasesComplete ? { entitiesWithheld: true as const } : {}),
    shieldsBlockedCount
  };
}

export function formatCountWithCoverageV3(count: number, incomplete: boolean): string {
  return incomplete ? `at least ${count}` : String(count);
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
  const display = armCountDisplayV3(arm, probeName);
  if (display.label === "Not run" || (!display.label && options?.forceNotRun)) {
    return options?.notRunLabel ?? "Not run";
  }
  return display.format(count);
}

/** Only replaying a previously recorded comparison permits an absent legacy page reading. */
export function gpcObservedV3(arm: ScanArmV3, historical = false): boolean {
  const enabled = arm.conditions.gpcEnabled;
  if ((!historical || arm.gpcPageReadback !== undefined) && arm.gpcPageReadback !== enabled) return false;
  // A subresource or later iframe cannot stand in for the first document.
  const doc = arm.network.find((r) => r.resourceType === "document" && !r.initiator?.workerType);
  if (!doc || doc.phase !== "passive-load" || doc.shields.blocked || doc.fromServiceWorker ||
      !doc.requestHeaders || !sameFinalPageV3(doc.url, arm.finalUrl)) return false;
  return enabled ? doc.requestHeaders.secGpc === "1" : doc.requestHeaders.secGpc === undefined;
}

/** A failed load preempts checks that may never have run. Otherwise keep independent blockers. */
function armComparisonBlockerV3(baseline: ScanArmV3, variant: ScanArmV3, historical: boolean, current = true): string | null {
  if (hasInconsistentLoadV3(baseline) || hasInconsistentLoadV3(variant)) return "inconsistent HTTP status";
  if (variant.loadOutcome !== "ok") return formatLoadOutcomeV3(variant.loadOutcome);
  if (baseline.loadOutcome !== "ok") return formatLoadOutcomeV3(baseline.loadOutcome);

  const arms = [baseline, variant];
  const reasons: string[] = [];
  if (current && arms.some(arm => visitEvidenceGapsV3(arm).includes("load"))) reasons.push("incomplete page load");
  if (arms.some(hasIncompleteScrollV3)) reasons.push("incomplete scroll check");
  if (arms.some(armHasCacheDisableFailureV3)) {
    reasons.push(formatProbeReasonV3("cache-disable-failed") ?? "cache settings unavailable");
  }
  if (arms.some(({ probes }) => !isCompleteProbeV3(probes.network) && probes.network.reason !== "cache-disable-failed")) {
    reasons.push("incomplete capture");
  }
  if (arms.some((arm) => arm.conditions.shieldsMode !== "off" && hasIncompleteFilterListsV3(arm))) {
    reasons.push("filter lists unavailable");
  }
  const choices = arms.filter((arm) => arm.conditions.consentMode !== "observe");
  if (historical && choices.length) reasons.push("older or unrecognized scanner version");
  else if (choices.some((arm) => !arm.consent.interaction.clicked)) reasons.push("no control clicked");
  else if (!arms.every(matchesConsentChoiceV3)) reasons.push("consent action or signals unverified");
  if (!sameFinalPageV3(baseline.finalUrl, variant.finalUrl)) reasons.push("different or unknown final pages");
  const from = baseline.conditions;
  const to = variant.conditions;
  if (from.activeInputProbe !== to.activeInputProbe || from.device !== to.device || from.scrollCheck !== to.scrollCheck) {
    reasons.push("different device or interaction settings");
  }
  if (arms.some(hasUnverifiedDocumentV3)) {
    reasons.push("visit could not be tied to one document");
  } else if ((from.gpcEnabled || to.gpcEnabled) && !arms.every((arm) => gpcObservedV3(arm, historical))) {
    reasons.push("GPC evidence missing or inconsistent");
  }
  return reasons.length ? reasons.join(", ") : null;
}

export function canCompareArmsV3(baseline: ScanArmV3, variant: ScanArmV3, axis?: ComparisonAxisV3): boolean {
  return armComparisonBlockerV3(baseline, variant, false) === null &&
    !networkPartyIssueV3(baseline) && !networkPartyIssueV3(variant) &&
    (axis === undefined || matchesIntervention(baseline, variant, axis));
}

export function matchesConsentChoiceV3(arm: ScanArmV3): boolean {
  const { mode, interaction } = arm.consent;
  if (mode !== arm.conditions.consentMode) return false;
  if (mode === "observe") return !interaction.attempted && !interaction.clicked && interaction.layer === null;
  // Activation plus a settled signal supports comparison, never a compliance claim.
  return isCompleteProbeV3(arm.probes.consent) && interaction.attempted && interaction.clicked &&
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

function comparisonEvidenceV3(arm: ScanArmV3, canonicalDomain: string, legacy: boolean, catalogDigest: string) {
  const summary = arm.summary;
  // Older report summaries used a different request-counting rule and can
  // lack individual observations. Keep those recorded totals as the inputs.
  return {
    requests: validNetworkTotalsV3(arm, canonicalDomain, legacy),
    entities: comparisonEntitiesV3(arm, canonicalDomain, legacy, catalogDigest),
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
export function resolveArmComparisonsV3(report: ScanReportV3, purpose: "current" | "validate-stored" | "published" = "current") {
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
    const version = report.provenance.scannerVersion;
    if (purpose === "current" && [leadArm, arm].some(a => hasSimulatedPreflightsV3(a, version))) {
      return { arm, delta: null, reason: "cross-origin permission checks were answered locally" };
    }
    if (purpose !== "validate-stored" && [leadArm, arm].some(a =>
      a.conditions.consentMode !== "observe" && withholdConsentVerdictV3(version, a.consent.verification))) {
      return { arm, delta: null, reason: "older or unrecognized scanner version" };
    }
    const blocker = armComparisonBlockerV3(leadArm, arm, isPreV36ScannerVersionV3(version), purpose === "current");
    if (blocker) return { arm, delta: null, reason: blocker };
    const delta = byVariant.get(arm.armId);
    if (duplicates.has(leadArm.armId) || duplicates.has(arm.armId) || delta === null) {
      return { arm, delta: null, reason: "ambiguous comparison" };
    }
    if (!delta) return { arm, delta: null, reason: "no unique comparison recorded" };
    base ??= comparisonEvidenceV3(leadArm, report.canonicalDomain, legacy, report.provenance.engineVersions.entityCatalogDigest);
    const visit = comparisonEvidenceV3(arm, report.canonicalDomain, legacy, report.provenance.engineVersions.entityCatalogDigest);
    const expected = comparisonDeltaV3(leadArm, arm, delta.axis, base.entities, visit.entities);
    if (!matchesIntervention(leadArm, arm, delta.axis) ||
        !base.requests || !visit.requests ||
        delta.requestsDelta !== expected.requestsDelta ||
        delta.thirdPartyRequestsDelta !== expected.thirdPartyRequestsDelta ||
        delta.thirdPartyDomainsDelta !== expected.thirdPartyDomainsDelta ||
        delta.shieldsBlockedCount !== expected.shieldsBlockedCount ||
        Boolean(delta.entitiesWithheld) !== Boolean(expected.entitiesWithheld) ||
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

// The request log includes attempts that do not count as HTTP contacts.
function minimalFootprintTitle(arm: ScanArmV3, historicalJson: boolean): string | null {
  if (historicalJson) {
    return arm.websockets.some(ws => ws.thirdParty)
      ? "No third-party HTTP requests recorded during this visit"
      : "No third-party domains contacted during this visit";
  }
  let blocked = false;
  let local = false;
  for (const req of arm.network) {
    if (!req.thirdParty) continue;
    if (req.fromServiceWorker) local = true;
    else if (req.shields.blocked) blocked = true;
    else return null; // A zero summary cannot establish what happened to this request.
  }
  if (blocked && local) return "Third-party HTTP requests were blocked or handled locally";
  if (blocked) return "Shields blocked all recorded third-party HTTP requests";
  if (local) return "Service workers handled all recorded third-party HTTP requests";
  return "No third-party HTTP requests recorded during this visit";
}

/** Generate site-behavior-first highlights gated on load outcome and probe status. */
export function buildReportHighlightsV3(
  leadArm: ScanArmV3,
  canonicalDomain?: string | null,
  publishedVersion?: string,
  catalogDigest?: string
): ReportHighlightV3[] {
  const archived = publishedVersion !== undefined && isPreV323ScannerVersionV3(publishedVersion);
  const historicalJson = publishedVersion !== undefined && isPreV36ScannerVersionV3(publishedVersion);
  const priorWording = publishedVersion !== undefined && isPreV333ScannerVersionV3(publishedVersion);
  const highlights: ReportHighlightV3[] = [];
  const s = leadArm.summary;
  const netStatus = historicalJson ? leadArm.probes.network.status : countProbeStatusV3(leadArm.probes.network);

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
      detail: fingerprintingWithheld ? OLDER_SCANNER_WITHHELD_NOTICE_V3
        : priorWording || leadArm.probes.keystrokes.reason === "recorded-by-older-scanner"
          ? OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3
          : "Consent verification is withheld because the rules have changed since this visit."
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

  if (hasInconsistentLoadV3(leadArm) || networkPartyIssueV3(leadArm)) {
    highlights.push({
      id: "visit-incomplete",
      severity: "info",
      category: "third-parties",
      title: "The recorded visit contains conflicting evidence",
      detail: "The visit outcome or network labels could not be verified. Run a new scan before drawing conclusions."
    });
    return highlights;
  }

  if (leadArm.loadOutcome !== "ok") {
    const minimal = leadArm.phases.find(p => p.name === "passive-load")?.reason;
    const crashed = leadArm.phases.some(p => p.reason === "page-crashed");
    if (crashed || minimal === "page-content-unverified") {
      highlights.push({
        id: "visit-incomplete", severity: "info", category: "third-parties",
        title: crashed ? "The page crashed during the visit" : "The requested page was not verified",
        detail: crashed ? "Earlier observations remain available. The page stopped responding before measurement finished."
          : "The scanner saw an empty page or placeholder on both checks. This visit cannot establish what a working page would contact."
      });
      return highlights;
    }
    if (minimal === "minimal-document-shell" || minimal === "minimal-document-unverified" || minimal === "minimal-document-state") {
      highlights.push({
        id: "visit-incomplete", severity: "info", category: "third-parties",
        title: "The requested page was not verified",
        detail: minimal === "minimal-document-state"
          ? "One small document sent cookie headers. The browser recorded no further requests to confirm whether a working page or an intermediate message loaded."
          : minimal === "minimal-document-shell"
            ? "The browser received one small document with no recognizable page content. The visit cannot establish which services the working page contacts."
            : "Only one small document was recorded. This earlier capture cannot establish what was displayed or whether the browser reached the working page."
      });
      return highlights;
    }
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
      : leadArm.loadOutcome === "timeout" && (netStatus === "complete" || netStatus === "partial") && s.thirdPartyDomains > 0
        ? `Partial capture before timeout recorded at least ${s.thirdPartyDomains} third-party ${plural(s.thirdPartyDomains, "domain")} across at least ${s.totalRequests} requests.`
        : `Visit did not complete: ${formatLoadOutcomeV3(leadArm.loadOutcome)}${leadArm.httpStatus !== null ? ` (HTTP ${leadArm.httpStatus})` : ""}.${leadArm.loadOutcome === "navigation-error" ? " The record cannot distinguish a site failure from a problem on the scanner network path." : ""} No claim of absence can be made from this visit.`;
    highlights.push({
      id: "visit-incomplete",
      severity: "info",
      category: "third-parties",
      title,
      detail
    });
    return highlights;
  }

  if (netStatus === "unavailable" || netStatus === "skipped") {
    highlights.push({
      id: "network-unavailable",
      severity: "info",
      category: "third-parties",
      title: netStatus === "skipped" ? "Network capture did not run for this visit" : "Network capture was unavailable for this visit",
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
    const transports = new Set(leadArm.keystrokes.leaks.flatMap(l =>
      [l.transport, ...(l.additionalMatches ?? []).map(m => m.transport)].map(typingTransportLabelV3)
    ));
    highlights.push({
      id: "typing-test-transmission",
      severity: "critical",
      category: "keystrokes",
      title: `The typing test recorded typed input sent before submission to ${recipients.length} ${plural(recipients.length, "recipient")}`,
      detail: `A test value typed into a form field appeared via ${[...transports].join(", ")} in traffic to ${recipients.slice(0, 4).join(", ")} before submission.`
    });
  }

  const siteDomain = visitFirstPartyV3(leadArm, canonicalDomain ?? "");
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
    const supported = leadArm.beacons.filter(b => !beaconEvidenceIssueV3(b));
    const piiBeacons = supported.filter(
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

    const sgtmBeacons = supported.filter(isServerSideTaggingBeaconV3);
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
    // Preserve pinned corpus JSON without trusting stored highlight text.
    // All displays and newly generated reports use the same gate as SARIF.
    const replayFp = leadArm.fingerprinting.filter(f => isElevatedFingerprintDetectionV3(f) &&
      (!archived || ["canvas", "webgl", "audio", "webgpu", "mutation-observer-replay"].includes(f.kind)));
    if (replayFp.length > 0) {
      highlights.push({
        id: "fingerprinting-and-replay",
        severity: "high",
        category: "fingerprinting",
        title: `${replayFp.length} ${archived ? "high-entropy" : "elevated"} fingerprinting or DOM-replay ${plural(replayFp.length, "signal")} observed`,
        detail: `Detected ${replayFp.map((f) => f.kind).join(", ")} across ${[...new Set(replayFp.flatMap((f) => f.realms))].join(", ")}.${archived ? "" : " These signals can have legitimate uses."}`
      });
    }
  }

  let policyLead: ReportHighlightV3 | undefined;
  const original = publishedVersion !== undefined && isPreV334ScannerVersionV3(publishedVersion);
  if (
    leadArm.policy &&
    !leadArm.policy.truncated &&
    leadArm.policy.unmentionedEntities.length > 0 &&
    (original || canCheckPolicyNames(leadArm)) &&
    isCompleteProbeV3(leadArm.probes.policy) &&
    isCompleteProbeV3(leadArm.probes.network) &&
    (historicalJson || isCompleteProbeV3(leadArm.probes.cname))
  ) {
    const missing = leadArm.policy.unmentionedEntities;
    const count = formatCountWithCoverageV3(missing.length, policyNamesMayBeCappedV3(leadArm.policy));
    const names = missing.slice(0, 5).join(", ");
    const caveat = " The policy may use a different name or describe a category of services.";
    const detail = `Not found in ${leadArm.policy.url}: ${names}.`;
    policyLead = {
      id: "policy-unmentioned-entities",
      severity: original ? "medium" : "info",
      category: "policy",
      title: !original
        ? `Check linked notices for ${count} unmatched service ${plural(missing.length, "name")}`
        : historicalJson
        ? `${leadArm.policy.unmentionedEntities.length} observed tracking ${plural(leadArm.policy.unmentionedEntities.length, "company", "companies")} not found in the page that was read`
        : `The scanner did not find ${count} observed tracking ${plural(missing.length, "name")} in the policy page it read.`,
      detail: !original
        ? `No match on the one page read for ${names}. A linked list may name the service.${caveat}`
        : historicalJson ? detail : detail.length + caveat.length <= MAX_HIGHLIGHT_DETAIL_CHARS_V3
        ? detail + caveat
        : `The policy page did not name these observed services by any recognized name or alias. ${names}.${caveat}`
    };
    // Reproduce the original order only for byte-for-byte seed verification.
    if (original) highlights.push(policyLead);
  }

  const thirdPartySockets = leadArm.websockets.filter(ws => ws.thirdParty);
  const confirmedSocket = thirdPartySockets.find(ws => confirmedWebSocketHostV3(ws) !== null);
  const socketAttempt = " A third-party WebSocket attempt was recorded. The visit does not confirm that it opened.";
  if (s.thirdPartyDomains > 0) {
    const domainCount = formatCountWithCoverageV3(s.thirdPartyDomains, partialNetwork);
    // The saved group count can include first-party services and excludes
    // unidentified owners. It cannot partition the third-party domains.
    const identifiedParentOrgs = s.distinctParentOrgs;
    const orgCount = formatCountWithCoverageV3(identifiedParentOrgs, partialNetwork);
    const thirdPartyTracking =
      leadArm.network.length > 0 ? countThirdPartyTrackingRequestsV3(leadArm.network, siteDomain, catalogDigest) : s.trackingRequests;
    const thirdPartyStandard =
      leadArm.network.length > 0
        ? leadArm.network.filter((r) => !r.shields.blocked && !r.fromServiceWorker && r.thirdParty && r.shields.shouldBlockStandard).length
        : s.shieldsBlockedStandard;
    const thirdPartyAggressive =
      leadArm.network.length > 0
        ? leadArm.network.filter((r) => !r.shields.blocked && !r.fromServiceWorker && r.thirdParty && r.shields.shouldBlockAggressive).length
        : s.shieldsBlockedAggressive;
    const lists = priorWording ? armCountDisplayV3(leadArm, "adblockLists") : trackingCountDisplayV3(leadArm);
    // Retain the original wording for archived corpus JSON only. The reader
    // qualifies both Shields counts and the tracking numerator independently.
    const recordedCount = (count: number) => archived && lists.partial && count === 0 ? "at least 0" : lists.format(count);
    const trackingCount = historicalJson ? formatCountWithCoverageV3(thirdPartyTracking, partialNetwork) : recordedCount(thirdPartyTracking);
    const standardCount = historicalJson ? thirdPartyStandard : recordedCount(thirdPartyStandard);
    const aggressiveCount = historicalJson ? thirdPartyAggressive : recordedCount(thirdPartyAggressive);
    const totalCount = formatCountWithCoverageV3(s.totalRequests, partialNetwork);
    const ownershipSuffix = !priorWording ? "" :
      identifiedParentOrgs > 0
        ? ` across ${orgCount} corporate ${plural(identifiedParentOrgs, "group")}`
        : " (no identified corporate groups)";
    const blocked = leadArm.network.filter(r => r.thirdParty && r.shields.blocked && !r.fromServiceWorker).length;
    const socket = !priorWording && confirmedSocket;
    const name = socket && socket.entity && socket.entity.confidence !== "shields-list" ? socket.entity.entity : null;
    const socketNote = socket ? ` A separate third-party WebSocket was recorded${name ? " (" + name + ")" : ""}.` :
      !priorWording && thirdPartySockets.length ? socketAttempt : "";
    // Preserve archived JSON. A missing response can support a recorded
    // request count without establishing that the final server received it.
    const unconfirmed = !historicalJson && leadArm.network.some(hasUnconfirmedDeliveryV3);
    const blockNote = !priorWording && blocked
      ? ` Shields blocked ${formatCountWithCoverageV3(blocked, partialNetwork)} third-party ${plural(blocked, "request")}.`
      : "";
    highlights.push({
      id: "third-party-footprint",
      severity: s.thirdPartyDomains >= 25 ? "medium" : "info",
      category: "third-parties",
      title: `${unconfirmed ? "Recorded requests to" : "Contacted"} ${domainCount} third-party ${plural(s.thirdPartyDomains, "domain")}${ownershipSuffix}`,
      detail: (blockNote && !thirdPartyStandard && !thirdPartyAggressive
        ? `Recorded ${totalCount} HTTP requests.`
        : adblockUnavailable
        ? `Recorded ${totalCount} total requests; Brave Shields filter-list matching was unavailable during this visit.`
        : !historicalJson && lists.label
          ? `Recorded ${totalCount} total requests. Brave Shields filter-list matching: ${lists.label.toLowerCase()}.`
          : `${trackingCount} of ${totalCount} ${unconfirmed ? "recorded" : "contacted"} requests were third-party requests that matched a tracking service or a Brave Shields filter rule (Brave Shields matched ${standardCount} standard / ${aggressiveCount} aggressive of the third-party requests).`) + blockNote + socketNote
    });
  } else if (isCompleteProbeV3(leadArm.probes.network) && !incompleteScroll && !unverifiedDocument &&
      (publishedVersion !== undefined || !visitEvidenceGapsV3(leadArm).includes("load"))) {
    const title = minimalFootprintTitle(leadArm, historicalJson);
    if (!title) return highlights;
    const cookieStatus = historicalJson ? leadArm.probes.cookies.status : countProbeStatusV3(leadArm.probes.cookies);
    const cookieClause =
      cookieStatus === "complete"
        ? ` and ${s.cookiesTotal} ${plural(s.cookiesTotal, "cookie")}.`
        : cookieStatus === "partial"
          ? !archived && s.cookiesTotal === 0
            ? ". Cookie capture was incomplete and the count is unknown."
            : ` and at least ${s.cookiesTotal} ${plural(s.cookiesTotal, "cookie")}.`
          : cookieStatus === "unavailable"
            ? "; cookie capture was unavailable."
            : ".";
    highlights.push({
      id: "minimal-footprint",
      severity: "info",
      category: "third-parties",
      title,
      detail: `Recorded ${s.totalRequests} first-party ${plural(s.totalRequests, "request")}${cookieClause}` +
        (thirdPartySockets.length === 0 ? "" : !priorWording && !confirmedSocket ? socketAttempt :
          " A separate third-party WebSocket was recorded.")
    });
  }

  if (policyLead && !original) highlights.push(policyLead);
  return highlights;
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return n === 1 ? singular : pluralForm;
}

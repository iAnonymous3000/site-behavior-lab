/**
 * Diff-aware temporal comparison & regression watch alerting for
 * Site Behavior Lab v3.
 *
 * Allows developers to inspect any two `ScanReportV3` snapshots (including
 * staging vs. production), while gating every regression alert and improvement
 * claim on comparable visit conditions, clean load outcomes, and complete
 * probe coverage.
 */

import { partyKey } from "../../domain-utils";
import { reportSiteDomainV3 } from "../entity-evidence";
import { hasEntityCatalogV3 } from "../entity-catalog";
import { visitPairIssuesV3, type PageMappingV3 } from "./visit-pair";
import { qualifyRecordedVisitV3 } from "../page-subject";
import { resolveBeaconCoverageV3 } from "../count-format";
import { typingEvidenceV3 } from "../typing-evidence";
import {
  armHasCacheDisableFailureV3,
  extractAllArmEntitiesV3,
  gpcObservedV3,
  hasIncompleteFilterListsV3,
  isCompleteProbeV3,
  matchesConsentChoiceV3
} from "../scanner/summary";
import { networkPartyIssueV3, networkSummaryMatchesV3, recordedCookieCountsV3, recordedNetworkCounts } from "../summary-evidence";
import { filterTrackingCnameCloaksV3 } from "../cname-hosts";
import {
  beaconDisplayNamesV3,
  confirmedWebSocketHostV3,
  countElevatedFingerprintKindsV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasIncompleteScrollV3,
  hasInconsistentLoadV3,
  hasTransmissionWithoutReadbackV3,
  hasUnverifiedDocumentV3,
  proxyInterruptionV3,
  haveComparableTypingCountsV3,
  isConsentClickTimeUnavailableV3,
  isElevatedFingerprintDetectionV3,
  isPreV31ScannerVersionV3,
  withholdConsentVerdictV3,
  isPreV34ScannerVersionV3,
  isPreV36ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
  policyNamesMayBeCappedV3,
  type DiffComparabilityV3,
  DiffFamilyComparabilityV3,
  DiffFamilyNameV3,
  DiffInsufficientEvidenceItemV3,
  ProbeCoverageV3,
  ScanArmV3,
  ScanReportV3,
  TemporalReportDiffV3,
  WatchRegressionAlertV3,
  WatchRegressionKindV3
} from "../schema";

export type {
  DiffComparabilityV3,
  DiffFamilyComparabilityV3,
  DiffFamilyNameV3,
  DiffInsufficientEvidenceItemV3,
  TemporalReportDiffV3,
  WatchRegressionAlertV3,
  WatchRegressionKindV3
};

const ALL_DIFF_FAMILIES: readonly DiffFamilyNameV3[] = [
  "keystrokes",
  "cname",
  "beacons",
  "fingerprinting",
  "consent",
  "network",
  "cookies",
  "entities",
  "policy"
];
export const ENTITY_LIST_LIMITS_V3 = {
  unavailable: "Brave Shields filter-list matching was unavailable in at least one visit, so third parties identified only by a filter list are left out of the entity comparison; third parties from the entity catalog are still compared.",
  changed: "The Brave Shields filter lists changed between visits, so third parties identified only by a filter list are left out of the entity comparison; third parties from the entity catalog are still compared."
} as const;

/**
 * Diff families read by regression rules in `diffScanReportsV3`.
 * Families that no regression rule reads (`cookies`, `consent`) still report
 * "Not comparable" in tables and JSON, but do not trigger exit code 3 on
 * regression gates.
 */
export const REGRESSION_RULE_FAMILIES_V3 = {
  "new-keystroke-leak": "keystrokes",
  "new-cname-cloak": "cname",
  "new-server-side-tagging": "beacons",
  "new-beacon-identifiers": "beacons",
  "new-fingerprint-signal": "fingerprinting",
  "third-party-domain-spike": "network",
  "new-tracking-entities": "entities",
  "policy-disclosure-regression": "policy"
} as const satisfies Record<WatchRegressionKindV3, DiffFamilyNameV3>;

export const REGRESSION_DIFF_FAMILIES_V3: readonly DiffFamilyNameV3[] = [...new Set(Object.values(REGRESSION_RULE_FAMILIES_V3))];

const REGRESSION_DIFF_FAMILY_SET_V3: ReadonlySet<DiffFamilyNameV3> = new Set(REGRESSION_DIFF_FAMILIES_V3);

/**
 * Return global comparison reasons and regression-evaluated family gaps.
 * Empty when every family read by regression rules is comparable.
 */
export function getRegressionGateInsufficientEvidenceV3(
  comparability: DiffComparabilityV3
): { reasons: string[]; items: DiffInsufficientEvidenceItemV3[] } {
  return {
    reasons: comparability.reasons,
    items: comparability.insufficientEvidence.filter((item) => REGRESSION_DIFF_FAMILY_SET_V3.has(item.family))
  };
}

function formatProbeNote(probe: ProbeCoverageV3 | undefined): string {
  if (!probe) return "unknown";
  const reason = formatProbeReasonV3(probe.reason);
  if (probe.status === "complete" && !isCompleteProbeV3(probe)) {
    return probe.omittedCount ? `incomplete (${probe.omittedCount} omitted)` : `incomplete (${reason ?? "a coverage gap was recorded"})`;
  }
  return reason ? `${probe.status} (${reason})` : probe.status;
}

function formatConsentModeLabel(mode: ScanArmV3["conditions"]["consentMode"]): string {
  if (mode === "accept-all") return "accept all";
  if (mode === "reject-all") return "reject all";
  return "passive observation";
}

function consentClickTimeReasons(previous: ScanArmV3, current: ScanArmV3): string[] {
  return [previous, current].flatMap((arm, i) => isConsentClickTimeUnavailableV3(arm.consent)
    ? [`Insufficient evidence for consent controls: the choice could not be verified in the ${i === 0 ? "baseline" : "current"} visit because the click time could not be read.`]
    : []);
}

function cookieSummaryMatches(report: ScanReportV3): boolean {
  if (isPreV34ScannerVersionV3(report.provenance.scannerVersion)) return true;
  const { summary } = report.leadArm;
  const observed = recordedCookieCountsV3(report.leadArm);
  return summary.cookiesTotal === observed.cookiesTotal && summary.longLivedCookies === observed.longLivedCookies;
}

function evaluateProbePair(
  label: string,
  prevProbe: ProbeCoverageV3 | undefined,
  currProbe: ProbeCoverageV3 | undefined
): string[] {
  const reasons: string[] = [];
  if (!isCompleteProbeV3(prevProbe)) {
    reasons.push(
      `Insufficient evidence for ${label}: baseline check was ${formatProbeNote(prevProbe)}.`
    );
  }
  if (!isCompleteProbeV3(currProbe)) {
    reasons.push(
      `Insufficient evidence for ${label}: current check was ${formatProbeNote(currProbe)}.`
    );
  }
  return reasons;
}

function evaluateKeystrokeComparability(prevArm: ScanArmV3, currArm: ScanArmV3): string[] {
  const reasons: string[] = [];
  if (!prevArm.conditions.activeInputProbe || !currArm.conditions.activeInputProbe) {
    reasons.push(
      `Insufficient evidence for the typing test: the typing test setting differed or was disabled (baseline: ${prevArm.conditions.activeInputProbe ? "enabled" : "disabled"}; current: ${currArm.conditions.activeInputProbe ? "enabled" : "disabled"}).`
    );
    return reasons;
  }

  const prevFields = prevArm.keystrokes.fieldsTyped;
  const currFields = currArm.keystrokes.fieldsTyped;
  const prevLeaks = prevArm.keystrokes.leaks.length;
  const currLeaks = currArm.keystrokes.leaks.length;

  const prevSent = hasTransmissionWithoutReadbackV3(prevArm);
  const currSent = hasTransmissionWithoutReadbackV3(currArm);
  if (prevSent || currSent) {
    const where = prevSent && currSent ? "both visits" : prevSent ? "the baseline visit" : "the current visit";
    return [
      `The scanner observed at least one pre-submission transmission in ${where} even though the typed values did not remain in the field. The partial typing test prevents a comparison.`
    ];
  }

  const prevReadbackFailed = prevArm.probes.keystrokes.reason === "input-readback-failed";
  const currReadbackFailed = currArm.probes.keystrokes.reason === "input-readback-failed";

  if (prevFields === 0 && currFields === 0) {
    if (prevReadbackFailed && currReadbackFailed) {
      reasons.push(
        `Insufficient evidence for the typing test: the typing test could not run in either visit because the typed values did not stay in the field (baseline: ${formatProbeNote(prevArm.probes.keystrokes)}; current: ${formatProbeNote(currArm.probes.keystrokes)}), so pre-submission transmission could not be compared.`
      );
    } else if (prevReadbackFailed || currReadbackFailed) {
      const whichVisit = prevReadbackFailed ? "the baseline visit" : "the current visit";
      reasons.push(
        `Insufficient evidence for the typing test: the typing test could not run in ${whichVisit} because the typed values did not stay in the field (baseline: ${formatProbeNote(prevArm.probes.keystrokes)}; current: ${formatProbeNote(currArm.probes.keystrokes)}), so pre-submission transmission could not be compared.`
      );
    } else {
      reasons.push(
        `Insufficient evidence for the typing test: neither visit exercised an eligible input field (baseline: ${formatProbeNote(prevArm.probes.keystrokes)}; current: ${formatProbeNote(currArm.probes.keystrokes)}), so pre-submission transmission could not be compared.`
      );
    }
    return reasons;
  }
  if (prevFields > 0 && currFields === 0) {
    if (currReadbackFailed) {
      reasons.push(
        `Insufficient evidence for the typing test: baseline exercised ${prevFields} input ${prevFields === 1 ? "field" : "fields"} (${prevLeaks} transmitted-input ${prevLeaks === 1 ? "finding" : "findings"}), but the typing test could not run in the current visit because the typed values did not stay in the field (${formatProbeNote(currArm.probes.keystrokes)}), so pre-submission transmission could not be compared.`
      );
    } else {
      reasons.push(
        `Insufficient evidence for the typing test: baseline exercised ${prevFields} input ${prevFields === 1 ? "field" : "fields"} (${prevLeaks} transmitted-input ${prevLeaks === 1 ? "finding" : "findings"}), but current typed into 0 fields (${formatProbeNote(currArm.probes.keystrokes)}), so pre-submission transmission could not be tested in the current visit.`
      );
    }
    return reasons;
  }
  if (prevFields === 0 && currFields > 0) {
    if (prevReadbackFailed) {
      reasons.push(
        `Insufficient evidence for the typing test: the typing test could not run in the baseline visit because the typed values did not stay in the field (${formatProbeNote(prevArm.probes.keystrokes)}), so pre-submission transmission could not be compared (current exercised ${currFields} ${currFields === 1 ? "field" : "fields"}, ${currLeaks} ${currLeaks === 1 ? "finding" : "findings"}).`
      );
    } else {
      reasons.push(
        `Insufficient evidence for the typing test: baseline typed into 0 fields (${formatProbeNote(prevArm.probes.keystrokes)}), so pre-submission transmission could not be tested in the baseline visit (current exercised ${currFields} ${currFields === 1 ? "field" : "fields"}, ${currLeaks} ${currLeaks === 1 ? "finding" : "findings"}).`
      );
    }
    return reasons;
  }

  if (!haveComparableTypingCountsV3(prevArm.keystrokes, currArm.keystrokes)) {
    reasons.push("The typing counts cannot be compared. One scan grouped matches by destination, transport, encoding and phase. The other counted each request or WebSocket frame once.");
  }
  if (prevArm.summary.keystrokeLeaksCount !== prevLeaks || currArm.summary.keystrokeLeaksCount !== currLeaks) {
    reasons.push("The typing test count disagrees with the recorded findings.");
  }
  reasons.push(...evaluateProbePair("the typing test", prevArm.probes.keystrokes, currArm.probes.keystrokes));
  if (!reasons.length && (!typingEvidenceV3(prevArm).covered || !typingEvidenceV3(currArm).covered)) {
    reasons.push("Insufficient evidence for the typing test. Both visits need completed field discovery, typing, network and WebSocket coverage.");
  }
  return reasons;
}

function evaluatePolicyComparability(prevArm: ScanArmV3, currArm: ScanArmV3): string[] {
  const reasons: string[] = [];
  if (!prevArm.conditions.policyCheck || !currArm.conditions.policyCheck) {
    reasons.push(
      `Insufficient evidence for privacy policy disclosure: the privacy policy check was disabled (baseline: ${prevArm.conditions.policyCheck ? "enabled" : "disabled"}; current: ${currArm.conditions.policyCheck ? "enabled" : "disabled"}).`
    );
    return reasons;
  }
  reasons.push(...evaluateProbePair("privacy policy", prevArm.probes.policy, currArm.probes.policy));
  reasons.push(...evaluateProbePair("network capture (required for policy cross-check)", prevArm.probes.network, currArm.probes.network));
  reasons.push(...evaluateProbePair("CNAME uncloaking (required for policy cross-check)", prevArm.probes.cname, currArm.probes.cname));
  if (!prevArm.policy) {
    reasons.push(
      `Insufficient evidence for privacy policy disclosure: no readable privacy policy was analyzed in baseline (${formatProbeNote(prevArm.probes.policy)}).`
    );
  }
  if (!currArm.policy) {
    reasons.push(
      `Insufficient evidence for privacy policy disclosure: no readable privacy policy was analyzed in current (${formatProbeNote(currArm.probes.policy)}).`
    );
  }
  if (prevArm.policy?.truncated || currArm.policy?.truncated) {
    reasons.push("Insufficient evidence for privacy policy disclosure because at least one policy was truncated.");
  }
  if (prevArm.policy && currArm.policy) {
    if (prevArm.policy.uncertainEntities?.length || currArm.policy.uncertainEntities?.length) {
      reasons.push("At least one policy name check was inconclusive. The full counts cannot be compared.");
    }
    if (prevArm.policy.nameMatching !== currArm.policy.nameMatching) {
      reasons.push("The scans used different rules for matching service names in the privacy policy.");
    } else if (policyNamesMayBeCappedV3(prevArm.policy) || policyNamesMayBeCappedV3(currArm.policy)) {
      reasons.push("At least one scan stopped recording missing service names at 30. The full counts cannot be compared.");
    }
  }
  return [...new Set(reasons)];
}

export const SINGLE_PAIR_NOTE = "Single pair of visits. Repeat the observation before attributing a difference to a deployment.";

export function evaluateDiffComparabilityV3(
  previous: ScanReportV3,
  current: ScanReportV3,
  mapping?: PageMappingV3
): DiffComparabilityV3 {
  const prevArm = qualifyRecordedVisitV3(previous.leadArm, previous.provenance.scannerVersion, previous.provenance.engineVersions.entityCatalogDigest);
  const currArm = qualifyRecordedVisitV3(current.leadArm, current.provenance.scannerVersion, current.provenance.engineVersions.entityCatalogDigest);
  const globalReasons = visitPairIssuesV3(previous, current, mapping);
  const basis = mapping ? "mapped-pages" : "same-page";
  const notes: string[] = [];
  if (previous.provenance.egressRegion === "local" && current.provenance.egressRegion === "local") {
    notes.push("The visits did not record their outgoing network locations. The locations may differ.");
  }
  if (mapping) notes.push("Declared environment comparison. The mapping comes from the caller.");

  if (previous.reportId === current.reportId) {
    globalReasons.push(
      "Insufficient evidence: both inputs refer to the same report; choose two distinct visits to judge change."
    );
  }

  if (hasInconsistentLoadV3(prevArm) || hasInconsistentLoadV3(currArm)) {
    globalReasons.push("Insufficient evidence because a visit's HTTP status conflicts with its recorded outcome.");
  } else if (prevArm.loadOutcome !== "ok" || currArm.loadOutcome !== "ok") {
    globalReasons.push(
      `Insufficient evidence: both visits must load cleanly to compare changes (baseline: ${formatLoadOutcomeV3(prevArm.loadOutcome)}; current: ${formatLoadOutcomeV3(currArm.loadOutcome)}).`
    );
  }

  // Even consent verification uses cookies and messages collected after scrolling.
  for (const [arm, visit] of [[prevArm, "baseline"], [currArm, "current"]] as const) {
    const interrupted = proxyInterruptionV3(arm);
    if (interrupted) {
      globalReasons.push(`Insufficient evidence because the proxy interrupted the ${visit} visit (${formatProbeReasonV3(interrupted)}). This may have changed which scripts ran.`);
    }
  }
  if (hasIncompleteScrollV3(prevArm) || hasIncompleteScrollV3(currArm)) {
    globalReasons.push("Insufficient evidence because a requested scroll check did not finish.");
  }
  const predatesConsentActivation = isPreV36ScannerVersionV3(previous.provenance.scannerVersion) ||
    isPreV36ScannerVersionV3(current.provenance.scannerVersion);
  if (hasUnverifiedDocumentV3(prevArm) || hasUnverifiedDocumentV3(currArm)) {
    globalReasons.push("Insufficient evidence because a visit could not be tied to one document.");
  } else if (prevArm.conditions.gpcEnabled && currArm.conditions.gpcEnabled &&
      (!gpcObservedV3(prevArm) || !gpcObservedV3(currArm))) {
    // This is a new comparison, even when the inputs are archived reports.
    globalReasons.push("Insufficient evidence: GPC was enabled but the document header and page signal could not both be verified in each visit.");
  }

  if (previous.provenance.scannerVersion !== current.provenance.scannerVersion) {
    globalReasons.push(
      "Not comparable: the scanner version changed between visits."
    );
  }

  if (prevArm.conditions.device !== currArm.conditions.device) {
    globalReasons.push(
      `Insufficient evidence: visit device conditions differ (baseline: ${prevArm.conditions.device}; current: ${currArm.conditions.device}).`
    );
  }
  if (prevArm.conditions.gpcEnabled !== currArm.conditions.gpcEnabled) {
    globalReasons.push(
      `Insufficient evidence: Global Privacy Control settings differ (baseline: ${prevArm.conditions.gpcEnabled ? "enabled" : "disabled"}; current: ${currArm.conditions.gpcEnabled ? "enabled" : "disabled"}).`
    );
  }
  if (prevArm.conditions.shieldsMode !== currArm.conditions.shieldsMode) {
    globalReasons.push(
      `Insufficient evidence: Brave Shields settings differ (baseline: ${prevArm.conditions.shieldsMode}; current: ${currArm.conditions.shieldsMode}).`
    );
  }
  if (prevArm.conditions.consentMode !== currArm.conditions.consentMode) {
    globalReasons.push(
      `Insufficient evidence: consent interaction settings differ (baseline: ${formatConsentModeLabel(prevArm.conditions.consentMode)}; current: ${formatConsentModeLabel(currArm.conditions.consentMode)}).`
    );
  } else if (predatesConsentActivation && prevArm.conditions.consentMode !== "observe") {
    globalReasons.push("Insufficient evidence: an older scanner could not verify activation of the requested consent control.");
  } else if (!matchesConsentChoiceV3(prevArm) || !matchesConsentChoiceV3(currArm)) {
    // All post-choice observations depend on the action having taken effect.
    const timing = consentClickTimeReasons(prevArm, currArm);
    globalReasons.push(...(timing.length ? timing : [
      "Insufficient evidence: the recorded consent action or its signals did not verify the requested choice in both visits."
    ]));
  }
  if (prevArm.conditions.scrollCheck !== currArm.conditions.scrollCheck) {
    globalReasons.push("Insufficient evidence: scroll settings differed between visits.");
  }
  if (prevArm.conditions.activeInputProbe !== currArm.conditions.activeInputProbe) {
    globalReasons.push("Insufficient evidence: typing-test settings differed between visits.");
  }
  if (previous.provenance.locale !== current.provenance.locale) {
    globalReasons.push(
      `Insufficient evidence: browser locale settings differ (baseline: ${previous.provenance.locale}; current: ${current.provenance.locale}).`
    );
  }
  if (previous.provenance.timezone !== current.provenance.timezone) {
    globalReasons.push(
      `Insufficient evidence: browser timezone settings differ (baseline: ${previous.provenance.timezone}; current: ${current.provenance.timezone}).`
    );
  }

  if (mapping && previous.canonicalDomain.toLowerCase() !== current.canonicalDomain.toLowerCase()) {
    notes.push(`Comparing different domains (${previous.canonicalDomain} and ${current.canonicalDomain}).`);
  }
  if (previous.provenance.buildCommit !== current.provenance.buildCommit) {
    notes.push("The scanner build changed between visits.");
  }

  if (!globalReasons.length) notes.push(SINGLE_PAIR_NOTE);
  const families = {} as Record<DiffFamilyNameV3, DiffFamilyComparabilityV3>;
  if (globalReasons.length > 0) {
    for (const family of ALL_DIFF_FAMILIES) {
      families[family] = { status: "insufficient-evidence", reasons: [...globalReasons] };
    }
    return {
      status: "insufficient-evidence",
      basis,
      reasons: globalReasons,
      notes,
      families,
      insufficientEvidence: ALL_DIFF_FAMILIES.map((family) => ({
        family,
        status: "insufficient-evidence",
        reason: globalReasons.join(" ")
      }))
    };
  }

  const filterListsChanged =
    previous.provenance.engineVersions.filterListsDigest !== current.provenance.engineVersions.filterListsDigest;
  const filterListsChangedReason = filterListsChanged
    ? "Not comparable: the Brave Shields filter lists changed between visits."
    : null;
  const entityCatalogChangedReason =
    previous.provenance.engineVersions.entityCatalogDigest !== current.provenance.engineVersions.entityCatalogDigest
      ? "Not comparable: the entity catalog changed between visits."
      : null;
  const prevListsUnavailable = hasIncompleteFilterListsV3(prevArm);
  const currListsUnavailable = hasIncompleteFilterListsV3(currArm);
  const listUnavailableReasons: string[] = [];
  if (prevListsUnavailable) {
    listUnavailableReasons.push(
      "Insufficient evidence for CNAME uncloaking: Brave Shields filter-list matching was unavailable in the baseline visit."
    );
  }
  if (currListsUnavailable) {
    listUnavailableReasons.push(
      "Insufficient evidence for CNAME uncloaking: Brave Shields filter-list matching was unavailable in the current visit."
    );
  }
  const listAttributionChanged = filterListsChanged || prevListsUnavailable || currListsUnavailable;
  const shieldsOnLeadArm =
    prevArm.conditions.shieldsMode !== "off" || currArm.conditions.shieldsMode !== "off";
  const shieldsBlockingModeReasons: string[] = [];
  if (shieldsOnLeadArm) {
    if (prevListsUnavailable || currListsUnavailable) {
      shieldsBlockingModeReasons.push(
        "Insufficient evidence for Brave Shields blocking comparisons: Brave Shields was enabled in a visit while Brave Shields filter-list matching was unavailable, so blocked requests could differ."
      );
    } else if (filterListsChanged) {
      shieldsBlockingModeReasons.push(
        "Not comparable: Brave Shields was enabled in a visit and the Brave Shields filter lists changed between visits, so blocked requests could differ."
      );
    }
  }
  const shieldsListEntitiesReasons: string[] = [...shieldsBlockingModeReasons];
  const prevEntitiesWithoutRequests = prevArm.network.length === 0 && prevArm.summary.topEntities.length > 0;
  const currEntitiesWithoutRequests = currArm.network.length === 0 && currArm.summary.topEntities.length > 0;
  const prevHasStoredNetwork = prevArm.network.length > 0 || prevArm.summary.totalRequests === 0;
  const currHasStoredNetwork = currArm.network.length > 0 || currArm.summary.totalRequests === 0;
  const unverifiedNetworkRuleDriftReason =
    (!prevHasStoredNetwork || !currHasStoredNetwork) && networkCountingRuleMayDifferV3(previous, current)
      ? "Insufficient evidence for network capture: at least one pre-sbl-v3.4.0 visit omitted stored request records across different scanner builds, so third-party domain counts cannot be recomputed under one rule."
      : null;
  if (listAttributionChanged && (prevEntitiesWithoutRequests || currEntitiesWithoutRequests)) {
    const visitsWithoutRequests =
      prevEntitiesWithoutRequests && currEntitiesWithoutRequests
        ? "both visits recorded their entities"
        : prevEntitiesWithoutRequests
          ? "the baseline visit recorded its entities"
          : "the current visit recorded its entities";
    // Name only what happened: a list change, unavailable matching, or both.
    const listConditions: string[] = [];
    if (filterListsChanged) listConditions.push("the Brave Shields filter lists changed between visits");
    if (prevListsUnavailable || currListsUnavailable) {
      listConditions.push(
        `Brave Shields filter-list matching was unavailable in ${
          prevListsUnavailable && currListsUnavailable
            ? "both visits"
            : prevListsUnavailable
              ? "the baseline visit"
              : "the current visit"
        }`
      );
    }
    shieldsListEntitiesReasons.push(
      `Insufficient evidence for entities: ${visitsWithoutRequests} without the requests behind them, and ${listConditions.join(" and ")}, so entities known only from Brave Shields filter-list matches could not be left out of the comparison.`
    );
  }
  // The typing test, fingerprinting and consent rules changed in sbl-v3.1.0, so
  // a visit recorded before it cannot be judged under either rule set.
  const olderScannerReason =
    isPreV31ScannerVersionV3(previous.provenance.scannerVersion) ||
    isPreV31ScannerVersionV3(current.provenance.scannerVersion)
      ? "Insufficient evidence: at least one visit was recorded by an older or unrecognized scanner version, whose typing test, fingerprinting and consent rules have since changed."
      : null;
  // The consent verification rule and the typing test completeness rule
  // changed again in sbl-v3.2.0.
  const olderConsentAndTypingReason =
    olderScannerReason ??
    "Insufficient evidence: at least one visit was recorded by an older or unrecognized scanner version, whose consent verification and typing test rules have since changed.";
  const olderConsentVerification =
    withholdConsentVerdictV3(previous.provenance.scannerVersion, previous.leadArm.consent.verification) ||
    withholdConsentVerdictV3(current.provenance.scannerVersion, current.leadArm.consent.verification);
  const typingWithheld =
    isTypingTestWithheldV3(previous.provenance.scannerVersion) ||
    isTypingTestWithheldV3(current.provenance.scannerVersion);

  const cacheParityReasons: string[] = [];
  if (armHasCacheDisableFailureV3(prevArm)) {
    cacheParityReasons.push(
      "Insufficient evidence: browser HTTP cache parity could not be enforced in the baseline visit."
    );
  }
  if (armHasCacheDisableFailureV3(currArm)) {
    cacheParityReasons.push(
      "Insufficient evidence: browser HTTP cache parity could not be enforced in the current visit."
    );
  }

  // Party labels determine which services are counted and checked against the
  // policy. A mismatched numerical total alone does not invalidate those names.
  const partyReasons = [previous, current].some(report =>
    !isPreV34ScannerVersionV3(report.provenance.scannerVersion) && networkPartyIssueV3(report.leadArm))
    ? ["Insufficient evidence because the first-party and third-party request labels conflict."] : [];
  if ([previous, current].some(report => !hasEntityCatalogV3(report.provenance.engineVersions.entityCatalogDigest) &&
      report.leadArm.network.some(row => row.redirectChain.length))) {
    partyReasons.push("Insufficient evidence because the original catalog for a redirect is unavailable.");
  }
  const perFamilyReasons: Record<DiffFamilyNameV3, string[]> = {
    keystrokes: typingWithheld
      ? [olderConsentAndTypingReason]
      : [
          ...cacheParityReasons,
          ...shieldsBlockingModeReasons,
          ...evaluateProbePair("network capture (required for the typing test)", prevArm.probes.network, currArm.probes.network),
          ...evaluateKeystrokeComparability(prevArm, currArm)
        ],
    cname: [
      ...cacheParityReasons,
      ...(filterListsChangedReason ? [filterListsChangedReason] : []),
      ...listUnavailableReasons,
      ...(entityCatalogChangedReason ? [entityCatalogChangedReason] : []),
      ...evaluateProbePair("network capture (required for CNAME uncloaking)", prevArm.probes.network, currArm.probes.network),
      ...evaluateProbePair("CNAME uncloaking", prevArm.probes.cname, currArm.probes.cname)
    ],
    beacons: [
      ...cacheParityReasons,
      ...shieldsBlockingModeReasons,
      ...evaluateProbePair(
        "beacons",
        resolveBeaconCoverageV3(prevArm.probes.beacons, prevArm.beacons),
        resolveBeaconCoverageV3(currArm.probes.beacons, currArm.beacons)
      ),
      ...evaluateProbePair("network (required for beacons)", prevArm.probes.network, currArm.probes.network)
    ],
    fingerprinting: olderScannerReason
      ? [olderScannerReason]
      : [
          ...cacheParityReasons,
          ...shieldsBlockingModeReasons,
          ...evaluateProbePair("fingerprinting", prevArm.probes.fingerprinting, currArm.probes.fingerprinting)
        ],
    consent: olderConsentVerification
      ? [olderConsentAndTypingReason]
      : [
        ...cacheParityReasons,
        ...shieldsBlockingModeReasons,
        ...evaluateProbePair("consent", prevArm.probes.consent, currArm.probes.consent)
      ],
    network: [
      ...cacheParityReasons,
      ...shieldsBlockingModeReasons,
      ...(unverifiedNetworkRuleDriftReason ? [unverifiedNetworkRuleDriftReason] : []),
      ...(!networkSummaryMatchesV3(previous, prevArm) || !networkSummaryMatchesV3(current, currArm)
        ? ["Insufficient evidence: the network totals disagree with the recorded requests."]
        : []),
      ...evaluateProbePair("network", prevArm.probes.network, currArm.probes.network)
    ],
    cookies: [
      ...cacheParityReasons,
      ...shieldsBlockingModeReasons,
      ...(!cookieSummaryMatches(previous) || !cookieSummaryMatches(current)
        ? ["Insufficient evidence: the cookie totals disagree with the recorded cookies."]
        : []),
      ...evaluateProbePair("cookies", prevArm.probes.cookies, currArm.probes.cookies)
    ],
    entities: [
      ...cacheParityReasons,
      ...partyReasons,
      ...(entityCatalogChangedReason ? [entityCatalogChangedReason] : []),
      ...shieldsListEntitiesReasons,
      ...evaluateProbePair("network capture (required for entity attribution)", prevArm.probes.network, currArm.probes.network),
      ...evaluateProbePair("WebSocket capture (required for service attribution)", prevArm.probes.websockets, currArm.probes.websockets),
      ...evaluateProbePair("CNAME uncloaking (required for cloaked entity attribution)", prevArm.probes.cname, currArm.probes.cname)
    ],
    policy: [
      ...cacheParityReasons,
      ...partyReasons,
      ...(entityCatalogChangedReason ? [entityCatalogChangedReason] : []),
      ...shieldsListEntitiesReasons,
      ...evaluatePolicyComparability(prevArm, currArm)
    ]
  };

  const insufficientEvidence: DiffInsufficientEvidenceItemV3[] = [];
  for (const family of ALL_DIFF_FAMILIES) {
    const reasons = [...new Set(perFamilyReasons[family])];
    if (reasons.length > 0) {
      families[family] = { status: "insufficient-evidence", reasons };
      insufficientEvidence.push({
        family,
        status: "insufficient-evidence",
        reason: reasons.join(" ")
      });
    } else {
      families[family] = { status: "comparable", reasons: [] };
    }
  }

  const previousFields = prevArm.keystrokes.fieldsTyped;
  const currentFields = currArm.keystrokes.fieldsTyped;
  if (previousFields > 0 && currentFields > 0 && previousFields !== currentFields) {
    const count = (n: number) => n + (n === 1 ? " field" : " fields");
    notes.push(`The typing test reached ${count(previousFields)} in the earlier visit and ${count(currentFields)} in the later visit. Differences in coverage can change the results.`);
  }
  if (prevArm.policy && currArm.policy && prevArm.policy.url !== currArm.policy.url) {
    notes.push("The visits read different policy addresses. Check that the pages cover the same service and audience.");
  }

  if (families.entities.status === "comparable") {
    if (prevListsUnavailable || currListsUnavailable) {
      notes.push(ENTITY_LIST_LIMITS_V3.unavailable);
    } else if (filterListsChanged) {
      notes.push(ENTITY_LIST_LIMITS_V3.changed);
    }
  }

  const status =
    insufficientEvidence.length === 0
      ? "comparable"
      : insufficientEvidence.length === ALL_DIFF_FAMILIES.length
        ? "insufficient-evidence"
        : "partial";

  return {
    status,
    basis,
    reasons: globalReasons,
    notes,
    families,
    insufficientEvidence
  };
}

const FULL_GIT_SHA_RE = /^[a-f0-9]{40}$/i;

function networkCountingRuleMayDifferV3(previous: ScanReportV3, current: ScanReportV3): boolean {
  const anyPreV34 =
    isPreV34ScannerVersionV3(previous.provenance.scannerVersion) ||
    isPreV34ScannerVersionV3(current.provenance.scannerVersion);
  if (!anyPreV34) return false;
  if (previous.provenance.scannerVersion !== current.provenance.scannerVersion) return true;
  const prevCommit = previous.provenance.buildCommit?.trim() ?? "";
  const currCommit = current.provenance.buildCommit?.trim() ?? "";
  if (!FULL_GIT_SHA_RE.test(prevCommit) || !FULL_GIT_SHA_RE.test(currCommit)) return true;
  return prevCommit.toLowerCase() !== currCommit.toLowerCase();
}

// Normalize both sides so a corrected backend label cannot look like a new
// endpoint or a new contact-data field. Leave the source rows intact.
function beaconEndpoints(arm: ScanArmV3, mappedHost?: string, currentHost?: string): Set<string> {
  return new Set(arm.beacons.map((b) => {
    const host = b.firstPartyEndpoint && b.endpointHost === mappedHost ? currentHost : b.endpointHost;
    return `${beaconDisplayNamesV3(b).platform}@${host}`;
  }));
}

function beaconContactFields(arm: ScanArmV3): Set<string> {
  return new Set(arm.beacons.flatMap((b) => {
    const { platform } = beaconDisplayNamesV3(b);
    return getContactIdentifierCategoriesV3(b.identifierCategories).map((c) => `${platform}:${c}`);
  }));
}

function visitServices(
  report: ScanReportV3, firstPartyDomain: string | null, cnameCloaks: ScanArmV3["cnameCloaks"], excludeListAttributed: boolean
) {
  const { network, summary, websockets } = report.leadArm;
  const rows = network.length ? extractAllArmEntitiesV3({
    network, catalogDigest: report.provenance.engineVersions.entityCatalogDigest,
    cnameCloaks, firstPartyDomain, excludeListAttributed
  }) : summary.topEntities;
  const names = new Set(rows.map(row => row.entity));
  for (const ws of websockets) {
    const service = ws.entity;
    if (!ws.thirdParty || !service || !confirmedWebSocketHostV3(ws) ||
        (excludeListAttributed && service.confidence === "shields-list")) continue;
    if (typeof service.entity === "string" && service.entity) names.add(service.entity);
  }
  return names;
}

export function newServiceAlertV3(
  comparability: TemporalReportDiffV3["comparability"], names: string[]
): WatchRegressionAlertV3 | null {
  if (comparability.families.entities.status !== "comparable" || !names.length) return null;
  return {
    kind: "new-tracking-entities",
    severity: "medium",
    title: `${names.length} new tracking/service ${names.length === 1 ? "entity" : "entities"} appeared`,
    detail: `Added: ${names.slice(0, 8).join(", ")}.`
  };
}

export function diffScanReportsV3(previous: ScanReportV3, current: ScanReportV3, mapping?: PageMappingV3): TemporalReportDiffV3 {
  const prevS = previous.leadArm.summary;
  const currS = current.leadArm.summary;
  const comparability = evaluateDiffComparabilityV3(previous, current, mapping);

  const prevSiteDomain = reportSiteDomainV3(previous, previous.leadArm);
  const currSiteDomain = reportSiteDomainV3(current, current.leadArm);
  const prevCnameCloaks = filterTrackingCnameCloaksV3(previous.leadArm.cnameCloaks, prevSiteDomain);
  const currCnameCloaks = filterTrackingCnameCloaksV3(current.leadArm.cnameCloaks, currSiteDomain);

  const excludeListAttributedEntities =
    previous.provenance.engineVersions.filterListsDigest !== current.provenance.engineVersions.filterListsDigest ||
    hasIncompleteFilterListsV3(previous.leadArm) ||
    hasIncompleteFilterListsV3(current.leadArm);

  const prevEntities = visitServices(previous, prevSiteDomain, prevCnameCloaks, excludeListAttributedEntities);
  const currEntities = visitServices(current, currSiteDomain, currCnameCloaks, excludeListAttributedEntities);
  // The lists stay as recorded; every reader surface reads them only when the
  // entities family is comparable, so an empty list never stands in for a
  // withheld comparison.
  const entitiesAdded = [...currEntities].filter((e) => !prevEntities.has(e)).sort();
  const entitiesRemoved = [...prevEntities].filter((e) => !currEntities.has(e)).sort();

  // The declared mapping covers only the two exact page hosts. An
  // additional first-party collection subdomain remains a real difference.
  const hosts = mapping && comparability.families.beacons.status === "comparable"
    ? { from: new URL(mapping.baseline).hostname, to: new URL(mapping.current).hostname } : undefined;
  const prevBeacons = beaconEndpoints(previous.leadArm, hosts?.from, hosts?.to);
  const currBeacons = beaconEndpoints(current.leadArm);
  const beaconsAdded = [...currBeacons].filter((b) => !prevBeacons.has(b)).sort();
  const beaconsRemoved = [...prevBeacons].filter((b) => !currBeacons.has(b)).sort();

  // The same elevated-kind rule as the summary, the CLI gate and the report
  // page: telemetry-only kinds are never a new or removed fingerprinting signal.
  const prevFps = new Set(previous.leadArm.fingerprinting.filter(isElevatedFingerprintDetectionV3).map((f) => f.kind));
  const currFps = new Set(current.leadArm.fingerprinting.filter(isElevatedFingerprintDetectionV3).map((f) => f.kind));
  const fingerprintsAdded = [...currFps].filter((f) => !prevFps.has(f)).sort();
  const fingerprintsRemoved = [...prevFps].filter((f) => !currFps.has(f)).sort();

  const regressions: WatchRegressionAlertV3[] = [];
  const improvements: string[] = [];

  // V1 typing-test regression rule: compares total pre-submission transmission
  // counts (count-only rule). A recipient change at an unchanged count (e.g. 1 -> 1)
  // is not emitted as a count regression; enforce `--fail-on keystrokes` to gate
  // on any pre-submission transmission regardless of baseline count.
  if (comparability.families.keystrokes.status === "comparable") {
    if (currS.keystrokeLeaksCount > prevS.keystrokeLeaksCount) {
      regressions.push({
        kind: "new-keystroke-leak",
        severity: "critical",
        title: `The typing test recorded new pre-submission transmissions (+${currS.keystrokeLeaksCount - prevS.keystrokeLeaksCount})`,
        detail: `Recipients: ${[...new Set(current.leadArm.keystrokes.leaks.map((l) => l.cnameTarget ?? l.domain))].join(", ")}.`
      });
    } else if (currS.keystrokeLeaksCount < prevS.keystrokeLeaksCount) {
      improvements.push(
        `Pre-submission typing test transmissions dropped from ${prevS.keystrokeLeaksCount} to ${currS.keystrokeLeaksCount}.`
      );
    }
  }

  if (comparability.families.cname.status === "comparable") {
    // A target hostname can rotate within the same registrable domain.
    // Surface the observed change without claiming a new delegation.
    const delegation = (c: (typeof currCnameCloaks)[number]) =>
      JSON.stringify([c.host.toLowerCase().replace(/\.$/, ""), partyKey(c.targetDomain), c.entity.entity]);
    const prior = new Map(prevCnameCloaks.map(c => [delegation(c), c.targetDomain]));
    for (const c of currCnameCloaks) {
      const previousTarget = prior.get(delegation(c));
      if (previousTarget && previousTarget.toLowerCase().replace(/\.$/, "") !== c.targetDomain.toLowerCase().replace(/\.$/, "")) {
        comparability.notes.push(`CNAME target for ${c.host} changed from ${previousTarget} to ${c.targetDomain}. The registrable domain and catalog entity stayed the same.`);
      }
    }
    const added = currCnameCloaks.filter(c => !prior.has(delegation(c)));
    if (added.length) {
      regressions.push({
        kind: "new-cname-cloak",
        severity: "high",
        title: `Newly observed CNAME tracking delegations (${added.length})`,
        detail: `${added.map(c => `${c.host} -> ${c.targetDomain} (${c.entity.entity})`).join(", ")}.`
      });
    } else if (currCnameCloaks.length < prevCnameCloaks.length) {
      improvements.push(`First-party CNAME tracking delegations dropped from ${prevCnameCloaks.length} to ${currCnameCloaks.length}.`);
    }
  }

  if (comparability.families.beacons.status === "comparable") {
    const patternHosts = (arm: ScanArmV3, remap = false) => new Set(
      arm.beacons.filter(isServerSideTaggingBeaconV3).map((b) => {
        const host = b.endpointHost.toLowerCase();
        return remap && hosts && host === hosts.from ? hosts.to : host;
      })
    );
    const previousHosts = patternHosts(previous.leadArm, true);
    const addedHosts = [...patternHosts(current.leadArm)].filter((host) => !previousHosts.has(host)).sort();
    if (addedHosts.length > 0) {
      regressions.push({
        kind: "new-server-side-tagging",
        severity: "medium",
        title: "Newly observed same-site GA4, Meta, TikTok or Zaraz request pattern",
        detail: `Only the later visit recorded matching requests to ${addedHosts.join(", ")}. The scan cannot show whether any data was forwarded.`
      });
    }

    const prevPiiBeacons = beaconContactFields(previous.leadArm);
    const newPii = [...beaconContactFields(current.leadArm)].filter((x) => !prevPiiBeacons.has(x));
    if (newPii.length > 0) {
      regressions.push({
        kind: "new-beacon-identifiers",
        severity: "high",
        title: `Tracking beacons added new personal-identifier parameters`,
        detail: `Newly observed contact-data fields: ${newPii.join(", ")}.`
      });
    }
  }

  if (comparability.families.fingerprinting.status === "comparable") {
    if (fingerprintsAdded.length > 0) {
      regressions.push({
        kind: "new-fingerprint-signal",
        severity: "high",
        title: `New fingerprinting or DOM-replay signals appeared (${fingerprintsAdded.join(", ")})`,
        detail: `Observed in ${current.reportId} but absent in ${previous.reportId}.`
      });
    }
    if (fingerprintsRemoved.length > 0) {
      improvements.push(`Removed fingerprinting signals: ${fingerprintsRemoved.join(", ")}.`);
    }
  }

  const bothHaveStoredNetwork =
    (previous.leadArm.network.length > 0 || prevS.totalRequests === 0) &&
    (current.leadArm.network.length > 0 || currS.totalRequests === 0);
  const normalizeOlderNetwork = bothHaveStoredNetwork && networkCountingRuleMayDifferV3(previous, current);
  // Comparable modern summaries already matched the rows. For withheld
  // comparisons keep raw observations inspectable without trusting a total
  // that failed verification, even when a global reason preempted the check.
  const networkCounts = (report: ScanReportV3) =>
    normalizeOlderNetwork || (comparability.families.network.status !== "comparable" &&
      !isPreV34ScannerVersionV3(report.provenance.scannerVersion))
      ? recordedNetworkCounts(report.leadArm, report.canonicalDomain)
      : report.leadArm.summary;
  const cookieCounts = (report: ScanReportV3) =>
    comparability.families.cookies.status !== "comparable" && !isPreV34ScannerVersionV3(report.provenance.scannerVersion)
      ? recordedCookieCountsV3(report.leadArm)
      : report.leadArm.summary;
  const prevNetCounts = networkCounts(previous);
  const currNetCounts = networkCounts(current);
  const prevCookies = cookieCounts(previous);
  const currCookies = cookieCounts(current);

  const tpDelta = currNetCounts.thirdPartyDomains - prevNetCounts.thirdPartyDomains;
  if (comparability.families.network.status === "comparable") {
    if (tpDelta >= 5 || (tpDelta >= 3 && tpDelta >= 0.25 * prevNetCounts.thirdPartyDomains)) {
      regressions.push({
        kind: "third-party-domain-spike",
        severity: "medium",
        title: `Third-party domain count jumped by +${tpDelta} (${prevNetCounts.thirdPartyDomains} -> ${currNetCounts.thirdPartyDomains})`,
        detail:
          comparability.families.entities.status === "comparable" && entitiesAdded.length > 0
            ? `Newly observed entities: ${entitiesAdded.slice(0, 6).join(", ")}${entitiesAdded.length > 6 ? ` and ${entitiesAdded.length - 6} more` : ""}.`
            : "Review network waterfall for newly added hosts."
      });
    } else if (tpDelta <= -3) {
      improvements.push(
        `Third-party domains reduced from ${prevNetCounts.thirdPartyDomains} to ${currNetCounts.thirdPartyDomains}.`
      );
    }
  }

  // The spike alert already names the added services. A repeat still evaluates both rules independently.
  const serviceAlert = newServiceAlertV3(comparability, entitiesAdded);
  if (serviceAlert && !regressions.some(r => r.kind === "third-party-domain-spike")) regressions.push(serviceAlert);

  if (comparability.families.policy.status === "comparable") {
    const prevUnmentioned = previous.leadArm.policy?.unmentionedEntities.length ?? 0;
    const currUnmentioned = current.leadArm.policy?.unmentionedEntities.length ?? 0;
    const prior = new Set(previous.leadArm.policy?.unmentionedEntities);
    const newlyMissing = (current.leadArm.policy?.unmentionedEntities ?? []).filter(name => !prior.has(name));
    if (newlyMissing.length) {
      regressions.push({
        kind: "policy-disclosure-regression",
        severity: "medium",
        title: currUnmentioned > prevUnmentioned
          ? `More observed tracking names were missing from the policy page the scanner read (${prevUnmentioned} -> ${currUnmentioned})`
          : "Different observed tracking names were missing from the policy page the scanner read",
        detail: `Not found in the page that was read: ${newlyMissing.slice(0, 6).join(", ")}. The policy may use a different name or describe a category of services.`
      });
    }
  }

  return {
    previousReportId: previous.reportId,
    currentReportId: current.reportId,
    previousScannedAt: previous.scannedAt,
    currentScannedAt: current.scannedAt,
    canonicalDomain: current.canonicalDomain,
    comparability,
    metrics: {
      totalRequestsDelta: currNetCounts.totalRequests - prevNetCounts.totalRequests,
      thirdPartyRequestsDelta: currNetCounts.thirdPartyRequests - prevNetCounts.thirdPartyRequests,
      thirdPartyDomainsDelta: tpDelta,
      cookiesDelta: currCookies.cookiesTotal - prevCookies.cookiesTotal,
      longLivedCookiesDelta: currCookies.longLivedCookies - prevCookies.longLivedCookies,
      keystrokeLeaksDelta: currS.keystrokeLeaksCount - prevS.keystrokeLeaksCount,
      cnameCloaksDelta: currCnameCloaks.length - prevCnameCloaks.length,
      fingerprintKindsDelta:
        countElevatedFingerprintKindsV3(current.leadArm.fingerprinting) -
        countElevatedFingerprintKindsV3(previous.leadArm.fingerprinting)
    },
    entitiesAdded,
    entitiesRemoved,
    beaconsAdded,
    beaconsRemoved,
    fingerprintsAdded,
    fingerprintsRemoved,
    regressions,
    improvements
  };
}

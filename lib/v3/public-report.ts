/**
 * Single public view of a stored `ScanReportV3`.
 *
 * Stored reports created before schema updates may still carry removed consent
 * score fields (`darkPatternScore`, `darkPatternFlags`, `clicksToAccept`,
 * `clicksToReject`, `darkPatternScoreDelta`) and stored highlight titles.
 * Every public read surface (JSON API, report page props, and PDF/print HTML)
 * projects a stored report through `toPublicScanReportV3` so those legacy
 * fields and stored titles are never exposed while stored bytes stay untouched.
 */

import { buildReportHighlightsV3, countThirdPartyTrackingRequestsV3 } from "./scanner/summary";
import {
  countElevatedFingerprintKindsV3,
  filterTrackingCnameCloaksV3,
  inferFirstPartySiteDomainV3,
  isServerSideTaggingBeaconV3,
  type ArmSummaryV3,
  type ComparisonDeltaV3,
  type ConsentBannerAuditV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

function sanitizeBanner(banner: ConsentBannerAuditV3): ConsentBannerAuditV3 {
  return {
    detected: Boolean(banner.detected),
    cmp: banner.cmp ?? null,
    hasFirstLayerAccept: Boolean(banner.hasFirstLayerAccept),
    hasFirstLayerReject: Boolean(banner.hasFirstLayerReject),
    hasSettingsEntry: Boolean(banner.hasSettingsEntry),
    ...(typeof banner.secondLayerRejectDetected === "boolean"
      ? { secondLayerRejectDetected: banner.secondLayerRejectDetected }
      : {})
  };
}

function sanitizeSummary(summary: ArmSummaryV3): ArmSummaryV3 {
  return {
    totalRequests: summary.totalRequests,
    thirdPartyRequests: summary.thirdPartyRequests,
    thirdPartyDomains: summary.thirdPartyDomains,
    trackingRequests: summary.trackingRequests,
    shieldsMatchedRequests: summary.shieldsMatchedRequests,
    shieldsBlockedStandard: summary.shieldsBlockedStandard,
    shieldsBlockedAggressive: summary.shieldsBlockedAggressive,
    distinctEntities: summary.distinctEntities,
    distinctParentOrgs: summary.distinctParentOrgs,
    cookiesTotal: summary.cookiesTotal,
    thirdPartyCookies: summary.thirdPartyCookies,
    longLivedCookies: summary.longLivedCookies,
    partitionedCookies: summary.partitionedCookies,
    storageKeysTotal: summary.storageKeysTotal,
    websocketsTotal: summary.websocketsTotal,
    serviceWorkersTotal: summary.serviceWorkersTotal,
    beaconPlatforms: summary.beaconPlatforms,
    serverSideTaggingEndpoints: summary.serverSideTaggingEndpoints,
    cnameCloaksCount: summary.cnameCloaksCount,
    fingerprintKindsCount: summary.fingerprintKindsCount,
    keystrokeLeaksCount: summary.keystrokeLeaksCount,
    topEntities: summary.topEntities.map((entry) => ({
      entity: entry.entity,
      parentOrg: entry.parentOrg,
      category: entry.category,
      requests: entry.requests,
      domains: entry.domains
    }))
  };
}

function sanitizeArm(arm: ScanArmV3, canonicalDomain: string): ScanArmV3 {
  const siteDomain = inferFirstPartySiteDomainV3({
    canonicalDomain,
    finalUrl: arm.finalUrl
  });
  const filteredCnameCloaks = filterTrackingCnameCloaksV3(arm.cnameCloaks, siteDomain);
  const projectedBeacons = arm.beacons.map((b) => ({
    ...b,
    serverSideTagging: isServerSideTaggingBeaconV3(b)
  }));
  return {
    ...arm,
    beacons: projectedBeacons,
    cnameCloaks: filteredCnameCloaks,
    consent: {
      ...arm.consent,
      banner: sanitizeBanner(arm.consent.banner)
    },
    summary: {
      ...sanitizeSummary(arm.summary),
      trackingRequests:
        arm.network.length > 0
          ? countThirdPartyTrackingRequestsV3(arm.network)
          : arm.summary.trackingRequests,
      serverSideTaggingEndpoints: projectedBeacons.filter((b) => b.serverSideTagging).length,
      cnameCloaksCount: filteredCnameCloaks.length,
      fingerprintKindsCount: countElevatedFingerprintKindsV3(arm.fingerprinting)
    }
  };
}

function sanitizeComparison(delta: ComparisonDeltaV3): ComparisonDeltaV3 {
  return {
    baselineArmId: delta.baselineArmId,
    variantArmId: delta.variantArmId,
    axis: delta.axis,
    requestsDelta: delta.requestsDelta,
    thirdPartyRequestsDelta: delta.thirdPartyRequestsDelta,
    thirdPartyDomainsDelta: delta.thirdPartyDomainsDelta,
    cookiesDelta: delta.cookiesDelta,
    beaconsDelta: delta.beaconsDelta,
    fingerprintKindsDelta: delta.fingerprintKindsDelta,
    keystrokeLeaksDelta: delta.keystrokeLeaksDelta,
    entitiesRemoved: [...delta.entitiesRemoved],
    entitiesAdded: [...delta.entitiesAdded],
    shieldsBlockedCount: delta.shieldsBlockedCount
  };
}

/**
 * Project a stored `ScanReportV3` into its public view: drops legacy consent
 * score/flag fields from all arms and comparisons, and replaces all stored
 * `highlights` with freshly computed highlights derived from recorded facts.
 */
export function toPublicScanReportV3(report: ScanReportV3): ScanReportV3 {
  const leadArm = sanitizeArm(report.leadArm, report.canonicalDomain);
  const comparisonArms = report.comparisonArms.map((arm) => sanitizeArm(arm, report.canonicalDomain));
  const comparisons = report.comparisons.map(sanitizeComparison);
  return {
    schemaVersion: report.schemaVersion,
    reportId: report.reportId,
    scannedAt: report.scannedAt,
    targetUrl: report.targetUrl,
    finalUrl: report.finalUrl,
    canonicalDomain: report.canonicalDomain,
    provenance: report.provenance,
    leadArm,
    comparisonArms,
    comparisons,
    highlights: buildReportHighlightsV3(leadArm, report.canonicalDomain)
  };
}

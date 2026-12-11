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

import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../report-resource-limits";
import {
  areArmComparisonFamiliesComparableV3,
  buildReportHighlightsV3,
  countIdentifiedParentOrgsV3,
  countThirdPartyTrackingRequestsV3,
  indexArmComparisonsV3
} from "./scanner/summary";
import {
  countElevatedFingerprintKindsV3,
  filterTrackingCnameCloaksV3,
  inferFirstPartySiteDomainV3,
  isPreV31ScannerVersionV3,
  isPreV32ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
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

function sanitizeSummary(
  summary: ArmSummaryV3,
  derived: {
    trackingRequests: number;
    distinctParentOrgs: number;
    serverSideTaggingEndpoints: number;
    cnameCloaksCount: number;
    fingerprintKindsCount: number;
    keystrokeLeaksCount: number;
  }
): ArmSummaryV3 {
  return {
    totalRequests: summary.totalRequests,
    thirdPartyRequests: summary.thirdPartyRequests,
    thirdPartyDomains: summary.thirdPartyDomains,
    trackingRequests: derived.trackingRequests,
    shieldsMatchedRequests: summary.shieldsMatchedRequests,
    shieldsBlockedStandard: summary.shieldsBlockedStandard,
    shieldsBlockedAggressive: summary.shieldsBlockedAggressive,
    distinctEntities: summary.distinctEntities,
    distinctParentOrgs: derived.distinctParentOrgs,
    cookiesTotal: summary.cookiesTotal,
    thirdPartyCookies: summary.thirdPartyCookies,
    longLivedCookies: summary.longLivedCookies,
    partitionedCookies: summary.partitionedCookies,
    storageKeysTotal: summary.storageKeysTotal,
    websocketsTotal: summary.websocketsTotal,
    serviceWorkersTotal: summary.serviceWorkersTotal,
    beaconPlatforms: summary.beaconPlatforms,
    serverSideTaggingEndpoints: derived.serverSideTaggingEndpoints,
    cnameCloaksCount: derived.cnameCloaksCount,
    fingerprintKindsCount: derived.fingerprintKindsCount,
    keystrokeLeaksCount: derived.keystrokeLeaksCount,
    topEntities: summary.topEntities.map((entry) => ({
      entity: entry.entity,
      parentOrg: entry.parentOrg,
      category: entry.category,
      requests: entry.requests,
      domains: entry.domains
    }))
  };
}

/** Arm ids whose label the scanner builds from the consent action (lib/v3/scanner/run-arm.ts). */
const CONSENT_LABEL_ARM_IDS_V3: ReadonlySet<string> = new Set(["baseline", "consent-accept", "consent-reject"]);

function sanitizeArm(
  arm: ScanArmV3,
  canonicalDomain: string,
  olderScanner: boolean,
  olderConsentVerification: boolean,
  typingWithheld: boolean
): ScanArmV3 {
  const siteDomain = inferFirstPartySiteDomainV3({
    canonicalDomain,
    finalUrl: arm.finalUrl
  });
  const filteredCnameCloaks = filterTrackingCnameCloaksV3(arm.cnameCloaks, siteDomain);
  const projectedBeacons = arm.beacons.map((b) => ({
    platform: b.platform,
    product: b.product,
    format: b.format,
    endpointHost: b.endpointHost,
    firstPartyEndpoint: b.firstPartyEndpoint,
    serverSideTagging: isServerSideTaggingBeaconV3(b),
    phases: b.phases,
    events: b.events,
    scrollDepths: b.scrollDepths,
    consentModeSignals: olderScanner ? [] : b.consentModeSignals,
    identifierCategories: b.identifierCategories,
    requests: b.requests,
    complete: b.complete
  }));
  // The scanner labels by consent only the lead arm and the two consent
  // comparison arms; Shields and GPC arms inherit the lead's consentMode but
  // keep their own labels.
  const consentLabelArm = CONSENT_LABEL_ARM_IDS_V3.has(arm.armId);
  const label =
    olderScanner && consentLabelArm && arm.conditions.consentMode === "accept-all"
      ? "Consent: Accept All requested"
      : olderScanner && consentLabelArm && arm.conditions.consentMode === "reject-all"
        ? "Consent: Reject All requested"
        : arm.label;
  const probes =
    olderScanner || typingWithheld
      ? {
          ...arm.probes,
          ...(olderScanner
            ? { fingerprinting: { status: "unavailable" as const, reason: "recorded-by-older-scanner" } }
            : {}),
          ...(typingWithheld
            ? { keystrokes: { status: "unavailable" as const, reason: "recorded-by-older-scanner" } }
            : {})
        }
      : arm.probes;
  const fingerprinting = olderScanner ? [] : arm.fingerprinting;
  const keystrokes = typingWithheld
    ? {
        fieldsTyped: 0,
        iframeFieldsTyped: 0,
        shadowDomFieldsTyped: 0,
        fieldTypes: [],
        leaks: []
      }
    : arm.keystrokes;
  const interaction = olderScanner
    ? {
        attempted: Boolean(arm.consent.interaction.attempted),
        clicked: false,
        layer: null
      }
    : arm.consent.interaction;
  const verification = olderConsentVerification
    ? {
        tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" as const },
        gpp: { present: false, applicableSections: [], state: "unavailable" as const },
        usp: { present: false, optOutSale: null },
        googleConsentMode: [],
        cmpCookies: [],
        consistency: "unavailable" as const,
        reason: "recorded-by-older-scanner"
      }
    : arm.consent.verification;
  return {
    armId: arm.armId,
    label,
    conditions: {
      device: arm.conditions.device,
      gpcEnabled: arm.conditions.gpcEnabled,
      shieldsMode: arm.conditions.shieldsMode,
      consentMode: arm.conditions.consentMode,
      scrollCheck: arm.conditions.scrollCheck,
      activeInputProbe: arm.conditions.activeInputProbe,
      policyCheck: arm.conditions.policyCheck
    },
    finalUrl: arm.finalUrl,
    httpStatus: arm.httpStatus,
    loadOutcome: arm.loadOutcome,
    durationMs: arm.durationMs,
    phases: typingWithheld ? arm.phases.filter((p) => p.name !== "active-input") : arm.phases,
    probes,
    network: arm.network,
    websockets: arm.websockets,
    serviceWorkers: arm.serviceWorkers,
    cookies: arm.cookies,
    storage: arm.storage,
    beacons: projectedBeacons,
    cnameCloaks: filteredCnameCloaks,
    fingerprinting,
    keystrokes,
    consent: {
      mode: arm.consent.mode,
      banner: sanitizeBanner(arm.consent.banner),
      interaction,
      verification
    },
    policy: arm.policy,
    summary: sanitizeSummary(arm.summary, {
      trackingRequests:
        arm.network.length > 0
          ? countThirdPartyTrackingRequestsV3(arm.network, siteDomain)
          : arm.summary.trackingRequests,
      distinctParentOrgs:
        arm.network.length > 0 || arm.cnameCloaks.length > 0
          ? countIdentifiedParentOrgsV3({
              network: arm.network,
              cnameCloaks: filteredCnameCloaks,
              firstPartyDomain: siteDomain
            })
          : arm.summary.distinctParentOrgs,
      serverSideTaggingEndpoints: projectedBeacons.filter((b) => b.serverSideTagging).length,
      cnameCloaksCount: filteredCnameCloaks.length,
      fingerprintKindsCount: olderScanner ? 0 : countElevatedFingerprintKindsV3(arm.fingerprinting),
      keystrokeLeaksCount: typingWithheld ? 0 : arm.summary.keystrokeLeaksCount
    })
  };
}

function sanitizeComparison(
  delta: ComparisonDeltaV3,
  olderScanner: boolean,
  typingWithheld: boolean,
  armById: ReadonlyMap<string, ScanArmV3 | null>
): ComparisonDeltaV3 {
  const baseline = armById.get(delta.baselineArmId);
  const variant = armById.get(delta.variantArmId);
  const comparable =
    baseline && variant
      ? areArmComparisonFamiliesComparableV3(baseline, variant)
      : {
          cookies: false,
          beacons: false,
          fingerprinting: false,
          keystrokes: false
        };
  return {
    baselineArmId: delta.baselineArmId,
    variantArmId: delta.variantArmId,
    axis: delta.axis,
    requestsDelta: delta.requestsDelta,
    thirdPartyRequestsDelta: delta.thirdPartyRequestsDelta,
    thirdPartyDomainsDelta: delta.thirdPartyDomainsDelta,
    cookiesDelta: comparable.cookies ? delta.cookiesDelta : null,
    beaconsDelta: comparable.beacons ? delta.beaconsDelta : null,
    fingerprintKindsDelta: olderScanner || !comparable.fingerprinting ? null : delta.fingerprintKindsDelta,
    keystrokeLeaksDelta: typingWithheld || !comparable.keystrokes ? null : delta.keystrokeLeaksDelta,
    entitiesRemoved: [...delta.entitiesRemoved],
    entitiesAdded: [...delta.entitiesAdded],
    shieldsBlockedCount: delta.shieldsBlockedCount
  };
}

/**
 * Project a stored `ScanReportV3` into its public view: drops legacy consent
 * score/flag fields from all arms and comparisons, withholds findings from
 * replaced rules on reports older than `sbl-v3.1.0` (consent verification and
 * the typing test on reports older than `sbl-v3.2.0`), and replaces all stored
 * `highlights` with freshly computed highlights derived from recorded facts.
 */
export function toPublicScanReportV3(report: ScanReportV3): ScanReportV3 {
  const olderScanner = isPreV31ScannerVersionV3(report.provenance.scannerVersion);
  const olderConsentVerification = isPreV32ScannerVersionV3(report.provenance.scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(report.provenance.scannerVersion);
  const leadArm = sanitizeArm(
    report.leadArm,
    report.canonicalDomain,
    olderScanner,
    olderConsentVerification,
    typingWithheld
  );
  const comparisonArms = report.comparisonArms.map((arm) =>
    sanitizeArm(arm, report.canonicalDomain, olderScanner, olderConsentVerification, typingWithheld)
  );
  const { armById, ambiguous } = indexArmComparisonsV3({ leadArm, comparisonArms, comparisons: report.comparisons });
  // Ambiguous pairs cannot be represented by a numeric row. Preserve the individual visits.
  const comparisons = report.comparisons
    .filter((delta) => !ambiguous(delta.variantArmId) && armById.get(delta.baselineArmId) !== null)
    .map((delta) => sanitizeComparison(delta, olderScanner, typingWithheld, armById));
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

export type V3ReportDownloadPlan =
  | {
      kind: "projected";
      content: string;
      byteLength: number;
      fitsReopenLimit: boolean;
      omittedDerivedHighlights: boolean;
    }
  | {
      kind: "original-fallback";
      file: Blob;
      byteLength: number;
      fitsReopenLimit: true;
      reason: "projected-exceeds-reopen-limit";
    };

/**
 * Plan a local browser JSON download for a projected `ScanReportV3`.
 *
 * Always prefers the projected public view (matching what the viewer displays):
 * pretty-printed when within `maxBytes`, then compact JSON, then compact JSON
 * with derived `highlights` omitted (since `toPublicScanReportV3` recomputes
 * highlights fresh on reopen). Never silently reverts projected values (such as
 * `null` incomparable deltas) back to unprojected values.
 *
 * Only when the projected JSON still exceeds `maxBytes` even without highlights
 * AND the selected `originalFile` (`File` / `Blob`) within `maxBytes` is
 * provided does this return `kind: "original-fallback"` serving that exact
 * `Blob` untouched (preserving UTF-8 BOM, multibyte encoding, and SHA-256
 * identity) so the caller can explicitly identify the download as the original
 * opened file.
 */
export function planV3ReportDownload(
  report: ScanReportV3,
  options?: {
    maxBytes?: number;
    originalFile?: Blob | null;
  }
): V3ReportDownloadPlan {
  const maxBytes = options?.maxBytes ?? BROWSER_V3_SCAN_RESPONSE_MAX_BYTES;
  const encoder = new TextEncoder();
  const compact = JSON.stringify(report);
  const compactBytes = encoder.encode(compact).byteLength;
  if (compactBytes < maxBytes) {
    const pretty = `${JSON.stringify(report, null, 2)}\n`;
    const prettyBytes = encoder.encode(pretty).byteLength;
    if (prettyBytes <= maxBytes) {
      return {
        kind: "projected",
        content: pretty,
        byteLength: prettyBytes,
        fitsReopenLimit: true,
        omittedDerivedHighlights: false
      };
    }
  }
  if (compactBytes + 1 <= maxBytes) {
    return {
      kind: "projected",
      content: `${compact}\n`,
      byteLength: compactBytes + 1,
      fitsReopenLimit: true,
      omittedDerivedHighlights: false
    };
  }
  if (compactBytes <= maxBytes) {
    return {
      kind: "projected",
      content: compact,
      byteLength: compactBytes,
      fitsReopenLimit: true,
      omittedDerivedHighlights: false
    };
  }
  const withoutHighlights =
    report.highlights.length > 0 ? JSON.stringify({ ...report, highlights: [] }) : null;
  const withoutHighlightsBytes = withoutHighlights ? encoder.encode(withoutHighlights).byteLength : null;
  if (withoutHighlights && withoutHighlightsBytes !== null && withoutHighlightsBytes <= maxBytes) {
    return {
      kind: "projected",
      content: withoutHighlights,
      byteLength: withoutHighlightsBytes,
      fitsReopenLimit: true,
      omittedDerivedHighlights: true
    };
  }
  if (
    options?.originalFile &&
    Number.isSafeInteger(options.originalFile.size) &&
    options.originalFile.size > 0 &&
    options.originalFile.size <= maxBytes
  ) {
    return {
      kind: "original-fallback",
      file: options.originalFile,
      byteLength: options.originalFile.size,
      fitsReopenLimit: true,
      reason: "projected-exceeds-reopen-limit"
    };
  }
  return {
    kind: "projected",
    content: withoutHighlights ?? compact,
    byteLength: withoutHighlightsBytes ?? compactBytes,
    fitsReopenLimit: false,
    omittedDerivedHighlights: Boolean(withoutHighlights)
  };
}

/**
 * Serialize a projected `ScanReportV3` for local JSON export (CLI `--save-report`
 * and browser `Download JSON`). Never silently downgrades projected evidence to
 * unprojected source bytes; callers that want an explicitly labelled original-file
 * fallback should use `planV3ReportDownload`.
 */
export function serializeV3ReportForDownload(
  report: ScanReportV3,
  maxBytes = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES
): string {
  const plan = planV3ReportDownload(report, { maxBytes });
  return plan.kind === "projected" ? plan.content : JSON.stringify(report);
}

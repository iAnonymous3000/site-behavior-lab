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
import { trackingCoverageV3 } from "./summary-evidence";
import { hasEntityCatalogV3 } from "./entity-catalog";
import { trackingCountSupported } from "./visit-evidence";
import { qualifyRecordedVisitV3 } from "./page-subject";
import { resolveBeaconCoverageV3 } from "./count-format";
import { extractAllArmEntitiesWithOwnershipV3, projectedServicesV3, reportSiteDomainV3 } from "./entity-evidence";
import { MAX_HIGHLIGHT_DETAIL_CHARS_V3, MAX_HIGHLIGHT_TITLE_CHARS_V3 } from "./highlight-limits";
import {
  buildReportHighlightsV3,
  countThirdPartyTrackingRequestsV3,
  resolveArmComparisonsV3
} from "./scanner/summary";
import { filterTrackingCnameCloaksV3 } from "./cname-hosts";
import {
  beaconDisplayNamesV3,
  beaconEvidenceIssueV3,
  countElevatedFingerprintKindsV3,
  isGpcPageReadbackReasonV3,
  isPreV31ScannerVersionV3,
  isPreV32ScannerVersionV3,
  withholdConsentVerdictV3,
  isPreV36ScannerVersionV3,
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
    distinctEntities: number;
    topEntities: ArmSummaryV3["topEntities"];
    distinctParentOrgs: number;
    beaconPlatforms: number;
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
    distinctEntities: derived.distinctEntities,
    distinctParentOrgs: derived.distinctParentOrgs,
    cookiesTotal: summary.cookiesTotal,
    thirdPartyCookies: summary.thirdPartyCookies,
    longLivedCookies: summary.longLivedCookies,
    partitionedCookies: summary.partitionedCookies,
    storageKeysTotal: summary.storageKeysTotal,
    websocketsTotal: summary.websocketsTotal,
    serviceWorkersTotal: summary.serviceWorkersTotal,
    beaconPlatforms: derived.beaconPlatforms,
    serverSideTaggingEndpoints: derived.serverSideTaggingEndpoints,
    cnameCloaksCount: derived.cnameCloaksCount,
    fingerprintKindsCount: derived.fingerprintKindsCount,
    keystrokeLeaksCount: derived.keystrokeLeaksCount,
    topEntities: derived.topEntities.map((entry) => ({
      entity: entry.entity,
      parentOrg: entry.parentOrg,
      category: entry.category,
      requests: entry.requests,
      domains: entry.domains
    }))
  };
}

/** Arm ids whose label the scanner builds from the consent action (lib/v3/scanner/arm-result.ts). */
const CONSENT_LABEL_ARM_IDS_V3: ReadonlySet<string> = new Set(["baseline", "consent-accept", "consent-reject"]);

export { reportSiteDomainV3 } from "./entity-evidence";

function sanitizeArm(arm: ScanArmV3, report: ScanReportV3, view: "json" | "display"): ScanArmV3 {
  const { scannerVersion, engineVersions } = report.provenance;
  const olderScanner = isPreV31ScannerVersionV3(scannerVersion);
  // Earlier TCF and OneTrust verdicts cannot be replayed against the
  // corrected rules. The raw vectors and cookie values were never saved.
  const olderConsentVerification = view === "display"
    ? withholdConsentVerdictV3(scannerVersion, arm.consent.verification)
    : isPreV32ScannerVersionV3(scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(scannerVersion);
  const siteDomain = reportSiteDomainV3(report, arm);
  const filteredCnameCloaks = filterTrackingCnameCloaksV3(arm.cnameCloaks, siteDomain);
  const services = projectedServicesV3(report, arm, extractAllArmEntitiesWithOwnershipV3({
    network: arm.network, cnameCloaks: filteredCnameCloaks, firstPartyDomain: siteDomain,
    catalogDigest: engineVersions.entityCatalogDigest
  }));
  // Keep the original rows verifiable in JSON. Display readers use only
  // supported groups, with coverage derived from all rows below.
  const rows = view === "display" ? arm.beacons.filter(b => !beaconEvidenceIssueV3(b)) : arm.beacons;
  const projectedBeacons = rows.map((b) => ({
    ...(view === "display" ? beaconDisplayNamesV3(b) : { platform: b.platform, product: b.product }),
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
    ...(Number.isSafeInteger(b.responseRequestId) && { responseRequestId: b.responseRequestId }),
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
  // Earlier scanners could add proxy totals even to an existing local cap.
  // Keep published JSON verifiable against its manifest. Human-readable
  // views must never interpret a historical total as a visit-local loss.
  const network = arm.probes.network;
  const beacons = view === "display"
    ? resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons) : arm.probes.beacons;
  const hideOmissions = network.status === "partial" && network.omittedCount !== undefined &&
    (isPreV36ScannerVersionV3(scannerVersion) ? view === "display" : network.reason !== "request-cap-reached");
  const lists = view === "display"
    ? trackingCoverageV3(arm, siteDomain, engineVersions.entityCatalogDigest) : arm.probes.adblockLists;
  const probes =
    olderScanner || typingWithheld || hideOmissions || beacons !== arm.probes.beacons || lists !== arm.probes.adblockLists
      ? {
          ...arm.probes,
          ...(lists && { adblockLists: lists }),
          beacons,
          ...(hideOmissions ? { network: { status: network.status, reason: network.reason } } : {}),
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
    ...(arm.gpcPageReadback !== undefined ? { gpcPageReadback: arm.gpcPageReadback } : {}),
    ...(arm.gpcPageReadback === null && isGpcPageReadbackReasonV3(arm.gpcPageReadbackReason)
      ? { gpcPageReadbackReason: arm.gpcPageReadbackReason } : {}),
    finalUrl: arm.finalUrl,
    httpStatus: arm.httpStatus,
    loadOutcome: arm.loadOutcome,
    durationMs: arm.durationMs,
    ...(arm.capture ? { capture: arm.capture } : {}),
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
        arm.network.length > 0 && !(view === "json" && !hasEntityCatalogV3(engineVersions.entityCatalogDigest) &&
        trackingCountSupported(report, arm, siteDomain))
          ? countThirdPartyTrackingRequestsV3(arm.network, siteDomain, engineVersions.entityCatalogDigest)
          : arm.summary.trackingRequests,
      distinctEntities: services.distinctEntities,
      distinctParentOrgs: services.distinctParentOrgs,
      topEntities: services.topEntities,
      beaconPlatforms: rows.length === arm.beacons.length ? arm.summary.beaconPlatforms : new Set(rows.map(b => b.platform)).size,
      serverSideTaggingEndpoints: projectedBeacons.filter((b) => b.serverSideTagging).length,
      cnameCloaksCount: filteredCnameCloaks.length,
      fingerprintKindsCount: olderScanner ? 0 : countElevatedFingerprintKindsV3(arm.fingerprinting),
      keystrokeLeaksCount: typingWithheld ? 0 : arm.summary.keystrokeLeaksCount
    })
  };
}

/**
 * Project a stored `ScanReportV3` into its public view: drops legacy consent
 * score/flag fields from all arms and comparisons, withholds findings from
 * replaced rules on reports older than `sbl-v3.1.0` (consent verification and
 * the typing test on reports older than `sbl-v3.2.0`), and replaces all stored
 * `highlights` with freshly computed highlights derived from recorded facts.
 * Use "display" for reader copy. JSON preserves recorded fields while applying
 * current evidence checks to the highlights. Only the seed serializer needs
 * to reproduce the original publication rules byte for byte.
 */
export function toPublicScanReportV3(report: ScanReportV3, view: "json" | "display" | "seed" = "json"): ScanReportV3 {
  const projectArm = (arm: ScanArmV3) => {
    const projected = sanitizeArm(arm, report, view === "display" ? "display" : "json");
    return view === "display" ? qualifyRecordedVisitV3(projected, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest) : projected;
  };
  const leadArm = projectArm(report.leadArm);
  // Preserve supported historical counts in JSON but qualify any derived
  // interpretation that cannot resolve the original redirect catalog.
  const digest = report.provenance.engineVersions.entityCatalogDigest;
  const listCoverage = view === "json" ? trackingCoverageV3(leadArm, reportSiteDomainV3(report, leadArm), digest) : undefined;
  const forHighlights = listCoverage && listCoverage !== leadArm.probes.adblockLists
    ? { ...leadArm, probes: { ...leadArm.probes, adblockLists: listCoverage } } : leadArm;
  const comparisonArms = report.comparisonArms.map(projectArm);
  // There is no null representation for the request deltas. Omit unsupported
  // rows in every public format, preserving both visit order and stored delta order.
  const eligible = new Map<string, ComparisonDeltaV3>();
  for (const { delta } of resolveArmComparisonsV3({ ...report, leadArm, comparisonArms }, view === "display" ? "current" : "published")) {
    if (delta) eligible.set(delta.variantArmId, delta);
  }
  const comparisons = report.comparisons.flatMap((delta) => {
    const supported = delta.baselineArmId === leadArm.armId && eligible.get(delta.variantArmId);
    return supported ? [supported] : [];
  });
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
    highlights: buildReportHighlightsV3(
      view === "json" ? qualifyRecordedVisitV3(forHighlights, report.provenance.scannerVersion, digest) : leadArm,
      report.canonicalDomain,
      view === "seed" && report.provenance.acquisition === "ci-corpus" ? report.provenance.scannerVersion : undefined,
      report.provenance.engineVersions.entityCatalogDigest
    ).map((highlight) => ({
      ...highlight,
      title: highlight.title.slice(0, MAX_HIGHLIGHT_TITLE_CHARS_V3),
      detail: highlight.detail.slice(0, MAX_HIGHLIGHT_DETAIL_CHARS_V3)
    }))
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

import { reportSiteDomainV3 } from "../entity-evidence";
import { qualifyRecordedVisitV3 } from "../page-subject";
import { isKnownCuratedParentOrgV3 } from "../entity-catalog";
import { redactUrlV3, reportV3Digest, storedReportV3Digest } from "../redaction";
import { countProbeStatusV3 } from "../count-format";
import { trackingCoverageV3 } from "../summary-evidence";
import { countThirdPartyTrackingRequestsV3 } from "../scanner/summary";
import {
  extractAllArmEntitiesWithOwnershipV3,
  indexedServiceRowsV3,
  projectedServicesV3,
  type ArmEntityWithOwnershipV3
} from "../entity-evidence";
import { filterTrackingCnameCloaksV3 } from "../cname-hosts";
import {
  countElevatedFingerprintKindsV3,
  DERIVED_COUNTS_VERSION_V3,
  isAdblockListsUnavailableV3,
  isPreV31ScannerVersionV3,
  isPreV34ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
  TYPING_COUNTS_VERSION_V3,
  type IndexedReportVisibilityV3,
  type ProbeCoverageStatus,
  type ScanReportV3
} from "../schema";

export type ReportIndexWriteV3 = {
  r2Key: string;
  visibility?: IndexedReportVisibilityV3;
  expiresAt?: string | null;
  maxCount?: number | null;
  /** The verified seed is stored verbatim, including when its redaction rules predate this writer. */
  source?: "verified-seed";
};

/** Use identical lead-visit rows in the live index and static catalog. */
export function entityFootprintRowsV3(report: ScanReportV3): ArmEntityWithOwnershipV3[] {
  const { leadArm } = report;
  const legacy = isPreV34ScannerVersionV3(report.provenance.scannerVersion);
  if (!legacy) return indexedServiceRowsV3(report);
  if (leadArm.network.length > 0) {
    return extractAllArmEntitiesWithOwnershipV3({
      network: leadArm.network,
      catalogDigest: report.provenance.engineVersions.entityCatalogDigest,
      cnameCloaks: leadArm.cnameCloaks,
      firstPartyDomain: reportSiteDomainV3(report, leadArm)
    });
  }
  return leadArm.summary.topEntities.map(ent => ({
    entity: ent.entity, parentOrg: ent.parentOrg, category: ent.category, requests: ent.requests, domains: ent.domains,
    identifiedParentOrg: isKnownCuratedParentOrgV3(ent.parentOrg) ||
      !(ent.parentOrg.trim().toLowerCase() === ent.entity.trim().toLowerCase() &&
        ent.parentOrg.includes(".") && !ent.parentOrg.includes(" "))
  }));
}

/** Build the same parent and child values for publication, verification and repair. */
export function prepareIndexedReportWrite(
  report: ScanReportV3,
  meta: ReportIndexWriteV3
) {
  const s = report.leadArm.summary;
  const visibility = meta.visibility ?? "public";
  const digest = meta.source === "verified-seed" ? storedReportV3Digest(report) : reportV3Digest(report);
  const canonicalLower = report.canonicalDomain.toLowerCase();
  const siteDomain = reportSiteDomainV3(report, report.leadArm);
  const olderScanner = isPreV31ScannerVersionV3(report.provenance.scannerVersion);
  const indexedFingerprintKindsCount = olderScanner
    ? 0
    : countElevatedFingerprintKindsV3(report.leadArm.fingerprinting);
  // The typing test is withheld before sbl-v3.2.0, when its completeness rule changed.
  const typingWithheld = isTypingTestWithheldV3(report.provenance.scannerVersion);
  const view = qualifyRecordedVisitV3(report.leadArm, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest);
  const indexedKeystrokeLeaksCount = typingWithheld ? 0 : view.summary.keystrokeLeaksCount;
  const indexedKeystrokeFieldsTyped = typingWithheld ? 0 : report.leadArm.keystrokes.fieldsTyped;
  const indexedKeystrokeProbeStatus: ProbeCoverageStatus | null = typingWithheld
    ? null
    : (countProbeStatusV3(view.probes.keystrokes) ?? null);
  const indexedDerivedCountsVersion = olderScanner ? null : DERIVED_COUNTS_VERSION_V3;
  const indexedTypingCountsVersion = typingWithheld ? null : TYPING_COUNTS_VERSION_V3;
  const trackingCnameCloaks = filterTrackingCnameCloaksV3(report.leadArm.cnameCloaks, siteDomain);
  const sgtmEndpointsCount = report.leadArm.beacons.filter((b) => isServerSideTaggingBeaconV3(b)).length;
  const adblockListsStatus: ProbeCoverageStatus | null = isAdblockListsUnavailableV3(report.leadArm)
    ? "unavailable"
    : (countProbeStatusV3(trackingCoverageV3(
        report.leadArm, siteDomain, report.provenance.engineVersions.entityCatalogDigest
      )) ?? null);
  const indexedTrackingRequests =
    adblockListsStatus === "unavailable"
      ? 0
      : report.leadArm.network.length > 0
        ? countThirdPartyTrackingRequestsV3(report.leadArm.network, siteDomain, report.provenance.engineVersions.entityCatalogDigest)
        : s.trackingRequests;
  const entitiesToIndex = entityFootprintRowsV3(report);
  const services = projectedServicesV3(report, report.leadArm, entitiesToIndex);

  // Last-wins deduplication matching the PRIMARY KEY constraints so expected
  // child-row counts and comparisons match what INSERT OR REPLACE stores.
  // Entities without an identified corporate owner store `parent_org = ''`
  // so they remain searchable as entities while never appearing in parent-org
  // rankings or parent-org filters.
  const entityByPk = new Map<
    string,
    {
      canonical_domain: string;
      scanned_at: string;
      entity: string;
      parent_org: string;
      category: string;
      request_count: number;
      domain_count: number;
      request_ids: string;
    }
  >();
  for (const ent of entitiesToIndex) {
    entityByPk.set(ent.entity, {
      canonical_domain: canonicalLower,
      scanned_at: report.scannedAt,
      entity: ent.entity,
      parent_org: ent.identifiedParentOrg ? ent.parentOrg : "",
      category: ent.category,
      request_count: ent.requests,
      domain_count: ent.domains,
      request_ids: JSON.stringify(ent.requestIds ?? [])
    });
  }
  const beaconByPk = new Map<
    string,
    {
      canonical_domain: string;
      platform: string;
      format: string;
      endpoint_host: string;
      server_side_tagging: number;
      has_identifiers: number;
      request_count: number;
    }
  >();
  for (const beacon of report.leadArm.beacons) {
    beaconByPk.set(`${beacon.platform}\0${beacon.endpointHost}`, {
      canonical_domain: canonicalLower,
      platform: beacon.platform,
      format: beacon.format,
      endpoint_host: beacon.endpointHost,
      server_side_tagging: isServerSideTaggingBeaconV3(beacon) ? 1 : 0,
      has_identifiers: beacon.identifierCategories.length > 0 ? 1 : 0,
      request_count: beacon.requests
    });
  }

  const parentColumns: Record<string, string | number | null> = {
    report_id: report.reportId,
    canonical_domain: canonicalLower,
    final_url: redactUrlV3(report.finalUrl),
    scanned_at: report.scannedAt,
    visibility,
    egress_region: report.provenance.egressRegion,
    device: report.leadArm.conditions.device,
    load_outcome: view.loadOutcome,
    http_status: report.leadArm.httpStatus,
    total_requests: s.totalRequests,
    third_party_requests: s.thirdPartyRequests,
    third_party_domains: s.thirdPartyDomains,
    tracking_requests: indexedTrackingRequests,
    shields_blocked_standard: s.shieldsBlockedStandard,
    shields_blocked_aggressive: s.shieldsBlockedAggressive,
    distinct_entities: services.distinctEntities,
    distinct_parent_orgs: services.distinctParentOrgs,
    cookies_total: s.cookiesTotal,
    third_party_cookies: s.thirdPartyCookies,
    long_lived_cookies: s.longLivedCookies,
    partitioned_cookies: s.partitionedCookies,
    storage_keys_total: s.storageKeysTotal,
    websockets_total: s.websocketsTotal,
    service_workers_total: s.serviceWorkersTotal,
    beacon_platforms: s.beaconPlatforms,
    server_side_tagging_endpoints: sgtmEndpointsCount,
    cname_cloaks_count: trackingCnameCloaks.length,
    fingerprint_kinds_count: indexedFingerprintKindsCount,
    keystroke_leaks_count: indexedKeystrokeLeaksCount,
    keystroke_fields_typed: indexedKeystrokeFieldsTyped,
    network_probe_status: countProbeStatusV3(report.leadArm.probes.network) ?? null,
    cookies_probe_status: countProbeStatusV3(report.leadArm.probes.cookies) ?? null,
    adblock_lists_probe_status: adblockListsStatus,
    keystroke_probe_status: indexedKeystrokeProbeStatus,
    cname_probe_status: countProbeStatusV3(report.leadArm.probes.cname) ?? null,
    derived_counts_version: indexedDerivedCountsVersion,
    typing_counts_version: indexedTypingCountsVersion,
    r2_key: meta.r2Key
  };

  return {
    digest,
    canonicalLower,
    entityRows: [...entityByPk.values()].sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0)),
    beaconRows: [...beaconByPk.values()].sort((a, b) =>
      a.platform !== b.platform
        ? a.platform < b.platform
          ? -1
          : 1
        : a.endpoint_host < b.endpoint_host
          ? -1
          : a.endpoint_host > b.endpoint_host
            ? 1
            : 0
    ),
    parentColumns,
    parentValues: [
      parentColumns.report_id,
      parentColumns.canonical_domain,
      parentColumns.final_url,
      parentColumns.scanned_at,
      parentColumns.visibility,
      parentColumns.egress_region,
      parentColumns.device,
      parentColumns.load_outcome,
      parentColumns.http_status,
      parentColumns.total_requests,
      parentColumns.third_party_requests,
      parentColumns.third_party_domains,
      parentColumns.tracking_requests,
      parentColumns.shields_blocked_standard,
      parentColumns.shields_blocked_aggressive,
      parentColumns.distinct_entities,
      parentColumns.distinct_parent_orgs,
      parentColumns.cookies_total,
      parentColumns.third_party_cookies,
      parentColumns.long_lived_cookies,
      parentColumns.partitioned_cookies,
      parentColumns.storage_keys_total,
      parentColumns.websockets_total,
      parentColumns.service_workers_total,
      parentColumns.beacon_platforms,
      parentColumns.server_side_tagging_endpoints,
      parentColumns.cname_cloaks_count,
      parentColumns.fingerprint_kinds_count,
      parentColumns.keystroke_leaks_count,
      parentColumns.keystroke_fields_typed,
      parentColumns.network_probe_status,
      parentColumns.cookies_probe_status,
      parentColumns.adblock_lists_probe_status,
      parentColumns.keystroke_probe_status,
      parentColumns.cname_probe_status,
      parentColumns.derived_counts_version,
      parentColumns.typing_counts_version,
      parentColumns.r2_key
    ]
  };
}

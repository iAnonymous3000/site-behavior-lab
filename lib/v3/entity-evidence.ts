/** Shared service contacts for the scanner, verifier, public report and index. */
import { partyKey } from "../domain-utils";
import { cnameHostsForRequestV3, cnameHostsForWebSocketsV3, filterTrackingCnameCloaksV3, inferFirstPartySiteDomainV3, isTrackingCnameCloakV3 } from "./cname-hosts";
import {
  attributeDomainV3,
  hasEntityCatalogV3,
  hasIdentifiedCorporateOwnerV3,
  isTrackingCategoryV3,
  lookupEntityV3
} from "./entity-catalog";
import {
  isPreV34ScannerVersionV3,
  isPreV37ScannerVersionV3,
  isPreV311ScannerVersionV3,
  SERVICE_CATEGORIES_V3,
  type CnameCloakV3,
  type EntityAttributionV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

/** The scanner establishes the first party separately for every visit. */
export function visitFirstPartyV3(arm: ScanArmV3, canonicalDomain: string): string {
  const url = URL.canParse(arm.finalUrl) ? new URL(arm.finalUrl) : null;
  const host = url && /^https?:$/.test(url.protocol) ? url.hostname : canonicalDomain;
  return partyKey(host).toLowerCase();
}

/** Use the same first party for a visit's summary, stage counts and request filters. */
export function reportSiteDomainV3(
  report: Pick<ScanReportV3, "canonicalDomain" | "provenance">,
  arm: ScanArmV3
): string | null {
  return isPreV34ScannerVersionV3(report.provenance.scannerVersion)
    ? inferFirstPartySiteDomainV3({ canonicalDomain: report.canonicalDomain, finalUrl: arm.finalUrl })
    : visitFirstPartyV3(arm, report.canonicalDomain);
}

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

type ArmEntityRollupV3 = {
  entity: string;
  parentOrg: string;
  category: NonNullable<NetworkRequestV3["entity"]>["category"];
  requests: number;
  domains: number;
};

export type ArmEntityWithOwnershipV3 = ArmEntityRollupV3 & {
  identifiedParentOrg: boolean;
  /** Report-local IDs, absent when only a historical aggregate was captured. */
  requestIds?: number[];
};

const MAX_TOP_ENTITIES = 15;
type UnclassifiedRedirects = { hosts: Set<string>; requests: Set<number> };

export function extractAllArmEntitiesWithOwnershipV3(input: {
  network: readonly NetworkRequestV3[];
  cnameCloaks: readonly CnameCloakV3[];
  firstPartyDomain?: string | null;
  excludeListAttributed?: boolean;
  catalogDigest?: string;
  /** Replay only a historical writer whose alias counts were added separately. */
  additiveAliases?: boolean;
  /** A different catalog cannot tell us how a redirect was attributed at scan time. */
  unclassifiedRedirects?: UnclassifiedRedirects;
  onAliasCount?: (cloak: CnameCloakV3, count: number) => void;
}): ArmEntityWithOwnershipV3[] {
  const firstPartyReg = normalizeFirstPartyRegV3(input.firstPartyDomain, input.network);
  const allTrackingCnameCloaks = filterTrackingCnameCloaksV3(input.cnameCloaks, input.firstPartyDomain);
  // Every stored cloak carries confidence "cname-uncloaked", so a cloak whose
  // target only a filter list attributed is told apart by the curated catalog.
  const trackingCnameCloaks = input.excludeListAttributed
    ? allTrackingCnameCloaks.filter((c) => {
        // An unknown catalog cannot be reconstructed. List-only CNAME
        // labels have category "other", never a recorded tracking category.
        if (input.catalogDigest !== undefined && !hasEntityCatalogV3(input.catalogDigest)) {
          return isTrackingCategoryV3(c.entity.category);
        }
        const entry = lookupEntityV3(c.targetDomain, input.catalogDigest);
        return entry !== null && isTrackingCategoryV3(entry.category);
      })
    : allTrackingCnameCloaks;
  const cloakedHosts = new Set(allTrackingCnameCloaks.map((c) => c.host.toLowerCase()));
  const aliasRequests = new Map(trackingCnameCloaks.map(c => [c.host.toLowerCase(), new Set<number>()]));
  const entities = new Map<
    string,
    {
      entity: string;
      parentOrg: string;
      category: NonNullable<NetworkRequestV3["entity"]>["category"];
      requestIds: Set<number>;
      unmatchedRequests: number;
      domains: Set<string>;
      identifiedParentOrg: boolean;
    }
  >();

  const recordEntity = (
    entity: NonNullable<NetworkRequestV3["entity"]>,
    domain: string,
    identifiedParentOrg: boolean
  ) => {
    let row = entities.get(entity.entity);
    if (!row) {
      row = {
        entity: entity.entity,
        parentOrg: entity.parentOrg,
        category: entity.category,
        requestIds: new Set<number>(),
        unmatchedRequests: 0,
        domains: new Set<string>(),
        identifiedParentOrg
      };
      entities.set(entity.entity, row);
    }
    row.domains.add(domain);
    if (identifiedParentOrg) row.identifiedParentOrg = true;
    return row;
  };

  // Some imported reports lack usable row IDs. Count their network rows
  // independently, but never publish fabricated IDs as catalog evidence.
  const validIds = input.network.every(req => Number.isSafeInteger(req.id)) &&
    new Set(input.network.map(req => req.id)).size === input.network.length;
  for (const [index, req] of input.network.entries()) {
    if (req.fromServiceWorker || req.preflightAnsweredLocally) continue;
    const requestId = validIds ? req.id : index;
    if (aliasRequests.size) {
      for (const host of cnameHostsForRequestV3(req, firstPartyReg)) aliasRequests.get(host)?.add(requestId);
    }
    if (!req.shields.blocked && !cloakedHosts.has(req.domain.toLowerCase()) && req.entity) {
      if (!(input.excludeListAttributed && req.entity.confidence === "shields-list")) {
        if (req.thirdParty || isTrackingCategoryV3(req.entity.category)) {
          recordEntity(req.entity, req.domain, hasIdentifiedCorporateOwnerV3(req.entity)).requestIds.add(requestId);
        }
      }
    }
    const redirectHops = extractThirdPartyRedirectHopsV3(req, firstPartyReg);
    for (const hop of redirectHops) {
      if (cloakedHosts.has(hop.host)) continue;
      if (input.unclassifiedRedirects) {
        input.unclassifiedRedirects.hosts.add(hop.host);
        input.unclassifiedRedirects.requests.add(requestId);
        continue;
      }
      const hopEntity = attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain, catalogDigest: input.catalogDigest });
      if (!hopEntity) continue;
      recordEntity(hopEntity, hop.host, hasIdentifiedCorporateOwnerV3(hopEntity)).requestIds.add(requestId);
    }
  }

  for (const cloak of trackingCnameCloaks) {
    // A list-only CNAME stores the target's registrable domain as both
    // service and owner. Use that recorded fallback if the catalog changed.
    const identifiedParentOrg = input.unclassifiedRedirects
      ? !(cloak.entity.category === "other" && cloak.entity.entity === cloak.entity.parentOrg &&
          cloak.entity.entity === cloak.entity.matchedDomain)
      : hasIdentifiedCorporateOwnerV3(cloak.entity, cloak.targetDomain, input.catalogDigest);
    const row = recordEntity(cloak.entity, cloak.host, identifiedParentOrg);
    const ids = aliasRequests.get(cloak.host.toLowerCase())!;
    input.onAliasCount?.(cloak, ids.size);
    if (input.additiveAliases) {
      row.unmatchedRequests += cloak.requestCount;
      continue;
    }
    for (const id of ids) row.requestIds.add(id);
    row.unmatchedRequests += Math.max(0, cloak.requestCount - ids.size);
  }

  return [...entities.values()]
    .map((e) => ({
      entity: e.entity,
      parentOrg: e.parentOrg,
      category: e.category,
      requests: e.requestIds.size + e.unmatchedRequests,
      ...(validIds && !e.unmatchedRequests ? { requestIds: [...e.requestIds].sort((a, b) => a - b) } : {}),
      domains: e.domains.size,
      identifiedParentOrg: e.identifiedParentOrg
    }))
    .sort((a, b) => b.requests - a.requests || a.entity.localeCompare(b.entity));
}

/** Link labels to request rows only when this visit supports the exact IDs.
 * A saved total cannot reconstruct which redirect used a missing catalog. */
export function requestServicesV3(arm: ScanArmV3, firstPartyDomain: string | null, catalogDigest: string) {
  const rows = new Map<number, ArmEntityWithOwnershipV3[]>();
  if (!arm.cnameCloaks.length && !arm.network.some(req => req.redirectChain?.length)) return rows;
  const services = extractAllArmEntitiesWithOwnershipV3({
    network: arm.network, cnameCloaks: arm.cnameCloaks, firstPartyDomain, catalogDigest,
    unclassifiedRedirects: hasEntityCatalogV3(catalogDigest) ? undefined : { hosts: new Set(), requests: new Set() }
  });
  for (const service of services) {
    for (const id of service.requestIds ?? []) {
      const labels = rows.get(id);
      if (labels) labels.push(service);
      else rows.set(id, [service]);
    }
  }
  return rows;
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
  catalogDigest?: string;
}): ArmEntityRollupV3[] {
  return extractAllArmEntitiesWithOwnershipV3(input).map(publicEntityRowV3);
}

function publicEntityRowV3({ entity, parentOrg, category, requests, domains }: ArmEntityRollupV3) {
  return { entity, parentOrg, category, requests, domains };
}

function identifiedOwners(rows: readonly ArmEntityWithOwnershipV3[]): number {
  return new Set(rows.filter(row => row.identifiedParentOrg).map(row => row.parentOrg)).size;
}

/** Always count the complete service set. The report embeds only its first 15 rows. */
export function summarizeArmEntitiesV3(rows: readonly ArmEntityWithOwnershipV3[]) {
  return {
    distinctEntities: rows.length,
    distinctParentOrgs: identifiedOwners(rows),
    topEntities: rows.slice(0, MAX_TOP_ENTITIES).map(publicEntityRowV3)
  };
}

function validService(row: Pick<EntityAttributionV3, "entity" | "parentOrg" | "category">) {
  return !!row && typeof row.entity === "string" && !!row.entity.trim() &&
    typeof row.parentOrg === "string" && !!row.parentOrg.trim() && SERVICE_CATEGORIES_V3.includes(row.category);
}

function validIdentity(row: EntityAttributionV3) {
  return validService(row) && typeof row.matchedDomain === "string" && !!row.matchedDomain.trim() &&
    ["curated", "shields-list", "cname-uncloaked", "server-side-signature"].includes(row.confidence);
}

function sameIdentity(actual: EntityAttributionV3 | null, expected: EntityAttributionV3 | null): boolean {
  if (!actual || !expected) return actual === expected;
  return actual.entity === expected.entity && actual.parentOrg === expected.parentOrg &&
    actual.category === expected.category && actual.region === expected.region &&
    actual.confidence === expected.confidence && actual.matchedDomain === expected.matchedDomain;
}

function hostKey(host: string) {
  return host.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

function attributionIssue(
  arm: ScanArmV3,
  catalogDigest: string,
  firstParty: string,
  allowSocketAliases: boolean
): string | null {
  const matchingCatalog = hasEntityCatalogV3(catalogDigest);
  for (const [i, req] of arm.network.entries()) {
    const field = `network[${i}].entity`;
    if (req.entity != null && !validIdentity(req.entity)) return field;
    if (!matchingCatalog) continue;
    if (URL.canParse(req.url)) {
      const url = new URL(req.url);
      if (/^https?:$/.test(url.protocol) && hostKey(url.hostname) !== hostKey(req.domain)) {
        return `network[${i}].domain`;
      }
    }
    const expected = attributeDomainV3(req.domain, {
      catalogDigest, shieldsMatched: req.shields.shouldBlockAggressive, registrableDomain: req.registrableDomain
    });
    if (!sameIdentity(req.entity, expected)) return field;
  }
  const hosts = new Set<string>();
  let socketHosts: Set<string> | undefined;
  for (const [i, cloak] of arm.cnameCloaks.entries()) {
    const field = `cnameCloaks[${i}]`;
    if (!Number.isSafeInteger(cloak.requestCount) || cloak.requestCount < 0) return field + ".requestCount";
    if (!validIdentity(cloak.entity)) return field + ".entity";
    const host = hostKey(cloak.host);
    if (cloak.requestCount === 0) {
      if (!allowSocketAliases) return field + ".requestCount";
      socketHosts ??= cnameHostsForWebSocketsV3(arm.websockets, firstParty);
      if (!socketHosts.has(host)) return field + ".requestCount";
    }
    const target = hostKey(cloak.targetDomain);
    if (hosts.has(host) || !isTrackingCnameCloakV3(cloak, firstParty)) return field + ".host";
    hosts.add(host);
    if (!Array.isArray(cloak.cnameChain) || !cloak.cnameChain.some(hop =>
      typeof hop === "string" && hostKey(hop) === target
    )) return field + ".targetDomain";
    if (!matchingCatalog) continue;
    const expected = attributeDomainV3(cloak.targetDomain, {
      catalogDigest, shieldsMatched: cloak.shieldsMatched, registrableDomain: partyKey(cloak.targetDomain)
    });
    if (!expected || !sameIdentity(cloak.entity, { ...expected, confidence: "cname-uncloaked" })) {
      return field + ".entity";
    }
  }
  return null;
}

type RecordedServices = Pick<ScanArmV3["summary"], "distinctEntities" | "distinctParentOrgs" | "topEntities">;

function serviceSummaryIssue(
  reported: RecordedServices,
  rows: readonly ArmEntityWithOwnershipV3[],
  unclassified: UnclassifiedRedirects | undefined,
  maxRequests: number
): string | null {
  const expected = summarizeArmEntitiesV3(rows);
  const unknownRedirects = unclassified?.hosts.size ?? 0;
  const unknownRequests = unclassified?.requests.size ?? 0;
  // Redirect hosts are recorded, their attributions are not. A different
  // catalog can assign each such host to at most one additional service.
  for (const key of ["distinctEntities", "distinctParentOrgs"] as const) {
    if (!Number.isSafeInteger(reported[key]) || reported[key] < expected[key] ||
        reported[key] > expected[key] + unknownRedirects) return "summary." + key;
  }
  if (reported.distinctParentOrgs > reported.distinctEntities) return "summary.distinctParentOrgs";
  const top = reported.topEntities;
  if (top.length !== Math.min(MAX_TOP_ENTITIES, reported.distinctEntities)) return "summary.topEntities";
  const byName = new Map(rows.map(row => [row.entity, row]));
  const owners = new Set(rows.filter(row => row.identifiedParentOrg).map(row => row.parentOrg));
  const seen = new Set<string>();
  let extraRows = 0;
  let extraHosts = 0;
  for (const [i, item] of top.entries()) {
    const field = `summary.topEntities[${i}]`;
    const recorded = byName.get(item.entity);
    if (!validService(item) || seen.has(item.entity)) return field;
    seen.add(item.entity);
    // Only an independently verified socket-only service can have zero HTTP requests.
    const minimumRequests = recorded?.requests === 0 ? 0 : 1;
    if (!Number.isSafeInteger(item.requests) || item.requests < minimumRequests || item.requests > maxRequests ||
        !Number.isSafeInteger(item.domains) || item.domains < 1 ||
        (i && item.requests > top[i - 1].requests)) return field;
    // Entries tied on request count can sort differently across locales,
    // including when a tie straddles the top-15 cutoff.
    if (item.requests < (rows[i]?.requests ?? 0)) return field;
    if (!recorded) {
      if (++extraRows > reported.distinctEntities - rows.length ||
          item.domains > unknownRedirects || item.requests > unknownRequests) return field;
      extraHosts += item.domains;
      // Redirect attribution comes only from a curated match, never a list placeholder.
      owners.add(item.parentOrg);
      continue;
    }
    extraHosts += item.domains - recorded.domains;
    const overlap = unclassified && recorded.requestIds
      ? recorded.requestIds.filter(id => unclassified.requests.has(id)).length : 0;
    if (item.parentOrg !== recorded.parentOrg || item.category !== recorded.category ||
        item.domains < recorded.domains || item.domains > recorded.domains + unknownRedirects ||
        item.requests < recorded.requests || item.requests > recorded.requests + unknownRequests - overlap) return field;
  }
  // Each unnamed additional service also needs at least one redirect host.
  const hidden = reported.distinctEntities - rows.length - extraRows;
  if (extraHosts + hidden > unknownRedirects) return "summary.topEntities";
  if (reported.distinctParentOrgs < owners.size || reported.distinctParentOrgs > owners.size + hidden) {
    return "summary.distinctParentOrgs";
  }
  return null;
}

/** An older catalog may have identified a redirect differently. Retain
 * supported historical top rows, but never imply we know their request IDs. */
export function indexedServiceRowsV3(report: ScanReportV3): ArmEntityWithOwnershipV3[] {
  const { leadArm: arm, canonicalDomain, provenance } = report;
  const input = {
    network: arm.network, cnameCloaks: arm.cnameCloaks, firstPartyDomain: visitFirstPartyV3(arm, canonicalDomain),
    catalogDigest: provenance.engineVersions.entityCatalogDigest
  };
  if (hasEntityCatalogV3(input.catalogDigest) ||
      (!arm.cnameCloaks.length && !arm.network.some(req => req.redirectChain?.length)) ||
      serviceEvidenceIssueV3(report, arm)) {
    return extractAllArmEntitiesWithOwnershipV3(input);
  }
  const evidence = extractAllArmEntitiesWithOwnershipV3({
    ...input, unclassifiedRedirects: { hosts: new Set(), requests: new Set() }
  });
  const byName = new Map(evidence.map(row => [row.entity, row]));
  for (const row of arm.summary.topEntities) {
    const direct = byName.get(row.entity);
    if (!direct || direct.requests !== row.requests || direct.domains !== row.domains) {
      byName.set(row.entity, { ...publicEntityRowV3(row), identifiedParentOrg: direct?.identifiedParentOrg ?? true });
    }
  }
  return [...byName.values()];
}

/** Validate each visit before projection. Never reassign old redirects with today's catalog. */
export function serviceEvidenceIssueV3(report: ScanReportV3, arm: ScanArmV3): string | null {
  const catalogDigest = report.provenance.engineVersions.entityCatalogDigest;
  const matchingCatalog = hasEntityCatalogV3(catalogDigest);
  const firstPartyDomain = visitFirstPartyV3(arm, report.canonicalDomain);
  const invalid = attributionIssue(arm, catalogDigest, firstPartyDomain,
    !isPreV311ScannerVersionV3(report.provenance.scannerVersion));
  if (invalid) return invalid;
  const unclassifiedRedirects = matchingCatalog ? undefined : { hosts: new Set<string>(), requests: new Set<number>() };
  const legacy = isPreV37ScannerVersionV3(report.provenance.scannerVersion);
  let aliasMismatch = false;
  const input = { network: arm.network, cnameCloaks: arm.cnameCloaks, firstPartyDomain, catalogDigest, unclassifiedRedirects };
  const rows = extractAllArmEntitiesWithOwnershipV3({
    ...input, onAliasCount(cloak, count) { if (count !== cloak.requestCount) aliasMismatch = true; }
  });
  const issue = aliasMismatch ? "cnameCloaks.requestCount" :
    serviceSummaryIssue(arm.summary, rows, unclassifiedRedirects, arm.network.length);
  if (!issue || !legacy || !arm.cnameCloaks.length) return issue;
  // Both writers shipped under v3.6. Accept a complete replay of either
  // algorithm, never a mixture of them within a visit.
  const finalHops = new Map<string, number>();
  for (const req of arm.network) {
    if (req.thirdParty) continue;
    const host = hostKey(req.domain);
    finalHops.set(host, (finalHops.get(host) ?? 0) + 1);
  }
  if (arm.cnameCloaks.some(c => finalHops.get(hostKey(c.host)) !== c.requestCount)) return issue;
  const older = extractAllArmEntitiesWithOwnershipV3({ ...input, additiveAliases: true });
  const aliases = arm.cnameCloaks.reduce((n, c) => n + c.requestCount, 0);
  return serviceSummaryIssue(arm.summary, older, unclassifiedRedirects, arm.network.length + aliases);
}

/** Keep supported historical summaries intact, including tied top rows and
 * the former additive CNAME rule. Never copy an unsupported modern count. */
export function projectedServicesV3(
  report: ScanReportV3,
  arm: ScanArmV3,
  rows: readonly ArmEntityWithOwnershipV3[]
): RecordedServices {
  const derived = summarizeArmEntitiesV3(rows);
  const version = report.provenance.scannerVersion;
  if (isPreV34ScannerVersionV3(version)) {
    return {
      distinctEntities: arm.summary.distinctEntities,
      distinctParentOrgs: arm.network.length || arm.cnameCloaks.length
        ? derived.distinctParentOrgs : arm.summary.distinctParentOrgs,
      topEntities: arm.summary.topEntities
    };
  }
  if (!serviceSummaryIssue(arm.summary, rows, undefined, arm.network.length)) return arm.summary;
  const olderAliases = isPreV37ScannerVersionV3(version) && arm.cnameCloaks.length > 0;
  const newCatalog = !hasEntityCatalogV3(report.provenance.engineVersions.entityCatalogDigest);
  if ((olderAliases || newCatalog) && !serviceEvidenceIssueV3(report, arm)) return arm.summary;
  return derived;
}

/**
 * Shared client-side loader, filter, and vendor-footprint helpers for the
 * committed static `public/v3/corpus-snapshot.json` fallback.
 *
 * Used by `CorpusExplorerV3`, `DeepCorpusSection`, and `CatalogExplorerV3` so
 * all v3 static surfaces share one fetch cache and one deterministic filter/sort
 * implementation.
 */

import { fetchJsonWithPolicy, MAX_DIRECTORY_JSON_BYTES } from "../client-fetch-policy";
import { corpusVendorNamesV3 } from "./corpus-vendor";
import {
  hasCurrentDerivedCountsV3,
  hasCurrentTypingCountsV3,
  type CorpusOverviewStatsV3,
  type EntityFootprintResultV3,
  type IndexedReportRowV3
} from "./schema";

export type StaticVendorSiteStatV3 = {
  domain: string;
  requests: number;
  requestIds?: number[];
  matchedEntities?: string[];
  domains: number;
  category?: string;
};

export type StaticCorpusSnapshotV3 = {
  schemaVersion: 1;
  generatedAt: string;
  stats: CorpusOverviewStatsV3;
  items: IndexedReportRowV3[];
  entityDomains?: Record<string, string[]>;
  parentOrgDomains?: Record<string, string[]>;
  entitySiteStats?: Record<string, StaticVendorSiteStatV3[]>;
  parentOrgSiteStats?: Record<string, StaticVendorSiteStatV3[]>;
};

export type CorpusSnapshotFilterStateV3 = {
  q: string;
  entity: string;
  parentOrg: string;
  sort: string;
  hasKeystrokes: boolean;
  hasCname: boolean;
  hasSgtm: boolean;
  hasFp: boolean;
};

const snapshotCacheByUrl = new Map<string, Promise<StaticCorpusSnapshotV3 | null>>();

/**
 * Older snapshots may omit partial analytics or CNAME counts. Use the full
 * index before filtering or pagination. Never infer results from a subset.
 */
export function staticCorpusStatsV3({ stats, items }: Pick<StaticCorpusSnapshotV3, "stats" | "items">): CorpusOverviewStatsV3 {
  const needAnalytics = stats.partialNetworkSitesWithCurrentCounts === undefined &&
    stats.sitesWithFirstPartyAnalyticsOnPartialVisits === undefined;
  const needCname = stats.measuredCnameSites !== undefined && stats.partialCnameSites === undefined &&
    stats.sitesWithCnameCloaksOnPartialVisits === undefined;
  if ((!needAnalytics && !needCname) ||
      stats.knownNetworkStatusSites === undefined || stats.derivedCountsCurrentSites === undefined ||
      items.length !== stats.distinctSites ||
      items.some((row) => !row?.canonicalDomain) ||
      new Set(items.map((row) => row.canonicalDomain)).size !== items.length ||
      items.filter((row) => row.networkProbeStatus != null).length !== stats.knownNetworkStatusSites) return stats;

  const loaded = items.filter(row => row.loadOutcome === "ok" && hasCurrentDerivedCountsV3(row));
  let result = stats;
  if (needAnalytics) {
    const partial = loaded.filter(row => row.networkProbeStatus === "partial");
    if (partial.every(row => Number.isSafeInteger(row.serverSideTaggingEndpoints) && row.serverSideTaggingEndpoints >= 0)) {
      result = {
        ...result,
        partialNetworkSitesWithCurrentCounts: partial.length,
        sitesWithFirstPartyAnalyticsOnPartialVisits: partial.filter(row => row.serverSideTaggingEndpoints > 0).length
      };
    }
  }
  if (needCname) {
    const measured = loaded.filter(row =>
      (row.networkProbeStatus === "complete" || row.networkProbeStatus === "partial") &&
      (row.cnameProbeStatus === "complete" || row.cnameProbeStatus === "partial")
    );
    const complete = measured.filter(row => row.networkProbeStatus === "complete" && row.cnameProbeStatus === "complete");
    if (complete.length === stats.measuredCnameSites &&
        complete.filter(row => row.cnameCloaksCount > 0).length === stats.sitesWithCnameCloaks &&
        measured.every(row => Number.isSafeInteger(row.cnameCloaksCount) && row.cnameCloaksCount >= 0)) {
      result = {
        ...result,
        partialCnameSites: measured.length - complete.length,
        sitesWithCnameCloaksOnPartialVisits: measured.filter(row => row.cnameCloaksCount > 0).length - stats.sitesWithCnameCloaks
      };
    }
  }
  return result;
}

export function loadStaticCorpusSnapshotV3(basePath = ""): Promise<StaticCorpusSnapshotV3 | null> {
  const url = `${basePath}/v3/corpus-snapshot.json`;
  let cached = snapshotCacheByUrl.get(url);
  if (!cached) {
    // A failed fetch or a non-ok answer is transient: drop it from the cache
    // so a later call retries. A served answer that fails the shape check
    // stays cached, since refetching it gives the same answer.
    const forget = (): null => {
      if (snapshotCacheByUrl.get(url) === pending) snapshotCacheByUrl.delete(url);
      return null;
    };
    const pending: Promise<StaticCorpusSnapshotV3 | null> = fetchJsonWithPolicy(
      url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
      { label: "Published scan index", maxBytes: MAX_DIRECTORY_JSON_BYTES }
    )
      .then((payload) => {
        const parsed = payload as Partial<StaticCorpusSnapshotV3>;
        if (parsed?.schemaVersion !== 1 || !parsed.stats || !Array.isArray(parsed.items)) return null;
        const snapshot = parsed as StaticCorpusSnapshotV3;
        return { ...snapshot, stats: staticCorpusStatsV3(snapshot) };
      })
      .catch(forget);
    cached = pending;
    snapshotCacheByUrl.set(url, cached);
  }
  return cached;
}

// Mirror the public corpus route's input limits and the live index's hostname
// search without importing the server-only SQLite implementation into the client.
function searchDomain(value: string): string {
  const query = value.trim().slice(0, 128).trimEnd().toLowerCase();
  if (/^https?:\/\//.test(query)) {
    try {
      return new URL(query).hostname.replace(/^www\./, "");
    } catch {
      // Incomplete URLs are still literal search terms while the user types.
    }
  }
  return query.replace(/^www\./, "");
}

function matchingDomains(index: Record<string, string[]> | undefined, terms: string[]): Set<string> | null {
  const keys = terms.map((term) => term.toLowerCase()).filter(Boolean);
  if (!keys.length) return null;
  return new Set(Object.entries(index ?? {}).flatMap(([name, domains]) => keys.includes(name.toLowerCase()) ? domains : []));
}

export function filterStaticCorpusSnapshotV3(
  snapshot: StaticCorpusSnapshotV3,
  filters: CorpusSnapshotFilterStateV3
): IndexedReportRowV3[] {
  const qNorm = searchDomain(filters.q);
  const entitySet = matchingDomains(snapshot.entityDomains, corpusVendorNamesV3(filters.entity.trim().slice(0, 128)));
  const parentSet = matchingDomains(snapshot.parentOrgDomains, [filters.parentOrg.trim().slice(0, 128)]);

  const matched = snapshot.items.filter((row) => {
    if (qNorm && !row.canonicalDomain.toLowerCase().includes(qNorm) && !row.finalUrl?.toLowerCase().includes(qNorm)) {
      return false;
    }
    if (entitySet && !entitySet.has(row.canonicalDomain)) return false;
    if (parentSet && !parentSet.has(row.canonicalDomain)) return false;
    if (filters.hasKeystrokes && (!hasCurrentTypingCountsV3(row) || row.keystrokeLeaksCount <= 0)) return false;
    if (filters.hasCname && (!hasCurrentDerivedCountsV3(row) || row.cnameCloaksCount <= 0)) return false;
    if (filters.hasSgtm && (!hasCurrentDerivedCountsV3(row) || row.serverSideTaggingEndpoints <= 0)) return false;
    if (filters.hasFp && (!hasCurrentDerivedCountsV3(row) || row.fingerprintKindsCount <= 0)) return false;
    return true;
  });

  const tracking = (row: IndexedReportRowV3) => hasCurrentDerivedCountsV3(row) ? row.trackingRequests : -1;
  return matched.sort((a, b) => {
    const newest = b.scannedAt.localeCompare(a.scannedAt);
    if (filters.sort === "third-parties") return b.thirdPartyDomains - a.thirdPartyDomains || newest;
    if (filters.sort === "tracking-requests") return tracking(b) - tracking(a) || newest;
    if (filters.sort === "cookies") return b.cookiesTotal - a.cookiesTotal || newest;
    return newest || b.reportId.localeCompare(a.reportId);
  });
}

export function buildVendorFootprintFromSnapshotV3(
  snapshot: StaticCorpusSnapshotV3,
  vendorName: string,
  parentByEntity: ReadonlyMap<string, string> = new Map()
): EntityFootprintResultV3 {
  const target = vendorName.trim().toLowerCase();
  const byDomain = new Map(snapshot.items.map((row) => [row.canonicalDomain, row]));
  const statByDomain = new Map<string, Omit<StaticVendorSiteStatV3, "domain">>();

  for (const source of [snapshot.entitySiteStats, snapshot.parentOrgSiteStats]) {
    if (!source) continue;
    for (const [k, entries] of Object.entries(source)) {
      if (k.toLowerCase() !== target) continue;
      for (const entry of entries) {
        const cur = statByDomain.get(entry.domain);
        // Names can identify both a vendor and a parent (e.g. Criteo).
        // Combine the actual request rows, scoped to this site's report.
        const ids = entry.requestIds;
        const requestIds = Array.isArray(ids) && ids.every(Number.isSafeInteger) &&
          new Set(ids).size === entry.requests && (!cur || cur.requestIds)
          ? [...new Set([...(cur?.requestIds ?? []), ...ids])].sort((a, b) => a - b)
          : undefined;
        statByDomain.set(entry.domain, {
          requests: requestIds?.length ?? Math.max(0, cur?.requests ?? 0, entry.requests),
          requestIds,
          domains: Math.max(1, cur?.domains ?? 0, entry.domains),
          category: entry.category ?? cur?.category ?? "tracked"
        });
      }
    }
  }

  if (statByDomain.size === 0) {
    const domainSet = new Set<string>();
    for (const [k, domains] of Object.entries(snapshot.entityDomains ?? {})) {
      if (k.toLowerCase() === target) {
        for (const d of domains) domainSet.add(d);
      }
    }
    for (const [k, domains] of Object.entries(snapshot.parentOrgDomains ?? {})) {
      if (k.toLowerCase() === target) {
        for (const d of domains) domainSet.add(d);
      }
    }
    for (const domain of domainSet) {
      statByDomain.set(domain, { requests: 0, domains: 1, category: "tracked" });
    }
  }

  // This publication predates explicit child lists in the snapshot.
  // Its recorded catalog (f4d55db5) grouped Teads under Outbrain. Confirm
  // that the archived request rows match before attributing a service.
  const priorLabel = snapshot.generatedAt === "2026-12-19T09:44:28.131Z" &&
    snapshot.items.some(row => row.reportId === "20261219-18e1cc3a27744a304fd572d3a127551e");
  const recordedParent = (name: string) => priorLabel && name === "teads" ? "outbrain" : parentByEntity.get(name);
  // A parent lookup can include services with a different name. Only
  // identify a child when the saved service's own request rows agree.
  const candidates = Object.entries(snapshot.entitySiteStats ?? {}).filter(([name]) =>
    name.toLowerCase() === target || recordedParent(name.toLowerCase()) === target);
  const parentRows = new Map(Object.entries(snapshot.parentOrgSiteStats ?? {})
    .flatMap(([name, entries]) => name.toLowerCase() === target ? entries.map(row => [row.domain, row] as const) : []));
  const sites = [...statByDomain.entries()]
    .map(([domain, stat]) => {
      const row = byDomain.get(domain);
      if (!row) return null;
      const ids = new Set(stat.requestIds);
      const covered = new Set<number>();
      const parent = parentRows.get(domain);
      const parentMatch = Boolean(parent);
      const names = (parent?.matchedEntities ? Object.entries(snapshot.entitySiteStats ?? {}).filter(([name]) =>
        name.toLowerCase() === target || parent.matchedEntities?.includes(name)) : candidates).flatMap(([name, entries]) => {
        const matched = entries.find(e => e.domain === domain);
        if (!parentMatch && name.toLowerCase() === target && matched && !stat.requestIds) return [name];
        if (!matched?.requestIds?.length || !matched.requestIds.every(id => ids.has(id))) return [];
        for (const id of matched.requestIds) covered.add(id);
        return [name];
      }).sort();
      return {
        ...(names.length && (!parentMatch || covered.size === stat.requests) ? { matchedEntities: names } : {}),
        canonicalDomain: row.canonicalDomain,
        reportId: row.reportId,
        scannedAt: row.scannedAt,
        category: stat.category ?? "tracked",
        requestCount: stat.requests,
        ...(stat.requestIds ? { requestIds: stat.requestIds } : { requestCountApproximate: true }),
        domainCount: stat.domains
      };
    })
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.requestCount - a.requestCount || a.canonicalDomain.localeCompare(b.canonicalDomain));

  const corpusSites = snapshot.items.length;
  return {
    name: vendorName.trim(),
    incompleteNetworkSites: snapshot.items.filter(row => row.networkProbeStatus !== "complete").length,
    totalSites: sites.length,
    corpusSites,
    ...(snapshot.items.some(row => row.canonicalDomain === "example.com") && { includesExampleControl: true }),
    prevalencePct: corpusSites > 0 ? Math.min(100, Math.round((sites.length / corpusSites) * 1000) / 10) : 0,
    sites
  };
}

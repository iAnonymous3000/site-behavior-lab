import type { EntityFootprintResultV3 } from "./schema";

type Site = EntityFootprintResultV3["sites"][number];

function coveredByParent(name: string, selected: Set<string>, parentByEntity: ReadonlyMap<string, string>) {
  const entity = name.toLowerCase();
  const parent = parentByEntity.get(entity);
  return parent && parent !== entity && selected.has(parent);
}

function distinctRequests(rows: Map<string, Site>): number | null {
  const ids = new Set<number>();
  for (const site of rows.values()) {
    // Even one parent total from a previous API can double-count its
    // children. Show affected sites while exact row evidence is missing.
    if (site.requestCountApproximate || !Array.isArray(site.requestIds) ||
        !site.requestIds.every(Number.isSafeInteger) || new Set(site.requestIds).size !== site.requestCount) return null;
    for (const id of site.requestIds) ids.add(id);
  }
  return ids.size;
}

/** A changing live corpus can give incompatible answers even before a fallback is needed. */
export function catalogImpactV3(
  footprints: ReadonlyMap<string, EntityFootprintResultV3>,
  parentByEntity: ReadonlyMap<string, string>
) {
  const corpusSites = footprints.values().next().value?.corpusSites ?? 0;
  const includesExampleControl = footprints.values().next().value?.includesExampleControl === true;
  const selected = new Set([...footprints.keys()].map((name) => name.toLowerCase()));
  const byDomain = new Map<string, { reportId: string; rows: Map<string, Site> }>();
  const effective: EntityFootprintResultV3[] = [];
  for (const [vendor, fp] of footprints) {
    if (fp?.name !== vendor || !Number.isSafeInteger(corpusSites) || fp.corpusSites !== corpusSites ||
        (fp.includesExampleControl === true) !== includesExampleControl ||
        !Number.isSafeInteger(fp.totalSites) || fp.totalSites > corpusSites || !Array.isArray(fp.sites) ||
        fp.totalSites < fp.sites.length) return null;
    if (!coveredByParent(vendor, selected, parentByEntity)) effective.push(fp);
    for (const site of fp.sites) {
      if (typeof site?.canonicalDomain !== "string" || !site.canonicalDomain ||
          typeof site.reportId !== "string" || !site.reportId ||
          !Number.isSafeInteger(site.requestCount) || site.requestCount < 0) return null;
      const match = byDomain.get(site.canonicalDomain) ?? { reportId: site.reportId, rows: new Map<string, Site>() };
      if (match.reportId !== site.reportId || match.rows.has(vendor)) return null;
      match.rows.set(vendor, site);
      byDomain.set(site.canonicalDomain, match);
    }
  }
  if (byDomain.size > corpusSites) return null;

  const impactedSites = [...byDomain].map(([domain, { reportId, rows }]) => ({
    domain,
    reportId,
    requests: distinctRequests(rows),
    vendors: [...rows].map(([query, site]) => {
      const names = site.matchedEntities;
      if (!Array.isArray(names) || !names.length || !names.every(n => typeof n === "string" && n.trim())) {
        return query;
      }
      return names.length === 1 && names[0].toLowerCase() === query.toLowerCase()
        ? names[0] : query + " group (" + names.join(", ") + ")";
    })
  })).sort((a, b) => (b.requests ?? -1) - (a.requests ?? -1) || a.domain.localeCompare(b.domain));
  const hasTruncatedDetail = effective.some((fp) => fp.totalSites > fp.sites.length);
  const impactedSiteCount = Math.max(impactedSites.length, ...effective.map((fp) => fp.totalSites));
  const totalRequests = impactedSites.reduce<number | null>(
    (sum, site) => sum === null || site.requests === null ? null : sum + site.requests,
    0
  );
  return {
    corpusSites,
    ...(includesExampleControl && { includesExampleControl }),
    incompleteNetworkSites: effective[0]?.incompleteNetworkSites,
    impactedSites,
    impactedSiteCount,
    isExactSiteCount: !hasTruncatedDetail || effective.length === 1,
    hasTruncatedDetail,
    pct: corpusSites > 0 ? Math.round((impactedSiteCount / corpusSites) * 1000) / 10 : 0,
    totalRequests
  };
}

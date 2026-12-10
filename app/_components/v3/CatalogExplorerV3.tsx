"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { resolveV3ApiUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import {
  buildVendorFootprintFromSnapshotV3,
  loadStaticCorpusSnapshotV3
} from "@/lib/v3/corpus-snapshot-client";
import type { CatalogVendorEntryV3 } from "@/lib/v3/dev-mode";
import type {
  EntityFootprintResultV3,
  EntityRegionV3,
  ServiceCategoryV3
} from "@/lib/v3/schema";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

export function CatalogExplorerV3({
  entries,
  parentOrgs,
  totalDomains,
  initialEntity,
  embedded = false
}: {
  entries: CatalogVendorEntryV3[];
  parentOrgs: { parentOrg: string; entityCount: number; regions: EntityRegionV3[] }[];
  totalDomains: number;
  initialEntity?: string;
  embedded?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [region, setRegion] = useState<EntityRegionV3 | "ALL">("ALL");
  const [category, setCategory] = useState<ServiceCategoryV3 | "ALL">("ALL");

  // Reverse vendor lookup + multi-vendor block impact simulator
  const [selectedVendors, setSelectedVendors] = useState<string[]>(initialEntity ? [initialEntity] : []);
  const [footprints, setFootprints] = useState<Record<string, EntityFootprintResultV3>>({});
  const [failedVendors, setFailedVendors] = useState<string[]>([]);
  const [retryNonce, setRetryNonce] = useState(0);
  const [loadingVendor, setLoadingVendor] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const requestGenRef = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const entityParam = new URLSearchParams(window.location.search).get("entity")?.trim();
    if (entityParam) {
      setSelectedVendors((prev) => (prev.includes(entityParam) ? prev : [...prev, entityParam]));
    }
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (region !== "ALL" && e.region !== region) return false;
      if (category !== "ALL" && e.category !== category) return false;
      if (!q) return true;
      return (
        e.entity.toLowerCase().includes(q) ||
        e.parentOrg.toLowerCase().includes(q) ||
        e.domains.some((d) => d.includes(q))
      );
    });
  }, [entries, search, region, category]);

  useEffect(() => {
    const gen = ++requestGenRef.current;
    const missing = selectedVendors.filter(
      (v) => !(v in footprints) && !failedVendors.includes(v)
    );
    if (missing.length === 0) {
      setLoadingVendor(false);
      if (selectedVendors.every((v) => v in footprints)) {
        setLookupError(null);
      }
      return;
    }

    const controller = new AbortController();
    async function fetchMissing() {
      setLoadingVendor(true);
      setLookupError(null);
      try {
        const fetched = await Promise.all(
          missing.map(async (name) => {
            try {
              const resp = await fetch(
                resolveV3ApiUrl(`/api/v3/corpus?footprint=${encodeURIComponent(name)}`, LIVE_SCAN_API_BASE),
                { signal: controller.signal }
              );
              if (resp.ok) {
                const data = (await resp.json()) as { footprint?: EntityFootprintResultV3 };
                if (data.footprint) return { name, footprint: data.footprint };
              }
            } catch (err) {
              if (err instanceof DOMException && err.name === "AbortError") throw err;
            }
            const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
            return fallback
              ? { name, footprint: buildVendorFootprintFromSnapshotV3(fallback, name) }
              : { name, footprint: null };
          })
        );
        if (requestGenRef.current !== gen) return;
        const additions = fetched.filter(
          (item): item is { name: string; footprint: EntityFootprintResultV3 } => item.footprint !== null
        );
        const failed = fetched.filter((item) => item.footprint === null).map((item) => item.name);
        if (additions.length > 0) {
          setFootprints((prev) => {
            const next = { ...prev };
            for (const item of additions) next[item.name] = item.footprint;
            return next;
          });
        }
        if (failed.length > 0) {
          setFailedVendors((prev) => [...new Set([...prev, ...failed])]);
          setLookupError("Live corpus lookup is currently unavailable.");
        } else {
          setLookupError(null);
        }
      } catch (err) {
        if (requestGenRef.current === gen && !(err instanceof DOMException && err.name === "AbortError")) {
          setFailedVendors((prev) => [...new Set([...prev, ...missing])]);
          setLookupError(err instanceof Error ? err.message : "Live corpus lookup is unavailable.");
        }
      } finally {
        if (requestGenRef.current === gen) setLoadingVendor(false);
      }
    }
    void fetchMissing();
    return () => {
      controller.abort();
    };
  }, [selectedVendors, footprints, failedVendors, retryNonce]);

  const hasPendingVendor = selectedVendors.some(
    (v) => !(v in footprints) && !failedVendors.includes(v)
  );
  const isResolvingVendor = loadingVendor || hasPendingVendor;

  function toggleVendor(name: string) {
    setFailedVendors((prev) => prev.filter((x) => x !== name));
    setSelectedVendors((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  }

  function clearSelection() {
    setSelectedVendors([]);
    setFailedVendors([]);
    setLookupError(null);
  }

  function retryLookup() {
    setFailedVendors([]);
    setLookupError(null);
    setRetryNonce((n) => n + 1);
  }

  const entityParentByLower = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) {
      map.set(entry.entity.toLowerCase(), entry.parentOrg.toLowerCase());
    }
    return map;
  }, [entries]);

  // Union of sites impacted if every selected vendor/parent org were blocked.
  // When both a corporate parent and one of its child entities are selected,
  // avoid double-counting the child's requests already included in the parent.
  const simulation = useMemo(() => {
    const selectedByLower = new Map<string, string>();
    for (const v of selectedVendors) {
      selectedByLower.set(v.toLowerCase(), v);
    }

    const siteMap = new Map<string, { reportId: string; requests: number; vendors: string[] }>();
    let corpusSites = 0;
    const effectiveFootprints: EntityFootprintResultV3[] = [];
    for (const v of selectedVendors) {
      const fp = footprints[v];
      if (!fp) continue;
      corpusSites = Math.max(corpusSites, fp.corpusSites);
      const vLower = v.toLowerCase();
      const parentLower = entityParentByLower.get(vLower);
      const selectedParentName =
        parentLower && parentLower !== vLower ? selectedByLower.get(parentLower) : undefined;
      const subsumedByParent = Boolean(selectedParentName && footprints[selectedParentName]);
      if (!subsumedByParent) {
        effectiveFootprints.push(fp);
      }
      for (const s of fp.sites) {
        const cur = siteMap.get(s.canonicalDomain) ?? { reportId: s.reportId, requests: 0, vendors: [] };
        if (!subsumedByParent) {
          cur.requests += s.requestCount;
        }
        if (!cur.vendors.includes(v)) cur.vendors.push(v);
        siteMap.set(s.canonicalDomain, cur);
      }
    }
    const impactedSites = [...siteMap.entries()]
      .map(([domain, info]) => ({ domain, ...info }))
      .sort((a, b) => b.requests - a.requests || a.domain.localeCompare(b.domain));
    const hasTruncatedDetail = effectiveFootprints.some((fp) => fp.totalSites > fp.sites.length);
    const isExactSiteCount = !hasTruncatedDetail || effectiveFootprints.length === 1;
    const impactedSiteCount =
      effectiveFootprints.length === 1
        ? Math.max(impactedSites.length, effectiveFootprints[0].totalSites)
        : Math.max(impactedSites.length, ...effectiveFootprints.map((fp) => fp.totalSites), 0);
    const pct = corpusSites > 0 ? Math.round((impactedSiteCount / corpusSites) * 1000) / 10 : 0;
    const totalRequestsPrevented = impactedSites.reduce((sum, s) => sum + s.requests, 0);
    return {
      corpusSites,
      impactedSites,
      impactedSiteCount,
      isExactSiteCount,
      hasTruncatedDetail,
      pct,
      totalRequestsPrevented
    };
  }, [selectedVendors, footprints, entityParentByLower]);

  const SubHeading = embedded ? "h3" : "h2";

  return (
    <section
      className={embedded ? styles.section : styles.panel}
      id="vendor-simulator"
      aria-labelledby="vendor-simulator-heading"
    >
      <p className={styles.eyebrow}>Global corporate ownership &amp; footprint simulator</p>
      {embedded ? (
        <h2 id="vendor-simulator-heading" className={styles.sectionTitle}>
          Corporate ownership &amp; block-impact simulator
        </h2>
      ) : (
        <h1 id="vendor-simulator-heading" className={styles.title}>
          Corporate ownership &amp; block-impact simulator
        </h1>
      )}
      <p className={styles.subtitle}>
        {entries.length} global entities · {parentOrgs.length} parent organizations · {totalDomains} tracking domains
        across US, EU, UK, APAC, CN, RU, and LATAM. Select any corporate parent or vendor below to run a reverse
        lookup across the indexed corpus and simulate blocking its footprint.
      </p>

      <div className={styles.chipsRow} role="group" aria-label="Filter by major parent organization">
        {parentOrgs.slice(0, 12).map((p) => (
          <button
            key={p.parentOrg}
            type="button"
            className={`${styles.btn} ${selectedVendors.includes(p.parentOrg) ? styles.btnActive : ""}`}
            aria-pressed={selectedVendors.includes(p.parentOrg)}
            onClick={() => toggleVendor(p.parentOrg)}
          >
            {p.parentOrg} ({p.entityCount})
          </button>
        ))}
      </div>

      {/* Reverse Vendor Lookup & Impact Simulator */}
      {selectedVendors.length > 0 && (
        <div className={styles.calloutBand}>
          <div className={styles.heroHeader}>
            <div>
              <SubHeading className={styles.subHeading} style={{ marginTop: 0 }}>
                Block impact simulation: {selectedVendors.join(" + ")}
              </SubHeading>
              <p className={styles.subtitle} style={{ marginTop: 4 }}>
                {isResolvingVendor
                  ? "Querying corpus footprint…"
                  : lookupError
                    ? lookupError
                    : `Observed on ${simulation.isExactSiteCount ? "" : "at least "}${simulation.impactedSiteCount} of ${simulation.corpusSites} indexed sites (${simulation.isExactSiteCount ? "" : "at least "}${simulation.pct}%)${
                        simulation.totalRequestsPrevented > 0
                          ? simulation.hasTruncatedDetail
                            ? `, accounting for at least ${simulation.totalRequestsPrevented.toLocaleString()} baseline requests across the top ${simulation.impactedSites.length} sites shown`
                            : `, accounting for ${simulation.totalRequestsPrevented.toLocaleString()} baseline requests across the indexed corpus`
                          : ""
                      }.`}
              </p>
            </div>
            <div className={styles.actionsRow}>
              {lookupError && !isResolvingVendor && (
                <button type="button" className={styles.btn} onClick={retryLookup}>
                  Retry lookup
                </button>
              )}
              <button type="button" className={styles.btn} onClick={clearSelection}>
                Clear selection
              </button>
            </div>
          </div>

          {simulation.impactedSites.length > 0 ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Matched vendors / parents</th>
                    <th className={styles.num}>Observed requests</th>
                    <th>Report</th>
                  </tr>
                </thead>
                <tbody>
                  {simulation.impactedSites.map((s) => (
                    <tr key={s.domain}>
                      <td className={styles.mono}>{s.domain}</td>
                      <td>{s.vendors.join(", ")}</td>
                      <td className={styles.num}>{s.requests > 0 ? s.requests.toLocaleString() : "-"}</td>
                      <td>
                        <a
                          href={resolveV3DynamicPageUrl(`/v3/reports/${s.reportId}`, V3_LOCATION)}
                          className={styles.link}
                        >
                          Inspect report
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            !isResolvingVendor && !lookupError && (
              <div className={styles.emptyState}>
                No indexed sites currently contact {selectedVendors.join(", ")}.
              </div>
            )
          )}
        </div>
      )}

      {/* Searchable 180+ Entity Directory */}
      <div className={styles.calloutBand}>
        <SubHeading className={styles.subHeading} style={{ marginTop: 0 }}>
          Global entity &amp; parent-company register ({filtered.length} matching entities)
        </SubHeading>
        <div className={styles.formGrid}>
          <label className={styles.fieldLabel}>
            Search entity, parent org, or domain
            <input
              className={styles.input}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. Criteo, Yandex, Baidu, doubleclick…"
            />
          </label>
          <label className={styles.fieldLabel}>
            Region
            <select
              className={styles.select}
              value={region}
              onChange={(e) => setRegion(e.target.value as EntityRegionV3 | "ALL")}
            >
              <option value="ALL">All regions</option>
              <option value="US">US</option>
              <option value="EU">EU</option>
              <option value="UK">UK</option>
              <option value="APAC">APAC</option>
              <option value="CN">CN</option>
              <option value="RU">RU</option>
              <option value="LATAM">LATAM</option>
              <option value="GLOBAL">GLOBAL</option>
            </select>
          </label>
          <label className={styles.fieldLabel}>
            Category
            <select
              className={styles.select}
              value={category}
              onChange={(e) => setCategory(e.target.value as ServiceCategoryV3 | "ALL")}
            >
              <option value="ALL">All categories</option>
              <option value="advertising">Advertising</option>
              <option value="analytics">Analytics</option>
              <option value="session-replay">Session Replay</option>
              <option value="cdp">CDP</option>
              <option value="consent-platform">Consent Platform</option>
              <option value="tag-manager">Tag Manager</option>
              <option value="identity-broker">Identity Broker</option>
              <option value="server-side-tagging">Server-Side Tagging</option>
              <option value="marketing-automation">Marketing Automation</option>
              <option value="social-widget">Social Widget</option>
              <option value="anti-bot">Anti-Bot</option>
              <option value="error-monitoring">Error Monitoring</option>
              <option value="cdn-infra">CDN / Infra</option>
            </select>
          </label>
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Entity</th>
                <th>Parent org</th>
                <th>Category</th>
                <th>Region</th>
                <th>Known domains</th>
                <th>Footprint</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, 60).map((item) => {
                const active = selectedVendors.includes(item.entity);
                return (
                  <tr key={item.entity}>
                    <td>
                      <strong>{item.entity}</strong>
                    </td>
                    <td>{item.parentOrg}</td>
                    <td className={styles.mono}>{item.category}</td>
                    <td className={styles.mono}>{item.region}</td>
                    <td className={styles.mono}>{item.domains.slice(0, 5).join(", ")}</td>
                    <td>
                      <button
                        type="button"
                        className={`${styles.btn} ${active ? styles.btnActive : ""}`}
                        aria-pressed={active}
                        onClick={() => toggleVendor(item.entity)}
                      >
                        {active ? "Selected" : "Simulate"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filtered.length > 60 && (
            <p className={styles.subtitle}>
              Showing the first 60 of {filtered.length} matching entities. Narrow the search, region, or category above
              to inspect others.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

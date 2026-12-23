"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { fetchJsonWithPolicy, MAX_DIRECTORY_JSON_BYTES } from "@/lib/client-fetch-policy";
import { catalogImpactV3 } from "@/lib/v3/catalog-impact";
import { publishedReportLink, resolveV3ApiUrl } from "@/lib/v3/client-urls";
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

function describeImpact(simulation: NonNullable<ReturnType<typeof catalogImpactV3>>) {
  const { impactedSiteCount, corpusSites, pct, totalRequests, hasTruncatedDetail, impactedSites } = simulation;
  if (!corpusSites) return "No indexed baseline visits are available.";
  if (!impactedSiteCount) {
    const gaps = simulation.incompleteNetworkSites;
    const note = gaps && gaps > 0 && gaps <= corpusSites
      ? ` ${gaps} baseline ${gaps === 1 ? "visit lacks" : "visits lack"} a complete network log.` : "";
    return `No vendor or parent matches in baseline visits to ${corpusSites} indexed ${corpusSites === 1 ? "site" : "sites"}.` + note +
      " Incomplete visits can miss services. A missing match cannot establish absence.";
  }
  const qualifier = simulation.isExactSiteCount ? "" : "at least ";
  const sites = `Observed on ${qualifier}${impactedSiteCount} of ${corpusSites} indexed sites (${qualifier}${pct}%)`;
  if (totalRequests === null) return `${sites}. Unique request totals are unavailable for this selection.`;
  if (totalRequests === 0) return `${sites} in baseline visits.`;
  const requests = `${totalRequests.toLocaleString("en-US")} baseline requests`;
  return hasTruncatedDetail
    ? `${sites}, accounting for at least ${requests} across the top ${impactedSites.length} sites shown.`
    : `${sites}, accounting for ${requests} across the indexed corpus.`;
}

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
  const [showAll, setShowAll] = useState(false);
  const [region, setRegion] = useState<EntityRegionV3 | "ALL">("ALL");
  const [category, setCategory] = useState<ServiceCategoryV3 | "ALL">("ALL");

  // Reverse vendor lookup + multi-vendor block impact simulator
  const [selectedVendors, setSelectedVendors] = useState<string[]>(initialEntity ? [initialEntity] : []);
  const liveCache = useRef(new Map<string, EntityFootprintResultV3>());
  const [lookup, setLookup] = useState<{
    selection: string[];
    simulation: ReturnType<typeof catalogImpactV3>;
    fromSnapshot: boolean;
  } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const entityParentByLower = useMemo(
    () => new Map(entries.map((e) => [e.entity.toLowerCase(), e.parentOrg.toLowerCase()])),
    [entries]
  );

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
    if (selectedVendors.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function lookupSelection() {
      const live = liveCache.current;
      // A subset can reuse the same lookup. Adding a vendor requires a
      // fresh batch even when the number of indexed sites has not changed.
      const sameBatch = selectedVendors.every(name => live.has(name));
      const results = await Promise.all(selectedVendors.map(async (name) => {
        const cached = sameBatch ? live.get(name) : undefined;
        if (cached) return cached;
        try {
          const data = await fetchJsonWithPolicy(
            resolveV3ApiUrl(`/api/v3/corpus?footprint=${encodeURIComponent(name)}`, LIVE_SCAN_API_BASE),
            { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
            { label: "Vendor footprint", maxBytes: MAX_DIRECTORY_JSON_BYTES }
          ) as { ok?: boolean; footprint?: EntityFootprintResultV3 };
          if (data?.ok !== false && data?.footprint?.name === name) return data.footprint;
        } catch {
          // Aborted selections are discarded before updating the cache or loading a snapshot.
        }
        return null;
      }));
      if (signal.aborted) return;

      const footprints = new Map<string, EntityFootprintResultV3>();
      results.forEach((fp, i) => {
        if (fp) footprints.set(selectedVendors[i], fp);
      });
      if (!sameBatch) liveCache.current = footprints;
      if (footprints.size === selectedVendors.length) {
        const simulation = catalogImpactV3(footprints, entityParentByLower);
        if (simulation) {
          setLookup({ selection: selectedVendors, simulation, fromSnapshot: false });
          return;
        }
        // Different live revisions must be fetched again on retry.
        liveCache.current = new Map();
      }

      // A snapshot can contain entirely different sites. Rebuild every
      // selected vendor against the same snapshot, including live cache hits.
      const snapshot = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
      if (signal.aborted) return;
      const simulation = snapshot && catalogImpactV3(
        new Map(selectedVendors.map((name) => [name, buildVendorFootprintFromSnapshotV3(snapshot, name, entityParentByLower)])),
        entityParentByLower
      );
      setLookup({ selection: selectedVendors, simulation, fromSnapshot: true });
    }
    void lookupSelection().catch(() => {
      if (!signal.aborted) setLookup({ selection: selectedVendors, simulation: null, fromSnapshot: false });
    });
    return () => controller.abort();
  }, [selectedVendors, entityParentByLower, retryNonce]);

  const isResolvingVendor = lookup?.selection !== selectedVendors;
  const simulation = isResolvingVendor ? null : lookup?.simulation;

  function toggleVendor(name: string) {
    setSelectedVendors((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  }

  function retryLookup() {
    setLookup(null);
    setRetryNonce((n) => n + 1);
  }

  const SubHeading = embedded ? "h3" : "h2";

  return (
    <section
      className={embedded ? styles.section : styles.panel}
      id="vendor-simulator"
      aria-labelledby="vendor-simulator-heading"
    >
      <p className={styles.eyebrow}>Live scanner</p>
      {embedded ? (
        <h2 id="vendor-simulator-heading" className={styles.sectionTitle}>
          V3 service catalog and footprint estimates
        </h2>
      ) : (
        <h1 id="vendor-simulator-heading" className={styles.title}>
          V3 service catalog and footprint estimates
        </h1>
      )}
      <p className={styles.subtitle}>
        {entries.length} service labels · {parentOrgs.length} organization labels · {totalDomains} domain suffixes.
        Organization and region are catalog estimates. They cannot establish legal ownership or data location.
        Select a service to find recorded matches in baseline visits. A simulation cannot predict how a page
        would respond to blocking. Older visits can use different labels.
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
                  : simulation
                    ? describeImpact(simulation)
                    : "Live corpus lookup is currently unavailable."}
                {simulation && lookup?.fromSnapshot && " Using the saved corpus snapshot."}
                {simulation?.includesExampleControl && " The site count includes the example.com control page."}
              </p>
            </div>
            <div className={styles.actionsRow}>
              {!simulation && !isResolvingVendor && (
                <button type="button" className={styles.btn} onClick={retryLookup}>
                  Retry lookup
                </button>
              )}
              <button type="button" className={styles.btn} onClick={() => setSelectedVendors([])}>
                Clear selection
              </button>
            </div>
          </div>

          {simulation && simulation.impactedSites.length > 0 ? (
            <div className={styles.tableWrap}>
              <p>A parent match can include other services. Older indexes may omit their names.</p>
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
                  {simulation.impactedSites.map((s) => {
                    const { href, jsonOnly } = publishedReportLink(s.reportId, V3_LOCATION);
                    return (
                      <tr key={s.domain}>
                        <td className={styles.mono}>{s.domain}</td>
                        <td>{s.vendors.join(", ")}</td>
                        <td className={styles.num}>{s.requests === null ? "Unavailable" : s.requests.toLocaleString("en-US")}</td>
                        <td>
                          <a href={href} className={styles.link}>{jsonOnly ? "Report JSON" : "Inspect report"}</a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            simulation && simulation.corpusSites > 0 && (
              <div className={styles.emptyState}>
                {simulation.impactedSiteCount > 0
                  ? "Individual site details are unavailable for these baseline visits."
                  : "This lookup excludes unattributed domains and comparison visits."}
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
              <option value="other">Other</option>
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
              {(showAll ? filtered : filtered.slice(0, 60)).map((item) => {
                const active = selectedVendors.includes(item.entity);
                return (
                  <tr key={item.entity}>
                    <td>
                      <strong>{item.entity}</strong>
                    </td>
                    <td>{item.parentOrg}</td>
                    <td className={styles.mono}>{item.category}</td>
                    <td className={styles.mono}>{item.region}</td>
                    <td className={styles.mono}>{item.domains.join(", ")}</td>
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
              Showing {showAll ? filtered.length : 60} of {filtered.length} matching services.{" "}
              <button type="button" className={styles.btn} onClick={() => setShowAll(value => !value)}>
                {showAll ? "Show first 60" : "Show all matches"}
              </button>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

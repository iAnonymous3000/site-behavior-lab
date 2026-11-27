"use client";

import { useCallback, useEffect, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { resolveV3ApiUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import {
  filterStaticCorpusSnapshotV3,
  loadStaticCorpusSnapshotV3
} from "@/lib/v3/corpus-snapshot-client";
import { formatIndexedCountV3 } from "@/lib/v3/scanner/summary";
import { hasCurrentDerivedCountsV3, type CorpusOverviewStatsV3, type IndexedReportRowV3 } from "@/lib/v3/schema";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

/**
 * Editorial Direction A deep-signal corpus filter embedded inside /directory/.
 * Uses semantic list rows rather than a <table> so it fits narrow screens cleanly
 * without conflicting with the main site-profile evidence table above.
 */
export function DeepCorpusSection({
  initialItems,
  initialStats = null
}: {
  initialItems?: IndexedReportRowV3[];
  initialStats?: CorpusOverviewStatsV3 | null;
} = {}) {
  const [stats, setStats] = useState<CorpusOverviewStatsV3 | null>(initialStats);
  const [items, setItems] = useState<IndexedReportRowV3[]>(initialItems ?? []);
  const [total, setTotal] = useState(initialItems?.length ?? 0);
  const [loading, setLoading] = useState(initialItems === undefined);
  const [q, setQ] = useState("");
  const [entity, setEntity] = useState("");
  const [parentOrg, setParentOrg] = useState("");
  const [sort, setSort] = useState("third-parties");
  const [hasKeystrokes, setHasKeystrokes] = useState(false);
  const [hasCname, setHasCname] = useState(false);
  const [hasSgtm, setHasSgtm] = useState(false);
  const [hasFp, setHasFp] = useState(false);

  const loadStats = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await fetch(resolveV3ApiUrl("/api/v3/corpus?view=stats", LIVE_SCAN_API_BASE), { signal });
      if (resp.ok) {
        const d = (await resp.json()) as { stats?: CorpusOverviewStatsV3 };
        if (d.stats) {
          setStats(d.stats);
          return;
        }
      }
    } catch {}
    if (signal?.aborted) return;
    const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
    if (fallback && !signal?.aborted) setStats(fallback.stats);
  }, []);

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams();
        if (q.trim()) qs.set("q", q.trim());
        if (entity.trim()) qs.set("entity", entity.trim());
        if (parentOrg.trim()) qs.set("parentOrg", parentOrg.trim());
        if (sort) qs.set("sort", sort);
        if (hasKeystrokes) qs.set("keystrokes", "1");
        if (hasCname) qs.set("cname", "1");
        if (hasSgtm) qs.set("sgtm", "1");
        if (hasFp) qs.set("fingerprinting", "1");

        const resp = await fetch(resolveV3ApiUrl(`/api/v3/corpus?${qs.toString()}`, LIVE_SCAN_API_BASE), { signal });
        if (resp.ok) {
          const d = (await resp.json()) as { items?: IndexedReportRowV3[]; total?: number };
          if (!signal?.aborted) {
            setItems(d.items ?? []);
            setTotal(d.total ?? 0);
          }
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      } finally {
        if (!signal?.aborted) setLoading(false);
      }

      if (signal?.aborted) return;
      const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
      if (fallback && !signal?.aborted) {
        const filtered = filterStaticCorpusSnapshotV3(fallback, {
          q,
          entity,
          parentOrg,
          sort,
          hasKeystrokes,
          hasCname,
          hasSgtm,
          hasFp
        });
        setItems(filtered);
        setTotal(filtered.length);
        setStats((prev) => prev ?? fallback.stats);
      }
    },
    [q, entity, parentOrg, sort, hasKeystrokes, hasCname, hasSgtm, hasFp]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(controller.signal);
    return () => controller.abort();
  }, [loadStats]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadList(controller.signal);
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadList]);

  return (
    <section id="deep-signals" aria-labelledby="deep-signals-title">
      <div className="page-section-heading">
        <div>
          <p className="eyebrow">Multi-arm signal index</p>
          <h2 id="deep-signals-title">Filter by privacy signals ({total} matching sites)</h2>
        </div>
        <p>
          Search concurrent multi-arm visits by corporate parent, tracking vendor, first-party server-side tagging
          (sGTM/CAPI), CNAME uncloaking, the typing test, fingerprinting, and consent controls.
        </p>
      </div>

      {stats && (() => {
        const allStatusUnknown =
          stats.distinctSites > 0 &&
          (typeof stats.measuredNetworkSites !== "number" ||
            (stats.measuredNetworkSites === 0 && stats.knownNetworkStatusSites === 0));
        const noMeasuredSites =
          stats.distinctSites > 0 && !allStatusUnknown && stats.measuredNetworkSites === 0;
        const ksStatusUnknown =
          stats.distinctSites > 0 &&
          (stats.knownNetworkStatusSites === 0 || typeof stats.sitesWithKeystrokeProbeExercised !== "number");
        const derivedUnavailable =
          stats.distinctSites > 0 &&
          (allStatusUnknown ||
            typeof stats.derivedCountsCurrentSites !== "number" ||
            stats.derivedCountsCurrentSites === 0);
        return (
        <div className={styles.kpiGrid} aria-label="Multi-arm index summary">
          <div className={styles.kpiCard}>
            <div className={styles.kpiValue}>{stats.distinctSites}</div>
            <div className={styles.kpiLabel}>Indexed sites</div>
            <div className={styles.kpiSub}>{stats.totalReports} multi-arm snapshots</div>
          </div>
          <div className={styles.kpiCard}>
            <div className={styles.kpiValue}>
              {allStatusUnknown
                ? "Unknown"
                : noMeasuredSites
                  ? "Not measured"
                  : stats.medianThirdPartyDomains}
            </div>
            <div className={styles.kpiLabel}>Median 3P domains</div>
            <div className={styles.kpiSub}>
              {allStatusUnknown
                ? "Coverage status unknown"
                : noMeasuredSites
                  ? `0/${stats.distinctSites} complete visits`
                  : typeof stats.measuredNetworkSites === "number" && stats.measuredNetworkSites < stats.distinctSites
                    ? `Across ${stats.measuredNetworkSites}/${stats.distinctSites} complete visits`
                    : "Latest complete visit per site"}
            </div>
          </div>
          <div className={styles.kpiCard}>
            <div className={styles.kpiValue}>
              {ksStatusUnknown
                ? "Unknown"
                : stats.distinctSites > 0 && stats.sitesWithKeystrokeProbeExercised === 0
                  ? "Not tested"
                  : stats.sitesWithKeystrokeLeaks}
            </div>
            <div className={styles.kpiLabel}>Sites with typing test transmissions</div>
            <div className={styles.kpiSub}>
              {ksStatusUnknown
                ? "Coverage status unknown"
                : `Tested on ${stats.sitesWithKeystrokeProbeExercised}/${stats.distinctSites} sites with eligible inputs`}
            </div>
          </div>
          <div className={styles.kpiCard}>
            <div className={styles.kpiValue}>
              {noMeasuredSites
                ? "Not measured"
                : derivedUnavailable
                  ? "Unknown"
                  : stats.sitesWithServerSideTagging}
            </div>
            <div className={styles.kpiLabel}>1st-party sGTM / CAPI</div>
            <div className={styles.kpiSub}>
              {noMeasuredSites
                ? "Not measured"
                : derivedUnavailable
                  ? "Needs current-rule index"
                  : stats.distinctSites > 0
                    ? `${stats.sitesWithCnameCloaks} CNAME-cloaked · Across ${stats.derivedCountsCurrentSites}/${stats.distinctSites} current-rule sites`
                    : `${stats.sitesWithCnameCloaks} CNAME-cloaked`}
            </div>
          </div>
        </div>
        );
      })()}

      <div className={styles.formGrid}>
        <label className={styles.fieldLabel}>
          Filter domain
          <input
            className={styles.input}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="e.g. example.com"
          />
        </label>
        <label className={styles.fieldLabel}>
          Vendor / entity
          <input
            className={styles.input}
            type="text"
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
            placeholder="e.g. Google Analytics, Criteo"
          />
        </label>
        <label className={styles.fieldLabel}>
          Parent organization
          <input
            className={styles.input}
            type="text"
            value={parentOrg}
            onChange={(e) => setParentOrg(e.target.value)}
            placeholder="e.g. Alphabet, Adobe, Amazon"
          />
        </label>
        <label className={styles.fieldLabel}>
          Order by
          <select className={styles.select} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="third-parties">Most 3P domains</option>
            <option value="newest">Most recent</option>
            <option value="tracking-requests">Most tracking requests</option>
            <option value="cookies">Most cookies</option>
          </select>
        </label>
      </div>

      <div className={styles.checkboxRow}>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={hasKeystrokes} onChange={(e) => setHasKeystrokes(e.target.checked)} />
          Typing test transmissions
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={hasCname} onChange={(e) => setHasCname(e.target.checked)} />
          CNAME cloaking
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={hasSgtm} onChange={(e) => setHasSgtm(e.target.checked)} />
          Server-side tagging (sGTM/CAPI)
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={hasFp} onChange={(e) => setHasFp(e.target.checked)} />
          Fingerprinting / DOM replay
        </label>
      </div>

      {loading && items.length === 0 ? (
        <div className={styles.emptyState}>Loading indexed multi-arm visits…</div>
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>No indexed multi-arm visits match the current signal filters.</div>
      ) : (
        <ol className={styles.corpusList}>
          {items.map((row) => (
            <li key={row.reportId} className={styles.corpusRow}>
              <div>
                <a
                  href={resolveV3DynamicPageUrl(`/v3/reports/${row.reportId}`, V3_LOCATION)}
                  className={styles.corpusDomain}
                >
                  {row.canonicalDomain}
                </a>
              </div>

              <div>
                <div className={styles.corpusMetrics}>
                  <span>
                    <strong>{formatIndexedCountV3(row, "network", row.thirdPartyDomains)}</strong>{" "}
                    <span className={styles.corpusMetricLabel}>3P domains</span>
                  </span>
                  <span>
                    <strong>{formatIndexedCountV3(row, "lists", row.trackingRequests)}</strong>{" "}
                    <span className={styles.corpusMetricLabel}>tracking req</span>
                  </span>
                  <span>
                    <strong>{formatIndexedCountV3(row, "cookies", row.cookiesTotal)}</strong>{" "}
                    <span className={styles.corpusMetricLabel}>cookies</span>
                  </span>
                </div>
                {(row.keystrokeLeaksCount > 0 ||
                  (hasCurrentDerivedCountsV3(row) &&
                    (row.cnameCloaksCount > 0 ||
                      row.serverSideTaggingEndpoints > 0 ||
                      row.fingerprintKindsCount > 0))) && (
                  <div className={styles.chipsRow} style={{ marginTop: 8 }}>
                    {row.keystrokeLeaksCount > 0 && (
                      <span className={`${styles.chip} ${styles.chipLoud}`}>
                        {row.keystrokeLeaksCount} typing test{" "}
                        {row.keystrokeLeaksCount === 1 ? "transmission" : "transmissions"}
                      </span>
                    )}
                    {hasCurrentDerivedCountsV3(row) && row.cnameCloaksCount > 0 && (
                      <span className={`${styles.chip} ${styles.chipWarn}`}>{row.cnameCloaksCount} CNAME</span>
                    )}
                    {hasCurrentDerivedCountsV3(row) && row.serverSideTaggingEndpoints > 0 && (
                      <span className={`${styles.chip} ${styles.chipWarn}`}>sGTM</span>
                    )}
                    {hasCurrentDerivedCountsV3(row) && row.fingerprintKindsCount > 0 && (
                      <span className={`${styles.chip} ${styles.chipInfo}`}>{row.fingerprintKindsCount} FP</span>
                    )}
                  </div>
                )}
              </div>

              <div className={styles.corpusRowActions}>
                <a
                  href={resolveV3DynamicPageUrl(`/v3/reports/${row.reportId}`, V3_LOCATION)}
                  className={styles.link}
                >
                  Inspect report
                </a>
                <a
                  href={resolveV3DynamicPageUrl(
                    `/v3/sites/${encodeURIComponent(row.canonicalDomain)}`,
                    V3_LOCATION
                  )}
                  className={styles.link}
                >
                  History &amp; diff
                </a>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

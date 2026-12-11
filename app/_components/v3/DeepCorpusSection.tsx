"use client";

import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { CorpusSummaryCardsV3, DEEP_CORPUS_CARD_LABELS_V3 } from "./CorpusSummaryCardsV3";
import { resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import { useCorpusSearchV3 } from "./useCorpusSearchV3";
import { CorpusSignalsV3 } from "./CorpusSignalsV3";
import { formatIndexedCountV3 } from "@/lib/v3/scanner/summary";
import {
  type CorpusOverviewStatsV3,
  type IndexedReportRowV3
} from "@/lib/v3/schema";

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
  const {
    filters, update, items, total, stats, loading, loadingMore, hasMore, loadMore,
    failed, fromSnapshot, indexChanged, refresh
  } = useCorpusSearchV3(initialItems, initialStats, "third-parties", 150);
  const listError = indexChanged ? "The index changed while you were browsing." : failed
    ? items.length ? "Could not load additional indexed visits." : "Signal index is currently unavailable."
    : null;

  return (
    <section id="deep-signals" aria-labelledby="deep-signals-title">
      <div className="page-section-heading">
        <div>
          <p className="eyebrow">Multi-arm signal index</p>
          <h2 id="deep-signals-title">Filter by privacy signals ({total ?? "…"} matching sites)</h2>
        </div>
        <p>
          Search concurrent multi-arm visits by corporate parent, tracking vendor, first-party server-side tagging
          (sGTM/CAPI), CNAME uncloaking, the typing test, and fingerprinting.
        </p>
      </div>

      {stats && (
        <CorpusSummaryCardsV3
          stats={stats}
          labels={DEEP_CORPUS_CARD_LABELS_V3}
          ariaLabel="Multi-arm index summary"
        />
      )}

      <div className={styles.formGrid}>
        <label className={styles.fieldLabel}>
          Filter domain
          <input
            className={styles.input}
            type="text"
            value={filters.q}
            onChange={(e) => update({ q: e.target.value })}
            placeholder="e.g. example.com"
          />
        </label>
        <label className={styles.fieldLabel}>
          Vendor / entity
          <input
            className={styles.input}
            type="text"
            value={filters.entity}
            onChange={(e) => update({ entity: e.target.value })}
            placeholder="e.g. Google Analytics, Criteo"
          />
        </label>
        <label className={styles.fieldLabel}>
          Parent organization
          <input
            className={styles.input}
            type="text"
            value={filters.parentOrg}
            onChange={(e) => update({ parentOrg: e.target.value })}
            placeholder="e.g. Alphabet, Adobe, Amazon"
          />
        </label>
        <label className={styles.fieldLabel}>
          Order by
          <select className={styles.select} value={filters.sort} onChange={(e) => update({ sort: e.target.value })}>
            <option value="third-parties">Most 3P domains</option>
            <option value="newest">Most recent</option>
            <option value="tracking-requests">Most tracking requests</option>
            <option value="cookies">Most cookies</option>
          </select>
        </label>
      </div>

      <div className={styles.checkboxRow}>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={filters.hasKeystrokes} onChange={(e) => update({ hasKeystrokes: e.target.checked })} />
          Typing test transmissions
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={filters.hasCname} onChange={(e) => update({ hasCname: e.target.checked })} />
          CNAME cloaking
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={filters.hasSgtm} onChange={(e) => update({ hasSgtm: e.target.checked })} />
          Server-side tagging (sGTM/CAPI)
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={filters.hasFp} onChange={(e) => update({ hasFp: e.target.checked })} />
          Fingerprinting / DOM replay
        </label>
      </div>

      {fromSnapshot && <p role="status">Showing the published snapshot. The live index is unavailable.</p>}
      {listError && (
        <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginBottom: 12 }}>
          {listError}
          {indexChanged && <button type="button" className={styles.btn} onClick={refresh}>Refresh results</button>}
        </div>
      )}

      {loading ? (
        <div className={styles.emptyState}>Loading indexed multi-arm visits…</div>
      ) : items.length === 0 ? (
        !listError && (
          <div className={styles.emptyState}>No indexed multi-arm visits match the current signal filters.</div>
        )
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
                <CorpusSignalsV3 row={row} marginTop={8} />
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
      {hasMore && (
        <div className={styles.actionsRow} style={{ marginTop: 12 }}>
          <button
            type="button"
            className={styles.btn}
            disabled={loadingMore}
            onClick={loadMore}
          >
            {loadingMore
              ? "Loading more sites…"
              : `Load more sites (${items.length} of ${total} shown)`}
          </button>
        </div>
      )}
    </section>
  );
}

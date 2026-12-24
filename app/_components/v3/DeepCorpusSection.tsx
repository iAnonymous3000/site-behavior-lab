"use client";

import type { ReactNode } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { CorpusSummaryCardsV3, DEEP_CORPUS_CARD_LABELS_V3 } from "./CorpusSummaryCardsV3";
import { publishedReportLink, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import { displayHost } from "@/lib/text-format";
import { formatEvidenceDate } from "@/lib/site-evidence-row";
import { useCorpusSearchV3 } from "./useCorpusSearchV3";
import { useLoadMoreV3 } from "./useLoadMoreV3";
import { CorpusVendorInputV3 } from "./CorpusVendorInputV3";
import { CorpusSignalsV3 } from "./CorpusSignalsV3";
import { formatIndexedCountV3 } from "@/lib/v3/count-format";
import {
  SAME_SITE_FORMATS_LABEL_V3,
  formatLoadOutcomeV3,
  type CorpusOverviewStatsV3,
  type IndexedReportRowV3
} from "@/lib/v3/schema";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

export type DirectoryReportMatches = {
  exact: { domain: string; href: string; jsonOnly: boolean } | null;
  count: number | null;
  loading: boolean;
  more: boolean;
};

export function DeepCorpusSection({
  initialItems,
  initialStats = null,
  directory
}: {
  directory?: { query: string; categories?: ReadonlyMap<string, string>; renderLookup: (matches: DirectoryReportMatches) => ReactNode };
  initialItems?: IndexedReportRowV3[];
  initialStats?: CorpusOverviewStatsV3 | null;
} = {}) {
  const {
    filters, update, items, total, stats, loading, loadingMore, hasMore, loadMore,
    filterError, failed, fromSnapshot, indexChanged, refresh
  } = useCorpusSearchV3(initialItems, initialStats, directory ? "newest" : "third-parties", 150);
  const listError = filterError ?? (indexChanged ? "The index changed while you were browsing." : failed
    ? items.length ? "Could not load additional indexed visits." : "We couldn’t load the report index."
    : null);

  // Never pass the shared site lookup to the live query. It may contain a
  // pasted private URL, and the local snapshot and archive must match it too.
  const query = directory?.query;
  const visible = query ? items.filter(({ canonicalDomain }) =>
    displayHost(canonicalDomain).toLowerCase().includes(query) ||
    directory.categories?.get(canonicalDomain.toLowerCase().replace(/^www\./, ""))?.toLowerCase().includes(query)
  ) : items;
  const nextPage = useLoadMoreV3<HTMLOListElement>(visible.length, loadingMore, loadMore);
  const exact = query ? visible.find(({ canonicalDomain }) =>
    canonicalDomain.toLowerCase().replace(/^www\./, "") === query
  ) : undefined;
  const filterCount = [
    filters.entity.trim(), filters.parentOrg.trim(), filters.hasKeystrokes, filters.hasCname,
    filters.hasSgtm, filters.hasFp
  ].filter(Boolean).length;
  const controls = (
    <>
      {stats && (
        <CorpusSummaryCardsV3
          stats={stats}
          labels={DEEP_CORPUS_CARD_LABELS_V3}
          ariaLabel="Multi-arm index summary"
        />
      )}

      <p>The scanner receives these filters as you type. Use public names only.</p>
      <div className={styles.formGrid}>
        {!directory && (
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
        )}
        <label className={styles.fieldLabel}>
          Vendor / entity
          <CorpusVendorInputV3 value={filters.entity} onChange={(entity) => update({ entity })} stats={stats} />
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
          <select autoComplete="off" className={styles.select} value={filters.sort} onChange={(e) => update({ sort: e.target.value })}>
            <option value="third-parties">Most third-party domains</option>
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
          {SAME_SITE_FORMATS_LABEL_V3}
        </label>
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={filters.hasFp} onChange={(e) => update({ hasFp: e.target.checked })} />
          Fingerprinting / DOM replay
        </label>
      </div>
    </>
  );

  return (
    <>
      {directory?.renderLookup({
        exact: exact ? {
          domain: exact.canonicalDomain,
          ...publishedReportLink(exact.reportId, V3_LOCATION)
        } : null,
        count: total === undefined ? null : visible.length,
        loading,
        more: hasMore
      })}
      <section data-needs-script="" id="deep-signals" ref={nextPage.fallback} aria-labelledby="deep-signals-title" tabIndex={-1}>
        <div className="page-section-heading">
          <div>
            <p className="eyebrow">{directory ? "v3 visits" : "Multi-arm signal index"}</p>
            <h2 id="deep-signals-title">
              {directory ? "Current reports" : `Filter by privacy signals (${total ?? "…"} matching sites)`}
            </h2>
          </div>
          <p>
            {directory
              ? "The latest published v3 visit for each indexed site. Category matches use historical profile labels. Open a report to check the requests, cookies and privacy signals recorded during that visit."
              : "Filter visits by corporate parent, vendor, same-site GA4, Meta, TikTok or Zaraz, CNAME cloaking, typing test results or fingerprinting."}
          </p>
        </div>

        {directory ? (
          <details>
            <summary>
              Filters, sorting and index statistics{filterCount > 0 && ` (${filterCount} active)`}
            </summary>
            {controls}
          </details>
        ) : controls}

        {fromSnapshot && <p role="status">Showing the published snapshot. The live index is unavailable.</p>}
        {loading ? (
          <div className={styles.emptyState}>Loading indexed multi-arm visits…</div>
        ) : visible.length === 0 ? (
          !listError && (
            <div className={styles.emptyState}>
              {directory
                ? hasMore ? "No matches among the reports loaded so far." : "No current reports match this search and its filters."
                : "No indexed multi-arm visits match the current signal filters."}
            </div>
          )
        ) : (
          <ol ref={nextPage.rows} className={styles.corpusList}>
            {visible.map((row) => {
              const { href, jsonOnly } = publishedReportLink(row.reportId, V3_LOCATION);
              return (
                <li key={row.reportId} className={styles.corpusRow}>
                  <div>
                    <a href={href} className={styles.corpusDomain}>
                      {displayHost(row.canonicalDomain)}
                    </a>
                    {(directory || row.loadOutcome !== "ok") && <p className={styles.corpusHighlight}>
                      {directory && formatEvidenceDate(row.scannedAt)}
                      {row.loadOutcome !== "ok" && (directory ? " · " : "") + formatLoadOutcomeV3(row.loadOutcome)}
                    </p>}
                  </div>

                  <div>
                    <div className={styles.corpusMetrics}>
                      <span>
                        <strong>{formatIndexedCountV3(row, "network", row.thirdPartyDomains)}</strong>{" "}
                        <span className={styles.corpusMetricLabel}>third-party domain{row.thirdPartyDomains !== 1 && "s"}</span>
                      </span>
                      <span>
                        <strong>{formatIndexedCountV3(row, "lists", row.trackingRequests)}</strong>{" "}
                        <span className={styles.corpusMetricLabel}>tracking request{row.trackingRequests !== 1 && "s"}</span>
                      </span>
                      <span>
                        <strong>{formatIndexedCountV3(row, "cookies", row.cookiesTotal)}</strong>{" "}
                        <span className={styles.corpusMetricLabel}>cookie{row.cookiesTotal !== 1 && "s"}</span>
                      </span>
                    </div>
                    <CorpusSignalsV3 row={row} marginTop={8} />
                  </div>

                  <div className={styles.corpusRowActions}>
                    <a href={href} aria-label={`${jsonOnly ? "Open report JSON" : "Inspect report"} for ${displayHost(row.canonicalDomain)}`} className={styles.link}>
                      {jsonOnly ? "Open report JSON" : "Inspect report"}
                    </a>
                    {!jsonOnly && (
                      <a
                        aria-label={`Visit history for ${displayHost(row.canonicalDomain)}`}
                        href={resolveV3DynamicPageUrl(
                          `/v3/sites/${encodeURIComponent(row.canonicalDomain)}`,
                          V3_LOCATION
                        )}
                        className={styles.link}
                      >
                        Visit history
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {listError && (
          <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 12 }}>
            {listError}
            {(indexChanged || (failed && !items.length)) && (
              <button type="button" className={styles.btn} onClick={() => {
                nextPage.fallback.current?.focus();
                refresh();
              }}>Refresh results</button>
            )}
          </div>
        )}
        {hasMore && (
          <div className={styles.actionsRow} style={{ marginTop: 12 }}>
            <button
              type="button"
              className={styles.btn}
              {...nextPage.trigger}
            >
              {loadingMore
                ? "Loading more sites…"
                : directory
                  ? `Load more reports (${items.length} of ${total} loaded)`
                  : `Load more sites (${items.length} of ${total} shown)`}
            </button>
          </div>
        )}
      </section>
    </>
  );
}

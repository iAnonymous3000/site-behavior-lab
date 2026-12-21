"use client";

import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { useMemo, useState } from "react";
import type { SiteEvidenceRow } from "@/lib/site-evidence-row";
import { sortSiteEvidenceRows, type SiteEvidenceSortKey } from "@/lib/site-evidence-sort";
import { displayHost, formatCount, plural } from "@/lib/text-format";
import styles from "./site-evidence-table.module.css";

/**
 * One sortable table of sites and what their visits recorded.
 *
 * Shared by /directory/ and every /categories/<id>/ page, because both answer
 * the same question and both used to answer it with cards. Every card carried
 * its site's headline sentence, and for the great majority of the corpus that
 * sentence is the same one ("... recorded N fewer third-party requests in the
 * visit configured for Brave-list blocking"), so a reader saw a run of
 * near-identical paragraphs and no way to compare the numbers underneath them.
 * The directory made "which sites loaded the most tracking-service requests"
 * unanswerable across five paginated pages; a category page titled "What news
 * and media sites loaded" put npr.org at 298 requests and wikipedia.org at 0 in
 * the same alphabetical run with nothing to rank them by.
 *
 * Sorting happens in the browser over the WHOLE set, which is why the table
 * takes every row rather than a page slice: a sort that only reorders the
 * current twenty-four says "most" and means "most of these twenty-four".
 *
 * The headline is not thrown away. It moves under the domain as secondary text,
 * where it explains a row a reader has already found rather than competing with
 * the numbers for the row's first line.
 */


type SortKey = SiteEvidenceSortKey;

const COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: "domain", label: "Site", numeric: false },
  { key: "thirdPartyRequests", label: "Third-party requests", numeric: true },
  { key: "trackerRequests", label: "Third-party tracking-service requests", numeric: true },
  { key: "thirdPartyCookies", label: "Third-party cookies", numeric: true },
  { key: "scannedAt", label: "Latest visit", numeric: false }
];

const LATEST_VISIT_LABELS = { column: "Latest visit", link: "Open latest evidence" };

export function SiteEvidenceTable({
  rows,
  caption,
  /**
   * Whether to offer the filter and the category term within it.
   *
   * A category page's rows are all one category, so filtering by it would say
   * the same thing on every row, and a filter over six rows is a control that
   * costs more attention than it saves.
   */
  filterable = true,
  externalQuery,
  visitLabels = LATEST_VISIT_LABELS
}: {
  rows: SiteEvidenceRow[];
  /** What this table is, for readers who reach it by its accessible name. */
  caption: string;
  filterable?: boolean;
  /**
   * A query owned by the page rather than by this table. The directory's
   * search box sits above the table with its own status line and an
   * open-profile shortcut, so it hands its value down here instead of the
   * table rendering a second box that filtered the same rows.
   */
  externalQuery?: string;
  /**
   * What the visit column and the row's report link are called. On the
   * directory each row is the site's newest retained report, so the default
   * says "Latest". A category page's rows are each site's newest eligible
   * visit inside that page's one cohort, which for many sites is an older
   * report than its newest, and "Latest visit" over those rows states
   * something the row does not hold. That page names what the row is.
   */
  visitLabels?: { column: string; link: string };
}) {
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: "domain",
    descending: false
  });
  const [ownQuery, setQuery] = useState("");
  const query = externalQuery ?? ownQuery;
  const columns = COLUMNS.map((column) => (column.key === "scannedAt" ? { ...column, label: visitLabels.column } : column));

  const visible = useMemo(() => {
    const needle = filterable ? query.trim().toLowerCase() : "";
    const filtered = needle
      ? rows.filter(
          (row) =>
            row.domain.toLowerCase().includes(needle) ||
            displayHost(row.domain).toLowerCase().includes(needle) ||
            row.categoryLabel.toLowerCase().includes(needle)
        )
      : rows;
    return sortSiteEvidenceRows(filtered, sort);
  }, [filterable, query, rows, sort]);

  function toggle(key: SortKey) {
    setSort((current) =>
      current.key === key
        ? { key, descending: !current.descending }
        : // Numbers are interesting from the top; names from the start.
          { key, descending: key !== "domain" }
    );
  }

  return (
    <div className={styles.tableSection}>
      <div className={styles.tableTools}>
        {filterable && externalQuery === undefined && (
          <label className={styles.tableFilter}>
            <span className="visually-hidden">Filter sites by domain or category</span>
            <input
              type="search"
              placeholder="Filter by domain or category"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        <p className={styles.tableCount} role="status">
          {/* The noun follows the total it counts: a category with one site
              reads "1 site", never "1 sites". */}
          {visible.length === rows.length
            ? plural(rows.length, "site")
            : `${formatCount(visible.length)} of ${plural(rows.length, "site")}`}
        </p>
      </div>

      {/* The narrow-viewport sort control.
          Below 720px the table's `thead` is `display: none`, which stacks each
          row as a card -- and takes every column-header sort button out of
          rendering, the tab order AND the accessibility tree with it. Ranking
          is the reason this component exists, so on a phone the whole point of
          it was unreachable and rows sat in a fixed alphabetical order that
          nothing on screen even named.
          A select rather than five restyled buttons: it is one 44px target
          instead of a wrapped row of them, it states the current sort as its
          own value, and it is the control a phone reader already knows. */}
      <div className={styles.mobileSort}>
        <label className={styles.mobileSortField}>
          <span>Sort by</span>
          <select
            value={sort.key}
            onChange={(event) => toggle(event.target.value as SortKey)}
          >
            {columns.map((column) => (
              <option key={column.key} value={column.key}>
                {column.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={styles.mobileSortDirection}
          // The visible label is the CURRENT order; the accessible name says
          // what pressing it does, because an icon alone cannot.
          aria-label={`Sorted ${sort.descending ? "highest first" : "lowest first"}. Reverse the order.`}
          onClick={() => setSort((current) => ({ ...current, descending: !current.descending }))}
        >
          {sort.descending ? <ArrowDown size={14} aria-hidden="true" /> : <ArrowUp size={14} aria-hidden="true" />}
          <span>{sort.descending ? "Highest first" : "Lowest first"}</span>
        </button>
      </div>

      {/* No role="region" or tabIndex: those exist to make a SCROLLPORT
          keyboard-reachable, and this wrapper deliberately does not scroll
          (see the CSS). The table names itself with its caption. */}
      <div className={styles.siteTableWrap}>
        <table className={styles.siteTable}>
          <caption className="visually-hidden">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort.key === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    // The sort state belongs on the header, not only in the icon:
                    // it is how a screen reader reports which column orders the
                    // table and in which direction.
                    aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
                    className={column.numeric ? styles.numericColumn : undefined}
                  >
                    <button type="button" onClick={() => toggle(column.key)}>
                      {column.label}
                      {active ? (
                        sort.descending ? (
                          <ArrowDown size={13} aria-hidden="true" />
                        ) : (
                          <ArrowUp size={13} aria-hidden="true" />
                        )
                      ) : (
                        <ChevronsUpDown size={13} aria-hidden="true" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr className={`tone-${row.tone}`} key={row.domain}>
                <th scope="row" data-label="Site">
                  <a className={styles.siteLink} href={row.profileHref}>
                    {displayHost(row.domain)}
                  </a>
                  <span className={styles.siteHeadline}>{row.headline}</span>
                  <span className={styles.siteMeta}>
                    {/* The category is dropped where every row shares it: on a
                        category page it would repeat the page's own title once
                        per row. */}
                    {filterable && `${row.categoryLabel} · `}
                    {row.reportCount} {row.reportCount === 1 ? "report" : "reports"} ·{" "}
                    <a href={row.reportHref}>{visitLabels.link}</a>
                  </span>
                </th>
                <td className={styles.numericColumn} data-label="Third-party requests">
                  {!row.requestEvidenceComplete && <span className={styles.bound}>at least </span>}
                  {row.thirdPartyRequests.toLocaleString("en-US")}
                </td>
                <td className={styles.numericColumn} data-label="Third-party tracking-service requests">
                  {!row.requestEvidenceComplete && <span className={styles.bound}>at least </span>}
                  {row.trackerRequests.toLocaleString("en-US")}
                </td>
                <td className={styles.numericColumn} data-label="Third-party cookies">
                  {row.cookieEvidenceComplete ? (
                    row.thirdPartyCookies.toLocaleString("en-US")
                  ) : (
                    <span className={styles.notMeasured}>Not measured</span>
                  )}
                </td>
                <td data-label={visitLabels.column}>
                  {row.scannedLabel}
                  <span className={styles.siteMeta}>
                    {row.kindLabel} · {row.device}
                  </span>
                  {/* A limit on the row's counts, under the row's visit. */}
                  {!row.requestEvidenceComplete && (
                    <span className={`${styles.rowLimit} a-lim`}>
                      {row.capped ? "recording capped" : "request evidence incomplete"}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <p className={styles.tableEmpty}>No scanned site matches &ldquo;{query}&rdquo;.</p>
        )}
      </div>
    </div>
  );
}

/**
 * Whether this row's count for `key` is a real measurement.
 *
 * A withheld cookie count is carried as a zero with `cookieEvidenceComplete`
 * false, so sorting on the raw number alone would rank a site whose cookies were
 * never measured next to one that genuinely set none. The directory already
 * refuses to publish that number as a figure; it must not publish it as a rank
 * either.
 */

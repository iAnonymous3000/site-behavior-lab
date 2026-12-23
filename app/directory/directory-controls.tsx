"use client";

import { useState, type ReactNode } from "react";
import { normalizeDirectorySearchQuery } from "@/lib/directory-search";
import type { SiteEvidenceRow } from "@/lib/site-evidence-row";
import { displayHost, plural } from "@/lib/text-format";
import { SiteEvidenceTable } from "../_components/site-evidence-table";
import { DeepCorpusSection, type DirectoryReportMatches } from "../_components/v3/DeepCorpusSection";
import styles from "./directory.module.css";

export function DirectoryControls({
  rows,
  caption,
  reportCount,
  unprofiledCount,
  categories,
  children
}: {
  rows: SiteEvidenceRow[];
  caption: string;
  reportCount: number;
  unprofiledCount: number;
  categories: ReactNode;
  children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const normalizedQuery = normalizeDirectorySearchQuery(query);
  const historical = normalizedQuery ? rows.find((row) => row.domain === normalizedQuery) : null;
  const matching = normalizedQuery
    ? rows.filter((row) =>
        row.domain.toLowerCase().includes(normalizedQuery) ||
        displayHost(row.domain).toLowerCase().includes(normalizedQuery) ||
        row.categoryLabel.toLowerCase().includes(normalizedQuery)
      ).length
    : rows.length;

  // Keep pasted URLs local. The published index supplies the current report
  // and its count in the same render, including on fallback and filter changes.
  function renderLookup({ exact, count, loading, more }: DirectoryReportMatches) {
    const reports = loading ? "Loading current reports" : count === null ? "Current reports unavailable"
      : plural(count, normalizedQuery ? "matching current report" : "current report") + (more ? " loaded" : "");
    return (
      <>
        <div className={styles.searchForm} role="search">
          <label htmlFor="directory-search">Find a site</label>
          <div>
            <input
              autoComplete="off"
              aria-describedby="directory-search-status"
              id="directory-search"
              inputMode="url"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Domain, URL or category"
              spellCheck={false}
              type="search"
              value={query}
            />
            {exact ? (
              <a className={styles.currentLink} href={exact.href}>
                Current report for {displayHost(exact.domain)}{exact.jsonOnly && " (JSON)"}
              </a>
            ) : normalizedQuery.includes(".") && (
              <span className={styles.currentHint}>
                {loading ? "Checking for an exact match…" : count === null
                  ? "Current reports unavailable" : "No exact match in loaded reports"}
              </span>
            )}
            {historical && (
              <a href={historical.profileHref}>Historical profile for {displayHost(historical.domain)}</a>
            )}
          </div>
          <p aria-live="polite" id="directory-search-status" role="status">
            {reports}{" · "}{plural(matching, normalizedQuery ? "matching historical profile" : "historical profile")}
            {more && ". Load more to expand the search."}
          </p>
        </div>
        <nav className={styles.jumps} aria-label="Directory sections">
          <a href="#deep-signals">Current reports</a>
          <a href="#historical-profiles">Historical profiles</a>
        </nav>
        {/* Keep category links above the list that expands as reports arrive. */}
        {categories && (
          <div className={styles.categories}>
            <p className="eyebrow">Historical profiles by category</p>
            {categories}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <DeepCorpusSection directory={{ query: normalizedQuery, renderLookup }} />
      <section id="historical-profiles" aria-labelledby="sites-title" tabIndex={-1}>
        <div className="page-section-heading">
          <div>
            <p className="eyebrow">v1 and v2 archive</p>
            <h2 id="sites-title">Historical profiles</h2>
          </div>
          <p>
            {plural(rows.length, "site profile")} from {plural(reportCount, "retained report")}.{" "}
            {unprofiledCount > 0 && <>
              {plural(unprofiledCount, "additional report")} could not be linked to a profile
              because the exact site identity was withheld.{" "}
            </>}
            Each row shows the latest archived visit, including incomplete or failed visits.
          </p>
        </div>
        {children}
        {rows.length > 0 && (
          <SiteEvidenceTable
            caption={caption}
            externalQuery={normalizedQuery}
            rows={rows}
            visitLabels={{ column: "Latest archived visit", link: "Open archived report" }}
          />
        )}
        <a className={styles.backLink} href="#directory-search">Back to search</a>
      </section>
    </>
  );
}

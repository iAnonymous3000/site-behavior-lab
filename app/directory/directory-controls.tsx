"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useAnnouncedValue } from "../_hooks/use-announced-value";
import { normalizeDirectorySearchQuery, type DirectoryHost } from "@/lib/directory-search";
import type { SiteEvidenceRow } from "@/lib/site-evidence-row";
import { displayHost, plural } from "@/lib/text-format";
import { SiteEvidenceTable } from "../_components/site-evidence-table";
import { DeepCorpusSection, type DirectoryReportMatches } from "../_components/v3/DeepCorpusSection";
import styles from "./directory.module.css";

function SearchStatus({ summary }: { summary: string }) {
  const announced = useAnnouncedValue(summary);
  return <>
    <p id="directory-search-status">{summary}</p>
    <span className="visually-hidden" role="status">{announced}</span>
  </>;
}

export function DirectoryControls({
  rows,
  hosts,
  caption,
  reportCount,
  unprofiledCount,
  categories,
  children
}: {
  rows: SiteEvidenceRow[];
  hosts: DirectoryHost[];
  caption: string;
  reportCount: number;
  unprofiledCount: number;
  categories: ReactNode;
  children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const normalizedQuery = normalizeDirectorySearchQuery(query, hosts);
  const labels = useMemo(() => new Map(rows.map(row => [row.domain, row.categoryLabel])), [rows]);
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
  function renderLookup({ exact, count, loading, more, editing, interactive }: DirectoryReportMatches) {
    const reports = !interactive ? "Current reports need JavaScript" : editing ? "Current report filters have unapplied changes" : loading ? "Loading current reports" : count === null ? "Current reports unavailable"
      : plural(count, normalizedQuery ? "matching current report" : "current report") + (more ? " loaded" : "");
    return (
      <>
        {!interactive && <p>The current report list and search need JavaScript. <a href="#historical-profiles">Historical profiles</a> are available below.</p>}
        <div className={styles.searchForm} role="search" data-needs-script="">
          <label htmlFor="directory-search">Find a site</label>
          <div>
            <input
              autoComplete="off"
              aria-describedby="directory-search-local directory-search-status"
              id="directory-search"
              disabled={!interactive}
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
                {editing ? "Apply the current report filters to check for a match" : loading ? "Checking for an exact match…" : count === null
                  ? "Current reports unavailable" : "No exact match in loaded reports"}
              </span>
            )}
            {historical && (
              <a href={historical.profileHref}>Historical profile for {displayHost(historical.domain)}</a>
            )}
          </div>
          <span id="directory-search-local" className={styles.currentHint}>This search stays in this tab.</span>
          <SearchStatus summary={reports + " · " + plural(matching, normalizedQuery ? "matching historical profile" : "historical profile") +
            (more ? ". Load more to expand the search." : "")} />
        </div>
        <nav className={styles.jumps} aria-label="Directory sections">
          <a data-needs-script="" href="#deep-signals">Current reports</a>
          <a href="#historical-profiles">Historical profiles</a>
        </nav>
        {/* Keep category links above the list that expands as reports arrive. */}
        {categories && (
          <div className={styles.categories}>
            <p className="eyebrow">Sites compared, by category</p>
            {categories}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <DeepCorpusSection directory={{ query: normalizedQuery, categories: labels, renderLookup }} />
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

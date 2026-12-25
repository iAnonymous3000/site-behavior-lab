import Link from "next/link";
import { loadSeedSnapshotMap, withHostScope } from "@/lib/v3/public-seed-snapshot";
import { notFound } from "next/navigation";
import { loadCorpusOverview } from "@/lib/corpus-overview";
import {
  buildCategoryEvidencePages,
  buildDirectorySites,
  directoryPageCount
} from "@/lib/directory-view";
import { sitePagesBasePath } from "@/lib/site-url";
import { formatEvidenceDate, siteEvidenceRow } from "@/lib/site-evidence-row";
import { DirectoryControls } from "./directory-controls";
import styles from "./directory.module.css";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const directoryMetadata = {
  title: "Directory of scanned sites",
  description: "Find current v3 reports and historical site profiles. Filter by privacy signals or browse archived visits by category."
};

export async function DirectoryIndex({ page }: { page: number }) {
  const { entries } = await loadCorpusOverview();
  const sites = buildDirectorySites(entries);
  const domains = new Set([...sites.map(site => site.domain), ...loadSeedSnapshotMap().keys()]);
  const profiled = sites.reduce((sum, site) => sum + site.reportCount, 0);
  const categoryPages = buildCategoryEvidencePages(entries);
  // Keep old page URLs working. All aliases search and sort the entire archive.
  const pageCount = directoryPageCount(sites.length);
  if (!Number.isInteger(page) || page < 1 || page > pageCount) notFound();

  const pagesBasePath = sitePagesBasePath();

  return (
    /* "da" opts this route into the direction A stylesheet (app/_design/). */
    <SiteChrome activePath={page === 1 ? "/directory/" : undefined} activeSection="/directory/" shellClassName="da">
      <div className={styles.page}>
        <header className="page-header">
          <p className="eyebrow">Scanned sites</p>
          <h1>Site directory</h1>
        </header>

        <DirectoryControls
          caption="One historical profile per site, sortable by request, tracking-service and cookie counts, and by the date of the latest archived visit."
          rows={sites.map((site) => siteEvidenceRow(pagesBasePath, site))}
          hosts={[...domains].map(domain => withHostScope({ domain }))}
          reportCount={profiled}
          unprofiledCount={entries.length - profiled}
          categories={categoryPages.length > 0 && (
            <nav className="category-chips" aria-label="Browse a category">
              {categoryPages.map((category) => (
                <a className="category-chip" href={`${pagesBasePath}${category.path}/`} key={category.id}>
                  {category.label}{" "}
                  <span>
                    {category.sites.length}
                    <span className="visually-hidden"> sites</span>
                  </span>
                </a>
              ))}
            </nav>
          )}
        >
          <p className={styles.archiveLinks}>
            Download the historical index as <a href={`${pagesBasePath}/corpus.json`}>JSON</a>
            {" or "}<a href={`${pagesBasePath}/corpus.csv`}>CSV</a>.{" "}
            <Link href="/corrections/" prefetch={false}>Review corrections and disputes</Link>.
          </p>
        </DirectoryControls>

        {categoryPages.length > 0 && page === 1 && (
          <section aria-labelledby="category-title">
            <div className="page-section-heading">
              <div>
                <p className="eyebrow">Historical evidence</p>
                <h2 id="category-title">Archived visits by category</h2>
              </div>
              <p className="a-lim">
                Each category compares at least five sites measured the same way. It uses the newest
                eligible visit for each site within that group. Site history may include newer visits
                measured differently.
              </p>
            </div>
            <div className={styles.categoryGrid}>
              {categoryPages.map((category) => (
                <a className={styles.categoryCard} href={`${pagesBasePath}${category.path}/`} key={category.id}>
                  <span className={styles.categoryTop}>
                    <strong>{category.label}</strong>
                    <small>{category.sites.length} {category.sites.length === 1 ? "site" : "sites"}</small>
                  </span>
                  <span>
                    The median counts were <b>{category.rollup.medianThirdParty.toLocaleString()}</b> third-party and{" "}
                    <b>{category.rollup.medianTrackers.toLocaleString()}</b> third-party tracking-service requests
                  </span>
                  <small>Latest included visit on {formatEvidenceDate(category.lastScannedAt)}</small>
                </a>
              ))}
            </div>
          </section>
        )}

        <aside className={`${styles.caveat} a-lim`}>
          The archive covers selected sites. Category comparisons require a successful page load and a
          complete request record. They exclude visits that hit the recording limit or interacted with
          consent controls. Results can vary with location, experiments, advertising and bot detection.
        </aside>
      </div>
    </SiteChrome>
  );
}

export function directoryPath(page: number): string {
  return page <= 1 ? "/directory/" : `/directory/page/${page}/`;
}

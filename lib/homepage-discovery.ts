import { domainsMatch, type FeaturedSiteConfig } from "./featured-sites";
import { reportRunMode, type RunMode } from "./run-mode-copy";
import type { ComparisonType } from "./types";

/**
 * Small, server-built discovery payload for the homepage. The full report
 * manifest is intentionally not serialized into the initial client page.
 */
export type HomepageReportSource = {
  id: string;
  domain: string;
  /**
   * The site the report belongs to, as the corpus loader keyed it from the
   * lead run (corpusSiteKeyForRun); null when the visit was asked for a
   * `{label}`-generalized host, which names no site and must not become the
   * newest report of the apex it sits under.
   */
  siteKey: string | null;
  /** The lead run's published requested URL (origin and path, privacy-reduced). */
  requestedUrl: string;
  headline: string;
  tone: "alarm" | "warn" | "info" | "calm";
  scannedAt: string;
  reportType: "single" | "comparison";
  comparisonType: ComparisonType | null;
  thirdPartyRequests: number;
  trackerRequests: number;
  requestCapped: boolean;
  requestEvidenceComplete: boolean;
  successfulLoad: boolean;
};

export type HomepageFeaturedCard = {
  id: string;
  domain: string;
  siteLabel: string;
  headline: string;
  tone: HomepageReportSource["tone"];
  scannedAt: string;
  thirdPartyRequests: number;
  trackerRequests: number;
  requestCapped: boolean;
  requestEvidenceComplete: boolean;
};

export type HomepageFeaturedGroup = {
  id: string;
  label: string;
  items: HomepageFeaturedCard[];
};

export type HomepageLatestReport = {
  /** Registrable domain and public site-profile key. */
  domain: string;
  hostOnly?: boolean;
  latestReportId: string;
  scannedAt: string;
};

/**
 * A corpus site the scan form recognizes, with what its note says about the
 * site's newest report. Everything here is already public on the report.
 */
export type HomepageKnownSite = HomepageLatestReport & {
  /** The report's published requested URL: the page its evidence is for. */
  requestedUrl: string;
  /** The report's headline, verbatim: the field the featured cards carry. */
  headline: string;
  /** The Run control's mode the report came from; null for a kind the form cannot run. */
  runMode: RunMode | null;
};

/** A newer published visit may have a different final page and methodology. */
export type PublishedVisit = HomepageLatestReport & {
  canonicalDomain: string;
  finalUrl: string;
  archivedAt?: string;
  incompleteNetwork?: boolean;
  archiveId?: string;
};

export type HomeSite = HomepageKnownSite | PublishedVisit;
export type HomeLibrary = Omit<HomepageDiscovery, "knownSites"> & {
  knownSites: HomeSite[];
  sample: PublishedVisit | null;
};

export type HomepageDiscovery = {
  reportCount: number;
  latestReport: HomepageLatestReport | null;
  knownSites: HomepageKnownSite[];
  featuredGroups: HomepageFeaturedGroup[];
};

export const HOMEPAGE_FEATURED_MAX_PER_CATEGORY = 4;
export const HOMEPAGE_FEATURED_MAX_TOTAL = 12;

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function newestFirst(left: HomepageReportSource, right: HomepageReportSource): number {
  return timestamp(right.scannedAt) - timestamp(left.scannedAt) || right.id.localeCompare(left.id);
}

function preferredFeaturedReport(
  reports: HomepageReportSource[],
  featuredDomain: string
): HomepageReportSource | null {
  const matches = reports.filter(
    (report) => report.successfulLoad && domainsMatch(report.domain, featuredDomain)
  );
  if (matches.length === 0) return null;

  // Comparisons make the strongest guided examples; within the same report
  // kind, freshness and then the stable report id decide deterministically.
  return matches.sort((left, right) => {
    const reportTypeRank = Number(right.reportType === "comparison") - Number(left.reportType === "comparison");
    return reportTypeRank || newestFirst(left, right);
  })[0];
}

function toFeaturedCard(
  source: HomepageReportSource,
  siteLabel: string
): HomepageFeaturedCard {
  return {
    id: source.id,
    domain: source.domain,
    siteLabel,
    headline: source.headline,
    tone: source.tone,
    scannedAt: source.scannedAt,
    thirdPartyRequests: source.thirdPartyRequests,
    trackerRequests: source.trackerRequests,
    requestCapped: source.requestCapped,
    requestEvidenceComplete: source.requestEvidenceComplete
  };
}

/**
 * Select one card per populated category before selecting any category's
 * second card. With the current eight categories and twelve-card cap, every
 * category is represented once and four receive a second card.
 */
export function buildHomepageFeaturedGroups(
  config: FeaturedSiteConfig,
  reports: HomepageReportSource[]
): HomepageFeaturedGroup[] {
  const queues = config.categories.map((category) => ({
    id: category.id,
    label: category.label,
    items: config.sites
      .filter((site) => site.category === category.id)
      .map((site) => {
        const report = preferredFeaturedReport(reports, site.domain);
        return report ? toFeaturedCard(report, site.label) : null;
      })
      .filter((item): item is HomepageFeaturedCard => item !== null)
      .slice(0, HOMEPAGE_FEATURED_MAX_PER_CATEGORY)
  }));

  const selected = new Map<string, HomepageFeaturedCard[]>();
  const usedReportIds = new Set<string>();
  let total = 0;

  for (let round = 0; round < HOMEPAGE_FEATURED_MAX_PER_CATEGORY; round += 1) {
    for (const queue of queues) {
      if (total >= HOMEPAGE_FEATURED_MAX_TOTAL) break;
      const item = queue.items[round];
      if (!item || usedReportIds.has(item.id)) continue;
      usedReportIds.add(item.id);
      selected.set(queue.id, [...(selected.get(queue.id) ?? []), item]);
      total += 1;
    }
  }

  return queues.flatMap((queue) => {
    const items = selected.get(queue.id) ?? [];
    return items.length > 0 ? [{ id: queue.id, label: queue.label, items }] : [];
  });
}

export function buildHomepageDiscovery(
  config: FeaturedSiteConfig,
  reports: HomepageReportSource[]
): HomepageDiscovery {
  const successful = reports.filter((report) => report.successfulLoad).sort(newestFirst);
  const newestBySite = new Map<string, HomepageKnownSite>();

  for (const report of successful) {
    const domain = report.siteKey;
    if (!domain || newestBySite.has(domain)) continue;
    newestBySite.set(domain, {
      domain,
      latestReportId: report.id,
      scannedAt: report.scannedAt,
      requestedUrl: report.requestedUrl,
      headline: report.headline,
      runMode: reportRunMode(report)
    });
  }

  const knownSites = [...newestBySite.values()].sort((left, right) => left.domain.localeCompare(right.domain));
  const newestReport = successful[0];
  const latestDomain = newestReport ? newestReport.siteKey : null;

  return {
    reportCount: reports.length,
    latestReport:
      newestReport && latestDomain
        ? { domain: latestDomain, latestReportId: newestReport.id, scannedAt: newestReport.scannedAt }
        : null,
    knownSites,
    featuredGroups: buildHomepageFeaturedGroups(config, reports)
  };
}

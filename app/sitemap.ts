import type { MetadataRoute } from "next";
import { cases } from "@/lib/v3/cases/questions";
import { reportPagePath } from "@/lib/report-locator";
import { siteBaseUrl } from "@/lib/site-url";
import { siteProfilePath } from "@/lib/site-profile";
import { loadCorpusOverview } from "@/lib/corpus-overview";
import { newestSitemapDate, sitemapLastModified } from "@/lib/seo-metadata";
import { buildCategoryEvidencePages } from "@/lib/directory-view";
import { loadSeedSnapshotMap } from "@/lib/v3/public-seed-snapshot";

export const dynamic = "force-static";

const STATIC_EXPORT = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT === "1";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // The scanner/container origin is intentionally not a discovery surface.
  // Its report pages remain crawlable through direct links solely so crawlers
  // can read their noindex metadata and X-Robots-Tag.
  if (!STATIC_EXPORT) return [];

  const base = siteBaseUrl();
  const generatedAt = Date.now();
  const overview = await loadCorpusOverview();
  const published = loadSeedSnapshotMap();
  const corpusLastModified = newestSitemapDate(
    [...overview.entries.map((entry) => entry.scannedAt), ...Array.from(published.values(), (row) => row.scannedAt)],
    generatedAt
  );

  const entries: MetadataRoute.Sitemap = [
    {
      url: `${base}/`,
      ...(corpusLastModified ? { lastModified: corpusLastModified } : {}),
      changeFrequency: "weekly",
      priority: 1
    },
    {
      url: `${base}/directory/`,
      ...(corpusLastModified ? { lastModified: corpusLastModified } : {}),
      changeFrequency: "weekly",
      priority: 0.8
    },
    { url: `${base}/about/`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/investigate/`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${base}/v3/`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${base}/investigate/verify/`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${base}/investigate/live/`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/investigate/mozilla/`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/investigate/actions/`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${base}/investigate/privacy-steps/`, changeFrequency: "monthly", priority: 0.7 },
    ...cases.map(item => ({ url: `${base}/investigate/cases/${item.slug}/`, changeFrequency: "monthly" as const, priority: 0.7 })),
    { url: `${base}/glossary/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/methodology/`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/agents/`, changeFrequency: "weekly", priority: 0.5 },
    { url: `${base}/plugin/support/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/plugin/privacy/`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/plugin/terms/`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/privacy/`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/status/`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${base}/security/`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/corrections/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/corrections/v1-accuracy/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/corrections/privacy-replacement/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/corrections/policy-hub-reads/`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/catalog/`, changeFrequency: "monthly", priority: 0.55 }
  ];

  // The paginated directory routes are deliberately absent. /directory/ carries
  // every scanned site in one sortable table, so /directory/page/N/ renders the
  // same content and canonicalises to /directory/. They stay reachable, because
  // links and indexes already point at them, but advertising four aliases of one
  // page to a crawler is the duplicate-content claim the canonical exists to
  // withdraw.

  for (const category of buildCategoryEvidencePages(overview.entries)) {
    const lastModified = sitemapLastModified(category.lastScannedAt, generatedAt);
    entries.push({
      url: `${base}${category.path}/`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: "weekly",
      priority: 0.75
    });
  }

  const profileLastModified = new Map<string, Date | undefined>();
  for (const entry of overview.entries) {
    const profilePath = entry.siteKey === null ? null : siteProfilePath(entry.siteKey);
    if (!profilePath) continue;
    const scannedAt = sitemapLastModified(entry.scannedAt, generatedAt);
    if (!profileLastModified.has(profilePath)) profileLastModified.set(profilePath, undefined);
    if (!scannedAt) continue;
    const current = profileLastModified.get(profilePath);
    if (!current || scannedAt.getTime() > current.getTime()) profileLastModified.set(profilePath, scannedAt);
  }
  // Only existing static profiles include the newer visit. A snapshot by
  // itself never creates a profile route or changes an archived report date.
  for (const [site, visit] of published) {
    const profilePath = siteProfilePath(site);
    if (!profilePath || !profileLastModified.has(profilePath)) continue;
    const scannedAt = sitemapLastModified(visit.scannedAt, generatedAt);
    const current = profileLastModified.get(profilePath);
    if (scannedAt && (!current || scannedAt > current)) profileLastModified.set(profilePath, scannedAt);
  }
  for (const [profilePath, lastModified] of [...profileLastModified].sort(([left], [right]) => left.localeCompare(right))) {
    entries.push({
      url: `${base}${profilePath}/`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: "weekly",
      priority: 0.85
    });
  }

  // Only the static export serves committed report pages at /reports/:id/; the
  // Node app's share permalinks are random-ID and short-lived, so they are not
  // listed here. Runtime shares stay crawlable only so their noindex directive
  // can be read; they never enter this permanent discovery surface.
  // loadCorpusOverview already validated and filtered every committed report.
  // Reuse it here so the static route does not reread the full corpus during
  // export, which can exceed hosted build-route time limits as the corpus grows.
  for (const report of overview.sitemapReports) {
    const lastModified = sitemapLastModified(report.lastModifiedAt, generatedAt);
    entries.push({
      url: `${base}${reportPagePath(report.id)}/`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: "monthly",
      priority: 0.7
    });
  }

  return entries;
}

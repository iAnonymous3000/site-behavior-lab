import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import { formatEvidenceDate } from "@/lib/site-evidence-row";
import { publishedReportLink, publishedSummaryUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import { isNewerSeededV3Report } from "@/lib/v3/public-seed-snapshot";
import type { IndexedReportRowV3 } from "@/lib/v3/schema";

// A profile can combine aliases, but the scanner serves history for the
// original canonical domain. A standalone static export serves JSON and Markdown.
export function publishedObservation(snapshot: IndexedReportRowV3 | null, archivedAt: string | null) {
  if (!snapshot) return null;
  const location = { staticExport: STATIC_EXPORT, scanApiBase: LIVE_SCAN_API_BASE, basePath: STATIC_BASE_PATH };
  const report = publishedReportLink(snapshot.reportId, location);
  return {
    snapshot,
    newer: isNewerSeededV3Report(snapshot, archivedAt),
    date: formatEvidenceDate(snapshot.scannedAt),
    report,
    summaryHref: publishedSummaryUrl(snapshot.reportId, STATIC_BASE_PATH),
    historyHref: report.jsonOnly ? null
      : resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(snapshot.canonicalDomain)}`, location)
  };
}

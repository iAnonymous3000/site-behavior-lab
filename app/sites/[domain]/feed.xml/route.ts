import { publishedReportCorrections } from "@/lib/published-report-corrections";
import { loadCorpusOverview, type DirectoryEntry } from "@/lib/corpus-overview";
import { reportPagePath } from "@/lib/report-locator";
import { siteProfileKey } from "@/lib/site-profile";
import { plural } from "@/lib/text-format";
import { siteBaseUrl } from "@/lib/site-url";

export const dynamic = "force-static";
export const dynamicParams = false;

/**
 * Per-domain Atom feed: the same reviewed corpus entries the site history page
 * lists, newest first, so a site can be watched from any feed reader without
 * this project running notification infrastructure. Only corpus publications
 * appear here; live share reports stay unlisted by design.
 */

export async function generateStaticParams() {
  const { entries } = await loadCorpusOverview();
  return [...new Set(entries.map((entry) => entry.siteKey).filter((key): key is string => key !== null))].map(
    (domain) => ({ domain })
  );
}

export async function GET(_request: Request, context: { params: Promise<{ domain: string }> }) {
  const key = siteProfileKey((await context.params).domain);
  if (!key) return new Response("Not found", { status: 404 });
  const { entries } = await loadCorpusOverview();
  const matches = entries
    .filter((entry) => entry.siteKey === key)
    .sort((left, right) => Date.parse(right.scannedAt) - Date.parse(left.scannedAt));
  if (matches.length === 0) return new Response("Not found", { status: 404 });

  const base = siteBaseUrl();
  const profileUrl = `${base}/sites/${encodeURIComponent(key)}/`;
  const feedUrl = `${base}/sites/${encodeURIComponent(key)}/feed.xml`;
  const updated = matches.map(feedTimestamp).sort().at(-1)!;

  const feedEntries = matches
    .map((entry) => {
      const reportUrl = `${base}${reportPagePath(entry.id)}/`;
      return [
        "  <entry>",
        `    <id>${escapeXml(reportUrl)}</id>`,
        `    <title>${escapeXml(entry.headline)}</title>`,
        `    <link rel="alternate" type="text/html" href="${escapeXml(reportUrl)}"/>`,
        `    <published>${escapeXml(entry.scannedAt)}</published>`,
        `    <updated>${escapeXml(feedTimestamp(entry))}</updated>`,
        `    <summary>${escapeXml(entrySummary(entry))}</summary>`,
        "  </entry>"
      ].join("\n");
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escapeXml(`${key} archived site behavior reports`)}</title>
  <subtitle>Reviewed historical reports for ${escapeXml(key)}. The site profile links separately to any published v3 report.</subtitle>
  <id>${escapeXml(profileUrl)}</id>
  <author><name>Site Behavior Lab</name></author>
  <link rel="alternate" type="text/html" href="${escapeXml(profileUrl)}"/>
  <link rel="self" type="application/atom+xml" href="${escapeXml(feedUrl)}"/>
  <updated>${escapeXml(updated)}</updated>
${feedEntries}
</feed>
`;

  return new Response(xml, {
    headers: { "content-type": "application/atom+xml; charset=utf-8" }
  });
}

function entrySummary(entry: DirectoryEntry): string {
  const event = publishedReportCorrections(entry.id).currentSubjectEvent;
  if (!event) return measurementSummary(entry);
  const notice = `${event.eventId} · ${event.summary} ${event.detailsUrl}`;
  return event.state === "active" ? measurementSummary(entry) + " " + notice : notice;
}

function measurementSummary(entry: DirectoryEntry): string {
  // Cookie completeness is its own family: a visit can finish collecting
  // requests while cookie capture is cut short. Every other DirectoryEntry
  // consumer (the site profile, the directory index, and the category page)
  // renders "Not measured" in that case, and this feed was the one surface
  // stating the count as fact.
  const cookies = entry.cookieEvidenceComplete
    ? plural(entry.thirdPartyCookies, "third-party cookie")
    : "third-party cookies not measured";
  const requestPrefix = entry.requestEvidenceComplete ? "" : "at least ";
  // The summary opens with this count, so its hedge opens in upper case.
  // Each counted noun agrees with its count through the helper the report cards use.
  const metrics = `${entry.requestEvidenceComplete ? "" : "At least "}${plural(entry.thirdPartyRequests, "third-party request")}, ${requestPrefix}${plural(entry.trackerRequests, "third-party tracking-service request")}, ${cookies}.`;
  if (entry.requestEvidenceComplete) return metrics;
  // A failed visit (an error document or a blocked load) is why the counts are
  // floors, so say that rather than a capture loss the run did not record.
  const reason =
    entry.runOutcome !== "complete"
      ? "Visit did not complete"
      : `Request evidence incomplete${entry.capped ? " (recording capped)" : ""}`;
  return `${metrics} ${reason}. Request counts are lower bounds.`;
}

function feedTimestamp(entry: DirectoryEntry): string {
  const correction = publishedReportCorrections(entry.id).currentSubjectEvent;
  const parsed = Math.max(Date.parse(entry.scannedAt) || 0, Date.parse(correction?.publishedAt ?? "") || 0);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date(0).toISOString();
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { siteProfileComparableVisitsNote } from "@/lib/comparable-visits-note";
import { entryEligibleForCorpusRollups, loadCorpusOverview, type DirectoryEntry } from "@/lib/corpus-overview";
import { LIVE_RESCAN_HISTORY_CLAUSE } from "@/lib/live-rescan-copy";
import { reportPagePath } from "@/lib/report-locator";
import { scanPrefillHref } from "@/lib/scan-prefill";
import { conciseMetadataText, publicPageMetadata } from "@/lib/seo-metadata";
import { siteProfileKey, siteProfilePath } from "@/lib/site-profile";
import { formatDelta } from "@/lib/temporal-deltas";
import { safeNavigableHttpUrl } from "@/lib/report-url";
import { sitePagesBasePath, siteUrl } from "@/lib/site-url";
import { corpusCohortDifferences } from "@/lib/corpus-cohort";
import { displayHost, humanList, reportKindLabel } from "@/lib/text-format";
import { loadCommittedCorpusStats } from "@/lib/current-scan-cohort";
import { buildFrontPageRecord } from "@/lib/homepage-figures";
import { readStoredReportForId } from "@/lib/report-source";
import { siteNameStep } from "@/lib/site-name-size";
import { formatEvidenceDate as formatDate } from "@/lib/site-evidence-row";
import { formatReportTimestamp } from "@/lib/visit-timestamp";
import { publishedReportCorrections } from "@/lib/published-report-corrections";
import { publishedObservation } from "../published-observation";
import { findSeededV3SiteSnapshot } from "@/lib/v3/public-seed-snapshot";
import { formatIndexedCountV3, indexedSignalsV3 } from "@/lib/v3/count-format";
import { SAME_SITE_FORMATS_LABEL_V3, formatLoadOutcomeV3 } from "@/lib/v3/schema";
import { RecordLimits } from "@/app/_design/front-page-record";
import { RequestFigure } from "@/app/_design/request-figure";
import { SiteNameText } from "@/app/_design/site-name";
import { SiteChrome } from "../../_components/site-chrome";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";
import "@/app/_design/record.css";
import "@/app/_design/site.css";

export const dynamic = "force-static";
export const dynamicParams = false;

export async function generateStaticParams() {
  const { entries } = await loadCorpusOverview();
  return [...new Set(entries.map((entry) => entry.siteKey).filter((key): key is string => key !== null))].map(
    (domain) => ({ domain })
  );
}

export async function generateMetadata({ params }: { params: Promise<{ domain: string }> }): Promise<Metadata> {
  const profile = await loadProfile((await params).domain);
  if (!profile) {
    return {
      title: "Site history not found",
      alternates: { canonical: null },
      robots: { index: false, follow: false }
    };
  }
  const latest = profile.entries[0];
  const profilePath = siteProfilePath(profile.domain);
  const canonical = siteUrl(`${profilePath}/`);
  const visibleDomain = displayHost(profile.domain);
  const title = `What ${visibleDomain} loaded: website behavior history`;
  const description = conciseMetadataText(
    profile.observation?.newer
      ? `View the ${profile.observation.date} scan of ${visibleDomain} and browse archived visits through ${formatDate(latest.scannedAt)}.`
      : `Archived visit to ${visibleDomain} on ${formatDate(latest.scannedAt)}. ${latest.headline}`,
    160
  );
  return {
    ...publicPageMetadata({ title, description, path: `${profilePath}/` }),
    alternates: {
      canonical,
      types: {
        "application/atom+xml": siteUrl(`${profilePath}/feed.xml`)
      }
    }
  };
}

export default async function SiteProfilePage({ params }: { params: Promise<{ domain: string }> }) {
  const profile = await loadProfile((await params).domain);
  if (!profile) notFound();
  const latest = profile.entries[0];
  const compatibleChanges = profile.entries.filter((entry) => entry.sinceLastScan);
  const dates = new Map<string, number>();
  for (const entry of profile.entries) {
    const day = formatDate(entry.scannedAt);
    dates.set(day, (dates.get(day) ?? 0) + 1);
  }
  const visitDate = (value: string) => {
    const day = formatDate(value);
    return (dates.get(day) ?? 0) > 1 ? formatReportTimestamp(value) : day;
  };
  // The v1 and v2/r2 pairing identities hold different things constant (the
  // v1 key binds the Brave-list source and list count and lets only the
  // snapshot date drift; the v2 key omits all three), so the method note is
  // stated per era actually present among these pairs, exactly like the
  // archive's compare picker. One flat sentence here restated the v2 rule
  // over pairs that were all v1.
  const comparableEras = (["v1", "v2"] as const).filter((era) =>
    compatibleChanges.some((entry) => entry.comparisonHistoryEra === era)
  );
  const exactRescanUrl = safeNavigableHttpUrl(latest.requestedUrl) ? latest.requestedUrl : null;
  const rescanUrl = exactRescanUrl ?? `https://${profile.domain}/`;
  const rescanHref = scanPrefillHref(rescanUrl) ?? "/#scan";
  // One trend line must describe one methodology. entryEligibleForCorpusRollups
  // filters load state, capping, and consent arms but says nothing about the
  // measurement cohort, so a site scanned across a producer change had its v1
  // and v2 points joined into a single slope that no single methodology
  // produced. Plot one cohort and say when older points were left out.
  const sparklineCandidates = profile.entries.filter(entryEligibleForCorpusRollups);
  const sparklineCohortId = sparklineCandidates[0]?.corpusCohort.id ?? null;
  const sparklineEntries =
    sparklineCohortId === null
      ? []
      : sparklineCandidates.filter((entry) => entry.corpusCohort.id === sparklineCohortId);
  const sparklineOmittedCohortCount = sparklineCandidates.length - sparklineEntries.length;
  // HistorySparkline renders nothing below two points, so the note must be
  // gated on the SAME condition. It used to announce "The trend line covers
  // this site's 1 most recent reports" under a figure that was never drawn --
  // true for wikipedia.org and every other site whose newest cohort holds a
  // single report.
  const sparklineRendered = sparklineEntries.length >= 2;
  // And say what actually differs. The corpus cohort key splits on requested
  // GPC, schema revision, producer, catalog and taxonomy as well as
  // methodology, so "produced by a different methodology" was simply false for
  // omitted reports whose scanner disclosure is byte-for-byte identical to the
  // plotted one and which differ only in the GPC condition.
  const sparklineOmittedCohortNote = corpusCohortDifferences([
    ...new Map(
      sparklineCandidates.map((entry) => [entry.corpusCohort.id, entry.corpusCohort])
    ).values()
  ]);

  // The latest archived visit as a record: the report's request figure, its finding
  // sentence and its own limits, from the builder the homepage's record uses
  // (lib/homepage-figures.ts). It builds nothing for a withheld report, a
  // visit that did not load or one with no figure; the block then states what
  // it always stated, as text.
  const latestRead = await readStoredReportForId(latest.id);
  const record =
    latestRead.outcome === "found"
      ? buildFrontPageRecord(latest.id, latestRead.stored, await loadCommittedCorpusStats())
      : null;
  const siteName = displayHost(profile.domain);
  const nameStep = siteNameStep(siteName);
  const { observation } = profile;
  const deepSnapshot = observation?.snapshot;
  const signals = deepSnapshot && indexedSignalsV3(deepSnapshot);
  const archivePath = `${reportPagePath(latest.id)}/`;
  const publishedVisit = deepSnapshot && observation && (
    <section className="site-profile-section" aria-labelledby="deep-inspection-title">
      <p className="eyebrow">Published v3 report</p>
      <h2 id="deep-inspection-title">
        Lead visit · {formatLoadOutcomeV3(deepSnapshot.loadOutcome)}
        {deepSnapshot.networkProbeStatus === "partial" && " · partial request capture"}
        {deepSnapshot.networkProbeStatus === "unavailable" && " · request capture unavailable"}
      </h2>
      <p className="site-profile-visit">
        Measured {formatDate(deepSnapshot.scannedAt)} · {deepSnapshot.egressRegion} · {deepSnapshot.device}
        {signals?.typing ? ` · ${signals.typing} typing test transmission${deepSnapshot.keystrokeLeaksCount === 1 ? "" : "s"}` : ""}
        {signals?.cname ? ` · ${signals.cname} CNAME cloak${deepSnapshot.cnameCloaksCount === 1 ? "" : "s"}` : ""}
        {signals?.analytics ? ` · ${SAME_SITE_FORMATS_LABEL_V3} observed` : ""}
        {signals?.fingerprinting ? ` · ${signals.fingerprinting} elevated fingerprinting signal${deepSnapshot.fingerprintKindsCount === 1 ? "" : "s"} observed` : ""}
      </p>
      <dl className="site-profile-metrics">
        <div>
          <dt>Third-party domains</dt>
          <dd>
            {formatIndexedCountV3(deepSnapshot, "network", deepSnapshot.thirdPartyDomains, {
              formatNumber: (n) => n.toLocaleString("en-US")
            })}
          </dd>
        </div>
        <div>
          <dt>Total cookies</dt>
          <dd>
            {formatIndexedCountV3(deepSnapshot, "cookies", deepSnapshot.cookiesTotal, {
              formatNumber: (n) => n.toLocaleString("en-US")
            })}
          </dd>
        </div>
      </dl>
      {(!observation.newer || observation.historyHref) && (
        <div className="page-actions">
          {!observation.newer && (
            <>
              <a className="secondary-button" href={observation.report.href}>
                Open v3 report{observation.report.jsonOnly ? " (JSON)" : ""}
              </a>
              <a className="topbar-link" href={observation.summaryHref}>Read v3 summary (Markdown)</a>
            </>
          )}
          {observation.historyHref && (
            <a className="topbar-link" href={observation.historyHref}>View v3 history</a>
          )}
        </div>
      )}
    </section>
  );

  return (
    /* "da" opts this route into the direction A stylesheet (app/_design/). */
    <SiteChrome activeSection="/directory/" shellClassName="da">
      <div className="site-profile-page">
      <nav className="page-breadcrumbs" aria-label="Breadcrumb">
        <ol>
          <li><Link href="/" prefetch={false}>Home</Link></li>
          <li aria-hidden="true">/</li>
          <li><Link href="/directory/" prefetch={false}>Scanned sites</Link></li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">{displayHost(profile.domain)}</li>
        </ol>
      </nav>
      <header className="page-header">
        <p className="eyebrow">Curated public corpus · Site history</p>
        <h1 className={nameStep === "full" ? undefined : `a-site-${nameStep}`}>
          <SiteNameText name={siteName} />
        </h1>
        <p className="lede">
          {observation?.newer ? (
            <>Latest published visit · <time dateTime={observation.snapshot.scannedAt}>{observation.date}</time></>
          ) : (
            <>Latest archived visit · <time dateTime={latest.scannedAt}>{visitDate(latest.scannedAt)}</time></>
          )}
        </p>
        <p className="page-meta">
          The archive contains reviewed reports published into the curated public corpus.{" "}
          {observation && "The v3 report uses a different method and stays separate from the archive trends. "}
          {LIVE_RESCAN_HISTORY_CLAUSE}.
        </p>
        <div className="page-actions">
          {observation?.newer ? (
            <>
              <a className="primary-button" href={observation.report.href}>
                Open latest evidence{observation.report.jsonOnly ? " (JSON)" : ""}
              </a>
              <a className="topbar-link" href={observation.summaryHref}>Read v3 summary (Markdown)</a>
            </>
          ) : (
            <Link className="primary-button" href={archivePath} prefetch={false}>Open latest evidence</Link>
          )}
          <Link className="secondary-button" href={rescanHref} prefetch={false}>
            {!exactRescanUrl ? "Scan this site again" : observation?.newer ? "Scan the archived address again" : "Scan this exact route again"}
          </Link>
          <a className="topbar-link" href="#history">Archive history</a>
          <a className="topbar-link" href={`${sitePagesBasePath()}${siteProfilePath(profile.domain)}/feed.xml`}>
            Archive Atom feed
          </a>
        </div>
      </header>

      {observation?.newer && publishedVisit}

      <section className={`site-profile-current${record ? " a-fpr" : ""}`} aria-labelledby="current-title">
        <div className={record ? "a-fpr-text" : undefined}>
          <p className="eyebrow">Latest archived visit</p>
          <h2 id="current-title" className={record ? "a-fpr-find" : undefined}>
            {record ? record.headline : latest.headline}
          </h2>
          {record && <RecordLimits record={record} />}
          <p className="site-profile-visit">
            <Link href={archivePath} prefetch={false}>Open archived report · {visitDate(latest.scannedAt)}</Link>{" "}
            · {reportKindLabel(latest)} · {latest.device}
            {!latest.requestEvidenceComplete && (
              <> · <IncompleteEvidenceChip capped={latest.capped} failed={latest.runOutcome !== "complete"} /></>
            )}
          </p>
        </div>
        <dl className="site-profile-metrics">
          <div>
            <dt>Third-party requests</dt>
            <dd>{!latest.requestEvidenceComplete && "at least "}{latest.thirdPartyRequests.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Third-party tracking-service requests</dt>
            <dd>{!latest.requestEvidenceComplete && "at least "}{latest.trackerRequests.toLocaleString()}</dd>
          </div>
          {/* The directory and the category pages already withhold this count
              when the cookie family was censored mid-collection. Publishing a
              bare number here made the two surfaces disagree about the same
              record (live example: /sites/usatoday.com/ showed 208 while
              /directory/ showed "Not measured" for that exact report). */}
          <div>
            <dt>Third-party cookies</dt>
            <dd>{latest.cookieEvidenceComplete ? latest.thirdPartyCookies.toLocaleString() : "Not measured"}</dd>
          </div>
        </dl>
        {record && <RequestFigure figure={record.figure} notMeasured={record.notMeasured} />}
      </section>

      {!observation?.newer && publishedVisit}

      {compatibleChanges.length > 0 && (
        <section className="site-profile-section" aria-labelledby="changes-title">
          <p className="eyebrow">Comparable archived visits</p>
          <h2 id="changes-title">Observed differences across comparable visits</h2>
          <ul className="site-change-list">
            {compatibleChanges.map((entry) => (
              <li key={entry.id}>
                <Link href={`${reportPagePath(entry.id)}/`} prefetch={false}>{visitDate(entry.scannedAt)}</Link>
                <span>{formatSince(entry, visitDate)}</span>
              </li>
            ))}
          </ul>
          {comparableEras.map((era) => (
            <p className="site-profile-note a-lim" key={era}>
              {siteProfileComparableVisitsNote(era)}
            </p>
          ))}
        </section>
      )}

      <section className="site-profile-section" id="history" aria-labelledby="history-title">
        <p className="eyebrow">Archive timeline</p>
        <h2 id="history-title">{profile.entries.length} {profile.entries.length === 1 ? "report" : "reports"}</h2>
        <HistorySparkline entries={sparklineEntries} />
        {sparklineOmittedCohortCount > 0 && (
          <p className="muted a-lim">
            {sparklineRendered
              ? `The trend line covers this site's ${sparklineEntries.length} most recent eligible archived reports from one measurement cohort. `
              : `No trend line: this site's newest eligible archive cohort holds ${
                  sparklineEntries.length === 1 ? "only one report" : "no comparable report"
                }. `}
            {sparklineOmittedCohortCount}{" "}
            {sparklineOmittedCohortCount === 1 ? "other report was" : "other reports were"} measured under{" "}
            {`${
              sparklineOmittedCohortNote.length > 0
                ? humanList(sparklineOmittedCohortNote, sparklineOmittedCohortNote.length)
                : "a different measurement cohort"
            }, so ${
              sparklineOmittedCohortCount === 1 ? "it is" : "they are"
            } listed below rather than joined to one line.`}
          </p>
        )}
        {/* A table, not a list of cards. Seven cards for github.com carried
            the identical headline sentence seven times while the numbers that
            differ between visits sat in their small print; a reader comparing
            visits reads down a column. The lead finding for each visit is
            still one click away on the report itself. */}
        <div className="site-history-table-wrap">
          <table className="site-history-table">
            <caption className="visually-hidden">
              Every archived report for {displayHost(profile.domain)}, newest first: its date, what kind of visit
              it was, its request counts as recorded, its third-party cookie count and its schema. Its request
              counts are lower bounds where the visit was incomplete.
            </caption>
            <thead>
              <tr>
                <th scope="col">Visit</th>
                <th scope="col">Kind</th>
                <th scope="col" className="num">Third-party requests</th>
                <th scope="col" className="num">Third-party tracking-service requests</th>
                <th scope="col" className="num">Third-party cookies</th>
                <th scope="col">Schema</th>
              </tr>
            </thead>
            <tbody>
              {profile.entries.map((entry) => (
                <tr key={entry.id}>
                  <th scope="row">
                    <Link href={`${reportPagePath(entry.id)}/`} prefetch={false}>{visitDate(entry.scannedAt)}</Link>
                    <TimelineCorrection id={entry.id} />
                    {!entry.requestEvidenceComplete && (
                      <div>
                        <IncompleteEvidenceChip capped={entry.capped} failed={entry.runOutcome !== "complete"} />
                      </div>
                    )}
                  </th>
                  {/* data-label repeats the column's heading, for the narrow
                      layout where each visit is a block. */}
                  <td data-label="Kind">{reportKindLabel(entry)} · {entry.device}</td>
                  <td className="num" data-label="Third-party requests">
                    {!entry.requestEvidenceComplete && "at least "}{entry.thirdPartyRequests.toLocaleString()}
                  </td>
                  <td className="num" data-label="Third-party tracking-service requests">
                    {!entry.requestEvidenceComplete && "at least "}{entry.trackerRequests.toLocaleString()}
                  </td>
                  <td className="num" data-label="Third-party cookies">
                    {entry.cookieEvidenceComplete ? entry.thirdPartyCookies.toLocaleString() : "Not measured"}
                  </td>
                  <td data-label="Schema">schema {entry.schemaVersion}{entry.schemaRevision ? `.r${entry.schemaRevision}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </div>
    </SiteChrome>
  );
}

function TimelineCorrection({ id }: { id: string }) {
  const event = publishedReportCorrections(id).currentSubjectEvent;
  if (!event) return null;
  return <div>
    <a href={`${sitePagesBasePath()}/corrections/#${event.eventId}`}>
      {event.state === "active" ? "Clarification" : event.state} · {event.eventId}
    </a>
  </div>;
}

async function loadProfile(rawDomain: string) {
  const key = siteProfileKey(rawDomain);
  if (!key) return null;
  const { entries } = await loadCorpusOverview();
  const matches = entries
    .filter((entry) => entry.siteKey === key)
    .sort((left, right) => Date.parse(right.scannedAt) - Date.parse(left.scannedAt));
  if (!matches.length) return null;
  const observation = publishedObservation(findSeededV3SiteSnapshot(key), matches[0].scannedAt);
  return { domain: key, entries: matches, observation };
}

/**
 * The two-word chip is the visible label; the sentence that says what it means goes in
 * the reading order rather than a `title`. A pointer tooltip on a non-focusable span is
 * unreachable by touch and by keyboard, and screen readers skip `title` when the element
 * already has text. lib/accessibility-contract.test.ts bans this pattern elsewhere.
 */
function IncompleteEvidenceChip({ capped, failed }: { capped: boolean; failed: boolean }) {
  // A failed visit is named as such: its counts are floors because the load
  // did not complete, not because of a capture loss the run never recorded.
  return (
    <span className="capped-chip">
      {failed ? "visit did not complete" : capped ? "recording capped" : "request evidence incomplete"}
      <span className="visually-hidden print-text-equivalent">
        {failed
          ? ": this visit returned an error document or was blocked, so its request counts are lower bounds, its cookie count is not measured, and it is excluded from the medians and since-last-scan deltas."
          : capped
            ? ": this visit hit the exact request-recording cap, so its request counts are lower bounds and it is excluded from the medians and since-last-scan deltas."
            : ": this visit has incomplete request evidence from another bounded capture loss, so its request counts are lower bounds and it is excluded from the medians and since-last-scan deltas."}
      </span>
    </span>
  );
}

/**
 * Dependency-free inline sparkline over eligible passive visits only. Consent
 * interaction arms, failed loads, and incomplete recordings remain visible in
 * the evidence timeline below, but must never be plotted as one trend series.
 */
function HistorySparkline({ entries }: { entries: DirectoryEntry[] }) {
  // `entries` arrive newest first; plot chronologically.
  const points = [...entries].reverse().map((entry) => entry.thirdPartyRequests);
  if (points.length < 2) return null;
  const width = 240;
  const height = 48;
  const pad = 4;
  const max = Math.max(...points, 1);
  const step = (width - 2 * pad) / (points.length - 1);
  const coords = points.map((value, index) => ({
    x: Number((pad + index * step).toFixed(1)),
    y: Number((height - pad - (value / max) * (height - 2 * pad)).toFixed(1))
  }));
  const last = coords[coords.length - 1];
  return (
    <figure className="site-sparkline">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="img"
        aria-label={`Third-party requests across ${points.length} reports, oldest to newest: ${points.join(", ")}.`}
      >
        <polyline
          points={coords.map((point) => `${point.x},${point.y}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <circle cx={last.x} cy={last.y} r="2.5" fill="currentColor" />
      </svg>
      <figcaption>
        Third-party requests in successful, complete passive visits, oldest to newest. The full mixed evidence
        timeline remains below.
      </figcaption>
    </figure>
  );
}

function formatSince(entry: DirectoryEntry, visitDate: (value: string) => string): string {
  const delta = entry.sinceLastScan;
  if (!delta) return "";
  return `${formatMetricDelta(delta.thirdPartyRequests, "third-party requests")}, ${formatMetricDelta(
    delta.trackerRequests,
    "third-party tracking-service requests"
  )} compared with ${visitDate(delta.previousScannedAt)}`;
}

function formatMetricDelta(value: number, label: string): string {
  return value === 0 ? `no change in ${label}` : `${formatDelta(value)} ${label}`;
}

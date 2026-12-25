"use client";

import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  PageGraphR2UploadButton,
  ReportUploadButton,
  type PageGraphUploadSelection
} from "./_components/file-upload-button";
import { ScanControls } from "./_components/scan-controls";
import { SiteChrome } from "./_components/site-chrome";
import { ScanRecoveryBanner } from "./_components/scan-recovery-banner";
import { useScanRuntime } from "./_hooks/use-scan-runtime";
import {
  LIVE_SCAN_API_BASE,
  LIVE_SCAN_ENABLED,
  STATIC_BASE_PATH,
  STATIC_EXPORT,
  clientReportRuntime,
  staticAssetPath
} from "./client-runtime";
import { corpusCohortDifferences } from "@/lib/corpus-cohort-differences";
import type { CorpusCohortIdentity } from "@/lib/corpus-cohort";
import { committedReportLocation } from "@/lib/report-locator";
import { SCAN_CHECKS } from "@/lib/scan-checks";
import {
  LatestClientOperation,
  MAX_DIRECTORY_JSON_BYTES,
  clientReadMessage,
  fetchJsonWithPolicy,
  parseJsonTextWithPolicy
} from "@/lib/client-fetch-policy";
import {
  BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES,
  BROWSER_V3_SCAN_RESPONSE_MAX_BYTES
} from "@/lib/report-resource-limits";
import { ClientFileTooLargeError, readClientFileText } from "@/lib/client-file-policy";
import { isStaticReportManifest } from "@/lib/static-report-manifest-guard";
import type { HomeLibrary, HomepageFeaturedGroup } from "@/lib/homepage-discovery";
import { OPEN_LATEST_REPORT_LABEL } from "@/lib/homepage-labels";
import { plural } from "@/lib/text-format";
import { readLoadedReport, asLocalReport } from "@/lib/client-report-reader";
// Type-only: the deep reader module stays lazy-loaded (client-report-reader);
// a type import is erased at build time and adds nothing to the bundle.
import type { LoadedReport } from "@/lib/scan-report-view";
import type { StaticReportManifestEntry } from "@/lib/types";
import { publishedReportLink, publishedSummaryUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import type { ScanReportV3 } from "@/lib/v3/schema";

type ArchiveState = null | "loading" | { error: string } | {
  Gallery: typeof import("./_components/static-gallery").StaticReportGallery;
  reports: StaticReportManifestEntry[];
};
const LazyReportRenderer = lazy(() =>
  import("./_components/report-renderer").then((module) => ({ default: module.ReportRenderer }))
);
const prepareViewer = () =>
  import("./_components/v3/ReportViewV3").then(module => ({ default: module.ReportViewV3 }));
const LazyReportViewV3 = lazy(prepareViewer);

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

// Offer questions to investigate. Findings belong to one dated visit and
// can differ across visits, even to the same address.
const EXAMPLES = [
  { url: "weather.gov", hint: "Review third-party services" },
  { url: "webmd.com", hint: "Explore third-party requests" },
  { url: "coolmathgames.com", hint: "See which services loaded" },
  { url: "capitalone.com", hint: "Inspect domain aliases" },
  { url: "homedepot.com", hint: "Look at advertising events" },
  { url: "wikipedia.org", hint: "Trace request destinations" }
];

export type CorpusHighlights = {
  /** Distinct real sites represented by any committed attempt. */
  attemptedSiteCount: number;
  /** Attempted sites with at least one successful load, capped recordings included. */
  loadedSiteCount: number;
  /** Attempted sites with no successful load in the committed corpus. */
  failedSiteCount: number;
  /** Successfully loaded sites with at least one request-capped recording. */
  cappedSiteCount: number;
  /** Sites eligible for the cross-version category medians. */
  eligibleSiteCount: number;
  /** Distinct methodology cohorts those eligible sites span, one per category. */
  eligibleCohortCount: number;
  categoryCount: number;
  topCategories: { label: string; medianTrackers: number; cohort: CorpusCohortIdentity }[];
};

type SiteBehaviorAppProps = {
  approvedUse?: string | null;
  corpusHighlights?: CorpusHighlights | null;
  /** Small server-selected homepage payload; never the full report manifest. */
  homepageDiscovery?: HomeLibrary | null;
  /** What a scan does to the page, rendered by the server page (app/page.tsx). */
  scanDisclosure?: ReactNode;
  /** What one controlled visit records, rendered by the server page, for the first screen. */
  visitRecords?: ReactNode;
  /** The latest report as a record, rendered by the server page, or null. */
  frontRecord?: ReactNode;
  /** Each featured report's marks by report id, rendered by the server page. */
  rowMarks?: Record<string, ReactNode>;
  /** The key under the site rows, rendered by the server page. */
  rowKey?: ReactNode;
};

export function SiteBehaviorApp({
  approvedUse,
  corpusHighlights = null,
  homepageDiscovery = null,
  scanDisclosure = null,
  visitRecords = null,
  frontRecord = null,
  rowMarks = {},
  rowKey = null
}: SiteBehaviorAppProps) {
  const {
    form,
    setForm,
    loaded,
    setLoaded,
    liveV3Result,
    setLiveV3Result,
    error,
    setError: setRuntimeError,
    loading,
    setLoading,
    scanning,
    submitted, submittedUrl, lastSharePath, clearScanFeedback, reviewNotice, forgetLastLink,
    scanNotice,
    turnstileResetNonce,
    setTurnstileToken,
    urlNotice,
    urlError,
    prefilledUrl,
    clearUrlNotice,
    policy,
    scannerStatus,
    statusLabel,
    retryScannerHealth,
    prepareVisit,
    reviewUrl,
    reviewRemoved,
    closeReview,
    confirmVisit,
    useExample,
    updateAccessKey,
    cancelActiveScan,
    dismissBanner
  } = useScanRuntime({ reportPage: false, initialLoaded: null, initialError: null, initialLoading: false, prepareViewer });
  const {
    gpcComparisonEnabled,
    shieldsComparisonEnabled,
    liveApiServesReportPages,
    scannerRequiresAccessKey,
    turnstileRequired,
    turnstileUnsupported,
    awaitingTurnstile,
    awaitingScannerHealth,
    scannerUnavailable,
    scanBlocked,
    shareReportMaxAgeDays
  } = policy;
  const [archive, setArchive] = useState<ArchiveState>(null);
  const [uploadedV3, setUploadedV3] = useState<{ report: ScanReportV3; originalFile: File } | null>(null);
  const reportRegionRef = useRef<HTMLElement | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const lastLink = lastSharePath && !liveV3Result ? resolveV3DynamicPageUrl(lastSharePath, V3_LOCATION) : null;
  function setError(message: string | null) {
    clearScanFeedback();
    setRuntimeError(message);
  }
  const recoveryBannerRef = useRef<HTMLElement | null>(null);
  const archiveOperationRef = useRef<LatestClientOperation | null>(null);
  const reportOpenOperationRef = useRef<LatestClientOperation | null>(null);
  if (!archiveOperationRef.current) archiveOperationRef.current = new LatestClientOperation();
  if (!reportOpenOperationRef.current) reportOpenOperationRef.current = new LatestClientOperation();
  const archiveOperation = archiveOperationRef.current;
  const reportOpenOperation = reportOpenOperationRef.current;

  const sample = homepageDiscovery?.sample;
  const sampleLink = sample && publishedReportLink(sample.latestReportId, V3_LOCATION);
  const activeV3Report = liveV3Result?.report ?? uploadedV3?.report ?? null;
  const activeV3OriginalFile = liveV3Result ? null : (uploadedV3?.originalFile ?? null);
  const activeV3Permalink = liveV3Result
    ? resolveV3DynamicPageUrl(liveV3Result.sharePath, V3_LOCATION)
    : null;

  useEffect(() => () => {
    archiveOperation.cancel();
    reportOpenOperation.cancel();
  }, [archiveOperation, reportOpenOperation]);

  // Every producer replaces the workbench state with a report. Announce that
  // transition at the shared result boundary instead of leaving focus on a
  // submit/upload control that may have disappeared.
  useEffect(() => {
    if (loaded) {
      reportRegionRef.current?.focus();
      reportRegionRef.current?.scrollIntoView({ block: "start" });
    }
  }, [loaded]);

  useEffect(() => {
    if (loaded) {
      setUploadedV3(null);
      setLiveV3Result(null);
    }
  }, [loaded, setLiveV3Result]);

  useEffect(() => {
    if (activeV3Report) {
      reportRegionRef.current?.focus();
      reportRegionRef.current?.scrollIntoView({ block: "start" });
    }
  }, [activeV3Report]);

  // Cancelling or failing removes the focused progress panel. Hand focus to
  // the banner once, then let the visitor navigate within it.
  const bannerMessage = error ?? scanNotice;
  const lastBanner = useRef<string | null>(null);
  useEffect(() => {
    if (bannerMessage && lastBanner.current !== bannerMessage) recoveryBannerRef.current?.focus();
    lastBanner.current = bannerMessage;
  }, [bannerMessage]);

  async function loadStaticArchive() {
    if (!STATIC_EXPORT || (archive && (archive === "loading" || "reports" in archive))) return;
    await archiveOperation.run(
      async (signal) => {
        const [{ StaticReportGallery }, payload] = await Promise.all([
          import("./_components/static-gallery"),
          fetchJsonWithPolicy(staticAssetPath("/reports/index.json"), { cache: "no-store" }, {
            label: "Generated report index",
            maxBytes: MAX_DIRECTORY_JSON_BYTES,
            signal,
            httpError: () => new Error("Report manifest unavailable.")
          })
        ]);
        if (!isStaticReportManifest(payload)) throw new Error("Generated report index was not valid.");
        return { Gallery: StaticReportGallery, reports: payload.reports };
      },
      {
        onStart: () => setArchive("loading"),
        onSuccess: result => setArchive(result),
        onError: error => setArchive({
          error: clientReadMessage(error, "Saved-report tools could not load. Check your connection and try again.")
        })
      }
    );
  }

  function clearEvidenceFragment() {
    // A fragment from another file must never silently select an arm or
    // filter the evidence of this report.
    if (window.location.hash.startsWith("#evidence=")) {
      window.history.replaceState(window.history.state, "", window.location.href.split("#")[0]);
    }
  }

  function showOpenedReport(report: LoadedReport) {
    clearEvidenceFragment();
    setLoaded(report);
  }

  async function loadReportFile(file: File | null) {
    if (!file) return;
    await reportOpenOperation.run(
      async (signal) => {
        const contents = await readClientFileText(file, {
          label: "This report JSON",
          maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
          signal
        });
        const payload = parseJsonTextWithPolicy(contents, "This report JSON");
        signal.throwIfAborted();
        if (payload && typeof payload === "object" && (payload as { schemaVersion?: unknown }).schemaVersion === 3) {
          const { validateReportEvidenceV3 } = await import("@/lib/v3/summary-evidence");
          signal.throwIfAborted();
          const issues = validateReportEvidenceV3(payload, "reader");
          if (issues.length > 0) {
            throw new Error(`This report could not be opened. ${issues[0]}`);
          }
          await prepareViewer();
          signal.throwIfAborted();
          clearEvidenceFragment();
          setLoaded(null);
          setLiveV3Result(null);
          // ReportViewV3 projects through toPublicScanReportV3 while retaining
          // the selected File object so an original-file fallback uses its real
          // byte size and serves exact unmodified bytes (including any UTF-8 BOM).
          setUploadedV3({ report: payload as ScanReportV3, originalFile: file });
          return null;
        }
        const utf8Bytes = Math.max(file.size, new TextEncoder().encode(contents).byteLength);
        if (utf8Bytes > BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES) {
          throw new ClientFileTooLargeError(
            utf8Bytes,
            BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES,
            "This report JSON"
          );
        }
        const read = await readLoadedReport(payload, "This report JSON");
        signal.throwIfAborted();
        if (!read.ok) throw new Error(read.message);
        return asLocalReport(read.loaded);
      },
      {
        onStart: () => {
          setLoading(true);
          setError(null);
          setLoaded(null);
          setLiveV3Result(null);
          setUploadedV3(null);
        },
        onSuccess: (next) => {
          if (next) showOpenedReport(next);
        },
        onError: (readError: unknown) => {
          setError(clientReadMessage(readError, "Report JSON could not be opened. Check your connection and try reopening the file."));
        },
        onSettled: () => setLoading(false)
      }
    );
  }

  async function loadPageGraphFile(selection: PageGraphUploadSelection) {
    await reportOpenOperation.run(
      async (signal) => {
        // Code-split the strict r2 importer and graph parser so neither affects
        // the first-load bundle. The importer verifies the digest-bound sidecar.
        const { readPageGraphUpload } = await import("@/lib/pagegraph-client-import");
        const opened = await readPageGraphUpload(selection, signal);
        signal.throwIfAborted();
        return opened;
      },
      reportOpenHandlers("The PageGraph capture pair could not be opened.")
    );
  }

  function reportOpenHandlers(fallbackMessage: string) {
    return {
      onStart: () => {
        setLoading(true);
        setError(null);
        setLoaded(null);
        setLiveV3Result(null);
        setUploadedV3(null);
      },
      onSuccess: showOpenedReport,
      onError: (readError: unknown) => {
        setError(clientReadMessage(readError, fallbackMessage));
      },
      onSettled: () => setLoading(false)
    };
  }

  function surfaceReportOperationError(message: string) {
    reportOpenOperation.cancel();
    setLoading(false);
    setError(message);
  }

  function acceptCreatedComparison(comparison: LoadedReport) {
    reportOpenOperation.cancel();
    setLoading(false);
    setError(null);
    setLiveV3Result(null);
    setUploadedV3(null);
    showOpenedReport(comparison);
  }

  function backToLibrary() {
    setLoaded(null);
    setLiveV3Result(null);
    setUploadedV3(null);
    window.requestAnimationFrame(() => {
      reportRegionRef.current?.focus();
      reportRegionRef.current?.scrollIntoView({ block: "start" });
    });
  }

  const statusClassName = `status-pill${STATIC_EXPORT ? " status-pill-static" : ""}${
    LIVE_SCAN_ENABLED ? " status-pill-live" : ""
  }`;
  const scanControls = (
    <ScanControls
      form={form}
      setForm={setForm}
      onPlan={prepareVisit}
      reviewUrl={reviewUrl}
      reviewRemoved={reviewRemoved}
      onBack={closeReview}
      onConfirm={() => {
        reportOpenOperation.cancel();
        setUploadedV3(null);
        confirmVisit();
      }}
      loading={loading}
      scanBlocked={scanBlocked}
      urlNotice={urlNotice}
      urlError={urlError}
      clearUrlNotice={clearUrlNotice}
      scannerStatus={scannerStatus}
      scannerStatusError={scannerUnavailable}
      onRetryScannerHealth={retryScannerHealth}
      turnstileRequired={turnstileRequired}
      turnstileResetNonce={turnstileResetNonce}
      onTurnstileToken={setTurnstileToken}
      turnstileUnsupported={turnstileUnsupported}
      awaitingTurnstile={awaitingTurnstile}
      gpcComparisonEnabled={gpcComparisonEnabled}
      shieldsComparisonEnabled={shieldsComparisonEnabled}
      awaitingScannerHealth={awaitingScannerHealth}
      scannerRequiresAccessKey={scannerRequiresAccessKey}
      onAccessKeyChange={updateAccessKey}
      examples={EXAMPLES}
      onPickExample={useExample}
      knownSites={homepageDiscovery?.knownSites ?? []}
      prefilledUrl={prefilledUrl}
      shareReportMaxAgeDays={shareReportMaxAgeDays}
      disclosure={scanDisclosure}
    />
  );
  const scanForm = (
    <div className="scan-panel-stack">
      {scanControls}
      {/* After the form in the source, so a phone reads it after More
          options; a wide screen lays it in the limit column under the scan
          disclosure (app/_design/home.css). */}
      {visitRecords}
    </div>
  );

  return (
    <SiteChrome
      activePath="/"
      actions={
        <span className={statusClassName}>
          <span className="status-dot" />
          {statusLabel}
        </span>
      }
      skipToId="scan"
      /* "da" opts this route into the direction A stylesheet (app/_design/). */
      shellClassName="da"
    >
      <section className="scan-workbench" id="scan" tabIndex={-1} aria-label="Find a report or plan a visit">
        <div className="workbench-lede">
          <h1>See what a site does.</h1>
          <p>
            Find a saved report or plan a visit to see what a page loads, stores and sends.
          </p>
          {sample && sampleLink && (
            <div className="sample-report-links">
              <a className="sample-report-link" href={sampleLink.href}>
                View a sample report{sampleLink.jsonOnly ? " (JSON)" : ""} <span aria-hidden="true">→</span>
              </a>
              <a className="sample-report-link" href={publishedSummaryUrl(sample.latestReportId, STATIC_BASE_PATH)}>
                Read summary (Markdown)
              </a>
            </div>
          )}
        </div>
        {LIVE_SCAN_ENABLED ? (
          scanForm
        ) : (
          <>
            <StaticPublicPanel onUploadReport={loadReportFile} onUploadError={surfaceReportOperationError} />
            {visitRecords}
          </>
        )}
      </section>

      <span className={reviewNotice ? "scanner-status-note" : "visually-hidden"} role="status">{reviewNotice}</span>
      {lastLink && (
        <div className="homepage-discovery-actions">
          <a href={lastLink} className="secondary-button">Your last unlisted report</a>
          <button type="button" className="ghost-button" onClick={forgetLastLink}>Forget link in this tab</button>
        </div>
      )}
      <ScanRecoveryBanner
        bannerRef={recoveryBannerRef}
        error={error}
        notice={scanNotice}
        address={submittedUrl}
        onDismiss={() => {
          if (submittedUrl) return dismissBanner();
          setError(null);
          const target = document.getElementById("report-tools") ?? document.getElementById("report");
          target?.focus();
        }}
      />

      <section aria-label="Results" id="report" ref={reportRegionRef} tabIndex={-1}>
        {(activeV3Report || loaded) && !loading && (
          <div className="homepage-discovery-actions">
            <button type="button" className="secondary-button" onClick={backToLibrary}>Back to library</button>
          </div>
        )}
        {activeV3Report && !loaded && !loading && (
          <ReportBoundary key={activeV3Report.reportId} permalink={activeV3Permalink}>
            <Suspense fallback={<p className="muted">Preparing your report…</p>}>
              <LazyReportViewV3
                approvedUse={approvedUse}
                key={activeV3Report.reportId}
                embedded
                shareActions={activeV3Permalink ? (
                  <>
                    <a className="primary-button" href={activeV3Permalink}>Open permalink</a>
                    <SharePermalinkCopyButton href={activeV3Permalink} />
                  </>
                ) : null}
                localOnly={!activeV3Permalink}
                originalFile={activeV3OriginalFile}
                report={activeV3Report}
                expiresAt={liveV3Result?.expiresAt}
              />
            </Suspense>
          </ReportBoundary>
        )}
        {!activeV3Report && (
          <>
            {!loaded && !loading && frontRecord}
            {!loaded && !loading && (
              <EmptyState
                rowMarks={rowMarks}
                toolsOpen={toolsOpen} onToolsOpen={setToolsOpen}
                rowKey={rowKey}
                onUploadReport={loadReportFile}
                onUploadPageGraph={loadPageGraphFile}
                onUploadError={surfaceReportOperationError}
                onCreateComparison={acceptCreatedComparison}
                liveScanEnabled={LIVE_SCAN_ENABLED}
                staticExport={STATIC_EXPORT}
                archive={archive}
                homepageDiscovery={homepageDiscovery}
                corpusHighlights={corpusHighlights}
                onLoadArchive={() => void loadStaticArchive()}
              />
            )}
          </>
        )}
        {loading && (
          <LoadingState
            mode={submitted?.mode ?? "opening"}
            address={submittedUrl}
            activeInputProbe={submitted?.activeInputProbe ?? false}
            onCancel={scanning ? cancelActiveScan : undefined}
          />
        )}
        {loaded && (
          <ReportBoundary permalink={null}>
            <Suspense fallback={<p className="muted">Preparing the evidence explorer…</p>}>
              <LazyReportRenderer loaded={loaded} liveApiServesReportPages={liveApiServesReportPages} />
            </Suspense>
          </ReportBoundary>
        )}
      </section>
    </SiteChrome>
  );
}

// Keep the result link and the library reachable if rendering fails.
class ReportBoundary extends Component<{ permalink: string | null; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <p role="alert">
      The report viewer could not open. {this.props.permalink
        ? <><a href={this.props.permalink}>Open the completed report</a> or save this link before reloading.</>
        : "Keep the original file and reload this page to try again."}
    </p>;
  }
}

function SharePermalinkCopyButton({ href }: { href: string }) {
  const [message, setMessage] = useState("Copy link");
  useEffect(() => {
    if (message === "Copy link") return;
    const reset = window.setTimeout(() => setMessage("Copy link"), 2500);
    return () => window.clearTimeout(reset);
  }, [message]);

  async function copyPermalink() {
    const absolute =
      typeof window !== "undefined" ? new URL(href, window.location.origin).toString() : href;
    try {
      await navigator.clipboard.writeText(absolute);
      setMessage("Copied");
    } catch {
      setMessage("Copy failed");
    }
  }

  return (
    <button
      className="secondary-button"
      type="button"
      aria-live="polite"
      onClick={() => void copyPermalink()}
    >
      {message}
      <span className="visually-hidden"> (share link)</span>
    </button>
  );
}

/**
 * The homepage sums per-category medians that each belong to ONE cohort, so
 * when the tiles span cohorts it must say so. Naming the cause matters: the
 * cohort key covers schema, methodology, tracker catalog, read-time ServiceRole
 * taxonomy, producer, and the requested GPC condition. Attributing a GPC split
 * to "different methodology generations" points the reader at the wrong thing.
 */
function cohortSplitNote(cohorts: readonly CorpusCohortIdentity[]): string {
  if (new Set(cohorts.map((cohort) => cohort.id)).size <= 1) return "";
  const differences = corpusCohortDifferences(cohorts);
  const cause =
    differences.length === 0
      ? "different measurement cohorts"
      : differences.length === 1
        ? differences[0]
        : `${differences.slice(0, -1).join(", ")} and ${differences[differences.length - 1]}`;
  return `. These categories were measured under ${cause}: they are shown highest median first, but a median is comparable within a category and not across them.`;
}

function StaticPublicPanel({
  onUploadReport,
  onUploadError
}: {
  onUploadReport: (file: File | null) => Promise<void>;
  /** Surfaces picker-side rejections (e.g. the size cap) that never reach the upload handler. */
  onUploadError: (message: string) => void;
}) {
  return (
    <section className="scan-panel public-mode-panel" aria-labelledby="public-mode-title">
      <div className="public-mode-copy">
        <p className="eyebrow">Public report library</p>
        <h2 id="public-mode-title">Open saved site scans.</h2>
        <p>
          This hosted page shows reports that have already been scanned. New scans run in the full app, where a controlled
          browser can safely visit the site.
        </p>
      </div>
      <div className="public-mode-actions">
        <a className="primary-button" href="#report">
          Browse reports
        </a>
        <ReportUploadButton onUploadReport={onUploadReport} onError={onUploadError}>
          Open report file
        </ReportUploadButton>
      </div>
    </section>
  );
}

/**
 * The library's numbers, as a strip under the library heading rather than a
 * hero of their own. Same class names as before: the print stylesheet hides
 * this block by name, and the guard that pins that reads the class here.
 */
function CorpusHero({ highlights }: { highlights: CorpusHighlights }) {
  return (
    <div className="corpus-hero">
      {highlights.topCategories.length > 0 && (
        <div className="corpus-hero-cats">
          {highlights.topCategories.map((category) => (
            <div className="corpus-hero-cat" key={category.label}>
              <span className="corpus-hero-cat-num">{category.medianTrackers.toLocaleString("en-US")}</span>
              <span className="corpus-hero-cat-label">{category.label}</span>
            </div>
          ))}
          <span className="corpus-hero-cat-note">
            {highlights.topCategories.length < highlights.categoryCount
              ? `Highest ${highlights.topCategories.length} of ${highlights.categoryCount} categories`
              : "Categories"} by median third-party tracking-service requests per site.{" "}
            <a href={staticAssetPath("/directory/")}>Browse categories</a>
            {cohortSplitNote(highlights.topCategories.map((category) => category.cohort))}
          </span>
        </div>
      )}
      <details className="corpus-counting-disclosure">
        <summary>How coverage and category medians are counted</summary>
        <p>
          These counts describe reports still in the archive. Some earlier visits, including requests that sites refused,
          are no longer listed.{" "}
          {highlights.failedSiteCount > 0 && <>The archive includes only failed or blocked visits for {plural(highlights.failedSiteCount, "site")}.{" "}</>}
          {plural(highlights.cappedSiteCount, "site")} had a successful visit that reached a recording limit.
          The counts for those visits are lower bounds. Category medians use {plural(highlights.eligibleSiteCount, "site")} with a
          complete request log from an eligible passive visit. Each site counts once. {highlights.eligibleCohortCount > 1
            ? `These sites span ${highlights.eligibleCohortCount} measurement cohorts. Each category uses one cohort. Compare sites within that category. No single median covers all ${highlights.eligibleSiteCount} sites.`
            : "Every one of them was measured under a single methodology cohort."} Requests are also evaluated with the open-source <code>adblock-rust</code> engine and Brave&rsquo;s default filter lists.
        </p>
      </details>
    </div>
  );
}

function EmptyState({
  toolsOpen, onToolsOpen,
  rowMarks,
  rowKey,
  onUploadReport,
  onUploadPageGraph,
  onUploadError,
  onCreateComparison,
  liveScanEnabled,
  staticExport,
  archive,
  homepageDiscovery,
  corpusHighlights,
  onLoadArchive
}: {
  rowMarks: Record<string, ReactNode>;
  toolsOpen: boolean; onToolsOpen: (open: boolean) => void;
  rowKey: ReactNode;
  onUploadReport: (file: File | null) => Promise<void>;
  onUploadPageGraph: (selection: PageGraphUploadSelection) => Promise<void>;
  /** Surfaces picker-side rejections (e.g. the size cap) that never reach the upload handlers. */
  onUploadError: (message: string) => void;
  onCreateComparison: (comparison: LoadedReport) => void;
  liveScanEnabled: boolean;
  staticExport: boolean;
  archive: ArchiveState;
  homepageDiscovery: HomeLibrary | null;
  corpusHighlights: CorpusHighlights | null;
  onLoadArchive: () => void;
}) {
  const latestReport = homepageDiscovery?.latestReport ?? null;
  const highlights =
    corpusHighlights && corpusHighlights.attemptedSiteCount > 0 ? corpusHighlights : null;
  const archiveToolsRef = useRef<HTMLElement | null>(null);
  const archiveRequested = archive !== null;

  useEffect(() => {
    if (archiveRequested) archiveToolsRef.current?.focus();
  }, [archiveRequested]);

  return (
    <section
      className={`empty-state${staticExport ? " static-library-state" : ""}`}
      aria-labelledby="library-title"
    >
      <div className="page-section-heading">
        <div>
          <p className="eyebrow">Historical library</p>
          <h2 id="library-title">
            {homepageDiscovery
              ? highlights
                ? `${plural(highlights.loadedSiteCount, "site")} with a successful load, ${plural(
                    homepageDiscovery.reportCount,
                    "report"
                  )} on record`
                : `${plural(homepageDiscovery.reportCount, "public report")} on record`
              : liveScanEnabled
                ? "Ready to scan"
                : "Saved site reports"}
          </h2>
        </div>
        <p>
          {homepageDiscovery
            ? liveScanEnabled
              ? "These earlier reports use a different measurement method. Explore the archive or scan a site above."
              : "Explore earlier reports or open a report file shared with you."
            : liveScanEnabled
              ? "Run a controlled browser visit and inspect the observable behavior from that one session."
              : "Open a saved report, or open a report file someone shared with you."}
        </p>
      </div>
      {highlights && <CorpusHero highlights={highlights} />}
      {homepageDiscovery && (
        <HomepageFeaturedGallery groups={homepageDiscovery.featuredGroups} rowMarks={rowMarks} rowKey={rowKey} />
      )}
      <div className="homepage-discovery-actions">
        {latestReport && (
          <a
            className="primary-button"
            href={committedReportLocation(latestReport.latestReportId, clientReportRuntime()).pagePath}
          >
            {OPEN_LATEST_REPORT_LABEL}
          </a>
        )}
        <a className="secondary-button" href={staticAssetPath("/directory/")}>Browse all sites</a>
      </div>

      <details className="homepage-tools-disclosure" open={toolsOpen} onToggle={event => onToolsOpen(event.currentTarget.open)}>
        <summary id="report-tools">Open report files, PageGraph captures, or comparison tools</summary>
        <div className="homepage-tools">
          <div className="static-action-row">
            <ReportUploadButton onUploadReport={onUploadReport} onError={onUploadError}>
              Open report file
            </ReportUploadButton>
            <PageGraphR2UploadButton onUploadPair={onUploadPageGraph} onError={onUploadError}>
              Open GraphML + meta.json
            </PageGraphR2UploadButton>
            {staticExport && !archiveRequested && (
              <button className="secondary-button" type="button" onClick={onLoadArchive}>
                Load saved-report tools
              </button>
            )}
          </div>
          <p className="homepage-tools-note">
            PageGraph imports require a <code>.graphml</code> file and its matching <code>.meta.json</code> sidecar.
            Browser imports allow up to {BROWSER_V3_SCAN_RESPONSE_MAX_BYTES / 1024 ** 2} MiB for v3 report JSON,
            {" "}{BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES / 1024 ** 2} MiB for older reports, 16 MiB for GraphML and 256 KiB for metadata.
            {" "}Each GraphML value is limited to 16,384 characters. The importer reads one root graph.
            Embedded requests may be missing.{" "}
            <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/docs/pagegraph-adapter.md">PageGraph format and metadata</a>.
          </p>
          {staticExport && archive && (
            <section aria-label="Saved-report tools" ref={archiveToolsRef} tabIndex={-1}>
              {archive === "loading" ? <p className="muted" role="status">Loading saved-report tools…</p>
                : "error" in archive ? (
                  <div className="static-gallery-empty">
                    <span role="alert">{archive.error}</span>
                    <button className="secondary-button" type="button" onClick={() => {
                      archiveToolsRef.current?.focus();
                      onLoadArchive();
                    }}>
                      Retry saved-report tools
                    </button>
                  </div>
                ) : <archive.Gallery reports={archive.reports} onCreateComparison={onCreateComparison} />}
            </section>
          )}
        </div>
      </details>
    </section>
  );
}

function HomepageFeaturedGallery({
  groups,
  rowMarks,
  rowKey
}: {
  groups: HomepageFeaturedGroup[];
  rowMarks: Record<string, ReactNode>;
  rowKey: ReactNode;
}) {
  if (groups.length === 0) return null;

  return (
    <section className="featured-gallery homepage-featured-gallery" aria-labelledby="featured-title">
      <div className="featured-heading">
        <p className="eyebrow">Start here</p>
        <h3 id="featured-title">Real sites, already scanned</h3>
        <p>One lead finding per site, from an archived visit. Open the report for its date. Each category gets a place before any category receives a second card.</p>
      </div>
      <div className="homepage-featured-groups">
        {groups.map((group) => (
          <div className="featured-group" key={group.id}>
            <div className="featured-cards">
              {group.items.map((item, index) => (
                <div className="featured-card" key={item.id}>
                  <div className="featured-name">
                    {index === 0 && <h4>{group.label}</h4>}
                    <a
                      className="featured-card-site"
                      href={committedReportLocation(item.id, clientReportRuntime()).pagePath}
                    >
                      {item.siteLabel}
                    </a>
                  </div>
                  <span className="featured-card-headline">{item.headline}</span>
                  {!item.requestEvidenceComplete && (
                    <span className="capped-chip">
                      {item.requestCapped ? "recording capped" : "request evidence incomplete"}
                    </span>
                  )}
                  <span className="featured-card-stats">
                    {rowMarks[item.id]}
                    <span className="featured-card-stat">
                      {!item.requestEvidenceComplete && "at least "}
                      <b>{item.thirdPartyRequests.toLocaleString("en-US")}</b> third-party{" "}
                      {item.thirdPartyRequests === 1 ? "request" : "requests"}
                    </span>
                    <span className="featured-card-stat">
                      {!item.requestEvidenceComplete && "at least "}
                      <b>{item.trackerRequests.toLocaleString("en-US")}</b> third-party tracking-service{" "}
                      {item.trackerRequests === 1 ? "request" : "requests"}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {rowKey}
    </section>
  );
}

function loadingCopy(mode: "single" | "gpc" | "shields"): { title: string; detail: string } {
  if (mode === "gpc") {
    return {
      title: "Running GPC comparison visits",
      detail: "Launching isolated Chromium arms with and without Global Privacy Control (Sec-GPC: 1)."
    };
  }
  if (mode === "shields") {
    return {
      title: "Running blocker comparison visits",
      detail: "Launching isolated Chromium arms normally and with Brave's adblock-rust filter lists actively blocking."
    };
  }
  return {
    title: "Running controlled browser visit",
    detail: "Recording page loads, requests during scrolling, cookies, storage, domain aliases and beacon traffic."
  };
}

function LoadingState({
  mode, address, activeInputProbe,
  onCancel
}: {
  mode: "single" | "gpc" | "shields" | "opening";
  address: string;
  activeInputProbe: boolean;
  onCancel?: () => void;
}) {
  const isScanning = mode !== "opening";
  const scanningRegionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isScanning) {
      scanningRegionRef.current?.focus({ preventScroll: true });
      scanningRegionRef.current?.scrollIntoView({ block: "start" });
    }
  }, [isScanning]);

  if (!isScanning) {
    return (
      <section className="loading-state" role="status">
        <span className="pulse-dot" />
        <h2>Opening saved report</h2>
        <p>Loading the saved evidence for this report.</p>
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" />
        </div>
      </section>
    );
  }

  const copy = loadingCopy(mode);

  return (
    <section
      className="loading-state"
      aria-labelledby="scan-loading-title"
      ref={scanningRegionRef}
      tabIndex={-1}
    >
      <p className="visually-hidden" role="status" aria-live="polite">
        {copy.title}. Progress details are shown below.
      </p>
      <span className="pulse-dot" />
      <h2 id="scan-loading-title">{copy.title}</h2>
      <p><bdi>{address}</bdi></p>
      <p>Keep this tab open. Allow about {mode === "single" ? "three" : "five"} minutes for the scanner to respond.</p>
      <p>{copy.detail}</p>
      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" />
      </div>
      {onCancel && (
        <button className="secondary-button" type="button" onClick={onCancel}>
          Stop waiting
        </button>
      )}
      <ul className="scan-checks">
        {SCAN_CHECKS.filter(check => activeInputProbe || !check.typing).map((check) => (
          <li key={check.label}>
            <span>
              <strong>{check.label}</strong>
              {check.question}
            </span>
          </li>
        ))}
      </ul>
      {activeInputProbe && <p className="scan-checks-note">
        Where an eligible field is available, the scanner sets a synthetic value and watches for it in
        outgoing requests. It does not submit the form. A match alone cannot establish why the value was sent.
      </p>}
    </section>
  );
}

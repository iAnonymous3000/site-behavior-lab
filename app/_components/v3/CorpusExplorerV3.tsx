"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LIVE_SCAN_API_BASE,
  LIVE_SCAN_TURNSTILE_SITE_KEY,
  STATIC_BASE_PATH,
  STATIC_EXPORT
} from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import formStyles from "./ScannerFormV3.module.css";
import { ResultStatusV3 } from "./ResultStatusV3";
import { useLeaveWarning } from "../../investigate/use-leave-warning";
import { useLoadMoreV3 } from "./useLoadMoreV3";
import { BROWSER_PROFILE_LABELS, COMPARISON_DEFAULTS } from "@/lib/v3/browser-plans";
import { VisitWait } from "../visit-wait";
import { formatEvidenceDate } from "@/lib/site-evidence-row";
import { LiveReportActions } from "./LiveReportActions";
import { InvestigationGuide } from "../investigation-guide";
import { VisitReview } from "../visit-review";
import { ClientOperationOwner } from "@/lib/client-operation-ownership";
import { LIVE_CLOCK_MESSAGE, LIVE_UPDATE_MESSAGE } from "@/lib/v3/live-contract";
import { fetchRuntimeScannerHealth, friendlyScanError } from "@/lib/scan-client-orchestration";
import { STOPPED_WAITING_V3, submitV3Visit, type V3LiveScanResult } from "@/lib/v3/client-scan";
import { scanShareNotice } from "@/lib/known-site-evidence";
import { shareReportMaxAgeDays } from "@/lib/scan-runtime-health";
import {
  buildV3ScanBody,
  parseV3ScannerHealth,
  publishedReportLink,
  prepareV3FormScanUrl,
  resolveV3ApiUrl,
  resolveV3DynamicPageUrl,
  resolveV3StaticPageUrl,
  type V3ScannerHealthSummary
} from "@/lib/v3/client-urls";
import { v3MaxComparisons } from "@/lib/v3/comparison-limits";
import { useCorpusSearchV3 } from "./useCorpusSearchV3";
import { indexFilters } from "./index-filters";
import { CorpusSignalsV3 } from "./CorpusSignalsV3";
import { formatIndexedCountV3 } from "@/lib/v3/count-format";
import {
  type ComparisonAxisV3,
  type CorpusOverviewStatsV3,
  type IndexedReportRowV3,
  type ScanDeviceV3,
  type ScanRegionIdV3
} from "@/lib/v3/schema";
import { CORPUS_EXPLORER_CARD_LABELS_V3, CorpusSummaryCardsV3 } from "./CorpusSummaryCardsV3";
import { TurnstileCheckV3 } from "./TurnstileCheckV3";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};
const snapshotOnly = STATIC_EXPORT && !LIVE_SCAN_API_BASE;
const comparisonChoices: [ComparisonAxisV3, string][] = [
  ["shields-standard", "Brave Shields rules (standard)"],
  ["shields-aggressive", "Brave Shields rules (aggressive)"],
  ["gpc", "Global Privacy Control (GPC)"]
];

export function CorpusExplorerV3({
  approvedUse,
  initialItems,
  initialStats = null,
  searchOnly = false,
  published
}: {
  approvedUse?: string | null;
  searchOnly?: boolean;
  published?: { version: string; baselines: number; attempted?: number; partial: number };
  initialItems?: IndexedReportRowV3[];
  initialStats?: CorpusOverviewStatsV3 | null;
} = {}) {
  // Live scanner form state
  const [scanUrl, setScanUrl] = useState("");
  const [device, setDevice] = useState<ScanDeviceV3>(COMPARISON_DEFAULTS.device);
  const [region, setRegion] = useState<ScanRegionIdV3>(COMPARISON_DEFAULTS.region);
  const [selectedComparisons, setSelectedComparisons] = useState<ComparisonAxisV3[]>([...COMPARISON_DEFAULTS.comparisons]);
  const [activeInputProbe, setActiveInputProbe] = useState<boolean>(COMPARISON_DEFAULTS.activeInputProbe);
  const [review, setReview] = useState<{ plan: ReturnType<typeof buildV3ScanBody>; removed: boolean } | null>(null);
  const [planChanged, setPlanChanged] = useState(false);
  const [scanning, setScanning] = useState(false);
  useLeaveWarning(scanning);
  // Keep a search in this tab without saving private inputs to history or storage.
  const keepTab = searchOnly || scanning;
  const reportTarget = keepTab ? { target: "_blank", rel: "noopener noreferrer" } : {};
  const newTab = keepTab ? " (opens in a new tab)" : "";
  const owner = useRef(new ClientOperationOwner<"submit">());
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const active = owner.current;
    return () => { active.cancelCurrent(); };
  }, []);
  const urlInput = useRef<HTMLInputElement>(null);
  const recovery = useRef<HTMLDivElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const resultPanel = useRef<HTMLDivElement>(null);
  const wasScanning = useRef(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [liveResult, setLiveResult] = useState<V3LiveScanResult | null>(null);

  // Load the viewer alongside the scan. A failed chunk must never discard a
  // completed report or require another visit to the submitted site.
  const [ReportView, setReportView] = useState<typeof import("./ReportViewV3").ReportViewV3 | "loading" | "failed" | null>(null);

  async function loadViewer() {
    if (ReportView && ReportView !== "failed") return;
    setReportView("loading");
    try {
      const { ReportViewV3 } = await import("./ReportViewV3");
      setReportView(() => ReportViewV3);
    } catch {
      setReportView("failed");
    }
  }

  // Edge health, Cloudflare Turnstile & optional operator token state
  const [health, setHealth] = useState<(V3ScannerHealthSummary & {
    maxAgeDays: number | null;
    scannerVersion?: string;
    shieldsUnavailable: boolean;
    gpcUnavailable: boolean;
  }) | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthStatus, setHealthStatus] = useState<"loading" | "ready" | "error">("loading");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileError, setTurnstileError] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const [accessToken, setAccessToken] = useState("");

  const {
    filters, update, apply, editing, interactive, items, total, stats, loading, loadingMore, hasMore, loadMore,
    filterError, failed, fromSnapshot, indexChanged, refresh
  } = useCorpusSearchV3(initialItems, initialStats, "newest", 200);
  const corpusError = filterError ?? (indexChanged ? "The index changed while you were browsing." : failed
    ? items.length ? "Could not load additional corpus rows." : "We couldn’t load the report index."
    : null);
  const nextPage = useLoadMoreV3<HTMLTableSectionElement>(items.length, loadingMore, loadMore);

  const turnstileRequired = health?.scansAvailable && health.turnstileRequired;
  const turnstileSiteKeyConfigured = Boolean(LIVE_SCAN_TURNSTILE_SITE_KEY);
  const awaitingTurnstile = turnstileRequired && turnstileSiteKeyConfigured && !turnstileToken;
  const turnstileUnavailable = turnstileRequired && !turnstileSiteKeyConfigured;
  // A choice can be made while health is loading. Use the same eligible list
  // for the checkboxes, the selection limit and the visits charged on submit.
  const comparisonAvailable = (axis: ComparisonAxisV3) =>
    axis === "gpc" ? !health?.gpcUnavailable : !health?.shieldsUnavailable;
  const availableCount = comparisonChoices.filter(([axis]) => comparisonAvailable(axis)).length;
  const maxComparisons = Math.min(v3MaxComparisons(health?.authenticated === true), availableCount);
  const comparisons = selectedComparisons.filter(comparisonAvailable).slice(0, maxComparisons);
  const needsAccessToken = Boolean(health?.authenticated && !accessToken.trim());
  const scanBlocked = scanning || healthStatus !== "ready" || !health?.scansAvailable ||
    awaitingTurnstile || turnstileUnavailable || needsAccessToken;
  const invalidAddress = Boolean(scanError && !prepareV3FormScanUrl(scanUrl).ok);

  useEffect(() => {
    if (invalidAddress) {
      urlInput.current?.focus({ preventScroll: true });
      urlInput.current?.scrollIntoView({ block: "center" });
    }
  }, [invalidAddress]);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    setReview(null);
    setHealthStatus("loading");
    setHealthError(null);
    setHealth(null);
    setTurnstileToken("");
    setTurnstileError(null);
    try {
      const { health: data, error } = await fetchRuntimeScannerHealth({
        resolveApiUrl: path => resolveV3ApiUrl(path, LIVE_SCAN_API_BASE), signal, timeoutMs: 15_000
      });
      if (signal?.aborted) return;
      if (!data || typeof data.scansAvailable !== "boolean") {
        setHealthError(error === LIVE_UPDATE_MESSAGE || error === LIVE_CLOCK_MESSAGE ? error : null);
        setHealthStatus("error");
        return;
      }
      const adblock = data.checks?.adblock;
      setHealth({
        ...parseV3ScannerHealth(data),
        maxAgeDays: shareReportMaxAgeDays(data),
        scannerVersion: data.liveScan?.scannerVersion,
        gpcUnavailable: data.capabilities?.gpcComparison !== true,
        shieldsUnavailable: data.capabilities?.shieldsComparison !== true ||
          adblock?.active === false || adblock?.engine === "unavailable"
      });
      setHealthStatus("ready");
    } catch {
      if (!signal?.aborted) setHealthStatus("error");
    }
  }, []);

  useEffect(() => {
    if (snapshotOnly || searchOnly) return;
    const controller = new AbortController();
    void loadHealth(controller.signal);
    return () => controller.abort();
  }, [loadHealth, searchOnly]);

  function invalidatePlan() {
    if (review) setPlanChanged(true);
    setReview(null);
  }

  function toggleComparison(axis: ComparisonAxisV3) {
    if (!comparisonAvailable(axis)) return;
    invalidatePlan();
    setSelectedComparisons((prev) => {
      const current = prev.filter(comparisonAvailable);
      if (current.includes(axis)) return current.filter((a) => a !== axis);
      if (current.length >= maxComparisons) return current;
      return [...current, axis];
    });
  }

  function finishWait() {
    setScanning(false);
    if (turnstileRequired) {
      setTurnstileToken("");
      setTurnstileResetNonce(n => n + 1);
    }
  }

  function stopWaiting() {
    if (!owner.current.cancelCurrent()) return;
    finishWait();
    setNotice(STOPPED_WAITING_V3);
  }

  function prepareVisit(e: React.FormEvent) {
    e.preventDefault();
    if (scanning || owner.current.current() || healthStatus !== "ready" || !health?.scansAvailable) return;
    // The query string, fragment and credentials never leave the browser: the
    // home form's own rule, which the privacy page promises for every form.
    setPlanChanged(false);
    const prepared = prepareV3FormScanUrl(scanUrl);
    if (!prepared.ok) {
      setScanError(prepared.error);
      return;
    }
    setScanError(null);
    setNotice(null);
    setTurnstileError(null);
    setScanUrl(prepared.url);
    setReview({
      plan: buildV3ScanBody({
        url: prepared.url, device, region, comparisons, activeInputProbe,
        gpcEnabled: COMPARISON_DEFAULTS.gpcEnabled, consentMode: "observe"
      }),
      removed: /[?#]/.test(scanUrl)
    });
  }

  async function handleRunScan() {
    if (scanBlocked || !review || review.plan.url !== scanUrl) return;
    const operation = owner.current.claim("submit");
    if (!operation) return;
    setReview(null);
    setNotice(null);
    setScanning(true);
    void loadViewer();
    setScanError(null);
    const activeTurnstileToken = turnstileRequired ? turnstileToken : "";
    try {
      const result = await submitV3Visit({
        body: { ...review.plan, ...(activeTurnstileToken ? { turnstileToken: activeTurnstileToken } : {}) },
        advertisedMaxAgeDays: health?.maxAgeDays,
        advertisedScannerVersion: health?.scannerVersion,
        accessToken: health?.authenticated ? accessToken : undefined,
        signal: operation.controller.signal,
        resolveApiUrl: path => resolveV3ApiUrl(path, LIVE_SCAN_API_BASE)
      });
      if (owner.current.owns(operation)) setLiveResult(result);
    } catch (error) {
      if (owner.current.owns(operation)) setScanError(friendlyScanError(error, !health?.authenticated));
    } finally {
      if (owner.current.release(operation)) finishWait();
    }
  }

  useEffect(() => {
    const finished = wasScanning.current && !scanning;
    wasScanning.current = scanning;
    if (scanning) stopButton.current?.focus();
    // The Stop button has disappeared. Leave readers who continued browsing alone.
    if (finished && typeof document !== "undefined" && document.activeElement === document.body) {
      const focus = scanError || notice ? recovery : resultPanel;
      focus.current?.focus({ preventScroll: true });
      focus.current?.scrollIntoView({ block: "start" });
    }
  }, [scanning, scanError, notice]);

  return (
    <>
      {/* Live v3 Scanner */}
      <section className={styles.panel}>
        <h1 className={styles.title}>{searchOnly ? "Search website privacy reports" : snapshotOnly ? "Explore published scans" : "Compare how a website behaves"}</h1>
        <p className={styles.subtitle}>
          {searchOnly ? "Look up recorded visits by site, service or signal. Searching does not start a visit." : snapshotOnly
            ? "This copy of the site has no live scanner. Search the published reports below."
            : "See which companies a page contacts, which cookies it sets and what changes when you block trackers or signal a privacy preference."}
        </p>
        {!snapshotOnly && !searchOnly && <InvestigationGuide here="/v3/" />}
        {!interactive && <p>{searchOnly || snapshotOnly ? "Search requires" : "Live visits and search require"} JavaScript.{" "}
          <a href={resolveV3StaticPageUrl("/directory/#historical-profiles", STATIC_BASE_PATH)}>Browse historical profiles</a> without it.</p>}

        {!snapshotOnly && !searchOnly && (
          <form onSubmit={prepareVisit} className={formStyles.form} noValidate data-needs-script="">
            <div className={formStyles.fields}>
              <div className={formStyles.address}>
                <label className={styles.fieldLabel} htmlFor="compare-url">Website URL</label>
                <input
                  id="compare-url" ref={urlInput} disabled={!interactive}
                  className={styles.input}
                  type="url"
                  required
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  readOnly={scanning}
                  aria-describedby={invalidAddress ? "scan-url-help scan-notice scan-error" : "scan-url-help scan-notice"}
                  aria-invalid={invalidAddress}
                  placeholder="example.com"
                  value={scanUrl}
                  onChange={(e) => {
                    invalidatePlan();
                    setScanUrl(e.target.value);
                    setScanError(null);
                  }}
                />
                {invalidAddress && <p id="scan-error" role="alert" className={formStyles.problem}>{scanError}</p>}
              </div>
              <label className={styles.fieldLabel}>
                Language and time zone
                <select
                  className={styles.select}
                  disabled={!interactive || scanning}
                  aria-describedby="scan-profile"
                  value={region}
                  onChange={e => { invalidatePlan(); setRegion(e.target.value as ScanRegionIdV3); }}
                >
                  <option value="auto">Scanner default</option>
                  <option value="us-east">{BROWSER_PROFILE_LABELS["us-east"]}</option>
                  <option value="eu-central">{BROWSER_PROFILE_LABELS["eu-central"]}</option>
                  <option value="ap-northeast">{BROWSER_PROFILE_LABELS["ap-northeast"]}</option>
                </select>
              </label>
              <label className={styles.fieldLabel}>
                Device
                <select
                  className={styles.select}
                  disabled={!interactive || scanning}
                  value={device}
                  onChange={e => { invalidatePlan(); setDevice(e.target.value as ScanDeviceV3); }}
                >
                  <option value="desktop">Desktop</option>
                  <option value="mobile">Mobile</option>
                </select>
              </label>
            </div>
            <div role="status" className={formStyles.changed}>
              {planChanged && "Settings or address changed. Plan the visit again to review the changes."}
            </div>
            <p className={formStyles.hint}>
              <span id="scan-url-help">The browser removes the query and fragment before sending the URL. Avoid private paths.</span>{" "}
              <span id="scan-profile">The browser can use a region’s settings even when the scan runs elsewhere.</span>
            </p>

            <fieldset className={formStyles.comparisons} disabled={!interactive || scanning} aria-describedby="scan-choices">
              <legend>Compare with the first visit</legend>
              <p id="scan-choices" className={formStyles.hint} aria-live="polite">
                The baseline has Global Privacy Control (GPC) off. The Scan page starts with one visit and GPC on.{" "}
                {comparisons.length ? `${1 + comparisons.length} visits planned.` : "One visit planned."}{" "}
                Each choice adds a separate visit. {comparisons.length} of {maxComparisons} selected.
                {comparisons.length >= maxComparisons && maxComparisons < availableCount && " Clear a choice to try another."}
                {health?.shieldsUnavailable && " Brave Shields comparisons are currently unavailable."}
                {health?.gpcUnavailable && " Global Privacy Control comparisons are currently unavailable."}
              </p>
              <div className={styles.checkboxRow}>
                {comparisonChoices.map(([axis, label]) => {
                  const checked = comparisons.includes(axis);
                  const disabled = !comparisonAvailable(axis) || (!checked && comparisons.length >= maxComparisons);
                  return (
                    <label key={axis} className={styles.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggleComparison(axis)}
                      />
                      {label}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <label className={styles.checkboxLabel}>
              <input type="checkbox" checked={activeInputProbe} disabled={!interactive || scanning}
                onChange={e => { invalidatePlan(); setActiveInputProbe(e.target.checked); }} />
              Type synthetic values in eligible fields
            </label>
            <p className={formStyles.hint}>A page can send text or take action as soon as a value is typed.</p>

            {(healthStatus === "error" || health?.scansAvailable === false) && (
              <div className={formStyles.actions} role="alert">
                <span>{healthStatus === "error"
                  ? healthError || "Scanner status unavailable. Try again or browse the reports below."
                  : "The scanner is temporarily closed to new visits. You can still browse reports below."}</span>
                <button type="button" className={styles.btn} onClick={() => void loadHealth()}>
                  Retry status check
                </button>
              </div>
            )}

            {turnstileUnavailable && (
              <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 10 }}>
                The required browser check is unavailable here. You can still browse reports below.
              </div>
            )}
            {scanning && <VisitWait count={comparisons.length + 1} />}
            <div className={formStyles.actions}>
              <p id="scan-notice" className={formStyles.notice}>
                {scanShareNotice(health?.maxAgeDays ?? null)}
              </p>
              <button
                type="submit"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={scanning || healthStatus !== "ready" || !health?.scansAvailable}
                aria-describedby="scan-notice"
              >
                {scanning ? "Scanning…" : healthStatus === "loading" ? "Checking…" : "Plan visit"}
              </button>
              {scanning && <button ref={stopButton} type="button" className={styles.btn} onClick={stopWaiting}>Stop waiting</button>}
            </div>
            {review && (
              <VisitReview
                plan={review.plan} maxAgeDays={health?.maxAgeDays ?? null} removed={review.removed}
                previousHref={liveResult && resolveV3DynamicPageUrl(liveResult.sharePath, V3_LOCATION)}
                disabled={scanBlocked} onConfirm={handleRunScan}
                onBack={() => { setReview(null); urlInput.current?.focus(); }}
              >
                {health?.scansAvailable && health.authenticated && (
                  <div style={{ marginTop: 12, maxWidth: 360 }}>
                    <label className={styles.fieldLabel}>
                      Scanner access token (required)
                      <input
                        className={styles.input}
                        type="password"
                        required
                        readOnly={scanning}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="Enter access key"
                        value={accessToken}
                        onChange={(e) => setAccessToken(e.target.value)}
                      />
                    </label>
                  </div>
                )}

                {turnstileRequired && turnstileSiteKeyConfigured && (
                  <div className="turnstile-row">
                  <TurnstileCheckV3
                    retryClass={styles.btn} retryLabel="Retry browser check"
                    siteKey={LIVE_SCAN_TURNSTILE_SITE_KEY}
                    resetNonce={turnstileResetNonce}
                    onToken={setTurnstileToken}
                    onError={setTurnstileError}
                  />
                  </div>
                )}

                {awaitingTurnstile && !turnstileError && (
                  <p className={styles.subtitle} role="status" style={{ marginTop: 8 }}>
                    Complete the Cloudflare browser check above to enable live scanning.
                  </p>
                )}

                {turnstileError && (
                  <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 10 }}>
                    {turnstileError}
                  </div>
                )}
              </VisitReview>
            )}
            <div role="status" className={formStyles.hint}>
              {healthStatus === "loading" ? "Checking scanner availability…" :
                scanning ? "Keep this tab open until the visit finishes. Reports and site histories below open in a new tab during the visit." : null}
            </div>
            {!invalidAddress && (scanError || notice) && (
              <div ref={recovery} tabIndex={-1} className={`${styles.highlightItem} ${styles.hlCritical} ${formStyles.recovery}`}>
                <div role={scanError ? "alert" : "status"}>{scanError || notice}</div>
                <p className={formStyles.hint}>Your address and settings are still here. Reviewing them makes no new visit.</p>
                <div className={styles.actionsRow}>
                  <button type="button" className={styles.btn} onClick={() => urlInput.current?.focus()}>Edit address</button>
                  <button type="submit" className={styles.btn}>Review again</button>
                </div>
              </div>
            )}
          </form>
        )}
      </section>

      {liveResult && (
        <div ref={resultPanel} role="region" aria-label="Scan result" tabIndex={-1}>
          <LiveReportActions
            key={`save-${liveResult.reportId}`} result={liveResult}
            href={resolveV3DynamicPageUrl(liveResult.sharePath, V3_LOCATION)}
            previous={Boolean(scanning || scanError || notice)}
          />
          {ReportView === "failed" ? (
            <div className={styles.panel}>
              <p role="alert">The report viewer could not load. You can still save the evidence or open the permalink above.</p>
              <button type="button" className={styles.btn} onClick={loadViewer}>Retry report viewer</button>
            </div>
          ) : !ReportView || ReportView === "loading" ? (
            <p role="status">Loading report…</p>
          ) : (
            <ReportView
              approvedUse={approvedUse}
              key={liveResult.reportId} embedded report={liveResult.report}
            />
          )}
        </div>
      )}

      {published && (
        <p className={styles.subtitle}>
          Published sample · {published.version} · {published.baselines} baseline visits{published.attempted ? " from " + published.attempted + " attempted homepages" : ""} · {published.partial} partial network logs.
          {" "}The live index can include other reports. Compare only visits made with the same measurement rules.
          {" "}<a className={styles.link} href={resolveV3StaticPageUrl("/methodology/#validation", STATIC_BASE_PATH)}>Coverage details</a>
        </p>
      )}
      {stats && !searchOnly && (
        <CorpusSummaryCardsV3
          stats={stats}
          labels={CORPUS_EXPLORER_CARD_LABELS_V3}
          ariaLabel="Corpus overview statistics"
          asSection
        />
      )}

      {/* Faceted Searchable Corpus Explorer */}
      <section data-needs-script="" className={styles.panel}>
        <h2 className={styles.sectionTitle}>Public reports{total !== undefined && ` (${total} matching ${total === 1 ? "site" : "sites"})`}</h2>
        {indexFilters({ filters, update, apply, editing, interactive, stats }, true)}

        {searchOnly && items.length > 0 && !editing && (
          <p className={styles.subtitle}>Reports and histories open in a new tab so you can return to these filters.</p>
        )}
        <ResultStatusV3 message={!interactive || editing || corpusError ? "" : loading ? "Searching the public index…"
          : loadingMore ? "Loading more sites…" : items.length === 0 ? "No reports match these filters."
          : `Showing ${items.length} of ${total} sites.`} />
        <div className={styles.tableWrap} style={{ marginTop: 14 }}>
          {fromSnapshot && <p role="status">Showing the published snapshot. The live index is unavailable.</p>}
          {corpusError && (
            <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginBottom: 12 }}>
              {corpusError}
              {(indexChanged || (failed && !items.length)) && <button type="button" className={styles.btn} onClick={refresh}>Refresh results</button>}
            </div>
          )}
          {editing ? (
            <p role="status">Filters changed. Apply filters to see matching reports.</p>
          ) : loading ? (
            <div className={styles.emptyState}>{interactive && "Searching the public index…"}</div>
          ) : items.length === 0 ? (
            // A list that could not load is not a list with no match.
            !corpusError && (
              <div className={styles.emptyState}>
                No v3 reports match these filters yet. Try clearing a filter.
                {!snapshotOnly && !searchOnly && " Scans from the form above are unlisted and do not appear here."}
              </div>
            )
          ) : (
            <table className={`${styles.table} ${styles.reflow} ${styles.indexTable}`} role="table" aria-label="Public reports">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col" id="v3-index-0">Site</th>
                  <th role="columnheader" scope="col" id="v3-index-1">Scan environment</th>
                  <th className={styles.num} role="columnheader" scope="col" id="v3-index-2">Third-party domains</th>
                  <th className={styles.num} role="columnheader" scope="col" id="v3-index-3">Tracking requests</th>
                  <th className={styles.num} role="columnheader" scope="col" id="v3-index-4">Cookies</th>
                  <th role="columnheader" scope="col" id="v3-index-5">Signals</th>
                  <th role="columnheader" scope="col" id="v3-index-6">Actions</th>
                </tr>
              </thead>
              <tbody role="rowgroup" ref={nextPage.rows}>
                {items.map((row) => {
                  const link = publishedReportLink(row.reportId, V3_LOCATION);
                  return (
                    <tr role="row" key={row.reportId}>
                      <td role="cell" headers="v3-index-0">
                        <a
                          href={link.href}
                          {...reportTarget}
                          aria-label={link.jsonOnly || keepTab ? `${row.canonicalDomain}${link.jsonOnly ? " report (JSON)" : ""}${newTab}` : undefined}
                          style={{ fontWeight: 600, color: "var(--a-link)" }}
                        >
                          {row.canonicalDomain}
                        </a>
                        <br />
                        {typeof row.scannedAt === "string" && Number.isFinite(Date.parse(row.scannedAt))
                          ? <time dateTime={row.scannedAt}>{formatEvidenceDate(row.scannedAt)}</time>
                          : "Date unavailable"}
                      </td>
                      <td className={styles.mono} role="cell" headers="v3-index-1" data-label="Scan environment">{row.egressRegion}</td>
                      <td className={styles.num} role="cell" headers="v3-index-2" data-label="Third-party domains">{formatIndexedCountV3(row, "network", row.thirdPartyDomains)}</td>
                      <td className={styles.num} role="cell" headers="v3-index-3" data-label="Tracking requests">{formatIndexedCountV3(row, "lists", row.trackingRequests)}</td>
                      <td className={styles.num} role="cell" headers="v3-index-4" data-label="Cookies">{formatIndexedCountV3(row, "cookies", row.cookiesTotal)}</td>
                      <td role="cell" headers="v3-index-5">
                        <CorpusSignalsV3 row={row} marginTop={0} />
                      </td>
                      <td role="cell" headers="v3-index-6">
                        <div className={styles.actionsRow}>
                          <a {...reportTarget} href={link.href} aria-label={`${link.jsonOnly ? "Report (JSON)" : "Report"} for ${row.canonicalDomain}${newTab}`} className={styles.btn}>
                            {link.jsonOnly ? "Report (JSON)" : "Report"}
                          </a>
                          {!link.jsonOnly && (
                            <a
                              href={resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(row.canonicalDomain)}`, V3_LOCATION)}
                              {...reportTarget}
                              aria-label={`History for ${row.canonicalDomain}${newTab}`}
                              className={styles.btn}
                            >
                              History
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {hasMore && (
            <div className={styles.actionsRow} style={{ marginTop: 12 }}>
              <button
                type="button"
                className={styles.btn}
                {...nextPage.trigger}
              >
                {loadingMore
                  ? "Loading more sites…"
                  : `Load more sites (${items.length} of ${total} shown)`}
              </button>
            </div>
          )}
        </div>
      </section>
      {searchOnly && !snapshotOnly && (
        <p className={styles.subtitle}>
          Need a fresh visit? <a className={styles.link} href={resolveV3StaticPageUrl("/v3/", STATIC_BASE_PATH)}>Plan a new comparison</a>
        </p>
      )}
    </>
  );
}

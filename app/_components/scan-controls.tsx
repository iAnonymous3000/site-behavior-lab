"use client";

import { Loader2 } from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import {
  LIVE_SCAN_TURNSTILE_SITE_KEY,
  STATIC_EXPORT,
  STATIC_BASE_PATH,
  LIVE_SCAN_API_BASE,
  clientReportRuntime,
  staticAssetPath
} from "../client-runtime";
import { TurnstileCheckV3 } from "./v3/TurnstileCheckV3";
import type { HomeSite } from "@/lib/homepage-discovery";
import { InvestigationGuide } from "./investigation-guide";
import { VisitReview } from "./visit-review";
import { normalizeScanUrl } from "@/lib/scan-prefill";
import { buildV3ScanRequestPayload, submittedRunMode } from "@/lib/v3/client-scan";
import { publishedReportLink, publishedSummaryUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import {
  isScanAgainArrival,
  knownEvidenceDifference,
  knownEvidenceReport,
  matchesSavedPage,
  leadsWithExistingReport,
  matchingKnownSite
} from "@/lib/known-site-evidence";
import { committedReportLocation } from "@/lib/report-locator";
import {
  RUN_MODE_CHECKING_NOTE,
  RUN_MODE_LABELS,
  RUN_MODE_TITLES,
  runModeAvailability,
  runModeDescription,
  runModeHint
} from "@/lib/run-mode-copy";
import { displayHost, displayPublicUrl } from "@/lib/text-format";
import type { ScanDevice } from "@/lib/types";
import type { ScanRegionIdV3 } from "@/lib/v3/schema";

export type ScanFormState = {
  url: string;
  device: ScanDevice;
  region: ScanRegionIdV3;
  gpcEnabled: boolean;
  compareGpc: boolean;
  compareShields: boolean;
  shieldsStrength: "standard" | "aggressive";
  activeInputProbe: boolean;
  accessKey: string;
};

type ScanControlsProps = {
  form: ScanFormState;
  setForm: Dispatch<SetStateAction<ScanFormState>>;
  onPlan: () => void;
  reviewUrl: string | null;
  reviewRemoved: boolean;
  reviewNotice: string;
  previousHref?: string | null;
  onConfirm: () => void;
  onBack: () => void;
  loading: boolean;
  scanBlocked: boolean;
  urlNotice: string;
  urlError: string;
  clearUrlNotice: () => void;
  scannerStatus: string;
  scannerStatusError: boolean;
  onRetryScannerHealth: () => void;
  turnstileRequired: boolean;
  turnstileResetNonce: number;
  onTurnstileToken: (token: string) => void;
  turnstileUnsupported: boolean;
  awaitingTurnstile: boolean;
  gpcComparisonEnabled: boolean;
  shieldsComparisonEnabled: boolean;
  /** Health has not answered: no comparison is offered or refused yet. */
  awaitingScannerHealth: boolean;
  scannerRequiresAccessKey: boolean;
  onAccessKeyChange: (accessKey: string) => void;
  knownSites: HomeSite[];
  /** The address a site's own "Scan ... again" link prefilled, if the visitor arrived that way. */
  prefilledUrl: string | null;
  /** The scanner's own share retention in days, from its health; null states no number. */
  shareReportMaxAgeDays: number | null;
  /** Server-rendered explanation of how a visit interacts with the page. */
  disclosure?: ReactNode;
};

const REGION_OPTIONS: readonly { id: ScanRegionIdV3; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "us-east", label: "US" },
  { id: "eu-central", label: "EU" },
  { id: "ap-northeast", label: "APAC" }
];

export function ScanControls({
  form,
  setForm,
  onPlan,
  reviewUrl,
  reviewRemoved,
  reviewNotice,
  previousHref,
  onConfirm,
  onBack,
  loading,
  scanBlocked,
  urlNotice,
  urlError,
  clearUrlNotice,
  scannerStatus,
  scannerStatusError,
  onRetryScannerHealth,
  turnstileRequired,
  turnstileResetNonce,
  onTurnstileToken,
  turnstileUnsupported,
  awaitingTurnstile,
  gpcComparisonEnabled,
  shieldsComparisonEnabled,
  awaitingScannerHealth,
  scannerRequiresAccessKey,
  onAccessKeyChange,
  knownSites,
  prefilledUrl,
  shareReportMaxAgeDays,
  disclosure
}: ScanControlsProps) {
  const turnstileSiteKeyConfigured = Boolean(LIVE_SCAN_TURNSTILE_SITE_KEY);
  const normalized = normalizeScanUrl(form.url);
  const knownSite = normalized ? matchingKnownSite(normalized, knownSites) : null;
  const selection = { form, gpcComparisonEnabled, shieldsComparisonEnabled };
  const mode = submittedRunMode(selection);
  const comparison = mode !== "single";
  const leadsWithReport = leadsWithExistingReport({
    siteMatched: knownSite !== null,
    scanAgainArrival: isScanAgainArrival(prefilledUrl, form.url),
    scanBusy: loading
  });
  const published = knownSite && "finalUrl" in knownSite ? knownSite : null;
  const location = { staticExport: STATIC_EXPORT, basePath: STATIC_BASE_PATH, scanApiBase: LIVE_SCAN_API_BASE };
  const reportLink = published && publishedReportLink(published.latestReportId, location);
  const knownHref = knownSite && (reportLink?.href ?? committedReportLocation(knownSite.latestReportId, clientReportRuntime()).pagePath);
  const savedPage = published?.finalUrl ?? (knownSite && "requestedUrl" in knownSite ? knownSite.requestedUrl : null);
  const pageMatches = !reviewRemoved && matchesSavedPage(form.url, savedPage);
  const review = reviewUrl && reviewUrl === normalized ? buildV3ScanRequestPayload({
    ...selection, targetUrl: reviewUrl, turnstileRequired: false, turnstileToken: ""
  }) : null;
  // Until health answers, a comparison is neither offered nor refused: the
  // buttons stay off and one line says the scanner is being checked.
  const gpcAvailability = runModeAvailability(gpcComparisonEnabled, awaitingScannerHealth || scannerStatusError);
  const shieldsAvailability = runModeAvailability(shieldsComparisonEnabled, awaitingScannerHealth || scannerStatusError);
  const gpcDescription = runModeDescription("gpc", gpcAvailability);
  const shieldsDescription = runModeDescription("shields", shieldsAvailability);
  // The verification widget failing is a problem with this control, not with a
  // scan. Routing it up to the shell let a challenge error tear down the
  // progress UI of a scan that was still running.
  const [turnstileError, setTurnstileError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const [retrying, setRetrying] = useState(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const address = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!retrying || awaitingScannerHealth) return;
    if (!scannerStatusError && document.activeElement === retryButton.current) address.current?.focus();
    setRetrying(false);
  }, [retrying, awaitingScannerHealth, scannerStatusError]);

  return (
    <form className="scan-panel" onSubmit={event => {
      event.preventDefault();
      if (loading) return;
      // Enter in the address field always performs the visible lookup action.
      if (leadsWithReport && knownHref) window.location.assign(knownHref);
      else onPlan();
    }}>
      <div className="scan-address">
        {!ready && <p className="scan-share-line">Visits need JavaScript. <a href={staticAssetPath("/directory/#historical-profiles")}>Browse historical profiles</a> without it.</p>}
        <label className="url-label" htmlFor="url">
          Public URL
        </label>
        <div className="url-row">
          <input
            id="url"
            disabled={!ready}
            ref={address}
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            aria-invalid={urlError ? true : undefined}
            aria-controls={knownSite ? "saved-page-match" : undefined}
            aria-describedby={
              [
                urlError ? "url-error" : urlNotice ? "url-notice" : null,
                "scan-share-line",
                knownSite ? "saved-page-match" : null,
                review && awaitingTurnstile ? "scan-check-note" : null
              ].filter(Boolean).join(" ")
            }
            value={form.url}
            onChange={(event) => {
              clearUrlNotice();
              setForm((current) => ({ ...current, url: event.target.value }));
            }}
            placeholder="https://example.com"
          />
          <button
            className={`primary-button${loading ? " is-loading" : ""}`}
            type="submit"
            disabled={!ready || loading}
            aria-describedby={knownSite ? "scan-share-line known-evidence-difference" : "scan-share-line"}
          >
            {loading && <Loader2 className="spin" size={18} aria-hidden="true" />}
            {leadsWithReport ? (reportLink?.jsonOnly ? "Read JSON" : "Read report") : "Plan visit"}
          </button>
        </div>

        {urlNotice && <p className="scanner-status-note url-privacy-note" id="url-notice">{urlNotice}</p>}
        {urlError && <p className="scanner-status-note scanner-status-note-error" id="url-error" role="alert">{urlError}</p>}
        <span className={reviewNotice ? "scanner-status-note" : "visually-hidden"} role="status">{reviewNotice}</span>
        <p className="scan-share-line" id="scan-share-line">
          {leadsWithReport
            ? "Read the saved report without visiting the site again."
            : "Lookup stays on this page. New visits scroll and save an unlisted report. You review the plan before starting."}
        </p>
        {/* Announce the kind of match without echoing the
            typed URL into the status region on each keystroke. */}
        <span className="visually-hidden" role="status">
          {knownSite && (pageMatches ? "A saved report matches this page." : "A saved report is available for this site.")}
        </span>
        {knownSite && (
          <div className="known-evidence" id="saved-page-match">
            <p>
              <strong>{pageMatches ? "Saved page" : "Same site, different or unconfirmed page"}</strong>
              {" · "}{formatKnownEvidenceDate(knownSite.scannedAt)}
              {published?.incompleteNetwork && " · Partial request capture"}
              <br /><a href={knownHref ?? undefined}>{savedPage ? displayPublicUrl(savedPage) : displayHost(knownSite.domain)}</a>
            </p>
            <div className="known-evidence-actions">
              {leadsWithReport ? (
                <button type="button" className="secondary-button" onClick={onPlan}>Plan a new visit</button>
              ) : knownHref && (
                <a href={knownHref}>Read the saved report{reportLink?.jsonOnly ? " (JSON)" : ""}</a>
              )}
              {published && (
                <a href={publishedSummaryUrl(published.latestReportId, STATIC_BASE_PATH)}>Read summary (Markdown)</a>
              )}
              {published?.archiveId && published.archivedAt && (
                <a href={committedReportLocation(published.archiveId, clientReportRuntime()).pagePath}>
                  Archived report from {formatKnownEvidenceDate(published.archivedAt)}
                </a>
              )}
              {!published || published.archiveId ? (
                <a href={staticAssetPath(`/sites/${encodeURIComponent(knownSite.domain)}/`)}>View history</a>
              ) : !reportLink?.jsonOnly && (
                <a href={resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(published.canonicalDomain)}`, location)}>View history</a>
              )}
            </div>
            {"headline" in knownSite && <p>{knownEvidenceReport(knownSite)}</p>}
            <p id="known-evidence-difference">
              {knownEvidenceDifference({ comparison })}
            </p>
          </div>
        )}
      </div>

      {/* The comparison modes are the differentiator, so they stay visible. Burying
          them in the disclosure also hid the reason a mode was unavailable. */}
      <div className="run-mode-row">
        <fieldset disabled={!ready} className="control-group run-mode-group">
          <legend>Run</legend>
          <div className="segmented-control run-mode-control" role="group" aria-label="Run mode">
            <button
              type="button"
              aria-pressed={!comparison}
              aria-describedby="run-mode-single-description"
              className={!comparison ? "active" : ""}
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  compareGpc: false,
                  compareShields: false
                }))
              }
            >
              {RUN_MODE_LABELS.single}
            </button>
            <button
              type="button"
              aria-pressed={form.compareGpc}
              aria-describedby="run-mode-gpc-description"
              className={form.compareGpc ? "active" : ""}
              disabled={gpcAvailability !== "available"}
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  compareGpc: gpcComparisonEnabled,
                  compareShields: false
                }))
              }
            >
              {RUN_MODE_LABELS.gpc}
            </button>
            <button
              type="button"
              aria-pressed={form.compareShields}
              aria-describedby="run-mode-shields-description"
              className={form.compareShields ? "active" : ""}
              disabled={shieldsAvailability !== "available"}
              aria-label="Blocker comparison (Brave Shields)"
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  compareGpc: false,
                  compareShields: shieldsComparisonEnabled
                }))
              }
            >
              {RUN_MODE_LABELS.shields}
            </button>
          </div>
          <div className="run-mode-descriptions">
            <p className="visually-hidden" id="run-mode-single-description">{RUN_MODE_TITLES.single}</p>
            <p className={gpcDescription.shown ? "run-mode-unavailable" : "visually-hidden"} id="run-mode-gpc-description">
              {gpcDescription.text}
            </p>
            <p className={shieldsDescription.shown ? "run-mode-unavailable" : "visually-hidden"} id="run-mode-shields-description">
              {shieldsDescription.text}
            </p>
            {awaitingScannerHealth && <p data-needs-script="" className="run-mode-checking">{RUN_MODE_CHECKING_NOTE}</p>}
          </div>
        </fieldset>
        <p className="run-mode-hint" aria-live="polite">{RUN_MODE_TITLES[mode]}{
          mode !== "gpc" && ` Global Privacy Control ${form.gpcEnabled ? "on" : "off"}.`
        }</p>
      </div>

      <div className="scan-followups">
        {/* The operator status line (rate limits, storage, comparison list)
            sits under More options. A failure stays here, with its retry: the
            live region is always mounted so the failure is announced when it
            arrives, and one inside a closed disclosure would not be. */}
        <div className="scanner-health-row">
          <p
            className={`scanner-status-note${scannerStatusError ? " scanner-status-note-error" : ""}`}
            role="status"
            aria-live="polite"
          >
            {scannerStatusError ? scannerStatus : ""}
          </p>
          {(scannerStatusError || retrying) && (
            <button className="ghost-button scanner-health-retry" ref={retryButton} type="button"
              aria-disabled={retrying} onClick={() => {
                if (retrying) return;
                setRetrying(true);
                onRetryScannerHealth();
              }}>
              {retrying ? "Checking…" : "Retry status"}
            </button>
          )}
        </div>

        <InvestigationGuide here="/" />
        <details className="options-disclosure">
          <summary>
            <span>More options{form.activeInputProbe ? " · Typing on" : " · Typing off"}</span>
          </summary>
          <p className="run-mode-hint">{runModeHint(mode)}</p>
          {reviewNotice && <p className="scanner-status-note" aria-hidden="true">{reviewNotice}</p>}
          {ready && !scannerStatusError && <p className="scanner-status-note">{scannerStatus}</p>}
          <div className="controls-grid">
            <fieldset disabled={!ready} className="control-group">
              <legend>Device</legend>
              <div className="segmented-control" role="group" aria-label="Device">
                <button
                  type="button"
                  aria-pressed={form.device === "desktop"}
                  className={form.device === "desktop" ? "active" : ""}
                  onClick={() => setForm((current) => ({ ...current, device: "desktop" }))}
                >
                  Desktop
                </button>
                <button
                  type="button"
                  aria-pressed={form.device === "mobile"}
                  className={form.device === "mobile" ? "active" : ""}
                  onClick={() => setForm((current) => ({ ...current, device: "mobile" }))}
                >
                  Mobile
                </button>
              </div>
            </fieldset>

            <fieldset disabled={!ready} className="control-group">
              <legend>Locale profile</legend>
              <div className="segmented-control" role="group" aria-label="Locale profile">
                {REGION_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={form.region === option.id}
                    className={form.region === option.id ? "active" : ""}
                    onClick={() => setForm((current) => ({ ...current, region: option.id }))}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset disabled={!ready} className="control-group">
              <legend>Privacy Signal</legend>
              {gpcComparisonEnabled && form.compareGpc ? (
                <div className="readonly-control">Off + On</div>
              ) : (
                <>
                  <label className="switch-row">
                    <input
                      aria-describedby="gpc-signal-description"
                      type="checkbox"
                      checked={form.gpcEnabled}
                      onChange={(event) => setForm((current) => ({ ...current, gpcEnabled: event.target.checked }))}
                    />
                    <span>Send GPC</span>
                  </label>
                  <p className="control-help" id="gpc-signal-description">
                    Global Privacy Control asks sites to limit selling or sharing personal data. The scanner checks
                    the header on recorded requests and the signal on the page. Worker scripts are outside this check.
                  </p>
                </>
              )}
            </fieldset>

            {shieldsComparisonEnabled && form.compareShields && (
              <fieldset disabled={!ready} className="control-group">
                <legend>Blocker strength</legend>
                <div className="segmented-control" role="group" aria-label="Blocker strength">
                  <button
                    type="button"
                    aria-pressed={form.shieldsStrength === "standard"}
                    className={form.shieldsStrength === "standard" ? "active" : ""}
                    onClick={() => setForm((current) => ({ ...current, shieldsStrength: "standard" }))}
                  >
                    Standard
                  </button>
                  <button
                    type="button"
                    aria-pressed={form.shieldsStrength === "aggressive"}
                    className={form.shieldsStrength === "aggressive" ? "active" : ""}
                    onClick={() => setForm((current) => ({ ...current, shieldsStrength: "aggressive" }))}
                  >
                    Aggressive
                  </button>
                </div>
              </fieldset>
            )}

            <fieldset disabled={!ready} className="control-group">
              <legend>Typing test</legend>
              <label className="switch-row">
                <input type="checkbox" checked={form.activeInputProbe} aria-describedby="typing-help"
                  onChange={event => setForm(current => ({ ...current, activeInputProbe: event.target.checked }))} />
                <span>Type synthetic values</span>
              </label>
              <p className="control-help" id="typing-help">
                Only enable this on a site you can test. A page can send text or take action before a form is submitted.
              </p>
            </fieldset>
          </div>
        </details>

        {review && !loading && (
          <VisitReview
            plan={review} maxAgeDays={shareReportMaxAgeDays} removed={reviewRemoved}
            previousHref={previousHref}
            disabled={scanBlocked || (scannerRequiresAccessKey && !form.accessKey.trim())}
            onConfirm={onConfirm} onBack={onBack}
          >
            {scannerRequiresAccessKey && (
              <fieldset disabled={!ready} className="control-group access-group">
                <legend>Access</legend>
                <label className="access-control">
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.accessKey}
                    onChange={(event) => onAccessKeyChange(event.target.value)}
                    aria-describedby={!form.accessKey.trim() ? "access-key-help" : undefined}
                    onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
                    placeholder="Access key"
                    aria-label="Scanner access key"
                  />
                </label>
                {!form.accessKey.trim() && <p id="access-key-help" className="scanner-status-note">
                  Enter the scanner access key to enable scanning.
                </p>}
              </fieldset>
            )}
            {turnstileRequired && turnstileSiteKeyConfigured && (
              <div className="turnstile-row">
                <TurnstileCheckV3
                  siteKey={LIVE_SCAN_TURNSTILE_SITE_KEY}
                  resetNonce={turnstileResetNonce}
                  onToken={onTurnstileToken}
                  onError={setTurnstileError}
                />
                {turnstileError && (
                  <p className="scanner-status-note scanner-status-note-error" role="alert">
                    {turnstileError}
                  </p>
                )}
              </div>
            )}

            {turnstileUnsupported && (
              <p className="scanner-status-note scanner-status-note-error" role="alert">
                The required browser check is unavailable on this page. You can still read saved reports.
              </p>
            )}

            {awaitingTurnstile && (
              <p className="scanner-status-note" id="scan-check-note" role="status">
                Complete the browser check above to enable scanning.
              </p>
            )}
            {awaitingScannerHealth && <p role="status">Checking scanner availability…</p>}
            {scannerStatusError && <p role="status">{scannerStatus}</p>}
          </VisitReview>
        )}

        {!knownSite && !review && (
          <nav className="scan-examples" aria-label="Reviewed privacy investigations">
            <span>Explore completed investigations · no new visits</span>
            <a href={staticAssetPath("/investigate/cases/cdc/")}>CDC.gov<small>Does the notice name Google Analytics?</small></a>
            <a href={staticAssetPath("/investigate/cases/medicare/")}>Medicare.gov<small>Was Do Not Track tested?</small></a>
            <a href={staticAssetPath("/investigate/mozilla/")}>Mozilla.org<small>What changed after refusal?</small></a>
          </nav>
        )}
      </div>

      {(!review || loading) && disclosure}
    </form>
  );
}

function formatKnownEvidenceDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "an earlier scan";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

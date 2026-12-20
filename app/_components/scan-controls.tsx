"use client";

import {
  ChevronDown,
  Globe2,
  Loader2,
  Monitor,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone
} from "lucide-react";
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
import {
  createTurnstileScriptLoader,
  type TurnstileScriptDocument
} from "@/lib/turnstile-script-loader";
import { selectTurnstileWidgetSize, type TurnstileWidgetSize } from "@/lib/turnstile-widget-size";
import type { HomeSite } from "@/lib/homepage-discovery";
import { VisitReview } from "./visit-review";
import { normalizeScanUrl } from "@/lib/scan-prefill";
import { buildV3ScanRequestPayload, submittedRunMode } from "@/lib/v3/client-scan";
import { publishedReportLink, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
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
  examples: { url: string; hint: string }[];
  onPickExample: (url: string) => void;
  knownSites: HomeSite[];
  /** The address a site's own "Scan ... again" link prefilled, if the visitor arrived that way. */
  prefilledUrl: string | null;
  /** The scanner's own share retention in days, from its health; null states no number. */
  shareReportMaxAgeDays: number | null;
  /** Server-rendered explanation of how a visit interacts with the page. */
  disclosure?: ReactNode;
};

const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

const REGION_OPTIONS: readonly { id: ScanRegionIdV3; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "us-east", label: "US" },
  { id: "eu-central", label: "EU" },
  { id: "ap-northeast", label: "APAC" }
];

type TurnstileRenderOptions = {
  sitekey: string;
  callback?: (token: string) => void;
  "error-callback"?: () => void;
  "expired-callback"?: () => void;
  "timeout-callback"?: () => void;
  theme?: "auto" | "light" | "dark";
  size?: "normal" | "flexible" | "compact";
};

type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function ScanControls({
  form,
  setForm,
  onPlan,
  reviewUrl,
  reviewRemoved,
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
  examples,
  onPickExample,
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
  const gpcAvailability = runModeAvailability(gpcComparisonEnabled, awaitingScannerHealth);
  const shieldsAvailability = runModeAvailability(shieldsComparisonEnabled, awaitingScannerHealth);
  const gpcDescription = runModeDescription("gpc", gpcAvailability);
  const shieldsDescription = runModeDescription("shields", shieldsAvailability);
  // The verification widget failing is a problem with this control, not with a
  // scan. Routing it up to the shell let a challenge error tear down the
  // progress UI of a scan that was still running.
  const [turnstileError, setTurnstileError] = useState<string | null>(null);

  return (
    <form className="scan-panel" onSubmit={event => {
      event.preventDefault();
      if (loading) return;
      // Enter in the address field always performs the visible lookup action.
      if (leadsWithReport && knownHref) window.location.assign(knownHref);
      else onPlan();
    }}>
      <div className="scan-address">
        <label className="url-label" htmlFor="url">
          Public URL
        </label>
        <div className="url-row">
          <Globe2 size={18} aria-hidden="true" />
          <input
            id="url"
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
            disabled={loading}
            aria-describedby={knownSite ? "scan-share-line known-evidence-difference" : "scan-share-line"}
          >
            {loading ? <Loader2 className="spin" size={18} aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
            {leadsWithReport ? (reportLink?.jsonOnly ? "Read JSON" : "Read report") : "Plan visit"}
          </button>
        </div>

        {urlNotice && <p className="scanner-status-note url-privacy-note" id="url-notice">{urlNotice}</p>}
        {urlError && <p className="scanner-status-note scanner-status-note-error" id="url-error" role="alert">{urlError}</p>}
        <p className="scan-share-line" id="scan-share-line">
          {leadsWithReport
            ? "Read the saved report without visiting the site again."
            : "Lookup stays on this page. New visits scroll and save an unlisted report. You review the plan before starting."}
        </p>
        {/* Announce the matched evidence and visit count without echoing the
            typed URL into the status region on each keystroke. */}
        {knownSite && (
          <div className="known-evidence" id="saved-page-match" role="status">
            <p>
              <strong>{pageMatches ? "Saved page" : "Same site, different or unconfirmed page"}</strong>
              {" · "}{formatKnownEvidenceDate(knownSite.scannedAt)}
              <br /><a href={knownHref ?? undefined}>{savedPage ? displayPublicUrl(savedPage) : displayHost(knownSite.domain)}</a>
            </p>
            <div className="known-evidence-actions">
              {leadsWithReport ? (
                <button type="button" className="secondary-button" onClick={onPlan}>Plan a new visit</button>
              ) : knownHref && (
                <a href={knownHref}>Read the saved report{reportLink?.jsonOnly ? " (JSON)" : ""}</a>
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
        <fieldset className="control-group run-mode-group">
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
              <Search size={16} aria-hidden="true" />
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
              <ShieldCheck size={16} aria-hidden="true" />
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
              <Shield size={16} aria-hidden="true" />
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
            {awaitingScannerHealth && <p className="run-mode-checking">{RUN_MODE_CHECKING_NOTE}</p>}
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
          {scannerStatusError && (
            <button className="ghost-button scanner-health-retry" type="button" onClick={onRetryScannerHealth}>
              Retry status
            </button>
          )}
        </div>

        <details className="options-disclosure">
          <summary>
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>More options{form.activeInputProbe ? " · Typing on" : " · Typing off"}</span>
            <ChevronDown className="disclosure-chevron" size={15} aria-hidden="true" />
          </summary>
          <p className="run-mode-hint">{runModeHint(mode)}</p>
          {!scannerStatusError && <p className="scanner-status-note">{scannerStatus}</p>}
          <div className="controls-grid">
            <fieldset className="control-group">
              <legend>Device</legend>
              <div className="segmented-control" role="group" aria-label="Device">
                <button
                  type="button"
                  aria-pressed={form.device === "desktop"}
                  className={form.device === "desktop" ? "active" : ""}
                  onClick={() => setForm((current) => ({ ...current, device: "desktop" }))}
                >
                  <Monitor size={16} aria-hidden="true" />
                  Desktop
                </button>
                <button
                  type="button"
                  aria-pressed={form.device === "mobile"}
                  className={form.device === "mobile" ? "active" : ""}
                  onClick={() => setForm((current) => ({ ...current, device: "mobile" }))}
                >
                  <Smartphone size={16} aria-hidden="true" />
                  Mobile
                </button>
              </div>
            </fieldset>

            <fieldset className="control-group">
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

            <fieldset className="control-group">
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
              <fieldset className="control-group">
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

            <fieldset className="control-group">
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
            disabled={scanBlocked || (scannerRequiresAccessKey && !form.accessKey.trim())}
            onConfirm={onConfirm} onBack={onBack}
          >
            {scannerRequiresAccessKey && (
              <fieldset className="control-group access-group">
                <legend>Access</legend>
                <label className="access-control">
                  <Shield size={16} aria-hidden="true" />
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.accessKey}
                    onChange={(event) => onAccessKeyChange(event.target.value)}
                    placeholder="Access key"
                    aria-label="Scanner access key"
                  />
                </label>
              </fieldset>
            )}
            {turnstileRequired && turnstileSiteKeyConfigured && (
              <div className="turnstile-row">
                <TurnstileWidget
                  siteKey={LIVE_SCAN_TURNSTILE_SITE_KEY}
                  resetNonce={turnstileResetNonce}
                  onToken={(token) => {
                    if (token) setTurnstileError(null);
                    onTurnstileToken(token);
                  }}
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
          <div className="scan-examples" role="group" aria-label="Example sites">
            <span>Try</span>
            {examples.map((example) => (
              <button key={example.url} type="button" onClick={() => onPickExample(example.url)}>
                {example.url}
                <small>{example.hint}</small>
              </button>
            ))}
          </div>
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

// One shared loader, retryable after a failure. See lib/turnstile-script-loader.ts
// for why inferring load state from a leftover <script> tag deadlocks a remount.
const loadTurnstileScript = createTurnstileScriptLoader(TURNSTILE_SCRIPT_SRC, () =>
  typeof window === "undefined"
    ? null
    : {
        document: document as unknown as TurnstileScriptDocument,
        loaded: () => Boolean(window.turnstile)
      }
);

// Renders a Cloudflare Turnstile widget and reports its single-use token. The
// parent bumps `resetNonce` after each scan so the widget issues a fresh token.
export function TurnstileWidget({
  siteKey,
  resetNonce,
  onToken,
  onError
}: {
  siteKey: string;
  resetNonce: number;
  onToken: (token: string) => void;
  onError: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);
  onTokenRef.current = onToken;
  onErrorRef.current = onError;
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [widgetSize, setWidgetSize] = useState<TurnstileWidgetSize>("compact");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = (width: number) => setWidgetSize(selectTurnstileWidgetSize(width));
    updateSize(container.getBoundingClientRect().width);

    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((candidate) => candidate.target === container);
      updateSize(entry?.contentRect.width ?? container.getBoundingClientRect().width);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;

    loadTurnstileScript()
      .then(() => {
        if (cancelled || widgetIdRef.current || !containerRef.current || !window.turnstile) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          size: widgetSize,
          callback: (token) => onTokenRef.current(token),
          "error-callback": () => {
            onTokenRef.current("");
            if (widgetIdRef.current && window.turnstile) {
              try {
                window.turnstile.reset(widgetIdRef.current);
              } catch {
                /* widget already gone */
              }
            }
            onErrorRef.current("Turnstile verification could not be completed. Try the check again.");
          },
          "expired-callback": () => onTokenRef.current(""),
          "timeout-callback": () => onTokenRef.current("")
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
        onErrorRef.current("Turnstile could not load. Check your connection, then try the check again.");
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          /* widget already gone */
        }
        widgetIdRef.current = null;
        onTokenRef.current("");
      }
    };
  }, [siteKey, attempt, widgetSize]);

  useEffect(() => {
    if (resetNonce === 0) return;
    onTokenRef.current("");
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        /* nothing to reset */
      }
    }
  }, [resetNonce]);

  return (
    <>
      <div className="turnstile-widget" ref={containerRef} />
      {loadFailed && (
        <button
          className="ghost-button"
          type="button"
          onClick={() => {
            setLoadFailed(false);
            setAttempt((current) => current + 1);
          }}
        >
          Try the check again
        </button>
      )}
    </>
  );
}

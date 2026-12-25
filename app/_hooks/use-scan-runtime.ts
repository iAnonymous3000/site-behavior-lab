"use client";

import { useEffect, useRef, useState } from "react";
import type { ScanFormState } from "../_components/scan-controls";
import {
  LIVE_SCAN_ENABLED,
  LIVE_SCAN_TURNSTILE_SITE_KEY,
  OPEN_ACCESS_SCANNER,
  STATIC_EXPORT,
  STATIC_LIVE_SCAN_ENABLED,
  scannerApiUrl
} from "../client-runtime";
import type { ComparisonRunMode } from "@/lib/run-mode-copy";
import {
  heldRunModeOutcome,
  INVALID_SCAN_URL_MESSAGE,
  normalizeScanUrl,
  resolveScanPrefillNavigation
} from "@/lib/scan-prefill";
import {
  assertClientOperationOwner,
  ClientOperationOwner
} from "@/lib/client-operation-ownership";
import {
  deriveScanRuntimePolicy,
  fetchRuntimeScannerHealth,
  friendlyScanError,
  isAbortError,
  liveScannerStatusLabel,
  scannerStatusText
} from "@/lib/scan-client-orchestration";
import type { ScanRuntimeHealth } from "@/lib/scan-runtime-health";
import type { LoadedReport } from "@/lib/scan-report-view";
import { SINGLE_VISIT_DEFAULTS } from "@/lib/v3/browser-plans";
import { STOPPED_WAITING_V3, submittedRunMode, submitV3RuntimeScan, type V3LiveScanResult } from "@/lib/v3/client-scan";
import { useLeaveWarning } from "../investigate/use-leave-warning";

const INITIAL_SCAN_FORM: ScanFormState = { ...SINGLE_VISIT_DEFAULTS, url: "", accessKey: "" };

type UseScanRuntimeOptions = {
  reportPage: boolean;
  initialLoaded: LoadedReport | null;
  initialError: string | null;
  initialLoading: boolean;
  prepareViewer: () => Promise<unknown>;
};

type ScanLifecycleOperationKind = "submit";

/**
 * Own the browser-side v3 live scan lifecycle while keeping local report upload
 * adapters independent. Submissions run synchronously against `POST /api/v3/scan`
 * under an abortable `ClientOperationOwner` lease so duplicate clicks never fire
 * a second scan and stopping the wait fences late replies.
 */
export function useScanRuntime({
  reportPage,
  initialLoaded,
  initialError,
  initialLoading,
  prepareViewer
}: UseScanRuntimeOptions) {
  const [form, setForm] = useState<ScanFormState>(INITIAL_SCAN_FORM);
  const [loaded, setLoaded] = useState<LoadedReport | null>(initialLoaded);
  const [liveV3Result, setLiveV3Result] = useState<V3LiveScanResult | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(initialLoading);
  const [submitted, setSubmitted] = useState<{
    mode: ReturnType<typeof submittedRunMode>; activeInputProbe: boolean;
  } | null>(null);
  const [submittedUrl, setSubmittedUrl] = useState("");
  const [lastSharePath, setLastSharePath] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState("");
  useLeaveWarning(submitted !== null);
  // A completed lifecycle action that the visitor asked for is not an error. Routing
  // it through `error` would style stopping the local wait as a server failure.
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  // State updates are asynchronous and therefore cannot be the ownership
  // boundary for paid work. This ref is claimed synchronously before any
  // scan request can leave the tab.
  const operationOwnerRef = useRef(new ClientOperationOwner<ScanLifecycleOperationKind>());
  const [scannerHealth, setScannerHealth] = useState<ScanRuntimeHealth | null>(null);
  const [scannerHealthError, setScannerHealthError] = useState<string | null>(null);
  const [scannerHealthAttempt, setScannerHealthAttempt] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState("");
  // Bumped after every network scan attempt: Turnstile tokens are single-use.
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const [urlNotice, setUrlNotice] = useState("");
  const [reviewInput, setReviewInput] = useState<{ url: string; removed: boolean; settings: string } | null>(null);
  const reviewUrl = reviewInput?.url;
  const [urlError, setUrlError] = useState("");
  // The address a site's own "Scan ... again" link prefilled, so the form can
  // tell that arrival from typing.
  const [prefilledUrl, setPrefilledUrl] = useState<string | null>(null);
  // Keep the requested comparison until health says whether it is offered.
  const [heldMode, setHeldMode] = useState<ComparisonRunMode | null>(null);

  useEffect(() => {
    if (reportPage) return;
    // Preserve typing that preceded hydration. A supplied scan link is
    // applied separately and still takes precedence on first load.
    const entered = document.querySelector<HTMLInputElement>("#url")?.value;
    if (entered) setForm(current => current.url ? current : { ...current, url: entered });
    try {
      // Remove any legacy browser copy of a deployment-wide credential.
      localStorage.removeItem("sbl-access-key");
    } catch {
      /* localStorage unavailable */
    }
  }, [reportPage]);

  useEffect(() => {
    if (reportPage || typeof window === "undefined") return;
    const applyScanPrefill = () => {
      const navigation = resolveScanPrefillNavigation(window.location.href);
      if (!navigation) return;

      if (navigation.cleanHref !== window.location.href) {
        try {
          // Cleanup must succeed before target text reaches React state. This
          // also removes legacy query-prefill input from browser history.
          window.history.replaceState(window.history.state, "", navigation.cleanHref);
        } catch {
          return;
        }
      }

      if (navigation.targetUrl) {
        setForm((current) => ({
          ...current,
          url: navigation.targetUrl ?? current.url
        }));
        setReviewInput(null);
        setUrlNotice(navigation.inspect
          ? "This older link requested a connection inspection. A v3 visit cannot repeat that check. Only the address was filled in."
          : navigation.check
            ? "This older link requested a separate scroll check. A v3 visit records scrolling as part of the visit. Only the address was filled in."
            : "");
        setUrlError("");
        setPrefilledUrl(navigation.targetUrl);
        setHeldMode(navigation.mode);
      }
      if (navigation.scrollToScan) document.getElementById("scan")?.scrollIntoView();
    };

    applyScanPrefill();
    window.addEventListener("hashchange", applyScanPrefill);
    window.addEventListener("popstate", applyScanPrefill);
    return () => {
      window.removeEventListener("hashchange", applyScanPrefill);
      window.removeEventListener("popstate", applyScanPrefill);
    };
  }, [reportPage]);

  useEffect(() => {
    setLoaded(initialLoaded);
  }, [initialLoaded]);

  useEffect(() => {
    setError(initialError);
  }, [initialError]);

  useEffect(() => {
    setLoading(initialLoading);
  }, [initialLoading]);

  useEffect(
    () => () => {
      operationOwnerRef.current.cancelCurrent();
    },
    []
  );

  useEffect(() => {
    if (reportPage || !LIVE_SCAN_ENABLED) return;
    let cancelled = false;
    const controller = new AbortController();

    void fetchRuntimeScannerHealth({ resolveApiUrl: scannerApiUrl, signal: controller.signal }).then((result) => {
      if (cancelled) return;
      setScannerHealth(result.health);
      setScannerHealthError(result.error);
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reportPage, scannerHealthAttempt]);

  const policy = deriveScanRuntimePolicy({
    liveScanEnabled: LIVE_SCAN_ENABLED,
    staticExport: STATIC_EXPORT,
    staticLiveScanEnabled: STATIC_LIVE_SCAN_ENABLED,
    openAccessBuild: OPEN_ACCESS_SCANNER,
    reportPage,
    turnstileSiteKeyConfigured: Boolean(LIVE_SCAN_TURNSTILE_SITE_KEY),
    turnstileToken,
    health: scannerHealth,
    healthError: scannerHealthError
  });

  useEffect(() => {
    if (!scannerHealth) return;
    setForm((current) => ({
      ...current,
      compareGpc: current.compareGpc && policy.gpcComparisonEnabled,
      compareShields: current.compareShields && policy.shieldsComparisonEnabled
    }));
  }, [scannerHealth, policy.gpcComparisonEnabled, policy.shieldsComparisonEnabled]);

  // A change of visit conditions needs a fresh review. Completing the
  // challenge or entering the scanner access key does not change the visit.
  const settings = JSON.stringify([form.device, form.region, form.gpcEnabled, form.compareGpc,
    form.compareShields, form.shieldsStrength, form.activeInputProbe]);
  useEffect(() => {
    if (!reviewInput || reviewInput.settings === settings) return;
    setReviewInput(null);
    setReviewNotice("Visit settings changed. Plan the visit again to review them.");
  }, [reviewInput, settings]);

  // A mode a scan link asked for is applied once, after health answers: the
  // effect above clears any comparison set before then, since a static build
  // offers none until health says so. The form selects the mode if offered,
  // or keeps Single beside the run control's unavailable note. It never
  // submits: only the visitor's own press of the button does.
  useEffect(() => {
    if (heldMode === null || !scannerHealth) return;
    const outcome = heldRunModeOutcome({
      requested: heldMode,
      awaitingScannerHealth: policy.awaitingScannerHealth,
      offered: {
        gpc: policy.gpcComparisonEnabled,
        shields: policy.shieldsComparisonEnabled,
        consent: false
      }
    });
    if (outcome === "hold") return;
    setHeldMode(null);
    if (outcome !== "select") {
      setUrlNotice(heldMode === "consent"
        ? "This link requested an older consent comparison. New visits only observe consent controls."
        : "This scanner cannot run the linked comparison. Review the available visit settings.");
    }
    setForm((current) => ({
      ...current,
      compareGpc: outcome === "select" && heldMode === "gpc",
      compareShields: outcome === "select" && heldMode === "shields"
    }));
  }, [
    heldMode, scannerHealth,
    policy.awaitingScannerHealth,
    policy.gpcComparisonEnabled,
    policy.shieldsComparisonEnabled
  ]);

  function resetTurnstileIfRequired(): void {
    if (!policy.turnstileRequired) return;
    setTurnstileToken("");
    setTurnstileResetNonce((nonce) => nonce + 1);
  }

  async function runScan(targetUrl: string) {
    // React may deliver two submit handlers before `scanning` re-renders. The
    // synchronous owner is authoritative; a duplicate does not mutate UI or
    // send another POST.
    if (operationOwnerRef.current.current() !== null) return;
    setSubmittedUrl(targetUrl);
    if (!LIVE_SCAN_ENABLED) {
      setLoading(false);
      setLoaded(null);
      setLiveV3Result(null);
      setError("This published build cannot run live scans. Use an Actions-generated report, upload JSON, or run the Node app locally.");
      return;
    }
    if (policy.awaitingScannerHealth) {
      setLoading(false);
      setLoaded(null);
      setLiveV3Result(null);
      setError("Checking public scanner status. Try again in a moment.");
      return;
    }
    if (policy.scannerUnavailable) {
      setLoading(false);
      setLoaded(null);
      setLiveV3Result(null);
      setError(scannerHealthError || "The public scanner is not available right now. Try again shortly.");
      return;
    }
    if (policy.turnstileUnsupported) {
      setLoading(false);
      setLoaded(null);
      setLiveV3Result(null);
      setError(
        "This scanner requires Turnstile verification, but this site was not built with a Turnstile site key. Rebuild with NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY set to the Worker's site key."
      );
      return;
    }
    if (policy.awaitingTurnstile) {
      setLoading(false);
      setLoaded(null);
      setLiveV3Result(null);
      setError("Complete the Turnstile check before scanning.");
      return;
    }

    const operation = operationOwnerRef.current.claim("submit");
    if (operation === null) return;
    setLoading(true);
    const modeOptions = {
      form,
      gpcComparisonEnabled: policy.gpcComparisonEnabled,
      shieldsComparisonEnabled: policy.shieldsComparisonEnabled
    };
    setSubmitted({ mode: submittedRunMode(modeOptions), activeInputProbe: form.activeInputProbe });
    setError(null);
    setScanNotice(null);
    setLoaded(null);
    setLiveV3Result(null);

    try {
      const result = await submitV3RuntimeScan({
        targetUrl,
        prepareViewer,
        ...modeOptions,
        advertisedMaxAgeDays: policy.shareReportMaxAgeDays,
        advertisedScannerVersion: scannerHealth?.liveScan?.scannerVersion,
        scannerRequiresAccessKey: policy.scannerRequiresAccessKey,
        turnstileRequired: policy.turnstileRequired,
        turnstileToken,
        signal: operation.controller.signal,
        resolveApiUrl: scannerApiUrl
      });
      assertClientOperationOwner(operationOwnerRef.current, operation);
      setLiveV3Result(result);
      setLastSharePath(result.sharePath);
    } catch (scanError) {
      if (!operationOwnerRef.current.owns(operation) || isAbortError(scanError)) return;
      setError(
        scanError instanceof Error
          ? friendlyScanError(scanError, policy.openAccessScanner)
          : "Scan failed."
      );
    } finally {
      if (!operationOwnerRef.current.owns(operation)) return;
      operationOwnerRef.current.release(operation);
      setLoading(false);
      setSubmitted(null);
      resetTurnstileIfRequired();
    }
  }

  function cancelActiveScan(): void {
    const cancelled = operationOwnerRef.current.cancelCurrent();
    if (!cancelled) return;
    resetTurnstileIfRequired();
    setLoading(false);
    setSubmitted(null);
    setError(null);
    setScanNotice(STOPPED_WAITING_V3);
  }

  function clearScanFeedback() {
    setReviewNotice("");
    setSubmittedUrl("");
    setScanNotice(null);
  }

  function dismissBanner(): void {
    setError(null);
    clearScanFeedback();
    window.requestAnimationFrame(() => (document.getElementById("url") ?? document.getElementById("report"))?.focus());
  }

  function retryScannerHealth() {
    setScannerHealth(null);
    setScannerHealthError(null);
    setScannerHealthAttempt((attempt) => attempt + 1);
  }

  function prepareVisit() {
    if (operationOwnerRef.current.current() !== null) return;
    const trimmed = form.url.trim();
    setReviewInput(null);
    setReviewNotice("");
    // A rejected URL never reaches the network, so it is a field-level problem and
    // stays in the field. Mirroring it into `error` would raise the recovery banner,
    // pull focus out of the field the visitor still has to correct, announce the
    // same sentence twice, and hide the corpus hero until the next successful scan.
    if (!trimmed) {
      setUrlError("Enter a public URL to scan, for example https://example.com.");
      window.requestAnimationFrame(() => document.getElementById("url")?.focus());
      return;
    }
    const normalized = normalizeScanUrl(trimmed);
    if (!normalized) {
      setUrlNotice("");
      setUrlError(INVALID_SCAN_URL_MESSAGE);
      window.requestAnimationFrame(() => document.getElementById("url")?.focus());
      return;
    }
    setUrlError("");
    setForm((current) => ({ ...current, url: normalized }));
    const removed = /[?#]/.test(trimmed);
    setUrlNotice(
      removed
        ? "Removed the query string and fragment from the URL for privacy before scanning."
        : ""
    );
    setReviewInput({ url: normalized, removed, settings });
  }

  function confirmVisit() {
    if (!reviewUrl || form.url !== reviewUrl || normalizeScanUrl(form.url) !== reviewUrl ||
        policy.scanBlocked || (policy.scannerRequiresAccessKey && !form.accessKey.trim()) || loading) return;
    setReviewInput(null);
    void runScan(reviewUrl);
  }

  function closeReview() {
    setReviewInput(null);
    window.requestAnimationFrame(() => document.getElementById("url")?.focus());
  }

  function useExample(url: string) {
    setReviewInput(null);
    setReviewNotice("");
    setPrefilledUrl(null);
    setForm((current) => ({ ...current, url: `https://${url}` }));
    setUrlNotice("");
    setUrlError("");
    // Example chips prefill only; the visitor still chooses scan options and
    // deliberately submits before any paid browser work begins.
    window.requestAnimationFrame(() => document.getElementById("url")?.focus());
  }

  function updateAccessKey(accessKey: string) {
    setForm((current) => ({ ...current, accessKey }));
  }

  return {
    form,
    setForm,
    loaded,
    setLoaded,
    liveV3Result,
    setLiveV3Result,
    error,
    setError,
    loading,
    setLoading,
    scanning: submitted !== null,
    submitted, submittedUrl, lastSharePath, clearScanFeedback, reviewNotice,
    forgetLastLink: () => setLastSharePath(null),
    scanNotice,
    turnstileToken,
    turnstileResetNonce,
    setTurnstileToken,
    urlNotice,
    urlError,
    prefilledUrl,
    reviewUrl: reviewInput?.settings === settings && reviewUrl === form.url ? reviewUrl : null,
    reviewRemoved: reviewInput?.removed === true,
    closeReview,
    confirmVisit,
    clearUrlNotice: () => {
      if (reviewInput) setReviewNotice("Address changed. Plan the visit again to review it.");
      setReviewInput(null);
      setPrefilledUrl(null);
      setHeldMode(null);
      setUrlNotice("");
      setUrlError("");
    },
    policy,
    scannerStatus: scannerStatusText(scannerHealth, scannerHealthError),
    statusLabel: liveScannerStatusLabel({
      health: scannerHealth,
      error: scannerHealthError,
      liveScanEnabled: LIVE_SCAN_ENABLED,
      staticExport: STATIC_EXPORT
    }),
    retryScannerHealth,
    prepareVisit,
    useExample,
    updateAccessKey,
    cancelActiveScan,
    dismissBanner
  };
}

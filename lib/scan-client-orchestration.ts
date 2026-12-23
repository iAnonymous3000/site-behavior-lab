/** Shared browser policy, bounded scanner health and reader-facing errors.
 * Live submissions use the synchronous v3 endpoint in v3/client-scan.ts. */
import { fetchJsonResponseWithPolicy } from "./client-fetch-policy";
import { isRecord } from "./guards";
import { LIVE_CLOCK_MESSAGE, LIVE_RECEIPT_VERSION_V3, LIVE_UPDATE_MESSAGE, supportsLiveReceiptV3, withinDispatchWindowV3 } from "./v3/live-contract";
import { scanFailureText, type ScanFailureNotice } from "./scan-failure-causes";
import { isScanRuntimeHealth, shareReportMaxAgeDays, type ScanRuntimeHealth } from "./scan-runtime-health";

type RuntimeScanFetcher = (input: string, init: RequestInit) => Promise<Response>;
const SCAN_HEALTH_RESPONSE_MAX_BYTES = 64 * 1024;

export type ScanRuntimePolicy = {
  gpcComparisonEnabled: boolean;
  shieldsComparisonEnabled: boolean;
  openAccessScanner: boolean;
  liveApiServesReportPages: boolean;
  scannerRequiresAccessKey: boolean;
  scannerUnavailable: boolean;
  turnstileRequired: boolean;
  turnstileUnsupported: boolean;
  awaitingTurnstile: boolean;
  awaitingScannerHealth: boolean;
  scanBlocked: boolean;
  /** The scanner's own share retention in days; null while pending, after a failure, or when it reports none. */
  shareReportMaxAgeDays: number | null;
};

export function deriveScanRuntimePolicy(input: {
  liveScanEnabled: boolean;
  staticExport: boolean;
  staticLiveScanEnabled: boolean;
  openAccessBuild: boolean;
  reportPage: boolean;
  turnstileSiteKeyConfigured: boolean;
  turnstileToken: string;
  health: ScanRuntimeHealth | null;
  healthError: string | null;
}): ScanRuntimePolicy {
  // Before health resolves, a dynamic build may render its configured options
  // while submission remains blocked. Once health answers, advertised false
  // is authoritative on every surface, not only the static-live client.
  const gpcComparisonEnabled = input.health
    ? input.health.capabilities?.gpcComparison === true
    : !input.staticExport;
  const shieldsComparisonEnabled = input.health
    ? input.health.capabilities?.shieldsComparison === true
    : !input.staticExport;
  // The build flag is only a pre-health rendering hint. Once the live edge has
  // answered, its resolved posture is authoritative so an activation-time
  // access gate cannot be hidden by an older open-access Pages build.
  const openAccessScanner = input.health
    ? input.health.openAccess === true
    : input.openAccessBuild;
  const liveApiServesReportPages =
    input.reportPage || input.health?.capabilities?.savedReportPages === true;
  const scannerRequiresAccessKey =
    input.liveScanEnabled &&
    !openAccessScanner &&
    (!input.staticLiveScanEnabled || input.health?.authenticated === true);
  const scannerUnavailable =
    input.liveScanEnabled && (Boolean(input.healthError) || (input.health !== null && !acceptsVisits(input.health)));
  const turnstileRequired = input.liveScanEnabled && input.health?.turnstile === true;
  const turnstileUnsupported = turnstileRequired && !input.turnstileSiteKeyConfigured;
  const awaitingTurnstile =
    turnstileRequired && input.turnstileSiteKeyConfigured && !input.turnstileToken;
  const awaitingScannerHealth =
    input.liveScanEnabled &&
    !input.reportPage &&
    input.health === null &&
    input.healthError === null;
  const scanBlocked =
    awaitingScannerHealth || scannerUnavailable || turnstileUnsupported || awaitingTurnstile;

  return {
    gpcComparisonEnabled,
    shieldsComparisonEnabled,
    openAccessScanner,
    liveApiServesReportPages,
    scannerRequiresAccessKey,
    scannerUnavailable,
    turnstileRequired,
    turnstileUnsupported,
    awaitingTurnstile,
    awaitingScannerHealth,
    scanBlocked,
    shareReportMaxAgeDays: shareReportMaxAgeDays(input.health)
  };
}

function acceptsVisits(health: ScanRuntimeHealth) {
  return health.ok && health.status !== "error" && health.scansAvailable === true &&
    health.capabilities?.singleScan !== false;
}

export async function fetchRuntimeScannerHealth(options: {
  resolveApiUrl: (path: string) => string;
  fetcher?: RuntimeScanFetcher;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ health: ScanRuntimeHealth | null; error: string | null }> {
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  const started = Date.now();
  try {
    const { payload } = await fetchJsonResponseWithPolicy(
      options.resolveApiUrl("/api/health"),
      { cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: options.signal },
      {
        fetchImpl: fetcher as typeof fetch,
        label: "Scanner health check",
        maxBytes: SCAN_HEALTH_RESPONSE_MAX_BYTES,
        connectTimeoutMs: options.timeoutMs ?? 8_000,
        operationTimeoutMs: options.timeoutMs ?? 8_000
      }
    );
    if (!isScanRuntimeHealth(payload) ||
        (payload.ok && (typeof payload.scansAvailable !== "boolean" || payload.status === "error" ||
          (payload.scansAvailable && payload.capabilities?.singleScan === false)))) {
      throw new Error("Scanner health check failed.");
    }
    if (!payload.ok) {
      return {
        health: null,
        error: payload.error || "The public scanner is not ready for scans right now."
      };
    }
    if (payload.scansAvailable && (payload.liveScan?.receiptVersion !== LIVE_RECEIPT_VERSION_V3 ||
        !supportsLiveReceiptV3(payload.liveScan.scannerVersion))) {
      return { health: null, error: LIVE_UPDATE_MESSAGE };
    }
    if (payload.scansAvailable && payload.timestamp !== undefined &&
        !withinDispatchWindowV3(Date.parse(payload.timestamp), started, Date.now())) {
      return { health: null, error: LIVE_CLOCK_MESSAGE };
    }
    return { health: payload, error: null };
  } catch {
    return {
      health: null,
      error: "Public scanner status is unavailable. Try again shortly."
    };
  }
}

export function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === "AbortError";
}

export function liveScannerStatusLabel(input: {
  health: ScanRuntimeHealth | null;
  error: string | null;
  liveScanEnabled: boolean;
  staticExport: boolean;
}): string {
  if (!input.liveScanEnabled) return input.staticExport ? "Evidence Library" : "Controlled";
  if (input.error === LIVE_CLOCK_MESSAGE) return "Check time";
  if (input.error) return "Offline";
  if (!input.health) return "Checking";
  if (!acceptsVisits(input.health)) return "Offline";
  return input.health.status === "ok" ? "Live" : input.health.ok ? "Limited" : "Offline";
}

export function scannerStatusText(health: ScanRuntimeHealth | null, error: string | null): string {
  if (error) return error;
  if (!health) return "Checking public scanner status...";
  if (!acceptsVisits(health)) return "Scanner temporarily unavailable. Try again later.";

  const storage = health.storage ? ` Storage: ${health.storage.toUpperCase()}.` : "";
  const minuteLimit = health.limits?.publicScanRateLimitPerMinute;
  const dayLimit = health.limits?.publicScanRateLimitPerDay;
  const limits =
    typeof minuteLimit === "number" && typeof dayLimit === "number"
      ? ` Limited to ${minuteLimit} visits per minute and ${dayLimit} per day per client. A comparison uses two visits.`
      : " Rate-limited per client.";
  const comparisons = [
    health.capabilities?.gpcComparison ? "GPC" : null,
    health.capabilities?.shieldsComparison ? "Brave Shields" : null
  ].filter((label): label is string => label !== null);
  const comparison =
    comparisons.length > 1
      ? ` ${comparisons.slice(0, -1).join(", ")} and ${comparisons[comparisons.length - 1]} comparisons are available.`
      : comparisons.length === 1
        ? ` ${comparisons[0]} comparison is available.`
        : "";
  const adblock =
    health.checks?.adblock?.active === false
      ? " Brave Shields classification is unavailable on this scanner."
      : "";

  const warning = health.status === "ok" ? "" : " The scanner reports a maintenance warning. Visits remain available.";
  if (health.openAccess) {
    return `Public scanner ready. No access key required.${limits}${comparison}${storage}${adblock}${warning}`;
  }
  return `Scanner ready. Access key required.${comparison}${storage}${adblock}${warning}`;
}

/**
 * The reader-facing text for a failed scan.
 *
 * This used to infer the cause by testing the server's message for substrings
 * in order, which is how "Durable scan admission must use the private
 * coordinator" became "That address can't be scanned... not localhost, private
 * networks" -- the product blaming a visitor's public URL for a server
 * misconfiguration. The cause is now declared by whoever throws and carried on
 * the wire; see lib/scan-failure-causes.ts.
 *
 * An undeclared cause returns the server's own words unchanged, with no added
 * instruction. That is deliberate: the unclassified case is exactly where the
 * old code guessed.
 */
export function friendlyScanError(error: unknown, openAccessScanner: boolean): string {
  const notice = scanFailureNoticeFor(error, openAccessScanner);
  return notice.action ? `${notice.message} ${notice.action}` : notice.message;
}

/** The structured notice, for surfaces that render the action separately. */
export function scanFailureNoticeFor(
  error: unknown,
  openAccessScanner: boolean
): ScanFailureNotice {
  // Only words this client or the scanner wrote reach the reader: a sentence
  // handed in as text, a plain Error, a scanner refusal, or a
  // fetch policy refusal (which carries a code). Anything else is the
  // browser's or the bundler's own exception, a chunk that failed to load or
  // a storage refusal, worded for a console.
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error &&
          (error.name === "Error" ||
            error instanceof ScanRequestError ||
            typeof (error as { code?: unknown }).code === "string")
        ? error.message
        : "This page hit an unexpected error while handling the scan.";
  const cause = error instanceof ScanRequestError ? error.failureCause : undefined;
  // Passed through unchecked: scanFailureText validates the wait itself.
  const retryAfterSeconds = error instanceof ScanRequestError ? error.retryAfterSeconds : undefined;
  return scanFailureText(cause, message, { openAccessScanner, retryAfterSeconds });
}

export class ScanRequestError extends Error {
  constructor(
    message: string,
    readonly failureCause?: unknown,
    /** A quota refusal's wait, as sent. Absent from older producers. */
    readonly retryAfterSeconds?: unknown
  ) {
    super(message);
    this.name = "ScanRequestError";
  }
}

/**
 * Bounded client submission helper for Site Behavior Lab v3 live scans.
 *
 * Uses the shared bounded JSON fetch policy (`lib/client-fetch-policy.ts`) so
 * the homepage keeps strict byte caps, timeout guards, duplicate-key rejection,
 * and structured server error causes while dynamically loading the v3 report
 * validator only after a scan succeeds (keeping the initial homepage JS small).
 */

import {
  CLIENT_FETCH_OPERATION_TIMEOUT_MS,
  ClientFetchTimeoutError,
  ClientInvalidJsonError,
  ClientResponseTooLargeError,
  fetchJsonResponseWithPolicy
} from "../client-fetch-policy";
import { isRecord } from "../guards";
import { VISIT_RETRY_WARNING } from "../public-errors";
import { BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES } from "../report-resource-limits";
import { ScanRequestError } from "../scan-client-orchestration";
import { scanResponseDeadlineMsV3 } from "./scan-deadlines";
import { buildV3ScanBody, buildV3ScanHeaders } from "./client-urls";
import { LIVE_SCAN_CONTRACT_V3, LIVE_UPDATE_MESSAGE, supportsLiveReceiptV3 } from "./live-contract";
import type { RunMode } from "../run-mode-copy";
import type { ComparisonAxisV3, ScanDeviceV3, ScanRegionIdV3, ScanReportV3 } from "./schema";

export type V3LiveScanResult = {
  report: ScanReportV3;
  reportId: string;
  expiresAt: string;
  sharePath: string;
  apiPath: string;
  pdfPath: string;
};

export type V3RuntimeScanForm = {
  device: ScanDeviceV3;
  region: ScanRegionIdV3;
  gpcEnabled: boolean;
  compareGpc: boolean;
  compareShields: boolean;
  shieldsStrength: "standard" | "aggressive";
  compareConsent?: boolean;
  activeInputProbe?: boolean;
  accessKey: string;
};

export type V3RuntimeScanFetcher = (input: string, init: RequestInit) => Promise<Response>;

export const STOPPED_WAITING_V3 =
  "Stopped waiting. The visit may have run and a report may have been saved. Starting again makes a new visit.";

const REQUEST_MAY_HAVE_ARRIVED =
  "The scanner did not return an answer. " + VISIT_RETRY_WARNING;

function unreadableScannerAnswer(status: number) {
  const reason = `The scanner answered HTTP ${status} without a readable reason.`;
  return status >= 500 ? reason + " " + VISIT_RETRY_WARNING : reason;
}

type ScanModeOptions = {
  form: V3RuntimeScanForm;
  gpcComparisonEnabled: boolean;
  shieldsComparisonEnabled: boolean;
  consentComparisonEnabled?: boolean;
};

/** Use the same effective mode for the submitted body and its progress text. */
export function submittedRunMode(input: ScanModeOptions): Exclude<RunMode, "consent"> {
  if (input.form.compareConsent) throw new Error("Hosted scans observe consent controls only.");
  if (input.gpcComparisonEnabled && input.form.compareGpc) return "gpc";
  if (input.shieldsComparisonEnabled && input.form.compareShields) return "shields";
  return "single";
}

export function buildV3ScanRequestPayload(input: ScanModeOptions & {
  targetUrl: string;
  turnstileRequired: boolean;
  turnstileToken: string;
}) {
  const mode = submittedRunMode(input);

  const comparisons: ComparisonAxisV3[] = [];
  let gpcEnabled = input.form.gpcEnabled;

  if (mode === "gpc") {
    // Baseline runs without GPC so the comparison arm isolates Sec-GPC: 1.
    gpcEnabled = false;
    comparisons.push("gpc");
  } else if (mode === "shields") {
    comparisons.push(input.form.shieldsStrength === "aggressive" ? "shields-aggressive" : "shields-standard");
  }

  return buildV3ScanBody({
    url: input.targetUrl,
    device: input.form.device,
    region: input.form.region,
    gpcEnabled,
    consentMode: "observe",
    activeInputProbe: input.form.activeInputProbe,
    comparisons,
    turnstileToken: input.turnstileRequired ? input.turnstileToken : undefined
  });
}

/** All live browser submissions share one key writer and never follow
 * redirects, send browser cookies, cache responses or attach a referrer. */
export function scannerSubmission<T extends { turnstileToken?: string }>(
  body: T, accessToken?: string, signal?: AbortSignal
): RequestInit {
  return {
    method: "POST",
    headers: buildV3ScanHeaders({ turnstileToken: body.turnstileToken, accessToken }),
    signal,
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer"
  };
}

type SubmissionOptions = {
  /** An advertised shorter lifetime also bounds the returned share. */
  advertisedMaxAgeDays?: number | null;
  /** Browser forms use the health response. Direct callers pin their local build. */
  advertisedScannerVersion?: string;
  signal?: AbortSignal;
  resolveApiUrl: (path: string) => string;
  prepareViewer?: () => Promise<unknown>;
  fetcher?: V3RuntimeScanFetcher;
  responseConnectTimeoutMs?: number;
  responseOperationTimeoutMs?: number;
};

export function submitV3RuntimeScan(options: ScanModeOptions & SubmissionOptions & {
  targetUrl: string;
  scannerRequiresAccessKey: boolean;
  turnstileRequired: boolean;
  turnstileToken: string;
}): Promise<V3LiveScanResult> {
  return submitV3Visit({
    ...options,
    body: buildV3ScanRequestPayload(options),
    accessToken: options.scannerRequiresAccessKey ? options.form.accessKey : undefined
  });
}

// A missing client chunk must not consume a visit. Bound preparation
// separately from the time allowed for the scanner to send its reply.
async function prepareReaders(options: SubmissionOptions) {
  const { signal } = options;
  signal?.throwIfAborted();
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => stopped.reject(new Error("timeout")), CLIENT_FETCH_OPERATION_TIMEOUT_MS);
  try {
    const [reader] = await Promise.race([
      Promise.all([import("./validate-live-response"), options.prepareViewer?.()]),
      stopped.promise
    ]);
    return reader.validateLiveResponseV3;
  } catch {
    signal?.throwIfAborted();
    throw new Error("The report reader could not load. No visit was requested. Reload this page before trying again.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Both forms share submission, interruption, byte limits and receipt checks.
 * Never send this random correlation id to the target or put it in the report. */
export async function submitV3Visit(options: SubmissionOptions & {
  body: ReturnType<typeof buildV3ScanBody>;
  accessToken?: string;
}): Promise<V3LiveScanResult> {
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const expectedScannerVersion = options.advertisedScannerVersion ?? LIVE_SCAN_CONTRACT_V3.scannerVersion;
  if (!supportsLiveReceiptV3(expectedScannerVersion)) throw new Error(LIVE_UPDATE_MESSAGE);
  const validateLiveResponseV3 = await prepareReaders(options);
  options.signal?.throwIfAborted();
  const body = { ...options.body, requestId, expectedScannerVersion, receiptVersion: LIVE_SCAN_CONTRACT_V3.receiptVersion };
  const connectTimeoutMs = options.responseConnectTimeoutMs ?? scanResponseDeadlineMsV3(body.comparisons.length);
  const operationTimeoutMs =
    options.responseOperationTimeoutMs ?? connectTimeoutMs + CLIENT_FETCH_OPERATION_TIMEOUT_MS;
  const submission = scannerSubmission(body, options.accessToken, options.signal);
  const started = Date.now();
  let status = 0;
  let payload: unknown = null;
  try {
    const result = await fetchJsonResponseWithPolicy(
      options.resolveApiUrl("/api/v3/scan"),
      submission,
      {
        label: "Scan response",
        maxBytes: BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES,
        connectTimeoutMs,
        operationTimeoutMs,
        fetchImpl: (async (input: string, init: RequestInit) => {
          try {
            return await fetcher(input, init);
          } catch (error) {
            // Fetch cannot distinguish a lost reply from a request never sent.
            if (error instanceof TypeError) throw new Error(REQUEST_MAY_HAVE_ARRIVED);
            throw error;
          }
        }) as typeof fetch,
        acceptResponse: (response) => {
          status = response.status;
          return true;
        }
      }
    );
    payload = result.payload;
  } catch (error) {
    if (error instanceof TypeError && status && !options.signal?.aborted) {
      throw new Error("The scanner reply was interrupted. " + VISIT_RETRY_WARNING);
    }
    if (error instanceof ClientInvalidJsonError && status === 429) {
      throw new ScanRequestError(unreadableScannerAnswer(status), "request-limit");
    }
    if (error instanceof ClientInvalidJsonError && (status < 200 || status >= 300)) {
      throw new Error(unreadableScannerAnswer(status));
    }
    // Retain the fetch policy's typed reason. Only this POST can start a
    // visit. The same timeout on a read or a status check cannot.
    if (error instanceof ClientFetchTimeoutError || error instanceof ClientResponseTooLargeError || error instanceof ClientInvalidJsonError) {
      error.message += " " + VISIT_RETRY_WARNING;
    }
    throw error;
  }

  if (isRecord(payload) && payload.ok === false && typeof payload.error === "string") {
    // The previous edge refused unfamiliar fields before running a visit.
    if ((status === 400 && payload.error === "Unrecognized scan option.") ||
        (status === 409 && payload.error === LIVE_UPDATE_MESSAGE)) throw new Error(LIVE_UPDATE_MESSAGE);
    throw new ScanRequestError(payload.error, payload.cause, payload.retryAfterSeconds);
  }
  if (status < 200 || status >= 300) {
    throw new Error(unreadableScannerAnswer(status));
  }
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.report)) {
    throw new Error("The scanner returned an unexpected v3 scan response. " + VISIT_RETRY_WARNING);
  }

  const received = Date.now();
  options.signal?.throwIfAborted();
  return validateLiveResponseV3(payload, body, started, received, options.advertisedMaxAgeDays);
}

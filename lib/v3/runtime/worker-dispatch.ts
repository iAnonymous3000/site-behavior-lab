/** Optional authenticated regional dispatch. A locale alone never establishes egress. */
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../../report-resource-limits";
import { regionalDispatchDeadlineMsV3 } from "../scan-deadlines";
import { readUpstreamV3 } from "./upstream-response";
import { parseStrictJson } from "../../strict-json";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { applyRegionalProfileV3, type ScanRequestV3 } from "../visit-plan";
import { visitMatchIssuesV3 } from "../visit-match";
import { toPublicScanReportV3 } from "../public-report";
import { assertNoUnredactedSecretsV3, redactScanReportV3 } from "../redaction";
import type { ScanRegionIdV3, ScanReportV3 } from "../schema";
import { validateReportEvidenceV3 } from "../summary-evidence";

export type { ScanRegionIdV3 };
export { applyRegionalProfileV3, REGIONAL_EGRESS_PROFILES_V3, type RegionalEgressProfileV3 } from "../visit-plan";

export type RegionalWorkerUpstreamConfigV3 = {
  region: Exclude<ScanRegionIdV3, "auto">;
  endpointUrl: string;
  hmacSecret: string;
  timeoutMs?: number;
};

export type DispatchScanOptionsV3 = {
  region?: ScanRegionIdV3;
  upstreams?: readonly RegionalWorkerUpstreamConfigV3[];
  /** Default pure-Cloudflare / local Container executor. */
  defaultExecutor: (request: ScanRequestV3) => Promise<ScanReportV3>;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  signal?: AbortSignal;
};

/** Compute deterministic HMAC-SHA256 dispatch signature (`timestamp.body`). */
export function signWorkerDispatchPayloadV3(secret: string, timestampSec: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
}

/** Constant-time verification for regional worker endpoints receiving dispatched scan requests. */
export function verifyWorkerDispatchSignatureV3(input: {
  secret: string;
  timestampSec: string;
  signatureHex: string;
  body: string;
  nowMs?: number;
  maxSkewSec?: number;
}): boolean {
  if (typeof input.secret !== "string" || input.secret.length < 16) return false;
  if (!/^\d{10}$/.test(input.timestampSec)) return false;
  const ts = Number(input.timestampSec);
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const maxSkew = input.maxSkewSec ?? 60;
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > maxSkew) return false;
  if (!/^[a-f0-9]{64}$/i.test(input.signatureHex)) return false;

  const expected = signWorkerDispatchPayloadV3(input.secret, input.timestampSec, input.body);
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(input.signatureHex, "hex"));
}

/**
 * Dispatch a v3 scan to a configured regional HTTP worker when the requested
 * region matches one, falling back cleanly to the pure-Cloudflare default
 * container executor otherwise.
 */
export async function dispatchScanV3(
  request: ScanRequestV3,
  options: DispatchScanOptionsV3
): Promise<{ report: ScanReportV3; backend: "cloudflare-default" | "regional-http-worker" }> {
  const region = options.region ?? "auto";
  const upstream =
    region !== "auto"
      ? options.upstreams?.find((u) => u.region === region)
      : undefined;

  const enriched = applyRegionalProfileV3(request, region, { verifiedEgress: Boolean(upstream) });

  if (!upstream) {
    const report = await options.defaultExecutor(enriched);
    return { report, backend: "cloudflare-default" };
  }

  if (!upstream.endpointUrl.toLowerCase().startsWith("https://")) {
    throw new Error(`Refusing non-HTTPS regional worker endpoint for ${upstream.region}`);
  }
  if (upstream.hmacSecret.length < 16) {
    throw new Error(`Regional worker HMAC secret for ${upstream.region} is too short`);
  }

  const nowFn = options.nowMs ?? Date.now;
  const requestStartedAtMs = nowFn();
  const body = JSON.stringify(enriched);
  const timestampSec = String(Math.floor(requestStartedAtMs / 1000));
  const signature = signWorkerDispatchPayloadV3(upstream.hmacSecret, timestampSec, body);
  const nonce = randomBytes(12).toString("hex");
  const fetchFn = options.fetchImpl ?? fetch;

  const timeoutMs = regionalDispatchDeadlineMsV3(enriched.comparisons?.length ?? 0, upstream.timeoutMs);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException("Regional worker timed out.", "TimeoutError")), timeoutMs);
  try {
    const bytes = await readUpstreamV3(fetchFn, `${upstream.endpointUrl.replace(/\/+$/, "")}/internal/v3/scan`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sbl-dispatch-ts": timestampSec,
        "x-sbl-dispatch-sig": signature,
        "x-sbl-dispatch-nonce": nonce,
        "x-sbl-region": upstream.region
      },
      body,
      signal
    }, `Regional worker (${upstream.region})`, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const rawReport = parseStrictJson(text, bytes.byteLength) as ScanReportV3;
    const initiallyRedacted = redactScanReportV3(rawReport);
    const initialIssues = validateReportEvidenceV3(initiallyRedacted);
    if (initialIssues.length > 0) {
      throw new Error(`Regional worker (${upstream.region}) returned invalid ScanReportV3: ${initialIssues.join("; ")}`);
    }
    const redacted = redactScanReportV3(toPublicScanReportV3(initiallyRedacted));
    assertNoUnredactedSecretsV3(redacted);
    const issues = validateReportEvidenceV3(redacted);
    if (issues.length > 0) {
      throw new Error(`Regional worker (${upstream.region}) returned invalid ScanReportV3: ${issues.join("; ")}`);
    }
    const matchIssues = visitMatchIssuesV3(redacted, enriched, requestStartedAtMs, nowFn());
    if (matchIssues.length > 0) {
      throw new Error(
        `Regional worker (${upstream.region}) returned a report that does not match the request: ${matchIssues.join("; ")}`
      );
    }
    return { report: redacted, backend: "regional-http-worker" };
  } finally {
    clearTimeout(timer);
  }
}

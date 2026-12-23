import { liveReportDigestV3, liveReportPathsV3 } from "./live-response";
import { parseReportExpiryMsV3 } from "./report-expiry";
import { LIVE_RECEIPT_VERSION_V3, supportsLiveReceiptV3, withinDispatchWindowV3 } from "./live-contract";
import { DEFAULT_V3_REPORT_MAX_AGE_DAYS, latestShareExpiryMsV3 } from "./share-retention";
import { validateReportEvidenceV3 } from "./summary-evidence";
import { applyRegionalProfileV3 } from "./visit-plan";
import { visitPlanIssuesV3 } from "./visit-match";
import type { ScanReportV3 } from "./schema";
import type { buildV3ScanBody } from "./client-urls";

const UNVERIFIED_REPLY = "A report may have been saved. Starting again makes a new visit. No links were opened.";

/** Received JSON is untrusted even when the embedded visit is internally
 * consistent. Bind a fresh result to this submission before offering any link. */
export function validateLiveResponseV3(
  payload: Record<string, unknown>,
  sent: ReturnType<typeof buildV3ScanBody> & { requestId: string; expectedScannerVersion: string; receiptVersion: number },
  started: number, received: number, advertisedMaxAgeDays?: number | null
) {
  const report = payload.report as ScanReportV3;
  const issues = validateReportEvidenceV3(report);
  if (issues.length) throw new Error(`The scan report failed validation. ${issues[0]} ${UNVERIFIED_REPLY}`);
  const { reportId } = report;
  const paths = liveReportPathsV3(reportId);
  const regional = payload.backend === "regional-http-worker";
  const request = applyRegionalProfileV3(
    { ...sent, acquisition: "live-api" }, sent.region, { verifiedEgress: regional }
  );
  const scannedAt = parseReportExpiryMsV3(report.scannedAt);
  const issued = parseReportExpiryMsV3(payload.issuedAt);
  const expiry = parseReportExpiryMsV3(payload.expiresAt);
  const maxAgeDays = Math.min(advertisedMaxAgeDays ?? DEFAULT_V3_REPORT_MAX_AGE_DAYS, DEFAULT_V3_REPORT_MAX_AGE_DAYS);
  if (
    !/^\d{8}-[a-f0-9]{32}$/.test(reportId) || payload.reportId !== reportId ||
    payload.requestId !== sent.requestId || payload.visibility !== "unlisted" ||
    payload.sharePath !== paths.sharePath || payload.apiPath !== paths.apiPath || payload.pdfPath !== paths.pdfPath ||
    !(issued >= scannedAt - 60_000 && expiry > issued &&
      expiry <= latestShareExpiryMsV3(scannedAt, issued, maxAgeDays)) ||
    (regional ? sent.region === "auto" : payload.backend !== "cloudflare-default") ||
    sent.receiptVersion !== LIVE_RECEIPT_VERSION_V3 || payload.receiptVersion !== sent.receiptVersion ||
    !supportsLiveReceiptV3(sent.expectedScannerVersion) ||
    report.provenance.scannerVersion !== sent.expectedScannerVersion ||
    visitPlanIssuesV3(report, request).length ||
    payload.reportDigest !== liveReportDigestV3(report)
  ) {
    throw new Error("The scanner response did not match this request or its saved report. " + UNVERIFIED_REPLY);
  }
  // A skewed clock and a stale response can look alike. Keep both checks
  // mandatory and give clock guidance only after all other bindings pass.
  const expired = !(expiry > received);
  if (expired || !withinDispatchWindowV3(scannedAt, started, received) || !withinDispatchWindowV3(issued, started, received)) {
    const reason = expired ? "The report may have expired." : "The scan time did not match this request.";
    throw new Error(reason + " Check your device’s date and time. " + UNVERIFIED_REPLY);
  }
  return { report, reportId, ...paths, expiresAt: new Date(expiry).toISOString() };
}

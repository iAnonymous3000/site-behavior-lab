import { sha256Hex } from "../sha256";
import { canonicalJsonV3 } from "./canonical-json";
import type { ScanReportV3 } from "./schema";

/** A fresh response links only to the immutable id in the report. */
export function liveReportPathsV3(reportId: string) {
  const apiPath = `/api/v3/reports/${reportId}`;
  return { sharePath: `/v3/reports/${reportId}`, apiPath, pdfPath: apiPath + "/pdf" };
}

/** Hash the exact public object. No lossy projection before comparison. */
export function liveReportDigestV3(report: ScanReportV3) {
  return sha256Hex(canonicalJsonV3(report));
}

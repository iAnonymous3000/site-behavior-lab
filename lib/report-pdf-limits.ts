/**
 * Keep this contract dependency-free. The Worker, storage and production
 * checks share the renderer's limits without loading Playwright.
 *
 * The largest PDF in the original sizing sample was 1.38 MB. The 24 MiB
 * ceiling leaves room for larger reports. Reject an oversized export in
 * full so readers never receive a truncated document.
 */
export const REPORT_PDF_MAX_BYTES = 24 * 1024 * 1024;

// Only name the operation that returned a 503. A stage does not establish
// why it failed. Never include a request path, identifier or exception.
export const PDF_FAILURE_HEADER = "x-sbl-pdf-failure-stage";
export const PDF_FAILURE_STAGES = ["read-quota", "container-forward", "report-load", "renderer", "renderer-busy"] as const;

export function pdfFailureHeaders(stage: typeof PDF_FAILURE_STAGES[number]): Record<string, string> {
  return { [PDF_FAILURE_HEADER]: stage };
}

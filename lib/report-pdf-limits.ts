/**
 * The PDF response contract has no imports. The Worker and the production
 * probes must be able to load it without the renderer or its dependencies.
 *
 * Two callers need it and only one of them can load lib/report-pdf.ts: the
 * container smoke (scripts/smoke-docker.mjs) reads the response under this
 * bound, and pulling in the renderer would pull in Playwright with it. A second
 * hand-written copy is exactly the "one contract restated in two files" shape
 * this repository keeps finding, so the number lives here and both sides import
 * it.
 *
 * Sized against measurement, not taste: the largest document the committed
 * corpus renders is 1.38 MB, so this is roughly seventeen times the observed
 * worst case. A render above it is REFUSED, never clipped.
 */
export const REPORT_PDF_MAX_BYTES = 24 * 1024 * 1024;

// Only name the operation that returned a 503. A stage does not establish
// why it failed. Never include a request path, identifier or exception.
export const PDF_FAILURE_HEADER = "x-sbl-pdf-failure-stage";
export const PDF_FAILURE_STAGES = ["read-quota", "container-forward", "report-load", "renderer"] as const;

export function pdfFailureHeaders(stage: typeof PDF_FAILURE_STAGES[number]): Record<string, string> {
  return { [PDF_FAILURE_HEADER]: stage };
}

import type { ScanResult } from "./types";

// Reader-only. Neither a small response nor a redirect identifies a challenge.
// Apply the existing 12-request interstitial ceiling to legacy redirects only.
const STATIC = "legacy-sparse-static";
const REDIRECT = "legacy-sparse-redirect";

export function archivedSubjectLimit(run: ScanResult): string | null {
  if (run.summary.status !== 200 || run.summary.pageTitle || run.screenshot ||
      run.storage.length || run.fingerprintEvents.length || !run.requests.length || run.requests.length > 12) return null;
  const docs = run.requests.filter(row => row.resourceType === "document");
  if (docs.length > 1 && docs[0].status !== null && docs[0].status >= 300 && docs[0].status < 400 &&
      run.conditions.requestedUrl !== run.conditions.finalUrl) return REDIRECT;
  if (docs.length === 1 && run.requests.length <= 3 && !run.cookies.length &&
      run.requests.every(row => ["document", "image", "stylesheet"].includes(row.resourceType))) return STATIC;
  return null;
}

export function archivedSubjectExplanation(reasons: readonly string[]): string | null {
  if (reasons.includes(REDIRECT)) return "The visit redirected to a different address and recorded few requests. No title or screenshot survives to identify the page.";
  if (reasons.includes(STATIC)) return "The archive shows at most three requests for a document and static resources. It has no title or screenshot to identify the page.";
  return null;
}

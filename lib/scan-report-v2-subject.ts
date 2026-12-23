import type { ScanRunV2 } from "./scan-report-v2";

/**
 * Whether two runs observed the same normalized origin and route shape.
 *
 * Kept dependency-light because comparison policy is rendered on the static
 * application shell, while the full semantic evaluator is needed only when a
 * report wire is read.
 */
export function subjectsMatch(a: ScanRunV2, b: ScanRunV2): boolean {
  return (
    a.subject.observed.origin === b.subject.observed.origin &&
    a.subject.observed.routeShape === b.subject.observed.routeShape
  );
}

/** Check the stored host boundary without reclassifying historical subjects
 * against today's public suffix list. This cannot authenticate an upload. */
export function subjectMatchesOrigin(subject: ScanRunV2["subject"]["observed"]): boolean {
  try {
    const url = new URL(subject.origin);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const domain = subject.registrableDomain.toLowerCase().replace(/\.$/, "");
    return domain.length > 0 && (host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

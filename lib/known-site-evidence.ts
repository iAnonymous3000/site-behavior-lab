import type { HomepageKnownSite } from "./homepage-discovery";
import { LIVE_RESCAN_HISTORY_CLAUSE } from "./live-rescan-copy";
import { RUN_MODE_LABELS } from "./run-mode-copy";

/** The typed field value as an http(s) URL, the way the form has always read it, or null. */
function typedHttpUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

function comparableHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

/** The corpus site the typed host equals or sits under (host suffix only; the path is ignored). */
export function matchingKnownSite<T extends { domain: string; hostOnly?: boolean }>(value: string, knownSites: readonly T[]): T | null {
  const typed = typedHttpUrl(value);
  if (!typed) return null;
  const hostname = comparableHost(typed);
  let match: T | null = null;
  for (const site of knownSites) {
    if (hostname === site.domain) return site;
    if (site.hostOnly) {
      if (hostname === "www." + site.domain) match = site;
      continue;
    }
    if (hostname.endsWith(`.${site.domain}`) && site.domain.length > (match?.domain.length ?? 0)) match = site;
  }
  return match;
}

/**
 * Whether the field still holds exactly the address one of the site's own
 * "Scan this site again" or "Scan this exact route again" links put there.
 * The visitor asked to scan again, so the form keeps its usual button; the
 * first edit to the field ends the arrival.
 */
export function isScanAgainArrival(prefilledUrl: string | null, fieldValue: string): boolean {
  return prefilledUrl !== null && fieldValue === prefilledUrl;
}

/** Reading leads whenever a saved site matches and no new visit was requested. */
export function leadsWithExistingReport(input: {
  siteMatched: boolean;
  scanAgainArrival: boolean;
  scanBusy: boolean;
}): boolean {
  return input.siteMatched && !input.scanAgainArrival && !input.scanBusy;
}

/** State the link's lifetime only when the scanner supplied a validated age. */
export function scanShareNotice(maxAgeDays: number | null): string {
  const expiry = maxAgeDays === null
    ? "The link is temporary."
    : `The link expires after ${maxAgeDays} ${maxAgeDays === 1 ? "day" : "days"}.`;
  return `Only scan public URLs you have permission to test. Anyone with the link can read the unlisted report. ${expiry}`;
}

/** What a new check does that reading the existing report does not. */
export function knownEvidenceDifference(input: { comparison: boolean }): string {
  return `A new check runs ${input.comparison ? "two visits" : "one visit"}. For this site, ${LIVE_RESCAN_HISTORY_CLAUSE}.`;
}

/**
 * The existing report's kind, in the Run control's own label, then its
 * headline verbatim. No kind is named for a report the form cannot run.
 */
export function knownEvidenceReport(site: Pick<HomepageKnownSite, "runMode" | "headline">): string {
  const kind = site.runMode === null ? "" : `Run: ${RUN_MODE_LABELS[site.runMode]}. `;
  return `${kind}Lead finding: ${site.headline}`;
}

/** An address match needs an exact origin and path. A hidden query or
 * redacted segment can identify another page even under the same host. */
export function matchesSavedPage(typed: string, savedPage: string | null): boolean {
  if (!savedPage || /[?#]/.test(typed) || /[?#{}]|%7b|%7d|(?:\[|%5b)(?:redacted|truncated)/i.test(savedPage)) return false;
  const url = typedHttpUrl(typed);
  return Boolean(url && !url.username && !url.password && url.href === savedPage);
}

import { matchingKnownSite } from "./known-site-evidence";

export type DirectoryHost = { domain: string; hostOnly?: boolean };

/**
 * Turn pasted web URLs and common www host forms into the canonical-looking
 * hostname used by the directory. Ordinary text is returned unchanged so the
 * existing domain substring search keeps working.
 */
export function normalizeDirectorySearchQuery(value: string, sites: readonly DirectoryHost[]): string {
  const query = value.trim().toLowerCase();
  if (!query) return "";

  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(query);
  const isWwwHost = /^www\.[^/?#\s]+(?:[/?#]|$)/i.test(query);
  const hasHostAndPath = /^[^/?#\s.]+(?:\.[^/?#\s.]+)+[/?#]/.test(query);
  if (!hasScheme && !isWwwHost && !hasHostAndPath) return query;

  try {
    const url = new URL(hasScheme ? query : `https://${query}`);
    const hostname = url.hostname.replace(/\.$/, "");
    const displayHostname = hostname.startsWith("www.") ? hostname.slice(4) : hostname;
    return matchingKnownSite(url.href, sites)?.domain ?? displayHostname;
  } catch {
    return query;
  }
}

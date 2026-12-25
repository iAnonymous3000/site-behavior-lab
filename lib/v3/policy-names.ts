import type { NetworkRequestV3 } from "./schema";

// A lexical match is a lead. These terms are particularly likely to be
// ordinary prose. Never treat a lone match as naming or omitting a vendor.
const common = new Set([
  "adjust", "amplitude", "attentive", "clarity", "conversant", "decibel", "drift", "epsilon", "fathom",
  "heap", "intercom", "iterable", "moat", "nextdoor", "oath", "piano", "plausible", "rubicon", "segment",
  "snap", "snowplow", "stape", "braze", "glassbox", "vk", "qq", "ias"
]);
export const ambiguous = (alias: string) => common.has(alias);

// The shared host also serves Analytics and Ads libraries. A successful
// script response at the container path supports checking the name.
// The redacted path cannot establish a workspace ID or script execution.
export const TAG_MANAGER = "Google Tag Manager";
/** The catalog groups requests by host. Never convert that grouping into
 * product attribution without the particular request that supports it. */
export function serviceLabelV3(name: string, row?: NetworkRequestV3): string {
  if (name !== TAG_MANAGER) return name;
  return row && tagManagerResponse(row) ? "Google Tag Manager script path" : "Shared Google tag host";
}

export function tagManagerResponse(row: NetworkRequestV3) {
  if (row.shields.blocked || row.fromServiceWorker || row.preflightAnsweredLocally ||
      !row.status || row.status < 200 || row.status >= 300 || row.resourceType !== "script" ||
      row.domain !== "www.googletagmanager.com" || !URL.canParse(row.url)) return false;
  const url = new URL(row.url);
  return url.hostname === row.domain && url.pathname === "/gtm.js";
}

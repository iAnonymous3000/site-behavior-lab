/**
 * Decode beacon, pixel and analytics request patterns on first-party and
 * third-party hosts. A matching request cannot establish downstream routing.
 *
 * Protocols covered (16+):
 *   1. GA4 (`/g/collect`, `v=2`) + Google Consent Mode (`gcs` / `gcd`)
 *   2. Google Ads conversion, remarketing and user-list requests
 *   3. Meta Pixel (`/tr`, `ev=`, `ud[*]`, bounded URL-encoded and multipart forms)
 *   4. TikTok Pixel (`/api/v2/pixel`, JSON batches)
 *   5. X (Twitter) Pixel (`/i/adsct`)
 *   6. Adobe Analytics Classic (`/b/ss/`)
 *   7. Adobe Experience Platform Edge Network (`/ee/.../interact`, `/ee/v2/collect`)
 *   8. LinkedIn Insight Tag (`/collect` with `pid=` / `px.ads.linkedin.com`)
 *   9. Snap Pixel (`/p` on `tr.snapchat.com` or `sc-static` payload)
 *  10. Pinterest Tag (`/v3/` on `ct.pinterest.com` with `event=` / `ed=`)
 *  11. Microsoft / Bing UET (`/action/0` with `ti=` & `evt=`)
 *  12. Reddit Pixel (`/rp.gif` or `/api/v2/events`)
 *  13. Twilio Segment (`/v1/t`, `/v1/p`, `/v1/i`, `/v1/b`)
 *  14. Amplitude (`/2/httpapi`, `/batch`)
 *  15. Mixpanel (`/track`, `/engage`)
 *  16. PostHog (`/e/`, `/capture/`, `/batch/`)
 *  17. Microsoft Clarity (`/collect` on `clarity.ms`)
 *  18. Cloudflare Zaraz (`/cdn-cgi/zaraz/t`)
 *
 * Privacy invariant:
 * - Standard event names are stored verbatim; site-defined custom event names
 *   are generalized to `"custom event"` (or `"scroll depth <N>%"` when
 *   matching bounded scroll depth).
 * - Identifier categories (email, phone, name, address, and external_id
 *   for a Segment userId) describe fields with apparent content only.
 *   values are NEVER stored or logged.
 */

import {
  CUSTOM_EVENT_LABEL,
  META_STANDARD_EVENTS,
  TIKTOK_STANDARD_EVENTS,
  buildEventVocabulary,
  catalogEventName,
  isSafeEventToken,
  positiveDecimal
} from "../../pixel-events";
import { populatedIdentifierField } from "../../identifier-field";
import { googleAdsPathV3, googleCollectionRouteV3 } from "../google-beacon";
import { GA4_STANDARD_EVENT_NAMES } from "../../analytics-event-vocabulary";
import { scrollDepthPercent } from "../../analytics-events";
import { parseStrictJson } from "../../strict-json";
import { isRecord } from "../../guards";
import { multipartBoundary, parseMultipartFormData } from "../../multipart-form-data";
import {
  beaconDisplayNamesV3,
  IDENTIFIER_CATEGORIES_V3 as FIELD_ORDER,
  type BeaconEventSummaryV3,
  type GoogleConsentModeSignalV3,
  type IdentifierCategoryV3,
  type ScanPhaseName
} from "../schema";

export const MAX_BEACON_BODY_CHARS = 64_000;

export type BeaconInputV3 = {
  url: string;
  method?: string;
  postData?: string | null;
  incompleteBody?: boolean;
  contentType?: string | null;
  thirdParty: boolean;
  phase: ScanPhaseName;
  startedAtMs?: number;
  responseRequestId?: number;
};

type DecodedBeacon = {
  platform: string;
  product: string;
  format: string;
  endpointHost: string;
  firstPartyEndpoint: boolean;
  serverSideTagging: boolean;
  events: string[];
  scrollDepths: number[];
  consentModeSignals: GoogleConsentModeSignalV3[];
  identifierCategories: IdentifierCategoryV3[];
  complete: boolean;
};

const GA4_EVENTS = buildEventVocabulary([...GA4_STANDARD_EVENT_NAMES]);
const TIKTOK_EVENTS_V3 = buildEventVocabulary([
  ...TIKTOK_STANDARD_EVENTS.values(), "Purchase", "Lead", "Schedule", "StartTrial",
  "SubmitApplication", "CustomizeProduct", "FindLocation", "ApplicationApproval"
]);

const PINTEREST_EVENTS = buildEventVocabulary([
  "pagevisit",
  "viewcategory",
  "search",
  "addtocart",
  "checkout",
  "watchvideo",
  "signup",
  "lead",
  "custom"
]);

const SNAP_EVENTS = buildEventVocabulary([
  "PAGE_VIEW",
  "VIEW_CONTENT",
  "ADD_CART",
  "ADD_BILLING",
  "START_CHECKOUT",
  "PURCHASE",
  "SEARCH",
  "SIGN_UP",
  "SUBSCRIBE",
  "AD_CLICK",
  "AD_VIEW",
  "COMPLETE_TUTORIAL",
  "INVITE",
  "LOGIN",
  "SHARE",
  "RESERVE",
  "ACHIEVEMENT_UNLOCKED",
  "ADD_TO_WISHLIST",
  "SPENT_CREDITS",
  "RATE",
  "START_TRIAL",
  "LIST_VIEW"
]);

const REDDIT_EVENTS = buildEventVocabulary([
  "PageVisit",
  "ViewContent",
  "Search",
  "AddToCart",
  "AddToWishlist",
  "Purchase",
  "Lead",
  "SignUp",
  "Custom"
]);

type IdentifierKeys = Readonly<Record<string, IdentifierCategoryV3>>;

const PROFILE_KEYS: IdentifierKeys = {
  email: "email",
  user_email: "email",
  hashed_email: "email",
  phone: "phone",
  phone_number: "phone",
  first_name: "name",
  last_name: "name",
  street_address: "address",
  address: "address"
};

const IDENTIFIER_KEY_MAP: IdentifierKeys = {
  ...PROFILE_KEYS,
  em: "email",
  u_em: "email",
  ph: "phone",
  u_pn: "phone",
  fn: "name",
  ln: "name"
};

// Reserved Mixpanel profile properties have meaning only in a profile write.
const MIXPANEL_PROFILE_KEYS: IdentifierKeys = {
  ...PROFILE_KEYS,
  $email: "email",
  $phone: "phone",
  $name: "name",
  $first_name: "name",
  $last_name: "name"
};
const MIXPANEL_SET_KEYS: IdentifierKeys = { ...IDENTIFIER_KEY_MAP, ...MIXPANEL_PROFILE_KEYS };

// These are person traits on an Identify call. A page or group name is not.
const SEGMENT_IDENTIFY_KEYS: IdentifierKeys = {
  ...IDENTIFIER_KEY_MAP, firstname: "name", lastname: "name", name: "name"
};

export { CONTACT_IDENTIFIER_CATEGORIES, getContactIdentifierCategoriesV3 } from "../schema";

/**
 * Parse Google Consent Mode `gcs` (e.g. `G111`, `G100`, `G101`, `G110`) and
 * `gcd` (v2 encoded string, e.g. `13l3l3l3l1`) from GA4 / Google Ads params.
 */
export function parseGoogleConsentMode(params: URLSearchParams): GoogleConsentModeSignalV3 | null {
  const gcs = params.get("gcs")?.trim();
  const gcd = params.get("gcd")?.trim();
  if (!gcs && !gcd) return null;

  let adStorage: GoogleConsentModeSignalV3["adStorage"] = "unknown";
  let analyticsStorage: GoogleConsentModeSignalV3["analyticsStorage"] = "unknown";
  let adUserData: GoogleConsentModeSignalV3["adUserData"];
  let adPersonalization: GoogleConsentModeSignalV3["adPersonalization"];

  const validGcs = gcs && /^G1[01-][01-]$/.test(gcs) ? gcs : undefined;
  if (validGcs) {
    adStorage = validGcs[2] === "1" ? "granted" : validGcs[2] === "0" ? "denied" : "unknown";
    analyticsStorage = validGcs[3] === "1" ? "granted" : validGcs[3] === "0" ? "denied" : "unknown";
  }

  // Google Consent Mode v2 `gcd` format: `11<ad_storage>1<analytics_storage>1<ad_user_data>1<ad_personalization>1...`
  // Letter codes: l -> unset (unknown); m/p/q/u -> denied; r/t/v/n/e -> granted (Google Tag v2 encoding).
  const validGcd = gcd && /^1[0-9][a-z][0-9][a-z][0-9][a-z][0-9][a-z]/i.test(gcd) ? gcd : undefined;
  if (validGcd) {
    const decodeGcdLetter = (ch: string): "granted" | "denied" | "unknown" => {
      const c = ch.toLowerCase();
      if ("rtvne".includes(c)) return "granted";
      if ("mpqu".includes(c)) return "denied";
      return "unknown";
    };
    const adS = decodeGcdLetter(validGcd[2]);
    const anS = decodeGcdLetter(validGcd[4]);
    const aud = decodeGcdLetter(validGcd[6]);
    const ap = decodeGcdLetter(validGcd[8]);
    if (adStorage === "unknown") adStorage = adS;
    if (analyticsStorage === "unknown") analyticsStorage = anS;
    adUserData = aud;
    adPersonalization = ap;
  }

  if (!validGcs && !validGcd) return null;

  return {
    ...(validGcs ? { gcs: validGcs } : {}),
    adStorage,
    analyticsStorage,
    ...(adUserData ? { adUserData } : {}),
    ...(adPersonalization ? { adPersonalization } : {})
  };
}

/** Decode a single HTTP request into a structured beacon observation, or null. */
export function decodeBeaconRequestV3(input: BeaconInputV3, onUnread?: () => void): DecodedBeacon | null {
  const decoded = decodeRequest(input, onUnread);
  if (!decoded) return null;
  // Apply the same names as the historical reader before grouping by platform.
  // Keep the wire flag for compatibility with stored counts and comparisons.
  // A query or retained prefix may still identify the format when other
  // events or fields in the body could not be inspected.
  return { ...decoded, ...beaconDisplayNamesV3(decoded), complete: decoded.complete && !input.incompleteBody };
}

// At a known pixel endpoint the query remains evidence even if the body
// cannot be inspected. Only merge fields from an explicitly encoded form.
function pixelFields(query: URLSearchParams, input: BeaconInputV3) {
  const body = input.postData;
  const unread = { params: query, complete: false };
  if (input.incompleteBody) return unread;
  if (!body) return { params: query, complete: true };
  const mediaType = input.contentType?.split(";", 1)[0].trim().toLowerCase();
  if ((input.method && input.method.toUpperCase() !== "POST") ||
      mediaType !== "application/x-www-form-urlencoded" || body.length > MAX_BEACON_BODY_CHARS ||
      looksLikeJson(body) || body.split("&").some(pair => pair.indexOf("=") < 1)) return unread;
  // URLSearchParams recovers malformed escapes and UTF-8 as literal text.
  // Validate first, then split the original form so encoded links stay values.
  try {
    decodeURIComponent(body);
  } catch {
    return unread;
  }
  const params = new URLSearchParams(query);
  new URLSearchParams(body).forEach((value, key) => params.append(key, value));
  return { params, complete: true };
}

// A recognized endpoint identifies a request, not the event that caused it.
function pixelEventName(value: string | undefined | null, vocabulary: Map<string, string>): string | null {
  const name = value?.trim();
  if (!name) return null;
  return isSafeEventToken(name) ? catalogEventName(name, vocabulary) : CUSTOM_EVENT_LABEL;
}

function decodeRequest(input: BeaconInputV3, onUnread?: () => void): DecodedBeacon | null {
  // A preflight repeats the destination URL, including any event parameters.
  // The request log and typing probe still inspect that URL independently.
  if (input.method?.toUpperCase() === "OPTIONS") return null;
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const path = parsed.pathname;
  const pathLower = path.toLowerCase();
  const params = parsed.searchParams;
  const firstPartyEndpoint = !input.thirdParty;

  // 1. Cloudflare Zaraz request format
  if (
    (pathLower === "/cdn-cgi/zaraz/t" || pathLower === "/cdn-cgi/zaraz/t/") &&
    (input.method === undefined || input.method.toUpperCase() === "POST") &&
    (input.incompleteBody || input.postData?.trim())
  ) {
    // A matching POST with an unreadable body cannot support a negative
    // field check. The path alone cannot establish an analytics event.
    const message = input.postData ? decodeZaraz(host, firstPartyEndpoint, input.postData, params) : null;
    if (!message) onUnread?.();
    return message;
  }

  // 2. GA4 on Google or other hosts
  const collection = googleCollectionRouteV3(host, pathLower);
  if (collection === "unread") {
    onUnread?.();
    return null;
  }

  if (pathLower.endsWith("/g/collect") && params.get("v") === "2") {
    const tid = params.get("tid") ?? "";
    const isGoogleHost = hostMatches(host, "google-analytics.com") || hostMatches(host, "analytics.google.com") || hostMatches(host, "doubleclick.net");
    if (tid.startsWith("G-") || tid.startsWith("GT-") || tid.startsWith("AW-") || isGoogleHost || params.has("en")) {
      return decodeGa4(host, parsed, input.postData, firstPartyEndpoint, !isGoogleHost && firstPartyEndpoint);
    }
  }

  // 3. Google Ads. The library conversion_async.js and an actual
  // viewthroughconversion request can both load as scripts.
  const adPath = googleAdsPathV3(host, path, input.method);
  if (adPath || collection === "ads") {
    const { params: fields, complete } = pixelFields(params, input);
    const gcm = parseGoogleConsentMode(fields);
    const identifiers = googleAdsFields(fields);
    const event = collection === "ads" ? "Collection request" : adPath === "remarketing" ? "Remarketing request" : adPath === "user-list" ? "User list request"
      : fields.get("label")?.trim() ? "Conversion" : null;
    return {
      platform: "Google Ads",
      product: "Google Ads tag",
      format: "google-ads",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: event ? [event] : [],
      scrollDepths: [],
      consentModeSignals: gcm ? [gcm] : [],
      identifierCategories: identifiers.categories,
      complete: collection !== "ads" && complete && identifiers.complete
    };
  }

  // 4. Meta Pixel request format. Production callers supply a method.
  // Keep method-less historical decoder fixtures readable.
  const pixelMethod = input.method === undefined || /^(?:GET|POST)$/i.test(input.method);
  if (pixelMethod && matchesEndpoint(pathLower, "/tr")) {
    return decodeMeta(host, params, input);
  }

  // 5. TikTok Pixel. A neighboring route such as /pixel-settings can
  // carry ordinary account data without being an analytics request.
  const isTikTokHost = hostMatches(host, "analytics.tiktok.com") || hostMatches(host, "business-api.tiktok.com");
  const pixelPath = matchesEndpoint(pathLower, "/api/v2/pixel") ||
    matchesEndpoint(pathLower, "/api/v2/pixel/batch") || matchesEndpoint(pathLower, "/api/v2/pixel/track");
  if (pixelPath && (input.method === undefined || input.method.toUpperCase() === "POST")) {
    return decodeTikTok(host, input.postData, firstPartyEndpoint, isTikTokHost);
  }

  // 6. X (Twitter) Pixel
  if (pixelMethod && (hostMatches(host, "analytics.twitter.com") || host === "t.co") && /^\/(?:1\/)?i\/adsct\/?$/.test(pathLower)) {
    const { params: fields, complete } = pixelFields(params, input);
    const purchase = positiveDecimal(fields.get("tw_sale_amount")) || positiveDecimal(fields.get("tw_order_quantity"));
    return {
      platform: "X",
      product: "X (Twitter) Pixel",
      format: "x-adsct",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: purchase ? ["Purchase"] : [],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: extractIdentifiersFromParams(fields, PROFILE_KEYS),
      complete
    };
  }

  // 7. Adobe Analytics Classic (`/b/ss/` — host-agnostic, frequently CNAME-cloaked)
  // The report suite and numeric collection mode distinguish a hit from
  // an unrelated document that happens to contain the same path fragment.
  if (/^\/b\/ss\/[^/]+\/\d+(?:\/|$)/.test(pathLower)) {
    return decodeAdobeClassic(host, parsed, input, firstPartyEndpoint);
  }

  // 8. Adobe Edge. The browser's OPTIONS preflight carries no event.
  const adobeCollect = matchesEndpoint(pathLower, "/ee/v2/collect");
  if (
    (adobeCollect || /^\/ee\/(?:[a-z0-9_-]+\/)?v\d+\/interact\/?$/.test(pathLower)) &&
    (input.method === undefined || input.method.toUpperCase() === "POST")
  ) {
    return decodeAdobeWebSdk(host, input.postData, firstPartyEndpoint, adobeCollect ? "collect" : "interact");
  }

  // 9. LinkedIn Insight Tag
  if (hostMatches(host, "linkedin.com") && matchesEndpoint(pathLower, "/collect")) {
    const { params: fields, complete } = pixelFields(params, input);
    const conv = fields.get("conversionId")?.trim();
    return {
      platform: "LinkedIn",
      product: "LinkedIn Insight Tag",
      format: "linkedin-insight",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: conv ? ["Conversion"] : [],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: extractIdentifiersFromParams(fields),
      complete
    };
  }

  // 10. Snap Pixel
  if (hostMatches(host, "tr.snapchat.com") && (pathLower === "/p" || pathLower.startsWith("/p/") || pathLower.startsWith("/cm/"))) {
    return decodeSnap(host, params, input, firstPartyEndpoint);
  }

  // 11. Pinterest Tag
  if (hostMatches(host, "ct.pinterest.com") && matchesEndpoint(pathLower, "/v3")) {
    return decodePinterest(host, params, input, firstPartyEndpoint);
  }

  // 12. Microsoft / Bing UET
  if (hostMatches(host, "bat.bing.com") && /^\/action\/\d+\/?$/.test(pathLower)) {
    const { params: fields, complete } = pixelFields(params, input);
    const evt = fields.get("evt")?.trim();
    const normalized = evt === "pageLoad" ? "PageLoad" : CUSTOM_EVENT_LABEL;
    const gcm = parseGoogleConsentMode(fields);
    return {
      platform: "Microsoft",
      product: "Microsoft Advertising UET",
      format: "bing-uet",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: evt ? [normalized] : [],
      scrollDepths: [],
      consentModeSignals: gcm ? [gcm] : [],
      identifierCategories: extractIdentifiersFromParams(fields),
      complete
    };
  }

  // 13. Reddit Pixel
  if (
    (hostMatches(host, "alb.reddit.com") && matchesEndpoint(pathLower, "/rp.gif")) ||
    (hostMatches(host, "events.redditmedia.com") && /\/events\/?$/.test(pathLower))
  ) {
    const { params: fields, complete } = pixelFields(params, input);
    const event = pixelEventName(fields.get("event"), REDDIT_EVENTS);
    return {
      platform: "Reddit",
      product: "Reddit Pixel",
      format: "reddit-pixel",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: event ? [event] : [],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: extractIdentifiersFromParams(fields),
      complete
    };
  }

  // 14. Twilio Segment (host-agnostic for `/v1/t`, `/v1/p`, `/v1/i`, `/v1/b` JSON)
  if (
    (hostMatches(host, "segment.io") || hostMatches(host, "segment.com") || looksLikeJson(input.postData)) &&
    /^\/v1\/(?:t|p|i|b|track|page|identify|batch)$/.test(pathLower)
  ) {
    return decodeSegment(host, pathLower, input.postData, firstPartyEndpoint);
  }

  // 15. Amplitude
  if (
    (input.method === undefined || input.method.toUpperCase() === "POST") &&
    (matchesEndpoint(pathLower, "/2/httpapi") || (hostMatches(host, "amplitude.com") &&
      (matchesEndpoint(pathLower, "/httpapi") || matchesEndpoint(pathLower, "/batch") || pathLower === "/")))
  ) {
    return decodeAmplitude(host, input.postData, firstPartyEndpoint, pathLower === "/");
  }

  // 16. Mixpanel
  if (hostMatches(host, "mixpanel.com") && (matchesEndpoint(pathLower, "/track") || matchesEndpoint(pathLower, "/engage"))) {
    return decodeMixpanel(host, pathLower, parsed, input.postData, firstPartyEndpoint);
  }

  // 17. PostHog. Only /e and /capture support first-party proxies.
  const capture = matchesEndpoint(pathLower, "/e") || matchesEndpoint(pathLower, "/capture");
  const replay = matchesEndpoint(pathLower, "/s");
  const isPostHogHost = hostMatches(host, "posthog.com");
  if (capture || (isPostHogHost && (matchesEndpoint(pathLower, "/batch") || replay))) {
    return decodePostHog(host, replay, input.postData, firstPartyEndpoint, isPostHogHost);
  }

  // 18. Microsoft Clarity
  if (hostMatches(host, "clarity.ms") && matchesEndpoint(pathLower, "/collect")) {
    return {
      platform: "Microsoft Clarity",
      product: "Microsoft Clarity Session Replay",
      format: "clarity-collect",
      endpointHost: host,
      firstPartyEndpoint,
      serverSideTagging: false,
      events: ["session_replay_batch"],
      scrollDepths: [],
      consentModeSignals: [],
      // Recognizing the endpoint does not decode the replay body.
      identifierCategories: extractIdentifiersFromParams(params, PROFILE_KEYS),
      complete: false
    };
  }

  return null;
}

// Time qualifies a signal for the consent verdict only through a lower
// cutoff. On overflow the most recent observation for each state preserves
// every qualifying vote, including disagreements after the cap.
const MAX_CONSENT_SIGNALS = 256;
class ConsentSignals {
  readonly rows = new Map<string, GoogleConsentModeSignalV3>();
  compact = false;

  add(signal: GoogleConsentModeSignalV3) {
    if (!this.compact) {
      this.rows.set(JSON.stringify(signal), signal);
      if (this.rows.size <= MAX_CONSENT_SIGNALS) return;
      const rows = [...this.rows.values()];
      this.compact = true;
      this.rows.clear();
      for (const row of rows) this.add(row);
      return;
    }
    const key = JSON.stringify([signal.adStorage, signal.analyticsStorage, signal.adUserData, signal.adPersonalization]);
    const last = this.rows.get(key);
    if (!last || (signal.startedAtMs ?? -1) > (last.startedAtMs ?? -1)) this.rows.set(key, signal);
  }
}

/** Aggregate decoded beacons grouped by (platform, endpointHost) in deterministic order. */
export function summarizeBeaconEventsV3(inputs: readonly BeaconInputV3[], onUnread?: () => void): BeaconEventSummaryV3[] {
  const groups = new Map<string, { row: BeaconEventSummaryV3; signals: ConsentSignals }>();
  for (const input of inputs) {
    const decoded = decodeBeaconRequestV3(input, onUnread);
    if (!decoded) continue;
    const key = `${decoded.platform}|${decoded.endpointHost}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        row: { ...decoded, phases: [input.phase], events: [...new Set(decoded.events)],
          scrollDepths: [...new Set(decoded.scrollDepths)], identifierCategories: [...new Set(decoded.identifierCategories)],
          consentModeSignals: [], requests: 1 },
        signals: new ConsentSignals()
      };
      groups.set(key, group);
    } else {
      const existing = group.row;
      existing.requests += 1;
      existing.complete = existing.complete && decoded.complete;
      existing.serverSideTagging = existing.serverSideTagging || decoded.serverSideTagging;
      addUnique(existing.phases, input.phase);
      for (const ev of decoded.events) addUnique(existing.events, ev);
      for (const sd of decoded.scrollDepths) addUnique(existing.scrollDepths, sd);
      for (const id of decoded.identifierCategories) addUnique(existing.identifierCategories, id);
    }
    if (input.responseRequestId !== undefined) group.row.responseRequestId ??= input.responseRequestId;
    for (const signal of decoded.consentModeSignals) {
      group.signals.add({
        ...signal, phase: input.phase,
        ...(Number.isFinite(input.startedAtMs) ? { startedAtMs: input.startedAtMs } : {})
      });
    }
  }

  return [...groups.values()]
    .map(({ row: entry, signals }) => ({
      ...entry,
      consentModeSignals: [...signals.rows.values()],
      complete: entry.complete && !signals.compact,
      events: [...entry.events].sort((a, b) => a.localeCompare(b)),
      scrollDepths: [...entry.scrollDepths].sort((a, b) => a - b),
      identifierCategories: [...entry.identifierCategories].sort(
        (a, b) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b)
      )
    }))
    .sort((a, b) => b.requests - a.requests || a.platform.localeCompare(b.platform) || a.endpointHost.localeCompare(b.endpointHost));
}

// --- Per-protocol decoders --------------------------------------------------

function decodeGa4(
  host: string,
  parsed: URL,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean,
  serverSideTagging: boolean
): DecodedBeacon {
  const events: string[] = [];
  const scrollDepths: number[] = [];
  const consentSignals: GoogleConsentModeSignalV3[] = [];
  const seenGcm = new Set<string>();
  const ids = new Set<IdentifierCategoryV3>();

  const collectEvent = (params: URLSearchParams) => {
    for (const rawName of params.getAll("en")) {
      if (!rawName.trim()) continue;
      const standard = isSafeEventToken(rawName) ? catalogEventName(rawName, GA4_EVENTS) : CUSTOM_EVENT_LABEL;
      if (standard !== CUSTOM_EVENT_LABEL) {
        events.push(standard);
        if (standard === "scroll") {
          const pct = params.get("epn.percent_scrolled") ?? params.get("ep.percent_scrolled");
          if (pct && /^\d{1,3}$/.test(pct) && Number(pct) <= 100) scrollDepths.push(Number(pct));
        }
      } else {
        const depth = scrollDepthPercent(rawName);
        if (depth !== null) {
          events.push("scroll_depth");
          scrollDepths.push(depth);
        } else {
          events.push(CUSTOM_EVENT_LABEL);
        }
      }
    }
    const lineGcm = parseGoogleConsentMode(params);
    if (lineGcm) {
      const sigKey = JSON.stringify(lineGcm);
      if (!seenGcm.has(sigKey)) {
        seenGcm.add(sigKey);
        consentSignals.push(lineGcm);
      }
    }
    // GA4 uses ep. for string event parameters and up. for user properties.
    // Keep abbreviated keys from other protocols out of these namespaces.
    for (const [key, value] of params) {
      if (!populatedIdentifierField(value)) continue;
      if (key.startsWith("ep.") || key.startsWith("up.")) {
        const field = key.slice(3);
        if (Object.hasOwn(PROFILE_KEYS, field)) ids.add(PROFILE_KEYS[field]);
      } else {
        const mapped = lookupIdentifierKey(key);
        if (mapped) ids.add(mapped);
      }
    }
  };

  collectEvent(parsed.searchParams);
  let complete = true;
  if (postData) {
    if (postData.length > MAX_BEACON_BODY_CHARS) {
      complete = false;
    } else {
      for (const line of postData.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const lineParams = new URLSearchParams(line);
        if (!lineParams.has("en")) complete = false;
        collectEvent(lineParams);
      }
    }
  }

  return {
    platform: "Google Analytics",
    product: "Google Analytics 4",
    format: "ga4",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging,
    events,
    scrollDepths,
    consentModeSignals: consentSignals,
    identifierCategories: [...ids],
    complete
  };
}

// Preserve form traffic sent without a content type. A JSON or opaque
// payload (including one containing "=") cannot establish absence of fields.
function beaconForm(input: BeaconInputV3): URLSearchParams | null {
  const body = input.postData;
  const media = input.contentType?.split(";", 1)[0].trim().toLowerCase();
  if (!body || body.length > MAX_BEACON_BODY_CHARS || looksLikeJson(body) ||
      (media && media !== "application/x-www-form-urlencoded" && media !== "text/plain") ||
      body.split("&").some(pair => pair.indexOf("=") < 1)) return null;
  try {
    decodeURIComponent(body);
    return new URLSearchParams(body);
  } catch { return null; }
}

function decodeMeta(host: string, query: URLSearchParams, input: BeaconInputV3): DecodedBeacon | null {
  const isMetaHost = hostMatches(host, "facebook.com");
  const firstPartyEndpoint = !input.thirdParty;
  const serverSideTagging = !isMetaHost && firstPartyEndpoint;
  const body = input.postData;
  let complete = !body || body.length <= MAX_BEACON_BODY_CHARS;
  // A multipart value can itself be a URL. Read only its enclosing field
  // and never use multipart content alone to identify a first-party proxy.
  const boundary = complete ? multipartBoundary(input.contentType, body ?? "") : undefined;
  const form = boundary === undefined ? beaconForm(input) : null;
  if (body && !form && boundary === undefined) complete = false;
  if (!isMetaHost && !(query.get("ev")?.trim() && query.get("id")?.trim())) {
    // A form alone is weaker evidence than a known vendor host. Require a
    // first-party POST with an unambiguous pixel ID and a standard event in
    // that same form. Never assemble the signature from unrelated fields.
    const mediaType = input.contentType?.split(";", 1)[0].trim().toLowerCase();
    if (
      !serverSideTagging ||
      input.method?.toUpperCase() !== "POST" ||
      (mediaType && mediaType !== "application/x-www-form-urlencoded") ||
      query.has("id") || query.has("ev") ||
      !form ||
      // CDP clips retained request bodies at this length.
      body?.length === MAX_BEACON_BODY_CHARS
    ) return null;
    const pixelIds = form.getAll("id");
    const eventNames = form.getAll("ev");
    if (pixelIds.length !== 1 || !/^\d+$/.test(pixelIds[0])) return null;
    if (eventNames.length !== 1 || !META_STANDARD_EVENTS.has(eventNames[0].toLowerCase())) return null;
  }

  const params = new URLSearchParams(query);
  form?.forEach((value, key) => params.append(key, value));
  if (boundary !== undefined) {
    const parts = boundary && body
      ? parseMultipartFormData(body, boundary, { requireClosedParts: true })
      : { fields: [], complete: false };
    for (const [name, value] of parts.fields) params.append(name, value);
    complete = parts.complete;
  }
  const events: string[] = [];
  for (const token of params.getAll("ev")) {
    if (!token.trim()) continue;
    events.push(isSafeEventToken(token) ? catalogEventName(token, META_STANDARD_EVENTS) : CUSTOM_EVENT_LABEL);
  }

  const ids = new Set<IdentifierCategoryV3>();
  for (const [key, value] of params) {
    if (!populatedIdentifierField(value)) continue;
    const ud = /^ud(?:ff)?\[([^\]]+)\]$/i.exec(key);
    const mapped = lookupIdentifierKey(ud ? ud[1] : key);
    if (mapped) ids.add(mapped);
  }

  return {
    platform: "Meta",
    product: "Meta Pixel",
    format: "meta-pixel",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeTikTok(
  host: string,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean,
  isTikTokHost: boolean
): DecodedBeacon | null {
  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  const parsed = safeParseJson(postData);
  let complete = parsed !== null;

  const inspectObj = (obj: unknown, depth = 0) => {
    if (depth > 4 || !obj || typeof obj !== "object") { complete = false; return; }
    if (Array.isArray(obj)) {
      for (const item of obj) inspectObj(item, depth + 1);
      return;
    }
    const rec = obj as Record<string, unknown>;
    const rawName = firstString(rec, isTikTokHost ? ["event", "event_type", "type"] : ["event", "event_type"]);
    const label = rawName && isSafeEventToken(rawName) ? catalogEventName(rawName, TIKTOK_EVENTS_V3) : CUSTOM_EVENT_LABEL;
    // Outside TikTok's hosts, require a standard event or a named event
    // with its own pixel code. A sibling in a batch cannot supply the match.
    if (isTikTokHost || (rawName && (label !== CUSTOM_EVENT_LABEL || populatedString(rec.pixel_code)))) {
      if (rawName) events.push(label);
      const keys = isTikTokHost ? TIKTOK_PROFILE_KEYS : IDENTIFIER_KEY_MAP;
      if (!extractIdentifiersFromObject(rec.user, ids, keys)) complete = false;
      if (rec.context !== undefined && (!isRecord(rec.context) ||
          !extractIdentifiersFromObject(rec.context.user, ids, keys))) complete = false;
    }
    let hasBatch = false;
    for (const key of ["batch", "events", "data", "messages"]) {
      if (rec[key] === undefined) continue;
      if (!Array.isArray(rec[key])) { complete = false; continue; }
      hasBatch = true;
      inspectObj(rec[key], depth + 1);
    }
    if (isTikTokHost && !rawName && !hasBatch) complete = false;
  };
  if (parsed !== null) inspectObj(parsed);
  if (!isTikTokHost && events.length === 0) return null;

  return {
    platform: "TikTok",
    product: "TikTok Pixel",
    format: "tiktok-pixel",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: !isTikTokHost && firstPartyEndpoint,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeAdobeClassic(
  host: string,
  parsed: URL,
  input: BeaconInputV3,
  firstPartyEndpoint: boolean
): DecodedBeacon {
  const params = new URLSearchParams(parsed.search);
  const form = beaconForm(input);
  const complete = !input.postData || form !== null;
  form?.forEach((v, k) => params.append(k, v));
  const pe = (params.get("pe") ?? "").trim();
  const events: string[] = [];
  const scrollDepths: number[] = [];
  if (pe === "") {
    if (complete && !input.incompleteBody) events.push("page_view");
  }
  else if (pe === "lnk_d") events.push("download_link");
  else if (pe === "lnk_e") events.push("exit_link");
  else if (pe === "lnk_o") {
    const pev2 = params.get("pev2") ?? "";
    const depth = scrollDepthPercent(pev2);
    if (depth !== null) {
      events.push("scroll_depth");
      scrollDepths.push(depth);
    } else {
      events.push(CUSTOM_EVENT_LABEL);
    }
  } else {
    events.push(CUSTOM_EVENT_LABEL);
  }

  return {
    platform: "Adobe Analytics",
    product: firstPartyEndpoint ? "Adobe Analytics request pattern" : "Adobe Analytics",
    format: "adobe-classic",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths,
    consentModeSignals: [],
    identifierCategories: extractIdentifiersFromParams(params),
    complete
  };
}

function decodeAdobeWebSdk(
  host: string,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean,
  endpoint: "collect" | "interact"
): DecodedBeacon | null {
  const parsed = safeParseJson(postData);
  const list = isRecord(parsed) && Array.isArray(parsed.events) ? parsed.events : null;
  const adobeHost = hostMatches(host, "adobedc.net") || hostMatches(host, "adobedc.demdex.net");
  // An Adobe host identifies the endpoint even when the body was clipped.
  // Elsewhere require XDM or an empty interaction envelope.
  if (!adobeHost && !(endpoint === "interact" && list?.length === 0) &&
      !list?.some(item => isRecord(item) && isRecord(item.xdm))) return null;

  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  let complete = list !== null;
  for (const item of list ?? []) {
    if (!isRecord(item) || !isRecord(item.xdm)) { complete = false; continue; }
    const { eventType, identityMap } = item.xdm;
    if (typeof eventType === "string" && eventType) {
      if (eventType.includes("pageViews")) events.push("page_view");
      else if (eventType.includes("linkClicks")) events.push("link_click");
      else if (eventType.includes("purchases")) events.push("purchase");
      else events.push(CUSTOM_EVENT_LABEL);
    }
    if (!extractAdobeIdentities(identityMap, ids)) complete = false;
  }
  if (events.length === 0) events.push(endpoint);

  return {
    platform: "Adobe Experience Platform",
    product: firstPartyEndpoint ? "Adobe Web SDK request pattern" : "Adobe Web SDK",
    format: "adobe-web-sdk",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeSnap(
  host: string,
  query: URLSearchParams,
  input: BeaconInputV3,
  firstPartyEndpoint: boolean
): DecodedBeacon {
  const json = safeParseJson(input.postData);
  const { params, complete } = isRecord(json) ? { params: query, complete: true } : pixelFields(query, input);
  const ids = new Set<IdentifierCategoryV3>(extractIdentifiersFromParams(params, SNAP_PROFILE_KEYS));
  const rawEv = params.get("ev")?.trim() || params.get("event_type")?.trim() ||
    (isRecord(json) ? firstString(json, ["ev", "event_type"]) : null);
  const event = pixelEventName(rawEv, SNAP_EVENTS);
  const matched = Boolean(rawEv) || [...params.keys()].some(key => lookupIdentifierKey(key, SNAP_PROFILE_KEYS)) ||
    (isRecord(json) && Object.keys(json).some(key => lookupIdentifierKey(key, SNAP_PROFILE_KEYS)));
  const fieldsRead = !isRecord(json) || extractIdentifiersFromObject(json, ids, SNAP_PROFILE_KEYS);
  // Snap has no supported nested contact container. A recognized event
  // does not tell us what an opaque sibling contains.
  const nested = isRecord(json) && Object.entries(json).some(([key, value]) =>
    (isRecord(value) || Array.isArray(value)) && !lookupIdentifierKey(key, SNAP_PROFILE_KEYS));
  return {
    platform: "Snap",
    product: "Snap Pixel",
    format: "snap-pixel",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events: event ? [event] : [],
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete: complete && (!input.postData || matched) && fieldsRead && !nested
  };
}

function decodePinterest(host: string, query: URLSearchParams, input: BeaconInputV3, firstPartyEndpoint: boolean): DecodedBeacon {
  const { params, complete } = pixelFields(query, input);
  const event = pixelEventName(params.get("event"), PINTEREST_EVENTS);
  const ids = new Set<IdentifierCategoryV3>(extractIdentifiersFromParams(params));
  if (params.getAll("pd[em]").some(populatedIdentifierField)) ids.add("email");
  let fieldsRead = complete;
  for (const field of params.getAll("pd")) {
    const profile = safeParseJson(field);
    if (isRecord(profile)) extractIdentifiersFromObject(profile, ids);
    else if (populatedIdentifierField(field)) fieldsRead = false;
  }
  return {
    platform: "Pinterest",
    product: "Pinterest Tag",
    format: "pinterest-tag",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events: event ? [event] : [],
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete: fieldsRead
  };
}

function decodeSegment(
  host: string,
  pathLower: string,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean
): DecodedBeacon | null {
  const parsed = safeParseJson(postData);
  const isSegmentHost = hostMatches(host, "segment.io") || hostMatches(host, "segment.com");
  const endpointType = /\/(?:b|batch)$/.test(pathLower) ? null
    : /\/(?:i|identify)$/.test(pathLower) ? "identify"
    : /\/(?:p|page)$/.test(pathLower) ? "page" : "track";
  const batch = isRecord(parsed) && Array.isArray(parsed.batch) ? parsed.batch : null;
  if (batch?.length === 0) return null;
  if (!isSegmentHost && !batch) {
    if (!isRecord(parsed) || !(populatedString(parsed.writeKey) || populatedString(parsed.anonymousId))) return null;
  }
  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  let complete = true;
  for (const msg of batch ?? [parsed]) {
    // A batch does not imply a track call. Each message supplies its own type.
    if (!isRecord(msg) || !Object.keys(msg).length) {
      complete = false;
      continue;
    }
    const type = batch ? msg.type : endpointType && (msg.type ?? endpointType);
    if (typeof type !== "string" || !["page", "identify", "track", "screen", "group", "alias"].includes(type)) {
      complete = false;
      // At a known endpoint the contact fields are still observable even
      // when a label is missing. Unmatched proxy records lack that evidence.
      if (!isSegmentHost) continue;
    } else {
      events.push(type);
    }
    if (populatedIdentifierField(msg.userId)) ids.add("external_id");
    extractIdentifiersFromObject(msg.traits, ids, type === "identify" ? SEGMENT_IDENTIFY_KEYS : IDENTIFIER_KEY_MAP);
    if (type === "identify" && isRecord(msg.traits) && isRecord(msg.traits.address) && populatedIdentifierField(msg.traits.address.street)) {
      ids.add("address");
    }
  }
  if (!isSegmentHost && !events.length) return null;
  return {
    platform: "Twilio Segment",
    product: firstPartyEndpoint ? "Segment request pattern" : "Segment CDP",
    format: "segment",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeAmplitude(
  host: string,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean,
  rootPath: boolean
): DecodedBeacon | null {
  const parsed = safeParseJson(postData);
  const list = isRecord(parsed) && Array.isArray(parsed.events) ? parsed.events : null;
  if (list?.length === 0) return null;
  const knownEndpoint = !rootPath && hostMatches(host, "amplitude.com");
  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  let complete = list !== null;
  for (const ev of list ?? []) {
    if (!isRecord(ev) || !populatedString(ev.event_type)) {
      complete = false;
      if (knownEndpoint && isRecord(ev)) extractIdentifiersFromObject(ev.user_properties, ids);
      continue;
    }
    const evType = ev.event_type;
    if (evType === "[Amplitude] Page Viewed" || evType === "page_view") events.push("page_view");
    else if (evType === "$identify") events.push("identify");
    else if (evType === "session_start" || evType === "session_end") events.push(evType);
    else events.push(CUSTOM_EVENT_LABEL);
    extractIdentifiersFromObject(ev.user_properties, ids);
    if (evType === "$identify" && isRecord(ev.user_properties)) {
      extractIdentifiersFromObject(ev.user_properties.$set, ids, PROFILE_KEYS);
      extractIdentifiersFromObject(ev.user_properties.$setOnce, ids, PROFILE_KEYS);
    }
  }
  // An unreadable body at a known API endpoint leaves coverage partial.
  // An unrelated host or the homepage needs a recognizable event.
  if (!events.length && !knownEndpoint) return null;
  return {
    platform: "Amplitude",
    product: firstPartyEndpoint ? "Amplitude request pattern" : "Amplitude Analytics",
    format: "amplitude",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeMixpanel(
  host: string,
  pathLower: string,
  parsed: URL,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean
): DecodedBeacon | null {
  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  let rawData = parsed.searchParams.get("data") ?? null;
  if (!rawData && postData) {
    // A form can put flags before data. Do not mistake text inside a JSON
    // event for a form parameter, and retain raw Base64 bodies.
    rawData = looksLikeJson(postData) ? postData : new URLSearchParams(postData).get("data") ?? postData;
  }
  let json = safeParseJson(rawData);
  if (json === null && rawData && /^[A-Za-z0-9+/=_-]{16,}$/.test(rawData.trim())) {
    try {
      const decoded = Buffer.from(rawData.trim(), "base64").toString("utf8");
      json = safeParseJson(decoded);
    } catch {}
  }
  if (Array.isArray(json) && !json.length) return null;
  const items = Array.isArray(json) ? json : [json];
  const profileUpdate = matchesEndpoint(pathLower, "/engage");
  let complete = true;
  for (const rec of items) {
    if (!isRecord(rec)) {
      complete = false;
      continue;
    }
    if (profileUpdate) {
      if (["$set", "$set_once", "$add", "$append", "$union", "$remove", "$unset", "$delete"].some(k => Object.hasOwn(rec, k))) {
        events.push("identify");
      } else complete = false;
    } else if (!populatedString(rec.event)) complete = false;
    else if (rec.event === "$mp_web_page_view" || rec.event === "Page View") events.push("page_view");
    else events.push(CUSTOM_EVENT_LABEL);
    extractIdentifiersFromObject(rec.properties, ids);
    extractIdentifiersFromObject(rec.$set, ids, profileUpdate ? MIXPANEL_SET_KEYS : IDENTIFIER_KEY_MAP);
    if (profileUpdate) extractIdentifiersFromObject(rec.$set_once, ids, MIXPANEL_PROFILE_KEYS);
  }
  return {
    platform: "Mixpanel",
    product: "Mixpanel Analytics",
    format: "mixpanel",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodePostHog(
  host: string,
  replay: boolean,
  postData: string | null | undefined,
  firstPartyEndpoint: boolean,
  isPostHogHost: boolean
): DecodedBeacon | null {
  const events: string[] = [];
  const ids = new Set<IdentifierCategoryV3>();
  const json = safeParseJson(postData);
  const items = Array.isArray(json) ? json : isRecord(json) && Array.isArray(json.batch) ? json.batch : [json];
  if (!items.length) return null;
  const hasProxyKey = (item: unknown) => isRecord(item) && typeof item.api_key === "string" && /^phc_.+/i.test(item.api_key);
  const envelopeKey = hasProxyKey(json);
  let complete = true;
  for (const rec of items) {
    if (!isRecord(rec)) {
      complete = false;
      continue;
    }
    const name = rec.event;
    if (!isPostHogHost && (!populatedString(name) || !(envelopeKey || hasProxyKey(rec)))) {
      complete = false;
      continue;
    }
    if (!populatedString(name)) complete = false;
    else if (name === "$pageview") events.push("page_view");
    else if (name === "$autocapture") events.push("autocapture");
    else if (name === "$pageleave") events.push("page_leave");
    else if (name === "$identify") events.push("identify");
    else if (name === "$snapshot") events.push("session_replay");
    else events.push(CUSTOM_EVENT_LABEL);
    extractIdentifiersFromObject(rec.properties, ids);
    if (!replay && isRecord(rec.properties)) {
      extractIdentifiersFromObject(rec.properties.$set, ids, PROFILE_KEYS);
      extractIdentifiersFromObject(rec.properties.$set_once, ids, PROFILE_KEYS);
    }
  }
  if (!isPostHogHost && !events.length) return null;
  return {
    platform: "PostHog",
    product: firstPartyEndpoint ? "PostHog request pattern" : "PostHog Product Analytics",
    format: "posthog",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: false,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete
  };
}

function decodeZaraz(
  host: string,
  firstPartyEndpoint: boolean,
  postData: string,
  params: URLSearchParams
): DecodedBeacon | null {
  if (postData.length > MAX_BEACON_BODY_CHARS) return null;
  let complete = true;
  let rec: unknown;
  try {
    rec = parseStrictJson(postData);
  } catch {
    // Duplicate keys or excessive nesting preclude a negative finding.
    complete = false;
    rec = safeParseJson(postData);
  }
  if (!isRecord(rec)) return null;
  const events: string[] = [];
  const system = rec.system;
  if (system && typeof system === "object" && !Array.isArray(system)) events.push("page_view");
  const client = rec.client;
  if (client && typeof client === "object" && !Array.isArray(client)) {
    const clientRec = client as Record<string, unknown>;
    if (typeof clientRec.__zarazTrack === "string" && clientRec.__zarazTrack.trim().length > 0) {
      events.push(CUSTOM_EVENT_LABEL);
    } else if (
      events.length === 0 &&
      Object.keys(clientRec).some((k) => k.startsWith("__zaraz") || k === "timestamp")
    ) {
      events.push("page_view");
    }
  }
  if (!events.length && !isRecord(client)) return null;
  // Inspect named fields only. Nested event properties can be objects
  // or arrays. Keep categories, never keys, values or custom event names.
  const ids = new Set(extractIdentifiersFromParams(params, PROFILE_KEYS));
  const pending: unknown[] = complete ? [rec] : [];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (isRecord(value)) {
      for (const [key, field] of Object.entries(value)) {
        const category = lookupIdentifierKey(key, PROFILE_KEYS);
        if (category) {
          for (const item of Array.isArray(field) ? field : [field]) {
            if (populatedIdentifierField(item)) ids.add(category);
            else if (item !== null && typeof item !== "string") complete = false;
          }
        }
        if (typeof field === "object" && field !== null) pending.push(field);
      }
    }
  }
  // A client object can carry a field even without an event marker. Do
  // not infer an event from a field or classify an empty envelope.
  if (!events.length && !ids.size) return null;
  return {
    platform: "Cloudflare Zaraz",
    product: "Zaraz request pattern",
    format: "cloudflare-zaraz",
    endpointHost: host,
    firstPartyEndpoint,
    serverSideTagging: firstPartyEndpoint,
    events,
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [...ids],
    complete: complete && events.length > 0
  };
}

// --- Shared helpers ---------------------------------------------------------

function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

function matchesEndpoint(path: string, endpoint: string): boolean {
  return path === endpoint || path === `${endpoint}/`;
}

function lookupIdentifierKey(key: string, keys: IdentifierKeys = IDENTIFIER_KEY_MAP): IdentifierCategoryV3 | undefined {
  const lower = key.trim().toLowerCase();
  return Object.hasOwn(keys, lower) ? keys[lower] : undefined;
}

const SNAP_PROFILE_KEYS: IdentifierKeys = { ...IDENTIFIER_KEY_MAP, u_hem: "email", u_hpn: "phone" };
const TIKTOK_PROFILE_KEYS: IdentifierKeys = { ...IDENTIFIER_KEY_MAP, auto_email: "email", auto_phone_number: "phone" };

// Google documents an empty tv.1 envelope and per-field error codes.
// https://support.google.com/google-ads/answer/15097349
function googleAdsFields(params: URLSearchParams) {
  const ids = new Set<IdentifierCategoryV3>();
  let complete = true;
  for (const [key, value] of params) {
    if (!populatedIdentifierField(value)) continue;
    if (key.trim().toLowerCase() !== "em") {
      const category = lookupIdentifierKey(key);
      if (category) ids.add(category);
      continue;
    }
    const [version, ...fields] = value.trim().split("~");
    if (version !== "tv.1") {
      complete = false;
      continue;
    }
    for (const field of fields) {
      const dot = field.indexOf(".");
      if (dot < 1) {
        complete = false;
        continue;
      }
      const content = field.slice(dot + 1).trim();
      if (!populatedIdentifierField(content) || /^e\d+$/i.test(content)) continue;
      const name = field.slice(0, dot);
      if (name === "em") ids.add("email");
      else if (name === "pn") ids.add("phone");
      else if (/^(?:fn|ln)\d*$/.test(name)) ids.add("name");
      else if (/^sa\d*$/.test(name)) ids.add("address");
      else complete = false;
    }
  }
  return { categories: [...ids], complete };
}

function extractIdentifiersFromParams(params: URLSearchParams, keys?: IdentifierKeys): IdentifierCategoryV3[] {
  const ids = new Set<IdentifierCategoryV3>();
  for (const [key, value] of params) {
    if (!populatedIdentifierField(value)) continue;
    const mapped = lookupIdentifierKey(key, keys);
    if (mapped) ids.add(mapped);
  }
  return [...ids];
}

function populatedString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function extractIdentifiersFromObject(obj: unknown, out: Set<IdentifierCategoryV3>, keys?: IdentifierKeys): boolean {
  if (obj === undefined) return true;
  if (!isRecord(obj)) return false;
  let complete = true;
  for (const [key, value] of Object.entries(obj)) {
    const mapped = lookupIdentifierKey(key, keys);
    if (!mapped) continue;
    const values = Array.isArray(value) ? value : [value];
    // A null entry is an explicitly empty slot in a list of contacts.
    if (values.some(entry => typeof entry !== "string" && !(entry === null && Array.isArray(value)))) complete = false;
    if (values.some(populatedIdentifierField)) out.add(mapped);
  }
  return complete;
}

/** A namespace entry can contain only metadata, such as authenticatedState. */
function extractAdobeIdentities(map: unknown, out: Set<IdentifierCategoryV3>): boolean {
  if (map === undefined) return true;
  if (!isRecord(map)) return false;
  let complete = true;
  for (const [key, entries] of Object.entries(map)) {
    if (!Array.isArray(entries)) { complete = false; continue; }
    const mapped = lookupIdentifierKey(key);
    for (const entry of entries) {
      if (entry === null) continue;
      if (!isRecord(entry) || (entry.id != null && typeof entry.id !== "string")) {
        complete = false;
        continue;
      }
      if (mapped && populatedString(entry.id)) out.add(mapped);
    }
  }
  return complete;
}

function looksLikeJson(body: string | null | undefined): boolean {
  if (!body) return false;
  const trimmed = body.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function safeParseJson(body: string | null | undefined): unknown {
  if (!body || body.length > MAX_BEACON_BODY_CHARS || !looksLikeJson(body)) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function firstString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) return val;
  }
  return null;
}

function addUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

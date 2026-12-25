import { createHmac, randomBytes } from "node:crypto";
import { isThirdParty, partyKey } from "../../domain-utils";
import { parseStrictJson } from "../../strict-json";
import { decodeBeaconRequestV3, MAX_BEACON_BODY_CHARS } from "../probes/beacons";
import { MAX_ROWS, reducedHost, type JourneyRequest, type Wire } from "./evidence";
import type { Settings } from "./plan";

/** Short-lived keyed equality tags and integer aliases. The key never leaves
 * this profile. Never serialize this object, including on a failed capture. */
export class ProfileAliases {
  readonly #key = randomBytes(32);
  readonly #ids = new Map<string, number>();

  client(value: string | null) {
    if (!value || !/^[0-9]{1,24}\.[0-9]{1,24}$/.test(value)) return null;
    const tag = createHmac("sha256", this.#key).update(value).digest("hex");
    const previous = this.#ids.get(tag);
    if (previous) return previous;
    if (this.#ids.size >= MAX_ROWS * 16) return null;
    const next = this.#ids.size + 1;
    this.#ids.set(tag, next);
    return next;
  }

  ga(value: string | null) {
    return this.client(value?.match(/^GA\d+\.\d+\.(\d+\.\d+)$/)?.[1] ?? null);
  }

  dispose() {
    this.#ids.clear();
    this.#key.fill(0);
  }
}

export function preference(raw: string | null, field?: string | null) {
  if (raw && field && raw.length <= 4096) {
    try {
      const decoded = parseStrictJson(decodeURIComponent(raw),4096) as Record<string,unknown>;
      if (decoded && Object.hasOwn(decoded, field) && typeof decoded[field] === "boolean") {
        return decoded[field] as boolean;
      }
    } catch { /* Unreadable or ambiguous preferences stay unknown. */ }
  }
  return null;
}

/** Only extra-info request headers, never document.cookie or the cookie jar. */
export function reduceHeaders(headers: Record<string,string>, settings: Settings, aliases: ProfileAliases,
  refusal?: (pairs: string[]) => boolean | null): Wire | null {
  const entries = Object.entries(headers);
  const field = (name: string) => entries.filter(([k]) => k.toLowerCase() === name).map(([,v]) => v);
  const cookies = field("cookie");
  const gpc = field("sec-gpc"), dnt = field("dnt");
  if (cookies.length > 1 || cookies[0]?.length > 32768 || gpc.length > 1 || dnt.length > 1 ||
      [...gpc,...dnt].some(v=>v !== "0" && v !== "1")) return null;
  const pairs = (cookies[0] ?? "").split(/;|\r?\n/).map(x => x.trim());
  const get = (name: string) => pairs.filter(c => c.startsWith(name + "=")).map(c => c.slice(name.length + 1));
  const ga = get("_ga");
  const choice = settings ? get(settings.cookie) : [];
  const analytics = preference(choice.length === 1 ? choice[0] : null, settings?.analyticsKey);
  return {
    ga: aliases.ga(ga.length === 1 ? ga[0] : null), gaPresent: ga.length > 0,
    refused: refusal ? refusal(pairs) : analytics === null ? null : !analytics,
    stripeMid: get("__stripe_mid").length > 0, stripeSid: get("__stripe_sid").length > 0,
    gpc: gpc[0] === "1", dnt: dnt[0] === "1"
  };
}

export type Markers = { query: string; fragment: string };
export type BeaconDetails = (position: number, format: string, categories: readonly string[], complete: boolean) => void;
export type RawRequest = { url: string; method: string; postData?: string; hasPostData?: boolean; headers?: Record<string, string> };

function address(host: string, first: string) {
  // Drop arbitrary subdomains. Only the site and a small set of known routes
  // retain a fixed, meaningful label. Never retain paths or query strings.
  const domain = partyKey(host);
  if (host === "accounts.firefox.com" || host === "m.stripe.com" ||
      host === "www.googletagmanager.com" || host === "js.stripe.com" ||
      (host === "gtm." + domain && !isThirdParty(first, host))) return host;
  return domain;
}

/** Run the Lab's existing beacon decoders. Extra GA fields are reduced
 * immediately, before the ordinary URL redaction would destroy them. */
export function reduceRequest(input: RawRequest, position: number, started: number, document: boolean,
  first: string, aliases: ProfileAliases, settings: Settings, markers: Markers | null, details?: BeaconDetails,
  onUnread?: () => void): JourneyRequest | null {
  const { url, method, postData } = input;
  if (method === "OPTIONS" || !/^https?:\/\//.test(url)) return null;
  if (url.length > 32768) throw new Error("Request limit");
  const parsed = new URL(url);
  const { hostname: host, pathname, searchParams: query } = parsed;
  const sameSite = !isThirdParty(first, host);
  const incompleteBody = Boolean((input.hasPostData && postData === undefined) ||
    (postData && postData.length > MAX_BEACON_BODY_CHARS));
  const body = incompleteBody ? undefined : postData;
  // Keep the media type in memory only. Ambiguous headers cannot establish
  // a form body. This also handles CDP preserving the original field casing.
  const media = Object.entries(input.headers ?? {}).filter(([name]) => name.toLowerCase() === "content-type");
  const contentType = media.length === 1 ? media[0][1] : undefined;
  const beacon = document ? null : decodeBeaconRequestV3({
    url, method, postData: body, contentType, incompleteBody, thirdParty: !sameSite, phase: "passive-load"
  }, onUnread);
  const kind = document ? "document"
    : host === "www.googletagmanager.com" && pathname === "/gtm.js" ? "tag-script"
    : host === "accounts.firefox.com" && pathname === "/metrics-flow" && method === "GET" ? "account-flow"
    : host === "js.stripe.com" && /^\/v3\/?$/.test(pathname) ? "stripe-js"
    : host === "m.stripe.com" && pathname === "/6" && method === "POST" ? "stripe-signal"
    : beacon?.format === "ga4" ? "ga4" : beacon ? "other-beacon" : null;
  if (!kind) return null;
  const fields: JourneyRequest["fields"] = [];
  if (kind === "account-flow") {
    if (query.has("entrypoint")) fields.push("entrypoint");
    if ([...query.keys()].some(k => k.startsWith("utm_"))) fields.push("campaign");
  }
  const row: JourneyRequest = {
    kind, owner: "page", position, started, responded: null, destination: reducedHost(address(host,first)), sameSite,
    method: method === "GET" || method === "POST" ? method : "other",
    status: null, delivery: "unknown", wire: null, client: null, gcs: null, npa: null,
    events: [], depths: [], fields, firstField: null, queryMarker: false, fragmentMarker: false,
    complete: beacon?.complete ?? true
  };
  if (beacon && (kind === "ga4" || kind === "other-beacon")) {
    details?.(position, beacon.format, beacon.identifierCategories, beacon.complete);
  }
  if (kind !== "ga4") return row;

  const lines = body?.split(/\r?\n/, 65) ?? [];
  if (lines.length > 64) row.complete = false;
  const parts = [query, ...lines.slice(0,64).map(line => new URLSearchParams(line))];
  const unique = (key: string) => {
    const all = new Set(parts.flatMap(part => part.getAll(key)));
    if (all.size > 1) row.complete = false;
    return all.size === 1 ? [...all][0] : null;
  };
  const gcs = unique("gcs");
  const npa = unique("npa");
  row.gcs = gcs && /^G1[01-]{2}$/.test(gcs) ? gcs : null;
  row.npa = npa === "1" ? true : npa === "0" ? false : null;
  row.client = aliases.client(unique("cid"));
  const recognized = new Set<JourneyRequest["events"][number]>();
  const firstFields = new Set<string>();
  for (const params of parts) {
    for (const event of params.getAll("en")) {
      if (event === "form_start" && params.getAll("en").length === 1) {
        for (const id of params.getAll("ep.first_field_id")) firstFields.add(id);
      }
      if (event === "page_view" || event === "scroll" || event === "form_submit" || event === "form_start") {
        recognized.add(event);
      } else if (event) recognized.add("other");
    }
    if (markers) {
      for (const s of params.getAll("dl")) {
        if (s.includes(markers.query)) row.queryMarker = true;
        if (s.includes(markers.fragment)) row.fragmentMarker = true;
      }
    }
  }
  if (firstFields.size === 1) {
    const [id] = firstFields;
    row.firstField = settings?.analyticsNo === id ? "analytics-no" :
      settings?.preferenceNo === id ? "preference-no" : "other";
  }
  if (firstFields.size > 1) row.complete = false;
  row.depths = [...new Set(beacon?.scrollDepths ?? [])].filter(n => Number.isInteger(n) && n >= 0 && n <= 100);
  if (row.depths.length) recognized.add("scroll");
  row.events = [...recognized];
  const keys = [
    ["dl","page-location"], ["dt","page-title"], ["sid","session"], ["sr","screen"],
    ["ul","language"], ["uap","platform"]
  ] as const;
  for (const [k,label] of keys) if (parts.some(part => part.getAll(k).some(Boolean))) fields.push(label);
  return row;
}

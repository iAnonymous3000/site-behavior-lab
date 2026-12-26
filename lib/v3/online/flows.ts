import type { Request, Response } from "playwright";
import { isRecord } from "../../guards";
import { contextSite } from "./contexts";
import { partyRegistrableDomain } from "../../domain-utils";
import { parseStrictJson } from "../../strict-json";
import { MAX_REQUESTS, reducedHost } from "../journey/evidence";
import { FLOW_LIMIT, fields, type Field, type Flow, type Review, type Route } from "./review";
import { googleAdsPathV3 } from "../google-beacon";

/** Match the service route and resource together. A Google script host
 * alone does not establish a container load, conversion or ad delivery. */
export function routeOf(host: string, path: string, script: boolean, ids: string[] = [], method = "GET"): Route {
  if (script) {
    if (host === "www.googletagmanager.com" && path === "/gtag/js") {
      if (ids.length === 1 && /^AW-[1-9]\d{3,19}$/.test(ids[0])) return "google-ads-tag";
      if (ids.length === 1 && /^G-[A-Z0-9]{4,20}$/.test(ids[0])) return "google-analytics-tag";
      return "google-tag";
    }
    if (host === "www.googletagmanager.com" && path === "/gtm.js" && ids.length === 1 && /^GTM-[A-Z0-9]{3,20}$/.test(ids[0])) return "tag-manager";
    if (/\/Universal-Federated-Analytics-Min\.js$/i.test(path)) return "federal-analytics";
    if (host === "bat.bing.com" && path === "/bat.js") return "bing-uet";
    if (host === "connect.facebook.net" && /^\/[a-zA-Z_-]{2,10}\/fbevents\.js$/.test(path)) return "meta-pixel";
    if (host === "snap.licdn.com" && path === "/li.lms-analytics/insight.min.js") return "linkedin-insight";
  }
  const ads = googleAdsPathV3(host, path, method);
  if (ads) return ads === "conversion" ? "ads-conversion" : "ads-remarketing";
  return "other";
}

const keys: [Field, RegExp][] = [
  ["page-address", /^(?:dl|page_?(?:location|url)|url|document_?location)$/],
  ["page-title", /^(?:dt|page_?title|document_?title)$/],
  ["referrer", /^(?:dr|refer+er|page_?referrer)$/],
  ["search", /^(?:search_?(?:query|term|keyword)|query|search)$/],
  ["health", /^(?:diagnosis|diagnosis_?code|prescription|medication|medical_?condition|patient_?id|symptoms?|icd10)$/],
  ["benefits", /^(?:beneficiary_?id|medicare_?id|benefit_?id|claim_?number)$/],
  ["financial", /^(?:account_?number|bank_?account|routing_?number|card_?number|income|salary)$/],
  ["identity", /^(?:ssn|social_?security_?number|passport_?number|date_?of_?birth|birth_?date|dob)$/],
  ["contact", /^(?:email|email_?address|phone|phone_?number|mobile_?number|street_?address)$/],
  ["location", /^(?:latitude|longitude|postal_?code|zip_?code|precise_?location)$/]
];

/** Only nonempty scalar fields in bounded form/query or JSON inputs.
 * Values are used for presence checks only. Including fragments, paths,
 * free text, identifiers or even hashes would make the file identifying. */
export function classifyFields(query: URLSearchParams, post?: string, page?: string) {
  const found = new Set<Field>();
  let count = 0;
  let limited = false, pageMatch = false;
  const inspect = (key: string, value: unknown, depth: number) => {
    if (++count > 256 || depth > 5) { limited = true; return; }
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        inspect(Array.isArray(value) ? key : k, v, depth + 1);
        if (count > 256) break;
      }
      return;
    }
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return;
    if (key.length > 64) return;
    const name = key.toLowerCase().replace(/^ep[n]?\./, "").replaceAll("-", "_");
    for (const [label, expression] of keys) if (expression.test(name)) {
      found.add(label);
      if (label === "page-address" && page && value === page) pageMatch = true;
    }
  };
  const form = (p: URLSearchParams) => {
    for (const [k, v] of p) {
      inspect(k, v, 0);
      if (count > 256) break;
    }
  };
  form(query);
  if (post) {
    if (post.length > 64000) limited = true;
    else if (/^\s*[[{]/.test(post)) {
      try { inspect("", parseStrictJson(post, 64000), 0); } catch { limited = true; }
    } else if (post.includes("=") && !post.includes("\u0000")) {
      const lines = post.split(/\r?\n/, 65);
      if (lines.length > 64) limited = true;
      for (const line of lines.slice(0,64)) {
        if (count > 256) break;
        form(new URLSearchParams(line));
      }
    } else limited = true;
  }
  return { fields: fields.filter(k => found.has(k)), pageMatch, limited };
}

// Match both a documented endpoint and a bounded request shape. A match
// identifies the format only. Do not retain URL, field or identifier values.
function matomoRecord(url: URL, query?: string) {
  const args = new URLSearchParams(url.search);
  if (query) for (const [k, v] of new URLSearchParams(query)) args.append(k, v);
  return args.getAll("rec").length === 1 && args.get("rec") === "1" &&
    args.getAll("idsite").length === 1 && /^[1-9]\d{0,11}$/.test(args.get("idsite")!);
}

const routePath = /\/(?:api\/(?:event|send)|(?:matomo|piwik)\.php)$/;
export function measurementRoute(url: URL, method: string, body?: string): Route | null {
  if (body && body.length > 64000 || !routePath.test(url.pathname)) return null;
  try {
    if (url.pathname.endsWith(".php")) {
      if (method !== "POST" && method !== "GET" || method === "GET" && body) return null;
      if (body && /^\s*[[{]/.test(body)) {
        const data = parseStrictJson(body, 64000);
        if (!isRecord(data) || !Array.isArray(data.requests) || !data.requests.length || data.requests.length > 256) return null;
        return data.requests.every(q => typeof q === "string" && q.startsWith("?") && !/[\r\n\0]/.test(q) &&
          matomoRecord(url, q)) ? "matomo-record" : null;
      }
      if (body && (!body.includes("=") || /[\r\n\0]/.test(body))) return null;
      return matomoRecord(url, body) ? "matomo-record" : null;
    }
    if (method !== "POST" || !body) return null;
    const data = parseStrictJson(body, 64000);
    if (!isRecord(data)) return null;
    const valid = (v: unknown): v is string => typeof v === "string" && v.length <= 4096 && !!v.trim();
    if (url.pathname.endsWith("/api/event")) {
      const short = "n" in data || "u" in data || "d" in data;
      if (short && ("name" in data || "url" in data || "domain" in data)) return null;
      const { name, url: address, domain } = short ? { name: data.n, url: data.u, domain: data.d } : data;
      if (!valid(name) || !valid(address) || !valid(domain) || !/^https?:\/\//.test(address)) return null;
      const host = (value: string) => value.toLowerCase().replace(/^www\./, "");
      return host(new URL(address).hostname) === host(domain) ? "plausible-event" : null;
    }
    const p = data.payload;
    if (data.type === "event" && isRecord(p) && valid(p.hostname) && valid(p.website) &&
        valid(p.url) && p.url.startsWith("/") && !p.url.startsWith("//")) return "umami-event";
  } catch { /* Malformed input cannot establish a service. */ }
  return null;
}

type Candidate = Omit<Flow, "status" | "setsAnalytics">;
export function captureFlows(review: Review, page?: string, separateRoutes = false) {
  if (separateRoutes) review.incompleteRoutes = false;
  const pending = new Map<string | Request, Candidate>();
  const missing = new Set<string>();
  const replies = new Map<Request, number>();
  const headers = new Set<string>();
  let examined = 0;
  function request(position: number, id: string | Request, url: string, method: string, script: boolean, started: number,
    postData?: string, hasPostData?: boolean, unattributed = false) {
    if (method === "OPTIONS") return;
    try {
      if (position > MAX_REQUESTS || url.length > 32768 || pending.has(id)) { review.limited = true; return; }
      const u = new URL(url);
      const domain = partyRegistrableDomain(u.hostname);
      if (!domain) { review.limited = true; return; }
      const route = ("contexts" in review && !script ? measurementRoute(u, method, postData) : null) ??
        routeOf(u.hostname, u.pathname, script, u.searchParams.getAll("id"), method);
      const fields = classifyFields(u.searchParams, postData, page);
      if (fields.limited) review.incompleteFields = true;
      if (hasPostData && !postData) {
        if (review.emptyPosts && typeof id === "string" && method === "POST" && postData === undefined) missing.add(id);
        else if (postData !== "" || !review.emptyPosts) review.incompleteFields = true;
      }
      if (separateRoutes && !script && routePath.test(u.pathname) && route === "other" &&
          (method === "POST" || method === "GET" && u.pathname.endsWith(".php"))) {
        review.incompleteRoutes = true;
      }
      // Bulk query strings and compact payloads can carry additional fields
      // beyond those decoded by the generic field classifier.
      if (route === "matomo-record" && postData && /^\s*\{/.test(postData) ||
          route === "plausible-event" && postData && /"u"\s*:/.test(postData)) review.incompleteFields = true;
      let via: Flow["via"];
      if (unattributed) via = { owner: "unattributed", site: null };
      else if (typeof id !== "string") {
        const sw = id.serviceWorker();
        via = { owner: sw ? "service-worker" : "frame", site: contextSite(sw ? sw.url() : id.frame().url()) };
      }
      pending.set(id, { ...(via && { via }), position, site: reducedHost(domain), method: method === "GET" || method === "POST" ? method : "other",
        started, script, route, fields: fields.fields, pageMatch: fields.pageMatch });
    } catch { review.limited = true; }
  }
  function secondary(reply: Response, started?: number) {
    const id = reply.request();
    const item = pending.get(id);
    if (!item || id.redirectedFrom() || id.redirectedTo() || reply.fromServiceWorker() ||
      reply.status() < 200 || reply.status() >= 300) return;
    if (started !== undefined) item.started = started;
    replies.set(id, reply.status());
  }
  function response(id: string, values: Record<string, string>) {
    if (++examined > MAX_REQUESTS) { review.limited = true; return; }
    for (const [name, value] of Object.entries(values)) {
      if (name.toLowerCase() !== "set-cookie") continue;
      if (typeof value !== "string" || value.length > 32768) { review.limited = true; return; }
      if (/(?:^|\n)[ \t]*_ga=/.test(value)) headers.add(id);
    }
  }
  function finish(success: (id: string, started?: number) => number | null, blocked?: (id: string) => boolean,
    empty?: (id: string) => boolean) {
    if ([...missing].some(id => !empty?.(id))) review.incompleteFields = true;
    missing.clear();
    for (const [id, row] of pending) {
      if (typeof id === "string" && blocked?.(id)) continue;
      const setsAnalytics = typeof id === "string" && headers.has(id);
      if (!setsAnalytics && !row.fields.length && row.route === "other") continue;
      const status = typeof id === "string" ? success(id, row.started) : replies.get(id) ?? null;
      if (status === null) { review.limited = true; continue; }
      if (review.flows.length === FLOW_LIMIT) { review.limited = true; break; }
      review.flows.push({ ...row, setsAnalytics, status });
    }
    pending.clear();
    replies.clear();
    headers.clear();
  }
  return { request, response, finish, secondary: "contexts" in review ? secondary : undefined };
}

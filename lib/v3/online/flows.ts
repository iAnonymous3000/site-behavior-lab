import { partyRegistrableDomain } from "../../domain-utils";
import { parseStrictJson } from "../../strict-json";
import { MAX_REQUESTS, reducedHost } from "../journey/evidence";
import { FLOW_LIMIT, fields, type Field, type Flow, type Review, type Route } from "./review";

/** Match the service route and resource together. A Google script host
 * alone does not establish a container load, conversion or ad delivery. */
export function routeOf(host: string, path: string, script: boolean, ids: string[] = []): Route {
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
  if (["googleads.g.doubleclick.net", "www.googleadservices.com", "www.google.com"].includes(host)) {
    if (/^\/pagead\/(?:1p-)?(?:viewthroughconversion|user-list)\/\d+\/?$/.test(path)) return "ads-remarketing";
    if (/^\/pagead\/(?:1p-)?conversion\/\d+\/?$/.test(path)) return "ads-conversion";
  }
  return "other";
}

const keys: [Field, RegExp][] = [
  ["page-address", /^(?:dl|page_?(?:location|url)|url|document_?location)$/],
  ["page-title", /^(?:dt|page_?title|document_?title)$/],
  ["referrer", /^(?:dr|refer+er|page_?referrer)$/],
  ["search", /^(?:search_?(?:query|term|keyword)|query|search)$/],
  ["health", /^(?:diagnosis|diagnosis_?code|prescription|medication|medical_?condition|patient_?id|symptoms?|icd10)$/],
  ["benefits", /^(?:beneficiary_?id|medicare_?id|benefit_?id|claim_?number|application_?id)$/],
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
        inspect(k, v, depth + 1);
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

type Candidate = Omit<Flow, "status" | "setsAnalytics">;
export function captureFlows(review: Review, page?: string) {
  const pending = new Map<string, Candidate>();
  const headers = new Set<string>();
  let examined = 0;
  function request(position: number, id: string, url: string, method: string, script: boolean, started: number,
    postData?: string, hasPostData?: boolean) {
    if (method === "OPTIONS") return;
    try {
      if (position > MAX_REQUESTS || url.length > 32768 || pending.has(id)) { review.limited = true; return; }
      const u = new URL(url);
      const domain = partyRegistrableDomain(u.hostname);
      if (!domain) { review.limited = true; return; }
      const route = routeOf(u.hostname, u.pathname, script, u.searchParams.getAll("id"));
      const fields = classifyFields(u.searchParams, postData, page);
      if (fields.limited || (hasPostData && !postData)) review.incompleteFields = true;
      pending.set(id, { position, site: reducedHost(domain), method: method === "GET" || method === "POST" ? method : "other",
        started, script, route, fields: fields.fields, pageMatch: fields.pageMatch });
    } catch { review.limited = true; }
  }
  function response(id: string, values: Record<string, string>) {
    if (++examined > MAX_REQUESTS) { review.limited = true; return; }
    for (const [name, value] of Object.entries(values)) {
      if (name.toLowerCase() !== "set-cookie") continue;
      if (typeof value !== "string" || value.length > 32768) { review.limited = true; return; }
      if (/(?:^|\n)[ \t]*_ga=/.test(value)) headers.add(id);
    }
  }
  function finish(success: (id: string, started?: number) => number | null) {
    for (const [id, row] of pending) {
      const setsAnalytics = headers.has(id);
      if (!setsAnalytics && !row.fields.length && row.route === "other") continue;
      const status = success(id, row.started);
      if (status === null) { review.limited = true; continue; }
      if (review.flows.length === FLOW_LIMIT) { review.limited = true; break; }
      review.flows.push({ ...row, setsAnalytics, status });
    }
    pending.clear();
    headers.clear();
  }
  return { request, response, finish };
}

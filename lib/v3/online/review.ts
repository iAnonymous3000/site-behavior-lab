import { reducedHost, MAX_REQUESTS } from "../journey/evidence";
import { bool, check, distinct, list, number, object, oneOf, optional, text } from "../journey/shape";
import { partyKey, partyRegistrableDomain } from "../../domain-utils";
import { contexts, type Contexts } from "./contexts";
import { parameters, validateParameters } from "./parameters";
import type { Visit } from "./record";
import { entityPolicyAliasesV3 } from "../entity-catalog";
import { ambiguous, nameList } from "./notice-names";

// The signed observation is deliberately closed. Never keep page prose,
// parameter names supplied by a site, identifiers, URLs or cookie values.
export const measurementRoutes = ["matomo-record", "plausible-event", "umami-event"] as const;
export const routes = [...measurementRoutes, "google-tag", "google-analytics-tag", "google-ads-tag", "tag-manager", "federal-analytics", "ads-conversion", "ads-remarketing",
  "bing-uet", "meta-pixel", "linkedin-insight", "other"] as const;
export const fields = ["page-address", "page-title", "referrer", "search", "health", "financial",
  "benefits", "identity", "contact", "location"] as const;
export type Route = typeof routes[number];
export type Field = typeof fields[number];
export const FLOW_LIMIT = 96;
const flowFields = {
  position: number(1, MAX_REQUESTS), site: reducedHost, method: oneOf("GET", "POST", "other"),
  started: number(0, 180000), status: number(200,299), script: bool, route: oneOf(...routes),
  fields: list(oneOf(...fields), fields.length), pageMatch: bool, setsAnalytics: bool
};
const provenance = object({ owner: oneOf("service-worker", "frame", "unattributed"), site: optional(reducedHost) });
const mainFlow = object(flowFields);
const otherFlow = object({ ...flowFields, via: provenance });
export type Flow = ReturnType<typeof mainFlow> & { via?: ReturnType<typeof provenance> };
function flow(value: unknown): Flow {
  return value && typeof value === "object" && Object.hasOwn(value, "via") ? otherFlow(value) : mainFlow(value);
}
const date = object({ label: oneOf("updated", "effective"), day: text(/^(?:19|20)\d\d-\d\d-\d\d$/) });
const reviewFields = {
  linkedFrom: optional(number(1, 6)), date: optional(date), names: nameList,
  writer: optional(object({ source: oneOf("inline", "external", "unknown", "none"), site: optional(reducedHost), appeared: bool })),
  links: list(oneOf("cookie-notice", "vendors", "outside"), 3),
  flows: list(flow, FLOW_LIMIT), limited: bool, incompleteFields: bool
};
const third = object(reviewFields);
const fourth = object({ ...reviewFields, contexts: optional(contexts) });
const seventh = object({ ...reviewFields, contexts: optional(contexts), incompleteRoutes: bool });
const tracked = { ...reviewFields, contexts: optional(contexts), incompleteRoutes: bool,
  additionalLinks: list(oneOf("cookie-notice", "vendors"), 2),
  emptyPosts: list(number(1, MAX_REQUESTS), MAX_REQUESTS), contextExcess: number(0, MAX_REQUESTS) };
const ninth = object(tracked);
const eleventh = object({ ...tracked, parameters });
export type Review = ReturnType<typeof third> & { contexts?: Contexts | null; incompleteRoutes?: boolean;
  additionalLinks?: ReturnType<typeof ninth>["additionalLinks"]; emptyPosts?: number[]; contextExcess?: number;
  parameters?: ReturnType<typeof parameters> };
export function reviewShape(value: unknown): Review {
  if (value && typeof value === "object" && Object.hasOwn(value, "parameters")) return eleventh(value);
  if (value && typeof value === "object" && Object.hasOwn(value, "additionalLinks")) return ninth(value);
  if (value && typeof value === "object" && Object.hasOwn(value, "incompleteRoutes")) return seventh(value);
  return value && typeof value === "object" && Object.hasOwn(value, "contexts") ? fourth(value) : third(value);
}
export function newReview(extended = true): Review {
  return { ...(extended && { contexts: null }), linkedFrom: null, date: null, names: [], writer: null, links: [], flows: [], limited: false, incompleteFields: false };
}
export const supporting = (role: string) => role === "vendors" || role === "cookie-notice";

export function validateReview(visit: Visit) {
  const review = visit.detail?.review;
  if (!review) return;
  validateParameters(visit);
  if (review.contexts) {
    for (const row of review.contexts.rows) {
      if (row.site) check(partyRegistrableDomain(row.site) === row.site);
      if (row.gpc === "unknown") check(review.contexts.limited);
    }
  }
  distinct(review.links);
  if (review.additionalLinks) {
    distinct(review.additionalLinks);
    check(!review.additionalLinks.length || visit.notice?.identified && review.additionalLinks.every(k => review.links.includes(k)));
    const { contextExcess, emptyPosts } = review;
    const o = visit.observed;
    check(contextExcess !== undefined && emptyPosts && (!contextExcess || visit.incompleteNetwork));
    const last = o.requestsSeen - contextExcess;
    check(last >= 0 && o.requests.every(r => r.position <= last) && review.flows.every(f => f.position <= last));
    const retained = new Map(o.requests.map(r => [r.position, r]));
    for (const position of distinct(emptyPosts)) {
      const row = retained.get(position);
      check(position <= last && (!row || row.owner === "page" && row.method === "POST" &&
        row.delivery === "response" && row.wire !== null));
    }
  }
  distinct(review.names.map(hit => hit.name));
  const blocks = new Map<number, string>();
  for (const hit of review.names) {
    check(visit.notice?.identified && !visit.notice.truncated && visit.notice.mentioned !== null);
    check(entityPolicyAliasesV3(hit.name).includes(hit.alias));
    check(!blocks.has(hit.block) || blocks.get(hit.block) === hit.sha256);
    blocks.set(hit.block, hit.sha256);
  }
  const terms = review.names.filter(h => !ambiguous(h.alias));
  const reported = visit.notice?.mentioned ?? [];
  check(terms.length === reported.length && terms.every((hit, i) => hit.name === reported[i]));
  const writer = review.writer;
  if (writer) {
    check((writer.source === "external") === !!writer.site);
    check(!writer.site || partyRegistrableDomain(writer.site) === writer.site);
    check(!writer.appeared || writer.source !== "none");
  }
  if (review.date) {
    const day = review.date.day;
    check(visit.notice?.identified && !visit.notice.truncated && new Date(day).toISOString().slice(0,10) === day);
  }
  if (review.links.length) check(visit.notice?.identified);
  const requests = new Map(visit.observed.requests.map(r => [r.position, r]));
  const initiators = new Map(visit.detail!.initiators.map(i => [i.request, i]));
  let last = 0;
  for (const f of review.flows) {
    distinct(f.fields);
    check(!f.pageMatch || f.fields.includes("page-address"));
    check(f.position > last && f.position <= visit.observed.requestsSeen && f.started <= visit.observed.duration);
    last = f.position;
    check(partyRegistrableDomain(f.site) === f.site);
    check(f.route !== "other" || f.fields.length || f.setsAnalytics);
    if (["google-tag", "google-analytics-tag", "google-ads-tag", "tag-manager"].includes(f.route)) check(f.site === "googletagmanager.com" && f.script);
    if (f.route === "federal-analytics") check(f.script);
    if (f.route === "bing-uet") check(f.site === "bing.com" && f.script);
    if (f.route === "meta-pixel") check(f.site === "facebook.net" && f.script);
    if (f.route === "linkedin-insight") check(f.site === "licdn.com" && f.script);
    if (f.route.startsWith("ads-")) check(["doubleclick.net", "googleadservices.com", "google.com"].includes(f.site));
    if (measurementRoutes.some(route => route === f.route)) {
      check("contexts" in review && !f.script && (f.method === "POST" || f.route === "matomo-record" && f.method === "GET"));
    }
    if (f.via) {
      check("contexts" in review && !f.setsAnalytics && (f.via.owner !== "unattributed" || f.via.site === null) && !initiators.has(f.position));
      check(!f.via.site || partyRegistrableDomain(f.via.site) === f.via.site);
      check(!visit.detail!.initiators.some(a => a.source === f.position));
    }
    const r = requests.get(f.position);
    if (r) check(r.owner === (f.via?.owner ?? "page") && (r.kind !== "document" || !f.script) && r.delivery === "response" && r.status === f.status &&
      r.method === f.method && partyKey(r.destination) === f.site && r.started === f.started);
    const via = initiators.get(f.position);
    if (via) check(via.target === f.site && via.method === f.method && via.status === f.status && (via.resource === "script") === f.script);
  }
}

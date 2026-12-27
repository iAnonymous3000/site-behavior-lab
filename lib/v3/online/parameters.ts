import { partyRegistrableDomain } from "../../domain-utils";
import { MAX_REQUESTS, reducedHost } from "../journey/evidence";
import { bool, check, distinct, list, number, object, oneOf, optional } from "../journey/shape";
import type { Visit } from "./record";

// A separate budget keeps unknown traffic from displacing recognized flows
// or changing the planner. A key shape never identifies the recipient's use.
export const PARAMETER_LIMIT = 48;
export const sources = ["query", "body", "path"] as const;
export const hints = ["page-match", "web-address", "page-view", "event-key", "identifier-key", "title-key", "referrer-key"] as const;
export type Hint = typeof hints[number];
const parameter = object({
  position: number(1, MAX_REQUESTS), site: reducedHost, method: oneOf("GET", "POST", "other"),
  owner: oneOf("page", "frame", "service-worker", "unattributed"), status: optional(number(200, 299)),
  sources: list(oneOf(...sources), sources.length, 1), hints: list(oneOf(...hints), hints.length), partial: bool
});
export const parameters = object({
  rows: list(parameter, PARAMETER_LIMIT), omitted: number(0, MAX_REQUESTS)
});
export type Parameter = ReturnType<typeof parameter>;

export function validateParameters(visit: Visit) {
  const review = visit.detail?.review;
  const data = review?.parameters;
  if (!data) return;
  const o = visit.observed;
  const last = o.requestsSeen - (review.contextExcess ?? 0);
  check(!data.omitted || data.rows.length === PARAMETER_LIMIT);
  check(data.rows.length + data.omitted <= last);
  const known = new Map(o.requests.map(r => [r.position, r]));
  const flows = new Map(review.flows.map(f => [f.position, f]));
  const scripts = new Map(visit.detail!.initiators.map(i => [i.request, i]));
  let previous = 0;
  for (const r of data.rows) {
    distinct(r.sources);
    distinct(r.hints);
    check(r.position > previous && r.position <= last && partyRegistrableDomain(r.site) === r.site);
    previous = r.position;
    check(!r.hints.includes("page-match") || r.hints.includes("web-address"));
    check(!r.hints.includes("page-view") || r.hints.includes("event-key"));
    if (review.emptyPosts?.includes(r.position)) check(!r.sources.includes("body"));
    const request = known.get(r.position);
    const flow = flows.get(r.position);
    const script = scripts.get(r.position);
    if (request) check(request.method === r.method && request.owner === r.owner &&
      partyRegistrableDomain(request.destination) === r.site && (r.status === null ||
        request.delivery === "response" && request.status === r.status));
    if (flow) check(flow.site === r.site && flow.method === r.method &&
      (flow.via?.owner ?? "page") === r.owner && flow.status === r.status);
    if (script) check(script.target === r.site && script.method === r.method && r.owner === "page" && script.status === r.status);
  }
}

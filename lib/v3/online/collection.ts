import { isThirdParty } from "../../domain-utils";
import { PAUSE_MS, type JourneyRequest } from "../journey/evidence";
import { response } from "../journey/findings";
import type { Visit } from "./record";
import { measurementRoutes, type Flow } from "./review";

export const beacon = (r: JourneyRequest) => r.kind === "ga4" || r.kind === "other-beacon";
export const measurement = (f: Flow) => measurementRoutes.some(k => k === f.route);
export const adEvent = (f: Flow) => f.route === "ads-conversion" || f.route === "ads-remarketing";
export type CollectionWindow = "all" | "before" | "confirmed" | "scroll";

export function routesIncomplete(v: Visit) {
  const data = v.detail?.review;
  return !!data && "contexts" in data && (data.limited || (data.incompleteRoutes ?? data.incompleteFields));
}

export function inScroll(v: Visit, started: number) {
  const o = v.observed;
  return o.confirmed !== null && o.scroll !== null && started - o.confirmed >= PAUSE_MS && started >= o.scroll;
}

/** One observation per visit even when a single request has both a decoded
 * beacon and a route record. Keep the two sources for citations. Only v4
 * measures these additional endpoints across page, frame and worker traffic.
 * A route records start time, not the moment its response arrived. */
export function collectionEvidence(v: Visit, window: CollectionWindow = "all", externalTo?: string) {
  const o = v.observed;
  const review = v.detail?.review;
  const extended = review && "contexts" in review;
  const inside = (started: number) => window === "all" ||
    (window === "before" ? started < (o.choice ?? 0) :
      window === "confirmed" ? o.confirmed !== null && started >= o.confirmed : inScroll(v, started));
  const matches = o.requests.filter(r => beacon(r) && (!externalTo || !r.sameSite) && inside(r.started) &&
    (window !== "before" || r.responded !== null && r.responded < (o.choice ?? 0)));
  const flows = extended ? review.flows.filter(f => (measurement(f) || adEvent(f)) && inside(f.started) &&
    (!externalTo || isThirdParty(externalTo, f.site))) : [];
  const missing = v.incompleteNetwork || matches.some(r => r.delivery !== "blocked-csp") || routesIncomplete(v);
  // A route alone cannot establish that the response preceded a choice.
  const yes = matches.some(response) || (window !== "before" && flows.length > 0);
  const result = yes ? true : missing || flows.length ? null : false;
  return { matches, flows, result };
}

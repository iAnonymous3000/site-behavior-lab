/** Coarse network observations, never the investigator's location. The
 * scanner checks its exit to our own edge. A target could see a different
 * route, infer another location or apply a different policy. */
import type { Case } from "./record";
import { check, object, optional, text } from "../journey/shape";

export const EXIT_PATH = "/api/v3/investigate/egress";
export const EXIT_HEADER = "x-sbl-scanner-check";
export const EXIT_COUNTRY = "x-sbl-scanner-country";
export const EXIT_STATE = "x-sbl-scanner-state";

const country = text(/^(?!XX|ZZ)[A-Z]{2}$/);
const states = new Set(("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM " +
  "NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split(" "));
export function exitPoint(countryCode: unknown, state: unknown) {
  if (typeof countryCode !== "string" || !/^(?!XX|ZZ)[A-Z]{2}$/.test(countryCode)) return null;
  return { country: countryCode, state: countryCode === "US" && typeof state === "string" && states.has(state) ? state : null };
}
const point = object({ country, state: optional(text(/^[A-Z]{2}$/)) });
export type ExitPoint = ReturnType<typeof point>;
const shape = object({ placement: optional(country), before: optional(point), after: optional(point) });
export type LocationProof = ReturnType<typeof shape>;
export function readLocation(value: unknown) {
  const proof = shape(value);
  for (const x of [proof.before, proof.after]) {
    if (x) check(proof.placement && exitPoint(x.country, x.state)?.state === x.state);
  }
  return proof;
}

export function stableExit(proof?: LocationProof) {
  if (!proof?.before || !proof.after || !proof.placement || proof.before.country !== proof.placement ||
      proof.after.country !== proof.placement || proof.before.state !== proof.after.state) return null;
  return proof.before;
}

export function pageConflict(file: Case) {
  const exit = stableExit(file.location);
  if (!exit) return false;
  const disagree = (v: Case["discovery"][number]["visit"]) => !!v.observed.region && v.observed.region !== exit.country;
  return file.discovery.some(d => disagree(d.visit)) || file.profiles.some(p => p.visits.some(disagree));
}

export const pointName = ({ country, state }: ExitPoint) => state ? country + "-" + state : country;
export function networkSummary(proof?: LocationProof) {
  const stable = stableExit(proof);
  if (stable) return "Scanner network · " + pointName(stable) + " at both checks";
  if (!proof?.placement) return "Scanner network unverified";
  if (!proof.before || !proof.after) return "Scanner network unverified · missing check";
  return "Scanner network unverified · location checks disagree";
}

/** Edge endpoint. Require a non-simple, scanner-specific HEAD request.
 * Never forward to a container, reflect input headers or return an IP. */
export function exitResponse(request: Request, cf: unknown) {
  const headers = new Headers({ "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff" });
  if (request.method !== "HEAD" || new URL(request.url).search || request.headers.get(EXIT_HEADER) !== "1" ||
      ["origin", "cookie", "authorization", "referer"].some(k => request.headers.has(k))) {
    return new Response(null, { status: 404, headers });
  }
  const result = cf && typeof cf === "object" && "country" in cf ?
    exitPoint(cf.country, "regionCode" in cf ? cf.regionCode : null) : null;
  if (result) {
    headers.set(EXIT_COUNTRY, result.country);
    if (result.state) headers.set(EXIT_STATE, result.state);
  }
  return new Response(null, { status: 204, headers });
}

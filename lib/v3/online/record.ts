import { IDENTIFIER_CATEGORIES_V3 } from "../schema";
import { observation, MAX_REQUESTS, MAX_ROWS, reducedHost, type JourneyRequest, type Observation } from "../journey/evidence";
import { role, variant } from "../journey/plan";
import { bool, list, number, object, oneOf, optional, text } from "../journey/shape";
import { newReview, reviewShape, type Review } from "./review";
import { purpose, checkedPath } from "./discovery";
import { CLAIM_LIMIT, claimKind, readNotice } from "./notice";
import { readLocation, type LocationProof } from "./location";
import { readIntent, readOrigin, VISIT_LIMIT } from "./protocol";

export const control = oneOf("none", "unsupported", "ambiguous", "radio", "reject-all", "telemetry",
  "frame-reject", "shadow-reject", "embedded-unsupported");
export type Control = ReturnType<typeof control>;
export const embeddedRefusal = (kind?: Control) => kind === "frame-reject" || kind === "shadow-reject";
export const directRefusal = (kind?: Control) => kind === "reject-all" || embeddedRefusal(kind);
export function controlName(kind: Control) {
  switch (kind) {
    case "frame-reject": return "Reject all in a same-origin frame";
    case "shadow-reject": return "Reject all in an open web component";
    case "embedded-unsupported": return "Possible embedded choice, left untouched";
    default: return kind;
  }
}
const source = oneOf("json", "cookiebot", "onetrust", "explicit", "opt-out", "cookieyes", "complianz");
export type Source = ReturnType<typeof source>;
const count = number(0, 100_000);
export const readStorage = object({
  cookies: count, thirdParty: count, persistent: count, insecure: count,
  local: optional(count), session: optional(count)
});
export type Storage = ReturnType<typeof readStorage>;

const recipient = object({
  site: reducedHost, attempts: count, responses: count, scripts: count, posts: count,
  firstResponse: optional(number(0, 180_000)), afterDecision: count,
  queryEchoes: count, fragmentEchoes: count
});
export type Recipient = ReturnType<typeof recipient>;
export const RECIPIENT_LIMIT = 64;
export const format = oneOf("adobe-classic", "adobe-web-sdk", "amplitude", "bing-uet", "clarity-collect",
  "cloudflare-zaraz", "ga4", "google-ads", "linkedin-insight", "meta-pixel", "mixpanel", "pinterest-tag",
  "posthog", "reddit-pixel", "segment", "snap-pixel", "tiktok-pixel", "x-adsct", "unclassified");
const beacon = object({
  position: number(1, MAX_REQUESTS), format, categories: list(oneOf(...IDENTIFIER_CATEGORIES_V3), 7), complete: bool
});
const signals = list(oneOf("canvas-fingerprinting", "canvas-font-fingerprinting", "webgl-fingerprinting",
  "audio-fingerprinting", "webrtc-fingerprinting", "session-recording", "input-monitoring"), 7);
const fingerprint = object({
  frames: count, readable: count, limited: bool,
  signals
});

const position = number(1, MAX_REQUESTS);
const frame = object({ index: number(1, 32), site: optional(reducedHost), signals });
const initiator = object({
  request: position, script: position, site: reducedHost, source: optional(position),
  target: reducedHost, resource: oneOf("fetch", "xhr", "ping", "image", "script", "other"),
  method: oneOf("GET", "POST", "other"), status: number(200, 299),
  line: number(1, 10_000_000), column: number(1, 10_000_000)
});
export type Initiator = ReturnType<typeof initiator>;
export const section = oneOf("analytics", "metrics", "privacy", "advertising", "cookies", "choices", "telemetry", "general");
const clause = object({
  kind: claimKind, section, location: oneOf("rendered", "disclosure"),
  sha256: text(/^[a-f0-9]{64}$/)
});
const detailFields = {
  routedFrom: optional(checkedPath), disclosures: number(0, 64), clauses: list(clause, CLAIM_LIMIT),
  confirmedMode: optional(object({ analytics: optional(bool), ads: optional(bool), adData: optional(bool), personalization: optional(bool) })),
  choiceSecure: optional(bool), optOutSecure: optional(bool),
  frames: list(frame, 32), initiators: list(initiator, MAX_ROWS), limitedInitiators: bool
};
const second = object(detailFields);
const third = object({ ...detailFields, review: reviewShape });
const motion = object({ ...detailFields, review: reviewShape, scrollMoved: bool });
export type Detail = ReturnType<typeof second> & { review?: Review; scrollMoved?: boolean };
function detail(x: unknown): Detail {
  if (x && typeof x === "object" && Object.hasOwn(x, "scrollMoved")) return motion(x);
  return x && typeof x === "object" && Object.hasOwn(x, "review") ? third(x) : second(x);
}
const fields = {
  document: purpose, observed: observation, control, preferenceControl: bool,
  beforeChoice: optional(source), afterChoice: optional(source), readback: optional(source), successMessage: bool, before: optional(readStorage), after: optional(readStorage),
  recipients: list(recipient, RECIPIENT_LIMIT), incompleteNetwork: bool, beacons: list(beacon, MAX_ROWS),
  fingerprint: optional(fingerprint), notice: optional(readNotice), incompleteLinks: bool,
  attributionLinks: optional(count), externalAttributionLinks: optional(count)
};
const legacyVisit = object(fields);
const currentVisit = object({ ...fields, detail });
export type Visit = ReturnType<typeof legacyVisit> & { detail?: Detail };

/** A recognized response and an incomplete field read can coexist.
 * Keep both completeness flags false. Other decoder gaps, ambiguous
 * delivery and missing headers still invalidate the trial independently. */
export function partialBeaconFields(visit: Visit, row: JourneyRequest): boolean {
  if (row.kind !== "other-beacon" || row.complete) return false;
  const detail = visit.beacons.find(b => b.position === row.position);
  if (!detail || detail.complete) return false;
  return (detail.format === "clarity-collect" && row.destination === "clarity.ms") ||
    (detail.format === "cloudflare-zaraz" && row.method === "POST" && detail.categories.length > 0);
}
export function readVisit(input: unknown): Visit {
  return input && typeof input === "object" && Object.hasOwn(input, "detail") ? currentVisit(input) : legacyVisit(input);
}
export const stopReason = oneOf("complete", "entry-unavailable", "challenge", "time", "traffic", "evidence-limit", "browser", "interrupted");

// Wire readers decode each visit in full. An issuer that already decoded
// and stored each visit still needs every envelope and collection bound.
export function studyShape<T>(visit: (value: unknown) => T) {
  const discovery = object({ path: checkedPath, visit });
  const profile = object({ variant, round: number(1, 3), visits: list(visit, 5, 1) });
  const study = {
    intent: readIntent, origin: readOrigin, startedAt: text(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    chromium: text(/^\d{1,4}(\.\d{1,6}){3}$/), elapsed: number(0, 900_000),
    discovery: list(discovery, 7, 1), related: optional(checkedPath),
    profiles: list(profile, VISIT_LIMIT), stop: stopReason
  };
  const plain = object(study);
  const located = object({ ...study, location: readLocation });
  return (value: unknown): ReturnType<typeof plain> & { location?: LocationProof } =>
    value && typeof value === "object" && Object.hasOwn(value, "location") ? located(value) : plain(value);
}

export const readRaw = studyShape(readVisit);
export type Study<T> = ReturnType<ReturnType<typeof studyShape<T>>>;
export type Case = Study<Visit>;
export type Discovery = Case["discovery"][number];
export type Profile = Case["profiles"][number];

export const progress = object({
  phase: oneOf("discovery", "experiment"), document: purpose, role, variant,
  round: number(1, 3), number: number(1, VISIT_LIMIT)
});
export type Progress = ReturnType<typeof progress>;

export function blankVisit(document: Visit["document"], step: Pick<Observation, "role" | "page">, detailed = false, reviewed = detailed, extended = reviewed): Visit {
  return {
    document, control: "none", preferenceControl: false, beforeChoice: null, afterChoice: null, readback: null, successMessage: false, before: null,
    after: null, recipients: [], incompleteNetwork: false, beacons: [], fingerprint: null, notice: null,
    incompleteLinks: false, attributionLinks: null, externalAttributionLinks: null,
    observed: {
      ...step, status: null, region: null, needsConsent: null, bannerVisible: null, gpc: null, dnt: null,
      before: null, after: null, choice: null, save: null, confirmed: null, scroll: null, bottom: false, duration: 0,
      paymentLinks: null, taggedLinks: null, matchedLinks: null, paymentOpened: false, promises: [],
      requestsSeen: 0, requests: [], gaps: []
    },
    ...(detailed ? { detail: {
      routedFrom: null, disclosures: 0, clauses: [], confirmedMode: null, choiceSecure: null, optOutSecure: null,
      frames: [], initiators: [], limitedInitiators: false, ...(reviewed ? { review: newReview(extended) } : {})
    } } : {})
  };
}

import { IDENTIFIER_CATEGORIES_V3 } from "../schema";
import { observation, MAX_REQUESTS, MAX_ROWS, reducedHost, type Observation } from "../journey/evidence";
import { role, variant } from "../journey/plan";
import { bool, list, number, object, oneOf, optional, text } from "../journey/shape";
import { purpose, checkedPath } from "./discovery";
import { readNotice } from "./notice";
import { readIntent, readOrigin, VISIT_LIMIT } from "./protocol";

export const control = oneOf("none", "unsupported", "ambiguous", "radio", "reject-all", "telemetry");
export type Control = ReturnType<typeof control>;
const source = oneOf("json", "cookiebot", "onetrust", "explicit", "opt-out");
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
const fingerprint = object({
  frames: count, readable: count, limited: bool,
  signals: list(oneOf("canvas-fingerprinting", "canvas-font-fingerprinting", "webgl-fingerprinting",
    "audio-fingerprinting", "webrtc-fingerprinting", "session-recording", "input-monitoring"), 7)
});

export const readVisit = object({
  document: purpose, observed: observation, control, preferenceControl: bool,
  beforeChoice: optional(source), afterChoice: optional(source), readback: optional(source), successMessage: bool, before: optional(readStorage), after: optional(readStorage),
  recipients: list(recipient, RECIPIENT_LIMIT), incompleteNetwork: bool, beacons: list(beacon, MAX_ROWS),
  fingerprint: optional(fingerprint), notice: optional(readNotice), incompleteLinks: bool,
  attributionLinks: optional(count), externalAttributionLinks: optional(count)
});
export type Visit = ReturnType<typeof readVisit>;
const discovery = object({ path: checkedPath, visit: readVisit });
export type Discovery = ReturnType<typeof discovery>;
const profile = object({ variant, round: number(1, 2), visits: list(readVisit, 5, 1) });
export type Profile = ReturnType<typeof profile>;
export const stopReason = oneOf("complete", "entry-unavailable", "challenge", "time", "traffic", "evidence-limit", "browser", "interrupted");
export const readRaw = object({
  intent: readIntent, origin: readOrigin, startedAt: text(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  chromium: text(/^\d{1,4}(\.\d{1,6}){3}$/), elapsed: number(0, 900_000),
  discovery: list(discovery, 5, 1), related: optional(checkedPath),
  profiles: list(profile, VISIT_LIMIT), stop: stopReason
});
export type Case = ReturnType<typeof readRaw>;

export const progress = object({
  phase: oneOf("discovery", "experiment"), document: purpose, role, variant,
  round: number(1, 2), number: number(1, VISIT_LIMIT)
});
export type Progress = ReturnType<typeof progress>;

export function blankVisit(document: Visit["document"], step: Pick<Observation, "role" | "page">): Visit {
  return {
    document, control: "none", preferenceControl: false, beforeChoice: null, afterChoice: null, readback: null, successMessage: false, before: null,
    after: null, recipients: [], incompleteNetwork: false, beacons: [], fingerprint: null, notice: null,
    incompleteLinks: false, attributionLinks: null, externalAttributionLinks: null,
    observed: {
      ...step, status: null, region: null, needsConsent: null, bannerVisible: null, gpc: null, dnt: null,
      before: null, after: null, choice: null, save: null, confirmed: null, scroll: null, bottom: false, duration: 0,
      paymentLinks: null, taggedLinks: null, matchedLinks: null, paymentOpened: false, promises: [],
      requestsSeen: 0, requests: [], gaps: []
    }
  };
}

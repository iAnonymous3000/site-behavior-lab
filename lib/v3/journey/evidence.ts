/** A journey is local evidence. Nothing in this format authorizes navigation,
 * executing a plan or publishing a case. Page names are indexes into a separate
 * plan. Alias numbers are meaningful inside ONE fresh browser profile. */
import { isThirdParty } from "../../domain-utils";
import { check, bool, distinct, list, number, object, oneOf, optional, text } from "./shape";
import { changesChoice, design, pathFor, planSha256, promiseKind, role, savesSettings, sendsDnt, sendsGpc, variant, VARIANTS,
  type JourneyPlan, type Variant } from "./plan";

export const LEGACY_JOURNEY = "sbl-journey/1";
export const JOURNEY = "sbl-journey/2";
export const PAUSE_MS = 6000;
export const MAX_REQUESTS = 1500;
export const MAX_ROWS = 192;
const milliseconds = number(0, 180_000);
const alias = optional(number(1, MAX_ROWS * 16));
export const reducedHost = text(/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/);
const flag = optional(bool);
const consent = object({ analytics: flag, ads: flag, adData: flag, personalization: flag });
const age = optional(number(0, 100_000_000));
const snapshot = object({
  ga: alias, gaPresent: bool, session: bool, stripeMid: bool, stripeSid: bool, stripeDomainCookie: bool,
  analytics: flag, preference: flag, optOut: flag, gcl: flag,
  ttl: object({ ga: age, consent: age, stripeMid: age, stripeSid: age, optOut: age }),
  mode: consent, analyticsSelected: flag, preferenceSelected: flag
});
export type Snapshot = ReturnType<typeof snapshot>;
export const channel = oneOf("document", "ga4", "other-beacon", "tag-script", "account-flow", "stripe-js", "stripe-signal");
const field = oneOf("page-location", "page-title", "session", "screen", "language", "platform", "campaign", "entrypoint");
const label = oneOf("page_view", "form_start", "form_submit", "scroll", "other");
const wire = object({
  ga: alias, gaPresent: bool, refused: flag, stripeMid: bool, stripeSid: bool, gpc: bool, dnt: bool
});
export type Wire = ReturnType<typeof wire>;

const request = object({
  owner: oneOf("page","frame","service-worker","unattributed"),
  position: number(1, MAX_REQUESTS), started: milliseconds, responded: optional(milliseconds),
  kind: channel, destination: reducedHost, sameSite: bool, method: oneOf("GET","POST","other"),
  status: optional(number(100,999)), delivery: oneOf("response","local","unknown","redirected","blocked-csp"),
  wire: optional(wire), client: alias, gcs: optional(text(/^G1[01-]{2}$/)), npa: flag,
  events: list(label, 5), depths: list(number(0,100),101), fields: list(field,8),
  firstField: optional(oneOf("analytics-no","preference-no","other")),
  queryMarker: bool, fragmentMarker: bool, complete: bool
});
export type JourneyRequest = ReturnType<typeof request>;

const gap = oneOf("navigation", "wrong-page", "challenge", "signal", "control", "confirmation", "persistence",
  "scroll", "requests", "decoding", "missing-headers", "timing", "proxy", "closed", "deadline", "limit", "state", "redirect");
export type Gap = ReturnType<typeof gap>;

export const observation = object({
  role, page: number(0,6), status: optional(number(100,999)),
  region: optional(text(/^[A-Z]{2}$/)), needsConsent: flag, bannerVisible: flag,
  gpc: flag, dnt: flag, before: optional(snapshot), after: optional(snapshot),
  choice: optional(milliseconds), save: optional(milliseconds), confirmed: optional(milliseconds),
  scroll: optional(milliseconds), bottom: bool, duration: milliseconds,
  matchedLinks: optional(number(0,100)), paymentLinks: optional(number(0,100)), taggedLinks: optional(number(0,100)),
  paymentOpened: bool, promises: list(object({ index: number(0,5), kind: promiseKind, found: flag, visible: flag }), 6),
  requestsSeen: number(0,MAX_REQUESTS), requests: list(request,MAX_ROWS), gaps: list(gap,24)
});
export type Observation = ReturnType<typeof observation>;

const profile = object({
  round: number(1,3), variant,
  visits: list(observation,9,1)
});
export type Profile = ReturnType<typeof profile>;

const readFile = object({
  schema: oneOf(LEGACY_JOURNEY, JOURNEY), site: reducedHost, planSha256: text(/^[a-f0-9]{64}$/),
  startedAt: text(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  chromium: text(/^\d{1,4}(\.\d{1,6}){3}$/),
  pageCount: number(1,6), variants: list(variant,VARIANTS.length,1),
  rounds: number(1,3), profiles: list(profile,VARIANTS.length * 3,1)
});
export type Journey = ReturnType<typeof readFile>;

export function choiceSaved(v: Variant, s: Snapshot | null) {
  if (!s) return false;
  if (v === "telemetry-off") return s.optOut === true;
  if (v === "preference-off") return s.preference === false && s.analytics === true;
  if (v === "both-off") return s.preference === false && s.analytics === false;
  return savesSettings(v) && s.analytics === false;
}

export function signalObserved(v: Variant, page: Observation) {
  const nav = page.requests.find(r => r.kind === "document");
  if (!nav?.wire) return false;
  return page.gpc === (sendsGpc(v) && v !== "gpc-header") && page.dnt === (sendsDnt(v) && v !== "dnt-header") &&
    nav.wire.gpc === sendsGpc(v) && nav.wire.dnt === sendsDnt(v);
}

// These rows stay visible. A redirected request has no confirmed recipient
// and an incomplete beacon cannot establish field absence.
export const independentRedirect = (r: JourneyRequest) => r.kind !== "ga4" && r.kind !== "document";
export const partialJourneyFields = (r: JourneyRequest) => r.kind === "other-beacon";

function validateVisit(p: Profile, o: Observation, site: string, current: boolean) {
  distinct(o.gaps);
  distinct(o.promises.map(q => q.index));
  for (const q of o.promises) check(q.visible !== true || q.found === true);
  check(!o.bottom || o.scroll !== null);
  check(o.choice === null || changesChoice(p.variant));
  check(o.confirmed === null || (o.role === "settings" ? savesSettings(p.variant) : p.variant === "telemetry-off"));
  const times = [o.choice, o.save, o.confirmed, o.scroll, o.duration].filter(t => t !== null);
  check(times.every((t, i) => i === 0 || times[i-1] <= t));
  check(o.choice === null || o.role === "settings" || o.role === "opt-out");
  check(o.save === null || (o.choice !== null && savesSettings(p.variant)));
  check(o.confirmed === null || (o.choice !== null && (o.save !== null || o.role === "opt-out")));
  check(o.scroll === null || o.confirmed === null || o.scroll - o.confirmed >= PAUSE_MS || o.gaps.includes("timing"));
  check(o.taggedLinks === null || (o.paymentLinks !== null && o.taggedLinks <= o.paymentLinks));
  check(o.matchedLinks === null || (o.taggedLinks !== null && o.matchedLinks <= o.taggedLinks));
  validateRequestEvidence(o, site, p.variant, current ? partialJourneyFields : undefined, current ? "journey" : "legacy");
  if (!o.gaps.length) {
    check(o.status === 200 && o.before && o.after && o.scroll !== null && o.bottom);
    check(o.scroll >= PAUSE_MS - 100 && o.duration - o.scroll >= PAUSE_MS - 100);
    check(o.choice === null || o.choice >= PAUSE_MS - 100);
    check(o.save === null || (o.choice !== null && o.save-o.choice >= 1700));
    if (o.role === "settings" && !changesChoice(p.variant)) check(o.choice === null);
    if (o.role === "settings" && p.variant === "preference-off") check(o.before.analyticsSelected === true);
    check(o.matchedLinks === null || o.requests.some(r =>
      r.kind === "account-flow" && r.status === 200 && r.delivery === "response"));
    const docs = o.requests.filter(r => r.kind === "document");
    check(docs.length === 1 && docs[0].status === o.status && signalObserved(p.variant, o));
    if (o.role === "settings" && savesSettings(p.variant) || o.role === "opt-out") {
      check(o.confirmed !== null && choiceSaved(p.variant, o.after));
      if (["analytics-off","withdraw","gpc-analytics-off"].includes(p.variant) && o.before.preferenceSelected !== null)
        check(o.after.preference===o.before.preferenceSelected);
    }
    if (o.role === "settings" && p.variant === "preview") check(o.choice !== null && o.save === null);
    if (o.role === "reopened" || o.role === "opt-out-reopened" ||
        (o.role === "page" && (savesSettings(p.variant) || p.variant === "telemetry-off"))) {
      check(choiceSaved(p.variant, o.before) && choiceSaved(p.variant, o.after));
    }
  }
}

// Validate shared wire evidence independently of the local recipe's schedule.
export function validateRequestEvidence(o: Observation, site: string, mode: Variant,
  partialFields?: (row: JourneyRequest) => boolean, format: "journey" | "online" | "online-context" | "legacy" = "legacy") {
  check(format !== "legacy" || (o.status ?? 0) <= 599);
  distinct(o.requests.map(r => r.position));
  check(o.requests.every((r,i) => !i || r.position > o.requests[i-1].position));
  for (const r of o.requests) {
    if (r.owner === "unattributed") check(format === "online-context");
    check(r.kind !== "document" || (r.owner === "page" && (r.sameSite || o.gaps.length > 0)));
    check(r.sameSite === !isThirdParty(site,r.destination));
    if (r.kind === "account-flow") check(r.destination === "accounts.firefox.com" && r.method === "GET");
    if (r.kind === "stripe-signal") check(r.destination === "m.stripe.com" && r.method === "POST");
    if (r.kind === "stripe-js") check(r.destination === "js.stripe.com");
    if (r.kind === "tag-script") check(r.destination === "www.googletagmanager.com");
    if (r.kind !== "ga4") check(r.events.length === 0 && r.npa === null && r.gcs === null &&
      !r.firstField && (r.kind === "account-flow" || r.fields.length === 0));
    check(r.fields.every(k => (k==="entrypoint" || k==="campaign") === (r.kind==="account-flow")));
    if (r.queryMarker || r.fragmentMarker) check(r.fields.includes("page-location"));
    check(format !== "legacy" || (r.status ?? 0) <= 599);
    const blocked = r.delivery === "blocked-csp";
    if (blocked) check(format !== "legacy" && r.kind !== "document" && r.owner === "page" && r.wire === null);
    if (blocked || r.delivery === "unknown") check(r.status === null && r.responded === null);
    if (!o.gaps.length) check((r.complete || partialFields?.(r)) && r.delivery !== "unknown" &&
      (r.delivery !== "redirected" || (format === "journey" && independentRedirect(r) && r.wire === null)) &&
      (blocked || r.delivery === "local" || r.wire !== null || (r.kind !== "ga4" && r.kind !== "document")));
    check(r.position <= o.requestsSeen && r.started <= o.duration);
    check(r.responded === null || (r.responded >= r.started && r.responded <= o.duration));
    check(r.delivery !== "response" || (r.status !== null && r.responded !== null));
    check(r.wire === null || (r.delivery === "response" && (!r.wire.ga || r.wire.gaPresent)));
    distinct(r.events); distinct(r.fields); distinct(r.depths);
    check(!r.firstField || (r.kind === "ga4" && r.events.includes("form_start")));
    check(!r.depths.length || r.events.includes("scroll"));
    check(!r.client || r.kind === "ga4");
    check((!r.queryMarker && !r.fragmentMarker) || (r.kind === "ga4" && mode === "markers"));
  }
  for (const s of [o.before,o.after]) if(s) {
    check(s.gaPresent || (s.ga===null && s.ttl.ga===null));
    check(s.stripeMid || s.ttl.stripeMid===null);
    check(s.stripeSid || s.ttl.stripeSid===null);
  }
}

/** Rebuild the complete schedule rather than accepting user-provided
 * denominators. Even a failed navigation must occupy its original slot. */
export function readJourney(value: unknown, plan?: JourneyPlan): Journey {
  const file = readFile(value);
  check(file.site.includes("."));
  check(Number.isFinite(Date.parse(file.startedAt)) && new Date(file.startedAt).toISOString() === file.startedAt);
  const expected = design(file.variants, file.rounds, file.pageCount);
  check(file.profiles.length === expected.length);
  if (plan) {
    check(file.planSha256 === planSha256(plan) && file.site === new URL(plan.origin).hostname &&
      file.rounds === plan.rounds && file.variants.join() === plan.variants.join() && file.pageCount === plan.pages.length);
  }
  for (const [i,p] of file.profiles.entries()) {
    const e = expected[i];
    check(e.variant === p.variant && e.round === p.round && p.visits.length === e.steps.length);
    for (const [j,o] of p.visits.entries()) {
      check(o.role === e.steps[j].role && o.page === e.steps[j].page);
      validateVisit(p,o,file.site,file.schema === JOURNEY);
      if (plan) {
        for (const promise of o.promises) {
          const item = plan.promises[promise.index];
          check(item && item.kind === promise.kind && item.path === pathFor(plan,o));
        }
        if (!o.gaps.length) check(o.promises.length === plan.promises.filter(q => q.path === pathFor(plan, o)).length);
      }
    }
  }
  return file;
}

// Controlled study inputs shared by the online protocol and finite checks.
import { sendsDnt, sendsGpc, type Variant } from "./v3/journey/plan";
import type { JourneyRequest, Snapshot } from "./v3/journey/evidence";
import { blankVisit, type Case } from "./v3/online/record";
import { schedule, type VisitStep } from "./v3/online/schedule";
import type { Purpose } from "./v3/online/discovery";
import { inspectNotice } from "./v3/online/notice";
import { LEGACY_VERSION, ONLINE_VERSION, hasPassageTests, hasParameterReview, ELEVENTH_VERSION, NINTH_VERSION, TENTH_VERSION, type Intent } from "./v3/online/protocol";

export const intent: Intent = {
  version: LEGACY_VERSION, origin: "https://example.org", requestId: "1".repeat(32),
  authorized: true, choices: true, markers: true
};

const state = (): Snapshot => ({
  ga: null, gaPresent: false, session: false, stripeMid: false, stripeSid: false, stripeDomainCookie: false,
  analytics: null, preference: null, optOut: null, gcl: false, ttl: { ga: null, consent: null, stripeMid: null, stripeSid: null, optOut: null },
  mode: { analytics: null, ads: null, adData: null, personalization: null }, analyticsSelected: null, preferenceSelected: null
});
export const step = (document: Purpose): VisitStep => ({ document, path: "/", role: "page", page: 1 });
export function clean(s: VisitStep, mode: Variant = "default") {
  const v = blankVisit(s.document, { role: s.role, page: s.page });
  const r: JourneyRequest = {
    owner: "page", position: 1, kind: "document", destination: "example.org", sameSite: true, started: 1, responded: 100,
    status: 200, delivery: "response", method: "GET", wire: {
      ga: null, gaPresent: false, refused: null, stripeMid: false,
      stripeSid: false, gpc: sendsGpc(mode), dnt: sendsDnt(mode)
    }, client: null, gcs: null, npa: null, events: [], depths: [],
    fields: [], firstField: null, queryMarker: false, fragmentMarker: false, complete: true
  };
  Object.assign(v.observed, {
    status: 200, before: state(), after: state(), scroll: 6100, bottom: true, duration: 10_000,
    requestsSeen: 1, requests: [r], gpc: mode === "gpc", dnt: mode === "dnt"
  });
  return v;
}
export function base(): Case {
  return {
    intent: { ...intent }, origin: intent.origin, chromium: "150.0.0.0", startedAt: "2026-01-01T00:00:00.000Z",
    elapsed: 128000, discovery: [{ path: "/", visit: clean(step("entry")) }], related: null, profiles: [], stop: "complete"
  };
}

export function pixel(v: ReturnType<typeof blankVisit>, destination: string, success = true) {
  const position = ++v.observed.requestsSeen;
  const row: JourneyRequest = {
    ...v.observed.requests[0], position, kind: "other-beacon", destination,
    started: 400, responded: 600, wire: null, sameSite: false, status: success ? 204 : 503
  };
  v.observed.requests.push(row);
  v.beacons.push({ position, format: "meta-pixel", categories: ["email"], complete: true });
  v.recipients.push({
    site: destination, responses: success ? 1 : 0, attempts: 1, firstResponse: success ? 600 : null,
    scripts: 0, posts: 0, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0
  });
  return row;
}

export function asCurrent(file: Case, version: typeof TENTH_VERSION | typeof ELEVENTH_VERSION = ONLINE_VERSION) {
  file.location = { placement: "US", before: { country: "US", state: "CA" }, after: { country: "US", state: "CA" } };
  file.intent = { ...file.intent, version, repeat: false };
  for (const visit of [...file.discovery.map(d => d.visit), ...file.profiles.flatMap(p => p.visits)]) {
    const detail = blankVisit(visit.document, visit.observed, true).detail!;
    if (visit.observed.confirmed !== null) detail.confirmedMode = state().mode;
    visit.detail = detail;
  }
  return file;
}

export const adsPromise = "If “Do Not Track” is set before a device visits Example.org, third-party conversion tracking and retargeting tools won’t load on the website.";

export function policyFile(text = adsPromise, related: string | null = null,
  version: typeof NINTH_VERSION | typeof TENTH_VERSION | typeof ELEVENTH_VERSION = ONLINE_VERSION, startedAt?: string) {
  const f = asCurrent(base());
  if (startedAt) f.startedAt = startedAt;
  f.intent = { ...intent, version, choices: false, markers: false, repeat: false };
  const reviewVisit = (s: VisitStep, mode: Variant = "default") => {
    const v = clean(s, mode);
    v.detail = blankVisit(s.document, { role: s.role, page: s.page }, true).detail!;
    return v;
  };
  const visit = reviewVisit(step("notice"));
  visit.notice = inspectNotice(text, false, true, { domain: "example.org", blocks: [], detail: visit.detail!, scope: true, passageTests: hasPassageTests(version),
    reviewDay: hasParameterReview(version) ? f.startedAt.slice(0, 10) : undefined });
  f.discovery.push({ visit, path: "/privacy" });
  f.related = related;
  f.profiles = schedule(f).map(t => ({ variant: t.variant, round: t.round, visits: t.visits.map(s => reviewVisit(s, t.variant)) }));
  return f;
}

export function declineCase(related: string | null = null) {
  const f = base();
  f.related = related;
  f.discovery[0].visit.control = "reject-all";
  f.profiles = schedule(f).map(t => ({
    variant: t.variant, round: t.round, visits: t.visits.map(s => {
      const v = clean(s, t.variant);
      if (t.variant === "gpc-analytics-off") v.observed.gpc = true;
      if (s.role === "settings") {
        v.control = "reject-all";
        v.observed.choice = 6200;
        v.observed.confirmed = 6500;
        v.observed.scroll = 12600;
        v.observed.duration = 20000;
        pixel(v, "example.net");
      }
    if (s.role === "settings" || s.role === "reopened" ||
        s.role === "page" && ["analytics-off", "withdraw", "gpc-analytics-off"].includes(t.variant)) {
        v.afterChoice = v.readback = "explicit";
        v.observed.after!.analytics = false;
      if (s.role !== "settings") {
          v.beforeChoice = "explicit";
          v.observed.before!.analytics = false;
        }
      }
      return v;
    })
  }));
  return f;
}

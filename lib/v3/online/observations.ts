/** Every comparison is rebuilt from expected trial positions. An interrupted
 * profile leaves unknown cells, even when the only successful row looks clean. */
import { isThirdParty, partyKey } from "../../domain-utils";
import type { JourneyRequest as Row } from "../journey/evidence";
import { beacon, collectionEvidence, inScroll, type CollectionWindow } from "./collection";
export { beacon };
import { CONDITION, response } from "../journey/findings";
import type { Variant } from "../journey/plan";
import type { Purpose } from "./discovery";
import { directRefusal } from "./record";
import type { Case, Initiator, Visit } from "./record";
import { hasPartialFields, hasNetworkAccounting } from "./protocol";
import { chooseControls, schedule, type VisitStep } from "./schedule";

export const DOCUMENT: Record<Purpose, string> = {
  entry: "Home", notice: "Privacy notice", "web-notice": "Website notice", settings: "Cookie settings",
  "opt-out": "Other privacy controls", vendors: "Vendor list", "cookie-notice": "Cookie notice", related: "Second page"
};

export function requestInventory(v: Visit) {
  const review = v.detail?.review;
  const trace = v.observed.requestsSeen;
  const recipients = v.recipients.reduce((n, site) => n + site.attempts, 0);
  const excess = review?.contextExcess;
  const empty = review?.emptyPosts;
  return "Request trace · " + (v.incompleteNetwork || recipients > trace ? "at least " : "") + trace +
    " · recipient attempts excluding OPTIONS · " + recipients +
    (excess ? " · " + excess + " additional attempts counted without assigning a sender or response to an overlapping request" :
      recipients > trace ? " · the trace could not account for every recipient attempt" : "") +
    (empty?.length ? " · empty POST confirmed by outgoing Content-Length at " + shown(empty.map(n => "#" + n)) : "");
}

export const CHOICE_SCOPE = "For saved choices, these counts exclude the visit where the choice was made and any earlier visit in that profile. See the refusal timeline.";
export const shown = (values: string[]) => values.slice(0, 4).join(", ") +
  (values.length > 4 ? " and " + (values.length - 4) + " more" : "");

export const STOP: Record<Case["stop"], string> = {
  complete: "Scheduled visits finished", interrupted: "The run was stopped or the connection ended before the final check", "entry-unavailable": "The starting page could not be verified",
  challenge: "The site denied access, presented a challenge or limited requests", time: "The observation time limit was reached",
  traffic: "The traffic limit was reached", browser: "The browser could not finish the run",
  "evidence-limit": "The evidence limit was reached"
};

export function condition(file: Case, mode: Variant) {
  if (directRefusal(chooseControls(file.discovery).settings?.visit.control)) {
    if (mode === "analytics-off") return "Reject all";
    if (mode === "gpc-analytics-off") return "GPC then reject all";
    if (mode === "withdraw") return "Reject all after a prior visit";
  }
  return CONDITION[mode];
}

export type Sample = {
  id: string; path: string; profile: number; diagnostic?: string; firstInProfile: boolean; mode: Variant; round: number; step: VisitStep;
  visit: Visit | null; usable: boolean; reasons: string[]
};
export type Reference = {
  sample: Sample; contexts?: boolean; matches: Row[]; recipients?: import("./record").Recipient[];
  initiators?: Initiator[]; flows?: import("./review").Flow[]; parameters?: import("./parameters").Parameter[];
};
export type Metric = { yes: number; tested: number; planned: number; refs: Reference[] };

export function noticeCandidate(s: Sample) {
  return s.profile < 0 && (s.step.document === "notice" || s.step.document === "web-notice");
}

/** A directory may lead to the website notice. The reverse is unsafe:
 * a general policy cannot fill a gap in a website-specific document. */
export function noticeCoverage(rows: Sample[]) {
  const candidates = rows.filter(noticeCandidate);
  const identified = candidates.filter(s => s.usable && s.visit?.notice?.identified && !s.visit.notice.scope);
  const incomplete = candidates.some(s => !s.usable || !s.visit?.notice || s.visit.notice.truncated || s.visit.notice.scope ||
    (s.step.document === "web-notice" && !s.visit.notice.identified));
  return { candidates, identified, incomplete };
}

// A matching role alone cannot prove which page supplied the link.
// Earlier protocols did not distinguish a single path from several.
export function supplementGaps(rows: Sample[], current: boolean) {
  return rows.filter(s => s.profile < 0 && s.usable && s.visit?.notice?.identified).flatMap(sample => {
    const review = sample.visit!.detail?.review;
    if (!review) return [];
    return review.links.flatMap<{ sample: Sample; role: typeof review.links[number]; pointer: string; reason: string }>((role, index) => {
      const pointer = sample.path + "/detail/review/links/" + index;
      if (role === "outside") return [{ sample, role, pointer, reason: "A linked document was outside the approved origin." }];
      const additional = review.additionalLinks?.indexOf(role) ?? -1;
      const name = DOCUMENT[role].toLowerCase();
      if (additional >= 0) return [{ sample, role, pointer: sample.path + "/detail/review/additionalLinks/" + additional,
        reason: sample.id + " linked to more than one " + name + ". Only one could be selected. Check the other links manually." }];
      const read = rows.some(d => d.profile < 0 && d.step.document === role && d.usable &&
        d.visit?.notice?.identified && !d.visit.notice.truncated && "D" + d.visit.detail?.review?.linkedFrom === sample.id);
      if (current && read) return [];
      return [{ sample, role, pointer, reason: sample.id + " · " + (read ?
        "This earlier study cannot rule out additional " + name + " links." :
        "A linked " + name + " could not be verified separately.") }];
    });
  });
}

// Earlier primary documents could qualify from their URL alone. Keep their
// original text, dates and digests available for independent verification.
export function identifiedNotice(file: Case, visit: Visit) {
  return !!visit.notice?.identified && (hasPartialFields(file.intent.version) ||
    (visit.document !== "notice" && visit.document !== "web-notice"));
}

function interpretedVisit(file: Case, visit: Visit): Visit {
  if (hasNetworkAccounting(file.intent.version)) return visit;
  // Earlier traces could see a worker's destination without its event.
  // Qualify the interpretation only. Replay the originally planned trials.
  if (visit.detail?.review?.contexts?.rows.some(c => c.kind === "dedicated-worker")) {
    visit = { ...visit, incompleteNetwork: true };
  }
  const notice = !hasPartialFields(file.intent.version) && visit.notice?.identified && !identifiedNotice(file, visit)
    ? { ...visit.notice, identified: false, mentioned: null } : visit.notice;
  // Earlier decoders could call opaque or partially inspected bodies
  // complete. Keep the response and any observed fields, never infer absence.
  const ambiguous = (b: Visit["beacons"][number]) => b.format === "google-ads" && b.categories.includes("email");
  const partial = new Set(visit.beacons.filter(b => ambiguous(b) || (!hasPartialFields(file.intent.version) &&
    b.complete && (b.format === "clarity-collect" || b.format === "cloudflare-zaraz"))).map(b => b.position));
  if (!partial.size) return notice === visit.notice ? visit : { ...visit, notice };
  return {
    ...visit, notice,
    beacons: visit.beacons.map(b => partial.has(b.position) ? { ...b, complete: false,
      categories: ambiguous(b) ? b.categories.filter(k => k !== "email") : b.categories } : b),
    observed: { ...visit.observed, requests: visit.observed.requests.map(r =>
      partial.has(r.position) ? { ...r, complete: false } : r) }
  };
}

export function samples(file: Case) {
  return buildSamples(file, interpretedVisit);
}

// Reproduce only the counts-only copy recorded before protocol 7. Earlier
// readers did not qualify missing worker evidence. No current interpretation
// or comparison should call this compatibility path.
export function samplesForBriefV1(file: Case) {
  return buildSamples(file, (_, visit) => visit);
}

function buildSamples(file: Case, interpret: typeof interpretedVisit) {
  const found: Sample[] = file.discovery.map(({ path, visit }, i) => ({
    id: "D" + (i + 1), path: "/evidence/discovery/" + i + "/visit", profile: -i - 1, firstInProfile: true, mode: "default", round: 1,
    step: { path, document: visit.document, page: 1, role: "page" },
    visit: interpret(file, visit),
    usable: !visit.observed.gaps.length, reasons: visit.observed.gaps
  }));
  // An interrupted discovery prefix cannot reveal which additional
  // documents, controls or second page would have entered the plan.
  if (!file.profiles.length && file.stop === "interrupted") return found;
  for (const [i, trial] of schedule(file).entries()) {
    let previousGap = false;
    for (const [j, step] of trial.visits.entries()) {
      const visit = file.profiles[i]?.visits[j] ?? null;
      const reasons: string[] = visit ? [...visit.observed.gaps] : ["not reached"];
      if (previousGap && visit) reasons.push("earlier gap in this profile");
      if (reasons.length) previousGap = true;
      found.push({
        id: "P" + (i + 1) + "." + (j + 1), path: "/evidence/profiles/" + i + "/visits/" + j, profile: i, firstInProfile: j === 0,
        mode: trial.variant, round: trial.round, diagnostic: trial.diagnostic, step,
        visit: visit && interpret(file, visit), usable: !reasons.length, reasons
      });
    }
  }
  return found;
}

export function count(rows: Sample[], evaluate: (v: Visit, s: Sample) => boolean | null, select?: (v: Visit) => Row[]): Metric {
  let yes = 0, tested = 0;
  const refs = rows.map(sample => {
    const v = sample.visit;
    const value = sample.usable && v ? evaluate(v, sample) : null;
    if (value !== null) tested++;
    if (value) yes++;
    return { sample, matches: v && select ? select(v) : [] };
  });
  return { yes, tested, planned: rows.length, refs };
}
export const viewed = (r: Row) => r.kind === "ga4" && r.events.includes("page_view");
export const field = (v: Visit, r: Row) => {
  const o = v.observed;
  return r.events.includes("form_start") && o.choice !== null && r.started >= o.choice && r.responded !== null &&
    r.responded < (o.save ?? o.scroll ?? 0);
};
export function afterScroll(v: Visit, r: Row) {
  return beacon(r) && inScroll(v, r.started);
}
export function oldIdentifier(v: Visit) {
  const o = v.observed;
  const alias = o.before?.ga;
  if (!alias || o.confirmed === null || o.choice === null || o.after?.analytics !== false) return [];
  const original = o.requests.filter(r => viewed(r) && response(r) && r.responded !== null &&
    r.responded < (o.choice ?? 0) && r.wire?.ga === alias && r.client === alias);
  const later = o.requests.filter(r => afterScroll(v, r) && response(r) && r.events.includes("scroll") &&
    r.sameSite && r.wire?.ga === alias && r.wire.refused === true && r.client !== null && r.client !== alias &&
    r.gcs?.[3] === "0" && original.some(prev => prev.destination === r.destination));
  // A single alias can appear on multiple destinations. Keep just the
  // original views that have a matching later request at that destination.
  const returned = new Set(later.map(row => row.destination));
  return [...original.filter(row => returned.has(row.destination)), ...later];
}

export function qualifying(rows: Sample[], test: (v: Visit, r: Row) => boolean, requireOwner = false) {
  const select = (v: Visit) => v.observed.requests.filter(r => test(v, r));
  return count(rows, v => {
    const candidates = select(v);
    if (candidates.some(r => (!requireOwner || r.owner !== "unattributed") && response(r))) return true;
    return v.incompleteNetwork || candidates.some(r => r.delivery !== "blocked-csp") ? null : false;
  }, select);
}

export function collection(rows: Sample[], window: CollectionWindow = "all", externalTo?: string): Metric {
  const data = new Map(rows.map(s => [s, s.visit ? collectionEvidence(s.visit, window, externalTo) : null]));
  const metric = count(rows, (_, s) => data.get(s)?.result ?? null);
  return { ...metric, refs: rows.map(sample => {
    const info = data.get(sample);
    return { sample, matches: info?.matches ?? [], flows: info?.flows };
  }) };
}

export function ratio(c: Metric) {
  if (!c.planned) return "Not scheduled";
  const unknown = c.planned - c.tested;
  return (c.tested ? c.yes + "/" + c.tested : "Unknown") + (unknown ? " · " + unknown + " inconclusive" : "");
}
export const complete = (r: Metric) => r.planned > 0 && r.planned === r.tested;
export const repeated = (r: Metric) => complete(r) && r.tested >= 2;
export const every = (r: Metric) => complete(r) && r.yes === r.planned;

export function comparison(file: Case, all: Sample[]) {
  const site = new URL(file.origin).hostname;
  const rows = all.filter(s => s.profile >= 0 && s.mode !== "markers" &&
    (s.step.role === "page" || (s.step.document === "entry" && (s.step.role === "reopened" || s.step.role === "opt-out-reopened"))));
  const groups = new Map<string, Sample[]>();
  for (const s of rows) {
    const key = s.mode + "-" + s.step.document;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }
  return [...groups.values()].map(group => {
    const first = group[0];
    const metrics = {
      collection: collection(group),
      pageView: qualifying(group, (_, r) => viewed(r)),
      cookies: count(group, v => v.after ? v.after.persistent > 0 : null),
      outsiders: count(group, v => v.recipients.some(r => r.responses > 0 && isThirdParty(site, r.site)) ||
        (v.incompleteNetwork ? null : false)),
      account: qualifying(group, (_, r) => r.kind === "account-flow"),
      stripe: qualifying(group, (_, r) => r.kind === "stripe-signal"),
      tags: qualifying(group, (_, r) => r.kind === "tag-script")
    };
    return { mode: first.mode, document: first.step.document, group, metrics };
  });
}
export type Comparison = ReturnType<typeof comparison>[number];
export const METRICS: Record<keyof Comparison["metrics"], string> = {
  collection: "Analytics or ad request", pageView: "GA4 page view", cookies: "Persistent cookie in jar",
  outsiders: "Third-party response", account: "Mozilla account flow", stripe: "Stripe POST", tags: "Tag Manager script (/gtm.js)"
};

export function at(samples: Sample[], mode: Variant, doc: Purpose) {
  return samples.filter(s => s.profile >= 0 && s.mode === mode && s.step.document === doc && s.step.role === "page");
}

// One page under one setting. Exclude result-triggered follow-ups. A missing
// or incomplete round has no value, even when the other round was quiet.
export function primaryDomains(site: string, group: Sample[]) {
  const value = (round: number) => {
    const rows = group.filter(s => s.round === round && !s.diagnostic);
    const s = rows[0];
    if (rows.length !== 1 || !s.usable || !s.visit || s.visit.incompleteNetwork) return null;
    return new Set(s.visit.recipients.filter(r => r.responses > 0 && isThirdParty(site, r.site))
      .map(r => partyKey(r.site)));
  };
  return [value(1), value(2)] as const;
}

// Keep the two sides explicit. Seeing a response on just one visit says
// nothing about the site's activity outside these observation windows.
export function domainChange(a: Set<string>, b: Set<string>, first: string, second: string) {
  const only = (left: Set<string>, right: Set<string>) => [...left].filter(d => !right.has(d)).sort();
  const earlier = only(a, b), later = only(b, a);
  if (!earlier.length && !later.length) return null;
  const side = (label: string, domains: string[]) =>
    domains.length ? [label + " only · " + shown(domains)] : [];
  return [a.size - earlier.length + " in both", ...side(first, earlier), ...side(second, later)].join(". ");
}

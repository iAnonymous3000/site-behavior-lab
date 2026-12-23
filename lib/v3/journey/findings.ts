/** Recompute every result. A case never supplies its own verdict. Use the
 * original array positions, even for failed attempts or reversed page order. */
import { PAUSE_MS, type Journey, type JourneyRequest, type Observation, type Profile } from "./evidence";
import { plural } from "../../text-format";
import type { Variant } from "./plan";

export const CONDITION: Record<Variant,string> = {
  "default": "Default", gpc: "GPC", dnt: "DNT", markers: "Synthetic URL markers",
  "gpc-header": "GPC header only", "dnt-header": "DNT header only",
  untouched: "Scroll without choosing", preview: "Select Analytics off without saving",
  "analytics-off": "Analytics off", "preference-off": "Preference off", "both-off": "Both off",
  "gpc-analytics-off": "GPC then Analytics off", "telemetry-off": "First-party telemetry off",
  withdraw: "Analytics off after a prior visit"
};
export const CHANNEL: Record<JourneyRequest["kind"],string> = {
  document: "Document", "tag-script": "Tag Manager script (/gtm.js)", ga4: "GA4 pattern",
  "other-beacon": "Other analytics or ad pattern", "account-flow": "Mozilla account attribution",
  "stripe-js": "Stripe script", "stripe-signal": "Stripe POST"
};
type Verdict = boolean | null;
type Row = JourneyRequest;
type Receipt = { path: string; result: Verdict; rows: string[] };

export function response(r: Row) {
  return r.delivery === "response" && r.status !== null && r.status >= 200 && r.status < 300;
}

const ga = (r: Row) => r.kind === "ga4";
const beacon = (r: Row) => ga(r) || r.kind === "other-beacon";
const pageView = (r: Row) => ga(r) && r.events.includes("page_view");
const scroll = (r: Row) => ga(r) && r.events.includes("scroll");

function ratio(records: Receipt[]) {
  const yes = records.filter(r => r.result === true).length;
  const tested = records.filter(r => r.result !== null).length;
  return { yes, tested, planned: records.length, unknown: records.length-tested };
}

export function resultText(r: ReturnType<typeof ratio>) {
  return (r.tested ? r.yes + "/" + r.tested : "Unknown") + (r.unknown ? " · " + r.unknown + " inconclusive" : "");
}

function evidence(p: Profile, i: number, o: Observation, value: Verdict, rows: Row[] = []): Receipt {
  const j = p.visits.indexOf(o);
  const path = "/profiles/" + i + "/visits/" + j;
  // Earlier gaps make subsequent window comparisons unsafe in the same
  // profile. Raw observations remain inspectable below every withheld score.
  const uncertain = p.visits.slice(0,j+1).some(v => v.gaps.length > 0);
  return {path, result: uncertain ? null : value, rows: rows.map(r => path + "/requests/" + o.requests.indexOf(r))};
}

function observed(p: Profile, i: number, o: Observation, test: (r:Row) => boolean, end?: number | null) {
  const matches = o.requests.filter(r => test(r) && (end == null || r.started < end));
  const answered = matches.some(r => response(r) && (end === undefined || end !== null && r.responded !== null && r.responded < end));
  return evidence(p,i,o,answered ? true : end === null || matches.some(r => r.delivery !== "blocked-csp") ? null : false, matches);
}

/** Count profiles, never events. A single off-origin contact is not proof
 * of a sale, a privacy violation or downstream use. */
const measures = {
  analytics: beacon, pageView, account: (r:Row) => r.kind === "account-flow",
  stripe: (r:Row) => r.kind === "stripe-signal", tag: (r:Row) => r.kind === "tag-script"
};
export const METRIC = {
  analytics: "Analytics or ad pattern", pageView: "GA4 page view", account: "Mozilla account flow",
  stripe: "Stripe POST", tag: "Tag Manager script (/gtm.js)"
};
export const metricKeys = Object.keys(measures) as (keyof typeof measures)[];

function matrix(file: Journey) {
  return file.variants.flatMap(v => {
    const profiles = file.profiles.map((p,i) => ({p,i})).filter(({p}) => p.variant === v);
    return Array.from({length:file.pageCount}, (_,k) => {
      const page = k+1;
      const cells = metricKeys.map(key => {
        const records = profiles.flatMap(({p,i}) => {
          const o = p.visits.find(a => a.role === "page" && a.page === page);
          return o ? [observed(p,i,o,measures[key])] : [];
        });
        return { key, ...ratio(records), records };
      });
      return {variant:v, page, cells};
    }).filter(r => r.cells[0].planned);
  });
}

const initial = (o:Observation,r:Row) => pageView(r) && r.started < (o.choice ?? o.scroll ?? 0);
const later = (o:Observation,r:Row) => o.confirmed !== null && o.scroll !== null &&
  r.started >= o.scroll && r.started - o.confirmed >= PAUSE_MS;
const adsOn = (s:Observation["after"]) =>
  s?.mode.ads === true && s.mode.adData === true && s.mode.personalization === true;
const adsOff = (s:Observation["before"]) =>
  s?.mode.ads === false && s.mode.adData === false && s.mode.personalization === false;
const challenge = (k: string, question: string, meaning: string, limit: string, records: Receipt[]) => ({
  key:k, question, meaning, limit, ...ratio(records), records
});

function questions(file: Journey) {
  const rows = file.profiles.map((p,i) => ({p,i,o:p.visits[0]}));
  const on = (variants: Variant[], run: (p:Profile,i:number,o:Observation) => Receipt) =>
    rows.filter(({p}) => variants.includes(p.variant)).map(({p,i,o}) => run(p,i,o));
  const decline: Variant[] = ["analytics-off"];
  const checks = [
    ...[false, true].map(reused => challenge(reused ? "reused-id" : "prior-id",
      reused ? "Was the old analytics cookie also the event ID on a denied-state scroll?" :
        "Did the old analytics cookie accompany a different event ID on a denied-state scroll?",
      "After Analytics was refused, a scroll request carried the refusal and the earlier analytics cookie " +
        (reused ? "with the same ID in the event." : "alongside a different event client ID."),
      "A browser can attach cookies automatically. The server’s use or forwarding of an ID is unknown.",
      on(decline,(p,i,o) => {
        const old = o.before?.ga;
        const opening = o.requests.filter(r => initial(o,r) && response(r) && r.wire?.ga === old && r.client === old &&
          r.responded !== null && r.responded < (o.choice ?? 0));
        const after = o.requests.filter(r => later(o,r) && scroll(r));
        const same = after.filter(r => response(r) && r.sameSite && r.gcs?.[3] === "0" && r.wire?.refused === true &&
          r.wire.ga === old && r.client !== null && (r.client === old) === reused && opening.some(a => a.destination === r.destination));
        const missing = !after.length ||
          after.some(r => !response(r) || !r.client || !r.gcs || !r.wire || r.wire.refused === null ||
            (r.wire.gaPresent && !r.wire.ga));
        const result = !old || !opening.length || o.after?.mode.analytics !== false ? null :
          same.length ? true : missing ? null : false;
        return evidence(p,i,o,result,[...opening,...after]);
      }))),
    challenge("open-scroll","Did a GA4 scroll event follow the confirmed refusal in the open document?",
      "A GA4 scroll request received a response during scrolling at least six seconds after the refusal was confirmed.",
      "The timing places the request in the scroll window. A background task could also run during it.",
      on(decline,(p,i,o) => observed(p,i,o,r => scroll(r) && later(o,r)))),
    challenge("reopen","Did GA4 requests receive responses on reopening the settings page?",
      "A GA4 request received a response in a fresh document with the refusal still saved.",
      "A zero only covers the observed window in this profile. Compare it with the still-open document.",
      on(decline,(p,i) => observed(p,i,p.visits[1],ga))),
    challenge("first-field","Did selecting Analytics off identify the control before saving?",
      "A form_start event identified the Analytics refusal field and received a response before Save or during a no-save trial.",
      "The first field touched can reveal an action. It does not establish a submitted choice.",
      on(["preview","analytics-off"],(p,i,o) => observed(p,i,o,r => r.firstField === "analytics-no" &&
        o.choice !== null && r.started >= o.choice, o.save ?? o.scroll))),
    challenge("field-control","Did changing the first control change the field reported?",
      "A form_start event named the Preference refusal field when it was selected first.",
      "Check the untouched control and the trial that subsequently declined both options.",
      on(["preference-off","both-off"],(p,i,o) => observed(p,i,o,r => r.firstField === "preference-no" &&
        o.choice !== null && r.started >= o.choice, o.save))),
    challenge("untouched","Did scrolling alone produce a form start?",
      "A form_start event was detected in the no-choice control.",
      "Check that a scroll occurred even if there was no form interaction.",
      on(["untouched"],(p,i,o) => observed(p,i,o,r => r.events.includes("form_start")))),
    challenge("preselected","Were both optional controls already selected on arrival?",
      "Analytics and Preference were selected before interaction in the fresh profile.",
      "This is the starting state in the tested region and browser only.",
      on(["analytics-off","untouched","preference-off","both-off","preview"],(p,i,o) => {
        const b=o.before;
        return evidence(p,i,o,!b || b.preferenceSelected === null || b.analyticsSelected === null ? null :
          b.preferenceSelected && b.analyticsSelected);
      })),
    challenge("pre-choice","Was a page view recorded before interacting with the form?",
      "A GA4 page view had a response before the first tested choice or the untouched control's scroll.",
      "The starting default and a deliberate opt-in are different evidence.",
      on(["analytics-off","untouched","preference-off","both-off","preview"],(p,i,o) =>
        observed(p,i,o,r => initial(o,r), o.choice ?? o.scroll))),
    challenge("advertising","Did advertising signals become granted after changing Preference alone?",
      "The tag queue changed all three advertising flags from denied to granted while Analytics stayed on. They remained granted on reopening.",
      "Signals describe settings. They cannot establish ad delivery, audience creation or data sale.",
      on(["preference-off"],(p,i,o) => {
        const next = p.visits[1];
        const observedModes = [o.before,o.after,next.before].every(s => s && [s.mode.ads,s.mode.adData,s.mode.personalization].every(k => k !== null));
        const r = evidence(p,i,next,observedModes && o.before?.analyticsSelected === true ?
          adsOff(o.before) && adsOn(o.after) && adsOn(next.before) : null);
        r.rows.push("/profiles/" + i + "/visits/0");
        return r;
      })),
    challenge("refusal-cookie","Was the old analytics cookie still sent on later page loads?",
      "The earlier cookie alias and the refusal were both present on a subsequent document request.",
      "Disabling a tag and removing previously issued cookies are separate operations.",
      on(decline,(p,i,o) => {
        const next = p.visits.find(k => k.page === 1)!;
        const docs = next.requests.filter(r => r.kind === "document");
        const w = docs[0]?.wire;
        const result = evidence(p,i,next,o.before?.ga && w && w.refused !== null && (!w.gaPresent || w.ga) ?
          w.ga === o.before.ga && w.refused === true : null,docs);
        result.rows.push("/profiles/" + i + "/visits/0/before");
        return result;
      }))
  ];
  for (const name of ["analytics","stripe"] as const) {
    checks.push(challenge("withdraw-" + name,
      name === "analytics" ? "Did the earlier analytics ID travel on a document request after refusal?" :
        "Did the browser still attach the previously observed Stripe cookie names after refusal?",
      name === "analytics" ? "The original client alias was in the first planned page’s document request alongside the refusal." :
        "Both Stripe cookie names were observed before refusal and accompanied the refusal on the first planned page’s document request.",
      name === "analytics" ? "This compares a cookie alias within one profile. It cannot show whether a server used it." :
        "Only the presence of both names was tested. No Stripe cookie value was retained or compared.",
      on(["withdraw"],(p,i,prior) => {
        const next = p.visits.find(v => v.role === "page" && v.page === 1)!;
        const docs = next.requests.filter(r => r.kind === "document");
        const w = docs[0]?.wire;
        const b = prior.after;
        const value = !b || !w || w.refused !== true ? null : name === "analytics"
          ? b.ga && (!w.gaPresent || w.ga) ? b.ga === w.ga : null
          : b.stripeMid && b.stripeSid ? w.stripeMid && w.stripeSid : null;
        const result = evidence(p,i,next,value,docs);
        result.rows.push("/profiles/" + i + "/visits/0/after");
        return result;
      })));
  }
  if (file.pageCount > 1) {
    checks.push(challenge("cross-page","Did page views on pages 1 and 2 use the same analytics client ID at the same destination?",
      "Page views on two different pages carried the same client alias to the same reduced destination in a fresh profile.",
      "An alias match cannot identify a person. Aliases are unrelated across profiles.",
      on(["default"],(p,i) => {
        const a = p.visits.find(o => o.page === 1)!;
        const b = p.visits.find(o => o.page === 2)!;
        const first = a.requests.filter(pageView);
        const second = b.requests.filter(pageView);
        const readable = (r: Row) => response(r) && r.client !== null;
        const joined = first.some(x => readable(x) && second.some(y => readable(y) && y.client === x.client && y.destination === x.destination));
        const later = p.visits.indexOf(a) > p.visits.indexOf(b) ? a : b;
        const complete = !!first.length && !!second.length && [...first,...second].every(readable);
        const result = evidence(p,i,later,joined ? true : complete ? false : null);
        result.rows = [...evidence(p,i,a,null,first).rows,...evidence(p,i,b,null,second).rows];
        return result;
      })));
  }
  // A contradictory readback remains visible even when the visit cannot
  // be used to compare traffic.
  function saved(p: Profile, i: number, o: Observation): Receipt {
    const next = p.visits[1], telemetry = p.variant === "telemetry-off";
    const state = telemetry ? next.before?.optOut : next.before?.analytics;
    const wasSaved = telemetry ? o.after?.optOut === true : o.after?.analytics === false;
    const read = evidence(p,i,next,state == null ? null : state === telemetry);
    if (o.confirmed === null || !wasSaved || o.gaps.length) read.result = null;
    else if (state === !telemetry && next.gaps.every(g => g === "persistence")) read.result = false;
    read.rows.push("/profiles/" + i + "/visits/0/after", read.path + "/before");
    return read;
  }
  checks.push(challenge("saved-refusal","Was Analytics still off when the settings page reopened?",
    "The confirmed negative state was read back on reopening.",
    "A negative result means Analytics read back as enabled. Missing or ambiguous state remains inconclusive.",
    on(decline,saved)));
  checks.push(challenge("telemetry","Was the separate telemetry opt-out saved on reopening?",
    "The opt-out cookie persisted when a new document opened.",
    "Check the other channels separately. This test does not classify all telemetry submissions.",
    on(["telemetry-off"],saved)));
  checks.push(challenge("combined","Did GA4 requests appear on the form with GPC already active?",
    "A GA4 request had a response in the GPC plus refusal profile.",
    "An absent match only covers the recorded document window.",
    on(["gpc-analytics-off"],(p,i,o) => observed(p,i,o,ga))));
  for (let page=1;page<=file.pageCount;page++) {
    const selected = rows.flatMap(({p,i}) => {
      const o = p.visits.find(v => v.role === "page" && v.page === page);
      return o ? [{o,p,i}] : [];
    });
    const at = (variants:Variant[], run:(p:Profile,i:number,o:Observation)=>Receipt) =>
      selected.filter(({p}) => variants.includes(p.variant)).map(({p,i,o}) => run(p,i,o));
    checks.push(challenge("attribution-"+page,"Did account-flow fields reach payment links on page " + page + "?",
      "All three fields from a Mozilla account response matched parameters on at least one payment link.",
      "The values were compared locally. A matching link is not a checkout or a hardware identifier.",
      at(["default","gpc","dnt"],(p,i,o) => evidence(p,i,o,o.matchedLinks === null ? null : o.matchedLinks > 0,
        o.requests.filter(r => r.kind === "account-flow")))));
    if (selected.some(({o}) => o.paymentLinks)) {
      checks.push(challenge("link-control-"+page,"Did payment links on page " + page + " retain attribution parameters after refusal?",
        "A payment link still had at least one of the three flow parameters.",
        "Only the link was inspected. A missing parameter does not establish that all attribution stopped.",
        at(decline,(p,i,o) => evidence(p,i,o,o.paymentLinks && o.taggedLinks !== null ? o.taggedLinks > 0 : null))));
    }
    for (const marker of ["queryMarker","fragmentMarker"] as const) {
      checks.push(challenge(marker+"-"+page,"Did the " + (marker === "queryMarker" ? "query" : "fragment") +
        " marker appear in the analytics page location on page " + page + "?",
        "The exact synthetic marker appeared in a decoded page-location field.",
        "This says nothing about all other parameters or other recipients.",
        at(["markers"],(p,i,o) => observed(p,i,o,r => ga(r) && r[marker]))));
    }
  }
  return checks.filter(c => c.planned && (!c.key.startsWith("attribution-") || c.tested || c.records.some(r => r.rows.length)));
}

export const PROMISES = {
  "analytics-consent": "Compare the stated consent condition with the initial settings, pre-choice page view and denied-state activity.",
  "dnt-metrics": "Compare DNT and default profiles. Check which tools the wording actually covers before attributing a request.",
  "telemetry-opt-out": "Check the saved telemetry preference independently from other channels. A remaining request may belong to a different service.",
  "gpc": "Compare a verified header and page signal with header only. The browser cannot determine sale or sharing.",
  "no-cookies": "Check the named cookie observations and any exceptions. The local journey looks for selected cookies only."
};

export function journeyFindings(file: Journey) {
  const records = file.profiles.flatMap((p,i) => p.visits.map((o,j) => ({
    profile: i + 1, variant:p.variant, round:p.round, role:o.role, page:o.page,
    path:"/profiles/"+i+"/visits/"+j, gaps:o.gaps, promises:o.promises,
    sameSite: o.requests.filter(r => r.sameSite && beacon(r) && response(r)).length,
    otherSite: o.requests.filter(r => !r.sameSite && beacon(r) && response(r)).length
  })));
  const controls = matrix(file);
  const checks = questions(file);
  const withGaps = records.filter(r => r.gaps.length > 0).length;
  const split = controls.flatMap(row => {
    if (row.variant !== "gpc" && row.variant !== "dnt") return [];
    const cell = (name: keyof typeof measures) => row.cells.find(c => c.key === name)!;
    const view = cell("pageView");
    const baseline = controls.find(r => r.page === row.page && r.variant === "default")?.cells.find(c => c.key === "pageView");
    if (!baseline?.yes || baseline.unknown) return [];
    if (view.unknown || view.yes || !view.tested) return [];
    return (["account","stripe"] as const).flatMap(key => {
      const c = cell(key);
      return c.yes ? [{page:row.page,variant:row.variant,channel:key,yes:c.yes,tested:c.tested}] : [];
    });
  });
  // Only make a direct comparison if both sides include every scheduled
  // visit. Missing, cached and failed responses cannot produce a clean zero.
  const differences = controls.flatMap(row => {
    const baseline = controls.find(r => r.page === row.page && r.variant === "default");
    if (!baseline || row === baseline || row.variant === "markers") return [];
    return row.cells.flatMap((cell,i) => {
      const prior = baseline.cells[i];
      if (cell.unknown || prior.unknown || cell.tested !== prior.tested || cell.yes === prior.yes) return [];
      return [{
        page:row.page, variant:row.variant, channel:cell.key,
        defaults:prior.yes, observed:cell.yes, profilesPerCondition:cell.tested,
        evidence:[...prior.records,...cell.records].map(r=>r.path)
      }];
    });
  });
  const lead = ["prior-id","reused-id","first-field","withdraw-analytics","withdraw-stripe"]
    .map(k => checks.find(c => c.yes && c.key === k)).find(Boolean);
  const change = differences.find(c => c.channel === "pageView") ?? differences[0];
  const first = controls.find(r => r.variant === "default" && r.page === 1)?.cells[0];
  const headline = lead ? lead.meaning + " Profiles with this observation · " + resultText(lead) + "." : split.length
    ? "A browser signal coincided with no observed GA4 page view and continuing traffic on another measured channel."
    : change ? differenceText(change)
    : withGaps ? "Some observations were incomplete. Review the gaps before interpreting the results."
    : first?.tested ? "Default visits to page 1 with a recognized analytics or ad response · " +
      resultText(first) + "." : "Compare the observed channels across the tested browser conditions.";
  return {
    schema:"sbl-journey-findings/1", headline, plannedVisits:records.length, profiles:file.profiles.length, withGaps,
    checks, controls, differences, split, records,
    limits:[
      "The unit is a fresh browser profile. Visits within a profile share state. They are not independent people.",
      "Redirects cannot establish contact with a recipient. Incomplete fields cannot establish absence.",
      "The table counts profiles with a 2xx response to a matching request. A missing match is limited to the measured windows and supported formats.",
      "A positive match cannot establish storage, forwarding, purpose or legal compliance. A browser may attach cookies automatically.",
      "Signals are simulated in desktop Chromium. Site behavior can vary by region, browser, timing and experiments. Repeat before attributing a difference."
    ]
  };
}

export type JourneyFindings = ReturnType<typeof journeyFindings>;

export function differenceText(row: {
  page: number; variant: Variant; channel: keyof typeof measures; defaults: number; observed: number; profilesPerCondition: number
}) {
  return "Page " + row.page + " · " + METRIC[row.channel] + " · " + row.defaults + "/" + row.profilesPerCondition +
    " default visits and " + row.observed + "/" + row.profilesPerCondition + " with " + CONDITION[row.variant] + ".";
}

export function journeyMarkdown(f: JourneyFindings) {
  const lines = ["# Local privacy investigation", "", f.headline, "",
    plural(f.plannedVisits, "planned visit") + " across " + plural(f.profiles, "profile") + ". " + plural(f.withGaps, "visit") + " with gaps.",
    "", "## Observations by page", "",
    "| Page | Condition | " + metricKeys.map(k => METRIC[k]).join(" | ") + " |",
    "| --- | --- | " + metricKeys.map(() => "---").join(" | ") + " |",
    ...f.controls.map(row => "| " + row.page + " | " + CONDITION[row.variant] + " | " +
      row.cells.map(resultText).join(" | ") + " |"), "",
    ...f.limits, ""];
  if (f.differences.length) {
    lines.push("## Differences from the default","",
      "Different counts are leads. The observations alone cannot identify the cause.","",
      ...f.differences.map(row => "- " + differenceText(row) + " " + row.evidence.join(" · ")),"");
  }
  lines.push("## Evidence for the table","");
  for (const row of f.controls) {
    lines.push("- Page " + row.page + " · " + CONDITION[row.variant] + " · " + row.cells[0].records.map(r=>r.path).join(" · "));
  }
  lines.push("");
  for (const c of f.checks) {
    lines.push("## " + c.question,"","Profiles with this observation · " + resultText(c) + ".",
      c.yes ? c.meaning : c.tested ? "No qualifying example in the evaluated profiles." : "The evidence could not answer this.",
      c.limit,"");
    for (const r of c.records) lines.push("- " + (r.result === null ? "Inconclusive" : r.result ? "Observed" : "Not observed") +
      " · " + [r.path,...r.rows].join(" · "));
    lines.push("");
  }
  if (f.records.some(r => r.gaps.length || r.promises.length)) lines.push("## Gaps and statements", "");
  for (const r of f.records) {
    if (r.gaps.length) lines.push("- " + r.path + " · " + r.gaps.join(", "));
    for (const q of r.promises) lines.push("- " + r.path + " · statement " + (q.index + 1) + " · " +
      (q.visible ? "visible" : q.found ? "in document text" : q.found === false ? "no text match" : "unknown") + ". " + PROMISES[q.kind]);
  }
  return lines.join("\n");
}

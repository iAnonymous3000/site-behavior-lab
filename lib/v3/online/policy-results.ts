import { isThirdParty } from "../../domain-utils";
import { adEvent, adScripts, analyticsScripts, flowMetric, flowRef, ROUTE } from "./flow-findings";
import type { Notice } from "./notice";
import { at, beacon, count, every, qualifying, ratio, repeated, viewed, type Metric, type Reference, type Sample } from "./observations";
import { references } from "./outcomes";
import type { Flow } from "./review";
import { usable } from "./schedule";

type Statement = Notice["statements"][number];
type Answer = {
  task: "Check the documents" | "Compare visits" | "Request records";
  signalLead?: { answer: string; refs: Reference[] };
  answer: string; observations: Reference[]; review: boolean; limit: string; next: string;
};
const compare = (answer: string, observations: Reference[], limit: string, next: string, review = false): Answer =>
  ({ task: "Compare visits", answer, observations, review, limit, next });
const records = (answer: string, limit: string, next: string, observations: Reference[] = []): Answer =>
  ({ task: "Request records", answer, observations, review: false, limit, next });

// Match the same candidate, page and order across BOTH directions.
// Keep request endpoints and attempted scripts out of the load metric.
// Even a 2xx for a known script cannot establish execution or purpose.
function dntTest(rows: Sample[], host: string): Answer {
  const scripts = (f: Flow) => isThirdParty(host, f.site) && adScripts.includes(f.route);
  const observations: Reference[] = [];
  const answers: string[] = [];
  let signalLead: Answer["signalLead"];
  for (const doc of ["entry", "related"] as const) {
    const dnt = at(rows, "dnt", doc);
    if (!dnt.length) continue;
    const regular = at(rows, "default", doc).filter(s => dnt.some(d => d.round === s.round && d.firstInProfile === s.firstInProfile));
    const baseline = flowMetric(regular, scripts);
    const signal = flowMetric(dnt, scripts);
    const events = flowMetric(dnt, f => isThirdParty(host, f.site) && adEvent(f));
    const same = (a: Flow, b: Flow) => a.route === b.route && a.site === b.site;
    const allHave = (f: Flow, metric: Metric) => every(metric) && metric.refs.every(r => r.flows!.some(row => same(f, row)));
    const controls = (baseline.refs[0]?.flows ?? []).filter(f => allHave(f, baseline));
    const stable = controls.find(f => allHave(f, signal));
    const clean = [...dnt, ...regular].every(s => s.usable && !s.visit!.incompleteNetwork && !s.visit!.detail!.review!.limited);
    const complete = clean && repeated(signal) && repeated(baseline) && regular.length === dnt.length &&
      dnt.some(s => s.round === 1) && dnt.some(s => s.round === 2);
    const matched = complete && stable;
    if (matched && !signalLead) {
      const target = doc === "entry" ? "the homepage" : "the second page";
      signalLead = {
        answer: "On " + target + ", the browser received a script response matching “" + ROUTE[matched.route] +
          "” on " + ratio(baseline) + " default visits and " + ratio(signal) + " visits with Do Not Track.",
        refs: [...baseline.refs, ...signal.refs].map(r => flowRef(r.sample, r.flows!.filter(row => same(matched, row))))
      };
    }
    const outcome = !complete ? "Comparison incomplete." :
      !baseline.yes ? "No positive default control. The promise remains untested." :
      matched ? "The same script pattern had a response under both conditions in every pair (" + ROUTE[matched.route] + "). Check its configuration." :
      controls.length && !signal.yes ? "The observed pattern is consistent with suppression in these visits." :
      "Variation across visits leaves the comparison open.";
    answers.push((doc === "entry" ? "Homepage" : "Second page") + " · Third-party ad tool script responses by default " + ratio(baseline) +
      ", with Do Not Track " + ratio(signal) + ". Separate conversion or remarketing request paths with Do Not Track " +
      ratio(events) + ". " + outcome);
    observations.push(...baseline.refs, ...signal.refs, ...events.refs);
  }
  return { ...compare(answers.join(" ") || "The Do Not Track comparison was not reached.", observations,
    "These are 2xx responses to selected main-frame script requests. The same pattern can serve different accounts or purposes. Neither an event request nor a script response proves execution.",
    "Verify the tools covered by this clause and their configuration. Repeat with Do Not Track set before navigation, checking both the first request and browser signal.", !!signalLead), signalLead };
}

function compareStatement({ kind, quote }: Statement, rows: Sample[], host: string): Answer {
  const entry = at(rows, "default", "entry");
  const fresh = entry.filter(s => s.firstInProfile);
  const gpc = at(rows, "gpc", "entry");
  const dnt = at(rows, "dnt", "entry");
  const analytics = (f: Flow) => analyticsScripts.includes(f.route);
  const ads = (f: Flow) => adScripts.includes(f.route);
  const cookie = (m: Metric, label: string) => compare(label + " · " + ratio(m) + ".", m.refs,
    "This checks the opening browser snapshot in fresh profiles. A stored cookie can have a different purpose. A request alone cannot prove a cookie was written.",
    "Check the cookie inventory, exemptions and first write in a clean profile before interacting.", !!m.yes);
  switch (kind) {
    case "dnt-ads": return dntTest(rows, host);
    case "no-third-party-cookies": return cookie(count(fresh, v => v.before ? v.before.thirdParty > 0 : null), "Third-party cookies on fresh homepage visits");
    case "no-cookies": return cookie(count(fresh, v => v.before ? v.before.cookies > 0 : null), "Cookies on fresh homepage visits");
    case "analytics-consent":
    case "consent-before-tracking": {
      if (/cookies/i.test(quote) && !/collect analytics/i.test(quote)) {
        if (!/analyt/i.test(quote)) return records("This sentence concerns cookies. A script response cannot test it.",
          "Cookie purpose cannot be assigned reliably from a name alone.", "Obtain the site's classified cookie list and exceptions.");
        return cookie(count(fresh, v => v.observed.before?.gaPresent ?? null), "_ga present on a fresh homepage visit");
      }
      const isAd = /advertising|marketing/i.test(quote);
      const collecting = /collect analytics/i.test(quote);
      const m = collecting ? qualifying(entry, (_, r) => viewed(r)) :
        flowMetric(entry, f => isAd ? ads(f) : /analytics/i.test(quote) ? analytics(f) : analytics(f) || ads(f));
      return compare((collecting ? "GA4 page views" : "Selected " + (isAd ? "ad" : "measurement") + " script responses") +
        " on default homepage visits without a choice · " + ratio(m) + ".", m.refs,
        "A script can be inactive or have multiple purposes. An event can omit identifiers. These observations cannot establish consent or a server's use of the data.",
        "Check scope, exceptions and the consent state configured at load time.", !!m.yes);
    }
    case "choice-stop": {
      const saved = rows.filter(r => r.mode === "analytics-off" && r.step.role === "reopened");
      const cookies = /analytics cookies[.!]$/i.test(quote);
      const m = cookies ? flowMetric(saved, f => f.setsAnalytics) : flowMetric(saved, analytics);
      const old = count(saved, v => v.observed.before?.gaPresent ?? null);
      return compare((cookies ? "_ga response headers" : "Selected analytics script responses") +
        " on reopening with a confirmed refusal · " + ratio(m) + ". _ga in the reopened browser · " + ratio(old) + ".",
        m.refs, "A cookie may predate refusal. A header can delete a cookie or be rejected. Check that this particular control covers the named purpose.",
        "Compare the effective group definitions, script configuration and cookie changes after reopening.", !cookies && !!m.yes);
    }
    case "dnt-metrics": {
      const cookies = /analytics cookies/i.test(quote);
      const m = cookies ? count(dnt.filter(s => s.firstInProfile), v => v.observed.before?.gaPresent ?? null) :
        qualifying(dnt, (_, r) => beacon(r));
      return compare((cookies ? "_ga present on fresh visits with DNT" : "Collection patterns with DNT") + " · " + ratio(m) + "." +
        (/(?:metrics|analytics) section/i.test(quote) ? " The statement refers to a specific section." : ""), m.refs,
        "Only the tools and purposes covered by this sentence are relevant. Unrelated traffic may continue.",
        "Match the named tools to these requests and review their settings before interpreting the pattern.");
    }
    case "telemetry-opt-out": {
      const other = rows.filter(r => r.mode === "telemetry-off" && r.step.role === "opt-out-reopened");
      return compare(other.length ? "Opt-out state on reopening · " + ratio(count(other, v => v.observed.before?.optOut ?? null)) +
        "." : "The separate telemetry opt-out was untested.", references(other),
        "Separate traffic can have a different purpose.", "Ask which endpoints honor this opt-out and whether it takes effect immediately.");
    }
    case "gpc-sale":
    case "honors-gpc": {
      const m = qualifying(gpc, (_, r) => beacon(r));
      return records("Collection patterns with GPC · " + ratio(m) + ". Whether the opt-out was honored remains open.",
        "A request can serve a permitted purpose. Browser traffic cannot establish sale, sharing or downstream restrictions.",
        "Request the GPC rules, recipient restrictions and a dated example of how the opt-out is applied.", m.refs);
    }
    case "no-selling-or-sharing": return records("The browser cannot establish whether data was sold or shared under a legal definition.",
      "A vendor may act under a service contract.", "Check the data use terms and recipient contracts in force on the study date.");
    case "retention": return records("Server retention is unknown.", "A browser expiration date measures a different lifetime.",
      "Request the retention schedule, deletion settings and audit record for this data category.");
    case "analytics-use":
    case "ad-use": {
      const adsClaim = kind === "ad-use";
      const m = adsClaim ? flowMetric(entry, f => adEvent(f) || ads(f)) : qualifying(entry, (_, r) => r.kind === "ga4");
      return { task: "Check the documents", answer: "The document describes this use. " +
        (adsClaim ? "Selected advertising routes" : "GA4 responses") + " on default homepage visits · " + ratio(m) + ".",
        observations: m.refs, review: false, limit: "A stated purpose does not explain every request. The described practice may apply only on some pages.",
        next: "Match the listed service, recipients and purposes to each route." };
    }
  }
}

export function policyResults(rows: Sample[], host: string) {
  return rows.filter(s => s.profile < 0).flatMap(sample => {
    const visit = sample.visit!;
    const text = visit.notice;
    const routed = visit.detail?.routedFrom && usable(visit) &&
      sample.reasons.every(r => ["redirect", "navigation", "missing-headers", "signal"].includes(r)) &&
      rows.some(r => r.profile >= 0 && r.usable && r.step.path === sample.step.path);
    if (!text || (!sample.usable && !routed) || text.truncated) return [];
    return text.statements.map((statement, i) => {
      const outcome = compareStatement(statement, rows, host);
      return {
        sample, ...statement, ...outcome,
        id: sample.id + "." + (i + 1), pointer: sample.path + "/notice/statements/" + i,
        context: visit.detail?.clauses.find(c => c.kind === statement.kind),
        date: visit.detail?.review?.date, identified: text.identified,
        answer: (routed ? "Read after a locale redirect. A separate trial reached this path directly. " : "") + outcome.answer
      };
    });
  });
}

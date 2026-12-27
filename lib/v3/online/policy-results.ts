import { cookieTest, fieldTest, choiceTest, type Interpretation } from "./passage-tests";
import { signalObserved } from "../journey/evidence";
import { isThirdParty } from "../../domain-utils";
import { adEvent, adScripts, analyticsScripts, flowMetric, flowRef, ROUTE } from "./flow-findings";
import type { Notice } from "./notice";
import { measurement } from "./collection";
import { at, collection, count, every, qualifying, ratio, repeated, type Metric, type Reference, type Sample } from "./observations";
import type { Flow } from "./review";
import { usable } from "./schedule";

const advertisingPixels = new Set(["google-ads", "bing-uet", "meta-pixel", "pinterest-tag", "reddit-pixel",
  "snap-pixel", "tiktok-pixel", "linkedin-insight", "x-adsct"]);

function adBeacons(rows: Sample[], outsideOnly: boolean) {
  const pixels = new Map(rows.flatMap(({ visit }) => visit
    ? [[visit, new Set(visit.beacons.filter(b => advertisingPixels.has(b.format)).map(b => b.position))] as const]
    : []));
  return qualifying(rows, (v, r) => r.kind === "other-beacon" && r.owner !== "frame" && (!outsideOnly || !r.sameSite) &&
    !!pixels.get(v)?.has(r.position), true);
}

type Statement = Notice["statements"][number];
type Tests = [label: string, metric: Metric][];
type Answer = {
  tests: Tests;
  interpretation?: Interpretation;
  task: "Check the documents" | "Compare visits" | "Request records";
  signalLead?: { answer: string; refs: Reference[] };
  answer: string; observations: Reference[]; review: boolean; limit: string; next: string;
};
const evidence = (tests: Tests) => ({ tests, observations: tests.flatMap(([, m]) => m.refs) });
const compare = (answer: string, tests: Tests, limit: string, next: string, review = false): Answer =>
  ({ task: "Compare visits", answer, ...evidence(tests), review, limit, next });
const records = (answer: string, limit: string, next: string, tests: Tests = []): Answer =>
  ({ task: "Request records", answer, ...evidence(tests), review: false, limit, next });

// Match the same candidate, page and order across BOTH directions.
// Keep request endpoints and attempted scripts out of the load metric.
// Even a 2xx for a known script cannot establish execution or purpose.
export function adSignalTest(rows: Sample[], host: string, mode: "gpc" | "dnt"): Answer {
  const name = mode === "gpc" ? "Global Privacy Control" : "Do Not Track";
  const scripts = (f: Flow) => !f.via && isThirdParty(host, f.site) && adScripts.includes(f.route);
  const tests: Tests = [];
  const answers: string[] = [];
  let signalLead: Answer["signalLead"];
  for (const doc of ["entry", "related"] as const) {
    const signaled = at(rows, mode, doc).filter(s => !s.diagnostic);
    if (!signaled.length) continue;
    const regular = at(rows, "default", doc).filter(s => !s.diagnostic &&
      signaled.some(d => d.round === s.round && d.firstInProfile === s.firstInProfile && d.step.path === s.step.path));
    const baseline = flowMetric(regular, scripts);
    const signal = flowMetric(signaled, scripts);
    const events = flowMetric(signaled, f => !f.via && isThirdParty(host, f.site) && adEvent(f));
    const same = (a: Flow, b: Flow) => a.route === b.route && a.site === b.site;
    const allHave = (f: Flow, metric: Metric) => every(metric) && metric.refs.every(r => r.flows!.some(row => same(f, row)));
    const controls = (baseline.refs[0]?.flows ?? []).filter(f => allHave(f, baseline));
    const stable = controls.find(f => allHave(f, signal));
    const clean = [...signaled, ...regular].every(s => s.usable && !!s.visit &&
      signalObserved(s.mode, s.visit.observed) && !s.visit.incompleteNetwork && !s.visit.detail?.review?.limited &&
      !s.visit.detail?.review?.incompleteRoutes);
    const complete = clean && repeated(signal) && repeated(baseline) && regular.length === signaled.length &&
      signaled.some(s => s.round === 1) && signaled.some(s => s.round === 2);
    const matched = complete && stable;
    if (matched && !signalLead) {
      const target = doc === "entry" ? "the homepage" : "the second page";
      signalLead = {
        answer: "On " + target + ", the browser received a script response matching “" + ROUTE[matched.route] +
          "” on " + ratio(baseline) + " default visits and " + ratio(signal) + " visits with " + name + ".",
        refs: [...baseline.refs, ...signal.refs].map(r => flowRef(r.sample, r.flows!.filter(row => same(matched, row))))
      };
    }
    const outcome = !complete ? "Comparison incomplete." :
      !baseline.yes ? "No positive default control. The promise remains untested." :
      matched ? "The same script pattern had a response under both conditions in every pair (" + ROUTE[matched.route] + "). Check its configuration." :
      controls.length && !signal.yes && events.yes
        ? "The selected ad scripts had no response with the signal, but conversion or remarketing requests still received responses." :
      controls.length && !signal.yes ? "The observed pattern is consistent with suppression in these visits." :
      "Variation across visits leaves the comparison open.";
    answers.push((doc === "entry" ? "Homepage" : "Second page") + " · Third-party ad tool script responses by default " + ratio(baseline) +
      ", with " + name + " " + ratio(signal) + ". Separate conversion or remarketing request paths with " + name + " " +
      ratio(events) + ". " + outcome);
    tests.push(["Third-party ad script · default · " + doc, baseline], ["Third-party ad script · " + name + " · " + doc, signal],
      ["Ad event path · " + name + " · " + doc, events]);
  }
  return { ...compare(answers.join(" ") || "The " + name + " comparison was not reached.", tests,
    "These are 2xx responses to selected main-frame script requests. The same pattern can serve different accounts or purposes. Neither an event request nor a script response proves execution.",
    "Verify the tools covered by this clause and their configuration. Repeat with " + name + " set before navigation, checking both the first request and browser signal.", !!signalLead), signalLead };
}

export function managerTest(rows: Sample[], denied = false) {
  const entry = at(rows, "default", "entry");
  const manager = flowMetric(entry, f => !f.via && f.route === "tag-manager");
  const ga = qualifying(entry, (_, r) => r.kind === "ga4");
  return compare("Successful Tag Manager container responses on the homepage · " + ratio(manager) +
    ". Separately, GA4 responses in any context · " + ratio(ga) + ".",
    [["Tag Manager container", manager], ["GA4 responses", ga]],
    "A shared script host or an Analytics tag alone cannot establish a container load. A container response cannot identify which tags executed.",
    "Review the container version, active triggers and the pages covered by the statement.",
    denied && repeated(manager) && every(manager));
}

function compareStatement({ kind, quote }: Statement, rows: Sample[], host: string): Answer {
  const entry = at(rows, "default", "entry");
  const fresh = entry.filter(s => s.firstInProfile);
  const gpc = at(rows, "gpc", "entry");
  const dnt = at(rows, "dnt", "entry");
  const analytics = (f: Flow) => !f.via && analyticsScripts.includes(f.route);
  const ads = (f: Flow) => !f.via && adScripts.includes(f.route);
  const cookie = (m: Metric, label: string) => compare(label + " · " + ratio(m) + ".", [[label, m]],
    "This checks the opening browser snapshot in fresh profiles. A stored cookie can have a different purpose. A request alone cannot prove a cookie was written.",
    "Check the cookie inventory, exemptions and first write in a clean profile before interacting.", !!m.yes);
  switch (kind) {
    case "ga-expiry": return cookieTest(rows, Number(/\b(\d+) days/i.exec(quote)![1]));
    case "ga-field": return fieldTest(rows, /title/i.test(quote) ? "page-title" : "page-location");
    case "ga-refusal":
    case "ga-consent": return choiceTest(rows, /page views/i.test(quote), kind === "ga-refusal");
    case "identity-use": return records("The identity of a visitor cannot be inferred from these browser records.",
      "A browser identifier or a field name cannot establish how the recipient links data to a person.",
      "Request the linkage rules, access records and the configuration in effect on the study date.");
    case "dnt-ads": return adSignalTest(rows, host, "dnt");
    case "gpc-ads": return adSignalTest(rows, host, "gpc");
    case "tag-manager-use":
    case "no-tag-manager": return managerTest(rows, kind === "no-tag-manager");
    case "dnt-unsupported": {
      const a = collection(entry), b = collection(dnt);
      return compare("Visits with a recognized collection response by default · " + ratio(a) +
        ". With Do Not Track · " + ratio(b) + ".", [["Default", a], ["Do Not Track", b]],
        "Variation between visits cannot establish how a server handles this signal. Global Privacy Control is a separate setting.",
        "Check the delivered headers and the server rules for each signal.");
    }
    case "no-google-analytics": {
      const ga = qualifying(entry, (_, r) => r.kind === "ga4" && r.owner !== "frame", true);
      const embedded = qualifying(entry, (_, r) => r.kind === "ga4" && r.owner === "frame");
      const tags = flowMetric(entry, f => !f.via && f.route === "google-analytics-tag");
      return compare("Default homepage visits with a GA4 response outside embedded frames · " + ratio(ga) +
        ". Embedded-frame GA4 responses · " + ratio(embedded) + ". Google tag responses with an Analytics ID · " + ratio(tags) + ".", [["GA4 responses outside frames", ga], ["Embedded-frame GA4", embedded], ["Analytics tag responses", tags]],
        "An uncertain sender cannot establish which page or worker used the service. An embedded frame can belong to another publisher. The service can be proxied. A tag response does not demonstrate use of the service. Tag Manager alone is not an Analytics match.",
        "Check the request destination, whether events reach a live Analytics property and which site the statement covers.",
        repeated(ga) && every(ga));
    }
    case "no-ad-tools": {
      const scripts = flowMetric(entry, f => isThirdParty(host, f.site) && ads(f));
      const pixels = adBeacons(entry, true);
      const events = flowMetric(entry, f => !f.via && isThirdParty(host, f.site) && adEvent(f));
      return compare("On default homepage visits, third-party ad script responses · " + ratio(scripts) +
        ". Separate ad event paths · " + ratio(events) + ". Decoded third-party ad pixel responses outside embedded frames · " +
        ratio(pixels) + ".", [["Third-party ad scripts", scripts], ["Third-party ad event paths", events], ["Ad pixels", pixels]],
        "A script can serve multiple purposes. A response cannot establish that an ad appeared or that the site used information for targeting.",
        "Check the configuration and whether the clause covers the responding tool.", !!(events.yes || pixels.yes || scripts.yes));
    }
    case "government-analytics": {
      const dap = flowMetric(entry, f => !f.via && f.route === "federal-analytics");
      const analytics = qualifying(entry, (_, r) => r.kind === "ga4");
      return compare("Default homepage visits with a federal analytics script filename · " + ratio(dap) +
        ". GA4 responses across those visits · " + ratio(analytics) + ".", [["Federal analytics filename", dap], ["GA4 responses", analytics]],
        "A filename can be copied. Analytics events can belong to a different program or a separate agency property.",
        "Trace the specific calling script. Request the agency analytics configuration and approved list of properties.");
    }
    case "no-analytics-sharing": {
      const m = collection(entry, "all", host);
      return records("Recognized analytics or ad responses from outside sites on default homepage visits · " + ratio(m) + ".",
        "The request may be unrelated to the clause. The roles of service providers and any server-to-server transfers are unknown.",
        "Request data-flow documentation, processor terms and the destination-specific field list.", [["Outside analytics or ad responses", m]]);
    }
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
      const tests: Tests = [];
      if (!collecting) tests.push([isAd ? "Advertising scripts" : "Measurement scripts",
        flowMetric(entry, f => isAd ? ads(f) : /analytics/i.test(quote) ? analytics(f) : analytics(f) || ads(f))]);
      if (!isAd || /analytics/i.test(quote)) {
        tests.push(["GA4 responses", qualifying(entry, (_, r) => r.kind === "ga4" && r.owner !== "frame", true)],
          ["Measurement routes", flowMetric(entry, f => !f.via && measurement(f))]);
      }
      if (isAd || /track/i.test(quote)) {
        tests.push(["Ad pixels", adBeacons(entry, false)], ["Conversion or remarketing", flowMetric(entry, f => !f.via && adEvent(f))]);
      }
      return compare("On default homepage visits without a choice · " + tests.map(([label, m]) => label + " " + ratio(m)).join(". ") + ".",
        tests,
        "A script can be inactive or have multiple purposes. An event can omit identifiers. These observations cannot establish consent or a server's use of the data.",
        "Check scope, exceptions and the consent state configured at load time.", tests.some(([, m]) => !!m.yes));
    }
    case "choice-stop": {
      const saved = rows.filter(r => r.mode === "analytics-off" && r.step.role === "reopened");
      const cookies = /analytics cookies[.!]$/i.test(quote);
      const m = cookies ? flowMetric(saved, f => !f.via && f.setsAnalytics) : flowMetric(saved, analytics);
      const old = count(saved, v => v.observed.before?.gaPresent ?? null);
      const ga = /google analytics/i.test(quote) && !cookies
        ? qualifying(saved, (_, r) => r.kind === "ga4" && r.owner !== "frame", true) : null;
      const tests: Tests = [[cookies ? "_ga response headers" : "Analytics scripts", m], ["_ga on reopening", old]];
      if (ga) tests.push(["GA4 responses outside frames", ga]);
      // "Use" is broader than sending events. Show both time windows,
      // without treating event traffic as proof of how it was used.
      if (ga && /use google analytics/i.test(quote)) {
        const events = choiceTest(rows, /page views/i.test(quote), true);
        const reading = events.interpretation;
        return {
          ...events, ...evidence([...events.tests, ...tests]),
          answer: events.answer + " On reopening, GA4 responses outside embedded frames · " + ratio(ga) +
            ". Selected analytics script responses · " + ratio(m) + ". _ga in the reopened browser · " + ratio(old) + ".",
          interpretation: { ...reading, status: reading.basis ? "observed" : reading.status === "not-tested" ? "not-tested" : "inconclusive",
            assumption: "An event can be relevant to the stated use. Its purpose and the category this setting covers require separate verification." }
        };
      }
      return compare((cookies ? "_ga response headers" : "Selected analytics script responses") +
        " on reopening with a confirmed refusal · " + ratio(m) + ". _ga in the reopened browser · " + ratio(old) + "." +
        (ga ? " GA4 responses outside embedded frames · " + ratio(ga) + "." : ""),
        tests,
        "A cookie may predate refusal. A header can delete a cookie or be rejected. Check that this particular control covers the named purpose.",
        "Compare the effective group definitions, script configuration and cookie changes after reopening.", !cookies && !!(m.yes || ga?.yes));
    }
    case "dnt-metrics": {
      const cookies = /analytics cookies/i.test(quote);
      const m = cookies ? count(dnt.filter(s => s.firstInProfile), v => v.observed.before?.gaPresent ?? null) :
        collection(dnt);
      return compare((cookies ? "_ga present on fresh visits with DNT" : "Collection patterns with DNT") + " · " + ratio(m) + "." +
        (/(?:metrics|analytics) section/i.test(quote) ? " The statement refers to a specific section." : ""), [[cookies ? "_ga present with DNT" : "Collection with DNT", m]],
        "Only the tools and purposes covered by this sentence are relevant. Unrelated traffic may continue.",
        "Match the named tools to these requests and review their settings before interpreting the pattern.", cookies && !!m.yes);
    }
    case "telemetry-opt-out": {
      const other = rows.filter(r => r.mode === "telemetry-off" && r.step.role === "opt-out-reopened");
      const saved = count(other, v => v.observed.before?.optOut ?? null);
      return compare(other.length ? "Opt-out state on reopening · " + ratio(saved) +
        "." : "The separate telemetry opt-out was untested.", [["Opt-out on reopening", saved]],
        "Separate traffic can have a different purpose.", "Ask which endpoints honor this opt-out and whether it takes effect immediately.");
    }
    case "gpc-sale":
    case "honors-gpc": {
      const m = collection(gpc);
      return records("Collection patterns with GPC · " + ratio(m) + ". Whether the opt-out was honored remains open.",
        "A request can serve a permitted purpose. Browser traffic cannot establish sale, sharing or downstream restrictions.",
        "Request the GPC rules, recipient restrictions and a dated example of how the opt-out is applied.", [["Collection with GPC", m]]);
    }
    case "no-selling-or-sharing": return records("The browser cannot establish whether data was sold or shared under a legal definition.",
      "A vendor may act under a service contract.", "Check the data use terms and recipient contracts in force on the study date.");
    case "retention": return records("Server retention is unknown.", "A browser expiration date measures a different lifetime.",
      "Request the retention schedule, deletion settings and audit record for this data category.");
    case "google-analytics-use":
    case "analytics-use":
    case "ad-use": {
      const adsClaim = kind === "ad-use";
      const m = adsClaim ? flowMetric(entry, f => !f.via && (adEvent(f) || ads(f))) : qualifying(entry, (_, r) => r.kind === "ga4");
      const tests: Tests = [[adsClaim ? "Selected advertising routes" : "GA4 responses", m]];
      if (!adsClaim && /google analytics/i.test(quote)) {
        tests.push(["Google tag with an Analytics ID", flowMetric(entry, f => !f.via && f.route === "google-analytics-tag")]);
      }
      if (!adsClaim && entry.some(s => s.visit?.detail?.review?.contexts !== undefined)) {
        tests.push(["Matomo, Plausible or Umami compatible event responses", flowMetric(entry, measurement, true)]);
      }
      return { task: "Check the documents", answer: "The document describes this use. " +
        tests.map(([label, value]) => label + " on default homepage visits · " + ratio(value) + ".").join(" "),
        ...evidence(tests), review: false, limit: "A stated purpose does not explain every request. The described practice may apply only on some pages.",
        next: "Match the listed service, recipients and purposes to each route." };
    }
  }
}

// Confirm only the path. A direct trial cannot establish who made a
// statement, or whether an unverified page was the site's notice.
export function localeContext(sample: Sample, rows: Sample[]) {
  const visit = sample.visit;
  return visit?.detail?.routedFrom && usable(visit) &&
    sample.reasons.every(r => ["redirect", "navigation", "missing-headers", "signal"].includes(r)) &&
    rows.some(r => r.profile >= 0 && r.usable && r.step.path === sample.step.path)
    ? "Read after a locale redirect. A separate trial reached this path directly. " : "";
}

export function policyResults(rows: Sample[], host: string) {
  return rows.filter(s => s.profile < 0).flatMap(sample => {
    const visit = sample.visit!;
    const text = visit.notice;
    const routed = localeContext(sample, rows);
    if (!text?.identified || (!sample.usable && !routed) || text.truncated) return [];
    return text.statements.map((statement, i) => {
      const outcome = compareStatement(statement, rows, host);
      return {
        sample, ...statement, ...outcome,
        id: sample.id + "." + (i + 1), pointer: sample.path + "/notice/statements/" + i,
        context: visit.detail?.clauses.find(c => c.kind === statement.kind),
        date: visit.detail?.review?.date, identified: text.identified,
        answer: routed + outcome.answer
      };
    });
  });
}

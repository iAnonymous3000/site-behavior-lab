import { publicService, publicServiceFindings } from "./public-service";
import { plural } from "../../text-format";
import { signalCoverage } from "./signal-coverage";
import { networkSummary, pageConflict } from "./location";
import { readbackMatches } from "./consent";
import { channelCounts, channels, timeline } from "./activity";
import { isThirdParty, partyKey } from "../../domain-utils";
import { domainSource } from "../domain-sources";
import { federalRegistration } from "../federal-registry";
import { lookupEntityV3 } from "../entity-catalog";
import { response } from "../journey/findings";
import type { Variant } from "../journey/plan";
import type { Bundle } from "./evidence";
import { embeddedRefusal, partialBeaconFields, type Case, type Visit } from "./record";
import { chooseControls, usable } from "./schedule";
import { ONLINE_VERSION } from "./protocol";
import { disclosures } from "./disclosures";
import { adScripts, analyticsScripts, flowFindings, flowMetric } from "./flow-findings";
import { collectionEvidence } from "./collection";
import { coverage as studyCoverage, pageName } from "./coverage";
import { attributionFindings } from "./attribution";
import { adChanges, documentCookies, lifetimes, paymentFindings, references as refs, visitorFinding, type Finding } from "./outcomes";
import {
  CHOICE_SCOPE, shown, afterScroll, at, collection, comparison, complete, condition, count, every, field, oldIdentifier, qualifying,
  domainChange, primaryDomains, ratio, repeated, samples, STOP, viewed, type Comparison, type Metric, type Reference, type Sample
} from "./observations";

const combined = (...items: Metric[]) => items.flatMap(m => m.refs);
const unique = (s: string[]) => [...new Set(s)];
const destinations = (r: Metric) => unique(r.refs.filter(ref => ref.sample.usable)
  .flatMap(ref => [...ref.matches.filter(response).map(row => row.destination), ...(ref.flows ?? []).map(f => f.site)]));

function inTrials(m: Metric, noun = "trials") {
  const unknown = m.planned - m.tested;
  const label = m.tested === 1 ? noun.replace(/s$/, "") : noun;
  return unknown
    ? `${m.yes} of ${m.tested} conclusive ${label} (${unknown} inconclusive)`
    : ratio(m) + " " + label;
}

// A request decoding gap can disqualify the pair without erasing the
// preference snapshots. Never feed these direct observations into a test
// for traffic suppression. Keep incomplete or conflicting states unknown.
function refusalReadings(fresh: Sample[], returns: Sample[]) {
  const readable = (v: Visit) => usable(v) && !v.observed.gaps.some(g =>
    g === "control" || g === "confirmation" || g === "redirect");
  const negative = (v: Visit) => v.readback === v.afterChoice &&
    readbackMatches("analytics-off", v.observed.after, v.afterChoice);
  const confirmed = (v: Visit) => v.observed.confirmed !== null && negative(v);
  const saved = (v: Visit) => v.beforeChoice === v.afterChoice &&
    readbackMatches("analytics-off", v.observed.before, v.beforeChoice) && negative(v);
  const confirmations = fresh.filter(s => s.visit && readable(s.visit) && confirmed(s.visit));
  const observed = returns.filter(s => s.visit && readable(s.visit) && saved(s.visit) &&
    confirmations.some(a => a.profile === s.profile && a.visit!.afterChoice === s.visit!.beforeChoice));
  const reversed = returns.filter(s => {
    const v = s.visit;
    const decision = confirmations.find(a => a.profile === s.profile)?.visit;
    return v && readable(v) && decision?.afterChoice && v.observed.gaps.includes("persistence") &&
      (v.observed.before?.analytics === true && decision.afterChoice === v.beforeChoice ||
       v.observed.after?.analytics === true && decision.afterChoice === v.afterChoice);
  });
  const eligible = count(returns, saved);
  const direct = observed.length
    ? "Refusal observed on " + observed.length + " of " + returns.length + " planned returns"
    : "No saved refusal verified";
  const comparison = !eligible.tested ? "Comparison inconclusive · 0 eligible of " + returns.length + " planned returns"
    : eligible.tested + " of " + returns.length + " returns eligible" +
      (eligible.tested < returns.length ? " · " + (returns.length - eligible.tested) + " inconclusive" : "");
  const summary = (confirmations.length ? "Refusal confirmed in " + confirmations.length + " of " + fresh.length + " planned trials"
    : "No refusal confirmed") + ". " + direct + ". " + comparison;
  return { summary, confirmations, reversed, confirmed: count(fresh, confirmed), saved: eligible };
}

function controlSummary(file: Case, rows: Sample[]) {
  const { settings, optOut } = chooseControls(file.discovery);
  const form = settings?.visit.control === "radio";
  const label = form ? "Analytics off" : "Reject all";
  const fresh = rows.filter(s => s.mode === "analytics-off" && s.step.role === "settings");
  const reopen = rows.filter(s => s.mode === "analytics-off" && s.step.role === "reopened");
  const readings = refusalReadings(fresh, reopen);
  const { confirmed, saved, reversed } = readings;
  const old = count(fresh, v => {
    if (oldIdentifier(v).length) return true;
    const later = v.observed.requests.filter(r => afterScroll(v, r) && r.events.includes("scroll"));
    return !v.observed.before?.ga || !later.length || later.some(r => !response(r) || !r.wire ||
      r.wire.refused === null || !r.client || !r.gcs || r.wire.gaPresent && !r.wire.ga) ? null : false;
  }, oldIdentifier);
  const after = collection(fresh, "confirmed");
  const open = collection(fresh, "scroll");
  const reopened = collection(reopen);
  const subsequent = collection(rows.filter(s => s.mode === "analytics-off" && s.step.role === "page"));
  const pre = collection(fresh, "before");
  const exposed = qualifying(fresh, (v, r) => r.firstField === "analytics-no" && field(v, r));
  const preview = qualifying(rows.filter(s => s.mode === "preview"), (v, r) => r.firstField === "analytics-no" && field(v, r));
  const alternate = qualifying(rows.filter(s => ["preference-off", "both-off"].includes(s.mode) && s.step.role === "settings"),
    (v, r) => r.firstField === "preference-no" && field(v, r));
  const untouched = qualifying(rows.filter(s => s.mode === "untouched"), (_, r) => r.events.includes("form_start"));
  const observed = fresh.filter(s => s.visit?.observed.choice !== null && s.visit);
  const explanation = !file.intent.choices ? "The operator chose observation only."
    : !file.origin.startsWith("https:") ? "Privacy actions require a verified HTTPS page."
      : !settings ? "No unambiguous, supported negative control was found on the inspected pages."
        : !fresh.length ? "The choice trials were not reached."
          : observed.length + " of " + fresh.length + " fresh trials attempted “" + label + "”.";
  const groupResult = fresh.some(s => s.visit?.readback === "onetrust");
  const missing = [...fresh, ...reopen].filter(s => !s.usable).map(s => s.id + " (" + s.reasons.join(", ") + ")");
  const summary = !fresh.length ? explanation : explanation + " " + readings.summary + "." +
    (missing.length ? " Excluded from comparison · " + missing.join(", ") + "." : "") +
    (reversed.length ? " On " + reversed.length + " reopening" + (reversed.length === 1 ? "" : "s") +
      ", the same choice source showed Analytics on after a confirmed refusal. These visits are excluded from traffic comparisons." : "") +
    (groupResult ? " The choice cookie showed all reported groups except C0001 off. The group numbers alone do not identify Analytics." : "");
  const notes: Finding[] = [{
    key: "choice", question: "Could the refusal be saved and read back?", answer: summary,
    limit: "A click or a hidden banner alone cannot establish that a refusal took effect. Unsupported controls, private areas and ambiguous choices are left alone.",
    refs: fresh.length ? combined(confirmed, saved) : refs(rows.filter(s => s.profile < 0))
  }];
  if (fresh.length) {
    notes.push({
      key: "post", question: "Did collection continue after the choice?",
      answer: "Recognized requests with a successful response before the action · " + ratio(pre) +
        ". From confirmation to the end of the visit · " + ratio(after) +
        ". During the scroll check at least six seconds after confirmation · " + ratio(open) +
        ". In a new document with the choice saved · " + ratio(reopened) + "." +
        (subsequent.planned ? " On later sampled pages with the refusal saved · " + ratio(subsequent) + "." : "") +
        (open.yes ? " The still-open page contacted " + shown(destinations(open)) + " during the later window." : ""),
      limit: "A background task can coincide with scrolling. A zero applies only to this window and these request formats.",
      refs: combined(pre, after, reopened, subsequent)
    });
    if (old.yes) notes.push({
      key: "identifier", question: "Did the browser still send the old cookie after refusal?",
      answer: "In " + ratio(old) + " profiles, the browser sent the earlier _ga cookie during the scroll check at least six seconds after confirmation. " +
        "The same request carried the refusal and used a new event client ID. Matching destinations included " + shown(destinations(old)) + ".",
      limit: "The old ID matched both the opening page view and its Cookie header. Browsers can attach cookies automatically. Server-side linking or forwarding is unknown.",
      refs: old.refs
    });
    if (form) {
      notes.push({
        key: "first-field", question: "Did the first control reveal a choice before Save?",
        summary: exposed.yes ? "A form-start event named the Analytics refusal field before Save · " + ratio(exposed) + "." : undefined,
        answer: "A GA4 form_start identified the Analytics refusal field before Save · " + ratio(exposed) +
          ". In the no-save trial · " + ratio(preview) + ". A form start on the untouched control · " + ratio(untouched) + "." +
          (alternate.planned ? " When Preference came first, its refusal field was named · " + ratio(alternate) + "." : ""),
        limit: "This checks the first field and the response time before Save. The event does not establish a completed decision.",
        refs: combined(exposed, preview, alternate, untouched)
      });
      const selection = count(fresh, v => v.observed.before?.analyticsSelected ?? null);
      const ads = count(fresh, v => {
        const m = v.observed.before?.mode;
        return m && m.ads !== null && m.adData !== null && m.personalization !== null ?
          m.ads && m.adData && m.personalization : null;
      });
      notes.push({
        key: "defaults", question: "What was already enabled on the form?",
        answer: "Analytics preselected on first arrival · " + ratio(selection) + ". All three advertising-related tag commands granted · " + ratio(ads) + ".",
        limit: "Tag commands are page-side declarations. They cannot establish that advertising data was transmitted or used.", refs: selection.refs
      });
    }
    notes.push(...adChanges(file, rows), ...documentCookies(file, rows));
    const withdrawals = rows.filter(s => s.mode === "withdraw");
    if (withdrawals.length) {
      const first = collection(withdrawals.filter(s => s.step.role === "prior"));
      const back = collection(withdrawals.filter(s => s.step.role === "page" || (s.step.role === "reopened" && s.step.document === "entry")));
      const prior = withdrawals[0].visit?.observed.after?.ga;
      const onReturn = withdrawals.find(s => s.step.role === "reopened");
      const persisted = prior && onReturn?.usable && onReturn.visit?.observed.before?.ga === prior;
      notes.push({
        key: "withdrawal", question: "What happened after an earlier visit in the same profile?",
        answer: "Collection on the prior page · " + ratio(first) + ". On subsequent content pages after the refusal · " + ratio(back) + "." +
          (persisted ? " The earlier _ga value remained in storage on reopening." : ""),
        limit: "One signed-out profile is a diagnostic. Storage and transmission are separate checks.",
        refs: [...refs(withdrawals), ...combined(first, back)]
      });
    }
  }
  if (optOut && rows.some(s => s.mode === "telemetry-off")) {
    const others = rows.filter(s => s.mode === "telemetry-off");
    const state = count(others.filter(s => s.step.role === "opt-out-reopened"), v => v.observed.before?.optOut ?? null);
    const continued = collection(others.filter(s => s.step.role === "page"));
    notes.push({
      key: "telemetry", question: "Did a separate telemetry opt-out change other measurement?",
      answer: "Opt-out cookie on reopening · " + ratio(state) + ". Recognized collection on later content pages · " + ratio(continued) + ".",
      limit: "A first-party opt-out can have a narrower scope than advertising or third-party analytics.",
      refs: [...refs(others), ...continued.refs]
    });
  }
  return { notes, readings, confirmed, pre, after, open, reopened, subsequent, saved, old, exposed, form, settings };
}

// A complete split can occur without a signal effect. This illustration
// conditions on the total successes. Fixed, ordered trials do not supply a
// randomization distribution, and channels are selected after observation.
function splitLimit(control: Metric, conditions: Metric[]) {
  const split = control.planned === 2 && complete(control) &&
    conditions.some(m => m.planned === 2 && complete(m) &&
      ((control.yes === 2 && !m.yes) || (m.yes === 2 && !control.yes)));
  return split
    ? " Even a 2/2 versus 0/2 split can happen by chance. If two hits were placed uniformly among four visits, 2 of 6 placements would put both under one setting. With fixed order and many checks, this gives no probability for this site."
    : "";
}

/** The two primary rounds reverse page and condition order. Count within
 * those rounds only. Never pool the extra diagnostic pair, replace a
 * missing visit or borrow a spread from another day, build, page or site. */
function variationNote(site: string, doc: "entry" | "related", trials: Comparison[]): Finding {
  const primary = trials.filter(r => ["default", "gpc", "dnt"].includes(r.mode));
  const counts = primary.map(({ mode, group }) => {
    const [a, b] = primaryDomains(site, group);
    return { mode, values: [a?.size ?? null, b?.size ?? null],
      change: a && b ? domainChange(a, b, "Round 1", "Round 2") : null };
  });
  const [first, second] = counts.find(row => row.mode === "default")?.values ?? [null, null];
  const describe = ({ mode, values, change }: typeof counts[number]) => {
    const label = CONDITION_NAME[mode as keyof typeof CONDITION_NAME];
    const [a, b] = values;
    const observed = label + " · " + values.map(v => v ?? "unknown").join(" then ");
    if (a === null || b === null) return observed + " (spread unknown)";
    const spread = " (spread " + Math.abs(a - b) + ")";
    const differences = mode === "default" || first === null || second === null ? "" :
      ", differences from default " + [a - first, b - second].map(d => d > 0 ? "+" + d : String(d)).join(" and ");
    return observed + spread + differences + (change ? ". " + change : "");
  };
  return {
    key: "variation-" + doc,
    question: "How much did the " + (doc === "entry" ? "homepage" : "second page") + " vary under the same setting?",
    answer: "Distinct third-party domains with a 2xx response, in round order. " + counts.map(describe).join(". ") + ".",
    limit: "Spread is the gap between two observed counts. It cannot establish a normal range or a signal effect. Page order, timing and cache hits can change the result. The same organization may own several domains.",
    // A discovery-triggered third pair can be in the main matrix. It
    // contributed to neither of these two counts.
    refs: refs(primary.flatMap(r => r.group.filter(s => s.round <= 2 && !s.diagnostic)))
  };
}

function signalNotes(matrix: Comparison[], site: string) {
  const notes: Finding[] = [];
  for (const doc of ["entry", "related"] as const) {
    const find = (mode: Variant) => matrix.find(r => r.mode === mode && r.document === doc);
    const baseline = find("default");
    if (!baseline) continue;
    const checks = (["gpc", "dnt", "gpc-header", "dnt-header"] as const).map(find)
      .filter((r): r is Comparison => !!r);
    const trials = [baseline, ...checks];
    const successes = trials.map(r => r.metrics.collection);
    const ordered = checks.length >= 2 && repeated(successes[0]) && checks.slice(0, 2).every(r => repeated(r.metrics.collection));
    const both = ordered && every(successes[0]) &&
      checks.slice(0, 2).every(r => !r.metrics.collection.yes);
    const diagnostic = both && checks.length === 4 && checks.slice(2).every(r => every(r.metrics.collection));
    const prefix = both ? "Recognized analytics or ad responses appeared on every default visit and in neither paired-signal condition. " :
      !ordered ? "Some repeated comparisons are inconclusive. " : "";
    notes.push({
      key: "signals-" + doc, question: "What changed with privacy signals on the " + (doc === "entry" ? "homepage" : "second page") + "?",
      answer: prefix + trials.map(r => CONDITION_NAME[r.mode as keyof typeof CONDITION_NAME] + " · " + ratio(r.metrics.collection)).join(". ") +
        "." + (diagnostic ? " Collection returned in both header-only checks." : ""),
      limit: "GPC and DNT are simulated as both a browser property and an HTTP header. Header-only tests are separate diagnostics. Different responses alone cannot establish why the site changed." +
        splitLimit(successes[0], successes.slice(1)),
      refs: combined(...successes)
    });
    notes.push(variationNote(site, doc, trials));
  }
  return notes;
}
const CONDITION_NAME = { default: "Default", gpc: "GPC", dnt: "DNT", "gpc-header": "GPC header alone", "dnt-header": "DNT header alone" };

/** Describe changes for one request family at one destination at a time.
 * An unrelated second beacon can otherwise hide the entire difference. */
function patternNotes(file: Case, matrix: Comparison[], patterns: ReturnType<typeof channels>) {
  const notes: Finding[] = [];
  for (const doc of ["entry", "related"] as const) {
    const byMode = new Map(matrix.filter(m => m.document === doc).map(m => [m.mode, m]));
    const control = byMode.get("default");
    if (!control) continue;
    const checks = (["gpc", "dnt", "analytics-off"] as const).flatMap(mode => byMode.get(mode) ?? []);
    const candidates = patterns.flatMap(item => {
      const baseline = channelCounts(item, control);
      const outcomes = checks.map(m => ({ mode: m.mode, count: channelCounts(item, m) }));
      const difference = outcomes.some(x => repeated(x.count) && repeated(baseline) &&
        (every(baseline) && !x.count.yes || every(x.count) && !baseline.yes));
      return difference ? [{ item, baseline, outcomes }] : [];
    });
    // The full matrix remains selectable. Limit the summary to two
    // reproducible differences per page, without ranking them as harms.
    for (const { item, baseline, outcomes } of candidates.slice(0, 2)) {
      const page = doc === "entry" ? "homepage" : "second page";
      const counts = outcomes.map(x => condition(file, x.mode) + " · " + ratio(x.count));
      notes.push({
        key: "channel-" + doc + "-" + item.key, question: "What changed for " +
          (item.service === "ga4" ? "GA4" : item.service) + " at " + item.destination + " on " + control.group[0].step.path + "?",
        answer: "We counted " + page + " visits with a successful response. Default · " +
          ratio(baseline) + ". " + counts.join(". ") + ".",
        limit: "The same destination and request format were checked each time. A change in this pattern alone cannot establish why the site changed or what other recipients received." +
          splitLimit(baseline, outcomes.map(x => x.count)) + (outcomes.some(x => x.mode === "analytics-off") ? " " + CHOICE_SCOPE : ""),
        refs: combined(baseline, ...outcomes.map(x => x.count))
      });
    }
  }
  return notes;
}

function dataNotes(file: Case, rows: Sample[]) {
  const result: Finding[] = [];
  const site = new URL(file.origin).hostname;
  const home = at(rows, "default", "entry");
  const ordinary = [...home, ...at(rows, "default", "related")];
  const pageViews = qualifying(home, (_, r) => viewed(r));
  const banners = count(home, v => v.observed.bannerVisible);
  const embedded = home.filter(s => s.usable && embeddedRefusal(s.visit?.control)).length;
  const unsupported = home.filter(s => s.usable && s.visit?.control === "embedded-unsupported").length;
  const regions = unique(home.filter(s => s.usable).flatMap(s => s.visit!.observed.region ?? []));
  const consentFlag = count(home, v => v.observed.needsConsent);
  if (banners.tested || consentFlag.tested || regions.length || embedded || unsupported) result.push({
    key: "arrival", question: "What did the homepage show before a choice?",
    answer: "Recognizable consent banner or dialog in the main document · " + ratio(banners) + "." +
      (embedded ? " A supported embedded refusal was visible on " + plural(embedded, "visit") + "." : "") +
      (unsupported ? " Possible embedded choices were left untouched on " + plural(unsupported, "visit") + "." : "") +
      (regions.length ? " Page-reported region · " + shown(regions) + "." : "") +
      (consentFlag.tested ? " Page marked consent as required · " + ratio(consentFlag) + "." : ""),
    limit: "The banner count covers the main document at the observation time. Closed components, other frames and delayed controls can be missed. A site’s own region label does not verify location or legal obligations.",
    refs: refs(home)
  });
  const sensitive = new Map<string, { fields: Set<string>; refs: Reference[] }>();
  for (const sample of ordinary) if (sample.usable && sample.visit) {
    const requests = new Map(sample.visit.observed.requests.map(row => [row.position, row]));
    for (const b of sample.visit.beacons) {
      const r = requests.get(b.position);
      if (!b.categories.length || !r || !response(r) || (!b.complete && !partialBeaconFields(sample.visit, r))) continue;
      const key = b.format + " at " + r.destination;
      const entry = sensitive.get(key) ?? { fields: new Set<string>(), refs: [] as Reference[] };
      for (const field of b.categories) entry.fields.add(field.replaceAll("_", " "));
      const last = entry.refs.at(-1);
      if (last?.sample === sample) last.matches.push(r);
      else entry.refs.push({ sample, matches: [r] });
      sensitive.set(key, entry);
    }
  }
  if (sensitive.size) result.push({
    key: "categories", question: "Did a measurement request contain fields for personal identifiers?",
    answer: "The browser received responses to requests with these field types on default visits. " +
      shown([...sensitive].map(([key, item]) => key + " (" + [...item.fields].join(", ") + ") · " + item.refs.length + (item.refs.length === 1 ? " visit" : " visits"))) + ".",
    limit: "The decoder recognizes field categories. It discards values and cannot establish whose data, if anyone’s, a field represented. A placeholder or a hash can match.",
    refs: [...sensitive.values()].flatMap(item => item.refs)
  });
  const fields = unique(ordinary.filter(s => s.usable).flatMap(s => s.visit!.observed.requests
    .filter(r => viewed(r) && response(r)).flatMap(r => r.fields)));
  // A match is positive evidence even if another row is unreadable.
  // A mismatch requires a pair of readable IDs on every relevant row.
  const matched = count(home, v => {
    const views = v.observed.requests.filter(viewed);
    const pairs = views.filter(r => response(r) && r.complete && r.client !== null &&
      r.wire?.gaPresent && r.wire.ga !== null);
    if (pairs.some(r => r.client === r.wire?.ga)) return true;
    return !v.incompleteNetwork && pairs.length && pairs.length === views.length ? false : null;
  });
  const signals = unique(ordinary.filter(s => s.usable).flatMap(s => s.visit!.fingerprint?.signals ?? []));
  const related = new Map(ordinary.filter(s => s.step.page === 2).map(s => [s.profile, s]));
  const joined = count(home.filter(s => related.has(s.profile)), (v, s) => {
    const other = related.get(s.profile);
    if (!other?.usable || !other.visit) return null;
    const views = (page: Visit) => page.observed.requests.filter(viewed);
    const first = views(v), second = views(other.visit);
    const ids = new Set(first.filter(response).map(r => r.client));
    if (second.some(r => r.client !== null && response(r) && ids.has(r.client))) return true;
    return !v.incompleteNetwork && !other.visit.incompleteNetwork && first.length && second.length &&
      [...first, ...second].every(r => response(r) && r.client !== null) ? false : null;
  });
  if (pageViews.yes || fields.length) result.push({
    key: "payload", question: "What did the page-view payload expose?",
    answer: "GA4 page view on the homepage · " + ratio(pageViews) + ". Destination · " + (shown(destinations(pageViews)) || "unresolved") +
      ". Page-view client ID matched the outgoing _ga cookie · " + ratio(matched) + "." +
      (fields.length ? " Fields included " + fields.join(", ").replaceAll("-", " ") + "." : "") +
      (file.related ? " Same event client ID across both pages · " + ratio(joined) + "." : ""),
    limit: "The outgoing cookie comparison needs both IDs. The across-page check compares readable event IDs within each profile, including across destinations. An endpoint alone cannot establish forwarding.",
    refs: [...pageViews.refs, ...refs(ordinary.filter(s => s.step.page === 2))]
  });
  const markers = rows.filter(s => s.mode === "markers");
  if (markers.length) {
    const echoes = (key: "queryEchoes" | "fragmentEchoes") => count(markers, v =>
      v.recipients.some(r => r[key] > 0) || (v.incompleteNetwork ? null : false));
    const query = echoes("queryEchoes"), fragment = echoes("fragmentEchoes");
    const external = (key: "queryEchoes" | "fragmentEchoes") => unique(markers.filter(s => s.usable)
      .flatMap(s => s.visit!.recipients.filter(r => r[key] && isThirdParty(site, r.site)).map(r => r.site)));
    const queries = external("queryEchoes"), fragments = external("fragmentEchoes");
    const location = qualifying(markers, (_, r) => r.queryMarker || r.fragmentMarker);
    result.push({
      key: "markers", question: "Could something in the page URL travel onward?",
      answer: "A random query marker reappeared on a subresource URL or body · " + ratio(query) +
        ". A fragment marker reappeared · " + ratio(fragment) + ". A GA4 page-location field included a marker · " + ratio(location) + "." +
        (queries.length ? " Third-party matches for the query · " + shown(queries) + "." : "") +
        (fragments.length ? " Third-party matches for the fragment · " + shown(fragments) + "." : ""),
      limit: "Synthetic values only. The original document and raw referrer headers are excluded. Encoding, truncation or a different channel can hide a match.",
      refs: location.refs
    });
  }
  const cookies = count(home, v => v.before ? v.before.cookies > 0 : null);
  const externalCookie = count(home, v => v.after ? v.after.thirdParty > 0 : null);
  const local = count(home, v => v.after?.local == null ? null : v.after.local > 0);
  const persistence = count(home, v => v.after ? v.after.persistent > 0 : null);
  result.push({
    key: "storage", question: "What stayed in the browser?",
    answer: "Cookies at the first sample · " + ratio(cookies) + ". Persistent cookies at the end · " + ratio(persistence) +
      ". Third-party cookies · " + ratio(externalCookie) + ". Local storage on the page origin · " + ratio(local) + ".",
    limit: "Fresh profiles start empty. Page two can inherit state from page one. Storage duration cannot establish server retention.",
    refs: refs(home)
  });
  const fp = count(ordinary, v => v.fingerprint?.signals.length ? true : v.fingerprint?.limited === false ? false : null);
  const tagged = count(ordinary, v => v.externalAttributionLinks ? true : v.incompleteLinks || v.externalAttributionLinks === null ? null : false);
  result.push({
    key: "fingerprint", question: "Did the page show fingerprinting or recording signals?",
    answer: "Recognized frame-level behavior · " + ratio(fp) + "." + (signals.length ? " Signals included " + shown(signals).replaceAll("-", " ") + "." : ""),
    limit: "These are heuristics. They do not establish intent, a unique fingerprint, transmission or use. Worker realms and undisclosed code paths are outside this check.",
    refs: refs(ordinary)
  });
  result.push({
    key: "links", question: "Did links carry potential attribution parameters?",
    answer: "Default visits with campaign, click, flow or client parameters in an outgoing third-party link · " + ratio(tagged) + ".",
    limit: "Names alone cannot establish whether a value identifies someone. The browser did not follow these links.", refs: refs(ordinary)
  });
  return result;
}

function inventory(site: string, all: Sample[], registration: ReturnType<typeof federalRegistration>) {
  const priority = (s: Sample) => Number(s.usable) * 2 + Number(s.profile >= 0);
  const entries = new Map<string, {
    site: string; thirdParty: boolean; service: string | null; attempts: number; responses: number;
    scripts: number; posts: number; after: number; formats: Set<string>;
    example: { sample: Sample; pointer: string }; documentation: ReturnType<typeof domainSource>
  }>();
  for (const sample of all) if (sample.visit) {
    const v = sample.visit;
    const requests = new Map(v.observed.requests.map(row => [row.position, row]));
    const formats = new Map<string, Set<string>>();
    for (const item of v.beacons) {
      const row = requests.get(item.position);
      if (!row) continue;
      const site = partyKey(row.destination);
      if (!formats.has(site)) formats.set(site, new Set());
      formats.get(site)!.add(item.format);
    }
    for (const [index, r] of v.recipients.entries()) {
      const example = { sample, pointer: sample.path + "/recipients/" + index };
      const entry = entries.get(r.site) ?? {
        site: r.site, thirdParty: isThirdParty(site, r.site), service: r.site === "googletagmanager.com" ? "Shared Google script host" : lookupEntityV3(r.site)?.entity ?? null,
        attempts: 0, responses: 0, scripts: 0, posts: 0, after: 0, formats: new Set<string>(), example, documentation: domainSource(r.site, registration)
      };
      // Prefer a 2xx row, then a usable visit and then an experimental visit.
      const sameOutcome = Boolean(r.responses) === Boolean(entry.responses);
      if ((r.responses && !entry.responses) || (sameOutcome && priority(sample) > priority(entry.example.sample))) {
        entry.example = example;
      }
      entry.attempts += r.attempts; entry.responses += r.responses;
      entry.scripts += r.scripts; entry.posts += r.posts; entry.after += r.afterDecision;
      for (const format of formats.get(r.site) ?? []) entry.formats.add(format);
      entries.set(r.site, entry);
    }
  }
  return [...entries.values()].sort((a, b) => b.responses - a.responses || a.site.localeCompare(b.site));
}

// Preserve direct positive observations when an unrelated gap closes the
// comparison. Never put them in a denominator or equate an attempt to a reply.
function partialResponses(file: Case, all: Sample[]): Finding[] {
  const refs: Reference[] = [];
  for (const sample of all) {
    if (sample.usable || sample.profile < 0 || !sample.visit) continue;
    const o = sample.visit.observed;
    const docs = o.requests.filter(r => r.kind === "document");
    if (o.status !== 200 || docs.length !== 1 || !response(docs[0]) || !docs[0].sameSite ||
      o.gaps.some(g => ["navigation", "wrong-page", "challenge"].includes(g))) continue;
    const evidence = collectionEvidence(sample.visit);
    const matches = evidence.matches.filter(response);
    if (matches.length || evidence.flows.length) refs.push({ sample, matches, flows: evidence.flows });
  }
  if (!refs.length) return [];
  const views = refs.filter(ref => ref.matches.some(viewed));
  const visits = (items: Reference[]) => shown(items.map(r => r.sample.id + " (" + condition(file, r.sample.mode) + ")"));
  const fields = refs.some(r => r.sample.visit!.observed.gaps.includes("decoding") || r.matches.some(row => !row.complete));
  return [{
    key: "partial-requests", question: "What could we see on visits left out of the comparison?",
    answer: "We recorded successful responses to analytics or ad requests from " +
      shown(unique(refs.flatMap(ref => [...ref.matches.map(r => r.destination), ...(ref.flows ?? []).map(f => f.site)]))) +
      " on incomplete visits · " + visits(refs) + "." +
      (views.length ? " A GA4 page-view pattern received a 2xx response on " + visits(views) + "." : "") +
      (fields ? " Some request fields could not be decoded." : ""),
    limit: "These observations cannot establish complete totals, equality between visits or what changed with a privacy setting.",
    refs
  }];
}

function lead(file: Case, questions: Finding[], defaultView: Comparison | undefined,
  controls: ReturnType<typeof controlSummary>, policy: Finding | undefined, related?: Comparison) {
  const { old, exposed, pre, after, open, reopened, subsequent, confirmed, saved } = controls;
  const matched = (key: string) => questions.find(x => x.key === key)!;
  if (!defaultView) return {
    ...matched("choice"), question: "Could the starting page be investigated?",
    answer: STOP[file.stop] + ". No comparative finding is available.",
    limit: "An incomplete starting visit cannot establish what the site does on a normal visit."
  };
  const cross = repeated(open) && every(open) && repeated(reopened) && !reopened.yes ?
    " We saw no further matching responses on either reopening." : "";
  const crossRefs = cross ? reopened.refs : [];
  if (old.yes) return {
    ...matched("identifier"), answer: matched("identifier").answer + cross,
    refs: [...old.refs, ...crossRefs]
  };
  if (exposed.yes) return {
    ...matched("first-field"),
    refs: [...exposed.refs, ...(open.yes ? open.refs : []), ...crossRefs],
    answer: "The Analytics refusal field appeared in a measurement request before Save in " + inTrials(exposed, "fresh trials") + "." +
      (open.yes ? " Collection also continued in the open document in " + inTrials(open) + "." : "") + cross
  };
  if (open.yes) return {
    ...matched("post"), refs: [...open.refs, ...crossRefs],
    answer: "After confirmation and a six-second pause, the still-open page sent recognized requests in " +
      inTrials(open) + ". Responding destinations included " + shown(destinations(open)) + "." + cross
  };
  if (after.yes || reopened.yes || subsequent.yes) {
    const detail = after.yes ? "After confirmation, the still-open page received responses from " + shown(destinations(after)) +
      " in " + inTrials(after) + ". " : "";
    const later = reopened.yes ? "On reopening with the refusal saved, " + shown(destinations(reopened)) +
      " answered requests in " + inTrials(reopened) + "." : "Matching responses on reopening · " + ratio(reopened) + ".";
    const pages = subsequent.yes ? " On later pages with the refusal saved, " + shown(destinations(subsequent)) +
      " answered requests in " + inTrials(subsequent, "visits") + "." : "";
    return { ...matched("post"), answer: detail + later + pages, refs: combined(after, reopened, subsequent) };
  }
  if (repeated(pre) && every(pre) && every(confirmed) && every(saved) && repeated(after) && repeated(reopened) &&
      (!subsequent.planned || complete(subsequent))) {
    return {
      ...matched("post"), question: "What changed after the refusal?",
      answer: "Both trials recorded analytics or ad responses before the choice. Responding destinations included " +
        shown(destinations(pre)) + ". " +
        "We saw no matching requests after confirmation, including during the later check and when we reopened the page with the refusal saved." +
        (subsequent.planned ? " We also saw none on the later sampled pages." : "")
    };
  }
  if (policy) return policy;
  const fields = questions.find(q => q.key === "field-names");
  if (fields) return fields;
  const measurement = questions.find(q => q.key === "measurement-routes");
  if (measurement) return measurement;
  const identifiers = questions.find(q => q.key === "categories");
  if (identifiers) return identifiers;
  const pattern = questions.find(q => q.key.startsWith("channel-entry-"));
  if (pattern) return pattern;
  const first = defaultView.metrics.collection;
  const baseline = { key: "baseline", question: "What happened without a privacy choice?", refs: first.refs };
  if (first.yes) return {
    ...baseline,
    answer: "The homepage sent recognized analytics or ad requests to " + shown(destinations(first)) +
      " and received responses on " + inTrials(first, "default visits") + ".",
    limit: "These responses show which destinations answered. They cannot tell us what the recipients kept or how they used it."
  };
  const partial = questions.find(q => q.key === "partial-requests");
  if (partial && !complete(first)) return partial;
  const outsider = defaultView.metrics.outsiders;
  const persistent = defaultView.metrics.cookies;
  const text = !complete(first) ? "The homepage evidence was incomplete. Some collection may be missing." :
    "No supported analytics or ad event was observed on the homepage in " + first.tested + " default visits.";
  const scripts = flowMetric(defaultView.group, f => adScripts.includes(f.route) || analyticsScripts.includes(f.route));
  const next = related?.metrics.collection;
  return {
    ...baseline,
    answer: text + (scripts.yes ? " Recognized analytics or ad script requests received responses on " +
      inTrials(scripts, "visits") + ". A script response does not establish execution." : "") +
      (next ? " Recognized events on the second sampled page · " + ratio(next) + "." : "") +
      " Third-party responses · " + ratio(outsider) + ". Persistent cookies · " + ratio(persistent) + ".",
    refs: [...first.refs, ...(scripts.yes ? scripts.refs : []), ...(next?.refs ?? [])],
    limit: "Unrecognized formats, untested pages and server-side processing remain outside this result."
  };
}

export function analyze(bundle: Bundle) {
  const file = bundle.evidence;
  const full = samples(file);
  const all = full.filter(s => !s.diagnostic);
  const diagnostic = full.filter(s => s.diagnostic);
  const matrix = comparison(file, all);
  const first = matrix.find(m => m.mode === "default" && m.document === "entry");
  const controls = controlSummary(file, all);
  const hostname = new URL(file.origin).hostname;
  const source = disclosures(all, hostname, file.intent.version === ONLINE_VERSION, file.startedAt.slice(0, 10));
  const registration = federalRegistration(hostname.replace(/^www\./, ""));
  const recipients = inventory(hostname, all, registration);
  const government = publicService(hostname);
  const patterns = channels(file, all);
  const notes = [...controls.notes, ...flowFindings(file, all), ...paymentFindings(file, matrix), ...patternNotes(file, matrix, patterns),
    ...signalNotes(matrix, hostname), ...signalCoverage(all), ...dataNotes(file, all), ...lifetimes(all), ...attributionFindings(all), ...partialResponses(file, all)];
  if (government) notes.push(...publicServiceFindings(all));
  const flagged = source.statements.find(d => d.identified && d.signalLead);
  const priority = flagged?.signalLead ? {
    key: flagged.kind, question: "Did an ad script request get a response with " +
      (flagged.kind === "gpc-ads" ? "Global Privacy Control?" : "Do Not Track?"),
    answer: flagged.signalLead.answer,
    limit: "Check the scope of statement " + flagged.id + ". A shared script can serve several purposes. A response alone cannot show execution or use.",
    refs: [...refs([flagged.sample]), ...flagged.signalLead.refs]
  } : undefined;
  const headline = lead(file, notes, first, controls, priority,
    matrix.find(m => m.mode === "default" && m.document === "related"));
  const visitor = visitorFinding(file, all, matrix, diagnostic);
  const study = studyCoverage(file, full);
  if (diagnostic.length) {
    const results = diagnostic.map(s => collection([s]));
    notes.push({
      key: "diagnostic", question: "What did the extra signal test show?",
      answer: diagnostic[0].diagnostic + " Recognized collection on fresh visits · " +
        diagnostic.map((s, i) => condition(file, s.mode) + " " + ratio(results[i])).join(", ") + ".",
      limit: "This pair was triggered by earlier results. It cannot replace an inconclusive visit or establish a stable difference. It is excluded from primary counts and recommendations.",
      refs: [...refs(all.filter(s => s.profile >= 0 && s.step.document === "entry" && s.step.role === "page" &&
        ["default", "gpc", "dnt"].includes(s.mode))), ...results.flatMap(m => m.refs)]
    });
  }
  const actions: string[] = [];
  if (file.stop === "challenge") actions.push("Stop here. Ask the site owner for an approved way to observe this page before attempting any further visits.");
  else if (file.stop !== "complete") actions.push("Keep the partial study. Identify which trials did not finish before comparing conditions.");
  if (diagnostic.length) actions.push("Compare the two original homepage trials with the separate follow-up pair. Check signal delivery and loading differences before attributing a change to the signal.");
  if (government) actions.push(government.task, government.records);
  for (const statement of source.statements) {
    if (statement.review && !actions.includes(statement.next)) actions.push(statement.next);
  }
  if (controls.exposed.yes) actions.push("Exclude privacy forms from automatic form-start tracking. Check both field orders before and after the change.");
  if (controls.old.yes) actions.push("Keep previous analytics cookies off denied-state requests. Verify the outgoing Cookie header as well as the event ID.");
  if (notes.some(n => n.key.startsWith("permissions-") && n.summary)) {
    actions.push("Check the separate advertising permissions after Save. Explain their scope and keep unrelated purposes independent.");
  }
  if (notes.some(n => n.key.startsWith("documents-"))) actions.push("Review cookie scope, expiration and removal on refusal. Check ordinary document requests as well as collection endpoints.");
  if (notes.some(n => n.key.startsWith("payments-"))) actions.push("Explain when account attribution or fraud screening starts and whether it can wait for checkout.");
  if (controls.after.yes || controls.reopened.yes) actions.push("Check which listeners remain active after a refusal and what their requests contain. Retest scrolling on the open page and after reopening.");
  if (notes.some(note => note.key === "categories")) actions.push("Inspect the reported identifier fields with synthetic test data. Check their purpose, whether they contain real values and whether they can be removed.");
  if (source.gaps.length) actions.push(...unique(source.gaps.map(g => g.reason)));
  if (source.unmatched.length) actions.push("Check whether the full notice or a separate vendor list identifies " + shown(source.unmatched) + ". Look for aliases and other names.");
  if (source.withheld.length) actions.push("Check the text around the withheld passages in the dated notice. Resolve any limits on who or what they cover before comparing behavior.");
  if (source.statements.some(s => s.review)) actions.push("Review the quoted statement against the default behavior, including regional settings and any stated exceptions.");
  if (first?.metrics.collection.yes) actions.push("Check each pre-choice destination and whether it needs the fields it receives on first load.");
  if (all.some(s => s.visit?.recipients.some(r => r.fragmentEchoes))) actions.push("Strip fragments from measurement payloads. Review which URL components are actually needed.");
  if (file.stop === "complete" && file.intent.choices && !controls.readings.confirmations.length) actions.push("Check the privacy controls manually in a fresh, signed-out profile. A refusal could not be verified here.");
  if (controls.readings.reversed.length) actions.push("Check why the same preference source showed Analytics on when the page reopened. Check the timing and scope of the choice.");
  if (!source.noticeFound) actions.push("Locate the website-specific privacy notice manually and confirm that it applies to this page and region.");
  if (!actions.length && source.statements.length) actions.push(source.statements[0].next);
  if (study.untested.length) actions.push("Resolve the untested questions in the coverage list before making a broader claim.");
  if (!actions.length) actions.push("Review unfamiliar recipients and untested pages before drawing a site-wide conclusion.");
  const completed = full.filter(s => s.visit);
  const ordinary = completed.filter(s => s.profile >= 0);
  const clean = ordinary.filter(s => s.usable);
  const locations = unique(completed.flatMap(s => s.visit!.observed.region ?? []));
  const pageRegion = locations.length ? "Page-reported region · " + shown(locations) : "Region unverified";
  const conflict = pageConflict(file);
  if (conflict) actions.push("Resolve the conflicting region labels before making any country-specific claim.");
  const region = file.location ? networkSummary(file.location) +
    (locations.length ? ". " + pageRegion : ". No page-reported region") +
    (conflict ? ". Conflicting locations. The visitor region is unknown" : "") : pageRegion;
  const scope = !file.intent.choices ? "Refusal checks off" :
    !controls.confirmed.planned ? "No refusal tested" : controls.readings.summary;
  const noticeLabel = !source.noticeFound ? "No separate notice verified" :
    file.intent.version === ONLINE_VERSION ? "Privacy notice identified" : "Notice page recorded · scope unverified";
  const coverage = scope + " · " + noticeLabel +
    " · " + plural(source.statements.length, "matched statement") +
    (source.withheld.length ? " · " + source.withheld.length + " withheld for review" : "");
  const highlights = notes.filter(n => n.summary && n.key !== headline.key &&
    !(n.key === "documents-analytics-off" && notes.some(other => other.key === "documents-withdraw"))).slice(0, 4);
  const method = [
    completed.length + " of " + full.length + " planned visits observed across " + (file.profiles.length + file.discovery.length) +
    " fresh profiles. " + clean.length + " of " + ordinary.length + " experimental visits passed the visit checks.",
    "The trace counts HTTP requests including preflights. Recipient attempts count browser requests by destination, excluding OPTIONS. Their coverage can differ. Selected rows are a subset. Never add these counts.",
    "Signed-out desktop Chromium " + file.chromium + " · English (US) · " + region + ".",
    ...(file.location ? ["Network checks compare scanner placement with requests to our edge before and after the study. The target can see a different route or assign another region."] :
      ["No scanner location was verified."]),
    "Primary trials reverse condition and page order. A second document can inherit cookies within its profile. The first sample follows a six-second wait. Each verified refusal is followed by at least six seconds before scrolling.",
    "The browser tries to scroll the document, leaving nested panels alone. A choice that reloads or leaves the page cannot be verified.",
    "Discovery skips addresses that may contain identifiers or account actions. A skipped link does not show that a notice is missing.",
    "Destination labels usually group hosts by registrable domain. A match can cover different subdomains. A few known service hosts keep their full label.",
    "A positive collection count needs a recognized request with a 2xx response. Missing evidence and earlier gaps in the same profile withhold comparisons. Inventory counts can include cache hits.",
    "The site can change its behavior for automated visitors. Zero applies to these pages, windows and detectors only. Server retention, forwarding, identity matching and legal compliance remain unknown."
  ];
  return {
    all: full, matrix, recipients, source, government, registration, notes, headline, flagged, actions, method, region, coverage, study, visitor, highlights, observed: completed.length,
    sequence: timeline(all), patterns,
    name: (mode: Variant) => condition(file, mode), page: pageName
  };
}
export type Analysis = ReturnType<typeof analyze>;

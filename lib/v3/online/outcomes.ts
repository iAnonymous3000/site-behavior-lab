/** Claims spanning documents must keep the decision, page, profile and
 * request together. These are views of checked evidence, never saved verdicts. */
import { refusalReadings, visitWindows, WINDOW_LIMIT, WINDOW_NEXT, READER } from "./visit-windows";
import type { Snapshot, JourneyRequest } from "../journey/evidence";
import { response } from "../journey/findings";
import type { Variant } from "../journey/plan";
import { collectionEvidence } from "./collection";
import { requestCoverageGap } from "./coverage";
import { collection as activity, shown, complete, condition, count, every, ratio, type Comparison, type Reference, type Sample } from "./observations";
import { LEGACY_VERSION } from "./protocol";
import { directRefusal } from "./record";
import type { Case, Visit } from "./record";
import { chooseControls } from "./schedule";

export type Finding = { key: string; question: string; answer: string; limit: string; refs: Reference[]; summary?: string };
export const references = (rows: Sample[]): Reference[] => rows.map(sample => ({ sample, matches: [] }));
const labels = { ads: "ad storage", adData: "ad user data", personalization: "ad personalization" };
const names = Object.keys(labels) as (keyof typeof labels)[];
type Mode = Snapshot["mode"];
const grants = (m: Mode | null | undefined) => names.filter(k => m?.[k] === true);
const allKnown = (m: Mode | null | undefined) => !!m && names.every(k => m[k] !== null);
function lifetime(seconds: number) {
  const rounded = Math.round(seconds);
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(seconds / 3600);
  const [value, unit] = rounded < 60 ? [rounded, "second"] : minutes < 60 ? [minutes, "minute"] :
    hours < 24 ? [hours, "hour"] : [Math.round(seconds / 86400), "day"];
  return value + " " + unit + (value === 1 ? "" : "s");
}
const primary = (rows: Sample[], mode: Variant) => rows.filter(s => s.profile >= 0 && s.mode === mode && s.step.role === "settings");
const state = (v: Visit) => v.detail ? v.detail.confirmedMode : v.observed.after?.mode;
const code = (r: JourneyRequest) => r.gcs + "/" + Number(r.npa);

function actionLabel(file: Case, mode: Variant) {
  const reject = directRefusal(chooseControls(file.discovery).settings?.visit.control);
  const action = reject ? "rejecting all" : "turning off Analytics";
  if (mode === "withdraw") return action + " following an earlier visit";
  if (mode === "preference-off") return "turning off Preference alone";
  if (mode === "both-off") return "turning off both fields";
  if (mode === "gpc-analytics-off") return action + " with GPC enabled";
  return action;
}

export function adChanges(file: Case, rows: Sample[]): Finding[] {
  const result: Finding[] = [];
  for (const mode of ["preference-off", "analytics-off", "both-off", "withdraw", "gpc-analytics-off"] as const) {
    const trials = primary(rows, mode);
    if (!trials.length) continue;
    const preference = mode === "preference-off";
    const selected = (v: Visit) => !preference || (v.observed.before?.analyticsSelected === true &&
      v.observed.before.preferenceSelected === true && v.observed.after?.analytics === true && v.observed.after.preference === false);
    const changed = (v: Visit, to = state(v)) => names.filter(k => v.observed.before?.mode[k] === false && to?.[k] === true);
    const observed = trials.filter(s => s.usable && s.visit?.observed.confirmed != null && selected(s.visit));
    const moment = file.intent.version === LEGACY_VERSION ? "at the later sample" : "at confirmation";
    const transitions: string[] = [], later: string[] = [];
    for (const s of observed) {
      const v = s.visit!;
      const first = changed(v);
      if (first.length) transitions.push(s.id + " " + moment + " · " + first.map(k => labels[k]).join(", "));
      if (!v.detail) continue;
      const last = v.observed.after?.mode;
      const onlyLater = changed(v, last).filter(k => !first.includes(k));
      if (onlyLater.length) transitions.push(s.id + " at the later sample · " + onlyLater.map(k => labels[k]).join(", "));
      const differences = names.filter(k => state(v)?.[k] != null && last?.[k] != null && state(v)?.[k] !== last?.[k]);
      if (differences.length) later.push(s.id + " · " + differences.map(k => labels[k] + (last![k] ? " granted" : " denied")).join(", "));
    }
    const retained = observed.filter(s => !preference && grants(state(s.visit!)).length);
    const analytics = observed.filter(s => !preference && s.visit!.observed.after?.analytics === false && state(s.visit!)?.analytics === true);
    if (!preference && !transitions.length && !retained.length && !analytics.length && !later.length) continue;
    const confirmed = (v: Visit) => v.observed.confirmed !== null && selected(v);
    const readings = (v: Visit) => confirmed(v) && allKnown(v.observed.before?.mode) && allKnown(state(v));
    const three = count(trials, v => readings(v) ? changed(v).length === 3 : null);
    const changes = names.map(k => {
      const metric = count(trials, v => {
        const from = v.observed.before?.mode[k], to = state(v)?.[k];
        return !confirmed(v) || from == null || to == null ? null : !from && to;
      });
      return labels[k] + " " + ratio(metric);
    });
    const pairs: Reference[] = [];
    const transitionsOnWire = new Set<string>();
    for (const sample of observed) {
      const o = sample.visit!.observed;
      if (o.save === null) continue;
      const qualified = o.requests.filter(r => response(r) && r.complete && r.kind === "ga4" && r.gcs && r.npa !== null);
      const targets = new Set(qualified.map(r => r.destination));
      for (const target of targets) {
        const before = qualified.findLast(r => r.destination === target && r.responded !== null && r.responded < o.choice!);
        const after = qualified.find(r => r.destination === target && r.started >= o.save!);
        if (!before || !after || code(before) === code(after)) continue;
        pairs.push({ sample, matches: [before, after] });
        transitionsOnWire.add(target + " " + code(before) + " → " + code(after));
      }
    }
    const open = rows.filter(s => s.mode === mode && s.step.role === "reopened");
    const continued = count(open, v => allKnown(v.observed.before?.mode) ? grants(v.observed.before!.mode).length === 3 : null);
    const linker = count(open, v => v.observed.before?.gcl ?? null);
    const lines = [
      preference ? "Test condition · turn off only Preference and leave Analytics selected." : "Tested choice · " + condition(file, mode) + ".",
      "Profiles where all three advertising commands changed from denied to granted " + moment + " · " + ratio(three) + ".",
      "Individual changes · " + changes.join(", ") + "."
    ];
    if (later.length) lines.push("Changes between confirmation and the later sample · " + later.join(". ") + ".");
    if (retained.length) lines.push("At least one ad command was granted " + moment + " in " + retained.map(s => s.id).join(", ") + ".");
    if (analytics.length) lines.push("A granted analytics storage command accompanied a saved Analytics refusal in " + analytics.map(s => s.id).join(", ") + ".");
    if (open.length) lines.push("On reopening, all three granted · " + ratio(continued) + ". Conversion-linker key (_gcl_ls) present · " + ratio(linker) + ".");
    if (transitionsOnWire.size) lines.push("GA4 gcs/npa before the action and after Save · " + [...transitionsOnWire].join(", ") + ".");
    result.push({
      key: "permissions-" + mode,
      summary: transitions.length ? "Advertising permissions changed from denied to granted after " + actionLabel(file, mode) +
        ". " + transitions.join(". ") + ". These signals alone cannot show ad use." :
        retained.length || analytics.length ? "A granted tag command was observed alongside the saved choice. Check the permission details." : undefined,
      question: preference ? "Did saving Preference alone change advertising permissions?" : "Which permissions accompanied " + condition(file, mode) + "?",
      answer: lines.join(" "),
      limit: (trials.length === 1 ? "One profile only. " : "") +
        "Tag commands describe permissions. They cannot establish why a setting changed, ad delivery, personalization or sale.",
      refs: [...references(trials), ...pairs, ...references(open)]
    });
  }
  return result;
}

export function documentCookies(file: Case, rows: Sample[]): Finding[] {
  const out: Finding[] = [];
  for (const mode of ["withdraw", "analytics-off", "gpc-analytics-off"] as const) {
    const start = rows.filter(s => s.mode === mode && s.step.role === (mode === "withdraw" ? "prior" : "settings"));
    const pages = rows.filter(s => s.mode === mode && (s.step.role === "page" || s.step.document === "entry" && s.step.role === "reopened"));
    const earlier = (s: Sample) => {
      const prior = start.find(p => p.usable && s.profile === p.profile);
      return mode === "withdraw" ? prior?.visit?.observed.after : prior?.visit?.observed.before;
    };
    const docs = (v: Visit) => v.observed.requests.filter(r => r.kind === "document" && r.sameSite && response(r) && r.complete);
    const ga = count(pages, (v, s) => {
      const id = earlier(s)?.ga;
      const header = docs(v)[0]?.wire;
      if (!id || !header || header.gaPresent && !header.ga) return null;
      return header.ga === id;
    }, docs);
    const stripe = count(pages, (v, s) => {
      const previous = earlier(s);
      const header = docs(v)[0]?.wire;
      if (!previous?.stripeMid || !previous.stripeSid || !header) return null;
      return header.stripeMid && header.stripeSid;
    }, docs);
    if (!ga.yes && !stripe.yes) continue;
    const collection = activity(pages);
    const quietPages = complete(collection) && !collection.yes;
    const also = pages.filter(s => {
      if (!s.usable || !s.visit) return false;
      const header = docs(s.visit)[0]?.wire;
      return !!header?.refused && !!header.ga && header.ga === earlier(s)?.ga;
    });
    const contacted = pages.filter(s => {
      if (!s.usable || !s.visit) return false;
      const header = docs(s.visit)[0]?.wire;
      const prev = earlier(s);
      return !!header && (!!prev?.ga && header.ga === prev.ga ||
        !!(prev?.stripeMid && prev.stripeSid && header.stripeMid && header.stripeSid));
    });
    out.push({
      key: "documents-" + mode,
      summary: "After " + actionLabel(file, mode) + ", the browser sent " +
        (ga.yes ? "the earlier _ga identifier" : "the earlier Stripe cookie names") +
        " on ordinary page requests · " + ratio(ga.yes ? ga : stripe) + "." +
        (quietPages ? " No matching analytics or ad requests appeared on those visits." : ""),
      question: "Which cookies did the browser send after " + actionLabel(file, mode) + "?",
      answer: [
        ga.yes ? "The earlier _ga identifier was in the outgoing document header · " + ratio(ga) + "." : "",
        also.length ? "That header also recorded the refusal on " + also.map(s => s.id).join(", ") + "." : "",
        stripe.yes ? "Both earlier Stripe cookie names (__stripe_mid and __stripe_sid) were present · " + ratio(stripe) + "." : "",
        "Observed on " + [...new Set(contacted.map(s => s.step.path))].join(", ") + ".",
        "Recognized analytics or ad responses across the subsequent page visits · " + ratio(collection) + "."
      ].filter(Boolean).join(" "),
      limit: "A document request can carry cookies automatically even if measurement stops. Stripe values are never compared. Server use is unknown.",
      refs: [...references(rows.filter(s => s.mode === mode && ["prior", "settings", "reopened"].includes(s.step.role))),
        ...ga.refs, ...collection.refs]
    });
  }
  return out;
}

export function lifetimes(rows: Sample[]): Finding[] {
  const examples = rows.filter(s => s.profile >= 0 && s.usable && s.visit?.observed.after);
  const labels = { ga: "_ga", consent: "Choice", optOut: "Telemetry opt-out", stripeMid: "__stripe_mid", stripeSid: "__stripe_sid" };
  const refs = new Set<Sample>();
  const values: string[] = [];
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    const selected = examples.filter(s => s.visit!.observed.after!.ttl[key] !== null);
    if (!selected.length) continue;
    const durations = selected.map(s => s.visit!.observed.after!.ttl[key]!);
    const shortest = lifetime(Math.min(...durations)), longest = lifetime(Math.max(...durations));
    const low = selected[durations.indexOf(Math.min(...durations))], high = selected[durations.indexOf(Math.max(...durations))];
    refs.add(low); refs.add(high);
    values.push(labels[key] + " about " + shortest + (longest === shortest ? "" : " to " + longest));
  }
  for (const [flag, label] of [["choiceSecure", "Choice"], ["optOutSecure", "Opt-out"]] as const) {
    const known = examples.filter(s => s.visit!.detail?.[flag] != null);
    if (!known.length) continue;
    const missing = known.filter(s => s.visit!.detail![flag] === false);
    for (const sample of known) refs.add(sample);
    values.push(label + " cookie without Secure in " + missing.length + "/" + known.length + " observed snapshots");
  }
  if (!values.length) return [];
  return [{ key: "lifetimes", question: "How long could cookies remain in the browser?",
    answer: values.join(". ") + ".", limit: "Remaining browser lifetimes after scrolling. A later sample can inherit an earlier cookie. Server retention is unknown.",
    refs: references([...refs]) }];
}

const controls = ["default", "gpc", "dnt", "preference-off", "telemetry-off", "analytics-off", "gpc-analytics-off", "withdraw"] as const;

export function paymentFindings(file: Case, matrix: Comparison[]): Finding[] {
  const out: Finding[] = [];
  const compared = matrix.filter(t => controls.some(mode => mode === t.mode));
  // Show the same channels on both pages. A payment finding on a
  // product page must not be mistaken for a homepage observation.
  const hasFlow = compared.some(t => t.metrics.account.yes);
  const hasStripe = compared.some(t => t.metrics.stripe.yes);
  if (!hasFlow && !hasStripe) return out;
  for (const doc of ["entry", "related"] as const) {
    const entries = controls.flatMap(mode => matrix.filter(r => r.document === doc && r.mode === mode));
    if (!entries.length) continue;
    const lines: string[] = [];
    const refs: Reference[] = [];
    for (const t of entries) {
      const { account, stripe } = t.metrics;
      const parts = [];
      if (hasFlow) {
        refs.push(...account.refs);
        parts.push("account " + ratio(account));
        const linked = t.group.filter(s => s.usable && s.visit && (s.visit.observed.paymentLinks ?? 0) > 0)
          .map(s => s.visit!.observed);
        const matched = linked.filter(o => o.matchedLinks !== null);
        if (matched.length) {
          const sum = (key: "paymentLinks" | "matchedLinks") => matched.reduce((a, o) => a + o[key]!, 0);
          parts.push(sum("matchedLinks") + "/" + sum("paymentLinks") + " payment links matched all three fields");
        }
        const untagged = linked.filter(o => o.taggedLinks === 0).reduce((a, o) => a + o.paymentLinks!, 0);
        if (untagged) parts.push(untagged + " payment links without those parameters");
      }
      if (hasStripe) {
        refs.push(...stripe.refs);
        parts.push("Stripe POST " + ratio(stripe));
        const thirdParty = count(t.group, v => v.observed.after?.stripeDomainCookie ?? null);
        if (thirdParty.yes) parts.push("Stripe-domain m cookie present " + ratio(thirdParty));
      }
      lines.push(condition(file, t.mode) + " · " + parts.join(", ") + ".");
    }
    const opened = entries.some(t => t.group.some(s => s.visit?.observed.paymentOpened));
    const on = entries.filter(t => t.mode === "gpc" || t.mode === "dnt");
    const both = on.length === 2 && on.every(t => every(t.metrics.account) && every(t.metrics.stripe));
    const absent = entries.find(t => t.mode === "analytics-off" && t.group.every(quiet));
    const path = entries[0].group[0].step.path;
    out.push({
      key: "payments-" + doc, question: "What account or payment activity occurred on " + path + "?",
      summary: both ? "On " + path + ", account and Stripe requests were observed with GPC and with DNT." +
        (absent ? " Neither appeared on the subsequent page visits with " + condition(file, "analytics-off") + "." : "") : undefined,
      answer: lines.join(" "),
      limit: (opened ? "Payment-page navigation was detected. Do not assume every request preceded it." : "The scanner did not select checkout.") +
        (hasFlow ? " The Mozilla account check compares device ID, flow ID and start time with payment links in memory." : "") +
        (hasStripe ? " A cookie can carry over from another page. Contact with a Stripe risk endpoint cannot establish a purchase or advertising use." : ""),
      refs
    });
  }
  return out;
}

function quiet(s: Sample) {
  const v = s.visit;
  return !!v && s.usable && collectionEvidence(v).result === false &&
    !v.observed.requests.some(r => r.kind === "account-flow" || r.kind === "stripe-signal");
}

/** A descriptive contrast needs complete, matched pages. Do not rank
 * conditions or infer protection. The time windows retain observations
 * independently of the stricter whole-sequence comparison. */
export function visitorFinding(file: Case, all: Sample[], matrix: Comparison[], diagnostic: Sample[] = []) {
  const baseline = matrix.filter(t => t.mode === "default");
  if (!baseline.length) return null;
  const windows = visitWindows(file, [...all, ...diagnostic]);
  const { settings, optOut } = chooseControls(file.discovery);
  const rows = (mode: Variant) => all.filter(s => s.profile >= 0 && s.mode === mode);
  const active = baseline.some(t =>
    [t.metrics.collection, t.metrics.account, t.metrics.stripe].some(m => m.tested >= 2 && every(m)));
  const eligible = file.stop === "complete" && !rows("default").some(requestCoverageGap);
  const modes = ["default", "gpc", "dnt", "analytics-off", "gpc-analytics-off", "telemetry-off"] as const;
  const sections = modes.flatMap(mode => {
    const group = rows(mode);
    if (!group.length) return [];
    const pages = matrix.filter(t => t.mode === mode);
    const trials = new Set(group.map(s => s.profile)).size;
    const telemetry = mode === "telemetry-off";
    const action = telemetry || mode === "analytics-off" || mode === "gpc-analytics-off";
    const changed = group.filter(s => s.step.role === (telemetry ? "opt-out" : "settings"));
    const opened = group.filter(s => s.step.role === (telemetry ? "opt-out-reopened" : "reopened"));
    const grantsChanged = () => {
      if (changed.some(s => names.some(k => s.visit?.observed.before?.mode[k] === false &&
        (state(s.visit)?.[k] || s.visit.observed.after?.mode[k] ||
          opened.some(o => o.profile === s.profile && o.visit?.observed.before?.mode[k]))))) return true;
      return false;
    };
    const permission = grantsChanged();
    const matched = () => {
      if (mode === "default" || !eligible || !active || trials < 2 || permission ||
        group.some(requestCoverageGap) || pages.length !== baseline.length) return false;
      for (const { document } of baseline) {
        const measured = pages.find(t => t.document === document);
        const planned = new Set(group.filter(s => s.step.document === document).map(s => s.profile));
        if (!measured || measured.group.length !== planned.size || planned.size < 2 ||
          !measured.group.every(s => planned.delete(s.profile) && quiet(s))) return false;
      }
      return !action || (!!(telemetry ? optOut : settings) && changed.length === trials && opened.length === trials &&
        changed.every(s => s.visit!.observed.confirmed !== null && s.visit!.readback) &&
        opened.every(s => s.visit!.readback));
    };
    const contrast = matched();
    const primary = windows.filter(w => w.mode === mode && !w.diagnostic);
    const extra = windows.filter(w => w.mode === mode && w.diagnostic);
    const events = primary.flatMap(w => w.cells.map(c => {
      const page = w.step.document === "related" ? "second page" : "homepage";
      if (c.window === "later") return c.text.replace("on a later page", "later on the " + page);
      return c.window === "page" ? c.text.replace("on the page", "on the " + page) : c.text;
    }));
    const { confirmations: confirmed, observed: saved } = refusalReadings(changed, opened, mode);
    const steps = action ? "Choice attempted " + changed.filter(s => s.visit && s.visit.observed.choice !== null).length +
      "/" + changed.length + ", confirmed " + confirmed.length + "/" + changed.length +
      ", saved on return " + saved.length + "/" + opened.length + " (planned trials). " : "";
    const sites = [...new Set(primary.flatMap(w => w.outside.sites))];
    const label = condition(file, mode);
    const answer = label + (trials === 1 ? " · one diagnostic profile" : "") + " · " + steps +
      "Matching responses " + events.join(", ") + "." +
      (permission ? " An advertising permission changed from denied to granted." : "") +
      (contrast ? " The default match did not repeat on the paired content pages." : "") +
      (sites.length ? " Outside responses across these visits included " + shown(sites) + "." : "") +
      extra.map(w => " Separate extra " + label + " diagnostic · " + w.cells[0].text + "." +
        (w.outside.sites.length ? " Outside responses on that visit included " + shown(w.outside.sites) + "." : "")).join("");
    return [{ mode, answer, contrast, permission, refs: [...primary, ...extra].flatMap(w => w.refs) }];
  });
  const intro = !eligible ? "The run or default coverage is incomplete. Compare individual observations only." :
    !active ? "The default visits did not establish a repeated match in these categories." :
      "Read each page and time window separately. A difference in these visits cannot establish a protective effect.";
  const answer = [intro, ...sections.map(s => s.answer)].join(" ");
  return {
    key: "visitor", question: "What changed in these visits?", answer, intro, sections, windows,
    limit: WINDOW_LIMIT + " Request fields can be unreadable even when a response is recorded.",
    next: WINDOW_NEXT, reader: READER, refs: sections.flatMap(s => s.refs)
  };
}

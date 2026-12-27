/** Reader-only comparisons. A request belongs to the window in which it
 * started. A route and a decoded request can be the same event. Count a
 * visit once and preserve both source rows. Recipient counters have no
 * per-request join, so they only appear for a whole visit. */
import { isThirdParty } from "../../domain-utils";
import { usable } from "./schedule";
import { readbackMatches } from "./consent";
import type { Variant } from "../journey/plan";
import { response } from "../journey/findings";
import { collectionEvidence, inChoiceWindow } from "./collection";
import { requestCoverageGap } from "./coverage";
import { condition, count, ratio, shown, type Metric, type Reference, type Sample } from "./observations";
import type { Case, Visit } from "./record";

const windows = {
  before: "before the choice", pending: "between the choice and confirmation",
  confirmed: "after confirmation on the open page", return: "on reopening",
  page: "on the page", later: "on a later page", whole: "whole visit"
};
type Window = keyof typeof windows;
const available = (v: Visit, window: Window) =>
  (window !== "before" && window !== "pending" || v.observed.choice !== null) &&
  (window !== "pending" && window !== "confirmed" || v.observed.confirmed !== null);

function select(sample: Sample, window: Window): Reference & { tied?: boolean } {
  const v = sample.visit;
  if (!v || !available(v, window)) return { sample, matches: [] };
  const o = v.observed;
  let tied = false;
  const inside = ({ started }: { started: number }) => {
    if (window !== "before" && window !== "pending" && window !== "confirmed") return true;
    const result = inChoiceWindow(o, started, window);
    if (result === null) tied = true;
    return result;
  };
  const { matches, flows } = collectionEvidence(v);
  return { sample, matches: [...matches, ...o.requests.filter(r =>
    r.kind === "account-flow" || r.kind === "stripe-signal")].filter(inside), flows: flows.filter(inside), tied };
}

const success = (ref: Reference) => !!ref.flows?.length || ref.matches.some(response);
function traffic(group: Sample[], window: Window) {
  const refs = group.map(s => select(s, window));
  const observed = group.filter(s => s.visit && available(s.visit, window)).length;
  const qualified = refs.filter(({ sample: s }) => s.usable && s.visit && available(s.visit, window));
  const direct = refs.filter(r => !r.sample.usable && success(r));
  const tested = qualified.filter(r => success(r) || (!r.tied && !requestCoverageGap(r.sample) &&
    r.matches.every(m => m.delivery === "blocked-csp")));
  const metric: Metric = { yes: tested.filter(success).length, tested: tested.length, planned: group.length, refs };
  const unanswered = refs.filter(r => r.matches.some(m => !response(m) && m.delivery !== "blocked-csp"));
  const blocked = refs.filter(r => r.matches.some(m => m.delivery === "blocked-csp"));
  const reasons = refs.flatMap(r => {
    const s = r.sample;
    const why = !s.usable ? s.reasons.join(", ") : !s.visit || !available(s.visit, window) ? "missing time boundary" :
      r.tied ? "request and boundary in the same millisecond" : requestCoverageGap(s) ? "incomplete network or routes" : !tested.includes(r) ? "no confirmed response" : "";
    return why ? [s.id + " (" + why + ")"] : [];
  });
  const suffix = (refs.some(r => r.tied) ? " · same millisecond as a boundary, order unknown" : "") +
    (unanswered.length ? " · attempts without 2xx in " + unanswered.map(r => r.sample.id).join(", ") : "") +
    (blocked.length ? " · blocked by page policy in " + blocked.map(r => r.sample.id).join(", ") : "") +
    (direct.length ? " · 2xx also recorded in excluded " + direct.map(r => r.sample.id).join(", ") : "");
  return { window, observed, tied: refs.some(r => r.tied), usable: qualified.length, inconclusive: group.length - tested.length, metric, reasons,
    text: windows[window] + " " + ratio(metric) + suffix };
}

function inventory(group: Sample[], host: string) {
  const refs = group.map(sample => ({ sample, matches: [], recipients: sample.visit?.recipients.filter(r =>
    isThirdParty(host, r.site)) ?? [] }));
  const answered = refs.filter(r => r.recipients.some(d => d.responses));
  const sites = [...new Set(answered.flatMap(r => r.recipients.filter(d => d.responses).map(d => d.site)))].sort();
  const rows = refs.map(({ sample, recipients }) => {
    const replies = recipients.filter(d => d.responses).map(d => d.site);
    const attempts = recipients.filter(d => !d.responses).map(d => d.site);
    const gap = !sample.usable || sample.visit?.incompleteNetwork;
    return sample.id + " · " + (replies.length ? "2xx from " + shown(replies) + (gap ? " (partial)" : "") :
      gap ? "outside responses unknown" : "no outside 2xx recorded") +
      (attempts.length ? " · attempts without 2xx at " + shown(attempts) : "");
  });
  // Align inventory rows on exact destinations within this page and
  // condition. Missing receipts have a lower bound only when the inventory
  // is incomplete. Never treat a missing visit as a measured zero.
  const targets = [...new Set(refs.flatMap(r => r.recipients.map(d => d.site)))].sort();
  const details = targets.map(site => {
    const evidence = refs.map(r => ({ ...r, recipients: r.recipients.filter(d => d.site === site) }));
    const values = evidence.map(({ sample, recipients }) => {
      const item = recipients[0];
      const gap = !sample.usable || !sample.visit || sample.visit.incompleteNetwork;
      if (!item && gap) return sample.id + " unknown";
      const numbers = (item?.responses ?? 0) + " of " + (item?.attempts ?? 0);
      return sample.id + " " + numbers + (gap ? " recorded (partial)" : "");
    });
    return { site, detail: site + " · " + values.join(", "), refs: evidence };
  });
  return { refs, sites, rows, details };
}

export const WINDOW_LIMIT = "Counts are visits with a 2xx response to a recognized analytics, ad, account or payment request, grouped by request start. A response may be cached. Outside domains cover the whole visit. Their counters cannot identify fields, purpose or server storage.";
export const WINDOW_NEXT = "Compare the request times, response status and saved state in the cited visits. Check the complete recipient list for other traffic.";
export const DESTINATION_COUNTS = "Outside destinations · 2xx responses out of attempts in each visit. Both counts cover the whole visit. Partial rows can miss responses.";
export const READER = "sbl-reader/2";

export function visitWindows(file: Case, samples: Sample[]) {
  const host = new URL(file.origin).hostname;
  const groups = new Map<string, Sample[]>();
  for (const s of samples) {
    if (s.profile < 0 || s.mode === "markers") continue;
    const key = [s.mode, s.step.document, s.step.role, !!s.diagnostic].join("-");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }
  return [...groups.values()].map(group => {
    const { mode, step, diagnostic } = group[0];
    const change = (step.role === "settings" || step.role === "opt-out") && !["untouched", "preview"].includes(mode);
    const reopened = step.role === "reopened" || step.role === "opt-out-reopened";
    const later = step.role === "page" && samples.some(s => s.profile === group[0].profile &&
      (s.step.role === "settings" || s.step.role === "opt-out"));
    const parts: Window[] = change ? ["before", "pending", "confirmed"] :
      [reopened ? "return" : later ? "later" : step.role === "page" ? "page" : "whole"];
    const cells = parts.map(w => traffic(group, w));
    // A missing boundary must not make an observed response disappear.
    if (change && cells.some(c => c.tied || c.observed < group.length)) cells.push(traffic(group, "whole"));
    const outside = inventory(group, host);
    const gaps = [...new Set(cells.flatMap(c => c.reasons))];
    const persistent = count(group, v => v.after ? v.after.persistent > 0 : null);
    const title = condition(file, mode) + " · " + step.path + (diagnostic ? " · extra diagnostic" :
      group.length === 1 ? " · single profile" : "") + (change ? " · choice" : reopened ? " · reopening" : "");
    const answer = cells.map(c => c.text).join(". ") + ". " + outside.rows.join(". ") + "." +
      (persistent.tested ? " Persistent cookies at the end · " + ratio(persistent) + "." : "") +
      (gaps.length ? " Coverage limits · " + gaps.join(", ") + "." : "");
    return { mode, diagnostic, step, group, cells, outside, question: title, answer,
      refs: [...group.map(sample => ({ sample, matches: [] })), ...cells.flatMap(c => c.metric.refs), ...outside.refs] };
  });
}

// A request decoding gap can disqualify the pair without erasing the
// preference snapshots. Never feed these direct observations into a test
// for traffic suppression. Keep incomplete or conflicting states unknown.
export function refusalReadings(fresh: Sample[], returns: Sample[], mode: Variant = "analytics-off") {
  const readable = (v: Visit) => usable(v) && !v.observed.gaps.some(g =>
    g === "control" || g === "confirmation" || g === "redirect");
  const negative = (v: Visit) => v.readback === v.afterChoice &&
    readbackMatches(mode, v.observed.after, v.afterChoice);
  const confirmed = (v: Visit) => v.observed.confirmed !== null && negative(v);
  const saved = (v: Visit) => v.beforeChoice === v.afterChoice &&
    readbackMatches(mode, v.observed.before, v.beforeChoice) && negative(v);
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
  return { summary, confirmations, observed, reversed, confirmed: count(fresh, confirmed), saved: eligible };
}

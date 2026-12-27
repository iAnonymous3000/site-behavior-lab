/** A clause can forbid one browser-observable action. Do not substitute
 * another product, a script, a different page or the time of the reply.
 * Counts here are visits. Positive direct observations survive lost
 * coverage, while incomplete reads cannot create negative results. */
import { response } from "../journey/findings";
import type { JourneyRequest } from "../journey/evidence";
import { inChoiceWindow } from "./collection";
import { incomplete } from "./coverage";
import { at, complete, count, ratio, type Metric, type Sample } from "./observations";
import type { Visit } from "./record";
import { refusalReadings } from "./visit-windows";

export type PassageStatus = "conditional-conflict" | "observed" | "not-observed" | "inconclusive" | "not-tested" | "outside";
export type Test = [label: string, metric: Metric];
export type Basis = { sample: Sample; pointer: string; observation: string };
export type Interpretation = {
  status: PassageStatus; question: string; assumption: string; counter: string;
  basis?: Basis;
};

function decision(tests: Test[], basis: Basis | undefined, conflict: boolean): PassageStatus {
  if (basis) return conflict ? "conditional-conflict" : "observed";
  if (!tests.some(([, m]) => m.planned)) return "not-tested";
  return tests.every(([, m]) => complete(m) && !m.yes) ? "not-observed" : "inconclusive";
}

function requestBasis(sample: Sample, row: JourneyRequest): Basis {
  const index = sample.visit!.observed.requests.indexOf(row);
  return { sample, pointer: sample.path + "/observed/requests/" + index,
    observation: sample.id + " · " + sample.step.path + " · GA4 format to " + row.destination +
      " at " + row.started + " ms · HTTP " + row.status };
}

function metric(samples: Sample[], select: (v: Visit, r: JourneyRequest) => boolean | null,
  eligible: (s: Sample) => boolean = () => true) {
  const rows = (v: Visit) => v.observed.requests.filter(r => r.kind === "ga4" && select(v, r));
  return count(samples, (v, s) => {
    if (!eligible(s)) return null;
    if (rows(v).some(r => r.owner === "page" && response(r))) return true;
    return incomplete(s) || v.observed.requests.some(r => r.kind === "ga4" &&
      (!r.complete || r.owner === "unattributed" || select(v, r) === null || (select(v, r) && r.delivery !== "blocked-csp" && !response(r)))) ? null : false;
  }, rows);
}

function first(m: Metric, eligible: (s: Sample) => boolean = () => true) {
  const direct = m.refs.flatMap(({ sample, matches }) => !sample.usable || !eligible(sample) ? [] :
    matches.filter(r => r.owner === "page" && response(r)).map(row => ({ sample, row })));
  // A same-site compatible endpoint is a lead. It cannot establish that
  // a specific third-party service was the recipient.
  const named = direct.find(d => d.row.destination === "google-analytics.com" && !d.row.sameSite);
  const hit = named ?? direct[0];
  return { basis: hit && requestBasis(hit.sample, hit.row), named: !!named };
}

function outcome(tests: Test[], interpretation: Interpretation, limit: string, next: string) {
  return { tests, interpretation, limit, next, task: "Compare visits" as const,
    observations: tests.flatMap(([, m]) => m.refs), review: !!interpretation.basis,
    answer: tests.map(([name, m]) => name + " · " + ratio(m) + ".").join(" ") };
}

export function cookieTest(rows: Sample[], quote: string) {
  const seconds = Number(/\b(\d+) days/i.exec(quote)![1]) * 86400;
  const group = at(rows, "default", "entry").filter(s => !s.diagnostic);
  const ttl = (v: Visit) => v.observed.after?.ttl.ga ?? null;
  const observed = group.flatMap(sample => {
    const left = sample.usable && sample.visit && ttl(sample.visit);
    return typeof left === "number" ? [{ sample, left }] : [];
  }).sort((a, b) => b.left - a.left);
  const m = count(group, v => {
    const left = ttl(v);
    return left === null ? null : left > seconds + 1;
  });
  const tests: Test[] = [["_ga remaining longer than the stated maximum at the end of a default homepage visit", m]];
  const high = observed[0];
  const basis = high && { sample: high.sample, pointer: high.sample.path + "/observed/after/ttl/ga",
    observation: high.sample.id + " · " + high.left + " seconds left at the closing snapshot" +
      (high.left === 100_000_000 ? " (measurement cap)" : "") + "." };
  return outcome(tests, {
    status: decision(tests, basis, !!m.yes), basis, question: "Did the remaining _ga lifetime exceed the stated maximum?",
    assumption: "The named _ga in the website’s cookie jar is the cookie the passage covers. Allow one second for rounding.",
    counter: !observed.length ? "No unambiguous persistent _ga lifetime was available." :
      "Shortest measured remaining lifetime · " + observed.at(-1)!.left + " seconds. Time may have elapsed before measurement."
  }, "Remaining browser lifetime cannot establish the original lifetime, renewal behavior or server retention.",
  "Compare the first write, domain, path, renewal and deletion rules for this cookie.");
}

export function fieldTest(rows: Sample[], quote: string) {
  const field = /title/i.test(quote) ? "page-title" : "page-location";
  const m = metric(at(rows, "default", "entry").filter(s => !s.diagnostic), (_, r) => r.fields.includes(field));
  const name = field === "page-title" ? "page title" : "page URL";
  const tests: Test[] = [["Default homepage visits with a value in the " + name + " field and an HTTP 2xx response", m]];
  const { basis, named } = first(m);
  const attempts = m.refs.filter(ref => ref.matches.some(r => !response(r)));
  return outcome(tests, {
    status: decision(tests, basis, named), basis,
    question: "Did the page send a value in the Google Analytics 4 " + name + " field and get a successful response (HTTP 2xx)?",
    assumption: "The field held the actual " + name + " and the responding domain belonged to the service named in the notice.",
    counter: (attempts.length ? "The field appeared on attempts without a 2xx response in " +
      attempts.map(r => r.sample.id).join(", ") + ". " : "") +
      (basis && !named ? "Only a compatible endpoint was matched. Its onward destination is unknown. " : "") +
      "The field could contain a placeholder. The recording keeps the field name and withholds the value."
  }, "A response could come from cache. Encoded or unreadable fields can hide a match.",
  "Check the request mapping and the recipient’s field configuration for these pages.");
}

export function choiceTest(rows: Sample[], quote: string, after: boolean) {
  const primary = rows.filter(s => s.mode === "analytics-off" && !s.diagnostic);
  const choice = primary.filter(s => s.step.role === "settings");
  const reopened = primary.filter(s => s.step.role === "reopened");
  const state = refusalReadings(choice, reopened);
  const confirmed = (s: Sample) => state.confirmations.includes(s) && s.visit?.observed.after?.analytics === false;
  const saved = (s: Sample) => state.observed.includes(s) && s.visit?.observed.before?.analytics === false;
  const event = (r: JourneyRequest) => /page views/i.test(quote) ? r.events.includes("page_view") : r.events.length > 0;
  const during = (window: "before" | "pending" | "confirmed") => (v: Visit, r: JourneyRequest) =>
    event(r) && inChoiceWindow(v.observed, r.started, window);
  const before = metric(choice, during("before"), s => s.visit!.observed.choice !== null);
  const pending = metric(choice, during("pending"), confirmed);
  const open = metric(choice, during("confirmed"), confirmed);
  const tied = choice.some(s => s.visit?.observed.requests.some(r => r.kind === "ga4" && event(r) &&
    (r.started === s.visit!.observed.choice || r.started === s.visit!.observed.confirmed)));
  const returned = metric(reopened, (_, r) => event(r), saved);
  const tests: Test[] = [["Before the choice", before], ["While awaiting confirmation", pending],
    ["After confirmation on the open page", open], ["On reopening", returned]];
  const matches = after ? [first(open, confirmed), first(returned, saved)] : [first(before)];
  const positive = matches.find(m => m.named) ?? matches.find(m => m.basis);
  const basis = positive?.basis;
  const status = decision(after ? tests.slice(2) : tests.slice(0, 1), basis, after && !!positive?.named);
  return outcome(tests, {
    status, basis, question: after ? "Did a matching GA4 event receive a response after a verified refusal?" :
      "Did a GA4 event with a 2xx response start before the recorded choice?",
    assumption: after ? "The saved analytics setting covers this event and the responding Google Analytics domain. Use request start time." :
      "The first recorded interaction is only a time boundary. No earlier consent state can be inferred from a missing choice.",
    counter: state.summary + ". " + (tied ? "A request and a boundary share a millisecond. Their order is unknown. " : "") +
      (after && basis && !positive?.named ? "A compatible route may be a local relay. " : "") +
      "Check each window separately. A later quiet page cannot erase a prior event."
  }, "These counts require a page-owned event and a 2xx response. A refusal readback cannot establish legal consent, execution or later use.",
  "Match the saved category and event to the operator’s consent rules. Check the time of the request, confirmation and reopening.");
}

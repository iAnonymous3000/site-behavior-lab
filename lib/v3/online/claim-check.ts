/** A read-only, cited projection. All questions and answers are derived
 * from one verified study before any tool request is accepted. A caller
 * may select a disclosed passage and test, never submit a quote or verdict. */
import { check } from "../journey/shape";
import { response } from "../journey/findings";
import type { Analysis } from "./analysis";
import type { Bundle } from "./evidence";
import { ROUTE } from "./flow-findings";
import { noticeCoverage, type Reference } from "./observations";
import type { Basis, Interpretation } from "./passage-tests";
import { evidenceRows } from "./references";

export const CHECKER = "sbl-claim/2";
export const tests = ["product", "choice", "signal", "cookie", "field", "records", "scope"] as const;
type Test = typeof tests[number];
type Source = Analysis["source"];
type Passage = Source["statements"][number];
type Held = Source["withheld"][number];

function proposed(d: Passage): Test {
  if (d.task === "Request records") return "records";
  switch (d.kind) {
    case "ga-field": return "field";
    case "ga-expiry": case "no-cookies": case "no-third-party-cookies": return "cookie";
    case "dnt-ads": case "gpc-ads": case "dnt-metrics": case "dnt-unsupported": return "signal";
    case "choice-stop": case "analytics-consent": case "consent-before-tracking":
    case "ga-refusal": case "ga-consent": case "telemetry-opt-out": return "choice";
    default: return "product";
  }
}

// Strongest attributable row for a selected *product*. Never substitute
// an event for a container, a vendor host for a named script, or an
// embedded frame's analytics request for a top-level page request.
function product(d: Passage): Basis | undefined {
  const manager = d.kind === "tag-manager-use" || d.kind === "no-tag-manager";
  const analytics = d.kind === "no-google-analytics" || d.kind === "google-analytics-use" ||
    d.kind === "analytics-use" && /google analytics/i.test(d.quote);
  const route = manager ? "tag-manager" : analytics ? "google-analytics-tag" :
    d.kind === "government-analytics" ? "federal-analytics" : null;
  const refs = d.observations.filter(r => r.sample.usable && !r.sample.diagnostic);
  if (analytics) for (const { sample, matches } of refs) {
    const row = matches.find(r => r.kind === "ga4" && r.owner === "page" && response(r));
    if (row) return { sample, observation: sample.id + " · GA4-format response from " + row.destination + " · HTTP " + row.status,
      pointer: evidenceRows({ sample, matches: [row] })[0] };
  }
  if (route) for (const { sample, flows } of refs) {
    const flow = flows?.find(f => f.route === route && !f.via && f.script);
    if (flow) return { sample, observation: sample.id + " · " + ROUTE[route] + " from " + flow.site + " · HTTP " + flow.status,
      pointer: evidenceRows({ sample, matches: [], flows: [flow] })[0] };
  }
}

function interpret(d: Passage, test: Test): Interpretation {
  if (d.interpretation) return d.interpretation;
  const pending = d.tests.some(([, m]) => m.planned) ? "inconclusive" : "not-tested";
  if (test === "records") return {
    question: "What evidence would resolve this statement?", status: "outside",
    assumption: "A network observation alone cannot resolve the operator’s commitments.",
    counter: "Multiple uses of the same request are possible. " + d.limit
  };
  if (test === "signal" && (d.kind === "dnt-metrics" || d.kind === "dnt-unsupported")) {
    return {
      question: d.kind === "dnt-unsupported" ? "How did collection differ with Do Not Track?" :
        /analytics cookies/i.test(d.quote) ? "Was _ga present in a fresh profile with Do Not Track?" :
          "Which collection responses were recorded with Do Not Track?",
      status: pending, assumption: "Identify the features and purposes this statement covers.",
      counter: "A cookie or response can serve an unrelated purpose. A comparison cannot establish how a signal was processed."
    };
  }
  if (test === "signal") {
    const hit = d.signalLead?.refs.find(r => r.sample.mode === (d.kind === "gpc-ads" ? "gpc" : "dnt"));
    const flow = hit?.flows?.[0];
    const basis = hit && flow ? { sample: hit.sample, pointer: evidenceRows({ sample: hit.sample, matches: [], flows: [flow] })[0],
      observation: d.signalLead!.answer } : undefined;
    return {
      question: "Did the same script route respond with and without the named signal?",
      assumption: "A matched script route must serve the purpose named in the passage. The response cannot establish that purpose.",
      basis, status: basis ? "observed" : pending,
      counter: basis ? "Configuration can change without changing a script URL. Loading a script and sending an event are separate observations." :
        "A comparison needs a positive control on the same page, signal, route and visit order in both rounds."
    };
  }
  if (test === "product") {
    const basis = product(d);
    return {
      question: "Which product-specific request or script matched on the default homepage?",
      assumption: "A recognized route identifies a format. Confirm who operated it and which implementation the statement covers.",
      basis, status: basis ? "observed" : pending,
      counter: basis ? "A relay, a cached response or an inactive tag can produce a similar record. Check the other visits." :
        "A domain match alone cannot identify a product. Unrecognized formats and other pages remain open."
    };
  }
  return {
    question: test === "cookie" ? "Which browser storage observations bear on this statement?" :
      "What was observed in relation to the choice?",
    status: pending, assumption: "Match the named purpose, timing and control before attributing the observation.",
    counter: "A stored preference, a cookie name and the state used for a particular request can differ."
  };
}

function anchor(bundle: Bundle, d: Passage | Held) {
  const { sample } = d;
  const v = sample.visit!;
  const notice = v.notice!;
  const held = "statement" in d;
  const passage = held ? d.passage : { block: null, sha256: d.context?.sha256 };
  const context = held ? d.context : passage;
  const statement = held ? d.statement : d;
  return {
    schema: "sbl-claim/1" as const, proposer: "built-in rule", evidenceSha256: bundle.sha256, protocol: bundle.evidence.intent.version,
    origin: bundle.evidence.origin, studyStarted: bundle.evidence.startedAt,
    id: (held ? "scope-" : "statement-") + d.id, pointer: d.pointer, kind: statement.kind, quote: statement.quote,
    document: { id: sample.id, path: sample.step.path, pointer: sample.path + "/notice",
      date: v.detail?.review?.date ?? null, normalizedSha256: notice.sha256, truncated: notice.truncated,
      identified: !!notice.identified, location: held ? null : d.context?.location ?? null,
      passage: { block: passage.block, sha256: passage.sha256 ?? null },
      context: { block: context.block, sha256: context.sha256 ?? null } }
  };
}

function evidence(basis: Basis | undefined, refs: Reference[]) {
  const values = new Set<string>();
  if (basis) values.add(basis.pointer);
  for (const ref of refs) for (const path of evidenceRows(ref)) values.add(path);
  return { pointers: [...values].slice(0, 24), omitted: Math.max(0, values.size - 24) };
}

// A second document can qualify the first, including an opposing
// statement with a different grammar. Withhold the interpretation while
// preserving both quoted sources and the observed rows.
function related(a: Passage, b: Pick<Passage, "kind" | "quote">) {
  if (a.kind === b.kind) return true;
  const group = (s: typeof b) => {
    if (s.kind === "tag-manager-use" || s.kind === "no-tag-manager") return "gtm";
    return /google analytics/i.test(s.quote) ? "ga" : null;
  };
  const name = group(a);
  return !!name && name === group(b);
}

const challenge = "Check the publisher, date, exceptions, product and time window. Record any disagreement with the original rows.";
const attribution = "The quotation and scope come from recorded text. A match cannot establish a legal violation or compliance.";

/** Preserve the exact readings used by the two frozen experiments. A
 * measurement basis alone cannot resolve whether a clause applies. */
export function historicalChecks(bundle: Bundle, report: Analysis) {
  check(report.evidenceSha256 === bundle.sha256);
  const source = report.source;
  const incomplete = noticeCoverage(report.all).incomplete || report.study.truncated || !!source.gaps.length;
  const eligible = source.statements.map(d => {
    const anchorData = anchor(bundle, d);
    const test = proposed(d);
    const { question, status, basis, assumption, counter } = interpret(d, test);
    const duplicate = source.statements.some(other => other.sample !== d.sample && related(d, other)) ||
      source.withheld.some(other => related(d, other.statement));
    const exceptions = [
      ...(!d.sample.usable || !d.context ? ["The discovery visit or passage anchor is incomplete."] : []),
      ...(duplicate ? ["Another passage may qualify this statement."] : []),
      ...(status === "conditional-conflict" && !["notice", "web-notice"].includes(d.sample.step.document) ?
        ["The statement came from a supplementary page. Verify its scope in the website notice."] : []),
      ...(incomplete ? ["The linked documents or discovery coverage are incomplete."] : [])
    ];
    const measured = d.tests.map(([label, m]) => ({ label, yes: m.yes, tested: m.tested, planned: m.planned,
      inconclusive: m.planned - m.tested, slots: m.refs.map(r => r.sample.id) }));
    const blocked = !!exceptions.length && status !== "outside";
    return { ...anchorData, test, question, status: blocked ? "inconclusive" as const : status, exceptions,
      assumption, counter, measured, answer: d.answer, observation: basis?.observation ?? null,
      ...evidence(basis, d.signalLead?.refs ?? d.observations), limit: d.limit, next: d.next, challenge, attribution };
  });
  const held = source.withheld.map(d => ({
    ...anchor(bundle, d), test: "scope" as const, question: "Does this passage apply to this visit?",
    status: "inconclusive" as const, exceptions: [d.reasonText],
    assumption: "Who made this statement and when it applies remain unresolved.",
    counter: d.reasonText, measured: [], observation: null, answer: "Comparison withheld.",
    pointers: [d.pointer], omitted: 0, limit: "The full document may change the meaning of this sentence.",
    next: "Verify the original and check the surrounding clauses.", challenge, attribution
  }));
  return [...eligible, ...held];
}

export type HistoricalClaim = ReturnType<typeof historicalChecks>[number];
export const decisions = ["applies", "scope", "exception", "attribution", "timing", "uncertain"] as const;
export type Decision = typeof decisions[number];
export const reviewLabels: Record<Decision, string> = {
  applies: "Investigator confirmed applicability",
  scope: "Another page, product or audience",
  exception: "An exception or date may change the meaning",
  attribution: "The destination or purpose is uncertain",
  timing: "The choice or time window is uncertain",
  uncertain: "Applicability remains uncertain"
};

// Only a validated private case can supply decisions. No client option,
// site text, local tool call or scanner receipt supplies this judgement.
export type ScopeReview = {
  evidence: string; document: string; id: string; decision: Decision; superseded?: boolean; temporary?: boolean;
};

export function claimChecks(bundle: Bundle, report: Analysis, reviews: readonly ScopeReview[] = []) {
  return historicalChecks(bundle, report).map(c => {
    const matches = (r: ScopeReview) => r.evidence === bundle.sha256 && r.id === c.id &&
      r.document === c.document.normalizedSha256;
    // A temporary copy can pause a reading, never erase an objection or confirm scope.
    const prior = reviews.findLast(r => !r.temporary && matches(r));
    const review = prior && prior.decision !== "applies" ? prior :
      reviews.findLast(r => r.temporary && r.decision !== "applies" && matches(r)) ?? prior;
    const decision = review?.superseded ? undefined : review?.decision;
    const held = c.test === "scope" || !!c.exceptions.length;
    const confirmed = !held && decision === "applies";
    const challenged = !!decision && decision !== "applies";
    const scope = {
      state: challenged ? "disputed" : held ? "withheld" : confirmed ? "confirmed" : "unchecked",
      explanation: review?.temporary ? "Comparison paused. The supplied copy did not verify this passage." :
        challenged ? "Investigator objection · " + reviewLabels[decision] :
        held ? "Comparison withheld. Check the source and coverage." :
        confirmed ? reviewLabels.applies + " in an unsigned private case." :
        review?.superseded ? "Scope not checked against the later copy" : "Scope not checked"
    } as const;
    const status = challenged || held && c.status !== "outside" ? "inconclusive" as const :
      !confirmed && c.status === "conditional-conflict" ? "scope-unchecked" as const : c.status;
    return { ...c, schema: CHECKER, scope, status,
      attribution: "The scanner records observations. Applicability is a separate investigator judgement. " +
        "Neither establishes a legal violation or compliance." };
  });
}

export type Claim = ReturnType<typeof claimChecks>[number];
export function readingLabel(c: Claim) {
  return c.status === "scope-unchecked" ? c.scope.explanation : statusText[c.status] + " · " + c.scope.explanation;
}
export const statusText: Record<Claim["status"], string> = {
  "scope-unchecked": "Scope not checked",
  "conditional-conflict": "Possible conflict under the stated assumption",
  observed: "Browser observation recorded", "not-observed": "No match observed in the covered window",
  inconclusive: "Inconclusive", "not-tested": "Not tested", outside: "Outside browser observation"
};

export function selectClaim<T extends Pick<Claim, "id" | "test">>(deck: T[][], args: Record<string, unknown>) {
  if (Object.keys(args).sort().join(",") !== "passage,study,test") return null;
  const { study, passage, test } = args;
  if (typeof study !== "number" || !Number.isSafeInteger(study) || study < 1 || study > deck.length ||
      typeof passage !== "string" || passage.length > 32 || typeof test !== "string") return null;
  return deck[study - 1].find(d => d.id === passage && d.test === test) ?? null;
}

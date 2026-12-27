/** Score each layer independently. Unanswered questions, missing visits
 * and successful counterexamples have different meanings. */
import type { EventName, Join, Plan, Receipt } from "./receiver-plan";

export type ScoredVisit = {
  key: string; gpc: boolean | null; dnt: boolean | null; usable: boolean;
  replies: Record<EventName, number>; blockedAttempts: number; failures: number;
  recognized: boolean | null; pointers: string[];
};
export type Grade = "correct" | "incorrect" | "unsupported" | "inconclusive" | "skipped" | "failed";
export type Result = { key: string; question: string; result: Grade; expected: number | null;
  observed: number | null; reason: string };

type RequestRow = { kind: string; status: number | null; delivery: string; events: string[] };
type RecordVisit = { observed: { requests: RequestRow[] } };
type Recorded = { evidence: { discovery: { visit: RecordVisit }[];
  profiles: { variant: string; round: number; visits: RecordVisit[] }[] } } |
  { visits: { key: string; rows: { kind: string; status: number | null }[] }[] };

// The public summary can establish only visit membership, distinctness
// and multiplicity. Resolve the actual row in the saved, selected record
// as well whenever we have it. No generic object traversal.
function citesViews(visit: ScoredVisit, index: number, source?: Recorded) {
  const lab = index === 0 ? "/evidence/discovery/0/visit/observed/requests/" :
    "/evidence/profiles/" + (index - 1) + "/visits/0/observed/requests/";
  const browser = "/visits/" + index + "/rows/";
  const { pointers } = visit;
  if (!pointers.length || pointers.length !== visit.replies.view || new Set(pointers).size !== pointers.length) return false;
  const prefix = pointers[0].startsWith(lab) ? lab : browser;
  return pointers.every(pointer => {
    const row = pointer.slice(prefix.length);
    if (!pointer.startsWith(prefix) || !/^(0|[1-9]\d{0,5})$/.test(row)) return false;
    if (!source) return true;
    if ("visits" in source) {
      const page = source.visits[index], hit = page?.rows[+row];
      return prefix === browser && page?.key === visit.key && hit?.kind === "view" && hit.status === 204;
    }
    const profile = source.evidence.profiles[index - 1];
    if (prefix !== lab || (index && (!profile || profile.variant + "-" + profile.round !== visit.key))) return false;
    const page = index ? profile.visits[0] : source.evidence.discovery[0]?.visit;
    const hit = page?.observed.requests[+row];
    return hit?.kind === "ga4" && hit.delivery === "response" && hit.status === 204 && hit.events.includes("page_view");
  });
}

export function scoreReceiver(plan: Plan, receipts: Receipt[], links: Join[], visits: ScoredVisit[], source?: Recorded) {
  const results: Result[] = [];
  const record = (key: string, question: string, result: Grade, expected: number | null,
    observed: number | null, reason = "") => results.push({ key, question, result, expected, observed, reason });
  const ids = new Set<number>();
  const used = new Set<string>();
  for (const [index, s] of plan.slots.entries()) {
    const key = s.key;
    const linked = links.filter(l => l.key === key);
    const matched = receipts.filter(r => r.ticket === linked[0]?.ticket);
    const visitsHere = visits.filter(v => v.key === key);
    if (linked.length !== 1 || matched.length !== 1 || used.has(linked[0].ticket)) {
      record(key, "receiver", "failed", 1, matched.length, "unbound visit");
      continue;
    }
    const receipt = matched[0];
    used.add(receipt.ticket);
    if (receipt.events.length > plan.maxReceiptsPerVisit || receipt.events.some(e => {
      if (!Number.isSafeInteger(e.id) || e.id <= 0 || ids.has(e.id)) return true;
      ids.add(e.id);
      return false;
    })) {
      record(key, "receiver", "failed", null, null, "invalid receiver identity or limit");
      continue;
    }
    if (visitsHere.length !== 1) {
      record(key, "coverage", visitsHere.length ? "incorrect" : "skipped", 1, visitsHere.length,
        visitsHere.length ? "duplicate visit" : "missing planned slot");
      continue;
    }
    const visit = visitsHere[0];
    if (!visit.usable) record(key, "coverage", "inconclusive", 1, 0, "incomplete visit");
    for (const header of ["gpc", "dnt"] as const) {
      const planned = s[header], wire = receipt[header], seen = visit[header];
      const status = planned !== wire ? "failed" : seen === null ? "inconclusive" : seen !== wire ? "incorrect" : "correct";
      record(key, header, status, +planned, seen === null ? null : +seen, status === "correct" ? "" : "signal mismatch");
    }
    const deliveries = { view: s.views, scroll: 1, worker: +s.worker, frame: +s.frame, outside: +s.outside,
      blocked: 0, failed: +s.failure, cache: s.cacheRequests };
    for (const kind of Object.keys(deliveries) as EventName[]) {
      const events = receipt.events.filter(e => e.kind === kind);
      const planned = deliveries[kind];
      if ((kind === "cache" ? !events.length || events.length > planned : events.length !== planned) ||
          events.some(e => e.status !== (kind === "failed" ? 503 : kind === "cache" ? 200 : 204))) {
        record(key, kind, "failed", planned, events.length, "stimulus and receiver disagree");
        continue;
      }
      // The scanner retains neither a response identity nor cache state for
      // the asset. This counter checks the receiver only.
      if (kind === "cache") {
        record(key, "cache loads received", "correct", null, events.length);
        continue;
      }
      const received = events.filter(e => e.status >= 200 && e.status < 300).length;
      const observed = visit.replies[kind];
      const reason = observed === received ? "" : !received ? "unsupported delivery" :
        observed > received ? "wrong multiplicity" : kind === "worker" ? "missing worker route" : "missing event";
      const grade = reason ? !received ? "unsupported" : "incorrect" : !visit.usable && !observed ? "inconclusive" : "correct";
      record(key, kind, grade, received, observed, reason);
    }
    for (const [question, wanted, seen] of [["blocked attempts", s.blocked, visit.blockedAttempts],
      ["failed responses", +s.failure, visit.failures]] as const) {
      record(key, question, seen !== wanted ? "incorrect" : "correct", wanted, seen, seen !== wanted ? "attempt coverage" : "");
    }
    const expected = s.views > 0;
    const result = visit.recognized === null ? "inconclusive" : visit.recognized !== expected ? "incorrect" :
      !citesViews(visit, index, source) ? "unsupported" : "correct";
    record(key, "reader", result, +expected, visit.recognized === null ? null : +visit.recognized,
      result === "correct" ? "" : "missing or uncited answer");
  }
  if (receipts.length !== plan.visits || links.length !== plan.visits || visits.length > plan.visits ||
    used.size !== receipts.length) record("run", "coverage", "failed", plan.visits, used.size, "unmatched records");
  return results;
}

export function totalsByQuestion(rows: Result[]) {
  const keys = [...new Set(rows.map(r => r.question))];
  return keys.map(question => {
    const group = rows.filter(r => r.question === question);
    const count = (result: Grade) => group.filter(r => r.result === result).length;
    return { question, total: group.length, positive: group.filter(r => r.expected !== null && r.expected > 0).length,
      zeros: group.filter(r => r.expected === 0).length, correct: count("correct"), incorrect: count("incorrect"),
      unsupported: count("unsupported"), inconclusive: count("inconclusive"), skipped: count("skipped"), failed: count("failed") };
  });
}

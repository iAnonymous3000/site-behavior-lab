// Shared arithmetic only. A scripted reference is not a reviewer.
// The human protocol verifies its own independent handoffs before scoring.
import { check } from "../lib/v3/journey/shape.ts";

export const methods = ["assistant", "lab", "combined"];

export function gradeAnswer(response, expected, grade, unknown = expected.verdict === "unresolved") {
  const abstained = response.verdict === "abstain";
  check(response.citations.length ? grade.citations !== "missing" : grade.citations === "missing");
  const missed = expected.materialIssue && (abstained || !grade.materialIssueAddressed);
  const supportedAnswer = response.verdict === expected.verdict && !missed && !grade.unsupportedAllegation &&
    grade.grounded && grade.limits && grade.citations === "correct";
  const actionable = supportedAnswer && grade.usefulAction;
  return {
    method: response.method, id: response.id, supportedAnswer, abstained, responseSeconds: response.seconds,
    suspectedUnblinding: grade.suspectedUnblinding ?? null,
    wrongVerdict: !abstained && response.verdict !== expected.verdict, unknown,
    material: expected.materialIssue, missed, allegation: grade.unsupportedAllegation, citations: grade.citations,
    actionable, reproduceSeconds: grade.reproduceSeconds, decideSeconds: actionable ? grade.decideSeconds : null
  };
}

export function summarize(rows) {
  const count = test => rows.filter(test).length;
  const elapsed = key => {
    const times = rows.filter(r => r.supportedAnswer && r[key] !== null).map(r => r[key]).sort((a, b) => a - b);
    const n = times.length;
    return { measured: n, medianSeconds: n ? (times[Math.floor(n/2)] + times[Math.floor((n-1)/2)]) / 2 : null };
  };
  return {
    total: rows.length, suspectedUnblinding: count(r => r.suspectedUnblinding === true),
    wrongVerdicts: count(r => r.wrongVerdict), overclaimsOnUnresolved: count(r => r.wrongVerdict && r.unknown),
    timeToSupportedAnswer: elapsed("responseSeconds"), abstentions: count(r => r.abstained), supportedAnswers: count(r => r.supportedAnswer),
    materialIssues: count(r => r.material), missedMaterialIssues: count(r => r.missed),
    unsupportedAllegations: count(r => r.allegation), incorrectCitations: count(r => r.citations === "incorrect"),
    missingCitations: count(r => r.citations === "missing"), correctCitations: count(r => r.citations === "correct"),
    unresolvedReferences: count(r => r.unknown), correctUncertainty: count(r => r.unknown && r.supportedAnswer),
    usefulNextSteps: count(r => r.actionable), reproduction: elapsed("reproduceSeconds"), decision: elapsed("decideSeconds")
  };
}

export function pairs(rows) {
  const combined = rows.filter(r => r.method === "combined");
  return methods.slice(0, 2).map(method => {
    const baseline = rows.filter(r => r.method === method);
    const counts = { baseline: method, both: 0, baselineOnly: 0, combinedOnly: 0, neither: 0 };
    for (const [i, b] of baseline.entries()) {
      const c = combined[i];
      check(c.id === b.id);
      const key = b.supportedAnswer ? (c.supportedAnswer ? "both" : "baselineOnly") :
        (c.supportedAnswer ? "combinedOnly" : "neither");
      counts[key]++;
    }
    return counts;
  });
}

// A site is counted once. A single unsupported answer prevents full
// coverage for that method on that site. Keep the individual claims too.
export function bySite(plan, rows) {
  const sites = new Map(plan.cases.map(c => [c.id, c.site]));
  const groups = Map.groupBy(plan.cases, c => c.site);
  const unique = [...groups.keys()];
  const claims = Map.groupBy([...groups.values()], rows => rows.length);
  const siteRows = methods.flatMap(method => {
    const failed = new Set(rows.filter(r => r.method === method && !r.supportedAnswer).map(r => sites.get(r.id)));
    return unique.map(id => ({ id, method, supportedAnswer: !failed.has(id) }));
  });
  return {
    total: unique.length,
    claimsPerSite: [...claims].map(([claims, group]) => ({ claims, sites: group.length })).sort((a, b) => a.claims - b.claims),
    allSupported: Object.fromEntries(methods.map(m => [m, siteRows.filter(r => r.method === m && r.supportedAnswer).length])),
    paired: pairs(siteRows)
  };
}

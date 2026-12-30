/** Closed questions about the entire approved baseline edition. No search
 * ranking, sample of examples, or parsing of the reader's prose. */
import { manifestDigest, publications, sourceUrl, type Published } from "./library";
import { cases, ledger, sourceAt } from "./questions";

const measures = {
  network: "Recorded request rows. Complete totals require both a complete log and a qualified visit. Requests alone do not confirm delivery.",
  typing: "Observed transmissions of synthetic values before submission. Only an exercised, eligible test can support a measured zero. A match cannot establish receipt. These baseline totals exclude separate form studies. Skipped tests cannot answer whether typed text was sent.",
  outside_hosts: "Distinct third-party hosts per visit with a final 2xx response. Excludes preflights, blocked rows and service-worker responses. Responses can be cached.",
  same_site_analytics: "Same-site requests matching analytics or ad patterns. Incomplete inspection can hide additional requests.",
  tracking: "Third-party requests classified as tracking. Classification cannot establish intent or delivery.",
  cookies: "Cookies recorded at the end of the visit. A cookie cannot establish later use or server retention."
};
const pairScope = "Support for comparing same-site analytics or ad patterns in one pair. Counts cannot establish cause, compliance or Do Not Track handling.";
const pairs = {
  gpc: "Global Privacy Control versus baseline. " + pairScope,
  blocking: "Simulated blocking versus baseline. " + pairScope,
  history: "Comparability with the earlier published baseline. Even a comparable pair cannot establish a trend."
};
type Measure = keyof typeof measures;
type Pair = keyof typeof pairs;
export type Metric = Measure | Pair;
export const metrics = Object.keys({ ...measures, ...pairs }) as Metric[];

const checks = ["/leadArm/probes", "/leadArm/phases", "/leadArm/conditions"];
export const evidence: Record<Metric, string[]> = {
  network: ["/leadArm/network", "/leadArm/probes/network", "/leadArm/phases"],
  typing: ["/leadArm/conditions/activeInputProbe", "/leadArm/keystrokes/fieldsTyped", "/leadArm/keystrokes/leaks",
    "/leadArm/probes/keystrokes", "/leadArm/probes/websockets", "/leadArm/probes/network", "/leadArm/phases"],
  outside_hosts: ["/leadArm/network", "/leadArm/probes/network", "/leadArm/phases"],
  same_site_analytics: ["/leadArm/beacons", "/leadArm/network", "/leadArm/probes/beacons", "/leadArm/probes/network", "/leadArm/phases"],
  tracking: ["/leadArm/summary/trackingRequests", "/leadArm/network", "/leadArm/probes/adblockLists", "/leadArm/probes/network", "/leadArm/phases"],
  cookies: ["/leadArm/cookies", "/leadArm/probes/cookies", "/leadArm/phases"],
  gpc: ["/leadArm/beacons", "/comparisonArms", "/comparisons"],
  blocking: ["/leadArm/beacons", "/comparisonArms", "/comparisons"],
  history: ["/scannedAt", "/provenance/scannerVersion", "/provenance", ...checks]
};

// Align each comparison with its actual visit, even when a different
// condition comes first or a raw comparison row was withheld.
export function comparisonFor(p: Published, condition: string) {
  const index = p.comparisons.findIndex(c => c.condition === (condition === "gpc" ? "GPC" : "Simulated blocking"));
  if (index < 0) return null;
  const comparison = p.comparisons[index];
  const [baseline] = p.observations.visits;
  const variant = p.observations.visits[index + 1];
  return { comparison, baseline, variant };
}

function pairResult(p: Published, metric: Pair) {
  if (metric === "history") {
    const earlier = p.earlier;
    return earlier ? { result: earlier.comparable ? "supported" : "withheld", earlier: sourceUrl(earlier),
      earlierMeasured: earlier.measured, reason: earlier.reason } : { result: "missing" };
  }
  const pair = comparisonFor(p, metric);
  if (!pair) return { result: "missing" };
  const { comparison, baseline, variant } = pair;
  const rows = { variant: variant.path, comparisonRow: variant.comparisonRow,
    ...(variant.localPreflight && { localPreflight: variant.localPreflight }) };
  return comparison.supported
    ? { result: "supported", ...rows, baselineCount: baseline.sameSiteRequests, variantCount: variant.sameSiteRequests }
    : { result: "withheld", ...rows, reason: comparison.answer };
}

// Incomplete positive observations are lower bounds. A missing count is
// never a measured zero, including when the raw array was empty.
function observed(eligible: boolean, count: number | null) {
  if (count === null || (!eligible && count === 0)) return { eligible, result: "unknown", count: null };
  return { eligible, result: !eligible ? "lowerBound" : count === 0 ? "measuredZero" : "positive", count };
}

function measurement(p: Published, metric: Measure) {
  const o = p.observations, first = o.visits[0];
  switch (metric) {
    case "network": return { ...observed(p.networkTotalsComplete, o.recordedRequests),
      probe: p.networkStatus, visitGaps: p.visitGaps, gapRows: first.gapRows ?? [] };
    case "typing": return { ...observed(o.checks.keystrokes.eligible, o.typing.observedTransmissions),
      probe: o.checks.keystrokes.status, fieldsTyped: o.typing.fieldsTyped };
    case "outside_hosts": return { ...observed(p.networkTotalsComplete, o.outsideHosts),
      example: p.questions.find(q => q.topic === "destinations")?.examples[0]?.pointer };
    case "same_site_analytics": return { ...observed(first.analyticsComplete, first.sameSiteRequests), examples: first.examples };
    case "tracking": return observed(o.trackingComplete, o.tracked);
    case "cookies": return observed(o.cookiesComplete, o.cookies);
  }
}

function edition() {
  const revision = publications[0]?.revision;
  return {
    baselines: publications.length, distinctSites: new Set(publications.map(p => p.domain)).size,
    dates: [...new Set(publications.map(p => p.measured.slice(0, 10)))].sort(),
    scanners: [...new Set(publications.map(p => p.scanner))],
    scope: "Current published desktop baselines only. Count each report once. Excludes reviews, earlier editions, directory listings and unpublished visits. No population inference.",
    manifest: revision ? sourceAt(revision, "public/v3/manifest.json") : "https://sitebehavior.org/v3/manifest.json",
    manifestSha256: manifestDigest, index: "https://sitebehavior.org/agents/investigations.json", corrections: ledger
  };
}

export function summarize(reports: Published[], metric: Metric) {
  if (metric === "gpc" || metric === "blocking" || metric === "history") {
    const results = reports.map(p => pairResult(p, metric));
    const count = (value: string) => results.filter(r => r.result === value).length;
    return { definition: pairs[metric], totals: { supported: count("supported"), withheld: count("withheld"), missing: count("missing") }, results };
  }
  const results = reports.map(p => measurement(p, metric));
  const count = (value: string) => results.filter(r => r.result === value).length;
  const eligible = results.filter(r => r.eligible).length;
  const probes = metric === "network" || metric === "typing" ? {
    probeStatus: Object.fromEntries(["complete", "partial", "skipped", "unavailable"].map(status =>
      [status, results.filter(r => "probe" in r && r.probe === status).length]))
  } : {};
  return { definition: measures[metric],
    interpretation: "Positive and measuredZero require complete counts. Also include lowerBound when counting sites with any observation. Unknown includes skipped checks.",
    totals: { eligible, ineligible: reports.length - eligible, ...probes,
    positive: count("positive"), measuredZero: count("measuredZero"), lowerBound: count("lowerBound"), unknown: count("unknown") }, results };
}

export function aggregate(metric: Metric) {
  const { results, ...summary } = summarize(publications, metric);
  return { metric, ...edition(), ...summary, indexRows: "/aggregates/" + metric, evidence: evidence[metric],
    sites: publications.map((p, i) => ({ domain: p.domain, measured: p.measured, source: sourceUrl(p), ...results[i] })) };
}

export function coverage() {
  return { ...edition(), indexRows: "/coverage", evidence: [...checks, "/leadArm/keystrokes", "/comparisonArms", "/comparisons"],
    guide: "Eligible means the visit and required probes qualified for that check. Ineligible means a complete probe lacked prerequisites. Typing is the keystrokes check. GPC and blocking concern same-site analytics. Use aggregate for totals, lookup for gaps, fetch for exact rows.",
    sites: publications.map(p => ({
      domain: p.domain, id: p.id, measured: p.measured, source: sourceUrl(p),
      checks: Object.fromEntries(Object.entries(p.observations.checks).map(([key, check]) =>
        [key, check.eligible ? "eligible" : check.status === "complete" ? "ineligible" : check.status])),
      completeCounts: (Object.keys(measures) as Measure[]).filter(metric => measurement(p, metric).eligible),
      ...(p.visitGaps.length > 0 && { visitGaps: p.visitGaps, gapRows: p.observations.visits[0].gapRows }),
      gpc: pairResult(p, "gpc").result, blocking: pairResult(p, "blocking").result, history: pairResult(p, "history").result
    })),
    reviews: cases.map(item => ({ domain: item.domain, measured: item.measured, source: item.source, ids: item.questions.map(q => q.id) }))
  };
}

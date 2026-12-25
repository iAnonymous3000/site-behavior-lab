/** Derive questions and answers from a *display-projected*, validated report.
 * No URLs, arbitrary event names, policies or page text in the machine export.
 * A beacon group can include redirect hops. Its count is NOT a count of
 * responses, and cannot be joined to individual redacted requests by time. */
import { isThirdParty } from "../domain-utils";
import { armCountDisplayV3, countProbeStatusV3, resolveBeaconCoverageV3 } from "./count-format";
import { visitFirstPartyV3 } from "./entity-evidence";
import { qualifyRecordedVisitV3 } from "./page-subject";
import { resolveArmComparisonsV3 } from "./scanner/summary";
import { beaconEvidenceIssueV3, completedPhaseV3, getContactIdentifierCategoriesV3, visitEvidenceGapsV3, type ReportHighlightV3, type ScanArmV3, type ScanReportV3 } from "./schema";
import { investigationQuestions } from "./investigation-questions";
import { typingEvidenceV3 } from "./typing-evidence";

// Use the same finding on screen and in both print formats. Lead with a failure or
// coverage limit before an observation, even on reports with older findings.
export function visitFindings(arm: ScanArmV3, highlights: readonly ReportHighlightV3[]) {
  const network = arm.probes.network;
  const incomplete = network.status === "complete" && Boolean(network.omittedCount || network.reason);
  const skipped = network.status === "skipped";
  const visible = highlights.filter(({ id }) => {
    if (skipped) return ["older-scanner-withheld", "visit-incomplete", "shields-unavailable"].includes(id);
    return !incomplete || (id !== "minimal-footprint" && id !== "third-party-footprint");
  });
  const failure = visible.find(({ id }) =>
    id === "visit-incomplete" || id === "shields-unavailable" || id === "network-unavailable"
  );
  if (!failure && (skipped || incomplete)) {
    return {
      title: skipped ? "The network check did not run." : "The request record is incomplete.",
      detail: skipped
        ? "This visit cannot tell us which other sites the page contacted."
        : "The request counts are lower bounds. Other connections may have gone unrecorded.",
      leadId: undefined, visible, remaining: visible
    };
  }
  const lead = failure ?? visible.find(({ id }) => id !== "older-scanner-withheld") ?? visible[0];
  return {
    leadId: lead?.id,
    title: lead?.title ?? "This visit produced no summary finding.",
    detail: lead?.detail ?? "Check which measurements were available before interpreting the evidence.",
    explainContacts: lead?.id === "third-party-footprint",
    visible, remaining: visible.filter((item) => item !== lead)
  };
}

export function printedFindings(arm: ScanArmV3, highlights: readonly ReportHighlightV3[]) {
  const { title, detail, remaining } = visitFindings(arm, highlights);
  return [{ title, detail }, ...remaining];
}

export const TRACKING_SCOPE = "The tracking count covers classified third-party requests. Same-site analytics are counted separately.";
export const BEACON_LIMIT = "A request pattern cannot establish who processed, stored or forwarded the data.";
const EVENTS = ["page_view", "scroll", "scroll_depth", "form_start", "form_submit", "click", "user_engagement"] as const;

function measure(value: number, usable: boolean, complete: boolean) {
  return usable && (value > 0 || complete) ? value : null;
}

function describeArm(report: ScanReportV3, recorded: ScanArmV3, i: number) {
  const arm = qualifyRecordedVisitV3(recorded, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest);
  const path = i === 0 ? "/leadArm" : "/comparisonArms/" + (i - 1);
  const site = visitFirstPartyV3(arm, report.canonicalDomain);
  const eligible = !visitEvidenceGapsV3(arm).length;
  const network = armCountDisplayV3(arm, "network");
  const lists = armCountDisplayV3(arm, "adblockLists");
  const allowed = !armCountDisplayV3(arm, "beacons").label;
  const coverage = resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons);
  let consistent = Boolean(site);
  let total = 0;
  let sameSite = 0;
  // Check that the retained requests could have supplied each group.
  // A host match can corroborate a count but cannot identify its event.
  const capacity = new Map<string, number>();
  const add = (name: string) => capacity.set(name, (capacity.get(name) ?? 0) + 1);
  if (arm.beacons.length) for (const row of arm.network) {
    if (!row.shields.blocked && !row.fromServiceWorker && row.method !== "OPTIONS") add(row.domain);
    for (const hop of row.redirectChain) if (URL.canParse(hop)) add(new URL(hop).hostname);
  }
  const groups = [];
  const hopEvidence = new Map<string, number[]>();
  arm.network.forEach((r,j) => {
    if (!r.status || r.fromServiceWorker || r.shields.blocked || r.method === "OPTIONS") return;
    if (!hopEvidence.has(r.domain)) hopEvidence.set(r.domain,[]);
    hopEvidence.get(r.domain)!.push(j);
  });
  for (const [index, b] of arm.beacons.entries()) {
    if (!allowed || coverage.reason === "beacon-evidence-invalid" || beaconEvidenceIssueV3(b) ||
        typeof b.endpointHost !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(b.endpointHost) ||
        b.firstPartyEndpoint === isThirdParty(site, b.endpointHost) ||
        (capacity.get(b.endpointHost) ?? 0) < b.requests || !Number.isSafeInteger(total + b.requests)) {
      consistent = false;
      continue;
    }
    capacity.set(b.endpointHost, capacity.get(b.endpointHost)! - b.requests);
    total += b.requests;
    if (b.firstPartyEndpoint) sameSite += b.requests;
    const labels = Array.isArray(b.events) ? new Set(b.events) : new Set<string>();
    const storage = new Set((Array.isArray(b.consentModeSignals) ? b.consentModeSignals : [])
      .map(s => s?.analyticsStorage));
    groups.push({
      index, path: path + "/beacons/" + index, sameSite: b.firstPartyEndpoint, requests: b.requests,
      ga4: b.format === "ga4", complete: b.complete, events: EVENTS.filter(name => labels.has(name)),
      onLoad: Array.isArray(b.phases) && b.phases.includes("passive-load"),
      duringScroll: Array.isArray(b.phases) && b.phases.includes("scroll-interaction"),
      contactFields: [...new Set(getContactIdentifierCategoriesV3(b.identifierCategories))],
      // Pointers are to responses from the same host, NOT to confirmed payloads.
      exampleResponsesAtHost: (hopEvidence.get(b.endpointHost) ?? []).slice(0,3).map(j => path + "/network/" + j),
      scrollDepths: Array.isArray(b.scrollDepths) ? [...new Set(b.scrollDepths.filter(d =>
        Number.isSafeInteger(d) && d >= 0 && d <= 100))].sort((a, b) => a - b) : [],
      analyticsStorage: (["granted","denied"] as const).filter(key => storage.has(key))
    });
  }
  const enough = allowed && eligible && !network.partial && consistent && countProbeStatusV3(coverage) === "complete";
  const sameSiteRequests = measure(sameSite, allowed && consistent, enough);
  const allRequests = measure(total, allowed && consistent, enough);
  const tracked = measure(arm.summary.trackingRequests, !lists.label, eligible && !lists.partial);
  const thirdParty = measure(arm.summary.thirdPartyRequests, !network.label, eligible && !network.partial);
  const blocked = arm.network.filter(r => r.shields.blocked).length;
  const typed = typingEvidenceV3(arm);
  const policy = arm.policy;
  const conditions = arm.conditions;
  const policySupported = policy && countProbeStatusV3(arm.probes.policy) === "complete" &&
    policy.truncated !== true && policy.textLength > 0 && eligible && conditions.policyCheck &&
    completedPhaseV3(arm, "policy-check");
  const answer = !consistent && allowed ? "The report lacks sufficient host evidence for its analytics counts." : sameSiteRequests
    ? (blocked && !network.label ? "The browser blocked traffic and still recorded same-site analytics patterns."
      : tracked === 0 ? "Same-site analytics appeared alongside a zero third-party tracking count."
      : "This visit included same-site analytics patterns.")
    : allRequests ? "The scanner recognized analytics or advertising requests."
    : !enough ? "There is too little evidence to rule out analytics requests."
    : tracked ? `No analytics message was decoded. ${lists.format(tracked)} third-party ${tracked === 1 ? "request met" : "requests met"} the tracking criteria.`
    : tracked === 0 ? "No matching analytics message was decoded and no third-party request met the tracking criteria."
    : "No analytics message was decoded. The third-party tracking count is unknown.";
  const cookie = armCountDisplayV3(arm,"cookies");
  return {
    visit: i + 1, path, answer, eligible, questions: investigationQuestions(arm,path,eligible),
    gpcRequested: conditions.gpcEnabled === true, gpcInPage: arm.gpcPageReadback === true ? true :
      arm.gpcPageReadback === false ? false : null,
    shields: conditions.shieldsMode === "standard" || conditions.shieldsMode === "aggressive" ? conditions.shieldsMode : "off",
    thirdParty, tracked, blocked: measure(blocked, !network.label, eligible && !network.partial),
    networkComplete: eligible && !network.label && !network.partial,
    trackingComplete: eligible && !lists.label && !lists.partial,
    cookies: measure(arm.cookies.length, !cookie.label, eligible && !cookie.partial),
    cookiesComplete: eligible && !cookie.label && !cookie.partial,
    analytics: { complete: enough, sameSiteRequests, allRequests, groups, unsupported: !consistent },
    clicked: arm.consent.interaction.clicked === true ? true : countProbeStatusV3(arm.probes.consent) === "complete" &&
      completedPhaseV3(arm, "consent-choice") ? false : null,
    typed: typed.exercised, inputMatches: typed.observed || (typed.covered && eligible ? 0 : null), inputComplete: typed.covered && eligible,
    policy: policy ? { complete: Boolean(policySupported), claims: (policySupported ? policy.claims : []).map(({ kind }, index) => ({
        topic: (["no-cookies","no-third-party-cookies","honors-gpc","no-selling-or-sharing"] as const)
          .find(c => c === kind) ?? "other", path: path + "/policy/claims/" + index
      })) } : null,
    evidence: ["network","beacons","probes","cookies","consent/interaction","keystrokes","policy","summary"].map(k => path + "/" + k)
  };
}

export type VisitFinding = ReturnType<typeof describeArm>;

function comparisonAnswer(a: VisitFinding, b: VisitFinding) {
  const n = a.analytics.sameSiteRequests;
  const m = b.analytics.sameSiteRequests;
  if (n === null || m === null) return null;
  if (n && m) return "Same-site analytics patterns appeared in both visits.";
  if (n) return !a.gpcRequested && a.shields === "off" ? "Only the baseline visit showed a same-site analytics pattern." :
    "Only the first visit showed a same-site analytics pattern.";
  if (m) return b.gpcRequested ? "Only the GPC visit showed a same-site analytics pattern." :
    "Only the comparison visit showed a same-site analytics pattern.";
  return "Neither visit showed a same-site analytics pattern.";
}

export function findingsV3(report: ScanReportV3) {
  const visits = [report.leadArm, ...report.comparisonArms].map((a, i) => describeArm(report, a, i));
  const comparisons = resolveArmComparisonsV3(report).map(({delta}, i) => {
    const first = visits[0], next = visits[i + 1];
    const supported = delta && delta.beaconsDelta !== null && first.analytics.complete && next.analytics.complete;
    return {
      visit: i + 2, comparable: Boolean(delta), answer: supported ? comparisonAnswer(first, next) : null,
      evidence: [first.path + "/beacons", next.path + "/beacons", "/comparisons"]
    };
  });
  return {
    schema: "sbl-visit-findings/1" as const, visits, comparisons,
    limits: [TRACKING_SCOPE, BEACON_LIMIT,
      "Counts describe recorded observations. Null means withheld. A partial positive is a lower bound.",
      "Each condition is a separate visit. Timing and page differences can change results.",
      "These visits do not test whether a saved refusal survives a reload or whether an identifier was reused."]
  };
}

export function visitSentence(v: VisitFinding) {
  const n = v.analytics.sameSiteRequests;
  const scope = v.analytics.complete ? "" : "At least ";
  const count = n === null ? "Same-site count unknown." :
    scope + n + " same-site " + (n === 1 ? "request matched" : "requests matched") + " analytics or ad patterns.";
  const tracking = v.tracked === null ? "Third-party tracking count unknown." :
    (v.trackingComplete ? "" : "At least ") + v.tracked + " third-party " +
    (v.tracked === 1 ? "request was" : "requests were") + " classified as tracking.";
  return count + " " + tracking;
}

/** Only authored text and numeric evidence pointers enter Markdown. */
export function findingsMarkdown(report: ScanReportV3) {
  const f = findingsV3(report);
  return [
    "## Did analytics requests use the site's own domains?", "",
    ...f.visits.map(v => "- Visit " + v.visit + " · " + visitSentence(v) +
      " See `" + v.path + "/beacons` and `" + v.path + "/network`."),
    ...f.comparisons.map(c => "- Visit 1 and visit " + c.visit + " · " + (c.answer ?? "Analytics comparison withheld.")),
    "", TRACKING_SCOPE, BEACON_LIMIT, "These comparisons cannot establish what happened after saving a refusal and reopening the page.",
    "",
    ...f.visits.flatMap(v => [
      "## Visit " + v.visit + " · Questions to check", "",
      ...v.questions.flatMap(q => ["### " + q.question, "", q.answer + " " + q.limit,
        "", "Evidence · " + q.evidence.map(p => "\u0060" + p + "\u0060").join(" · "), ""])
    ])
  ];
}

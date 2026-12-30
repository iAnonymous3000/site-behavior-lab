import { actions, actionNames, reviewedOn, studies, studiesFor, studyPage, studyReview, type Action, type Study } from "./action-studies";
import { archivedVisits, matchesDomain, publications, type Published } from "./library";
import { ledger } from "./questions";

type Historical = typeof archivedVisits[number];
const usable = (v: Historical) => v.status === "partial" || v.status === "recorded";
const earlier = archivedVisits.filter(usable);
const additional = earlier.filter(v => !publications.some(p => matchesDomain(v.domain, p.domain)));
const archiveLimit = "One earlier desktop visit with no banner choice. Counts are third-party request rows. " +
  "2xx excludes preflights and blocked requests. Responses can be cached. A matching domain alone cannot establish purpose. " +
  "No comparison to the current edition, later activity or inference about a person.";

export function archiveFinding(v: Historical) {
  const { id, domain, status, measured, sha256, thirdPartyRequests, thirdParty2xx, destinations } = v;
  const phrase = (n: number | null) => n === null ? "unknown" : (status === "partial" ? "at least " : "") + n;
  const finding = !usable(v) ? (status === "failed" ? "The visit failed." : "The recorded site or page differed from the requested scope.") +
    " Counts withheld." : "Third-party request rows · " + phrase(thirdPartyRequests) +
    ". Rows with 2xx responses · " + phrase(thirdParty2xx) + "." + (status === "partial" ? " The log was incomplete." : "");
  return { id, domain, measured, sha256, status, finding, thirdPartyRequests, thirdParty2xx, destinations,
    source: "https://sitebehavior.org/reports/" + id + ".json", schemaVersion: 1, gpc: v.gpc, ledger,
    rows: ["/baseline/conditions", "/baseline/summary", "/baseline/warnings", "/baseline/requests",
      ...(v.example === null ? [] : ["/baseline/requests/" + v.example])], limit: archiveLimit };
}

export function archiveFor(domain: string) {
  const v = archivedVisits.find(row => matchesDomain(row.domain, domain));
  return v ? archiveFinding(v) : null;
}

export function studyCitation(s: Study) {
  return { ...s, reviewed: reviewedOn(s), url: studyPage + "#" + s.id };
}

// Reuse the publisher's units, gaps and exact locator on every path to a
// banner study. A recorded zero, a missing arm and a saved choice differ.
function savedState(choices: NonNullable<Study["choices"]>) {
  return choices.savedStateVerified ? "The saved preference was verified." :
    "The study did not independently verify that the preference was saved.";
}

export function choiceAnswer(s: Study) {
  if (!s.choices) return {};
  return { answer: [s.publisher + " · " + s.locator + ".", s.scope, s.finding, savedState(s.choices),
    "These counts alone cannot show that a choice caused a change. They cannot establish effectiveness, data recipients or retention.", s.source].join(" ") };
}

export function studyText(s: Study) {
  return [s.kind === "statement" ? "Operator statement only" : s.publisher + " · " + s.coverage,
    s.scope, s.finding, s.limit, s.measured ? "Measured " + s.measured : "Measurement date unknown",
    s.published && "Published " + s.published, s.sourceTitle, s.publisher + " · " + s.locator, s.sourceScope, s.source,
    s.rows?.join(", "), "Reviewed " + reviewedOn(s),
    s.practicalStep && "Practical suggestion · " + s.practicalStep,
    s.sourceUpdate && [s.sourceUpdate.publisher, s.sourceUpdate.date, s.sourceUpdate.note, s.sourceUpdate.url].join(" · ")
  ].filter(Boolean).join("\n\n");
}

export function activityCoverage() {
  return { guide: studyPage, reviewed: studyReview,
    scope: "Separate sources and methods. Count domains within a row only. A partial record may cover only a page load. Operator statements supply context only. These records never enter baseline totals.",
    activities: actions.map(action => {
      const group = studies.filter(s => s.action === action);
      const domains = (status: Study["coverage"]) => [...new Set(group.filter(s => s.coverage === status).map(s => s.domain))];
      return { action, name: actionNames[action],
        observed: domains("observed"), partial: domains("partial"), untested: domains("untested"), statements: domains("context") };
    }),
    archive: { attempted: archivedVisits.length, recorded: earlier.filter(v => v.status === "recorded").length,
      partial: earlier.filter(v => v.status === "partial").length, withheld: archivedVisits.length - earlier.length,
      additionalSites: additional.length, domains: additional.map(v => v.domain), indexRows: "/archivedVisits", limit: archiveLimit } };
}

// A skipped baseline probe says nothing about a separate activity study.
export function typingGap(p: Published) {
  const { checks, typing } = p.observations;
  if (checks.keystrokes.status !== "skipped" || typing.fieldsTyped !== 0 ||
      typing.observedTransmissions !== null) return {};
  return { typingNote: "The " + p.measured.slice(0, 10) + " baseline skipped the typing test. " +
    "Whether text was sent before submission is unknown from that visit. " +
    "Neither page load traffic nor a search results page answers that question." };
}

// Keep action evidence separate even when the baseline happens to have
// matching keywords (e.g. a policy referring to consent or a skipped probe).
export function checkAction(domain: string, action: Action, p: Published | undefined) {
  const records = studiesFor(domain, action).map(studyCitation);
  const visit = action === "visit" && !p ? archiveFor(domain) : null;
  const status = records.find(s => s.coverage === "observed")?.coverage ??
    records.find(s => s.coverage === "partial")?.coverage ?? records[0]?.coverage ?? "missing";
  const hasProbe = action === "form" && p;
  const gap = hasProbe ? typingGap(p) : undefined;
  const comparison = action === "consent" ? consentComparison(records) : undefined;
  // A guide may mention what is technically possible. For a missing
  // study, make the evidence gap as prominent as the optional guide.
  const answer = comparison?.answer ?? (!records.length && gap?.typingNote);
  return { action, ...gap, ...(answer && { answer }),
    studies: records, studyCoverage: status,
    ...(action === "visit" && { historicalVisit: visit }),
    ...(hasProbe && { typing: { ...p.observations.typing, check: p.observations.checks.keystrokes,
      explanation: p.questions.find(q => q.topic === "typing")?.answer } }),
    limit: "Use the exact tested step and cite its publisher. Homepage traffic cannot establish behavior after an action. " +
      "Missing, untested and policy-only evidence cannot establish absence. Do not infer a person’s experience or unmeasured server activity.",
    ...(comparison && { comparison }) };
}

export function consentComparison(records: Study[]) {
  const banners = records.filter(s => s.action === "consent" && s.choices);
  const pair = banners.find(s => s.choices && s.choices.rejectMinusAccept !== null);
  if (!pair?.choices) return { ...(banners.length === 1 && choiceAnswer(banners[0])), supported: false,
    reason: "No eligible pair of reject and accept traffic measurements. Check the recorded clicks, saved settings and comparison limits separately." };
  return { ...choiceAnswer(pair), supported: true, study: pair.id, counts: pair.choices,
    limit: "Descriptive difference in the publisher’s tracker counts after reload. " + savedState(pair.choices) + " No causal inference." };
}

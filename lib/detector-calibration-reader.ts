import {
  calibrationRateProblems,
  detectorCalibrationMeasurementCondition,
  type DetectorCalibrationAnalysis,
  type DetectorCalibrationIneligibilityReason
} from "./detector-calibration";
import { DETECTOR_IDS, type DetectorId } from "./scan-report-v2";
import { evaluateDetectorCausalInputs } from "./detector-causal-inputs";
import { DETECTOR_REGISTRY_DIGEST, DETECTOR_VERSIONS } from "./measurement-kernel";
import { NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION } from "./scan-report-v2-r2-producer-contract";
import type { ReportView } from "./scan-report-views";

/** Keep every observation in scope. A rate needs compatible, complete inputs on every arm. */
export function reportDetectorScope(view: ReportView): {
  qualified: DetectorId[];
  rateApplicable: DetectorId[];
} {
  const ran = new Set<string>();
  let ledgerRecorded = false;
  for (const run of view.runs) {
    if (!run.detectors) continue;
    ledgerRecorded = true;
    for (const [id, entry] of Object.entries(run.detectors)) {
      if (entry.status === "complete" || entry.status === "partial") ran.add(id);
    }
  }
  const applicable = (id: DetectorId) => {
    // The private banner observation is absent from public reports. The
    // verified post-reload pixel arm is outside the passive study design.
    if (id === "consent-banner" || id === "pixel-events" || view.revision !== 2) return false;
    const condition = detectorCalibrationMeasurementCondition(id);
    return view.runs.length > 0 && view.runs.every(run => {
      const entry = run.detectors?.[id];
      return entry?.status === "complete" && entry.version === DETECTOR_VERSIONS[id] &&
        run.provenance?.methodologyVersion === NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION &&
        run.provenance.detectorRegistry.digest === DETECTOR_REGISTRY_DIGEST &&
        run.conditions.deviceKind === condition.device && !run.conditions.viewport.isMobile &&
        run.conditions.gpcEnabled === condition.gpcEnabled &&
        run.conditions.consentMode === condition.consentMode &&
        run.conditions.shieldsMode !== "block-simulation" &&
        run.quality.outcome === "complete" &&
        evaluateDetectorCausalInputs({ quality: run.quality, qualityFacts: run.quality.facts }, id).complete;
    });
  };
  return {
    qualified: ledgerRecorded ? DETECTOR_IDS.filter(id => ran.has(id)) : [...DETECTOR_IDS],
    rateApplicable: DETECTOR_IDS.filter(applicable)
  };
}

/**
 * What a REPORT READER may be told about a detector's measured accuracy.
 *
 * This exists because a report asserts things like "Behavioral fingerprinting
 * heuristics matched" with no indication anywhere on the page that no study
 * has ever measured how often that assertion is right. The absence read as
 * confidence. It is not; it is an unmeasured instrument.
 *
 * Two rules hold this module together.
 *
 * FAIL CLOSED. A rate is quotable only when the analyzer says the study is a
 * simple-random, blinded, release-bound sample estimate AND the approved
 * rate-publication policy would also accept it: every class denominator at or
 * above the policy minimum, and every Wilson interval inside the policy's
 * maximum half-width. Both numbers are imported from the same module the
 * release gate reads them from. Restating either here is the contract
 * duplication that lets two halves of one rule drift apart while both pass
 * their own tests.
 *
 * NEVER STORE THE ANSWER. Callers must derive this at render time from studies
 * re-analyzed against the CURRENT release identity, never from a value written
 * into a report. A study's eligibility is perishable by construction: the
 * analyzer binds it to the build commit that ran it (build-commit-mismatch
 * in lib/detector-calibration.ts), so any later build ends it unless the
 * verified measurement-candidate binding in lib/detector-calibration-source.ts
 * proves the build carries only evidence. The Brave-list comparison strips
 * `fetchedAt`, so a weekly refetch of identical lists does not. A rate
 * rendered from a stored string would keep asserting a number after the
 * analyzer stopped accepting it.
 */

export type DetectorCalibrationReaderState =
  /** A study measured this detector and its rates are publishable right now. */
  | "rates-published"
  /**
   * A publishable rate exists, but THIS run's evidence for the detector is not
   * the kind of evidence the rate was measured over.
   */
  | "rates-published-outside-this-run"
  /** A study names this detector but its re-analysis does not support a rate. */
  | "study-recorded-not-eligible"
  /** No committed study names this detector at all. */
  | "unmeasured";

export type DetectorCalibrationReaderClaim = {
  detector: DetectorId;
  state: DetectorCalibrationReaderState;
  studyId: string | null;
  /** The analyzer's own conditional-claim sentence; null unless publishable. */
  conditionalRateClaim: string | null;
  /** Machine reasons, kept verbatim so a checker can match the analyzer. */
  ineligibilityReasons: readonly DetectorCalibrationIneligibilityReason[];
};

/**
 * The approved rate-publication policy applied to one analysis.
 *
 * Deliberately stricter than `isEligibleCalibrationStatus`, which is only the
 * analyzer's design gate (Layer C). A study can be a clean sample estimate and
 * still be too small or too wide to publish; the release policy is what says
 * so, and a reader-facing rate has to clear the same bar as a released one.
 */
export function calibrationRatesQuotable(analysis: DetectorCalibrationAnalysis): boolean {
  return calibrationRateProblems(analysis).length === 0;
}

/**
 * Per-detector reader state over every committed study.
 *
 * When several studies name one detector, a publishable one wins; otherwise
 * the most recently sorted recorded study is reported, so a reader sees that
 * the detector HAS been studied and why the study does not carry a rate.
 */
export function detectorCalibrationReaderClaims(
  analyses: ReadonlyArray<DetectorCalibrationAnalysis>,
  detectors: ReadonlyArray<DetectorId> = DETECTOR_IDS
): DetectorCalibrationReaderClaim[] {
  return detectors.map((detector) => {
    const named = analyses.filter((analysis) => analysis.detector === detector);
    const quotable = named.find((analysis) => calibrationRatesQuotable(analysis));
    if (quotable) {
      return {
        detector,
        state: "rates-published",
        studyId: quotable.studyId,
        conditionalRateClaim: quotable.inference.conditionalRateClaim,
        ineligibilityReasons: []
      };
    }
    const recorded = named.at(-1);
    if (!recorded) {
      return {
        detector,
        state: "unmeasured",
        studyId: null,
        conditionalRateClaim: null,
        ineligibilityReasons: []
      };
    }
    return {
      detector,
      state: "study-recorded-not-eligible",
      studyId: recorded.studyId,
      conditionalRateClaim: null,
      ineligibilityReasons: [...recorded.ineligibilityReasons]
    };
  });
}

/**
 * Restrict published rates to the runs they can actually speak about.
 *
 * A calibration rate is measured over cases the study scored, and a study
 * scores only cases whose detector ledger says `complete`; a `partial` ledger
 * is censored as `eligibility-criteria-not-met`. So a rate says nothing about a
 * run whose evidence for that detector was truncated, failed or skipped, even
 * though the rate itself is perfectly valid.
 *
 * Without this the page would print "published accuracy is available for
 * cname-uncloaking" beside cname evidence that came from a truncated lookup the
 * study's own rules exclude: a real number standing in for an inference it does
 * not support.
 *
 * Fails closed. A detector absent from `rateApplicable` can never be promoted,
 * so a caller that cannot establish completeness (a v1 report has no ledger)
 * quotes nothing.
 */
export function withRunApplicability(
  claims: ReadonlyArray<DetectorCalibrationReaderClaim>,
  rateApplicable: ReadonlySet<DetectorId>
): DetectorCalibrationReaderClaim[] {
  return claims.map((claim) =>
    claim.state === "rates-published" && !rateApplicable.has(claim.detector)
      ? { ...claim, state: "rates-published-outside-this-run" as const }
      : claim
  );
}

/**
 * Plain-language grouping of the analyzer's 20 ineligibility reasons.
 *
 * The raw tokens stay on the claim for anyone checking the analyzer; this is
 * only the sentence a non-specialist reader gets. Unknown reasons fall through
 * to the token itself rather than being dropped, so a reason added to the
 * analyzer can never silently disappear from the reader surface.
 */
export function calibrationIneligibilitySummary(
  reasons: ReadonlyArray<DetectorCalibrationIneligibilityReason>
): string | null {
  if (reasons.length === 0) return null;
  const groups: string[] = [];
  const add = (text: string) => {
    if (!groups.includes(text)) groups.push(text);
  };
  for (const reason of reasons) {
    if (reason === "measurement-condition-unbound") {
      add("it predates the schema that binds an exact measurement condition");
    } else if (reason === "censored-cases-present") {
      add("some of its cases could not be captured");
    } else if (
      reason === "no-complete-cases" ||
      reason === "missing-positive-reference-denominator" ||
      reason === "missing-negative-reference-denominator"
    ) {
      add("it recorded too few labeled cases in at least one class");
    } else if (reason === "planned-denominator-mismatch") {
      add("its recorded cases do not match the number it declared");
    } else if (reason.endsWith("-unavailable")) {
      add("its exact build or runtime identity could not be verified");
    } else if (reason.endsWith("-mismatch")) {
      add("it was collected under a different build, instrument or list revision");
    } else {
      add(reason);
    }
  }
  return groups.join("; ");
}

/**
 * The one sentence a report prints about detector accuracy.
 *
 * Single-sourced the same way `coverageBoundarySentence()` and
 * `claimBoundaryParagraph()` are: the report, the print stylesheet and the PDF
 * all render this exact string, so the three surfaces cannot drift into making
 * different promises about the same evidence.
 */
export function detectorCalibrationReaderSentence(
  claims: ReadonlyArray<DetectorCalibrationReaderClaim>
): string {
  const published = claims.filter((claim) => claim.state === "rates-published");
  const recorded = claims.filter((claim) => claim.state === "study-recorded-not-eligible");
  const outside = claims.filter((claim) => claim.state === "rates-published-outside-this-run");
  const outsideNote =
    outside.length === 0
      ? ""
      : ` Published rates for ${outside.map(claim => claim.detector).join(", ")} do not apply to this visit. ` +
        "The report lacks complete evidence under the measured conditions.";

  if (published.length === 0) {
    const base = outside.length > 0
      ? "No published accuracy rate applies to this visit. A detector match here is a recorded observation."
      : "Detector accuracy is unmeasured. No calibration study currently publishes a precision or " +
        "recall for the detectors on this page. A detector match here is a recorded observation.";
    if (recorded.length === 0) return `${base}${outsideNote}`;
    // The per-reason detail stays on the claim and renders on the study
    // register. Spelled out here it ran to five clauses inside a sentence
    // whose job is to qualify the page, and buried the one fact a reader
    // needs: no rate is published.
    const names = recorded.map((claim) => claim.detector).join(", ");
    return (
      `${base} A study has been recorded for ${names} and does not support a published rate ` +
      `under the current build.${outsideNote}`
    );
  }

  const details = published.map(claim => `${claim.detector}. ${claim.conditionalRateClaim}`).join(" ");
  const remaining = claims.length - published.length - outside.length;
  const rest =
    remaining > 0
      ? ` The other ${remaining === 1 ? "detector" : `${remaining} detectors`} on this page ` +
        "still have no published rate."
      : "";
  return `Published detector accuracy is available for ${details}${rest}${outsideNote}`.trim();
}

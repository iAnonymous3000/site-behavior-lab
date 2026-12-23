import {
  consentPlatformForDomain,
  consentPlatformKindForDomain,
  detectConsentPlatform,
  type ConsentPlatform
} from "./consent-banner";
import {
  isCurrentlyCheckablePolicyClaim,
  POLICY_SHELL_SUSPECT_MAX_CHARS,
  policyUrlIsSiteRoot
} from "./privacy-policy";
import { captureLossAffectsScope } from "./capture-loss-detail-contract";
import {
  HEADLINE_PLATFORMS,
  crossSiteListenerDetection,
  fingerprintDetection,
  highEntropyDetections,
  isOperationalEntity,
  isTrackingEntity,
  isTrackingTrackerMatch,
  isUnclassifiedEntity,
  keystrokeLeakHashed,
  respondedTrackerEntityNames,
  scanLoadFailureStatus,
  scanPageSubjectUnverified,
  scanSuspectedChallengeOrSoftBlock,
  shieldsRunMeasurement,
  catalogEntitySummaries,
  singleSignalWebglDetections,
  trackerEntitySummaries,
  trackerOwnershipBreakdown,
  type CrossSiteListenerDetection,
  type ShieldsRunMeasurement,
  type TrackerEntitySummary,
  type TrackerOwnershipBreakdown
} from "./report-insights";
import {
  reviewedOrganizationForDomain,
  reviewedOwnershipRelationship,
  type ReviewedOwnershipRelationship
} from "./reviewed-ownership";
import {
  comparisonArmViews,
  displayRunView,
  familyCensoredOnRun,
  familyUnsupportedOnRun,
  LEGACY_CNAME_CANDIDATES_OMITTED_REASON,
  LEGACY_CNAME_LOOKUP_FAILED_REASON,
  LEGACY_CONSENT_BANNER_INCOMPLETE_REASON,
  LEGACY_CONSENT_INTERACTION_LEFT_SUBJECT_REASON,
  LEGACY_CONSENT_RELOAD_LEFT_SUBJECT_REASON,
  LEGACY_KEYSTROKE_PROBE_REQUEST_UNREAD_REASON,
  LEGACY_KEYSTROKE_PROBE_SUBJECT_LOST_REASON,
  LEGACY_KEYSTROKE_PROBE_TEST_INCOMPLETE_REASON,
  LEGACY_LISTENER_DETECTION_WITHHELD_REASON,
  LEGACY_PAGE_LEFT_SUBJECT_BEFORE_STATE_REASON,
  LEGACY_POLICY_LINK_CANDIDATES_REASON,
  requestEvidenceState,
  unsupportedEvidenceFamilies,
  type RequestEvidenceState,
  type OptionalLegacyEvidence,
  type ReportView,
  type RunView
} from "./scan-report-views";
import { runCensorshipNotes } from "./scan-report-censorship";
import {
  EVIDENCE_FAMILIES,
  type DetectorId,
  type EvidenceFamily
} from "./scan-report-v2";
import { R2_NAVIGATION_STATUS_UNREPRESENTABLE } from "./scan-report-v2-http-status";
import type { FingerprintDetectionSummary, PixelEventSummary, PrivacyPolicyClaim } from "./types";

/**
 * Structured report truth shared by every human-facing consumer.
 *
 * `ReportView` is the version-independent wire seam. `ReportFacts` is the
 * claim seam: it separates observations from interpretation, keeps evidence
 * availability family-scoped, and makes absence eligibility explicit. A
 * renderer may choose different prose, but it must not re-decide these facts.
 */

export type ReportSeverity = "ok" | "quiet" | "info" | "warn" | "loud";

/**
 * The reader-facing name of each severity, so rank is not carried by colour
 * alone (WCAG 1.4.1).
 *
 * The findings board rendered rank as a border hue and an icon tint, and the
 * icon is chosen per finding rather than per level, so the five levels shared
 * no shape, no text, and nothing in the prose that states which rank a card
 * holds. These are descriptions of what the evidence is, not verdicts about the
 * site: "review-worthy" says a person should look, which is the whole claim
 * this project makes. "ok" was "Nothing observed", which sat above cards that
 * report what was observed ("Google Analytics present, no remarketing signal",
 * fewer requests in a blocking visit); it says no flag was raised instead.
 */
export const REPORT_SEVERITY_LABELS: Record<ReportSeverity, string> = {
  loud: "Review-worthy",
  warn: "Worth checking",
  info: "Context",
  quiet: "Low signal",
  ok: "Not flagged"
};

export type EvidenceState = "complete" | "censored" | "unsupported";

export type EvidenceFamilyFact = {
  family: EvidenceFamily;
  state: EvidenceState;
  reasons: string[];
};

export type ReportClaimId =
  | "third-party-services"
  | "named-platforms"
  | "ga-remarketing"
  | "third-party-cookies"
  | "fingerprint-apis"
  | "session-recording-input-monitoring"
  | "keystroke-exfiltration"
  | "storage-keys"
  | "cname-cloaking"
  | "pixel-events"
  | "consent-banner"
  | "shields-blocked"
  | "privacy-policy";

export type ClaimBlocker =
  | "subject-not-established"
  | "family-censored"
  | "family-unsupported"
  | "evidence-unrecorded"
  | "detector-incomplete";

export type ClaimEligibility = {
  /** Whether a categorical absence may be attributed to the requested page. */
  allowed: boolean;
  blockers: ClaimBlocker[];
  families: EvidenceFamily[];
  detectors: DetectorId[];
  subjectScope: "requested-page" | "returned-document";
  /** Exact counts are unavailable under family or detector incompleteness. */
  exactCountAllowed: boolean;
  lowerBound: boolean;
  benchmarkAllowed: boolean;
};

export type RunSubjectFact = {
  kind: "requested-page" | "http-error" | "unverified" | "interstitial" | "failed";
  describesSubject: boolean;
  status: number | null;
  statusUnrepresentable: boolean;
  reasons: string[];
};

export type IdentitySource = "catalog" | "cmp" | "ownership" | "cname";

export type IdentityNamer = {
  source: IdentitySource;
  name: string;
  /**
   * Present when a consent-platform namer is a shared framework endpoint
   * (for example *.consensu.org): the name identifies the standard the host
   * serves, not the operator that ran it, so it does not count toward
   * operator-identity coverage and must not render as "operator identified".
   */
  kind?: "framework-endpoint";
};

export type IdentifiedHostFact = {
  host: string;
  requests: number;
  namers: IdentityNamer[];
  relationship: ReviewedOwnershipRelationship["kind"];
  /** Every exact third-party request-row catalog identity recorded for this host. */
  catalogMatches: TrackerEntitySummary[];
  /** Catalog classification remains separate from operator identity. */
  tracker: TrackerEntitySummary | null;
};

export type RunIdentityFacts = {
  catalogEntities: TrackerEntitySummary[];
  trackingEntities: TrackerEntitySummary[];
  operationalEntities: TrackerEntitySummary[];
  /** Services with an unresolved catalog category and no tracking-bearing assignment. */
  unclassifiedEntities: TrackerEntitySummary[];
  ownership: TrackerOwnershipBreakdown;
  respondedEntities: Set<string>;
  cmpNames: string[];
  cnameNames: string[];
  ownershipNames: string[];
  allNames: string[];
  outsideNames: string[];
  sameOrganizationNames: string[];
  majorPlatformNames: string[];
  hosts: IdentifiedHostFact[];
  identifiedHosts: string[];
  unidentifiedHosts: string[];
  cnameAliases: {
    host: string;
    cname: string;
    name: string;
    relationship: ReviewedOwnershipRelationship["kind"];
  }[];
  coverage: {
    thirdPartyHosts: number;
    identifiedHosts: number;
    unidentifiedHosts: number;
  };
};

/** A policy statement about cookies, beside the recorded count that cuts against it. */
export type PolicyCountConflict = {
  claim: "no-third-party-cookies" | "no-cookies";
  quote: string;
  /** Third-party cookies for a third-party statement; every cookie for a blanket one. */
  cookies: number;
};

export type RunPolicyFacts = {
  /**
   * Whether the stored policy read supports a comparison. "site-root" is a
   * homepage recorded as the policy, and "shell-suspected" a read short
   * enough to be the page before its policy loaded; neither is compared.
   */
  read: "none" | "site-root" | "shell-suspected" | "code-possible" | "compared";
  /** The stored statements this reader still compares; empty unless the read is compared. */
  checkableClaims: PrivacyPolicyClaim[];
  /**
   * The count comparisons that cut against a statement, the third-party one
   * first. The policy card warns on exactly these and the observed severity
   * ranks exactly these, so a headline cannot be calm over that card.
   */
  countConflicts: PolicyCountConflict[];
};

export type RunSignalFacts = {
  pixels: {
    withEventLabels: PixelEventSummary[];
    withIdentifiers: PixelEventSummary[];
  };
  fingerprint: {
    eventCount: number;
    apiFamilies: number;
    highEntropyDetections: FingerprintDetectionSummary[];
    /** WebGL detections recorded under the earlier single-signal rule: an observation, never a heuristic match. */
    singleSignalWebglDetections: FingerprintDetectionSummary[];
    sessionRecording: CrossSiteListenerDetection | undefined;
    inputMonitoring: CrossSiteListenerDetection | undefined;
    sessionReplayNames: string[];
    apiActivityObserved: boolean;
    listenerCoverageObserved: boolean;
    replayVendorObserved: boolean;
  };
  cookies: {
    total: number;
    thirdParty: number;
  };
  storage: {
    entries: number;
  };
  shields: {
    measurement: ShieldsRunMeasurement | null;
    severity: ReportSeverity;
  };
  policy: RunPolicyFacts;
  /**
   * The consent platform the pre-choice consent card names, or null. It is
   * read from the hosts of other sites only: on a consent vendor's own site
   * every request to the site itself matches the vendor's signature, the
   * page's own document first, and none of those shows consent tooling was
   * fetched. Null too on a visit asked to make a consent choice, whose story
   * the comparison card carries. The card renders exactly when this is set,
   * and the observed severity ranks it, so a headline cannot be calm over it.
   */
  consentPlatform: ConsentPlatform | null;
};

export type RunFacts = {
  run: RunView;
  subject: RunSubjectFact;
  evidence: Record<EvidenceFamily, EvidenceFamilyFact>;
  claims: Record<ReportClaimId, ClaimEligibility>;
  identity: RunIdentityFacts;
  signals: RunSignalFacts;
  censorshipNotes: string[];
  unsupportedFamilies: string[];
  requestEvidenceState: RequestEvidenceState;
  strongestObservedSeverity: ReportSeverity;
  /**
   * Deliberately conservative and corpus-independent. A calm headline is
   * eligible only when no positive review signal exists and every supported
   * evidence family completed. Corpus percentiles can therefore never promote
   * a metric under an already reassuring headline.
   */
  calmEligible: boolean;
};

export type ReportFacts = {
  view: ReportView;
  display: RunFacts;
  runs: RunFacts[];
  arms: { baseline: RunFacts; variant: RunFacts } | null;
  /** null on single reports; exact recorded subject identity on comparisons. */
  sameSubject: boolean | null;
};

type ClaimRequirement = {
  families: EvidenceFamily[];
  /**
   * A shared evidence family can carry independent detector products. When
   * present, known sibling losses can be excluded; unknown loss stays relevant.
   */
  familyDetails?: Partial<Record<EvidenceFamily, readonly string[]>>;
  /**
   * Frozen v1 has no loss ledger, so familyDetails cannot scope it. A listed
   * v1 quality reason censors only this claim's state for that family; the
   * family itself, and every sibling claim on it, stays as measured.
   */
  legacyReasons?: Partial<Record<EvidenceFamily, readonly string[]>>;
  optionalLegacyEvidence?: OptionalLegacyEvidence;
  detectors?: DetectorId[];
  count: "monotonic" | "snapshot" | "none";
};

/**
 * Claim-to-evidence relation. This replaces prose/regex guesses about which
 * family an absence card depends on.
 */
export const REPORT_CLAIM_REQUIREMENTS: Readonly<Record<ReportClaimId, ClaimRequirement>> = {
  "third-party-services": { families: ["requests"], count: "monotonic" },
  "named-platforms": { families: ["requests"], count: "monotonic" },
  "ga-remarketing": { families: ["requests"], count: "monotonic" },
  "third-party-cookies": { families: ["cookies"], count: "snapshot" },
  "fingerprint-apis": {
    families: ["fingerprinting"],
    detectors: ["fingerprint-heuristics"],
    count: "monotonic"
  },
  "session-recording-input-monitoring": {
    optionalLegacyEvidence: "fingerprintDetections",
    families: ["detector-output"],
    familyDetails: {
      "detector-output": ["public-fingerprint-detections"]
    },
    // Not listed on keystroke-exfiltration, although r2's shared detail
    // censors it: on v1 a keystroke recipient redacts to a host marker the
    // guard accepts, so this path never withholds a keystroke detection, and
    // the v1 line names only listener detections.
    // The consent line's reason too: r2 ends the fingerprint detector partial
    // when the click leaves the site, and the listener detections come from
    // the page state that line says was not used. The same holds when the
    // page left before its state was read with no click to blame.
    legacyReasons: {
      "detector-output": [
        "capture-loss:fingerprint-observer",
        LEGACY_LISTENER_DETECTION_WITHHELD_REASON,
        LEGACY_CONSENT_INTERACTION_LEFT_SUBJECT_REASON,
        LEGACY_PAGE_LEFT_SUBJECT_BEFORE_STATE_REASON
      ]
    },
    detectors: ["fingerprint-heuristics"],
    count: "none"
  },
  "keystroke-exfiltration": {
    optionalLegacyEvidence: "fingerprintDetections",
    families: ["detector-output"],
    familyDetails: {
      "detector-output": [
        "keystroke-probe",
        "keystroke-probe-capture",
        "public-fingerprint-detections"
      ]
    },
    // The v1 channels for an r2 keystroke detector that is not complete: a
    // request the probe stopped or could not read in full, a test it did not
    // complete for another cause, and a probe the subject loss skipped or
    // stopped. Each censors this claim alone; the incomplete probe's wider
    // reason reaches it through the family instead.
    legacyReasons: {
      "detector-output": [
        LEGACY_KEYSTROKE_PROBE_REQUEST_UNREAD_REASON,
        LEGACY_KEYSTROKE_PROBE_TEST_INCOMPLETE_REASON,
        LEGACY_KEYSTROKE_PROBE_SUBJECT_LOST_REASON
      ]
    },
    detectors: ["keystroke-exfiltration"],
    count: "none"
  },
  "storage-keys": { families: ["storage"], count: "snapshot" },
  "cname-cloaking": {
    optionalLegacyEvidence: "cnameCloaks",
    families: ["detector-output"],
    familyDetails: {
      "detector-output": ["cname-lookups", "public-cname-cloaks"]
    },
    // The v1 channels for r2's cname-lookups loss when candidates were left
    // past the lookup bound or a lookup failed: each withholds this claim
    // alone, found cloak or not.
    legacyReasons: {
      "detector-output": [LEGACY_CNAME_CANDIDATES_OMITTED_REASON, LEGACY_CNAME_LOOKUP_FAILED_REASON]
    },
    detectors: ["cname-uncloaking"],
    count: "none"
  },
  "pixel-events": {
    optionalLegacyEvidence: "pixelEvents",
    families: ["requests", "detector-output"],
    familyDetails: {
      "detector-output": ["pixel-decode", "public-pixel-events"]
    },
    detectors: ["pixel-events"],
    count: "monotonic"
  },
  "consent-banner": {
    families: ["requests", "detector-output", "consent-verification"],
    familyDetails: {
      "detector-output": ["consent-banner"],
      "consent-verification": ["consent-verification", "public-consent-observations"]
    },
    // The v1 channels for an r2 consent-banner detector that is not complete
    // and for a verification reload that left the site. Each censors this
    // claim alone, where r2 scopes the detector's loss to it and the reload's
    // loss falls on a family no other claim reads.
    legacyReasons: {
      "detector-output": [LEGACY_CONSENT_BANNER_INCOMPLETE_REASON],
      "consent-verification": [LEGACY_CONSENT_RELOAD_LEFT_SUBJECT_REASON]
    },
    detectors: ["consent-banner"],
    count: "none"
  },
  "shields-blocked": { families: ["requests"], count: "monotonic" },
  "privacy-policy": {
    optionalLegacyEvidence: "privacyPolicy",
    families: ["requests", "cookies", "detector-output"],
    familyDetails: {
      "detector-output": [
        "policy-link-candidates",
        "policy-visit",
        "public-policy-claims",
        "public-policy-entities"
      ]
    },
    // The v1 channel for r2's policy-link-candidates loss, which withholds
    // this claim alone, whether or not a policy was read.
    legacyReasons: {
      "detector-output": [LEGACY_POLICY_LINK_CANDIDATES_REASON]
    },
    detectors: ["privacy-policy"],
    count: "none"
  }
};

const SEVERITY_ORDER: ReportSeverity[] = ["ok", "quiet", "info", "warn", "loud"];

export function strongestReportSeverity(levels: readonly ReportSeverity[]): ReportSeverity {
  return levels.reduce(
    (strongest, level) =>
      SEVERITY_ORDER.indexOf(level) > SEVERITY_ORDER.indexOf(strongest) ? level : strongest,
    "ok"
  );
}

export function buildReportFacts(view: ReportView): ReportFacts {
  const runs = view.runs.map(buildRunFacts);
  const displayRun = displayRunView(view);
  const display = runs.find((facts) => facts.run === displayRun) ?? buildRunFacts(displayRun);
  const armViews = comparisonArmViews(view);
  const arms = armViews
    ? {
        baseline: runs.find((facts) => facts.run === armViews.baseline) ?? buildRunFacts(armViews.baseline),
        variant: runs.find((facts) => facts.run === armViews.variant) ?? buildRunFacts(armViews.variant)
      }
    : null;
  return {
    view,
    display,
    runs,
    arms,
    sameSubject: arms ? view.claims.decision?.sameSubject ?? false : null
  };
}

export function buildRunFacts(run: RunView): RunFacts {
  const subject = subjectFact(run);
  const evidence = Object.fromEntries(
    EVIDENCE_FAMILIES.map((family) => [family, evidenceFamilyFact(run, family)])
  ) as Record<EvidenceFamily, EvidenceFamilyFact>;
  const identity = identityFacts(run);
  const highEntropy = highEntropyDetections(run.evidence);
  const singleSignalWebgl = singleSignalWebglDetections(run.evidence);
  const sessionRecording = crossSiteListenerDetection(run.evidence, "session-recording");
  const inputMonitoring = crossSiteListenerDetection(run.evidence, "input-monitoring");
  const sessionReplayNames = identity.trackingEntities
    .filter((entity) => entity.categories.some((category) => category.toLowerCase().includes("session replay")))
    .map((entity) => entity.entity);
  const shieldsMeasurement = shieldsRunMeasurement(run);
  const shieldsSeverity = shieldsMeasurement
    ? shieldsMeasurement.count === 0
      ? "ok"
      : shieldsMeasurement.count >= 10
        ? "warn"
        : "info"
    : "ok";
  const signals: RunSignalFacts = {
    pixels: {
      withEventLabels: run.evidence.pixelEvents.filter((pixel) => pixel.events.length > 0),
      withIdentifiers: run.evidence.pixelEvents.filter((pixel) => pixel.advancedMatching.length > 0)
    },
    fingerprint: {
      eventCount: run.counts.fingerprintEvents,
      apiFamilies: new Set(run.evidence.fingerprintEvents.map((event) => event.api)).size,
      highEntropyDetections: highEntropy,
      singleSignalWebglDetections: singleSignalWebgl,
      sessionRecording,
      inputMonitoring,
      sessionReplayNames,
      apiActivityObserved:
        run.counts.fingerprintEvents > 0 || highEntropy.length > 0 || singleSignalWebgl.length > 0,
      listenerCoverageObserved: Boolean(sessionRecording || inputMonitoring),
      replayVendorObserved: sessionReplayNames.length > 0
    },
    cookies: { total: run.counts.cookies, thirdParty: run.counts.thirdPartyCookies },
    storage: { entries: run.counts.storageEntries },
    shields: { measurement: shieldsMeasurement, severity: shieldsSeverity },
    policy: policyFacts(run),
    consentPlatform:
      run.conditions.consentMode === "observe"
        ? detectConsentPlatform(run.evidence.domains.filter((domain) => domain.thirdParty))
        : null
  };
  const claims = Object.fromEntries(
    (Object.keys(REPORT_CLAIM_REQUIREMENTS) as ReportClaimId[]).map((claim) => [
      claim,
      claimEligibility(run, subject, evidence, REPORT_CLAIM_REQUIREMENTS[claim])
    ])
  ) as Record<ReportClaimId, ClaimEligibility>;
  // Only a selling/sharing comparison depends on the pixel detector.
  // A missing detector cannot substantiate a clean result for that claim.
  if (signals.policy.checkableClaims.some(claim => claim.kind === "no-selling-or-sharing")) {
    const pixel = claims["pixel-events"];
    const policy = claims["privacy-policy"];
    policy.allowed = policy.allowed && pixel.allowed;
    policy.blockers = [...new Set([...policy.blockers, ...pixel.blockers])];
    policy.detectors = [...new Set([...policy.detectors, ...pixel.detectors])];
    policy.families = [...new Set([...policy.families, ...pixel.families])];
  }
  const strongestObservedSeverity = observedSeverity(run, identity, signals);
  const calmClaimIds: ReportClaimId[] = [
    "third-party-services",
    "named-platforms",
    "third-party-cookies",
    "fingerprint-apis",
    "session-recording-input-monitoring",
    "keystroke-exfiltration",
    "cname-cloaking",
    "pixel-events",
    "consent-banner",
    "privacy-policy"
  ];
  const calmEligible =
    subject.describesSubject &&
    run.quality.outcome === "complete" &&
    calmClaimIds.every((claim) => claims[claim].allowed) &&
    strongestObservedSeverity === "ok";

  return {
    run,
    subject,
    evidence,
    claims,
    identity,
    signals,
    censorshipNotes: runCensorshipNotes(run),
    unsupportedFamilies: unsupportedEvidenceFamilies(run),
    requestEvidenceState: requestEvidenceState(run),
    strongestObservedSeverity,
    calmEligible
  };
}

/**
 * A cross-arm numeric delta is exact only when both runs measured that claim
 * exactly. The wire's broad detector-findings comparison family can still be
 * comparable when the same detector stopped in both arms; equal failure is
 * instrument parity, not a pair of measurements.
 */
export function comparisonArmsHaveExactClaimMeasurements(
  facts: ReportFacts,
  claim: ReportClaimId
): boolean {
  if (
    !facts.arms?.baseline.claims[claim].exactCountAllowed ||
    !facts.arms.variant.claims[claim].exactCountAllowed
  ) {
    return false;
  }
  const detectors = REPORT_CLAIM_REQUIREMENTS[claim].detectors ?? [];
  return detectors.every((detector) => {
    const baseline = facts.arms?.baseline.run.detectors?.[detector]?.version;
    const variant = facts.arms?.variant.run.detectors?.[detector]?.version;
    return Boolean(
      baseline &&
        variant &&
        baseline.toLowerCase() !== "unknown" &&
        variant.toLowerCase() !== "unknown" &&
        baseline === variant
    );
  });
}

/**
 * Why a claim's exact cross-visit delta is withheld, as the sentences the
 * comparison panel prints; empty when the delta is allowed. The gate below is
 * this list being empty, so the stated reason and the decision cannot part.
 *
 * A delta needs both visits' own measurements exact, the same recorded
 * detector version in both, and no blocker shared by every metric family.
 * Shared reasons are pair/environment constraints copied into every family by
 * the comparison evaluator; a detector-family-only reason can come from an
 * unrelated detector and must not flatten an exact sibling claim. Each
 * sentence names the cause the stored record gives: a visit whose format
 * never recorded the measurement is not said to have left it unfinished.
 */
export function comparisonExactClaimDeltaBlockers(
  view: Pick<ReportView, "claims">,
  facts: ReportFacts,
  claim: ReportClaimId,
  labels: { baseline: string; variant: string } = { baseline: "baseline", variant: "variant" }
): string[] {
  if (view.claims.pairComparison?.allowed !== true || !facts.arms) {
    return ["These two visits do not support a side-by-side comparison."];
  }
  const reasons: string[] = [];
  for (const arm of ["baseline", "variant"] as const) {
    const eligibility = facts.arms[arm].claims[claim];
    if (eligibility.exactCountAllowed) continue;
    reasons.push(
      eligibility.blockers.includes("evidence-unrecorded")
        ? `The record of the ${labels[arm]} visit does not hold this measurement.`
        : `The ${labels[arm]} visit did not complete this measurement, so it has no exact count.`
    );
  }
  const gates = view.claims.familyDeltas;
  const rulings = Object.values(gates ?? {});
  if (rulings.length === 0) {
    reasons.push("This pair carries no per-family comparison ruling.");
  } else {
    reasons.push(
      ...rulings[0].reasons.filter((reason) => rulings.every((gate) => gate.reasons.includes(reason)))
    );
  }
  if (!comparisonArmsHaveExactClaimMeasurements(facts, claim) && reasons.length === 0) {
    // Both counts are exact, so what fails is the detector version: absent,
    // unknown or different. A closed detector family already says which.
    const family = gates?.["detector-findings"];
    reasons.push(
      ...(family && !family.allowed && family.reasons.length > 0
        ? family.reasons
        : ["The two visits do not record the same version of this measurement's detector."])
    );
  }
  return reasons;
}

/** Whether a claim's exact cross-visit delta may be shown; see the blockers above. */
export function comparisonSupportsExactClaimDelta(
  view: Pick<ReportView, "claims">,
  facts: ReportFacts,
  claim: ReportClaimId
): boolean {
  return comparisonExactClaimDeltaBlockers(view, facts, claim).length === 0;
}

/**
 * Storage-key deltas render with the raw-counts family, but that gate is not
 * enough on its own. A v1 pair's raw-counts gate reads request eligibility
 * only, and the storage-snapshot loss stays out of it on purpose (it is not
 * request loss), so a pair whose storage read failed or was cut passes it
 * while neither storage count is exact. r2 gates storage inside raw-counts,
 * where this adds nothing.
 */
export function comparisonSupportsStorageDelta(
  view: Pick<ReportView, "claims">,
  facts: ReportFacts
): boolean {
  return (
    view.claims.familyDeltas?.["raw-counts"]?.allowed === true &&
    comparisonSupportsExactClaimDelta(view, facts, "storage-keys")
  );
}

export function retainedCountLabel(value: number, state: EvidenceState): string {
  return state === "censored" ? `≥${value.toLocaleString("en-US")}` : value.toLocaleString("en-US");
}

/** Human-facing numeric value for a claim whose measurement may be partial or unavailable. */
export function claimCountValue(
  value: number,
  eligibility: Pick<ClaimEligibility, "exactCountAllowed" | "lowerBound">
): number | string {
  if (eligibility.exactCountAllowed) return value;
  if (eligibility.lowerBound && value > 0) return `≥${value.toLocaleString("en-US")}`;
  return "Incomplete";
}

export function retainedCountPhrase(
  value: number,
  singular: string,
  plural: string,
  state: EvidenceState
): string {
  const noun = value === 1 ? singular : plural;
  return state === "censored"
    ? `at least ${value.toLocaleString("en-US")} retained ${noun}`
    : `${value.toLocaleString("en-US")} ${noun}`;
}

/**
 * Compact exact-match copy for host-level summaries.
 *
 * The compatibility `DomainSummary.tracker` slot cannot represent a shared
 * host carrying multiple request-row matches. Renderers use this helper over
 * `IdentifiedHostFact.catalogMatches`, keeping every exact name/category and
 * directing readers to the row-level evidence when the host is mixed.
 */
export function identifiedHostCatalogMatchLabel(
  host: IdentifiedHostFact | undefined
): string | null {
  const matches = host?.catalogMatches ?? [];
  if (matches.length === 0) return null;
  const labels = matches.map(
    (match) => `${match.entity}: ${match.categories.join(", ")}`
  );
  const label = matches.length === 1
    ? labels[0]
    : `${labels.join("; ")} (multiple exact matches; see request rows)`;
  const scope = hostCatalogMatchScope([{ label: "", host }]);
  return scope ? `${label} · ${scope}` : label;
}

/**
 * How much of a host's traffic its catalog label covers, for a comparison row
 * that prints one label beside a whole request count. Null when the label
 * covers every request of every visit given, or when no visit has a match.
 *
 * The counts come from the retained request rows, and the note says so: a
 * visit whose rows were cut can hold fewer matching rows than matching
 * requests. A visit with no retained row for the host keeps its summary's
 * own match for all of its requests, as the host fact does.
 */
export function hostCatalogMatchScope(
  sides: readonly { label: string; host: IdentifiedHostFact | undefined }[]
): string | null {
  const counted = sides.flatMap(({ label, host }) => {
    if (!host || host.requests === 0) return [];
    const matched =
      host.catalogMatches.length > 0
        ? host.catalogMatches.reduce((sum, match) => sum + match.requests, 0)
        : host.tracker?.requests ?? 0;
    return [{ label, matched, requests: host.requests }];
  });
  if (!counted.some((side) => side.matched > 0)) return null;
  const partial = counted.filter((side) => side.matched < side.requests);
  if (partial.length === 0) return null;
  return `catalog match on ${partial
    .map((side) => `${side.matched.toLocaleString("en-US")} of ${side.requests.toLocaleString("en-US")} ${side.label ? side.label + " " : ""}requests`)
    .join(" and ")} (by the retained request rows)`;
}

function evidenceFamilyFact(run: RunView, family: EvidenceFamily): EvidenceFamilyFact {
  const state: EvidenceState = familyUnsupportedOnRun(run, family)
    ? "unsupported"
    : familyCensoredOnRun(run, family)
      ? "censored"
      : "complete";
  return {
    family,
    state,
    reasons: run.quality.byFamily?.[family]?.reasons ?? []
  };
}

function subjectFact(run: RunView): RunSubjectFact {
  const failureStatus = scanLoadFailureStatus(run.status);
  if (failureStatus !== null) {
    return {
      kind: "http-error",
      describesSubject: false,
      status: failureStatus,
      statusUnrepresentable: false,
      reasons: [...run.quality.reasons]
    };
  }
  if (scanPageSubjectUnverified(run)) {
    return {
      kind: "unverified",
      describesSubject: false,
      status: run.status,
      statusUnrepresentable: false,
      reasons: [...run.quality.reasons]
    };
  }
  if (scanSuspectedChallengeOrSoftBlock(run)) {
    return {
      kind: "interstitial",
      describesSubject: false,
      status: run.status,
      statusUnrepresentable: false,
      reasons: [...run.quality.reasons]
    };
  }
  if (run.quality.outcome === "failed") {
    return {
      kind: "failed",
      describesSubject: false,
      status: run.status,
      statusUnrepresentable:
        run.quality.facts?.captureLoss.some(
          (loss) => loss.detail === R2_NAVIGATION_STATUS_UNREPRESENTABLE
        ) === true,
      reasons: [...run.quality.reasons]
    };
  }
  return {
    kind: "requested-page",
    describesSubject: true,
    status: run.status,
    statusUnrepresentable: false,
    reasons: [...run.quality.reasons]
  };
}

function claimEligibility(
  run: RunView,
  subject: RunSubjectFact,
  evidence: Record<EvidenceFamily, EvidenceFamilyFact>,
  requirement: ClaimRequirement
): ClaimEligibility {
  const blockers = new Set<ClaimBlocker>();
  const evidenceUnrecorded = requirement.optionalLegacyEvidence !== undefined &&
    run.unrecordedEvidence.includes(requirement.optionalLegacyEvidence);
  if (evidenceUnrecorded) blockers.add("evidence-unrecorded");
  if (!subject.describesSubject) blockers.add("subject-not-established");
  for (const family of requirement.families) {
    const state = claimFamilyState(run, evidence, family, requirement);
    if (state === "unsupported") blockers.add("family-unsupported");
    if (state === "censored") blockers.add("family-censored");
  }
  const detectors = requirement.detectors ?? [];
  const detectorStatuses = run.detectors
    ? detectors.map((detector) => run.detectors?.[detector]?.status ?? null)
    : [];
  const detectorIncomplete = detectorStatuses.some((status) => status !== "complete");
  if (detectorIncomplete) {
    blockers.add("detector-incomplete");
  }
  const familyStates = requirement.families.map((family) =>
    claimFamilyState(run, evidence, family, requirement)
  );
  const familyIncomplete = familyStates.some((state) => state !== "complete");
  const familyCensored = familyStates.some((state) => state === "censored");
  const familyUnsupported = familyStates.some((state) => state === "unsupported");
  // An unfinished detector's zero is not a measurement, so it may not be
  // published as an exact count or ranked against a population.
  //
  // Scoped to THIS CLAIM'S OWN detectors. Flattening it to every family the
  // registry touches censored unrelated measurements: `detector-output` is
  // shared, so an ordinary probe-disabled keystroke or policy detector would
  // have dragged down a completed pixel or CNAME claim that measured fine.
  // Only a PARTIAL detector supports a retained lower bound on its own.
  // Failed/skipped/unsupported can mean the measurement never ran, so absent
  // a recorded family loss they are unavailable rather than "at least zero."
  const detectorPartial =
    detectorStatuses.some((status) => status === "partial") &&
    detectorStatuses.every((status) => status === "complete" || status === "partial");
  const detectorUnavailable = detectorStatuses.some(
    (status) => status !== "complete" && status !== "partial"
  );
  const exactCountAllowed =
    requirement.count !== "none" && !familyIncomplete && !detectorIncomplete && !evidenceUnrecorded;
  return {
    allowed: blockers.size === 0,
    blockers: [...blockers],
    families: [...requirement.families],
    detectors: [...detectors],
    subjectScope: subject.describesSubject ? "requested-page" : "returned-document",
    exactCountAllowed,
    lowerBound:
      requirement.count === "monotonic" &&
      !evidenceUnrecorded &&
      !familyUnsupported &&
      !detectorUnavailable &&
      (familyCensored || detectorPartial),
    benchmarkAllowed:
      exactCountAllowed &&
      subject.describesSubject &&
      run.quality.outcome === "complete"
  };
}

function claimFamilyState(
  run: RunView,
  evidence: Record<EvidenceFamily, EvidenceFamilyFact>,
  family: EvidenceFamily,
  requirement: ClaimRequirement
): EvidenceState {
  const state = evidence[family].state;
  // Frozen v1 has no causal loss ledger. Preserve its legacy family state; a
  // legacy reason this claim names censors this claim alone. Optional evidence
  // omitted on that wire is handled separately above.
  if (!run.quality.facts) {
    if (state !== "complete") return state;
    return (requirement.legacyReasons?.[family] ?? []).some((reason) => run.quality.reasons.includes(reason))
      ? "censored"
      : state;
  }
  const details = requirement.familyDetails?.[family];
  if (!details) return state;
  const losses = run.quality.facts.captureLoss.filter((loss) => loss.family === family);
  if (losses.length === 0) return evidence[family].state;
  return losses.some((loss) => captureLossAffectsScope(loss, details))
    ? "censored"
    : "complete";
}

function identityFacts(run: RunView): RunIdentityFacts {
  const catalogEntities = catalogEntitySummaries(run.evidence);
  const trackingEntities = catalogEntities.filter(isTrackingEntity);
  const operationalEntities = catalogEntities.filter(isOperationalEntity);
  const unclassifiedEntities = catalogEntities.filter(isUnclassifiedEntity);
  const ownership = trackerOwnershipBreakdown(run.evidence, run.domain);
  // Responded stays row-derived on purpose: a host summary aggregates its
  // statuses across rows that can carry DIFFERENT entities, so the summary's
  // (tracker, statuses) pair cannot prove that ITS entity was the one that
  // responded. A party named only by a summary renders as dispatched-only.
  const respondedEntities = respondedTrackerEntityNames(run.evidence);
  const hosts: IdentifiedHostFact[] = [];
  const cmpNames = new Set<string>();
  const operatorCmpNames = new Set<string>();
  const ownershipNames = new Set<string>();

  for (const domain of run.evidence.domains) {
    if (!domain.thirdParty) continue;
    const namers: IdentityNamer[] = [];
    const exactHostEntities = trackerEntitySummaries({
      requests: run.evidence.requests.filter(
        (request) =>
          request.thirdParty && request.domain === domain.domain
      )
    });
    for (const entity of exactHostEntities) {
      namers.push({ source: "catalog", name: entity.entity });
    }
    if (
      domain.tracker &&
      !exactHostEntities.some((entity) => entity.entity === domain.tracker?.entity)
    ) {
      // The host's own summary named an entity no row carries. Impossible on
      // a reader-validated report, but locally constructed views render too.
      namers.push({ source: "catalog", name: domain.tracker.entity });
    }
    const cmp = consentPlatformForDomain(domain.domain);
    if (cmp) {
      cmpNames.add(cmp);
      if (consentPlatformKindForDomain(domain.domain) === "framework-endpoint") {
        namers.push({ source: "cmp", name: cmp, kind: "framework-endpoint" });
      } else {
        operatorCmpNames.add(cmp);
        namers.push({ source: "cmp", name: cmp });
      }
    }
    const owner = reviewedOrganizationForDomain(domain.domain);
    if (owner) {
      ownershipNames.add(owner);
      namers.push({ source: "ownership", name: owner });
    }
    // The historical domain summary can retain only one match for a shared
    // host. Keep the singular compatibility field only when the exact rows
    // support one unambiguous entity; `namers` above preserves every match.
    // With no retained rows at all, the summary's own match is the one
    // unambiguous identity the report recorded for this host.
    const tracker =
      exactHostEntities.length === 1
        ? exactHostEntities[0]
        : exactHostEntities.length === 0 && domain.tracker
          ? {
              entity: domain.tracker.entity,
              requests: domain.requests,
              domains: 1,
              categories: [domain.tracker.category]
            }
          : null;
    hosts.push({
      host: domain.domain,
      requests: domain.requests,
      namers: dedupeNamers(namers),
      relationship: reviewedOwnershipRelationship(run.domain, domain.domain).kind,
      catalogMatches: exactHostEntities,
      tracker
    });
  }

  // The Shields fallback records a domain in the entity slot. A filter-list
  // match does not identify an operator; retain it in the evidence and signal
  // finding, but never add that placeholder to the union of named operators.
  const cnameAliases = run.evidence.cnameCloaks.filter((cloak) => cloak.tracker.confidence === "curated").map((cloak) => ({
    host: cloak.host,
    cname: cloak.cname,
    name: cloak.tracker.entity,
    relationship: reviewedOwnershipRelationship(run.domain, cloak.host).kind
  }));
  const cnameNames = new Set(cnameAliases.map((cloak) => cloak.name));
  // Every consumer of these name sets makes an operator claim, and the
  // identity-conflict gate reads allNames as "operators the identity union
  // named", so a framework endpoint stays out here for the same reason it
  // stays out of outsideNames and identifiedHosts below: it names the
  // standard a host serves, not the operator that ran it. The consent card
  // still names the endpoint through its own consent-banner path.
  const allNames = new Set<string>([
    ...catalogEntities.map((entity) => entity.entity),
    ...operatorCmpNames,
    ...ownershipNames,
    ...cnameNames
  ]);
  const outsideNames = new Set<string>();
  const sameOrganizationNames = new Set<string>();
  for (const host of hosts) {
    const target =
      host.relationship === "same-organization" ? sameOrganizationNames : outsideNames;
    // Every consumer of these sets makes an operator claim ("operators were
    // identified", platform naming), and a framework endpoint names the
    // standard rather than an operator, so it stays out here for the same
    // reason it stays out of identifiedHosts below.
    for (const namer of host.namers) {
      if (namer.kind !== "framework-endpoint") target.add(namer.name);
    }
  }
  for (const alias of cnameAliases) {
    const target =
      alias.relationship === "same-organization" ? sameOrganizationNames : outsideNames;
    target.add(alias.name);
  }
  const majorPlatformNames = trackingEntities
    .map((entity) => entity.entity)
    .filter((name) => HEADLINE_PLATFORMS.includes(name))
    .sort();
  // A shared framework endpoint (kind: "framework-endpoint") names the
  // standard a host serves, not the operator that ran it, so a host whose
  // only namer is one cannot be counted as operator-identified: the CMP that
  // actually ran behind it stays unnamed.
  const hostOperatorIdentified = (host: IdentifiedHostFact) =>
    host.namers.some((namer) => namer.kind !== "framework-endpoint");
  const identifiedHosts = hosts.filter(hostOperatorIdentified).map((host) => host.host);
  const unidentifiedHosts = hosts.filter((host) => !hostOperatorIdentified(host)).map((host) => host.host);

  return {
    catalogEntities,
    trackingEntities,
    operationalEntities,
    unclassifiedEntities,
    ownership,
    respondedEntities,
    cmpNames: [...cmpNames].sort(),
    cnameNames: [...cnameNames].sort(),
    ownershipNames: [...ownershipNames].sort(),
    allNames: [...allNames].sort(),
    outsideNames: [...outsideNames].sort(),
    sameOrganizationNames: [...sameOrganizationNames].sort(),
    majorPlatformNames,
    hosts,
    identifiedHosts,
    unidentifiedHosts,
    cnameAliases,
    coverage: {
      thirdPartyHosts: hosts.length,
      identifiedHosts: identifiedHosts.length,
      unidentifiedHosts: unidentifiedHosts.length
    }
  };
}

function observedSeverity(
  run: RunView,
  identity: RunIdentityFacts,
  signals: RunSignalFacts
): ReportSeverity {
  const trackerCount = identity.trackingEntities.length;
  const thirdPartyHosts = run.counts.thirdPartyDomains;
  const cookieCount = run.counts.thirdPartyCookies;
  const listenerCorroborated =
    Boolean(signals.fingerprint.sessionRecording) &&
    signals.fingerprint.sessionReplayNames.some(name => identity.respondedEntities.has(name));
  const keystroke = fingerprintDetection(run.evidence, "keystroke-exfiltration");
  const pixelIdentifiers = run.evidence.pixelEvents.some((pixel) => pixel.advancedMatching.length > 0);
  const levels: ReportSeverity[] = [
    metricSeverity(trackerCount, 6, 12),
    metricSeverity(thirdPartyHosts, 15, 30),
    metricSeverity(cookieCount, 5, 12),
    signals.fingerprint.highEntropyDetections.length > 0
      ? "warn"
      : signals.fingerprint.eventCount > 0 || signals.fingerprint.singleSignalWebglDetections.length > 0
        ? "info"
        : "ok",
    signals.fingerprint.listenerCoverageObserved ? (listenerCorroborated ? "warn" : "info") : "ok",
    signals.fingerprint.replayVendorObserved ? "info" : "ok",
    signals.shields.severity,
    run.evidence.cnameCloaks.some((cloak) => isTrackingTrackerMatch(cloak.tracker))
      ? "warn"
      : run.evidence.cnameCloaks.length > 0
        ? "info"
        : "ok",
    pixelIdentifiers ? "warn" : run.evidence.pixelEvents.length > 0 ? "info" : "ok",
    // The two cards that read these facts take these levels at the least: a
    // count conflict makes the policy card warn, and the consent card is
    // never below info.
    signals.policy.countConflicts.length > 0 ? "warn" : "ok",
    signals.consentPlatform ? "info" : "ok",
    keystroke ? (keystrokeLeakHashed(keystroke.evidence.encodings) ? "loud" : "warn") : "ok"
  ];
  return strongestReportSeverity(levels);
}

/**
 * The first cross-check that does not publish a page shell as the policy.
 * Earlier ones read the policy page a fixed second after it began loading, so
 * a read could be the shell before a client-rendered policy arrived, or after
 * the scan's own proxy budget had refused the page's requests.
 */
const POLICY_READ_SETTLED_FROM = 9;

/** The recorded cross-check ordinal; v1 and non-Node producers count as oldest. */
export function policyCrossCheckOrdinal(version: string | undefined): number {
  const match = /^policy-text-cross-check@([1-9][0-9]{0,3})$/.exec(version ?? "");
  return match ? Number(match[1]) : 0;
}

function policyFacts(run: RunView): RunPolicyFacts {
  const policy = run.evidence.privacyPolicy;
  if (!policy) return { read: "none", checkableClaims: [], countConflicts: [] };
  // A homepage recorded as the policy supports neither an omission nor a
  // contradiction, and neither does a short read from a cross-check that did
  // not wait for the policy to load: a 612-character Khan Academy read
  // published "Google is not named" over a 27,886-character policy that names
  // it.
  if (policyUrlIsSiteRoot(policy.url)) return { read: "site-root", checkableClaims: [], countConflicts: [] };
  if (
    policyCrossCheckOrdinal(run.detectors?.["privacy-policy"]?.version) < POLICY_READ_SETTLED_FROM &&
    policy.policyTextLength < POLICY_SHELL_SUSPECT_MAX_CHARS
  ) {
    return { read: "shell-suspected", checkableClaims: [], countConflicts: [] };
  }
  // dca67976 through the fix in f7370fb5. v1 has no detector version,
  // and the fix landed inside an unreleased v2 detector version. Use the
  // recorded visit time, never a download date or user-supplied locator.
  const time = Date.parse(run.startedAt ?? "");
  if (time >= Date.parse("2026-07-24T06:18:34Z") && time < Date.parse("2026-09-23T11:41:27Z") &&
      policyCrossCheckOrdinal(run.detectors?.["privacy-policy"]?.version) < 7 &&
      (policy.mentionedEntities.length > 0 || policy.claims.length > 0)) {
    return { read: "code-possible", checkableClaims: [], countConflicts: [] };
  }
  const checkableClaims = policy.claims.filter(isCurrentlyCheckablePolicyClaim);
  const countConflicts: PolicyCountConflict[] = [];
  const noThirdPartyCookies = checkableClaims.find((claim) => claim.kind === "no-third-party-cookies");
  if (noThirdPartyCookies && run.counts.thirdPartyCookies > 0) {
    countConflicts.push({
      claim: "no-third-party-cookies",
      quote: noThirdPartyCookies.quote,
      cookies: run.counts.thirdPartyCookies
    });
  }
  // A blanket statement that cookies are not used is cut against by a cookie
  // of the site's own as much as by one of another site.
  const noCookies = checkableClaims.find((claim) => claim.kind === "no-cookies");
  if (noCookies && run.counts.cookies > 0) {
    countConflicts.push({ claim: "no-cookies", quote: noCookies.quote, cookies: run.counts.cookies });
  }
  return { read: "compared", checkableClaims, countConflicts };
}

function metricSeverity(value: number, elevated: number, high: number): ReportSeverity {
  if (value === 0) return "ok";
  if (value >= high) return "loud";
  if (value >= elevated) return "warn";
  return "info";
}

function dedupeNamers(namers: IdentityNamer[]): IdentityNamer[] {
  const seen = new Set<string>();
  return namers
    .filter((namer) => {
      const key = `${namer.source}:${namer.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
}

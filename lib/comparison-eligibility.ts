import type { ComparisonScanResult, ScanResult } from "./types";
import { archivedSubjectLimit } from "./archived-subject";
import {
  PAGE_SUBJECT_UNVERIFIED_WARNING,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING
} from "./bot-wall-classifier";
import { CONSENT_RESPONSE_FAILED_WARNING, CONSENT_INTERACTION_LEFT_SUBJECT_WARNING } from "./consent-subject-loss-warning";
import { CONSENT_RELOAD_FAILED_WARNING, ACTIVE_PROBE_SUBJECT_WARNING, CONSENT_RELOAD_SUBJECT_WARNING } from "./active-probe-subject-warnings";
import { legacyV1MethodologyIdentity } from "./legacy-methodology";
import { SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT } from "./shared-worker-ended-at-once";
import { displayHost, displayPublicUrl } from "./text-format";

/**
 * The single comparison-eligibility gate.
 *
 * Every consumer that turns a paired comparison into a claim (the headline
 * layer, the findings board, the directory metrics, the temporal compare
 * tools) must ask this module first, so a failed, blocked, request-censored,
 * or mismatched run can never produce definitive comparison wording in one
 * place while another still shows it.
 *
 * Intentionally dependency-light (types, the tiny v1 methodology-token
 * parser, and the reader's host and URL presenters) so it runs in the React
 * client, in server-side `generateMetadata`, and in the `next/og` route.
 */

export type ComparisonEligibility = {
  eligible: boolean;
  /** Human-readable reasons, empty when eligible. Each is a full sentence. */
  reasons: string[];
};

/**
 * Mirror of lib/scan-runtime MAX_RECORDED_REQUESTS (that module pulls in the
 * public-suffix list, which must stay out of the client bundle). A test pins
 * the two constants together.
 */
export const COMPARISON_REQUEST_CAP = 1_000;

/** Stable fragment of the ScanRequestBudget cap warning (see lib/scan-runtime.ts). */
const REQUEST_CAP_WARNING_FRAGMENT = "stopped recording or loading additional requests";
const RESPONSE_BYTE_CAP_WARNING_FRAGMENT = "stopped loading additional response bytes";
const UPLOAD_BYTE_CAP_WARNING_FRAGMENT = "stopped forwarding additional request bytes";
// These remain fragments rather than imports because comparison eligibility
// runs in client bundles. Importing scan-runtime or the Worker transformer
// would pull scanner-only dependencies into every report reader. Tests pin the
// fragments to the producer's exact warning vocabulary.
const GPC_WORKER_CAPTURE_LOSS_WARNING_FRAGMENT = "Web Workers while applying the simulated GPC signal";
const FINGERPRINT_OBSERVER_WARNING_FRAGMENT = "in-page fingerprint observer could not read one or more frames";
const FINGERPRINT_LISTENER_ATTRIBUTION_WARNING_FRAGMENT =
  "could not attribute every event listener to the script that registered it";
const FINGERPRINT_WORKER_REALM_WARNING_FRAGMENT = "could not read one or more Web Workers the page started";
// Not the opening: both lines open "The in-page fingerprint observer read
// every frame, but one or more", and each tail names its own heuristic.
const FINGERPRINT_CANVAS_EVIDENCE_WARNING_FRAGMENT = "used more canvases or drew more canvas text than it keeps";
const FINGERPRINT_CANVAS_FONT_EVIDENCE_WARNING_FRAGMENT = "measured more canvas text or fonts than it keeps";
// Not the tail: the listener-attribution line ends with the same "findings for
// this visit are incomplete" clause, so each predicate would fire on the other.
const LISTENER_DETECTION_WITHHELD_WARNING_FRAGMENT =
  "input-monitoring detections were withheld from this report";
const PIXEL_DECODE_WARNING_FRAGMENT =
  "recognized advertising-pixel request bodies could not be read in full";
const KEYSTROKE_PROBE_INCOMPLETE_WARNING_FRAGMENT =
  "synthetic form-input probe ended before it finished";
// Not the opening: every probe line begins "The synthetic form-input probe".
const KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING_FRAGMENT =
  "one or more requests that may have carried its test value";
const KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING_FRAGMENT = "probe did not complete its test";
const KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING_FRAGMENT =
  "stopped one or more navigations started while it ran";
// The closing sentence of the typed-field disclosure the probe adds when the
// page left the recorded site after it typed. Both admitted generations of the
// disclosure end with it; the retained form, which opens the same way, does not.
// Exported for lib/typing-disclosure.ts, which classifies the same ending for
// the report readers; the sentence is held once, here.
export const KEYSTROKE_PROBE_REQUESTS_OMITTED_WARNING_FRAGMENT =
  "Requests from this incomplete probe were omitted from the recorded request log and counts.";
// Not the opening: the probe's subject line also opens "The page left the
// recorded site".
const KEYSTROKE_PROBE_PAGE_LEFT_WARNING_FRAGMENT = "left the recorded site during the synthetic form-input probe";
const PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING_FRAGMENT = "before the scanner finished reading its state";
const AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING_FRAGMENT = "opened one or more new windows or tabs";
/**
 * A fragment of each line the scanner writes when its own route guard refuses
 * one of the page's requests: the host could not be verified as public (a
 * resolver failure or timeout, a private or non-default-port target, a URL
 * over the recorded length), or more such requests than it lists. The custom
 * label variant ("... as a public HTTP(S) URL") holds the first fragment too.
 * The non-HTTP(S) line holds neither: a request with another scheme was never
 * going to be a row of the HTTP request log. Substrings, like the other
 * request-family fragments here, so a line reads the same under a
 * comparison's run label; neither can occur inside a published address,
 * which holds no space.
 */
const ROUTE_GUARD_REQUESTS_BLOCKED_WARNING_FRAGMENTS = [
  "Blocked a request that could not be verified as ",
  "Blocked additional requests that could not be verified as public"
] as const;
const INVALID_UPSTREAM_RESPONSE_WARNING_FRAGMENT = "scan proxy rejected one or more invalid upstream responses";
const UNSETTLED_ROUTED_REQUEST_WARNING_FRAGMENT =
  "still being handled, so this visit's request evidence is incomplete";
const PROXY_TRAFFIC_BUDGET_WARNING_FRAGMENT = "connection and target safety budget";
const STORAGE_SNAPSHOT_WARNING_FRAGMENT = "could not read this page's storage in full";
const POLICY_LINK_SEARCH_WARNING_FRAGMENT = "search of this page for a privacy-policy link did not cover every link";
const CNAME_CANDIDATES_OMITTED_WARNING_FRAGMENT = "looked up CNAME records for only some of the first-party subdomains";
const CNAME_LOOKUP_FAILED_WARNING_FRAGMENT = "could not complete one or more CNAME lookups";
// The seven sentences consentInteractionWarning (lib/consent-interaction.ts)
// writes for a banner search or choice that did not complete, and observe
// mode's banner-visibility line. Fragments rather than an import: that module
// carries the whole control catalog, which does not belong in the client
// bundles this one reaches. A test pins each to the producer's sentence in
// both modes and holds the completed-search and click sentences out.
const CONSENT_BANNER_INCOMPLETE_WARNING_FRAGMENTS = [
  "the scan's time budget ran out before the banner search could run",
  "the banner search itself failed before it could complete",
  "no frame could be read to search for one",
  "reached the control search limit without finding a match",
  "clicked a control that never visibly responded",
  "so the search did not cover the whole page",
  "the page moved out from under the search before it finished",
  "could not complete its check for a visible cookie/consent banner"
] as const;

export function comparisonEligibility(report: ComparisonScanResult): ComparisonEligibility {
  const reasons: string[] = [];
  const arms: { label: string; run: ScanResult }[] = [
    { label: report.runLabels?.baseline ?? "baseline", run: report.baseline },
    { label: report.runLabels?.variant ?? "variant", run: report.variant }
  ];

  for (const { label, run } of arms) {
    const status = run.summary.status;
    if (typeof status === "number" && status >= 400) {
      reasons.push(`The "${label}" visit returned HTTP ${status}, an error or block page, not the real site.`);
    }
    // The unknown rule (RFC 3.2) applies to load state too: a visit with no
    // recorded HTTP status cannot be proven to have loaded the real site.
    if (status === null || status === undefined) {
      reasons.push(`The "${label}" visit recorded no HTTP status, so a successful load cannot be proven.`);
    }
    if (runHitSuspectedChallengeOrSoftBlock(run)) {
      reasons.push(
        `The "${label}" visit showed a suspected challenge, robot check, or blocking consent interstitial, not a trustworthy normal page load.`
      );
    }
    if (comparisonSubjectUnverified(run)) {
      reasons.push(
        `The "${label}" visit could not verify that the rendered document was the requested page, so its evidence cannot support a comparison.`
      );
    }
    if (runHitRequestCap(run)) {
      reasons.push(
        `The "${label}" visit hit the ${COMPARISON_REQUEST_CAP.toLocaleString("en-US")}-request recording cap, so its counts are truncated.`
      );
    }
    if (runHitResponseByteCap(run)) {
      reasons.push(`The "${label}" visit exhausted its aggregate response-byte budget, so its request evidence is incomplete.`);
    }
    if (runHitUploadByteCap(run)) {
      reasons.push(`The "${label}" visit exhausted its aggregate upload-byte budget, so its request evidence is incomplete.`);
    }
    if (runHitGpcWorkerCaptureLoss(run)) {
      reasons.push(`The "${label}" visit reported GPC Worker capture loss, so its request evidence is incomplete.`);
    }
    if (runHitInvalidUpstreamResponseCaptureLoss(run)) {
      reasons.push(`The "${label}" visit rejected invalid upstream responses, so its request evidence is incomplete.`);
    }
    if (runHitProxyTrafficBudget(run)) {
      reasons.push(`The "${label}" visit exhausted its proxy connection and target safety budget, so its request evidence is incomplete.`);
    }
    if (runHitUnsettledRoutedRequests(run)) {
      reasons.push(`The "${label}" visit reached its scan deadline with requests still being handled, so its request evidence is incomplete.`);
    }
    if (runHitKeystrokeProbeCaptureLoss(run)) {
      reasons.push(`The "${label}" visit ended its synthetic form-input probe before it finished, so its request evidence is incomplete.`);
    }
    if (runHitKeystrokeProbeNavigationStopped(run)) {
      reasons.push(`The "${label}" visit's synthetic form-input probe stopped one or more navigations, so its request evidence is incomplete.`);
    }
    if (runHitKeystrokeProbeRequestsOmitted(run)) {
      reasons.push(`The "${label}" visit omitted its synthetic form-input probe's requests from the request log, so its request evidence is incomplete.`);
    }
    if (runKeystrokeProbePageLeft(run)) {
      reasons.push(`The "${label}" visit left the recorded site during its synthetic form-input probe, so its request evidence is incomplete.`);
    }
    if (runPageLeftSubjectBeforeState(run)) {
      reasons.push(
        `The "${label}" visit left the recorded site before its state was read, so its request evidence is incomplete, as is its cookie, storage and fingerprinting evidence.`
      );
    }
    if (runHitAuxiliaryPageRequestsBlocked(run)) {
      reasons.push(`The "${label}" visit opened new windows or tabs whose requests were blocked, so its request evidence is incomplete.`);
    }
    if (runHitRouteGuardRequestsBlocked(run)) {
      reasons.push(`The "${label}" visit had one or more requests refused by the scanner's own network guard, so its request evidence is incomplete.`);
    }
    // The dispatch can still read as a click (the control reacted before the
    // page navigated away), so this warning is the only v1 channel saying the
    // arm's evidence was cut at the pre-click boundary.
    if (runConsentInteractionLeftSubject(run)) {
      reasons.push(
        run.warnings.includes(CONSENT_RESPONSE_FAILED_WARNING)
          ? `The "${label}" visit could not load the page after the consent interaction. Its evidence cannot establish that choice.`
          : `The "${label}" visit's consent interaction left the recorded site, so its evidence stops before the choice and cannot represent that choice.`
      );
    }
  }

  const subjectFacts = legacyComparisonSubjectFacts(report);
  if (!subjectFacts.hostsMatch) {
    reasons.push(
      `The two visits landed on different sites (${shownPair(report.baseline.summary.firstPartyDomain, report.variant.summary.firstPartyDomain, displayHost)}), so their difference is not a comparison of one site.`
    );
  }
  // The unknown rule applies to the subject itself: a visit whose recorded
  // URLs are empty or the literal "unknown" cannot be proven to be OF any
  // page, so no pair containing it compares one page.
  for (const [{ label }, urlsKnown] of arms.map((arm, index) => [arm, subjectFacts.urlsKnown[index]] as const)) {
    if (!urlsKnown) {
      reasons.push(`The "${label}" visit did not record a real subject URL, so what it visited cannot be proven.`);
    }
  }
  if (report.baseline.conditions.viewport.isMobile !== report.variant.conditions.viewport.isMobile) {
    reasons.push("The two visits used different devices (desktop vs mobile), so their difference is not attributable to the compared condition.");
  }
  if (report.baseline.conditions.automation !== report.variant.conditions.automation) {
    reasons.push(
      `The two visits came from different scanner pipelines (${report.baseline.conditions.automation} vs ${report.variant.conditions.automation}), which measure differently.`
    );
  }
  const baselineMethodology = legacyV1MethodologyIdentity(report.baseline.conditions.scannerDisclosure);
  const variantMethodology = legacyV1MethodologyIdentity(report.variant.conditions.scannerDisclosure);
  if (baselineMethodology !== variantMethodology) {
    reasons.push(
      `The two visits used different scanner methodology generations (${baselineMethodology} vs ${variantMethodology}), so their difference can come from how requests were measured, not the site.`
    );
  }

  // The RFC compatibility rules (3.1/3.2): a pair is comparable only when the
  // recorded environment matches on every dimension that shapes what a page
  // serves, and an UNRECORDED dimension never matches. v1 recorded the exact
  // subject route, viewport dimensions, browser version, timezone, locale,
  // egress label, and headless state, so the gate compares all of them; a
  // valid upload pairing two visits from different environments must not
  // earn comparative wording just because both loaded.
  if (!subjectFacts.requestedMatch) {
    reasons.push(
      `The two visits requested different pages (${shownPair(report.baseline.conditions.requestedUrl, report.variant.conditions.requestedUrl, displayPublicUrl)}), so their difference is not a comparison of one page.`
    );
  }
  if (
    report.baseline.conditions.viewport.width !== report.variant.conditions.viewport.width ||
    report.baseline.conditions.viewport.height !== report.variant.conditions.viewport.height
  ) {
    reasons.push("The two visits used different viewport sizes, which changes what a responsive page loads.");
  }
  reasons.push(...environmentMismatch("browser version", report.baseline.conditions.chromiumVersion, report.variant.conditions.chromiumVersion));
  reasons.push(...environmentMismatch("user agent", report.baseline.conditions.userAgent, report.variant.conditions.userAgent));
  reasons.push(...environmentMismatch("timezone", report.baseline.conditions.timezone, report.variant.conditions.timezone));
  reasons.push(...environmentMismatch("locale", report.baseline.conditions.locale, report.variant.conditions.locale));
  reasons.push(...environmentMismatch("language", report.baseline.conditions.language, report.variant.conditions.language));
  reasons.push(...environmentMismatch("network egress label", report.baseline.conditions.scannerEgress, report.variant.conditions.scannerEgress));
  if (report.baseline.conditions.headless !== report.variant.conditions.headless) {
    reasons.push("One visit ran headless and the other did not, which sites can detect and react to differently.");
  }
  const baselineAdblock = report.baseline.conditions.adblock;
  const variantAdblock = report.variant.conditions.adblock;
  if ((baselineAdblock?.active === true) !== (variantAdblock?.active === true)) {
    reasons.push("Only one visit recorded an active Brave-list engine, so tracker and blocking measurements are not like for like.");
  } else if (baselineAdblock?.active === true && variantAdblock?.active === true) {
    reasons.push(...environmentMismatch("Brave filter-list source", baselineAdblock.source, variantAdblock.source));
    if (baselineAdblock.lists !== variantAdblock.lists) {
      reasons.push(
        `The two visits loaded different numbers of Brave filter lists (${baselineAdblock.lists} vs ${variantAdblock.lists}), so their classification instruments differ.`
      );
    }
    reasons.push(...environmentMismatch("Brave filter-list snapshot", baselineAdblock.fetchedAt, variantAdblock.fetchedAt));
  }
  // Same OBSERVED subject, not just the same requested one: two visits that
  // landed on different final pages (a consent wall, a regional redirect)
  // measured different documents. A dispatched consent click may navigate to
  // a different path or query, but crossing origins changes the observed site
  // context and cannot support an accept-vs-reject comparison.
  if (report.comparisonType === "consent") {
    if (!subjectFacts.observedMatch) {
      reasons.push(
        `The two consent visits ended on different or unprovable origins (${shownPair(report.baseline.conditions.finalUrl, report.variant.conditions.finalUrl, displayPublicUrl)}), so their difference is not a comparison of choices on one site origin.`
      );
    }
  } else if (!subjectFacts.observedMatch) {
    reasons.push(
      `The two visits ended on different pages (${shownPair(report.baseline.conditions.finalUrl, report.variant.conditions.finalUrl, displayPublicUrl)}), so their difference is not a comparison of one page.`
    );
  }

  // Held-constant rule (RFC 4.4): every experiment dimension OTHER than the
  // declared axis must match across the arms, or the declared condition was
  // not the only thing that varied. A dimension missing from BOTH arms
  // compares as the same absence (v1 wrote these fields on every run once
  // the feature existed); a recorded mismatch always disqualifies.
  if (report.comparisonType !== "gpc" && report.baseline.conditions.gpcEnabled !== report.variant.conditions.gpcEnabled) {
    reasons.push(
      "The two visits ran with different Global Privacy Control states, but this comparison does not declare a GPC experiment, so the compared condition was not the only difference."
    );
  }
  if (report.comparisonType !== "consent" && report.baseline.conditions.consentMode !== report.variant.conditions.consentMode) {
    reasons.push(
      `The two visits used different consent-banner modes (${report.baseline.conditions.consentMode} vs ${report.variant.conditions.consentMode}), but this comparison does not declare a consent experiment, so the compared condition was not the only difference.`
    );
  }
  if (
    report.comparisonType !== "shields" &&
    ((report.baseline.conditions.adblock?.active === true) !== (report.variant.conditions.adblock?.active === true) ||
      (report.baseline.conditions.shieldsMode ?? null) !== (report.variant.conditions.shieldsMode ?? null))
  ) {
    reasons.push(
      "The two visits ran different blocking configurations, but this comparison does not declare a blocking experiment, so the compared condition was not the only difference."
    );
  }

  // A before/after pair must really record a before and an after: visits
  // that cannot be ordered in time (missing or reversed timestamps) support
  // no claim about what changed since the earlier visit.
  if (report.comparisonType === "temporal") {
    const beforeMs = Date.parse(report.baseline.conditions.scannedAt ?? "");
    const afterMs = Date.parse(report.variant.conditions.scannedAt ?? "");
    if (!Number.isFinite(beforeMs) || !Number.isFinite(afterMs)) {
      reasons.push("A before/after comparison requires both visits to record when they ran; a visit without a parseable timestamp cannot be ordered.");
    } else if (beforeMs >= afterMs) {
      reasons.push(
        `The "${arms[0].label}" visit is not older than the "${arms[1].label}" visit, so the pair does not record a change over time.`
      );
    }
  }

  // The DECLARED experiment must actually have happened (RFC 4.4
  // design-invalid): a "gpc" pair whose arms both ran without the signal, or
  // a "shields" pair whose blocking arm never blocked, supports no
  // comparative claim about that axis no matter how well the environments
  // match.
  if (report.comparisonType === "gpc") {
    if (report.baseline.conditions.gpcEnabled !== false || report.variant.conditions.gpcEnabled !== true) {
      reasons.push(
        "A GPC comparison requires the signal off in the baseline visit and on in the variant visit; these visits did not vary the signal that way."
      );
    }
  }
  if (report.comparisonType === "shields") {
    if (report.variant.conditions.shieldsMode !== "block-simulation" || report.variant.conditions.adblock?.active !== true) {
      reasons.push("A blocking comparison requires the variant visit to have run the blocking engine; it did not.");
    } else if (report.baseline.conditions.shieldsMode === "block-simulation") {
      reasons.push("A blocking comparison requires an unblocked baseline visit; both visits ran the blocking engine.");
    }
  }
  if (report.comparisonType === "consent") {
    if (report.baseline.conditions.consentMode !== "accept-all" || report.variant.conditions.consentMode !== "reject-all") {
      reasons.push(
        "A consent comparison requires an accept-all baseline visit and a reject-all variant visit; these visits did not attempt that pairing."
      );
    } else {
      // The declared experiment is the pair of CLICKS, not the pair of
      // intentions: a visit whose control was never found records the
      // pre-consent state, so the pair compares nothing about the two choices
      // no matter how well the environments match.
      reasons.push(...consentDispatchProblem(arms[0].label, "accept-all", report.baseline));
      reasons.push(...consentDispatchProblem(arms[1].label, "reject-all", report.variant));
    }
  }

  return { eligible: reasons.length === 0, reasons };
}

/**
 * Structural eligibility for a descriptive before/after comparison.
 *
 * The strict gate above continues to require an identical Brave-list snapshot
 * for every comparison. A passive temporal visit is narrower: when BOTH arms
 * explicitly ran classification (never block simulation), and the active
 * engine, source, and list count are all known and equal, raw request and
 * tracker-catalog observations may be compared across snapshot dates. Only
 * the snapshot timestamp is omitted; every other strict reason survives.
 * Unknown provenance and every non-temporal pair stay on the strict gate.
 */
export function temporalPairEligibility(report: ComparisonScanResult): ComparisonEligibility {
  const strict = comparisonEligibility(report);
  if (!passiveTemporalSnapshotsMayDiffer(report)) return strict;

  const reasons = strict.reasons.filter(
    (reason) => !reason.startsWith("The two visits ran with different Brave filter-list snapshots (")
  );
  return { eligible: reasons.length === 0, reasons };
}

function passiveTemporalSnapshotsMayDiffer(report: ComparisonScanResult): boolean {
  if (report.comparisonType !== "temporal") return false;
  const baseline = report.baseline.conditions;
  const variant = report.variant.conditions;
  if (baseline.shieldsMode !== "classification" || variant.shieldsMode !== "classification") return false;

  const a = baseline.adblock;
  const b = variant.adblock;
  if (a?.active !== true || b?.active !== true) return false;
  const sourceA = knownEnvironmentValue(a.source);
  const sourceB = knownEnvironmentValue(b.source);
  const snapshotA = knownEnvironmentValue(a.fetchedAt);
  const snapshotB = knownEnvironmentValue(b.fetchedAt);
  if (!sourceA || !sourceB || sourceA !== sourceB || !snapshotA || !snapshotB) return false;
  if (!Number.isFinite(Date.parse(snapshotA)) || !Number.isFinite(Date.parse(snapshotB))) return false;
  return Number.isInteger(a.lists) && a.lists > 0 && a.lists === b.lists;
}

function knownEnvironmentValue(value: string | undefined): string | null {
  const normalized = (value ?? "").trim();
  return normalized !== "" && normalized.toLowerCase() !== "unknown" ? normalized : null;
}

/**
 * Whether one consent arm's declared banner click provably happened. A run
 * that never recorded a consent interaction cannot prove the click was
 * dispatched (the unknown rule). A recorded `clicked: false` means no control
 * activation was observed, which is NOT the same as "no control was found":
 * the producer also records it for a click that was dispatched and never
 * visibly responded, and the v1 wire cannot tell the two apart. So this may
 * report the missing activation, never assert the visit stayed pre-consent.
 */
function consentDispatchProblem(label: string, choice: "accept-all" | "reject-all", run: ScanResult): string[] {
  const interaction = run.consentInteraction;
  if (!interaction || interaction.mode !== choice) {
    return [
      `The "${label}" visit did not record whether the ${choice} click was dispatched, so the compared choice cannot be proven to have happened.`
    ];
  }
  if (interaction.clicked !== true) {
    return [
      `The "${label}" visit recorded no ${choice} control activation, so it cannot be shown to reflect that choice.`
    ];
  }
  return [];
}

/** Trailing-slash-insensitive route equality; everything else must match exactly. */
function normalizedRoute(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** URL-standard origin equality; default ports and host casing normalize. */
function normalizedOrigin(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    return parsed.origin === "null" ? null : parsed.origin;
  } catch {
    return null;
  }
}

type LegacyComparisonSubjectFacts = {
  hostsMatch: boolean;
  urlsKnown: readonly [boolean, boolean];
  requestedMatch: boolean;
  observedMatch: boolean;
};

/**
 * The exact subject-identity portion of the v1 comparison rule. Keeping these
 * booleans beside the reason-bearing eligibility evaluator lets consumers ask
 * whether two runs describe one subject without accidentally requiring every
 * unrelated methodology and intervention condition to be comparable.
 */
function legacyComparisonSubjectFacts(report: ComparisonScanResult): LegacyComparisonSubjectFacts {
  const baselineRequestedKnown = !unknownSubjectUrl(report.baseline.conditions.requestedUrl);
  const baselineFinalKnown = !unknownSubjectUrl(report.baseline.conditions.finalUrl);
  const variantRequestedKnown = !unknownSubjectUrl(report.variant.conditions.requestedUrl);
  const variantFinalKnown = !unknownSubjectUrl(report.variant.conditions.finalUrl);
  const baselineUrlsKnown = baselineRequestedKnown && baselineFinalKnown;
  const variantUrlsKnown = variantRequestedKnown && variantFinalKnown;
  const requestedMatch =
    baselineRequestedKnown &&
    variantRequestedKnown &&
    normalizedRoute(report.baseline.conditions.requestedUrl) ===
      normalizedRoute(report.variant.conditions.requestedUrl);
  const observedMatch =
    report.comparisonType === "consent"
      ? baselineFinalKnown &&
        variantFinalKnown &&
        normalizedOrigin(report.baseline.conditions.finalUrl) !== null &&
        normalizedOrigin(report.baseline.conditions.finalUrl) ===
          normalizedOrigin(report.variant.conditions.finalUrl)
      : baselineFinalKnown &&
        variantFinalKnown &&
        normalizedRoute(report.baseline.conditions.finalUrl) ===
          normalizedRoute(report.variant.conditions.finalUrl);
  return {
    hostsMatch: comparableSubjectHosts(
      report.baseline.summary.firstPartyDomain,
      report.variant.summary.firstPartyDomain
    ),
    urlsKnown: [baselineUrlsKnown, variantUrlsKnown],
    requestedMatch,
    observedMatch
  };
}

export function legacyComparisonSubjectsMatch(report: ComparisonScanResult): boolean {
  const facts = legacyComparisonSubjectFacts(report);
  return facts.hostsMatch && facts.urlsKnown.every(Boolean) && facts.requestedMatch && facts.observedMatch;
}

/**
 * Two recorded subject values for a reason sentence, in the form every other
 * report surface prints: a hidden host label as "*" and a run of hidden path
 * segments as one ellipsis. Values that differ only where that form hides
 * them would otherwise read "X vs X".
 */
function shownPair(baseline: string, variant: string, display: (value: string) => string): string {
  const shownBaseline = display(baseline);
  const shownVariant = display(variant);
  return shownBaseline === shownVariant && baseline !== variant
    ? `both shown here as ${shownBaseline}`
    : `${shownBaseline} vs ${shownVariant}`;
}

/**
 * Equality for a recorded environment dimension, with the RFC unknown rule:
 * a visit that never recorded the dimension, or recorded the literal
 * "unknown", can never be proven to match anything.
 */
function environmentMismatch(label: string, left: string | undefined, right: string | undefined): string[] {
  const a = (left ?? "").trim();
  const b = (right ?? "").trim();
  if (a === "" || b === "" || a.toLowerCase() === "unknown" || b.toLowerCase() === "unknown") {
    return [`A visit did not record its ${label}, so the two environments cannot be proven to match.`];
  }
  if (a !== b) {
    return [`The two visits ran with different ${label}s (${a} vs ${b}), so their difference can come from the environment, not the site.`];
  }
  return [];
}

/** A run whose recording was cut off by the request cap has truncated counts. */
export function runHitRequestCap(run: ScanResult): boolean {
  if (run.summary.totalRequests >= COMPARISON_REQUEST_CAP) return true;
  return run.warnings.some((warning) => warning.includes(REQUEST_CAP_WARNING_FRAGMENT));
}

/** V1's stable compatibility fact for a successful-status soft block. */
export function runHitSuspectedChallengeOrSoftBlock(run: ScanResult): boolean {
  return run.warnings.includes(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING);
}

/** V1's stable compatibility fact for an unavailable page-subject collector. */
export function runHitPageSubjectUnverified(run: ScanResult): boolean {
  return run.warnings.includes(PAGE_SUBJECT_UNVERIFIED_WARNING);
}

/** Apply the same reader limits before suggesting a pair and after loading it. */
export function comparisonSubjectUnverified(run: ScanResult): boolean {
  return runHitPageSubjectUnverified(run) || archivedSubjectLimit(run) !== null;
}

export function runHitResponseByteCap(run: ScanResult): boolean {
  return run.warnings.some((warning) => warning.includes(RESPONSE_BYTE_CAP_WARNING_FRAGMENT));
}

export function runHitUploadByteCap(run: ScanResult): boolean {
  return run.warnings.some((warning) => warning.includes(UPLOAD_BYTE_CAP_WARNING_FRAGMENT));
}

export function runHitGpcWorkerCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(GPC_WORKER_CAPTURE_LOSS_WARNING_FRAGMENT));
}

export function runHitInvalidUpstreamResponseCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(INVALID_UPSTREAM_RESPONSE_WARNING_FRAGMENT));
}

export function runHitProxyTrafficBudget(run: ScanResult): boolean {
  return run.warnings.some((warning) => warning.includes(PROXY_TRAFFIC_BUDGET_WARNING_FRAGMENT));
}

/**
 * The scan deadline arrived with routed request handlers still in flight.
 *
 * The scanner degrades here rather than discarding a finished measurement, so
 * the visit publishes normally and this warning is the only channel that says
 * its request log is short. It is a capture loss, never the request-recording
 * cap: the counts are truncated by a clock, not by a budget the reader can be
 * told the size of.
 */
export function runHitUnsettledRoutedRequests(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(UNSETTLED_ROUTED_REQUEST_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's in-page fingerprint observer failed to read every
 * frame it attempted. v2 records this as a `fingerprinting` capture loss; on
 * v1 the warning is the only channel, and without it a dead observer is
 * indistinguishable from a clean observation of nothing.
 */
export function runHitFingerprintObserverCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(FINGERPRINT_OBSERVER_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's fingerprint observer read every frame but bounded
 * listener attribution in at least one (fingerprint-observer@4). The frame
 * warning above is never emitted for this state, so this is the only v1
 * channel for it. Readers censor the fingerprinting family for it exactly as
 * for an unreadable frame, through the same quality reason.
 */
export function runHitFingerprintListenerAttributionLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(FINGERPRINT_LISTENER_ATTRIBUTION_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's fingerprint observer could not read one or more
 * worker realms the page started: a dedicated worker whose evidence could not
 * be read in full, or a shared worker, which the observer does not
 * instrument. Neither line above is true of a worker, and a run can carry
 * either beside this one. Readers censor the fingerprinting family for it
 * exactly as for them, through the same quality reason.
 */
export function runHitFingerprintWorkerRealmLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(FINGERPRINT_WORKER_REALM_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's fingerprint observer read every frame but withheld a
 * frame's canvas-fingerprinting summary because a canvas evidence bound
 * overflowed (fingerprint-observer@7): more canvases than it tracks, more
 * distinct characters on one canvas than it keeps, or a drawn string longer
 * than it keeps. Readers censor the fingerprinting family for it exactly as
 * for an unreadable frame, through the same quality reason.
 */
export function runHitFingerprintCanvasEvidenceBounded(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(FINGERPRINT_CANVAS_EVIDENCE_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's fingerprint observer read every frame but withheld a
 * frame's canvas-font summary because a font-measurement bound overflowed
 * (fingerprint-observer@7). Censored exactly as the canvas line above.
 */
export function runHitFingerprintCanvasFontEvidenceBounded(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(FINGERPRINT_CANVAS_FONT_EVIDENCE_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run started shared workers the scanner never reached that
 * ended within 10 ms, before the fingerprint observer could reach them
 * (fingerprint-observer@10). Whether they ran any code is not known, so
 * readers censor the fingerprinting family for it exactly as for the lines
 * above, through the same quality reason (owner call 3b), and no published
 * comparison changes. r2 records it as its own capture-loss detail.
 */
export function runHitFingerprintSharedWorkersEndedAtOnce(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT));
}

/**
 * The fingerprint observer's six v1 loss lines. The first five stand for the
 * one `fingerprint-observer` capture-loss detail, which cannot say which state
 * a run was in; only the lines can, so every reader that names the loss
 * chooses its wording from this one classification. The sixth, shared
 * workers that ended at once, has its own r2 detail, and on v1 takes the same
 * quality reason as the other five.
 */
export function fingerprintObserverLossLines(run: Pick<ScanResult, "warnings">): {
  frame: boolean;
  listener: boolean;
  workerRealm: boolean;
  canvasEvidence: boolean;
  canvasFontEvidence: boolean;
  sharedWorkersEndedAtOnce: boolean;
} {
  return {
    frame: runHitFingerprintObserverCaptureLoss(run),
    listener: runHitFingerprintListenerAttributionLoss(run),
    workerRealm: runHitFingerprintWorkerRealmLoss(run),
    canvasEvidence: runHitFingerprintCanvasEvidenceBounded(run),
    canvasFontEvidence: runHitFingerprintCanvasFontEvidenceBounded(run),
    sharedWorkersEndedAtOnce: runHitFingerprintSharedWorkersEndedAtOnce(run)
  };
}

/**
 * Whether the v1 sanitizer withheld a session-recording or input-monitoring
 * detection because a script origin it named has no publishable registrable
 * domain. The r2 twin is the `public-fingerprint-detections` capture loss.
 * Readers censor only the listener claim for it: every other fingerprinting and
 * detector-output product of the run was published as measured.
 */
export function runHitListenerDetectionWithheld(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(LISTENER_DETECTION_WITHHELD_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run failed to read every recognized pixel request body.
 * This is detector-output loss only: request counts and other observers remain
 * independently usable.
 */
export function runHitPixelDecodeCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(PIXEL_DECODE_WARNING_FRAGMENT));
}

export function runHitKeystrokeProbeCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_INCOMPLETE_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's input probe stopped, or could not read in full, a
 * request that may have carried its test value. The r2 twin is the keystroke
 * detector's `partial` status (`scan-failed`, or `evidence-cap-reached` for a
 * request cut or skipped at the capture bounds) with its `keystroke-probe` or
 * `keystroke-probe-capture` capture loss. The producer adds it only for a loss
 * after the probe's first keystroke; an earlier one takes the incomplete-test
 * line. Readers censor only the keystroke claim for it, and it never enters
 * runRequestEvidenceCapped: a request the probe could not read was sent and is
 * in the log, where request censoring would over-censor. A navigation the probe stopped is lost request coverage
 * too, carrying the value or not, and says so in its own line
 * (runHitKeystrokeProbeNavigationStopped).
 */
export function runHitKeystrokeProbeRequestUnread(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's input probe did not complete its test for a cause
 * other than a request that may have carried its test value: too little time
 * to start, a field left untested or refusing the value, the probe's own work
 * throwing, or a request it lost before its first keystroke. The r2 twin is the
 * keystroke detector ending other than `complete` with a `keystroke-probe` or
 * `keystroke-probe-capture` capture loss. Readers censor only the keystroke
 * claim for it: the probe's requests are in the log.
 */
export function runHitKeystrokeProbeTestIncomplete(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING_FRAGMENT));
}

/**
 * Whether the page route stopped a navigation while a legacy run's input
 * probe ran. The navigation never loaded and left the log, and r2 records it
 * as a `dropped` requests-family loss, so this is request-evidence loss like
 * an unsettled routed request: it censors the request family and enters
 * runRequestEvidenceCapped and comparison eligibility. It says nothing about
 * the keystroke claim, which the unread-request line covers when the stopped
 * navigation may have carried the value.
 */
export function runHitKeystrokeProbeNavigationStopped(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's typed-field disclosure says the input probe's
 * requests were left out of the request log. The probe writes that form only
 * when the page left the recorded site after it typed, and r2 records the same
 * probe as a `dropped` requests-family loss (with a fingerprinting one), so
 * this is request-evidence loss read like a probe-stopped navigation: it
 * censors the request family and enters runRequestEvidenceCapped and
 * comparison eligibility. The line says nothing about fingerprinting; the
 * scan adds runKeystrokeProbePageLeft's line beside it for the r2
 * fingerprinting loss. The keystroke claim is the subject line's
 * (runKeystrokeProbeLeftSubject).
 */
export function runHitKeystrokeProbeRequestsOmitted(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_REQUESTS_OMITTED_WARNING_FRAGMENT));
}

/**
 * Whether the page left the recorded site while a legacy run's input probe
 * ran. The scan then leaves the probe's requests out of the log, and r2
 * records the same probe as `dropped` request and fingerprinting losses, so
 * readers censor those two families for it, and it enters
 * runRequestEvidenceCapped and comparison eligibility. It is added beside the
 * probe's subject line, which gives the keystroke claim
 * (runKeystrokeProbeLeftSubject) and cannot carry families, and, once a field
 * kept the value, beside the omitted-requests disclosure, which says nothing
 * about fingerprinting.
 */
export function runKeystrokeProbePageLeft(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(KEYSTROKE_PROBE_PAGE_LEFT_WARNING_FRAGMENT));
}

/**
 * Whether the page left the recorded site before the scanner finished reading
 * a legacy run's state, with no consent interaction to blame. The scan keeps
 * requests up to the passive boundary and only the passive state it read, and
 * r2 records `dropped` request, cookie, storage and fingerprinting losses
 * beside the same line and ends the fingerprint detector partial or failed.
 * Readers censor those four families for it, it enters
 * runRequestEvidenceCapped and comparison eligibility, and the listener claim
 * takes it through its `legacyReasons`, as for the consent line.
 */
export function runPageLeftSubjectBeforeState(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's page opened another window or tab whose requests the
 * context route blocked. They never loaded and are not in the log, and r2
 * records each as a `dropped` requests-family loss in whatever phase it
 * arrived, so this is request-evidence loss like an unsettled routed request:
 * it censors the request family and enters runRequestEvidenceCapped and
 * comparison eligibility.
 */
export function runHitAuxiliaryPageRequestsBlocked(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING_FRAGMENT));
}

/**
 * Whether the scanner's own route guard refused one or more of the page's
 * requests in this run. A refused request is not sent and its row is removed,
 * and neither generation's producer records a requests-family loss for it, so
 * the line is the only trace: without this rule the request log read complete
 * and "no request to X" was asserted under a line naming the request to X the
 * scanner itself stopped. Nothing after the refused request (its response,
 * whatever it would have loaded) happened either, so the family's counts are
 * floors. Read from the warning in both generations, like the other
 * request-family losses above.
 */
export function runHitRouteGuardRequestsBlocked(run: { warnings: readonly string[] }): boolean {
  return run.warnings.some((warning) =>
    ROUTE_GUARD_REQUESTS_BLOCKED_WARNING_FRAGMENTS.some((fragment) => warning.includes(fragment))
  );
}

/**
 * Whether a legacy run's input probe was skipped or stopped because the page
 * was off the recorded site: the consent interaction or the post-consent
 * reload left it, or the page left before or during the probe. r2 records the
 * keystroke detector as skipped or partial for each, so readers censor the
 * keystroke claim; the families the subject loss also drops on r2 are not
 * this predicate's. The consent line's are runConsentInteractionLeftSubject's,
 * and the probe's own line cannot carry any, since it is also added where r2
 * records no family loss: the scan adds runPageLeftSubjectBeforeState's line
 * beside it when the page left before its state was read, and
 * runKeystrokeProbePageLeft's when it left while the probe ran. Matched
 * exactly against the producer's own constants.
 */
export function runKeystrokeProbeLeftSubject(run: Pick<ScanResult, "warnings">): boolean {
  return (
    runConsentInteractionLeftSubject(run) ||
    runConsentReloadLeftSubject(run) ||
    run.warnings.includes(ACTIVE_PROBE_SUBJECT_WARNING)
  );
}

/**
 * Whether a legacy consent visit's click navigated the page to another origin.
 * The producer then keeps that visit's evidence at the pre-click boundary, so
 * it is not evidence of the choice. The producer adds the line only beside
 * r2's dropped request, cookie, storage and fingerprinting losses, and its
 * words ("later page state was not used") cover all four, so readers censor
 * those families for it and it enters runRequestEvidenceCapped. Matched
 * exactly against the producer's own constant, never a restated fragment.
 */
export function runConsentInteractionLeftSubject(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.includes(CONSENT_RESPONSE_FAILED_WARNING) || run.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING);
}

/**
 * Whether a legacy run's end-of-visit storage read, the one v1 publishes,
 * failed or was cut at its capture bounds. The r2 twin is a `storage-snapshot`
 * capture loss on the storage family at the state read's phase, which censors
 * that family, so readers censor the storage family for it. It says nothing
 * about requests, so it never enters runRequestEvidenceCapped or comparison
 * eligibility.
 */
export function runHitStorageSnapshotCaptureLoss(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(STORAGE_SNAPSHOT_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's search for privacy-policy links did not cover every
 * link. The r2 twin is a `policy-link-candidates` detector-output loss, scoped
 * to the privacy-policy claim, which it withholds whether or not a policy was
 * read; readers censor that claim alone. It never enters
 * runRequestEvidenceCapped or comparison eligibility.
 */
export function runHitPolicyLinkSearchIncomplete(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(POLICY_LINK_SEARCH_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's CNAME probe left first-party subdomains unresolved at
 * its lookup bound. The r2 twin is a `cname-lookups` cap loss, scoped to the
 * cname-cloaking claim, beside a partial detector; r2 withholds the claim
 * even beside a cloak it found, and readers censor that claim alone. It never
 * enters runRequestEvidenceCapped or comparison eligibility.
 */
export function runHitCnameCandidatesOmitted(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(CNAME_CANDIDATES_OMITTED_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's CNAME probe had a lookup fail, or failed itself. The
 * r2 twin is a dropped `cname-lookups` loss, scoped to the cname-cloaking
 * claim, beside a partial detector when another lookup found a cloak and a
 * failed one otherwise; r2 withholds the claim, and readers censor that claim
 * alone. It never enters runRequestEvidenceCapped or comparison eligibility.
 */
export function runHitCnameLookupFailed(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) => warning.includes(CNAME_LOOKUP_FAILED_WARNING_FRAGMENT));
}

/**
 * Whether a legacy run's consent-banner detector did not complete: the consent
 * modes' search ran out of time, threw, read no frame or not every frame, was
 * interrupted by a page that moved, or clicked a control that never responded
 * (each named by its own consentInteractionWarning sentence), or observe
 * mode's banner-visibility read did not complete. The r2 twin is the
 * consent-banner detector ending other than complete with a `consent-banner`
 * detector-output loss, which withholds the consent-banner claim. Readers
 * censor that claim alone: the requests, cookies and storage around the
 * banner were recorded, so it never enters runRequestEvidenceCapped or
 * comparison eligibility. The completed search that found no control, and a
 * registered click, are not matched.
 */
export function runConsentBannerIncomplete(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.some((warning) =>
    CONSENT_BANNER_INCOMPLETE_WARNING_FRAGMENTS.some((fragment) => warning.includes(fragment))
  );
}

/**
 * Whether a legacy consent visit's post-consent verification reload left the
 * recorded site. The producer adds the line only beside r2's dropped
 * consent-verification loss at the reload's phase, which withholds the
 * consent-banner claim; readers censor that claim for it. The keystroke claim
 * takes the same line through runKeystrokeProbeLeftSubject. It is not request
 * loss: the reload's traffic is never in the request log. Matched exactly
 * against the producer's own constant.
 */
export function runConsentReloadLeftSubject(run: Pick<ScanResult, "warnings">): boolean {
  return run.warnings.includes(CONSENT_RELOAD_FAILED_WARNING) || run.warnings.includes(CONSENT_RELOAD_SUBJECT_WARNING);
}

/** Whether a legacy run has incomplete request evidence. Worker
 * instrumentation or an invalid upstream response can also cause loss.
 * The historical export name is retained for reader compatibility. */
export function runRequestEvidenceCapped(run: ScanResult): boolean {
  return (
    runHitRequestCap(run) ||
    runHitResponseByteCap(run) ||
    runHitUploadByteCap(run) ||
    runHitGpcWorkerCaptureLoss(run) ||
    runHitInvalidUpstreamResponseCaptureLoss(run) ||
    runHitKeystrokeProbeCaptureLoss(run) ||
    runHitKeystrokeProbeNavigationStopped(run) ||
    runHitKeystrokeProbeRequestsOmitted(run) ||
    runKeystrokeProbePageLeft(run) ||
    runConsentInteractionLeftSubject(run) ||
    runPageLeftSubjectBeforeState(run) ||
    runHitAuxiliaryPageRequestsBlocked(run) ||
    runHitRouteGuardRequestsBlocked(run) ||
    runHitProxyTrafficBudget(run) ||
    runHitUnsettledRoutedRequests(run)
  );
}

/**
 * Whether two first-party hostnames plausibly name the same site: equal after
 * normalization, or one is a subdomain of the other. This is deliberately a
 * hostname rule, not a public-suffix rule, so it stays client-safe; it is
 * strict for genuinely unrelated hosts and tolerant of www/mobile subdomain
 * redirects within one site.
 */
export function comparableSubjectHosts(left: string, right: string): boolean {
  const a = normalizeSubjectHost(left);
  const b = normalizeSubjectHost(right);
  if (a === "" || b === "") return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function normalizeSubjectHost(host: string): string {
  const normalized = host.trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  // The literal "unknown" is a recorded non-answer, not a hostname: per the
  // RFC unknown rule it can never be proven to match anything, including
  // itself.
  return normalized === "unknown" ? "" : normalized;
}

/** A recorded subject URL that is empty or the literal "unknown" proves nothing. */
function unknownSubjectUrl(url: string): boolean {
  const normalized = (url ?? "").trim().toLowerCase();
  return normalized === "" || normalized === "unknown";
}

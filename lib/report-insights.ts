
import { isSafeInlineScreenshotDataUri } from "./inline-screenshot";
import {
  PAGE_SUBJECT_CAPTURE_LOSS_DETAIL,
  PAGE_SUBJECT_UNVERIFIED_WARNING
} from "./bot-wall-classifier";
import {
  isReviewedSameOrganizationDomain,
  reviewedOrganizationForDomain,
  reviewedOwnershipRelationship
} from "./reviewed-ownership";
import {
  hasUnknownServiceRole,
  isOperationalOnlyEntity as hasOperationalOnlyServiceRoles,
  isTrackingRelatedEntity as hasTrackingRelatedServiceRole
} from "./service-role";
import { displayHost, displayPublicUrl, formatCount, humanList, plural } from "./text-format";
import type {
  DomainSummary,
  FingerprintDetectionSummary,
  NetworkRequestRecord,
  PixelEventSummary,
  PixelMatchField,
  ScanResult,
  TrackerMatch
} from "./types";

/**
 * Shared tracker/fingerprint classification derived from a {@link ScanResult}.
 *
 * This is the single source of truth for "which third parties are tracking
 * companies", "which are merely operational", and "which fingerprinting
 * heuristics are high-entropy". It is consumed by both the report UI
 * (`app/site-behavior-app.tsx`) and the plain-language headline layer
 * (`lib/report-headline.ts`), which previously kept hand-synced copies.
 *
 * It is intentionally dependency-light (types plus the pure `text-format`
 * helpers) so it can run in the React client, in server-side
 * `generateMetadata`, and inside the `next/og` image route without pulling in
 * browser- or Node-only code.
 */

/** Recognizable platforms that make the strongest plain-language headline. */
export { HEADLINE_PLATFORMS } from "./headline-platforms";

const HIGH_ENTROPY_FINGERPRINT_KINDS = new Set<FingerprintDetectionSummary["kind"]>([
  "canvas-fingerprinting",
  "canvas-font-fingerprinting",
  "webgl-fingerprinting",
  "audio-fingerprinting",
  "webrtc-fingerprinting"
]);

export type TrackerEntitySummary = {
  entity: string;
  requests: number;
  domains: number;
  categories: string[];
};

/**
 * Group exact retained third-party catalog matches by entity, busiest first.
 *
 * A {@link DomainSummary} can preserve only one tracker match for a host. A
 * shared host can therefore carry Sentry on one request row and Meta on
 * another while its summary exposes only Sentry. Identity and category claims
 * must use the request rows or they silently omit the later match and assign
 * every request on the host to whichever match the summary retained.
 */
export function trackerEntitySummaries(result: Pick<ScanResult, "requests">): TrackerEntitySummary[] {
  return summarizeTrackerRequests(result.requests);
}

/**
 * Every catalogued third-party entity a run names, with its exact counts: the
 * request rows first, then any entity only a domain summary names. One
 * definition, read by the report's identity facts and by the comparison
 * diff's entity lists, so a comparison cannot call an entity present in one
 * visit only while both visits' own reports name it.
 */
export function catalogEntitySummaries(evidence: {
  requests: readonly NetworkRequestRecord[];
  domains: readonly DomainSummary[];
}): TrackerEntitySummary[] {
  return mergeEntitySummaries(summarizeTrackerRequests(evidence.requests), domainTrackerEntitySummaries(evidence.domains));
}

/**
 * Aggregate the catalog matches the DOMAIN summaries carry. Request rows
 * stay the primary identity source (a shared host can carry several entities
 * across its rows while its summary keeps one). Stored reports cannot
 * diverge here: the reader's reconciliation rule requires domains to equal
 * summarizeDomains(rows). But presentation code also renders locally
 * constructed views that never passed the reader, and on those a party named
 * only by a summary was still named; the identity union (and the consistency
 * gate that reads it) must not lose the name.
 */
function domainTrackerEntitySummaries(domains: readonly DomainSummary[]): TrackerEntitySummary[] {
  const byEntity = new Map<string, TrackerEntitySummary>();
  for (const domain of domains) {
    if (!domain.thirdParty || !domain.tracker) continue;
    const current = byEntity.get(domain.tracker.entity) ?? {
      entity: domain.tracker.entity,
      requests: 0,
      domains: 0,
      categories: []
    };
    current.requests += domain.requests;
    current.domains += 1;
    if (!current.categories.includes(domain.tracker.category)) {
      current.categories.push(domain.tracker.category);
    }
    byEntity.set(domain.tracker.entity, current);
  }
  return [...byEntity.values()];
}

/**
 * Union row-derived and domain-derived entity summaries. Row-derived entries
 * are exact and stay untouched: a shared host's summary count spans rows that
 * belong to OTHER entities, so folding it into a row-present entity would
 * misattribute those rows. Domain summaries only contribute entities the
 * rows never named at all, where the summary is the only place the view
 * recorded that party.
 */
function mergeEntitySummaries(
  rowDerived: TrackerEntitySummary[],
  domainDerived: TrackerEntitySummary[]
): TrackerEntitySummary[] {
  const rowNamed = new Set(rowDerived.map((entity) => entity.entity));
  const additions = domainDerived.filter((candidate) => !rowNamed.has(candidate.entity));
  if (additions.length === 0) return rowDerived;
  return [...rowDerived, ...additions].sort(
    (a, b) => b.requests - a.requests || a.entity.localeCompare(b.entity)
  );
}

export type TrackerOwnershipBreakdown = {
  /**
   * Catalogued domains that a reviewed map places in the subject site's own
   * organization. They remain cross-registrable-domain observations in the
   * scan counts; this partition only prevents report prose from describing
   * them as disclosure to an outside company.
   */
  sameOrganization: TrackerEntitySummary[];
  /** All other catalogued domains. Their ownership is not necessarily reviewed. */
  otherOrUnreviewed: TrackerEntitySummary[];
  sameOrganizationName: string | null;
  sameOrganizationDomainCount: number;
};

export function trackerOwnershipBreakdown(
  result: Pick<ScanResult, "requests">,
  subjectDomain: string
): TrackerOwnershipBreakdown {
  const sameOrganizationRequests: NetworkRequestRecord[] = [];
  const otherOrUnreviewedRequests: NetworkRequestRecord[] = [];

  for (const request of result.requests) {
    if (!request.thirdParty || !request.tracker) continue;
    if (isReviewedSameOrganizationDomain(subjectDomain, request.domain)) {
      sameOrganizationRequests.push(request);
    } else {
      otherOrUnreviewedRequests.push(request);
    }
  }

  return {
    sameOrganization: summarizeTrackerRequests(sameOrganizationRequests),
    otherOrUnreviewed: summarizeTrackerRequests(otherOrUnreviewedRequests),
    sameOrganizationName: reviewedOrganizationForDomain(subjectDomain),
    sameOrganizationDomainCount: new Set(
      sameOrganizationRequests.map((request) => request.domain)
    ).size
  };
}

function summarizeTrackerRequests(
  requests: readonly NetworkRequestRecord[]
): TrackerEntitySummary[] {
  const summaries = new Map<
    string,
    { summary: TrackerEntitySummary; domains: Set<string> }
  >();

  for (const request of requests) {
    if (!request.thirdParty || !request.tracker) continue;
    const current = summaries.get(request.tracker.entity) ?? {
      summary: {
        entity: request.tracker.entity,
        requests: 0,
        domains: 0,
        categories: []
      },
      domains: new Set<string>()
    };
    current.summary.requests += 1;
    current.domains.add(request.domain);
    current.summary.domains = current.domains.size;
    if (!current.summary.categories.includes(request.tracker.category)) {
      current.summary.categories.push(request.tracker.category);
    }
    summaries.set(request.tracker.entity, current);
  }

  return Array.from(summaries.values())
    .map(({ summary }) => summary)
    .sort(
      (a, b) =>
        b.requests - a.requests || a.entity.localeCompare(b.entity)
    );
}

/**
 * Catalogued entities for which at least one HTTP response was observed.
 * Receipt attribution stays on the exact retained request row: a lossy host
 * summary can retain one entity while its response status came from another
 * entity's request on the same host. Receipt-oriented report wording must
 * consult this set before saying an entity "saw", "received", or "loaded" the
 * visit.
 */
export function respondedTrackerEntityNames(result: Pick<ScanResult, "requests">): Set<string> {
  const names = new Set<string>();
  for (const request of result.requests) {
    if (request.thirdParty && request.tracker && request.status !== null) {
      names.add(request.tracker.entity);
    }
  }
  return names;
}

/** Response-safe predicate phrase shared by consent headlines and finding cards. */
export function trackerResponseQualification(
  entities: ReadonlyArray<{ entity: string }>,
  responded: ReadonlySet<string>
): string {
  const answered = entities.filter((entity) => responded.has(entity.entity)).length;
  if (answered === entities.length) return "answered requests";
  if (answered > 0) return `were sent requests (${answered.toLocaleString("en-US")} answered; the rest recorded no response)`;
  return "were sent requests that recorded no response, so receipt is unproven";
}

/** An entity whose catalog roles are explicitly tracking-related. */
/** Request rows, reviewed ownership and DNS observations are separate evidence. */
export function consentServiceMatches(run: {
  domain: string;
  evidence: Pick<ScanResult, "requests"> & Required<Pick<ScanResult, "cnameCloaks">>;
}) {
  const ownership = trackerOwnershipBreakdown(run.evidence, run.domain);
  const own = ownership.sameOrganization.filter(isTrackingEntity);
  const aliases = run.evidence.cnameCloaks.filter(alias => isTrackingTrackerMatch(alias.tracker));
  const notes = [
    own.length ? "The visit recorded requests to catalogued services on other domains of the site's own organization." : "",
    aliases.length ? "A first-party DNS alias matched a tracking check. DNS evidence alone cannot establish delivery." : ""
  ].filter(Boolean);
  return { outside: ownership.otherOrUnreviewed.filter(isTrackingEntity), context: notes.join(" ") };
}

export function engineBlockNote(measurement: ShieldsRunMeasurement | null): string {
  if (measurement?.kind !== "engine-blocked") return "";
  const count = measurement.count;
  return count === 0
    ? " The engine recorded no direct blocks. Visit totals can vary between runs."
    : ` The engine directly blocked ${plural(count, "request")} across all hosts. The difference covers third-party traffic only. It may include follow-on requests and run-to-run variance.`;
}

export function isTrackingEntity(entity: TrackerEntitySummary): boolean {
  return hasTrackingRelatedServiceRole(entity.categories);
}

/** True only when the catalog match recorded on this request row carries a reviewed tracking role. */
export function isTrackingTrackerMatch(match: Pick<TrackerMatch, "category">): boolean {
  return hasTrackingRelatedServiceRole([match.category]);
}

/** An entity whose catalog roles are all explicitly operational/non-tracking. */
export function isOperationalEntity(entity: TrackerEntitySummary): boolean {
  return hasOperationalOnlyServiceRoles(entity.categories);
}

/** An identified catalog entity whose functional role remains unclassified. */
export function isUnclassifiedEntity(entity: TrackerEntitySummary): boolean {
  return (
    hasUnknownServiceRole(entity.categories) &&
    !hasTrackingRelatedServiceRole(entity.categories) &&
    !hasOperationalOnlyServiceRoles(entity.categories)
  );
}

/**
 * Retained third-party request rows whose recorded catalog-suffix match
 * carries a tracking role. Classification stays at match scope: an entity's
 * tracking category must never cause its operational, security, or CDN
 * matches to inherit that role.
 * `summary.knownTrackerRequests` counts every catalog match, so aggregate
 * surfaces that say "tracker" must use this instead.
 */
export function trackingServiceRequests(result: Pick<ScanResult, "requests">): number {
  return result.requests.reduce(
    (total, request) =>
      total +
      (request.thirdParty && request.tracker && isTrackingTrackerMatch(request.tracker)
        ? 1
        : 0),
    0
  );
}

/**
 * A WebGL detection recorded under the observer's earlier single-signal rule.
 * Until 2026-07-20 the observer emitted "webgl-entropy-read-v1" on a WebGL
 * parameter read OR a pixel readback; since then it requires both, under the
 * same heuristic id and (on v1) with no detector version to tell the rules
 * apart. No current producer can emit a detection missing either signal, so
 * the evidence shape alone identifies the earlier rule, and the shared guard
 * keeps accepting it so those historical wires still read.
 */
export function isSingleSignalWebglDetection(detection: FingerprintDetectionSummary): boolean {
  return (
    detection.kind === "webgl-fingerprinting" &&
    (detection.evidence.parameters.length === 0 || detection.evidence.readPixelsCalls === 0)
  );
}

/**
 * High-entropy fingerprinting detections (canvas/WebGL/audio/WebRTC), excluding
 * listener-coverage signals and WebGL detections that only satisfied the
 * earlier single-signal rule (see {@link singleSignalWebglDetections}).
 */
export function highEntropyDetections(result: Pick<ScanResult, "fingerprintDetections">): FingerprintDetectionSummary[] {
  return (result.fingerprintDetections ?? []).filter(
    (detection) => HIGH_ENTROPY_FINGERPRINT_KINDS.has(detection.kind) && !isSingleSignalWebglDetection(detection)
  );
}

/** WebGL detections that match only the earlier single-signal rule; presented at info level, never as a heuristic match. */
export function singleSignalWebglDetections(result: Pick<ScanResult, "fingerprintDetections">): FingerprintDetectionSummary[] {
  return (result.fingerprintDetections ?? []).filter(isSingleSignalWebglDetection);
}

/**
 * The HTTP status when the page's top-level navigation returned an error (>= 400),
 * otherwise null. A network-level failure (DNS, refused, timeout) already aborts
 * the scan with an error, but an HTTP error or bot-block page (403/404/500/503)
 * resolves normally, so the scan completes with few or no third-party requests.
 * Those low counts are an artifact of the failed load, not a privacy result, so
 * the headline and findings must not read them as "relatively private".
 *
 * `null` status (e.g. PageGraph/external imports that never carry one) is treated
 * as "unknown", not a failure, to avoid mislabeling reports that legitimately
 * lack a status.
 *
 * Takes the run's top-level status value (v1 `summary.status`, view `status`).
 */
export function scanLoadFailureStatus(status: number | null | undefined): number | null {
  return typeof status === "number" && status >= 400 ? status : null;
}

/**
 * Both wire generations' normalized run-quality marker for an interstitial
 * that answered like a page. R2 retains its frozen `bot-wall-title` reason;
 * v1 derives the more descriptive reason from the scanner-owned warning.
 */
export function scanSuspectedChallengeOrSoftBlock(run: { quality: { reasons: readonly string[] } }): boolean {
  return (
    run.quality.reasons.includes("bot-wall-title") ||
    run.quality.reasons.includes("suspected-challenge-or-soft-block")
  );
}

/** The scanner could not establish that the rendered document was the subject. */
export function scanPageSubjectUnverified(run: {
  warnings: readonly string[];
  quality: { reasons: readonly string[] };
}): boolean {
  return (
    run.warnings.includes(PAGE_SUBJECT_UNVERIFIED_WARNING) ||
    run.quality.reasons.includes("page-subject-unverified") ||
    run.quality.reasons.includes(`capture-loss:${PAGE_SUBJECT_CAPTURE_LOSS_DETAIL}`)
  );
}

/** All fingerprint/behavioral detections on a scan (safe on legacy reports without the field). */
function fingerprintDetections(result: Pick<ScanResult, "fingerprintDetections">): FingerprintDetectionSummary[] {
  return result.fingerprintDetections ?? [];
}

/**
 * Filters listener-coverage origins down to the ones that are genuinely
 * cross-site, using the report's own request log as the oracle: an origin
 * whose host appears in the domain table as first-party (the table is built
 * with real public-suffix logic at scan time) is a same-site sibling that the
 * in-page probe's hostname heuristic misclassified. Origins absent from the
 * request log are kept, since the report holds no evidence either way.
 */
function crossSiteListenerOrigins(result: Pick<ScanResult, "domains">, origins: string[]): string[] {
  const firstPartyHosts = new Set(
    result.domains.filter((domain) => !domain.thirdParty).map((domain) => normalizeOriginHost(domain.domain))
  );
  return origins.filter((origin) => !firstPartyHosts.has(normalizeOriginHost(origin)));
}

export type CrossSiteListenerDetection = {
  detection: Extract<FingerprintDetectionSummary, { kind: "session-recording" | "input-monitoring" }>;
  /**
   * True when same-site origins were removed from the attributed set. The
   * in-page probe reports ONE listener-call total across every origin it
   * attributed and no per-origin breakdown, so the retained count cannot be
   * recomputed for the narrowed set: it still covers the dropped origins.
   * A reader that prints the count beside the narrowed origin names without
   * this flag attributes calls to third parties that did not make them.
   */
  originsNarrowed: boolean;
};

/**
 * A session-recording / input-monitoring detection restricted to cross-site
 * origins, or undefined when every attributed origin turned out to be
 * same-site (the detection then supports no third-party claim).
 */
export function crossSiteListenerDetection(
  result: Pick<ScanResult, "domains" | "fingerprintDetections">,
  kind: "session-recording" | "input-monitoring"
): CrossSiteListenerDetection | undefined {
  const detection = fingerprintDetection(result, kind);
  if (!detection) return undefined;
  const origins = crossSiteListenerOrigins(result, detection.evidence.thirdPartyOrigins);
  if (origins.length === 0) return undefined;
  if (origins.length === detection.evidence.thirdPartyOrigins.length) {
    return { detection, originsNarrowed: false };
  }
  return {
    detection: { ...detection, evidence: { ...detection.evidence, thirdPartyOrigins: origins } },
    originsNarrowed: true
  };
}

/**
 * Whether the report attributes a listener origin to an operator other than
 * the site's own: reviewed ownership placing the host under a different
 * reviewed organization, or a catalog match on a request to that host that
 * reviewed ownership does not fold back into the site's organization.
 *
 * A different registrable domain alone establishes no operator. Sites commonly
 * serve their own scripts from a separate asset domain (githubassets.com for
 * github.com, paypalobjects.com for paypal.com), and reviewed-ownership.ts
 * says the registrable-domain boundary is not by itself evidence of disclosure
 * to an outside company. The listener card used to call every such origin a
 * "third-party script", which told a reader the site's own code was an
 * outside party monitoring input.
 */
export function listenerOriginAttributedToOutsideOperator(
  result: Pick<ScanResult, "requests">,
  subjectDomain: string,
  origin: string
): boolean {
  const host = normalizeOriginHost(origin);
  if (!host) return false;
  const relationship = reviewedOwnershipRelationship(subjectDomain, host);
  if (relationship.kind === "same-organization") return false;
  if (relationship.kind === "different-reviewed-organizations") return true;
  return result.requests.some(
    (request) => request.thirdParty && request.tracker !== null && normalizeOriginHost(request.domain) === host
  );
}

/** The host a recorded listener origin names: a URL or a bare host, lowercased. */
export function normalizeOriginHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
}

export type ShieldsRunMeasurement = {
  /**
   * What `summary.shieldsBlockedRequests` measured on this run:
   * "filter-matches" = requests that MATCHED Brave's filter lists while
   * loading normally (classification; nothing was blocked); "engine-blocked" =
   * requests the engine actually aborted in this visit (block simulation).
   * The two are different measurements and must never share a label.
   */
  kind: "filter-matches" | "engine-blocked";
  count: number;
  /**
   * Whether the scanner recorded engine verification facts for this run, or
   * the measurement was derived from a v1 wire that carries none. Readers must
   * not describe a derived count as verified: on a legacy report the
   * verification facts are precisely what is missing.
   */
  /**
   * How many requests the engine actually EVALUATED, when the run recorded it.
   *
   * This is the only honest denominator for `count`. The retained request total
   * is a different population: evaluation happens at the passive-load boundary,
   * while later "straggler" rows are retained but deliberately not folded into
   * the frozen counter. Pairing the matched count with the retained total
   * therefore reads as a ratio over requests that were never evaluated.
   *
   * Paired with `origin` as a discriminated union: a recorded measurement
   * always has the number, a legacy-derived one never does. That removes the
   * unreachable "recorded but unknown denominator" branch a reader would
   * otherwise have to be given wording for.
   */
} & (
  | { origin: "recorded"; evaluated: number }
  | { origin: "legacy-derived"; evaluated: null }
);

/**
 * The Shields engine measurement a run carries, or null when the engine was
 * off. Takes the view's run shape; a v1 wire caller adapts via
 * `{ counts: { shieldsBlockedRequests: summary.shieldsBlockedRequests ?? null },
 *    conditions: { adblockActive: conditions.adblock?.active ?? null, shieldsMode: conditions.shieldsMode ?? null } }`.
 */
export function shieldsRunMeasurement(run: {
  counts: { shieldsBlockedRequests: number | null };
  conditions: { adblockActive: boolean | null; shieldsMode: string | null };
  verificationFacts?: {
    shields: {
      engineLoaded: boolean;
      applied: boolean;
      requestsEvaluated: number;
      requestsMatched: number;
      requestsActuallyBlocked: number;
    } | null;
  } | null;
}): ShieldsRunMeasurement | null {
  const facts = run.verificationFacts?.shields;
  if (facts) {
    if (!facts.engineLoaded || facts.requestsEvaluated === 0) return null;
    return facts.applied
      ? {
          kind: "engine-blocked",
          count: facts.requestsActuallyBlocked,
          origin: "recorded",
          evaluated: facts.requestsEvaluated
        }
      : {
          kind: "filter-matches",
          count: facts.requestsMatched,
          origin: "recorded",
          evaluated: facts.requestsEvaluated
        };
  }
  const count = run.counts.shieldsBlockedRequests;
  if (typeof count !== "number" || run.conditions.adblockActive !== true) return null;
  return {
    kind: run.conditions.shieldsMode === "block-simulation" ? "engine-blocked" : "filter-matches",
    count,
    origin: "legacy-derived",
    evaluated: null
  };
}

/**
 * The metric grid's detail line for a filter-matches measurement.
 *
 * A recorded run names the only honest denominator: the requests the engine
 * evaluated, an exact route-time counter that request-capture censoring never
 * truncates. A legacy v1 wire records no evaluated count, so no ratio can be
 * stated at all: this line used to pair the v1 counter with the retained
 * request total, the exact two-population conflation the docblock above
 * rejects, on the same page whose headline can explicitly refuse to state a
 * ratio. It now names the counter's provenance and what is missing, with no
 * denominator.
 *
 * One builder feeds the grid so the card, the headline, and this line cannot
 * drift apart again; the grid guard asserts against this function, not a
 * restated copy.
 */
export function shieldsFilterMatchDetail(measurement: ShieldsRunMeasurement): string {
  return measurement.origin === "recorded"
    ? `verified over ${formatCount(measurement.evaluated)} requests the engine evaluated`
    : "classification reported by this visit; no engine readback recorded";
}

export type GpcRunMeasurement = {
  configured: boolean;
  observed: boolean | null;
  outcome: "verified" | "contradicted" | "unverified" | "configured-only";
};

/** Keep configured GPC state distinct from the r2 header/JS readback. */
export function gpcRunMeasurement(run: {
  conditions: { gpcEnabled: boolean };
  verificationFacts?: {
    gpc: {
      header: "confirmed-present" | "confirmed-absent" | "unobservable";
      jsSignal: "confirmed-true" | "confirmed-false" | "confirmed-absent" | "read-failed" | "unobservable";
    } | null;
  } | null;
}): GpcRunMeasurement {
  const configured = run.conditions.gpcEnabled;
  const facts = run.verificationFacts?.gpc;
  if (!facts) return { configured, observed: null, outcome: "configured-only" };

  const observed =
    facts.header === "confirmed-present" && facts.jsSignal === "confirmed-true"
      ? true
      : facts.header === "confirmed-absent" &&
          (facts.jsSignal === "confirmed-absent" || facts.jsSignal === "confirmed-false")
        ? false
        : null;
  return {
    configured,
    observed,
    outcome: observed === null ? "unverified" : observed === configured ? "verified" : "contradicted"
  };
}

/** The single detection of a given kind, narrowed to its evidence shape, if present. */
export function fingerprintDetection<K extends FingerprintDetectionSummary["kind"]>(
  result: Pick<ScanResult, "fingerprintDetections">,
  kind: K
): Extract<FingerprintDetectionSummary, { kind: K }> | undefined {
  return fingerprintDetections(result).find((detection) => detection.kind === kind) as
    | Extract<FingerprintDetectionSummary, { kind: K }>
    | undefined;
}

/** Short human label for a behavioral fingerprinting detection. */
export function detectionLabel(detection: FingerprintDetectionSummary): string {
  if (detection.kind === "canvas-fingerprinting") return "Canvas fingerprinting heuristic";
  if (detection.kind === "canvas-font-fingerprinting") return "Canvas font probing heuristic";
  if (detection.kind === "webgl-fingerprinting") {
    return isSingleSignalWebglDetection(detection)
      ? "WebGL entropy-read heuristic (earlier single-signal rule)"
      : "WebGL entropy-read heuristic";
  }
  if (detection.kind === "audio-fingerprinting") return "Offline audio rendering heuristic";
  if (detection.kind === "webrtc-fingerprinting") return "WebRTC peer-connection probing";
  if (detection.kind === "session-recording") return "Session-recording listener coverage";
  if (detection.kind === "input-monitoring") return "Input-monitoring listener coverage";
  return "Keystroke / input exfiltration";
}

/** One-line evidence summary for a behavioral fingerprinting detection. */
export function detectionEvidence(detection: FingerprintDetectionSummary): string {
  if (detection.kind === "canvas-fingerprinting") {
    return `${plural(detection.count, "canvas", "canvases")} matched; reads: ${humanList(detection.evidence.readApis)}`;
  }

  if (detection.kind === "canvas-font-fingerprinting") {
    return `${plural(detection.evidence.measureTextCalls, "measureText call")} across up to ${plural(
      detection.evidence.maxDistinctFonts,
      "font"
    )}; measured text contents are not stored`;
  }

  if (detection.kind === "webgl-fingerprinting") {
    const parameters = detection.evidence.parameters.length > 0 ? `; parameters: ${humanList(detection.evidence.parameters)}` : "";
    return `${plural(detection.evidence.getParameterCalls, "parameter read")} and ${plural(
      detection.evidence.readPixelsCalls,
      "pixel readback"
    )}${parameters}`;
  }

  if (detection.kind === "audio-fingerprinting") {
    return `${plural(detection.evidence.offlineRenderCalls, "offline render")} with ${humanList(detection.evidence.apis)}`;
  }

  if (detection.kind === "webrtc-fingerprinting") {
    return `${plural(detection.evidence.constructorCalls, "peer connection")} with ${plural(
      detection.evidence.createDataChannelCalls,
      "data channel"
    )}, ${plural(detection.evidence.createOfferCalls, "offer")}, and ${plural(
      detection.evidence.setLocalDescriptionCalls,
      "local description"
    )}`;
  }

  if (detection.kind === "keystroke-exfiltration") {
    return `typed value was sent to ${humanList(detection.evidence.recipients.map(displayHost))} as ${humanList(
      displayKeystrokeEncodings(detection.evidence.encodings)
    )}, from ${plural(detection.evidence.fieldsTyped, "field")}`;
  }

  // The observer counts every addEventListener invocation and never wraps
  // removeEventListener, so this total is a count of registration CALLS, not of
  // listeners live at snapshot time: re-adding an identical handler is a DOM
  // no-op that still increments, and a removed handler still counts. "With X
  // in the registration call chain", never "from X": stack attribution records
  // the origins present in the bounded call chain, and first-party code can
  // register its own listeners through a third-party helper, so the wire
  // cannot establish that the named script registered anything.
  return `${plural(detection.evidence.totalListenerCalls, "addEventListener call")} with ${humanList(
    detection.evidence.thirdPartyOrigins.map(displayPublicUrl)
  )} in the registration call chain, across ${humanList(detection.evidence.eventTypes)} on ${humanList(
    detection.evidence.listenerTargets
  )}; repeat registrations of the same handler count separately and removals are not observed`;
}

/**
 * The evidence line the browser-signals table prints for one detection of a
 * run, with listener origins checked against that run's own domain table.
 *
 * The in-page probe decides "third party" from the address the scan was asked
 * for. After a cross-site redirect that is the wrong site, so the landing
 * site's own sibling host (static.example.org on www.example.org) is recorded
 * among `thirdPartyOrigins`. The cards already drop such origins
 * (crossSiteListenerDetection); the table printed the raw list, naming the
 * site's own host as an outside origin in the registration call chain. The
 * call total is one number across every origin the probe attributed, so it is
 * never bound to the narrowed names alone.
 */
export function detectionEvidenceForRun(
  result: Pick<ScanResult, "domains">,
  detection: FingerprintDetectionSummary
): string {
  if (detection.kind !== "session-recording" && detection.kind !== "input-monitoring") {
    return detectionEvidence(detection);
  }
  const recorded = detection.evidence.thirdPartyOrigins;
  const crossSite = crossSiteListenerOrigins(result, recorded);
  if (crossSite.length === recorded.length) return detectionEvidence(detection);
  const calls = plural(detection.evidence.totalListenerCalls, "addEventListener call");
  const scope = `across ${humanList(detection.evidence.eventTypes)} on ${humanList(
    detection.evidence.listenerTargets
  )}; repeat registrations of the same handler count separately and removals are not observed`;
  return crossSite.length === 0
    ? `${calls} with only hosts this report's domain table lists as the site's own in the registration call chain, ${scope}`
    : `${calls} attributed across ${humanList(
        crossSite.map(displayPublicUrl)
      )} and same-site origins the probe could not separate, ${scope}`;
}

/**
 * The only screenshot format the scanner produces (and the only one the UI may
 * render): an inline base64 image data URI. An UPLOADED report could carry an
 * arbitrary URL in this field, and rendering it would make every viewer's
 * browser issue a request to a host of the uploader's choosing.
 */
export function displayableScreenshot(value: string | null | undefined): string | null {
  return isSafeInlineScreenshotDataUri(value) ? value : null;
}

const HASHED_KEYSTROKE_ENCODINGS = new Set(["md5", "sha1", "sha256"]);

/**
 * Whether a keystroke-exfiltration leak appeared as a one-way HASH
 * (md5/sha1/sha256) rather than only plain text or a reversible transport
 * encoding (base64/hex/base64url). A hash cannot drive a functional type-ahead
 * (the recipient cannot recover the typed value), so it is the distinctive
 * signal of deliberate identity capture and earns the loud alarm. Plain text
 * and reversible encodings stay a calmer severity: they are consistent with a
 * third-party search/autocomplete, even though the keystrokes still leave the
 * site. Reversible base64/hex are common in legitimate APIs, so treating them
 * as covert capture would over-claim. Drives the finding level and headline tone.
 */
export function keystrokeLeakHashed(encodings: string[]): boolean {
  return encodings.some((encoding) => HASHED_KEYSTROKE_ENCODINGS.has(encoding));
}

/**
 * The encodings a reader is shown. For the scanner's own sentinels the base64
 * and base64url needles are the same characters (letters and digits never
 * encode to the two characters the forms differ in), so one occurrence
 * matches both; listing both named one form twice. A base64url match alone
 * stays as it is.
 */
export function displayKeystrokeEncodings(encodings: readonly string[]): string[] {
  return encodings.includes("base64") ? encodings.filter((encoding) => encoding !== "base64url") : [...encodings];
}

/** The hashed and the recoverable forms a detection recorded, each in display order. */
export function keystrokeForms(encodings: readonly string[]): { hashed: string[]; recoverable: string[] } {
  const shown = displayKeystrokeEncodings(encodings);
  return {
    hashed: shown.filter((encoding) => HASHED_KEYSTROKE_ENCODINGS.has(encoding)),
    recoverable: shown.filter((encoding) => !HASHED_KEYSTROKE_ENCODINGS.has(encoding))
  };
}

/**
 * Whether a detection's recipients and encodings cannot be paired: it keeps
 * them as two separate lists, so with several recipients and both hashed and
 * recoverable forms the report cannot say which recipient received which.
 */
export function keystrokeFormsUnpaired(evidence: { recipients: readonly string[]; encodings: readonly string[] }): boolean {
  const forms = keystrokeForms(evidence.encodings);
  return evidence.recipients.length > 1 && forms.hashed.length > 0 && forms.recoverable.length > 0;
}

const PIXEL_FIELD_LABELS: Record<PixelMatchField, string> = {
  email: "email",
  phone: "phone",
  name: "name",
  address: "postal address",
  date_of_birth: "date of birth",
  gender: "gender",
  external_id: "external ID"
};

/** Human label for an advanced-matching identifier category. */
export function pixelFieldLabel(field: PixelMatchField): string {
  return PIXEL_FIELD_LABELS[field] ?? field;
}

/**
 * A decoded pixel event's name as a reader sees it. On a report with a
 * published correction the X "Purchase" label is marked as withdrawn; every
 * list that names pixel events reads this, so none can show the bare label.
 */
export function pixelEventLabel(platform: string, event: string, corrected: boolean): string {
  return corrected && platform === "X" && event === "Purchase"
    ? "Purchase (unsupported historical label; see correction)"
    : event;
}

/** Pixel-level events observed (safe on legacy reports without the field). */
export function pixelEventSummaries(result: Pick<ScanResult, "pixelEvents">): PixelEventSummary[] {
  return result.pixelEvents ?? [];
}

/** One-line evidence summary for a platform's decoded pixel activity. */
export function pixelEventEvidence(pixel: PixelEventSummary): string {
  const events = pixel.events.length > 0 ? humanList(pixel.events, 5) : "no named event";
  const identifiers =
    pixel.advancedMatching.length > 0 ? `; identifiers ${humanList(pixel.advancedMatching.map(pixelFieldLabel))}` : "";
  return `${pixel.product}: ${events}${identifiers} (${plural(pixel.requests, "request")})`;
}

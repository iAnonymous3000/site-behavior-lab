import type {
  ComparisonDiff,
  ComparisonMetricDelta,
  ComparisonRunLabels,
  ComparisonScanResult,
  ComparisonType,
  CookieChange,
  CookieRecord,
  DomainChange,
  DomainSummary,
  EntityChange,
  FingerprintDetectionSummary,
  FingerprintingChange,
  NetworkRequestRecord,
  PixelEventChange,
  PixelEventSummary,
  ProvenanceChange,
  ScanResult,
  StorageKeyChange,
  StorageRecord
} from "./types";
import { catalogEntitySummaries } from "./report-insights";
import { SCAN_REPORT_SCHEMA_VERSION } from "./types";

// Tie order decides which entries survive the v1 wire cap. Match the
// publishing locale even when a saved comparison is opened in another one.
const compareLabels = new Intl.Collator("en-US").compare;

/**
 * Upper bound on entries kept in each diff list, keeping stored comparison
 * JSON and rendered DOM bounded. Entries are sorted by request volume first,
 * so a capped list keeps the largest changes.
 *
 * Exported because the cap is not recoverable from the list afterwards: a
 * clipped list is indistinguishable from a complete one, so any reader that
 * would otherwise present a capped list as the whole set has to say it is
 * capped. Compare `bounded-page-collector`, which can carry `omittedCount`
 * because it is not a frozen wire shape. A list's length reaching the cap
 * does not show that it was cut; `comparisonListsCut` says which lists were.
 */
export const MAX_DIFF_LIST = 100;

/** Which comparison arm the producer actually executed first, drawn at random per pair (one pair is not counterbalanced). */
export type ComparisonExecutedFirst = "baseline" | "variant";

/**
 * Producer disclosure of the executed arm order. Frozen v1 has no structural
 * order field, so this sentence is the record: the public warning boundary
 * (lib/redact-scan-report-v1.ts) admits it by exact shape with a known run
 * label, and readers recover the order from it or from the per-run timestamps.
 * The view layer reads it back by exact match with this function's output
 * (viewFromV1Report), so rewording it would leave every stored v1 report's
 * order unrecorded; lib/comparison-visit-order-corpus.test.ts fails if that
 * happens.
 */
export function comparisonOrderDisclosure(runLabels: ComparisonRunLabels, executedFirst: ComparisonExecutedFirst): string {
  return `The two visits ran in randomized order; the "${runLabels[executedFirst]}" visit ran first.`;
}

export const GPC_COMPARISON_TITLE = "GPC off/on comparison";
export const SHIELDS_COMPARISON_TITLE = "Brave-list blocking off/on comparison";
export const TEMPORAL_COMPARISON_TITLE = "Before/after site behavior comparison";

/**
 * Titles an earlier version of this module wrote, which stored and committed
 * reports still carry. Each was replaced, never reused, so the set only grows.
 * - "Shields off/on comparison": 8cc238c4, the first Shields title.
 * - "Brave Shields off/on comparison": 69c4439e, its rename.
 * - The three "clicked" consent attempts: a9c2bc8a, before the activation
 *   vocabulary (eb466b98) replaced them.
 */
export const LEGACY_COMPARISON_TITLES: readonly string[] = [
  "Shields off/on comparison",
  "Brave Shields off/on comparison",
  "Consent comparison attempt (no banner clicked)",
  "Consent comparison attempt (only Accept all clicked)",
  "Consent comparison attempt (only Reject all clicked)"
];

/**
 * Every title a comparison producer in this module has ever written: the
 * three fixed titles, every title consentComparisonTitle can return, and the
 * legacy ones. A v1 comparison is only ever titled from this module, so a
 * reader can hold a stored title to this set.
 */
export function producerComparisonTitles(): ReadonlySet<string> {
  const consent = [true, false].flatMap((baseline) =>
    [true, false].map((variant) => consentComparisonTitle({ baseline, variant }))
  );
  return new Set([
    GPC_COMPARISON_TITLE,
    SHIELDS_COMPARISON_TITLE,
    TEMPORAL_COMPARISON_TITLE,
    ...consent,
    ...LEGACY_COMPARISON_TITLES
  ]);
}

export function createGpcComparisonReport(
  baseline: ScanResult,
  variant: ScanResult,
  options: { executedFirst?: ComparisonExecutedFirst } = {}
): ComparisonScanResult {
  return createComparisonReport({
    comparisonType: "gpc",
    title: GPC_COMPARISON_TITLE,
    runLabels: {
      baseline: "GPC off",
      variant: "GPC on"
    },
    baseline,
    variant,
    executedFirst: options.executedFirst,
    warningPrefix: "Comparison runs are sequential automated visits, not simultaneous observations. Differences can also come from timing, experiments, cache state, consent state, or bot detection."
  });
}

export function createShieldsComparisonReport(
  baseline: ScanResult,
  variant: ScanResult,
  options: { executedFirst?: ComparisonExecutedFirst } = {}
): ComparisonScanResult {
  // "Brave-list blocking", never "Shields on": the blocking arm runs Brave's
  // ad-block engine and default Shields lists as a block SIMULATION in this
  // scanner's browser, not a live Brave-browser visit. (The view layer
  // normalizes the older "Shields off/on" labels on already-stored reports.)
  return createComparisonReport({
    comparisonType: "shields",
    title: SHIELDS_COMPARISON_TITLE,
    runLabels: {
      baseline: "No blocking",
      variant: "Brave-list blocking"
    },
    baseline,
    variant,
    executedFirst: options.executedFirst,
    warningPrefix:
      "Brave-list blocking comparison runs should be collected under matched crawl conditions, and the blocking run is a simulation with Brave's engine and default lists in this scanner's browser, not a live Brave visit. Differences can still reflect timing, experiments, cache state, consent state, or bot detection."
  });
}

/**
 * The consent comparison title the recorded facts support: only a pair whose
 * accept AND reject controls were activated (found, clicked, and visibly
 * reacting) is an accept/reject comparison; anything else is an attempt, named
 * for what was missed. Shared with the view layer, which rewrites the legacy
 * stored title the same way.
 *
 * The vocabulary is activation, never clicking, because the frozen v1 wire
 * carries one boolean: `clicked` is false both for a search that found no
 * control and for a click that dispatched and never visibly responded (the
 * scanner records "dispatch-unconfirmed" and warns that the visit's traffic may
 * post-date that click). Titling the second case "no banner clicked" published
 * a report whose own warning contradicted its name, so this says only what the
 * boolean supports: no control was seen to activate.
 */
export function consentComparisonTitle(activated: { baseline: boolean; variant: boolean }): string {
  if (activated.baseline && activated.variant) return "Consent accept/reject comparison";
  if (!activated.baseline && !activated.variant) return "Consent comparison attempt (no control activated)";
  return activated.baseline
    ? "Consent comparison attempt (only Accept all activated)"
    : "Consent comparison attempt (only Reject all activated)";
}

export function createConsentComparisonReport(
  acceptRun: ScanResult,
  rejectRun: ScanResult,
  options: { executedFirst?: ComparisonExecutedFirst } = {}
): ComparisonScanResult {
  // Baseline = the accept-all run (the maximal, "unprotected" behavior, matching
  // how GPC/Shields comparisons lead with the off run); variant = reject-all.
  // The title and arm labels come from what each run RECORDED: a visit with no
  // activated control did not demonstrably record a choice, and labeling it
  // "Accept all"/"Reject all" would present run-to-run variance as a
  // comparison of the two choices. "attempt" covers both a search that found
  // nothing and a click that never visibly responded, which the frozen wire
  // cannot tell apart. (The view layer applies the same rewrite to
  // already-stored legacy reports.)
  const activated = {
    baseline: acceptRun.consentInteraction?.clicked === true,
    variant: rejectRun.consentInteraction?.clicked === true
  };
  return createComparisonReport({
    comparisonType: "consent",
    title: consentComparisonTitle(activated),
    runLabels: {
      baseline: activated.baseline ? "Accept-all click" : "Accept-all attempt",
      variant: activated.variant ? "Reject-all click" : "Reject-all attempt"
    },
    baseline: acceptRun,
    variant: rejectRun,
    executedFirst: options.executedFirst,
    warningPrefix:
      "Consent comparison runs are sequential automated visits: one asked to click the banner's accept-all choice, one asked to click reject-all (first layer only). A run where no control was clicked reflects the pre-consent state instead; see each run's consent note. Differences can also come from timing, experiments, cache state, or bot detection."
  });
}

/**
 * Order two single-scan reports by their recorded scannedAt so a temporal
 * pair's "Before" arm really is the older visit regardless of pick order.
 * Returns null when the recorded timestamps cannot order the pair (missing,
 * unparseable, or identical); the eligibility gate rejects such a pair, so
 * callers should surface the problem instead of building it.
 */
export function orderTemporalPair(a: ScanResult, b: ScanResult): [ScanResult, ScanResult] | null {
  const aMs = Date.parse(a.conditions.scannedAt ?? "");
  const bMs = Date.parse(b.conditions.scannedAt ?? "");
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs) || aMs === bMs) return null;
  return aMs < bMs ? [a, b] : [b, a];
}

export function createTemporalComparisonReport(before: ScanResult, after: ScanResult): ComparisonScanResult {
  return createComparisonReport({
    comparisonType: "temporal",
    title: TEMPORAL_COMPARISON_TITLE,
    runLabels: {
      baseline: "Before",
      variant: "After"
    },
    baseline: before,
    variant: after,
    warningPrefix:
      "Temporal comparison runs are separate observations. Differences can reflect site releases, experiments, timing, geography, cache state, or bot detection."
  });
}

export function createComparisonReport({
  comparisonType,
  title,
  runLabels,
  baseline,
  variant,
  warningPrefix,
  executedFirst
}: {
  comparisonType: ComparisonType;
  title: string;
  runLabels: ComparisonRunLabels;
  baseline: ScanResult;
  variant: ScanResult;
  warningPrefix: string;
  /** Recorded only when the producer really drew this pair's order at random. */
  executedFirst?: ComparisonExecutedFirst;
}): ComparisonScanResult {
  const diff = compareScanResults(baseline, variant);
  const warnings = [
    warningPrefix,
    ...(executedFirst ? [comparisonOrderDisclosure(runLabels, executedFirst)] : []),
    ...prefixWarnings(runLabels.baseline, baseline.warnings),
    ...prefixWarnings(runLabels.variant, variant.warnings)
  ];

  return {
    ok: true,
    schemaVersion: SCAN_REPORT_SCHEMA_VERSION,
    reportType: "comparison",
    comparisonType,
    title,
    runLabels,
    requestedUrl: variant.conditions.requestedUrl,
    scannedAt: variant.conditions.scannedAt,
    device: variant.conditions.viewport.isMobile ? "mobile" : "desktop",
    baseline,
    variant,
    diff,
    warnings
  };
}

/**
 * The v1 wire's `diff`, as the producer writes it, redaction rebuilds it and
 * the v1 reader recomputes it to reconcile a stored report. Its entity lists
 * keep the domain-summary rule (see EntityListRule), so a v1 comparison
 * stored under any earlier release still reconciles.
 */
export function compareScanResults(before: ScanResult, after: ScanResult): ComparisonDiff {
  return compareRunFacts(runFactsFromScanResult(before), runFactsFromScanResult(after), "v1-wire");
}

/**
 * Which rule a diff's "entities only in one visit" lists follow.
 *
 * "rows" is the run's exact catalog entities (catalogEntitySummaries): each
 * request row's own match, and a domain summary only for an entity no row
 * names, third party only, as the visit's own report reads them. It is what a
 * reader is shown.
 *
 * "v1-wire" is the rule every stored v1 diff was written with: each domain
 * summary's one retained match, counting every request on that host. A host
 * can carry rows of two entities, or a match on one row of many: redaction's
 * `{label}` generalization merges hosts with and without a match into one
 * published host (the committed 20260727-3f4388ac baseline publishes one
 * Google row among nine on `{label}.google.com`). So the two rules can differ
 * on scanner-made reports, and the v1 reader reconciles the stored diff
 * against this rule, never the other.
 */
export type EntityListRule = "rows" | "v1-wire";

/**
 * The count and evidence surface the diff derives from. Structurally matched
 * by the view seam's `RunView`, so a consumer holding views computes the diff
 * the producer wrote from the same definition, and a v2 pair (which carries no
 * v1-shaped diff) or a tampered upload gets identical treatment. Only the
 * entity lists' rule is chosen by the caller (EntityListRule).
 */
export type ComparisonRunFacts = {
  counts: {
    totalRequests: number;
    thirdPartyRequests: number;
    knownTrackerRequests: number;
    thirdPartyDomains: number;
    cookies: number;
    thirdPartyCookies: number;
    storageEntries: number;
    fingerprintEvents: number;
    shieldsBlockedRequests: number | null;
  };
  evidence: {
    requests: NetworkRequestRecord[];
    domains: DomainSummary[];
    cookies: CookieRecord[];
    storage: StorageRecord[];
    fingerprintDetections: FingerprintDetectionSummary[];
    pixelEvents: PixelEventSummary[];
  };
};

function runFactsFromScanResult(result: ScanResult): ComparisonRunFacts {
  return {
    counts: {
      totalRequests: result.summary.totalRequests,
      thirdPartyRequests: result.summary.thirdPartyRequests,
      knownTrackerRequests: result.summary.knownTrackerRequests,
      thirdPartyDomains: result.summary.thirdPartyDomains,
      cookies: result.summary.cookies,
      thirdPartyCookies: result.summary.thirdPartyCookies,
      storageEntries: result.summary.storageEntries,
      fingerprintEvents: result.summary.fingerprintEvents,
      shieldsBlockedRequests: result.summary.shieldsBlockedRequests ?? null
    },
    evidence: {
      requests: result.requests,
      domains: result.domains,
      cookies: result.cookies,
      storage: result.storage,
      fingerprintDetections: result.fingerprintDetections ?? [],
      pixelEvents: result.pixelEvents ?? []
    }
  };
}

export function compareRunFacts(
  before: ComparisonRunFacts,
  after: ComparisonRunFacts,
  entityLists: EntityListRule
): ComparisonDiff {
  return buildComparisonDiff(before, after, entityLists, MAX_DIFF_LIST);
}

/**
 * The lists of a comparison's diff that hold more changes than MAX_DIFF_LIST,
 * by name, so a reader is told a list was cut only when it was. The list
 * alone cannot say: one cut at the cap and one that ends exactly there are
 * the same length. Each list is built here one entry past the cap, by the
 * rules the diff itself uses, and only its length is read. The diff a report
 * writes and a panel shows is `compareRunFacts`, with the cap unchanged.
 */
export function comparisonListsCut(
  before: ComparisonRunFacts,
  after: ComparisonRunFacts,
  entityLists: EntityListRule
): ReadonlySet<keyof ComparisonDiff> {
  const cut = new Set<keyof ComparisonDiff>();
  for (const [name, value] of Object.entries(buildComparisonDiff(before, after, entityLists, MAX_DIFF_LIST + 1))) {
    if (Array.isArray(value) && value.length > MAX_DIFF_LIST) cut.add(name as keyof ComparisonDiff);
  }
  return cut;
}

function buildComparisonDiff(
  before: ComparisonRunFacts,
  after: ComparisonRunFacts,
  entityLists: EntityListRule,
  listLimit: number
): ComparisonDiff {
  const diff: ComparisonDiff = {
    totalRequests: delta(before.counts.totalRequests, after.counts.totalRequests),
    thirdPartyRequests: delta(before.counts.thirdPartyRequests, after.counts.thirdPartyRequests),
    knownTrackerRequests: delta(before.counts.knownTrackerRequests, after.counts.knownTrackerRequests),
    thirdPartyDomains: delta(before.counts.thirdPartyDomains, after.counts.thirdPartyDomains),
    cookies: delta(before.counts.cookies, after.counts.cookies),
    thirdPartyCookies: delta(before.counts.thirdPartyCookies, after.counts.thirdPartyCookies),
    storageEntries: delta(before.counts.storageEntries, after.counts.storageEntries),
    fingerprintEvents: delta(before.counts.fingerprintEvents, after.counts.fingerprintEvents),
    addedDomains: domainChanges(before.evidence.domains, after.evidence.domains, listLimit),
    removedDomains: domainChanges(after.evidence.domains, before.evidence.domains, listLimit),
    addedEntities: entityChanges(before.evidence, after.evidence, entityLists, listLimit),
    removedEntities: entityChanges(after.evidence, before.evidence, entityLists, listLimit),
    addedCookies: cookieChanges(before.evidence.cookies, after.evidence.cookies, listLimit),
    removedCookies: cookieChanges(after.evidence.cookies, before.evidence.cookies, listLimit),
    addedStorageKeys: storageKeyChanges(before.evidence.storage, after.evidence.storage, listLimit),
    removedStorageKeys: storageKeyChanges(after.evidence.storage, before.evidence.storage, listLimit),
    addedFingerprinting: fingerprintingChanges(before.evidence.fingerprintDetections, after.evidence.fingerprintDetections, listLimit),
    removedFingerprinting: fingerprintingChanges(after.evidence.fingerprintDetections, before.evidence.fingerprintDetections, listLimit),
    addedProvenance: provenanceChanges(before.evidence.requests, after.evidence.requests, listLimit),
    removedProvenance: provenanceChanges(after.evidence.requests, before.evidence.requests, listLimit)
  };

  const shieldsBlockedRequests = optionalDelta(
    before.counts.shieldsBlockedRequests ?? undefined,
    after.counts.shieldsBlockedRequests ?? undefined
  );
  if (shieldsBlockedRequests) diff.shieldsBlockedRequests = shieldsBlockedRequests;

  // Pixel-level detail behind the entity diff: when Shields blocks facebook.com,
  // "Meta" already drops out of removedEntities, but this also names the pixel
  // and the events that stopped firing (e.g. Meta Pixel: PageView, Purchase).
  const addedPixelEvents = pixelEventChanges(before.evidence.pixelEvents, after.evidence.pixelEvents, listLimit);
  const removedPixelEvents = pixelEventChanges(after.evidence.pixelEvents, before.evidence.pixelEvents, listLimit);
  if (addedPixelEvents.length > 0) diff.addedPixelEvents = addedPixelEvents;
  if (removedPixelEvents.length > 0) diff.removedPixelEvents = removedPixelEvents;

  return diff;
}

function delta(before: number, after: number): ComparisonMetricDelta {
  return {
    before,
    after,
    delta: after - before
  };
}

function optionalDelta(before: number | undefined, after: number | undefined): ComparisonMetricDelta | undefined {
  if (before === undefined || after === undefined) return undefined;
  return delta(before, after);
}

function domainChanges(before: DomainSummary[], after: DomainSummary[], limit: number): DomainChange[] {
  const beforeDomains = new Set(before.map((domain) => domain.domain));
  return after
    .filter((domain) => !beforeDomains.has(domain.domain))
    .map((domain) => ({
      domain: domain.domain,
      requests: domain.requests,
      tracker: domain.tracker
    }))
    .sort((a, b) => b.requests - a.requests || compareLabels(a.domain, b.domain))
    .slice(0, limit);
}

/**
 * Entities one visit names and the other does not, by the given rule. Under
 * "v1-wire" a host's domain summary keeps only one of its rows' matches, so
 * request order alone could move an entity between the lists while both
 * visits' own reports named it; "rows" reads each request's own match.
 */
function entityChanges(
  before: ComparisonRunFacts["evidence"],
  after: ComparisonRunFacts["evidence"],
  rule: EntityListRule,
  limit: number
): EntityChange[] {
  const entitiesOf = (evidence: ComparisonRunFacts["evidence"]): Array<{ entity: string; requests: number; domains: number }> =>
    rule === "rows" ? catalogEntitySummaries(evidence) : v1WireEntitySummaries(evidence.domains);
  const beforeEntities = new Set(entitiesOf(before).map((summary) => summary.entity));
  return entitiesOf(after)
    .filter((summary) => !beforeEntities.has(summary.entity))
    .map((summary) => ({
      entity: summary.entity,
      requests: summary.requests,
      domains: summary.domains
    }))
    .sort((a, b) => b.requests - a.requests || compareLabels(a.entity, b.entity))
    .slice(0, limit);
}

function cookieChanges(before: CookieRecord[], after: CookieRecord[], limit: number): CookieChange[] {
  const beforeKeys = new Set(before.map(cookieKey));
  const seen = new Set<string>();
  const changes: CookieChange[] = [];

  for (const cookie of after) {
    const key = cookieKey(cookie);
    if (beforeKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    changes.push({ name: cookie.name, domain: cookie.domain, thirdParty: cookie.thirdParty });
  }

  return changes
    .sort(
      (a, b) =>
        Number(b.thirdParty) - Number(a.thirdParty) || compareLabels(a.domain, b.domain) || compareLabels(a.name, b.name)
    )
    .slice(0, limit);
}

function cookieKey(cookie: CookieRecord): string {
  return `${cookie.name}\u001f${cookie.domain}\u001f${cookie.path}`;
}

function storageKeyChanges(before: StorageRecord[], after: StorageRecord[], limit: number): StorageKeyChange[] {
  const beforeKeys = new Set(before.map(storageKey));
  const seen = new Set<string>();
  const changes: StorageKeyChange[] = [];

  for (const record of after) {
    const key = storageKey(record);
    if (beforeKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    changes.push({ area: record.area, key: record.key });
  }

  return changes
    .sort((a, b) => compareLabels(a.area, b.area) || compareLabels(a.key, b.key))
    .slice(0, limit);
}

function storageKey(record: StorageRecord): string {
  return `${record.area}\u001f${record.key}`;
}

function fingerprintingChanges(
  before: FingerprintDetectionSummary[] | undefined,
  after: FingerprintDetectionSummary[] | undefined,
  limit: number
): FingerprintingChange[] {
  const beforeKinds = new Set((before ?? []).map((detection) => detection.kind));

  return (after ?? [])
    .filter((detection) => !beforeKinds.has(detection.kind))
    .map((detection) => ({ kind: detection.kind, heuristic: detection.heuristic, count: detection.count }))
    .sort((a, b) => b.count - a.count || compareLabels(a.kind, b.kind))
    .slice(0, limit);
}

/**
 * Pixel activity in `candidate` that the matching `baseline` platform did not
 * have. A platform absent from `baseline` yields its whole event/identifier list
 * (the common Shields case: blocking facebook.com drops Meta entirely); a
 * platform present in both yields only the events and identifiers that changed,
 * so partial blocking and temporal event changes are not lost.
 */
function pixelEventChanges(
  baseline: PixelEventSummary[] | undefined,
  candidate: PixelEventSummary[] | undefined,
  limit: number
): PixelEventChange[] {
  const baselineByPlatform = new Map((baseline ?? []).map((pixel) => [pixel.platform, pixel]));

  const changes: PixelEventChange[] = [];
  for (const pixel of candidate ?? []) {
    const prior = baselineByPlatform.get(pixel.platform);
    const events = onlyIn(pixel.events, prior?.events);
    const advancedMatching = onlyIn(pixel.advancedMatching, prior?.advancedMatching);
    if (!prior || events.length > 0 || advancedMatching.length > 0) {
      changes.push({ platform: pixel.platform, product: pixel.product, events, advancedMatching });
    }
  }

  return changes.sort((a, b) => compareLabels(a.platform, b.platform)).slice(0, limit);
}

function onlyIn<T>(values: T[], exclude: T[] | undefined): T[] {
  if (!exclude || exclude.length === 0) return [...values];
  const excluded = new Set(exclude);
  return values.filter((value) => !excluded.has(value));
}

/** Each domain summary's one retained match, every request on its host counted: the "v1-wire" rule. */
function v1WireEntitySummaries(domains: DomainSummary[]): Array<{ entity: string; requests: number; domains: number }> {
  const entities = new Map<string, { entity: string; requests: number; domains: number }>();
  for (const domain of domains) {
    if (!domain.tracker) continue;
    const entity = entities.get(domain.tracker.entity) ?? { entity: domain.tracker.entity, requests: 0, domains: 0 };
    entity.requests += domain.requests;
    entity.domains += 1;
    entities.set(domain.tracker.entity, entity);
  }
  return [...entities.values()];
}

function provenanceChanges(before: NetworkRequestRecord[], after: NetworkRequestRecord[], limit: number): ProvenanceChange[] {
  const beforeKeys = new Set(provenanceRequestMap(before).keys());
  return Array.from(provenanceRequestMap(after).entries())
    .filter(([key]) => !beforeKeys.has(key))
    .map(([, change]) => change)
    .sort((a, b) => b.requests - a.requests || compareLabels(a.domain, b.domain))
    .slice(0, limit);
}

function provenanceRequestMap(requests: NetworkRequestRecord[]): Map<string, ProvenanceChange> {
  const changes = new Map<string, ProvenanceChange>();

  for (const request of requests) {
    if (!request.thirdParty || !request.provenance) continue;

    const initiator = actorLabel(request.provenance.initiatorDomain, request.provenance.initiatorUrl, request.provenance.initiatorType);
    const script = actorLabel(request.provenance.scriptDomain, request.provenance.scriptUrl, "script");
    const injectedBy = actorLabel(request.provenance.injectedByDomain, request.provenance.injectedByUrl, "injected by");
    if (!initiator && !script && !injectedBy) continue;

    const key = [request.domain, request.tracker?.entity ?? "", initiator ?? "", script ?? "", injectedBy ?? ""].join("|");
    const existing =
      changes.get(key) ??
      ({
        domain: request.domain,
        requests: 0,
        tracker: request.tracker,
        initiator,
        script,
        injectedBy
      } satisfies ProvenanceChange);
    existing.requests += 1;
    changes.set(key, existing);
  }

  return changes;
}

function actorLabel(domain: string | undefined, url: string | undefined, type: string | undefined): string | null {
  const actor = domain || url;
  if (!actor) return null;
  const normalizedType = type?.trim().toLowerCase();
  if (!normalizedType || normalizedType === "script" || normalizedType === "injected by" || normalizedType === "unknown") return actor;
  if (actor.toLowerCase().includes(normalizedType)) return actor;
  return `${normalizedType} ${actor}`;
}

function prefixWarnings(label: string, warnings: string[]): string[] {
  return warnings.map((warning) => `${label}: ${warning}`);
}

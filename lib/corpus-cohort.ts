import { canonicalJson } from "./canonical-json";
import { legacyV1MethodologyIdentity } from "./legacy-methodology";
import {
  METRIC_CONTRACT_DIGEST,
  METRIC_CONTRACT_VERSION
} from "./metric-contract";
import { displayRunView, type ReportView } from "./scan-report-views";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import { sha256Hex } from "./sha256";

/**
 * Public, auditable identity for one statistical measurement cohort.
 *
 * Schema revision, methodology, tracker-catalog identity, the read-time
 * ServiceRole taxonomy, the metric formula contract, and the detector registry
 * are deliberately part of the key. The registry joined it on 2026-10-29:
 * thirteen detector epochs (node-detectors-v11 to v23) shared one methodology, so without it a
 * refresh would pool reports whose detectors measured different things. Producer identity is included when it was recorded because
 * PageGraph imports and browser observations do not measure the same evidence
 * surface. Build, browser patch, acquisition route, and egress remain row-level
 * provenance: splitting on each of those would turn every deployment into an
 * unusably small cohort, while methodologyVersion is the producer's reviewed
 * promise about when the meaning of the measurements changes.
 *
 * r2 records the tracker catalog's content digest. Frozen v1 did not, so its
 * strongest available identity is a SHA-256 hash of the catalog metadata that
 * survived into the version-aware read view. The origin stays explicit: a
 * legacy metadata hash is never represented as if v1 had recorded a content
 * digest. ServiceRole is intentionally a read-time interpretation rather than
 * a mutation of immutable report wires, so its current version and digest join
 * every cohort that derives tracking/operational semantics from it. The metric
 * contract separately binds the exact row-level formulas that consume those
 * role decisions.
 *
 * The requested GPC state joins them because it is a measured condition, not
 * environment: comparison eligibility already refuses to compare two arms that
 * differ in it. It also changed what the corpus could observe at all. While
 * every lane sent GPC, the injector could not add the signal to a blob: worker
 * without changing that realm's origin, so it blocked those workers and
 * censored the request family on 80 committed reports across 30 domains. Their
 * truncated floors already median 93 third-party requests to the measured
 * population's 25, so pooling the two eras would pool two different inclusion
 * criteria and move published percentiles by an unmarked amount.
 */
export type CorpusCohortIdentity = {
  id: string;
  schemaVersion: 1 | 2;
  schemaRevision: 1 | 2 | null;
  methodologyVersion: string;
  methodologyOrigin: "recorded" | "legacy-derived";
  producer: string | null;
  /** Whether the cohort's lead runs requested Global Privacy Control. */
  gpc: boolean;
  /** Recorded r2 content digest, or a canonical hash of v1's recorded metadata. */
  trackerCatalogDigest: string;
  /** Makes the weaker legacy metadata identity impossible to mistake for an r2 content digest. */
  trackerCatalogOrigin: "recorded" | "legacy-metadata-hash";
  /** Current read-time ServiceRole taxonomy applied to this immutable report. */
  serviceRoleTaxonomyVersion: string;
  /** SHA-256 identity of the exact read-time ServiceRole taxonomy. */
  serviceRoleTaxonomyDigest: string;
  /** Current read-time request-metric formula contract. */
  metricContractVersion: string;
  /** SHA-256 identity of the exact request-metric formula contract. */
  metricContractDigest: string;
  /**
   * The detector registry the cohort's reports ran, or null where the key
   * leaves it to the methodology: v1 recorded none, and a registry in
   * DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY is the only one its methodology
   * ever carried.
   */
  detectorRegistryVersion: string | null;
  /** SHA-256 identity of that registry, null exactly when its version is. */
  detectorRegistryDigest: string | null;
};

export type CorpusCohortIdentityComponents = Omit<CorpusCohortIdentity, "id">;

/**
 * Detector registries the cohort key leaves to the methodology. Through
 * node-detectors-v4 a registry never shared its methodology with another, so
 * the methodology named it, and the one PageGraph registry is the only one
 * its methodology carries: every cohort keyed before the registry joined the
 * key keeps its id. node-detectors-v5 shared v4's methodology, and
 * node-detectors-v11 to v23, thirteen registries, shared one, so a later registry
 * is always named: one methodology across detector epochs is two cohorts,
 * never a pool. A test holds this list to the producer contract: no
 * methodology carries two of these registries.
 */
export const DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY: readonly string[] = Object.freeze([
  "node-detectors-v2",
  "node-detectors-v3",
  "node-detectors-v4",
  "pagegraph-import-detectors@1"
]);

/**
 * Canonical public encoding of the typed cohort identity.
 *
 * Readers use the same function to reject an artifact whose readable fields
 * disagree with its lookup key; maintaining a second string template would
 * recreate the exact identity-drift class this key exists to prevent.
 */
export function corpusCohortIdForIdentity(cohort: CorpusCohortIdentityComponents): string {
  if (
    (cohort.schemaVersion === 1 && cohort.schemaRevision !== null) ||
    (cohort.schemaVersion === 2 && cohort.schemaRevision === null)
  ) {
    throw new Error("Corpus cohort schema generation and revision are inconsistent.");
  }
  if (
    (cohort.detectorRegistryVersion === null) !== (cohort.detectorRegistryDigest === null) ||
    (cohort.detectorRegistryVersion !== null &&
      (cohort.schemaVersion === 1 || DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY.includes(cohort.detectorRegistryVersion)))
  ) {
    throw new Error("Corpus cohort detector registry is inconsistent with its schema or methodology.");
  }
  const schema =
    cohort.schemaVersion === 1 ? "v1" : `v2-r${cohort.schemaRevision}`;
  const producer = cohort.producer ?? "producer-unrecorded";
  const roleTaxonomy =
    `${encodeURIComponent(cohort.serviceRoleTaxonomyVersion)}-${cohort.serviceRoleTaxonomyDigest}`;
  const metricContract =
    `${encodeURIComponent(cohort.metricContractVersion)}-${cohort.metricContractDigest}`;
  return (
    `${schema}:${encodeURIComponent(cohort.methodologyVersion)}:${encodeURIComponent(producer)}` +
    `:gpc-${cohort.gpc ? "on" : "off"}` +
    `:catalog-${cohort.trackerCatalogOrigin}-${cohort.trackerCatalogDigest}` +
    `:roles-${roleTaxonomy}` +
    `:metrics-${metricContract}` +
    (cohort.detectorRegistryVersion === null
      ? ""
      : `:detectors-${encodeURIComponent(cohort.detectorRegistryVersion)}-${cohort.detectorRegistryDigest}`)
  );
}

export type CorpusCohortCandidate<Identity extends CorpusCohortIdentity = CorpusCohortIdentity> = {
  identity: Identity;
  /** Distinct sites the cohort measures. */
  siteCount: number;
  /** Newest eligible measurement in the cohort, ISO-8601, or null when unrecorded. */
  latestRunAt: string | null;
  /**
   * Distinct site keys the cohort measures, when the caller knows them.
   *
   * Recency alone cannot tell whether a newer cohort describes the same
   * universe. Omit only when composition is genuinely unknown; an omitted set
   * is treated as "cannot be shown to be narrower" and leaves ranking to
   * recency, which is the behavior that existed before this guard.
   */
  sites?: readonly string[];
};

/**
 * How much of another qualifying cohort's site set a candidate may be missing
 * and still lead the aggregate.
 *
 * The corpus is two disjoint catalogs: a deliberately tracker-heavy gallery and
 * a de-bias seed list. When only one is rescanned, the resulting cohort clears
 * the site floor on its own and, being newest, took the aggregate — moving the
 * published median third-party requests from 11 to 87 with no site behaving
 * differently. A percentile is a claim about a population, so replacing the
 * population silently republishes a different question's answer.
 */
export const MAX_DROPPED_SITE_SHARE = 0.1;

/**
 * Every reviewed measurement line, oldest first. The last entry is the
 * current line: the one whose cohorts may take over the published aggregate.
 *
 * Reviewed literals, deliberately NOT imported from the live scanner
 * constants: closed-epoch identity work in this repository learned the hard
 * way that aliasing an ACTIVE_* constant lets an epoch move silently restate
 * what published evidence was measured against. Here the coupling runs the
 * safe direction instead: the parity test in corpus-cohort.test.ts fails
 * after any toolchain move until a re-reviewed literal equal to what new
 * reports will actually record is appended here, so advancing the line is
 * always a deliberate, diff-visible act.
 *
 * Advancing the line retires the previous one, and a retired line's cohorts
 * can never receive another scan. If they simply rejoined the off-line pool,
 * recency would decide between them and the cohorts the retired line's
 * handoff gate had refused to promote: a newer cohort that dropped part of
 * the incumbent's population would take the aggregate the moment the line
 * moved on, with no site behaving differently. So each retired line keeps its
 * handoff, replayed in order against the running incumbent, and the current
 * line is judged against whatever the retired lines settled on.
 *
 * The history starts at the line that was current when it was introduced.
 * Lines retired before that compete as ordinary off-line cohorts, exactly as
 * they did while that line was current, so introducing the history changes
 * no selection.
 */
export const REVIEWED_MEASUREMENT_LINES: readonly string[] = Object.freeze([
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v3+detector-coverage-v2",
  // The 2026-09 toolchain epoch: adblock-rust 0.13.3 and Playwright 1.63.0.
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2",
  // The node-detectors-v10 measurement epoch: subject-validity-v4 names the
  // move. The line also separates the epoch's other changes to what v1
  // reports record (active-probe-v3 request rows, gpc-worker-application-v3
  // warnings), whose components sit in the r2 suffix. No committed report is
  // on the line it retires.
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2",
  // The node-detectors-v11 measurement epoch: fingerprint-surface-v2 names the
  // OffscreenCanvas 2D work the fingerprint observer now reads in the page and
  // the canvas, font and WebGL work it reads inside dedicated workers, which
  // moves v1 fingerprint event counts and canvas detections. Every arm now
  // pauses each dedicated worker at its start to install the observer, and a
  // run with a worker the observer could not read, or any shared worker its
  // DevTools channel saw start (a run without the channel sees none),
  // carries a v1 line under which its fingerprint events are not counted. No
  // committed report is on the line it retires.
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // The 2026-11 toolchain epoch: Playwright 1.64.1. Recorded 2026-11-03: its
  // Chromium 156.0.8078.4 applies the HSTS preload list, which 153.0.8010.12
  // had stopped applying that day, until an estimated 2026-12-08 23:57 UTC
  // (the version tag's commit time plus 70 days). The line it retires holds
  // 263 committed reports; their cohorts now take part only through that
  // line's replayed handoff.
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // The 2026-12 toolchain epoch: adblock-rust 0.13.5 and Playwright 1.65.0.
  // Recorded 2026-11-10: its Chromium 158.0.8127.18 applies the HSTS preload
  // list until an estimated 2027-01-13 01:08 UTC (the version tag's commit
  // time plus 70 days). No committed report was on the line it retires when
  // this was recorded.
  "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // The 2027-01 toolchain epoch: Playwright 1.65.1. Recorded 2026-11-17: its
  // Chromium 159.0.8154.6 applies the HSTS preload list until an estimated
  // 2027-01-20 21:11 UTC (the version tag's commit time plus 70 days). No
  // committed report was on the line it retires when this was recorded.
  "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // The 2027-02 toolchain epoch changes the ad-block engine and retains
  // Chromium 159. Keep the preceding line for the 169 archived reports
  // carrying its methodology at 4dc3831c.
  "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // Chromium 161 retains the same worker coverage boundaries. Keep every
  // prior line in order so the handoff cannot change an older population.
  "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
  // Restored subject checks and detector revisions on the same browser.
  "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2",
  "shields-request-context-v2-adblock-rust-0.13.11-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2",
  // The engine evaluates filter rules that also name popups from 0.14.0.
  "shields-request-context-v2-adblock-rust-0.14.0-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2"
]);

/** The current line: the newest entry of {@link REVIEWED_MEASUREMENT_LINES}. */
export const CURRENT_MEASUREMENT_LINE_METHODOLOGY: string =
  REVIEWED_MEASUREMENT_LINES[REVIEWED_MEASUREMENT_LINES.length - 1] ?? "";

/** v1 stays the deployed benchmark generation; the line lives inside it. */
export function isOnCurrentMeasurementLine(identity: CorpusCohortIdentity): boolean {
  return identity.schemaVersion === 1 && identity.methodologyVersion === CURRENT_MEASUREMENT_LINE_METHODOLOGY;
}

/** Position of the identity's line in a reviewed history, or -1 when on none. */
function measurementLineIndex(identity: CorpusCohortIdentity, lines: readonly string[]): number {
  return identity.schemaVersion === 1 ? lines.indexOf(identity.methodologyVersion) : -1;
}

/**
 * Choose the ONE cohort a corpus-wide aggregate speaks for.
 *
 * Size alone is the wrong rule and used to be this repository's: a cohort keyed
 * on an UNRECORDED methodology can never receive another scan, because every
 * current producer records one. The legacy v1 cohort was therefore frozen at 85
 * sites while the current-methodology cohort held 71 fresher ones, so "largest
 * wins" pinned every published percentile, and the status page's own freshness
 * badge, to measurements that no amount of scanning could refresh.
 *
 * So: among cohorts that clear `minSiteCount` and can still carry percentile
 * language, the newest evidence wins; ties break by size, then by id. The floor
 * is a gate, not a second ranking: it stops a handful of sites from the first
 * partial refresh of a new era from taking the aggregate away from a cohort
 * that can still support percentiles. When nothing clears it the same recency
 * rule applies to everything, because no percentile language is published in
 * that state anyway and the newest evidence is the more honest thing to date
 * the corpus by.
 *
 * THE MEASUREMENT LINE closes the hole the composition veto cannot reach. The
 * veto only compares cohorts whose identity tuples match, so the FIRST cohort
 * of a new toolchain era faces zero comparable cohorts and recency alone
 * would crown it, however lopsided its population. On 2026-07-27 exactly that
 * shape published a gallery-only cohort whose median third-party requests
 * read 87 where the mixed corpus read 11. So:
 *
 * - Cohorts on the current line compete among themselves under the same floor
 *   and composition rules as always.
 * - The line's winner takes the aggregate from the incumbent (the winner the
 *   established rule picks among everything else) only if it retains the
 *   incumbent's population, judged on site keys alone. The identity tuple is
 *   deliberately ignored here: the tuple just changed, that is what an epoch
 *   move is, and population continuity is the one comparison that survives it.
 * - While the current line is empty or its cohorts fail that handoff, the
 *   incumbent retains the aggregate and its original observation date.
 *   Newer visits outside that cohort cannot change the benchmark date.
 * - Retired lines in {@link REVIEWED_MEASUREMENT_LINES} keep their handoff
 *   when the line advances. The incumbent is chosen among cohorts on no
 *   reviewed line, then each reviewed line, oldest first, may take over only
 *   by retaining the running incumbent's population. The current line is the
 *   last step, so moving the line to a new, empty methodology changes no
 *   selection.
 *
 * v1 keeps precedence while v1 remains the deployed benchmark source. Promoting
 * an r2 cohort is a separate, deliberate policy change, not a side effect of it
 * happening to be newer.
 *
 * `lines` exists so tests can replay a line history independent of the one
 * this repository has reviewed; every production caller takes the default.
 */
export function selectPrimaryCorpusCohort<Identity extends CorpusCohortIdentity>(
  candidates: readonly CorpusCohortCandidate<Identity>[],
  /** Distinct-site floor supplied by the caller, e.g. CORPUS_MIN_SAMPLE for percentiles. */
  minSiteCount: number,
  lines: readonly string[] = REVIEWED_MEASUREMENT_LINES
): CorpusCohortCandidate<Identity> | null {
  return corpusCohortSelection(candidates, minSiteCount, lines).selected;
}

/**
 * The cohorts {@link selectPrimaryCorpusCohort} consults, not only the one it
 * picks: every cohort that was the running incumbent at some step of the
 * line history (the off-line pick, and each line's taker), every cohort of
 * the current line in the pool, and every cohort whose composition veto
 * fired in the pass. Removing a site from any of them can move the selection:
 * an incumbent's population is what a handoff must retain, and a veto that
 * fired removed a candidate that could otherwise win. A cohort checked as a
 * possible vetoer that did not veto is not among them. Retention trims their
 * representatives last (lib/prune-static-reports.ts). Derived from the same
 * pass that selects, so the two cannot disagree.
 */
export function corpusCohortsTheSelectionUses<Identity extends CorpusCohortIdentity>(
  candidates: readonly CorpusCohortCandidate<Identity>[],
  minSiteCount: number,
  lines: readonly string[] = REVIEWED_MEASUREMENT_LINES
): CorpusCohortCandidate<Identity>[] {
  return corpusCohortSelection(candidates, minSiteCount, lines).consulted;
}

function corpusCohortSelection<Identity extends CorpusCohortIdentity>(
  candidates: readonly CorpusCohortCandidate<Identity>[],
  minSiteCount: number,
  lines: readonly string[]
): { selected: CorpusCohortCandidate<Identity> | null; consulted: CorpusCohortCandidate<Identity>[] } {
  if (candidates.length === 0) return { selected: null, consulted: [] };
  const legacy = candidates.filter((candidate) => candidate.identity.schemaVersion === 1);
  const generation = legacy.length > 0 ? legacy : candidates;
  const usable = generation.filter((candidate) => candidate.siteCount >= minSiteCount);
  const pool = usable.length > 0 ? usable : generation;
  const consulted = new Set<CorpusCohortCandidate<Identity>>();
  const vetoers = new Set<CorpusCohortCandidate<Identity>>();
  let incumbent = pickByCompositionAndRecency(
    pool.filter((candidate) => measurementLineIndex(candidate.identity, lines) === -1),
    vetoers
  );
  if (incumbent) consulted.add(incumbent);
  for (let line = 0; line < lines.length; line += 1) {
    const onLine = pool.filter((candidate) => measurementLineIndex(candidate.identity, lines) === line);
    if (line === lines.length - 1) for (const candidate of onLine) consulted.add(candidate);
    incumbent = handOffToLine(onLine, incumbent, vetoers);
    if (incumbent) consulted.add(incumbent);
  }
  for (const vetoer of vetoers) consulted.add(vetoer);
  return { selected: incumbent, consulted: [...consulted] };
}

/**
 * One line's handoff: the first of its contenders that retains the running
 * incumbent's population takes over; otherwise the incumbent stays.
 */
function handOffToLine<Identity extends CorpusCohortIdentity>(
  onLine: readonly CorpusCohortCandidate<Identity>[],
  incumbent: CorpusCohortCandidate<Identity> | null,
  vetoers?: Set<CorpusCohortCandidate<Identity>>
): CorpusCohortCandidate<Identity> | null {
  if (onLine.length === 0) return incumbent;
  // The handoff gate, applied per contender rather than winner-take-or-revert.
  // One newest-but-partial line cohort failing continuity must not disqualify
  // the whole line: the composition veto cannot reach a same-line cohort in a
  // fresh tuple (a curated-catalog edit changes the tuple without changing the
  // line), so recency alone would either crown the partial or, refused, hand
  // the aggregate BACK to a retired off-line incumbent that fresh line
  // evidence already superseded. Both are wrong, and the second was observed
  // in review before it could ship a reversion. So: contenders are tried in
  // the established order, and the first that retains the incumbent's
  // population takes the aggregate; only a line with no such cohort leaves
  // the incumbent publishing.
  //
  // The gate fails open when either side carries no site keys: a caller that
  // never supplies them cannot be judged, which is the same rule the
  // composition veto already applies to itself.
  for (const contender of lineContendersInOrder(onLine, vetoers)) {
    if (!incumbent || missingShare(contender, incumbent) <= MAX_DROPPED_SITE_SHARE) return contender;
  }
  return incumbent;
}

/** The established rule: composition-vetted, then newest evidence wins. */
function pickByCompositionAndRecency<Identity extends CorpusCohortIdentity>(
  pool: readonly CorpusCohortCandidate<Identity>[],
  vetoers?: Set<CorpusCohortCandidate<Identity>>
): CorpusCohortCandidate<Identity> | null {
  return lineContendersInOrder(pool, vetoers)[0] ?? null;
}

/**
 * Same rule, whole ordering: veto survivors first, then the vetoed fallback.
 * Every cohort whose veto fires is added to `vetoers` when one is given.
 */
function lineContendersInOrder<Identity extends CorpusCohortIdentity>(
  pool: readonly CorpusCohortCandidate<Identity>[],
  vetoers?: Set<CorpusCohortCandidate<Identity>>
): CorpusCohortCandidate<Identity>[] {
  if (pool.length === 0) return [];
  // Recency may not buy a narrower universe. A candidate leads only if it is
  // not missing a material share of any other qualifying cohort's sites; when
  // every candidate drops one of the others, no composition is comparable and
  // the broadest description is the honest one.
  const ranked = pool.filter((candidate) => {
    const vetoing = cohortsVetoing(candidate, pool);
    for (const vetoer of vetoing) vetoers?.add(vetoer);
    return vetoing.length === 0;
  });
  const contenders = ranked.length > 0 ? ranked : [...pool].sort((left, right) => right.siteCount - left.siteCount).slice(0, 1);
  return [...contenders].sort((left, right) => {
    const leftAt = Date.parse(left.latestRunAt ?? "");
    const rightAt = Date.parse(right.latestRunAt ?? "");
    const leftRank = Number.isFinite(leftAt) ? leftAt : Number.NEGATIVE_INFINITY;
    const rightRank = Number.isFinite(rightAt) ? rightAt : Number.NEGATIVE_INFINITY;
    return (
      rightRank - leftRank ||
      right.siteCount - left.siteCount ||
      left.identity.id.localeCompare(right.identity.id)
    );
  });
}

/** Share of `baseline`'s sites that `candidate` does not cover; 0 when unjudgeable. */
function missingShare<Identity extends CorpusCohortIdentity>(
  candidate: CorpusCohortCandidate<Identity>,
  baseline: CorpusCohortCandidate<Identity>
): number {
  const own = new Set(candidate.sites ?? []);
  const baselineSites = baseline.sites ?? [];
  if (own.size === 0 || baselineSites.length === 0) return 0;
  const missing = baselineSites.reduce((total, site) => (own.has(site) ? total : total + 1), 0);
  return missing / baselineSites.length;
}

/**
 * The identity fields two cohorts must share to be substitutable descriptions
 * of the corpus, so that one may veto the other. Every component of the key
 * is here except three: the requested GPC condition (on purpose, see
 * corpusCohortLabel's note), and the schema revision and methodology origin,
 * which the schema generation and methodology already fix. A test holds this
 * list and those three to the whole identity, so a new key component joins
 * the veto or is named as left out.
 */
export const SUBSTITUTABLE_COHORT_FIELDS = Object.freeze([
  "methodologyVersion",
  "producer",
  "schemaVersion",
  "trackerCatalogDigest",
  "trackerCatalogOrigin",
  "serviceRoleTaxonomyVersion",
  "serviceRoleTaxonomyDigest",
  "metricContractVersion",
  "metricContractDigest",
  "detectorRegistryVersion",
  "detectorRegistryDigest"
] as const satisfies readonly (keyof CorpusCohortIdentityComponents)[]);

/** The key components the veto leaves out, each for the reason SUBSTITUTABLE_COHORT_FIELDS gives. */
export const COHORT_FIELDS_OUTSIDE_THE_VETO = Object.freeze([
  "gpc",
  "schemaRevision",
  "methodologyOrigin"
] as const satisfies readonly (keyof CorpusCohortIdentityComponents)[]);

/** The broader comparable cohorts whose sites `candidate` drops too many of: each one vetoes it. */
function cohortsVetoing<Identity extends CorpusCohortIdentity>(
  candidate: CorpusCohortCandidate<Identity>,
  pool: readonly CorpusCohortCandidate<Identity>[]
): CorpusCohortCandidate<Identity>[] {
  const own = new Set(candidate.sites ?? []);
  if (own.size === 0) return [];
  return pool.filter((other) => {
    if (other === candidate) return false;
    // Only cohorts on the SAME measurement line are substitutable descriptions
    // of the corpus. A different methodology or producer is a different
    // question, and a legacy cohort keyed on an unrecorded methodology can
    // never receive another scan, so neither may veto this one.
    if (SUBSTITUTABLE_COHORT_FIELDS.some((field) => other.identity[field] !== candidate.identity[field])) {
      return false;
    }
    // Asymmetric on purpose: only a BROADER comparable cohort blocks. Blocking
    // in both directions would leave two partial refreshes vetoing each other
    // and hand the aggregate to whatever frozen cohort remained.
    const otherSites = other.sites ?? [];
    if (otherSites.length === 0 || other.siteCount <= candidate.siteCount) return false;
    return missingShare(candidate, other) > MAX_DROPPED_SITE_SHARE;
  });
}

/**
 * The human half of the cohort identity: everything a reader can act on, with the three
 * 64-character digests left out. The digests still identify the cohort exactly, so
 * `corpusCohortLabel` remains the full form for anyone verifying a report; this is what
 * belongs inline in prose.
 */
export function corpusCohortSummaryLabel(cohort: CorpusCohortIdentity): string {
  const schema =
    cohort.schemaVersion === 1 ? "schema v1" : `schema v2 revision ${cohort.schemaRevision ?? "unrecorded"}`;
  const producer = cohort.producer ?? "producer unrecorded";
  const gpc = cohort.gpc ? "GPC requested" : "GPC not requested";
  // Named only where the key names it, so two cohorts the key holds apart
  // never read alike.
  const detectors = cohort.detectorRegistryVersion === null ? "" : `, detector registry ${cohort.detectorRegistryVersion}`;
  return `${cohort.methodologyVersion}, ${schema}, ${producer}, ${gpc}${detectors}`;
}

/**
 * Reader-facing name for a cohort, covering every component of its id.
 *
 * COHORT IDENTITY keys on schema, methodology, catalog, ServiceRole taxonomy,
 * metric contract, producer, detector registry (where the methodology does not
 * already name it), AND the requested GPC condition, so naming a
 * cohort by its methodology alone can print byte-identical labels for two
 * cohorts the aggregation gate holds apart: after the gpc-off refresh, two
 * categories differing only in the requested signal both read "measured under
 * one methodology cohort (shields-request-context-v2-...)" while the page also
 * tells the reader their medians are not comparable.
 *
 * The composition VETO deliberately does NOT key on the GPC condition, unlike
 * the identity: two same-line refreshes that differ only in the requested
 * signal describe the same measured population, so a broader one may veto a
 * narrower one (that veto is what kept the 2026-07-27 gpc-off partial from
 * taking the aggregate off the 64-site gpc-on cohort). Identity separates
 * what may POOL; the veto separates what may SPEAK for the corpus. The pinned
 * test "the composition veto crosses the requested-GPC condition on purpose"
 * holds this distinction in place.
 *
 * The raw id is not usable here: it percent-encodes its components. This
 * renders every field as prose, from the typed identity, so the label and the
 * gate cannot drift.
 */
export function corpusCohortLabel(cohort: CorpusCohortIdentity): string {
  const catalog =
    cohort.trackerCatalogOrigin === "recorded"
      ? `recorded catalog digest ${cohort.trackerCatalogDigest}`
      : `legacy catalog-metadata hash ${cohort.trackerCatalogDigest}`;
  const serviceRoles =
    `ServiceRole taxonomy ${cohort.serviceRoleTaxonomyVersion} digest ${cohort.serviceRoleTaxonomyDigest}`;
  const metricContract =
    `metric contract ${cohort.metricContractVersion} digest ${cohort.metricContractDigest}`;
  // Derived, not restated: the readable half has exactly one definition, so changing a
  // word there cannot leave the full label saying something different.
  const detectors =
    cohort.detectorRegistryDigest === null ? "" : `, detector registry digest ${cohort.detectorRegistryDigest}`;
  return `${corpusCohortSummaryLabel(cohort)}, ${catalog}, ${serviceRoles}, ${metricContract}${detectors}`;
}

// Lives in its own module so the homepage can import it without this module's
// report-view graph; re-exported so every existing consumer is unchanged.
export { corpusCohortDifferences } from "./corpus-cohort-differences";

export function corpusCohortIdentityForView(view: ReportView): CorpusCohortIdentity {
  const run = displayRunView(view);
  const methodologyVersion =
    run.provenance?.methodologyVersion ?? legacyV1MethodologyIdentity(run.conditions.disclosure ?? undefined);
  const producer = run.provenance?.observer ?? null;
  const schemaVersion = view.origin === "v2" ? 2 : 1;
  const schemaRevision = view.revision;
  const gpc = run.conditions.gpcEnabled;
  const trackerCatalog = trackerCatalogIdentityForView(view, run);
  const registry = run.provenance?.detectorRegistry ?? null;
  const namedRegistry =
    view.origin === "v2" && registry !== null && !DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY.includes(registry.version)
      ? registry
      : null;
  const components: CorpusCohortIdentityComponents = {
    schemaVersion,
    schemaRevision,
    methodologyVersion,
    methodologyOrigin: run.provenance ? "recorded" : "legacy-derived",
    producer,
    gpc,
    trackerCatalogDigest: trackerCatalog.digest,
    trackerCatalogOrigin: trackerCatalog.origin,
    serviceRoleTaxonomyVersion: SERVICE_ROLE_TAXONOMY_VERSION,
    serviceRoleTaxonomyDigest: SERVICE_ROLE_TAXONOMY_DIGEST,
    metricContractVersion: METRIC_CONTRACT_VERSION,
    metricContractDigest: METRIC_CONTRACT_DIGEST,
    detectorRegistryVersion: namedRegistry?.version ?? null,
    detectorRegistryDigest: namedRegistry?.digest ?? null
  };
  return { id: corpusCohortIdForIdentity(components), ...components };
}

function trackerCatalogIdentityForView(
  view: ReportView,
  run: ReturnType<typeof displayRunView>
): {
  digest: string;
  origin: CorpusCohortIdentity["trackerCatalogOrigin"];
} {
  if (view.origin === "v2") {
    const digest = run.toolchainIdentity?.trackerCatalogDigest;
    if (!digest) throw new Error("A v2 corpus cohort requires its recorded tracker-catalog digest.");
    return { digest, origin: "recorded" };
  }

  const metadata = run.conditions.trackerCatalog;
  if (!metadata) throw new Error("A v1 corpus cohort requires its recorded tracker-catalog metadata.");
  return {
    digest: sha256Hex(canonicalJson(metadata)),
    origin: "legacy-metadata-hash"
  };
}

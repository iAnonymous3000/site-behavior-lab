import assert from "node:assert/strict";
import test from "node:test";
import {
  COHORT_FIELDS_OUTSIDE_THE_VETO,
  CURRENT_MEASUREMENT_LINE_METHODOLOGY,
  corpusCohortIdForIdentity,
  corpusCohortIdentityForView,
  DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY,
  SUBSTITUTABLE_COHORT_FIELDS,
  corpusCohortDifferences,
  corpusCohortLabel,
  corpusCohortSummaryLabel,
  isOnCurrentMeasurementLine,
  REVIEWED_MEASUREMENT_LINES,
  selectPrimaryCorpusCohort,
  type CorpusCohortCandidate,
  type CorpusCohortIdentity
} from "./corpus-cohort";
import { NODE_SCANNER_METHODOLOGY_VERSION } from "./legacy-methodology";
import { DETECTOR_REGISTRY_VERSION } from "./measurement-kernel";
import {
  NODE_R2_PRODUCER_TUPLES,
  PAGEGRAPH_R2_PRODUCER_TUPLES
} from "./scan-report-v2-r2-producer-contract";
import { canonicalJson } from "./canonical-json";
import {
  METRIC_CONTRACT_DIGEST,
  METRIC_CONTRACT_VERSION
} from "./metric-contract";
import { makePublicSingleReportV2R2, makeScanRunV2R2 } from "./scan-report-v2-r2-fixtures";
import { makeScanReportV1 } from "./scan-report-v2-fixtures";
import { viewFromV1Report, viewFromV2 } from "./scan-report-views";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import { sha256Hex } from "./sha256";

const MIN = 50;

function identity(overrides: Partial<CorpusCohortIdentity> & { id: string }): CorpusCohortIdentity {
  const base: CorpusCohortIdentity = {
    id: overrides.id,
    schemaVersion: 1,
    schemaRevision: null,
    methodologyVersion: "method",
    methodologyOrigin: "legacy-derived",
    producer: null,
    gpc: true,
    trackerCatalogDigest: "a".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash",
    serviceRoleTaxonomyVersion: SERVICE_ROLE_TAXONOMY_VERSION,
    serviceRoleTaxonomyDigest: SERVICE_ROLE_TAXONOMY_DIGEST,
    metricContractVersion: METRIC_CONTRACT_VERSION,
    metricContractDigest: METRIC_CONTRACT_DIGEST,
    detectorRegistryVersion: null,
    detectorRegistryDigest: null
  };
  return { ...base, ...overrides };
}

function candidate(
  id: string,
  siteCount: number,
  latestRunAt: string | null,
  overrides: Partial<CorpusCohortIdentity> = {}
): CorpusCohortCandidate {
  return { identity: identity({ id, ...overrides }), siteCount, latestRunAt };
}

test("a bigger cohort that can never be refreshed loses to a smaller current one", () => {
  // The exact shape that pinned the published aggregates to 2026-07-06: a
  // cohort keyed on an UNRECORDED methodology cannot receive another scan,
  // because every current producer records one. Ranking on size alone left it
  // permanently primary and the freshness badge permanently stale.
  const frozen = candidate("v1:legacy-v1-methodology-unspecified:producer-unrecorded:gpc-on", 85, "2026-07-06T09:35:00.000Z");
  const current = candidate("v1:shields-request-context-v2:producer-unrecorded:gpc-on", 71, "2026-07-25T14:00:00.000Z");

  assert.equal(selectPrimaryCorpusCohort([frozen, current], MIN)?.identity.id, current.identity.id);
  // Order of the input must not decide it.
  assert.equal(selectPrimaryCorpusCohort([current, frozen], MIN)?.identity.id, current.identity.id);
});

test("recency never overrides statistical usability", () => {
  // A brand-new cohort below the floor cannot back percentile language, so the
  // usable cohort keeps the aggregate even though it is older. This is what
  // stops the first partial refresh of a new era from taking the crown with a
  // handful of sites.
  const usable = candidate("v1:older:producer-unrecorded:gpc-on", 85, "2026-07-06T09:35:00.000Z");
  const fresh = candidate("v1:newer:producer-unrecorded:gpc-off", MIN - 1, "2026-07-27T05:30:00.000Z");

  assert.equal(selectPrimaryCorpusCohort([usable, fresh], MIN)?.identity.id, usable.identity.id);

  // One more measured site and the new era is both usable and current.
  const cleared = { ...fresh, siteCount: MIN };
  assert.equal(selectPrimaryCorpusCohort([usable, cleared], MIN)?.identity.id, cleared.identity.id);
});

test("v1 keeps precedence: a newer r2 cohort does not promote itself", () => {
  // Promoting the r2 corpus to the deployed benchmark is a deliberate policy
  // change, never a side effect of r2 happening to be scanned more recently.
  const legacy = candidate("v1:method:producer-unrecorded:gpc-on", 85, "2026-07-06T09:35:00.000Z");
  const r2 = candidate("v2-r2:method:node-playwright:gpc-off", 90, "2026-07-25T14:00:00.000Z", {
    schemaVersion: 2,
    schemaRevision: 2,
    methodologyOrigin: "recorded",
    producer: "node-playwright"
  });

  assert.equal(selectPrimaryCorpusCohort([legacy, r2], MIN)?.identity.id, legacy.identity.id);
  // With no v1 cohort at all, the r2 generation is selected on its own terms.
  assert.equal(selectPrimaryCorpusCohort([r2], MIN)?.identity.id, r2.identity.id);
});

test("with nothing above the floor the same recency rule applies, and an empty corpus names nothing", () => {
  const older = candidate("v1:a:producer-unrecorded:gpc-on", 12, "2026-07-01T00:00:00.000Z");
  const newerSmaller = candidate("v1:b:producer-unrecorded:gpc-on", 4, "2026-07-25T00:00:00.000Z");

  // No percentile language is published in this state, so the floor stops
  // ranking and the newest evidence dates the corpus honestly.
  assert.equal(selectPrimaryCorpusCohort([older, newerSmaller], MIN)?.identity.id, newerSmaller.identity.id);
  assert.equal(selectPrimaryCorpusCohort([], MIN), null);
});

test("undated cohorts rank last and ties stay stable", () => {
  const undated = candidate("v1:undated:producer-unrecorded:gpc-on", 90, null);
  const dated = candidate("v1:dated:producer-unrecorded:gpc-on", 60, "2026-07-20T00:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([undated, dated], MIN)?.identity.id, dated.identity.id);

  // Same instant and same size: the id breaks the tie so the choice is
  // reproducible across builds.
  const first = candidate("v1:aaa:producer-unrecorded:gpc-on", 60, "2026-07-20T00:00:00.000Z");
  const second = candidate("v1:bbb:producer-unrecorded:gpc-on", 60, "2026-07-20T00:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([second, first], MIN)?.identity.id, first.identity.id);
});

test("an unparseable timestamp is treated as undated rather than ranking first", () => {
  const broken = candidate("v1:broken:producer-unrecorded:gpc-on", 90, "not-a-date");
  const dated = candidate("v1:dated:producer-unrecorded:gpc-on", 60, "2026-07-20T00:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([broken, dated], MIN)?.identity.id, dated.identity.id);
});

// ---------------------------------------------------------------------------
// Naming a cohort. A label that omits an identity component can print byte-
// identical text for two cohorts the gate holds apart.
// ---------------------------------------------------------------------------


test("two cohorts that differ only in the requested GPC condition get different labels", () => {
  // The exact production case: the GPC component was added to the cohort key
  // precisely because the two eras must not pool, so a label that cannot
  // distinguish them tells the reader the medians are comparable.
  const on = identity({ id: "v1:m1:producer-unrecorded:gpc-on", gpc: true });
  const off = identity({ id: "v1:m1:producer-unrecorded:gpc-off", gpc: false });
  assert.notEqual(on.id, off.id);
  assert.notEqual(corpusCohortLabel(on), corpusCohortLabel(off));
  assert.match(corpusCohortLabel(on), /GPC requested/);
  assert.match(corpusCohortLabel(off), /GPC not requested/);
});

test("every component of a cohort id is distinguishable in its label", () => {
  const base = identity({ id: "base" });
  const variants = [
    identity({ id: "a", methodologyVersion: "m2" }),
    identity({ id: "b", schemaVersion: 2, schemaRevision: 2 }),
    identity({ id: "c", producer: "controlled-runner" }),
    identity({ id: "d", gpc: false }),
    identity({ id: "e", trackerCatalogDigest: "b".repeat(64) }),
    identity({ id: "f", trackerCatalogOrigin: "recorded" }),
    identity({ id: "g", serviceRoleTaxonomyVersion: "service-role-taxonomy-v2" }),
    identity({ id: "h", serviceRoleTaxonomyDigest: "c".repeat(64) }),
    identity({ id: "i", metricContractVersion: "metric-contract-v2" }),
    identity({ id: "j", metricContractDigest: "d".repeat(64) })
  ];
  for (const variant of variants) {
    assert.notEqual(corpusCohortLabel(variant), corpusCohortLabel(base), JSON.stringify(variant));
  }
  // The detector registry, which only an r2 cohort names: two epochs, and
  // one epoch's two digests, never read alike.
  const r2 = { schemaVersion: 2 as const, schemaRevision: 2 as const };
  const v22 = identity({ id: "r", ...r2, detectorRegistryVersion: "node-detectors-v22", detectorRegistryDigest: "e".repeat(64) });
  const v23 = identity({ id: "s", ...r2, detectorRegistryVersion: "node-detectors-v23", detectorRegistryDigest: "e".repeat(64) });
  const redigested = identity({ id: "t", ...r2, detectorRegistryVersion: "node-detectors-v22", detectorRegistryDigest: "f".repeat(64) });
  assert.notEqual(corpusCohortSummaryLabel(v22), corpusCohortSummaryLabel(v23));
  assert.notEqual(corpusCohortLabel(v22), corpusCohortLabel(redigested));
});

test("a cohort split is attributed to the components that actually differ", () => {
  assert.deepEqual(corpusCohortDifferences([identity({ id: "base" }), identity({ id: "x", gpc: false })]), [
    "a different requested GPC condition"
  ]);
  assert.deepEqual(corpusCohortDifferences([identity({ id: "base" }), identity({ id: "x", methodologyVersion: "m2" })]), [
    "different methodology generations"
  ]);
  assert.deepEqual(
    corpusCohortDifferences([identity({ id: "base" }), identity({ id: "x", methodologyVersion: "m2", gpc: false })]),
    ["different methodology generations", "a different requested GPC condition"]
  );
  assert.deepEqual(
    corpusCohortDifferences([
      identity({ id: "base" }),
      identity({
        id: "x",
        trackerCatalogDigest: "b".repeat(64),
        serviceRoleTaxonomyDigest: "c".repeat(64),
        metricContractDigest: "d".repeat(64)
      })
    ]),
    [
      "different tracker-catalog identities",
      "different ServiceRole taxonomies",
      "different metric contracts"
    ]
  );
  assert.deepEqual(
    corpusCohortDifferences([
      identity({ id: "base", detectorRegistryVersion: "node-detectors-v22", detectorRegistryDigest: "e".repeat(64) }),
      identity({ id: "x", detectorRegistryVersion: "node-detectors-v23", detectorRegistryDigest: "f".repeat(64) })
    ]),
    ["different detector registries"]
  );
  assert.deepEqual(corpusCohortDifferences([identity({ id: "base" }), identity({ id: "base" })]), []);
});

test("cohort identity uses the recorded r2 catalog digest and current read-time formula identities", () => {
  const report = makePublicSingleReportV2R2();
  const cohort = corpusCohortIdentityForView(viewFromV2(report, 2));

  assert.equal(cohort.trackerCatalogDigest, report.run.toolchain.trackerCatalog.digest);
  assert.equal(cohort.trackerCatalogOrigin, "recorded");
  assert.equal(cohort.serviceRoleTaxonomyVersion, SERVICE_ROLE_TAXONOMY_VERSION);
  assert.equal(cohort.serviceRoleTaxonomyDigest, SERVICE_ROLE_TAXONOMY_DIGEST);
  assert.equal(cohort.metricContractVersion, METRIC_CONTRACT_VERSION);
  assert.equal(cohort.metricContractDigest, METRIC_CONTRACT_DIGEST);
  assert.match(cohort.id, new RegExp(`catalog-recorded-${report.run.toolchain.trackerCatalog.digest}`));
  assert.match(cohort.id, new RegExp(`roles-${SERVICE_ROLE_TAXONOMY_VERSION}-${SERVICE_ROLE_TAXONOMY_DIGEST}`));
  assert.match(cohort.id, new RegExp(`metrics-${METRIC_CONTRACT_VERSION}-${METRIC_CONTRACT_DIGEST}`));
});

test("frozen v1 gets a labeled hash of its available recorded catalog metadata without wire mutation", () => {
  const report = makeScanReportV1();
  const before = structuredClone(report);
  const view = viewFromV1Report(report);
  const cohort = corpusCohortIdentityForView(view);
  const expected = sha256Hex(canonicalJson(view.runs[0].conditions.trackerCatalog));

  assert.equal(cohort.trackerCatalogDigest, expected);
  assert.equal(cohort.trackerCatalogOrigin, "legacy-metadata-hash");
  assert.match(cohort.id, new RegExp(`catalog-legacy-metadata-hash-${expected}`));
  assert.deepEqual(report, before, "deriving the read-time cohort must not rewrite a frozen v1 report");
});

test("a v2 view without its recorded catalog digest fails closed", () => {
  const run = makeScanRunV2R2();
  const report = makePublicSingleReportV2R2();
  report.run = run;
  const view = viewFromV2(report, 2);
  view.runs[0].toolchainIdentity = null;
  assert.throws(() => corpusCohortIdentityForView(view), /requires its recorded tracker-catalog digest/);
});

// ---------------------------------------------------------------------------
// Composition. The corpus is two disjoint catalogs: a deliberately
// tracker-heavy "start here" gallery and a de-bias seed list. On 2026-07-27 the
// weekly cron refreshed only the gallery, the resulting 59-site cohort cleared
// the 50-site floor, and being newest it took the published aggregate. Median
// third-party requests went 11 -> 87 and catalogued trackers 1 -> 17 with no
// site behaving differently. A percentile is a claim about a population, so
// swapping the population republishes a different question's answer.
// ---------------------------------------------------------------------------

const gallerySites = Array.from({ length: 59 }, (_, index) => `gallery${index}.example`);
const seedSites = Array.from({ length: 35 }, (_, index) => `seed${index}.example`);

function era(id: string, methodologyVersion: string, sites: string[], latestRunAt: string): CorpusCohortCandidate {
  return {
    identity: identity({ id, methodologyVersion }),
    siteCount: sites.length,
    latestRunAt,
    sites
  };
}

test("a newer cohort may not take the aggregate to a narrower catalog", () => {
  const broad = era("gpc-on", "shields-v2", [...gallerySites.slice(0, 36), ...seedSites], "2026-07-25T18:23:27.000Z");
  const galleryOnly = era("gpc-off", "shields-v2", gallerySites, "2026-07-27T10:27:57.000Z");

  // Newest, and clears the floor on its own, but describes a different
  // population: it is missing 35 of the 71 sites the incumbent measured.
  assert.equal(selectPrimaryCorpusCohort([broad, galleryOnly], MIN)?.identity.id, "gpc-on");

  // Once the same era covers both catalogs it leads on recency, as intended.
  const complete = era("gpc-off", "shields-v2", [...gallerySites, ...seedSites], "2026-07-27T10:27:57.000Z");
  assert.equal(selectPrimaryCorpusCohort([broad, complete], MIN)?.identity.id, "gpc-off");
});

test("a frozen legacy cohort neither blocks nor reclaims the live line", () => {
  // The legacy cohort is keyed on an unrecorded methodology, so no scan can
  // ever refresh it. Letting composition hand the aggregate back to it would
  // re-freeze every published percentile, which is the failure the recency
  // rule exists to prevent.
  const legacy = era("legacy", "legacy-v1-methodology-unspecified", [...gallerySites, ...seedSites].slice(0, 85), "2026-07-06T09:35:14.000Z");
  const broad = era("gpc-on", "shields-v2", [...gallerySites.slice(0, 36), ...seedSites], "2026-07-25T18:23:27.000Z");
  const galleryOnly = era("gpc-off", "shields-v2", gallerySites, "2026-07-27T10:27:57.000Z");

  assert.equal(selectPrimaryCorpusCohort([legacy, galleryOnly, broad], MIN)?.identity.id, "gpc-on");
});

test("composition only constrains cohorts that are substitutable descriptions", () => {
  // A different methodology is a different question, not a narrower answer to
  // the same one, so it must not gate this line.
  const otherLine = era("other", "some-other-methodology", [...gallerySites, ...seedSites], "2026-07-20T00:00:00.000Z");
  const current = era("current", "shields-v2", gallerySites, "2026-07-27T00:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([otherLine, current], MIN)?.identity.id, "current");

  // And a cohort whose composition is unknown cannot be shown to be narrower.
  const unknown = { ...current, sites: undefined };
  assert.equal(selectPrimaryCorpusCohort([otherLine, unknown], MIN)?.identity.id, "current");
});

test("a broader cohort with a different catalog or read-time formula identity cannot veto the current line", () => {
  const current = era("current", "shields-v2", gallerySites, "2026-07-27T00:00:00.000Z");
  const identityChanges: Partial<CorpusCohortIdentity>[] = [
    { trackerCatalogDigest: "b".repeat(64) },
    { trackerCatalogOrigin: "recorded" },
    { serviceRoleTaxonomyVersion: "service-role-taxonomy-v2" },
    { serviceRoleTaxonomyDigest: "c".repeat(64) },
    { metricContractVersion: "metric-contract-v2" },
    { metricContractDigest: "d".repeat(64) },
    { detectorRegistryVersion: "node-detectors-v23", detectorRegistryDigest: "e".repeat(64) }
  ];

  for (const change of identityChanges) {
    const broad = era("broad", "shields-v2", [...gallerySites, ...seedSites], "2026-07-20T00:00:00.000Z");
    broad.identity = identity({ ...broad.identity, ...change, id: broad.identity.id });
    assert.equal(
      selectPrimaryCorpusCohort([broad, current], MIN)?.identity.id,
      "current",
      JSON.stringify(change)
    );
  }
});

test("the summary label is the prefix of the full label, not a second copy of it", () => {
  // These two used to restate the same four fields independently, which is this repo's
  // recurring defect shape: a reader-facing wording change lands in one and not the
  // other. corpusCohortLabel now derives from corpusCohortSummaryLabel; this pins that.
  const cohorts: CorpusCohortIdentity[] = [
    identity({ id: "a" }),
    identity({ id: "b", gpc: false }),
    identity({ id: "c", schemaVersion: 2, schemaRevision: 2 }),
    identity({ id: "d", schemaVersion: 2, schemaRevision: null }),
    identity({ id: "e", producer: "container@1" })
  ];
  for (const cohort of cohorts) {
    const summary = corpusCohortSummaryLabel(cohort);
    assert.ok(
      corpusCohortLabel(cohort).startsWith(`${summary}, `),
      `full label no longer starts with the summary: ${corpusCohortLabel(cohort)}`
    );
    // The summary is the human half only: no 64-character digests.
    assert.doesNotMatch(summary, /[0-9a-f]{32}/);
  }
});


// ---------------------------------------------------------------------------
// The current measurement line.

function sitesNamed(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}.example`);
}

function lineCandidate(
  id: string,
  sites: string[],
  latestRunAt: string,
  overrides: Partial<CorpusCohortIdentity> = {}
): CorpusCohortCandidate {
  return {
    identity: identity({ id, methodologyVersion: CURRENT_MEASUREMENT_LINE_METHODOLOGY, gpc: false, ...overrides }),
    siteCount: sites.length,
    latestRunAt,
    sites
  };
}

function incumbentCandidate(id: string, sites: string[], latestRunAt: string): CorpusCohortCandidate {
  return {
    identity: identity({ id, methodologyVersion: "previous-era-method" }),
    siteCount: sites.length,
    latestRunAt,
    sites
  };
}

test("the current-line literal equals what new reports will record, so an epoch move must re-review it", () => {
  // This is the coupling that keeps the line honest. When a toolchain move
  // changes the recorded methodology, this fails until a reviewed literal is
  // deliberately appended to REVIEWED_MEASUREMENT_LINES in corpus-cohort.ts,
  // and the docblock there explains what to check before appending it.
  assert.equal(CURRENT_MEASUREMENT_LINE_METHODOLOGY, NODE_SCANNER_METHODOLOGY_VERSION);
  assert.equal(isOnCurrentMeasurementLine(identity({ id: "x", methodologyVersion: CURRENT_MEASUREMENT_LINE_METHODOLOGY })), true);
  assert.equal(isOnCurrentMeasurementLine(identity({ id: "x", methodologyVersion: "previous-era-method" })), false);
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "subject-validity-v2",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2"
  })), false);
  // The line the 2026-09 toolchain epoch (adblock-rust 0.13.3, Playwright
  // 1.63.0) retired: its committed cohorts now take part only through its
  // replayed handoff.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "toolchain-2026-08",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v3+detector-coverage-v2"
  })), false);
  // The line subject-validity-v4 retired (the node-detectors-v10 measurement
  // epoch), which kept the toolchain and moved only a methodology component.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "toolchain-2026-09",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2"
  })), false);
  // The line fingerprint-surface-v2 retired (the node-detectors-v11
  // measurement epoch). It is a strict prefix of the current line, so only an
  // exact comparison keeps it off.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "subject-validity-v4",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2"
  })), false);
  // The line the 2026-11 toolchain epoch (Playwright 1.64.1) retired, which
  // moved only the Playwright component. Its committed cohorts now take part
  // only through its replayed handoff.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "fingerprint-surface-v2",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2"
  })), false);
  // The line the 2026-12 toolchain epoch (adblock-rust 0.13.5, Playwright
  // 1.65.0) retired, which moved the ad-block engine and the Playwright
  // component. No committed report was on it when that epoch recorded its
  // line.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "toolchain-2026-11",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2"
  })), false);
  // The line the 2027-01 toolchain epoch (Playwright 1.65.1) retired, which
  // moved only the Playwright component. No committed report was on it when
  // that epoch recorded its line.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "toolchain-2026-12",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2"
  })), false);
  // The archived 0.13.5 reports retain their original measurement line.
  assert.equal(isOnCurrentMeasurementLine(identity({
    id: "toolchain-2027-01",
    methodologyVersion: "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2"
  })), false);
  // The line lives inside the v1 benchmark generation only.
  assert.equal(
    isOnCurrentMeasurementLine(identity({ id: "x", schemaVersion: 2, methodologyVersion: CURRENT_MEASUREMENT_LINE_METHODOLOGY })),
    false
  );
});

test("the reviewed line history is append-only and ends at the current line", () => {
  // Removing or reordering an entry would re-run a retired line's handoff (or
  // skip it) and move published aggregates with no site behaving differently.
  // An epoch appends its reviewed line; nothing else edits this list.
  assert.deepEqual(REVIEWED_MEASUREMENT_LINES, [
    "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v3+detector-coverage-v2",
    "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2",
    "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2",
    "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.13.11-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2",
    "shields-request-context-v2-adblock-rust-0.14.0-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2"
  ]);
  assert.equal(Object.isFrozen(REVIEWED_MEASUREMENT_LINES), true);
  assert.equal(new Set(REVIEWED_MEASUREMENT_LINES).size, REVIEWED_MEASUREMENT_LINES.length);
  assert.equal(REVIEWED_MEASUREMENT_LINES[REVIEWED_MEASUREMENT_LINES.length - 1], CURRENT_MEASUREMENT_LINE_METHODOLOGY);
});

// A synthetic two-line history, independent of the one this repository has
// reviewed, so these cases keep meaning the same thing after every epoch.
const RETIRED_LINE = "retired-line-method";
const CURRENT_LINE = "current-line-method";
const LINES = [RETIRED_LINE, CURRENT_LINE] as const;

function onLine(line: string, id: string, sites: string[], latestRunAt: string): CorpusCohortCandidate {
  return {
    identity: identity({ id, methodologyVersion: line, gpc: false }),
    siteCount: sites.length,
    latestRunAt,
    sites
  };
}

test("advancing the line keeps a retired line's refused cohort from taking the aggregate on recency", () => {
  // The 2026-09 epoch shape: the retired line's newest cohort in a category
  // dropped one of the incumbent's sites, so its handoff refused it. With the
  // current line still empty, moving the line on must not hand it the
  // aggregate just because it is newer and no longer on the current line.
  const population = sitesNamed(64, "mixed");
  const incumbent = incumbentCandidate("v1:pre-line:gpc-on", population, "2026-08-24T06:00:00.000Z");
  const refused = onLine(RETIRED_LINE, "v1:retired-line:gpc-off", population.slice(0, 56), "2026-09-07T05:00:00.000Z");

  assert.equal(selectPrimaryCorpusCohort([incumbent, refused], MIN, LINES)?.identity.id, incumbent.identity.id);
  assert.equal(selectPrimaryCorpusCohort([refused, incumbent], MIN, LINES)?.identity.id, incumbent.identity.id);
  // What the history prevents: forget the retired line and recency crowns
  // the narrower cohort.
  assert.equal(selectPrimaryCorpusCohort([incumbent, refused], MIN, [CURRENT_LINE])?.identity.id, refused.identity.id);
});

test("the current line is judged against the population the retired lines settled on", () => {
  const population = sitesNamed(64, "mixed");
  const expansion = sitesNamed(60, "expansion");
  const incumbent = incumbentCandidate("v1:pre-line:gpc-on", population, "2026-07-25T18:00:00.000Z");
  // 58 of 64 retained (9.4%): the retired line took over, and grew.
  const retiredWinner = onLine(
    RETIRED_LINE,
    "v1:retired-line-union:gpc-off",
    [...population.slice(0, 58), ...expansion],
    "2026-08-24T06:00:00.000Z"
  );
  // Retains 112 of the retired winner's 118 sites (5.1%) but only 52 of the
  // pre-line incumbent's 64 (18.75%): judged against the running incumbent it
  // takes over.
  const continues = onLine(
    CURRENT_LINE,
    "v1:current-line-continues:gpc-off",
    [...population.slice(0, 52), ...expansion],
    "2026-09-21T06:00:00.000Z"
  );
  assert.equal(
    selectPrimaryCorpusCohort([incumbent, retiredWinner, continues], MIN, LINES)?.identity.id,
    continues.identity.id
  );

  // Keeps all of the pre-line incumbent's sites but drops the retired
  // winner's expansion: refused, and the retired winner keeps publishing.
  const regresses = onLine(
    CURRENT_LINE,
    "v1:current-line-regresses:gpc-off",
    [...population, ...sitesNamed(4, "other")],
    "2026-09-21T06:00:00.000Z"
  );
  assert.equal(
    selectPrimaryCorpusCohort([incumbent, retiredWinner, regresses], MIN, LINES)?.identity.id,
    retiredWinner.identity.id
  );
});

test("the first cohort of a new line cannot take the aggregate while dropping the incumbent's population", () => {
  // The 2026-07-27 shape, replayed against the fix: a gallery-only refresh in
  // a brand-new era is bigger AND newer, but it lost the de-bias half of the
  // population the published aggregate described. No tuple-comparable cohort
  // exists to veto it; the handoff gate is what refuses it.
  const population = sitesNamed(64, "mixed");
  const incumbent = incumbentCandidate("v1:old-era:gpc-on", population, "2026-07-25T18:00:00.000Z");
  const galleryOnly = lineCandidate(
    "v1:new-era-gallery:gpc-off",
    [...population.slice(0, 40), ...sitesNamed(41, "gallery-extra")],
    "2026-08-07T05:00:00.000Z"
  );

  assert.equal(selectPrimaryCorpusCohort([incumbent, galleryOnly], MIN)?.identity.id, incumbent.identity.id);
  assert.equal(selectPrimaryCorpusCohort([galleryOnly, incumbent], MIN)?.identity.id, incumbent.identity.id);
});

test("a composition-complete refresh on the current line takes the aggregate without a permanent cross-era freeze", () => {
  const population = sitesNamed(64, "mixed");
  const incumbent = incumbentCandidate("v1:old-era:gpc-on", population, "2026-07-25T18:00:00.000Z");
  const complete = lineCandidate(
    "v1:new-era-complete:gpc-off",
    [...population.slice(4), ...sitesNamed(50, "expansion")],
    "2026-08-07T05:00:00.000Z"
  );

  // 60 of 64 retained is a 6.25% drop, inside the 10% tolerance: the line
  // takes over even though its identity tuple matches nothing that came
  // before. The incumbent being unrescannable can never freeze the aggregate.
  assert.equal(selectPrimaryCorpusCohort([incumbent, complete], MIN)?.identity.id, complete.identity.id);
});

test("within the current line the established floor and composition rules still govern", () => {
  const population = sitesNamed(64, "mixed");
  const incumbent = incumbentCandidate("v1:old-era:gpc-on", population, "2026-07-25T18:00:00.000Z");
  // A newer line cohort under the floor cannot ride the line past usability.
  const tiny = lineCandidate("v1:new-era-tiny:gpc-off", [...population.slice(0, MIN - 1)], "2026-08-08T05:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([incumbent, tiny], MIN)?.identity.id, incumbent.identity.id);

  // Two line cohorts: the broader one vetoes the narrower partial refresh,
  // exactly as it always did within one era, and then hands off cleanly.
  const broad = lineCandidate("v1:new-era-broad:gpc-off", [...population, ...sitesNamed(40, "expansion")], "2026-08-07T05:00:00.000Z");
  const narrow = lineCandidate("v1:new-era-narrow:gpc-off", [...population.slice(0, 52)], "2026-08-08T05:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([incumbent, broad, narrow], MIN)?.identity.id, broad.identity.id);
});

test("with no current-line cohort the selection is byte-for-byte the established rule", () => {
  // Regression pin: every cohort in today's corpus is off-line, so this
  // change must not move the published aggregate until a line cohort lands.
  const frozen = candidate("v1:legacy:gpc-on", 85, "2026-07-06T09:35:00.000Z");
  const previous = candidate("v1:previous-era:gpc-on", 64, "2026-07-25T18:00:00.000Z");
  assert.equal(selectPrimaryCorpusCohort([frozen, previous], MIN)?.identity.id, previous.identity.id);
});

test("a line winner that cannot be judged for continuity hands off, matching the veto's own rule", () => {
  // Site keys are optional on the candidate shape. Without them the gate
  // cannot judge population continuity, and inventing a refusal it cannot
  // support would freeze the aggregate on silence.
  const incumbent = incumbentCandidate("v1:old-era:gpc-on", sitesNamed(64, "mixed"), "2026-07-25T18:00:00.000Z");
  const unjudgeable: CorpusCohortCandidate = {
    identity: identity({ id: "v1:new-era-no-sites:gpc-off", methodologyVersion: CURRENT_MEASUREMENT_LINE_METHODOLOGY, gpc: false }),
    siteCount: 70,
    latestRunAt: "2026-08-07T05:00:00.000Z"
  };
  assert.equal(selectPrimaryCorpusCohort([incumbent, unjudgeable], MIN)?.identity.id, unjudgeable.identity.id);
});


test("a within-line catalog change cannot revert the aggregate to the retired incumbent", () => {
  // The audit scenario, reproduced before fixing: the union already took the
  // aggregate; a curated-catalog edit then lands a NEWER gallery-only cohort
  // on the same line but in a fresh tuple no line cohort can veto. Recency
  // must not crown it, and its refusal must not hand the aggregate back to
  // the retired off-line incumbent either. The union it failed to displace
  // keeps publishing.
  const population = sitesNamed(64, "mixed");
  const incumbent = incumbentCandidate("v1:old-era:gpc-on", population, "2026-07-25T18:00:00.000Z");
  const union = lineCandidate(
    "v1:line-union:gpc-off",
    [...population.slice(2), ...sitesNamed(30, "expansion")],
    "2026-08-07T05:00:00.000Z"
  );
  const partialNewCatalog = lineCandidate(
    "v1:line-partial-new-catalog:gpc-off",
    [...population.slice(0, 40), ...sitesNamed(17, "gallery-extra")],
    "2026-08-10T06:00:00.000Z",
    { trackerCatalogDigest: "b".repeat(64) }
  );

  const picked = selectPrimaryCorpusCohort([incumbent, union, partialNewCatalog], MIN);
  assert.equal(picked?.identity.id, union.identity.id);
  assert.equal(selectPrimaryCorpusCohort([partialNewCatalog, incumbent, union], MIN)?.identity.id, union.identity.id);
});


test("the composition veto crosses the requested-GPC condition on purpose", () => {
  // Identity separates what may pool; the veto separates what may speak for
  // the corpus. Two same-tuple refreshes differing only in the requested GPC
  // signal describe one population, so the broader vetoes the narrower even
  // across the condition, which is exactly what kept the 2026-07-27 gpc-off
  // partial (59 sites, missing 45% of the population) from taking the
  // aggregate off the 64-site gpc-on cohort.
  const population = sitesNamed(64, "mixed");
  const broadOn: CorpusCohortCandidate = {
    identity: identity({ id: "v1:m:gpc-on", gpc: true }),
    siteCount: population.length,
    latestRunAt: "2026-07-25T18:00:00.000Z",
    sites: population
  };
  const narrowOffNewer: CorpusCohortCandidate = {
    identity: identity({ id: "v1:m:gpc-off", gpc: false }),
    siteCount: 59,
    latestRunAt: "2026-07-27T10:00:00.000Z",
    sites: [...population.slice(0, 35), ...sitesNamed(24, "swapped")]
  };
  assert.equal(selectPrimaryCorpusCohort([broadOn, narrowOffNewer], MIN)?.identity.id, broadOn.identity.id);
});

test("the composition veto compares every key component except the three it names as left out", () => {
  // One list, held to the whole identity: a new key component either joins
  // the veto or is named as left out, never silently skipped by it.
  const { id: _id, ...components } = identity({ id: "x" });
  const covered = [...SUBSTITUTABLE_COHORT_FIELDS, ...COHORT_FIELDS_OUTSIDE_THE_VETO];
  assert.equal(new Set(covered).size, covered.length);
  assert.deepEqual([...covered].sort(), Object.keys(components).sort());
});

test("no methodology carries two of the registries the cohort key leaves to it, and the live one is always named", () => {
  const registriesByMethodology = new Map<string, Set<string>>();
  for (const tuple of [...NODE_R2_PRODUCER_TUPLES, ...PAGEGRAPH_R2_PRODUCER_TUPLES]) {
    const registries = registriesByMethodology.get(tuple.methodologyVersion) ?? new Set<string>();
    registries.add(tuple.detectorRegistry.version);
    registriesByMethodology.set(tuple.methodologyVersion, registries);
  }
  for (const [methodology, registries] of registriesByMethodology) {
    const leftToMethodology = [...registries].filter((version) => DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY.includes(version));
    assert.ok(leftToMethodology.length <= 1, `${methodology}: ${leftToMethodology.join(", ")}`);
  }
  const known = new Set([...registriesByMethodology.values()].flatMap((registries) => [...registries]));
  for (const version of DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY) assert.ok(known.has(version), version);
  assert.equal(DETECTOR_REGISTRIES_NAMED_BY_METHODOLOGY.includes(DETECTOR_REGISTRY_VERSION), false);
  // A single methodology may span multiple detector registries. These
  // retired Playwright builds exemplify why the cohort key separates them.
  const retired = [...registriesByMethodology].filter(([methodology]) => methodology.includes("-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+"));
  assert.equal(retired.length, 1);
  assert.deepEqual(
    [...retired[0][1]].sort((a, b) => Number(a.slice("node-detectors-v".length)) - Number(b.slice("node-detectors-v".length))),
    Array.from({ length: 13 }, (_, index) => `node-detectors-v${index + 11}`)
  );
  const retiredToolchain202611 = [...registriesByMethodology].filter(([methodology]) => methodology.includes("-playwright-1.64.1+"));
  assert.equal(retiredToolchain202611.length, 1);
  assert.deepEqual([...retiredToolchain202611[0][1]], ["node-detectors-v23", "node-detectors-v24"]);
});

test("one methodology across detector epochs is two cohorts, and a registry its methodology names leaves the id as it was", () => {
  const report = makePublicSingleReportV2R2();
  const live = corpusCohortIdentityForView(viewFromV2(report, 2));
  const recorded = report.run.provenance.detectorRegistry;
  assert.deepEqual([live.detectorRegistryVersion, live.detectorRegistryDigest], [recorded.version, recorded.digest]);
  assert.ok(live.id.endsWith(`:detectors-${recorded.version}-${recorded.digest}`), live.id);

  const atEpoch = (version: string, digest: string) => {
    const copy = structuredClone(report);
    copy.run.provenance.detectorRegistry = { version, digest };
    return corpusCohortIdentityForView(viewFromV2(copy, 2));
  };
  const earlier = atEpoch("node-detectors-v22", "e4367c5d88e33ccfa54b14e261c506202edecc05d74e38fa606a3a49364eff68");
  assert.notEqual(earlier.id, live.id);
  assert.equal(earlier.methodologyVersion, live.methodologyVersion);

  // A registry the methodology names: no registry in the identity, and the
  // id the key gave before the registry joined it.
  const named = atEpoch("node-detectors-v4", "100de917".padEnd(64, "0"));
  assert.deepEqual([named.detectorRegistryVersion, named.detectorRegistryDigest], [null, null]);
  assert.equal(named.id, live.id.slice(0, live.id.indexOf(":detectors-")));

  // v1 records none.
  const v1 = corpusCohortIdentityForView(viewFromV1Report(makeScanReportV1()));
  assert.deepEqual([v1.detectorRegistryVersion, v1.detectorRegistryDigest], [null, null]);
  assert.equal(v1.id.includes(":detectors-"), false);

  // The encoding refuses a registry its schema or methodology cannot carry.
  const { id: _liveId, ...components } = live;
  assert.throws(() => corpusCohortIdForIdentity({ ...components, detectorRegistryDigest: null }));
  assert.throws(() => corpusCohortIdForIdentity({ ...components, detectorRegistryVersion: "node-detectors-v4" }));
  const { id: _v1Id, ...v1Components } = v1;
  assert.throws(() =>
    corpusCohortIdForIdentity({ ...v1Components, detectorRegistryVersion: recorded.version, detectorRegistryDigest: recorded.digest })
  );
});

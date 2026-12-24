import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCorpusExportPayload,
  buildCorpusExportRows,
  CORPUS_EXPORT_NOTE,
  CORPUS_EXPORT_SCHEMA_VERSION,
  corpusExportToCsv
} from "./corpus-export";
import type { DirectoryEntry } from "./corpus-overview";
import { siteProfileKey } from "./site-profile";
import {
  METRIC_CONTRACT_DIGEST,
  METRIC_CONTRACT_VERSION
} from "./metric-contract";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";

const SERVICE_ROLE_IDENTITY = {
  serviceRoleTaxonomyVersion: SERVICE_ROLE_TAXONOMY_VERSION,
  serviceRoleTaxonomyDigest: SERVICE_ROLE_TAXONOMY_DIGEST,
  metricContractVersion: METRIC_CONTRACT_VERSION,
  metricContractDigest: METRIC_CONTRACT_DIGEST,
  detectorRegistryVersion: null,
  detectorRegistryDigest: null
} as const;
const LEGACY_CATALOG_IDENTITY = {
  trackerCatalogDigest: "a".repeat(64),
  trackerCatalogOrigin: "legacy-metadata-hash" as const
};
const RECORDED_CATALOG_IDENTITY = {
  trackerCatalogDigest: "b".repeat(64),
  trackerCatalogOrigin: "recorded" as const
};

function makeEntry(overrides: Partial<DirectoryEntry> & { id: string }): DirectoryEntry {
  const domain = overrides.domain ?? "shop.example";
  return {
    domain,
    // The loader keys from the lead run (corpusSiteKeyForRun). Fixture hosts
    // under the reserved `.example` name have no public suffix, so they key to
    // themselves.
    siteKey: siteProfileKey(domain) ?? domain.toLowerCase(),
    tone: "warn",
    headline: "shop.example told Google you were here.",
    thirdPartyRequests: 120,
    cataloguedServiceRequests: 55,
    trackerRequests: 40,
    thirdPartyCookies: 8,
    shieldsThirdPartyChange: -90,
    category: "shopping",
    categoryLabel: "Shopping",
    scannedAt: "2026-07-02T00:00:00.000Z",
    reportType: "comparison",
    comparisonType: "shields",
    device: "desktop",
    gpcEnabled: true,
    consentMode: "observe",
    consentClicks: null,
    status: 200,
    runOutcome: "complete",
    corpusCohort: {
      id: "v1:test-methodology:producer-unrecorded",
      schemaVersion: 1,
      schemaRevision: null,
      methodologyVersion: "test-methodology",
      methodologyOrigin: "legacy-derived",
      producer: null,
      gpc: true,
      ...LEGACY_CATALOG_IDENTITY,
      ...SERVICE_ROLE_IDENTITY
    },
    producer: null,
    acquisition: null,
    buildCommit: null,
    browserName: null,
    browserVersion: "test-chromium",
    egressLabel: "test-egress",
    egressRegion: null,
    reportHasSuccessfulLoad: true,
    reportHasRequestCappedLoad: false,
    requestEvidenceComplete: true,
    cookieEvidenceComplete: true,
    capped: false,
    requestedUrl: "https://shop.example/",
    finalUrl: "https://shop.example/",
    schemaVersion: 1,
    schemaRevision: null,
    schemaOrigin: "legacy-derived",
    limited: true,
    consentChoiceState: null,
    variantConsentChoiceState: null,
    comparisonDecisionMode: "comparable",
    compatibilityFingerprintOrigin: "legacy-derived",
    compatibilityFingerprintMatched: true,
    ...overrides
  };
}

test("a generalized lead host is excluded by name and never supersedes the apex's own visit", () => {
  // plato.stanford.edu's report publishes as `{label}.stanford.edu`: the loader
  // gives it no site key while its display domain reads `stanford.edu`.
  // Keying the export on the display string made it stanford.edu's newest
  // eligible representative, marked www.stanford.edu's same-day visit
  // "superseded-by-newer-report", and counted it in the cohort denominator.
  const flagship = makeEntry({
    id: "20260824-c1059a2e10109207ca3b1298cf267ca4",
    domain: "stanford.edu",
    requestedUrl: "https://www.stanford.edu/",
    finalUrl: "https://www.stanford.edu/",
    scannedAt: "2026-08-24T08:14:17.900Z",
    thirdPartyRequests: 71
  });
  const generalized = makeEntry({
    id: "20260824-fdbf9e4dcd606b222865ee7117233dbb",
    domain: "stanford.edu",
    siteKey: null,
    requestedUrl: "https://{label}.stanford.edu/",
    finalUrl: "https://{label}.stanford.edu/",
    scannedAt: "2026-08-24T08:14:58.913Z",
    thirdPartyRequests: 3
  });

  const rows = buildCorpusExportRows([generalized, flagship], "https://sitebehavior.org");
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get(flagship.id)?.corpusInclusion, "included");
  assert.deepEqual(byId.get(flagship.id)?.corpusExclusionReasons, []);
  assert.equal(byId.get(generalized.id)?.corpusInclusion, "excluded");
  assert.deepEqual(byId.get(generalized.id)?.corpusExclusionReasons, ["generalized-lead-host"]);
  assert.equal(byId.get(flagship.id)?.corpusCohortDenominator, 1);
  assert.equal(byId.get(generalized.id)?.corpusCohortDenominator, 1);
  assert.equal(rows.length, 2, "the excluded row stays published and auditable");
});

test("rows carry absolute report URLs and since-last-scan deltas", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260702-" + "a".repeat(32),
        sinceLastScan: {
          previousId: "20260625-" + "b".repeat(32),
          previousScannedAt: "2026-06-25T00:00:00.000Z",
          thirdPartyRequests: 12,
          cataloguedServiceRequests: -5,
          trackerRequests: -3
        }
      }),
      makeEntry({
        id: "20260625-" + "b".repeat(32),
        shieldsThirdPartyChange: null,
        comparisonType: undefined,
        reportType: "single",
        comparisonDecisionMode: null,
        compatibilityFingerprintOrigin: null,
        compatibilityFingerprintMatched: null
      })
    ],
    "https://sitebehavior.org/"
  );

  assert.equal(rows[0].reportUrl, `https://sitebehavior.org/reports/20260702-${"a".repeat(32)}/`);
  assert.equal(rows[0].jsonUrl, `https://sitebehavior.org/reports/20260702-${"a".repeat(32)}.json`);
  assert.equal(rows[0].deltaThirdPartyRequests, 12);
  assert.equal(rows[0].deltaCataloguedServiceRequests, -5);
  assert.equal(rows[0].deltaTrackingServiceRequests, -3);
  assert.equal(rows[0].deltaTrackerRequests, -3);
  assert.equal(rows[0].deltaTrackerRequests, rows[0].deltaTrackingServiceRequests);
  assert.equal(rows[0].cataloguedServiceRequests, 55);
  assert.equal(rows[0].trackingServiceRequests, 40);
  assert.equal(rows[0].trackerRequests, rows[0].trackingServiceRequests);
  assert.equal(rows[0].previousReportId, `20260625-${"b".repeat(32)}`);
  // No delta claimed for a report without a same-kind predecessor.
  assert.equal(rows[1].deltaThirdPartyRequests, null);
  assert.equal(rows[1].comparisonType, null);
  assert.equal(rows[1].shieldsThirdPartyChange, null);
  assert.equal(rows[1].comparisonDecisionMode, null);
  assert.equal(rows[1].compatibilityFingerprintOrigin, null);
  assert.equal(rows[1].compatibilityFingerprintMatched, null);
});

test("the JSON payload embeds the measured-corpus framing", () => {
  const rows = buildCorpusExportRows([makeEntry({ id: "20260702-" + "a".repeat(32) })], "https://sitebehavior.org");
  const payload = buildCorpusExportPayload(rows, {
    generatedAt: "2026-07-02T16:00:00.000Z",
    siteCount: 104,
    measuredSampleSize: 101,
    primaryCohortId: "v1:test-methodology:producer-unrecorded"
  });

  assert.equal(payload.reportCount, 1);
  assert.equal(payload.exportSchemaVersion, CORPUS_EXPORT_SCHEMA_VERSION);
  assert.equal(payload.metricContractVersion, METRIC_CONTRACT_VERSION);
  assert.equal(payload.metricContractDigest, METRIC_CONTRACT_DIGEST);
  // Coverage and measurement are separate concepts: siteCount is every site
  // that loaded (capped recordings included), measuredSampleSize is tied to
  // one named methodology cohort, and the note defines both.
  assert.equal(payload.siteCount, 104);
  assert.equal(payload.measuredSampleSize, 101);
  assert.equal(payload.primaryCohortId, "v1:test-methodology:producer-unrecorded");
  assert.equal(payload.note, CORPUS_EXPORT_NOTE);
  assert.match(payload.note, /not a random sample of the web/);
  assert.match(payload.note, /run-to-run variance/);
  assert.match(payload.note, /measuredSampleSize is the denominator of primaryCohortId/);
  assert.match(payload.note, /no percentile or category median silently pools v1 and r2/);
  assert.equal(payload.cohorts[0].denominator, 1);
  assert.equal(payload.cohorts[0].methodologyVersion, "test-methodology");
  assert.equal(payload.cohorts[0].trackerCatalogDigest, LEGACY_CATALOG_IDENTITY.trackerCatalogDigest);
  assert.equal(payload.cohorts[0].trackerCatalogOrigin, "legacy-metadata-hash");
  assert.equal(payload.cohorts[0].serviceRoleTaxonomyVersion, SERVICE_ROLE_TAXONOMY_VERSION);
  assert.equal(payload.cohorts[0].serviceRoleTaxonomyDigest, SERVICE_ROLE_TAXONOMY_DIGEST);
  assert.equal(payload.cohorts[0].metricContractVersion, METRIC_CONTRACT_VERSION);
  assert.equal(payload.cohorts[0].metricContractDigest, METRIC_CONTRACT_DIGEST);
  assert.match(payload.note, /deprecated 1\.x compatibility aliases/);
  // Capped counts are floors/snapshots, never measured behavior.
  assert.match(payload.note, /floors cut off mid-collection/);
  assert.match(payload.note, /end-state snapshots of an interrupted visit/);
  // Failed loads are flagged, and the note tells researchers what the flag means.
  assert.match(payload.note, /status of 400 or higher/);
});

test("rows expose the lead run's HTTP status so failed loads are filterable", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({ id: "20260702-" + "a".repeat(32) }),
      makeEntry({ id: "20260706-" + "c".repeat(32), status: 403, headline: "shop.example returned an error, so there was little to scan." })
    ],
    "https://sitebehavior.org"
  );
  assert.equal(rows[0].status, 200);
  assert.equal(rows[1].status, 403);
});

test("generic request loss stays distinct from the exact request-cap flag", () => {
  const [row] = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260706-" + "d".repeat(32),
        requestEvidenceComplete: false,
        capped: false
      })
    ],
    "https://sitebehavior.org"
  );

  assert.equal(row.requestEvidenceComplete, false);
  assert.equal(row.requestCapped, false);
  assert.match(CORPUS_EXPORT_NOTE, /request_capped is the exact/);
  assert.match(CORPUS_EXPORT_NOTE, /request_evidence_complete is the broader/);
});

test("consent rows expose the dispatched click state so unclicked runs are filterable", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260702-" + "a".repeat(32),
        comparisonType: "consent",
        consentMode: "accept-all",
        consentClicks: "none",
        shieldsThirdPartyChange: null
      })
    ],
    "https://sitebehavior.org"
  );

  assert.equal(rows[0].consentClicks, "none");
  assert.equal(rows[0].consentChoiceState, null, "v1 click dispatch never becomes a verifier state");
  assert.equal(rows[0].variantConsentChoiceState, null);
  // The note must tell researchers that anything short of accept-and-reject
  // leaves at least one run with no recorded click, so the row is not a
  // complete choice comparison, and that such a run is not necessarily
  // pre-consent. A recorded click and r2 verification stay distinct.
  assert.match(CORPUS_EXPORT_NOTE, /consent_clicks/);
  assert.ok(
    CORPUS_EXPORT_NOTE.includes(
      "On consent rows, consent_clicks records which banner choices each visit recorded as clicked. Depending on the scanner version, that means that a click was dispatched or that the clicked control visibly reacted, and no v1 report says which. It is not a verification column."
    ),
    "the note says what a recorded click means, by scanner version"
  );
  assert.match(CORPUS_EXPORT_NOTE, /v2 reports \(r1 and r2\) carry recorded verification observations/);
  assert.ok(
    CORPUS_EXPORT_NOTE.includes(
      "Every run's totals include pre-click traffic; rows without accept-and-reject have at least one run with no recorded click, so their diffs do not compare the two choices. Such a run may have found no control, may not have finished its search, or may have clicked a control that did not visibly respond, so its traffic is not necessarily pre-consent. An accept-only or reject-only row still mixes one visit with a recorded click (its recording spans pre- and post-click traffic) with one without."
    ),
    "the note does not call every unclicked run pre-consent"
  );
});

test("r2 rows keep click dispatch separate from both consent-arm verification states", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260714-" + "c".repeat(32),
        comparisonType: "consent",
        consentMode: "accept-all",
        consentClicks: "accept-and-reject",
        consentChoiceState: "verified",
        variantConsentChoiceState: "contradicted",
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: {
          id: "v2-r2:test-methodology:node-playwright",
          schemaVersion: 2,
          schemaRevision: 2,
          methodologyVersion: "test-methodology",
          methodologyOrigin: "recorded",
          producer: "node-playwright",
          gpc: true,
          ...RECORDED_CATALOG_IDENTITY,
          ...SERVICE_ROLE_IDENTITY
        },
        producer: "node-playwright",
        acquisition: "public-api",
        buildCommit: "b".repeat(40),
        browserName: "chromium",
        egressRegion: "us-west",
        comparisonDecisionMode: "raw-only",
        compatibilityFingerprintOrigin: "recorded",
        compatibilityFingerprintMatched: false,
        shieldsThirdPartyChange: null
      })
    ],
    "https://sitebehavior.org"
  );

  assert.equal(rows[0].consentClicks, "accept-and-reject");
  assert.equal(rows[0].consentChoiceState, "verified", "the lead consent arm is accept-all");
  assert.equal(rows[0].variantConsentChoiceState, "contradicted", "the variant consent arm is reject-all");
  assert.equal(rows[0].comparisonDecisionMode, "raw-only");
  assert.equal(rows[0].compatibilityFingerprintOrigin, "recorded");
  assert.equal(rows[0].compatibilityFingerprintMatched, false);

  assert.match(CORPUS_EXPORT_NOTE, /consent_choice_state records the lead run/);
  assert.match(CORPUS_EXPORT_NOTE, /variant_consent_choice_state records the comparison's variant arm/);
  assert.match(CORPUS_EXPORT_NOTE, /including every v1 run/);
});

test("comparison metadata exports the fingerprint verdict but deliberately omits raw digests", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260714-" + "d".repeat(32),
        comparisonDecisionMode: "comparable",
        compatibilityFingerprintOrigin: "recorded",
        compatibilityFingerprintMatched: true,
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: {
          id: "v2-r2:test-methodology:node-playwright",
          schemaVersion: 2,
          schemaRevision: 2,
          methodologyVersion: "test-methodology",
          methodologyOrigin: "recorded",
          producer: "node-playwright",
          gpc: true,
          ...RECORDED_CATALOG_IDENTITY,
          ...SERVICE_ROLE_IDENTITY
        },
        producer: "node-playwright"
      })
    ],
    "https://sitebehavior.org"
  );

  const row = rows[0] as unknown as Record<string, unknown>;
  assert.equal(row.comparisonDecisionMode, "comparable");
  assert.equal(row.compatibilityFingerprintOrigin, "recorded");
  assert.equal(row.compatibilityFingerprintMatched, true);
  assert.equal("baselineMeasurementEnvironmentFingerprint" in row, false);
  assert.equal("variantMeasurementEnvironmentFingerprint" in row, false);
  assert.match(CORPUS_EXPORT_NOTE, /never a metric-family or causal gate/);
  assert.match(CORPUS_EXPORT_NOTE, /deliberately omits the raw baseline and variant fingerprint digests/);
  assert.match(CORPUS_EXPORT_NOTE, /two unknown fingerprints never match/);
});

test("CSV pins the header and escapes commas and quotes in headlines", () => {
  const csv = corpusExportToCsv(
    buildCorpusExportRows(
      [makeEntry({ id: "20260702-" + "a".repeat(32), headline: 'shop.example told Google, Meta "you were here".' })],
      "https://sitebehavior.org"
    )
  );
  const [header, row] = csv.split("\r\n");

  assert.equal(
    header,
    "id,domain,category,category_label,report_url,json_url,scanned_at,report_type,comparison_type,device,gpc_enabled,consent_mode,consent_clicks,status,request_capped,request_evidence_complete,headline,third_party_requests,tracker_requests,third_party_cookies,shields_third_party_change,delta_third_party_requests,delta_tracker_requests,previous_report_id,previous_scanned_at,schema_version,schema_revision,schema_origin,limited,consent_choice_state,variant_consent_choice_state,comparison_decision_mode,compatibility_fingerprint_origin,compatibility_fingerprint_matched,run_outcome,producer,acquisition,build_commit,methodology_version,methodology_origin,browser_name,browser_version,egress_label,egress_region,corpus_cohort_id,corpus_cohort_denominator,corpus_inclusion,corpus_exclusion_reasons,tracker_catalog_digest,tracker_catalog_origin,service_role_taxonomy_version,service_role_taxonomy_digest,corpus_export_schema_version,metric_contract_version,metric_contract_digest,catalogued_service_requests,tracking_service_requests,delta_catalogued_service_requests,delta_tracking_service_requests,cookie_evidence_complete,correction_event,correction_state,correction_summary,correction_url,detector_registry_version,detector_registry_digest"
  );
  assert.match(row, /"shop\.example told Google, Meta ""you were here""\."/);
  assert.match(row, /,desktop,yes,observe,,200,/);
  // This fixture is a historical v1, legacy-derived, limited row.
  assert.match(row, /,1,,legacy-derived,yes,,,comparable,legacy-derived,true,complete,/);
  assert.equal(csv.endsWith("\r\n"), true);
});

test("CSV preserves false versus unknown for the compatibility verdict", () => {
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260714-" + "e".repeat(32),
        consentChoiceState: "verified",
        variantConsentChoiceState: "failed",
        comparisonDecisionMode: "raw-only",
        compatibilityFingerprintOrigin: "recorded",
        compatibilityFingerprintMatched: false
      }),
      makeEntry({
        id: "20260714-" + "f".repeat(32),
        comparisonType: undefined,
        reportType: "single",
        comparisonDecisionMode: null,
        compatibilityFingerprintOrigin: null,
        compatibilityFingerprintMatched: null,
        shieldsThirdPartyChange: null
      })
    ],
    "https://sitebehavior.org"
  );
  const [header, comparison, single] = corpusExportToCsv(rows).trimEnd().split("\r\n").map((line) => line.split(","));
  const index = (name: string) => header.indexOf(name);

  assert.equal(comparison[index("consent_choice_state")], "verified");
  assert.equal(comparison[index("variant_consent_choice_state")], "failed");
  assert.equal(comparison[index("comparison_decision_mode")], "raw-only");
  assert.equal(comparison[index("compatibility_fingerprint_origin")], "recorded");
  assert.equal(comparison[index("compatibility_fingerprint_matched")], "false");
  assert.equal(single[index("comparison_decision_mode")], "");
  assert.equal(single[index("compatibility_fingerprint_origin")], "");
  assert.equal(single[index("compatibility_fingerprint_matched")], "");
});

test("signed Shields changes pass through unclamped and the payload publishes the direction mix", () => {
  // Counterexample pin: an increased pair (more third-party requests with
  // blocking on) must export its positive signed value, never a clamped zero,
  // and the payload summary must count it as increased.
  const rows = buildCorpusExportRows(
    [
      makeEntry({ id: "20260702-" + "a".repeat(32), domain: "decreased.example", shieldsThirdPartyChange: -77 }),
      makeEntry({ id: "20260706-" + "b".repeat(32), domain: "increased.example", shieldsThirdPartyChange: 264 }),
      makeEntry({ id: "20260706-" + "c".repeat(32), domain: "flat.example", shieldsThirdPartyChange: 0 }),
      makeEntry({
        id: "20260706-" + "d".repeat(32),
        domain: "single.example",
        shieldsThirdPartyChange: null,
        comparisonType: undefined,
        reportType: "single",
        comparisonDecisionMode: null,
        compatibilityFingerprintOrigin: null,
        compatibilityFingerprintMatched: null
      })
    ],
    "https://sitebehavior.org"
  );

  assert.equal(rows[0].shieldsThirdPartyChange, -77);
  assert.equal(rows[1].shieldsThirdPartyChange, 264);
  assert.equal(rows[2].shieldsThirdPartyChange, 0);

  const payload = buildCorpusExportPayload(rows, {
    generatedAt: "2026-07-11T00:00:00.000Z",
    siteCount: 4,
    measuredSampleSize: 4
  });
  assert.deepEqual(payload.shieldsChangeSummary, { pairedReports: 3, decreased: 1, flat: 1, increased: 1 });
  // The note defines the signed semantics and the summary by name.
  assert.match(payload.note, /shields_third_party_change is the SIGNED/);
  assert.match(payload.note, /shieldsChangeSummary/);
  assert.match(payload.note, /not clamped to zero/);

  // The CSV row keeps the sign.
  const csv = corpusExportToCsv(rows);
  const lines = csv.split("\r\n");
  assert.match(lines[1], /,-77,/);
  assert.match(lines[2], /,264,/);
});

test("the Shields mix counts one representative pair per site and publishes the per-cohort split", () => {
  // Every row here is a real paired observation, but the summary is a
  // cross-site statistic: counting a rescan the same payload marks superseded
  // weights the direction mix by how often a site happened to be rescanned,
  // and pooling two cohorts answers with two blocking instruments at once,
  // which every other aggregate in this project refuses to do.
  const r2Cohort = {
    id: "v2-r2:method-r2:node-playwright",
    schemaVersion: 2 as const,
    schemaRevision: 2 as const,
    methodologyVersion: "method-r2",
    methodologyOrigin: "recorded" as const,
    producer: "node-playwright",
    gpc: true,
    ...RECORDED_CATALOG_IDENTITY,
    ...SERVICE_ROLE_IDENTITY
  };
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260625-" + "a".repeat(32),
        domain: "rescanned.example",
        scannedAt: "2026-06-25T00:00:00.000Z",
        shieldsThirdPartyChange: -300
      }),
      makeEntry({
        id: "20260702-" + "b".repeat(32),
        domain: "rescanned.example",
        scannedAt: "2026-07-02T00:00:00.000Z",
        shieldsThirdPartyChange: 0
      }),
      makeEntry({
        id: "20260702-" + "c".repeat(32),
        domain: "steady.example",
        shieldsThirdPartyChange: -12
      }),
      makeEntry({
        id: "20260721-" + "d".repeat(32),
        domain: "rescanned.example",
        scannedAt: "2026-07-21T00:00:00.000Z",
        shieldsThirdPartyChange: 40,
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: r2Cohort,
        producer: "node-playwright"
      })
    ],
    "https://sitebehavior.org"
  );
  const payload = buildCorpusExportPayload(rows, {
    generatedAt: "2026-07-30T00:00:00.000Z",
    siteCount: 2,
    measuredSampleSize: 2
  });

  // Four rows carry a signed change; three of them represent a site.
  assert.equal(rows.filter((row) => row.shieldsThirdPartyChange !== null).length, 4);
  assert.deepEqual(rows[0].corpusExclusionReasons, ["superseded-by-newer-report"]);
  assert.equal(rows[0].shieldsThirdPartyChange, -300, "the superseded row stays published and auditable");
  assert.deepEqual(payload.shieldsChangeSummary, { pairedReports: 3, decreased: 1, flat: 1, increased: 1 });

  // The per-cohort split is the un-pooled form: the legacy cohort measures two
  // sites, the r2 cohort one, and the increase belongs to exactly one of them.
  assert.deepEqual(payload.shieldsChangeCohorts, [
    {
      cohortId: "v1:test-methodology:producer-unrecorded",
      pairedReports: 2,
      decreased: 1,
      flat: 1,
      increased: 0
    },
    { cohortId: "v2-r2:method-r2:node-playwright", pairedReports: 1, decreased: 0, flat: 0, increased: 1 }
  ]);
  assert.match(payload.note, /only the pairs with corpus_inclusion included/);
  assert.match(payload.note, /shieldsChangeCohorts publishes the same mix per corpus_cohort_id/);
});

test("a censored cookie family exports as incomplete evidence, never as a measured zero", () => {
  // A producer can record no cookie evidence at all while its request family
  // stays complete (a PageGraph import does exactly that), so this row's zero
  // is an absence of evidence. Every other surface renders it as not measured;
  // without a cookie completeness column the export was the one place a
  // researcher read it as "this site set no third-party cookies", and the
  // request flags cannot stand in for it because they are still true.
  const rows = buildCorpusExportRows(
    [
      makeEntry({ id: "20260714-" + "a".repeat(32), domain: "measured.example", thirdPartyCookies: 8 }),
      makeEntry({
        id: "20260714-" + "b".repeat(32),
        domain: "censored.example",
        thirdPartyCookies: 0,
        cookieEvidenceComplete: false
      })
    ],
    "https://sitebehavior.org"
  );
  const [measured, censored] = rows;

  assert.equal(measured.cookieEvidenceComplete, true);
  assert.equal(censored.cookieEvidenceComplete, false);
  assert.equal(censored.requestEvidenceComplete, true, "the loss is cookie-only");
  assert.equal(censored.requestCapped, false);
  assert.equal(censored.corpusInclusion, "included", "cookie loss does not disqualify the request measurements");
  assert.match(CORPUS_EXPORT_NOTE, /cookie_evidence_complete is the same completeness flag/);
  assert.match(CORPUS_EXPORT_NOTE, /third_party_cookies is not a measurement/);

  const [headerLine, ...dataLines] = corpusExportToCsv(rows).trimEnd().split("\r\n");
  const header = headerLine.split(",");
  const cellOf = (id: string, column: string): string => {
    const cells = dataLines.map(splitCsvLine).find((row) => row[header.indexOf("id")] === id);
    assert.ok(cells, `no exported row for ${id}`);
    return cells[header.indexOf(column)];
  };

  assert.notEqual(header.indexOf("cookie_evidence_complete"), -1, "the CSV must carry the cookie flag too");
  assert.equal(cellOf(measured.id, "cookie_evidence_complete"), "true");
  assert.equal(cellOf(measured.id, "third_party_cookies"), "8");
  assert.equal(cellOf(censored.id, "cookie_evidence_complete"), "false");
  assert.equal(cellOf(censored.id, "third_party_cookies"), "0");
});

test("rows carry the schema generation so researchers can filter by wire version", () => {
  const rows = buildCorpusExportRows([makeEntry({ id: "20260702-" + "a".repeat(32) })], "https://sitebehavior.org");
  assert.equal(rows[0].schemaVersion, 1);
  assert.equal(rows[0].schemaRevision, null);
  assert.equal(rows[0].schemaOrigin, "legacy-derived");
  assert.equal(rows[0].limited, true);
  assert.match(CORPUS_EXPORT_NOTE, /schema_version/);
  assert.match(CORPUS_EXPORT_NOTE, /legacy-derived/);
  assert.match(CORPUS_EXPORT_NOTE, /corpus_cohort_id/);
});

test("rows export provenance and auditable cohort inclusion without fingerprint digests", () => {
  const cohort = {
    id: "v2-r2:method-r2:node-playwright",
    schemaVersion: 2 as const,
    schemaRevision: 2 as const,
    methodologyVersion: "method-r2",
    methodologyOrigin: "recorded" as const,
    producer: "node-playwright",
    gpc: true,
    ...RECORDED_CATALOG_IDENTITY,
    ...SERVICE_ROLE_IDENTITY
  };
  const rows = buildCorpusExportRows(
    [
      makeEntry({
        id: "20260701-" + "1".repeat(32),
        domain: "same.example",
        scannedAt: "2026-07-02T00:00:00.000Z",
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: cohort,
        producer: "node-playwright",
        acquisition: "ci-workflow",
        buildCommit: "c".repeat(40),
        browserName: "chromium",
        browserVersion: "140.0.0.0",
        egressLabel: "controlled-egress",
        egressRegion: "iad"
      }),
      makeEntry({
        id: "20260702-" + "2".repeat(32),
        domain: "same.example",
        scannedAt: "2026-07-02T00:00:00.000Z",
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: cohort,
        producer: "node-playwright",
        acquisition: "ci-workflow",
        buildCommit: "d".repeat(40),
        browserName: "chromium",
        browserVersion: "140.0.0.0",
        egressLabel: "controlled-egress",
        egressRegion: "iad"
      }),
      makeEntry({
        id: "20260703-" + "3".repeat(32),
        domain: "failed.example",
        status: 403,
        runOutcome: "failed",
        schemaVersion: 2,
        schemaRevision: 2,
        schemaOrigin: "v2",
        limited: false,
        corpusCohort: cohort,
        producer: "node-playwright"
      })
    ],
    "https://sitebehavior.org"
  );

  assert.equal(rows[0].corpusInclusion, "excluded");
  assert.deepEqual(rows[0].corpusExclusionReasons, ["superseded-by-newer-report"]);
  assert.equal(rows[1].corpusInclusion, "included");
  assert.ok(rows[1].id.localeCompare(rows[0].id) > 0, "equal timestamps use the shared report-id tie-break");
  assert.equal(rows[1].corpusCohortDenominator, 1);
  assert.equal(rows[1].methodologyVersion, "method-r2");
  assert.equal(rows[1].trackerCatalogDigest, RECORDED_CATALOG_IDENTITY.trackerCatalogDigest);
  assert.equal(rows[1].trackerCatalogOrigin, "recorded");
  assert.equal(rows[1].serviceRoleTaxonomyVersion, SERVICE_ROLE_TAXONOMY_VERSION);
  assert.equal(rows[1].serviceRoleTaxonomyDigest, SERVICE_ROLE_TAXONOMY_DIGEST);
  assert.equal(rows[1].metricContractVersion, METRIC_CONTRACT_VERSION);
  assert.equal(rows[1].metricContractDigest, METRIC_CONTRACT_DIGEST);
  assert.equal(rows[1].acquisition, "ci-workflow");
  assert.equal(rows[1].buildCommit, "d".repeat(40));
  assert.equal(rows[1].browserName, "chromium");
  assert.equal(rows[1].egressRegion, "iad");
  assert.deepEqual(rows[2].corpusExclusionReasons, ["run-failed", "http-error-status"]);
  for (const row of rows as unknown as Record<string, unknown>[]) {
    assert.equal("baselineMeasurementEnvironmentFingerprint" in row, false);
    assert.equal("variantMeasurementEnvironmentFingerprint" in row, false);
  }
});

test("the CSV header and the row projection stay bound to the same columns", () => {
  // CSV_HEADER and corpusExportToCsv's positional row are two independent
  // order-sensitive lists with nothing binding them, so an insertion in one
  // silently shifts every later column of the other. Parse the output back
  // through its own header instead of pinning one long literal.
  const complete = makeEntry({
    id: "20260714-" + "a".repeat(32),
    capped: false,
    requestEvidenceComplete: true
  });
  const truncated = makeEntry({
    id: "20260714-" + "b".repeat(32),
    capped: true,
    requestEvidenceComplete: false
  });
  // A cohort keyed on its detector registry, beside ones whose key leaves it
  // to the methodology.
  const epochKeyed = makeEntry({ id: "20260714-" + "c".repeat(32) });
  epochKeyed.corpusCohort = {
    ...epochKeyed.corpusCohort,
    detectorRegistryVersion: "node-detectors-v23",
    detectorRegistryDigest: "e".repeat(64)
  };
  const csv = corpusExportToCsv(buildCorpusExportRows([complete, truncated, epochKeyed], "https://sitebehavior.org"));
  const [headerLine, ...dataLines] = csv.trimEnd().split("\r\n");
  const header = headerLine.split(",");

  for (const line of dataLines) {
    const cells = splitCsvLine(line);
    assert.equal(
      cells.length,
      header.length,
      `row has ${cells.length} cells for ${header.length} headers; the two lists have drifted`
    );
  }

  const byId = new Map(
    dataLines.map((line) => {
      const cells = splitCsvLine(line);
      return [cells[header.indexOf("id")], cells] as const;
    })
  );
  const cellOf = (id: string, column: string): string => {
    const cells = byId.get(id);
    assert.ok(cells, `no exported row for ${id}`);
    const index = header.indexOf(column);
    assert.notEqual(index, -1, `no ${column} column`);
    return cells[index];
  };

  // The two evidence-completeness columns the export's own note tells
  // researchers to filter on had no cell-level assertion at all.
  assert.equal(cellOf(complete.id, "request_capped"), "false");
  assert.equal(cellOf(complete.id, "request_evidence_complete"), "true");
  assert.equal(cellOf(truncated.id, "request_capped"), "true");
  assert.equal(cellOf(truncated.id, "request_evidence_complete"), "false");
  assert.equal(cellOf(truncated.id, "corpus_inclusion"), "excluded");
  assert.match(cellOf(truncated.id, "corpus_exclusion_reasons"), /request-evidence-incomplete/);
  assert.equal(cellOf(complete.id, "corpus_export_schema_version"), String(CORPUS_EXPORT_SCHEMA_VERSION));
  assert.equal(cellOf(complete.id, "metric_contract_version"), METRIC_CONTRACT_VERSION);
  assert.equal(cellOf(complete.id, "metric_contract_digest"), METRIC_CONTRACT_DIGEST);
  assert.deepEqual([cellOf(complete.id, "detector_registry_version"), cellOf(complete.id, "detector_registry_digest")], ["", ""]);
  assert.deepEqual(
    [cellOf(epochKeyed.id, "detector_registry_version"), cellOf(epochKeyed.id, "detector_registry_digest")],
    ["node-detectors-v23", "e".repeat(64)]
  );
  assert.equal(cellOf(complete.id, "catalogued_service_requests"), "55");
  assert.equal(cellOf(complete.id, "tracking_service_requests"), "40");
  assert.equal(
    cellOf(complete.id, "tracker_requests"),
    cellOf(complete.id, "tracking_service_requests"),
    "deprecated alias stays exact throughout export schema 1.x"
  );
});

/** Minimal RFC 4180 field splitter for one already-complete record. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character !== '"') {
        field += character;
      } else if (line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
      }
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === ",") {
      cells.push(field);
      field = "";
    } else field += character;
  }
  cells.push(field);
  return cells;
}

test("the export explains generalized parent sites and capped cookie readings", () => {
  assert.match(CORPUS_EXPORT_NOTE, /generalized-lead-host, domain names the parent site/);
  assert.match(CORPUS_EXPORT_NOTE, /On v2 rows, cookie_evidence_complete describes the cookie reading alone/);
  assert.match(CORPUS_EXPORT_NOTE, /Capped v1 visits always mark this flag false/);
});

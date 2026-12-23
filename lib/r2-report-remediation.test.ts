import assert from "node:assert/strict";
import { test } from "node:test";
import { publicReportDigest } from "./canonical-json";
import { readManagedReport } from "./managed-report-reader";
import {
  historicalR2MaxAgeDays,
  planR2RemediationInventory,
  planR2ReportRemediation,
  r2ReportRetentionSource
} from "./r2-report-remediation";
import { REDACTION_VERSION, redactHostnameV2 } from "./redaction-v2";
import { REDACTION_TRANSITION_AUDIT_VERSION } from "./redaction-transition-audit";
import { buildProvenanceEntry } from "./redaction-provenance";
import { buildReportShare } from "./report-locator";
import {
  MIGRATABLE_REDACTION_V3_NORMALIZATIONS,
  REDACTION_V3_TO_V4_NORMALIZATION_SUFFIX,
  SUPERSEDED_R2_NORMALIZATIONS
} from "./scan-report-v2-normalization";
import { buildFingerprints } from "./scan-report-v2-fingerprints";
import { makePublicSingleReportV2, makeScanReportV1 } from "./scan-report-v2-fixtures";
import {
  makePublicSingleReportV2R2,
  makeSupportingPairInterventionReportV2R2
} from "./scan-report-v2-r2-fixtures";
import {
  MIGRATABLE_REDACTION_VERSION,
  r2ReportRuns,
  redactPublicScanReportV2R2
} from "./scan-report-v2-r2-remediation";
import {
  HISTORICAL_NODE_R2_V3_ADBLOCK_ENGINE_VERSION,
  HISTORICAL_NODE_R2_V3_ADBLOCK_IDENTITY,
  HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_DIGEST,
  HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_VERSION,
  HISTORICAL_NODE_R2_V3_DETECTOR_VERSIONS,
  HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
  HISTORICAL_NODE_R2_V3_TRACKER_CATALOG,
  NODE_R2_PRODUCER_TUPLES
} from "./scan-report-v2-r2-producer-contract";
import type { ScanRunV2R2 } from "./scan-report-v2-r2";

const REPORT_ID = `20260712-${"a".repeat(32)}`;
const OTHER_ID = `20260712-${"b".repeat(32)}`;
const CLOCK = {
  createdAt: "2026-07-12T10:00:00.000Z",
  expiresAt: "2026-07-19T10:00:00.000Z"
};
const WRITTEN_AT = "2026-07-12T20:00:00.000Z";
const METADATA_SOURCE = { kind: "metadata" as const, retention: CLOCK };

test("historical max age defaults only when omitted and rejects explicit invalid values", () => {
  assert.equal(historicalR2MaxAgeDays(undefined), 7);
  assert.equal(historicalR2MaxAgeDays(""), 7);
  assert.equal(historicalR2MaxAgeDays("30"), 30);
  assert.throws(() => historicalR2MaxAgeDays("not-a-number"), /positive number/);
  assert.throws(() => historicalR2MaxAgeDays("0"), /positive number/);
});

function legacyWire() {
  const report = makeScanReportV1();
  report.share = buildReportShare(REPORT_ID);
  if (report.reportType === "comparison") throw new Error("expected single fixture");
  report.conditions.requestedUrl = "https://example.com/account/alice?token=secret";
  report.conditions.finalUrl = report.conditions.requestedUrl;
  return JSON.stringify(report);
}

test("inventory pairs managed objects and blocks dangling or unknown keys", () => {
  const reportKey = `reports/${REPORT_ID}.json`;
  const otherSidecar = `reports/${OTHER_ID}.json.provenance.json`;
  assert.deepEqual(
    planR2RemediationInventory([
      `${reportKey}.provenance.json`,
      reportKey,
      otherSidecar,
      "reports/not-a-managed-object.json"
    ]),
    {
      reports: [{ reportId: REPORT_ID, reportKey, sidecarKey: `${reportKey}.provenance.json`, sidecarExists: true }],
      issues: [
        { key: otherSidecar, issue: "dangling-sidecar" },
        { key: "reports/not-a-managed-object.json", issue: "unrecognized-object" }
      ]
    }
  );
});

test("R2 planning rejects nested duplicate report and sidecar keys before digesting", () => {
  const duplicateReport = legacyWire().replace(
    /"pageTitle":"[^"]*"/,
    '"pageTitle":"Alice private account token","pageTitle":""'
  );
  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: duplicateReport,
      sidecarContents: null,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    { ok: false, reportId: REPORT_ID, issue: "invalid-report-json" }
  );

  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: legacyWire(),
      sidecarContents: '{"ignored":{"secret":"Alice","secret":""}}',
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    { ok: false, reportId: REPORT_ID, issue: "invalid-sidecar-json" }
  );
});

test("R2 planning rejects BOM-prefixed report and sidecar wires", () => {
  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: `\uFEFF${legacyWire()}`,
      sidecarContents: null,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    { ok: false, reportId: REPORT_ID, issue: "invalid-report-json" }
  );

  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: legacyWire(),
      sidecarContents: "\uFEFF{}",
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    { ok: false, reportId: REPORT_ID, issue: "invalid-sidecar-json" }
  );
});

test("legacy live shares plan a fixed-point v3 report and matching managed sidecar", () => {
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: legacyWire(),
    sidecarContents: null,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(plan.ok, true);
  if (!plan.ok || plan.action !== "rewrite") throw new Error("expected rewrite plan");
  assert.equal(plan.reportChanged, true);
  assert.equal(plan.reportWriteRequired, true);
  assert.equal(plan.retentionOrigin, "metadata");
  assert.deepEqual(plan.retention, CLOCK);

  const managed = readManagedReport({
    reportId: REPORT_ID,
    reportContents: plan.reportWire,
    sidecarContents: plan.sidecarWire,
    retention: CLOCK
  });
  assert.equal(managed.ok, true);

  const fixedPoint = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: plan.reportWire,
    sidecarContents: plan.sidecarWire,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(fixedPoint.ok, true);
  if (!fixedPoint.ok) throw new Error("expected fixed point");
  assert.equal(fixedPoint.action, "current");
  assert.deepEqual(fixedPoint.retention, CLOCK);

  const sidecarOnly = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: plan.reportWire,
    sidecarContents: null,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(sidecarOnly.ok, true);
  if (!sidecarOnly.ok || sidecarOnly.action !== "rewrite") throw new Error("expected sidecar-only rewrite plan");
  assert.equal(sidecarOnly.reportChanged, false);
  assert.equal(sidecarOnly.reportWriteRequired, false);
  assert.equal(sidecarOnly.digestMismatch, false);
  const mismatch = planR2ReportRemediation({
    reportId: REPORT_ID, reportContents: plan.reportWire,
    sidecarContents: JSON.stringify({ ...JSON.parse(plan.sidecarWire), publicDigest: "0".repeat(64) }),
    retentionSource: METADATA_SOURCE, writtenAt: WRITTEN_AT, now: WRITTEN_AT
  });
  assert.ok(mismatch.ok && mismatch.action === "rewrite" && mismatch.digestMismatch);
});

test("missing, partial, conflicting, and malformed retention metadata remain fail-closed", () => {
  const base = {
    reportId: REPORT_ID,
    reportContents: legacyWire(),
    sidecarContents: null,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  };
  assert.deepEqual(planR2ReportRemediation({
    ...base,
    retentionSource: r2ReportRetentionSource(undefined, null, 7)
  }), {
    ok: false,
    reportId: REPORT_ID,
    issue: "missing-retention-metadata",
    detail: "missing R2 upload clock"
  });
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      retentionSource: r2ReportRetentionSource(
        { "created-at": CLOCK.createdAt, "expires-at": "not-a-timestamp" },
        CLOCK.createdAt,
        7
      )
    }),
    { ok: false, reportId: REPORT_ID, issue: "malformed-retention-metadata" }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      retentionSource: r2ReportRetentionSource({ "created-at": CLOCK.createdAt }, CLOCK.createdAt, 7)
    }),
    { ok: false, reportId: REPORT_ID, issue: "malformed-retention-metadata" }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      retentionSource: r2ReportRetentionSource(
        { "created-at": CLOCK.createdAt, createdAt: "2026-07-12T11:00:00.000Z", "expires-at": CLOCK.expiresAt },
        CLOCK.createdAt,
        7
      )
    }),
    { ok: false, reportId: REPORT_ID, issue: "malformed-retention-metadata" }
  );
});

test("metadata-free legacy shares derive the exact historical seven-day clock from R2 uploaded", () => {
  const uploadedAt = "2026-07-10T03:04:05.678Z";
  const retention = {
    createdAt: uploadedAt,
    expiresAt: "2026-07-17T03:04:05.678Z"
  };
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: legacyWire(),
    sidecarContents: null,
    retentionSource: r2ReportRetentionSource({ owner: "scanner" }, uploadedAt, 7),
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(plan.ok, true);
  if (!plan.ok || plan.action !== "rewrite") throw new Error("expected legacy rewrite plan");
  assert.equal(plan.retentionOrigin, "legacy-uploaded");
  assert.deepEqual(plan.retention, retention);
  assert.equal(plan.reportWriteRequired, true);

  assert.equal(
    readManagedReport({
      reportId: REPORT_ID,
      reportContents: plan.reportWire,
      sidecarContents: plan.sidecarWire,
      retention
    }).ok,
    true
  );

  const fixedPoint = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: plan.reportWire,
    sidecarContents: plan.sidecarWire,
    retentionSource: { kind: "metadata", retention: plan.retention },
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(fixedPoint.ok, true);
  if (!fixedPoint.ok || fixedPoint.action === "expired") throw new Error("expected migrated fixed point");
  assert.equal(fixedPoint.action, "current");
  assert.equal(fixedPoint.reportWriteRequired, false);
});

test("legacy derivation honors the configured historical lifetime instead of restarting at apply", () => {
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: legacyWire(),
    sidecarContents: null,
    retentionSource: r2ReportRetentionSource(undefined, "2026-07-10T03:04:05.678Z", 2.5),
    writtenAt: WRITTEN_AT,
    now: "2026-07-11T20:00:00.000Z"
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) throw new Error("expected configured legacy clock");
  assert.deepEqual(plan.retention, {
    createdAt: "2026-07-10T03:04:05.678Z",
    expiresAt: "2026-07-12T15:04:05.678Z"
  });
});

test("legacy clocks reject sidecars, future uploads, and invalid historical lifetimes as ambiguous", () => {
  const base = {
    reportId: REPORT_ID,
    reportContents: legacyWire(),
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  };
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      sidecarContents: "{}",
      retentionSource: r2ReportRetentionSource(undefined, CLOCK.createdAt, 7)
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "ambiguous-legacy-retention",
      detail: "metadata-free object already has a sidecar"
    }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      sidecarContents: null,
      retentionSource: r2ReportRetentionSource(undefined, "2026-07-13T00:00:00.000Z", 7)
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "ambiguous-legacy-retention",
      detail: "R2 upload clock is after the operator clock"
    }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      sidecarContents: null,
      retentionSource: r2ReportRetentionSource(undefined, "not-a-timestamp", 7)
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "malformed-retention-metadata",
      detail: "invalid R2 upload clock"
    }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      sidecarContents: null,
      retentionSource: r2ReportRetentionSource(undefined, CLOCK.createdAt, 0)
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "malformed-retention-metadata",
      detail: "invalid historical max age"
    }
  );
  assert.deepEqual(
    planR2ReportRemediation({
      ...base,
      sidecarContents: null,
      retentionSource: r2ReportRetentionSource(undefined, CLOCK.createdAt, Number.MAX_VALUE)
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "malformed-retention-metadata",
      detail: "historical max age overflows"
    }
  );
});

test("expired objects are reported without generating replacement wires or extending clocks", () => {
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: "not even parsed for an expired object",
    sidecarContents: null,
    retentionSource: METADATA_SOURCE,
    writtenAt: "2026-07-20T00:00:00.000Z",
    now: "2026-07-20T00:00:00.000Z"
  });
  assert.deepEqual(plan, {
    ok: true,
    reportId: REPORT_ID,
    action: "expired",
    retentionOrigin: "metadata",
    retention: CLOCK
  });
  assert.equal("reportWire" in plan, false);
  assert.equal("sidecarWire" in plan, false);
});

test("expired metadata-free legacy objects are classified from uploaded without parsing or rewriting", () => {
  const uploadedAt = "2026-07-01T10:00:00.000Z";
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: "invalid bytes are irrelevant after trustworthy expiry",
    sidecarContents: null,
    retentionSource: r2ReportRetentionSource(undefined, uploadedAt, 7),
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.deepEqual(plan, {
    ok: true,
    reportId: REPORT_ID,
    action: "expired",
    retentionOrigin: "legacy-uploaded",
    retention: { createdAt: uploadedAt, expiresAt: "2026-07-08T10:00:00.000Z" }
  });
  assert.equal("reportWire" in plan, false);
  assert.equal("sidecarWire" in plan, false);
});

test("foreign embedded share identity blocks the whole-object rewrite", () => {
  const report = makeScanReportV1();
  report.share = buildReportShare(OTHER_ID);
  const plan = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: JSON.stringify(report),
    sidecarContents: null,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.deepEqual(plan, { ok: false, reportId: REPORT_ID, issue: "report-identity-changed" });
});

test("v2/r1 stays unsupported while an exactly attested r2/v3 report migrates to v4", () => {
  const r1 = makePublicSingleReportV2();
  r1.share = buildReportShare(REPORT_ID);
  const rejected = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: JSON.stringify(r1),
    sidecarContents: null,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.deepEqual(rejected, {
    ok: false,
    reportId: REPORT_ID,
    issue: "unsupported-report-schema",
    detail: "only schema-r2 has a reviewed migration"
  });

  const source = legacyV3R2Report();
  const sourceSidecar = buildProvenanceEntry({
    reportId: REPORT_ID,
    publicReport: source,
    writtenAt: WRITTEN_AT,
    createdAt: CLOCK.createdAt,
    expiresAt: CLOCK.expiresAt,
    redactionVersion: MIGRATABLE_REDACTION_VERSION
  });
  const migrated = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: JSON.stringify(source),
    sidecarContents: JSON.stringify(sourceSidecar),
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(migrated.ok, true);
  if (!migrated.ok || migrated.action !== "rewrite") throw new Error("expected r2/v3 migration");
  assert.equal(migrated.reportChanged, true);
  assert.deepEqual(migrated.retention, CLOCK);
  assert.deepEqual(migrated.transitionAudit, {
    version: REDACTION_TRANSITION_AUDIT_VERSION,
    pageTitlesWithheld: 1,
    explicitPortFieldsRemoved: 2,
    ipLiteralFieldsRejected: 0,
    privateSuffixTenantLabelsGeneralized: 0,
    policyQuoteIdentifierSpansScrubbed: 0,
    policyClaimsMadeUncheckable: 0
  });

  const output = JSON.parse(migrated.reportWire) as ReturnType<typeof legacyV3R2Report>;
  assert.equal(output.run.privacy.redactionVersion, REDACTION_VERSION);
  assert.equal(output.run.summary.pageTitle, "");
  assert.equal(output.run.subject.requested.origin, "https://example.com");
  assert.equal(
    output.run.toolchain.normalizationVersion,
    `${legacyNodeNormalization()}+${REDACTION_V3_TO_V4_NORMALIZATION_SUFFIX}`
  );
  assert.equal(
    readManagedReport({
      reportId: REPORT_ID,
      reportContents: migrated.reportWire,
      sidecarContents: migrated.sidecarWire,
      retention: CLOCK
    }).ok,
    true
  );

  const fixedPoint = planR2ReportRemediation({
    reportId: REPORT_ID,
    reportContents: migrated.reportWire,
    sidecarContents: migrated.sidecarWire,
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  });
  assert.equal(fixedPoint.ok, true);
  if (!fixedPoint.ok) throw new Error("expected migrated fixed point");
  assert.equal(fixedPoint.action, "current");
  assert.deepEqual(fixedPoint.transitionAudit, {
    version: REDACTION_TRANSITION_AUDIT_VERSION,
    pageTitlesWithheld: 0,
    explicitPortFieldsRemoved: 0,
    ipLiteralFieldsRejected: 0,
    privateSuffixTenantLabelsGeneralized: 0,
    policyQuoteIdentifierSpansScrubbed: 0,
    policyClaimsMadeUncheckable: 0
  });
});

test("r2/v3 migration rejects missing, mismatched, and contradictory provenance", () => {
  const source = legacyV3R2Report();
  const validSidecar = buildProvenanceEntry({
    reportId: REPORT_ID,
    publicReport: source,
    writtenAt: WRITTEN_AT,
    createdAt: CLOCK.createdAt,
    expiresAt: CLOCK.expiresAt,
    redactionVersion: MIGRATABLE_REDACTION_VERSION
  });
  const base = {
    reportId: REPORT_ID,
    reportContents: JSON.stringify(source),
    retentionSource: METADATA_SOURCE,
    writtenAt: WRITTEN_AT,
    now: WRITTEN_AT
  };

  for (const [sidecarContents, detail] of [
    [null, "v3 report has no provenance sidecar"],
    [JSON.stringify({ ...validSidecar, publicDigest: "0".repeat(64) }), "v3 sidecar digest mismatch"],
    [
      JSON.stringify({ ...validSidecar, createdAt: "2026-07-12T09:00:00.000Z" }),
      "v3 sidecar retention clock mismatch"
    ]
  ] as const) {
    assert.deepEqual(planR2ReportRemediation({ ...base, sidecarContents }), {
      ok: false,
      reportId: REPORT_ID,
      issue: "ambiguous-v3-provenance",
      detail
    });
  }
});

test("r2/v3 migration rejects mixed embedded redaction versions", () => {
  const source = makeSupportingPairInterventionReportV2R2();
  for (const run of r2ReportRuns(source)) {
    markHistoricalNodeV3(run);
    run.fingerprints = buildFingerprints({
      conditions: run.conditions,
      provenance: run.provenance,
      toolchain: run.toolchain,
      detectors: run.detectors
    });
  }
  r2ReportRuns(source)[0].privacy.redactionVersion = REDACTION_VERSION;
  source.share = buildReportShare(REPORT_ID);
  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: JSON.stringify(source),
      sidecarContents: null,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    {
      ok: false,
      reportId: REPORT_ID,
      issue: "ambiguous-v3-provenance",
      detail: "mixed-redaction-versions"
    }
  );
});

test("the R2 planner rejects a schema-r2 identity bound to another share", () => {
  const source = legacyV3R2Report();
  source.share = buildReportShare(OTHER_ID);
  const sidecar = buildProvenanceEntry({
    reportId: REPORT_ID,
    publicReport: source,
    writtenAt: WRITTEN_AT,
    createdAt: CLOCK.createdAt,
    expiresAt: CLOCK.expiresAt,
    redactionVersion: MIGRATABLE_REDACTION_VERSION
  });
  assert.deepEqual(
    planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents: JSON.stringify(source),
      sidecarContents: JSON.stringify(sidecar),
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    }),
    { ok: false, reportId: REPORT_ID, issue: "report-identity-changed" }
  );
});

function legacyNodeNormalization(): string {
  const [identity] = MIGRATABLE_REDACTION_V3_NORMALIZATIONS["node-playwright"];
  if (!identity) throw new Error("missing reviewed v3 fixture identity");
  return identity;
}

function markHistoricalNodeV3(run: ScanRunV2R2): void {
  run.privacy.redactionVersion = MIGRATABLE_REDACTION_VERSION;
  run.toolchain.normalizationVersion = legacyNodeNormalization();
  run.provenance.methodologyVersion = HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION;
  run.provenance.detectorRegistry = {
    version: HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_VERSION,
    digest: HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_DIGEST
  };
  run.toolchain.trackerCatalog = { ...HISTORICAL_NODE_R2_V3_TRACKER_CATALOG };
  for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
    run.detectors[id] = { ...run.detectors[id], version: HISTORICAL_NODE_R2_V3_DETECTOR_VERSIONS[id] };
  }
  if (run.toolchain.adblock !== null) {
    run.toolchain.adblock = {
      ...HISTORICAL_NODE_R2_V3_ADBLOCK_IDENTITY,
      engineVersion: HISTORICAL_NODE_R2_V3_ADBLOCK_ENGINE_VERSION
    };
  }
}

function legacyV3R2Report() {
  const report = makePublicSingleReportV2R2();
  report.share = buildReportShare(REPORT_ID);
  markHistoricalNodeV3(report.run);
  report.run.summary.pageTitle = "Private account for Alice";
  report.run.subject.requested.origin = "https://example.com:8443";
  report.run.subject.observed.origin = "https://example.com:8443";
  report.run.fingerprints = buildFingerprints({
    conditions: report.run.conditions,
    provenance: report.run.provenance,
    toolchain: report.run.toolchain,
    detectors: report.run.detectors
  });
  // Make accidental mutation by the pure planner visible in the test fixture.
  const before = publicReportDigest(report);
  const clone = structuredClone(report);
  assert.equal(publicReportDigest(report), before);
  return clone;
}

test("the planner and reader refuse a stored report holding a host the tldts@7.4.13 refresh moved", () => {
  // The 2026-09 toolchain epoch keeps accepting the tldts@7.4.10 identity, but
  // the managed reader re-sanitizes every stored v4 report with the current
  // engine. These are the exact bytes the 7.4.10 engine published for hosts in
  // the failing categories of changed zone (see the
  // SUPERSEDED_R2_NORMALIZATIONS entry). Under 7.4.13 none is a fixed point,
  // so the remediation Worker's dry run (which runs this planner) must count
  // each as an issue, and the reader must refuse it rather than serve bytes
  // the current sanitizer would change. The controls stay readable.
  const retired = SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].find((normalization) =>
    normalization.includes(
      "public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+"
    )
  );
  assert.notEqual(retired, undefined);
  const tuple = NODE_R2_PRODUCER_TUPLES.find(
    (candidate) => candidate.normalizationVersion === retired && candidate.adblockIdentity === null
  );
  assert.notEqual(tuple, undefined);

  function storedWith(substitute: (run: ScanRunV2R2) => void) {
    const report = makePublicSingleReportV2R2();
    const run = report.run;
    run.privacy.redactionVersion = REDACTION_VERSION;
    run.toolchain.normalizationVersion = retired!;
    run.provenance.methodologyVersion = tuple!.methodologyVersion;
    run.provenance.detectorRegistry = { ...tuple!.detectorRegistry };
    run.toolchain.trackerCatalog = { ...tuple!.trackerCatalog };
    run.toolchain.adblock = null;
    for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
      run.detectors[id] = { ...run.detectors[id], version: tuple!.detectorVersions[id] };
    }
    run.evidence.requests.push({
      id: 2,
      url: "https://cdn.tracker-example.com/app.js",
      domain: "cdn.tracker-example.com",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      tracker: null,
      startedAtMs: 20,
      phaseId: 0
    });
    run.fingerprints = buildFingerprints({
      conditions: run.conditions,
      provenance: run.provenance,
      toolchain: run.toolchain,
      detectors: run.detectors
    });
    // Sanitize under the current engine first, then substitute the bytes the
    // 7.4.10 engine published, so the substituted field is the only difference.
    const stored = redactPublicScanReportV2R2(report);
    if (stored.reportType !== "single") throw new Error("fixture invariant");
    substitute(stored.run);
    const sidecar = buildProvenanceEntry({
      reportId: REPORT_ID,
      publicReport: stored,
      writtenAt: CLOCK.createdAt,
      createdAt: CLOCK.createdAt,
      expiresAt: CLOCK.expiresAt
    });
    return { reportContents: JSON.stringify(stored), sidecarContents: JSON.stringify(sidecar) };
  }

  for (const [domain, readable] of [
    // A direct child of a wildcard-added zone is now a suffix.
    ["{label}.eth.limo", false],
    ["{label}.cursorusercontent.com", false],
    // adaptable.app is no longer a suffix, so its label is generalized.
    ["myapp.adaptable.app", false],
    // An exact host that was a registrable domain and is now a suffix.
    ["cloud.run", false],
    ["eastus-01.azurewebsites.net", false],
    // Controls: as REQUEST hosts, deeper and allowlisted hosts in the same
    // zones are unchanged, including an app host below an added Azure region
    // rule. A stored registrable domain for the same host can still fail
    // (subject rows below).
    ["{label}.{label}.eth.limo", true],
    ["api.cloud.run", true],
    ["api.adaptable.app", true],
    ["{label}.eastus-01.azurewebsites.net", true],
    ["cdn.tracker-example.com", true]
  ] as const) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      const request = run.evidence.requests.find((entry) => entry.id === 2);
      if (!request) throw new Error("fixture invariant");
      request.url = `https://${domain}/{seg}`;
      request.domain = domain;
    });
    assertStoredOutcome(domain, reportContents, sidecarContents, readable);
  }

  // A registrable domain the report STORES is recomputed on read too: the
  // scanned site's subject keys. A site below an exact added rule keeps a
  // fixed-point host string ("{label}.eastus-01.azurewebsites.net") but the
  // registrable domain 7.4.10 stored for it is now a suffix, so the report
  // fails even though the same host as a request host (above) stays readable.
  // The sanitizer throws unsafe-subject-identity: the reader reports that as
  // redaction-not-idempotent and the planner as unsupported-report-schema.
  for (const [origin, registrableDomain, readable] of [
    ["https://{label}.eastus-01.azurewebsites.net", "eastus-01.azurewebsites.net", false],
    ["https://{label}.cloud.run", "cloud.run", false],
    // Control: substituting an unchanged site through the same path reads.
    ["https://{label}.contoso-apps.com", "contoso-apps.com", true]
  ] as const) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      run.subject.requested = { ...run.subject.requested, origin, registrableDomain };
      run.subject.observed = { ...run.subject.observed, origin, registrableDomain };
    });
    assertStoredOutcome(`subject ${registrableDomain}`, reportContents, sidecarContents, readable, {
      issue: "unsupported-report-schema",
      detail: "unsafe-subject-identity"
    });
  }

  function assertStoredOutcome(
    label: string,
    reportContents: string,
    sidecarContents: string,
    readable: boolean,
    planRefusal: { issue: string; detail?: string } = { issue: "redaction-not-idempotent" }
  ) {
    const read = readManagedReport({ reportId: REPORT_ID, reportContents, sidecarContents, retention: CLOCK });
    const plan = planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents,
      sidecarContents,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    });
    if (readable) {
      assert.equal(read.ok, true, label);
      assert.equal(plan.ok && plan.action, "current", label);
    } else {
      assert.deepEqual(read.ok ? "ok" : read.reason, "redaction-not-idempotent", label);
      assert.deepEqual(
        plan.ok ? plan.action : { issue: plan.issue, ...(plan.detail ? { detail: plan.detail } : {}) },
        planRefusal,
        label
      );
    }
  }
});

test("the planner and reader refuse a stored report holding a host the tldts@7.4.16 refresh moved", () => {
  // The 2026-10 toolchain epoch keeps accepting the tldts@7.4.13 identity, but
  // the managed reader re-sanitizes every stored v4 report with the current
  // engine. These are the exact bytes the 7.4.13 engine published for hosts in
  // the failing categories of changed zone (see the
  // SUPERSEDED_R2_NORMALIZATIONS entry). Under 7.4.16 none is a fixed point,
  // so the remediation Worker's dry run (which runs this planner) must count
  // each as an issue, and the reader must refuse it rather than serve bytes
  // the current sanitizer would change. The controls stay readable.
  const retired = SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].find((normalization) =>
    normalization.includes(
      "public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+"
    )
  );
  assert.notEqual(retired, undefined);
  const tuple = NODE_R2_PRODUCER_TUPLES.find(
    (candidate) => candidate.normalizationVersion === retired && candidate.adblockIdentity === null
  );
  assert.equal(tuple?.id, "node-v16-detectors-v12-active-no-adblock");

  function storedWith(
    substitute: (run: ScanRunV2R2) => void,
    options: { producer?: (typeof NODE_R2_PRODUCER_TUPLES)[number]; raw?: (run: ScanRunV2R2) => void } = {}
  ) {
    const producer = options.producer ?? tuple!;
    const report = makePublicSingleReportV2R2();
    const run = report.run;
    run.privacy.redactionVersion = REDACTION_VERSION;
    run.toolchain.normalizationVersion = retired!;
    run.provenance.methodologyVersion = producer.methodologyVersion;
    run.provenance.detectorRegistry = { ...producer.detectorRegistry };
    run.toolchain.trackerCatalog = { ...producer.trackerCatalog };
    run.toolchain.adblock = producer.adblockIdentity === null ? null : { ...producer.adblockIdentity };
    for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
      run.detectors[id] = { ...run.detectors[id], version: producer.detectorVersions[id] };
    }
    run.evidence.requests.push({
      id: 2,
      url: "https://cdn.tracker-example.com/app.js",
      domain: "cdn.tracker-example.com",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      tracker: null,
      startedAtMs: 20,
      phaseId: 0
    });
    // A row's raw evidence in producer shape, sanitized under the current
    // engine below with everything else.
    options.raw?.(run);
    run.fingerprints = buildFingerprints({
      conditions: run.conditions,
      provenance: run.provenance,
      toolchain: run.toolchain,
      detectors: run.detectors
    });
    // Sanitize under the current engine first, then substitute the bytes the
    // 7.4.13 engine published, so the substituted field is the only difference.
    const stored = redactPublicScanReportV2R2(report);
    if (stored.reportType !== "single") throw new Error("fixture invariant");
    substitute(stored.run);
    const sidecar = buildProvenanceEntry({
      reportId: REPORT_ID,
      publicReport: stored,
      writtenAt: CLOCK.createdAt,
      createdAt: CLOCK.createdAt,
      expiresAt: CLOCK.expiresAt
    });
    return { reportContents: JSON.stringify(stored), sidecarContents: JSON.stringify(sidecar) };
  }

  for (const [domain, readable] of [
    // A direct child of the wildcard-added *.compute.herokuapp.com zone is now
    // a suffix, whether its label was generalized or allowlisted.
    ["{label}.compute.herokuapp.com", false],
    ["api.compute.herokuapp.com", false],
    // alpha-myqnapcloud.com is no longer a suffix, so its label is generalized.
    ["myapp.alpha-myqnapcloud.com", false],
    // An exact host that was a registrable domain and is now a suffix.
    ["surge.sh", false],
    ["glideos.app", false],
    // The Heroku zone's apex was a control here until tldts@7.5.4, which adds
    // compute.herokuapp.com as an exact rule: the apex is now a suffix too.
    ["compute.herokuapp.com", false],
    // Controls: as REQUEST hosts, the Heroku zone's grandchild, an
    // allowlisted label under the removed rule, a site host below an exact
    // added rule (its stored registrable domain still fails: subject rows
    // below) and a Databricks app host, which the older engine already
    // generalized below databricksapps.com, are unchanged.
    ["{label}.{label}.compute.herokuapp.com", true],
    ["api.alpha-myqnapcloud.com", true],
    ["{label}.surge.sh", true],
    ["{label}.{label}.databricksapps.com", true],
    ["cdn.tracker-example.com", true]
  ] as const) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      const request = run.evidence.requests.find((entry) => entry.id === 2);
      if (!request) throw new Error("fixture invariant");
      request.url = `https://${domain}/{seg}`;
      request.domain = domain;
    });
    assertStoredOutcome(domain, reportContents, sidecarContents, readable);
  }

  // A registrable domain the report STORES is recomputed on read too: the
  // scanned site's subject keys. A site below an exact added rule keeps a
  // fixed-point host string ("{label}.surge.sh") but the registrable domain
  // 7.4.13 stored for it is now a suffix, and a site whose registrable domain
  // the older engine kept whole under a removed rule now generalizes, so the
  // report fails even though the same host as a request host stays readable.
  // The subject's stored origin is re-redacted as a URL too, so a site whose
  // origin host is now a suffix fails with its stored domain intact. The
  // sanitizer throws unsafe-subject-identity: the reader reports that as
  // redaction-not-idempotent and the planner as unsupported-report-schema.
  for (const [origin, registrableDomain, readable] of [
    ["https://{label}.surge.sh", "surge.sh", false],
    ["https://{label}.glideos.app", "glideos.app", false],
    ["https://myapp.alpha-myqnapcloud.com", "myapp.alpha-myqnapcloud.com", false],
    // A site at a direct child of *.compute.herokuapp.com stored
    // compute.herokuapp.com, which stays fixed, but its origin host is now a
    // suffix with no public host boundary, so the subject fails all the same.
    ["https://{label}.compute.herokuapp.com", "compute.herokuapp.com", false],
    ["https://api.compute.herokuapp.com", "compute.herokuapp.com", false],
    // The Heroku zone's apex and a site deeper than a direct child kept both
    // stored positions until tldts@7.5.4 added compute.herokuapp.com as an
    // exact rule: the stored registrable domain of each is now a suffix.
    ["https://compute.herokuapp.com", "compute.herokuapp.com", false],
    ["https://{label}.{label}.compute.herokuapp.com", "compute.herokuapp.com", false],
    // Controls: a scanned site keeps the allowlist exception under the removed
    // rule, and substituting an unchanged site through the same path reads.
    ["https://api.alpha-myqnapcloud.com", "api.alpha-myqnapcloud.com", true],
    ["https://{label}.contoso-apps.com", "contoso-apps.com", true]
  ] as const) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      run.subject.requested = { ...run.subject.requested, origin, registrableDomain };
      run.subject.observed = { ...run.subject.observed, origin, registrableDomain };
    });
    assertStoredOutcome(`subject ${registrableDomain}`, reportContents, sidecarContents, readable, {
      issue: "unsupported-report-schema",
      detail: "unsafe-subject-identity"
    });
  }

  // The domain and entity of a Shields-list match are recomputed on read from
  // the stored host it was matched on, in both positions that store one: a
  // request's tracker from the request's domain (redactRequest) and a CNAME
  // cloak's tracker from the cloak's cname. These are the bytes 7.4.13
  // published for each; under 7.4.16 the recomputed registrable domain
  // differs, so a request's match publishes as null (the reader and the
  // planner report redaction-not-idempotent) and a cloak's match throws (the
  // planner reports unsupported-report-schema, sanitizer-rejected-evidence).
  // The producer emits a Shields-list match only with the engine loaded, so
  // these rows carry the closed lists row's identity.
  const listsTuple = NODE_R2_PRODUCER_TUPLES.find(
    (candidate) => candidate.normalizationVersion === retired && candidate.adblockIdentity !== null
  );
  assert.equal(listsTuple?.id, "node-v16-detectors-v12-active-lists-2026-09-28");
  const shieldsMatch = (domain: string) => ({
    domain,
    entity: domain,
    category: "tracking (Brave Shields list)",
    confidence: "shields-list" as const
  });
  for (const [host, trackerDomain, readable] of [
    // Below an exact added rule the host string stays fixed but the stored
    // rule now recomputes to the host's own registrable domain.
    ["{label}.surge.sh", "surge.sh", false],
    // Under a removed rule every stored domain recomputes to the bare apex,
    // allowlisted or not: the request-host allowlist exception does not hold
    // for a stored tracker domain.
    ["api.alpha-myqnapcloud.com", "api.alpha-myqnapcloud.com", false],
    // Deeper than a direct child of *.compute.herokuapp.com the host string
    // stays fixed but compute.herokuapp.com is no longer its registrable
    // domain.
    ["{label}.{label}.compute.herokuapp.com", "compute.herokuapp.com", false],
    // The Heroku zone's apex kept its stored domain until tldts@7.5.4 added
    // compute.herokuapp.com as an exact rule.
    ["compute.herokuapp.com", "compute.herokuapp.com", false],
    // Controls: a Databricks app host and an unchanged tracker host keep
    // their stored domain.
    ["{label}.{label}.{label}.databricksapps.com", "databricksapps.com", true],
    ["cdn.tracker-example.com", "tracker-example.com", true]
  ] as const) {
    const request = storedWith(
      (run) => {
        const entry = run.evidence.requests.find((candidate) => candidate.id === 2);
        if (!entry) throw new Error("fixture invariant");
        entry.url = `https://${host}/{seg}`;
        entry.domain = host;
        entry.tracker = shieldsMatch(trackerDomain);
      },
      {
        producer: listsTuple!,
        raw: (run) => {
          const entry = run.evidence.requests.find((candidate) => candidate.id === 2);
          if (!entry) throw new Error("fixture invariant");
          entry.tracker = shieldsMatch("tracker-example.com");
        }
      }
    );
    assertStoredOutcome(`request tracker ${host}`, request.reportContents, request.sidecarContents, readable);
    const cloak = storedWith(
      (run) => {
        const entry = run.evidence.cnameCloaks[0];
        if (!entry) throw new Error("fixture invariant");
        entry.cname = host;
        entry.tracker = { ...entry.tracker, domain: trackerDomain, entity: trackerDomain };
      },
      {
        producer: listsTuple!,
        raw: (run) => {
          run.evidence.requests.push({
            id: 3,
            url: "https://metrics.example.com/collect",
            domain: "metrics.example.com",
            method: "GET",
            resourceType: "script",
            status: 200,
            thirdParty: false,
            tracker: null,
            startedAtMs: 30,
            phaseId: 0
          });
          run.evidence.cnameCloaks = [
            { host: "metrics.example.com", cname: "cdn.tracker-example.com", tracker: shieldsMatch("tracker-example.com") }
          ];
        }
      }
    );
    assertStoredOutcome(`cloak tracker ${host}`, cloak.reportContents, cloak.sidecarContents, readable, {
      issue: "unsupported-report-schema",
      detail: "sanitizer-rejected-evidence"
    });
  }

  function assertStoredOutcome(
    label: string,
    reportContents: string,
    sidecarContents: string,
    readable: boolean,
    planRefusal: { issue: string; detail?: string } = { issue: "redaction-not-idempotent" }
  ) {
    const read = readManagedReport({ reportId: REPORT_ID, reportContents, sidecarContents, retention: CLOCK });
    const plan = planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents,
      sidecarContents,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    });
    if (readable) {
      assert.equal(read.ok, true, label);
      assert.equal(plan.ok && plan.action, "current", label);
    } else {
      assert.deepEqual(read.ok ? "ok" : read.reason, "redaction-not-idempotent", label);
      assert.deepEqual(
        plan.ok ? plan.action : { issue: plan.issue, ...(plan.detail ? { detail: plan.detail } : {}) },
        planRefusal,
        label
      );
    }
  }
});

test("the planner and reader refuse a stored report holding a host the tldts@7.5.4 refresh moved", () => {
  // The 2027-01 toolchain epoch keeps accepting the 3a2328d7 identity under
  // tldts@7.4.16, but the managed reader re-sanitizes every stored v4 report
  // with the current engine. These are the exact bytes the 7.4.16 engine
  // published for hosts in each failing category (see the
  // SUPERSEDED_R2_NORMALIZATIONS entry), taken from the stored-position walk
  // that recorded that entry: each was a fixed point under 7.4.16 and is not
  // one under 7.5.4, so the remediation Worker's dry run (which runs this
  // planner) must count each as an issue, and the reader must refuse it. The
  // controls read under both engines.
  checkStoredSuffixReports({
    version: "7.4.16",
    producer: "node-v34-detectors-v27-active-no-adblock",
    listsProducer: "node-v34-detectors-v27-active-lists-2026-11-16",
    requests: [
      // A host equal to an added exact rule, ICANN or private, is now a suffix.
      ["kawasaki.jp", false],
      ["abyme.dev", false],
      // Under an added wildcard the apex and every direct child are suffixes,
      // whether the child's label was allowlisted or generalized.
      ["apps.grok.bot", false],
      ["api.apps.grok.bot", false],
      ["{label}.apps.grok.bot", false],
      // Under a removed ICANN TLD no host has a public boundary left.
      ["api.helsinki", false],
      // Under a removed private rule a label the older engine kept whole as
      // part of the registrable domain is now generalized.
      ["city.aliases121.com", false],
      ["myapp.aliases121.com", false],
      // Controls: as REQUEST hosts, a host below an added exact rule (its
      // stored registrable domain still fails: subject and tracker rows below),
      // a grandchild of an added wildcard, an allowlisted label under a removed
      // rule, and a host beside a new exact rule that sits under its
      // exception, are unchanged.
      ["api.abyme.dev", true],
      ["{label}.abyme.dev", true],
      ["{label}.{label}.apps.grok.bot", true],
      ["api.aliases121.com", true],
      ["www.ck", true],
      ["cdn.tracker-example.com", true]
    ],
    subjects: [
      ["https://kawasaki.jp", "kawasaki.jp", false],
      ["https://api.abyme.dev", "abyme.dev", false],
      ["https://{label}.abyme.dev", "abyme.dev", false],
      ["https://api.helsinki", "api.helsinki", false],
      ["https://myapp.aliases121.com", "myapp.aliases121.com", false],
      // Controls: an allowlisted site under a removed rule keeps its stored
      // key, a site deeper than a direct child of an added wildcard keeps the
      // registrable domain it stored, and an unchanged site reads.
      ["https://api.aliases121.com", "api.aliases121.com", true],
      ["https://{label}.{label}.apps.grok.bot", "grok.bot", true],
      ["https://{label}.contoso-apps.com", "contoso-apps.com", true]
    ],
    trackers: [
      ["api.abyme.dev", "abyme.dev", false],
      ["{label}.abyme.dev", "abyme.dev", false],
      ["api.aliases121.com", "api.aliases121.com", false],
      ["{label}.{label}.apps.grok.bot", "grok.bot", false],
      ["api.helsinki", "api.helsinki", false],
      // Control: an unchanged tracker host keeps its stored domain.
      ["cdn.tracker-example.com", "tracker-example.com", true]
    ]
  });
});

test("stored tldts@7.5.4 hosts and domain keys are checked independently after the 7.6.8 refresh", () => {
  // Stored bytes from the differential pass recorded in SUPERSEDED_R2_NORMALIZATIONS.
  // An allowlisted tenant under a removed private rule can survive as a
  // request host and a subject, yet lose its Shields match in either position.
  checkStoredSuffixReports({
    version: "7.5.4",
    producer: "node-v35-toolchain-2027-01-active-no-adblock",
    listsProducer: "node-v35-toolchain-2027-01-active-lists-2026-12-12",
    requests: [
      ["me.bw", false],
      ["usercontent.me", false],
      ["api.usercontent.me", true],
      ["api.hercules.cloud", false],
      ["{label}.{label}.hercules.cloud", true],
      ["api.xihuan", false],
      ["alice.leapcell.app", false],
      ["api.leapcell.app", true],
      ["cdn.tracker-example.com", true]
    ],
    subjects: [
      ["https://me.bw", "me.bw", false],
      ["https://api.usercontent.me", "usercontent.me", false],
      ["https://{label}.{label}.hercules.cloud", "hercules.cloud", false],
      ["https://api.xihuan", "api.xihuan", false],
      ["https://alice.leapcell.app", "alice.leapcell.app", false],
      ["https://api.leapcell.app", "api.leapcell.app", true],
      ["https://cdn.tracker-example.com", "tracker-example.com", true]
    ],
    trackers: [
      ["api.usercontent.me", "usercontent.me", false],
      ["{label}.{label}.hercules.cloud", "hercules.cloud", false],
      ["api.xihuan", "api.xihuan", false],
      ["api.leapcell.app", "api.leapcell.app", false],
      ["cdn.tracker-example.com", "tracker-example.com", true]
    ]
  });
});

function checkStoredSuffixReports(cases: {
  version: string;
  producer: string;
  listsProducer: string;
  requests: Array<[host: string, readable: boolean]>;
  subjects: Array<[origin: string, domain: string, readable: boolean]>;
  trackers: Array<[host: string, domain: string, readable: boolean]>;
}) {
  const retired = SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].find((normalization) =>
    normalization.includes(
      `public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@${cases.version}+`
    )
  );
  assert.notEqual(retired, undefined);
  const tuple = NODE_R2_PRODUCER_TUPLES.find(
    (candidate) => candidate.id === cases.producer
  );
  assert.equal(tuple?.normalizationVersion, retired);
  const listsTuple = NODE_R2_PRODUCER_TUPLES.find(
    (candidate) => candidate.id === cases.listsProducer
  );
  assert.equal(listsTuple?.normalizationVersion, retired);

  function storedWith(
    substitute: (run: ScanRunV2R2) => void,
    options: { producer?: (typeof NODE_R2_PRODUCER_TUPLES)[number]; raw?: (run: ScanRunV2R2) => void } = {}
  ) {
    const producer = options.producer ?? tuple!;
    const report = makePublicSingleReportV2R2();
    const run = report.run;
    run.privacy.redactionVersion = REDACTION_VERSION;
    run.toolchain.normalizationVersion = retired!;
    run.provenance.methodologyVersion = producer.methodologyVersion;
    run.provenance.detectorRegistry = { ...producer.detectorRegistry };
    run.toolchain.trackerCatalog = { ...producer.trackerCatalog };
    run.toolchain.adblock = producer.adblockIdentity === null ? null : { ...producer.adblockIdentity };
    for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
      run.detectors[id] = { ...run.detectors[id], version: producer.detectorVersions[id] };
    }
    run.evidence.requests.push({
      id: 2,
      url: "https://cdn.tracker-example.com/app.js",
      domain: "cdn.tracker-example.com",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      tracker: null,
      startedAtMs: 20,
      phaseId: 0
    });
    options.raw?.(run);
    run.fingerprints = buildFingerprints({
      conditions: run.conditions,
      provenance: run.provenance,
      toolchain: run.toolchain,
      detectors: run.detectors
    });
    // Sanitize under the current engine first, then substitute the bytes the
    // retired engine published, so the substituted field is the only difference.
    const stored = redactPublicScanReportV2R2(report);
    if (stored.reportType !== "single") throw new Error("fixture invariant");
    substitute(stored.run);
    const sidecar = buildProvenanceEntry({
      reportId: REPORT_ID,
      publicReport: stored,
      writtenAt: CLOCK.createdAt,
      createdAt: CLOCK.createdAt,
      expiresAt: CLOCK.expiresAt
    });
    return { reportContents: JSON.stringify(stored), sidecarContents: JSON.stringify(sidecar) };
  }

  for (const [domain, readable] of cases.requests) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      const request = run.evidence.requests.find((entry) => entry.id === 2);
      if (!request) throw new Error("fixture invariant");
      request.url = `https://${domain}/{seg}`;
      request.domain = domain;
    });
    assertStoredOutcome(domain, reportContents, sidecarContents, readable);
  }

  // A registrable domain the report STORES is recomputed on read too: the
  // scanned site's subject keys. A site below an added exact rule keeps a
  // fixed-point host string but stored the rule as its registrable domain,
  // which is now a suffix; a site under a removed rule stored a domain the
  // new engine generalizes; and a site at an added rule or under a removed
  // TLD has no public boundary left. The sanitizer throws
  // unsafe-subject-identity: the reader reports that as
  // redaction-not-idempotent and the planner as unsupported-report-schema.
  for (const [origin, registrableDomain, readable] of cases.subjects) {
    const { reportContents, sidecarContents } = storedWith((run) => {
      run.subject.requested = { ...run.subject.requested, origin, registrableDomain };
      run.subject.observed = { ...run.subject.observed, origin, registrableDomain };
    });
    assertStoredOutcome(`subject ${registrableDomain}`, reportContents, sidecarContents, readable, {
      issue: "unsupported-report-schema",
      detail: "unsafe-subject-identity"
    });
  }

  // The domain and entity of a Shields-list match are recomputed on read from
  // the stored host it was matched on, in both positions that store one. These
  // are the bytes the retired engine published. When the recomputed
  // registrable domain differs, so a request's match publishes as null (the
  // reader and the planner report redaction-not-idempotent) and a cloak's
  // match throws (the planner reports unsupported-report-schema,
  // sanitizer-rejected-evidence). The tracker position fails even where the
  // host string and the scanned-site position stay fixed.
  const shieldsMatch = (domain: string) => ({
    domain,
    entity: domain,
    category: "tracking (Brave Shields list)",
    confidence: "shields-list" as const
  });
  for (const [host, trackerDomain, readable] of cases.trackers) {
    const request = storedWith(
      (run) => {
        const entry = run.evidence.requests.find((candidate) => candidate.id === 2);
        if (!entry) throw new Error("fixture invariant");
        entry.url = `https://${host}/{seg}`;
        entry.domain = host;
        entry.tracker = shieldsMatch(trackerDomain);
      },
      {
        producer: listsTuple!,
        raw: (run) => {
          const entry = run.evidence.requests.find((candidate) => candidate.id === 2);
          if (!entry) throw new Error("fixture invariant");
          entry.tracker = shieldsMatch("tracker-example.com");
        }
      }
    );
    assertStoredOutcome(`request tracker ${host}`, request.reportContents, request.sidecarContents, readable);
    const cloak = storedWith(
      (run) => {
        const entry = run.evidence.cnameCloaks[0];
        if (!entry) throw new Error("fixture invariant");
        entry.cname = host;
        entry.tracker = { ...entry.tracker, domain: trackerDomain, entity: trackerDomain };
      },
      {
        producer: listsTuple!,
        raw: (run) => {
          run.evidence.requests.push({
            id: 3,
            url: "https://metrics.example.com/collect",
            domain: "metrics.example.com",
            method: "GET",
            resourceType: "script",
            status: 200,
            thirdParty: false,
            tracker: null,
            startedAtMs: 30,
            phaseId: 0
          });
          run.evidence.cnameCloaks = [
            { host: "metrics.example.com", cname: "cdn.tracker-example.com", tracker: shieldsMatch("tracker-example.com") }
          ];
        }
      }
    );
    assertStoredOutcome(`cloak tracker ${host}`, cloak.reportContents, cloak.sidecarContents, readable, {
      issue: "unsupported-report-schema",
      detail: "sanitizer-rejected-evidence"
    });
  }

  function assertStoredOutcome(
    label: string,
    reportContents: string,
    sidecarContents: string,
    readable: boolean,
    planRefusal: { issue: string; detail?: string } = { issue: "redaction-not-idempotent" }
  ) {
    const read = readManagedReport({ reportId: REPORT_ID, reportContents, sidecarContents, retention: CLOCK });
    const plan = planR2ReportRemediation({
      reportId: REPORT_ID,
      reportContents,
      sidecarContents,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    });
    if (readable) {
      assert.equal(read.ok, true, label);
      assert.equal(plan.ok && plan.action, "current", label);
    } else {
      assert.deepEqual(read.ok ? "ok" : read.reason, "redaction-not-idempotent", label);
      assert.deepEqual(
        plan.ok ? plan.action : { issue: plan.issue, ...(plan.detail ? { detail: plan.detail } : {}) },
        planRefusal,
        label
      );
    }
  }
}

test("a stored share under the identity public-string-policy-v4 retired reads unless it holds a string v4 removes", () => {
  // public-string-policy-v4 is a reviewed narrowing: the retired identity stays
  // declarable, and the reader re-runs the current sanitizer, so a share the
  // retired pass published is served exactly when it is still a fixed point.
  // The fixture is relabeled with the retired producer's whole closed identity
  // (normalization, methodology, registry, detector versions, catalog and
  // lists), so it is what that producer stored, not a mixed epoch:
  // node-detectors-v11 moved the live methodology and fingerprint observer.
  // The retired literal the identity ledger pins, not a lookup: without its
  // superseded entry every share under it, affected or not, fails as an
  // unreviewed normalization, and that is the failure this test must show.
  const retired =
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
  // Documentation-range addresses in the shape the retired pass kept verbatim.
  const tokenHost = "198-51-100-7_s-203-0-113-9_ts-1700000000-clienttons-s.akamaihd.net";
  assert.equal(redactHostnameV2(tokenHost).value, "{label}.akamaihd.net");
  const closed = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.normalizationVersion === retired && tuple.adblockIdentity === null
  );
  if (!closed) throw new Error("no closed no-adblock producer row for the retired identity");

  function stored(substitute: (run: ScanRunV2R2) => void) {
    const report = makePublicSingleReportV2R2();
    const run = report.run;
    run.privacy.redactionVersion = REDACTION_VERSION;
    run.toolchain.normalizationVersion = retired;
    run.provenance.methodologyVersion = closed!.methodologyVersion;
    run.provenance.detectorRegistry = { ...closed!.detectorRegistry };
    run.toolchain.trackerCatalog = { ...closed!.trackerCatalog };
    run.toolchain.adblock = null;
    for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
      run.detectors[id] = { ...run.detectors[id], version: closed!.detectorVersions[id] };
    }
    run.evidence.requests.push({
      id: 2,
      url: "https://cdn.tracker-example.com/app.js",
      domain: "cdn.tracker-example.com",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      tracker: null,
      startedAtMs: 20,
      phaseId: 0
    });
    run.fingerprints = buildFingerprints({
      conditions: run.conditions,
      provenance: run.provenance,
      toolchain: run.toolchain,
      detectors: run.detectors
    });
    // Sanitize under the current pass first, then substitute the bytes the
    // retired pass published, so the substituted field is the only difference.
    const output = redactPublicScanReportV2R2(report);
    if (output.reportType !== "single") throw new Error("fixture invariant");
    assert.equal(output.run.toolchain.normalizationVersion, retired);
    substitute(output.run);
    const sidecar = buildProvenanceEntry({
      reportId: REPORT_ID,
      publicReport: output,
      writtenAt: CLOCK.createdAt,
      createdAt: CLOCK.createdAt,
      expiresAt: CLOCK.expiresAt
    });
    return { reportContents: JSON.stringify(output), sidecarContents: JSON.stringify(sidecar) };
  }

  function outcome(input: { reportContents: string; sidecarContents: string }) {
    const read = readManagedReport({ reportId: REPORT_ID, ...input, retention: CLOCK });
    const plan = planR2ReportRemediation({
      reportId: REPORT_ID,
      ...input,
      retentionSource: METADATA_SOURCE,
      writtenAt: WRITTEN_AT,
      now: WRITTEN_AT
    });
    return {
      read: read.ok ? "ok" : read.reason,
      plan: plan.ok ? plan.action : { issue: plan.issue, ...(plan.detail ? { detail: plan.detail } : {}) }
    };
  }

  assert.deepEqual(outcome(stored(() => undefined)), { read: "ok", plan: "current" });
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(retired), true);
  const affected = stored((run) => {
    const request = run.evidence.requests.find((entry) => entry.id === 2);
    if (!request) throw new Error("fixture invariant");
    request.url = `https://${tokenHost}/{seg}`;
    request.domain = tokenHost;
  });
  // Not rewritten: the planner never re-sanitizes a report that declares the
  // current redaction version, so the share stays unserved until it expires.
  assert.deepEqual(outcome(affected), { read: "redaction-not-idempotent", plan: { issue: "redaction-not-idempotent" } });
});

test("retention debt blocks remediation separately from an unknown object", () => {
  const debt = "reports/_retention-debt/" + REPORT_ID + ".json";
  const other = "reports/_retention-debt-old/marker";
  const plan = planR2RemediationInventory([debt, other]);
  assert.deepEqual(plan.reports, []);
  assert.deepEqual(plan.issues, [
    { key: other, issue: "unrecognized-object" },
    { key: debt, issue: "retention-cleanup-pending" }
  ]);
});

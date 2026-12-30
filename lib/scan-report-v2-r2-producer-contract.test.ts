import { PAGEGRAPH_FRAME_SCOPE, PAGEGRAPH_LOCAL_URLS, PAGEGRAPH_BLOCKED, PAGEGRAPH_DELIVERY, PAGEGRAPH_NO_ADDRESS } from "./pagegraph-notices";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  NODE_ADBLOCK_ENGINE_VERSION,
  NODE_PLAYWRIGHT_VERSION,
  NODE_SCANNER_METHODOLOGY_VERSION
} from "./legacy-methodology";
import { readManagedReport } from "./managed-report-reader";
import {
  buildPageGraphScanReportV2R2,
  type PageGraphCaptureMetadataV1
} from "./pagegraph-v2-r2-builder";
import {
  isReadableR2Normalization,
  MIGRATABLE_REDACTION_V3_NORMALIZATIONS,
  NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION,
  PAGEGRAPH_R2_NORMALIZATION_VERSION,
  SUPERSEDED_R2_NORMALIZATIONS
} from "./scan-report-v2-normalization";
import { PUBLIC_STRING_POLICY_DIGEST, publicStringPolicyInputs } from "./redact-scan-report-v1";
import { CONSENT_RESPONSE_FAILED_WARNING } from "./consent-subject-loss-warning";
import { CONSENT_RELOAD_FAILED_WARNING } from "./active-probe-subject-warnings";
import { TYPING_ATTEMPT_RECORDED, TYPING_ATTEMPT_OMITTED } from "./keystroke-disclosure-warning";
import { PUBLIC_SUFFIX_ENGINE_VERSION } from "./redaction-v2";
import {
  CNAME_CANDIDATES_OMITTED_WARNING,
  CNAME_LOOKUP_FAILED_WARNING,
  CONSENT_BANNER_CHECK_INCOMPLETE_WARNING,
  FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING,
  POLICY_LINK_SEARCH_INCOMPLETE_WARNING,
  STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING
} from "./scan-runtime";
import { evaluateComparabilityR2 } from "./scan-report-v2-r2-evaluators";
import {
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_ADBLOCK_IDENTITY,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_OBLIGATIONS,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_VERSION,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_VERSIONS,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_PUBLIC_LIMITS,
  HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG,
  HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_DIGEST,
  HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_VERSION,
  HISTORICAL_NODE_R2_V4_DETECTOR_VERSIONS,
  HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION,
  HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
  HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION,
  HISTORICAL_NODE_R2_V4_TRACKER_CATALOG,
  HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION,
  HISTORICAL_DETECTOR_V5_NODE_R2_METHODOLOGY_VERSION,
  HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION,
  HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
  HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST,
  HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
  HISTORICAL_PAGEGRAPH_R2_DETECTOR_VERSION,
  HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS,
  HISTORICAL_PAGEGRAPH_R2_METHODOLOGY_VERSION,
  HISTORICAL_R2_LISTS_2026_08_04_ADBLOCK_IDENTITY,
  HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY,
  HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_IDENTITY,
  HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY,
  HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY,
  HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY,
  HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY,
  HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY,
  HISTORICAL_R2_LISTS_2026_11_23_ADBLOCK_0_13_5_IDENTITY,
  HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_5_IDENTITY,
  HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_7_IDENTITY,
  HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY,
  NODE_R2_CURRENT_ADBLOCK_IDENTITY,
  NODE_R2_PRODUCER_TUPLES,
  NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION,
  PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST,
  PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
  PAGEGRAPH_R2_DETECTOR_VERSION,
  PAGEGRAPH_R2_EXPECTED_DETECTORS,
  PAGEGRAPH_R2_METHODOLOGY_VERSION,
  PAGEGRAPH_R2_PRODUCER_TUPLES,
  R2ProducerContractError,
  assertR2ProducerContract,
  type NodeR2ProducerTuple
} from "./scan-report-v2-r2-producer-contract";
import { canonicalJson } from "./scan-report-v2-fingerprints";
import { sha256Hex } from "./sha256";
import { makeScanRunV2R2 } from "./scan-report-v2-r2-fixtures";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import type { ScanRunV2R2 } from "./scan-report-v2-r2";

const V35_DECEMBER_LIST_ROW = "node-v35-toolchain-2027-01-active-lists-2026-12-12";
const V36_DECEMBER_12_LIST_ROW = "node-v36-toolchain-2027-02-active-lists-2026-12-12";
const V37_LIST_ROW = "node-v37-chromium-161-active-lists-2026-12-17";
const V37_BARE_ROW = "node-v37-chromium-161-active-no-adblock";
const V38_LIST_ROW = "node-v38-policy-spacing-active-lists-2026-12-17";
const V38_BARE_ROW = "node-v38-policy-spacing-active-no-adblock";
const V39_LIST_ROW = "node-v39-observation-active-lists-2026-12-17";
const V39_DECEMBER_21_LIST_ROW = "node-v39-observation-active-lists-2026-12-21";
const V39_BARE_ROW = "node-v39-observation-active-no-adblock";
const V36_DECEMBER_17_LIST_ROW = "node-v36-toolchain-2027-02-active-lists-2026-12-17";
const V36_BARE_ROW = "node-v36-toolchain-2027-02-active-no-adblock";
const V39_PAGEGRAPH_ROW = "pagegraph-v4-observation-active";
const CURRENT_PAGEGRAPH_ROW = "pagegraph-v4-tldts7610-active";
const V40_DECEMBER_21_LIST_ROW = "node-v40-active-lists-2026-12-21";
const CURRENT_NODE_LIST_ROW = "node-v40-active-lists-2026-12-28";
const CURRENT_NODE_BARE_ROW = "node-v40-active-no-adblock";
const V4_PREFIX =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:";
const NODE_SUFFIX = "+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1";
const PAGEGRAPH_SUFFIX =
  "+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
const N613 = `${V4_PREFIX}61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a${NODE_SUFFIX}`;
const N68C = `${V4_PREFIX}68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23${NODE_SUFFIX}`;
const NDBB = `${V4_PREFIX}dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3${NODE_SUFFIX}`;

function historicalV4Run(normalizationVersion: string, methodologyVersion: string): ScanRunV2R2 {
  const run = makeScanRunV2R2();
  run.toolchain.normalizationVersion = normalizationVersion;
  run.provenance.methodologyVersion = methodologyVersion;
  run.provenance.detectorRegistry = {
    version: HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_VERSION,
    digest: HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_DIGEST
  };
  run.toolchain.trackerCatalog = { ...HISTORICAL_NODE_R2_V4_TRACKER_CATALOG };
  run.toolchain.adblock = null;
  for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
    run.detectors[id] = {
      ...run.detectors[id],
      version: HISTORICAL_NODE_R2_V4_DETECTOR_VERSIONS[id]
    };
  }
  return run;
}

function runForTuple(tuple: NodeR2ProducerTuple): ScanRunV2R2 {
  const run = makeScanRunV2R2();
  run.toolchain.normalizationVersion = tuple.normalizationVersion;
  run.provenance.methodologyVersion = tuple.methodologyVersion;
  run.provenance.detectorRegistry = { ...tuple.detectorRegistry };
  run.toolchain.trackerCatalog = { ...tuple.trackerCatalog };
  run.toolchain.adblock = tuple.adblockIdentity === null ? null : { ...tuple.adblockIdentity };
  for (const id of Object.keys(run.detectors) as Array<keyof typeof run.detectors>) {
    run.detectors[id] = { ...run.detectors[id], version: tuple.detectorVersions[id] };
  }
  return run;
}

function rejectsNodeMutation(mutate: (run: ScanRunV2R2) => void, label: string): void {
  const run = makeScanRunV2R2();
  mutate(run);
  assert.throws(
    () => assertR2ProducerContract(run),
    (error: unknown) => error instanceof R2ProducerContractError,
    label
  );
}

test("closed v7 reports keep their exact decoder identity when v8 adds body coverage", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v7-active-probe-v2-active-no-adblock");
  const current = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v8-pixel-coverage-active-no-adblock");
  assert.ok(closed && current);
  assert.deepEqual(closed.detectorRegistry, {
    version: "node-detectors-v7", digest: "e019df75386c8f89584f5d14b4b191fa00f76a4ddb88f79a5875e7d07c72c89b"
  });
  assert.equal(closed.detectorVersions["pixel-events"], "pixel-request-decoder@4");
  assert.equal(current.detectorVersions["pixel-events"], "pixel-request-decoder@5");
  assert.equal(closed.normalizationVersion, current.normalizationVersion, "no redaction or schema change");
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)));
  const hybrid = runForTuple(closed);
  hybrid.detectors["pixel-events"].version = current.detectorVersions["pixel-events"];
  assert.throws(() => assertR2ProducerContract(hybrid), R2ProducerContractError);
  assert.equal(Object.isFrozen(closed.detectorVersions), true);
});

test("Node producer rows are complete, immutable, and individually replayable", () => {
  const expectedTupleIds = [
      "node-v3-shadow-lists-2026-07-12",
      "node-v3-lists-2026-07-13",
      "node-v3-no-adblock",
      "node-v3-migrated-shadow-lists-2026-07-12",
      "node-v3-migrated-lists-2026-07-13",
      "node-v3-migrated-no-adblock",
      "node-v4-dbb6-lists-2026-07-13",
      "node-v4-dbb6-lists-2026-07-25",
      "node-v4-dbb6-no-adblock",
      "node-v4-6e87-lists-2026-07-25",
      "node-v4-6e87-no-adblock",
      "node-v4-5b1f-lists-2026-07-25",
      "node-v4-5b1f-no-adblock",
      "node-v4-6131-pw161-lists-2026-07-25",
      "node-v4-6131-pw161-no-adblock",
      "node-v4-68c3-pw161-lists-2026-07-25",
      "node-v4-68c3-pw161-no-adblock",
      "node-v4-68c3-pw162-lists-2026-07-25",
      "node-v4-68c3-pw162-no-adblock",
      "node-v4-b68c-pre-accountability-lists-2026-07-25",
      "node-v4-b68c-pre-accountability-no-adblock",
      "node-v4-b68c-accountability-v1-lists-2026-07-25",
      "node-v4-b68c-accountability-v1-no-adblock",
      "node-v4-b68c-service-role-v1-lists-2026-07-25",
      "node-v4-b68c-service-role-v1-no-adblock",
      "node-v4-ec26-lists-2026-07-25",
      "node-v4-ec26-no-adblock",
      "node-v4-6c78-tldts749-lists-2026-07-25",
      "node-v4-6c78-tldts749-no-adblock",
      "node-v4-6c78-tldts7410-lists-2026-08-04",
      "node-v4-6c78-tldts7410-lists-2026-08-11",
      "node-v4-6c78-tldts7410-lists-2026-08-14",
      "node-v4-6c78-tldts7410-lists-2026-08-14-evening",
      "node-v4-resource-budget-v1-lists-2026-08-15",
      "node-v4-resource-budget-v1-no-adblock",
      "node-v4-6c78-tldts7410-lists-2026-08-15",
      "node-v4-6c78-tldts7410-no-adblock",
      "node-v5-6c78-tldts7410-lists-2026-08-15",
      "node-v5-6c78-tldts7410-no-adblock",
      "node-v6-6c78-tldts7410-lists-2026-08-15",
      "node-v6-6c78-tldts7410-no-adblock",
      "node-v6-gpc-worker-v2-6c78-tldts7410-lists-2026-08-15",
      "node-v6-gpc-worker-v2-6c78-tldts7410-no-adblock",
      "node-v7-active-probe-v2-active-lists-2026-08-15",
      "node-v7-active-probe-v2-active-no-adblock",
      "node-v8-pixel-coverage-active-lists-2026-08-15",
      "node-v8-pixel-coverage-active-no-adblock",
      "node-v9-catalog-suffix-active-lists-2026-08-15",
      "node-v9-catalog-suffix-active-no-adblock",
      "node-v10-network-security-active-lists-2026-08-15",
      "node-v10-network-security-active-no-adblock",
      "node-v10-network-security-active-lists-2026-09-07",
      "node-v11-detectors-v9-active-lists-2026-09-21",
      "node-v11-detectors-v9-active-no-adblock",
      "node-v12-toolchain-2026-09-active-lists-2026-09-21",
      "node-v12-toolchain-2026-09-active-no-adblock",
      "node-v13-detectors-v10-active-lists-2026-09-21",
      "node-v13-detectors-v10-active-no-adblock",
      "node-v14-public-string-policy-v4-active-lists-2026-09-21",
      "node-v14-public-string-policy-v4-active-no-adblock",
      "node-v15-detectors-v11-active-lists-2026-09-21",
      "node-v15-detectors-v11-active-lists-2026-09-28",
      "node-v15-detectors-v11-active-no-adblock",
      "node-v16-detectors-v12-active-lists-2026-09-28",
      "node-v16-detectors-v12-active-no-adblock",
      "node-v17-toolchain-2026-10-active-lists-2026-09-28",
      "node-v17-toolchain-2026-10-active-no-adblock",
      "node-v18-detectors-v13-active-lists-2026-09-28",
      "node-v18-detectors-v13-active-no-adblock",
      "node-v19-detectors-v14-active-lists-2026-09-28",
      "node-v19-detectors-v14-active-no-adblock",
      "node-v20-detectors-v15-active-lists-2026-09-28",
      "node-v20-detectors-v15-active-no-adblock",
      "node-v21-detectors-v16-active-lists-2026-09-28",
      "node-v21-detectors-v16-active-no-adblock",
      "node-v22-detectors-v17-active-lists-2026-09-28",
      "node-v22-detectors-v17-active-lists-2026-10-18",
      "node-v22-detectors-v17-active-no-adblock",
      "node-v23-detectors-v18-active-lists-2026-10-18",
      "node-v23-detectors-v18-active-lists-2026-10-19",
      "node-v23-detectors-v18-active-no-adblock",
      "node-v24-detectors-v19-active-lists-2026-10-19",
      "node-v24-detectors-v19-active-no-adblock",
      "node-v25-detectors-v20-active-lists-2026-10-19",
      "node-v25-detectors-v20-active-no-adblock",
      "node-v26-detectors-v21-active-lists-2026-10-19",
      "node-v26-detectors-v21-active-no-adblock",
      "node-v27-detectors-v22-active-lists-2026-10-19",
      "node-v27-detectors-v22-active-no-adblock",
      "node-v28-detectors-v23-active-lists-2026-10-19",
      "node-v28-detectors-v23-active-no-adblock",
      "node-v29-toolchain-2026-11-active-lists-2026-10-19",
      "node-v29-toolchain-2026-11-active-no-adblock",
      "node-v30-detectors-v24-active-lists-2026-10-19",
      "node-v30-detectors-v24-active-no-adblock",
      "node-v31-toolchain-2026-12-active-lists-2026-10-19",
      "node-v31-toolchain-2026-12-active-no-adblock",
      "node-v32-detectors-v25-active-lists-2026-10-19",
      "node-v32-detectors-v25-active-no-adblock",
      "node-v33-detectors-v26-active-lists-2026-10-19",
      "node-v33-detectors-v26-active-lists-2026-11-16",
      "node-v33-detectors-v26-active-no-adblock",
      "node-v34-detectors-v27-active-lists-2026-11-16",
      "node-v34-detectors-v27-active-no-adblock",
      "node-v35-toolchain-2027-01-active-lists-2026-11-16",
      "node-v35-toolchain-2027-01-active-lists-2026-11-23",
      "node-v35-toolchain-2027-01-active-lists-2026-12-12",
      "node-v35-toolchain-2027-01-active-no-adblock",
      "node-v36-toolchain-2027-02-active-lists-2026-12-12",
      "node-v36-toolchain-2027-02-active-lists-2026-12-17",
      "node-v36-toolchain-2027-02-active-no-adblock",
      V37_LIST_ROW,
      V37_BARE_ROW,
      V38_LIST_ROW,
      V38_BARE_ROW,
      V39_LIST_ROW,
      V39_BARE_ROW,
      V39_DECEMBER_21_LIST_ROW,
      V40_DECEMBER_21_LIST_ROW,
      CURRENT_NODE_BARE_ROW,
      CURRENT_NODE_LIST_ROW
  ];
  assert.deepEqual(NODE_R2_PRODUCER_TUPLES.map((tuple) => tuple.id), expectedTupleIds);
  assert.equal(Object.isFrozen(NODE_R2_PRODUCER_TUPLES), true);
  const preAccountability = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("pre-accountability-no-adblock")
  );
  const activeAccountability = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("active-no-adblock")
  );
  const historicalAccountability = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("accountability-v1-no-adblock")
  );
  assert.equal(preAccountability?.phaseOmissionContractVersion, "phase-omission-v1");
  assert.equal(preAccountability?.detectorObligations, null);
  assert.notEqual(activeAccountability, undefined);
  assert.notEqual(historicalAccountability, undefined);
  assert.equal(
    historicalAccountability?.methodologyVersion,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION
  );
  assert.equal(
    historicalAccountability?.normalizationVersion,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION
  );
  assert.deepEqual(historicalAccountability?.detectorRegistry, {
    version: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_VERSION,
    digest: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST
  });
  assert.deepEqual(
    historicalAccountability?.detectorVersions,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_VERSIONS
  );
  assert.deepEqual(
    historicalAccountability?.detectorObligations,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_OBLIGATIONS
  );
  assert.equal(historicalAccountability?.serviceRoleTaxonomy, null);
  assert.deepEqual(
    historicalAccountability?.trackerCatalog,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG
  );
  assert.deepEqual(
    historicalAccountability?.adblockIdentity,
    null,
    "the selected historical no-adblock row remains exact"
  );
  const historicalWithLists = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("accountability-v1-lists-2026-07-25")
  );
  assert.deepEqual(
    historicalWithLists?.adblockIdentity,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_ADBLOCK_IDENTITY
  );
  const historicalAugustLists = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v4-6c78-tldts7410-lists-2026-08-04"
  );
  assert.deepEqual(
    historicalAugustLists?.adblockIdentity,
    HISTORICAL_R2_LISTS_2026_08_04_ADBLOCK_IDENTITY
  );
  assert.deepEqual(
    historicalAccountability?.publicLimits,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_PUBLIC_LIMITS
  );
  assert.equal(activeAccountability?.phaseOmissionContractVersion, "phase-omission-v2");
  assert.match(
    activeAccountability?.methodologyVersion ?? "",
    /\+detector-accountability-v1\+service-role-taxonomy-v1\+gpc-worker-application-v2\+active-probe-v2\+auxiliary-context-block-v1$/
  );
  assert.deepEqual(activeAccountability?.detectorObligations, {
    version: "detector-obligations-v1",
    digest: "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  });
  assert.deepEqual(activeAccountability?.serviceRoleTaxonomy, {
    version: SERVICE_ROLE_TAXONOMY_VERSION,
    digest: SERVICE_ROLE_TAXONOMY_DIGEST
  });
  assert.deepEqual((activeAccountability ?? preAccountability)?.publicLimits, {
    phases: 16,
    warnings: 64,
    requests: 1_000,
    cookieRecords: 1_000,
    cookieMutations: 2_000,
    storageRecords: 1_000,
    storageMutations: 2_000,
    fingerprintEvents: 1_000,
    fingerprintDetections: 256,
    cnameCloaks: 256,
    pixelEvents: 512,
    consentObservations: 32,
    policyClaims: 32,
    policyEntities: 100
  });
  assert.deepEqual((activeAccountability ?? preAccountability)?.runtimeIdentity, {
    sourceArtifactDigest: "absent",
    automation: "playwright-chromium",
    browserName: "chromium",
    headless: true,
    language: "matches-locale"
  });
  for (const tuple of NODE_R2_PRODUCER_TUPLES) {
    // Every epoch since detector-accountability-v1 carries obligations: the
    // accountability-v1 rows, the frozen ServiceRole rows (ec26 and the 6c78
    // identity under tldts@7.4.9), and the active rows. Earlier epochs must
    // stay null. A newly frozen epoch needs its own marker here, or its rows
    // silently fall into the "earlier epoch" branch and this guard passes for
    // the wrong reason.
    const isServiceRoleEpoch =
      tuple.id.includes("-ec26-") || tuple.id.includes("-6c78-") || tuple.id.includes("-active-") ||
      tuple.id.includes("-service-role-v1-") || tuple.id.includes("-resource-budget-v1-");
    const hasAccountability = tuple.id.includes("-accountability-v1-") || isServiceRoleEpoch;
    assert.equal(tuple.detectorObligations !== null, hasAccountability, `${tuple.id} obligation identity`);
    assert.equal(
      tuple.serviceRoleTaxonomy !== null,
      isServiceRoleEpoch,
      `${tuple.id} ServiceRole taxonomy identity`
    );
    assert.equal(Object.isFrozen(tuple), true, tuple.id);
    assert.equal(Object.isFrozen(tuple.detectorRegistry), true, tuple.id);
    assert.equal(Object.isFrozen(tuple.detectorVersions), true, tuple.id);
    assert.equal(Object.isFrozen(tuple.trackerCatalog), true, tuple.id);
    assert.equal(tuple.adblockIdentity === null || Object.isFrozen(tuple.adblockIdentity), true, tuple.id);
    assert.equal(Object.isFrozen(tuple.publicLimits), true, tuple.id);
    assert.equal(Object.isFrozen(tuple.runtimeIdentity), true, tuple.id);
    if (tuple.detectorObligations !== null) {
      assert.equal(Object.isFrozen(tuple.detectorObligations), true, tuple.id);
    }
    if (tuple.serviceRoleTaxonomy !== null) {
      assert.equal(Object.isFrozen(tuple.serviceRoleTaxonomy), true, tuple.id);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  assert.throws(() => {
    (NODE_R2_PRODUCER_TUPLES as NodeR2ProducerTuple[]).push(NODE_R2_PRODUCER_TUPLES[0]!);
  }, TypeError);
  assert.throws(() => {
    (NODE_R2_PRODUCER_TUPLES[0] as { methodologyVersion: string }).methodologyVersion = "mutated";
  }, TypeError);
});

test("the detector-v6 identity preserves the v4 resource-budget rows and the closed v5 rows", () => {
  assert.match(NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION, /\+resource-budget-v2(?:\+|$)/);
  assert.match(HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION, /\+resource-budget-v1(?:\+|$)/);
  assert.doesNotMatch(HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION, /resource-budget-v2/);

  const historical = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v4-6c78-tldts7410-lists-2026-08-14"
  );
  const detectorV4 = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v4-6c78-tldts7410-lists-2026-08-15"
  );
  const detectorV5 = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v5-6c78-tldts7410-lists-2026-08-15"
  );
  const detectorV6 = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v6-6c78-tldts7410-lists-2026-08-15"
  );
  const active = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === CURRENT_NODE_LIST_ROW
  );
  assert.equal(historical?.methodologyVersion, HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION);
  assert.equal(
    detectorV4?.methodologyVersion,
    HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION
  );
  assert.equal(detectorV5?.methodologyVersion, HISTORICAL_DETECTOR_V5_NODE_R2_METHODOLOGY_VERSION);
  assert.equal(detectorV6?.methodologyVersion, HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION);
  assert.equal(active?.methodologyVersion, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION);
  // Three registries, three epochs: the v5 row pins the fingerprint-observer@2
  // identity that ran for one day, and the active row must not alias either
  // OLDER closed registry.
  assert.equal(detectorV5?.detectorRegistry.version, "node-detectors-v5");
  assert.equal(detectorV5?.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@2");
  assert.notDeepEqual(detectorV5?.detectorRegistry, detectorV4?.detectorRegistry);
  assert.notDeepEqual(active?.detectorRegistry, detectorV4?.detectorRegistry);
  assert.notDeepEqual(active?.detectorRegistry, detectorV5?.detectorRegistry);
});

test("the gpc-worker-application revision closes the v6 rows and separates them by methodology alone", () => {
  const closedV6 = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v6-6c78-tldts7410-lists-2026-08-15"
  );
  const active = NODE_R2_PRODUCER_TUPLES.find(
    (tuple) => tuple.id === "node-v6-gpc-worker-v2-6c78-tldts7410-lists-2026-08-15"
  );
  assert.notEqual(closedV6, undefined);
  assert.notEqual(active, undefined);
  if (closedV6 === undefined || active === undefined) return;

  // No detector's semantics moved with the worker-application revision, so
  // the registry and detector versions are deliberately shared; the ONLY
  // separator is the methodology component, and the closed literal must
  // never gain it.
  assert.deepEqual(active.detectorRegistry, closedV6.detectorRegistry);
  assert.deepEqual(active.detectorVersions, closedV6.detectorVersions);
  assert.equal(closedV6.detectorRegistry.version, "node-detectors-v6");
  assert.match(active.methodologyVersion, /\+gpc-worker-application-v2$/);
  assert.doesNotMatch(closedV6.methodologyVersion, /gpc-worker-application/);
  assert.notEqual(active.methodologyVersion, closedV6.methodologyVersion);

  // Both epochs replay exactly.
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closedV6)));
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(active)));

  // The v1 mechanism was never a named component: a wire claiming one is an
  // unreviewed producer, not a member of either epoch.
  const namedV1 = runForTuple(closedV6);
  namedV1.provenance.methodologyVersion = `${closedV6.methodologyVersion}+gpc-worker-application-v1`;
  assert.throws(() => assertR2ProducerContract(namedV1), R2ProducerContractError);
});

test("pre-accountability and active accountability fields cannot be mixed", () => {
  const preAccountability = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("pre-accountability-no-adblock")
  );
  const activeAccountability = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("active-no-adblock")
  );
  assert.notEqual(preAccountability, undefined);
  assert.notEqual(activeAccountability, undefined);
  if (preAccountability === undefined || activeAccountability === undefined) return;

  assert.equal(
    NODE_R2_PRODUCER_TUPLES.some(
      (tuple) =>
        tuple.methodologyVersion === activeAccountability.methodologyVersion &&
        tuple.detectorObligations === null
    ),
    false
  );
  assert.equal(
    NODE_R2_PRODUCER_TUPLES.some(
      (tuple) =>
        tuple.methodologyVersion === preAccountability.methodologyVersion &&
        tuple.detectorObligations !== null
    ),
    false
  );

  const preWithActiveMethodology = runForTuple(preAccountability);
  preWithActiveMethodology.provenance.methodologyVersion = activeAccountability.methodologyVersion;
  assert.throws(() => assertR2ProducerContract(preWithActiveMethodology), R2ProducerContractError);

  const activeWithPreMethodology = runForTuple(activeAccountability);
  activeWithPreMethodology.provenance.methodologyVersion = preAccountability.methodologyVersion;
  assert.throws(() => assertR2ProducerContract(activeWithPreMethodology), R2ProducerContractError);

  const preWithActiveRegistry = runForTuple(preAccountability);
  preWithActiveRegistry.provenance.detectorRegistry = { ...activeAccountability.detectorRegistry };
  assert.throws(() => assertR2ProducerContract(preWithActiveRegistry), R2ProducerContractError);

  const activeWithPreRegistry = runForTuple(activeAccountability);
  activeWithPreRegistry.provenance.detectorRegistry = { ...preAccountability.detectorRegistry };
  assert.throws(() => assertR2ProducerContract(activeWithPreRegistry), R2ProducerContractError);

  const preWithActiveDetector = runForTuple(preAccountability);
  preWithActiveDetector.detectors["keystroke-exfiltration"].version =
    activeAccountability.detectorVersions["keystroke-exfiltration"];
  assert.throws(() => assertR2ProducerContract(preWithActiveDetector), R2ProducerContractError);
});

test("the ServiceRole producer epoch cannot be mixed with the prior accountability row", () => {
  const historical = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("accountability-v1-no-adblock")
  );
  const active = NODE_R2_PRODUCER_TUPLES.find((tuple) =>
    tuple.id.endsWith("active-no-adblock")
  );
  assert.notEqual(historical, undefined);
  assert.notEqual(active, undefined);
  if (historical === undefined || active === undefined) return;

  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(historical)));
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(active)));

  const historicalWithActiveMethodology = runForTuple(historical);
  historicalWithActiveMethodology.provenance.methodologyVersion = active.methodologyVersion;
  assert.throws(
    () => assertR2ProducerContract(historicalWithActiveMethodology),
    R2ProducerContractError
  );

  const activeWithHistoricalRegistry = runForTuple(active);
  activeWithHistoricalRegistry.provenance.detectorRegistry = { ...historical.detectorRegistry };
  assert.throws(
    () => assertR2ProducerContract(activeWithHistoricalRegistry),
    R2ProducerContractError
  );

  const activeWithHistoricalCname = runForTuple(active);
  activeWithHistoricalCname.detectors["cname-uncloaking"].version =
    historical.detectorVersions["cname-uncloaking"];
  assert.throws(
    () => assertR2ProducerContract(activeWithHistoricalCname),
    R2ProducerContractError
  );

  const activeWithHistoricalPolicy = runForTuple(active);
  activeWithHistoricalPolicy.detectors["privacy-policy"].version =
    historical.detectorVersions["privacy-policy"];
  assert.throws(
    () => assertR2ProducerContract(activeWithHistoricalPolicy),
    R2ProducerContractError
  );
});

test("normalization registries are frozen arrays, not runtime-mutable Sets", () => {
  for (const registry of [MIGRATABLE_REDACTION_V3_NORMALIZATIONS, SUPERSEDED_R2_NORMALIZATIONS]) {
    assert.equal(Object.isFrozen(registry), true);
    for (const observer of Object.keys(registry) as Array<keyof typeof registry>) {
      assert.equal(Array.isArray(registry[observer]), true);
      assert.equal(Object.isFrozen(registry[observer]), true);
      assert.equal("add" in registry[observer], false);
    }
  }
  assert.equal(
    SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].some((identity) =>
      identity.includes("dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3")
    ),
    true
  );
});

test("Playwright history is exact: 613 is 1.61-only and 68c spans 1.61 and 1.62", () => {
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[N613], [
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION
  ]);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[N68C], [
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION
  ]);
  assert.doesNotThrow(() =>
    assertR2ProducerContract(historicalV4Run(NDBB, HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION))
  );
  assert.doesNotThrow(() =>
    assertR2ProducerContract(historicalV4Run(N613, HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION))
  );
  assert.throws(
    () =>
      assertR2ProducerContract(
        historicalV4Run(N613, HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION)
      ),
    R2ProducerContractError
  );
  assert.doesNotThrow(() =>
    assertR2ProducerContract(historicalV4Run(N68C, HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION))
  );
  assert.doesNotThrow(() =>
    assertR2ProducerContract(
      historicalV4Run(N68C, HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION)
    )
  );
});

test("one-field Node substitutions cannot synthesize an unreviewed producer", () => {
  const mutations: Array<[string, (run: ScanRunV2R2) => void]> = [
    ["normalization", (run) => { run.toolchain.normalizationVersion += "+mixed"; }],
    ["methodology", (run) => { run.provenance.methodologyVersion += "+mixed"; }],
    ["registry version", (run) => { run.provenance.detectorRegistry.version += "-mixed"; }],
    ["registry digest", (run) => { run.provenance.detectorRegistry.digest = "0".repeat(64); }],
    ["tracker source", (run) => { run.toolchain.trackerCatalog.source += " mixed"; }],
    ["tracker version", (run) => { run.toolchain.trackerCatalog.version += "-mixed"; }],
    ["tracker entries", (run) => { run.toolchain.trackerCatalog.entries += 1; }],
    ["tracker digest", (run) => { run.toolchain.trackerCatalog.digest = "0".repeat(64); }],
    ["adblock source", (run) => { if (run.toolchain.adblock) run.toolchain.adblock.source += " mixed"; }],
    ["adblock lists", (run) => { if (run.toolchain.adblock) run.toolchain.adblock.lists += 1; }],
    // `adblock fetchedAt` used to be listed here, on the reasoning that one
    // millisecond off the active snapshot is a near-miss identity rather than a
    // reviewed producer row. That instinct is right, and it still holds for
    // every field below -- but it was aimed at the wrong one.
    //
    // A differing `fetchedAt` with an identical `manifestDigest` is not a near
    // miss. The digest is sha256 over every source's url, byte length and
    // sha256, so it fixes the rule bytes exactly; the timestamp records only
    // when the download happened. Treating it as identity asserted that two
    // reports measured against byte-identical rules were different
    // measurements, which is false, and it made the scheduled refresh fail on
    // every run including the ones where upstream had not moved. A check that
    // cannot pass carries no signal: a real breakage and an ordinary week were
    // indistinguishable.
    //
    // The record this protects is already digest-scoped: THIRD_PARTY_INVENTORY
    // lists each filter source by its url and sha256, so a refetch of identical
    // bytes leaves it exactly as it was. `fetchedAt` stays on the wire as
    // provenance, and the two guards below still reject a moved manifest or
    // engine, which is what makes a genuine rule change a new identity.
    ["adblock digest", (run) => { if (run.toolchain.adblock) run.toolchain.adblock.manifestDigest = "0".repeat(64); }],
    ["adblock engine", (run) => { if (run.toolchain.adblock) run.toolchain.adblock.engineVersion += "-mixed"; }],
    ["source artifact", (run) => { run.provenance.sourceArtifactDigest = "0".repeat(64); }],
    ["automation", (run) => { run.conditions.automation = "brave-pagegraph"; }],
    ["browser", (run) => { run.conditions.browser.name = "brave"; }],
    ["headless", (run) => { run.conditions.headless = false; }],
    ["language", (run) => { run.conditions.language = "fr-FR"; }]
  ];
  for (const id of Object.keys(makeScanRunV2R2().detectors) as Array<keyof ScanRunV2R2["detectors"]>) {
    mutations.push([
      `detector ${id}`,
      (run) => { run.detectors[id] = { ...run.detectors[id], version: `${run.detectors[id].version}-mixed` }; }
    ]);
  }
  for (const [label, mutate] of mutations) rejectsNodeMutation(mutate, label);
});

test("every exact PageGraph normalization row replays and mixed tracker identities fail", () => {
  const fixtureDir = path.join(process.cwd(), "lib", "__fixtures__", "pagegraph");
  const bytes = new Uint8Array(readFileSync(path.join(fixtureDir, "real-wikipedia-2026-07-19.graphml")));
  const metadata = JSON.parse(
    readFileSync(path.join(fixtureDir, "real-wikipedia-2026-07-19.meta.json"), "utf8")
  ) as PageGraphCaptureMetadataV1;
  const active = buildPageGraphScanReportV2R2(bytes, metadata, {
    buildCommit: "a".repeat(40),
    runId: "pagegraph-producer-tuple-test"
  }).run;

  const historicalTracker = {
    source: "Hand-curated service catalog",
    version: "hand-curated-2026.06",
    entries: 133,
    digest: "b7d4991063310a81b56342ca7ad949723e785704326179e1658335d7af2f88cf"
  };
  const pagegraphV3 =
    "redaction-v3+allowlists-v2:042fbfccf7b914479b7100002c5f709b54314606840c4dde50fb2368e23c30e8+public-string-policy-v2:74f1170bbf38a2f85629fa612c01f5da3c0ab1d8f0042f4082eef21815db868c+tldts@7.4.3+pagegraph-request-evidence-v1";
  const accountabilityTracker = {
    source: "Hand-curated service catalog",
    version: "hand-curated-2026.07",
    entries: 137,
    digest: "7cade02ae20c3bb88e28e0de1135ef63c48f586e7196de3c02c13478f70c95bc"
  };
  const serviceRoleTracker = {
    source: "Hand-curated service catalog",
    version: "hand-curated-2026.08",
    entries: 146,
    digest: "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  };
  // Each retired identity replays only with the exact catalog it published
  // under, and any other catalog version mixed into the same row must throw.
  const oracle: Array<{ normalizationVersion: string; catalog: typeof historicalTracker; mixedVersion: string }> = [
    { normalizationVersion: pagegraphV3, catalog: historicalTracker, mixedVersion: "hand-curated-2026.07" },
    {
      normalizationVersion: `${pagegraphV3}+v3-to-v4-ip-port-title@1`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3${PAGEGRAPH_SUFFIX}`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}6e87d9833c274788638c00887eb2dc1f3edd6e45ea5137ac07871279b24ec40b${PAGEGRAPH_SUFFIX}`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}5b1fd8d09fed5a91b2f1e3a395a2a5a6794fc879f05f9eaea1b00652542cf0bd${PAGEGRAPH_SUFFIX}`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a${PAGEGRAPH_SUFFIX}`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23${PAGEGRAPH_SUFFIX}`,
      catalog: historicalTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    {
      normalizationVersion: `${V4_PREFIX}b68c7b0c0312d1ea5799aa491859ff88737e16da2791453b0936a9b4c14d62a7${PAGEGRAPH_SUFFIX}`,
      catalog: accountabilityTracker,
      mixedVersion: "hand-curated-2026.08"
    },
    {
      normalizationVersion: `${V4_PREFIX}ec263b9176229101c26212bf1cef8a04cdeb167777a2f8501a842b4eab53d0ae${PAGEGRAPH_SUFFIX}`,
      catalog: serviceRoleTracker,
      mixedVersion: "hand-curated-2026.07"
    },
    // The 6c78 identity as it stood under tldts@7.4.9. Every retirement adds a
    // row here: the length assertion below pins this oracle to the tuple table
    // minus the single active row.
    {
      normalizationVersion: `${V4_PREFIX}6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266${PAGEGRAPH_SUFFIX}`,
      catalog: serviceRoleTracker,
      mixedVersion: "hand-curated-2026.07"
    }
  ];
  oracle.push({
    normalizationVersion: `${V4_PREFIX}6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  oracle.push({
    normalizationVersion: `${V4_PREFIX}980a41d7ebd83e46269be8565bfa4547185d2282415884d39b7592752064df26+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  oracle.push({
    normalizationVersion: `${V4_PREFIX}42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The cb7064 identity under tldts@7.4.10, closed by the 2026-09 toolchain
  // epoch's public-suffix engine move.
  oracle.push({
    normalizationVersion: `${V4_PREFIX}cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The cb7064 identity under tldts@7.4.13, closed by the four warnings the
  // node-detectors-v10 measurement epoch admits.
  oracle.push({
    normalizationVersion: `${V4_PREFIX}cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The b40a333a identity, closed by the public-string-policy-v4 narrowing.
  oracle.push({
    normalizationVersion: `${V4_PREFIX}b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1`,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The 359b216f identity under the v4 policy name, closed by the
  // node-detectors-v11 widening (the canvas.convertToBlob token and the
  // worker-realm fingerprint loss warning).
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The 63947670 identity, closed by the node-detectors-v12 widening (the
  // storage-snapshot, consent-banner-check, policy-link-search,
  // CNAME-candidate and CNAME-lookup warnings).
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The 344fdfdf identity under tldts@7.4.13, closed by the 2026-10 toolchain
  // epoch's public-suffix engine move.
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The 344fdfdf identity under tldts@7.4.16, closed by the node-detectors-v15
  // widening (the two canvas evidence lines).
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The bc719d41 identity under tldts@7.4.16, closed by the node-detectors-v21
  // widening (the line for shared workers that ended at once).
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The 3a2328d7 identity under tldts@7.4.16, closed by the 2027-01 toolchain
  // epoch's public-suffix engine move.
  oracle.push({
    normalizationVersion: RETIRED_V26_PAGEGRAPH_NORMALIZATION,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  // The public-suffix move to tldts 7.6.8 retires the 7.5.4 row.
  oracle.push({
    normalizationVersion: RETIRED_V35_PAGEGRAPH_NORMALIZATION,
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.6.8+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    catalog: serviceRoleTracker,
    mixedVersion: "hand-curated-2026.07"
  });
  oracle.push({
    normalizationVersion: "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.8+pagegraph-request-evidence-v2+r2-http-status-compat-v1",
    catalog: { source: "Hand-curated service catalog", version: "hand-curated-2026.12", entries: 145,
      digest: "2e0cca30e5b700ff21262eb71b913ac66da74a8415e93f4357eca133a434308e" },
    mixedVersion: "hand-curated-2026.08"
  });
  assert.equal(PAGEGRAPH_R2_PRODUCER_TUPLES.length, oracle.length + 1);
  assert.equal(Object.isFrozen(PAGEGRAPH_R2_PRODUCER_TUPLES), true);
  const activeMethodologySuffix = active.provenance.methodologyVersion.slice(
    PAGEGRAPH_R2_METHODOLOGY_VERSION.length
  );
  for (const { normalizationVersion, catalog, mixedVersion } of oracle) {
    // Replay each retired identity from its own frozen producer row, not the
    // live builder: taking the registry, ledger, and methodology base from the
    // builder would let a future live bump silently restate what these closed
    // rows accept, mirroring the Node remediation replay.
    const frozenTuple = PAGEGRAPH_R2_PRODUCER_TUPLES.find(
      (tuple) => tuple.normalizationVersion === normalizationVersion
    );
    assert.notEqual(
      frozenTuple,
      undefined,
      `no frozen PageGraph producer row for ${normalizationVersion}`
    );
    const run = structuredClone(active);
    run.toolchain.normalizationVersion = normalizationVersion;
    run.toolchain.trackerCatalog = { ...catalog };
    run.provenance.methodologyVersion = `${frozenTuple!.methodologyVersion}${activeMethodologySuffix}`;
    run.provenance.detectorRegistry = { ...frozenTuple!.detectorRegistry };
    run.detectors = structuredClone(frozenTuple!.detectors);
    assert.doesNotThrow(() => assertR2ProducerContract(run), normalizationVersion);
    run.toolchain.trackerCatalog.version = mixedVersion;
    assert.throws(() => assertR2ProducerContract(run), R2ProducerContractError);
  }
  assert.doesNotThrow(() => assertR2ProducerContract(active));
});

test("closed PageGraph epochs are pinned literals that still match the live identity today", () => {
  const closedIds = PAGEGRAPH_R2_PRODUCER_TUPLES.filter(
    (tuple) => tuple.id !== CURRENT_PAGEGRAPH_ROW
  ).map((tuple) => tuple.id);
  assert.equal(closedIds.length > 0, true);
  // (a) The frozen registry digest is this exact hex, and it is the sha256 of
  // the frozen version + ledger, so neither the pin nor its inputs can drift
  // on their own.
  assert.equal(
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST,
    "570dd008086e2ebbee8abfe96ff278c46f6f388bce6363ef3cfc3704bee8a321"
  );
  assert.equal(
    sha256Hex(
      canonicalJson({
        version: HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
        detectors: HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS
      })
    ),
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST
  );
  // (b) The frozen identity deep-equals the live one TODAY. The first real
  // divergence must fail here and force a reviewed decision: freeze a new
  // PageGraph epoch row instead of restating the closed ones.
  const divergence = (field: string): string =>
    `live PageGraph ${field} diverged from the frozen literal pinned by the closed epochs ` +
    `${closedIds.join(", ")}; add a new reviewed epoch row instead of restating them`;
  assert.equal(
    PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
    divergence("detector registry version")
  );
  assert.equal(
    PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST,
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST,
    divergence("detector registry digest")
  );
  assert.equal(
    PAGEGRAPH_R2_DETECTOR_VERSION,
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_VERSION,
    divergence("detector version")
  );
  assert.equal(
    PAGEGRAPH_R2_METHODOLOGY_VERSION,
    HISTORICAL_PAGEGRAPH_R2_METHODOLOGY_VERSION,
    divergence("methodology version")
  );
  assert.deepEqual(
    PAGEGRAPH_R2_EXPECTED_DETECTORS,
    HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS,
    divergence("detector ledger")
  );
  // Every closed row names the frozen identity, never the live constants.
  for (const tuple of PAGEGRAPH_R2_PRODUCER_TUPLES) {
    if (tuple.id === CURRENT_PAGEGRAPH_ROW) continue;
    assert.deepEqual(
      tuple.detectorRegistry,
      {
        version: HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
        digest: HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST
      },
      tuple.id
    );
    assert.deepEqual(tuple.detectors, HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS, tuple.id);
    assert.equal(tuple.methodologyVersion, HISTORICAL_PAGEGRAPH_R2_METHODOLOGY_VERSION, tuple.id);
  }
});

test("every committed managed bundle remains readable through the exact producer rows", () => {
  const reportsDir = path.join(process.cwd(), "public", "reports");
  const files = readdirSync(reportsDir).filter((name) => /^[0-9]{8}-[0-9a-f]{32}\.json$/.test(name));
  // Structural floor only: retention lawfully shrinks the corpus inside
  // reviewed proposals (7-day age, newest generations exempt), so this guards
  // against an empty or misread directory, never against pruning.
  assert.equal(files.length >= 50, true, `expected a populated committed corpus, found ${files.length}`);
  for (const name of files) {
    const reportId = name.slice(0, -".json".length);
    const reportContents = readFileSync(path.join(reportsDir, name), "utf8");
    const sidecarContents = readFileSync(path.join(reportsDir, `${reportId}.provenance.json`), "utf8");
    const sidecar = JSON.parse(sidecarContents) as { createdAt: string; expiresAt: string | null };
    const read = readManagedReport({
      reportId,
      reportContents,
      sidecarContents,
      retention: { createdAt: sidecar.createdAt, expiresAt: sidecar.expiresAt }
    });
    assert.equal(read.ok, true, `${name}: ${read.ok ? "" : read.reason}`);
  }
});

test("a refetched but unchanged Brave snapshot is the same measurement identity", () => {
  // The weekly refresh stamps a fresh `fetchedAt` on every run, even when
  // upstream has not moved a byte. While that field participated in the tuple
  // match, the scheduled job could never pass: the snapshot it produced never
  // equalled the pinned literal, so the refresh was red every week regardless
  // of whether anything had actually changed.
  const tuple = NODE_R2_PRODUCER_TUPLES.find((candidate) => candidate.adblockIdentity !== null);
  assert.ok(tuple, "a Node tuple with an adblock identity is required for this guard");

  const run = runForTuple(tuple!);
  assert.ok(run.toolchain.adblock, "the fixture run must carry an adblock identity");
  run.toolchain.adblock = {
    ...run.toolchain.adblock!,
    fetchedAt: "2099-01-01T00:00:00.000Z"
  };
  assert.notEqual(
    run.toolchain.adblock.fetchedAt,
    tuple!.adblockIdentity!.fetchedAt,
    "the fixture must actually differ in the field under test"
  );
  assert.doesNotThrow(
    () => assertR2ProducerContract(run),
    "a refetch of identical rules must not be treated as a new measurement identity"
  );
});

test("changed Brave rules are still a different measurement identity", () => {
  // The other direction, and the reason the field above can be dropped safely:
  // `manifestDigest` is sha256 over every source's url, bytes and sha256, so it
  // determines the rule content completely. If it moves, the measurement really
  // did change and a reviewed commit is still required.
  const tuple = NODE_R2_PRODUCER_TUPLES.find((candidate) => candidate.adblockIdentity !== null);
  assert.ok(tuple, "a Node tuple with an adblock identity is required for this guard");

  const run = runForTuple(tuple!);
  run.toolchain.adblock = {
    ...run.toolchain.adblock!,
    manifestDigest: "0".repeat(64)
  };
  assert.throws(
    () => assertR2ProducerContract(run),
    R2ProducerContractError,
    "a different rule manifest must not pass as the pinned producer"
  );

  // Same for the engine: identical rules under a different engine version are a
  // different measurement, and dropping fetchedAt must not have loosened this.
  const engineRun = runForTuple(tuple!);
  engineRun.toolchain.adblock = {
    ...engineRun.toolchain.adblock!,
    engineVersion: "adblock-rust-0.0.0-not-the-pinned-engine"
  };
  assert.throws(() => assertR2ProducerContract(engineRun), R2ProducerContractError);
});

// Captured from the deployed 978030c source before refreshing filter inputs.
test("September filter adoption preserves both outgoing production identities exactly", () => {
  const ids = ["node-v10-network-security-active-lists-2026-08-15","node-v10-network-security-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "a10f39d204897537247464e10a1e9dfbef75aedb5794151ed93849665d71871c");
});

// Captured by executing the tables at 32328b2c, the last node-detectors-v8
// source, before the v9 detector epoch closed them.
test("the detectors-v9 epoch preserves every outgoing production identity exactly", () => {
  const ids = ["node-v10-network-security-active-lists-2026-09-07", "node-v10-network-security-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "bf69046092173a1afceb277cd5a960fbe456becb5b3e559ed83776a2526ce688");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-catalog-suffix-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "fdea8ca72fa8fd2e835a3e3be514a9c55705f33134eb809e27d154eb8b4686f8");
});

test("the live Node producer is accepted with and without the Brave lists", () => {
  // Until v11 the active identity had no no-list row of its own: it matched
  // a closed v10 row byte for byte. Once the identity moves, a missing active
  // no-list row would reject every scan that ran without the lists.
  const withLists = makeScanRunV2R2();
  assert.notEqual(withLists.toolchain.adblock, null);
  assert.doesNotThrow(() => assertR2ProducerContract(withLists));
  const withoutLists = makeScanRunV2R2();
  withoutLists.toolchain.adblock = null;
  assert.doesNotThrow(() => assertR2ProducerContract(withoutLists));
  const live = NODE_R2_PRODUCER_TUPLES.filter(
    (tuple) =>
      tuple.normalizationVersion === withLists.toolchain.normalizationVersion &&
      tuple.methodologyVersion === withLists.provenance.methodologyVersion &&
      canonicalJson(tuple.detectorRegistry) === canonicalJson(withLists.provenance.detectorRegistry)
  );
  // Exactly one live row per mode. A list-only adoption leaves the outgoing
  // list row beside them, equal in every other field but closed to its own
  // snapshot, which must name different rules than the live one.
  assert.equal(live.filter((tuple) => tuple.adblockIdentity === null).length, 1);
  assert.equal(live.filter((tuple) => tuple.adblockIdentity === NODE_R2_CURRENT_ADBLOCK_IDENTITY).length, 1);
  for (const tuple of live) {
    if (tuple.adblockIdentity === null || tuple.adblockIdentity === NODE_R2_CURRENT_ADBLOCK_IDENTITY) continue;
    assert.notEqual(tuple.adblockIdentity.manifestDigest, NODE_R2_CURRENT_ADBLOCK_IDENTITY.manifestDigest, tuple.id);
  }
});

test("every closed v4 producer row names a normalization readers still accept", () => {
  // A retired identity stays readable only through SUPERSEDED_R2_NORMALIZATIONS.
  // A closed row whose identity is missing there replays in the producer
  // contract yet fails remediation as an unreviewed identity. v3 identities are
  // governed by the migration table instead.
  for (const [observer, rows] of [
    ["node-playwright", NODE_R2_PRODUCER_TUPLES],
    ["pagegraph-import", PAGEGRAPH_R2_PRODUCER_TUPLES]
  ] as const) {
    for (const tuple of rows) {
      if (tuple.normalizationVersion.startsWith("redaction-v3+")) continue;
      assert.equal(isReadableR2Normalization(observer, tuple.normalizationVersion), true, tuple.id);
    }
  }
});

test("every superseded Node row is paired with its own methodology for remediation replay", () => {
  // Remediation replays each superseded identity once per methodology this map
  // names, so a row missing from the map is never replayed and a map pair with
  // no row replays nothing. Both directions must hold for every retirement.
  const superseded = new Set(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"]);
  for (const tuple of NODE_R2_PRODUCER_TUPLES) {
    if (!superseded.has(tuple.normalizationVersion)) continue;
    assert.equal(
      HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[tuple.normalizationVersion]?.includes(tuple.methodologyVersion),
      true,
      `${tuple.id} is not paired with its methodology`
    );
  }
  for (const [normalization, methodologies] of Object.entries(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION)) {
    for (const methodology of methodologies) {
      assert.equal(
        NODE_R2_PRODUCER_TUPLES.some(
          (tuple) => tuple.normalizationVersion === normalization && tuple.methodologyVersion === methodology
        ),
        true,
        `${normalization} + ${methodology} names no producer row`
      );
    }
  }
});

test("closed v10 reports keep their exact detector identity when v11 moves three detectors", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v10-network-security-active-lists-2026-09-07");
  const current = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v11-detectors-v9-active-lists-2026-09-21");
  assert.ok(closed && current);
  assert.deepEqual(closed.detectorRegistry, {
    version: "node-detectors-v8", digest: "fcd25504e7d18811478b440fbd738a01cacfdb8e4811099edc5be62d84402947"
  });
  assert.deepEqual(current.detectorRegistry, {
    version: "node-detectors-v9", digest: "b15c8281f0db49b91a46427ffee63e44bf7bbbfc0a9878069c2bb1098b6d4715"
  });
  const moved = { "fingerprint-heuristics": ["fingerprint-observer@3", "fingerprint-observer@4"],
    "pixel-events": ["pixel-request-decoder@5", "pixel-request-decoder@6"],
    "privacy-policy": ["policy-text-cross-check@6", "policy-text-cross-check@7"] } as const;
  for (const [id, [before, after]] of Object.entries(moved) as Array<[keyof typeof moved, readonly [string, string]]>) {
    assert.equal(closed.detectorVersions[id], before, id);
    assert.equal(current.detectorVersions[id], after, id);
  }
  assert.equal(closed.methodologyVersion, current.methodologyVersion, "no methodology component moved");
  assert.notEqual(closed.normalizationVersion, current.normalizationVersion, "the admitted listener disclosure widens the vocabulary");
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(closed.normalizationVersion), true);
  // Both rows keep their list snapshot as a literal, never the live constant a
  // later adoption or engine move will change (the digest pins hold their
  // values; this holds their independence). The v11 row followed the live
  // constant until the 2026-09 toolchain epoch closed it.
  assert.notEqual(closed.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notEqual(current.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(closed.adblockIdentity?.fetchedAt, "2026-09-07T04:11:08.142Z");
  assert.equal(current.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_IDENTITY);
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)));
  assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(current)));
  for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
    const hybrid = runForTuple(closed);
    hybrid.detectors[id].version = current.detectorVersions[id];
    assert.throws(() => assertR2ProducerContract(hybrid), R2ProducerContractError, id);
  }
  const relabeled = runForTuple(closed);
  relabeled.toolchain.normalizationVersion = current.normalizationVersion;
  assert.throws(() => assertR2ProducerContract(relabeled), R2ProducerContractError);
});

// Captured by executing the tables at cd43c7bce9a980037a74f7ee2a05b722c2638b17,
// the last source that emitted Playwright 1.62.1, adblock-rust 0.13.2 and
// tldts 7.4.10, before the 2026-09 toolchain epoch closed them.
test("the 2026-09 toolchain epoch preserves every outgoing production identity exactly", () => {
  const ids = ["node-v11-detectors-v9-active-lists-2026-09-21", "node-v11-detectors-v9-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "a5b1a032e702f7e77ad71b4fc5b43afab7f7bfdc8bcda198ab4c379afddc2552");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-listener-warning-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "2085494f53e395f585e6c4edcb2e12f58de29c16e7ae4221ab4bcd3fcde81637");
});

test("closed v11 reports keep their exact toolchain identity when v12 moves Playwright, adblock-rust and tldts", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v11-detectors-v9-active-lists-2026-09-21");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v11-detectors-v9-active-no-adblock");
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v12-toolchain-2026-09-active-lists-2026-09-21");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v12-toolchain-2026-09-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  // No detector moved: every detector field is equal. The v12 rows were
  // closed by node-detectors-v10 onto the same frozen node-detectors-v9
  // fields, so neither closed pair may hold the live objects.
  for (const field of ["detectorRegistry", "detectorVersions", "detectorStatusContractVersion", "detectorObligations",
    "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
    assert.deepEqual(closedLists[field], currentLists[field], field);
    assert.deepEqual(closedBare[field], currentBare[field], field);
  }
  for (const closed of [closedLists, closedBare, currentLists, currentBare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  // The methodology differs only in its engine and browser components. Both
  // sides are closed literals now, so the comparison names the exact versions.
  assert.equal(
    closedLists.methodologyVersion
      .replace("-adblock-rust-0.13.2-", "-adblock-rust-0.13.3-")
      .replace("-playwright-1.62.1+", "-playwright-1.63.0+"),
    currentLists.methodologyVersion
  );
  assert.notEqual(closedLists.methodologyVersion, currentLists.methodologyVersion);
  assert.equal(closedBare.methodologyVersion, closedLists.methodologyVersion);
  assert.equal(currentBare.methodologyVersion, currentLists.methodologyVersion);
  // The normalization differs only in its public-suffix engine, and the
  // outgoing one stays readable as a superseded identity for both observers.
  assert.equal(
    closedLists.normalizationVersion.replace("+tldts@7.4.10+", "+tldts@7.4.13+"),
    currentLists.normalizationVersion
  );
  assert.notEqual(closedLists.normalizationVersion, currentLists.normalizationVersion);
  assert.equal(closedBare.normalizationVersion, closedLists.normalizationVersion);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(closedLists.normalizationVersion), true);
  assert.equal(
    SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(
      closedLists.normalizationVersion.replace("+node-evidence-policy-v1+", "+pagegraph-request-evidence-v1+")
    ),
    true
  );
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[closedLists.normalizationVersion], [
    closedLists.methodologyVersion
  ]);
  // The list snapshot is the same; only the engine that applied it moved. Each
  // closed row names its engine as a literal, and neither follows the live
  // constant.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_IDENTITY);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(currentLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.deepEqual(
    { ...closedLists.adblockIdentity, engineVersion: "adblock-rust-0.13.3" },
    { ...currentLists.adblockIdentity }
  );
  assert.equal(closedLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.2");
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(currentBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, currentLists, currentBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // A report mixing any one moved component into the v11 identity, or the v11
  // one into the v12 identity, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2) => void]> = [
    ["v12 methodology", (run) => { run.provenance.methodologyVersion = currentLists.methodologyVersion; }],
    ["v12 normalization", (run) => { run.toolchain.normalizationVersion = currentLists.normalizationVersion; }],
    ["v12 engine", (run) => { run.toolchain.adblock = { ...currentLists.adblockIdentity! }; }]
  ];
  for (const [label, mutate] of hybrids) {
    const hybrid = runForTuple(closedLists);
    mutate(hybrid);
    assert.throws(() => assertR2ProducerContract(hybrid), R2ProducerContractError, label);
  }
  const backdated = runForTuple(currentLists);
  backdated.toolchain.adblock = { ...closedLists.adblockIdentity! };
  assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, "v11 engine on the v12 identity");
});

// Captured by executing the tables at 59ad6f52b3cd3066c1d97e3e82ae94ba3ed6fb04,
// the last source before the node-detectors-v10 measurement epoch closed them;
// the tables at c8b189ac59f50121e6f1777dabe12ba4854f6090, which deployed the
// 2026-09 toolchain epoch, produce the same rows byte for byte.
test("the node-detectors-v10 measurement epoch preserves every outgoing production identity exactly", () => {
  const ids = ["node-v12-toolchain-2026-09-active-lists-2026-09-21", "node-v12-toolchain-2026-09-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "f65eeef5ee6add4dae9dcdca8d7ef13f9430659818a2ac51dfdf63c2daa29048");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-tldts7413-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "ab4993e73277d2b2ce6006ff73a6e3475e97699301465695cfe2ce5e56a61806");
});

test("closed v12 reports keep their exact identity when v13 moves the methodology, the keystroke detector and the policy digest", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v12-toolchain-2026-09-active-lists-2026-09-21");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v12-toolchain-2026-09-active-no-adblock");
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v13-detectors-v10-active-lists-2026-09-21");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v13-detectors-v10-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  // Detectors: only the keystroke detector and the registry moved.
  assert.deepEqual(closedLists.detectorRegistry, {
    version: "node-detectors-v9", digest: "b15c8281f0db49b91a46427ffee63e44bf7bbbfc0a9878069c2bb1098b6d4715"
  });
  assert.deepEqual(currentLists.detectorRegistry, {
    version: "node-detectors-v10", digest: "6f8d32c39564e962b50e18ac72c414752154d533df1d1157131feed703e55657"
  });
  assert.equal(closedLists.detectorVersions["keystroke-exfiltration"], "synthetic-sentinel@4");
  assert.equal(currentLists.detectorVersions["keystroke-exfiltration"], "synthetic-sentinel@5");
  assert.deepEqual(
    { ...closedLists.detectorVersions, "keystroke-exfiltration": currentLists.detectorVersions["keystroke-exfiltration"] },
    { ...currentLists.detectorVersions }
  );
  for (const field of ["detectorStatusContractVersion", "detectorObligations", "serviceRoleTaxonomy", "trackerCatalog",
    "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
    assert.deepEqual(closedLists[field], currentLists[field], field);
    assert.deepEqual(closedBare[field], currentBare[field], field);
  }
  // The v13 rows were closed by public-string-policy-v4 onto their own frozen
  // node-detectors-v10 fields, so neither closed pair may hold the live
  // objects.
  for (const closed of [closedLists, closedBare, currentLists, currentBare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  // The methodology differs in exactly four components and nothing else. Both
  // sides are closed literals now, so the comparison names the exact versions.
  assert.equal(
    closedLists.methodologyVersion
      .replace("+subject-validity-v3+", "+subject-validity-v4+")
      .replace("+consent-r2-v4+", "+consent-r2-v5+")
      .replace("+gpc-worker-application-v2+", "+gpc-worker-application-v3+")
      .replace("+active-probe-v2+", "+active-probe-v3+"),
    currentLists.methodologyVersion
  );
  assert.equal(closedBare.methodologyVersion, closedLists.methodologyVersion);
  // The normalization differs only in its public-string policy digest (an
  // admitted-string widening), and the outgoing one stays readable for both
  // observers and replays with its one methodology.
  assert.equal(
    closedLists.normalizationVersion.replace(
      ":cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+",
      ":b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+"
    ),
    currentLists.normalizationVersion
  );
  assert.notEqual(closedLists.normalizationVersion, currentLists.normalizationVersion);
  assert.equal(closedBare.normalizationVersion, closedLists.normalizationVersion);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(closedLists.normalizationVersion), true);
  assert.equal(
    SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(
      closedLists.normalizationVersion.replace("+node-evidence-policy-v1+", "+pagegraph-request-evidence-v1+")
    ),
    true
  );
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[closedLists.normalizationVersion], [
    closedLists.methodologyVersion
  ]);
  // Neither the lists nor the engine moved: both closed rows hold the one
  // frozen copy, equal to the live constant today but never that object.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(currentLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(currentBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, currentLists, currentBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // A report mixing any one moved component across the two identities, in
  // either direction, matches no row.
  const hybrids: Array<[string, NodeR2ProducerTuple, NodeR2ProducerTuple, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["methodology", closedLists, currentLists, (run, from) => { run.provenance.methodologyVersion = from.methodologyVersion; }],
    ["normalization", closedLists, currentLists, (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }],
    ["registry", closedLists, currentLists, (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["keystroke version", closedLists, currentLists, (run, from) => {
      run.detectors["keystroke-exfiltration"].version = from.detectorVersions["keystroke-exfiltration"];
    }]
  ];
  for (const [label, closed, current, mutate] of hybrids) {
    const forward = runForTuple(closed);
    mutate(forward, current);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v13 ${label} on the v12 identity`);
    const backdated = runForTuple(current);
    mutate(backdated, closed);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v12 ${label} on the v13 identity`);
  }
});

// Captured by executing the tables at 6c4698f7dd70307e513a12e6ac3631823331f5de,
// the last source before public-string-policy-v4 closed them.
test("the public-string-policy-v4 narrowing preserves every outgoing production identity exactly", () => {
  const ids = ["node-v13-detectors-v10-active-lists-2026-09-21", "node-v13-detectors-v10-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "440b4a1a032288686a4c4c295d98e48b225f3e175b2a96ec2f543916c46cab95");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-listener-withheld-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "81bb9ed8b59a846ff833ce1ec3f23db4374b9e9ea576e98ae48bd99342ae51a7");
});

test("closed v13 reports keep their exact identity when v14 moves only the public-string policy", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v13-detectors-v10-active-lists-2026-09-21");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v13-detectors-v10-active-no-adblock");
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v14-public-string-policy-v4-active-lists-2026-09-21");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v14-public-string-policy-v4-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  // Nothing but the normalization moved: every other field is equal...
  for (const field of ["methodologyVersion", "detectorRegistry", "detectorVersions", "detectorStatusContractVersion",
    "detectorObligations", "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion",
    "runtimeIdentity"] as const) {
    assert.deepEqual(closedLists[field], currentLists[field], field);
    assert.deepEqual(closedBare[field], currentBare[field], field);
  }
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(currentBare.adblockIdentity, null);
  // ...and both pairs are closed now, onto the one frozen node-detectors-v10
  // field set, so neither may hold the live objects. Value equality alone
  // cannot tell a closed row from one that follows the live constants, so the
  // sha256 pins cannot either; only these reference checks and the source
  // check below can.
  for (const closed of [closedLists, closedBare, currentLists, currentBare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  assert.notEqual(currentLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  // The normalization differs only in the public-string policy, version and
  // digest; the outgoing one stays readable for both observers and replays
  // with its one methodology. Both sides are closed literals now.
  assert.equal(
    closedLists.normalizationVersion.replace(
      "+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+",
      "+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+"
    ),
    currentLists.normalizationVersion
  );
  assert.notEqual(closedLists.normalizationVersion, currentLists.normalizationVersion);
  assert.equal(closedBare.normalizationVersion, closedLists.normalizationVersion);
  assert.equal(currentBare.normalizationVersion, currentLists.normalizationVersion);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(closedLists.normalizationVersion), true);
  const closedPageGraph = closedLists.normalizationVersion.replace("+node-evidence-policy-v1+", "+pagegraph-request-evidence-v1+");
  const currentPageGraph = currentLists.normalizationVersion.replace("+node-evidence-policy-v1+", "+pagegraph-request-evidence-v1+");
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(closedPageGraph), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[closedLists.normalizationVersion], [
    closedLists.methodologyVersion
  ]);
  for (const tuple of [closedLists, closedBare, currentLists, currentBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // Both PageGraph rows are frozen, each to its own normalization literal.
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-listener-withheld-active");
  const currentPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-public-string-policy-v4-active");
  assert.ok(closedPageGraphRow && currentPageGraphRow);
  assert.equal(closedPageGraphRow.normalizationVersion, closedPageGraph);
  assert.equal(currentPageGraphRow.normalizationVersion, currentPageGraph);
  assert.deepEqual(closedPageGraphRow.trackerCatalog, currentPageGraphRow.trackerCatalog);

  // Each run replays, but one comparison may not pair them: a normalization
  // change rewrites hosts, and a pair across it is ineligible for every family
  // rather than compared as if the two visits were sanitized alike.
  const earlier = runForTuple(closedLists);
  earlier.runId = "retired-policy";
  earlier.startedAt = "2026-09-24T10:00:00.000Z";
  const later = runForTuple(currentLists);
  later.runId = "current-policy";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "policy-v4" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
  const control = runForTuple(currentLists);
  control.runId = "current-policy-earlier";
  control.startedAt = "2026-09-24T10:00:00.000Z";
  const same = evaluateComparabilityR2({ kind: "temporal", pairId: "policy-v4" }, control, later);
  for (const [family, verdict] of Object.entries(same.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
  }
});

// Captured by executing the tables at 89ae341f26a1ba10fbff4106d413fb22dccb0b2a,
// the main and production tip and the last source before the node-detectors-v11
// measurement epoch closed them.
test("the node-detectors-v11 measurement epoch preserves every outgoing production identity exactly", () => {
  const ids = ["node-v14-public-string-policy-v4-active-lists-2026-09-21", "node-v14-public-string-policy-v4-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "d3e06fbe8cf7cb924bbe68c94ac3b9d4b320b11abe602de1592bda64b1903e61");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-public-string-policy-v4-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "b1c07862469fa1f8adbb68eae6383ee3d1c91138bdaf871fc6168f520a73013c");
});

// The v15 normalizations, which node-detectors-v12 retired, and the five
// fixed warnings whose admission retired them.
const RETIRED_V15_NODE_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
const RETIRED_V15_PAGEGRAPH_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
const NODE_DETECTORS_V12_ADMITTED_WARNINGS: readonly string[] = [
  STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING,
  CONSENT_BANNER_CHECK_INCOMPLETE_WARNING,
  POLICY_LINK_SEARCH_INCOMPLETE_WARNING,
  CNAME_CANDIDATES_OMITTED_WARNING,
  CNAME_LOOKUP_FAILED_WARNING
];
// The two lines node-detectors-v15 admitted for fingerprint-observer@7.
const NODE_DETECTORS_V15_ADMITTED_WARNINGS: readonly string[] = [
  FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING
];
// The v16 normalizations, which the 2026-10 toolchain epoch retired by moving
// the public-suffix engine from tldts@7.4.13 to tldts@7.4.16.
const RETIRED_V16_NODE_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
// The normalization the v17, v18 and v19 rows ran, retired by
// node-detectors-v15's widening, and the policy digest v16 through v19
// declared.
const RETIRED_V17_NODE_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
const RETIRED_V17_PAGEGRAPH_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
const V16_PUBLIC_STRING_POLICY_DIGEST = "344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563";
// The normalization the v20 to v25 rows ran, retired by node-detectors-v21's
// widening, and the policy digest node-detectors-v15 to v20 declared.
const RETIRED_V20_NODE_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
const RETIRED_V20_PAGEGRAPH_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
const V20_PUBLIC_STRING_POLICY_DIGEST = "bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e";
// The isScannerWarning label every digest before node-detectors-v21 hashed;
// that epoch's widening is its move to scanner-warning-patterns-v10, so each
// older digest is recomputed with it restored.
const V20_DYNAMIC_WARNING_PATTERNS_LABEL = "scanner-warning-patterns-v9";
const RETIRED_V16_PAGEGRAPH_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
// The methodology the v15 to v28 rows ran, with Playwright 1.63.0, which the
// 2026-11 toolchain epoch retired by moving only its Playwright component to
// 1.64.1. The live constant named it until then.
const RETIRED_V15_NODE_METHODOLOGY =
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// The methodology the two v29 rows and the two v30 rows name, with
// adblock-rust 0.13.3 and Playwright 1.64.1. node-detectors-v24 kept it, and
// the 2026-12 toolchain epoch retired it by moving its ad-block engine
// component to 0.13.5 and its Playwright component to 1.65.0. The live
// constant named it until then.
const RETIRED_V29_NODE_METHODOLOGY =
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// The methodology the v31 to v34 rows name, with adblock-rust 0.13.5 and
// Playwright 1.65.0, and the base it extends (the v1 token and corpus line
// key). node-detectors-v25, v26 and v27 kept it, and the 2027-01 toolchain
// epoch retired it by moving its Playwright component to 1.65.1. The live
// constants named it until then.
const RETIRED_V31_NODE_METHODOLOGY =
  "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
const RETIRED_V31_NODE_SCANNER_METHODOLOGY =
  "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2";
// The normalization the v26 to v34 rows ran (the 3a2328d7 policy digest under
// tldts@7.4.16), and its PageGraph sibling, retired by the 2027-01 toolchain
// epoch's move of the public-suffix engine to tldts@7.5.4.
const RETIRED_V26_NODE_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
const RETIRED_V26_PAGEGRAPH_NORMALIZATION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1";

// The v35 producer only changed the Playwright and suffix versions from v34.
const RETIRED_V35_NODE_METHODOLOGY = RETIRED_V31_NODE_METHODOLOGY.replace("-playwright-1.65.0+", "-playwright-1.65.1+");
const RETIRED_V35_NODE_SCANNER_METHODOLOGY = RETIRED_V31_NODE_SCANNER_METHODOLOGY.replace("-playwright-1.65.0+", "-playwright-1.65.1+");
const RETIRED_V35_NODE_NORMALIZATION = RETIRED_V26_NODE_NORMALIZATION.replace("+tldts@7.4.16+", "+tldts@7.5.4+");
const RETIRED_V35_PAGEGRAPH_NORMALIZATION = RETIRED_V26_PAGEGRAPH_NORMALIZATION.replace("+tldts@7.4.16+", "+tldts@7.5.4+");

test("closed v14 reports keep their exact identity when v15 moves the methodology, the fingerprint observer and the policy digest", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v14-public-string-policy-v4-active-lists-2026-09-21");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v14-public-string-policy-v4-active-no-adblock");
  // The v15 list row as it was deployed, with the September 21 lists; the
  // September 28 list adoption closed it, and node-detectors-v12 closed the
  // no-list row.
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-lists-2026-09-21");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  assert.equal(live.methodologyVersion, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION);
  assert.equal(live.normalizationVersion, NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION);
  assert.equal(live.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  // node-detectors-v12 kept the methodology and retired the v15
  // normalization, so the closed v15 rows name that literal. The 2026-11
  // toolchain epoch has since retired the methodology too.
  assert.equal(currentLists.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
  assert.notEqual(currentLists.methodologyVersion, live.methodologyVersion);
  assert.equal(currentLists.normalizationVersion, RETIRED_V15_NODE_NORMALIZATION);
  assert.notEqual(currentLists.normalizationVersion, live.normalizationVersion);
  // Detectors: only the fingerprint observer and the registry moved.
  assert.deepEqual(closedLists.detectorRegistry, {
    version: "node-detectors-v10", digest: "6f8d32c39564e962b50e18ac72c414752154d533df1d1157131feed703e55657"
  });
  assert.deepEqual(currentLists.detectorRegistry, {
    version: "node-detectors-v11", digest: "80209bf72ba24bc29b3f3526fe4ed9cbc09c4e230fbdb3be0ad61092683ae22a"
  });
  assert.equal(closedLists.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@4");
  assert.equal(currentLists.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@5");
  assert.deepEqual(
    { ...closedLists.detectorVersions, "fingerprint-heuristics": currentLists.detectorVersions["fingerprint-heuristics"] },
    { ...currentLists.detectorVersions }
  );
  for (const field of ["detectorStatusContractVersion", "detectorObligations", "serviceRoleTaxonomy", "trackerCatalog",
    "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
    assert.deepEqual(closedLists[field], currentLists[field], field);
    assert.deepEqual(closedBare[field], currentBare[field], field);
  }
  // The closed rows hold their own frozen copies, never the live objects.
  for (const closed of [closedLists, closedBare, currentLists]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  // The methodology gains exactly two components and nothing else moves:
  // fingerprint-surface-v2 in the base, after detector-coverage-v2, and
  // worker-fingerprint-v1 at the end of the r2 suffix. The outgoing base is a
  // strict prefix of the new one, so the outgoing literal is spelled out here
  // rather than derived from the live string.
  assert.equal(
    closedLists.methodologyVersion,
    "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1"
  );
  assert.equal(
    `${closedLists.methodologyVersion.replace("+detector-coverage-v2+", "+detector-coverage-v2+fingerprint-surface-v2+")}+worker-fingerprint-v1`,
    currentLists.methodologyVersion
  );
  assert.equal(closedBare.methodologyVersion, closedLists.methodologyVersion);
  assert.equal(currentBare.methodologyVersion, currentLists.methodologyVersion);
  // The normalization differs only in its public-string policy digest, under
  // the same v4 policy name: a widening that admits one fingerprint token and
  // one fixed warning. The outgoing literal stays readable for both observers
  // and replays with its one methodology.
  const retiredNode =
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
  const retiredPageGraph =
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
  assert.equal(closedLists.normalizationVersion, retiredNode);
  assert.equal(closedBare.normalizationVersion, retiredNode);
  assert.equal(
    retiredNode.replace(
      ":359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+",
      ":63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+"
    ),
    currentLists.normalizationVersion
  );
  assert.notEqual(PUBLIC_STRING_POLICY_DIGEST, "359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc");
  // The widening is exactly those two admissions. Taking the worker realm
  // line out of the fixed warnings and the canvas.convertToBlob token out of
  // both vocabulary arrays recomputes the outgoing digest, so nothing an older
  // pass admitted was removed and nothing else was added, which is what lets
  // the superseded entry below stay readable without remediation. The epoch
  // declares one combined widening from the deployed identity; the digest
  // with the token alone was never deployed and has no entry. The warnings
  // node-detectors-v12 and node-detectors-v15 admitted later come out first.
  const inputs = beforeObservationPolicy();
  const withoutToken = (apis: readonly string[]) => apis.filter((api) => api !== "canvas.convertToBlob");
  const outgoingInputs = {
    ...inputs,
    dynamicWarningPatterns: V20_DYNAMIC_WARNING_PATTERNS_LABEL,
    fixedWarnings: inputs.fixedWarnings.filter(
      (warning) =>
        warning !== FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING &&
        !NODE_DETECTORS_V12_ADMITTED_WARNINGS.includes(warning) &&
        !NODE_DETECTORS_V15_ADMITTED_WARNINGS.includes(warning)
    ),
    fingerprintVocabulary: {
      ...inputs.fingerprintVocabulary,
      eventApis: withoutToken(inputs.fingerprintVocabulary.eventApis),
      canvasReadApis: withoutToken(inputs.fingerprintVocabulary.canvasReadApis)
    }
  };
  assert.equal(
    outgoingInputs.fixedWarnings.length,
    inputs.fixedWarnings.length - 1 - NODE_DETECTORS_V12_ADMITTED_WARNINGS.length - NODE_DETECTORS_V15_ADMITTED_WARNINGS.length
  );
  assert.equal(outgoingInputs.fingerprintVocabulary.eventApis.length, inputs.fingerprintVocabulary.eventApis.length - 1);
  assert.equal(
    outgoingInputs.fingerprintVocabulary.canvasReadApis.length,
    inputs.fingerprintVocabulary.canvasReadApis.length - 1
  );
  assert.equal(
    sha256Hex(canonicalJson(outgoingInputs)),
    "359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc"
  );
  for (const observer of ["node-playwright", "pagegraph-import"] as const) {
    assert.equal(
      SUPERSEDED_R2_NORMALIZATIONS[observer].some((identity) =>
        identity.includes(":7fd4ef7683c946b8bf5e3e7c6d1e934f5ea12c6b8e25e4a065c50f5d16be69f5+")
      ),
      false,
      observer
    );
  }
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(retiredNode), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(retiredPageGraph), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[retiredNode], [closedLists.methodologyVersion]);
  // Neither the lists nor the engine moved in this epoch: both list rows hold
  // the one frozen copy of the September 21 snapshot, never the live constant,
  // which the September 28 adoption has since moved.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(currentBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, currentLists, currentBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // Both PageGraph rows are frozen now, each to its own normalization
  // literal and a catalog copy, never the live one.
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-public-string-policy-v4-active");
  const currentPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-convert-to-blob-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_PAGEGRAPH_ROW);
  assert.ok(closedPageGraphRow && currentPageGraphRow && livePageGraphRow);
  assert.equal(closedPageGraphRow.normalizationVersion, retiredPageGraph);
  assert.equal(currentPageGraphRow.normalizationVersion, RETIRED_V15_PAGEGRAPH_NORMALIZATION);
  assert.deepEqual(closedPageGraphRow.trackerCatalog, currentPageGraphRow.trackerCatalog);
  for (const row of [closedPageGraphRow, currentPageGraphRow]) {
    assert.notEqual(row.trackerCatalog, livePageGraphRow.trackerCatalog, row.id);
  }
  // A report mixing any one moved component across the two identities, in
  // either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["methodology", (run, from) => { run.provenance.methodologyVersion = from.methodologyVersion; }],
    ["normalization", (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }],
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["fingerprint version", (run, from) => {
      run.detectors["fingerprint-heuristics"].version = from.detectorVersions["fingerprint-heuristics"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    const forward = runForTuple(closedLists);
    mutate(forward, currentLists);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v15 ${label} on the v14 identity`);
    const backdated = runForTuple(currentLists);
    mutate(backdated, closedLists);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v14 ${label} on the v15 identity`);
  }
  // One comparison may not pair them: the normalization moved, so a pair
  // across it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "fingerprint-surface-v1";
  earlier.startedAt = "2026-09-25T10:00:00.000Z";
  const later = runForTuple(currentLists);
  later.runId = "fingerprint-surface-v2";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v11" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// Captured by executing the tables at d8a9560efa27614f17729a4f12f3475f8424befb,
// the source the September 28 list adoption was prepared on, and again at
// e287bc3558cb5f8d913421b4d8c4448bdd5ca7a3, the next main commit, which changes
// only a test and gives the same digest. Both still emit the v15 list row from
// the live constants.
test("the September 28 list adoption preserves the outgoing list producer exactly", () => {
  const ids = ["node-v15-detectors-v11-active-lists-2026-09-21"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "4e80990dd6c5f373de0b8d197b579b4e8e0f363df1aab59c6a67701441503cfd");
});

test("closed v15 reports keep their September 21 lists when the September 28 lists replace them", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-lists-2026-09-21");
  // The v15 list row as the adoption deployed it, and the v15 no-list row;
  // node-detectors-v12 has since closed both.
  const adopted = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-lists-2026-09-28");
  const bare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closed && adopted && bare && live);
  // Only the list snapshot moved. The closed row equals the adopted list row
  // in every other field, and the no-list row is that same producer, not
  // re-minted by a list-only adoption.
  const withoutLists = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutLists(closed), withoutLists(adopted));
  assert.deepEqual(withoutLists(bare), withoutLists(adopted));
  assert.equal(bare.adblockIdentity, null);
  // node-detectors-v12 retired the normalization all three ran and kept the
  // methodology.
  assert.equal(adopted.normalizationVersion, RETIRED_V15_NODE_NORMALIZATION);
  assert.notEqual(adopted.normalizationVersion, NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION);
  assert.equal(adopted.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
  // The closed rows hold their own frozen copies, never the live objects, so
  // value equality cannot become drift when an epoch moves them.
  for (const tuple of [closed, adopted, bare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(tuple[field], live[field], `${tuple.id} ${field} aliases the live object`);
    }
  }
  // The rules moved and the engine did not. The closed row names the frozen
  // September 21 copy under adblock-rust 0.13.3; the adopted row names the
  // frozen September 28 copy, equal to the live constant the v16 row follows.
  assert.equal(closed.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(closed.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(adopted.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(live.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.deepEqual({ ...adopted.adblockIdentity }, {
    source: "Brave default ad-block lists",
    lists: 31,
    fetchedAt: "2026-09-28T13:50:37.752Z",
    manifestDigest: "2e8c9278c65ff2872c7cefacf0ea485dba9c93bab01bdd954aeddabe49d49668",
    engineVersion: "adblock-rust-0.13.3"
  });
  assert.notEqual(closed.adblockIdentity?.manifestDigest, adopted.adblockIdentity?.manifestDigest);
  assert.equal(closed.adblockIdentity?.engineVersion, adopted.adblockIdentity?.engineVersion);
  for (const tuple of [closed, adopted, bare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
});

// Captured by executing the tables at 0cf2f128af21182eacf5631daf6262ccbbff70fb,
// the main and production tip and the last source that emitted both v15 rows
// from the live constants, before node-detectors-v12 closed them. The
// PageGraph row that producer ran was captured at cb3ef421 (main) and again at
// 8b2256cf, the last commit of this epoch that still emitted it from the live
// constants, with the same digest.
test("the node-detectors-v12 epoch preserves the outgoing v15 producer exactly", () => {
  const ids = ["node-v15-detectors-v11-active-lists-2026-09-28", "node-v15-detectors-v11-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "af92868829084faa53414c2498587436b97266637f1ea663333ed901482995d9");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-convert-to-blob-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "619d0d4a7bd2a88a165a06ee68eb79724b1dd6d3dfe479f209eeff170e8ef9f1");
});

test("closed v15 reports keep their exact identity when v16 moves four detectors, the obligations and the policy digest", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v15-detectors-v11-active-no-adblock");
  // The v16 rows as node-detectors-v12 deployed them; the 2026-10 toolchain
  // epoch has since closed both, so each names its literals.
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v16-detectors-v12-active-lists-2026-09-28");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v16-detectors-v12-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  // node-detectors-v12 kept the methodology, which the live constant still
  // names, and ran the 344fdfdf normalization under tldts@7.4.13, which the
  // 2026-10 toolchain epoch retired.
  assert.equal(currentLists.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
  assert.equal(currentLists.normalizationVersion, RETIRED_V16_NODE_NORMALIZATION);
  assert.notEqual(currentLists.normalizationVersion, NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(currentLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(currentBare.adblockIdentity, null);
  // Detectors: the policy cross-check (undici 8 and pdf.js 6.3), and the
  // consent banner, CNAME and fingerprint detectors, which end partial rather
  // than failed beside the evidence they kept, with the registry.
  const moved = {
    "privacy-policy": ["policy-text-cross-check@7", "policy-text-cross-check@8"],
    "consent-banner": ["consent-control-and-state@2", "consent-control-and-state@3"],
    "cname-uncloaking": ["dns-cname-chain@4", "dns-cname-chain@5"],
    "fingerprint-heuristics": ["fingerprint-observer@5", "fingerprint-observer@6"]
  } as const;
  for (const [closed, current] of [[closedLists, currentLists], [closedBare, currentBare]] as const) {
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v11", digest: "80209bf72ba24bc29b3f3526fe4ed9cbc09c4e230fbdb3be0ad61092683ae22a"
    });
    assert.deepEqual(current.detectorRegistry, {
      version: "node-detectors-v12", digest: "30a670c81952b0bac4c9bf668867fbce6cb868e39b9ffd6a3970e3b605dcda88"
    });
    for (const [detector, [before, after]] of Object.entries(moved) as Array<[keyof typeof moved, readonly [string, string]]>) {
      assert.equal(closed.detectorVersions[detector], before, `${closed.id} ${detector}`);
      assert.equal(current.detectorVersions[detector], after, `${current.id} ${detector}`);
    }
    assert.deepEqual(
      {
        ...closed.detectorVersions,
        ...Object.fromEntries(Object.entries(moved).map(([detector, [, after]]) => [detector, after]))
      },
      { ...current.detectorVersions }
    );
    // The obligations move to detector-obligations-v2, which adds the one row
    // the CNAME detector's new partial outcome needs.
    assert.deepEqual(closed.detectorObligations, {
      version: "detector-obligations-v1", digest: "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
    });
    assert.deepEqual(current.detectorObligations, {
      version: "detector-obligations-v2", digest: "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
    });
    // The normalization differs only in its public-string policy digest.
    assert.equal(closed.normalizationVersion, RETIRED_V15_NODE_NORMALIZATION);
    assert.equal(
      closed.normalizationVersion.replace(
        ":63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+",
        `:${V16_PUBLIC_STRING_POLICY_DIGEST}+`
      ),
      current.normalizationVersion
    );
    // Nothing else moved: the methodology, the lists and every other field
    // are equal.
    for (const field of ["methodologyVersion", "detectorStatusContractVersion", "serviceRoleTaxonomy",
      "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], current[field], `${closed.id} ${field}`);
    }
    // Both rows hold their own frozen copies: never each other's, and never
    // the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], current[field], `${closed.id} ${field} aliases the v16 copy`);
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
      assert.notEqual(current[field], live[field], `${current.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(current)), current.id);
  }
  assert.notEqual(PUBLIC_STRING_POLICY_DIGEST, "63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366");
  // The widening is exactly the five admitted warnings: taking them (and the
  // two node-detectors-v15 admitted later) out of the fixed warnings
  // recomputes the outgoing digest, so nothing an older pass admitted was
  // removed and nothing else was added, which is what lets the superseded
  // entries stay readable without remediation.
  const inputs = beforeObservationPolicy();
  const outgoingInputs = {
    ...inputs,
    dynamicWarningPatterns: V20_DYNAMIC_WARNING_PATTERNS_LABEL,
    fixedWarnings: inputs.fixedWarnings.filter(
      (warning) => !NODE_DETECTORS_V12_ADMITTED_WARNINGS.includes(warning) && !NODE_DETECTORS_V15_ADMITTED_WARNINGS.includes(warning)
    )
  };
  assert.equal(
    outgoingInputs.fixedWarnings.length,
    inputs.fixedWarnings.length - NODE_DETECTORS_V12_ADMITTED_WARNINGS.length - NODE_DETECTORS_V15_ADMITTED_WARNINGS.length
  );
  assert.equal(
    sha256Hex(canonicalJson(outgoingInputs)),
    "63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366"
  );
  // The outgoing identity stays readable for both observers, and replays with
  // the one methodology every v15 row ran, the September 21 list row included.
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V15_NODE_NORMALIZATION), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V15_PAGEGRAPH_NORMALIZATION), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V15_NODE_NORMALIZATION], [
    closedLists.methodologyVersion
  ]);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.normalizationVersion === RETIRED_V15_NODE_NORMALIZATION).map((tuple) => tuple.id),
    [
      "node-v15-detectors-v11-active-lists-2026-09-21",
      "node-v15-detectors-v11-active-lists-2026-09-28",
      "node-v15-detectors-v11-active-no-adblock"
    ]
  );
  // The closed list row names the frozen September 28 copy, which equals the
  // live constant today but is never that object.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  // The PageGraph row that ran the outgoing identity is frozen to its literal
  // and a catalog copy, and so is the row that ran the v16 identity, which
  // the 2026-10 toolchain epoch closed; the active row follows the live
  // constants.
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-convert-to-blob-active");
  const currentPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-storage-snapshot-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_PAGEGRAPH_ROW);
  assert.ok(closedPageGraphRow && currentPageGraphRow && livePageGraphRow);
  assert.equal(closedPageGraphRow.normalizationVersion, RETIRED_V15_PAGEGRAPH_NORMALIZATION);
  assert.equal(currentPageGraphRow.normalizationVersion, RETIRED_V16_PAGEGRAPH_NORMALIZATION);
  assert.equal(livePageGraphRow.normalizationVersion, PAGEGRAPH_R2_NORMALIZATION_VERSION);
  assert.equal(
    RETIRED_V15_PAGEGRAPH_NORMALIZATION.replace(
      ":63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+",
      `:${V16_PUBLIC_STRING_POLICY_DIGEST}+`
    ),
    RETIRED_V16_PAGEGRAPH_NORMALIZATION
  );
  for (const row of [closedPageGraphRow, currentPageGraphRow]) {
    assert.deepEqual(row.trackerCatalog, PAGEGRAPH_R2_PRODUCER_TUPLES.at(23)!.trackerCatalog, row.id);
    assert.notDeepEqual(row.trackerCatalog, livePageGraphRow.trackerCatalog, row.id);
    assert.notEqual(row.trackerCatalog, livePageGraphRow.trackerCatalog, row.id);
  }
  // A report mixing any one moved component across the two identities, in
  // either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["normalization", (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }],
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...(Object.keys(moved) as Array<keyof typeof moved>).map((detector): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      `${detector} version`,
      (run, from) => { run.detectors[detector].version = from.detectorVersions[detector]; }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    const forward = runForTuple(closedLists);
    mutate(forward, currentLists);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v16 ${label} on the v15 identity`);
    const backdated = runForTuple(currentLists);
    mutate(backdated, closedLists);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v15 ${label} on the v16 identity`);
  }
  // One comparison may not pair them: the normalization moved, so a pair
  // across it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v11";
  earlier.startedAt = "2026-09-28T10:00:00.000Z";
  const later = runForTuple(currentLists);
  later.runId = "detectors-v12";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v12" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// Captured by executing the tables at f9d6c46e744c60a3485eba3951f0b168b9170941,
// the main and production tip and the last source that emitted tldts 7.4.13,
// before the 2026-10 toolchain epoch closed them. At 9eaa43ab, the epoch's
// input commits (tldts 7.4.16 and the rebuilt WASM), these three rows still
// followed the live constants and differed from f9d6c46e only in the tldts
// component; every other Node and PageGraph row is byte for byte the same at
// both.
test("the 2026-10 toolchain epoch preserves every outgoing production identity exactly", () => {
  const ids = ["node-v16-detectors-v12-active-lists-2026-09-28", "node-v16-detectors-v12-active-no-adblock"];
  const rows = ids.map((id) => NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === id));
  assert.equal(sha256Hex(canonicalJson(rows)), "b12fff2e7c64b8c60884a5918f57c1efb13dca77df8de511b5781c05751cc55a");
  const pagegraph = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-storage-snapshot-active");
  assert.equal(sha256Hex(canonicalJson(pagegraph)), "7bc761bb2e9c923c308569deef43d779cc30841fc4285ec9feb0ffcd07a3b292");
});

test("closed v16 reports keep their exact identity when v17 moves only the public-suffix engine", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v16-detectors-v12-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v16-detectors-v12-active-no-adblock");
  // The v17 rows as the toolchain epoch deployed them; node-detectors-v13
  // has since closed both, so each names its literals, and the live rows are
  // now v19.
  const currentLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v17-toolchain-2026-10-active-lists-2026-09-28");
  const currentBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v17-toolchain-2026-10-active-no-adblock");
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && currentLists && currentBare && live);
  // The epoch moves tldts 7.4.13 to 7.4.16 and nothing else a report records.
  // The methodology keeps its adblock-rust 0.13.3 and Playwright 1.63.0
  // components, so the base token (the v1 corpus line key) does not move
  // either; no detector moves; the September 28 lists stay under the same
  // engine version; and the rebuilt WASM (wasm-bindgen 0.2.129) is named by
  // no recorded identity.
  assert.equal(currentLists.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
  assert.equal(closedLists.methodologyVersion, currentLists.methodologyVersion);
  assert.equal(closedBare.methodologyVersion, currentBare.methodologyVersion);
  assert.equal(
    closedLists.methodologyVersion.startsWith(
      "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+"
    ),
    true
  );
  assert.match(
    closedLists.methodologyVersion,
    /^shields-request-context-v2-adblock-rust-0\.13\.3-request-method-v1-playwright-1\.63\.0\+/
  );
  for (const field of ["detectorRegistry", "detectorVersions", "detectorStatusContractVersion", "detectorObligations",
    "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
    assert.deepEqual(closedLists[field], currentLists[field], field);
    assert.deepEqual(closedBare[field], currentBare[field], field);
  }
  assert.deepEqual(closedLists.detectorRegistry, {
    version: "node-detectors-v12", digest: "30a670c81952b0bac4c9bf668867fbce6cb868e39b9ffd6a3970e3b605dcda88"
  });
  // The closed rows hold their own frozen copies, never the live objects.
  for (const closed of [closedLists, closedBare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  // The normalization differs only in its public-suffix engine. The outgoing
  // one stays accepted for both observers as the recorded owner exception,
  // paired with the one methodology both v16 rows ran, and those two rows
  // are the only ones that carry it.
  // The 2027-01 toolchain epoch has since moved the engine on to tldts@7.5.4.
  assert.notEqual(PUBLIC_SUFFIX_ENGINE_VERSION, "tldts@7.4.16");
  assert.equal(closedLists.normalizationVersion, RETIRED_V16_NODE_NORMALIZATION);
  assert.equal(closedBare.normalizationVersion, RETIRED_V16_NODE_NORMALIZATION);
  assert.equal(
    RETIRED_V16_NODE_NORMALIZATION.replace("+tldts@7.4.13+", "+tldts@7.4.16+"),
    currentLists.normalizationVersion
  );
  // node-detectors-v15 has since retired the v17 normalization by a widening.
  assert.equal(currentLists.normalizationVersion, RETIRED_V17_NODE_NORMALIZATION);
  assert.equal(currentBare.normalizationVersion, RETIRED_V17_NODE_NORMALIZATION);
  assert.notEqual(closedLists.normalizationVersion, currentLists.normalizationVersion);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V16_NODE_NORMALIZATION), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V16_PAGEGRAPH_NORMALIZATION), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V16_NODE_NORMALIZATION], [
    closedLists.methodologyVersion
  ]);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.normalizationVersion === RETIRED_V16_NODE_NORMALIZATION).map((tuple) => tuple.id),
    ["node-v16-detectors-v12-active-lists-2026-09-28", "node-v16-detectors-v12-active-no-adblock"]
  );
  // The list snapshot and the engine that applied it are the same. Both
  // closed rows name the frozen September 28 copy and the live row follows
  // the live constant; they agree on every field today, the engine included,
  // and the frozen copy is never the live object.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(currentLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(live.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.deepEqual({ ...closedLists.adblockIdentity }, { ...currentLists.adblockIdentity });
  assert.equal(currentLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.3");
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(currentBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, currentLists, currentBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // The normalization is the only component that moved: each v16 row equals
  // its v17 row in every field but the id and the normalization, so a v16
  // report relabeled with the v17 normalization is exactly a v17 report and
  // the contract accepts it as one (the reader, not this contract, decides
  // whether its bytes are a fixed point of the new engine). What the
  // contract refuses is an engine version the ledger never reviewed: the two
  // versions on either side of the move are the only tldts components a
  // report may declare under this policy digest.
  const withoutNormalization = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.normalizationVersion;
    return copy;
  };
  for (const [closed, current] of [[closedLists, currentLists], [closedBare, currentBare]] as const) {
    assert.deepEqual(withoutNormalization(closed), withoutNormalization(current));
    const relabeled = runForTuple(closed);
    relabeled.toolchain.normalizationVersion = current.normalizationVersion;
    assert.doesNotThrow(() => assertR2ProducerContract(relabeled), `${closed.id} relabeled as ${current.id}`);
    for (const unreviewed of ["tldts@7.4.14", "tldts@7.4.15", "tldts@7.4.17"]) {
      const between = runForTuple(closed);
      between.toolchain.normalizationVersion = closed.normalizationVersion.replace("+tldts@7.4.13+", `+${unreviewed}+`);
      assert.notEqual(between.toolchain.normalizationVersion, closed.normalizationVersion);
      assert.throws(() => assertR2ProducerContract(between), R2ProducerContractError, `${unreviewed} on ${closed.id}`);
    }
  }
  // The PageGraph row that ran the outgoing identity is frozen to its literal
  // and a catalog copy; the new active row follows the live constants.
  // Since node-detectors-v15 the row that ran the v17 identity is frozen too;
  // the active row follows the live constants.
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-storage-snapshot-active");
  const currentPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-tldts7416-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_PAGEGRAPH_ROW);
  assert.ok(closedPageGraphRow && currentPageGraphRow && livePageGraphRow);
  assert.equal(closedPageGraphRow.normalizationVersion, RETIRED_V16_PAGEGRAPH_NORMALIZATION);
  assert.equal(currentPageGraphRow.normalizationVersion, RETIRED_V17_PAGEGRAPH_NORMALIZATION);
  assert.equal(livePageGraphRow.normalizationVersion, PAGEGRAPH_R2_NORMALIZATION_VERSION);
  assert.equal(
    RETIRED_V16_PAGEGRAPH_NORMALIZATION.replace("+tldts@7.4.13+", "+tldts@7.4.16+"),
    RETIRED_V17_PAGEGRAPH_NORMALIZATION
  );
  assert.deepEqual(closedPageGraphRow.trackerCatalog, PAGEGRAPH_R2_PRODUCER_TUPLES.at(23)!.trackerCatalog);
  assert.notDeepEqual(closedPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  assert.notEqual(closedPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  // One comparison may not pair them: the normalization moved, so a pair
  // across it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "tldts-7-4-13";
  earlier.startedAt = "2026-09-29T10:00:00.000Z";
  const later = runForTuple(currentLists);
  later.runId = "tldts-7-4-16";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "toolchain-2026-10" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// The two 2026-10 toolchain rows as production ran them, before
// node-detectors-v13 closed them. At 27d944c3 (main and production) these rows
// still followed the live constants; every Node and PageGraph row is byte for
// byte the same there and here, and only the two v18 rows are new. The v18
// rows compared here as live have since been closed by node-detectors-v14.
test("closed v17 reports keep their exact identity when v18 moves only the policy cross-check", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v17-toolchain-2026-10-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v17-toolchain-2026-10-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v18-detectors-v13-active-lists-2026-09-28");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v18-detectors-v13-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "e7e00de44efd88947ab3ec99c193f7df3b6ab3301cc1ab4dbde4925f4dcad763"
  );
  // The epoch moves the privacy-policy cross-check and the registry, and
  // nothing else a report records.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v12", digest: "30a670c81952b0bac4c9bf668867fbce6cb868e39b9ffd6a3970e3b605dcda88"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v13", digest: "ee3fa1c032693bfc9203e2a1e6801d6c1687e3dd7c077f6c370b6630de525523"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["privacy-policy"]
    );
    assert.equal(closed.detectorVersions["privacy-policy"], "policy-text-cross-check@8");
    assert.equal(live.detectorVersions["privacy-policy"], "policy-text-cross-check@9");
    // node-detectors-v15 has since retired the normalization these rows ran.
    assert.equal(live.normalizationVersion, RETIRED_V17_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  // The October 18 list adoption has since moved the live lists past both.
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, liveLists, liveBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
});

// The two node-detectors-v13 rows as this checkout's parent (ab164b80) ran
// them, before node-detectors-v14 closed them: the canonical pair hashes the
// same there, where they followed the live constants, and here, where they
// name frozen literals. Every other Node and PageGraph row is byte for byte
// unchanged and only the two v19 rows are new. The v19 rows compared here as
// live have since been closed by node-detectors-v15.
test("closed v18 reports keep their exact identity when v19 moves only the policy cross-check", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v18-detectors-v13-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v18-detectors-v13-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v19-detectors-v14-active-lists-2026-09-28");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v19-detectors-v14-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "3f7532111079c17f5a21e22ea1cb21ea79cc58d189f212c81f8cfdcc06ca5007"
  );
  // The epoch moves the privacy-policy cross-check and the registry, and
  // nothing else a report records.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v13", digest: "ee3fa1c032693bfc9203e2a1e6801d6c1687e3dd7c077f6c370b6630de525523"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v14", digest: "f38208f66f7073b73f933c9c6315955e56332d3aa1eea3ef79b73268b9df35b6"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["privacy-policy"]
    );
    assert.equal(closed.detectorVersions["privacy-policy"], "policy-text-cross-check@9");
    assert.equal(live.detectorVersions["privacy-policy"], "policy-text-cross-check@10");
    // node-detectors-v15 has since retired the normalization these rows ran.
    assert.equal(live.normalizationVersion, RETIRED_V17_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
  }
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  // The October 18 list adoption has since moved the live lists past both.
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  for (const tuple of [closedLists, closedBare, liveLists, liveBare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
});

// The two node-detectors-v14 rows and the PageGraph row as ac89fc6b ran them,
// before node-detectors-v15 closed them: each hashes the same there, where it
// followed the live constants, and here, where it names frozen literals. Every
// other Node and PageGraph row is byte for byte unchanged and only the two v20
// rows and the PageGraph canvas-evidence row are new. The v20 rows compared
// here as live have since been closed by node-detectors-v16.
test("closed v19 reports keep their exact identity when v20 moves the fingerprint observer and the policy digest", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v19-detectors-v14-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v19-detectors-v14-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v20-detectors-v15-active-lists-2026-09-28");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v20-detectors-v15-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "350bd24764fc49e8c3da647249325567946c377032945b5b4d991ff573b12a05"
  );
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-tldts7416-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-canvas-evidence-active");
  assert.ok(closedPageGraphRow && livePageGraphRow);
  assert.equal(
    sha256Hex(canonicalJson(closedPageGraphRow)),
    "ef1ff662704b9988e85c39b029ed0d3217133c5f580bb45d8998ebf37bfeb27a"
  );
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    // The epoch moves the fingerprint observer with the registry, and the
    // policy digest in the normalization, and nothing else a report records.
    for (const field of ["methodologyVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v14", digest: "f38208f66f7073b73f933c9c6315955e56332d3aa1eea3ef79b73268b9df35b6"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v15", digest: "940c0c9e40976a953c24ee0919311d41901d531909ddad9ff3b7c25b294759e0"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["fingerprint-heuristics"]
    );
    assert.equal(closed.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@6");
    assert.equal(live.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@7");
    assert.equal(closed.normalizationVersion, RETIRED_V17_NODE_NORMALIZATION);
    // node-detectors-v16 to v20 kept the normalization these rows ran, which node-detectors-v21 retired.
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(
      closed.normalizationVersion.replace(`:${V16_PUBLIC_STRING_POLICY_DIGEST}+`, `:${V20_PUBLIC_STRING_POLICY_DIGEST}+`),
      live.normalizationVersion
    );
    assert.notEqual(closed.normalizationVersion, live.normalizationVersion);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The widening is exactly the two canvas evidence lines: taking them out of
  // the fixed warnings recomputes the outgoing digest, so nothing an older
  // pass admitted was removed and nothing else was added.
  const inputs = beforeObservationPolicy();
  for (const warning of NODE_DETECTORS_V15_ADMITTED_WARNINGS) {
    assert.equal(inputs.fixedWarnings.includes(warning), true, warning);
  }
  const outgoingInputs = {
    ...inputs,
    dynamicWarningPatterns: V20_DYNAMIC_WARNING_PATTERNS_LABEL,
    fixedWarnings: inputs.fixedWarnings.filter((warning) => !NODE_DETECTORS_V15_ADMITTED_WARNINGS.includes(warning))
  };
  assert.equal(outgoingInputs.fixedWarnings.length, inputs.fixedWarnings.length - NODE_DETECTORS_V15_ADMITTED_WARNINGS.length);
  assert.equal(sha256Hex(canonicalJson(outgoingInputs)), V16_PUBLIC_STRING_POLICY_DIGEST);
  // The outgoing identity stays readable for both observers, paired with the
  // one methodology the v17, v18 and v19 rows ran, and those six rows are the
  // only ones that carry it.
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V17_NODE_NORMALIZATION), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V17_PAGEGRAPH_NORMALIZATION), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V17_NODE_NORMALIZATION], [
    closedLists.methodologyVersion
  ]);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.normalizationVersion === RETIRED_V17_NODE_NORMALIZATION).map((tuple) => tuple.id),
    [
      "node-v17-toolchain-2026-10-active-lists-2026-09-28",
      "node-v17-toolchain-2026-10-active-no-adblock",
      "node-v18-detectors-v13-active-lists-2026-09-28",
      "node-v18-detectors-v13-active-no-adblock",
      "node-v19-detectors-v14-active-lists-2026-09-28",
      "node-v19-detectors-v14-active-no-adblock"
    ]
  );
  // The PageGraph row that ran the outgoing identity is frozen to its literal
  // and a catalog copy, and so is the row it opened, which node-detectors-v21 closed.
  assert.equal(closedPageGraphRow.normalizationVersion, RETIRED_V17_PAGEGRAPH_NORMALIZATION);
  assert.equal(livePageGraphRow.normalizationVersion, RETIRED_V20_PAGEGRAPH_NORMALIZATION);
  assert.deepEqual(closedPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  // Both now closed, both hold the one frozen catalog copy, never the live one.
  const activePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES[PAGEGRAPH_R2_PRODUCER_TUPLES.length - 1];
  assert.notEqual(closedPageGraphRow.trackerCatalog, activePageGraphRow.trackerCatalog);
  assert.notEqual(livePageGraphRow.trackerCatalog, activePageGraphRow.trackerCatalog);
  // A report mixing one moved component across the two identities, in either
  // direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["normalization", (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }],
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["fingerprint observer", (run, from) => {
      run.detectors["fingerprint-heuristics"].version = from.detectorVersions["fingerprint-heuristics"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    const forward = runForTuple(closedLists);
    mutate(forward, liveLists);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v20 ${label} on the v19 identity`);
    const backdated = runForTuple(liveLists);
    mutate(backdated, closedLists);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v19 ${label} on the v20 identity`);
  }
  // One comparison may not pair them: the normalization moved, so a pair
  // across it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v14";
  earlier.startedAt = "2026-10-18T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v15";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v15" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// The two node-detectors-v15 rows as this checkout's parent (409dd2ce) ran
// them, before node-detectors-v16 closed them: the canonical pair hashes the
// same there, where they followed the live constants, and here, where they
// name frozen literals. Every other Node and PageGraph row is byte for byte
// unchanged and only the two v21 rows are new. The v21 rows compared here as
// live have since been closed by node-detectors-v17.
test("closed v20 reports keep their exact identity when v21 moves only the fingerprint observer", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v20-detectors-v15-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v20-detectors-v15-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v21-detectors-v16-active-lists-2026-09-28");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v21-detectors-v16-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "b4a8ed69a0813fc6af0d4cd59a4b00be4692108701dcd3a6049dba63577d376c"
  );
  // The epoch moves the fingerprint observer and the registry, and nothing
  // else a report records.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v15", digest: "940c0c9e40976a953c24ee0919311d41901d531909ddad9ff3b7c25b294759e0"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v16", digest: "fe7a02dd604ca07e3ac14ae34ee64605175325e367599930ffd1ce8dae68c129"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["fingerprint-heuristics"]
    );
    assert.equal(closed.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@7");
    assert.equal(live.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@8");
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  // The October 18 list adoption has since moved the live lists past both.
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or observer across the two identities,
  // in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["fingerprint observer", (run, from) => {
      run.detectors["fingerprint-heuristics"].version = from.detectorVersions["fingerprint-heuristics"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    const forward = runForTuple(closedLists);
    mutate(forward, liveLists);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v21 ${label} on the v20 identity`);
    const backdated = runForTuple(liveLists);
    mutate(backdated, closedLists);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v20 ${label} on the v21 identity`);
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v20 report with a v21 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v15";
  earlier.startedAt = "2026-10-18T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v16";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v16" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    assert.equal(
      verdict.reasons.includes("dependency-version-mismatch:fingerprint-heuristics"),
      family === "detector-findings",
      family
    );
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});


// The two node-detectors-v16 rows as this checkout's parent (89730213) ran
// them, before node-detectors-v17 closed them: the canonical pair hashes the
// same there, where they followed the live constants, and here, where they
// name frozen literals. Every other Node and PageGraph row is byte for byte
// unchanged and only the two v22 rows are new. The v22 rows compared here as
// live have since been closed, the list row by the October 18 list adoption
// and the no-list row by node-detectors-v18.
test("closed v21 reports keep their exact identity when v22 moves only the fingerprint observer", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v21-detectors-v16-active-lists-2026-09-28");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v21-detectors-v16-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-lists-2026-09-28");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "6606663d438dd706412194f607b99ca2db1bf600f4db75e5b722534f8b6bc8c7"
  );
  // The epoch moves the fingerprint observer and the registry, and nothing
  // else a report records.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v16", digest: "fe7a02dd604ca07e3ac14ae34ee64605175325e367599930ffd1ce8dae68c129"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v17", digest: "40b13770367bbb9e3e74c389110d5bca75a57fa803e46cb09b5a3ec69259b9f8"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["fingerprint-heuristics"]
    );
    assert.equal(closed.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@8");
    assert.equal(live.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@9");
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows ran the September 28 lists; the October 18 list adoption
  // has since closed the v22 list row onto the same frozen identity.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or observer across the two identities,
  // in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["fingerprint observer", (run, from) => {
      run.detectors["fingerprint-heuristics"].version = from.detectorVersions["fingerprint-heuristics"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    const forward = runForTuple(closedLists);
    mutate(forward, liveLists);
    assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v22 ${label} on the v21 identity`);
    const backdated = runForTuple(liveLists);
    mutate(backdated, closedLists);
    assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v21 ${label} on the v22 identity`);
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v21 report with a v22 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v16";
  earlier.startedAt = "2026-10-18T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v17";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v17" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    assert.equal(
      verdict.reasons.includes("dependency-version-mismatch:fingerprint-heuristics"),
      family === "detector-findings",
      family
    );
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});
test("closed producer rows name frozen literals, never the live identity constants", () => {
  // A closed row that follows a live constant equal to its literal today is
  // invisible to every value check, the row sha256 pins included, until the
  // constant moves and silently restates what published reports were
  // validated against. So the closed tables' source may not name one.
  const source = readFileSync(path.join(process.cwd(), "lib", "scan-report-v2-r2-producer-contract.ts"), "utf8");
  const live = [
    "NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION",
    "NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION",
    "NODE_SCANNER_METHODOLOGY_VERSION",
    "PAGEGRAPH_R2_NORMALIZATION_VERSION",
    "PAGEGRAPH_R2_METHODOLOGY_VERSION",
    "PAGEGRAPH_R2_PUBLIC_LIMITS",
    "PAGEGRAPH_R2_EXPECTED_DETECTORS",
    "PAGEGRAPH_REGISTRY",
    "NODE_R2_PUBLIC_LIMITS",
    "NODE_R2_CURRENT_ADBLOCK_IDENTITY",
    "NODE_ADBLOCK_ENGINE_VERSION",
    "ACTIVE_NODE_FIELDS",
    "ACTIVE_REGISTRY",
    "ACTIVE_DETECTOR_VERSIONS",
    "ACTIVE_DETECTOR_OBLIGATIONS",
    "ACTIVE_SERVICE_ROLE_TAXONOMY",
    "ACTIVE_TRACKER_CATALOG",
    "DETECTOR_VERSIONS",
    "DETECTOR_REGISTRY_DIGEST"
  ];
  function assertNamesNoLiveConstant(label: string, text: string): void {
    assert.ok(text.length > 0, `${label} not found`);
    for (const name of live) {
      assert.equal(new RegExp(`\\b${name}\\b`).test(text), false, `${label} names the live ${name}`);
    }
  }
  const nodeStart = source.indexOf("export const NODE_R2_PRODUCER_TUPLES");
  const nodeEnd = source.indexOf("...ACTIVE_NODE_TUPLES", nodeStart);
  assert.ok(nodeStart > 0 && nodeEnd > nodeStart);
  assertNamesNoLiveConstant("the closed Node rows", source.slice(nodeStart, nodeEnd));
  const pageGraphStart = source.indexOf("export const PAGEGRAPH_R2_PRODUCER_TUPLES");
  const pageGraphEnd = source.indexOf(`pageGraphTuple("${CURRENT_PAGEGRAPH_ROW}"`, pageGraphStart);
  assert.ok(pageGraphStart > 0 && pageGraphEnd > pageGraphStart);
  assertNamesNoLiveConstant("the closed PageGraph rows", source.slice(pageGraphStart, pageGraphEnd));
  // The closed rows reach their identities through these declarations, so each
  // must be a literal too.
  const declarations = [...source.matchAll(/\nconst (HISTORICAL_NODE_V\d+_(?:METHODOLOGY|NORMALIZATION)) = (.)/g)];
  assert.equal(declarations.some(([, name]) => name === "HISTORICAL_NODE_V14_NORMALIZATION"), true);
  for (const [, name, first] of declarations) assert.equal(first, '"', `${name} is not a string literal`);
  const fields = [...source.matchAll(/\nconst (HISTORICAL_NODE_V\d+_FIELDS): NodeTupleFields = Object\.freeze\(\{([\s\S]*?)\n\}\);/g)];
  assert.equal(fields.some(([, name]) => name === "HISTORICAL_NODE_V10_FIELDS"), true);
  for (const [, name, body] of fields) assertNamesNoLiveConstant(name, body);
  // So do the frozen list snapshots. One that took its engine from the live
  // NODE_ADBLOCK_ENGINE_VERSION would equal its literal today and follow the
  // next engine move.
  const snapshots = [...source.matchAll(/\nexport const (HISTORICAL_R2_LISTS_\w+_IDENTITY) = Object\.freeze\(\{([\s\S]*?)\n\}/g)];
  assert.equal(snapshots.some(([, name]) => name === "HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY"), true);
  for (const [, name, body] of snapshots) assertNamesNoLiveConstant(name, body);
});

// The October 18 list adoption closes the v22 list row to its exact literals.
// Both pins are the hashes the live rows had at 3e885607, computed by
// executing the tables there: the closed list row is byte for byte what
// production served with the September 28 lists, and the no-list row, which a
// list-only adoption does not re-mint, does not move. node-detectors-v18 has
// since closed the adopted row and the no-list row to the same frozen fields,
// and the no-list row's pin holds across that closure too.
test("closed v22 list reports keep their September 28 lists when the October 18 lists replace them", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-lists-2026-09-28");
  const adopted = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-lists-2026-10-18");
  const bare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-no-adblock");
  assert.ok(closed && adopted && bare);
  assert.equal(sha256Hex(canonicalJson(closed)), "815215da79ff660c3ceb300af5ad2f4bde8dc0af35e7f19626c718d78481ae16");
  assert.equal(sha256Hex(canonicalJson(bare)), "8a922064f569f6d721a48267b5784531e255f739769a4ad6815856d741f8f0fb");
  // Only the list snapshot moved.
  const withoutLists = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutLists(closed), withoutLists(adopted));
  assert.deepEqual(withoutLists(bare), withoutLists(adopted));
  assert.equal(closed.adblockIdentity, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY);
  // The adopted row names the frozen October 18 copy since node-detectors-v18
  // closed it, and the October 19 list adoption has since moved the live
  // constant past it.
  assert.equal(adopted.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...adopted.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.notEqual(adopted.adblockIdentity?.manifestDigest, closed.adblockIdentity?.manifestDigest);
  assert.equal(adopted.adblockIdentity?.engineVersion, closed.adblockIdentity?.engineVersion);
  // The three rows hold frozen copies, never the live objects.
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(live);
  for (const tuple of [closed, adopted, bare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(tuple[field], live[field], `${tuple.id} ${field} aliases the live object`);
    }
  }
  for (const tuple of [closed, adopted, bare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // A report measured today with the September 28 lists still reads after the
  // adoption deploys, and one claiming lists neither row names reads nowhere.
  const measuredBefore = runForTuple(adopted);
  measuredBefore.toolchain.adblock = { ...HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY };
  assert.doesNotThrow(() => assertR2ProducerContract(measuredBefore));
  const unknownLists = runForTuple(adopted);
  unknownLists.toolchain.adblock = { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY, manifestDigest: "0".repeat(64) };
  assert.throws(() => assertR2ProducerContract(unknownLists), R2ProducerContractError);
});

// The two live node-detectors-v17 rows as this checkout's parent (76671295,
// whose tables equal d437e995's) ran them, the October 18 list row and the
// no-list row, before node-detectors-v18 closed them: the canonical pair
// hashes the same there, where they followed the live constants, and here,
// where they name frozen literals. Every other Node and PageGraph row is byte
// for byte unchanged and only the two v23 rows are new. The v23 rows compared
// here as live have since been closed, the list row by the October 19 list
// adoption and the no-list row by node-detectors-v19.
test("closed v22 reports keep their exact identity when v23 moves only the policy cross-check", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-lists-2026-10-18");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v22-detectors-v17-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-lists-2026-10-18");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "db3aa6d7dc5877c00d072099b4b30ce35f76021fce0c285106b9715951557c1a"
  );
  // The epoch moves the privacy-policy cross-check and the registry, and
  // nothing else a report records.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v17", digest: "40b13770367bbb9e3e74c389110d5bca75a57fa803e46cb09b5a3ec69259b9f8"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v18", digest: "5d13b8acc52693d727fe9c180d79301fc77fcd6b842eee5a1a749d6f40c0b95e"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["privacy-policy"]
    );
    assert.equal(closed.detectorVersions["privacy-policy"], "policy-text-cross-check@10");
    assert.equal(live.detectorVersions["privacy-policy"], "policy-text-cross-check@11");
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows ran the October 18 lists, and both now name the frozen copy:
  // the October 19 list adoption closed the v23 list row and moved the live
  // constant past both.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or cross-check across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["policy cross-check", (run, from) => {
      run.detectors["privacy-policy"].version = from.detectorVersions["privacy-policy"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v23 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v22 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v22 report with a v23 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v17";
  earlier.startedAt = "2026-10-19T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v18";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v18" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    assert.equal(
      verdict.reasons.includes("dependency-version-mismatch:privacy-policy"),
      family === "detector-findings",
      family
    );
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});

// The October 19 list adoption closes the v23 list row to its exact literals.
// Both pins are the hashes the live rows had at a1ec8a55, computed by
// executing the tables there: the closed list row is byte for byte what
// production served with the October 18 lists, and the no-list row, which a
// list-only adoption does not re-mint, does not move. node-detectors-v19 has
// since closed the adopted row and the no-list row to the same frozen fields,
// and the no-list row's pin holds across that closure too.
test("closed v23 list reports keep their October 18 lists when the October 19 lists replace them", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-lists-2026-10-18");
  const adopted = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-lists-2026-10-19");
  const bare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-no-adblock");
  assert.ok(closed && adopted && bare);
  assert.equal(sha256Hex(canonicalJson(closed)), "8caf35717d4e203d7962658a9d6b0e6c015710fcb9394a6aa89614dcfebcccc9");
  assert.equal(sha256Hex(canonicalJson(bare)), "00885752c5953a282d6c35821cc4c655f31086dba4cee08bbd16eff5e7a02314");
  // Only the list snapshot moved.
  const withoutLists = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutLists(closed), withoutLists(adopted));
  assert.deepEqual(withoutLists(bare), withoutLists(adopted));
  assert.equal(closed.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY);
  // The adopted row names the frozen October 19 copy since node-detectors-v19
  // closed it. The 2026-12 toolchain epoch has since moved the live constant's
  // engine to adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(adopted.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...adopted.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(bare.adblockIdentity, null);
  assert.notEqual(adopted.adblockIdentity?.manifestDigest, closed.adblockIdentity?.manifestDigest);
  assert.equal(adopted.adblockIdentity?.engineVersion, closed.adblockIdentity?.engineVersion);
  // The three rows hold frozen copies, never the live objects.
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(live);
  for (const tuple of [closed, adopted, bare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(tuple[field], live[field], `${tuple.id} ${field} aliases the live object`);
    }
  }
  for (const tuple of [closed, adopted, bare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // A report measured today with the October 18 lists still reads after the
  // adoption deploys, and one claiming lists no row names reads nowhere.
  const measuredBefore = runForTuple(adopted);
  measuredBefore.toolchain.adblock = { ...HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY };
  assert.doesNotThrow(() => assertR2ProducerContract(measuredBefore));
  const unknownLists = runForTuple(adopted);
  unknownLists.toolchain.adblock = { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY, manifestDigest: "0".repeat(64) };
  assert.throws(() => assertR2ProducerContract(unknownLists), R2ProducerContractError);
});

// The two live node-detectors-v18 rows as this checkout's parent (e2fb4fe6)
// ran them, the October 19 list row and the no-list row, before
// node-detectors-v19 closed them: the canonical pair hashes the same there,
// where they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v24 rows are new. node-detectors-v20 has since closed the two
// v24 rows to frozen literals, and the comparison below holds across that
// closure.
test("closed v23 reports keep their exact identity when v24 moves the policy cross-check, the input probe and the CNAME probe", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v23-detectors-v18-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v24-detectors-v19-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v24-detectors-v19-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "7d500854a7348726af0e4fc38abdfe24cd59487a2514f1286fa98906d3c82043"
  );
  // The epoch moves three detectors and the registry, and nothing else a
  // report records.
  const moved = {
    "keystroke-exfiltration": ["synthetic-sentinel@5", "synthetic-sentinel@6"],
    "cname-uncloaking": ["dns-cname-chain@5", "dns-cname-chain@6"],
    "privacy-policy": ["policy-text-cross-check@11", "policy-text-cross-check@12"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v18", digest: "5d13b8acc52693d727fe9c180d79301fc77fcd6b842eee5a1a749d6f40c0b95e"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v19", digest: "c6d2528492151bc745e3e6a6248379e979383df6f952f92a95c3e1cdfb52942d"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy and the live row follows the live constant.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  // node-detectors-v20 has since closed the v24 list row to the frozen
  // October 19 copy, and the 2026-12 toolchain epoch has moved the live
  // constant's engine to adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or any moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v24 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v23 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v23 report with a v24 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v18";
  earlier.startedAt = "2026-10-20T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v19";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v19" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved)) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), family === "detector-findings", `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});

// The two live node-detectors-v19 rows as this checkout's parent (25a99b95)
// ran them, the October 19 list row and the no-list row, before
// node-detectors-v20 closed them: the canonical pair hashes the same there,
// where they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v25 rows are new.
test("closed v24 reports keep their exact identity when v25 moves only the policy cross-check", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v24-detectors-v19-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v24-detectors-v19-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v25-detectors-v20-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v25-detectors-v20-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "2d3ed6ab518165d73a48caf47c5746e6bbf974c09678b587d36413be95497868"
  );
  // The epoch moves the privacy-policy cross-check and the registry, and
  // nothing else a report records.
  const moved = {
    "privacy-policy": ["policy-text-cross-check@12", "policy-text-cross-check@13"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v19", digest: "c6d2528492151bc745e3e6a6248379e979383df6f952f92a95c3e1cdfb52942d"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v20", digest: "30f7aa038ba10a9a0d94404a59023d47e3e0eac6dd358d66300ce7158a9ae75a"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy, and so does the row v25 opened, which node-detectors-v21 closed. The
  // 2026-12 toolchain epoch has since moved the live constant's engine to
  // adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or the moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v25 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v24 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v24 report with a v25 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v19";
  earlier.startedAt = "2026-10-24T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v20";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v20" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved)) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), family === "detector-findings", `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});

// The two node-detectors-v20 rows and the PageGraph row as this checkout's
// parent (83e21bbd) ran them, before node-detectors-v21 closed them: the
// canonical hashes are the same there, where they followed the live
// constants, and here, where they name frozen literals (computed by executing
// the tables at 83e21bbd).
test("closed v25 reports keep their exact identity when v26 moves the fingerprint observer, the obligations and the policy digest", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v25-detectors-v20-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v25-detectors-v20-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v26-detectors-v21-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v26-detectors-v21-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "5c649d2753113ca76e8f54a683d665b948b4e888d6ce2751a94a58dbc04d6ce4"
  );
  const closedPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-canvas-evidence-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_PAGEGRAPH_ROW);
  assert.ok(closedPageGraphRow && livePageGraphRow);
  assert.equal(
    sha256Hex(canonicalJson(closedPageGraphRow)),
    "5608cd93cdfbb7447e3c541adefae7eeefc050f53121452beb326f9247b23ae8"
  );
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    // The epoch moves the fingerprint observer with the registry and the
    // obligations, and the policy digest in the normalization, and nothing
    // else a report records.
    for (const field of ["methodologyVersion", "detectorStatusContractVersion", "serviceRoleTaxonomy", "trackerCatalog",
      "adblockIdentity", "publicLimits", "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v20", digest: "30f7aa038ba10a9a0d94404a59023d47e3e0eac6dd358d66300ce7158a9ae75a"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v21", digest: "8e5f425873260a8587984c38758831ed400128c9e3c89f4a0f144fdfd4b0a5f9"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      ["fingerprint-heuristics"]
    );
    assert.equal(closed.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@9");
    assert.equal(live.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@10");
    assert.deepEqual(closed.detectorObligations, {
      version: "detector-obligations-v2", digest: "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
    });
    assert.deepEqual(live.detectorObligations, {
      version: "detector-obligations-v3", digest: "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
    });
    assert.equal(closed.normalizationVersion, RETIRED_V20_NODE_NORMALIZATION);
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(
      closed.normalizationVersion.replace(`:${V20_PUBLIC_STRING_POLICY_DIGEST}+`, `:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+`),
      live.normalizationVersion
    );
    assert.notEqual(closed.normalizationVersion, live.normalizationVersion);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy. node-detectors-v22 has since closed the v26 list row to the same
  // frozen copy, and the 2026-12 toolchain epoch has moved the live constant's
  // engine to adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The widening is exactly the pattern label's move: restoring
  // scanner-warning-patterns-v9 recomputes the outgoing digest, so no fixed
  // warning, table or vocabulary moved, and nothing an older pass admitted was
  // removed.
  const inputs = beforeObservationPolicy();
  assert.equal(inputs.dynamicWarningPatterns, "scanner-warning-patterns-v10");
  assert.equal(
    sha256Hex(canonicalJson({ ...inputs, dynamicWarningPatterns: V20_DYNAMIC_WARNING_PATTERNS_LABEL })),
    V20_PUBLIC_STRING_POLICY_DIGEST
  );
  // The outgoing identity stays readable for both observers, paired with the
  // one methodology the v20 to v25 rows ran, and those rows are the only ones
  // that carry it.
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V20_NODE_NORMALIZATION), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V20_PAGEGRAPH_NORMALIZATION), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V20_NODE_NORMALIZATION], [
    closedLists.methodologyVersion
  ]);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.normalizationVersion === RETIRED_V20_NODE_NORMALIZATION).map((tuple) => tuple.id),
    [
      "node-v20-detectors-v15-active-lists-2026-09-28",
      "node-v20-detectors-v15-active-no-adblock",
      "node-v21-detectors-v16-active-lists-2026-09-28",
      "node-v21-detectors-v16-active-no-adblock",
      "node-v22-detectors-v17-active-lists-2026-09-28",
      "node-v22-detectors-v17-active-lists-2026-10-18",
      "node-v22-detectors-v17-active-no-adblock",
      "node-v23-detectors-v18-active-lists-2026-10-18",
      "node-v23-detectors-v18-active-lists-2026-10-19",
      "node-v23-detectors-v18-active-no-adblock",
      "node-v24-detectors-v19-active-lists-2026-10-19",
      "node-v24-detectors-v19-active-no-adblock",
      "node-v25-detectors-v20-active-lists-2026-10-19",
      "node-v25-detectors-v20-active-no-adblock"
    ]
  );
  // The PageGraph row that ran the outgoing identity is frozen to its literal
  // and a catalog copy; the new active row follows the live constants.
  assert.equal(closedPageGraphRow.normalizationVersion, RETIRED_V20_PAGEGRAPH_NORMALIZATION);
  assert.equal(livePageGraphRow.normalizationVersion, PAGEGRAPH_R2_NORMALIZATION_VERSION);
  assert.deepEqual(closedPageGraphRow.trackerCatalog, PAGEGRAPH_R2_PRODUCER_TUPLES.at(23)!.trackerCatalog);
  assert.notDeepEqual(closedPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  assert.notEqual(closedPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  // A report mixing one moved component across the two identities, in either
  // direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["normalization", (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }],
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ["fingerprint observer", (run, from) => {
      run.detectors["fingerprint-heuristics"].version = from.detectorVersions["fingerprint-heuristics"];
    }]
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v26 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v25 ${label} on the ${live.id} identity`);
    }
  }
  // One comparison may not pair them: the normalization moved, so a pair
  // across it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v20";
  earlier.startedAt = "2026-10-26T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v21";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v21" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// The two node-detectors-v21 rows as this checkout's parent ran them, the
// October 19 list row and the no-list row, before node-detectors-v22 closed
// them: the canonical pair hashes the same there, where they followed the
// live constants, and here, where they name frozen literals. Every other Node
// and PageGraph row is byte for byte unchanged and only the two v27 rows are
// new.
test("closed v26 reports keep their exact identity when v27 moves the fingerprint observer and the consent probe", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v26-detectors-v21-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v26-detectors-v21-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v27-detectors-v22-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v27-detectors-v22-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "941d5f86f2107b29b90c41253fb14e53893a3acdfca73f16a5b8cb2ed5254d43"
  );
  // The epoch moves the fingerprint observer and the consent probe with the
  // registry, and nothing else a report records.
  const moved = {
    "fingerprint-heuristics": ["fingerprint-observer@10", "fingerprint-observer@11"],
    "consent-banner": ["consent-control-and-state@3", "consent-control-and-state@4"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v21", digest: "8e5f425873260a8587984c38758831ed400128c9e3c89f4a0f144fdfd4b0a5f9"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v22", digest: "e4367c5d88e33ccfa54b14e261c506202edecc05d74e38fa606a3a49364eff68"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy. node-detectors-v23 has since closed the v27 list row to the same
  // frozen copy, and the 2026-12 toolchain epoch has moved the live constant's
  // engine to adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or a moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v27 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v26 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment. Detector findings, which name
  // each detector's version, cannot pair a v26 report with a v27 one, and
  // neither can consent verification, which rests on the consent probe.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v21";
  earlier.startedAt = "2026-10-28T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v22";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v22" }, earlier, later);
  const dependents: Record<keyof typeof moved, readonly string[]> = {
    "fingerprint-heuristics": ["detector-findings"],
    "consent-banner": ["detector-findings", "consent-verification"]
  };
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), dependents[id].includes(family), `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  assert.equal(mixed.perMetric["consent-verification"].eligible, false);
});

// The two node-detectors-v22 rows as this checkout's parent ran them, the
// October 19 list row and the no-list row, before node-detectors-v23 closed
// them: the canonical pair hashes the same there, where they followed the
// live constants, and here, where they name frozen literals. Every other Node
// and PageGraph row is byte for byte unchanged and only the two v28 rows are
// new.
test("closed v27 reports keep their exact identity when v28 moves the fingerprint observer and the consent probe", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v27-detectors-v22-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v27-detectors-v22-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v28-detectors-v23-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v28-detectors-v23-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "7e4cad09d8f11e3732f780f8f3cdc95a1990a9bdd1933a6cf87bd71ffedf0abe"
  );
  // The epoch moves the fingerprint observer and the consent probe with the
  // registry, and nothing else a report records.
  const moved = {
    "fingerprint-heuristics": ["fingerprint-observer@11", "fingerprint-observer@12"],
    "consent-banner": ["consent-control-and-state@4", "consent-control-and-state@5"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v22", digest: "e4367c5d88e33ccfa54b14e261c506202edecc05d74e38fa606a3a49364eff68"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v23", digest: "643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy. The 2026-11 toolchain epoch has since closed the v28 list row to the
  // same frozen copy, and the 2026-12 toolchain epoch has moved the live
  // constant's engine to adblock-rust 0.13.5, so the copy no longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or a moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v28 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v27 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment. Detector findings, which name
  // each detector's version, cannot pair a v27 report with a v28 one, and
  // neither can consent verification, which rests on the consent probe.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v22";
  earlier.startedAt = "2026-10-28T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v23";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v23" }, earlier, later);
  const dependents: Record<keyof typeof moved, readonly string[]> = {
    "fingerprint-heuristics": ["detector-findings"],
    "consent-banner": ["detector-findings", "consent-verification"]
  };
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), dependents[id].includes(family), `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  assert.equal(mixed.perMetric["consent-verification"].eligible, false);
});

// The two node-detectors-v23 rows as the commit before this epoch ran them,
// the October 19 list row and the no-list row, before the 2026-11 toolchain
// epoch closed them: the canonical pair hashes the same there (executed at
// 59402b6d47c05b767a81eb38ab6c30b0d88c696a), where they followed the live
// constants, and here, where they name frozen literals. Every other Node and
// PageGraph row is byte for byte unchanged and only the two v29 rows are new.
test("closed v28 reports keep their exact identity when v29 moves only the Playwright component", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v28-detectors-v23-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v28-detectors-v23-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v29-toolchain-2026-11-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v29-toolchain-2026-11-active-no-adblock");
  const nowLive = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && liveLists && liveBare && nowLive);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "3a8f2f302c4c1c009dc86c8b32d93b5f42235763e5f11a53b0b2bf385c26dc36"
  );
  // The epoch moves Playwright 1.63.0 to 1.64.1 (bundled Chromium
  // 153.0.8010.12 to 156.0.8078.4), and of everything a report records only
  // the methodology's Playwright component moves. The base token, the v1
  // corpus line key, moves with it. No detector, obligation, list, ad-block
  // engine or normalization moves. The 2026-12 toolchain epoch has since
  // retired the methodology the v29 rows name, so both sides are literals now
  // and the comparison names the exact versions.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    assert.equal(closed.methodologyVersion, RETIRED_V15_NODE_METHODOLOGY, closed.id);
    assert.equal(live.methodologyVersion, RETIRED_V29_NODE_METHODOLOGY, live.id);
    assert.equal(closed.methodologyVersion.replace("-playwright-1.63.0+", "-playwright-1.64.1+"), live.methodologyVersion);
    assert.notEqual(closed.methodologyVersion, live.methodologyVersion);
    assert.notEqual(live.methodologyVersion, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION);
    assert.equal(
      live.methodologyVersion.startsWith(
        "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+"
      ),
      true
    );
    assert.equal(live.methodologyVersion.startsWith(`${NODE_SCANNER_METHODOLOGY_VERSION}+`), false);
    assert.equal(closed.methodologyVersion.startsWith(`${NODE_SCANNER_METHODOLOGY_VERSION}+`), false);
    for (const field of ["normalizationVersion", "detectorRegistry", "detectorVersions", "detectorStatusContractVersion",
      "detectorObligations", "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits",
      "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v23", digest: "643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d"
    });
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    // The closed rows hold their own frozen copies, never the live objects.
    // node-detectors-v24 has since closed the v29 rows to the frozen fields
    // the v28 rows name, so both are held apart from today's live row.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], nowLive[field], `${closed.id} ${field} aliases the live object`);
      assert.notEqual(live[field], nowLive[field], `${live.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // The normalization did not move in this epoch. The 2027-01 toolchain epoch
  // has since retired it by moving the public-suffix engine, so it is
  // superseded and paired with the three methodologies its rows ran: the v26
  // to v34 rows all name it, the v28 and earlier ones under the methodology
  // this epoch retired, the v29 and v30 ones under the one the 2026-12
  // toolchain epoch retired, and the v31 to v34 ones under the one the 2027-01
  // toolchain epoch retired.
  const normalization = closedLists.normalizationVersion;
  assert.equal(normalization, RETIRED_V26_NODE_NORMALIZATION);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(normalization), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[normalization], [
    RETIRED_V15_NODE_METHODOLOGY,
    RETIRED_V29_NODE_METHODOLOGY,
    RETIRED_V31_NODE_METHODOLOGY
  ]);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.normalizationVersion === normalization).map((tuple) => tuple.id),
    [
      "node-v26-detectors-v21-active-lists-2026-10-19",
      "node-v26-detectors-v21-active-no-adblock",
      "node-v27-detectors-v22-active-lists-2026-10-19",
      "node-v27-detectors-v22-active-no-adblock",
      "node-v28-detectors-v23-active-lists-2026-10-19",
      "node-v28-detectors-v23-active-no-adblock",
      "node-v29-toolchain-2026-11-active-lists-2026-10-19",
      "node-v29-toolchain-2026-11-active-no-adblock",
      "node-v30-detectors-v24-active-lists-2026-10-19",
      "node-v30-detectors-v24-active-no-adblock",
      "node-v31-toolchain-2026-12-active-lists-2026-10-19",
      "node-v31-toolchain-2026-12-active-no-adblock",
      "node-v32-detectors-v25-active-lists-2026-10-19",
      "node-v32-detectors-v25-active-no-adblock",
      "node-v33-detectors-v26-active-lists-2026-10-19",
      "node-v33-detectors-v26-active-lists-2026-11-16",
      "node-v33-detectors-v26-active-no-adblock",
      "node-v34-detectors-v27-active-lists-2026-11-16",
      "node-v34-detectors-v27-active-no-adblock"
    ]
  );
  // Both list rows run the October 19 lists under adblock-rust 0.13.3: the
  // closed row names the frozen copy. node-detectors-v24 has since closed the
  // v29 list row to the same frozen copy, and the 2026-12 toolchain epoch has
  // moved the live constant's engine to adblock-rust 0.13.5, so the copy no
  // longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(liveLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The methodology is the only component that moved: each v28 row equals its
  // v29 row in every field but the id and the methodology, so a v28 report
  // relabeled with the v29 methodology is exactly a v29 report and the
  // contract accepts it as one. What the contract refuses is a Playwright
  // version no row names: only the two on either side of the move may stand
  // in this methodology. The v31 rows of the 2026-12 toolchain epoch name
  // Playwright 1.65.0 beside adblock-rust 0.13.5, so 1.65.0 in this
  // methodology, which names adblock-rust 0.13.3, is no row.
  const withoutMethodology = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.methodologyVersion;
    return copy;
  };
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    assert.deepEqual(withoutMethodology(closed), withoutMethodology(live));
    const relabeled = runForTuple(closed);
    relabeled.provenance.methodologyVersion = live.methodologyVersion;
    assert.doesNotThrow(() => assertR2ProducerContract(relabeled), `${closed.id} relabeled as ${live.id}`);
    const backdated = runForTuple(live);
    backdated.provenance.methodologyVersion = closed.methodologyVersion;
    assert.doesNotThrow(() => assertR2ProducerContract(backdated), `${live.id} relabeled as ${closed.id}`);
    for (const unreviewed of ["1.63.1", "1.64.0", "1.64.2", "1.65.0"]) {
      const between = runForTuple(live);
      between.provenance.methodologyVersion = live.methodologyVersion.replace("-playwright-1.64.1+", `-playwright-${unreviewed}+`);
      assert.notEqual(between.provenance.methodologyVersion, live.methodologyVersion);
      assert.throws(() => assertR2ProducerContract(between), R2ProducerContractError, `Playwright ${unreviewed} on ${live.id}`);
    }
  }
  // One comparison may not pair them: the methodology moved, so a pair across
  // it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "playwright-1-63-0";
  earlier.startedAt = "2026-11-03T10:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "playwright-1-64-1";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "toolchain-2026-11" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// The two rows of the 2026-11 toolchain epoch as the commit before this epoch
// ran them, the October 19 list row and the no-list row, before
// node-detectors-v24 closed them: the canonical pair hashes the same there,
// where they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v30 rows are new.
test("closed v29 reports keep their exact identity when v30 moves the fingerprint observer", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v29-toolchain-2026-11-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v29-toolchain-2026-11-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v30-detectors-v24-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v30-detectors-v24-active-no-adblock");
  // The 2026-12 toolchain epoch has since closed the two v30 rows, so each
  // names its literals, and the live rows are now v34.
  const nowLive = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && liveLists && liveBare && nowLive);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "65d237ac899689dd3ae3ec9c75ca85bf762d136941225c956ea8c403aa43dfaa"
  );
  // The epoch moves the fingerprint observer with the registry, and nothing
  // else a report records.
  const moved = {
    "fingerprint-heuristics": ["fingerprint-observer@12", "fingerprint-observer@13"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v23", digest: "643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v24", digest: "24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    // The 2026-12 toolchain epoch has since retired the methodology both
    // pairs name.
    assert.equal(live.methodologyVersion, RETIRED_V29_NODE_METHODOLOGY);
    assert.notEqual(live.methodologyVersion, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION);
    // The closed rows hold their own frozen copies, never the live objects.
    // The v30 rows name frozen node-detectors-v24 fields since the 2026-12
    // toolchain epoch closed them, so both pairs are held apart from today's
    // live row.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], nowLive[field], `${closed.id} ${field} aliases the live object`);
      assert.notEqual(live[field], nowLive[field], `${live.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists: the closed row names the frozen
  // copy. The 2026-12 toolchain epoch has since closed the v30 list row to the
  // same frozen copy and moved the live constant's engine to adblock-rust
  // 0.13.5, so the copy no longer equals it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.notEqual(liveLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or a moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v30 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v29 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment. Detector findings, which name
  // each detector's version, cannot pair a v29 report with a v30 one. The
  // consent probe did not move, so consent verification is not refused for it.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v23";
  earlier.startedAt = "2026-11-09T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v24";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v24" }, earlier, later);
  const dependents: Record<keyof typeof moved, readonly string[]> = {
    "fingerprint-heuristics": ["detector-findings"]
  };
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), dependents[id].includes(family), `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  assert.equal(mixed.perMetric["consent-verification"].reasons.some((reason) => reason.startsWith("dependency-version-mismatch:")), false);
});

// The two node-detectors-v24 rows as the commit before the 2026-12 toolchain
// epoch declared them, the October 19 list row and the no-list row, before
// that epoch closed them: the canonical pair hashes the same there, where
// they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v31 rows are new.
test("closed v30 reports keep their exact identity when v31 moves the ad-block engine and the Playwright component", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v30-detectors-v24-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v30-detectors-v24-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v31-toolchain-2026-12-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v31-toolchain-2026-12-active-no-adblock");
  // node-detectors-v25 has since closed the two v31 rows, so each names its
  // literals independently of the live rows.
  const nowLive = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  const nowLiveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_BARE_ROW);
  assert.ok(closedLists && closedBare && liveLists && liveBare && nowLive && nowLiveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "e8cb7f5f179b439a0b1bf6c0d47a5e4504e52ffdb639c7198f3b1d747fbd153c"
  );
  // The epoch moves adblock-rust 0.13.3 to 0.13.5 and Playwright 1.64.1 to
  // 1.65.0 (bundled Chromium 156.0.8078.4 to 158.0.8127.18). Of everything a
  // report records, the methodology moves in those two components, and the
  // list row's ad-block identity moves in its engine version. The base token,
  // the v1 corpus line key, moves with the methodology. No detector,
  // obligation, list snapshot or normalization moves.
  // The 2027-01 toolchain epoch has since moved Playwright on to 1.65.1, so
  // the v31 side is named by its literal.
  assert.notEqual(NODE_ADBLOCK_ENGINE_VERSION, "adblock-rust-0.13.5");
  assert.notEqual(NODE_PLAYWRIGHT_VERSION, "1.65.0");
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    assert.equal(closed.methodologyVersion, RETIRED_V29_NODE_METHODOLOGY, closed.id);
    assert.equal(live.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY, live.id);
    assert.equal(
      closed.methodologyVersion
        .replace("-adblock-rust-0.13.3-", "-adblock-rust-0.13.5-")
        .replace("-playwright-1.64.1+", "-playwright-1.65.0+"),
      live.methodologyVersion
    );
    assert.notEqual(closed.methodologyVersion, live.methodologyVersion);
    assert.equal(live.methodologyVersion.startsWith(`${RETIRED_V31_NODE_SCANNER_METHODOLOGY}+`), true);
    assert.equal(closed.methodologyVersion.startsWith(`${RETIRED_V31_NODE_SCANNER_METHODOLOGY}+`), false);
    assert.equal(live.methodologyVersion.startsWith(`${NODE_SCANNER_METHODOLOGY_VERSION}+`), false);
    for (const field of ["normalizationVersion", "detectorRegistry", "detectorVersions", "detectorStatusContractVersion",
      "detectorObligations", "serviceRoleTaxonomy", "trackerCatalog", "publicLimits",
      "phaseOmissionContractVersion", "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v24", digest: "24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c"
    });
    assert.equal(closed.detectorVersions["fingerprint-heuristics"], "fingerprint-observer@13");
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    // The closed rows hold their own frozen copies, never the live objects.
    // node-detectors-v25 has since closed the v31 rows to the frozen fields
    // the v30 rows name, so both are held apart from today's live row.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], nowLive[field], `${closed.id} ${field} aliases the live object`);
      assert.notEqual(live[field], nowLive[field], `${live.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the October 19 lists; only the engine that applies
  // them moved. The closed row names the frozen copy with its engine as a
  // literal. node-detectors-v25 has since closed the v31 list row to its own
  // frozen copy under adblock-rust 0.13.5, and the November 16 list adoption
  // moved the live lists past it. The 2027-02 epoch also changed the engine.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.notDeepEqual({ ...liveLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.notEqual(liveLists.adblockIdentity?.engineVersion, NODE_R2_CURRENT_ADBLOCK_IDENTITY.engineVersion);
  assert.equal(closedLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.3");
  assert.equal(liveLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.5");
  assert.deepEqual(
    { ...closedLists.adblockIdentity, engineVersion: "adblock-rust-0.13.5" },
    { ...liveLists.adblockIdentity }
  );
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The retired methodology is named by the two v29 rows, which
  // node-detectors-v24 closed, and by the two v30 rows closed here, and by no
  // other row. The two v31 rows name the one this epoch declared and, since
  // node-detectors-v25, v26 and v27 kept it, so do the two v32 rows, the three
  // v33 rows (one closed by the November 16 list adoption, two by
  // node-detectors-v27) and the two v34 rows, which the 2027-01 toolchain
  // epoch closed when it moved the methodology on. Only the new rows name
  // the current methodology.
  const rowsNaming = (methodology: string): string[] =>
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.methodologyVersion === methodology).map((tuple) => tuple.id);
  assert.deepEqual(rowsNaming(RETIRED_V29_NODE_METHODOLOGY), [
    "node-v29-toolchain-2026-11-active-lists-2026-10-19",
    "node-v29-toolchain-2026-11-active-no-adblock",
    closedLists.id,
    closedBare.id
  ]);
  assert.deepEqual(rowsNaming(RETIRED_V31_NODE_METHODOLOGY), [
    liveLists.id,
    liveBare.id,
    "node-v32-detectors-v25-active-lists-2026-10-19",
    "node-v32-detectors-v25-active-no-adblock",
    "node-v33-detectors-v26-active-lists-2026-10-19",
    "node-v33-detectors-v26-active-lists-2026-11-16",
    "node-v33-detectors-v26-active-no-adblock",
    "node-v34-detectors-v27-active-lists-2026-11-16",
    "node-v34-detectors-v27-active-no-adblock"
  ]);
  assert.deepEqual(rowsNaming(NODE_R2_PRODUCER_TUPLES.find(t => t.id === V37_LIST_ROW)!.methodologyVersion), [
    V37_LIST_ROW, V37_BARE_ROW, V38_LIST_ROW, V38_BARE_ROW
  ]);
  assert.deepEqual(rowsNaming(NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION), [
    V40_DECEMBER_21_LIST_ROW, nowLiveBare.id, nowLive.id
  ]);
  // Each v30 row equals its v31 row in every field but the id, the
  // methodology and, for the list rows, the engine of the ad-block identity.
  const withoutMoved = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.methodologyVersion;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutMoved(closedLists), withoutMoved(liveLists));
  assert.deepEqual(withoutMoved(closedBare), withoutMoved(liveBare));
  // A no-list report records the engine in its methodology alone, so a v30
  // no-list report relabeled with the v31 methodology is exactly a v31
  // no-list report and the contract accepts it as one, and the reverse.
  const relabeled = runForTuple(closedBare);
  relabeled.provenance.methodologyVersion = liveBare.methodologyVersion;
  assert.doesNotThrow(() => assertR2ProducerContract(relabeled), `${closedBare.id} relabeled as ${liveBare.id}`);
  const backdated = runForTuple(liveBare);
  backdated.provenance.methodologyVersion = closedBare.methodologyVersion;
  assert.doesNotThrow(() => assertR2ProducerContract(backdated), `${liveBare.id} relabeled as ${closedBare.id}`);
  // A list report records the engine twice, so one that mixes a moved
  // component of one identity into the other matches no row.
  const hybrids: Array<[string, NodeR2ProducerTuple, (run: ScanRunV2R2) => void]> = [
    ["v31 methodology on the v30 list row", closedLists, (run) => { run.provenance.methodologyVersion = liveLists.methodologyVersion; }],
    ["v31 engine on the v30 list row", closedLists, (run) => { run.toolchain.adblock = { ...liveLists.adblockIdentity! }; }],
    ["v30 methodology on the v31 list row", liveLists, (run) => { run.provenance.methodologyVersion = closedLists.methodologyVersion; }],
    ["v30 engine on the v31 list row", liveLists, (run) => { run.toolchain.adblock = { ...closedLists.adblockIdentity! }; }]
  ];
  for (const [label, tuple, mutate] of hybrids) {
    const hybrid = runForTuple(tuple);
    mutate(hybrid);
    assert.throws(() => assertR2ProducerContract(hybrid), R2ProducerContractError, label);
  }
  // What the contract refuses on either live row is a methodology no row
  // names: a Playwright version beside the move, an engine version beside it
  // (0.13.4 was published and passed over), and either moved component alone,
  // which no producer wrote.
  for (const live of [liveLists, liveBare]) {
    const unreviewed = [
      ...["1.64.0", "1.64.2", "1.65.1", "1.66.0"].map((version) =>
        live.methodologyVersion.replace("-playwright-1.65.0+", `-playwright-${version}+`)),
      ...["0.13.2", "0.13.4", "0.13.6"].map((version) =>
        live.methodologyVersion.replace("-adblock-rust-0.13.5-", `-adblock-rust-${version}-`)),
      live.methodologyVersion.replace("-adblock-rust-0.13.5-", "-adblock-rust-0.13.3-"),
      live.methodologyVersion.replace("-playwright-1.65.0+", "-playwright-1.64.1+")
    ];
    assert.equal(new Set([...unreviewed, live.methodologyVersion, RETIRED_V29_NODE_METHODOLOGY]).size, unreviewed.length + 2);
    for (const methodology of unreviewed) {
      const between = runForTuple(live);
      between.provenance.methodologyVersion = methodology;
      assert.throws(() => assertR2ProducerContract(between), R2ProducerContractError, `${methodology} on ${live.id}`);
    }
  }
  // One comparison may not pair them: the methodology moved, so a pair across
  // it is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "playwright-1-64-1";
  earlier.startedAt = "2026-11-10T10:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "playwright-1-65-0";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "toolchain-2026-12" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// The two rows of the 2026-12 toolchain epoch as the commit before this epoch
// ran them, the October 19 list row and the no-list row, before
// node-detectors-v25 closed them: the canonical pair hashes the same there,
// where they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v32 rows are new.
test("closed v31 reports keep their exact identity when v32 moves the fingerprint observer", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v31-toolchain-2026-12-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v31-toolchain-2026-12-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v32-detectors-v25-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v32-detectors-v25-active-no-adblock");
  // node-detectors-v26 has since closed the two v32 rows, so each names its
  // literals independently of the live rows.
  const nowLive = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  const nowLiveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_BARE_ROW);
  assert.ok(closedLists && closedBare && liveLists && liveBare && nowLive && nowLiveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "3a6c84c1cba33f31154cbcb98b54d9a1ee8ee9e194344b76ae6c9cb55915b586"
  );
  // The epoch moves the fingerprint observer with the registry, and nothing
  // else a report records.
  const moved = {
    "fingerprint-heuristics": ["fingerprint-observer@13", "fingerprint-observer@14"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v24", digest: "24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v25", digest: "601ebe3084f8066c5ebe90c090bc7254fb81f32f2d979aaf574e009805105a36"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both rows preserve the October 19 lists under adblock-rust 0.13.5.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(closedLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.5");
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(nowLive.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The methodology did not move in this epoch: the closed rows name it by a
  // literal, and these four rows, the three closed v33 rows and the two v34
  // rows are the ones that name it. The 2027-01 toolchain epoch has since
  // moved the live constant on.
  assert.equal(closedLists.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY);
  assert.deepEqual(
    NODE_R2_PRODUCER_TUPLES.filter((tuple) => tuple.methodologyVersion === RETIRED_V31_NODE_METHODOLOGY).map((tuple) => tuple.id),
    [closedLists.id, closedBare.id, liveLists.id, liveBare.id, "node-v33-detectors-v26-active-lists-2026-10-19",
      "node-v33-detectors-v26-active-lists-2026-11-16", "node-v33-detectors-v26-active-no-adblock",
      "node-v34-detectors-v27-active-lists-2026-11-16", "node-v34-detectors-v27-active-no-adblock"]
  );
  assert.notEqual(nowLive.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY);
  // A report mixing the moved registry or a moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v32 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v31 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment. Detector findings, which name
  // each detector's version, cannot pair a v31 report with a v32 one. The
  // consent probe did not move, so consent verification is not refused for it.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v24";
  earlier.startedAt = "2026-11-13T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v25";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v25" }, earlier, later);
  const dependents: Record<keyof typeof moved, readonly string[]> = {
    "fingerprint-heuristics": ["detector-findings"]
  };
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), dependents[id].includes(family), `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  assert.equal(mixed.perMetric["consent-verification"].reasons.some((reason) => reason.startsWith("dependency-version-mismatch:")), false);
});

// The two rows of node-detectors-v25 as the commit before this epoch ran
// them, the October 19 list row and the no-list row, before
// node-detectors-v26 closed them: the canonical pair hashes the same there,
// where they followed the live constants, and here, where they name frozen
// literals. Every other Node and PageGraph row is byte for byte unchanged and
// only the two v33 rows are new.
test("closed v32 reports keep their exact identity when v33 moves the fingerprint observer", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v32-detectors-v25-active-lists-2026-10-19");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v32-detectors-v25-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-lists-2026-10-19");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "cc03c433a8adaa60bb62fce083ea1b07d90ddac4263caedd46e0f70f84d6ea55"
  );
  // The epoch moves the fingerprint observer with the registry, and nothing
  // else a report records.
  const moved = {
    "fingerprint-heuristics": ["fingerprint-observer@14", "fingerprint-observer@15"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v25", digest: "601ebe3084f8066c5ebe90c090bc7254fb81f32f2d979aaf574e009805105a36"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v26", digest: "43a70dc072ba80e54029b52bea3bfed49c232d9ae9b753c5d6649eee833c97c1"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows ran the October 19 lists under adblock-rust 0.13.5, and both
  // now name the frozen copy the v31 list row names: the November 16 list
  // adoption closed the v33 list row and moved the live constant past both.
  // node-detectors-v27 has since closed the v33 no-list row too, to the same
  // frozen node-detectors-v26 fields.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or a moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v33 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v32 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment. Detector findings, which name
  // each detector's version, cannot pair a v32 report with a v33 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v25";
  earlier.startedAt = "2026-11-14T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v26";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v26" }, earlier, later);
  const dependents: Record<keyof typeof moved, readonly string[]> = {
    "fingerprint-heuristics": ["detector-findings"]
  };
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved) as Array<keyof typeof moved>) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), dependents[id].includes(family), `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  assert.equal(mixed.perMetric["consent-verification"].reasons.some((reason) => reason.startsWith("dependency-version-mismatch:")), false);
});

// The November 16 list adoption closes the v33 list row to its exact literals.
// Both pins are the hashes the live rows had at 3f78df9d, computed by
// executing the tables there: the closed list row is byte for byte what
// production served with the October 19 lists, and the no-list row, which a
// list-only adoption does not re-mint, does not move. node-detectors-v27 has
// since closed the adopted row and the no-list row as well, to frozen
// literals.
test("closed v33 list reports keep their October 19 lists when the November 16 lists replace them", () => {
  const closed = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-lists-2026-10-19");
  const adopted = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-lists-2026-11-16");
  const bare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-no-adblock");
  assert.ok(closed && adopted && bare);
  assert.equal(sha256Hex(canonicalJson(closed)), "c6655c9964ceb46a36e1cf0cbd0908e3c5137ff412c95d76eacd9f8df7c4d96e");
  assert.equal(sha256Hex(canonicalJson(bare)), "63d65c07486662df6f167e4b11fba1c76636507312e215c0bfd7807ea7616ecc");
  // Only the list snapshot moved.
  const withoutLists = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutLists(closed), withoutLists(adopted));
  assert.deepEqual(withoutLists(bare), withoutLists(adopted));
  assert.equal(closed.adblockIdentity, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(adopted.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  // The November 23 list adoption has since moved the live constant past it.
  assert.notDeepEqual({ ...adopted.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(bare.adblockIdentity, null);
  assert.notEqual(adopted.adblockIdentity?.manifestDigest, closed.adblockIdentity?.manifestDigest);
  assert.equal(adopted.adblockIdentity?.engineVersion, closed.adblockIdentity?.engineVersion);
  // The three rows hold frozen copies, never the live objects.
  const live = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(live);
  for (const tuple of [closed, adopted, bare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(tuple[field], live[field], `${tuple.id} ${field} aliases the live object`);
    }
  }
  for (const tuple of [closed, adopted, bare]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  // A report measured today with the October 19 lists still reads after the
  // adoption deploys, and one claiming lists no row names reads nowhere.
  const measuredBefore = runForTuple(adopted);
  measuredBefore.toolchain.adblock = { ...HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY };
  assert.doesNotThrow(() => assertR2ProducerContract(measuredBefore));
  const unknownLists = runForTuple(adopted);
  unknownLists.toolchain.adblock = { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY, manifestDigest: "0".repeat(64) };
  assert.throws(() => assertR2ProducerContract(unknownLists), R2ProducerContractError);
});

// The two live node-detectors-v26 rows as this checkout's parent ran them, the
// November 16 list row and the no-list row, before node-detectors-v27 closed
// them: the canonical pair hashes the same there, where they followed the live
// constants, and here, where they name frozen literals (computed by executing
// the tables at the parent). Every other Node and PageGraph row is byte for
// byte unchanged and only the two v34 rows are new.
test("closed v33 reports keep their exact identity when v34 moves only the policy cross-check", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-lists-2026-11-16");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v33-detectors-v26-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v34-detectors-v27-active-lists-2026-11-16");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v34-detectors-v27-active-no-adblock");
  assert.ok(closedLists && closedBare && liveLists && liveBare);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "6b0d82e62f6e2fdb83d359550812d368ee143450c83d01419a362f3656ee5b2d"
  );
  // The epoch moves the privacy-policy cross-check (pdf.js and undici) with
  // the registry, and nothing else a report records.
  const moved = {
    "privacy-policy": ["policy-text-cross-check@13", "policy-text-cross-check@14"]
  } as const;
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    for (const field of ["methodologyVersion", "normalizationVersion", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v26", digest: "43a70dc072ba80e54029b52bea3bfed49c232d9ae9b753c5d6649eee833c97c1"
    });
    assert.deepEqual(live.detectorRegistry, {
      version: "node-detectors-v27", digest: "2ac1c5c3eefb8acdbb28e13f1142b39d6f2518011c9f72cdde081859aa5d44e0"
    });
    assert.deepEqual(
      Object.keys(live.detectorVersions).filter(
        (id) => live.detectorVersions[id as keyof typeof live.detectorVersions] !==
          closed.detectorVersions[id as keyof typeof closed.detectorVersions]
      ),
      Object.keys(moved)
    );
    for (const [id, [before, after]] of Object.entries(moved)) {
      assert.equal(closed.detectorVersions[id as keyof typeof moved], before, `${closed.id} ${id}`);
      assert.equal(live.detectorVersions[id as keyof typeof moved], after, `${live.id} ${id}`);
    }
    assert.equal(live.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION);
    assert.equal(live.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY);
    // The closed rows hold their own frozen copies, never the live objects.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], live[field], `${closed.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows run the November 16 lists under adblock-rust 0.13.5. The
  // closed row names the frozen copy, which is never the live object, so an
  // adoption moves the live row alone. The 2027-01 toolchain epoch has since
  // closed the v34 list row to the same frozen copy, and the November 23 list
  // adoption has moved the live constant past it.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(closedLists.adblockIdentity?.engineVersion, "adblock-rust-0.13.5");
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // A report mixing the moved registry or the moved detector across the two
  // identities, in either direction, matches no row.
  const hybrids: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
    ["registry", (run, from) => { run.provenance.detectorRegistry = { ...from.detectorRegistry }; }],
    ...Object.keys(moved).map((id): [string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void] => [
      id,
      (run, from) => {
        run.detectors[id as keyof typeof moved].version = from.detectorVersions[id as keyof typeof moved];
      }
    ])
  ];
  for (const [label, mutate] of hybrids) {
    for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
      const forward = runForTuple(closed);
      mutate(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v34 ${label} on the ${closed.id} identity`);
      const backdated = runForTuple(live);
      mutate(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v33 ${label} on the ${live.id} identity`);
    }
  }
  // The normalization and methodology did not move, so a comparison across
  // the epoch keeps every family's environment; only detector findings, which
  // name each detector's version, cannot pair a v33 report with a v34 one.
  const earlier = runForTuple(closedLists);
  earlier.runId = "detectors-v26";
  earlier.startedAt = "2026-11-16T06:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "detectors-v27";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "detectors-v27" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), false, family);
    for (const id of Object.keys(moved)) {
      assert.equal(verdict.reasons.includes(`dependency-version-mismatch:${id}`), family === "detector-findings", `${family} ${id}`);
    }
  }
  assert.equal(mixed.perMetric["detector-findings"].eligible, false);
});

// The two live node-detectors-v27 rows as this checkout's parent ran them
// (6d9ec912, the November 16 list row and the no-list row), before the
// 2027-01 toolchain epoch closed them: the canonical pair hashes the same
// there, where they followed the live constants, and here, where they name
// frozen literals (computed by executing the tables at 6d9ec912), and so does
// the PageGraph row the epoch froze. Every other Node and PageGraph row is
// byte for byte unchanged and only the two v35 rows and one PageGraph row are
// new.
test("closed v34 reports keep their exact identity when v35 moves the Playwright component and the public-suffix engine", () => {
  const closedLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v34-detectors-v27-active-lists-2026-11-16");
  const closedBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v34-detectors-v27-active-no-adblock");
  const liveLists = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v35-toolchain-2027-01-active-lists-2026-11-16");
  const liveBare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v35-toolchain-2027-01-active-no-adblock");
  // All v35 rows now use frozen literals.
  const nowLive = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(closedLists && closedBare && liveLists && liveBare && nowLive);
  assert.equal(
    sha256Hex(canonicalJson([closedLists, closedBare])),
    "f2ac624e92f0321adee08b8dbc336d17c00a776879809a01d0b78cf2582db5e0"
  );
  // The epoch moves Playwright 1.65.0 to 1.65.1 (bundled Chromium
  // 158.0.8127.18 to 159.0.8154.6) and tldts 7.4.16 to 7.5.4. Of everything a
  // report records, the methodology moves in its Playwright component and the
  // normalization in its public-suffix engine; no detector, registry,
  // obligation, list snapshot or catalog moves.
  assert.notEqual(NODE_PLAYWRIGHT_VERSION, "1.65.1");
  assert.notEqual(PUBLIC_SUFFIX_ENGINE_VERSION, "tldts@7.5.4");
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    assert.equal(closed.methodologyVersion, RETIRED_V31_NODE_METHODOLOGY, closed.id);
    assert.equal(closed.normalizationVersion, RETIRED_V26_NODE_NORMALIZATION, closed.id);
    assert.equal(live.methodologyVersion, RETIRED_V35_NODE_METHODOLOGY, live.id);
    assert.equal(live.normalizationVersion, RETIRED_V35_NODE_NORMALIZATION, live.id);
    assert.equal(closed.methodologyVersion.replace("-playwright-1.65.0+", "-playwright-1.65.1+"), live.methodologyVersion);
    assert.equal(closed.normalizationVersion.replace("+tldts@7.4.16+", "+tldts@7.5.4+"), live.normalizationVersion);
    assert.notEqual(closed.methodologyVersion, live.methodologyVersion);
    assert.notEqual(closed.normalizationVersion, live.normalizationVersion);
    assert.equal(live.methodologyVersion.startsWith(`${RETIRED_V35_NODE_SCANNER_METHODOLOGY}+`), true);
    assert.equal(closed.methodologyVersion.startsWith(`${RETIRED_V31_NODE_SCANNER_METHODOLOGY}+`), true);
    for (const field of ["detectorRegistry", "detectorVersions", "detectorStatusContractVersion", "detectorObligations",
      "serviceRoleTaxonomy", "trackerCatalog", "adblockIdentity", "publicLimits", "phaseOmissionContractVersion",
      "runtimeIdentity"] as const) {
      assert.deepEqual(closed[field], live[field], `${closed.id} ${field}`);
    }
    assert.deepEqual(closed.detectorRegistry, {
      version: "node-detectors-v27", digest: "2ac1c5c3eefb8acdbb28e13f1142b39d6f2518011c9f72cdde081859aa5d44e0"
    });
    assert.equal(closed.detectorVersions["privacy-policy"], "policy-text-cross-check@14");
    // Both generations now share the frozen v27 fields.
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(closed[field], nowLive[field], `${closed.id} ${field} aliases the live object`);
      assert.notEqual(live[field], nowLive[field], `${live.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(closed)), closed.id);
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(live)), live.id);
  }
  // Both list rows ran the November 16 lists under adblock-rust 0.13.5, and
  // both now name the frozen copy: the November 23 list adoption closed the
  // v35 list row and moved the live constant past both.
  assert.equal(closedLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(liveLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  assert.notEqual(closedLists.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.notDeepEqual({ ...closedLists.adblockIdentity }, { ...NODE_R2_CURRENT_ADBLOCK_IDENTITY });
  assert.equal(closedBare.adblockIdentity, null);
  assert.equal(liveBare.adblockIdentity, null);
  // The four v35 rows alone used this methodology and normalization.
  const ids = (predicate: (tuple: NodeR2ProducerTuple) => boolean): string[] =>
    NODE_R2_PRODUCER_TUPLES.filter(predicate).map((tuple) => tuple.id);
  const v35Ids = [liveLists.id, "node-v35-toolchain-2027-01-active-lists-2026-11-23", V35_DECEMBER_LIST_ROW, liveBare.id];
  assert.deepEqual(ids((tuple) => tuple.methodologyVersion === RETIRED_V35_NODE_METHODOLOGY), v35Ids);
  assert.deepEqual(ids((tuple) => tuple.normalizationVersion === RETIRED_V35_NODE_NORMALIZATION), v35Ids);
  assert.equal(ids((tuple) => tuple.methodologyVersion === RETIRED_V31_NODE_METHODOLOGY).at(-1), closedBare.id);
  assert.equal(ids((tuple) => tuple.normalizationVersion === RETIRED_V26_NODE_NORMALIZATION).length, 19);
  // The outgoing normalization stays accepted for both observers as the
  // recorded owner exception, paired with the three methodologies its rows ran.
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V26_NODE_NORMALIZATION), true);
  assert.equal(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V26_PAGEGRAPH_NORMALIZATION), true);
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V26_NODE_NORMALIZATION], [
    RETIRED_V15_NODE_METHODOLOGY,
    RETIRED_V29_NODE_METHODOLOGY,
    RETIRED_V31_NODE_METHODOLOGY
  ]);
  // Both PageGraph generations now use the frozen catalog.
  const frozenPageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-shared-worker-ended-active");
  const v35PageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "pagegraph-v4-tldts754-active");
  const livePageGraphRow = PAGEGRAPH_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_PAGEGRAPH_ROW);
  assert.ok(frozenPageGraphRow && v35PageGraphRow && livePageGraphRow);
  assert.equal(v35PageGraphRow.normalizationVersion, RETIRED_V35_PAGEGRAPH_NORMALIZATION);
  assert.equal(frozenPageGraphRow.trackerCatalog, v35PageGraphRow.trackerCatalog);
  assert.equal(sha256Hex(canonicalJson(frozenPageGraphRow)), "d4c563e362f8c7aeef7d84dde107505c51178c8ae6139874c563686f8f7ae8e9");
  assert.equal(frozenPageGraphRow.normalizationVersion, RETIRED_V26_PAGEGRAPH_NORMALIZATION);
  assert.equal(livePageGraphRow.normalizationVersion, PAGEGRAPH_R2_NORMALIZATION_VERSION);
  assert.equal(frozenPageGraphRow.trackerCatalog, PAGEGRAPH_R2_PRODUCER_TUPLES.at(23)!.trackerCatalog);
  assert.notDeepEqual(frozenPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  assert.notEqual(frozenPageGraphRow.trackerCatalog, livePageGraphRow.trackerCatalog);
  assert.equal(PAGEGRAPH_R2_PRODUCER_TUPLES.at(-1), livePageGraphRow);
  // A report mixing either moved component across the two identities, in
  // either direction, matches no row, and so does a reviewed component beside
  // a version no producer wrote.
  for (const [closed, live] of [[closedLists, liveLists], [closedBare, liveBare]] as const) {
    const swaps: Array<[string, (run: ScanRunV2R2, from: NodeR2ProducerTuple) => void]> = [
      ["methodology", (run, from) => { run.provenance.methodologyVersion = from.methodologyVersion; }],
      ["normalization", (run, from) => { run.toolchain.normalizationVersion = from.normalizationVersion; }]
    ];
    for (const [label, swap] of swaps) {
      const forward = runForTuple(closed);
      swap(forward, live);
      assert.throws(() => assertR2ProducerContract(forward), R2ProducerContractError, `v35 ${label} on ${closed.id}`);
      const backdated = runForTuple(live);
      swap(backdated, closed);
      assert.throws(() => assertR2ProducerContract(backdated), R2ProducerContractError, `v34 ${label} on ${live.id}`);
    }
    for (const unreviewed of ["1.65.2", "1.66.0"]) {
      const between = runForTuple(live);
      between.provenance.methodologyVersion = live.methodologyVersion.replace("-playwright-1.65.1+", `-playwright-${unreviewed}+`);
      assert.notEqual(between.provenance.methodologyVersion, live.methodologyVersion);
      assert.throws(() => assertR2ProducerContract(between), R2ProducerContractError, `Playwright ${unreviewed} on ${live.id}`);
    }
    for (const unreviewed of ["7.4.17", "7.5.3", "7.5.5"]) {
      const between = runForTuple(live);
      between.toolchain.normalizationVersion = live.normalizationVersion.replace("+tldts@7.5.4+", `+tldts@${unreviewed}+`);
      assert.notEqual(between.toolchain.normalizationVersion, live.normalizationVersion);
      assert.throws(() => assertR2ProducerContract(between), R2ProducerContractError, `tldts ${unreviewed} on ${live.id}`);
    }
  }
  // One comparison may not pair them: the methodology and the normalization
  // moved, so a pair across them is ineligible for every family.
  const earlier = runForTuple(closedLists);
  earlier.runId = "playwright-1-65-0";
  earlier.startedAt = "2026-11-16T10:00:00.000Z";
  const later = runForTuple(liveLists);
  later.runId = "playwright-1-65-1";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "toolchain-2027-01" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.equal(verdict.reasons.includes("dependency-version-mismatch:environment"), true, family);
  }
});

// Computed from the complete tables at 6f6cf958, before the December 12
// adoption. Removing the one new row must recover both tables in order.
test("the December 12 adoption preserves all 107 prior Node rows and all 23 PageGraph rows", () => {
  const previous = NODE_R2_PRODUCER_TUPLES.slice(0, 108).filter((tuple) => tuple.id !== V35_DECEMBER_LIST_ROW);
  assert.equal(previous.length, 107);
  assert.equal(sha256Hex(canonicalJson(previous)), "b14a4c7f75eda53fb613358186c33c1e5c54078bea23f161a9551fcc5505121f");
  assert.equal(
    sha256Hex(canonicalJson(PAGEGRAPH_R2_PRODUCER_TUPLES.slice(0, 23))),
    "f1dab18b9be7757b66e5e7cc40dc636653d4b537e386b4a0d86711b5c07f1a7a"
  );
});

// The November 16 and no-list pins come from 5dd5ff23. The November 23
// pin comes from 6f6cf958, where that row still followed the live objects.
test("v35 reads both November snapshots after the December 12 list adoption", () => {
  const november16 = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v35-toolchain-2027-01-active-lists-2026-11-16");
  const november23 = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v35-toolchain-2027-01-active-lists-2026-11-23");
  const adopted = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === V35_DECEMBER_LIST_ROW);
  const bare = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === "node-v35-toolchain-2027-01-active-no-adblock");
  const current = NODE_R2_PRODUCER_TUPLES.find((tuple) => tuple.id === CURRENT_NODE_LIST_ROW);
  assert.ok(november16 && november23 && adopted && bare && current);
  assert.equal(sha256Hex(canonicalJson(november16)), "56671383834b8e5693d650c87fd8f40c2c562757b40d2c86a5edd3c9a420a97c");
  assert.equal(sha256Hex(canonicalJson(november23)), "8ee04a5a45828abe8c79c080b24f48566ce6131bbe6b1d70f6970bf397f47da4");
  assert.equal(sha256Hex(canonicalJson(bare)), "0f3fee5155b637c2833bff4377b8616e27c671c54bf8e7979799490938b16b02");
  // Only the list snapshot moved.
  const withoutLists = (tuple: NodeR2ProducerTuple): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...tuple };
    delete copy.id;
    delete copy.adblockIdentity;
    return copy;
  };
  assert.deepEqual(withoutLists(bare), withoutLists(adopted));
  assert.equal(november16.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(november23.adblockIdentity, HISTORICAL_R2_LISTS_2026_11_23_ADBLOCK_0_13_5_IDENTITY);
  assert.ok(adopted.adblockIdentity);
  assert.equal(adopted.adblockIdentity, HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_5_IDENTITY);
  assert.equal(adopted.adblockIdentity.fetchedAt, "2026-12-12T10:51:01.393Z");
  assert.equal(adopted.adblockIdentity.manifestDigest, "4ed57f0a7ff1c31d7c276cab1d888f30388a87a8e9eb893a28288ddced6199d5");
  assert.equal(bare.adblockIdentity, null);
  for (const closed of [november16, november23]) {
    assert.ok(closed.adblockIdentity);
    assert.deepEqual(withoutLists(closed), withoutLists(adopted));
    assert.notEqual(adopted.adblockIdentity.manifestDigest, closed.adblockIdentity.manifestDigest);
    assert.equal(adopted.adblockIdentity.engineVersion, closed.adblockIdentity.engineVersion);
    const measuredBefore = runForTuple(adopted);
    measuredBefore.toolchain.adblock = { ...closed.adblockIdentity };
    assert.doesNotThrow(() => assertR2ProducerContract(measuredBefore));
  }
  for (const tuple of [november16, november23, adopted, bare]) {
    for (const field of ["detectorRegistry", "detectorVersions", "detectorObligations", "serviceRoleTaxonomy",
      "trackerCatalog", "publicLimits"] as const) {
      assert.notEqual(tuple[field], current[field], `${tuple.id} ${field} aliases the live object`);
    }
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(tuple)), tuple.id);
  }
  const unknownLists = runForTuple(adopted);
  unknownLists.toolchain.adblock = { ...adopted.adblockIdentity, manifestDigest: "0".repeat(64) };
  assert.throws(() => assertR2ProducerContract(unknownLists), R2ProducerContractError);
});

// Full-table hashes from 4dc3831c. The previous list and no-list rows and the
// PageGraph producer retain the exact wire identities they published.
test("the 2027-02 toolchain appends two Node producers and one PageGraph producer without rewriting history", () => {
  const priorNode = NODE_R2_PRODUCER_TUPLES.slice(0, 108);
  const priorPageGraph = PAGEGRAPH_R2_PRODUCER_TUPLES.slice(0, 23);
  assert.equal(priorNode.length, 108);
  assert.equal(priorPageGraph.length, 23);
  assert.equal(sha256Hex(canonicalJson(priorNode)), "834d0913d032c41b0fb2c6bdaed0e332dde0dc37d1ec44ac3631606f94d6ae39");
  assert.equal(sha256Hex(canonicalJson(priorPageGraph)), "f1dab18b9be7757b66e5e7cc40dc636653d4b537e386b4a0d86711b5c07f1a7a");
  assert.deepEqual(HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION[RETIRED_V35_NODE_NORMALIZATION], [
    RETIRED_V35_NODE_METHODOLOGY
  ]);
  assert.ok(SUPERSEDED_R2_NORMALIZATIONS["node-playwright"].includes(RETIRED_V35_NODE_NORMALIZATION));
  assert.ok(SUPERSEDED_R2_NORMALIZATIONS["pagegraph-import"].includes(RETIRED_V35_PAGEGRAPH_NORMALIZATION));

  const previous = priorPageGraph.at(-1);
  const current = PAGEGRAPH_R2_PRODUCER_TUPLES.at(23);
  assert.ok(previous && current);
  assert.equal(previous.id, "pagegraph-v4-tldts754-active");
  assert.equal(previous.normalizationVersion, RETIRED_V35_PAGEGRAPH_NORMALIZATION);
  assert.deepEqual(current, {
    ...previous,
    id: "pagegraph-v4-tldts768-active",
    normalizationVersion: previous.normalizationVersion.replace("+tldts@7.5.4+", "+tldts@7.6.8+")
  });
  const active = PAGEGRAPH_R2_PRODUCER_TUPLES.at(24)!;
  assert.equal(active.id, V39_PAGEGRAPH_ROW);
  assert.notDeepEqual(active.trackerCatalog, current.trackerCatalog);
  assert.deepEqual(active, { ...current, id: V39_PAGEGRAPH_ROW,
    trackerCatalog: { source: "Hand-curated service catalog", version: "hand-curated-2026.12",
      entries: 145, digest: "2e0cca30e5b700ff21262eb71b913ac66da74a8415e93f4357eca133a434308e" },
    normalizationVersion: current.normalizationVersion.replace("3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1", PUBLIC_STRING_POLICY_DIGEST).replace("pagegraph-request-evidence-v1", "pagegraph-request-evidence-v2") });
});

test("v36 accepts the complete measurement stack and rejects mixed v35 identities", () => {
  const oldLists = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === V35_DECEMBER_LIST_ROW);
  const oldBare = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === "node-v35-toolchain-2027-01-active-no-adblock");
  const newLists = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === V36_DECEMBER_12_LIST_ROW);
  const newBare = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === V36_BARE_ROW);
  assert.ok(oldLists && oldBare && newLists && newBare);
  assert.ok(newBare.methodologyVersion.includes("-playwright-1.65.1+"));
  assert.equal(NODE_ADBLOCK_ENGINE_VERSION, "adblock-rust-0.13.11");
  assert.equal(PUBLIC_SUFFIX_ENGINE_VERSION, "tldts@7.6.10");
  assert.equal(newLists.adblockIdentity, HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_7_IDENTITY);
  assert.equal(newBare.adblockIdentity, null);
  for (const [before, after] of [[oldLists, newLists], [oldBare, newBare]] as const) {
    assert.deepEqual(after, {
      ...before,
      id: after.id,
      methodologyVersion: before.methodologyVersion.replace("-adblock-rust-0.13.5-", "-adblock-rust-0.13.7-"),
      normalizationVersion: before.normalizationVersion.replace("+tldts@7.5.4+", "+tldts@7.6.8+"),
      detectorRegistry: {
        version: "node-detectors-v28",
        digest: "67e4acc9b9b0d7959ee2307ae9a2e031124f37c812ae35912da62ece4fe7f0a4"
      },
      detectorVersions: { ...before.detectorVersions, "privacy-policy": "policy-text-cross-check@15" },
      adblockIdentity: before.adblockIdentity && { ...before.adblockIdentity, engineVersion: "adblock-rust-0.13.7" }
    });
    assert.ok(!after.methodologyVersion.startsWith(`${NODE_SCANNER_METHODOLOGY_VERSION}+`));
    const unqualified = runForTuple(after);
    unqualified.provenance.methodologyVersion = after.methodologyVersion.replace("-playwright-1.65.1+", "-playwright-1.66.0+");
    assert.throws(() => assertR2ProducerContract(unqualified), R2ProducerContractError, `Playwright 1.66.0 on ${after.id}`);
    const skipped = runForTuple(after);
    skipped.provenance.methodologyVersion = after.methodologyVersion.replace("adblock-rust-0.13.7", "adblock-rust-0.13.6");
    if (skipped.toolchain.adblock) skipped.toolchain.adblock.engineVersion = "adblock-rust-0.13.6";
    assert.throws(() => assertR2ProducerContract(skipped), R2ProducerContractError, `adblock-rust 0.13.6 on ${after.id}`);
    // Select each changed component independently. Only the two complete sets
    // may pass, including when both reports ran without any lists.
    const swaps: Array<(run: ScanRunV2R2) => void> = [
      (run) => { run.provenance.methodologyVersion = after.methodologyVersion; },
      (run) => { run.toolchain.normalizationVersion = after.normalizationVersion; },
      (run) => { run.provenance.detectorRegistry = { ...after.detectorRegistry }; },
      (run) => { run.detectors["privacy-policy"].version = after.detectorVersions["privacy-policy"]; }
    ];
    const lists = after.adblockIdentity;
    if (lists) swaps.push((run) => { run.toolchain.adblock = { ...lists }; });
    const all = (1 << swaps.length) - 1;
    for (let mask = 0; mask <= all; mask++) {
      const run = runForTuple(before);
      swaps.forEach((swap, i) => { if (mask & (1 << i)) swap(run); });
      if (mask === 0 || mask === all) assert.doesNotThrow(() => assertR2ProducerContract(run));
      else assert.throws(() => assertR2ProducerContract(run), R2ProducerContractError, `${before.id} mixed fields ${mask}`);
    }
  }

  const earlier = runForTuple(oldLists);
  earlier.runId = "toolchain-v35";
  earlier.startedAt = "2026-12-12T11:00:00.000Z";
  const later = runForTuple(newLists);
  later.runId = "toolchain-v36";
  later.startedAt = "2026-12-12T12:00:00.000Z";
  const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "toolchain-2027-02" }, earlier, later);
  for (const [family, verdict] of Object.entries(mixed.perMetric)) {
    assert.equal(verdict.eligible, false, family);
    assert.ok(verdict.reasons.includes("dependency-version-mismatch:environment"), family);
  }
});

// Full tables at d3fb2328, including the v36 producer without lists.
test("the December 17 refresh adds one v36 list identity and preserves all prior producer identities", () => {
  const previous = NODE_R2_PRODUCER_TUPLES.slice(0, 111).filter(tuple => tuple.id !== V36_DECEMBER_17_LIST_ROW);
  assert.equal(previous.length, 110);
  assert.equal(sha256Hex(canonicalJson(previous)), "01a221ea249dcf5bca2263415c6de9bdb26919e69cfadbacfa59f1395d67f011");
  assert.equal(sha256Hex(canonicalJson(PAGEGRAPH_R2_PRODUCER_TUPLES.slice(0, 24))), "d9ac625cafe545c2de9ac311be374212d2e0dada7aa9289246dcb037ba2a3f52");

  const december12 = previous.find(tuple => tuple.id === V36_DECEMBER_12_LIST_ROW);
  const december17 = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === V36_DECEMBER_17_LIST_ROW);
  assert.ok(december12?.adblockIdentity && december17?.adblockIdentity);
  assert.notEqual(december17.detectorRegistry, NODE_R2_PRODUCER_TUPLES.at(-1)!.detectorRegistry);
  assert.notEqual(december17.detectorVersions, NODE_R2_PRODUCER_TUPLES.at(-1)!.detectorVersions);
  assert.equal(december17.adblockIdentity, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY);
  assert.deepEqual(december17, {
    ...december12,
    id: V36_DECEMBER_17_LIST_ROW,
    adblockIdentity: {
      ...december12.adblockIdentity,
      fetchedAt: "2026-12-17T18:23:56.931Z",
      manifestDigest: "4e4618b4ee17ffb11d128f704541da5e3274a23dadb0e9a8c54b39295736efef"
    }
  });
  for (const row of [december12, december17]) {
    assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(row)));
  }

  // The v35 engine used the December 12 rules but never the December 17 rules.
  const v35 = previous.find(tuple => tuple.id === V35_DECEMBER_LIST_ROW);
  assert.ok(v35?.adblockIdentity);
  const mixed = runForTuple(v35);
  mixed.toolchain.adblock = { ...december17.adblockIdentity, engineVersion: v35.adblockIdentity.engineVersion };
  assert.throws(() => assertR2ProducerContract(mixed), R2ProducerContractError);
});

// Canonical table captured from 0ce2096a before moving any pins.
test("Chromium 161 preserves every older producer and cannot be compared across the browser change", () => {
  assert.equal(NODE_PLAYWRIGHT_VERSION, "1.66.1");
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 111))), "2f24cff41c05b7c343b36a8ac6c4b2e16cb5d88a61d4bdf9be90d0e61c3d2259");
  for (const [beforeId, afterId] of [[V36_DECEMBER_17_LIST_ROW, V37_LIST_ROW], [V36_BARE_ROW, V37_BARE_ROW]]) {
    const before = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === beforeId);
    const after = NODE_R2_PRODUCER_TUPLES.find(tuple => tuple.id === afterId);
    assert.ok(before && after);
    assert.deepEqual(after, {
      ...before, id: afterId,
      methodologyVersion: before.methodologyVersion.replace("-playwright-1.65.1+", "-playwright-1.66.1+")
    });
    assert.ok(!after.methodologyVersion.startsWith(`${NODE_SCANNER_METHODOLOGY_VERSION}+`));
    if (before.adblockIdentity) {
      assert.notEqual(before.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
      assert.deepEqual(after.adblockIdentity, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY);
    }
    const earlier = runForTuple(before);
    const later = runForTuple(after);
    earlier.runId = "chromium-159";
    later.runId = "chromium-161";
    earlier.startedAt = "2026-12-21T11:00:00.000Z";
    later.startedAt = "2026-12-21T12:00:00.000Z";
    for (const run of [earlier, later]) assert.doesNotThrow(() => assertR2ProducerContract(run));
    const verdict = evaluateComparabilityR2({ kind: "temporal", pairId: "chromium-161" }, earlier, later);
    for (const [family, result] of Object.entries(verdict.perMetric)) {
      assert.equal(result.eligible, false, family);
      assert.ok(result.reasons.includes("dependency-version-mismatch:environment"), family);
    }
  }
});

test("policy whitespace handling changes only the detector identity and withholds comparisons across versions", () => {
  assert.equal(NODE_R2_PRODUCER_TUPLES.length, 121);
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 113))), "03316a74ca0b01ab9a5592498cc82898f829ca137e93b39665598d78af2ca95f");
  for (const [oldId, newId] of [[V37_LIST_ROW, V38_LIST_ROW], [V37_BARE_ROW, V38_BARE_ROW]]) {
    const before = NODE_R2_PRODUCER_TUPLES.find(t => t.id === oldId);
    const after = NODE_R2_PRODUCER_TUPLES.find(t => t.id === newId);
    assert.ok(before && after);
    assert.deepEqual(after, {
      ...before, id: newId,
      detectorRegistry: { version: "node-detectors-v29", digest: "7b25b603420d82b9baccfda5471a0421449c7cff5b1d02642931575d1bc86a6e" },
      detectorVersions: { ...before.detectorVersions, "privacy-policy": "policy-text-cross-check@16" }
    });
    if (before.adblockIdentity) assert.deepEqual(after.adblockIdentity, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY);
    for (const [row, other] of [[before, after], [after, before]]) {
      const mixed = runForTuple(row);
      mixed.detectors["privacy-policy"].version = other.detectorVersions["privacy-policy"];
      assert.throws(() => assertR2ProducerContract(mixed), R2ProducerContractError);
    }
    const earlier = runForTuple(before);
    const later = runForTuple(after);
    earlier.runId = "policy-matching-15";
    later.runId = "policy-matching-16";
    earlier.startedAt = "2026-12-22T01:00:00.000Z";
    later.startedAt = "2026-12-22T02:00:00.000Z";
    for (const run of [earlier, later]) assert.doesNotThrow(() => assertR2ProducerContract(run));
    const mixed = evaluateComparabilityR2({ kind: "temporal", pairId: "policy-spacing" }, earlier, later);
    for (const [family, result] of Object.entries(mixed.perMetric)) {
      assert.equal(result.reasons.includes("dependency-version-mismatch:environment"), false, family);
      assert.equal(result.reasons.includes("dependency-version-mismatch:privacy-policy"), family === "detector-findings", family);
    }
    assert.equal(mixed.perMetric["detector-findings"].eligible, false);
  }
});

test("the updated measurement rules retain every earlier tuple and reject mixed detector versions", () => {
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 115))),
    "79ed88de0d0ce781c9541c7a190d88457997178765b70feb5a56f1e3e9c8829d");
  for (const [oldId, newId] of [[V38_LIST_ROW, V39_LIST_ROW], [V38_BARE_ROW, V39_BARE_ROW]]) {
    const before = NODE_R2_PRODUCER_TUPLES.find(t => t.id === oldId)!;
    const after = NODE_R2_PRODUCER_TUPLES.find(t => t.id === newId)!;
    assert.notEqual(before.methodologyVersion, after.methodologyVersion);
    assert.deepEqual(after.detectorRegistry, { version: "node-detectors-v30", digest: "7b8f68e79601f52cb80dccb301ea54e262c9754c14d305e9f250ebd234622bd3" });
    assert.deepEqual(after.adblockIdentity, before.adblockIdentity);
    assert.notDeepEqual(before.trackerCatalog, after.trackerCatalog);
    assert.deepEqual(after.trackerCatalog, PAGEGRAPH_R2_PRODUCER_TUPLES.at(-1)!.trackerCatalog);
    for (const [row, other] of [[before, after], [after, before]]) {
      assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(row)));
      for (const key of ["fingerprint-heuristics", "consent-banner", "pixel-events", "privacy-policy", "keystroke-exfiltration"] as const) {
        const mixed = runForTuple(row);
        mixed.detectors[key].version = other.detectorVersions[key];
        assert.throws(() => assertR2ProducerContract(mixed), R2ProducerContractError);
      }
    }
  }
});

function beforeObservationPolicy() {
  const now = publicStringPolicyInputs();
  const added = new Set([
    PAGEGRAPH_FRAME_SCOPE, PAGEGRAPH_LOCAL_URLS, PAGEGRAPH_BLOCKED, PAGEGRAPH_DELIVERY, PAGEGRAPH_NO_ADDRESS,
    CONSENT_RESPONSE_FAILED_WARNING, CONSENT_RELOAD_FAILED_WARNING,
    TYPING_ATTEMPT_RECORDED, TYPING_ATTEMPT_OMITTED,
    ...["Accept all", "Reject all"].flatMap(label => [
      `This visit was asked to choose "${label}" on a cookie/consent banner, and clicked a control that never visibly responded. A page shows an unresponsive control both when it is a decoy in front of the real one and when the real one acts more slowly than the scanner waits, so whether a choice registered is unknown, and this visit's requests, cookies, and storage may include traffic from after that click.`,
      `This visit was asked to choose "${label}" on a cookie/consent banner, but one or more frames could not be read, so the search did not cover the whole page. A recognizable control may exist in a frame this visit could not search, and no control was clicked.`
    ])
  ]);
  const fixedWarnings = now.fixedWarnings.filter(text => !added.has(text));
  assert.equal(fixedWarnings.length, now.fixedWarnings.length - 13);
  assert.equal(now.historicalTrackerCatalogs[2].version, "hand-curated-2026.08");
  return { ...now, historicalTrackerCatalogs: now.historicalTrackerCatalogs.slice(0, 2), fixedWarnings, dynamicWarningPatterns: "scanner-warning-patterns-v10" };
}

test("the observation update preserves the exact previous public vocabulary and both producer histories", () => {
  assert.equal(sha256Hex(canonicalJson(beforeObservationPolicy())), "3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1");
  assert.equal(PAGEGRAPH_R2_PRODUCER_TUPLES.length, 26);
  assert.equal(sha256Hex(canonicalJson(PAGEGRAPH_R2_PRODUCER_TUPLES.slice(0, 24))),
    "d9ac625cafe545c2de9ac311be374212d2e0dada7aa9289246dcb037ba2a3f52");
});

test("December 21 changes only the list identity and keeps all 117 prior producers intact", () => {
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 117))),
    "d11afe4ac091994449181a9d9955f5d42cb98266ee81032195188e8e7ba5dd8e");
  const prior = NODE_R2_PRODUCER_TUPLES.find(t => t.id === V39_LIST_ROW)!;
  const next = NODE_R2_PRODUCER_TUPLES.find(t => t.id === V39_DECEMBER_21_LIST_ROW)!;
  assert.deepEqual(next, { ...prior, id: V39_DECEMBER_21_LIST_ROW, adblockIdentity: {
    ...prior.adblockIdentity, fetchedAt: "2026-12-21T15:39:18.004Z",
    manifestDigest: "767196b5ff81f02a7c62ee0359a35180bd5da45717aa996818e2c9b461bce0c4"
  } });
  for (const row of [prior, next]) assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(row)));
  const invented = runForTuple(NODE_R2_PRODUCER_TUPLES.find(t => t.id === V38_LIST_ROW)!);
  invented.toolchain.adblock = { ...next.adblockIdentity! };
  assert.throws(() => assertR2ProducerContract(invented), R2ProducerContractError);
});

test("the December 26 toolchain preserves the exact archives and rejects crossed pins", () => {
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 118))),
    "c7964d939568bdcc5b6c23ee4ea1723a62828671c138cf81dcb0337a2a508fc8");
  assert.equal(sha256Hex(canonicalJson(PAGEGRAPH_R2_PRODUCER_TUPLES.slice(0, 25))),
    "147b140b6aa304507b0256d9f8ddda5c5d983dfd35361b1f3dad31da81ccc7fc");
  for (const [oldId, nextId] of [[V39_BARE_ROW, CURRENT_NODE_BARE_ROW], [V39_DECEMBER_21_LIST_ROW, V40_DECEMBER_21_LIST_ROW]]) {
    const old = NODE_R2_PRODUCER_TUPLES.find(t => t.id === oldId)!;
    const next = NODE_R2_PRODUCER_TUPLES.find(t => t.id === nextId)!;
    assert.deepEqual(next, { ...old, id: nextId,
      methodologyVersion: old.methodologyVersion.replace("adblock-rust-0.13.7-", "adblock-rust-0.13.11-"),
      normalizationVersion: old.normalizationVersion.replace("+tldts@7.6.8+", "+tldts@7.6.10+"),
      adblockIdentity: old.adblockIdentity && { ...old.adblockIdentity, engineVersion: "adblock-rust-0.13.11" }
    });
    for (const [a, b] of [[old, next], [next, old]]) {
      const run = runForTuple(a);
      assert.doesNotThrow(() => assertR2ProducerContract(run));
      run.toolchain.normalizationVersion = b.normalizationVersion;
      assert.throws(() => assertR2ProducerContract(run), R2ProducerContractError);
    }
  }
});

// Full table at 9e5d58f6, the v40 row without lists included.
test("December 28 changes only the list identity and keeps all 120 prior producers intact", () => {
  assert.equal(sha256Hex(canonicalJson(NODE_R2_PRODUCER_TUPLES.slice(0, 120))),
    "cb7293b08c99b05ca9173932370129b0cbfde2942b5fd9a8f6b1da801c922a2b");
  const prior = NODE_R2_PRODUCER_TUPLES.find(t => t.id === V40_DECEMBER_21_LIST_ROW)!;
  const next = NODE_R2_PRODUCER_TUPLES.find(t => t.id === CURRENT_NODE_LIST_ROW)!;
  assert.equal(next.adblockIdentity, NODE_R2_CURRENT_ADBLOCK_IDENTITY);
  assert.deepEqual(next, { ...prior, id: CURRENT_NODE_LIST_ROW, adblockIdentity: {
    ...prior.adblockIdentity, fetchedAt: "2026-12-28T16:52:36.167Z",
    manifestDigest: "3507175fa662de927ca5ab6eef1b2b17b1f09581ba4752340e26f66b63d93927"
  } });
  for (const row of [prior, next]) assert.doesNotThrow(() => assertR2ProducerContract(runForTuple(row)));
  // The v39 engine never ran the December 28 rules.
  const v39 = NODE_R2_PRODUCER_TUPLES.find(t => t.id === V39_DECEMBER_21_LIST_ROW)!;
  const invented = runForTuple(v39);
  invented.toolchain.adblock = { ...next.adblockIdentity!, engineVersion: v39.adblockIdentity!.engineVersion };
  assert.throws(() => assertR2ProducerContract(invented), R2ProducerContractError);
});

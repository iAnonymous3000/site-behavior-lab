import assert from "node:assert/strict";
import { test } from "node:test";
import { corpusCohortIdentityForView, corpusCohortIdForIdentity, type CorpusCohortIdentityComponents } from "./corpus-cohort";
import { loadCommittedCorpusStats } from "./current-scan-cohort";
import { DETECTOR_VERSIONS, DETECTOR_REGISTRY_DIGEST, DETECTOR_REGISTRY_VERSION } from "./measurement-kernel";
import { METRIC_CONTRACT_DIGEST, METRIC_CONTRACT_VERSION } from "./metric-contract";
import { NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION } from "./scan-report-v2-r2-producer-contract";
import { SCAN_REPORT_V2_SCHEMA_REVISION_2 } from "./scan-report-v2-r2";
import { SCAN_REPORT_V2_SCHEMA_VERSION } from "./scan-report-v2";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import { trackerCatalogMetadata } from "./tracker-catalog";
import type { DetectorLedger } from "./scan-report-v2";
import { toPublicScanReportR2 } from "./scan-report-v2-r2-projection";
import { toReportView } from "./scan-report-views";
import {
  buildNodeScanReportV2R2,
  type NodeScanReportV2R2Input
} from "./scan-result-v2-r2-builder";

process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT = "a".repeat(40);

function detectorLedger(): DetectorLedger {
  return {
    "fingerprint-heuristics": { version: DETECTOR_VERSIONS["fingerprint-heuristics"], status: "complete" },
    "keystroke-exfiltration": {
      version: DETECTOR_VERSIONS["keystroke-exfiltration"],
      status: "skipped",
      reason: "probe-disabled"
    },
    "cname-uncloaking": { version: DETECTOR_VERSIONS["cname-uncloaking"], status: "complete" },
    "pixel-events": { version: DETECTOR_VERSIONS["pixel-events"], status: "complete" },
    "consent-banner": { version: DETECTOR_VERSIONS["consent-banner"], status: "complete" },
    "privacy-policy": {
      version: DETECTOR_VERSIONS["privacy-policy"],
      status: "skipped",
      reason: "probe-disabled"
    }
  };
}

/** A minimal valid producer input, driven through the REAL Node r2 builder. */
function producerInput(gpc: boolean): NodeScanReportV2R2Input {
  const host = "shop.example.com";
  return {
    runId: `run-current-scan-cohort-${gpc ? "gpc-on" : "gpc-off"}`,
    startedAt: "2026-08-16T18:00:00.000Z",
    requestedUrl: `https://${host}/`,
    observedUrl: `https://${host}/`,
    conditions: {
      gpc,
      shields: "classification",
      consent: "observe",
      device: { kind: "desktop", viewport: { width: 1440, height: 980, isMobile: false } },
      probes: { keystroke: false, policyVisit: false },
      locale: "en-US",
      language: "en-US",
      timezone: "UTC",
      egress: { label: "production-scanner", region: "us-west" },
      browser: { name: "chromium", version: "136.0.0.0" },
      headless: true,
      automation: "playwright-chromium"
    },
    acquisition: "public-api",
    adblockEngineLoaded: true,
    measurement: {
      phases: [{ phaseId: 0, kind: "passive-load", startedAtMs: 0, endedAtMs: 1000 }],
      detectors: detectorLedger(),
      qualityFacts: {
        status: 200,
        botWallTitleMatched: false,
        navigationSettled: true,
        budgetsExhausted: [],
        captureLoss: []
      }
    },
    evidence: {
      requests: [
        {
          id: 1,
          url: `https://${host}/`,
          domain: host,
          method: "GET",
          resourceType: "document",
          status: 200,
          thirdParty: false,
          tracker: null,
          blockedByShields: false,
          startedAtMs: 20,
          phaseId: 0
        }
      ],
      cookieMutations: [],
      cookiesFinal: [],
      storageMutations: [],
      storageFinal: [],
      fingerprintEvents: [],
      fingerprintDetections: [],
      cnameCloaks: [],
      pixelEvents: []
    },
    summary: { pageTitle: "Example Shop", durationMs: 1000 },
    warnings: [],
    screenshot: "data:image/png;base64,PRIVATE_SCREENSHOT"
  };
}

function currentScanCohortComponents(gpc: boolean): CorpusCohortIdentityComponents {
  return {
    schemaVersion: SCAN_REPORT_V2_SCHEMA_VERSION,
    schemaRevision: SCAN_REPORT_V2_SCHEMA_REVISION_2,
    methodologyVersion: NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION,
    methodologyOrigin: "recorded",
    // The literal the Node producer records as provenance.observer
    // (lib/scan-result-v2-r2-builder.ts); pinned to it by the parity test.
    producer: "node-playwright",
    gpc,
    trackerCatalogDigest: trackerCatalogMetadata.digest,
    trackerCatalogOrigin: "recorded",
    serviceRoleTaxonomyVersion: SERVICE_ROLE_TAXONOMY_VERSION,
    serviceRoleTaxonomyDigest: SERVICE_ROLE_TAXONOMY_DIGEST,
    metricContractVersion: METRIC_CONTRACT_VERSION,
    metricContractDigest: METRIC_CONTRACT_DIGEST,
    // The live registry is never one the methodology names, so the key names it.
    detectorRegistryVersion: DETECTOR_REGISTRY_VERSION,
    detectorRegistryDigest: DETECTOR_REGISTRY_DIGEST
  };
}

/** Public cohort key a matching v2 report page looks up in corpus-stats.json. */
function currentScanCohortId(gpc: boolean): string {
  return corpusCohortIdForIdentity(currentScanCohortComponents(gpc));
}

test("the Node producer's two GPC states reach distinct, complete cohort identities", () => {
  for (const gpc of [false, true]) {
    const report = buildNodeScanReportV2R2(producerInput(gpc));
    const view = toReportView({
      schemaVersion: 2,
      schemaRevision: 2,
      report: toPublicScanReportR2(report)
    });
    const identity = corpusCohortIdentityForView(view);
    assert.deepEqual(identity, {
      id: currentScanCohortId(gpc),
      ...currentScanCohortComponents(gpc)
    });
  }
  assert.notEqual(currentScanCohortId(false), currentScanCohortId(true));
});

test("the committed stats loader recognizes the published cohorts", async () => {
  assert.ok(await loadCommittedCorpusStats());
});

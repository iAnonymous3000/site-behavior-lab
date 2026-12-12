import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  corpusCohortIdForIdentity,
  type CorpusCohortIdentityComponents
} from "./corpus-cohort";
import {
  CORPUS_MIN_SAMPLE,
  corpusIsUsable,
  isCorpusStats,
  selectCorpusStatsCohort,
  type CorpusStats
} from "./corpus-stats";
import { DETECTOR_REGISTRY_DIGEST, DETECTOR_REGISTRY_VERSION } from "./measurement-kernel";
import { METRIC_CONTRACT_DIGEST, METRIC_CONTRACT_VERSION } from "./metric-contract";
import { NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION } from "./scan-report-v2-r2-producer-contract";
import { SCAN_REPORT_V2_SCHEMA_REVISION_2 } from "./scan-report-v2-r2";
import { SCAN_REPORT_V2_SCHEMA_VERSION } from "./scan-report-v2";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import { trackerCatalogMetadata } from "./tracker-catalog";

/**
 * The v2 revision 2 producer tuple used to explain historical rankings.
 * This follows the Node v2 builder and the current catalog and detector
 * inputs, separately from the frozen published-aggregate selection rule
 * in corpus-cohort.ts. The parity test checks the complete tuple against
 * that builder. Public v3 scans do not use the v2 ranking system.
 */
export function currentScanCohortComponents(gpc: boolean): CorpusCohortIdentityComponents {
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
export function currentScanCohortId(gpc: boolean): string {
  return corpusCohortIdForIdentity(currentScanCohortComponents(gpc));
}

/**
 * Sites in the committed cohort a matching v2 report requesting this GPC state ranks
 * against, or null when that page would fall back to fixed thresholds. Mirrors
 * the report page's own lookup (report-findings.ts): exact-id cohort selection,
 * then the CORPUS_MIN_SAMPLE honesty gate. Per-metric denominators can still be
 * narrower; callers must not claim more than cohort-level usability from this.
 */
export function currentScanUsableCohortSampleSize(
  corpus: CorpusStats | null,
  gpc: boolean
): number | null {
  const cohort = selectCorpusStatsCohort(corpus, currentScanCohortId(gpc));
  return corpusIsUsable(cohort) ? cohort.sampleSize : null;
}

/**
 * The /status sentence about how a matching v2 report is ranked, derived from the
 * committed corpus artifact instead of pinned as prose. Both requested-GPC
 * states are covered because the requested signal is part of the cohort key.
 *
 * `aggregateCohortId` is the cohort whose site count the surrounding paragraph
 * reports. Call out the case in which a matching report uses that cohort.
 */
export function currentScanRankingSentence(
  corpus: CorpusStats | null,
  aggregateCohortId: string | null
): string {
  const arms = [
    { gpc: false, phrase: "A visit that did not request GPC" },
    { gpc: true, phrase: "A visit that requested GPC" }
  ].map((arm) => ({
    ...arm,
    id: currentScanCohortId(arm.gpc),
    sampleSize: currentScanUsableCohortSampleSize(corpus, arm.gpc)
  }));
  const floor = `${CORPUS_MIN_SAMPLE}-site floor`;
  if (arms.every((arm) => arm.sampleSize === null)) {
    return (
      "For reports matching the v2 revision 2 reference settings, neither GPC cohort " +
      `has reached the ${floor}. These reports are ranked against fixed thresholds.`
    );
  }
  const clauses = arms.map((arm) => {
    if (arm.sampleSize === null) {
      return (
        `${arm.phrase} is ranked against fixed thresholds, because no committed ` +
        `cohort matching its exact tuple has reached the ${floor}`
      );
    }
    if (arm.id === aggregateCohortId) {
      return `${arm.phrase} is ranked against this same cohort`;
    }
    return (
      `${arm.phrase} is ranked against its own committed ` +
      `${arm.sampleSize.toLocaleString("en-US")}-site cohort`
    );
  });
  return "For reports matching the v2 revision 2 reference settings, rankings depend on the GPC request. " +
    clauses.join(". ") + ".";
}

/**
 * The committed corpus artifact, read the fail-closed way its consumers read
 * it: an unreadable or invalid artifact is null, which every caller above
 * treats as "no usable cohort", exactly as the report page's fetch does.
 */
export async function loadCommittedCorpusStats(): Promise<CorpusStats | null> {
  try {
    const raw = await readFile(path.join(process.cwd(), "public", "corpus-stats.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isCorpusStats(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

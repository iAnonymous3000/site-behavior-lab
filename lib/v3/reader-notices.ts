import { PUBLISHED_CATALOG_DIGEST_V3 } from "./published-catalog";
import type { ScanReportV3 } from "./schema";

// Keep the original observations and identifiers reproducible. Publish
// corrections separately and only when the affected label was recorded.
export function readerNoticesV3(report: ScanReportV3): string[] {
  const notices = new Set<string>();
  if (report.provenance.engineVersions.entityCatalogDigest === PUBLISHED_CATALOG_DIGEST_V3) {
    for (const arm of [report.leadArm, ...report.comparisonArms]) {
      for (const { entity } of arm.network) {
        if (entity?.entity === "Criteo Retail / Impact / CJ Affiliate") {
          notices.add(entity.matchedDomain === "rakuten.com"
            ? "Catalog correction. The recorded Rakuten host was grouped with unrelated affiliates. Disregard the Publicis attribution and any tracking inference based only on that label."
            : "Catalog correction. The recorded affiliate label combined unrelated companies. Disregard that grouping and its parent attribution.");
        }
        if (entity?.entity === "SpeedCurve / Akamai mPulse" && entity.matchedDomain === "lux.speedcurve.com") {
          notices.add("Catalog correction. The recorded SpeedCurve request was incorrectly attributed to Akamai. The organization counts use the original labels.");
        }
        if (entity?.entity === "Akamai Bot Manager" || entity?.matchedDomain === "cdn.shopify.com" ||
            entity?.matchedDomain === "shopifycloud.com") {
          notices.add("Catalog correction. Shared infrastructure alone cannot establish bot management, analytics or tracking. Counts retain the original classification.");
        }
      }
    }
  }
  return [...notices];
}

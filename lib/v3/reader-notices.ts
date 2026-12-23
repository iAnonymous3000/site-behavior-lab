import { PUBLISHED_CATALOG_DIGEST_V3 } from "./published-catalog";
import { partyKey } from "../domain-utils";
import { extractThirdPartyRedirectHopsV3, visitFirstPartyV3 } from "./entity-evidence";
import { lookupEntityV3 } from "./entity-catalog";
import { hasSimulatedPreflightsV3, incompleteStackV3, isPreV333ScannerVersionV3, type ScanReportV3 } from "./schema";

// Keep the original observations and identifiers reproducible. Publish
// corrections separately and only when the affected label was recorded.
export function readerNoticesV3(report: ScanReportV3): string[] {
  const notices = new Set<string>();
  const { scannerVersion, engineVersions } = report.provenance;
  const browser = Number(engineVersions.chromium?.split(".")[0]);
  const requested = URL.canParse(report.targetUrl) ? new URL(report.targetUrl).hostname : "";
  let repeated = 0;
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    if (isPreV333ScannerVersionV3(scannerVersion) && arm.fingerprinting.some(f =>
        f.kind === "canvas" || f.kind === "webgl" || f.kind === "audio")) {
      notices.add("Earlier graphics and audio checks could combine calls separated by a reset or made on different contexts. These are matches under the earlier rules. The recorded totals cannot establish a match under the current rules.");
    }
    if (isPreV333ScannerVersionV3(scannerVersion) && arm.beacons.some(b => b.format === "google-ads" &&
        (!b.complete || b.identifierCategories?.includes("email")))) {
      notices.add("Earlier Google Ads checks could label empty fields or error codes as email. Disregard that email label in the original data. Values were discarded, so the content is unknown.");
    }
    if (arm.probes.cname.reason === "alias-filter-unverified") {
      notices.add("A generic rule could have matched any hosting provider for a ping. The reader withholds the affected alias and typing classifications. The recorded requests remain available.");
    }
    if (hasSimulatedPreflightsV3(arm, scannerVersion)) {
      notices.add("Earlier Shields simulations answered cross-origin permission checks locally. The display excludes these checks from contacts and withholds affected comparisons. A later request could have gone through even if the server would have refused permission.");
    }
    const site = visitFirstPartyV3(arm, report.canonicalDomain);
    if (requested && partyKey(requested) !== site &&
        arm.network.some(r => r.redirectChain.some(url => URL.canParse(url) && new URL(url).hostname === requested))) {
      notices.add(`A visit starting at ${requested} landed on ${site}. Third-party counts for that visit include the starting site.`);
    }
    if (arm.network.some(r => incompleteStackV3(r.initiator))) {
      notices.add("Some recorded call stacks may omit callers. The starting script is unknown for those requests.");
    }
    if (browser !== 159 && browser !== 160) continue;
    const transferred = new Set<string>();
    for (const row of arm.network) {
      if (row.method === "OPTIONS" || row.fromServiceWorker || row.shields.blocked) continue;
      if (row.encodedBytes > 0) transferred.add(row.url);
      else if (row.status === 200 && row.durationMs === 0 && transferred.has(row.url)) repeated++;
    }
  }
  if (repeated) {
    notices.add(`In this report, ${repeated} zero-byte repeat${repeated === 1 ? "" : "s"} may reflect browser cache reuse. The original transfers establish host contact. Request totals may include local reads.`);
  }
  if (report.provenance.engineVersions.entityCatalogDigest === PUBLISHED_CATALOG_DIGEST_V3) {
    for (const arm of [report.leadArm, ...report.comparisonArms]) {
      const site = visitFirstPartyV3(arm, report.canonicalDomain);
      const entities = arm.cnameCloaks.map(c => c.entity);
      for (const row of arm.network) {
        if (row.entity) entities.push(row.entity);
        if (row.fromServiceWorker) continue;
        for (const { host } of extractThirdPartyRedirectHopsV3(row, site)) {
          const entity = lookupEntityV3(host, PUBLISHED_CATALOG_DIGEST_V3);
          if (entity) entities.push(entity);
        }
      }
      for (const entity of entities) {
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

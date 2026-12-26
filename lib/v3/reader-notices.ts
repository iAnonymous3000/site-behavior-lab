import { EARLIER_CANVAS_LIMIT } from "../canvas-evidence";
import { PUBLISHED_CATALOG_DIGEST_V3 } from "./published-catalog";
import { CATALOG_F4D55DB5_DIGEST } from "./catalog-f4d55db5";
import { partyKey } from "../domain-utils";
import { extractThirdPartyRedirectHopsV3, visitFirstPartyV3 } from "./entity-evidence";
import { lookupEntityV3 } from "./entity-catalog";
import { TAG_MANAGER, tagManagerResponse } from "./policy-names";
import { hasSimulatedPreflightsV3, incompleteStackV3, isPreV333ScannerVersionV3, type ScanReportV3 } from "./schema";

// Keep the original observations and identifiers reproducible. Publish
// corrections separately and only when the affected label was recorded.
export function readerNoticesV3(report: ScanReportV3, omitHosts = false): string[] {
  return readerGuidanceV3(report, omitHosts).all;
}

export function readerGuidanceV3(report: ScanReportV3, omitHosts = false) {
  const notices = new Set<string>();
  // Corrections, lost evidence and limitations affecting the counts are
  // visible by default. Group only explanatory notes about individual
  // fields. All exports retain the same full list in the original order.
  const background = new Map<string, string>();
  function explain(topic: string, note: string) {
    background.set(note, topic);
    notices.add(note);
  }
  const { scannerVersion, engineVersions } = report.provenance;
  if (scannerVersion === "sbl-v3.0.0") {
    notices.add("Some published files from this scanner contain unsupported comparisons. The reader withholds those differences. Opening a visit does not mean the original file passed verification.");
  }
  const browser = Number(engineVersions.chromium?.split(".")[0]);
  const requested = URL.canParse(report.targetUrl) ? new URL(report.targetUrl).hostname : "";
  let repeated = 0;
  const sharedTag: number[] = [];
  for (const [i, arm] of [report.leadArm, ...report.comparisonArms].entries()) {
    if (arm.network.some(row => row.redirectChain.length)) {
      explain("redirects", "HTTP counts group each redirect chain into one row. The row’s method and status apply to its final address. " +
        (arm.network.some(row => row.redirectChain.length && !row.redirectHops)
          ? "The earlier methods, statuses and bodies are unknown."
          : "Earlier methods and redirect statuses appear beside their addresses. Raw request bodies are not retained."));
    }
    if (arm.policy?.uncertainEntities?.includes(TAG_MANAGER) ||
        (arm.network.some(r => r.entity?.entity === TAG_MANAGER) && !arm.network.some(tagManagerResponse))) {
      sharedTag.push(i + 1);
    }
    if (arm.policy?.uncertainEntities?.some(name => name !== TAG_MANAGER)) {
      explain("policy names", arm.policy.nameMatching === "service-specific-v2"
        ? "Names marked inconclusive in the policy check also match ordinary words."
        : "Earlier policy checks could miss alternate service names or match ordinary words. Only the names marked inconclusive are withheld for that reason.");
    }
    if (isPreV333ScannerVersionV3(scannerVersion) && arm.fingerprinting.some(f =>
        f.kind === "canvas" || f.kind === "webgl" || f.kind === "audio")) {
      notices.add("Earlier graphics and audio checks could combine calls separated by a reset or made on different contexts. These are matches under the earlier rules. The recorded totals cannot establish a match under the current rules.");
    }
    if (isPreV333ScannerVersionV3(scannerVersion) && arm.fingerprinting.some(f => f.kind === "canvas")) {
      notices.add(EARLIER_CANVAS_LIMIT);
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
      notices.add(omitHosts
        ? "A visit landed on another site. Third-party counts for that visit include the starting site."
        : `A visit starting at ${requested} landed on ${site}. Third-party counts for that visit include the starting site.`);
    }
    if (arm.network.some(r => incompleteStackV3(r.initiator))) {
      explain("script sources", "Some recorded call stacks may omit callers. The starting script is unknown for those requests.");
    }
    if (browser !== 159 && browser !== 160) continue;
    const transferred = new Set<string>();
    for (const row of arm.network) {
      if (row.method === "OPTIONS" || row.fromServiceWorker || row.shields.blocked) continue;
      if (row.encodedBytes > 0) transferred.add(row.url);
      else if (row.status === 200 && row.durationMs === 0 && transferred.has(row.url)) repeated++;
    }
  }
  if (sharedTag.length) {
    explain("Google tags", (sharedTag.length === 1 ? "Visit " : "Visits ") + sharedTag.join(", ") +
      " · The Google tag host serves several products. Its name alone cannot confirm a separate Tag Manager container.");
  }
  if (repeated) {
    notices.add(`In this report, ${repeated} zero-byte repeat${repeated === 1 ? "" : "s"} may reflect browser cache reuse. The original transfers establish host contact. Request totals may include local reads.`);
  }
  const regrouped = new Set<string>();
  const digest = engineVersions.entityCatalogDigest;
  if (digest === PUBLISHED_CATALOG_DIGEST_V3 || digest === CATALOG_F4D55DB5_DIGEST) {
    for (const arm of [report.leadArm, ...report.comparisonArms]) {
      const site = visitFirstPartyV3(arm, report.canonicalDomain);
      const entities = arm.cnameCloaks.map(c => c.entity);
      for (const row of arm.network) {
        if (row.entity) entities.push(row.entity);
        if (row.fromServiceWorker) continue;
        for (const { host } of extractThirdPartyRedirectHopsV3(row, site)) {
          const entity = lookupEntityV3(host, digest);
          if (entity) entities.push(entity);
        }
      }
      for (const entity of entities) {
        if (!entity) continue;
        if (entity.matchedDomain === "emxdgt.com" || entity.matchedDomain === "rubicon.com") {
          notices.add(`Catalog correction. Disregard the attribution for ${entity.matchedDomain} and any tracking inference based only on that label. Counts retain the original classification.`);
          continue;
        }
        const current = typeof entity.matchedDomain === "string" ? lookupEntityV3(entity.matchedDomain) : null;
        if (current && current.parentOrg !== entity.parentOrg && [
          "Lotame", "LiveIntent", "Sourcepoint", "Outbrain", "Teads", "Statsig", "Mediascope"
        ].includes(current.entity)) {
          regrouped.add(current.entity === current.parentOrg
            ? `${current.entity} as its own group`
            : `${current.entity} under ${current.parentOrg}`);
        }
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
  if (regrouped.size) {
    explain("ownership", `Organization counts use the previous catalog. The current catalog lists ${[...regrouped].join(", ")}.`);
  }
  const all = [...notices];
  return { all, visible: all.filter(note => !background.has(note)), details: [...background.keys()],
    topics: [...new Set(background.values())] };
}

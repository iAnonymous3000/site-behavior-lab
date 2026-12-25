import { toPublicScanReportV3 } from "../public-report";
import type { DiffFamilyNameV3, ScanReportV3, TemporalReportDiffV3 } from "../schema";
import type { PageMappingV3 } from "./visit-pair";
import { diffScanReportsV3 } from "./watch-diff";

/** Call only after validating the source evidence. Use the same qualified
 * visits as the display, including historical withholding rules. */
export function compareReportViewsV3(before: ScanReportV3, after: ScanReportV3, mapping?: PageMappingV3) {
  return diffScanReportsV3(toPublicScanReportV3(before, "display"), toPublicScanReportV3(after, "display"), mapping);
}

/** Withheld deltas and added/removed lists are null. Regression and
 * improvement lists are always arrays of observations from comparable
 * families, so [] alone cannot establish that a comparison ran. */
export function publicDiffV3(diff: TemporalReportDiffV3) {
  const { comparability: evidence, metrics } = diff;
  const eligible = (family: DiffFamilyNameV3) =>
    !evidence.reasons.length && evidence.status !== "insufficient-evidence" &&
    evidence.families[family].status === "comparable";
  const network = eligible("network");
  const cookies = eligible("cookies");
  const entities = eligible("entities");
  const beacons = eligible("beacons");
  const fingerprinting = eligible("fingerprinting");
  return {
    previousReportId: diff.previousReportId,
    currentReportId: diff.currentReportId,
    previousScannedAt: diff.previousScannedAt,
    currentScannedAt: diff.currentScannedAt,
    canonicalDomain: diff.canonicalDomain,
    comparability: evidence,
    metrics: {
      totalRequestsDelta: network ? metrics.totalRequestsDelta : null,
      thirdPartyRequestsDelta: network ? metrics.thirdPartyRequestsDelta : null,
      thirdPartyDomainsDelta: network ? metrics.thirdPartyDomainsDelta : null,
      cookiesDelta: cookies ? metrics.cookiesDelta : null,
      longLivedCookiesDelta: cookies ? metrics.longLivedCookiesDelta : null,
      keystrokeLeaksDelta: eligible("keystrokes") ? metrics.keystrokeLeaksDelta : null,
      cnameCloaksDelta: eligible("cname") ? metrics.cnameCloaksDelta : null,
      fingerprintKindsDelta: fingerprinting ? metrics.fingerprintKindsDelta : null
    },
    entitiesAdded: entities ? diff.entitiesAdded : null,
    entitiesRemoved: entities ? diff.entitiesRemoved : null,
    beaconsAdded: beacons ? diff.beaconsAdded : null,
    beaconsRemoved: beacons ? diff.beaconsRemoved : null,
    fingerprintsAdded: fingerprinting ? diff.fingerprintsAdded : null,
    fingerprintsRemoved: fingerprinting ? diff.fingerprintsRemoved : null,
    regressions: diff.regressions,
    improvements: diff.improvements
  };
}

export type PublicDiffV3 = ReturnType<typeof publicDiffV3>;

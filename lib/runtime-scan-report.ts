import { BUILD_COMMIT_ENV, recordedBuildCommit } from "./build-provenance";
import { CONSENT_VERIFICATION_ENV } from "./consent-verification";
import { resolveScannerEgressRegion } from "./scanner-egress";
import type { EphemeralComparisonReportR2, EphemeralSingleReportR2 } from "./scan-report-v2-r2";
import type {
  ScanError,
  ScanJobStatusResponse,
  ScanReport
} from "./types";

/**
 * Runtime-only report contracts. The frozen v1 wire/API types stay untouched;
 * Node's controlled rollout widens at this separate seam instead.
 */
export type EphemeralScanReportR2 = EphemeralSingleReportR2 | EphemeralComparisonReportR2;
export type RuntimeScanReport = ScanReport | EphemeralScanReportR2;
export type RuntimeScanJobStatusResponse = Omit<ScanJobStatusResponse, "report"> & {
  report?: RuntimeScanReport;
};
export type RuntimeScanJobApiResponse = RuntimeScanJobStatusResponse | ScanError;

export const PUBLIC_R2_REPORTS_ENV = "SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS";
/**
 * Opt-in invariant: with this set to 1, public r2 production REQUIRES a
 * resolvable scanner egress region, making "every report discloses its
 * egress region" a readiness precondition instead of a health warning. Kept
 * behind an explicit flag because a readiness failure is an admission outage
 * by design (never a silent v1 fallback), so the operator flips it only
 * after confirming the deployment's placement tuple is reliably present.
 */
export const REQUIRE_EGRESS_REGION_ENV = "SITE_BEHAVIOR_LAB_REQUIRE_EGRESS_REGION";
export { BUILD_COMMIT_ENV };

export type PublicR2ReportsReadiness = {
  status: "enabled" | "disabled" | "misconfigured";
  issues: string[];
};

/** Exact opt-in plus all prerequisites needed to produce trustworthy r2. */
export function publicR2ReportsReadiness(env: NodeJS.ProcessEnv = process.env): PublicR2ReportsReadiness {
  const flag = env[PUBLIC_R2_REPORTS_ENV];
  if (flag === undefined || flag === "" || flag === "0") {
    return { status: "disabled", issues: [] };
  }
  if (flag !== "1") {
    return {
      status: "misconfigured",
      issues: [`${PUBLIC_R2_REPORTS_ENV} must be 0, 1, or unset.`]
    };
  }

  const issues: string[] = [];
  if (recordedBuildCommit(env) === null) {
    issues.push(`${BUILD_COMMIT_ENV} must identify a full 40-character Git commit.`);
  }
  if (env[CONSENT_VERIFICATION_ENV] !== "1") {
    issues.push(`${CONSENT_VERIFICATION_ENV} must be 1 before public r2 reports are enabled.`);
  }
  if (
    env[REQUIRE_EGRESS_REGION_ENV] === "1" &&
    resolveScannerEgressRegion(env).status !== "configured"
  ) {
    issues.push(
      `${REQUIRE_EGRESS_REGION_ENV}=1 requires a resolvable scanner egress region before public r2 reports are enabled.`
    );
  }
  return issues.length === 0
    ? { status: "enabled", issues }
    : { status: "misconfigured", issues };
}


/**
 * Shared contract for the `/api/health` response across scan runtimes.
 *
 * The Node app and the Cloudflare Worker keep separate health implementations
 * (different internals, warnings, and limits), but both must present this common
 * shape so the browser client can read capability/readiness signals uniformly.
 * `asScanRuntimeHealth` enforces conformance at compile time on each producer
 * (it is an identity function, no runtime effect), and `isScanRuntimeHealth`
 * validates a fetched payload before the client trusts it.
 *
 * Neutral by construction (no Node/Worker/browser APIs) so every runtime can
 * import it.
 */

import { isRecord } from "./guards";
import { DEFAULT_V3_REPORT_MAX_AGE_DAYS } from "./v3/share-retention";

export type ScanRuntimeStatus = "ok" | "degraded" | "error";

export type DurableScanJobsReadiness = "disabled" | "node-ready" | "ready" | "misconfigured";
export type EncryptedWatchesReadiness = "disabled" | "node-ready" | "ready" | "misconfigured";

export type ScanRuntimeCapabilities = {
  singleScan?: boolean;
  gpcComparison?: boolean;
  shieldsComparison?: boolean;
  consentComparison?: boolean;
  savedReports?: boolean;
  /** True only when the public browser can create encrypted seven-day rescans. */
  scheduledRescans?: boolean;
  /**
   * The scan API origin serves human-viewable `/reports/:id` HTML pages (it runs
   * the full Node app), so a freshly scanned report has a shareable permalink
   * there. False/absent for an API-only producer (e.g. the Browser Run Worker
   * exposes `/api/reports/:id` JSON only), where a fresh report is unshareable.
   */
  savedReportPages?: boolean;
};

export type ScanRuntimeHealth = {
  ok: boolean;
  status?: ScanRuntimeStatus;
  error?: string;
  configIssues?: string[];
  runtime?: string;
  scanner?: string;
  deployment?: string;
  timestamp?: string;
  liveScan?: { receiptVersion: number; scannerVersion: string };
  storage?: string;
  authenticated?: boolean;
  openAccess?: boolean;
  turnstile?: boolean;
  /** False when the runtime is healthy enough to answer but its gate refuses every scan. */
  scansAvailable?: boolean;
  warnings?: string[];
  checks?: {
    v3Readiness?: "ready" | "degraded" | "unavailable";
    adblock?: {
      active?: boolean;
      engine?: "loaded" | "unavailable";
    };
    chromiumSandbox?: "enabled" | "disabled";
    scanAccess?: "configured" | "open" | "refused";
    /**
     * Whether the scanner's configured egress label is safe to expose.
     * `aliased` is an intentional, reviewed private configuration alias whose
     * public report value is the generic label; `canonicalized` is an
     * unreviewed operator value and must not satisfy production posture gates.
     */
    scannerEgress?: "configured" | "default" | "aliased" | "canonicalized";
    scannerEgressRegion?: "configured" | "unrecorded" | "misconfigured";
    consentVerification?: "enabled" | "disabled" | "misconfigured";
    publicR2Reports?: {
      status: "enabled" | "disabled" | "misconfigured";
    };
    /**
     * `node-ready` proves only the container-side prerequisites. The edge must
     * still verify its Worker-only encryption key and Durable Object wiring
     * before upgrading the effective posture to `ready`.
     */
    durableJobs?: {
      /** Retired public admission. Remaining fields describe legacy configuration. */
      retired?: true;
      requested: boolean;
      enabled: boolean;
      readiness: DurableScanJobsReadiness;
      reasons?: string[];
      /** Edge-only execution topology; absent on the Node prerequisite view. */
      containerSharding?: {
        requested: boolean;
        enabled: boolean;
        readiness: "disabled" | "blocked" | "ready" | "misconfigured";
        shardCount: number;
        reasons?: string[];
      };
    };
    /**
     * `node-ready` proves the private fresh-DNS preparation boundary is ready.
     * Only the edge can verify the Worker-only watch key and Durable Object
     * scheduling state before advertising `ready`.
     */
    encryptedWatches?: {
      /** Retired public admission. Remaining fields describe legacy configuration. */
      retired?: true;
      requested: boolean;
      enabled: boolean;
      readiness: EncryptedWatchesReadiness;
      /** Public browser creation, or an operator-only canary second factor. */
      creationAuthorization?: "public" | "operator";
      reasons?: string[];
    };
    v2ShadowEmission?: {
      status: "enabled" | "disabled" | "misconfigured";
      backend: "filesystem" | "r2" | "none";
    };
    /** Historical v1/v2 shares only. */
    reportStore?: {
      maxAgeDays?: number;
    };
    /** Live v3 scan persistence posture (separate from the historical report store above). */
    v3ReportStore?: {
      healthy: boolean;
      maxAgeDays?: number | null;
      maxCount?: number | null;
      blobBackend: "filesystem" | "r2" | "unavailable";
      indexBackend: "sqlite" | "d1-http" | "unavailable";
      schemaReady: boolean;
      r2ListProbe?: "passed" | "failed";
      reason?: string;
    };
  };
  capabilities?: ScanRuntimeCapabilities;
  limits?: {
    maxRecordedRequests?: number;
    maxScanDurationMs?: number;
    maxComparisonDurationMs?: number;
    publicScanRateLimitPerMinute?: number;
    publicScanRateLimitPerDay?: number;
  };
};

/**
 * Compile-time conformance gate for a health producer. Returns its argument
 * unchanged, so a producer may return a richer object while proving it still
 * satisfies the shared contract.
 */
export function asScanRuntimeHealth<const T extends ScanRuntimeHealth>(health: T): T {
  return health;
}

/** Validate a fetched `/api/health` payload against the shared contract. */
export function isScanRuntimeHealth(value: unknown): value is ScanRuntimeHealth {
  if (!isRecord(value)) return false;
  if (typeof value.ok !== "boolean") return false;
  if (value.status !== undefined && !isScanRuntimeStatus(value.status)) return false;
  if (value.error !== undefined && typeof value.error !== "string") return false;
  if (value.deployment !== undefined && typeof value.deployment !== "string") return false;
  if (value.timestamp !== undefined && (typeof value.timestamp !== "string" || !Number.isFinite(Date.parse(value.timestamp)))) return false;
  if (value.liveScan !== undefined && (!isRecord(value.liveScan) ||
      !Number.isSafeInteger(value.liveScan.receiptVersion) || typeof value.liveScan.scannerVersion !== "string")) return false;
  for (const flag of ["scansAvailable", "openAccess", "authenticated", "turnstile"]) {
    if (value[flag] !== undefined && typeof value[flag] !== "boolean") return false;
  }
  if (value.warnings !== undefined && (!Array.isArray(value.warnings) || !value.warnings.every((item) => typeof item === "string"))) {
    return false;
  }
  if (value.checks !== undefined && !isChecks(value.checks)) return false;
  if (value.capabilities !== undefined && !isCapabilities(value.capabilities)) return false;
  return true;
}

/**
 * How many days the scanner keeps a live share report, from its own health
 * (`checks.v3ReportStore.maxAgeDays`), or null when health has not answered,
 * failed, or carries no valid v3 policy. A caller with null states no
 * number: falling back to the build's default would publish a retention this
 * scanner never reported.
 *
 * Validated here and not in isScanRuntimeHealth, because that validator gates
 * the whole payload for the browser and for the edge's health overlay. The
 * policy may be missing on older scanners that still serve valid reports.
 */
export function shareReportMaxAgeDays(health: ScanRuntimeHealth | null): number | null {
  const store = health?.checks?.v3ReportStore;
  const value = store?.maxAgeDays;
  return store?.healthy && typeof value === "number" && Number.isInteger(value) &&
    value >= 1 && value <= DEFAULT_V3_REPORT_MAX_AGE_DAYS ? value : null;
}

function isScanRuntimeStatus(value: unknown): value is ScanRuntimeStatus {
  return value === "ok" || value === "degraded" || value === "error";
}

function isCapabilities(value: unknown): value is ScanRuntimeCapabilities {
  if (!isRecord(value)) return false;
  return (["singleScan", "gpcComparison", "shieldsComparison", "consentComparison", "savedReports", "scheduledRescans", "savedReportPages"] as const).every(
    (key) => value[key] === undefined || typeof value[key] === "boolean"
  );
}

function isChecks(value: unknown): value is NonNullable<ScanRuntimeHealth["checks"]> {
  if (!isRecord(value)) return false;
  if (
    value.scanAccess !== undefined &&
    value.scanAccess !== "configured" &&
    value.scanAccess !== "open" &&
    value.scanAccess !== "refused"
  ) {
    return false;
  }
  if (
    value.scannerEgress !== undefined &&
    value.scannerEgress !== "configured" &&
    value.scannerEgress !== "default" &&
    value.scannerEgress !== "aliased" &&
    value.scannerEgress !== "canonicalized"
  ) {
    return false;
  }
  if (
    value.consentVerification !== undefined &&
    value.consentVerification !== "enabled" &&
    value.consentVerification !== "disabled" &&
    value.consentVerification !== "misconfigured"
  ) {
    return false;
  }
  if (
    value.scannerEgressRegion !== undefined &&
    value.scannerEgressRegion !== "configured" &&
    value.scannerEgressRegion !== "unrecorded" &&
    value.scannerEgressRegion !== "misconfigured"
  ) {
    return false;
  }
  if (value.publicR2Reports !== undefined) {
    if (!isRecord(value.publicR2Reports)) return false;
    if (
      value.publicR2Reports.status !== "enabled" &&
      value.publicR2Reports.status !== "disabled" &&
      value.publicR2Reports.status !== "misconfigured"
    ) {
      return false;
    }
  }
  if (value.durableJobs !== undefined) {
    if (!isRecord(value.durableJobs)) return false;
    if (value.durableJobs.retired !== undefined && value.durableJobs.retired !== true) return false;
    if (typeof value.durableJobs.requested !== "boolean" || typeof value.durableJobs.enabled !== "boolean") {
      return false;
    }
    if (
      value.durableJobs.readiness !== "disabled" &&
      value.durableJobs.readiness !== "node-ready" &&
      value.durableJobs.readiness !== "ready" &&
      value.durableJobs.readiness !== "misconfigured"
    ) {
      return false;
    }
    if (
      value.durableJobs.reasons !== undefined &&
      (!Array.isArray(value.durableJobs.reasons) ||
        !value.durableJobs.reasons.every((reason) => typeof reason === "string"))
    ) {
      return false;
    }
    if (value.durableJobs.containerSharding !== undefined) {
      const sharding = value.durableJobs.containerSharding;
      if (!isRecord(sharding)) return false;
      if (typeof sharding.requested !== "boolean" || typeof sharding.enabled !== "boolean") return false;
      if (
        sharding.readiness !== "disabled" &&
        sharding.readiness !== "blocked" &&
        sharding.readiness !== "ready" &&
        sharding.readiness !== "misconfigured"
      ) {
        return false;
      }
      if (
        !Number.isSafeInteger(sharding.shardCount) ||
        (sharding.shardCount as number) < 1 ||
        (sharding.shardCount as number) > 3
      ) {
        return false;
      }
      if (
        (sharding.readiness === "ready" &&
          (sharding.requested !== true || sharding.enabled !== true || (sharding.shardCount as number) < 2)) ||
        (sharding.readiness !== "ready" &&
          (sharding.enabled !== false || sharding.shardCount !== 1))
      ) {
        return false;
      }
      if (
        sharding.reasons !== undefined &&
        (!Array.isArray(sharding.reasons) ||
          !sharding.reasons.every((reason) => typeof reason === "string"))
      ) {
        return false;
      }
    }
  }
  if (value.encryptedWatches !== undefined) {
    if (!isRecord(value.encryptedWatches)) return false;
    if (
      (value.encryptedWatches.retired !== undefined && value.encryptedWatches.retired !== true) ||
      typeof value.encryptedWatches.requested !== "boolean" ||
      typeof value.encryptedWatches.enabled !== "boolean"
    ) {
      return false;
    }
    if (
      value.encryptedWatches.readiness !== "disabled" &&
      value.encryptedWatches.readiness !== "node-ready" &&
      value.encryptedWatches.readiness !== "ready" &&
      value.encryptedWatches.readiness !== "misconfigured"
    ) {
      return false;
    }
    if (
      value.encryptedWatches.creationAuthorization !== undefined &&
      value.encryptedWatches.creationAuthorization !== "public" &&
      value.encryptedWatches.creationAuthorization !== "operator"
    ) {
      return false;
    }
    if (
      value.encryptedWatches.reasons !== undefined &&
      (!Array.isArray(value.encryptedWatches.reasons) ||
        !value.encryptedWatches.reasons.every((reason) => typeof reason === "string"))
    ) {
      return false;
    }
  }
  if (value.v2ShadowEmission !== undefined) {
    if (!isRecord(value.v2ShadowEmission)) return false;
    if (
      value.v2ShadowEmission.status !== "enabled" &&
      value.v2ShadowEmission.status !== "disabled" &&
      value.v2ShadowEmission.status !== "misconfigured"
    ) {
      return false;
    }
    if (
      value.v2ShadowEmission.backend !== "filesystem" &&
      value.v2ShadowEmission.backend !== "r2" &&
      value.v2ShadowEmission.backend !== "none"
    ) {
      return false;
    }
  }
  if (value.v3Readiness !== undefined && value.v3Readiness !== "ready" &&
      value.v3Readiness !== "degraded" && value.v3Readiness !== "unavailable") return false;
  if (value.v3ReportStore !== undefined) {
    if (!isRecord(value.v3ReportStore)) return false;
    if (typeof value.v3ReportStore.healthy !== "boolean" || typeof value.v3ReportStore.schemaReady !== "boolean") {
      return false;
    }
    if (
      value.v3ReportStore.blobBackend !== "filesystem" &&
      value.v3ReportStore.blobBackend !== "r2" &&
      value.v3ReportStore.blobBackend !== "unavailable"
    ) {
      return false;
    }
    if (
      value.v3ReportStore.indexBackend !== "sqlite" &&
      value.v3ReportStore.indexBackend !== "d1-http" &&
      value.v3ReportStore.indexBackend !== "unavailable"
    ) {
      return false;
    }
    const probe = value.v3ReportStore.r2ListProbe;
    if (probe !== undefined && (value.v3ReportStore.blobBackend !== "r2" ||
        (probe !== "passed" && probe !== "failed") || (probe === "failed" && value.v3ReportStore.healthy))) {
      return false;
    }
    if (value.v3ReportStore.reason !== undefined && typeof value.v3ReportStore.reason !== "string") {
      return false;
    }
  }
  return true;
}

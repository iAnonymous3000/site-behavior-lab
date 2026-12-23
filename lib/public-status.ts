/**
 * Public status evaluation shared by the status page and its tests.
 *
 * The status UI is deliberately fail-closed: absent or malformed evidence is
 * `unknown`, old evidence is `stale`, and a fresh match across all reported revisions
 * proves endpoint alignment only. It does not prove a successful synthetic
 * scan or persistence round trip.
 */
import { isRecord } from "./guards";

export const PUBLIC_STATUS_MAX_CLOCK_SKEW_MS = 60_000;
export const PUBLIC_STATUS_MAX_HEALTH_AGE_MS = 5 * 60_000;
export const PUBLIC_STATUS_MAX_CORPUS_AGE_MS = 8 * 24 * 60 * 60_000;
export const PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS = 8 * 24 * 60 * 60_000;
export const PUBLIC_STATUS_UI_REFRESH_MS = 60_000;
/**
 * Recent commits allow a possible rollout while otherwise healthy endpoints
 * differ. Both surfaces deploy prebuilt CI artifacts; their deployment times
 * can differ. The commit date is only a bounded allowance, not evidence of
 * when a deployment actually began.
 */
export const PUBLIC_STATUS_MAX_ROLLOUT_MS = 45 * 60_000;

const FULL_GIT_SHA = /^[0-9a-f]{40}$/;

export type FreshnessState = "current" | "stale" | "unknown";
export type LiveDeploymentState = "aligned" | "rolling-out" | "degraded" | "stale" | "unknown";

export type LiveDeploymentEvaluation = {
  state: LiveDeploymentState;
  summary: string;
  pagesDeployment: string | null;
  scannerDeployment: string | null;
  workerDeployment?: string | null;
  checkedAt: string | null;
};

type PublicScannerHealth = {
  ok: boolean;
  status: "ok" | "degraded";
  timestamp: string;
  deployment: string;
  workerDeployment?: string | null;
  scansAvailable: boolean;
  warnings: string[];
};

/**
 * Classify a dated public artifact without ever interpreting malformed or
 * future timestamps as fresh.
 */
export function freshnessState(
  timestamp: string | null | undefined,
  maxAgeMs: number,
  nowMs: number = Date.now()
): FreshnessState {
  if (!timestamp || !Number.isFinite(maxAgeMs) || maxAgeMs < 0 || !Number.isFinite(nowMs)) return "unknown";
  const observedAt = Date.parse(timestamp);
  if (!Number.isFinite(observedAt) || observedAt - nowMs > PUBLIC_STATUS_MAX_CLOCK_SKEW_MS) return "unknown";
  return nowMs - observedAt <= maxAgeMs ? "current" : "stale";
}

/** Milliseconds until currently fresh evidence must be evaluated as stale. */
export function freshnessExpiryDelayMs(
  timestamp: string | null | undefined,
  maxAgeMs: number,
  nowMs: number = Date.now()
): number | null {
  if (freshnessState(timestamp, maxAgeMs, nowMs) !== "current" || !timestamp) return null;
  const observedAt = Date.parse(timestamp);
  if (!Number.isFinite(observedAt)) return null;
  // freshnessState is current through the exact max-age boundary.
  return Math.max(1, observedAt + maxAgeMs - nowMs + 1);
}

/**
 * Evaluate only the public, non-secret subset of deployment health. Network
 * failures are handled by the caller and become `unknown` rather than a false
 * outage claim.
 */
export function evaluateLiveDeployment(
  pagesValue: unknown,
  scannerValue: unknown,
  nowMs: number = Date.now()
): LiveDeploymentEvaluation {
  const pagesDeployment = readPagesDeployment(pagesValue);
  const pagesRevisionCommittedAt = readPagesRevisionCommittedAt(pagesValue);
  const scanner = readScannerHealth(scannerValue);
  const identities = {
    pagesDeployment,
    scannerDeployment: scanner?.deployment ?? null,
    workerDeployment: scanner?.workerDeployment,
    checkedAt: scanner?.timestamp ?? null
  };

  if (!pagesDeployment || !scanner || !Number.isFinite(nowMs)) {
    return {
      state: "unknown",
      summary: "Live deployment evidence was missing or invalid.",
      ...identities
    };
  }

  const healthFreshness = freshnessState(scanner.timestamp, PUBLIC_STATUS_MAX_HEALTH_AGE_MS, nowMs);
  if (healthFreshness !== "current") {
    return {
      state: healthFreshness === "stale" ? "stale" : "unknown",
      summary:
        healthFreshness === "stale"
          ? "The last scanner health response is too old to prove current availability."
          : "The scanner health timestamp could not be trusted.",
      ...identities
    };
  }

  const scannerUnhealthy =
    !scanner.ok || scanner.status !== "ok" || !scanner.scansAvailable || scanner.warnings.length > 0;
  const availability = scanner.scansAvailable
    ? scannerUnhealthy ? "The scanner reports scans available with degraded health." : "The scanner reports scans available."
    : "The scanner reports scans unavailable.";

  // Standalone scanners can omit this field. A Worker that supplies it
  // must identify the same revision as the scanner it fronts.
  if (scanner.workerDeployment === null) {
    return {
      state: scannerUnhealthy || pagesDeployment !== scanner.deployment ? "degraded" : "unknown",
      summary: "The Worker revision could not be verified. " + availability,
      ...identities
    };
  }
  if (scanner.workerDeployment !== undefined && scanner.workerDeployment !== scanner.deployment) {
    return {
      state: "degraded",
      summary: "The Worker and scanner serve different revisions. This can happen during deployment. " + availability,
      ...identities
    };
  }

  // Commit age bounds a possible rollout. It cannot establish deployment time.
  const rolloutAgeMs = revisionAgeMs(pagesRevisionCommittedAt, nowMs);
  const withinRolloutWindow = rolloutAgeMs !== null && rolloutAgeMs <= PUBLIC_STATUS_MAX_ROLLOUT_MS;
  if (pagesDeployment !== scanner.deployment) {
    if (withinRolloutWindow && !scannerUnhealthy) {
      return {
        state: "rolling-out",
        summary: "The site and scanner serve different revisions. The site commit is recent, so an update may still be rolling out.",
        ...identities
      };
    }
    const timing = scannerUnhealthy ? availability : rolloutAgeMs === null
      ? "The site receipt has no usable revision date."
      : "The site commit is older than the recent-revision allowance. The deployment time is unknown.";
    return {
      state: "degraded",
      summary: "The site and scanner serve different revisions. " + timing,
      ...identities
    };
  }
  if (scannerUnhealthy) return { state: "degraded", summary: availability, ...identities };

  return {
    state: "aligned",
    summary: "Reported revisions match. The scanner reports scans available and no warnings. This check does not submit a scan or verify report persistence.",
    ...identities
  };
}

function readPagesDeployment(value: unknown): string | null {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.deployment !== "string") return null;
  return FULL_GIT_SHA.test(value.deployment) ? value.deployment : null;
}

/**
 * The receipt's revision commit time, when it carries one. Receipts published
 * before this field existed simply have no rollout evidence, so a mismatch
 * stays "degraded" for them: absent evidence never buys a softer verdict.
 */
function readPagesRevisionCommittedAt(value: unknown): string | null {
  if (!isRecord(value) || typeof value.revisionCommittedAt !== "string") return null;
  return value.revisionCommittedAt;
}

/** Positive age in ms, or null when the stamp is malformed or in the future. */
function revisionAgeMs(committedAt: string | null, nowMs: number): number | null {
  if (committedAt === null) return null;
  const parsed = Date.parse(committedAt);
  if (!Number.isFinite(parsed)) return null;
  const ageMs = nowMs - parsed;
  if (ageMs < -PUBLIC_STATUS_MAX_CLOCK_SKEW_MS) return null;
  return Math.max(0, ageMs);
}

function readScannerHealth(value: unknown): PublicScannerHealth | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ok !== "boolean" ||
    (value.status !== "ok" && value.status !== "degraded") ||
    typeof value.timestamp !== "string" ||
    typeof value.deployment !== "string" ||
    !FULL_GIT_SHA.test(value.deployment) ||
    typeof value.scansAvailable !== "boolean" ||
    !Array.isArray(value.warnings) ||
    !value.warnings.every((warning) => typeof warning === "string")
  ) {
    return null;
  }

  return {
    ok: value.ok,
    status: value.status,
    timestamp: value.timestamp,
    deployment: value.deployment,
    workerDeployment: !Object.hasOwn(value, "workerDeployment") ? undefined
      : typeof value.workerDeployment === "string" && FULL_GIT_SHA.test(value.workerDeployment) ? value.workerDeployment : null,
    scansAvailable: value.scansAvailable,
    warnings: value.warnings
  };
}

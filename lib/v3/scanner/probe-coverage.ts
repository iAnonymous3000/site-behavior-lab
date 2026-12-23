import { resolveBeaconCoverageV3 } from "../count-format";
import type { CnameProbeOutcomeV3 } from "../probes/cname-probe";
import type { InPageTypingResultV3 } from "../probes/keystroke-probe";
import type { BeaconEventSummaryV3, ProbeCoverageV3, ScanArmV3, ScanPhaseRecordV3 } from "../schema";
import type { StorageReadCoverageV3 } from "./cdp-session";

type Probes = ScanArmV3["probes"];

const networkDependents = ["beacons", "cname", "keystrokes"] as const;
const cacheDependents = ["network", ...networkDependents, "cookies", "fingerprinting", "consent"] as const;

/** General gaps only downgrade complete probes. Keep more specific reasons and counts. */
function markIncomplete(probes: Probes, names: readonly (keyof Probes)[], reason: string) {
  for (const name of names) {
    if (probes[name]?.status === "complete") probes[name] = { status: "partial", reason };
  }
}

function isMeasured(probe: ProbeCoverageV3) {
  return probe.status === "complete" || probe.status === "partial";
}

type NetworkCoverageInput = {
  omittedRequests: number;
  omittedWs: number;
  omittedSocketTraffic?: boolean;
  omittedActiveInputWsOpenings?: number;
  omittedActiveInputWs: number;
  omittedUntrackedActiveInputWs?: number;
  omittedRedirectHops: number;
  incompleteBeaconPayload: boolean;
  beacons?: readonly BeaconEventSummaryV3[];
  cacheDisableFailed: boolean;
  preconnectionFailures?: number;
  childTargetGap?: string;
  hasUnobservedWorkers: boolean;
  workerChannelUnavailable: boolean;
  unresolvedServiceInterception?: boolean;
  unresolvedRoute?: boolean;
  fieldsTyped: number;
};

function workerGap(input: NetworkCoverageInput): string | undefined {
  if (input.childTargetGap) return input.childTargetGap;
  if (input.hasUnobservedWorkers) return "worker-requests-unobserved";
  if (input.workerChannelUnavailable) return "worker-channel-unavailable";
}

function networkGap(current: ProbeCoverageV3, input: NetworkCoverageInput): string | undefined {
  if (!isMeasured(current)) return;
  if (input.omittedRequests > 0) return "request-cap-reached";
  if (current.status !== "complete") return;
  if (input.cacheDisableFailed) return "cache-disable-failed";
  if (input.unresolvedRoute) return "route-outcome-unresolved";
  return workerGap(input) ?? (input.unresolvedServiceInterception ? "service-worker-response-unresolved" : undefined);
}

/** Propagate the network gap before more specific beacon and typing checks run. */
export function resolveNetworkCoverageV3(probes: Probes, input: NetworkCoverageInput): Probes {
  const next = { ...probes };
  const reason = networkGap(probes.network, input);
  const { omittedRequests, omittedWs, omittedActiveInputWs, omittedRedirectHops } = input;
  if (reason) {
    next.network = { status: "partial", reason, ...(omittedRequests > 0 ? { omittedCount: omittedRequests } : {}) };
    // Omitted requests are counted once. We cannot infer how many were beacons or typing events.
    markIncomplete(next, networkDependents, reason);
  }
  if (input.preconnectionFailures) next.network = { ...next.network, preconnectionFailures: input.preconnectionFailures };
  if (omittedWs > 0 && isMeasured(next.websockets)) {
    next.websockets = { status: "partial", reason: "websocket-cap-reached", omittedCount: omittedWs };
  }
  // Worker channels carry socket events too, independently of HTTP limits and cache state.
  const socketGap = workerGap(input);
  if (socketGap) markIncomplete(next, ["websockets"], socketGap);
  if (input.omittedSocketTraffic) markIncomplete(next, ["cname"], "websocket-cap-reached");
  if (input.incompleteBeaconPayload) markIncomplete(next, ["beacons"], "payload-inspection-incomplete");
  if (input.beacons) next.beacons = resolveBeaconCoverageV3(next.beacons, input.beacons);
  const untracked = (input.omittedUntrackedActiveInputWs ?? 0) + (input.omittedActiveInputWsOpenings ?? 0);
  const omittedTyping = omittedActiveInputWs + untracked + omittedRedirectHops;
  if (input.fieldsTyped > 0 && omittedTyping > 0 && isMeasured(next.keystrokes)) {
    const omissionReason = omittedActiveInputWs > 0 ? "websocket-frame-cap-reached"
      : untracked > 0 ? "websocket-cap-reached" : "request-cap-reached";
    next.keystrokes = {
      status: "partial",
      reason: next.keystrokes.reason ?? omissionReason,
      omittedCount: (next.keystrokes.omittedCount ?? 0) + omittedTyping
    };
  }
  return next;
}

export function resolveCnameCoverageV3(
  current: ProbeCoverageV3,
  outcome: Pick<CnameProbeOutcomeV3, "timedOut" | "omittedCandidateCount" | "failedLookups">,
  hasAdblockEngine: boolean
): ProbeCoverageV3 {
  if (!isMeasured(current)) return current;
  const missing = outcome.omittedCandidateCount + outcome.failedLookups;
  // A known lookup failure takes precedence over inherited network gaps.
  if (outcome.timedOut || missing > 0) {
    return {
      status: "partial",
      reason: outcome.timedOut
        ? "arm-deadline-exceeded"
        : outcome.failedLookups > 0 ? "dns-lookup-failures" : "host-cap-reached",
      ...(missing > 0 ? { omittedCount: missing } : {})
    };
  }
  if (!hasAdblockEngine && current.status === "complete") {
    return { status: "partial", reason: "adblock-engine-unavailable" };
  }
  return current;
}

/** Cache failure also affects probes resolved after the network snapshot. */
export function finishProbeCoverageV3(probes: Probes, input: {
  cacheDisableFailed: boolean;
  deadlineExceeded: boolean;
  loadOutcome: ScanArmV3["loadOutcome"];
}): Probes {
  const next = { ...probes };
  if (input.cacheDisableFailed) markIncomplete(next, cacheDependents, "cache-disable-failed");
  if (input.deadlineExceeded || input.loadOutcome !== "ok") {
    const reason = input.deadlineExceeded ? "arm-deadline-exceeded" : input.loadOutcome;
    markIncomplete(next, Object.keys(next) as (keyof Probes)[], reason);
  }
  return next;
}

export function applyArmDeadlineSweepV3(probes: Probes): Probes {
  return finishProbeCoverageV3(probes, { cacheDisableFailed: false, deadlineExceeded: true, loadOutcome: "timeout" });
}

export type FingerprintingCoverageInputV3 = {
  observerReadReturned: boolean;
  unreadWorkerRealms: number;
  unobservedServiceWorkers: number;
  unreadableFrames: number;
  canvasWithheldFrames: number;
  workerChannelUnavailable: boolean;
  droppedFingerprintEvents: number;
  deadlineExceeded: boolean;
};

/**
 * Pure status and primary-reason resolver for the fingerprinting check.
 *
 * When `deadlineExceeded` is true, any time-dependent omission (observer read
 * timeout, unread worker realm, or unreadable frame) attributes the cause to
 * `arm-deadline-exceeded`, even when a service worker or canvas bound is also
 * present. Time-independent causes alone (service worker, canvas bound, worker
 * channel unavailable, event cap) keep their own reasons.
 */
export function resolveFingerprintingProbeCoverageV3(
  input: FingerprintingCoverageInputV3
): ProbeCoverageV3 {
  if (!input.observerReadReturned) {
    return {
      status: "partial",
      reason: input.deadlineExceeded ? "arm-deadline-exceeded" : "observer-read-timeout"
    };
  }
  const omittedCount =
    input.unreadWorkerRealms +
    input.unobservedServiceWorkers +
    input.unreadableFrames +
    input.canvasWithheldFrames;
  const hasTimeDependentOmission = input.unreadWorkerRealms > 0 || input.unreadableFrames > 0;
  if (omittedCount > 0) {
    if (hasTimeDependentOmission && input.deadlineExceeded) {
      return {
        status: "partial",
        reason: "arm-deadline-exceeded",
        omittedCount
      };
    }
    if (input.unreadWorkerRealms > 0 || input.unobservedServiceWorkers > 0) {
      return {
        status: "partial",
        reason: "worker-fingerprinting-unobserved",
        omittedCount
      };
    }
    return {
      status: "partial",
      reason: input.canvasWithheldFrames > 0 ? "observer-summary-withheld" : "unreadable-frame",
      omittedCount
    };
  }
  if (input.workerChannelUnavailable) {
    return {
      status: "partial",
      reason: "worker-channel-unavailable"
    };
  }
  if (input.droppedFingerprintEvents > 0) {
    return {
      status: "partial",
      reason: "event-cap-reached",
      omittedCount: input.droppedFingerprintEvents
    };
  }
  return { status: "complete" };
}

/**
 * Pure status and primary-reason resolver for the cookie jar probe.
 *
 * If the browser context closed because the arm deadline expired before the
 * final cookie read ran, attribute the incomplete read to
 * `arm-deadline-exceeded` rather than `cookie-read-failed`.
 */
export function resolveCookieProbeCoverageV3(input: {
  cookieReadSucceeded: boolean;
  omittedCookies: number;
  deadlineExceeded: boolean;
}): ProbeCoverageV3 {
  if (!input.cookieReadSucceeded) {
    return input.deadlineExceeded
      ? { status: "partial", reason: "arm-deadline-exceeded" }
      : { status: "unavailable", reason: "cookie-read-failed" };
  }
  if (input.omittedCookies > 0) {
    return { status: "partial", reason: "cookie-cap-reached", omittedCount: input.omittedCookies };
  }
  return { status: "complete" };
}

/**
 * Resolve browser storage probe coverage across all four storage families
 * (`localStorage`, `sessionStorage`, `indexedDB`, `cacheStorage`) so failed
 * frame/CDP reads never appear complete and empty while genuinely empty
 * origins still report `complete`.
 */
export function resolveStorageProbeCoverageV3(input: {
  storageCoverage: StorageReadCoverageV3;
  omittedStorage: number;
  deadlineExceeded: boolean;
}): ProbeCoverageV3 {
  const families = [
    input.storageCoverage.localStorage,
    input.storageCoverage.sessionStorage,
    input.storageCoverage.indexedDB,
    input.storageCoverage.cacheStorage
  ];
  const totalAttempted = families.reduce((sum, f) => sum + f.attempted, 0);
  const totalSucceeded = families.reduce((sum, f) => sum + f.succeeded, 0);
  const totalFailed = families.reduce((sum, f) => sum + f.failed, 0);

  if (totalAttempted > 0 && totalSucceeded === 0 && totalFailed > 0) {
    return input.deadlineExceeded
      ? { status: "partial", reason: "arm-deadline-exceeded" }
      : { status: "unavailable", reason: "storage-read-failed" };
  }
  if (totalFailed > 0) {
    return {
      status: "partial",
      reason: input.deadlineExceeded ? "arm-deadline-exceeded" : "storage-read-failed",
      ...(input.omittedStorage > 0 ? { omittedCount: input.omittedStorage } : {})
    };
  }
  if (input.omittedStorage > 0) {
    return { status: "partial", reason: "storage-cap-reached", omittedCount: input.omittedStorage };
  }
  return { status: "complete" };
}

/** One frame's typing test check: its result, or a check that timed out or threw. */
export type TypingFrameOutcomeV3 = InPageTypingResultV3 | "timeout" | "error";

/** How one frame's typing test check counts toward the arm's coverage. */
export type TypingFrameTallyV3 = {
  fieldsTyped: number;
  readbackFailedFields: number;
  /** The frame refused at least one test value, whether or not it kept another. */
  readbackFailedFrame: boolean;
  /** The frame's check timed out or threw, so its fields are unknown. */
  uncheckedFrame: boolean;
};

export function tallyTypingFrameOutcomeV3(outcome: TypingFrameOutcomeV3): TypingFrameTallyV3 {
  if (outcome === "timeout" || outcome === "error") {
    return { fieldsTyped: 0, readbackFailedFields: 0, readbackFailedFrame: false, uncheckedFrame: true };
  }
  return {
    fieldsTyped: outcome.fieldsTyped,
    readbackFailedFields: outcome.readbackFailedFields,
    readbackFailedFrame: outcome.readbackFailedFields > 0,
    uncheckedFrame: false
  };
}

export type TypingTestCoverageInputV3 = {
  discovery?: ScanArmV3["keystrokes"]["discovery"];
  fieldsTyped: number;
  deadlineExceeded: boolean;
  readbackFailedFields: number;
  readbackFailedFrames: number;
  uncheckedFrames: number;
};

export type TypingTestCoverageV3 = {
  /** The probe record to store, or null to keep the arm's starting `complete`. */
  probe: ProbeCoverageV3 | null;
  phaseStatus: ScanPhaseRecordV3["status"];
  phaseReason?: string;
};

/**
 * Pure typing test coverage decision over the per-frame tallies. A refused
 * value or an unchecked frame anywhere keeps the test from reading complete,
 * and an unchecked frame never reads as a page with no eligible fields.
 */
export function decideTypingTestCoverageV3(input: TypingTestCoverageInputV3): TypingTestCoverageV3 {
  if (input.deadlineExceeded) {
    return {
      probe: { status: "partial", reason: "arm-deadline-exceeded" },
      phaseStatus: "partial",
      phaseReason: "arm-deadline-exceeded"
    };
  }
  const limit = input.discovery?.limits[0];
  if (limit && !input.readbackFailedFields) {
    return { probe: { status: "partial", reason: limit }, phaseStatus: "partial", phaseReason: limit };
  }
  if (input.fieldsTyped > 0) {
    if (input.readbackFailedFrames > 0) {
      return {
        probe: { status: "partial", reason: "input-readback-failed", omittedCount: input.readbackFailedFields },
        phaseStatus: "partial",
        phaseReason: "input-readback-failed"
      };
    }
    if (input.uncheckedFrames > 0) {
      return {
        probe: { status: "partial", reason: "input-frame-unchecked" },
        phaseStatus: "partial",
        phaseReason: "input-frame-unchecked"
      };
    }
    return { probe: null, phaseStatus: "completed" };
  }
  if (input.readbackFailedFields > 0) {
    return {
      probe: { status: "skipped", reason: "input-readback-failed", omittedCount: input.readbackFailedFields },
      phaseStatus: "skipped",
      phaseReason: "input-readback-failed"
    };
  }
  if (input.uncheckedFrames > 0) {
    return {
      probe: { status: "partial", reason: "input-frame-unchecked" },
      phaseStatus: "partial",
      phaseReason: "input-frame-unchecked"
    };
  }
  const reason = input.discovery?.scenarioSha256 ? "input-scenario-missing"
    : input.discovery?.searchExcluded ? "input-search-excluded" : "no-eligible-input-fields";
  return { probe: { status: "skipped", reason }, phaseStatus: "skipped", phaseReason: reason };
}

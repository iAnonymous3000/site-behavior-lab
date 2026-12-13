/**
 * Single-arm execution engine for Site Behavior Lab v3.
 *
 * Runs one isolated BrowserContext with:
 *  - Page CDP telemetry collector (network, WebSockets, Service Worker registrations,
 *    cookies, IndexedDB, CacheStorage, initiator call stacks)
 *  - Optional Shields request interception (Standard vs Aggressive + $removeparam)
 *  - Optional GPC header + `navigator.globalPrivacyControl = true`
 *  - Persisted phases: passive-load -> consent-choice -> scroll-interaction ->
 *    active-input -> policy-check
 *  - Shared immutable caches across concurrent comparison arms (CNAME + policy)
 */

import type { Browser, BrowserContext, Page } from "playwright";
import { checkAdblockDetailed, mapRequestType } from "../../adblock-engine";
import {
  classifyPageSubject,
  PAGE_SUBJECT_UNVERIFIED_STATE,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_STATE
} from "../../bot-wall-classifier";
import {
  DedicatedWorkerAttachSession,
  DedicatedWorkerWitness,
  devtoolsBrowserWebSocketUrl,
  openDevtoolsBrowserChannel,
  type AttachedWorker,
  type DevtoolsChannel,
  type DevtoolsEvent,
  type WorkerRealmInstaller
} from "../../devtools-worker-channel";
import { partyKey } from "../../domain-utils";
import {
  collectFingerprintObservationsWithCoverage,
  fingerprintObserverInitScript
} from "../../fingerprint-observer";
import {
  FingerprintWorkerRealmInstaller,
  WORKER_REALM_READOUT_SETTLE_MS
} from "../../worker-fingerprint-realm";
import { attributeDomainV3, isTrackingCategoryV3 } from "../entity-catalog";
import { summarizeBeaconEventsV3 } from "../probes/beacons";
import {
  defaultResolveCnameChainV3,
  runCnameProbeV3,
  type CnameProbeOutcomeV3,
  type CnameResolverFnV3
} from "../probes/cname-probe";
import {
  CMP_RULES_V3,
  buildConsentBannerFactsV3,
  detectCmpFromDomainsAndCookies,
  emptyConsentSummaryV3,
  evaluateConsentVerificationV3,
  readAllConsentApisInPage,
  type BannerInspectionMetricsV3
} from "../probes/consent-probe";
import {
  buildFingerprintInitScriptV3,
  combineFingerprintDetectionsV3,
  type ReferenceDetectionRealmsV3
} from "../probes/fingerprint-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectKeystrokeLeaksV3,
  typeCanaryInDocument,
  type InPageTypingResultV3
} from "../probes/keystroke-probe";
import { analyzePolicyTextV3, selectPrivacyPolicyUrlV3, type PolicyLinkCandidateV3 } from "../probes/policy-probe";
import {
  formatLoadOutcomeV3,
  type ArmConditionsV3,
  type ComparisonAxisV3,
  type ConsentSummaryV3,
  type PolicySummaryV3,
  type ProbeCoverageV3,
  type ScanArmV3,
  type ScanDeviceV3,
  type ScanPhaseRecordV3
} from "../schema";
import { V3_ARM_DEADLINE_MS } from "./arm-deadline";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS, type StorageReadCoverageV3 } from "./cdp-session";
import { buildArmSummaryV3, extractThirdPartyRedirectHopsV3 } from "./summary";

type AdblockEngineArg = Parameters<typeof checkAdblockDetailed>[0];

export type SharedArmCachesV3 = {
  cnameByHost: Map<string, Promise<{ chain: string[]; terminated: boolean }>>;
  policyByUrl: Map<string, Promise<{ text: string; truncated: boolean; language: string | null } | null>>;
};

export type RunArmOptionsV3 = {
  armId: string;
  label: string;
  axis?: ComparisonAxisV3;
  targetUrl: string;
  conditions: ArmConditionsV3;
  browser: Browser;
  /** Optional loopback DevTools port on `browser` used to attach to paused worker realms. */
  devtoolsPort?: number;
  adblockEngine: AdblockEngineArg;
  proxyServer?: string;
  /** Test-only fixture escape hatch allowing an arm to run without a proxyServer. */
  allowLoopbackFixture?: boolean;
  locale?: string;
  timezone?: string;
  navigationTimeoutMs?: number;
  passiveDwellMs?: number;
  scrollDwellMs?: number;
  inputDwellMs?: number;
  armDeadlineMs?: number;
  /** Absolute deadline enforced by the parent scan through signal. */
  scanDeadlineAtMs?: number;
  /** Optional test seam that triggers the arm-deadline flag deterministically. */
  armDeadlineSignal?: AbortSignal;
  maxRequests?: number;
  signal?: AbortSignal;
  resolveCnameChain?: CnameResolverFnV3;
  sharedCaches?: SharedArmCachesV3;
};

export type RunArmResultV3 = {
  arm: ScanArmV3;
  sentinelsUsed: string[];
};

const DESKTOP_VIEWPORT = { width: 1366, height: 860 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

export const ARM_PROXY_BYPASS_V3 = "<-loopback>";

/**
 * Pure builder for Playwright BrowserContext options used by a scan arm.
 *
 * Explicitly pins `bypass: "<-loopback>"` so loopback traffic always traverses
 * the proxy regardless of Playwright defaults, and refuses to construct an
 * unproxied context outside the explicit test-fixture path.
 */
export function buildArmContextOptionsV3(options: {
  device: ScanDeviceV3;
  locale?: string;
  timezone?: string;
  gpcEnabled: boolean;
  proxyServer?: string;
  allowLoopbackFixture?: boolean;
}): Parameters<Browser["newContext"]>[0] {
  const proxyServer = options.proxyServer?.trim();
  if (!proxyServer && !options.allowLoopbackFixture) {
    throw new Error("Scan arm requires a proxyServer unless allowLoopbackFixture is explicitly enabled.");
  }
  return {
    viewport: options.device === "mobile" ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT,
    isMobile: options.device === "mobile",
    hasTouch: options.device === "mobile",
    locale: options.locale ?? "en-US",
    timezoneId: options.timezone ?? "America/New_York",
    serviceWorkers: "allow",
    ...(proxyServer ? { proxy: { server: proxyServer, bypass: ARM_PROXY_BYPASS_V3 } } : {}),
    extraHTTPHeaders: options.gpcEnabled ? { "Sec-GPC": "1" } : undefined
  };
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

/**
 * Pure end-of-arm deadline sweep: marks any probe still `complete` as
 * `partial` with `arm-deadline-exceeded`, leaving `unavailable`, `skipped`,
 * and existing `partial` reasons untouched.
 */
export function applyArmDeadlineSweepV3(probes: ScanArmV3["probes"]): ScanArmV3["probes"] {
  const swept: ScanArmV3["probes"] = { ...probes };
  for (const probeName of Object.keys(swept) as (keyof ScanArmV3["probes"])[]) {
    if (swept[probeName]?.status === "complete") {
      swept[probeName] = { status: "partial", reason: "arm-deadline-exceeded" };
    }
  }
  return swept;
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
  return {
    probe: { status: "skipped", reason: "no-eligible-input-fields" },
    phaseStatus: "skipped",
    phaseReason: "no-eligible-input-fields"
  };
}

export async function runScanArmV3(options: RunArmOptionsV3): Promise<RunArmResultV3> {
  const startedAt = Date.now();
  const targetParsed = new URL(options.targetUrl);
  let firstPartyHost = targetParsed.hostname.toLowerCase();
  let firstPartyReg = partyKey(firstPartyHost).toLowerCase();
  const navTimeoutMs = options.navigationTimeoutMs ?? 20_000;
  const passiveDwellMs = options.passiveDwellMs ?? 2_200;
  const scrollDwellMs = options.scrollDwellMs ?? 1_200;
  const inputDwellMs = options.inputDwellMs ?? 1_200;
  const armDeadlineMs = options.armDeadlineMs ?? V3_ARM_DEADLINE_MS;

  const phases: ScanPhaseRecordV3[] = [];
  const sentinelsUsed: string[] = [];
  const probes: ScanArmV3["probes"] = {
    network: { status: "complete" },
    websockets: { status: "complete" },
    serviceWorkers: { status: "complete" },
    cookies: { status: "complete" },
    storage: { status: "complete" },
    beacons: { status: "complete" },
    cname: { status: "complete" },
    fingerprinting: { status: "complete" },
    keystrokes: options.conditions.activeInputProbe
      ? { status: "complete" }
      : { status: "skipped", reason: "probe-disabled" },
    consent: { status: "complete" },
    policy: options.conditions.policyCheck
      ? { status: "complete" }
      : { status: "skipped", reason: "probe-disabled" },
    adblockLists: options.adblockEngine
      ? { status: "complete" }
      : { status: "unavailable", reason: "adblock-engine-unavailable" }
  };

  if (options.signal?.aborted) {
    throw new Error("Scan arm aborted before browser context creation");
  }

  // If a Shields visit was requested but the ad-block engine failed to load,
  // refuse to run the arm unblocked and mark the visit unavailable.
  if (options.conditions.shieldsMode !== "off" && !options.adblockEngine) {
    const reason = "adblock-engine-unavailable";
    const unavailableProbes: ScanArmV3["probes"] = {
      network: { status: "unavailable", reason },
      websockets: { status: "unavailable", reason },
      serviceWorkers: { status: "unavailable", reason },
      cookies: { status: "unavailable", reason },
      storage: { status: "unavailable", reason },
      beacons: { status: "unavailable", reason },
      cname: { status: "unavailable", reason },
      fingerprinting: { status: "unavailable", reason },
      keystrokes: options.conditions.activeInputProbe
        ? { status: "unavailable", reason }
        : { status: "skipped", reason: "probe-disabled" },
      consent: { status: "unavailable", reason },
      policy: options.conditions.policyCheck
        ? { status: "unavailable", reason }
        : { status: "skipped", reason: "probe-disabled" },
      adblockLists: { status: "unavailable", reason }
    };
    const emptyConsent = emptyConsentSummaryV3(options.conditions.consentMode);
    const emptyKeystrokes = {
      fieldsTyped: 0,
      iframeFieldsTyped: 0,
      shadowDomFieldsTyped: 0,
      fieldTypes: [],
      leaks: []
    };
    return {
      arm: {
        armId: options.armId,
        label: options.label,
        conditions: options.conditions,
        finalUrl: options.targetUrl,
        httpStatus: null,
        loadOutcome: "unavailable",
        durationMs: Math.max(0, Date.now() - startedAt),
        phases: [
          {
            name: "passive-load",
            startedAtMs: 0,
            endedAtMs: Math.max(0, Date.now() - startedAt),
            status: "skipped",
            reason
          }
        ],
        probes: unavailableProbes,
        network: [],
        websockets: [],
        serviceWorkers: [],
        cookies: [],
        storage: [],
        beacons: [],
        cnameCloaks: [],
        fingerprinting: [],
        keystrokes: emptyKeystrokes,
        consent: emptyConsent,
        policy: null,
        summary: buildArmSummaryV3({
          network: [],
          websockets: [],
          serviceWorkers: [],
          cookies: [],
          storage: [],
          beacons: [],
          cnameCloaks: [],
          fingerprinting: [],
          keystrokes: emptyKeystrokes,
          consent: emptyConsent
        })
      },
      sentinelsUsed: []
    };
  }

  let context: BrowserContext | null = null;
  let collector: CdpSessionCollectorV3 | null = null;
  let workerRealmSession: DedicatedWorkerAttachSession | null = null;
  let serviceWorkerNetworkObserver: ServiceWorkerNetworkObserverV3 | null = null;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineExceeded = false;
  let cancelPendingNewContext: ((reason: "abort" | "deadline") => void) | null = null;
  const scanDeadlineAtMs = options.signal ? options.scanDeadlineAtMs : undefined;
  const armDeadlineAtMs = Math.min(Date.now() + armDeadlineMs, scanDeadlineAtMs ?? Infinity);
  const assertNotAborted = () => {
    if (options.signal?.aborted) {
      throw new Error("Scan arm aborted by caller");
    }
  };
  // Cancellation has to interrupt pending browser work immediately, while the
  // finalizer must still await that same close before releasing this visit.
  let contextClose: Promise<void> | undefined;
  const closeContext = () => {
    if (context) contextClose ??= context.close().catch(() => {});
    return contextClose;
  };
  const onAbort = () => {
    cancelPendingNewContext?.("abort");
    void closeContext();
  };
  const onDeadlineSignal = () => {
    deadlineExceeded = true;
    cancelPendingNewContext?.("deadline");
    void closeContext();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.armDeadlineSignal) {
    if (options.armDeadlineSignal.aborted) deadlineExceeded = true;
    else options.armDeadlineSignal.addEventListener("abort", onDeadlineSignal, { once: true });
  }
  // Keep the earlier bound for CNAME lookups. When the scan owns it, only
  // its abort may end the visit. A competing arm timer can turn a 504 into
  // a successful report of a partial visit.
  if (armDeadlineAtMs !== scanDeadlineAtMs) {
    deadlineTimer = setTimeout(onDeadlineSignal, armDeadlineMs);
  }

  let httpStatus: number | null = null;
  let finalUrl = options.targetUrl;
  let loadOutcome: ScanArmV3["loadOutcome"] = "ok";

  const buildPreContextTimeoutResult = (): RunArmResultV3 => {
    const emptyKeystrokes: ScanArmV3["keystrokes"] = {
      fieldsTyped: 0,
      iframeFieldsTyped: 0,
      shadowDomFieldsTyped: 0,
      fieldTypes: [],
      leaks: []
    };
    const emptyConsent = emptyConsentSummaryV3(options.conditions.consentMode);
    const timeoutProbes: ScanArmV3["probes"] = {
      network: { status: "unavailable", reason: "arm-deadline-exceeded" },
      adblockLists: { status: "unavailable", reason: "arm-deadline-exceeded" },
      websockets: { status: "unavailable", reason: "arm-deadline-exceeded" },
      serviceWorkers: { status: "unavailable", reason: "arm-deadline-exceeded" },
      cookies: { status: "unavailable", reason: "arm-deadline-exceeded" },
      storage: { status: "unavailable", reason: "arm-deadline-exceeded" },
      beacons: { status: "unavailable", reason: "arm-deadline-exceeded" },
      cname: { status: "unavailable", reason: "arm-deadline-exceeded" },
      fingerprinting: { status: "unavailable", reason: "arm-deadline-exceeded" },
      keystrokes: { status: "unavailable", reason: "arm-deadline-exceeded" },
      consent: { status: "unavailable", reason: "arm-deadline-exceeded" },
      policy: { status: "unavailable", reason: "arm-deadline-exceeded" }
    };
    return {
      arm: {
        armId: options.armId,
        label: options.label,
        conditions: options.conditions,
        finalUrl: options.targetUrl,
        httpStatus: null,
        loadOutcome: "timeout",
        durationMs: Math.max(0, Date.now() - startedAt),
        phases: [
          {
            name: "passive-load",
            startedAtMs: 0,
            endedAtMs: Math.max(0, Date.now() - startedAt),
            status: "partial",
            reason: "arm-deadline-exceeded"
          }
        ],
        probes: timeoutProbes,
        network: [],
        websockets: [],
        serviceWorkers: [],
        cookies: [],
        storage: [],
        beacons: [],
        cnameCloaks: [],
        fingerprinting: [],
        keystrokes: emptyKeystrokes,
        consent: emptyConsent,
        policy: null,
        summary: buildArmSummaryV3({
          network: [],
          websockets: [],
          serviceWorkers: [],
          cookies: [],
          storage: [],
          beacons: [],
          cnameCloaks: [],
          fingerprinting: [],
          keystrokes: emptyKeystrokes,
          consent: emptyConsent
        })
      },
      sentinelsUsed: []
    };
  };

  try {
    assertNotAborted();
    if (deadlineExceeded) {
      return buildPreContextTimeoutResult();
    }

    const contextPromise = options.browser.newContext(
      buildArmContextOptionsV3({
        device: options.conditions.device,
        locale: options.locale,
        timezone: options.timezone,
        gpcEnabled: options.conditions.gpcEnabled,
        proxyServer: options.proxyServer,
        allowLoopbackFixture: options.allowLoopbackFixture
      })
    );
    const contextOutcome = await new Promise<
      { kind: "ready"; context: BrowserContext } | { kind: "abort" } | { kind: "deadline" }
    >((resolve, reject) => {
      let settled = false;
      const finish = (outcome: { kind: "ready"; context: BrowserContext } | { kind: "abort" } | { kind: "deadline" }) => {
        if (settled) return;
        settled = true;
        cancelPendingNewContext = null;
        resolve(outcome);
      };
      cancelPendingNewContext = (reason) => finish({ kind: reason });
      // Always attach fulfillment and rejection handlers to `contextPromise`
      // even if abort/deadline flipped synchronously inside `newContext()`, so
      // a late resolution still closes the context and a late rejection never
      // becomes an unhandledRejection.
      contextPromise.then(
        (createdCtx) => {
          if (settled) {
            void createdCtx.close().catch(() => {});
            return;
          }
          if (options.signal?.aborted) {
            void createdCtx.close().catch(() => {});
            finish({ kind: "abort" });
            return;
          }
          if (deadlineExceeded) {
            void createdCtx.close().catch(() => {});
            finish({ kind: "deadline" });
            return;
          }
          finish({ kind: "ready", context: createdCtx });
        },
        (err) => {
          if (settled) return;
          settled = true;
          cancelPendingNewContext = null;
          reject(err);
        }
      );
      if (options.signal?.aborted) {
        finish({ kind: "abort" });
        return;
      }
      if (deadlineExceeded) {
        finish({ kind: "deadline" });
        return;
      }
    });
    if (contextOutcome.kind === "abort") {
      throw new Error("Scan arm aborted by caller");
    }
    if (contextOutcome.kind === "deadline") {
      return buildPreContextTimeoutResult();
    }
    context = contextOutcome.context;
    // Cancellation may have run between resolving the handoff and this
    // continuation, when the abort listener could not yet see the context.
    assertNotAborted();
    if (deadlineExceeded) return buildPreContextTimeoutResult();

    // Install the shared reference fingerprint observer first, then the v3
    // stack-attribution and v3-only probe wrapper outside it (plus GPC when enabled).
    await context.addInitScript(fingerprintObserverInitScript, firstPartyReg);
    await context.addInitScript(buildFingerprintInitScriptV3("main"));
    if (options.conditions.gpcEnabled) {
      await context.addInitScript(() => {
        try {
          Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
            get: () => true,
            configurable: true
          });
        } catch {}
      });
    }

    const page = await context.newPage();
    collector = new CdpSessionCollectorV3({
      page,
      context,
      firstPartyHost,
      shieldsMode: options.conditions.shieldsMode,
      adblockEngine: options.adblockEngine,
      startedAtEpochMs: startedAt,
      maxRequests: options.maxRequests
    });

    const dedicatedWorkerWitness = new DedicatedWorkerWitness();
    page.on("worker", (worker) => {
      dedicatedWorkerWitness.observe(worker.url());
    });
    const workerNetworkInstaller = new WorkerNetworkCaptureInstallerV3(collector);
    const fingerprintWorkerInstaller = new FingerprintWorkerRealmInstaller(firstPartyReg);
    const workerRealmInstallers: WorkerRealmInstaller[] = [
      workerNetworkInstaller,
      fingerprintWorkerInstaller
    ];
    if (typeof options.devtoolsPort === "number" && options.devtoolsPort > 0) {
      try {
        const established = await establishWorkerRealmSessionV3(
          context,
          page,
          options.devtoolsPort,
          workerRealmInstallers,
          collector
        );
        workerRealmSession = established.session;
        serviceWorkerNetworkObserver = established.serviceWorkerObserver;
      } catch {
        workerRealmSession = null;
        serviceWorkerNetworkObserver = null;
      }
    }

    const cdpAttached = await collector.attach();
    if (!cdpAttached) {
      const attachReason = collector.getAttachFailureReason() ?? "cdp-attach-failed";
      probes.network = { status: "unavailable", reason: attachReason };
      probes.websockets = { status: "unavailable", reason: attachReason };
      probes.serviceWorkers = { status: "unavailable", reason: attachReason };
      probes.beacons = { status: "unavailable", reason: attachReason };
      probes.cname = { status: "unavailable", reason: attachReason };
      if (options.conditions.activeInputProbe) {
        probes.keystrokes = { status: "unavailable", reason: attachReason };
      }
    }

    // Optional Shields enforcement route at BrowserContext level (Standard vs
    // Aggressive + $removeparam rewriting) so ServiceWorker fetches and the
    // separate privacy-policy page are also covered.
    if (options.conditions.shieldsMode !== "off" && options.adblockEngine) {
      const activeCollector = collector;
      await context.route("**/*", async (route) => {
        try {
          const req = route.request();
          const url = req.url();
          if (!url.startsWith("http://") && !url.startsWith("https://")) {
            await route.continue();
            return;
          }
          let isMainNav = false;
          let isSubFrame = false;
          try {
            const frame = req.frame();
            const ownerPage = frame.page();
            isMainNav = req.resourceType() === "document" && frame === ownerPage.mainFrame();
            isSubFrame = frame !== ownerPage.mainFrame();
          } catch {
            // Service worker or detached frame requests have no owning frame
          }
          if (isMainNav) {
            await route.continue();
            return;
          }
          const sourceUrl = page.url().startsWith("http") ? page.url() : options.targetUrl;
          const adblockType = mapRequestType(req.resourceType(), { subFrame: isSubFrame });
          const detailed = checkAdblockDetailed(options.adblockEngine, url, sourceUrl, adblockType, req.method());
          const block =
            options.conditions.shieldsMode === "standard"
              ? detailed.shouldBlockStandard
              : detailed.shouldBlockAggressive;
          if (block) {
            activeCollector.markRouteBlocked(url, req.method());
            await route.abort("blockedbyclient");
            return;
          }
          if (detailed.rewrittenUrl && detailed.rewrittenUrl !== url) {
            await route.continue({ url: detailed.rewrittenUrl });
            return;
          }
          await route.continue();
        } catch {
          // Page/context closed mid-route; ignore cleanly to prevent unhandled rejections.
        }
      });
    }

    // --- Phase 1: Passive load ---
    const passiveStart = Date.now() - startedAt;
    collector.setPhase("passive-load");
    try {
      const response = await page.goto(options.targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: navTimeoutMs
      });
      httpStatus = response?.status() ?? null;
      finalUrl = page.url() || options.targetUrl;
      // Re-anchor firstPartyHost/firstPartyReg after cross-domain redirects!
      try {
        const finalParsed = new URL(finalUrl);
        if ((finalParsed.protocol === "http:" || finalParsed.protocol === "https:") && finalParsed.hostname) {
          firstPartyHost = finalParsed.hostname.toLowerCase();
          firstPartyReg = partyKey(firstPartyHost).toLowerCase();
          collector.updateFirstPartyHost(firstPartyHost);
        }
      } catch {}
      if (httpStatus !== null && httpStatus >= 400) {
        loadOutcome = "http-error";
      }
      await page.waitForLoadState("networkidle", { timeout: Math.min(4_000, passiveDwellMs) }).catch(() => {});
      await sleep(Math.min(passiveDwellMs, 1_500));
      await collector.snapshotPhaseState();

      // Classify block pages / challenge interstitials using the shared reference classifier.
      let passivePhaseReason: string | undefined;
      if (!deadlineExceeded) {
        const pageTitle = await withEvalTimeout(page.title().catch(() => ""), 2_000, "");
        const pageTextRead = await withEvalTimeout(
          page
            .evaluate(() => {
              const text = (document.body?.innerText || document.documentElement?.innerText || "").slice(0, 16_000);
              return { available: true as const, value: text };
            })
            .catch(() => ({ available: false as const, value: "" })),
          3_000,
          { available: false as const, value: "" }
        );
        const subjectState = classifyPageSubject({
          pageTitle,
          pageText: pageTextRead.value,
          pageTextAvailable: pageTextRead.available,
          status: httpStatus,
          navigationSettled: true,
          totalRequests: collector.getRecordedRequestCount()
        });
        if (subjectState === SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_STATE) {
          const isConsentWall = /^(?:before you continue|consent required|cookie consent required)/i.test(
            pageTitle.trim()
          );
          loadOutcome = isConsentWall ? "consent-wall" : "bot-wall";
          passivePhaseReason = loadOutcome;
        } else if (subjectState === PAGE_SUBJECT_UNVERIFIED_STATE && loadOutcome === "ok") {
          loadOutcome = "page-unverified";
          passivePhaseReason = "page-subject-unverified";
        }
      }

      phases.push({
        name: "passive-load",
        startedAtMs: passiveStart,
        endedAtMs: Date.now() - startedAt,
        status: !deadlineExceeded && loadOutcome === "ok" ? "completed" : "partial",
        ...(deadlineExceeded
          ? { reason: "arm-deadline-exceeded" }
          : passivePhaseReason
            ? { reason: passivePhaseReason }
            : loadOutcome !== "ok"
              ? { reason: loadOutcome }
              : {})
      });
    } catch (err) {
      assertNotAborted();
      const msg = err instanceof Error ? err.message : String(err);
      loadOutcome = deadlineExceeded || /timeout/i.test(msg) ? "timeout" : "navigation-error";
      phases.push({
        name: "passive-load",
        startedAtMs: passiveStart,
        endedAtMs: Date.now() - startedAt,
        status: "failed",
        reason: loadOutcome
      });
    }

    assertNotAborted();

    // --- Phase 2: Consent banner audit & optional 1st/2nd-layer interaction ---
    let consent: ConsentSummaryV3 = emptyConsentSummaryV3(options.conditions.consentMode);
    const consentStart = Date.now() - startedAt;
    collector.setPhase("consent-choice");
    if (loadOutcome === "ok" && !deadlineExceeded) {
      try {
        consent = await runConsentPhaseInPage(page, options.conditions.consentMode, () => collector!.nowCdpTimestampMs());
        if (consent.interaction.clicked) {
          await sleep(1_200);
          await collector.snapshotPhaseState();
        }
        phases.push({
          name: "consent-choice",
          startedAtMs: consentStart,
          endedAtMs: Date.now() - startedAt,
          status: deadlineExceeded ? "partial" : "completed",
          ...(deadlineExceeded ? { reason: "arm-deadline-exceeded" } : {})
        });
      } catch {
        assertNotAborted();
        probes.consent = {
          status: "partial",
          reason: deadlineExceeded ? "arm-deadline-exceeded" : "consent-probe-error"
        };
        phases.push({
          name: "consent-choice",
          startedAtMs: consentStart,
          endedAtMs: Date.now() - startedAt,
          status: "partial",
          ...(deadlineExceeded ? { reason: "arm-deadline-exceeded" } : {})
        });
      }
    } else {
      probes.consent = { status: "skipped", reason: deadlineExceeded ? "arm-deadline-exceeded" : loadOutcome };
      phases.push({
        name: "consent-choice",
        startedAtMs: consentStart,
        endedAtMs: Date.now() - startedAt,
        status: "skipped",
        reason: deadlineExceeded ? "arm-deadline-exceeded" : loadOutcome
      });
    }

    assertNotAborted();

    // --- Phase 3: Lightweight persisted scroll-interaction phase ---
    const scrollStart = Date.now() - startedAt;
    collector.setPhase("scroll-interaction");
    if (options.conditions.scrollCheck && loadOutcome === "ok" && !deadlineExceeded) {
      let reason: string | undefined;
      try {
        const completed = await runBoundedScroll(page, scrollDwellMs);
        if (!completed) reason = "scroll-timeout";
        await collector.snapshotPhaseState();
      } catch {
        assertNotAborted();
        reason ??= "scroll-error";
      }
      if (deadlineExceeded) reason = "arm-deadline-exceeded";
      phases.push({
        name: "scroll-interaction",
        startedAtMs: scrollStart,
        endedAtMs: Date.now() - startedAt,
        status: reason ? "partial" : "completed",
        ...(reason ? { reason } : {})
      });
    } else {
      phases.push({
        name: "scroll-interaction",
        startedAtMs: scrollStart,
        endedAtMs: Date.now() - startedAt,
        status: "skipped",
        ...(deadlineExceeded ? { reason: "arm-deadline-exceeded" } : {})
      });
    }

    assertNotAborted();

    // --- Phase 4: The typing test ---
    const inputStart = Date.now() - startedAt;
    collector.setPhase("active-input");
    let fieldsTyped = 0;
    let iframeFieldsTyped = 0;
    let shadowDomFieldsTyped = 0;
    let readbackFailedFields = 0;
    let readbackFailedFrames = 0;
    let uncheckedFrames = 0;
    const fieldTypeSet = new Set<string>();
    const typedFrames: Array<{ canary: string; origin: string }> = [];

    if (options.conditions.activeInputProbe && loadOutcome === "ok" && !deadlineExceeded && probes.network.status !== "unavailable") {
      try {
        const frames = page.frames();
        for (const frame of frames) {
          if (fieldsTyped >= 6 || deadlineExceeded) break;
          const url = frame.url();
          if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
          let frameOrigin: string;
          try {
            frameOrigin = new URL(url).origin;
          } catch {
            continue;
          }
          const frameCanary = createKeystrokeCanaryV3();
          sentinelsUsed.push(frameCanary);
          let outcome: TypingFrameOutcomeV3;
          try {
            outcome =
              (await withEvalTimeout(
                frame.evaluate(typeCanaryInDocument, {
                  canary: frameCanary,
                  maxFields: 6 - fieldsTyped
                }),
                5_000,
                null
              )) ?? "timeout";
          } catch {
            // The frame detached, or its own page broke the check.
            outcome = "error";
          }
          const tally = tallyTypingFrameOutcomeV3(outcome);
          readbackFailedFields += tally.readbackFailedFields;
          if (tally.readbackFailedFrame) readbackFailedFrames += 1;
          if (tally.uncheckedFrame) uncheckedFrames += 1;
          if (typeof outcome !== "object" || outcome.fieldsTyped === 0) continue;
          typedFrames.push({ canary: frameCanary, origin: frameOrigin });
          fieldsTyped += outcome.fieldsTyped;
          shadowDomFieldsTyped += outcome.shadowDomFieldsTyped;
          if (frame !== page.mainFrame()) iframeFieldsTyped += outcome.fieldsTyped;
          for (const ft of outcome.fieldTypes) fieldTypeSet.add(ft);
        }
        if (fieldsTyped > 0) {
          // Trigger visibilitychange/pagehide beacons gently only after short dwell
          await sleep(inputDwellMs);
          if (!deadlineExceeded) {
            await collector.snapshotPhaseState();
          }
        }
        const coverage = decideTypingTestCoverageV3({
          fieldsTyped,
          deadlineExceeded,
          readbackFailedFields,
          readbackFailedFrames,
          uncheckedFrames
        });
        if (coverage.probe) probes.keystrokes = coverage.probe;
        phases.push({
          name: "active-input",
          startedAtMs: inputStart,
          endedAtMs: Date.now() - startedAt,
          status: coverage.phaseStatus,
          ...(coverage.phaseReason ? { reason: coverage.phaseReason } : {})
        });
      } catch {
        assertNotAborted();
        const reason = deadlineExceeded ? "arm-deadline-exceeded" : "input-probe-error";
        probes.keystrokes = { status: "partial", reason };
        phases.push({
          name: "active-input",
          startedAtMs: inputStart,
          endedAtMs: Date.now() - startedAt,
          status: "partial",
          reason
        });
      }
    } else {
      const skipReason = !options.conditions.activeInputProbe
        ? "probe-disabled"
        : probes.network.status === "unavailable"
          ? (probes.network.reason ?? "cdp-attach-failed")
          : deadlineExceeded
            ? "arm-deadline-exceeded"
            : loadOutcome;
      if (probes.keystrokes.status !== "unavailable") {
        probes.keystrokes = { status: "skipped", reason: skipReason };
      }
      phases.push({
        name: "active-input",
        startedAtMs: inputStart,
        endedAtMs: Date.now() - startedAt,
        status: "skipped",
        reason: skipReason
      });
    }

    assertNotAborted();

    // --- Collect final CDP storage, cookies, fingerprint telemetry, and consent APIs ---
    const collected = await collector.collectStorageCookiesAndTelemetry();
    const emptyApis = {
      tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
      gpp: { present: false, applicableSections: [], gppStringPresent: false },
      usp: { present: false, uspString: null }
    };
    const consentApis =
      loadOutcome === "ok"
        ? await withEvalTimeout(page.evaluate(readAllConsentApisInPage, 1_200), 4_000, emptyApis).catch(() => emptyApis)
        : emptyApis;

    // Build network, beacons, websockets, service workers, fingerprinting
    const network = collector.buildNetworkRequests(finalUrl);
    const omittedRequests = collector.getOmittedRequestCount();
    const dedicatedWorkersObserved = Math.max(
      dedicatedWorkerWitness.count(),
      collector.getObservedDedicatedWorkerCount()
    );
    const sharedWorkersObserved =
      (workerRealmSession?.discoveredSharedWorkerCount() ?? 0) + collector.getObservedSharedWorkerCount();
    const serviceWorkersObserved = collector.getObservedServiceWorkerCount();
    const workerChannelUnavailable = !workerRealmSession || workerRealmSession.isChannelLost();
    const hasUnobservedWorkers = workerNetworkInstaller.hasUnobservedWorkerTraffic({
      dedicatedWitnessCount: dedicatedWorkersObserved,
      sharedWorkerCount: sharedWorkersObserved,
      serviceWorkerCount: serviceWorkersObserved
    });
    const cacheDisableFailed =
      collector.getCacheDisableFailed() ||
      workerNetworkInstaller.hasCacheDisableFailure() ||
      (serviceWorkerNetworkObserver?.hasCacheDisableFailure() ?? false);
    if (omittedRequests > 0 && probes.network.status !== "unavailable") {
      probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: omittedRequests };
      if (probes.beacons.status === "complete") {
        probes.beacons = { status: "partial", reason: "request-cap-reached" };
      }
      if (probes.cname.status === "complete") {
        probes.cname = { status: "partial", reason: "request-cap-reached" };
      }
      if (probes.keystrokes.status === "complete") {
        probes.keystrokes = { status: "partial", reason: "request-cap-reached" };
      }
    } else if (cacheDisableFailed && probes.network.status === "complete") {
      probes.network = { status: "partial", reason: "cache-disable-failed" };
      if (probes.beacons.status === "complete") {
        probes.beacons = { status: "partial", reason: "cache-disable-failed" };
      }
      if (probes.cname.status === "complete") {
        probes.cname = { status: "partial", reason: "cache-disable-failed" };
      }
      if (probes.keystrokes.status === "complete") {
        probes.keystrokes = { status: "partial", reason: "cache-disable-failed" };
      }
    } else if ((hasUnobservedWorkers || workerChannelUnavailable) && probes.network.status === "complete") {
      const workerNetReason = hasUnobservedWorkers ? "worker-requests-unobserved" : "worker-channel-unavailable";
      probes.network = { status: "partial", reason: workerNetReason };
      if (probes.beacons.status === "complete") {
        probes.beacons = { status: "partial", reason: workerNetReason };
      }
      if (probes.cname.status === "complete") {
        probes.cname = { status: "partial", reason: workerNetReason };
      }
      if (probes.keystrokes.status === "complete") {
        probes.keystrokes = { status: "partial", reason: workerNetReason };
      }
    }
    const omittedWs = collector.getOmittedWebSocketCount();
    if (omittedWs > 0 && probes.websockets.status !== "unavailable") {
      probes.websockets = { status: "partial", reason: "websocket-cap-reached", omittedCount: omittedWs };
    }
    probes.cookies = resolveCookieProbeCoverageV3({
      cookieReadSucceeded: collected.cookieReadSucceeded,
      omittedCookies: collected.omittedCookies,
      deadlineExceeded
    });
    probes.storage = resolveStorageProbeCoverageV3({
      storageCoverage: collected.storageCoverage,
      omittedStorage: collected.omittedStorage,
      deadlineExceeded
    });
    const beacons = summarizeBeaconEventsV3(collector.buildBeaconInputs());
    const websockets = collector.buildWebSockets();
    const serviceWorkers = collector.buildServiceWorkers();
    const resolvedWorkerReadout = await withEvalTimeout(
      fingerprintWorkerInstaller
        .readout({
          session: workerRealmSession,
          witness: dedicatedWorkerWitness,
          settleMs: WORKER_REALM_READOUT_SETTLE_MS
        })
        .catch(() => null),
      5_000,
      null
    );
    const refFp =
      resolvedWorkerReadout === null
        ? null
        : await withEvalTimeout(
            collectFingerprintObservationsWithCoverage(page.frames(), resolvedWorkerReadout).catch(() => null),
            5_000,
            null
          );
    const deadlineExceededAtObserverRead = deadlineExceeded;
    const realmsByRefKind: ReferenceDetectionRealmsV3 = {};
    if (refFp && refFp.observations.detections.length > 0 && resolvedWorkerReadout) {
      const recordRealmKinds = (
        detections: readonly { kind: keyof ReferenceDetectionRealmsV3 }[],
        realm: "main" | "iframe" | "dedicated-worker" | "shared-worker"
      ) => {
        for (const d of detections) {
          const existing = realmsByRefKind[d.kind] ?? [];
          if (!existing.includes(realm)) {
            realmsByRefKind[d.kind] = [...existing, realm];
          }
        }
      };
      const mainFrame = page.mainFrame();
      const childFrames = page.frames().filter((f) => f !== mainFrame);
      const mainFp = await withEvalTimeout(
        collectFingerprintObservationsWithCoverage([mainFrame]).catch(() => null),
        2_000,
        null
      );
      if (mainFp) recordRealmKinds(mainFp.observations.detections, "main");
      if (childFrames.length > 0) {
        const iframeFp = await withEvalTimeout(
          collectFingerprintObservationsWithCoverage(childFrames).catch(() => null),
          2_000,
          null
        );
        if (iframeFp) recordRealmKinds(iframeFp.observations.detections, "iframe");
      }
      const dedicatedCount = resolvedWorkerReadout.diagnostics.readable;
      const dedicatedSnapshots = resolvedWorkerReadout.readableSnapshots.slice(0, dedicatedCount);
      const sharedSnapshots = resolvedWorkerReadout.readableSnapshots.slice(dedicatedCount);
      if (dedicatedSnapshots.length > 0) {
        const dedicatedFp = await collectFingerprintObservationsWithCoverage([], {
          readableSnapshots: dedicatedSnapshots,
          unscopedSnapshots: [],
          unreadRealms: 0,
          sharedWorkersEndedAtOnce: 0
        });
        recordRealmKinds(dedicatedFp.observations.detections, "dedicated-worker");
      }
      if (sharedSnapshots.length > 0) {
        const sharedFp = await collectFingerprintObservationsWithCoverage([], {
          readableSnapshots: sharedSnapshots,
          unscopedSnapshots: [],
          unreadRealms: 0,
          sharedWorkersEndedAtOnce: 0
        });
        recordRealmKinds(sharedFp.observations.detections, "shared-worker");
      }
    }
    const fingerprinting = combineFingerprintDetectionsV3(
      refFp?.observations.detections ?? [],
      collected.fingerprintEvents,
      realmsByRefKind
    );
    const unreadWorkerRealms = refFp ? Math.max(0, refFp.attemptedWorkerRealms - refFp.readableWorkerRealms) : 0;
    const unobservedServiceWorkers = serviceWorkers.length;
    let canvasWithheldFrames = 0;
    if (refFp) {
      if (refFp.canvasEvidenceBoundedFrames > 0 && refFp.canvasFontEvidenceBoundedFrames > 0) {
        let distinct = 0;
        let allEvaluated = true;
        for (const frame of page.frames()) {
          const frameFp = await withEvalTimeout(
            collectFingerprintObservationsWithCoverage([frame]).catch(() => null),
            1_000,
            null
          );
          if (!frameFp) {
            allEvaluated = false;
            continue;
          }
          if (frameFp.canvasEvidenceBoundedFrames > 0 || frameFp.canvasFontEvidenceBoundedFrames > 0) {
            distinct += 1;
          }
        }
        if (resolvedWorkerReadout) {
          for (const snap of [
            ...resolvedWorkerReadout.readableSnapshots,
            ...resolvedWorkerReadout.unscopedSnapshots
          ]) {
            const workerFp = await collectFingerprintObservationsWithCoverage([], {
              readableSnapshots: [snap],
              unscopedSnapshots: [],
              unreadRealms: 0,
              sharedWorkersEndedAtOnce: 0
            });
            if (workerFp.canvasEvidenceBoundedFrames > 0 || workerFp.canvasFontEvidenceBoundedFrames > 0) {
              distinct += 1;
            }
          }
        }
        const minPossible = Math.max(refFp.canvasEvidenceBoundedFrames, refFp.canvasFontEvidenceBoundedFrames);
        canvasWithheldFrames = allEvaluated ? Math.max(distinct, minPossible) : minPossible;
      } else {
        canvasWithheldFrames = refFp.canvasEvidenceBoundedFrames + refFp.canvasFontEvidenceBoundedFrames;
      }
    }
    const fpCoverage = resolveFingerprintingProbeCoverageV3({
      observerReadReturned: refFp !== null,
      unreadWorkerRealms,
      unobservedServiceWorkers,
      unreadableFrames: refFp ? Math.max(0, refFp.attemptedFrames - refFp.readableFrames) : 0,
      canvasWithheldFrames,
      workerChannelUnavailable,
      droppedFingerprintEvents: collected.droppedFingerprintEvents,
      deadlineExceeded: deadlineExceededAtObserverRead
    });
    if (fpCoverage.status !== "complete") {
      probes.fingerprinting = fpCoverage;
    }

    // Parallel DNS CNAME uncloaking (reuses shared cache across concurrent arms!)
    // Once the arm deadline has fired, skip CNAME resolution and mark partial
    // with the arm-deadline reason; otherwise bound resolution by remaining time.
    let cnameOutcome: CnameProbeOutcomeV3;
    if (deadlineExceeded || Date.now() >= armDeadlineAtMs) {
      cnameOutcome = {
        cloaks: [],
        cloakTargetByHost: new Map(),
        omittedCandidateCount: 0,
        failedLookups: 0,
        timedOut: true
      };
      if (probes.cname.status !== "unavailable") {
        probes.cname = { status: "partial", reason: "arm-deadline-exceeded" };
      }
    } else {
      const resolveCname = wrapSharedCnameResolver(options.resolveCnameChain, options.sharedCaches);
      cnameOutcome = await runCnameProbeV3(
        network.filter((r) => !r.shields.blocked && !r.fromServiceWorker),
        firstPartyHost,
        {
          registrableDomain: partyKey,
          deadlineAtMs: armDeadlineAtMs,
          resolveCnameChain: resolveCname,
          shieldsMatchHost: (targetHost) =>
            checkAdblockDetailed(options.adblockEngine, `https://${targetHost}/`, finalUrl, "script", "GET")
              .shouldBlockAggressive
        }
      );
      if (probes.cname.status !== "unavailable" && cnameOutcome.timedOut) {
        const omitted = cnameOutcome.omittedCandidateCount + cnameOutcome.failedLookups;
        probes.cname = {
          status: "partial",
          reason: "arm-deadline-exceeded",
          ...(omitted > 0 ? { omittedCount: omitted } : {})
        };
      } else if (
        probes.cname.status !== "unavailable" &&
        (cnameOutcome.omittedCandidateCount > 0 || cnameOutcome.failedLookups > 0)
      ) {
        probes.cname = {
          status: "partial",
          reason: cnameOutcome.failedLookups > 0 ? "dns-lookup-failures" : "host-cap-reached",
          omittedCount: cnameOutcome.omittedCandidateCount + cnameOutcome.failedLookups
        };
      } else if (!options.adblockEngine && probes.cname.status === "complete") {
        probes.cname = { status: "partial", reason: "adblock-engine-unavailable" };
      }
    }

    // Typing test transmission detection across HTTP URL/body/gzip/beacon + WebSocket frames + CNAME cloaks
    const omittedActiveInputWs = collector.getOmittedActiveInputWsFrameCount();
    const omittedRedirectHops = collector.getOmittedRedirectKeystrokeHopCount();
    if (fieldsTyped > 0 && (omittedActiveInputWs > 0 || omittedRedirectHops > 0) && probes.keystrokes.status !== "unavailable") {
      probes.keystrokes = {
        status: "partial",
        reason:
          probes.keystrokes.reason ??
          (omittedActiveInputWs > 0 ? "websocket-frame-cap-reached" : "request-cap-reached"),
        omittedCount: (probes.keystrokes.omittedCount ?? 0) + omittedActiveInputWs + omittedRedirectHops
      };
    }
    const keystrokeLeaks = (() => {
      if (typedFrames.length === 0 || fieldsTyped === 0) return [];
      const candidates = collector.buildKeystrokeCandidates();
      const merged: ReturnType<typeof detectKeystrokeLeaksV3> = [];
      const seen = new Set<string>();
      for (const tf of typedFrames) {
        const found = detectKeystrokeLeaksV3(buildSentinelEncodingsV3(tf.canary), candidates, {
          cloakTargetByHost: cnameOutcome.cloakTargetByHost,
          typedFrameOrigin: tf.origin
        });
        for (const leak of found) {
          const k = `${leak.domain}|${leak.transport}|${leak.encoding}|${leak.phase}`;
          if (seen.has(k)) continue;
          seen.add(k);
          merged.push(leak);
        }
      }
      return merged.sort((a, b) => a.domain.localeCompare(b.domain) || a.transport.localeCompare(b.transport));
    })();

    // Complete consent verification with post-click settled Google Consent Mode signals & CMP cookies
    const allGcm = beacons.flatMap((b) => b.consentModeSignals);
    if (!consent.banner.cmp) {
      consent.banner.cmp = detectCmpFromDomainsAndCookies(
        network.filter((r) => !r.shields.blocked && !r.fromServiceWorker).map((r) => r.domain),
        collected.cookies
      );
    }
    consent.verification = evaluateConsentVerificationV3({
      mode: options.conditions.consentMode,
      clicked: consent.interaction.clicked,
      clickedAtMs: consent.interaction.clickedAtMs,
      apis: consentApis,
      googleConsentMode: allGcm,
      rawCmpCookies: collected.rawCmpCookies,
      pageHostname: collected.cmpCookiePageHostname
    });

    // --- Phase 5: Multilingual / iframe-aware privacy policy check ---
    let policy: PolicySummaryV3 | null = null;
    const policyStart = Date.now() - startedAt;
    collector.setPhase("policy-check");
    if (options.conditions.policyCheck && loadOutcome === "ok" && !deadlineExceeded) {
      try {
        const candidates = await collectPolicyLinkCandidates(page);
        const selected = selectPrivacyPolicyUrlV3(candidates, firstPartyReg, partyKey);
        if (selected) {
          const fetched = await fetchPolicyTextShared(context, selected.url, options.sharedCaches);
          if (fetched) {
            // Cross-check ONLY curated tracking entities (advertising, analytics,
            // session-replay, CDP, identity brokers, tag managers, marketing automation,
            // sGTM) and CNAME-cloaked trackers — never flag CDNs, CMPs, anti-bot,
            // error monitors, or uncurated gov/infra domains as undisclosed trackers.
            const observedEntities = [
              ...new Set([
                ...network
                  .filter(
                    (r) =>
                      !r.shields.blocked &&
                      !r.fromServiceWorker &&
                      r.thirdParty &&
                      r.entity &&
                      r.entity.confidence === "curated" &&
                      isTrackingCategoryV3(r.entity.category)
                  )
                  .map((r) => r.entity!.entity),
                ...network.flatMap((r) => {
                  if (r.shields.blocked || r.fromServiceWorker) return [];
                  return extractThirdPartyRedirectHopsV3(r, firstPartyReg)
                    .map((hop) => attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain }))
                    .filter((ent): ent is NonNullable<typeof ent> =>
                      Boolean(ent && ent.confidence === "curated" && isTrackingCategoryV3(ent.category))
                    )
                    .map((ent) => ent.entity);
                }),
                ...cnameOutcome.cloaks
                  .filter((c) => isTrackingCategoryV3(c.entity.category))
                  .map((c) => c.entity.entity)
              ])
            ];
            policy = analyzePolicyTextV3({
              url: selected.url,
              text: fetched.text,
              language: fetched.language,
              fromIframe: selected.fromIframe,
              truncated: fetched.truncated,
              observedEntities
            });
            if (!policy) {
              probes.policy = deadlineExceeded
                ? { status: "partial", reason: "arm-deadline-exceeded" }
                : { status: "unavailable", reason: "policy-text-unreadable" };
            } else if (fetched.truncated && probes.policy.status === "complete") {
              probes.policy = { status: "partial", reason: "policy-text-truncated" };
            }
          } else {
            probes.policy = deadlineExceeded
              ? { status: "partial", reason: "arm-deadline-exceeded" }
              : { status: "unavailable", reason: "policy-fetch-failed" };
          }
        } else {
          probes.policy = deadlineExceeded
            ? { status: "partial", reason: "arm-deadline-exceeded" }
            : { status: "unavailable", reason: "no-policy-link-found" };
        }
        phases.push({
          name: "policy-check",
          startedAtMs: policyStart,
          endedAtMs: Date.now() - startedAt,
          status: !deadlineExceeded && policy ? "completed" : "partial",
          ...(deadlineExceeded ? { reason: "arm-deadline-exceeded" } : {})
        });
      } catch {
        assertNotAborted();
        const reason = deadlineExceeded ? "arm-deadline-exceeded" : "policy-probe-error";
        probes.policy = { status: deadlineExceeded ? "partial" : "unavailable", reason };
        phases.push({
          name: "policy-check",
          startedAtMs: policyStart,
          endedAtMs: Date.now() - startedAt,
          status: deadlineExceeded ? "partial" : "failed",
          reason
        });
      }
    } else {
      const skipReason = !options.conditions.policyCheck
        ? "probe-disabled"
        : deadlineExceeded
          ? "arm-deadline-exceeded"
          : loadOutcome;
      probes.policy = { status: "skipped", reason: skipReason };
      phases.push({
        name: "policy-check",
        startedAtMs: policyStart,
        endedAtMs: Date.now() - startedAt,
        status: "skipped",
        reason: skipReason
      });
    }

    assertNotAborted();
    if (cacheDisableFailed) {
      for (const probeKey of [
        "network",
        "beacons",
        "cname",
        "keystrokes",
        "cookies",
        "fingerprinting",
        "consent"
      ] as const) {
        if (probes[probeKey].status === "complete") {
          probes[probeKey] = { status: "partial", reason: "cache-disable-failed" };
        }
      }
    }
    if (deadlineExceeded) {
      if (loadOutcome === "ok") loadOutcome = "timeout";
      Object.assign(probes, applyArmDeadlineSweepV3(probes));
    } else if (loadOutcome !== "ok") {
      for (const probeName of Object.keys(probes) as (keyof ScanArmV3["probes"])[]) {
        if (probes[probeName]?.status === "complete") {
          probes[probeName] = { status: "partial", reason: loadOutcome };
        }
      }
    }

    const keystrokes = {
      fieldsTyped,
      iframeFieldsTyped,
      shadowDomFieldsTyped,
      fieldTypes: [...fieldTypeSet].sort(),
      leaks: keystrokeLeaks
    };

    const summary = buildArmSummaryV3({
      network,
      websockets,
      serviceWorkers,
      cookies: collected.cookies,
      storage: collected.storage,
      beacons,
      cnameCloaks: cnameOutcome.cloaks,
      fingerprinting,
      keystrokes,
      consent,
      firstPartyDomain: firstPartyReg
    });

    const isConsentLabelArm =
      options.axis !== undefined
        ? options.axis === "consent-accept" || options.axis === "consent-reject"
        : options.armId === "baseline" ||
          options.armId === "consent-accept" ||
          options.armId === "consent-reject";
    let effectiveLabel = options.label;
    if (isConsentLabelArm && options.conditions.consentMode === "accept-all") {
      effectiveLabel =
        loadOutcome !== "ok"
          ? `Consent: Accept All requested (${formatLoadOutcomeV3(loadOutcome)})`
          : consent.interaction.clicked
            ? "Consent: Accept All clicked"
            : "Consent: Accept All requested (no accept control clicked)";
    } else if (isConsentLabelArm && options.conditions.consentMode === "reject-all") {
      effectiveLabel =
        loadOutcome !== "ok"
          ? `Consent: Reject All requested (${formatLoadOutcomeV3(loadOutcome)})`
          : consent.interaction.clicked
            ? "Consent: Reject All clicked"
            : "Consent: Reject All requested (no reject control clicked)";
    }

    return {
      arm: {
        armId: options.armId,
        label: effectiveLabel,
        conditions: options.conditions,
        finalUrl,
        httpStatus,
        loadOutcome,
        durationMs: Math.max(0, Date.now() - startedAt),
        phases,
        probes,
        network,
        websockets,
        serviceWorkers,
        cookies: collected.cookies,
        storage: collected.storage,
        beacons,
        cnameCloaks: cnameOutcome.cloaks,
        fingerprinting,
        keystrokes,
        consent,
        policy,
        summary
      },
      sentinelsUsed
    };
  } finally {
    cancelPendingNewContext = null;
    if (deadlineTimer) clearTimeout(deadlineTimer);
    options.signal?.removeEventListener("abort", onAbort);
    options.armDeadlineSignal?.removeEventListener("abort", onDeadlineSignal);
    try {
      if (workerRealmSession) workerRealmSession.close();
      if (serviceWorkerNetworkObserver) serviceWorkerNetworkObserver.close();
      if (collector) await collector.detach();
    } finally {
      await closeContext();
    }
  }
}

class WorkerNetworkCaptureInstallerV3 implements WorkerRealmInstaller {
  readonly workerKinds = ["dedicated"] as const;
  private readonly collector: CdpSessionCollectorV3;
  private readonly capturedSessions = new Set<string>();
  private readonly liveCapturedSessions = new Set<string>();
  private readonly failedSessions = new Set<string>();
  private channelLostWithLiveWorker = false;
  private cacheDisableFailed = false;

  constructor(collector: CdpSessionCollectorV3) {
    this.collector = collector;
  }

  async install(worker: AttachedWorker, channel: DevtoolsChannel): Promise<void> {
    if (worker.kind !== "dedicated") return;
    if (!worker.waitingForDebugger) {
      this.failedSessions.add(worker.sessionId);
      return;
    }
    try {
      await channel.send(
        "Network.enable",
        { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS },
        worker.sessionId
      );
      await channel
        .send("Network.setCacheDisabled", { cacheDisabled: true }, worker.sessionId)
        .catch(() => {
          this.cacheDisableFailed = true;
        });
      if (worker.released) {
        this.failedSessions.add(worker.sessionId);
        return;
      }
      this.capturedSessions.add(worker.sessionId);
      if (!worker.detached) this.liveCapturedSessions.add(worker.sessionId);
    } catch {
      this.failedSessions.add(worker.sessionId);
    }
  }

  concluded(worker: AttachedWorker): void {
    if (worker.kind !== "dedicated") return;
    if (!this.capturedSessions.has(worker.sessionId) && !worker.detachedWhilePaused) {
      this.failedSessions.add(worker.sessionId);
    }
  }

  onEvent(event: DevtoolsEvent): void {
    if (event.method === "Target.detachedFromTarget") {
      const sid = typeof event.params.sessionId === "string" ? event.params.sessionId : "";
      if (sid) this.liveCapturedSessions.delete(sid);
      return;
    }
    if (!event.sessionId || !this.capturedSessions.has(event.sessionId)) return;
    if (!event.method.startsWith("Network.")) return;
    this.collector.handleWorkerNetworkEvent(event.sessionId, "dedicated", event.method, event.params);
  }

  onChannelClosed(): void {
    if (this.liveCapturedSessions.size > 0) {
      this.channelLostWithLiveWorker = true;
    }
  }

  hasCacheDisableFailure(): boolean {
    return this.cacheDisableFailed;
  }

  hasUnobservedWorkerTraffic(counts: {
    dedicatedWitnessCount: number;
    sharedWorkerCount: number;
    serviceWorkerCount: number;
  }): boolean {
    if (counts.sharedWorkerCount > 0 || counts.serviceWorkerCount > 0) return true;
    if (this.failedSessions.size > 0 || this.channelLostWithLiveWorker) return true;
    return this.capturedSessions.size < counts.dedicatedWitnessCount;
  }
}

/**
 * Lightweight browser-level DevTools observer scoped strictly to one arm's
 * `browserContextId` that attaches to `service_worker` targets, enables
 * `Network.enable`, and routes actual outbound Service Worker fetches to
 * `collector.handleWorkerNetworkEvent(..., "service", ...)` so forwarded
 * requests report their real upstream recipient and payload instead of
 * trusting page-level `fromServiceWorker: true` guesses.
 */
class ServiceWorkerNetworkObserverV3 {
  private readonly channel: DevtoolsChannel;
  private readonly browserContextId: string;
  private readonly collector: CdpSessionCollectorV3;
  private readonly attachedTargetIds = new Set<string>();
  private readonly sessionIds = new Set<string>();
  private closed = false;
  private cacheDisableFailed = false;

  constructor(channel: DevtoolsChannel, browserContextId: string, collector: CdpSessionCollectorV3) {
    this.channel = channel;
    this.browserContextId = browserContextId;
    this.collector = collector;
    this.channel.onEvent((event) => {
      this.onEvent(event);
    });
    this.channel.onClose(() => {
      this.closed = true;
      this.sessionIds.clear();
    });
  }

  async start(): Promise<void> {
    await this.channel.send("Target.setDiscoverTargets", {
      discover: true,
      filter: [{ type: "service_worker" }]
    });
  }

  private onEvent(event: DevtoolsEvent): void {
    if (this.closed) return;
    if (event.method === "Target.targetCreated" || event.method === "Target.targetInfoChanged") {
      const info = event.params.targetInfo as Record<string, unknown> | undefined;
      if (
        info?.type === "service_worker" &&
        info?.browserContextId === this.browserContextId &&
        typeof info?.targetId === "string" &&
        info.targetId.length > 0 &&
        !this.attachedTargetIds.has(info.targetId)
      ) {
        this.attachedTargetIds.add(info.targetId);
        void this.attachToServiceWorker(info.targetId);
      }
      return;
    }
    if (event.method === "Target.detachedFromTarget") {
      const sid = typeof event.params.sessionId === "string" ? event.params.sessionId : "";
      if (sid) this.sessionIds.delete(sid);
      return;
    }
    if (event.sessionId && this.sessionIds.has(event.sessionId) && event.method.startsWith("Network.")) {
      this.collector.handleWorkerNetworkEvent(event.sessionId, "service", event.method, event.params);
    }
  }

  private async attachToServiceWorker(targetId: string): Promise<void> {
    if (this.closed) return;
    try {
      const attached = await this.channel.send("Target.attachToTarget", {
        targetId,
        flatten: true
      });
      const sessionId = typeof attached.sessionId === "string" ? attached.sessionId : "";
      if (!sessionId || this.closed) return;
      this.sessionIds.add(sessionId);
      const [, cacheRes] = await Promise.allSettled([
        this.channel.send("Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }, sessionId),
        this.channel.send("Network.setCacheDisabled", { cacheDisabled: true }, sessionId)
      ]);
      if (cacheRes.status === "rejected") {
        this.cacheDisableFailed = true;
      }
    } catch {
      // Service worker may have stopped before attach; fail-closed partial coverage still applies.
    }
  }

  hasCacheDisableFailure(): boolean {
    return this.cacheDisableFailed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.sessionIds.clear();
    this.channel.close();
  }
}

async function establishWorkerRealmSessionV3(
  context: BrowserContext,
  page: Page,
  devtoolsPort: number,
  installers: readonly WorkerRealmInstaller[],
  collector: CdpSessionCollectorV3
): Promise<{
  session: DedicatedWorkerAttachSession;
  serviceWorkerObserver: ServiceWorkerNetworkObserverV3 | null;
}> {
  const targetSession = await context.newCDPSession(page);
  let pageTargetId: string;
  let browserContextId: string;
  try {
    const info = (await targetSession.send("Target.getTargetInfo")) as {
      targetInfo?: { targetId?: unknown; browserContextId?: unknown };
    };
    const targetId = info.targetInfo?.targetId;
    const contextId = info.targetInfo?.browserContextId;
    if (typeof targetId !== "string" || targetId.length === 0) {
      throw new Error("Measured page target id was unavailable.");
    }
    if (typeof contextId !== "string" || contextId.length === 0) {
      throw new Error("Measured page browser context id was unavailable.");
    }
    pageTargetId = targetId;
    browserContextId = contextId;
  } finally {
    await targetSession.detach().catch(() => {});
  }
  const wsUrl = await devtoolsBrowserWebSocketUrl(devtoolsPort);
  const channel = await openDevtoolsBrowserChannel(wsUrl);
  const session = new DedicatedWorkerAttachSession(channel, installers);
  let serviceWorkerObserver: ServiceWorkerNetworkObserverV3 | null = null;
  try {
    await session.watchSharedWorkers(browserContextId);
    await session.attachToPage(pageTargetId);
    try {
      const swChannel = await openDevtoolsBrowserChannel(wsUrl);
      const observer = new ServiceWorkerNetworkObserverV3(swChannel, browserContextId, collector);
      await observer.start();
      serviceWorkerObserver = observer;
    } catch {
      serviceWorkerObserver = null;
    }
    return { session, serviceWorkerObserver };
  } catch (error) {
    session.close();
    throw error;
  }
}

// --- In-page phase helpers --------------------------------------------------

async function runBoundedScroll(page: Page, dwellMs: number): Promise<boolean> {
  const timeoutMs = 5_000;
  const expiresAt = performance.now() + timeoutMs;
  // A timeout cannot cancel an in-page loop. Issue each step from the scanner
  // only after the last pause has finished. The handle fixes the height and
  // belongs to the original document, so a navigation invalidates it.
  const scroll = async () => {
    const step = await page.evaluateHandle((deadline) => {
      const docHeight = Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0);
      return async (frac: number) => {
        // The renderer may have been busy when the scanner sent this command.
        if (Date.now() >= deadline) return false;
        window.scrollTo(0, Math.round(docHeight * frac));
        await new Promise((r) => setTimeout(r, 200));
        return true;
      };
    }, Date.now() + timeoutMs);
    try {
      const steps = [0.35, 0.7, 1.0];
      for (const frac of steps) {
        if (performance.now() >= expiresAt) return false;
        const completed = await step.evaluate((run, fraction) => run(fraction), frac);
        if (!completed) return false;
      }
      return performance.now() < expiresAt;
    } finally {
      await step.dispose().catch(() => {});
    }
  };
  const completed = await withEvalTimeout(scroll(), timeoutMs, false);
  await sleep(Math.min(dwellMs, 1_500));
  return completed;
}

async function runConsentPhaseInPage(
  page: Page,
  mode: ConsentSummaryV3["mode"],
  sampleClickClockMs: () => Promise<number | null>
): Promise<ConsentSummaryV3> {
  const result = emptyConsentSummaryV3(mode);
  const rules = CMP_RULES_V3.map((r) => ({
    cmp: r.cmp,
    accept: [...r.accept],
    reject: [...r.reject],
    settings: [...r.settings],
    secondLayerReject: [...r.secondLayerReject],
    requiresExplicitRejectLabel: Boolean(r.requiresExplicitRejectLabel)
  }));

  // Inspect main frame first, then accessible CMP iframes (e.g. Sourcepoint, TrustArc)
  // and open Shadow DOM roots (e.g. Usercentrics).
  const candidateFrames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame()).slice(0, 8)];
  let activeFrame = page.mainFrame();
  let inspect: {
    metrics: BannerInspectionMetricsV3;
    clicked: boolean;
    layer: 1 | 2 | null;
    selector?: string;
    matchedText?: string;
    needsSecondLayer: boolean;
    secondLayerSelectors: string[];
    requiresExplicitRejectLabel: boolean;
  } | null = null;
  let layer1ClickedAtMs: number | undefined;

  for (const frame of candidateFrames) {
    const fUrl = frame.url();
    if (frame !== page.mainFrame() && !fUrl.startsWith("http://") && !fUrl.startsWith("https://")) continue;
    const candidate = await withEvalTimeout(
      frame.evaluate(
        (arg: {
          rules: {
            cmp: string;
            accept: string[];
            reject: string[];
            settings: string[];
            secondLayerReject: string[];
            requiresExplicitRejectLabel: boolean;
          }[];
          mode: string;
        }) => {
          const roots: Array<Document | ShadowRoot> = [document];
          const ucRoot = document.querySelector("#usercentrics-root");
          if (ucRoot && ucRoot.shadowRoot) roots.push(ucRoot.shadowRoot);
          for (const host of Array.from(document.querySelectorAll("[id*='consent' i], [id*='cookie' i], [id*='cmp' i]")).slice(0, 12)) {
            if (host.shadowRoot && !roots.includes(host.shadowRoot)) roots.push(host.shadowRoot);
          }

          const queryAllRoots = (selector: string): Element[] => {
            const found: Element[] = [];
            for (const root of roots) {
              try {
                found.push(...Array.from(root.querySelectorAll(selector)));
              } catch {}
            }
            return found;
          };

          const isVisible = (el: Element | null): el is HTMLElement => {
            if (!el || !(el instanceof HTMLElement)) return false;
            const rect = el.getBoundingClientRect();
            if (rect.width < 10 || rect.height < 10) return false;
            const style = window.getComputedStyle(el);
            return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
          };

          const buttonLabel = (el: HTMLElement): string =>
            (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();

          const NON_REJECT_LABEL_RE =
            /^(more options|options|settings|manage|manage options|manage preferences|manage cookies|customize|preferences|save|save\s*&\s*exit|save and exit|save preferences|save settings|save choices|confirm|confirm my choices|confirm choices|accept|accept all|agree|allow all)$/i;
          const REJECT_LABEL_RE =
            /^(reject all|decline all|deny all|refuse all|reject|decline|disagree|disagree to all|reject non-essential|necessary only|essential only)$/i;
          const SETTINGS_LABEL_RE = /(more options|options|settings|manage|customize|preferences)/i;

          const findFirst = (selectors: string[]): { el: HTMLElement; selector: string; text: string } | null => {
            for (const sel of selectors) {
              for (const el of queryAllRoots(sel)) {
                if (isVisible(el)) return { el, selector: sel, text: buttonLabel(el) };
              }
            }
            return null;
          };

          let cmp: string | null = null;
          let acceptMatch: { el: HTMLElement; selector?: string; text?: string } | null = null;
          // rejectMatch is what the banner offers (detection); rejectClickMatch is
          // what the scanner may click, which some rules gate on an explicit label.
          let rejectMatch: { el: HTMLElement; selector?: string; text?: string } | null = null;
          let rejectClickMatch: { el: HTMLElement; selector?: string; text?: string } | null = null;
          let settingsMatch: { el: HTMLElement; selector?: string; text?: string } | null = null;
          let matchedRule: (typeof arg.rules)[number] | null = null;

          for (const rule of arg.rules) {
            const a = findFirst(rule.accept);
            const s = findFirst(rule.settings);
            let anyRejectSelectorVisible = false;
            let visibleRejectMatches = 0;
            let detectedReject: { el: HTMLElement; selector: string; text: string } | null = null;
            let clickableReject: { el: HTMLElement; selector: string; text: string } | null = null;
            let settingsFromReject: { el: HTMLElement; selector: string; text: string } | null = null;
            for (const sel of rule.reject) {
              for (const el of queryAllRoots(sel)) {
                if (!isVisible(el)) continue;
                anyRejectSelectorVisible = true;
                visibleRejectMatches += 1;
                const text = buttonLabel(el);
                if (text && NON_REJECT_LABEL_RE.test(text)) {
                  if (!settingsFromReject && SETTINGS_LABEL_RE.test(text)) {
                    settingsFromReject = { el, selector: sel, text };
                  }
                  continue;
                }
                const hasRejectLabel = Boolean(text && REJECT_LABEL_RE.test(text));
                if (visibleRejectMatches > 1 && !hasRejectLabel) continue;
                if (!detectedReject) detectedReject = { el, selector: sel, text };
                if (rule.requiresExplicitRejectLabel && !hasRejectLabel) continue;
                clickableReject = { el, selector: sel, text };
                break;
              }
              if (clickableReject) break;
            }
            if (a || anyRejectSelectorVisible || s) {
              cmp = rule.cmp;
              matchedRule = rule;
              if (a) acceptMatch = a;
              if (detectedReject) rejectMatch = detectedReject;
              if (clickableReject) rejectClickMatch = clickableReject;
              if (s) settingsMatch = s;
              else if (settingsFromReject) settingsMatch = settingsFromReject;
              break;
            }
          }

          // Generic fallback across visible buttons inside consent-like containers
          if (!acceptMatch && !rejectMatch) {
            const ACCEPT_RE = /^(accept all|accept cookies|allow all|agree|i agree|got it|accept|yes, i'm happy|i'm ok with that)$/i;
            const REJECT_RE = /^(reject all|decline all|deny all|refuse all|reject|decline|disagree|necessary only|essential only)$/i;
            const SETTINGS_RE = /^(cookie settings|manage preferences|manage cookies|manage my cookies|more options|customize|preferences|options|settings)$/i;
            const buttons = queryAllRoots("button, a[role='button'], input[type='button']").slice(0, 200);
            for (const btn of buttons) {
              if (!isVisible(btn)) continue;
              const text = buttonLabel(btn);
              if (!text || text.length > 48) continue;
              const container =
                btn.closest("[id*='cookie' i], [class*='cookie' i], [id*='consent' i], [class*='consent' i], [id*='sp_message' i], [role='dialog']") ??
                (window.top !== window ? document.body : null);
              const contextText = (container?.textContent || "").slice(0, 600);
              if (!contextText || !/cookie|consent|privacy/i.test(contextText)) continue;
              if (!acceptMatch && ACCEPT_RE.test(text)) acceptMatch = { el: btn, text };
              else if (!rejectMatch && REJECT_RE.test(text)) {
                rejectMatch = { el: btn, text };
                rejectClickMatch = rejectMatch;
              }
              else if (!settingsMatch && SETTINGS_RE.test(text)) settingsMatch = { el: btn, text };
            }
          }

          const detected = Boolean(matchedRule || acceptMatch || rejectMatch || settingsMatch);

          let clicked = false;
          let layer: 1 | 2 | null = null;
          let selector: string | undefined;
          let matchedText: string | undefined;
          let needsSecondLayer = false;

          if (arg.mode === "accept-all" && acceptMatch) {
            acceptMatch.el.click();
            clicked = true;
            layer = 1;
            selector = acceptMatch.selector;
            matchedText = acceptMatch.text;
          } else if (arg.mode === "reject-all") {
            if (rejectClickMatch) {
              rejectClickMatch.el.click();
              clicked = true;
              layer = 1;
              selector = rejectClickMatch.selector;
              matchedText = rejectClickMatch.text;
            } else if (settingsMatch) {
              settingsMatch.el.click();
              needsSecondLayer = true;
            }
          }

          const metrics: BannerInspectionMetricsV3 = {
            detected,
            cmp,
            hasFirstLayerAccept: Boolean(acceptMatch),
            hasFirstLayerReject: Boolean(rejectMatch),
            hasSettingsEntry: Boolean(settingsMatch)
          };

          return {
            metrics,
            clicked,
            layer,
            selector,
            matchedText,
            needsSecondLayer,
            secondLayerSelectors: matchedRule?.secondLayerReject ?? [],
            requiresExplicitRejectLabel: Boolean(matchedRule?.requiresExplicitRejectLabel)
          };
        },
        { rules, mode }
      ),
      4_000,
      null
    ).catch(() => null);

    if (candidate?.clicked) {
      layer1ClickedAtMs = (await sampleClickClockMs()) ?? undefined;
    }
    if (candidate?.metrics.detected) {
      inspect = candidate;
      activeFrame = frame;
      break;
    }
    if (!inspect && candidate) {
      inspect = candidate;
      activeFrame = frame;
    }
  }

  if (!inspect) return result;

  let secondLayerRejectFound = false;
  let finalClicked = inspect.clicked;
  let clickedAtMs = layer1ClickedAtMs;
  let finalLayer: 1 | 2 | null = inspect.layer;
  let finalSelector = inspect.selector;
  let finalMatchedText = inspect.matchedText;
  if (inspect.needsSecondLayer && mode === "reject-all") {
    await sleep(500);
    const second = await withEvalTimeout(
      activeFrame.evaluate((arg: { selectors: string[]; requiresExplicitRejectLabel: boolean }) => {
        const roots: Array<Document | ShadowRoot> = [document];
        const ucRoot = document.querySelector("#usercentrics-root");
        if (ucRoot && ucRoot.shadowRoot) roots.push(ucRoot.shadowRoot);
        const queryAllRoots = (selector: string): Element[] => {
          const found: Element[] = [];
          for (const root of roots) {
            try {
              found.push(...Array.from(root.querySelectorAll(selector)));
            } catch {}
          }
          return found;
        };
        const isVisible = (el: Element | null): el is HTMLElement => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 10 && r.height >= 10 && window.getComputedStyle(el).display !== "none";
        };
        const buttonLabel = (el: HTMLElement): string =>
          (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        const NON_REJECT_LABEL_RE =
          /^(more options|options|settings|manage|manage options|manage preferences|manage cookies|customize|preferences|save|save\s*&\s*exit|save and exit|save preferences|save settings|save choices|confirm|confirm my choices|confirm choices|accept|accept all|agree|allow all)$/i;
        const EXPLICIT_REJECT =
          /^(reject all|refuse all|decline all|deny all|disagree|disagree to all|reject non-essential|necessary only|essential only)$/i;
        let visibleSecondLayerMatches = 0;
        for (const sel of arg.selectors) {
          for (const el of queryAllRoots(sel)) {
            if (!isVisible(el)) continue;
            visibleSecondLayerMatches += 1;
            const text = buttonLabel(el);
            if (text && NON_REJECT_LABEL_RE.test(text)) continue;
            if ((arg.requiresExplicitRejectLabel || visibleSecondLayerMatches > 1) && (!text || !EXPLICIT_REJECT.test(text))) continue;
            el.click();
            return {
              clicked: true,
              selector: sel as string | undefined,
              matchedText: (text || undefined) as string | undefined
            };
          }
        }
        for (const btn of queryAllRoots("button").slice(0, 150)) {
          if (!isVisible(btn)) continue;
          const text = buttonLabel(btn);
          if (EXPLICIT_REJECT.test(text)) {
            btn.click();
            return {
              clicked: true,
              selector: undefined as string | undefined,
              matchedText: text as string | undefined
            };
          }
        }
        return {
          clicked: false,
          selector: undefined as string | undefined,
          matchedText: undefined as string | undefined
        };
      }, { selectors: inspect.secondLayerSelectors, requiresExplicitRejectLabel: inspect.requiresExplicitRejectLabel }),
      4_000,
      { clicked: false, selector: undefined, matchedText: undefined }
    ).catch(() => ({ clicked: false, selector: undefined, matchedText: undefined }));

    if (second.clicked) {
      secondLayerRejectFound = true;
      finalClicked = true;
      clickedAtMs = (await sampleClickClockMs()) ?? undefined;
      finalLayer = 2;
      finalSelector = second.selector;
      finalMatchedText = second.matchedText;
    }
  }

  result.banner = buildConsentBannerFactsV3(inspect.metrics, {
    ...(inspect.needsSecondLayer && mode === "reject-all" ? { secondLayerRejectFound } : {})
  });
  result.interaction = {
    attempted: mode !== "observe",
    clicked: finalClicked,
    layer: finalLayer,
    ...(clickedAtMs !== undefined ? { clickedAtMs } : {}),
    ...(finalSelector ? { selector: finalSelector } : {}),
    ...(finalMatchedText ? { matchedText: finalMatchedText } : {}),
    ...(activeFrame !== page.mainFrame() && activeFrame.url() ? { frameUrl: activeFrame.url() } : {})
  };
  return result;
}

async function collectPolicyLinkCandidates(page: Page): Promise<PolicyLinkCandidateV3[]> {
  const out: PolicyLinkCandidateV3[] = [];
  for (const frame of page.frames()) {
    const isIframe = frame !== page.mainFrame();
    try {
      const links = await withEvalTimeout(
        frame.evaluate(() => {
          const res: { href: string; text: string }[] = [];
          for (const a of Array.from(document.querySelectorAll("a[href]")).slice(0, 400)) {
            const anchor = a as HTMLAnchorElement;
            const text = (anchor.innerText || anchor.getAttribute("aria-label") || "").trim().slice(0, 120);
            if (anchor.href) res.push({ href: anchor.href, text });
          }
          return res;
        }),
        4_000,
        []
      );
      for (const l of links) out.push({ ...l, fromIframe: isIframe });
    } catch {
      // Skip inaccessible frame
    }
  }
  return out;
}

async function fetchPolicyTextShared(
  context: BrowserContext,
  url: string,
  sharedCaches?: SharedArmCachesV3
): Promise<{ text: string; truncated: boolean; language: string | null } | null> {
  const load = async () => {
    const policyPage = await context.newPage();
    try {
      const resp = await policyPage.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });
      if (!resp || resp.status() >= 400) return null;
      return await withEvalTimeout(
        policyPage.evaluate(() => {
          const fullText = document.body?.innerText || "";
          return {
            text: fullText.slice(0, 250_000),
            truncated: fullText.length > 250_000,
            language:
              typeof document.documentElement?.lang === "string"
                ? document.documentElement.lang.trim().slice(0, 32) || null
                : null
          };
        }),
        4_000,
        null
      );
    } catch {
      return null;
    } finally {
      await policyPage.close().catch(() => {});
    }
  };

  if (!sharedCaches) return load();
  const cached = sharedCaches.policyByUrl.get(url);
  if (cached) return cached;
  const promise = load();
  sharedCaches.policyByUrl.set(url, promise);
  return promise;
}

function wrapSharedCnameResolver(
  resolver: CnameResolverFnV3 | undefined,
  sharedCaches?: SharedArmCachesV3
): CnameResolverFnV3 | undefined {
  if (!sharedCaches) return resolver;
  return (host: string) => {
    const key = host.toLowerCase();
    const existing = sharedCaches.cnameByHost.get(key);
    if (existing) return existing;
    const promise = (resolver ?? defaultResolveCnameChainV3)(key);
    sharedCaches.cnameByHost.set(key, promise);
    return promise;
  };
}

function withEvalTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

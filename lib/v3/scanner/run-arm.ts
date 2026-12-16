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

import type { Browser, BrowserContext, Frame, Page } from "playwright";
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
  SCANNER_CLEANUP_TIMEOUT_MS,
  runScannerCleanupWithinDeadline,
  withScannerOperationDeadline
} from "../../scanner-resource-lifecycle";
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
  type CnameResolverFnV3
} from "../probes/cname-probe";
import {
  CMP_RULES_V3,
  buildConsentBannerFactsV3,
  detectCmpFromDomainsAndCookies,
  emptyConsentSummaryV3,
  evaluateConsentVerificationV3,
  prepareConsentControlsInPage,
  readAllConsentApisInPage
} from "../probes/consent-probe";
import {
  buildFingerprintInitScriptV3,
  combineFingerprintDetectionsV3,
  type ReferenceDetectionRealmsV3
} from "../probes/fingerprint-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectFrameKeystrokeLeaksV3,
  typeCanaryInDocument,
  type InPageTypingResultV3
} from "../probes/keystroke-probe";
import {
  analyzePolicyTextV3,
  isPolicyDestinationV3,
  selectPrivacyPolicyUrlV3,
  type PolicyLinkCandidateV3
} from "../probes/policy-probe";
import {
  formatLoadOutcomeV3,
  type ArmConditionsV3,
  type ComparisonAxisV3,
  type ConsentSummaryV3,
  type GpcPageReadbackReasonV3,
  type PolicySummaryV3,
  type ProbeCoverageV3,
  type ScanArmV3,
  type ScanDeviceV3,
  type ScanPhaseRecordV3,
  type ScrollTimeoutPointV3
} from "../schema";
import { V3_ARM_DEADLINE_MS } from "./arm-deadline";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS, releaseCdpSessionV3, type StorageReadCoverageV3 } from "./cdp-session";
import { buildArmSummaryV3, extractThirdPartyRedirectHopsV3 } from "./summary";
import { waitForScanOperationV3 } from "./wait-for-operation";

type AdblockEngineArg = Parameters<typeof checkAdblockDetailed>[0];

type PolicyPageV3 = {
  url: string;
  title: string;
  headings: string[];
  text: string;
  truncated: boolean;
  language: string | null;
};

export type SharedArmCachesV3 = {
  cnameByHost: Map<string, Promise<{ chain: string[]; terminated: boolean }>>;
  policyByUrl: Map<string, Promise<PolicyPageV3 | null>>;
};

export type RunArmOptionsV3 = {
  armId: string;
  label: string;
  axis?: ComparisonAxisV3;
  targetUrl: string;
  conditions: ArmConditionsV3;
  browser: Browser;
  /** Only the owner of a shared browser may retire it after a failed close. */
  onContextCloseFailure?: () => void;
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

type PageSignal = boolean | GpcPageReadbackReasonV3;

/** Start one GPC read. A busy renderer may answer while we are already
 * waiting for the title or text. Freeze the result before any interaction. */
export async function readPassivePageV3(
  page: Pick<Page, "evaluate" | "title">,
  enabled: boolean,
  isActive: () => boolean
): Promise<{ signal: PageSignal | null; pageTitle: string; pageTextRead: { available: boolean; value: string } }> {
  let signal: PageSignal = "read-timeout";
  const pending = page.evaluate((requested): PageSignal => {
    try {
      if (!("globalPrivacyControl" in navigator)) return requested ? "missing-property" : false;
      const value = navigator.globalPrivacyControl;
      return typeof value === "boolean" ? value : "non-boolean";
    } catch {
      return "property-error";
    }
  }, enabled).then(
    value => { signal = value ?? "evaluation-failed"; },
    () => { signal = "evaluation-failed"; }
  );
  await withEvalTimeout(pending, 1_000, undefined);
  const unavailable = { available: false, value: "" };
  if (!isActive()) return { signal: null, pageTitle: "", pageTextRead: unavailable };
  const pageTitle = await withEvalTimeout(page.title().catch(() => ""), 2_000, "");
  if (!isActive()) return { signal: null, pageTitle, pageTextRead: unavailable };

  // If the visit ends during the text read, retain only what was already
  // known at the title cutoff. Closing a context can settle pending calls.
  const signalAtTitle = signal;
  const pageTextRead = await withEvalTimeout(
    page.evaluate(() => {
      const text = (document.body?.innerText || document.documentElement?.innerText || "").slice(0, 16_000);
      return { available: true, value: text };
    }).catch(() => unavailable),
    3_000,
    unavailable
  );
  return { signal: isActive() ? signal : signalAtTitle, pageTitle, pageTextRead };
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
  const stopped = new AbortController();
  const drainLimit = Promise.withResolvers<never>();
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let drained = false;
  const scanDeadlineAtMs = options.signal ? options.scanDeadlineAtMs : undefined;
  const armDeadlineAtMs = Math.min(Date.now() + armDeadlineMs, scanDeadlineAtMs ?? Infinity);
  const assertNotAborted = () => {
    if (drained) throw stopped.signal.reason;
    if (options.signal?.aborted) {
      throw new Error("Scan arm aborted by caller");
    }
  };
  // The abort listener starts cleanup and the finalizer joins that same
  // close. Never let a lost browser reply hold a scan slot indefinitely.
  let contextClose: Promise<void> | undefined;
  const contextClosing = Promise.withResolvers<null>();
  const disposeContext = (owned: BrowserContext) => withScannerOperationDeadline(
    () => owned.close(),
    { label: "Chromium context close", timeoutMs: SCANNER_CLEANUP_TIMEOUT_MS }
  ).catch(() => options.onContextCloseFailure?.());
  const closeContext = () => {
    if (context && !contextClose) {
      contextClosing.resolve(null);
      contextClose = disposeContext(context);
    }
    return contextClose;
  };
  const stop = (reason: Error) => {
    if (stopped.signal.aborted) return;
    stopped.abort(reason);
    void closeContext();
    // Give an interrupted measurement time to return its partial evidence.
    // Some Playwright operations never settle, even after context closure.
    drainTimer = setTimeout(() => {
      drained = true;
      drainLimit.reject(reason);
    }, SCANNER_CLEANUP_TIMEOUT_MS);
  };
  const onAbort = () => stop(new Error("Scan arm aborted by caller"));
  const onDeadlineSignal = () => {
    deadlineExceeded = true;
    stop(new Error("Scan arm deadline exceeded"));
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
  let pageSignal: PageSignal | null = null;
  let loadOutcome: ScanArmV3["loadOutcome"] = "ok";

  const buildSetupTimeoutResult = (): RunArmResultV3 => {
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

  const runVisit = async (): Promise<RunArmResultV3> => {
    assertNotAborted();
    if (deadlineExceeded) {
      return buildSetupTimeoutResult();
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
    const createdContext = await waitForScanOperationV3(contextPromise, stopped.signal, disposeContext);
    context = createdContext;
    // Cancellation may have run between resolving the handoff and this
    // continuation, when the abort listener could not yet see the context.
    assertNotAborted();
    if (deadlineExceeded) return buildSetupTimeoutResult();

    // A shutdown can interrupt any setup step or the handoff to the next.
    const waitForSetup = async (start: () => Promise<unknown>) => {
      stopped.signal.throwIfAborted();
      await Promise.race([start(), contextClosing.promise]);
      stopped.signal.throwIfAborted();
    };
    // Install the shared reference fingerprint observer first, then the v3
    // stack-attribution and v3-only probe wrapper outside it (plus GPC when enabled).
    await waitForSetup(() => createdContext.addInitScript(fingerprintObserverInitScript, firstPartyReg));
    await waitForSetup(() => createdContext.addInitScript(buildFingerprintInitScriptV3("main")));
    if (options.conditions.gpcEnabled) {
      await waitForSetup(() => createdContext.addInitScript(() => {
        try {
          Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
            get: () => true,
            configurable: true
          });
        } catch {}
      }));
    }

    // Playwright can leave newPage pending even after the context has closed.
    // Stop waiting when teardown starts. The context owns any late page and
    // the finalizer still waits for the original close to finish.
    const openPage = async () => {
      assertNotAborted();
      if (deadlineExceeded) return null;
      const created = await Promise.race([createdContext.newPage(), contextClosing.promise]);
      assertNotAborted();
      return deadlineExceeded ? null : created;
    };
    const page = await openPage();
    if (!page) return buildSetupTimeoutResult();
    stopped.signal.throwIfAborted();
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
          collector,
          stopped.signal
        );
        workerRealmSession = established.session;
        serviceWorkerNetworkObserver = established.serviceWorkerObserver;
      } catch {
        workerRealmSession = null;
        serviceWorkerNetworkObserver = null;
      }
    }

    stopped.signal.throwIfAborted();
    const cdpAttached = await collector.attach(stopped.signal);
    stopped.signal.throwIfAborted();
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
      await waitForSetup(() => createdContext.route("**/*", async (route) => {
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
      }));
    }

    // Align party classification with the browser after redirects and later
    // document changes. The URL is redacted with the rest of the report.
    const recordDestination = () => {
      finalUrl = page.url() || finalUrl;
      if (!URL.canParse(finalUrl)) return;
      const { protocol, hostname } = new URL(finalUrl);
      if ((protocol === "http:" || protocol === "https:") && hostname && hostname !== firstPartyHost) {
        firstPartyHost = hostname.toLowerCase();
        firstPartyReg = partyKey(firstPartyHost).toLowerCase();
        collector!.updateFirstPartyHost(firstPartyHost);
      }
    };

    // --- Phase 1: Passive load ---
    stopped.signal.throwIfAborted();
    const passiveStart = Date.now() - startedAt;
    collector.setPhase("passive-load");
    try {
      const response = await page.goto(options.targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: navTimeoutMs
      });
      assertNotAborted();
      httpStatus = response?.status() ?? null;
      recordDestination();
      if (httpStatus !== null && httpStatus >= 400) {
        loadOutcome = "http-error";
      }
      await page.waitForLoadState("networkidle", { timeout: Math.min(4_000, passiveDwellMs) }).catch(() => {});
      await sleep(Math.min(passiveDwellMs, 1_500), stopped.signal);
      assertNotAborted();
      await collector.snapshotPhaseState(() => !options.signal?.aborted && !deadlineExceeded);

      // Classify block pages / challenge interstitials using the shared reference classifier.
      let passivePhaseReason: string | undefined;
      if (!deadlineExceeded) {
        const { signal, pageTitle, pageTextRead } = await readPassivePageV3(
          page,
          options.conditions.gpcEnabled,
          () => !deadlineExceeded && !options.signal?.aborted && Date.now() < armDeadlineAtMs
        );
        pageSignal = signal;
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
        } else if (subjectState === PAGE_SUBJECT_UNVERIFIED_STATE && loadOutcome === "ok" && !deadlineExceeded) {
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
      let reason: string | undefined;
      try {
        const outcome = await runConsentPhaseInPage(page, options.conditions.consentMode, () => collector!.nowCdpTimestampMs(), stopped.signal);
        consent = outcome.consent;
        reason = outcome.reason;
        if (consent.interaction.clicked) {
          await sleep(1_200, stopped.signal);
          if (!stopped.signal.aborted) await collector.snapshotPhaseState();
        }
      } catch {
        assertNotAborted();
        reason ??= "consent-probe-error";
      }
      if (deadlineExceeded) reason = "arm-deadline-exceeded";
      if (reason) probes.consent = { status: "partial", reason };
      phases.push({
        name: "consent-choice",
        startedAtMs: consentStart,
        endedAtMs: Date.now() - startedAt,
        status: reason ? "partial" : "completed",
        ...(reason ? { reason } : {})
      });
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
      let scrollTimeoutAt: ScrollTimeoutPointV3 | undefined;
      try {
        ({ reason, scrollTimeoutAt } = await runBoundedScroll(page, scrollDwellMs, collector, stopped.signal));
        if (!stopped.signal.aborted) await collector.snapshotPhaseState();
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
        ...(reason === "scroll-timeout" && scrollTimeoutAt ? { scrollTimeoutAt } : {}),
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
          if (fieldsTyped >= 6 || stopped.signal.aborted) break;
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
          await sleep(inputDwellMs, stopped.signal);
          if (!stopped.signal.aborted) {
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
    if (collector.topLevelDocumentCount()) recordDestination();
    const collected = await collector.collectStorageCookiesAndTelemetry(stopped.signal);
    assertNotAborted();
    const emptyApis = {
      tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
      gpp: { present: false, applicableSections: [], gppStringPresent: false },
      usp: { present: false, uspString: null }
    };
    const consentApis =
      loadOutcome === "ok" && !deadlineExceeded
        ? await withEvalTimeout(page.evaluate(readAllConsentApisInPage, 1_200), 4_000, emptyApis).catch(() => emptyApis)
        : emptyApis;
    assertNotAborted();

    // Bind the reported destination to the end of the visit's network window.
    // A reload can preserve both the URL and Playwright's main Frame object.
    // A second committed document breaks the link to the first navigation
    // header, even if the page reading itself completed immediately.
    const documents = collector.topLevelDocumentCount();
    if (documents) recordDestination();
    if (documents !== null && documents > 1) {
      httpStatus = collector.topLevelDocumentStatus();
      if (httpStatus !== null && httpStatus >= 400 && loadOutcome === "ok") loadOutcome = "http-error";
    }

    const captured = collector.snapshotNetworkEvidence(finalUrl, fieldsTyped > 0);
    const { network, omittedRequests, websockets, omittedWs, serviceWorkers } = captured;
    const dedicatedWorkersObserved = Math.max(
      dedicatedWorkerWitness.count(),
      captured.dedicatedWorkersObserved
    );
    const sharedWorkersObserved =
      (workerRealmSession?.discoveredSharedWorkerCount() ?? 0) + captured.sharedWorkersObserved;
    const workerChannelUnavailable = !workerRealmSession || workerRealmSession.isChannelLost();
    const hasUnobservedWorkers = workerNetworkInstaller.hasUnobservedWorkerTraffic({
      dedicatedWitnessCount: dedicatedWorkersObserved,
      sharedWorkerCount: sharedWorkersObserved,
      serviceWorkerCount: captured.serviceWorkersObserved
    });
    const cacheDisableFailed =
      captured.cacheDisableFailed ||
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
    const beacons = summarizeBeaconEventsV3(captured.beaconInputs);
    if (probes.beacons.status === "complete" && captured.incompleteBeaconPayload) {
      probes.beacons = { status: "partial", reason: "payload-inspection-incomplete" };
    }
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
    assertNotAborted();
    const refFp =
      resolvedWorkerReadout === null
        ? null
        : await withEvalTimeout(
            collectFingerprintObservationsWithCoverage(page.frames(), resolvedWorkerReadout).catch(() => null),
            5_000,
            null
          );
    assertNotAborted();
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
      assertNotAborted();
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
          assertNotAborted();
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

    // Even at the deadline, identify unresolved hosts without starting DNS.
    assertNotAborted();
    const cnameOutcome = await runCnameProbeV3(network, firstPartyHost, {
      registrableDomain: partyKey,
      deadlineAtMs: deadlineExceeded ? 0 : armDeadlineAtMs,
      resolveCnameChain: wrapSharedCnameResolver(options.resolveCnameChain, options.sharedCaches, stopped.signal),
      shieldsMatchHost: (targetHost) =>
        checkAdblockDetailed(options.adblockEngine, `https://${targetHost}/`, finalUrl, "script", "GET")
          .shouldBlockAggressive
    });
    assertNotAborted();
    const missingCnames = cnameOutcome.omittedCandidateCount + cnameOutcome.failedLookups;
    if (probes.cname.status !== "unavailable" && (cnameOutcome.timedOut || missingCnames > 0)) {
      probes.cname = {
        status: "partial",
        reason: cnameOutcome.timedOut
          ? "arm-deadline-exceeded"
          : cnameOutcome.failedLookups > 0 ? "dns-lookup-failures" : "host-cap-reached",
        ...(missingCnames > 0 ? { omittedCount: missingCnames } : {})
      };
    } else if (!options.adblockEngine && probes.cname.status === "complete") {
      probes.cname = { status: "partial", reason: "adblock-engine-unavailable" };
    }

    // Typing test transmission detection across HTTP URL/body/gzip/beacon + WebSocket frames + CNAME cloaks
    const { omittedActiveInputWs, omittedRedirectHops } = captured;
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
      return detectFrameKeystrokeLeaksV3(
        typedFrames.map(tf => ({ encodings: buildSentinelEncodingsV3(tf.canary), typedFrameOrigin: tf.origin })),
        captured.keystrokeCandidates,
        {
          cloakTargetByHost: cnameOutcome.cloakTargetByHost,
          unresolvedCnameHosts: cnameOutcome.unresolvedHosts,
          onUnresolvedCname: () => {
            if (probes.keystrokes.status === "complete") {
              probes.keystrokes = { status: "partial", reason: "typing-cname-unresolved" };
            }
          },
          onUnconfirmedDispatch: () => {
            if (probes.keystrokes.status === "complete") {
              probes.keystrokes = { status: "partial", reason: "typing-dispatch-unconfirmed" };
            }
          },
          onIncompleteActivePayload: () => {
            if (probes.keystrokes.status === "complete") {
              probes.keystrokes = { status: "partial", reason: "payload-inspection-incomplete" };
            }
          }
        }
      );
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
        const { selected, reason } = await findPolicyLinkV3(page, firstPartyReg, stopped.signal);
        stopped.signal.throwIfAborted();
        if (selected) {
          const fetched = await waitForScanOperationV3(
            fetchPolicyTextShared(openPage, selected.url, options.sharedCaches, stopped.signal),
            stopped.signal
          );
          if (fetched && !isPolicyDestinationV3(selected.url, fetched, firstPartyReg, partyKey)) {
            probes.policy = deadlineExceeded
              ? { status: "partial", reason: "arm-deadline-exceeded" }
              : { status: "unavailable", reason: "policy-destination-unverified" };
          } else if (fetched) {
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
              url: fetched.url,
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
            : { status: "unavailable", reason };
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
    // Fingerprint collection and policy discovery can still read the main
    // frame after network capture ends. Invalidate a mixed visit without
    // relabeling the frozen requests with a later document's destination.
    const atCompletion = collector.topLevelDocumentCount();
    if ((documents ?? 0) > 1 || (atCompletion ?? 0) > 1) {
      pageSignal = "document-changed";
    } else if ((documents !== 1 || atCompletion !== 1) && pageSignal !== null) {
      pageSignal = "document-unverified";
    }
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
      countingUnit: "request-or-frame" as const,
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
        gpcPageReadback: typeof pageSignal === "boolean" ? pageSignal : null,
        ...(typeof pageSignal === "string" ? { gpcPageReadbackReason: pageSignal } : {}),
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
  };

  const cleanup = async () => {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (drainTimer) clearTimeout(drainTimer);
    options.signal?.removeEventListener("abort", onAbort);
    options.armDeadlineSignal?.removeEventListener("abort", onDeadlineSignal);
    await Promise.all([
      runScannerCleanupWithinDeadline([
        { label: "Worker session close", run: () => workerRealmSession?.close() },
        { label: "Service worker observer close", run: () => serviceWorkerNetworkObserver?.close() },
        { label: "CDP collector detach", run: () => collector?.detach() }
      ]),
      closeContext()
    ]);
  };
  try {
    return await Promise.race([runVisit(), drainLimit.promise]);
  } catch (error) {
    if (deadlineExceeded && !options.signal?.aborted && error === stopped.signal.reason) {
      return buildSetupTimeoutResult();
    }
    throw error;
  } finally {
    await cleanup();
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
      if (!this.closed && cacheRes.status === "rejected") {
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

export async function establishWorkerRealmSessionV3(
  context: BrowserContext,
  page: Page,
  devtoolsPort: number,
  installers: readonly WorkerRealmInstaller[],
  collector: CdpSessionCollectorV3,
  signal?: AbortSignal
): Promise<{
  session: DedicatedWorkerAttachSession;
  serviceWorkerObserver: ServiceWorkerNetworkObserverV3 | null;
}> {
  signal?.throwIfAborted();
  const targetSession = await waitForScanOperationV3(context.newCDPSession(page), signal, releaseCdpSessionV3);
  let pageTargetId: string;
  let browserContextId: string;
  try {
    signal?.throwIfAborted();
    const info = (await waitForScanOperationV3(targetSession.send("Target.getTargetInfo"), signal)) as {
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
    void releaseCdpSessionV3(targetSession);
  }
  signal?.throwIfAborted();
  const wsUrl = await waitForScanOperationV3(devtoolsBrowserWebSocketUrl(devtoolsPort, undefined, signal), signal);
  const openChannel = () => {
    signal?.throwIfAborted();
    return waitForScanOperationV3(openDevtoolsBrowserChannel(wsUrl, { signal }), signal, channel => channel.close());
  };
  const channel = await openChannel();
  const session = new DedicatedWorkerAttachSession(channel, installers);
  let serviceWorkerObserver: ServiceWorkerNetworkObserverV3 | null = null;
  try {
    signal?.throwIfAborted();
    await waitForScanOperationV3(session.watchSharedWorkers(browserContextId), signal);
    signal?.throwIfAborted();
    await waitForScanOperationV3(session.attachToPage(pageTargetId), signal);
    try {
      const swChannel = await openChannel();
      serviceWorkerObserver = new ServiceWorkerNetworkObserverV3(swChannel, browserContextId, collector);
      signal?.throwIfAborted();
      await waitForScanOperationV3(serviceWorkerObserver.start(), signal);
      signal?.throwIfAborted();
    } catch {
      // Discovery is optional. Its socket is already open if the command
      // fails, and the caller cannot close an observer it never receives.
      serviceWorkerObserver?.close();
      serviceWorkerObserver = null;
      signal?.throwIfAborted();
    }
    return { session, serviceWorkerObserver };
  } catch (error) {
    session.close();
    throw error;
  }
}

// --- In-page phase helpers --------------------------------------------------

export async function runBoundedScroll(
  page: Page,
  dwellMs: number,
  collector: Pick<CdpSessionCollectorV3, "readScrollMetrics">,
  signal?: AbortSignal
): Promise<Pick<ScanPhaseRecordV3, "reason" | "scrollTimeoutAt">> {
  let pending: ScrollTimeoutPointV3 = "height";
  const timeoutMs = 5_000;
  const expiresAt = performance.now() + timeoutMs;
  const initial = collector.readScrollMetrics();
  // A timeout cannot cancel an in-page loop. Issue each step from the scanner
  // only after the last pause has finished. The handle fixes the height and
  // belongs to the original document, so a navigation invalidates it.
  const scroll = async () => {
    const step = await page.evaluateHandle((deadline) => {
      const docHeight = Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0);
      return (frac: number) => {
        // The renderer may have been busy when the scanner sent this command.
        const now = Date.now();
        if (!Number.isFinite(now) || now >= deadline) return false;
        window.scrollTo(0, Math.round(docHeight * frac));
        return true;
      };
    }, Date.now() + timeoutMs);
    try {
      await initial;
      const steps = [0.35, 0.7, 1.0];
      for (const frac of steps) {
        if (signal?.aborted || performance.now() >= expiresAt) return false;
        const percent = frac === 0.35 ? 35 : frac === 0.7 ? 70 : 100;
        pending = `step-${percent}`;
        const completed = await step.evaluate((run, fraction) => run(fraction), frac);
        if (!completed || performance.now() >= expiresAt) return false;
        pending = `pause-${percent}`;
        // Start the pause after the renderer acknowledges the scroll. A page
        // can replace or throttle its timers, including during lazy loading.
        await sleep(200, signal);
      }
      // The next step checks the original document after each of the first
      // two pauses. Require that same round trip after the last pause too.
      if (signal?.aborted || performance.now() >= expiresAt) return false;
      pending = "final-ack";
      const acknowledged = await step.evaluate(() => true);
      return acknowledged && performance.now() < expiresAt;
    } finally {
      // Releasing a remote reference can stall after the last acknowledgement.
      // The browser context also owns the handle and closes at the end of the visit.
      void step.dispose().catch(() => {});
    }
  };
  const completed = await withEvalTimeout(scroll(), timeoutMs, false);
  // Keep the verdict and its evidence together even if a late browser reply arrives during the dwell.
  const timedOutAt = completed ? undefined : pending;
  await sleep(Math.min(dwellMs, 1_500), signal);
  signal?.throwIfAborted();
  if (timedOutAt) return { reason: "scroll-timeout", scrollTimeoutAt: timedOutAt };

  // A page can replace scrollTo with a no-op. Check the original endpoint
  // independently after the dwell, without chasing newly loaded content.
  const before = await initial;
  const after = await collector.readScrollMetrics();
  if (before && after && before.viewport === after.viewport) {
    const depth = before.height - before.viewport;
    const reached = depth <= 0
      ? after.height <= after.viewport
      : after.top > before.top && after.top >= Math.floor(depth);
    if (reached) return {};
  }
  return { reason: "scroll-depth-unverified" };
}

// A hit inside a frame is insufficient when the frame is hidden or covered
// in its parent. Use the same point all the way out to the top document.
async function consentPointExposed(frame: Frame, point: { x: number; y: number }): Promise<boolean> {
  while (frame.parentFrame()) {
    const parent = frame.parentFrame();
    if (!parent) return false;
    const owner = await frame.frameElement();
    try {
      const next = await owner.evaluate((el, pt) => {
        if (!(el instanceof HTMLElement) ||
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          el.closest("[inert], [hidden], [aria-hidden='true' i], [aria-disabled='true' i]")) return null;
        const rect = el.getBoundingClientRect();
        if (Math.abs(rect.width - el.offsetWidth) > 1 || Math.abs(rect.height - el.offsetHeight) > 1) return null;
        const x = rect.left + el.clientLeft + pt.x;
        const y = rect.top + el.clientTop + pt.y;
        return document.elementFromPoint(x, y) === el ? { x, y } : null;
      }, point);
      if (!next) return false;
      point = next;
    } finally {
      await owner.dispose().catch(() => {});
    }
    frame = parent;
  }
  return !frame.isDetached();
}

type ConsentPhaseResultV3 = {
  consent: ConsentSummaryV3;
  reason?: "consent-probe-error" | "consent-probe-timeout" | "consent-frame-limit";
};

export async function runConsentPhaseInPage(
  page: Pick<Page, "mainFrame" | "frames">,
  mode: ConsentSummaryV3["mode"],
  sampleClickClockMs: () => Promise<number | null>,
  signal?: AbortSignal
): Promise<ConsentPhaseResultV3> {
  const consent = emptyConsentSummaryV3(mode);
  const result: ConsentPhaseResultV3 = { consent };

  // False, null and an empty list can all be successful observations. Keep
  // failures separate so a later read cannot turn them into a clean absence.
  async function read<T>(pending: Promise<T>, ms: number): Promise<T | undefined> {
    try {
      const value = await withEvalTimeout<T | undefined>(pending, ms, undefined);
      if (value !== undefined) return value;
      result.reason ??= "consent-probe-timeout";
    } catch {
      result.reason ??= "consent-probe-error";
    }
  }

  const main = page.mainFrame();
  const children = page.frames().filter((frame) => frame !== main);
  const eligible = (frame: Frame) => /^https?:\/\//.test(frame.url());
  const frameLimit = 8;
  const candidateFrames = [main, ...children.slice(0, frameLimit)];
  for (const frame of candidateFrames) {
    signal?.throwIfAborted();
    if (frame !== main && !eligible(frame)) continue;
    const pending = frame.evaluateHandle(prepareConsentControlsInPage, { rules: CMP_RULES_V3, mode });
    const probe = await read(pending, 4_000);
    if (!probe) {
      // A handle can still arrive after the timeout.
      void pending.then((late) => late.dispose()).catch(() => {});
      continue;
    }
    try {
      signal?.throwIfAborted();
      const metrics = await read(probe.evaluate((p) => p.metrics), 1_000);
      if (!metrics?.detected) continue;
      signal?.throwIfAborted();
      if (frame.parentFrame()) {
        // An iframe can have internally visible controls even when a top-level
        // overlay hides it. Apply the same test to observations and actions.
        const points = await read(probe.evaluate((p) => p.controlPoints()), 1_000);
        if (!points) continue;
        signal?.throwIfAborted();
        const visible = await Promise.all(points.map((pt) =>
          pt ? read(consentPointExposed(frame, pt), 1_000) : false));
        if (!visible.some(Boolean)) continue;
        [metrics.hasFirstLayerAccept, metrics.hasFirstLayerReject, metrics.hasSettingsEntry] = visible.map(Boolean);
      }
      consent.banner = buildConsentBannerFactsV3(metrics);
      if (mode === "observe") return result;

      // Keep the observed banner even if the action fails. An uncertain click
      // must never be retried on a different frame.
      for (const layer of [1, 2] as const) {
        signal?.throwIfAborted();
        const action = await read(probe.evaluate((p, second) => p.select(second), layer === 2), 2_000);
        if (action === undefined) break;
        signal?.throwIfAborted();
        const exposed = action ? await read(consentPointExposed(frame, action.point), 1_000) : false;
        if (exposed === undefined) break;
        if (layer === 2) consent.banner.secondLayerRejectDetected = exposed;
        if (!action || !exposed) break;
        signal?.throwIfAborted();
        const witnessed = await read(probe.evaluate((p, pt) => p.activate(pt), action.point), 1_000);
        if (!witnessed) break;
        if (action.settings) {
          await sleep(500, signal);
          continue;
        }
        signal?.throwIfAborted();
        const clickedAtMs = await sampleClickClockMs();
        consent.interaction = {
          attempted: true, clicked: true, layer,
          ...(clickedAtMs !== null ? { clickedAtMs } : {}),
          ...(action.selector ? { selector: action.selector } : {}),
          matchedText: action.label,
          ...(frame !== main && frame.url() ? { frameUrl: frame.url() } : {})
        };
        break;
      }
      return result;
    } finally {
      void probe.dispose().catch(() => {});
    }
  }
  if (children.slice(frameLimit).some(eligible)) {
    result.reason ??= "consent-frame-limit";
  }
  return result;
}

export async function findPolicyLinkV3(page: Pick<Page, "frames" | "mainFrame">, firstPartyReg: string, signal?: AbortSignal) {
  const candidates: PolicyLinkCandidateV3[] = [];
  let failure: "policy-link-timeout" | "policy-probe-error" | undefined;
  for (const frame of page.frames()) {
    signal?.throwIfAborted();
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
        null
      );
      if (links === null) {
        failure = "policy-link-timeout";
        continue;
      }
      for (const link of links) candidates.push({ ...link, fromIframe: isIframe });
    } catch {
      failure ??= "policy-probe-error";
    }
  }
  // A readable frame can still provide the policy. Only a finished search
  // can support a negative result when no candidate qualifies.
  const selected = selectPrivacyPolicyUrlV3(candidates, firstPartyReg, partyKey);
  return selected
    ? { selected, reason: null } as const
    : { selected: null, reason: failure ?? "no-policy-link-found" } as const;
}

async function fetchPolicyTextShared(
  openPage: () => Promise<Page | null>,
  url: string,
  sharedCaches: SharedArmCachesV3 | undefined,
  signal: AbortSignal
): Promise<PolicyPageV3 | null> {
  const load = async () => {
    const policyPage = await openPage();
    if (!policyPage) return null;
    try {
      signal.throwIfAborted();
      const resp = await policyPage.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });
      signal.throwIfAborted();
      if (!resp?.ok()) return null;
      return await withEvalTimeout(
        policyPage.evaluate(() => {
          // Read the URL and document together, including client-side navigation.
          const fullText = document.body?.innerText || "";
          return {
            url: location.href,
            title: document.title.slice(0, 256),
            headings: Array.from(document.querySelectorAll("h1")).slice(0, 8).map((h) => h.innerText.slice(0, 256)),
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
      // The context owns the page if this close never answers.
      void policyPage.close().catch(() => {});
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
  sharedCaches: SharedArmCachesV3 | undefined,
  signal: AbortSignal
): CnameResolverFnV3 {
  return (host: string) => {
    signal.throwIfAborted();
    const key = host.toLowerCase();
    let promise = sharedCaches?.cnameByHost.get(key);
    if (!promise) {
      promise = (resolver ?? defaultResolveCnameChainV3)(key);
      sharedCaches?.cnameByHost.set(key, promise);
    }
    return waitForScanOperationV3(promise, signal);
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

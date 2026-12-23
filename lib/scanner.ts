import { TYPING_ATTEMPT_RECORDED, TYPING_ATTEMPT_OMITTED } from "./keystroke-disclosure-warning";
import { readFrameBatch, watchFrameLoss } from "./frame-reads";
import {
  type Browser,
  chromium,
  devices,
  type BrowserContext,
  type BrowserContextOptions,
  type CDPSession,
  type Frame,
  type Page,
  type Request,
  type Response
} from "playwright";
import { randomBytes } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { Client, type Dispatcher, ProxyAgent, request as requestThroughProxy } from "undici";
import { findTrackerMatch } from "./tracker-catalog";
import { initiatorObservationFromCdpParams, RequestInitiatorIndex } from "./request-initiator";
import { ConnectionInspectionRecorder } from "./connection-inspection";
import {
  abortableSleep,
  parseScrollState,
  routeListFacts,
  runScrollCheck,
  SCROLL_CHECK_REQUEST_ALLOWANCE,
  SCROLL_CHECK_TIMING,
  ScrollCheckRecorder,
  type ScrollCheckBoundary,
  type ScrollCheckTiming
} from "./scroll-check";
import { ScrollCheckStackRecorder } from "./scroll-check-stacks";
import { adblockListMeta, getAdblockEngine, mapRequestType } from "./adblock-engine";
import type {
  CookieRecord,
  FingerprintDetectionSummary,
  FingerprintEventSummary,
  KeystrokeExfiltrationDetectionSummary,
  PrivacyPolicySummary,
  ScanRequestPayload,
  ScanResult,
  StorageRecord
} from "./types";
import {
  buildKeystrokeExfiltrationDetection,
  createSentinel,
  findSentinelLeaks,
  sentinelEncodings,
  type CapturedRequest,
  type SentinelEncoding
} from "./keystroke-exfiltration";
import {
  consentClickArgs,
  consentInteractionWarning,
  consentShadowRootCaptureArgs,
  consentVisibilityArgs,
  findAndClickConsentControl,
  findVisibleConsentControl,
  installConsentShadowRootCapture,
  type ConsentClickOutcome,
  type ConsentChoice,
  type ConsentInteractionSummary,
  type ConsentProbeFailure
} from "./consent-interaction";
import { CONSENT_RESPONSE_FAILED_WARNING, CONSENT_INTERACTION_LEFT_SUBJECT_WARNING } from "./consent-subject-loss-warning";
import { CONSENT_RELOAD_FAILED_WARNING, ACTIVE_PROBE_SUBJECT_WARNING, CONSENT_RELOAD_SUBJECT_WARNING } from "./active-probe-subject-warnings";
import {
  CONSENT_RELOAD_DISCLOSURE,
  consentVerificationEnabled,
  registeredOneTrustChoice,
  ONETRUST_COOKIE_METHOD,
  readTcfApiState,
  TCF_API_METHOD,
  TCF_READ_TIMEOUT_MS,
  tcfObservedState,
  type TcfApiReadOutcome
} from "./consent-verification";
import { inspectPixelRequest, summarizePixelEvents, type PixelEventInput } from "./pixel-events";
import {
  buildPrivacyPolicySummary,
  MAX_POLICY_TEXT_CHARS,
  POLICY_SHELL_SUSPECT_MAX_CHARS,
  isAllowedPrivacyPolicyUrl,
  offersPrivacyPolicyLink,
  pickPrivacyPolicyLink,
  privacyPolicyDocumentQualifies,
  privacyPolicyPageIsHub,
  type PolicyLinkCandidate
} from "./privacy-policy";
import {
  isTrackingEntity,
  isTrackingTrackerMatch,
  trackerEntitySummaries
} from "./report-insights";
import { isThirdParty, partyKey } from "./domain-utils";
import {
  resolveCnameCloaks,
  type CnameChainResolution,
  type CnameChainResolver,
  type CnameCloakResolution
} from "./cname-uncloaking";
import type { NetworkRequestRecord, TrackerMatch } from "./types";
import { promises as dnsPromises } from "node:dns";
import { PublicScanError } from "./public-errors";
import type { ScanFailureCause } from "./scan-failure-causes";
import {
  assertPublicHttpUrl,
  normalizeUrl,
  PUBLIC_URL_DNS_TIMEOUT_MS
} from "./url-safety";
import { safeParseUrl } from "./report-url";
import { buildScanConditions, buildScanResult } from "./scan-result-builder";
import { MeasurementKernel, deriveCookieMutations, deriveStorageMutations } from "./measurement-kernel";
import {
  collectFingerprintObservationsWithCoverage,
  joinDocumentObservations,
  fingerprintObserverInitScript,
  type FingerprintObservationCollection,
  type FingerprintObservations
} from "./fingerprint-observer";
import { extractPolicyTextFromPdf, MAX_POLICY_PDF_BYTES, MAX_POLICY_PDF_PARSE_MS } from "./policy-pdf";
import {
  MAX_RECORDED_PROXY_BLOCKS,
  startPublicScanProxy,
  type BlockedProxyTarget,
  type PublicScanProxyDiagnostics,
  type ResolvePublicHost
} from "./public-scan-proxy";
import { browserProcessEnvironment } from "./browser-process-env";
import { chromiumSandboxEnabled } from "./chromium-sandbox";
import {
  aggregateByteBudgetWarning,
  AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING,
  collectBoundedPageContentText,
  collectBoundedPageHeadings,
  collectBoundedPageTitle,
  CNAME_CANDIDATES_OMITTED_WARNING,
  CNAME_LOOKUP_FAILED_WARNING,
  collectStorageEntriesWithCoverage,
  CONSENT_BANNER_CHECK_INCOMPLETE_WARNING,
  FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING,
  FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING,
  FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING,
  fingerprintSharedWorkersEndedAtOnceWarning,
  INVALID_UPSTREAM_RESPONSE_WARNING,
  KEYSTROKE_PROBE_INCOMPLETE_WARNING,
  KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING,
  KEYSTROKE_PROBE_PAGE_LEFT_WARNING,
  KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING,
  KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING,
  MAX_RECORDED_REQUEST_URL_CHARS,
  PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING,
  PIXEL_DECODE_CAPTURE_LOSS_WARNING,
  POLICY_LINK_SEARCH_INCOMPLETE_WARNING,
  STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING,
  UNSETTLED_ROUTED_REQUEST_WARNING,
  ScanNetworkRecorder,
  ScanRequestBudget,
  type ScanRequestBudgetDiagnostics,
  scanAbortError,
  scanTimeoutMs,
  ScanWarningCollector,
  verifyRoutedHttpRequest,
  withDeadlineDisposing,
  withScanDeadline
} from "./scan-runtime";
import {
  runScannerCleanupWithinDeadline,
  SCANNER_OPERATION_TIMEOUT_MS,
  withScannerOperationDeadline
} from "./scanner-resource-lifecycle";
import {
  callBoundedElementCollector,
  callBoundedPageCollector,
  callBoundedScrollCollector,
  createBoundedPageCollectorKey,
  installBoundedPageCollector
} from "./bounded-page-collector";
import type {
  ConsentObservationFactsR2
} from "./scan-result-v2-r2-builder";
import type {
  BannerTransitionR2,
  GpcVerificationFactsR2
} from "./scan-report-v2-r2";
import {
  investigationSeamReadings,
  openInvestigationSeam,
  type InvestigationSeam,
  type OpenInvestigationSeam
} from "./investigation-seam";
import {
  attachScrollCheckEvidence,
  createNodeScanMeasurementEnvelope,
  type ConsentBannerObserveCalibrationFact,
  type NodeScanMeasurement,
  type NodeScanMeasurementEnvelope
} from "./node-scan-measurement";
import { MAX_SCAN_DURATION_MS } from "./scan-deadlines";
import { scannerEgressLabel, scannerEgressRegion } from "./scanner-egress";
import {
  classifyPageSubject,
  PAGE_SUBJECT_CAPTURE_LOSS_DETAIL,
  PAGE_SUBJECT_UNVERIFIED_STATE,
  PAGE_SUBJECT_UNVERIFIED_WARNING,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_STATE,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING
} from "./bot-wall-classifier";
import {
  createGpcWorkerInjectionSession,
  GPC_WORKER_CAPTURE_LOSS_WARNING,
  gpcWorkerCaptureLossCount,
  installGlobalPrivacyControlWithWorkerRegistration,
  type GpcWorkerInjectionCheckpoint
} from "./gpc-injection";
import {
  DedicatedWorkerAttachSession,
  DedicatedWorkerWitness,
  devtoolsBrowserWebSocketUrl,
  openDevtoolsBrowserChannel,
  type WorkerRealmInstaller
} from "./devtools-worker-channel";
import { GpcWorkerRealmInstaller, type GpcWorkerVerificationDiagnostics } from "./gpc-worker-verification";
import { SharedWorkerAttacher, type SharedWorkerVisitChannel } from "./shared-worker-attacher";
import { FINGERPRINT_SHARED_WORKER_ENDED_DETAIL } from "./shared-worker-ended-at-once";
import {
  FingerprintWorkerRealmInstaller,
  WORKER_REALM_READOUT_SETTLE_MS,
  type SharedWorkerFingerprintInstallDiagnostics,
  type WorkerFingerprintInstallDiagnostics
} from "./worker-fingerprint-realm";

export { scannerEgressLabel, scannerEgressRegion } from "./scanner-egress";
export { MAX_RECORDED_REQUESTS, NON_HTTP_WARNING_EXAMPLE_LIMIT, ScanRequestBudget, ScanWarningCollector } from "./scan-runtime";

type RouteFrameLike = {
  parentFrame(): RouteFrameLike | null;
  url(): string;
};
type RouteWorkerLike = {
  url(): string;
};
type RoutedRequestLike = {
  frame(): RouteFrameLike;
  isNavigationRequest(): boolean;
  method?(): string;
  resourceType(): string;
  serviceWorker?(): RouteWorkerLike | null;
  url(): string;
};
type RoutePageLike = {
  mainFrame(): RouteFrameLike;
};
type RouteAdblockEngine = {
  checkWithMethod(url: string, sourceUrl: string, requestType: string, method: string): boolean;
};

export type ScanRouteDecision = {
  action: "abort" | "continue";
  blockedByShields: boolean;
  /** Route-time classifier result, reused when the public request record is built. */
  shieldsMatched?: boolean;
};

/**
 * Shields verification facts for the passive load, frozen at ONE boundary.
 *
 * The three counters must stay commensurable, because the r2 evaluator refuses
 * any run where `requestsActuallyBlocked <= requestsMatched <= requestsEvaluated`
 * does not hold, and a refused run is not a degraded report but a failed scan.
 *
 * `boundaryCounters` are the route-time totals snapshotted the instant the
 * passive load settled. A classification arm cannot use its `requestsMatched`
 * directly because matched requests are removed there, so it recounts from the
 * retained per-request flags; that recount must be restricted to the SAME
 * boundary, since a straggler can still be recorded into the passive phase
 * after the snapshot and would otherwise be matched against a frozen
 * denominator that never saw it. The recount covers only requests that were
 * both recorded and classified at that instant: a request is recorded before
 * its route classifies it, so one recorded but not yet classified is a
 * straggler too. That set is a subset of the requests counted in the boundary
 * `requestsMatched`, so recount <= requestsMatched <= requestsEvaluated holds
 * by construction.
 */
export function freezePassiveShieldsFacts(input: {
  boundaryCounters: { requestsEvaluated: number; requestsMatched: number; requestsActuallyBlocked: number };
  retainedRequests: readonly { id: number; phaseId: number; blockedByShields?: boolean | undefined }[];
  passivePhaseId: number;
  boundaryClassifiedRequestIds: ReadonlySet<number>;
  blockingEnabled: boolean;
}): { requestsEvaluated: number; requestsMatched: number; requestsActuallyBlocked: number } {
  const retainedPassiveMatches = input.retainedRequests.filter(
    (request) =>
      request.phaseId === input.passivePhaseId &&
      request.blockedByShields === true &&
      input.boundaryClassifiedRequestIds.has(request.id)
  ).length;
  return {
    requestsEvaluated: input.boundaryCounters.requestsEvaluated,
    requestsMatched: input.blockingEnabled ? input.boundaryCounters.requestsMatched : retainedPassiveMatches,
    requestsActuallyBlocked: input.boundaryCounters.requestsActuallyBlocked
  };
}

export function fingerprintFrameCoverageStatus(
  coverage: Pick<FingerprintObservationCollection, "attemptedFrames" | "readableFrames">
): "complete" | "failed" | "partial" {
  if (coverage.attemptedFrames <= 0 || coverage.readableFrames <= 0) return "failed";
  return coverage.readableFrames === coverage.attemptedFrames ? "complete" : "partial";
}

/**
 * Worker realms whose fingerprint evidence is incomplete: every dedicated or
 * shared worker realm that ran page code and could not be read in full, a
 * shared worker the attacher could not hold at its main script included
 * (lib/worker-fingerprint-realm.ts decides which is which). Shared workers
 * that ended at once are not among them; they are counted apart. Frame
 * coverage never counts them, so a worker-only loss leaves the detector
 * partial, never failed.
 */
export function fingerprintWorkerRealmLoss(
  coverage: Pick<FingerprintObservationCollection, "attemptedWorkerRealms" | "readableWorkerRealms">
): number {
  return Math.max(0, coverage.attemptedWorkerRealms - coverage.readableWorkerRealms);
}

/**
 * Observer realms whose fingerprint evidence is incomplete: every unreadable
 * frame, every readable frame that withheld a heuristic summary (bounded
 * listener attribution, or an overflowed canvas or font-measurement bound,
 * counted once per frame whatever the causes), and every unread worker realm.
 * All are the same `fingerprinting` capture loss under the one
 * `fingerprint-observer` detail. Only the unreadable frames lower frame
 * coverage, because a bounded frame still contributed its other detections
 * and event counts, and a worker is not a frame.
 */
export function fingerprintObserverLossRealms(
  coverage: Pick<
    FingerprintObservationCollection,
    | "attemptedFrames"
    | "readableFrames"
    | "summaryWithheldFrames"
    | "attemptedWorkerRealms"
    | "readableWorkerRealms"
  >
): number {
  return (
    Math.max(0, coverage.attemptedFrames - coverage.readableFrames) +
    coverage.summaryWithheldFrames +
    fingerprintWorkerRealmLoss(coverage)
  );
}

const DESKTOP_VIEWPORT = { width: 1440, height: 980 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const SCAN_TIMEZONE = "UTC";
const SCAN_LOCALE = "en-US";
const SCAN_COLOR_SCHEME = "light" as const;
const NAVIGATION_TIMEOUT_MS = 30_000;
const NETWORK_IDLE_TIMEOUT_MS = 8_000;
// Main-frame document responses kept for the subject's HTTP status. Only the
// newest can describe the frozen subject, so the oldest is dropped past this.
const MAX_PASSIVE_DOCUMENT_RESPONSES = 32;
/**
 * Backstop for draining in-flight worker handshakes at the evidence boundary.
 * Each worker's pause has its own shorter watchdog inside the worker realm
 * channel, so this bound is reached only when the DevTools transport stops
 * answering entirely; the unfinished handshakes are then already terminal
 * unverified states and the boundary proceeds with that disclosure.
 */
const GPC_WORKER_HANDSHAKE_SETTLE_BACKSTOP_MS = 4_000;
// Active keystroke-exfiltration probe: how many fields to type into, the minimum
// time budget needed to bother, and how long to watch for the sentinel leaving.
export const MAX_PROBE_FIELDS = 8;
export const MAX_PROBE_FIELD_CANDIDATES = 64;
export const MAX_PROBE_CAPTURED_REQUESTS = 1_000;
const KEYSTROKE_PROBE_MIN_BUDGET_MS = 4_000;
const KEYSTROKE_EXFIL_WAIT_MS = 2_500;
// Bound on each candidate lookup and each typing action inside the probe.
// Without one they inherit Playwright's 30 s default: a page that removes its
// fields the moment one is focused made the next lookup wait the full 30 s
// before throwing, two thirds of the scan budget on one await, on a scanner
// with two slots. The scan wall still ended the scan; it just did so after the
// slot had been spent.
export const KEYSTROKE_PROBE_STEP_TIMEOUT_MS = 3_000;
/**
 * Which requests the active input probe stops: the first hop of every
 * navigation, main frame or child frame, issued while it runs. The page route
 * aborts them and the probe's own capture skips them through this one rule, so
 * a request the scanner stopped is never retained as the test value leaving.
 * Playwright routes only a request's first URL, so a redirect hop of a
 * navigation that started earlier is never aborted and stays evidence.
 */
function isActiveProbeBlockedRequest(request: Pick<Request, "isNavigationRequest" | "redirectedFrom">): boolean {
  return request.isNavigationRequest() && request.redirectedFrom() === null;
}
const FILLABLE_FIELD_SELECTOR =
  "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=file]):not([type=range]):not([type=color]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), [contenteditable=true], [contenteditable='']";
// CNAME-uncloaking: how many first-party subdomains to resolve, the budget to
// bother, and the per-lookup / chain bounds so DNS can never stall the scan.
const MAX_CNAME_LOOKUPS = 10;
const CNAME_PROBE_MIN_BUDGET_MS = 3_000;
const CNAME_LOOKUP_TIMEOUT_MS = 1_500;
/**
 * CNAME lookups one chain may take before it counts as unfinished: the bound
 * the reviewer-side reference follows (resolveCnameChain's maxHops in
 * scripts/calibration-cname-reference-lib.mjs, which takes nothing from the
 * scanner), so one contract is not written twice with two bounds. A test pins
 * the two equal. dns-cname-chain@5 and earlier stopped at three.
 */
export const CNAME_MAX_HOPS = 10;
// Consent-choice click (accept-all / reject-all modes): budget needed to bother,
// a short retry window for banners that render late, and the settle wait that
// lets the post-choice tracker burst land in the request log before collection.
const CONSENT_CLICK_MIN_BUDGET_MS = 6_000;
const CONSENT_BANNER_RETRIES = 3;
const CONSENT_BANNER_RETRY_WAIT_MS = 800;
const CONSENT_SETTLE_WAIT_MS = 3_500;
const CONSENT_SETTLE_IDLE_TIMEOUT_MS = 3_000;
// Post-choice reload (kernel step 3, flag-gated): budget needed to bother, its
// own navigation timeout, and a short settle before the registered consent
// state is read back. Requests observed in the reload phase stay out of v1.
const CONSENT_RELOAD_MIN_BUDGET_MS = 8_000;
const CONSENT_RELOAD_NAV_TIMEOUT_MS = 10_000;
const CONSENT_RELOAD_SETTLE_IDLE_TIMEOUT_MS = 1_500;
const PROXY_TRAFFIC_BUDGET_WARNING =
  "The scan stopped opening additional proxy requests after reaching its connection and target safety budget.";
// Privacy-policy cross-check: budget needed for the extra page visit, its own
// navigation timeout, a wait for JS-rendered policies (CMP-hosted pages) to
// finish fetching and rendering, and hard caps on links considered,
// subresources loaded, and text analyzed.
const PRIVACY_POLICY_MIN_BUDGET_MS = 7_000;
const PRIVACY_POLICY_NAV_TIMEOUT_MS = 8_000;
const PRIVACY_POLICY_RENDER_WAIT_MS = 1_000;
/**
 * How long the policy read waits, beyond the render delay, for the page's
 * network to go quiet. A OneTrust notice fetches the policy over three
 * sequential requests and injects it about a second after DOMContentLoaded,
 * so the fixed render delay alone read the page shell on slower visits.
 */
const PRIVACY_POLICY_SETTLE_WAIT_MS = 4_000;
/** Requests whose responses can still change what the policy page says. */
const POLICY_RENDER_RESOURCE_TYPES: ReadonlySet<string> = new Set(["document", "script", "xhr", "fetch"]);

const MAX_POLICY_PDF_REDIRECTS = 5;
const MAX_POLICY_LINK_CANDIDATES = 12;
export const MAX_POLICY_LINKS_INSPECTED = 2_000;
export const MAX_POLICY_LINK_HREF_CHARS = MAX_RECORDED_REQUEST_URL_CHARS;
export const MAX_POLICY_LINK_TEXT_CHARS = 80;
/**
 * How much of a link's text is read to DECIDE whether it is a policy link, as
 * opposed to how much is stored as its label. Matching on the short display
 * budget meant one long link label anywhere on the page reported the whole
 * candidate collection as truncated.
 */
export const MAX_POLICY_LINK_MATCH_TEXT_CHARS = 512;
const MAX_POLICY_PAGE_REQUESTS = 150;
export { MAX_POLICY_TEXT_CHARS };
let sharedBrowser: Browser | null = null;
let browserLaunchPromise: Promise<Browser> | null = null;

type SharedBrowserState = {
  /**
   * Loopback DevTools port of this browser. Every arm opens a client against
   * it, the worker realm channel (lib/devtools-worker-channel.ts), which holds
   * each dedicated worker of the measured page paused before its first
   * statement while the arm's installers run. Every arm installs the
   * fingerprint observer (lib/worker-fingerprint-realm.ts); the GPC arm first
   * delivers and verifies the worker signal (lib/gpc-worker-verification.ts).
   * Reserved per launch because the port must be known before Chromium
   * starts; a lost bind race fails that one launch, which is not cached, and
   * the next scan reserves a fresh port.
   */
  readonly devtoolsPort: number;
  /**
   * This browser's one shared-worker attacher (lib/shared-worker-attacher.ts),
   * on its own thread with its own DevTools client: started by the first
   * visit that needs it, shared by every visit on the browser, which each
   * register their own context with it, and closed with the browser. A failed
   * or lost one is dropped, and the next visit starts another.
   */
  sharedWorkerAttacher: Promise<SharedWorkerAttacher | null> | null;
  /** Visits holding this browser, from getSharedBrowser to the end of their own cleanup. */
  leases: number;
  /** Out of the cache because it could not open a context (retireSharedBrowser). */
  retired: boolean;
  /** Its close was issued, which happens once. */
  closing: boolean;
};

/**
 * The state of every browser getSharedBrowser launched, per instance rather
 * than one module-wide value: a retired browser outlives the launch that
 * replaces it while a sibling visit finishes on it, and that visit must still
 * dial its own browser's DevTools port, not the new one's.
 */
const sharedBrowserStates = new WeakMap<Browser, SharedBrowserState>();

/**
 * Chromium flags every scan browser launches with. WebRTC must not carry
 * traffic the scan proxy never sees: ICE/STUN speaks UDP directly to arbitrary
 * hosts (loopback and RFC1918 included), bypassing the connect-time
 * public-address guard that every HTTP(S) request goes through.
 * disable_non_proxied_udp restricts direct UDP. A supported TCP relay can
 * still run through the proxy. A relay tunnel is not an HTTP observation.
 */
export const SCAN_CHROMIUM_LAUNCH_ARGS = ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] as const;

// The child-environment allowlist that keeps R2 credentials, Turnstile secrets
// and scan tokens out of the renderer moved to lib/browser-process-env.ts once
// the PDF renderer needed the same guarantee. Re-exported here so the scanner's
// existing callers and tests keep one import path.
export { browserProcessEnvironment };

export type ScanSiteOptions = {
  publicUrlAlreadyVerified?: boolean;
  shieldsBlockingEnabled?: boolean;
  /**
   * The published address an "Inspect this connection" visit asks about
   * (lib/connection-inspection.ts). A visit option only, never a recorded
   * condition: the visit, its methodology and its report are an ordinary
   * single scan's. With it set, the request attribution session's existing
   * handler also keeps, in memory, the synchronous stack script URLs of the
   * requests to that address; without it, nothing new is kept.
   */
  inspect?: string;
  /**
   * A "Check after scrolling" visit (lib/scroll-check.ts). A visit option
   * only, never a recorded condition. The ordinary single scan runs and
   * builds its whole result first; only then does the check settle, watch and
   * scroll the same page, and its evidence travels beside the envelope. With
   * it set, a hostnames-only recorder listens on the page's request events
   * from before navigation; without it, nothing attaches and nothing waits.
   */
  scrollCheck?: boolean;
  /** Shorten the check's fixed parameters, in scanner integration tests only. */
  scrollCheckTimingForTests?: ScrollCheckTiming;
  /** Change the check's own request allowance, in scanner integration tests only. */
  scrollCheckRequestAllowanceForTests?: number;
  /**
   * Once the check's window without input has run, make it throw, or make
   * its next page call never answer so its deadline ends it, in scanner
   * integration tests only.
   */
  scrollCheckFaultForTests?: "throw" | "hang";
  /**
   * Receive the visit's envelope the moment it is built, before an
   * after-scrolling check acts, in scanner integration tests only, so a test
   * can hold the ordinary result as it stood then against what the visit
   * returns. Production never supplies this hook.
   */
  onEnvelopeBuiltForTests?: (envelope: NodeScanMeasurementEnvelope) => void;
  /**
   * A private capture's connection into this visit: hooks the scanner calls
   * at fixed points, an init script, and two bounds of its own
   * (lib/investigation-seam.ts). Nothing public sets it: the scan API refuses
   * options that carry it, and a test refuses any other module that names it.
   * A visit that sets it is marked and is never published. Without it, the
   * visit runs the statements it always ran: every use below sits inside a
   * condition on its presence.
   */
  investigationSeam?: InvestigationSeam;
  /** Cooperatively stops the browser visit and closes its isolated context. */
  signal?: AbortSignal;
  /** Coarse, observed browser lifecycle stages; never a percentage or ETA. */
  onProgress?: (phase: "launching" | "navigating" | "collecting") => void;
  resolvePublicHost?: ResolvePublicHost;
  verifyPublicUrl?: (url: URL) => Promise<void>;
  /** Override CNAME-chain resolution (defaults to node:dns); injected in tests. */
  resolveCnameChain?: CnameChainResolver;
  /** Deterministic socket injection for scanner integration tests only. */
  connectProxyUpstreamForTests?: NonNullable<
    NonNullable<Parameters<typeof startPublicScanProxy>[0]>["connectUpstreamForTests"]
  >;
  /** Force the independent proxy transaction cap in scanner integration tests. */
  proxyTransactionLimitForTests?: NonNullable<
    NonNullable<Parameters<typeof startPublicScanProxy>[0]>["transactionLimit"]
  >;
  /** Force the proxy's distinct-host cap in scanner integration tests. */
  proxyUniqueTargetLimitForTests?: NonNullable<
    NonNullable<Parameters<typeof startPublicScanProxy>[0]>["uniqueTargetLimit"]
  >;
  /**
   * Start the scan with this many milliseconds of its budget already spent,
   * in scanner integration tests only, as a scanner whose setup was slow
   * would. Production always starts with the whole budget.
   */
  scanBudgetSpentMsForTests?: number;
  /**
   * Shorten only the non-mutating consent-visibility evaluation deadline in
   * scanner integration tests. Production always uses the absolute scan
   * deadline.
   */
  consentVisibilityProbeTimeoutMsForTests?: number;
  /**
   * Coordinate frame lifecycle immediately before consent evaluation in
   * scanner integration tests. Production never supplies this hook.
   */
  beforeConsentSubframeEvaluationForTests?: (frame: Frame) => Promise<void>;
  /**
   * Coordinate frame lifecycle immediately before each consent-visibility
   * evaluation of a subframe in scanner integration tests. Production never
   * supplies this hook.
   */
  beforeConsentVisibilitySubframeEvaluationForTests?: (frame: Frame) => Promise<void>;
  /**
   * Issue page work immediately before the passive Shields boundary is read in
   * scanner integration tests. Production never supplies this hook.
   */
  beforePassiveShieldsBoundaryForTests?: (page: Page) => Promise<void>;
  /**
   * Issue page work after the subject's state reads begin and before the last
   * of them, in scanner integration tests, so a navigation lands inside the
   * reads rather than before them. Production never supplies this hook.
   */
  duringSubjectStateReadsForTests?: (page: Page) => Promise<void>;
  /**
   * Receive the measured page's worker realm channel once it is established,
   * in every arm, so scanner integration tests can read its attaches and drop
   * the DevTools channel mid-scan. Production never supplies this hook.
   */
  onWorkerRealmChannelEstablishedForTests?: (established: EstablishedWorkerRealmChannelForTests) => void;
  /**
   * Fail the worker realm channel's establish before it opens anything, in
   * scanner integration tests, so a visit runs with no channel at all.
   * Production never supplies this flag.
   */
  forceWorkerRealmChannelUnavailableForTests?: boolean;
  /**
   * Leave the visit unregistered with the browser's shared-worker attacher, in
   * scanner integration tests, so its shared workers run untouched and are
   * counted from the channel's discovery alone, as before
   * fingerprint-observer@10: the switch the on and off comparisons use.
   * Production never supplies this flag.
   */
  sharedWorkerAttacherDisabledForTests?: boolean;
  /**
   * Have the attacher release each of this visit's shared workers at once and
   * set its breakpoint this long after, in scanner integration tests, so it
   * loses the race to the worker's start on purpose. Production never supplies
   * this value.
   */
  sharedWorkerAttachStepDelayMsForTests?: number;
  /** Exercise the fail-closed subject-validity path with an absent collector capability. */
  forceMissingPageSubjectCollectorForTests?: boolean;
  /**
   * Raise the time the scan must have left to start the input probe, in
   * scanner integration tests, so a visit skips it for lack of time.
   * Production always uses KEYSTROKE_PROBE_MIN_BUDGET_MS.
   */
  keystrokeProbeMinBudgetMsForTests?: number;
};

export type EstablishedWorkerRealmChannelForTests = {
  session: DedicatedWorkerAttachSession;
  /** The arm's installers, in the order they run inside each worker's pause. */
  installers: readonly WorkerRealmInstaller[];
  /** The browser-side witness the arm's accounting reads, registered before the channel. */
  witness: DedicatedWorkerWitness;
  /** The GPC arm's handshake counters; null in every other arm. */
  gpcVerificationDiagnostics: (() => GpcWorkerVerificationDiagnostics) | null;
  /** The fingerprint observer's worker install counters, in every arm. */
  fingerprintInstallDiagnostics: () => WorkerFingerprintInstallDiagnostics;
  /** The visit's registration with the browser's shared-worker attacher; null when there is none. */
  sharedWorkerVisit: SharedWorkerVisitChannel | null;
  /** The fingerprint observer's shared-worker install counters. */
  sharedFingerprintInstallDiagnostics: () => SharedWorkerFingerprintInstallDiagnostics;
  /** Each shared worker's last closed snapshot as the host holds it, for the operator's real-site check. */
  sharedWorkerSnapshots: () => readonly { url: string; hold: string; lastClosed: string | null }[];
};

export type ScanEvidenceDiagnostics = {
  proxy: PublicScanProxyDiagnostics;
  requestCapture: ScanRequestBudgetDiagnostics;
  gpcWorker: GpcWorkerInjectionCheckpoint | null;
};

type ExcludedScanDiagnosticsInterval = {
  before: ScanEvidenceDiagnostics;
  after: ScanEvidenceDiagnostics;
};

function retainedMonotonicCount(before: number, after: number, final: number): number {
  return before + Math.max(0, final - after);
}

/**
 * Remove one deliberately excluded interval from cumulative scanner-quality
 * counters. The post-choice reload is interleaved before the retained active
 * probe by the r2 phase plan, so the evidence boundary is `before +
 * (final-after)`. The policy probe runs after `final` and never enters these
 * snapshots.
 */
export function retainedScanEvidenceDiagnostics(
  final: ScanEvidenceDiagnostics,
  excluded?: ExcludedScanDiagnosticsInterval
): ScanEvidenceDiagnostics {
  if (!excluded) return final;

  const { before, after } = excluded;
  const retainedTrafficCaptureLoss = retainedMonotonicCount(
    before.proxy.trafficBudget.captureLoss?.count ?? 0,
    after.proxy.trafficBudget.captureLoss?.count ?? 0,
    final.proxy.trafficBudget.captureLoss?.count ?? 0
  );
  const retainedResponseCaptureLoss = retainedMonotonicCount(
    before.proxy.responseByteBudget.captureLoss?.count ?? 0,
    after.proxy.responseByteBudget.captureLoss?.count ?? 0,
    final.proxy.responseByteBudget.captureLoss?.count ?? 0
  );
  const retainedUploadCaptureLoss = retainedMonotonicCount(
    before.proxy.uploadByteBudget.captureLoss?.count ?? 0,
    after.proxy.uploadByteBudget.captureLoss?.count ?? 0,
    final.proxy.uploadByteBudget.captureLoss?.count ?? 0
  );
  const retainedResponseBytes = retainedMonotonicCount(
    before.proxy.responseByteBudget.forwardedBytes,
    after.proxy.responseByteBudget.forwardedBytes,
    final.proxy.responseByteBudget.forwardedBytes
  );
  const retainedUploadBytes = retainedMonotonicCount(
    before.proxy.uploadByteBudget.forwardedBytes,
    after.proxy.uploadByteBudget.forwardedBytes,
    final.proxy.uploadByteBudget.forwardedBytes
  );
  const requestCaptureLossCount = retainedMonotonicCount(
    before.requestCapture.captureLossCount,
    after.requestCapture.captureLossCount,
    final.requestCapture.captureLossCount
  );

  let gpcWorker: GpcWorkerInjectionCheckpoint | null = final.gpcWorker;
  if (before.gpcWorker && after.gpcWorker && final.gpcWorker) {
    const beforeGpc = before.gpcWorker.diagnostics;
    const afterGpc = after.gpcWorker.diagnostics;
    const finalGpc = final.gpcWorker.diagnostics;
    // Every raw counter is monotone, so each is bracketed independently and
    // the disclosed loss is recomputed from the retained raw counters through
    // the same single definition the live checkpoint uses. Recomputing (rather
    // than bracketing captureLossCount itself) matters because the loss holds
    // a max() over counter differences: a worker constructed and attached on
    // opposite sides of the excluded interval must not double-count.
    const retainedCounters = {
      dedicatedWorkerConstructionCount: retainedMonotonicCount(
        beforeGpc.dedicatedWorkerConstructionCount,
        afterGpc.dedicatedWorkerConstructionCount,
        finalGpc.dedicatedWorkerConstructionCount
      ),
      sharedWorkerConstructionCount: retainedMonotonicCount(
        beforeGpc.sharedWorkerConstructionCount,
        afterGpc.sharedWorkerConstructionCount,
        finalGpc.sharedWorkerConstructionCount
      ),
      observedDedicatedWorkerCount: retainedMonotonicCount(
        beforeGpc.observedDedicatedWorkerCount,
        afterGpc.observedDedicatedWorkerCount,
        finalGpc.observedDedicatedWorkerCount
      ),
      attachedDedicatedWorkerCount: retainedMonotonicCount(
        beforeGpc.attachedDedicatedWorkerCount,
        afterGpc.attachedDedicatedWorkerCount,
        finalGpc.attachedDedicatedWorkerCount
      ),
      attachedNestedDedicatedWorkerCount: retainedMonotonicCount(
        beforeGpc.attachedNestedDedicatedWorkerCount,
        afterGpc.attachedNestedDedicatedWorkerCount,
        finalGpc.attachedNestedDedicatedWorkerCount
      ),
      attachedSharedWorkerCount: retainedMonotonicCount(
        beforeGpc.attachedSharedWorkerCount,
        afterGpc.attachedSharedWorkerCount,
        finalGpc.attachedSharedWorkerCount
      ),
      verifiedWorkerCount: retainedMonotonicCount(
        beforeGpc.verifiedWorkerCount,
        afterGpc.verifiedWorkerCount,
        finalGpc.verifiedWorkerCount
      ),
      unverifiedAttachedWorkerCount: retainedMonotonicCount(
        beforeGpc.unverifiedAttachedWorkerCount,
        afterGpc.unverifiedAttachedWorkerCount,
        finalGpc.unverifiedAttachedWorkerCount
      )
    };
    gpcWorker = {
      diagnostics: {
        ...retainedCounters,
        captureLossCount: gpcWorkerCaptureLossCount(retainedCounters)
      }
    };
  }

  return {
    proxy: {
      ...(final.proxy.blockedTargetCounts && { blockedTargetCounts: Object.fromEntries(
        Object.entries(final.proxy.blockedTargetCounts).map(([reason, count]) => {
          const key = reason as BlockedProxyTarget["reason"];
          return [key, retainedMonotonicCount(before.proxy.blockedTargetCounts?.[key] ?? 0,
            after.proxy.blockedTargetCounts?.[key] ?? 0, count)];
        })
      ) }),
      invalidUpstreamResponseCount: retainedMonotonicCount(
        before.proxy.invalidUpstreamResponseCount,
        after.proxy.invalidUpstreamResponseCount,
        final.proxy.invalidUpstreamResponseCount
      ),
      trafficBudget: {
        ...final.proxy.trafficBudget,
        transactionsSeen: retainedMonotonicCount(
          before.proxy.trafficBudget.transactionsSeen,
          after.proxy.trafficBudget.transactionsSeen,
          final.proxy.trafficBudget.transactionsSeen
        ),
        uniqueTargetsSeen: retainedMonotonicCount(
          before.proxy.trafficBudget.uniqueTargetsSeen,
          after.proxy.trafficBudget.uniqueTargetsSeen,
          final.proxy.trafficBudget.uniqueTargetsSeen
        ),
        captureLoss: retainedTrafficCaptureLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: retainedTrafficCaptureLoss,
              detail: final.proxy.trafficBudget.name
            }
          : null
      },
      responseByteBudget: {
        ...final.proxy.responseByteBudget,
        forwardedBytes: retainedResponseBytes,
        remainingBytes: Math.max(0, final.proxy.responseByteBudget.limitBytes - retainedResponseBytes),
        limitReached: retainedResponseBytes >= final.proxy.responseByteBudget.limitBytes,
        captureLoss: retainedResponseCaptureLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: retainedResponseCaptureLoss,
              detail: final.proxy.responseByteBudget.name
            }
          : null
      },
      uploadByteBudget: {
        ...final.proxy.uploadByteBudget,
        forwardedBytes: retainedUploadBytes,
        remainingBytes: Math.max(0, final.proxy.uploadByteBudget.limitBytes - retainedUploadBytes),
        limitReached: retainedUploadBytes >= final.proxy.uploadByteBudget.limitBytes,
        captureLoss: retainedUploadCaptureLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: retainedUploadCaptureLoss,
              detail: final.proxy.uploadByteBudget.name
            }
          : null
      }
    },
    requestCapture: {
      ...final.requestCapture,
      captureLoss: requestCaptureLossCount > 0,
      captureLossCount: requestCaptureLossCount
    },
    gpcWorker
  };
}

type PendingGpcReadback = {
  request: Request | null;
  header: GpcVerificationFactsR2["header"];
  jsSignal: GpcVerificationFactsR2["jsSignal"];
};

type PassiveBoundaryState = {
  cookies: boolean;
  storage: boolean;
  fingerprinting: boolean;
};

export type KeystrokeProbeOutcome =
  | { status: "complete"; detection: KeystrokeExfiltrationDetectionSummary | null }
  | {
      status: "partial";
      reason: "budget-unavailable" | "evidence-cap-reached" | "load-failed" | "scan-failed";
      detection: KeystrokeExfiltrationDetectionSummary | null;
      captureLossCount?: number;
      subjectLost?: true;
    }
  | { status: "skipped"; reason: "load-failed"; detection: null; subjectLost: true }
  | { status: "failed"; reason: "scan-failed"; detection: null };

export type KeystrokeProbeLifecycle = {
  cancelled: boolean;
  typedFieldCount: number;
  dispatched?: boolean;
  stopCapture: () => void;
};

/**
 * The page route's decisions, as the input probe reads them before matching
 * (synthetic-sentinel@6). The request event the probe captures on fires
 * before the route decides, so a captured request may then have been
 * aborted; settle resolves once every routed request in flight has its
 * decision, and abortedByShields says whether the Shields engine's abort of
 * one was confirmed.
 */
export type KeystrokeProbeRouting = {
  settle: () => Promise<void>;
  abortedByShields: (request: Request) => boolean;
};

export function completedKeystrokeProbeOutcome(
  detection: KeystrokeExfiltrationDetectionSummary | null,
  evidenceCapLossCount: number,
  failureLossCount = 0
): KeystrokeProbeOutcome {
  if (failureLossCount > 0) {
    return {
      status: "partial",
      reason: "scan-failed",
      detection,
      ...(evidenceCapLossCount > 0 ? { captureLossCount: evidenceCapLossCount } : {})
    };
  }
  return evidenceCapLossCount > 0
    ? {
        status: "partial",
        reason: "evidence-cap-reached",
        detection,
        captureLossCount: evidenceCapLossCount
      }
    : { status: "complete", detection };
}

/**
 * The v1 lines the scan adds for the input probe, beside the ones the probe
 * adds itself. v1 has no detector ledger, so every keystroke status other than
 * `complete` needs a line its readers censor the keystroke claim for. This
 * covers the two the scan decides: a probe it had too little time left to
 * start (no outcome, with the subject available) and a probe that lost the
 * subject. A probe the scan did not start because the subject was unavailable
 * already carries that subject's own line or a failed subject, and a
 * deadline-cancelled probe carries the incomplete-probe line.
 */
export function keystrokeProbeScanWarnings(
  probe: KeystrokeProbeOutcome | null,
  subjectAvailable: boolean
): string[] {
  if (probe === null) return subjectAvailable ? [KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING] : [];
  return "subjectLost" in probe && probe.subjectLost === true ? [ACTIVE_PROBE_SUBJECT_WARNING] : [];
}

/** One unknown-size request-evidence boundary was lost after the probe promise escaped its caller. */
export function incompleteKeystrokeProbeRequestLoss(
  phaseId: number,
  kind: "timeout" | "dropped" = "timeout"
) {
  return {
    family: "requests" as const,
    phaseId,
    kind,
    count: 1
  };
}

type PassiveBoundaryOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "timeout" | "dropped" };

type ConsentChoiceProbeOutcome = {
  summary: ConsentInteractionSummary;
  readableFrames: number;
  /**
   * True when the probe declined to start because too little scan budget was
   * left. Distinct from "no frame was readable": one is the scanner running out
   * of time, the other is the page's frames refusing evaluation, and the
   * detector ledger records different reasons for them.
   */
  budgetExhausted?: boolean;
  /**
   * True when a click succeeded but its post-click settle wait was cut short,
   * so traffic the choice triggered may be missing from the log. Recorded as
   * capture loss rather than a probe failure: the click really happened, and
   * the caller's failure path would publish it as `clicked: false`.
   */
  settleInterrupted?: boolean;
  /**
   * Frames the probe asked to search and could not read to the end.
   *
   * The dominant cause is the thing this probe is FOR: a consent control that
   * navigates or reloads on click destroys the execution context, and the
   * in-page result is lost with it. The click landed, the page moved, and the
   * only channel that could have said so is gone. Zero readable frames is a
   * different failure and is counted separately.
   */
  unreadableFrames?: number;
  /**
   * Clicks that landed on a candidate which never visibly responded. The page
   * was clicked, so the visit's evidence can span both sides of a choice even
   * though no control could be attributed.
   */
  dispatchedControls?: number;
  limited?: boolean;
  /**
   * Top-document navigations observed during the probe.
   *
   * An unreadable frame has two very different causes that look identical from
   * outside: a consent control that reloads the page on click (the page really
   * did move out from under the search) and an unrelated third-party iframe
   * detaching mid-probe (it did not). Guessing the first from the frame count
   * alone published "the page moved out from under the search" for any
   * ad-funded page with churning iframes. This counts the navigation instead of
   * inferring it.
   */
  mainFrameNavigations?: number;
};

type ConsentVisibilityProbeOutcome = {
  visible: boolean | null;
  /**
   * A positive observation is conclusive immediately. A negative observation
   * is calibration-usable only when every frame completed the probe; otherwise
   * "not found" would silently mean "not readable".
   */
  calibrationUsable: boolean;
  limited?: boolean;
  /**
   * Whether every frame the read could not evaluate had detached by then. A
   * detached frame displays nothing, so a negative read that lost only
   * detached frames still searched every frame that could show a banner.
   * Only the consent-mode banner moments read this; observe-mode calibration
   * keeps counting a detached frame as unreadable.
   */
  unreadFramesDetached: boolean;
};

const publicHostCheckFailures = new WeakMap<Map<string, Promise<void>>, Map<string, number>>();
const MAX_PUBLIC_HOST_CHECK_ATTEMPTS = 2;

/** Frozen-v1 compatibility entrypoint for direct scanner consumers. */
export async function scanSite(payload: ScanRequestPayload, options: ScanSiteOptions = {}): Promise<ScanResult> {
  return (await scanSiteWithMeasurement(payload, options)).result;
}

/** Real Node producer entrypoint: the v1 result and r2 facts travel together. */
export async function scanSiteWithMeasurement(
  payload: ScanRequestPayload,
  options: ScanSiteOptions = {}
): Promise<NodeScanMeasurementEnvelope> {
  // The visit gives its lease on the shared browser back here, on every path
  // out of it and only after its own cleanup has closed its context, so a
  // retired browser closes once the last visit on it is done.
  const browserLease: SharedBrowserLease = { release: () => undefined };
  try {
    return await scanSiteWithMeasurementOnLeasedBrowser(payload, options, browserLease);
  } finally {
    browserLease.release();
  }
}

/** A no-op until the visit holds its browser (leaseSharedBrowser). */
type SharedBrowserLease = { release: () => void };

async function scanSiteWithMeasurementOnLeasedBrowser(
  payload: ScanRequestPayload,
  options: ScanSiteOptions,
  browserLease: SharedBrowserLease
): Promise<NodeScanMeasurementEnvelope> {
  throwIfScanAborted(options.signal);
  // The visit's investigation seam, or null on every visit that sets none.
  // Read once, here: everything the seam does later is behind this one value,
  // and a seam this cannot read fails before any browser work.
  const seam = options.investigationSeam === undefined ? null : openInvestigationSeam(options.investigationSeam);
  const started = Date.now() - (options.scanBudgetSpentMsForTests ?? 0);
  const measurementKernel = new MeasurementKernel<Request>(started);
  let keystrokeActivePhase: number | null = null;
  let guardInputNavigations = false;
  const passivePhaseId = measurementKernel.beginPhase("passive-load");
  const targetUrl = normalizeUrl(payload.url);
  const verifyPublicUrl = options.verifyPublicUrl ?? assertPublicHttpUrl;
  if (!options.publicUrlAlreadyVerified) {
    await withScannerOperationDeadline(
      (signal) =>
        options.verifyPublicUrl
          ? options.verifyPublicUrl(targetUrl)
          : assertPublicHttpUrl(targetUrl, { signal, timeoutMs: PUBLIC_URL_DNS_TIMEOUT_MS }),
      {
        label: "initial public target verification",
        timeoutMs: PUBLIC_URL_DNS_TIMEOUT_MS,
        signal: options.signal,
        createTimeoutError: () =>
          new PublicScanError("Public host verification timed out. Try again shortly.", 503, "host-lookup-timeout")
      }
    );
  }

  const warnings = new ScanWarningCollector([
    payload.consentMode === "observe"
      ? "This report is one automated, headless Chromium visit from a fixed en-US / UTC profile, with no scrolling, clicking, or consent interaction. Sites can behave differently for real users, browsers, regions, accounts, or network locations."
      : "This report is one automated, headless Chromium visit from a fixed en-US / UTC profile, with no scrolling or clicking except scripted attempts to activate one choice on the cookie/consent banner (disclosed below). Sites can behave differently for real users, browsers, regions, accounts, or network locations.",
    payload.consentMode === "observe"
      ? "Counts are a lower bound: trackers that load only after interaction or consent are not observed; Service Workers are blocked, and Web Worker or WebSocket traffic may be incomplete. Service labels use a US-biased hand-curated catalog, so regional services may be under-labeled. Cookie and storage figures are an end-of-visit snapshot, with storage keys read from the top frame only."
      : "Counts are a lower bound: trackers that load only after further interaction are not observed; Service Workers are blocked, and Web Worker or WebSocket traffic may be incomplete. Service labels use a US-biased hand-curated catalog, so regional services may be under-labeled. Cookie and storage figures are an end-of-visit snapshot, with storage keys read from the top frame only."
  ]);

  options.onProgress?.("launching");
  // Setup is inside the advertised duration, not before it. Launching, adblock
  // readiness, proxy startup, and context/page creation used to run unbounded,
  // so a wedged Playwright or DNS call held one of only two scan slots with no
  // deadline to end it. The browser and engine are process-wide singletons that
  // other scans reuse, so they are bounded but never disposed here.
  const browser = await withSetupTimeout(getSharedBrowser(), started);
  browserLease.release = leaseSharedBrowser(browser);
  throwIfScanAborted(options.signal);
  const chromiumVersion = browser.version();
  const adblockEngine = await withSetupTimeout(getAdblockEngine(), started);
  throwIfScanAborted(options.signal);
  if (!adblockEngine) {
    warnings.add("Brave Shields classification was unavailable for this scan; tracker labels use the curated catalog only.");
  }
  if (options.shieldsBlockingEnabled && !adblockEngine) {
    throw new PublicScanError("Brave Shields block simulation is unavailable on this scanner.", 503, "feature-unavailable");
  }
  if (options.shieldsBlockingEnabled) {
    warnings.add("Brave Shields block simulation was enabled; matching requests were aborted before loading and are not included in request totals.");
  }
  const verificationFlagOn = consentVerificationEnabled();
  const consentShadowRootCapability = randomBytes(32).toString("hex");
  const boundedPageCollectorKey = createBoundedPageCollectorKey();
  // The scanned site's registrable domain, computed once for the fingerprint
  // observer in every realm it is installed into: the documents' init script
  // and each dedicated worker's paused install get the same key.
  const fingerprintObserverSiteKey = partyKey(targetUrl.hostname);
  // The browser-side worker witness exists in every arm and before any
  // channel, so a failed establish or a dropped channel cannot take its count
  // with it. The GPC arm's accounting reads this one counter.
  const dedicatedWorkerWitness = new DedicatedWorkerWitness();
  const gpcWorkerInjection = payload.gpcEnabled
    ? createGpcWorkerInjectionSession({ witness: dedicatedWorkerWitness })
    : null;
  // Established after the measured page exists; declared here so the abort
  // handler and the final cleanup can both reach it.
  let workerRealmChannel: DedicatedWorkerAttachSession | null = null;
  // The visit's registration with the browser's shared-worker attacher, made
  // with the channel; unregistering it lets any shared worker still held run.
  let sharedWorkerVisit: SharedWorkerVisitChannel | null = null;
  let context: BrowserContext | null = null;
  const scanProxy = await withSetupTimeoutDisposing(
    () =>
      startPublicScanProxy({
        resolveHost: options.resolvePublicHost,
        connectUpstreamForTests: options.connectProxyUpstreamForTests,
        transactionLimit: options.proxyTransactionLimitForTests,
        uniqueTargetLimit: options.proxyUniqueTargetLimitForTests
      }),
    started,
    (proxy) => proxy.close(),
    options.signal
  );
  const closeOnAbort = () => {
    // Abort handlers cannot await, but closing both resources immediately
    // rejects in-flight Playwright work and tears down pending proxy connects.
    // Closing the DevTools client detaches it, which resumes any worker still
    // paused for its installers; unregistering the visit has the attacher
    // detach its shared workers, which does the same.
    workerRealmChannel?.close();
    sharedWorkerVisit?.unregister();
    void context?.close().catch(() => undefined);
    void scanProxy.close().catch(() => undefined);
  };
  options.signal?.addEventListener("abort", closeOnAbort, { once: true });

  try {
    throwIfScanAborted(options.signal);
    // Set inside the factory, which withDeadlineDisposing never calls when the
    // budget is already spent or the visit already cancelled.
    let contextCreationStarted = false;
    try {
      context = await withSetupTimeoutDisposing(
        () => {
          const contextOptions = createContextOptions(payload, scanProxy.server);
          contextCreationStarted = true;
          return browser.newContext(contextOptions);
        },
        started,
        (created) => created.close(),
        options.signal
      );
    } catch (error) {
      // A cancelled visit learned nothing about the browser, and neither did
      // one whose budget was gone before the browser was asked for a context.
      // Both rethrow and keep it cached. Dropping it on a cancel launched a
      // fresh Chromium after every cancel and stranded the one it replaced.
      if (options.signal?.aborted || !contextCreationStarted) throw error;
      // Creating a context is cheap. A browser that cannot produce one inside a
      // whole scan budget is wedged, and every later scan reusing this cached
      // instance would inherit that. Drop it from the CACHE and retire it, but
      // never close it here: a sibling scan may still be using it, and the
      // concurrency cap is 2. The next scan then launches a fresh one, and this
      // instance closes when the last visit holding it gives back its lease
      // (retireSharedBrowser). Nothing else would close it: Chromium keeps
      // running after its last context closes.
      //
      // This is the honest signal, unlike a slow context.close(): a 2s cleanup
      // timeout cannot tell "wedged" from "merely slow", so invalidating there
      // would relaunch Chromium after any sluggish close and create the memory
      // pressure it was meant to avoid.
      if (sharedBrowser === browser) {
        sharedBrowser = null;
        browserLaunchPromise = null;
      }
      retireSharedBrowser(browser);
      throw error;
    }
    throwIfScanAborted(options.signal);
    await withSetupTimeout(context.addInitScript(installBoundedPageCollector, boundedPageCollectorKey), started);
    if (payload.consentMode !== "observe" || verificationFlagOn) {
      await withSetupTimeout(
        context.addInitScript(
          installConsentShadowRootCapture,
          consentShadowRootCaptureArgs(consentShadowRootCapability)
        ),
        started
      );
    }
    if (gpcWorkerInjection) {
      await withSetupTimeout(
        context.exposeBinding(gpcWorkerInjection.bindingName, (source, value) => {
          gpcWorkerInjection.register(source, value);
        }),
        started
      );
      await withSetupTimeout(context.setExtraHTTPHeaders({ "Sec-GPC": "1" }), started);
    }

    const page = await withSetupTimeout(context.newPage(), started);

    // A renderer that dies mid-visit (out of memory, a Chromium fault, or any
    // frame's crash, since the scan browser has no site isolation) stops the
    // page making requests and setting cookies. Each later page-bound read
    // then degrades on its own, and nothing recorded a requests or cookies
    // loss: the visit returned an ordinary report whose request and cookie
    // evidence read complete, and a pair with one crashed arm was published as
    // an effect of the compared condition. No recorded vocabulary describes a
    // visit cut at an unknown instant, so a crashed visit makes no report. It
    // ends as a failed scan with no declared cause, because the scanner cannot
    // tell whether the page or its own browser was at fault. The status is 503
    // and never 502: every 502 this scanner answers is a navigation failure,
    // which the reliability sweep's classifier relies on, and a crash after
    // the page loaded is not one.
    let pageCrashed = false;
    page.on("crash", () => {
      pageCrashed = true;
    });
    const throwIfPageCrashed = (): void => {
      if (!pageCrashed) return;
      // The redacted target only, as for a navigation failure: a raw URL
      // (query string included) must never reach the logs.
      console.error("Scan page crashed");
      throw new PublicScanError(PAGE_CRASHED_MESSAGE, 503);
    };

    // Request attribution: who asked for each request.
    //
    // Playwright's request events say WHAT was requested and never WHY. Chromium
    // reports an initiator per request over CDP, so a second subscription on the
    // same page fills the `provenance` slot, which reports adapted from
    // PageGraph fill from their own graph instead.
    //
    // BEST EFFORT BY CONSTRUCTION. A scan that cannot open the session, or a
    // page that outlives it, still produces a complete report with no
    // attribution rather than failing. Attribution is an addition to the
    // evidence, never a precondition for it, and a detach mid-scan simply stops
    // adding observations. See lib/request-initiator.ts for why only the URL is
    // taken and why ambiguous or outnumbered joins are refused.
    const initiatorIndex = new RequestInitiatorIndex();
    // An inspection visit's recorder, fed by this same session's handler and
    // the same page request count below, and by nothing else: no session,
    // command or domain is added for it (lib/connection-inspection.ts).
    const connectionInspection =
      options.inspect === undefined ? null : new ConnectionInspectionRecorder(options.inspect);
    // The routed requests an after-scrolling check may make once the
    // envelope is built (owner call 5), which also bounds the observations
    // its call-stack recorder keeps: one value for both.
    const scrollCheckAllowanceRequests = options.scrollCheckRequestAllowanceForTests ?? SCROLL_CHECK_REQUEST_ALLOWANCE;
    // A check's call-stack recorder, fed by this same session's handler and
    // by nothing else (lib/scroll-check-stacks.ts): before the envelope it
    // only notes which scripts and documents the visit requested. The
    // session is never detached before the scanner's cleanup, which follows
    // the check, so its handler still delivers during the check.
    const scrollCheckStacks = options.scrollCheck === true ? new ScrollCheckStackRecorder(scrollCheckAllowanceRequests) : null;
    let initiatorSession: CDPSession | null = null;
    try {
      initiatorSession = await withSetupTimeout(context.newCDPSession(page), started);
      initiatorSession.on("Network.requestWillBeSent", (params: unknown) => {
        const observation = initiatorObservationFromCdpParams(params);
        if (observation) initiatorIndex.record(observation);
        connectionInspection?.observe(params);
        scrollCheckStacks?.observe(params);
      });
      await withSetupTimeout(initiatorSession.send("Network.enable"), started);
    } catch {
      // Chromium refused the session or it raced page teardown. Leave the index
      // empty; every row stays unattributed, which is what the report already
      // says when nothing is claimed.
      initiatorSession = null;
      // With no session, a check could not tell a request it never observed
      // from a worker's, so it shows no call stacks at all.
      scrollCheckStacks?.sessionUnavailable();
    }
    // Every request the page reports is counted, recorded or not, from before
    // the visit navigates, so a claim can refuse a URL with more requests than
    // observations. A dedicated worker's requests reach this event as the
    // page's and never reach the session. The page's own copies of requests
    // the log leaves out (blocked, aborted, over the cap, or a reload whose
    // traffic is excluded) are observed all the same, so counting only the
    // recorded rows would let one of them stand in for a worker's row.
    const noteInitiatorRequest = (request: Request) => {
      initiatorIndex.noteRequest(request.url());
      connectionInspection?.notePageRequest(request.url());
    };
    page.on("request", noteInitiatorRequest);

    // The browser-side witness: every dedicated worker Playwright's own
    // recursive auto-attach reports for this page, nested ones included, filed
    // under its script address so the readout can join it to the channel's
    // attaches by address. Registered in every arm while the page is still
    // about:blank and before the DevTools channel is established, so a failed
    // establish cannot skip it and no worker of the visit predates it.
    page.on("worker", (worker) => dedicatedWorkerWitness.observe(worker.url()));
    if (gpcWorkerInjection) {
      // Scope the registration wrapper to the measured page and its child
      // frames. Popups and the later out-of-evidence policy page are outside
      // the measured session, so their constructions must not enter its
      // worker accounting.
      await withSetupTimeout(
        page.addInitScript(
          installGlobalPrivacyControlWithWorkerRegistration,
          gpcWorkerInjection.initScriptArgs
        ),
        started
      );
    }
    // The worker realm channel, in every arm: attach the scanner's own
    // DevTools client to this page target, hold every worker of the page
    // paused before its first statement while the arm's installers run in
    // order, then resume it once (lib/devtools-worker-channel.ts). The GPC arm
    // first installs GPC inside the worker realm and reads it back
    // (lib/gpc-worker-verification.ts); every arm then installs the
    // fingerprint observer, the documents' own function with the same site
    // key (lib/worker-fingerprint-realm.ts). The channel also watches the
    // scan's browser context for shared workers, and the visit registers that
    // context with the browser's shared-worker attacher, which holds each of
    // its shared workers at its main script on a thread of its own while the
    // same observer is installed (lib/shared-worker-attacher.ts; GPC never
    // reaches a shared worker). Best effort to ESTABLISH, never to account:
    // when any step here fails the scan proceeds, the witness registered
    // above turns every dedicated worker of this visit into an unread
    // fingerprint realm, and in the GPC arm the construction counts and the
    // same witness turn it into disclosed capture loss instead of a silently
    // unverified realm. Without the attacher each shared worker counts unread
    // from the channel's discovery; without the channel a shared worker goes
    // unseen.
    const gpcWorkerInstaller = gpcWorkerInjection ? new GpcWorkerRealmInstaller() : null;
    const fingerprintWorkerInstaller = new FingerprintWorkerRealmInstaller(fingerprintObserverSiteKey);
    const workerRealmInstallers: WorkerRealmInstaller[] = gpcWorkerInstaller
      ? [gpcWorkerInstaller, fingerprintWorkerInstaller]
      : [fingerprintWorkerInstaller];
    try {
      // Disposing on a lost deadline race: an establish that materializes
      // after the scan deadline must close its DevTools socket and end its
      // shared-worker registration rather than leak them for the shared
      // browser's lifetime.
      const establishedContext = context;
      const established = await withSetupTimeoutDisposing(
        async () => {
          if (options.forceWorkerRealmChannelUnavailableForTests) {
            throw new Error("The worker realm channel was made unavailable for this test.");
          }
          return establishWorkerRealmChannel(establishedContext, page, workerRealmInstallers, {
            installer: fingerprintWorkerInstaller,
            disabled: options.sharedWorkerAttacherDisabledForTests === true,
            ...(options.sharedWorkerAttachStepDelayMsForTests !== undefined
              ? { attachStepDelayMsForTests: options.sharedWorkerAttachStepDelayMsForTests }
              : {})
          });
        },
        started,
        (lateEstablish) => {
          lateEstablish.sharedVisit?.unregister();
          lateEstablish.session.close();
        },
        options.signal
      );
      workerRealmChannel = established.session;
      sharedWorkerVisit = established.sharedVisit;
      const channel = workerRealmChannel;
      const gpcVerificationDiagnostics = gpcWorkerInstaller
        ? () => gpcWorkerInstaller.verificationDiagnostics(channel.attachCounts())
        : null;
      if (gpcVerificationDiagnostics) {
        gpcWorkerInjection?.setVerificationDiagnosticsSource(gpcVerificationDiagnostics);
      }
      options.onWorkerRealmChannelEstablishedForTests?.({
        session: channel,
        installers: workerRealmInstallers,
        witness: dedicatedWorkerWitness,
        gpcVerificationDiagnostics,
        fingerprintInstallDiagnostics: () => fingerprintWorkerInstaller.installDiagnostics(),
        sharedWorkerVisit,
        sharedFingerprintInstallDiagnostics: () => fingerprintWorkerInstaller.sharedInstallDiagnostics(),
        sharedWorkerSnapshots: () => fingerprintWorkerInstaller.sharedWorkerSnapshotsForTests()
      });
    } catch {
      workerRealmChannel = null;
      sharedWorkerVisit = null;
    }
    // The worker realms' fingerprint evidence at one freeze, read at exactly
    // the two instants the page realm is read, the passive boundary and the
    // final state read (lib/worker-fingerprint-realm.ts). The freeze is the
    // call; the drain after it is bounded by the scan budget left. With no
    // channel, every witnessed worker reads as unread.
    const readWorkerRealmsAtFreeze = () =>
      fingerprintWorkerInstaller.readout({
        session: workerRealmChannel,
        witness: dedicatedWorkerWitness,
        settleMs: Math.max(
          0,
          Math.min(WORKER_REALM_READOUT_SETTLE_MS, MAX_SCAN_DURATION_MS - (Date.now() - started))
        )
      });
    // Read environment metadata from the pristine about:blank page before any
    // target script can shadow Navigator getters. The configured locale is
    // producer-owned and must never be replaced with page testimony.
    const configuredUserAgent = await withSetupTimeout(page.evaluate(() => navigator.userAgent), started);
    if (seam !== null) {
      // The page is still about:blank. Set up above: the bounded collector,
      // the crash listener, the attribution session and the request listener
      // that feeds its index, the worker witness and the worker realm
      // channel. Not yet set up: the fingerprint observer in documents, the
      // routes, the request and response recorders and the popup closer. So a
      // request a hook causes here is in no request log and passes no route,
      // and the initiator index still counts it.
      // The seam's init script is added here, before the observer's, so the
      // observer stays the outermost wrapper in each document and what it
      // records of a caller gains no frame. Both steps run inside the scan
      // deadline: the time a hook takes is the visit's own.
      await withSetupTimeout(seam.pageReady(page, options.signal), started);
      if (seam.initScript !== null) {
        await withSetupTimeout(page.addInitScript({ content: seam.initScript }), started);
      }
    }
    await withSetupTimeout(installFingerprintObserver(page, fingerprintObserverSiteKey), started);

    const requestsBlockedByShields = new WeakSet<Request>();
    const requestsBlockedByGuard = new WeakSet<Request>();
    const requestsAbortedByProbe = new WeakSet<Request>();
    // Set before the scanner's own page route aborts a main-frame navigation
    // request, never after: the navigation's rejection can arrive before the
    // abort's own acknowledgement. Read only by the goto failure
    // classification, which must not blame the site for the scanner's abort.
    let scannerAbortedMainFrameNavigation = false;
    // The route guard's public-host re-check refused a main-frame navigation
    // request with a declared target cause (navigationGuardRefusal). Set with
    // the flag above, also before the abort, and read only by the same goto
    // failure handling, which rethrows it when the navigation failed with the
    // error the guard's abort produces: the gate's own answer for that host,
    // never a failure nothing attributes.
    let mainFrameNavigationGuardRefusal: PublicScanError | null = null;
    // The source document can navigate or detach before report construction.
    // Keep only the route-time boolean keyed by Playwright's Request identity:
    // raw frame/worker URLs remain transient and never enter the public wire.
    const shieldsMatches = new WeakMap<Request, boolean>();
    // Preserve the route-time subframe/document distinction for the later
    // CNAME rule probe. Calling request.frame() after a frame detaches can no
    // longer recover that distinction, while the public wire intentionally
    // keeps the older coarse `document` resource type.
    const cnameRequestTypes = new WeakMap<Request, string>();
    let shieldsBlockedRequestCount = 0;
    let shieldsRequestsEvaluated = 0;
    let shieldsRequestsMatched = 0;
    const shieldsClassifiedRequests = new WeakSet<Request>();
    // Meter only the classifier call used by the page route. Later CNAME
    // checks use the original engine and therefore cannot inflate these facts.
    // The per-request stamp is written in the same synchronous step as the
    // evaluated counter, so a boundary that reads both sees every request on
    // the same side of it.
    const routedAdblockEngineFor = (request: Request): RouteAdblockEngine | null =>
      adblockEngine
        ? {
            checkWithMethod: (url, sourceUrl, requestType, method) => {
              shieldsRequestsEvaluated += 1;
              shieldsClassifiedRequests.add(request);
              const matched = adblockEngine.checkWithMethod(url, sourceUrl, requestType, method);
              if (matched) shieldsRequestsMatched += 1;
              return matched;
            }
          }
        : null;
    const networkRecorder = new ScanNetworkRecorder<Request>({
      firstPartyHostname: targetUrl.hostname,
      warnings,
      trackerMatcher: findTrackerMatch,
      deferRequestBudgetWarning: true
    });
    const snapshotScanEvidenceDiagnostics = (): ScanEvidenceDiagnostics => ({
      proxy: scanProxy.getDiagnostics(),
      requestCapture: networkRecorder.requestBudget.getDiagnostics(),
      gpcWorker: gpcWorkerInjection?.checkpoint() ?? null
    });
    // The budget the page route admits requests against. Always the visit's
    // own, except that an after-scrolling check switches it to the check's
    // own allowance once the envelope is built, so the visit's counters are
    // never touched again (owner call 5). Without the option it never moves.
    let routedRequestBudget: ScanRequestBudget = networkRecorder.requestBudget;
    let scrollCheckAllowance: ScanRequestBudget | null = null;
    // An after-scrolling check's recorder (lib/scroll-check.ts), and nothing
    // without the option. It listens beside recordRequest below and is fed
    // the page route's decisions; it asks the browser for nothing. Its
    // analytics events read a body only through this scanner's own bounded
    // helper, only for a request in a decoded format, when the check builds
    // its evidence (lib/scroll-check-events.ts). Its list labels read only
    // what the page route below already records for every request, check
    // requests included: the requests the metered engine wrapper ran on, and
    // the decisions it stored. No engine is called for them.
    const scrollCheck =
      options.scrollCheck === true
        ? new ScrollCheckRecorder<Request>({
            url: (request) => request.url(),
            redirected: (request) => request.redirectedFrom() !== null,
            mainFrameNavigation: (request) => isMainFrameNavigationRequest(request, page),
            postData: (request) => safeRequestPostDataWithCoverage(request),
            filterLists: routeListFacts(adblockEngine !== null, shieldsClassifiedRequests, shieldsMatches)
          })
        : null;
    let beforeExcludedReloadDiagnostics: ScanEvidenceDiagnostics | null = null;
    let afterExcludedReloadDiagnostics: ScanEvidenceDiagnostics | null = null;
    const cookieSnapshots: Array<{ phaseId: number; records: CookieRecord[] }> = [];
    const storageSnapshots: Array<{ phaseId: number; records: StorageRecord[] }> = [];
    const truncatedStorage = new Set<number>();
    let passiveCookiesForTrustedSubject: CookieRecord[] | null = null;
    let passiveStorageForTrustedSubject: StorageRecord[] | null = null;
    let passiveFingerprintObservations: FingerprintObservations | null = null;
    // Unread worker realms at the passive boundary. r2 records them as that
    // boundary's loss, so the v1 worker line must hear of them too, even when
    // every worker is read at the final read.
    let passiveFingerprintWorkerRealmLoss = 0;
    // Shared workers that ended at once by the passive boundary, which r2
    // records as that boundary's loss under their own detail; the v1 line
    // takes the larger of this and the final read's count.
    let passiveFingerprintSharedWorkersEndedAtOnce = 0;
    const passiveBoundary: PassiveBoundaryState = {
      cookies: false,
      storage: false,
      fingerprinting: false
    };
    const publicHostChecks = new Map<string, Promise<void>>();
    const inFlightRouteHandlers = new Set<Promise<void>>();
    let measuringRequests = true;

    // Page routes take precedence. This fallback prevents popup/auxiliary
    // requests from loading outside the guarded and recorded visit paths.
    //
    // Both registrations are bound by the setup deadline, as every other setup
    // step is. Playwright sends them with no timeout of its own, so a browser
    // that stops answering while its connection stays open left the await
    // pending and the visit holding its scan slot until a restart.
    await withSetupTimeout(context.route("**/*", (route) => {
      const operation = (async () => {
        // Attribute loss before awaiting abort, while the originating phase is
        // still active. Drain these handlers with the main-page route work.
        if (measuringRequests) {
          measurementKernel.recordCaptureLoss({
            family: "requests", phaseId: measurementKernel.currentPhaseId(),
            kind: "dropped", count: 1
          });
          // v1's only record of that loss, added after it so a phase that
          // cannot be attributed leaves neither wire with a record.
          warnings.add(AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING);
        }
        await route.abort();
      })();
      inFlightRouteHandlers.add(operation);
      operation.then(
        () => inFlightRouteHandlers.delete(operation),
        () => inFlightRouteHandlers.delete(operation)
      );
      return operation;
    }), started);
    page.on("popup", (popup) => { void popup.close().catch(() => undefined); });

    await withSetupTimeout(page.route("**/*", (route) => {
      const operation = (async () => {
        const request = route.request();
        if (guardInputNavigations && isActiveProbeBlockedRequest(request)) {
          // A delayed form submission must still be stopped after capture ends.
          if (keystrokeActivePhase === null) {
            await route.abort("aborted");
            return;
          }
          measurementKernel.recordCaptureLoss({
            family: "requests", phaseId: keystrokeActivePhase,
            kind: "dropped", count: 1
          });
          // v1's only record of that loss, added with it and before the abort
          // is awaited, so both wires carry it whether or not the abort holds.
          warnings.add(KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING);
          if (isMainFrameNavigationRequest(request, page)) scannerAbortedMainFrameNavigation = true;
          // ERR_ABORTED, not the default ERR_FAILED: Chromium then keeps the
          // current document instead of committing an error page, so the
          // scanner's own block of a main-frame navigation is not read as the
          // page leaving the subject, and a child frame keeps its document.
          await route.abort("aborted");
          // The request event already recorded it. Same rule as the guard and
          // Shields aborts below: once Playwright confirms the abort it never
          // loaded, so it leaves the recorded log and its totals, and the
          // capture loss above is its only trace. A failed abort keeps the row.
          requestsAbortedByProbe.add(request);
          networkRecorder.removeRequest(request);
          return;
        }
        cnameRequestTypes.set(
          request,
          mapRequestType(request.resourceType(), { subFrame: requestIsSubFrameNavigation(request) })
        );
        let verificationRefusal: unknown;
        // The check's allowance decides in the same synchronous step as the
        // call below (verifyRoutedHttpRequest takes its budget before its
        // first await), so reading its refusals around the call tells this
        // request's refusal apart from a concurrent route's.
        const allowanceRefusalsBefore = scrollCheckAllowance?.getDiagnostics().captureLossCount ?? 0;
        const pendingDecision = decideRoutedRequest({
          request,
          page,
          targetUrl,
          warnings,
          requestBudget: routedRequestBudget,
          publicHostChecks,
          shieldsBlockingEnabled: options.shieldsBlockingEnabled,
          adblockEngine: routedAdblockEngineFor(request),
          verifyPublicUrl,
          onVerificationRefused: (error) => {
            verificationRefusal = error;
          }
        });
        const refusedByScrollCheckAllowance =
          scrollCheckAllowance !== null && scrollCheckAllowance.getDiagnostics().captureLossCount !== allowanceRefusalsBefore;
        const decision = await pendingDecision;
        if (decision.shieldsMatched !== undefined) {
          shieldsMatches.set(request, decision.shieldsMatched);
        }

        if (decision.action === "continue") {
          scrollCheck?.noteRouted(request, "sent");
          await route.continue();
          return;
        }
        scrollCheck?.noteRouted(request, refusedByScrollCheckAllowance ? "allowance" : "refused");

        if (isMainFrameNavigationRequest(request, page)) {
          // The flag still withholds blame if the navigation then fails in a
          // way the guard's abort does not produce.
          scannerAbortedMainFrameNavigation = true;
          mainFrameNavigationGuardRefusal = navigationGuardRefusal(verificationRefusal) ?? mainFrameNavigationGuardRefusal;
        }
        try {
          await route.abort();
        } catch (error) {
          // A classifier match is not a retained blocked flag in simulation
          // unless the abort succeeds. Keep failed-abort evidence semantically
          // retained while preserving the route match in the raw facts count.
          if (decision.blockedByShields) shieldsMatches.delete(request);
          throw error;
        }
        if (decision.blockedByShields) {
          // Remove and count only once Playwright confirms the abort. A failed
          // abort is not an actual block and must not erase retained evidence.
          requestsBlockedByShields.add(request);
          networkRecorder.removeRequest(request);
          if (consentReadState.reloadPhaseId === null ||
                measurementKernel.phaseForRequest(request) !== consentReadState.reloadPhaseId) shieldsBlockedRequestCount += 1;
        } else {
          // Requests successfully aborted by the SSRF/public-address guard (or
          // non-HTTP and over-budget aborts) never loaded, so keep them out of
          // the recorded log and request totals. They remain surfaced through
          // scan warnings.
          requestsBlockedByGuard.add(request);
          networkRecorder.removeRequest(request);
        }
      })();
      inFlightRouteHandlers.add(operation);
      operation.then(
        () => inFlightRouteHandlers.delete(operation),
        () => inFlightRouteHandlers.delete(operation)
      );
      return operation;
    }), started);

    // Kernel step 3 state (flag-gated): registered consent-state readback.
    // Everything recorded here is process-local r2 fact material. It remains private
    // until an r2 builder sanitizes and projects it onto a report wire.
    const verificationEnabled = payload.consentMode !== "observe" && verificationFlagOn;
    const consentObservations: ConsentObservationFactsR2[] = [];
    const bannerObservations: BannerTransitionR2["observations"][number][] = [];
    const consentReadState = { sequence: 0, reloadPhaseId: null as number | null };
    const lostDocument = watchFrameLoss(page, true);
    // Besides the frozen passive response, remember the latest main
    // document response for consent and verification. Never publish its URL.
    let latestDocument: { status: number; method: string } | undefined;

    const recordRequest = (request: Request) => {
      if (
        requestsBlockedByShields.has(request) ||
        requestsBlockedByGuard.has(request) ||
        requestsAbortedByProbe.has(request)
      ) return;
      const phaseId = measurementKernel.tagRequest(request);
      // Exclude requests observed during the verification reload phase.
      if (consentReadState.reloadPhaseId !== null && phaseId === consentReadState.reloadPhaseId) return;
      networkRecorder.recordRequest(request, Date.now() - started);
    };
    page.on("request", recordRequest);
    // The check's host history, on the same request stream, from before the
    // navigation to the end of the check: every request the page asks for,
    // refused ones included. It stays attached past the evidence boundary,
    // where the listeners above retire, so the history has no gap.
    if (scrollCheck) page.on("request", scrollCheck.noteRequest);
    const passiveNavigation = {
      latestResponseRequest: null as Request | null,
      documentResponses: [] as Array<{ request: Request; url: string; status: number }>
    };
    const recordResponse = (response: Response) => {
      networkRecorder.recordResponse(response);
      const request = response.request();
      if (
        request.isNavigationRequest() &&
        request.resourceType() === "document" &&
        safeRequestFrame(request) === safeMainFrame(page)
      ) {
        latestDocument = { status: response.status(), method: request.method() };
        if (measurementKernel.phaseForRequest(request) !== passivePhaseId) return;
        passiveNavigation.latestResponseRequest = request;
        passiveNavigation.documentResponses.push({ request, url: request.url(), status: response.status() });
        if (passiveNavigation.documentResponses.length > MAX_PASSIVE_DOCUMENT_RESPONSES) {
          passiveNavigation.documentResponses.shift();
        }
      }
    };
    page.on("response", recordResponse);
    // Every endpoint the main-frame navigation requested: the target and each
    // redirect hop. Route handlers never see redirect hops; request events do.
    // Read only by the goto failure classification below.
    const navigationEndpoints = new Set<string>();
    const addNavigationEndpoint = (url: string) => {
      const endpoint = proxyEndpointKey(url);
      if (endpoint !== null) navigationEndpoints.add(endpoint);
    };
    addNavigationEndpoint(targetUrl.toString());
    page.on("request", (request) => {
      if (request.isNavigationRequest() && safeRequestFrame(request) === safeMainFrame(page)) {
        addNavigationEndpoint(request.url());
      }
    });

    options.onProgress?.("navigating");
    // The last setup-phase read of the budget: an exhausted budget here is
    // the scanner's setup, never the site, and a window the setup cut short
    // gives the site less than the navigation timeout every other site gets.
    const navigationTimeoutMs = setupScanTimeout(started, NAVIGATION_TIMEOUT_MS);
    // When the navigation began, which the after-scrolling check settles
    // from: unlike `started`, it does not count the setup above.
    const navigationStartedAt = Date.now();
    const response = await page
      .goto(targetUrl.toString(), {
        waitUntil: "domcontentloaded",
        timeout: navigationTimeoutMs
      })
      .catch((error: unknown) => {
        throwIfScanAborted(options.signal);
        // The route guard's own verdict on the navigation's host, re-checked
        // at request time, refused it with a declared target cause: the same
        // answer the scan gate gives for that host before a visit, so the
        // same error, not a navigation failure nothing attributes. Only when
        // the navigation failed with the error the guard's abort produces.
        if (mainFrameNavigationGuardRefusal !== null && chromiumNetErrorCode(error) === "ERR_FAILED") {
          console.error("Scan navigation failed", {
            reason: "route guard refused the navigation",
            declaredCause: mainFrameNavigationGuardRefusal.failureCause ?? null
          });
          throw mainFrameNavigationGuardRefusal;
        }
        const failure = classifyNavigationFailure(error, scanProxy.blockedTargets, navigationEndpoints, {
          scannerAbortedNavigation: scannerAbortedMainFrameNavigation,
          proxyRecordIncomplete: proxyRecordIncomplete(scanProxy.getDiagnostics(), scanProxy.blockedTargets)
        });
        if (failure === "private-target") {
          throw new PublicScanError("The page could not be loaded because it resolved to a local or private network address.", 400, "private-target");
        }
        if (failure === "page-load-timeout") {
          throw navigationTimeoutError(navigationTimeoutMs);
        }
        // Navigation failures (TLS/HTTP2 errors, connection resets, sites that
        // refuse automated browsers) would otherwise be scrubbed to the opaque
        // "Scan failed. Check the target URL" 500, which reads as an invalid-URL
        // error. Surface them as an honest load failure. Log only the
        // failure reason. The raw Playwright message embeds the
        // full URL (query string included), which must never reach the logs.
        const declaredCause =
          failure === "page-load-failed" || failure === "page-is-download" ? failure : null;
        console.error("Scan navigation failed", {
          reason: navigationFailureReason(error),
          declaredCause
        });
        // The site answered with a file, not a page: its own answer, the same
        // every time, so its sentence gives no retry advice.
        if (failure === "page-is-download") {
          throw new PublicScanError(PAGE_IS_DOWNLOAD_MESSAGE, 422, "page-is-download");
        }
        // The failure the scanner can attribute to the site declares
        // page-load-failed. Every other navigation failure (the scanner's own
        // proxy or route refusing, a resolver failure, a browser that closed)
        // stays cause-less and says that nothing established which side
        // failed.
        if (failure === "page-load-failed") {
          throw new PublicScanError(PAGE_LOAD_FAILED_MESSAGE, 502, "page-load-failed");
        }
        throw new PublicScanError(UNATTRIBUTED_NAVIGATION_FAILURE_MESSAGE, 502);
      });
    // The first document's status. A script navigation can still replace that
    // document before the subject is frozen, so this is only the fallback for
    // the subject's status below, never a status on its own.
    const navigationResponseStatus = response?.status() ?? null;

    options.onProgress?.("collecting");
    // The navigation itself already succeeded: a failed `goto` throws above and
    // the visit never reaches here. What follows waits for the page to go
    // QUIET, which is a different question.
    //
    // Conflating the two failed the whole run whenever an ordinary dynamic site
    // kept polling, streaming, or beaconing past the observation window, which
    // is most of the modern web and was a third of all scans. A page that is
    // still working is not a page that failed to load, and reporting it as one
    // discarded every real observation the visit had already made.
    //
    // So the navigation fact stays true, and the page staying active is
    // recorded as what it is: the observation window closed first, and the
    // counts below are a lower bound. Every report already carries that
    // lower-bound disclosure, and this warning names the specific reason.
    // Deliberately NOT fed to the subject classifier either: a page that is
    // still busy is not evidence of a challenge, and treating it as one is how
    // an ordinary title on an ordinary dynamic site would become a block-page
    // verdict. Status and page-body signatures carry that judgement instead.
    const navigationSettled = true;
    await withScanTimeout(page.waitForLoadState("networkidle", { timeout: scanTimeout(started, NETWORK_IDLE_TIMEOUT_MS) }), started).catch(
      (error) => {
        throwIfScanAborted(options.signal);
        if (isScanBudgetError(error)) throw error;
        warnings.add("The page did not reach network idle before the scan window ended.");
      }
    );

    await settleRoutedRequests(inFlightRouteHandlers, started, options.signal);
    const navigationRequest = passiveNavigation.latestResponseRequest;
    const eligibleGpcRequest =
      navigationRequest?.isNavigationRequest() === true &&
      navigationRequest.resourceType() === "document" &&
      measurementKernel.phaseForRequest(navigationRequest) === passivePhaseId
        ? navigationRequest
        : null;
    const pendingGpcReadback = await captureGpcReadback({
      page,
      request: eligibleGpcRequest,
      started,
      signal: options.signal
    });
    // Initial HTTP redirects are part of the passive navigation and may
    // legitimately establish the site being measured. Freeze that subject now,
    // before any scripted consent click can navigate elsewhere and accidentally
    // promote the destination into the scanner's active-interaction scope.
    const trustedSubjectCandidate = safeParseUrl(page.url());
    const trustedSubjectUrl =
      trustedSubjectCandidate &&
      (trustedSubjectCandidate.protocol === "http:" || trustedSubjectCandidate.protocol === "https:")
        ? trustedSubjectCandidate.toString()
        : targetUrl.toString();
    const trustedSubjectHostname = safeParseUrl(trustedSubjectUrl)!.hostname;
    const sameSubject = () => sameScanSubjectUrl(page.url(), trustedSubjectUrl);
    const usableDocument = () => sameSubject() && (!latestDocument || latestDocument.status < 400);
    // The HTTP status of the frozen subject's document, read in the same
    // synchronous step as its URL. Every status consumer reads this one value:
    // the subject classifier, the failed-load gate on the consent, keystroke and
    // policy probes, the HTTP warning, r2 `qualityFacts.status` and v1
    // `summary.status`. `redirectedTo()` is set by then for every redirect hop.
    const responseStatus = frozenSubjectDocumentStatus(
      passiveNavigation.documentResponses.map(({ request, url, status }) => ({
        url,
        status,
        redirected: request.redirectedTo() !== null
      })),
      trustedSubjectUrl,
      navigationResponseStatus
    );
    const [trustedSubjectPageTitleRead, trustedSubjectPageTextRead] = await Promise.all([
      withScanTimeout(
        collectBoundedPageTitle(page, boundedPageCollectorKey),
        started
      ).catch((error) => {
        if (isScanBudgetError(error)) throw error;
        return { value: "", truncated: false };
      }),
      withScanTimeout(
        collectBoundedPageContentText(
          page,
          options.forceMissingPageSubjectCollectorForTests
            ? `${boundedPageCollectorKey}-missing`
            : boundedPageCollectorKey
        ),
        started
      ).catch((error) => {
        if (isScanBudgetError(error)) throw error;
        return { value: "", truncated: true, available: false };
      })
    ]);
    // Nothing may await between this hook and the boundary read below.
    if (options.beforePassiveShieldsBoundaryForTests) await options.beforePassiveShieldsBoundaryForTests(page);
    const trustedSubjectPageTitle = trustedSubjectPageTitleRead.value;
    // The passive Shields boundary, read in one synchronous step. A request is
    // recorded at Playwright's request event but classified only after its
    // public-host check, so one issued just before this instant can be recorded
    // yet unclassified. It is then a straggler, like one recorded after the
    // boundary, and stays out of the classified set the match recount uses.
    const shieldsClassifiedBoundaryRequestIds = new Set<number>();
    const trustedSubjectRequestIds = new Set(
      networkRecorder
        .publicRecords(trustedSubjectHostname, (record, request) => {
          if (shieldsClassifiedRequests.has(request)) shieldsClassifiedBoundaryRequestIds.add(record.id);
          return record;
        })
        .map((record) => record.id)
    );
    const trustedSubjectShieldsFacts = {
      requestsEvaluated: shieldsRequestsEvaluated,
      requestsMatched: shieldsRequestsMatched,
      requestsActuallyBlocked: shieldsBlockedRequestCount
    };
    const pageSubjectState = classifyPageSubject({
      pageTitle: trustedSubjectPageTitle,
      pageText: trustedSubjectPageTextRead.value,
      pageTextAvailable: trustedSubjectPageTextRead.available,
      status: responseStatus,
      navigationSettled,
      totalRequests: trustedSubjectRequestIds.size
    });
    const suspectedChallengeOrSoftBlock =
      pageSubjectState === SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_STATE;
    const pageSubjectUnverified = pageSubjectState === PAGE_SUBJECT_UNVERIFIED_STATE;
    const httpLoadFailed = responseStatus !== null && responseStatus >= 400;
    const pageSubjectInvalid =
      httpLoadFailed ||
      suspectedChallengeOrSoftBlock ||
      pageSubjectUnverified;
    if (pageSubjectUnverified) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: passivePhaseId,
        kind: "dropped",
        count: 1,
        detail: PAGE_SUBJECT_CAPTURE_LOSS_DETAIL
      });
    }

    // Kernel step 3 helpers. Weak banner-visibility moments plus the strong
    // CMP interpreters (TCF API in-page read, OneTrust consent cookie), each
    // mapped to the closed observed-state vocabulary before anything is
    // retained; raw CMP payloads never leave the read. Best-effort: a failed
    // read records its structured failure outcome and the scan continues.
    const probeConsentBannerVisibility =
      async (): Promise<ConsentVisibilityProbeOutcome> => {
        const args = consentVisibilityArgs(consentShadowRootCapability);
        let readableFrames = 0;
        let unreadableFrames = 0;
        let unreadableAttachedFrames = 0;
        let limited = false;
        const frames = page.frames();
        const hook = options.beforeConsentVisibilitySubframeEvaluationForTests;
        const read = (frame: Frame) => frame.evaluate(findVisibleConsentControl, args);
        const operation = (async () => {
          const deadline = Date.now() + 1_500;
          const first = await readFrameBatch(frames.slice(0, 1), read, 750, options.signal);
          if (first[0] === true || frames.length < 2) return first;
          const children = frames.slice(1);
          if (hook) for (const frame of children) await hook(frame);
          return [...first, ...await readFrameBatch(children, read, Math.max(1, deadline - Date.now()), options.signal)];
        })();
        const testLimit = options.consentVisibilityProbeTimeoutMsForTests;
        const results = testLimit === undefined
          ? await withScanTimeout(operation, started)
          : await withScanDeadline(operation, Date.now(), Math.max(1, Math.floor(testLimit)), scanTimeoutError);
        for (const [i, visible] of results.entries()) {
          if (visible === null) {
            unreadableFrames++;
            if (!frames[i].isDetached()) unreadableAttachedFrames++;
          } else {
            readableFrames++;
            if (visible === "limited") limited = true;
            if (visible === true) return { visible: true, calibrationUsable: true, unreadFramesDetached: true };
          }
        }
        if (readableFrames === 0) {
          return { visible: null, calibrationUsable: false, unreadFramesDetached: unreadableAttachedFrames === 0 };
        }
        return {
          visible: false,
          calibrationUsable: unreadableFrames === 0 && !limited,
          unreadFramesDetached: unreadableAttachedFrames === 0 && !limited,
          limited
        };
      };
    const recordBannerMoment = async (
      moment: BannerTransitionR2["observations"][number]["moment"],
      phaseId: number
    ): Promise<void> => {
      try {
        const { visible, unreadFramesDetached } = await probeConsentBannerVisibility();
        if (visible === null) return;
        // "Not visible" claims every frame that could show a banner was
        // searched. A negative read that lost a frame still attached could
        // have missed the banner there, and would complete a before/after
        // transition the page never showed, so the moment is left out, as a
        // read of no frame is. Without the after-click moment the choice
        // state derives unavailable. No capture loss: strong interpreter reads
        // settle the choice without any banner moment, and a family loss
        // would censor consent verification they had already established.
        if (visible === false && !unreadFramesDetached) return;
        // The validator requires strictly increasing moments; guard the
        // degenerate same-millisecond probe pair.
        const lastAtMs = bannerObservations[bannerObservations.length - 1]?.atMs ?? -1;
        bannerObservations.push({ moment, phaseId, atMs: Math.max(measurementKernel.elapsed(), lastAtMs + 1), visible });
      } catch (error) {
        throwIfScanAborted(options.signal);
        if (!isScanBudgetError(error)) throw error;
      }
    };
    const recordConsentStateReadback = async (phaseId: number): Promise<void> => {
      let tcf: TcfApiReadOutcome;
      try {
        tcf = await withScanTimeout(page.evaluate(readTcfApiState, TCF_READ_TIMEOUT_MS), started);
      } catch (error) {
        throwIfScanAborted(options.signal);
        tcf = isScanBudgetError(error) ? { status: "timeout" } : { status: "error" };
      }
      consentReadState.sequence += 1;
      consentObservations.push({
        phaseId,
        method: TCF_API_METHOD,
        ...(tcf.status === "read"
          ? { observed: tcfObservedState(tcf), result: { outcome: "read" as const, sequence: consentReadState.sequence } }
          : tcf.status === "unavailable"
            ? { observed: null, result: { outcome: "unreadable" as const, sequence: consentReadState.sequence } }
            : tcf.status === "timeout"
              ? {
                  observed: null,
                  result: { outcome: "timeout" as const, sequence: consentReadState.sequence, errorCode: "api-timeout" as const }
                }
              : {
                  observed: null,
                  result: {
                    outcome: "error" as const,
                    sequence: consentReadState.sequence,
                    errorCode: "interpreter-threw" as const
                  }
                })
      });

      let oneTrustRead: ReturnType<typeof registeredOneTrustChoice> | undefined;
      try {
        const currentUrl = page.url();
        const currentHostname = safeParseUrl(currentUrl)?.hostname ?? targetUrl.hostname;
        // Ask for the cookies that APPLY to this exact page rather than every
        // cookie in the context: host, path, secure, and host-only scoping all
        // decide whether the site can actually see a value, and re-deriving
        // that here would be a second, worse implementation of cookie matching.
        // A cookie set for another host or another path of the same
        // registrable domain does not speak for this page's registration.
        const contextCookies = await withScanTimeout(context!.cookies(currentUrl), started);
        oneTrustRead = registeredOneTrustChoice(contextCookies, currentHostname, isThirdParty);
      } catch (error) {
        throwIfScanAborted(options.signal);
        oneTrustRead = undefined;
      }
      consentReadState.sequence += 1;
      if (oneTrustRead === undefined) {
        consentObservations.push({
          phaseId,
          method: ONETRUST_COOKIE_METHOD,
          observed: null,
          result: { outcome: "error", sequence: consentReadState.sequence, errorCode: "interpreter-threw" }
        });
      } else if (oneTrustRead === null) {
        consentObservations.push({
          phaseId,
          method: ONETRUST_COOKIE_METHOD,
          observed: null,
          result: { outcome: "unreadable", sequence: consentReadState.sequence }
        });
      } else {
        const parsed = oneTrustRead;
        consentObservations.push(
          parsed.parsed
            ? {
                phaseId,
                method: ONETRUST_COOKIE_METHOD,
                observed: parsed.observed,
                result: { outcome: "read", sequence: consentReadState.sequence }
              }
            : {
                phaseId,
                method: ONETRUST_COOKIE_METHOD,
                observed: null,
                result: { outcome: "error", sequence: consentReadState.sequence, errorCode: "state-format-unrecognized" }
              }
        );
      }
    };
    const collectStorageSnapshot = async (phaseId: number, onTruncated?: () => void): Promise<StorageRecord[]> => {
      const collection = await collectStorageEntriesWithCoverage(page, boundedPageCollectorKey);
      if (collection.truncated) {
        truncatedStorage.add(phaseId);
        measurementKernel.recordCaptureLoss({
          family: "storage",
          phaseId,
          kind: "truncated",
          count: Math.max(1, collection.omittedCount),
          detail: "storage-snapshot"
        });
        onTruncated?.();
      }
      return collection.records;
    };

    // An HTTP-error top-level response does not reject goto, so the scan otherwise
    // completes and an error/block page reads as a low-tracker (falsely "private")
    // result. Surface it as a warning, and the headline/findings reframe it.
    if (httpLoadFailed) {
      warnings.add(`The page returned HTTP ${responseStatus}; this report reflects an error or block page, not a normal load.`);
    }
    if (suspectedChallengeOrSoftBlock) {
      warnings.add(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING);
    }
    if (pageSubjectUnverified) {
      warnings.add(PAGE_SUBJECT_UNVERIFIED_WARNING);
    }

    let consentInteractionLeftSubject = false;
    let consentBannerObserveCalibration:
      | ConsentBannerObserveCalibrationFact
      | undefined;
    const recordedConsentCoverageLosses = new Set<string>();
    const recordConsentCoverageLoss = (
      phaseId: number | null,
      kind: "cap" | "dropped",
      includeVerification: boolean
    ): void => {
      const record = (
        family: "detector-output" | "consent-verification",
        detail: "consent-banner" | "consent-verification"
      ) => {
        const key = `${family}:${phaseId ?? "none"}:${kind}`;
        if (recordedConsentCoverageLosses.has(key)) return;
        recordedConsentCoverageLosses.add(key);
        measurementKernel.recordCaptureLoss({
          family,
          phaseId,
          kind,
          count: 1,
          detail
        });
      };
      record("detector-output", "consent-banner");
      if (includeVerification) record("consent-verification", "consent-verification");
    };
    const markConsentInteractionSubjectLoss = (phaseId: number) => {
      if (consentInteractionLeftSubject) return;
      consentInteractionLeftSubject = true;
      warnings.add(sameSubject() ? CONSENT_RESPONSE_FAILED_WARNING : CONSENT_INTERACTION_LEFT_SUBJECT_WARNING);
      for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
        measurementKernel.recordCaptureLoss({ family, phaseId, kind: "dropped", count: 1 });
      }
      recordConsentCoverageLoss(phaseId, "dropped", verificationEnabled);
    };
    // The page left the recorded site before its state was kept, with no
    // consent interaction to blame. The probe's subject line is also added
    // where r2 records no family loss, so the second line is v1's only record
    // of the four families r2 drops here.
    let passiveSubjectLost = false;
    const markPassiveStateSubjectLoss = () => {
      if (passiveSubjectLost) return;
      passiveSubjectLost = true;
      warnings.add(ACTIVE_PROBE_SUBJECT_WARNING);
      warnings.add(PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING);
      for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
        measurementKernel.recordCaptureLoss({ family, phaseId: passivePhaseId, kind: "dropped", count: 1 });
      }
    };

    // Consent modes collect traffic on both sides of the interaction.
    // Read registered choice state only when verification is enabled.
    let consentPhaseId: number | null = null;
    const documentBeforeChoice = latestDocument;
    let passiveWorkerEvidence = false;
    if (payload.consentMode !== "observe" && !pageSubjectInvalid) {
      // Snapshot the passive-load boundary before any scripted interaction.
      // These reads are internal only; the legacy final snapshot and wire stay
      // exactly where they were.
      const [passiveCookies, passiveStorage, passiveFingerprint] = await Promise.all([
        capturePassiveBoundary(withScanTimeout(collectCookies(context, trustedSubjectHostname), started)),
        capturePassiveBoundary(withScanTimeout(collectStorageSnapshot(passivePhaseId), started)),
        capturePassiveBoundary(
          withScanTimeout(
            collectFingerprintObservationsWithCoverage(page.frames(), readWorkerRealmsAtFreeze()),
            started
          )
        )
      ]);
      if (!usableDocument()) {
        markPassiveStateSubjectLoss();
      } else {
        // Capture-loss details use the shared first-party semantic registry; the
        // phaseId already records WHICH boundary was lost.
        if (passiveCookies.ok) {
          passiveBoundary.cookies = true;
          passiveCookiesForTrustedSubject = passiveCookies.value;
          cookieSnapshots.push({ phaseId: passivePhaseId, records: passiveCookies.value });
        } else {
          measurementKernel.recordCaptureLoss({
            family: "cookies",
            phaseId: passivePhaseId,
            kind: passiveCookies.kind,
            count: 1,
            detail: "cookie-snapshot"
          });
        }
        if (passiveStorage.ok) {
          passiveBoundary.storage = true;
          passiveStorageForTrustedSubject = passiveStorage.value;
          storageSnapshots.push({ phaseId: passivePhaseId, records: passiveStorage.value });
        } else {
          measurementKernel.recordCaptureLoss({
            family: "storage",
            phaseId: passivePhaseId,
            kind: passiveStorage.kind,
            count: 1,
            detail: "storage-snapshot"
          });
        }
        const passiveFingerprintCoverage = passiveFingerprint.ok
          ? fingerprintFrameCoverageStatus(passiveFingerprint.value)
          : "failed";
        if (passiveFingerprint.ok && passiveFingerprint.value.readableFrames > 0) {
          passiveFingerprintObservations = passiveFingerprint.value.observations;
        }
        if (passiveFingerprint.ok) {
          passiveFingerprintWorkerRealmLoss = fingerprintWorkerRealmLoss(passiveFingerprint.value);
          passiveWorkerEvidence = passiveFingerprint.value.readableWorkerRealms > 0;
          passiveFingerprintSharedWorkersEndedAtOnce = passiveFingerprint.value.sharedWorkersEndedAtOnce;
        }
        // A passive read that withheld a summary (bounded listener attribution,
        // or an overflowed canvas or font-measurement bound) is not phase-pure
        // for the summaries it withheld: a later read of a fresh document could
        // otherwise credit a pre-consent recorder or canvas probe to the consent
        // phase. It stays an incomplete boundary like an unreadable frame, and
        // so does a read with an unread worker realm, whose passive-phase work
        // is unknown, or one beside shared workers that ended at once, whose
        // passive-phase work is unknown too. Each records its own loss: the
        // observer's for the realms it could not read, and the shared workers'
        // under their own detail.
        const passiveObserverComplete =
          passiveFingerprint.ok &&
          passiveFingerprintCoverage === "complete" &&
          passiveFingerprint.value.summaryWithheldFrames === 0 &&
          passiveFingerprintWorkerRealmLoss === 0;
        if (passiveObserverComplete && passiveFingerprintSharedWorkersEndedAtOnce === 0) {
          passiveBoundary.fingerprinting = true;
        } else {
          if (!passiveObserverComplete) {
            measurementKernel.recordCaptureLoss({
              family: "fingerprinting",
              phaseId: passivePhaseId,
              kind: passiveFingerprint.ok ? "dropped" : passiveFingerprint.kind,
              count: passiveFingerprint.ok ? Math.max(1, fingerprintObserverLossRealms(passiveFingerprint.value)) : 1,
              detail: "fingerprint-observer"
            });
          }
          if (passiveFingerprintSharedWorkersEndedAtOnce > 0) {
            measurementKernel.recordCaptureLoss({
              family: "fingerprinting",
              phaseId: passivePhaseId,
              kind: "dropped",
              count: passiveFingerprintSharedWorkersEndedAtOnce,
              detail: FINGERPRINT_SHARED_WORKER_ENDED_DETAIL
            });
          }
        }
        if (MAX_SCAN_DURATION_MS - (Date.now() - started) >= CONSENT_CLICK_MIN_BUDGET_MS) {
          consentPhaseId = measurementKernel.beginPhase("consent-interaction");
          if (verificationEnabled) {
            await recordBannerMoment("before-interaction", consentPhaseId);
          }
        }
      }
    }

    const consentProbeState: { failure: ConsentProbeFailure | null } = { failure: null };
    // A choice was requested, the page loaded, and the phase still never began:
    // the only way to reach that is the budget check above. Record it, because
    // the synthesized `clicked: false` below is otherwise indistinguishable from
    // a completed search, and the disclosure would report "no recognizable
    // control was found" - a claim about the SITE - for a banner nothing ever
    // looked at. The detector already records skipped/budget-unavailable.
    if (payload.consentMode !== "observe" && !pageSubjectInvalid && !passiveSubjectLost && consentPhaseId === null) {
      consentProbeState.failure = "budget-unavailable";
    }
    const consentProbe =
      payload.consentMode === "observe" || pageSubjectInvalid || passiveSubjectLost
        ? undefined
        : consentPhaseId === null
          ? {
              summary: { mode: payload.consentMode as ConsentChoice, clicked: false },
              readableFrames: 0
            }
          : await withScanTimeout(
              applyConsentChoice(
                page,
                payload.consentMode,
                started,
                consentShadowRootCapability,
                usableDocument,
                options.beforeConsentSubframeEvaluationForTests
              ),
              started
            ).catch(
              (error): ConsentChoiceProbeOutcome => {
                consentProbeState.failure = isScanBudgetError(error) ? "budget-unavailable" : "scan-failed";
                return {
                  summary: { mode: payload.consentMode as ConsentChoice, clicked: false },
                  readableFrames: 0
                };
              }
            );
    const consentInteraction = consentProbe?.summary;
    if (consentPhaseId !== null && !usableDocument()) {
      markConsentInteractionSubjectLoss(consentPhaseId);
    }
    // A click landed but its settle wait was cut short, so post-choice traffic
    // may be under-recorded. That is capture loss, not a failed probe: the
    // click is real and reporting it as un-clicked would be the worse error.
    if (consentPhaseId !== null && consentProbe?.settleInterrupted === true) {
      for (const family of ["requests", "cookies", "storage"] as const) {
        measurementKernel.recordCaptureLoss({ family, phaseId: consentPhaseId, kind: "dropped", count: 1 });
      }
    }
    if (consentPhaseId !== null && consentProbeState.failure === null && consentProbe?.readableFrames === 0) {
      // A probe that never started because the budget ran out is not an
      // unreadable page. Both produce zero readable frames, so without the
      // explicit signal the budget case was reported as an engine failure and
      // the budget branch below could never be reached.
      consentProbeState.failure = consentProbe.budgetExhausted ? "budget-unavailable" : "engine-unavailable";
    }
    if (
      consentPhaseId !== null &&
      consentProbeState.failure === null &&
      consentInteraction?.clicked === false &&
      (consentProbe?.dispatchedControls ?? 0) > 0
    ) {
      // A click landed and nothing visibly reacted. The anti-decoy rule is why
      // that is not recorded as a click, but it is also not an empty search:
      // saying results reflect the pre-consent state would be false about a
      // page this visit demonstrably clicked.
      consentProbeState.failure = "dispatch-unconfirmed";
    }
    if (
      consentPhaseId !== null &&
      consentProbeState.failure === null &&
      consentInteraction?.clicked === false &&
      (consentProbe?.unreadableFrames ?? 0) > 0
    ) {
      // Some frame's search never returned a result. Reporting that as "no
      // recognizable control was found" is the exact inversion of what the
      // evidence supports for the most common cause, a control that reloads the
      // page on click: the search was cut short BY the thing it was looking for.
      //
      // But that cause has to be OBSERVED, not assumed. An ad-funded page whose
      // third-party iframes detach mid-probe produces the same unreadable-frame
      // count while the top document never moves, and claiming it did is a
      // false statement about the site made from a failure of the instrument.
      // The top-document navigation counter separates the two.
      consentProbeState.failure =
        (consentProbe?.mainFrameNavigations ?? 0) > 0 ? "search-interrupted" : "frames-unreadable";
    }
    if (consentProbeState.failure === null && !consentProbe?.summary.clicked && consentProbe?.limited) {
      consentProbeState.failure = "candidate-limit";
    }
    if (consentPhaseId !== null) {
      if (consentInteractionLeftSubject) {
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: "load-failed",
          phaseId: consentPhaseId
        });
        recordConsentCoverageLoss(consentPhaseId, "dropped", verificationEnabled);
      } else if (consentProbeState.failure === "budget-unavailable" || consentProbeState.failure === "candidate-limit") {
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: consentProbeState.failure === "candidate-limit" ? "evidence-cap-reached" : "budget-unavailable",
          phaseId: consentPhaseId
        });
        recordConsentCoverageLoss(consentPhaseId, "cap", verificationEnabled);
      } else if (consentProbeState.failure === "search-interrupted") {
        // Partial, not failed: frames WERE read, the page just stopped standing
        // still. Recording it keeps the run out of comparison eligibility for
        // the reason that actually applies.
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: "load-failed",
          phaseId: consentPhaseId
        });
        recordConsentCoverageLoss(consentPhaseId, "dropped", verificationEnabled);
      } else if (consentProbeState.failure === "frames-unreadable") {
        // Also partial, and for a different reason: nothing failed to LOAD.
        // The probe's own evaluation threw inside one or more frames, so the
        // search did not cover the page it claims to have searched.
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: "scan-failed",
          phaseId: consentPhaseId
        });
        recordConsentCoverageLoss(consentPhaseId, "dropped", verificationEnabled);
      } else if (
        consentProbeState.failure === "dispatch-unconfirmed" ||
        consentProbeState.failure === "scan-failed" ||
        consentProbeState.failure === "engine-unavailable"
      ) {
        // A search that threw, or that read no frame, is partial too, never
        // failed. The phase began, so the consent facts claim an attempt and
        // the after-interaction reads below still run in it: the detector
        // reported activity, and failed beside that attempt is a report the
        // r2 consent evaluator refuses, which failed the whole public scan.
        // Partial admits no engine-unavailable reason, and what was lost in
        // each case is the search's own evaluation, so all three say
        // scan-failed. The failure itself still names the v1 consent line.
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: "scan-failed",
          phaseId: consentPhaseId
        });
        recordConsentCoverageLoss(consentPhaseId, "dropped", verificationEnabled);
      } else {
        measurementKernel.setDetector("consent-banner", "complete", { phaseId: consentPhaseId });
      }
    } else if ((pageSubjectInvalid || passiveSubjectLost) && payload.consentMode !== "observe") {
      measurementKernel.setDetector("consent-banner", "skipped", { reason: "load-failed" });
      recordConsentCoverageLoss(null, "dropped", verificationEnabled);
    } else if (payload.consentMode !== "observe") {
      measurementKernel.setDetector("consent-banner", "skipped", { reason: "budget-unavailable" });
      recordConsentCoverageLoss(null, "cap", verificationEnabled);
    } else if (verificationFlagOn && !pageSubjectInvalid) {
      // Observe mode with the verification flag on performs ONE non-mutating
      // banner-visibility read so the always-on detector reflects a real
      // detection (the r2 builder rejects a probe-disabled default). The
      // boolean is retained only in the process-local calibration envelope;
      // observe-mode public runs still carry no consent evidence by schema.
      try {
        const visibility = await probeConsentBannerVisibility();
        const { visible } = visibility;
        if (!usableDocument()) {
          markPassiveStateSubjectLoss();
          measurementKernel.setDetector("consent-banner", "partial", { reason: "load-failed", phaseId: passivePhaseId });
          recordConsentCoverageLoss(passivePhaseId, "dropped", false);
          warnings.add(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING);
        } else if (visible === null) {
          measurementKernel.setDetector("consent-banner", "failed", {
            reason: "engine-unavailable",
            phaseId: passivePhaseId
          });
          recordConsentCoverageLoss(passivePhaseId, "dropped", false);
          warnings.add(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING);
        } else if (!visibility.calibrationUsable) {
          measurementKernel.setDetector("consent-banner", "partial", {
            reason: visibility.limited ? "evidence-cap-reached" : "scan-failed",
            phaseId: passivePhaseId
          });
          recordConsentCoverageLoss(passivePhaseId, visibility.limited ? "cap" : "dropped", false);
          warnings.add(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING);
        } else {
          consentBannerObserveCalibration = {
            detector: "consent-banner",
            method: "banner-visibility@1",
            phaseId: passivePhaseId,
            outcome: "complete",
            visible
          };
          measurementKernel.setDetector("consent-banner", "complete", { phaseId: passivePhaseId });
        }
      } catch (error) {
        throwIfScanAborted(options.signal);
        if (!isScanBudgetError(error)) throw error;
        measurementKernel.setDetector("consent-banner", "skipped", {
          reason: "budget-unavailable",
          phaseId: passivePhaseId
        });
        recordConsentCoverageLoss(passivePhaseId, "cap", false);
        // Each incomplete read takes the line: v1 carries no consent evidence
        // in observe mode and no detector ledger, so it is v1's only record
        // that r2 withholds the consent-banner claim here.
        warnings.add(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING);
      }
    } else if (pageSubjectInvalid) {
      measurementKernel.setDetector("consent-banner", "skipped", { reason: "load-failed" });
      recordConsentCoverageLoss(null, "dropped", false);
    } else {
      // Observe mode without the verification flag performs no banner
      // interaction or detection in v1. Recorded honestly; such runs are not
      // r2 emission candidates until the flag enables the visibility read.
      measurementKernel.setDetector("consent-banner", "skipped", { reason: "probe-disabled" });
    }
    throwIfScanAborted(options.signal);
    if (consentInteraction) {
      warnings.add(consentInteractionWarning(consentInteraction, consentProbeState.failure));
    }
    if (verificationEnabled && consentPhaseId !== null && !consentInteractionLeftSubject) {
      const bannerObservationCheckpoint = bannerObservations.length;
      const consentObservationCheckpoint = consentObservations.length;
      await recordBannerMoment("after-interaction", consentPhaseId);
      await recordConsentStateReadback(consentPhaseId);
      if (!usableDocument()) {
        // A navigation can race either interpreter read. Neither observation may
        // be attributed to the subject frozen before the interaction.
        bannerObservations.splice(bannerObservationCheckpoint);
        consentObservations.splice(consentObservationCheckpoint);
        markConsentInteractionSubjectLoss(consentPhaseId);
        measurementKernel.setDetector("consent-banner", "partial", {
          reason: "load-failed",
          phaseId: consentPhaseId
        });
      }
    }

    const stateSnapshotPhaseId = consentPhaseId ?? passivePhaseId;
    let subjectStateTrusted =
      !passiveSubjectLost && !consentInteractionLeftSubject && (pageSubjectInvalid ? sameSubject() : usableDocument());
    if (!subjectStateTrusted) {
      if (consentPhaseId !== null) {
        markConsentInteractionSubjectLoss(consentPhaseId);
      } else {
        markPassiveStateSubjectLoss();
      }
    }

    let tentativePageTitle = trustedSubjectPageTitle;
    let tentativePageTitleTruncated = trustedSubjectPageTitleRead.truncated;
    let tentativeFinalUrl = trustedSubjectUrl;
    let tentativeCookies: CookieRecord[] = [];
    let tentativeStorage: PassiveBoundaryOutcome<StorageRecord[]> = { ok: false, kind: "dropped" };
    // Whether this state read's storage collection was cut at its bounds. The
    // collection records its truncated loss itself, whether or not the bundle
    // is committed below, so the v1 line follows this flag, not the commit.
    let finalStorageReadTruncated = false;
    let tentativeFingerprintCollection: FingerprintObservationCollection = {
      observations: { events: [], detections: [] },
      attemptedFrames: 0,
      readableFrames: 0,
      listenerAttributionLostFrames: 0,
      canvasEvidenceBoundedFrames: 0,
      canvasFontEvidenceBoundedFrames: 0,
      summaryWithheldFrames: 0,
      attemptedWorkerRealms: 0,
      readableWorkerRealms: 0,
      sharedWorkersEndedAtOnce: 0
    };
    let tentativeScreenshot: string | null = null;
    let tentativePolicyLinks: PolicyLinkCandidate[] = [];
    let tentativePolicyLinksTruncated = false;
    // The link collection FAILED, as opposed to finding nothing. Publishing
    // those two the same way is how an instrument failure became a statement
    // about the site.
    let tentativePolicyLinksFailed = false;

    if (subjectStateTrusted) {
      const titleRead = await withScanTimeout(
        collectBoundedPageTitle(page, boundedPageCollectorKey),
        started
      ).catch((error) => {
        if (isScanBudgetError(error)) throw error;
        return { value: "", truncated: false };
      });
      tentativePageTitle = titleRead.value;
      tentativePageTitleTruncated = titleRead.truncated;
      if (options.duringSubjectStateReadsForTests) await options.duringSubjectStateReadsForTests(page);
      tentativeCookies = await withScanTimeout(collectCookies(context, trustedSubjectHostname), started);
      tentativeStorage = await capturePassiveBoundary(
        withScanTimeout(
          collectStorageSnapshot(stateSnapshotPhaseId, () => {
            finalStorageReadTruncated = true;
          }),
          started
        )
      );
      tentativeFingerprintCollection = await withScanTimeout(
        collectFingerprintObservationsWithCoverage(page.frames(), readWorkerRealmsAtFreeze()),
        started
      );
      // The seam observes the read the scanner just made: a copy, handed
      // over synchronously, so a hook can neither alter nor delay it.
      if (seam !== null) seam.finalFingerprintRead(tentativeFingerprintCollection);
      tentativeScreenshot = await withScanTimeout(
        page
          .screenshot({ type: "jpeg", quality: 62, fullPage: false, timeout: 3_000 })
          .then((buffer) => `data:image/jpeg;base64,${buffer.toString("base64")}`)
          .catch(() => null),
        started
      );
      // A bare catch here made every failure of this read indistinguishable
      // from a page that offers no policy link, and the probe published the
      // second: a claim about the SITE for a failure of the INSTRUMENT. The
      // sibling title read above already rethrows a budget error; this one is
      // the outlier. Other failures are recorded as a failed collection so the
      // detector can say what actually happened.
      const policyLinkCollection = await withScanTimeout(
        collectPrivacyPolicyLinks(page, boundedPageCollectorKey),
        started
      ).catch((error) => {
        if (isScanBudgetError(error)) throw error;
        tentativePolicyLinksFailed = true;
        return { links: [] as PolicyLinkCandidate[], truncated: false };
      });
      tentativePolicyLinks = policyLinkCollection.links;
      tentativePolicyLinksTruncated = policyLinkCollection.truncated;
      tentativeFinalUrl = page.url();

      // Every page-bound read above is tentative. A navigation can race any
      // await; commit the bundle only if the exact origin frozen before the
      // consent interaction is still active after the last read.
      if (!(pageSubjectInvalid ? sameSubject() : usableDocument())) {
        subjectStateTrusted = false;
        if (consentPhaseId !== null) {
          markConsentInteractionSubjectLoss(consentPhaseId);
        } else {
          markPassiveStateSubjectLoss();
        }
      }
    }

    const pageTitle = subjectStateTrusted ? tentativePageTitle : trustedSubjectPageTitle;
    const pageTitleTruncated = subjectStateTrusted
      ? tentativePageTitleTruncated
      : trustedSubjectPageTitleRead.truncated;
    const finalUrl = subjectStateTrusted ? tentativeFinalUrl : trustedSubjectUrl;
    const finalParsed = safeParseUrl(finalUrl) ?? targetUrl;
    const cookies = subjectStateTrusted ? tentativeCookies : passiveCookiesForTrustedSubject ?? [];
    const finalStorage = subjectStateTrusted
      ? tentativeStorage
      : passiveStorageForTrustedSubject !== null
        ? ({ ok: true, value: passiveStorageForTrustedSubject } as const)
        : ({ ok: false, kind: "dropped" } as const);
    const storage = finalStorage.ok ? finalStorage.value : [];
    const fingerprintCollection: FingerprintObservationCollection = subjectStateTrusted
      ? tentativeFingerprintCollection
      : {
          observations: passiveFingerprintObservations ?? { events: [], detections: [] },
          attemptedFrames: passiveBoundary.fingerprinting ? 1 : 0,
          readableFrames: passiveBoundary.fingerprinting ? 1 : 0,
          // passiveBoundary.fingerprinting is set only for a passive read that
          // withheld no summary, left no worker realm unread and saw no
          // shared worker end at once. A passive read that saw one has
          // recorded its loss at its own phase, and its count reaches the v1
          // line through passiveFingerprintSharedWorkersEndedAtOnce, so the
          // stand-in counts none.
          listenerAttributionLostFrames: 0,
          canvasEvidenceBoundedFrames: 0,
          canvasFontEvidenceBoundedFrames: 0,
          summaryWithheldFrames: 0,
          attemptedWorkerRealms: 0,
          readableWorkerRealms: 0,
          sharedWorkersEndedAtOnce: 0
        };
    // A document replacement resets the observer counters. A cumulative
    // delta would erase the first read or charge it to the wrong phase.
    const brokenContinuity = subjectStateTrusted && lostDocument();
    // Sum only disjoint documents. A shared worker can survive a reload
    // and a child can vanish while others retain cumulative counters.
    const separateReads = brokenContinuity && documentBeforeChoice !== latestDocument &&
      !passiveWorkerEvidence && fingerprintCollection.readableWorkerRealms === 0 &&
      passiveBoundary.fingerprinting && passiveFingerprintObservations !== null;
    const fingerprintObservations = brokenContinuity && passiveFingerprintObservations
      ? joinDocumentObservations(passiveFingerprintObservations, fingerprintCollection.observations, separateReads)
      : fingerprintCollection.observations;
    const fingerprintFrameCoverage = fingerprintFrameCoverageStatus(fingerprintCollection);
    // Every frame was read, but at least one withheld its listener-coverage
    // summaries. The retained detections and counts publish; the family is
    // still incomplete, so it records the same loss and partial detector as a
    // partially readable page.
    const fingerprintListenerAttributionLost = fingerprintCollection.listenerAttributionLostFrames > 0;
    // The same for a frame that withheld its canvas or canvas-font summary
    // when a canvas or font-measurement bound overflowed.
    const fingerprintCanvasEvidenceBounded = fingerprintCollection.canvasEvidenceBoundedFrames > 0;
    const fingerprintCanvasFontEvidenceBounded = fingerprintCollection.canvasFontEvidenceBoundedFrames > 0;
    const fingerprintSummaryWithheld = fingerprintCollection.summaryWithheldFrames > 0;
    // Worker realms of the final read that ran page code and could not be
    // read, shared workers included. The readable ones' evidence publishes,
    // and the family is incomplete exactly as for a partially readable page.
    const fingerprintWorkerRealmsLost = fingerprintWorkerRealmLoss(fingerprintCollection) > 0;
    // Shared workers the attacher never reached that ended at once by the
    // final read (fingerprint-observer@10): none of the realms above, and
    // still an incomplete family (owner call 3b).
    const fingerprintSharedWorkersEndedAtOnce = fingerprintCollection.sharedWorkersEndedAtOnce;
    // v2 carries this as a `fingerprinting` capture loss in its quality facts.
    // v1 has no quality block, so without a warning a run whose observer never
    // executed looks exactly like a run that looked and found nothing, and the
    // report publishes an unhedged "No fingerprint-like API calls observed".
    // An unreadable frame keeps the frame warning, which already covers any
    // withheld summary beside it. When every frame was read and only a
    // summary was withheld, that warning would be false, so a line per cause
    // says what was lost (a frame can carry two); v1 readers censor all of
    // them alike.
    if (brokenContinuity || fingerprintFrameCoverage !== "complete") {
      warnings.add(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING);
    } else {
      if (fingerprintListenerAttributionLost) warnings.add(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING);
      if (fingerprintCanvasEvidenceBounded) warnings.add(FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING);
      if (fingerprintCanvasFontEvidenceBounded) warnings.add(FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING);
    }
    // Neither line above is true of a worker, and a run can carry either
    // beside a worker loss, so the worker line stands on its own. It follows
    // both reads: r2 records an unread worker realm at the passive boundary
    // as that boundary's loss even when every worker is read at the final
    // read, and v1 must withhold what r2 withholds.
    if (fingerprintWorkerRealmsLost || passiveFingerprintWorkerRealmLoss > 0) {
      warnings.add(FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING);
    }
    // Shared workers that ended at once have their own line, apart from the
    // worker line, which would say more than is known of them. It also
    // follows both reads, with the larger count: the set only grows from one
    // read to the next, and the final read can be the passive one's stand-in.
    const sharedWorkersEndedAtOnceForWarning = Math.max(
      fingerprintSharedWorkersEndedAtOnce,
      passiveFingerprintSharedWorkersEndedAtOnce
    );
    if (sharedWorkersEndedAtOnceForWarning > 0) {
      warnings.add(fingerprintSharedWorkersEndedAtOnceWarning(sharedWorkersEndedAtOnceForWarning));
    }
    const fingerprintCoverageIncomplete =
      fingerprintFrameCoverage === "partial" ||
      brokenContinuity ||
      fingerprintSummaryWithheld ||
      fingerprintWorkerRealmsLost ||
      fingerprintSharedWorkersEndedAtOnce > 0 ||
      (consentPhaseId !== null && !passiveBoundary.fingerprinting);
    const canAttributeConsentFingerprinting =
      subjectStateTrusted && (consentPhaseId === null || passiveBoundary.fingerprinting);
    const fingerprintAttribution = separateReads
      ? {
          detections: [
            ...passiveFingerprintObservations!.detections.map(d => ({ ...d, phaseId: passivePhaseId })),
            ...fingerprintCollection.observations.detections.map(d => ({ ...d, phaseId: stateSnapshotPhaseId }))
          ],
          attributionIncomplete: false
        }
      : subjectStateTrusted
      ? canAttributeConsentFingerprinting
        ? phaseAwareDetections(
            fingerprintObservations.detections,
            passiveFingerprintObservations?.detections ?? null,
            passivePhaseId,
            stateSnapshotPhaseId
          )
        : { detections: [], attributionIncomplete: false }
      : {
          detections: (passiveFingerprintObservations?.detections ?? []).map((detection) => ({
            ...detection,
            phaseId: passivePhaseId
          })),
          attributionIncomplete: false
        };
    if (pageTitleTruncated) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: stateSnapshotPhaseId,
        kind: "truncated",
        count: 1,
        detail: "page-title"
      });
    }
    if (fingerprintAttribution.attributionIncomplete) {
      // The observer exposes cumulative heuristic summaries. If a summary
      // changed across a phase boundary but cannot be losslessly differenced,
      // retain the known passive record and censor the unknown later portion
      // instead of assigning the cumulative total to the passive phase.
      measurementKernel.recordCaptureLoss({
        family: "fingerprinting",
        phaseId: stateSnapshotPhaseId,
        kind: "dropped",
        count: 1,
        detail: "fingerprint-observer"
      });
    }
    // Every non-complete coverage, not only "partial". A "failed" observer read
    // zero frames, which is the strongest possible reason to hedge, yet it
    // recorded no capture loss: evaluateQuality builds byFamily strictly from
    // the loss ledger, familyCensoredOnRun consults byFamily first on recorded
    // v2 quality, and the report then published "No fingerprint-like API calls
    // observed" at ok level for a page that defeated the instrument. The v1
    // warning above already covers both states; the r2 facts now agree with it.
    if (
      subjectStateTrusted &&
      (brokenContinuity || fingerprintFrameCoverage !== "complete" || fingerprintSummaryWithheld || fingerprintWorkerRealmsLost)
    ) {
      measurementKernel.recordCaptureLoss({
        family: "fingerprinting",
        phaseId: stateSnapshotPhaseId,
        kind: "dropped",
        count: Math.max(1, fingerprintObserverLossRealms(fingerprintCollection)),
        detail: "fingerprint-observer"
      });
    }
    // Their own detail beside the observer's, never in its count: the
    // fingerprinting family is incomplete for them, and a partial detector
    // may rest on this loss alone (detector-obligations-v3).
    if (subjectStateTrusted && fingerprintSharedWorkersEndedAtOnce > 0) {
      measurementKernel.recordCaptureLoss({
        family: "fingerprinting",
        phaseId: stateSnapshotPhaseId,
        kind: "dropped",
        count: fingerprintSharedWorkersEndedAtOnce,
        detail: FINGERPRINT_SHARED_WORKER_ENDED_DETAIL
      });
    }
    if (subjectStateTrusted) {
      cookieSnapshots.push({ phaseId: stateSnapshotPhaseId, records: cookies });
      if (finalStorage.ok) {
        storageSnapshots.push({ phaseId: stateSnapshotPhaseId, records: storage });
      } else {
        measurementKernel.recordCaptureLoss({
          family: "storage",
          phaseId: stateSnapshotPhaseId,
          kind: finalStorage.kind,
          count: 1,
          detail: "storage-snapshot"
        });
      }
    }
    // v1 publishes only this read's storage, with no quality block, so without
    // a line an unread or cut list reads as the page's whole storage. Added
    // exactly where r2 records this read's storage-snapshot loss: a committed
    // read that failed, or a read cut at its bounds (recorded as it ran, so
    // also when the page then left and the bundle was not committed).
    if ((subjectStateTrusted && !finalStorage.ok) || finalStorageReadTruncated) {
      warnings.add(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING);
    }
    if (!subjectStateTrusted) {
      measurementKernel.recordCaptureLoss({
        family: "fingerprinting",
        phaseId: stateSnapshotPhaseId,
        kind: "dropped",
        count: 1,
        detail: "fingerprint-observer"
      });
      // With the state unread, the passive read stands in for it and
      // publishes whenever it read a frame, complete or not (a complete
      // boundary always did): the detector reported activity with the later
      // state lost. Recorded failed beside a readable but incomplete passive
      // read, the r2 evaluator refused the report and the whole public scan
      // failed. With no frame read there, nothing publishes and it stays failed.
      measurementKernel.setDetector("fingerprint-heuristics", passiveFingerprintObservations !== null ? "partial" : "failed", {
        reason: "load-failed",
        phaseId: stateSnapshotPhaseId
      });
    } else if (fingerprintFrameCoverage === "failed" && fingerprintCollection.readableWorkerRealms === 0) {
      measurementKernel.setDetector("fingerprint-heuristics", "failed", {
        reason: "engine-unavailable",
        phaseId: stateSnapshotPhaseId
      });
    } else if (
      // No frame was readable, but a worker realm was, and its evidence
      // publishes: the detector reported activity with the frames lost, as
      // for a partly readable page. Recorded failed beside that evidence, the
      // r2 evaluator refused the report and the whole public scan failed.
      fingerprintFrameCoverage === "failed" ||
      fingerprintCoverageIncomplete ||
      fingerprintAttribution.attributionIncomplete
    ) {
      measurementKernel.setDetector("fingerprint-heuristics", "partial", {
        reason: "scan-failed",
        phaseId: stateSnapshotPhaseId
      });
    } else {
      measurementKernel.setDetector("fingerprint-heuristics", "complete", { phaseId: stateSnapshotPhaseId });
    }
    const screenshot = subjectStateTrusted ? tentativeScreenshot : null;
    throwIfScanAborted(options.signal);
    // Warn only for actual private/local-address guard blocks here. Other
    // outcomes must not be mislabeled as private-network targets; upstream
    // forwarding failures receive separate conservative quality accounting
    // after every probe has finished below.

    // Privacy-policy link candidates were part of the tentatively captured
    // trusted-subject bundle above. The policy page itself is visited later
    // from this frozen list, after the request log has been snapshotted, so
    // its requests never enter the measured visit.
    const policyLinks = subjectStateTrusted ? tentativePolicyLinks : [];
    const policyLinksTruncated = subjectStateTrusted && tentativePolicyLinksTruncated;
    const policyLinksFailed = subjectStateTrusted && tentativePolicyLinksFailed;

    // Kernel step 3 (flag-gated): one post-choice reload to read the site's
    // REGISTERED consent state from a fresh document. It runs in its own
    // measurement phase whose traffic is excluded from the v1 request log
    // (recordRequest skips the phase; the warning below discloses it), after
    // the v1 evidence snapshots so the frozen wire is untouched, and before
    // the active-probe phase per the r2 phase-plan ordering. Only a really
    // clicked control has a registration to verify.
    let postConsentReloadLeftSubject = false;
    const markPostConsentReloadSubjectLoss = (phaseId: number) => {
      if (postConsentReloadLeftSubject) return;
      postConsentReloadLeftSubject = true;
      warnings.add(sameSubject() ? CONSENT_RELOAD_FAILED_WARNING : CONSENT_RELOAD_SUBJECT_WARNING);
      measurementKernel.recordCaptureLoss({
        family: "consent-verification",
        phaseId,
        kind: "dropped",
        count: 1
      });
    };
    if (
      verificationEnabled &&
      consentPhaseId !== null &&
      consentInteraction?.clicked === true &&
      subjectStateTrusted
    ) {
      const reloadBudgetAvailable = MAX_SCAN_DURATION_MS - (Date.now() - started) >= CONSENT_RELOAD_MIN_BUDGET_MS;
      if (reloadBudgetAvailable) {
        // The r2 phase order puts this excluded v1 reload between retained
        // consent and active-probe traffic. Bracket it with monotonic quality
        // snapshots so only this interval can be subtracted at the final
        // request-evidence boundary.
        await settleRoutedRequests(inFlightRouteHandlers, started, options.signal);
        beforeExcludedReloadDiagnostics = snapshotScanEvidenceDiagnostics();
        const reloadPhaseId = measurementKernel.beginPhase("post-choice-reload");
        consentReadState.reloadPhaseId = reloadPhaseId;
        warnings.add(CONSENT_RELOAD_DISCLOSURE);
        try {
          // A URL ending in a fragment can make goto a same-document
          // navigation. Reload the GET document without replaying a POST.
          if (!usableDocument() || latestDocument?.method !== "GET") throw new Error("Reload unavailable.");
          const reloaded = await page.reload({
            waitUntil: "domcontentloaded",
            timeout: scanTimeout(started, CONSENT_RELOAD_NAV_TIMEOUT_MS)
          });
          if (!reloaded || reloaded.status() >= 400 || !usableDocument()) {
            markPostConsentReloadSubjectLoss(reloadPhaseId);
          } else {
            const idleBudgetMs = Math.min(
              CONSENT_RELOAD_SETTLE_IDLE_TIMEOUT_MS,
              MAX_SCAN_DURATION_MS - (Date.now() - started) - 500
            );
            if (idleBudgetMs > 250) {
              await page.waitForLoadState("networkidle", { timeout: idleBudgetMs }).catch(() => undefined);
            }
            // A settle-time script can navigate after goto resolved. Check the
            // recorded subject again before accepting any readback or snapshot.
            if (!usableDocument()) {
              markPostConsentReloadSubjectLoss(reloadPhaseId);
            } else {
              const bannerObservationCheckpoint = bannerObservations.length;
              const consentObservationCheckpoint = consentObservations.length;
              await recordBannerMoment("after-reload", reloadPhaseId);
              await recordConsentStateReadback(reloadPhaseId);
              if (!usableDocument()) {
                // A navigation racing the interpreter read cannot leave partial
                // testimony attributed to the original subject.
                bannerObservations.splice(bannerObservationCheckpoint);
                consentObservations.splice(consentObservationCheckpoint);
                markPostConsentReloadSubjectLoss(reloadPhaseId);
              } else {
                // Post-reload state snapshots feed only the phase-aware mutation
                // ledgers; the v1 wire's cookies/storage stayed frozen above.
                const reloadCookies = await capturePassiveBoundary(
                  withScanTimeout(collectCookies(context, trustedSubjectHostname), started)
                );
                const reloadStorage = await capturePassiveBoundary(
                  withScanTimeout(collectStorageSnapshot(reloadPhaseId), started)
                );
                if (!usableDocument()) {
                  // The async snapshots are tentative just like the interpreter
                  // reads above. Discard the entire reload-phase bundle if a
                  // navigation raced either collection.
                  bannerObservations.splice(bannerObservationCheckpoint);
                  consentObservations.splice(consentObservationCheckpoint);
                  measurementKernel.recordCaptureLoss({
                    family: "cookies",
                    phaseId: reloadPhaseId,
                    kind: "dropped",
                    count: 1,
                    detail: "cookie-snapshot"
                  });
                  measurementKernel.recordCaptureLoss({
                    family: "storage",
                    phaseId: reloadPhaseId,
                    kind: "dropped",
                    count: 1,
                    detail: "storage-snapshot"
                  });
                  markPostConsentReloadSubjectLoss(reloadPhaseId);
                } else {
                  if (reloadCookies.ok) {
                    cookieSnapshots.push({ phaseId: reloadPhaseId, records: reloadCookies.value });
                  } else {
                    measurementKernel.recordCaptureLoss({
                      family: "cookies",
                      phaseId: reloadPhaseId,
                      kind: reloadCookies.kind,
                      count: 1,
                      detail: "cookie-snapshot"
                    });
                  }
                  if (reloadStorage.ok) {
                    storageSnapshots.push({ phaseId: reloadPhaseId, records: reloadStorage.value });
                  } else {
                    measurementKernel.recordCaptureLoss({
                      family: "storage",
                      phaseId: reloadPhaseId,
                      kind: reloadStorage.kind,
                      count: 1,
                      detail: "storage-snapshot"
                    });
                  }
                }
              }
            }
          }
        } catch {
          throwIfScanAborted(options.signal);
          // Do not let a failed verification supply state or become the
          // subject of active typing. Keep the first round separately.
          for (let i = bannerObservations.length - 1; i >= 0; i--) {
            if (bannerObservations[i].phaseId === reloadPhaseId) bannerObservations.splice(i, 1);
          }
          for (let i = consentObservations.length - 1; i >= 0; i--) {
            if (consentObservations[i].phaseId === reloadPhaseId) consentObservations.splice(i, 1);
          }
          markPostConsentReloadSubjectLoss(reloadPhaseId);
        }
        await settleRoutedRequests(inFlightRouteHandlers, started, options.signal);
        afterExcludedReloadDiagnostics = snapshotScanEvidenceDiagnostics();
      } else {
        measurementKernel.recordCaptureLoss({
          family: "consent-verification", phaseId: consentPhaseId, kind: "cap", count: 1, detail: "consent-verification"
        });
      }
    }

    // Active input-capture probe: type a synthetic sentinel into form fields and
    // watch for it leaving to a third party. Best-effort and fully bounded, it
    // never throws into the scan and is skipped when the time budget is tight.
    const trustedRequestIdsBeforeActiveProbe = subjectStateTrusted
      ? new Set(networkRecorder.publicRecords(trustedSubjectHostname).map((record) => record.id))
      : trustedSubjectRequestIds;
    const activeProbeSubjectAvailable =
      !pageSubjectInvalid &&
      subjectStateTrusted &&
      !consentInteractionLeftSubject &&
      !postConsentReloadLeftSubject &&
      usableDocument();
    if (
      !pageSubjectInvalid &&
      subjectStateTrusted &&
      !consentInteractionLeftSubject &&
      !postConsentReloadLeftSubject &&
      !activeProbeSubjectAvailable
    ) {
      warnings.add(ACTIVE_PROBE_SUBJECT_WARNING);
    }
    const keystrokeBudgetAvailable =
      activeProbeSubjectAvailable &&
      MAX_SCAN_DURATION_MS - (Date.now() - started) >=
        (options.keystrokeProbeMinBudgetMsForTests ?? KEYSTROKE_PROBE_MIN_BUDGET_MS);
    const keystrokePhaseId = keystrokeBudgetAvailable ? measurementKernel.beginPhase("active-probe") : null;
    keystrokeActivePhase = keystrokePhaseId;
    guardInputNavigations = keystrokePhaseId !== null;
    let keystrokeProbe: KeystrokeProbeOutcome | null = null;
    const keystrokeProbeLifecycle: KeystrokeProbeLifecycle = {
      cancelled: false,
      typedFieldCount: 0,
      stopCapture: () => undefined
    };
    if (keystrokePhaseId !== null) {
      try {
        keystrokeProbe = await withScanTimeout(
          probeKeystrokeExfiltration(
            page,
            trustedSubjectUrl,
            trustedSubjectHostname,
            started,
            warnings,
            boundedPageCollectorKey,
            keystrokeProbeLifecycle,
            {
              settle: () => settleRoutedRequests(inFlightRouteHandlers, started, options.signal),
              abortedByShields: (request) => requestsBlockedByShields.has(request)
            }
          ),
          started
        );
      } catch (error) {
        // Promise timeouts do not cancel the still-running Playwright work.
        // Retire its request listener immediately and freeze the disclosure
        // state before report warnings/evidence are constructed.
        keystrokeProbeLifecycle.cancelled = true;
        keystrokeProbeLifecycle.stopCapture();
        if (keystrokeProbeLifecycle.typedFieldCount > 0) {
          addKeystrokeProbeDisclosure(warnings, keystrokeProbeLifecycle.typedFieldCount);
        } else if (keystrokeProbeLifecycle.dispatched) {
          warnings.add(TYPING_ATTEMPT_RECORDED);
        }
        // The timed-out promise can still emit network activity after the
        // report snapshot, even though its probe listener is detached above.
        // Never claim those requests or counts are complete.
        warnings.add(KEYSTROKE_PROBE_INCOMPLETE_WARNING);
        const timedOut = isScanBudgetError(error);
        measurementKernel.recordCaptureLoss(
          incompleteKeystrokeProbeRequestLoss(keystrokePhaseId, timedOut ? "timeout" : "dropped")
        );
        keystrokeProbe = timedOut
          ? { status: "partial", reason: "budget-unavailable", detection: null }
          : { status: "failed", reason: "scan-failed", detection: null };
      }
    }
    for (const warning of keystrokeProbeScanWarnings(keystrokeProbe, activeProbeSubjectAvailable)) {
      warnings.add(warning);
    }
    const activeProbeSubjectLost =
      keystrokeProbe !== null && "subjectLost" in keystrokeProbe && keystrokeProbe.subjectLost === true;
    if (activeProbeSubjectLost) {
      measurementKernel.recordCaptureLoss({
        family: "requests",
        phaseId: keystrokePhaseId,
        kind: "dropped",
        count: 1
      });
      measurementKernel.recordCaptureLoss({
        family: "fingerprinting",
        phaseId: keystrokePhaseId,
        kind: "dropped",
        count: 1
      });
      // v1's only record of the two families: the subject line above is also
      // added where r2 records no family loss.
      warnings.add(KEYSTROKE_PROBE_PAGE_LEFT_WARNING);
    }
    keystrokeActivePhase = null;
    const keystrokeDetection = keystrokeProbe?.detection ?? null;
    const keystrokeCaptureLossCount =
      keystrokeProbe && "captureLossCount" in keystrokeProbe
        ? keystrokeProbe.captureLossCount ?? 0
        : 0;
    if (keystrokePhaseId !== null && keystrokeCaptureLossCount > 0) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: keystrokePhaseId,
        kind: "truncated",
        count: keystrokeCaptureLossCount,
        detail: "keystroke-probe-capture"
      });
    }
    // Quality is derived from capture loss, not from detector status (the same
    // rule the CNAME probe follows below), so a keystroke probe that did not
    // run or did not finish must censor its family too. Without this the run
    // publishes detector-output "complete" and the board's loudest absence
    // card, "no synthetic input left this page", over a probe that never typed.
    const recordKeystrokeCaptureLoss = (kind: "cap" | "dropped"): void => {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: keystrokePhaseId,
        kind,
        count: 1,
        detail: "keystroke-probe"
      });
    };
    if (keystrokePhaseId === null) {
      measurementKernel.setDetector("keystroke-exfiltration", "skipped", {
        reason: activeProbeSubjectAvailable ? "budget-unavailable" : "load-failed"
      });
      recordKeystrokeCaptureLoss(activeProbeSubjectAvailable ? "cap" : "dropped");
    } else if (keystrokeProbe?.status === "skipped") {
      measurementKernel.setDetector("keystroke-exfiltration", "skipped", {
        reason: keystrokeProbe.reason,
        phaseId: keystrokePhaseId
      });
      // Every skip the probe itself reports is a lost subject, not a budget.
      recordKeystrokeCaptureLoss("dropped");
    } else if (keystrokeProbe?.status === "partial") {
      measurementKernel.setDetector("keystroke-exfiltration", "partial", {
        reason: keystrokeProbe.reason,
        phaseId: keystrokePhaseId
      });
      // The probe's own truncation counter is recorded above; a partial
      // synthesized by the deadline or a thrown probe carries no count.
      if (
        keystrokeCaptureLossCount === 0 ||
        keystrokeProbe.reason !== "evidence-cap-reached"
      ) {
        recordKeystrokeCaptureLoss("dropped");
      }
    } else if (keystrokeProbe?.status === "failed") {
      measurementKernel.setDetector("keystroke-exfiltration", "failed", {
        reason: keystrokeProbe.reason,
        phaseId: keystrokePhaseId
      });
      recordKeystrokeCaptureLoss("dropped");
    } else {
      measurementKernel.setDetector("keystroke-exfiltration", "complete", { phaseId: keystrokePhaseId });
    }
    const fingerprintDetections = keystrokeDetection
      ? [...fingerprintObservations.detections, keystrokeDetection]
      : fingerprintObservations.detections;

    // Decode pixel-level events from the raw (pre-redaction) request and POST
    // body while it is still available here; the public record's URL is scrubbed.
    // Event names are kept; an identifier category is recorded only when its
    // recognized key has a non-empty value. Identifier values are never retained.
    const pixelEventInputs: PixelEventInput[] = [];
    const pixelEventInputsByPhase = new Map<number, PixelEventInput[]>();
    const pixelBodyCaptureLosses = new Map<
      string,
      { phaseId: number; kind: "truncated" | "dropped"; count: number }
    >();
    let pixelBodyReadFailed = false;
    const cnameRequestTypeByRecordId = new Map<number, string>();
    const phaseAwareRequests: Array<NetworkRequestRecord & { phaseId: number }> = [];
    let gpcNavigationRetained = false;
    // The last boundary before evidence is read. Everything after it degrades
    // gracefully on its own budget, so rejecting here threw away a completed
    // measurement; record the loss and publish what was measured instead.
    await settleRoutedRequests(inFlightRouteHandlers, started, options.signal, () => {
      warnings.add(UNSETTLED_ROUTED_REQUEST_WARNING);
      measurementKernel.recordCaptureLoss({
        family: "requests",
        phaseId: null,
        kind: "dropped",
        count: inFlightRouteHandlers.size
      });
    });
    const allPublicRequests = networkRecorder.publicRecords(trustedSubjectHostname, (record, request) => {
      // Attribution is claimed HERE, after the visit, not when the row was
      // recorded. The CDP event and Playwright's request event race, so a
      // capture-time lookup would miss initiators that had simply not arrived
      // yet and would under-attribute in a way that varied per run. By now
      // every request the page reported has been counted, so claim() also
      // refuses a URL whose requests outnumber its observations.
      const initiatorUrl = initiatorIndex.claim(request.url());
      if (initiatorUrl) {
        // Only the URL and its host. `initiatorType` stays unset on purpose:
        // that field is redacted against a PageGraph node-type vocabulary whose
        // `parser`/`script` values mean something else, so writing a CDP type
        // into it would put two kinds of evidence under one name and widen an
        // admitted public string. Both fields below are redacted by
        // redactProvenance (pass.url / pass.hostname) exactly like a request
        // URL, so no raw query string or path reaches a published report.
        const initiatorHost = safeParseUrl(initiatorUrl)?.hostname;
        record.provenance = {
          initiatorUrl,
          ...(initiatorHost ? { initiatorDomain: initiatorHost } : {})
        };
      }
      const phaseId = measurementKernel.phaseForRequest(request) ?? passivePhaseId;
      const retainAtTrustedBoundary =
        subjectStateTrusted && activeProbeSubjectAvailable && !activeProbeSubjectLost
          ? true
          : trustedRequestIdsBeforeActiveProbe.has(record.id);
      if (
        retainAtTrustedBoundary &&
        request === pendingGpcReadback.request &&
        phaseId === passivePhaseId &&
        record.resourceType === "document" &&
        !record.thirdParty
      ) {
        gpcNavigationRetained = true;
      }
      if (retainAtTrustedBoundary) {
        cnameRequestTypeByRecordId.set(
          record.id,
          cnameRequestTypes.get(request) ?? mapRequestType(record.resourceType)
        );
      }
      if (retainAtTrustedBoundary && record.thirdParty) {
        const url = request.url();
        const body = safeRequestPostDataWithCoverage(request);
        const input = {
          url,
          method: record.method,
          postData: body.value,
          contentType: safeRequestContentType(request)
        };
        const pixel = inspectPixelRequest(input);
        pixelEventInputs.push(input);
        const phaseInputs = pixelEventInputsByPhase.get(phaseId) ?? [];
        phaseInputs.push(input);
        pixelEventInputsByPhase.set(phaseId, phaseInputs);
        if (
          pixel !== null && (body.truncated || body.unreadable || !pixel.bodyDecoded)
        ) {
          const kind = body.truncated ? "truncated" : "dropped";
          const key = `${phaseId}:${kind}`;
          const previous = pixelBodyCaptureLosses.get(key);
          pixelBodyCaptureLosses.set(key, {
            phaseId,
            kind,
            count: Math.min(Number.MAX_SAFE_INTEGER, (previous?.count ?? 0) + 1)
          });
          if (body.unreadable || (!body.truncated && !pixel.bodyDecoded)) pixelBodyReadFailed = true;
        }
      }
      const decorated = {
        ...record,
        // Reuse the exact route-time decision. Re-evaluating here against the
        // final top-level URL misclassifies iframe and redirected-document
        // requests and can disagree with what the blocking arm actually did.
        blockedByShields: adblockEngine ? shieldsMatches.get(request) : undefined
      };
      if (retainAtTrustedBoundary) phaseAwareRequests.push({ ...decorated, phaseId });
      return decorated;
    });
    const publicRequests = subjectStateTrusted && activeProbeSubjectAvailable && !activeProbeSubjectLost
      ? allPublicRequests
      : allPublicRequests.filter((record) => trustedRequestIdsBeforeActiveProbe.has(record.id));
    const frozenShieldsFacts = freezePassiveShieldsFacts({
      boundaryCounters: trustedSubjectShieldsFacts,
      retainedRequests: phaseAwareRequests,
      passivePhaseId,
      boundaryClassifiedRequestIds: shieldsClassifiedBoundaryRequestIds,
      blockingEnabled: options.shieldsBlockingEnabled === true
    });
    // This is the existing v1 request-log snapshot boundary. Requests from the
    // later policy visit are intentionally excluded, and no late main-page
    // event should stretch the active phase after its evidence was frozen.
    // Both listeners retire together: a late response cannot corrupt the frozen
    // snapshot (publicRecords already mapped to fresh objects), but leaving one
    // attached keeps its closure alive on the page and rescans up to a thousand
    // records per straggler for the rest of the context's life. The initiator
    // request count retires with them: the claims above were its last reader.
    // An inspection stops recording at the same instant, so its stacks and
    // its count describe the same requests and the later policy visit adds
    // to neither.
    measuringRequests = false;
    page.off("request", recordRequest);
    page.off("response", recordResponse);
    page.off("request", noteInitiatorRequest);
    connectionInspection?.freeze();
    measurementKernel.endPhase();
    // Drain in-flight worker handshakes before freezing the evidence
    // diagnostics, so every attached worker reads as a terminal verified or
    // unverified fact rather than an indeterminate in-flight one. Bounded by
    // the remaining scan budget and a fixed backstop; each worker's pause also
    // has its own watchdog inside the channel. Only the GPC arm's counters are
    // frozen here, so the other arms do not wait on the channel.
    if (workerRealmChannel && gpcWorkerInjection) {
      await workerRealmChannel.settle(
        Math.max(
          0,
          Math.min(
            GPC_WORKER_HANDSHAKE_SETTLE_BACKSTOP_MS,
            MAX_SCAN_DURATION_MS - (Date.now() - started)
          )
        )
      );
    }
    // Freeze every request-quality producer at the same boundary as retained
    // request evidence. The bracketed post-choice reload delta is excluded,
    // while later active-probe changes remain retained; the policy visit below
    // occurs after this immutable snapshot and cannot contaminate it.
    const finalEvidenceDiagnostics = snapshotScanEvidenceDiagnostics();
    const evidenceDiagnostics = retainedScanEvidenceDiagnostics(
      finalEvidenceDiagnostics,
      beforeExcludedReloadDiagnostics && afterExcludedReloadDiagnostics
        ? { before: beforeExcludedReloadDiagnostics, after: afterExcludedReloadDiagnostics }
        : undefined
    );
    if (evidenceDiagnostics.proxy.blockedTargetCounts?.["non-public-address"]) {
      warnings.add("Blocked one or more requests that resolved to local or private network addresses at connection time.");
    }
    const pixelEvents = summarizePixelEvents(pixelEventInputs);
    const phaseAwarePixelEvents = [...pixelEventInputsByPhase.entries()].flatMap(([phaseId, inputs]) =>
      summarizePixelEvents(inputs).map((event) => ({ ...event, phaseId }))
    );
    for (const loss of pixelBodyCaptureLosses.values()) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: loss.phaseId,
        kind: loss.kind,
        count: loss.count,
        detail: "pixel-decode"
      });
    }
    if (pixelBodyCaptureLosses.size > 0) {
      warnings.add(PIXEL_DECODE_CAPTURE_LOSS_WARNING);
      measurementKernel.setDetector("pixel-events", "partial", {
        reason: pixelBodyReadFailed ? "scan-failed" : "evidence-cap-reached",
        phaseId: stateSnapshotPhaseId
      });
    } else {
      measurementKernel.setDetector("pixel-events", "complete", { phaseId: stateSnapshotPhaseId });
    }

    // Un-hide CNAME-cloaked trackers: first-party subdomains that are DNS aliases
    // for a known tracker. The oracle is the curated catalog (named) first, then
    // the broader Brave Shields engine (which carries the CNAME-cloak vendors the
    // small catalog lacks). Best-effort and bounded, DNS can never stall the scan.
    // Probe the engine with the request types this host was actually seen
    // carrying, not a single hardcoded "other". Cloaked vendors are commonly
    // listed with a type option ($script, $xmlhttprequest, $image), and a rule
    // carrying one can never match a probe typed "other", so the oracle
    // silently missed exactly the vendors it exists to un-hide.
    const observedRequestTypesByHost = new Map<string, Set<string>>();
    for (const record of publicRequests) {
      let host: string;
      try {
        host = new URL(record.url).hostname.toLowerCase();
      } catch {
        continue;
      }
      const types = observedRequestTypesByHost.get(host) ?? new Set<string>();
      types.add(cnameRequestTypeByRecordId.get(record.id) ?? mapRequestType(record.resourceType));
      observedRequestTypesByHost.set(host, types);
    }
    const matchCnameTracker = (host: string, requestedHost: string): TrackerMatch | null => {
      const named = findTrackerMatch(host);
      if (named) return isTrackingTrackerMatch(named) ? named : null;
      if (adblockEngine) {
        // Keyed on the host the PAGE requested, never on the CNAME target. The
        // target is by definition absent from the request log -- that is what
        // cloaking means -- so looking it up there never hit, every probe fell
        // back to type "other", and the type-scoped rules this exists to catch
        // stayed unmatched. The comment above described the fix; the lookup
        // did not perform it.
        const observed = observedRequestTypesByHost.get(requestedHost.toLowerCase());
        const probeTypes = observed && observed.size > 0 ? [...observed] : [mapRequestType("other")];
        for (const requestType of probeTypes) {
          if (adblockEngine.check(`https://${host}/`, finalUrl, requestType)) {
            const registrable = partyKey(host);
            return {
              domain: registrable,
              entity: registrable,
              category: "tracking (Brave Shields list)",
              confidence: "shields-list"
            };
          }
        }
      }
      return null;
    };
    const cnameBudgetAvailable = MAX_SCAN_DURATION_MS - (Date.now() - started) >= CNAME_PROBE_MIN_BUDGET_MS;
    let cnameProbeFailed = false;
    const cnameResolution: CnameCloakResolution = cnameBudgetAvailable
      ? await resolveCnameCloaksForScan(
          publicRequests,
          finalParsed.hostname,
          started,
          options,
          matchCnameTracker,
          () => {
            cnameProbeFailed = true;
          }
        ).catch(() => {
          cnameProbeFailed = true;
          return { cloaks: [], omittedCandidateCount: 0 };
        })
      : { cloaks: [], omittedCandidateCount: 0 };
    const cnameCloaks = cnameResolution.cloaks;
    if (cnameResolution.omittedCandidateCount > 0) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: stateSnapshotPhaseId,
        kind: "cap",
        count: cnameResolution.omittedCandidateCount,
        detail: "cname-lookups"
      });
      // v1 publishes a found cloak with its own line and no quality block, so
      // this is its only record that other candidates went unresolved.
      warnings.add(CNAME_CANDIDATES_OMITTED_WARNING);
    }
    if (!cnameBudgetAvailable) {
      measurementKernel.setDetector("cname-uncloaking", "skipped", {
        reason: "budget-unavailable",
        phaseId: stateSnapshotPhaseId
      });
      // Quality is derived from capture loss, not from detector status, so a
      // detector that did not run must censor its evidence family too or the
      // run publishes "complete" over evidence nobody collected.
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: stateSnapshotPhaseId,
        kind: "cap",
        count: 1,
        detail: "cname-lookups"
      });
    } else if (cnameProbeFailed) {
      // A lookup that failed beside one that resolved to a cloak keeps the
      // cloak, which publishes, so the detector reported activity with the
      // failed lookups lost: partial. Recorded failed beside that evidence,
      // the r2 evaluator refused the report and the whole public scan failed.
      // With no cloak kept, nothing publishes and the probe stays failed.
      measurementKernel.setDetector("cname-uncloaking", cnameCloaks.length > 0 ? "partial" : "failed", {
        reason: "scan-failed",
        phaseId: stateSnapshotPhaseId
      });
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: stateSnapshotPhaseId,
        kind: "dropped",
        count: 1,
        detail: "cname-lookups"
      });
      // v1 publishes a found cloak with its own line and no quality block, so
      // this is its only record that a lookup, or the probe, failed.
      warnings.add(CNAME_LOOKUP_FAILED_WARNING);
    } else if (cnameResolution.omittedCandidateCount > 0) {
      measurementKernel.setDetector("cname-uncloaking", "partial", {
        reason: "evidence-cap-reached",
        phaseId: stateSnapshotPhaseId
      });
    } else {
      measurementKernel.setDetector("cname-uncloaking", "complete", { phaseId: stateSnapshotPhaseId });
    }
    if (cnameCloaks.length > 0) {
      warnings.add(
        cnameCloaks.length === 1
          ? "Resolved 1 first-party subdomain that is a CNAME alias for a third-party tracker (CNAME cloaking), which request-URL matching alone would miss."
          : `Resolved ${cnameCloaks.length} first-party subdomains that are CNAME aliases for third-party trackers (CNAME cloaking), which request-URL matching alone would miss.`
      );
    }

    // Read the site's own privacy policy and compare its text to the observed
    // evidence (checkable claims + tracking companies it never names). Runs
    // after the request log is snapshotted so the extra page visit never
    // contaminates the report's counts; best-effort and budget-bounded.
    // Skipped when the page subject is an HTTP error or suspected soft block:
    // is not the site, and its only policy link is typically the interstitial
    // vendor's own policy (e.g. Cloudflare's), which must not be attributed to
    // the scanned site.
    //
    // The gate asks whether the page OFFERS a policy link, not which one the
    // probe will follow: a page whose only "Privacy Statement" link points at
    // "/" offers one the scanner cannot read as a policy. That is a failed
    // policy visit, not a page with no policy link (see offersPrivacyPolicyLink).
    const policyCandidate = !pageSubjectInvalid && offersPrivacyPolicyLink(policyLinks, finalParsed.hostname);
    // The policy page opens through this scan's proxy, whose traffic budget
    // the visit has already been spending. When the budget would refuse the
    // policy document itself (no transaction left, the response bytes spent,
    // or a policy host the visit never reached once every distinct-host slot
    // is taken), the page cannot load, so the probe is skipped and counted as
    // budget-unavailable before it starts. That is the USA TODAY Network case:
    // its policy lives on a cm. subdomain the visit never contacted, and the
    // proxy refused it with resource-limit, which was published as a policy
    // that failed to load. A capped proxy can still serve a policy from a host
    // the visit reached: 24 capped visits in the October news sweep read full
    // policies of 32,000 to 92,000 characters. Where it refuses the policy
    // page's own subresources instead (a OneTrust notice host), the refusal
    // check around the read withholds a short result.
    const policyTargetUrl = policyCandidate ? pickPrivacyPolicyLink(policyLinks, finalParsed.hostname, finalParsed.href) : null;
    const policyTarget = policyTargetUrl === null ? null : safeParseUrl(policyTargetUrl);
    const policyBudgetAvailable =
      MAX_SCAN_DURATION_MS - (Date.now() - started) >= PRIVACY_POLICY_MIN_BUDGET_MS &&
      policyProxyCapacityAvailable(scanProxy.getDiagnostics()) &&
      (policyTarget === null || scanProxy.admitsTarget(policyTarget));
    const policyPhaseId = policyCandidate && policyBudgetAvailable ? measurementKernel.beginPhase("policy-analysis") : null;
    if (policyLinksTruncated && !pageSubjectInvalid) {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId: policyPhaseId,
        kind: "truncated",
        count: 1,
        detail: "policy-link-candidates"
      });
      // v1 publishes a policy it read beside this loss with no quality block,
      // so the line is its only record that the search behind it was cut.
      warnings.add(POLICY_LINK_SEARCH_INCOMPLETE_WARNING);
    }
    // Same rule as the keystroke and CNAME probes: a policy visit the scanner
    // could not make or could not finish censors its family instead of leaving
    // the run's detector-output quality "complete". The two paths that are NOT
    // capture loss stay silent: "unsupported" (the page offers no policy link,
    // an observed property of the subject) and a failed load, where the probe
    // is withheld deliberately because an interstitial's policy is not the
    // site's.
    const recordPolicyCaptureLoss = (kind: "cap" | "dropped", phaseId: number | null): void => {
      measurementKernel.recordCaptureLoss({
        family: "detector-output",
        phaseId,
        kind,
        count: 1,
        detail: "policy-visit"
      });
    };
    let privacyPolicy: PrivacyPolicySummary | null = null;
    if (policyPhaseId !== null) {
      // The probe's own warning is BUFFERED rather than written straight to the
      // run's collector. `withScanTimeout` abandons the loser instead of
      // cancelling it, so a probe that finishes after the deadline would
      // otherwise still announce "Read the site's privacy policy" into a report
      // whose privacy-policy detector this call site has already marked failed.
      // Draining the buffer only on the resolved path makes that impossible
      // without needing the two to win any race.
      const policyWarnings = new ScanWarningCollector();
      try {
        // Every other page-creating step is deadline-bound; this one was not,
        // and `newPage`, `route` and `close` are passed kNoTimeout by
        // Playwright, so a browser that stops answering CDP without dropping
        // the transport left this await pending forever. That holds a scan slot
        // and a job worker with nothing left to release them, so two such scans
        // retire the container's capacity until it restarts.
        privacyPolicy = await withScanTimeout(
          probePrivacyPolicy({
            context,
            boundedPageCollectorKey,
            links: policyLinks,
            firstPartyHostname: finalParsed.hostname,
            scannedPageUrl: finalParsed.href,
            requests: publicRequests,
            proxyServer: scanProxy.server,
            proxyRefusals: () => proxyRefusalCount(scanProxy.getDiagnostics()),
            started,
            verifyPublicUrl,
            warnings: policyWarnings
          }),
          started
        );
        for (const message of policyWarnings.list) warnings.add(message);
        // The probe found a policy, fetched it, and cross-checked its text, so
        // the detector's own work finished. A truncated candidate list means
        // the SEARCH that fed it was incomplete, which is already recorded as
        // a `policy-link-candidates` capture loss and already censors this
        // family for absence claims.
        //
        // Reporting that as `partial` forced a reason from a closed vocabulary
        // that has no code for it, and the one chosen said the scan ran out of
        // budget. On a five-second scan of a small site that is simply false,
        // and it was the reported cause on most real pages. Say what happened
        // once, in the ledger that can express it.
        //
        // "Complete" requires evidence. The probe returns null when the policy
        // page did not serve, when it served an error body, or when its text is
        // too short to be a policy, and reporting complete over that told
        // readers the cross-check had run when nothing was ever checked.
        if (privacyPolicy === null) {
          measurementKernel.setDetector("privacy-policy", "failed", {
            reason: "load-failed",
            phaseId: policyPhaseId
          });
          recordPolicyCaptureLoss("dropped", policyPhaseId);
        } else {
          measurementKernel.setDetector("privacy-policy", "complete", { phaseId: policyPhaseId });
        }
      } catch {
        measurementKernel.setDetector("privacy-policy", "failed", { reason: "load-failed", phaseId: policyPhaseId });
        recordPolicyCaptureLoss("dropped", policyPhaseId);
      }
    } else if (!subjectStateTrusted || consentInteractionLeftSubject) {
      measurementKernel.setDetector("privacy-policy", "skipped", { reason: "load-failed" });
      recordPolicyCaptureLoss("dropped", policyPhaseId);
    } else if (httpLoadFailed || suspectedChallengeOrSoftBlock) {
      // A challenge/error page's policy link is the interstitial vendor's, not
      // the site's; the probe is deliberately withheld on failed loads.
      //
      // This MUST precede the truncation branch below. A fat vendor error page
      // trips the candidate cap like any other page, and checking truncation
      // first published a budget failure and a capture loss for a visit the
      // contract says stays silent.
      measurementKernel.setDetector("privacy-policy", "skipped", { reason: "load-failed" });
    } else if (pageSubjectUnverified) {
      // Unlike an HTTP error or classified interstitial, an unavailable
      // subject-classification read does not prove that a policy visit would
      // be misattributed. Account for the withheld probe explicitly.
      measurementKernel.setDetector("privacy-policy", "skipped", { reason: "load-failed" });
      recordPolicyCaptureLoss("dropped", policyPhaseId);
    } else if (policyLinksFailed) {
      // The collection itself failed. Not a budget, and not an absence.
      measurementKernel.setDetector("privacy-policy", "failed", { reason: "scan-failed", ...(policyPhaseId === null ? {} : { phaseId: policyPhaseId }) });
      recordPolicyCaptureLoss("dropped", policyPhaseId);
    } else if (policyCandidate && !policyBudgetAvailable) {
      measurementKernel.setDetector("privacy-policy", "skipped", { reason: "budget-unavailable" });
      recordPolicyCaptureLoss("cap", policyPhaseId);
    } else if (policyLinksTruncated) {
      measurementKernel.setDetector("privacy-policy", "skipped", { reason: "evidence-cap-reached" });
    } else {
      // The probe is configured on, but the page offers no discoverable policy
      // link: the subject does not support this probe. "unsupported" (not
      // "probe-disabled") keeps the outcome accountable under the r2 builder's
      // declared-probe rule.
      measurementKernel.setDetector("privacy-policy", "unsupported", { reason: "unsupported" });
    }
    throwIfScanAborted(options.signal);

    const proxyDiagnostics = evidenceDiagnostics.proxy;
    const gpcWorkerCaptureLoss = evidenceDiagnostics.gpcWorker?.diagnostics.captureLossCount ?? 0;
    if (gpcWorkerCaptureLoss > 0) {
      warnings.add(GPC_WORKER_CAPTURE_LOSS_WARNING);
      measurementKernel.recordCaptureLoss({
        family: "requests",
        phaseId: null,
        kind: "dropped",
        count: gpcWorkerCaptureLoss
      });
    }
    if (proxyDiagnostics.invalidUpstreamResponseCount > 0) {
      warnings.add(INVALID_UPSTREAM_RESPONSE_WARNING);
      measurementKernel.recordCaptureLoss({
        family: "requests",
        phaseId: null,
        kind: "dropped",
        count: proxyDiagnostics.invalidUpstreamResponseCount
      });
    }
    const trafficBudget = proxyDiagnostics.trafficBudget;
    if (trafficBudget.captureLoss) {
      warnings.add(PROXY_TRAFFIC_BUDGET_WARNING);
    }
    const responseByteBudget = proxyDiagnostics.responseByteBudget;
    if (responseByteBudget.captureLoss) {
      warnings.add(aggregateByteBudgetWarning("response", responseByteBudget.limitBytes));
    }
    const uploadByteBudget = proxyDiagnostics.uploadByteBudget;
    if (uploadByteBudget.captureLoss) {
      warnings.add(aggregateByteBudgetWarning("upload", uploadByteBudget.limitBytes));
    }

    const requestCapture = evidenceDiagnostics.requestCapture;
    const captureLossByBudget = new Map<string, { family: "requests"; count: number }>();
    const addBudgetLoss = (name: string, family: "requests", count: number) => {
      const existing = captureLossByBudget.get(name);
      captureLossByBudget.set(name, { family, count: (existing?.count ?? 0) + count });
    };
    if (requestCapture.captureLoss) {
      networkRecorder.requestBudget.emitCaptureLossWarning();
      addBudgetLoss(requestCapture.name, requestCapture.family, requestCapture.captureLossCount);
    }
    if (trafficBudget.captureLoss) {
      addBudgetLoss(trafficBudget.name, trafficBudget.family, trafficBudget.captureLoss.count);
    }
    if (responseByteBudget.captureLoss) {
      addBudgetLoss(responseByteBudget.name, responseByteBudget.family, responseByteBudget.captureLoss.count);
    }
    if (uploadByteBudget.captureLoss) {
      addBudgetLoss(uploadByteBudget.name, uploadByteBudget.family, uploadByteBudget.captureLoss.count);
    }
    for (const [name, loss] of captureLossByBudget) {
      measurementKernel.exhaustBudget({ name, family: loss.family, phaseId: null, count: loss.count });
    }

    const scannerEgress = scannerEgressDescription();
    const egressRegion = scannerEgressRegion();
    const adblockMeta = adblockEngine ? adblockListMeta() : null;
    const conditions = buildScanConditions({
      profile: "node-playwright",
      requestedUrl: targetUrl.toString(),
      finalUrl,
      scannedAt: new Date(started).toISOString(),
      chromiumVersion,
      userAgent: configuredUserAgent,
      timezone: SCAN_TIMEZONE,
      locale: SCAN_LOCALE,
      language: SCAN_LOCALE,
      viewport: {
        width: page.viewportSize()?.width ?? DESKTOP_VIEWPORT.width,
        height: page.viewportSize()?.height ?? DESKTOP_VIEWPORT.height,
        isMobile: payload.device === "mobile"
      },
      gpcEnabled: payload.gpcEnabled,
      consentMode: payload.consentMode,
      headless: true,
      scannerEgress,
      shieldsMode: options.shieldsBlockingEnabled ? "block-simulation" as const : "classification" as const,
      adblock: adblockMeta
        ? { active: true, source: adblockMeta.source, lists: adblockMeta.lists, fetchedAt: adblockMeta.fetchedAt }
        : undefined
    });

    throwIfScanAborted(options.signal);
    const qualityFacts = measurementKernel.qualityFacts({
      status: responseStatus,
      // Frozen r2 calls this fact `botWallTitleMatched`; the current producer
      // sets it from the stricter multi-signal subject-validity classifier.
      botWallTitleMatched: suspectedChallengeOrSoftBlock,
      navigationSettled
    });
    const finishedMeasurement = measurementKernel.finish();
    const phaseAwareFingerprintDetections = fingerprintAttribution.detections;
    if (keystrokeDetection && keystrokePhaseId !== null) {
      phaseAwareFingerprintDetections.push({ ...keystrokeDetection, phaseId: keystrokePhaseId });
    }
    const measurement: NodeScanMeasurement = {
      measurement: {
        phases: finishedMeasurement.phases,
        detectors: finishedMeasurement.detectors,
        qualityFacts
      },
      evidence: {
        requests: phaseAwareRequests,
        cookieMutations: consentPhaseId === null || passiveBoundary.cookies ? deriveCookieMutations(cookieSnapshots) : [],
        cookiesFinal: cookies,
        storageMutations:
          finalStorage.ok && (consentPhaseId === null || passiveBoundary.storage) ? deriveStorageMutations(storageSnapshots, truncatedStorage) : [],
        storageFinal: storage,
        fingerprintEvents: separateReads
          ? [
              ...passiveFingerprintObservations!.events.map(e => ({ ...e, phaseId: passivePhaseId })),
              ...fingerprintCollection.observations.events.map(e => ({ ...e, phaseId: stateSnapshotPhaseId }))
            ]
          : subjectStateTrusted
          ? canAttributeConsentFingerprinting
            ? phaseAwareFingerprintEvents(
                fingerprintObservations.events,
                passiveFingerprintObservations?.events ?? null,
                passivePhaseId,
                stateSnapshotPhaseId
              )
            : []
          : (passiveFingerprintObservations?.events ?? []).map((event) => ({
              ...event,
              phaseId: passivePhaseId
            })),
        fingerprintDetections: phaseAwareFingerprintDetections,
        cnameCloaks,
        pixelEvents: phaseAwarePixelEvents,
        ...(privacyPolicy ? { privacyPolicy } : {})
      },
      ...(payload.consentMode !== "observe"
        ? {
            consent: {
              interactionAttempted: consentPhaseId !== null,
              controlActivated: consentInteraction?.clicked === true,
              verificationObservations: consentObservations,
              ...(bannerObservations.length > 0
                ? { bannerTransition: { method: "banner-visibility@1" as const, observations: bannerObservations } }
                : {}),
              ...(consentInteraction?.cmp ? { cmp: consentInteraction.cmp } : {}),
              ...(consentInteraction?.selector ? { selector: consentInteraction.selector } : {}),
              ...(consentInteraction?.matchedText ? { matchedText: consentInteraction.matchedText } : {}),
              ...(consentInteraction?.frameUrl ? { frameUrl: consentInteraction.frameUrl } : {})
            }
          }
        : {}),
      verificationFacts: {
        gpc: {
          method: "gpc-header-readback@1",
          header: gpcNavigationRetained ? pendingGpcReadback.header : "unobservable",
          jsSignal: gpcNavigationRetained ? pendingGpcReadback.jsSignal : "unobservable",
          observedOn: "first-party-navigation",
          phaseId: passivePhaseId
        },
        shields: {
          method: "shields-engine-status@1",
          engineLoaded: adblockEngine !== null,
          applied: adblockEngine !== null && options.shieldsBlockingEnabled === true,
          ...frozenShieldsFacts,
          phaseId: passivePhaseId
        }
      },
      emissionInputs: {
        startedAt: new Date(started).toISOString(),
        requestedUrl: targetUrl.toString(),
        observedUrl: finalUrl,
        conditions: {
          gpc: payload.gpcEnabled,
          shields: options.shieldsBlockingEnabled ? "block-simulation" : "classification",
          consent: payload.consentMode,
          device: {
            kind: payload.device === "mobile" ? "mobile" : "desktop",
            viewport: {
              width: page.viewportSize()?.width ?? DESKTOP_VIEWPORT.width,
              height: page.viewportSize()?.height ?? DESKTOP_VIEWPORT.height,
              isMobile: payload.device === "mobile"
            }
          },
          // The Node scanner's probes are configuration-always-on; skipped
          // outcomes stay accountable through the detector ledger.
          probes: { keystroke: true, policyVisit: true },
          locale: SCAN_LOCALE,
          language: SCAN_LOCALE,
          timezone: SCAN_TIMEZONE,
          egress: {
            label: scannerEgress,
            ...(egressRegion !== undefined ? { region: egressRegion } : {})
          },
          browser: { name: "chromium", version: chromiumVersion },
          headless: true,
          automation: "playwright-chromium"
        },
        adblockEngineLoaded: adblockEngine !== null,
        pageTitle,
        durationMs: Date.now() - started,
        warnings: warnings.list,
        screenshot
      }
    };

    // The last moment before evidence becomes a result. A crash any time
    // before this point reaches it; one after it can touch only the
    // after-scrolling check, which is handed the same flag and ends cut
    // short on it.
    throwIfPageCrashed();

    const v1Result = buildScanResult({
      pageTitle,
      status: responseStatus,
      durationMs: Date.now() - started,
      firstPartyDomain: finalParsed.hostname,
      conditions,
      requests: publicRequests,
      cookies,
      storage,
      fingerprintDetections,
      fingerprintEvents: fingerprintObservations.events,
      cnameCloaks,
      pixelEvents,
      privacyPolicy: privacyPolicy ?? undefined,
      consentInteraction,
      screenshot,
      warnings: warnings.list,
      shieldsBlockedRequests: adblockEngine
        ? options.shieldsBlockingEnabled
          ? shieldsBlockedRequestCount
          : publicRequests.filter((item) => item.blockedByShields).length
        : undefined
    });
    // A seam visit is marked before anything can hold its result: in band on
    // the two parts the envelope is built from, then by identity on the
    // envelope itself. No other visit gets either.
    if (seam !== null) seam.markParts(v1Result, measurement);
    const envelope = createNodeScanMeasurementEnvelope(
      v1Result,
      measurement,
      consentBannerObserveCalibration,
      connectionInspection?.evidence() ?? undefined
    );
    if (seam !== null) seam.markVisit(envelope);
    options.onEnvelopeBuiltForTests?.(envelope);
    // What a seam's hooks read once the result is built: the page's
    // fingerprint observations, with the worker realms read as the scanner
    // reads them, and the visit's budgets. Built for a seam visit only.
    const seamReads =
      seam !== null
        ? investigationSeamReadings({
            page,
            workerRealms: () =>
              fingerprintWorkerInstaller.readout({
                session: workerRealmChannel,
                witness: dedicatedWorkerWitness,
                settleMs: WORKER_REALM_READOUT_SETTLE_MS
              }),
            budgets: () => ({ request: networkRecorder.requestBudget.getDiagnostics(), proxy: scanProxy.getDiagnostics() }),
            runInFrame: (frame, expression) => frame.evaluate(expression)
          })
        : null;
    if (seam !== null && seamReads !== null) {
      // The result and its envelope are built above. The hook is handed
      // readings and holds no reference to either, which is why nothing it
      // does from here can reach them; the result object is not frozen. The
      // page, its routes and the proxy are still up.
      await seam.afterEnvelope(seamReads.readings, options.signal);
    }
    if (scrollCheck) {
      // THE INVARIANT: the ordinary result is complete and frozen above, so
      // from here the check can only fill its own evidence, which travels
      // beside the envelope. Everything below is the check's.
      await runScrollCheckPhase({
        envelope,
        recorder: scrollCheck,
        stacks: scrollCheckStacks,
        page,
        boundedPageCollectorKey,
        navigationStartedAt,
        // The gate the consent click and the typing probe use, read now: a
        // valid, verified subject still on its site.
        subjectAvailable:
          !pageSubjectInvalid &&
          subjectStateTrusted &&
          !consentInteractionLeftSubject &&
          !postConsentReloadLeftSubject &&
          !activeProbeSubjectLost &&
          usableDocument(),
        trustedSubjectUrl,
        firstPartyHostname: trustedSubjectHostname,
        visitBudgetUsedUp: networkRecorder.requestBudget.getDiagnostics().captureLoss,
        switchRouteBudget: () => {
          scrollCheckAllowance = new ScanRequestBudget(
            new ScanWarningCollector(),
            scrollCheckAllowanceRequests,
            true
          );
          routedRequestBudget = scrollCheckAllowance;
        },
        proxyLossCount: () => proxyCaptureLossCount(scanProxy.getDiagnostics()),
        settleRoutes: (maxMs) => settleRoutesWithin(inFlightRouteHandlers, maxMs),
        pageCrashed: () => pageCrashed,
        options,
        ...(seam !== null && seamReads !== null ? { seam, seamFingerprintRead: seamReads.readFingerprint } : {})
      });
      // The check never throws, so a boundary callback's own error would
      // read as a check cut short. It fails the visit here instead.
      if (seam !== null) seam.rethrowBoundaryFailure();
    }
    return envelope;
  } finally {
    options.signal?.removeEventListener("abort", closeOnAbort);
    // A hook the scan deadline ended still waits on the caller's signal;
    // the seam takes that listener off on every way out of the visit.
    if (seam !== null) seam.release();
    // Detaching the DevTools client resumes any worker still paused for its
    // installers, and unregistering the visit has the attacher detach its
    // shared workers, so no worker outlives the scan suspended.
    workerRealmChannel?.close();
    sharedWorkerVisit?.unregister();
    const contextToClose = context;
    await runScannerCleanupWithinDeadline([
      ...(contextToClose
        ? [{ label: "Chromium context cleanup", run: () => contextToClose.close() }]
        : []),
      { label: "scan proxy cleanup", run: () => scanProxy.close() }
    ]);
  }
}

/**
 * The after-scrolling check's phase, run once the visit's envelope is built
 * and before its cleanup. It switches the page route to the check's own
 * request allowance before its first await, attaches its evidence beside the
 * envelope, and never throws into the visit: every failure, its own deadline
 * and a cancellation end as an outcome inside that evidence
 * (lib/scroll-check.ts), and the ordinary result is returned unchanged.
 */
async function runScrollCheckPhase(input: {
  envelope: NodeScanMeasurementEnvelope;
  recorder: ScrollCheckRecorder<Request>;
  stacks: ScrollCheckStackRecorder | null;
  page: Page;
  boundedPageCollectorKey: string;
  navigationStartedAt: number;
  subjectAvailable: boolean;
  trustedSubjectUrl: string;
  firstPartyHostname: string;
  visitBudgetUsedUp: boolean;
  switchRouteBudget: () => void;
  proxyLossCount: () => number;
  settleRoutes: (maxMs: number) => Promise<void>;
  pageCrashed: () => boolean;
  options: ScanSiteOptions;
  /** The visit's investigation seam and its fingerprint read; both absent on every visit that sets none. */
  seam?: OpenInvestigationSeam;
  seamFingerprintRead?: () => Promise<FingerprintObservationCollection>;
}): Promise<void> {
  const startedAt = Date.now();
  input.switchRouteBudget();
  const { page } = input;
  // Which requests got an answer (build brief 2026-10-25, part A): a
  // response at any status, or a failure, which only ends the settle's wait
  // early. Attached here, after the envelope and before the check's first
  // await, so neither listener exists during the ordinary visit, and every
  // request that starts in a window is heard. A failure's error text is never
  // read.
  const noteResponse = (response: Response) => {
    try {
      input.recorder.noteAnswered(response.request());
    } catch {
      // A response this listener could not read leaves its request unanswered.
    }
  };
  page.on("response", noteResponse);
  page.on("requestfailed", input.recorder.noteFailed);
  // When the main frame first navigated off the site during the check.
  let leftSiteAt: number | null = null;
  const noteMainFrameNavigation = (frame: Frame) => {
    if (leftSiteAt !== null || frame !== page.mainFrame()) return;
    if (!sameScanSubjectUrl(frame.url(), input.trustedSubjectUrl)) leftSiteAt = Date.now();
  };
  page.on("framenavigated", noteMainFrameNavigation);
  try {
    const evidence = await runScrollCheck({
      recorder: input.recorder,
      ...(input.stacks ? { stacks: input.stacks } : {}),
      page: {
        url: () => page.url(),
        scrollState: async () =>
          parseScrollState(await callBoundedScrollCollector(page, input.boundedPageCollectorKey, "scrollState")),
        scrollTo: async (top) =>
          (await callBoundedScrollCollector(page, input.boundedPageCollectorKey, "scrollTo", top)) === true
      },
      timing: input.options.scrollCheckTimingForTests ?? SCROLL_CHECK_TIMING,
      navigationStartedAt: input.navigationStartedAt,
      startedAt,
      subjectAvailable: input.subjectAvailable,
      firstPartyHostname: input.firstPartyHostname,
      sameSubject: (url) => sameScanSubjectUrl(url, input.trustedSubjectUrl),
      leftSiteAt: () => leftSiteAt,
      pageCrashed: input.pageCrashed,
      visitBudgetUsedUp: input.visitBudgetUsedUp,
      proxyLossCount: input.proxyLossCount,
      settleRoutes: input.settleRoutes,
      now: Date.now,
      sleep: abortableSleep(input.options.signal, (signal) => scanAbortError(signal)),
      ...(input.options.scrollCheckFaultForTests ? { faultForTests: input.options.scrollCheckFaultForTests } : {}),
      ...(input.seam !== undefined && input.seamFingerprintRead !== undefined
        ? seamScrollCheckRun(input.seam, input.seamFingerprintRead)
        : {})
    });
    attachScrollCheckEvidence(input.envelope, evidence);
  } catch {
    // runScrollCheck never throws and returns evidence its validator holds,
    // so nothing lands here; if it did, the check costs the visit its
    // evidence, never its result.
  } finally {
    page.off("request", input.recorder.noteRequest);
    page.off("response", noteResponse);
    page.off("requestfailed", input.recorder.noteFailed);
    page.off("framenavigated", noteMainFrameNavigation);
  }
}

/**
 * What a seam adds to its visit's check: the boundary callback and the
 * deadline margin, each only when the seam sets it. Called for a seam visit
 * only, so every other check's run has the keys it always had.
 */
function seamScrollCheckRun(
  seam: OpenInvestigationSeam,
  readFingerprint: () => Promise<FingerprintObservationCollection>
): { boundary?: (name: ScrollCheckBoundary, waiting: AbortSignal) => Promise<void>; deadlineMarginMs?: number } {
  return {
    ...(seam.hasScrollCheckBoundary
      ? { boundary: (name: ScrollCheckBoundary, waiting: AbortSignal) => seam.scrollCheckBoundary(name, readFingerprint, waiting) }
      : {}),
    ...(seam.scrollCheckDeadlineMarginMs !== null ? { deadlineMarginMs: seam.scrollCheckDeadlineMarginMs } : {})
  };
}

/** Requests the scan proxy's per-visit traffic and byte budgets have refused or cut, so far. */
function proxyCaptureLossCount(diagnostics: PublicScanProxyDiagnostics): number {
  return (
    (diagnostics.trafficBudget.captureLoss?.count ?? 0) +
    (diagnostics.responseByteBudget.captureLoss?.count ?? 0) +
    (diagnostics.uploadByteBudget.captureLoss?.count ?? 0)
  );
}

/** Wait for the page route's handlers in flight, at most `maxMs`. */
async function settleRoutesWithin(inFlight: ReadonlySet<Promise<void>>, maxMs: number): Promise<void> {
  if (inFlight.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.allSettled([...inFlight]).then(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function phaseAwareFingerprintEvents(
  finalEvents: FingerprintEventSummary[],
  passiveEvents: FingerprintEventSummary[] | null,
  passivePhaseId: number,
  finalPhaseId: number
): Array<FingerprintEventSummary & { phaseId: number }> {
  if (!passiveEvents || passivePhaseId === finalPhaseId) {
    return finalEvents.map((event) => ({ ...event, phaseId: finalPhaseId }));
  }

  const passiveByApi = new Map(passiveEvents.map((event) => [event.api, event]));
  const attributed = finalEvents.flatMap((event) => {
    // Take the passive read at its recorded value rather than clamping it to
    // the final read. The counters are cumulative, so the final read normally
    // dominates and this is identical to the old Math.min; it differs only when
    // the final read came back LOWER, which happens for the same reason the
    // recovery loop below exists (a frame stops being readable mid-visit and
    // its counter is no longer included). Clamping there threw away calls the
    // scanner had already observed and published the smaller number as a
    // complete measurement.
    const passiveCount = Math.max(0, passiveByApi.get(event.api)?.count ?? 0);
    const laterCount = Math.max(0, event.count - passiveCount);
    return [
      ...(passiveCount > 0 ? [{ ...event, count: passiveCount, phaseId: passivePhaseId }] : []),
      ...(laterCount > 0 ? [{ ...event, count: laterCount, phaseId: finalPhaseId }] : [])
    ];
  });
  // The observer's counters are cumulative, so the final read normally covers
  // every API the passive read saw. It does not when a frame stops being
  // readable before the end of the visit (a navigation or a removed iframe):
  // iterating only finalEvents then silently discarded a call the scanner had
  // already recorded, turning observed evidence into an absence. Keep the
  // passive observation on its own phase.
  const seen = new Set(finalEvents.map((event) => event.api));
  for (const event of passiveEvents) {
    if (seen.has(event.api) || event.count <= 0) continue;
    attributed.push({ ...event, phaseId: passivePhaseId });
  }
  return attributed;
}

export function phaseAwareDetections(
  finalDetections: FingerprintDetectionSummary[],
  passiveDetections: FingerprintDetectionSummary[] | null,
  passivePhaseId: number,
  finalPhaseId: number
): {
  detections: Array<FingerprintDetectionSummary & { phaseId: number }>;
  attributionIncomplete: boolean;
} {
  if (!passiveDetections || passivePhaseId === finalPhaseId) {
    return {
      detections: finalDetections.map((detection) => ({ ...detection, phaseId: finalPhaseId })),
      attributionIncomplete: false
    };
  }

  const keyOf = (detection: FingerprintDetectionSummary) => `${detection.kind}\u0000${detection.heuristic}`;
  const passiveByKey = new Map(passiveDetections.map((detection) => [keyOf(detection), detection]));
  const finalKeys = new Set<string>();
  const detections: Array<FingerprintDetectionSummary & { phaseId: number }> = [];
  let attributionIncomplete = false;

  for (const detection of finalDetections) {
    const key = keyOf(detection);
    finalKeys.add(key);
    const passive = passiveByKey.get(key);
    if (!passive) {
      detections.push({ ...detection, phaseId: finalPhaseId });
      continue;
    }

    // The passive snapshot is phase-pure. When the cumulative final record is
    // identical, nothing new happened. When it changed, the schema cannot
    // express a lossless per-phase delta for maxima/set-valued evidence, so
    // retain only the known passive fact and report capture loss for the rest.
    detections.push({ ...passive, phaseId: passivePhaseId });
    if (!isDeepStrictEqual(detection, passive)) attributionIncomplete = true;
  }

  for (const passive of passiveDetections) {
    if (finalKeys.has(keyOf(passive))) continue;
    detections.push({ ...passive, phaseId: passivePhaseId });
    attributionIncomplete = true;
  }

  return { detections, attributionIncomplete };
}

/**
 * The HTTP status of the document the frozen scan subject shows
 * (subject-validity-v4).
 *
 * `page.goto` resolves with the FIRST document's response, but the subject is
 * frozen later, after network idle, and a script navigation can commit in
 * between: a 200 loader that redirects to a 403 block page, or a static host's
 * 404 that redirects to the 200 app shell. The status must describe the same
 * document as the subject's title, text and requests.
 *
 * Redirect hops and 204/205 responses are excluded, because Chromium commits
 * neither as a document. The newest remaining document on the subject's
 * ORIGIN wins, not one at the subject's exact URL: an SPA fallback restores the
 * requested path with `history.replaceState`, so the subject URL is exactly the
 * URL that answered 404. With no document on that origin the newest delivered
 * document stands, then the navigation response.
 */
export function frozenSubjectDocumentStatus(
  documents: readonly { url: string; status: number; redirected: boolean }[],
  trustedSubjectUrl: string,
  navigationResponseStatus: number | null
): number | null {
  const delivered = documents.filter(
    (candidate) => !candidate.redirected && candidate.status !== 204 && candidate.status !== 205
  );
  for (let index = delivered.length - 1; index >= 0; index -= 1) {
    if (sameScanSubjectUrl(delivered[index].url, trustedSubjectUrl)) return delivered[index].status;
  }
  return delivered.at(-1)?.status ?? navigationResponseStatus;
}

export function sameScanSubjectUrl(url: string, recordedUrl: string): boolean {
  const parsed = safeParseUrl(url);
  const recorded = safeParseUrl(recordedUrl);
  return (
    parsed !== null &&
    recorded !== null &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (recorded.protocol === "http:" || recorded.protocol === "https:") &&
    parsed.origin === recorded.origin
  );
}

function throwIfScanAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw scanAbortError(signal);
}

/**
 * Wait for every routed request handler to finish before evidence is read.
 *
 * `onDeadline` makes the wait degradable. At the FINAL evidence boundary a
 * handler still in flight when the deadline lands used to reject the whole
 * visit, so one slow route discarded a measurement that had already completed
 * every phase. Recording the loss and publishing what was measured is the
 * better answer there; every earlier boundary still fails closed, because
 * continuing past one would attribute a phase's requests to the wrong phase.
 *
 * Cancellation always throws: a caller that went away is not owed a report.
 */
async function settleRoutedRequests(
  inFlight: ReadonlySet<Promise<void>>,
  started: number,
  signal?: AbortSignal,
  onDeadline?: () => void
): Promise<void> {
  while (inFlight.size > 0) {
    throwIfScanAborted(signal);
    try {
      await withScanTimeout(Promise.allSettled([...inFlight]), started);
    } catch (error) {
      throwIfScanAborted(signal);
      if (!onDeadline || !isScanBudgetError(error)) throw error;
      onDeadline();
      return;
    }
  }
  throwIfScanAborted(signal);
}

async function captureGpcReadback(input: {
  page: Page;
  request: Request | null;
  started: number;
  signal?: AbortSignal;
}): Promise<PendingGpcReadback> {
  if (!input.request) {
    return { request: null, header: "unobservable", jsSignal: "unobservable" };
  }

  const header = await withScanTimeout(input.request.headerValue("sec-gpc"), input.started)
    .then<GpcVerificationFactsR2["header"]>((value) =>
      value === null ? "confirmed-absent" : value === "1" ? "confirmed-present" : "unobservable"
    )
    .catch(() => {
      throwIfScanAborted(input.signal);
      return "unobservable" as const;
    });
  const jsSignal = await withScanTimeout(
    input.page.evaluate(() => {
      try {
        if (!("globalPrivacyControl" in navigator)) return "confirmed-absent" as const;
        const value = (navigator as Navigator & { globalPrivacyControl?: unknown }).globalPrivacyControl;
        return value === true
          ? "confirmed-true" as const
          : value === false
            ? "confirmed-false" as const
            : value === undefined
              ? "confirmed-absent" as const
              : "read-failed" as const;
      } catch {
        return "read-failed" as const;
      }
    }),
    input.started
  ).catch(() => {
    throwIfScanAborted(input.signal);
    return "read-failed" as const;
  });

  return { request: input.request, header, jsSignal };
}

export async function decideRoutedRequest({
  request,
  page,
  targetUrl,
  warnings,
  requestBudget,
  publicHostChecks,
  shieldsBlockingEnabled,
  adblockEngine,
  verifyPublicUrl = assertPublicHttpUrl,
  onVerificationRefused
}: {
  request: RoutedRequestLike;
  page: RoutePageLike;
  targetUrl: URL;
  warnings: ScanWarningCollector;
  requestBudget: ScanRequestBudget;
  publicHostChecks: Map<string, Promise<void>>;
  shieldsBlockingEnabled?: boolean;
  adblockEngine?: RouteAdblockEngine | null;
  verifyPublicUrl?: (url: URL) => Promise<void>;
  /**
   * Called with the error this request's public-host verification rejected
   * with, before the request is aborted for it, whether the check ran for
   * this request or was shared with an earlier one. The decision itself
   * carries no error.
   */
  onVerificationRefused?: (error: unknown) => void;
}): Promise<ScanRouteDecision> {
  const requestUrl = request.url();
  // Capture synchronously, before DNS/public-host verification awaits: a frame
  // can navigate or detach while that check is in flight. The raw source URL is
  // used only in memory by adblock-rust and is never logged or persisted.
  const shieldsContext = adblockEngine ? shieldsRequestContext(request, page, targetUrl) : null;
  const shieldsMethod = adblockEngine ? safeRequestMethod(request) : "GET";
  const decision = await verifyRoutedHttpRequest({
    requestUrl,
    warnings,
    requestBudget,
    verifyPublicUrl: async (parsed) => {
      // Memoize the SSRF/public-address check per host:port so the DNS lookup
      // runs once per host instead of once per subresource, which otherwise
      // serializes a DNS round-trip in front of every request and skews timing.
      const hostCheckKey = `${parsed.protocol}//${parsed.hostname}:${parsed.port}`;
      let hostCheck = publicHostChecks.get(hostCheckKey);
      if (!hostCheck) {
        hostCheck = verifyPublicUrl(parsed);
        publicHostChecks.set(hostCheckKey, hostCheck);
      }
      try {
        await hostCheck;
        publicHostCheckFailures.get(publicHostChecks)?.delete(hostCheckKey);
      } catch (error) {
        // A transient DNS failure must not poison every later request to this
        // host for the rest of the visit. Retry once, while keeping a repeated
        // rejection cached so one dead host cannot trigger up to the full route
        // budget in DNS work. Only the owner of the exact rejected promise may
        // update this state; concurrent waiters share its result.
        if (publicHostChecks.get(hostCheckKey) === hostCheck) {
          let failures = publicHostCheckFailures.get(publicHostChecks);
          if (!failures) {
            failures = new Map();
            publicHostCheckFailures.set(publicHostChecks, failures);
          }
          const attempts = (failures.get(hostCheckKey) ?? 0) + 1;
          failures.set(hostCheckKey, attempts);
          if (attempts < MAX_PUBLIC_HOST_CHECK_ATTEMPTS) {
            publicHostChecks.delete(hostCheckKey);
          }
        }
        onVerificationRefused?.(error);
        throw error;
      }
    }
  });
  if (decision.action === "abort") {
    return { action: "abort", blockedByShields: false };
  }

  const shieldsMatched =
    adblockEngine && shieldsContext
      ? shieldsContext.eligible &&
        adblockEngine.checkWithMethod(
          requestUrl,
          shieldsContext.sourceUrl,
          mapRequestType(request.resourceType(), { subFrame: requestIsSubFrameNavigation(request) }),
          shieldsMethod
        )
      : undefined;

  if (shieldsBlockingEnabled && shieldsMatched) {
    return { action: "abort", blockedByShields: true, shieldsMatched: true };
  }

  return {
    action: "continue",
    blockedByShields: false,
    ...(shieldsMatched !== undefined ? { shieldsMatched } : {})
  };
}

type ShieldsRequestContext = {
  /** Whether this request participates in classification/block simulation. */
  eligible: boolean;
  /** Raw, transient adblock-rust source_url; never part of a report. */
  sourceUrl: string;
};

/**
 * Resolve adblock-rust's source_url from the document that initiated a request.
 * Playwright exposes the frame being navigated for a subframe navigation, whose
 * URL is often empty until commit, so that case uses its parent document. A
 * Service Worker has no frame and must be checked before calling frame().
 */
function shieldsRequestContext(request: RoutedRequestLike, page: RoutePageLike, targetUrl: URL): ShieldsRequestContext {
  const mainFrame = safeMainFrame(page);
  const fallback = httpUrlFromFrameChain(mainFrame) ?? targetUrl.toString();
  const serviceWorker = safeServiceWorker(request);
  if (serviceWorker) {
    return {
      eligible: true,
      sourceUrl: safeHttpUrl(safeWorkerUrl(serviceWorker)) ?? fallback
    };
  }

  const frame = safeRequestFrame(request);
  if (request.isNavigationRequest()) {
    // The scanner intentionally never blocks its main document. Playwright can
    // also expose a navigation before its frame exists; fail open in that
    // ambiguous case rather than accidentally aborting the page under test.
    if (!frame || frame === mainFrame) {
      return { eligible: false, sourceUrl: fallback };
    }
    return {
      eligible: true,
      sourceUrl: httpUrlFromFrameChain(safeParentFrame(frame)) ?? fallback
    };
  }

  return {
    eligible: true,
    sourceUrl: httpUrlFromFrameChain(frame) ?? fallback
  };
}

function httpUrlFromFrameChain(frame: RouteFrameLike | null): string | null {
  const seen = new Set<RouteFrameLike>();
  let current = frame;
  while (current && !seen.has(current)) {
    seen.add(current);
    const url = safeHttpUrl(safeFrameUrl(current));
    if (url) return url;
    current = safeParentFrame(current);
  }
  return null;
}

function safeHttpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function safeFrameUrl(frame: RouteFrameLike): string | null {
  try {
    return frame.url();
  } catch {
    return null;
  }
}

function safeMainFrame(page: RoutePageLike): RouteFrameLike | null {
  try {
    return page.mainFrame();
  } catch {
    return null;
  }
}

function safeParentFrame(frame: RouteFrameLike): RouteFrameLike | null {
  try {
    return frame.parentFrame();
  } catch {
    return null;
  }
}

/**
 * A navigation into a nested browsing context, which adblock-rust types as
 * `subdocument` rather than `document`. Playwright uses the same
 * `document` resource type for both, so the frame's parent is the only
 * available discriminator. Unknown frame topology falls back to the top-level
 * type, matching the previous behavior rather than guessing.
 */
function requestIsSubFrameNavigation(request: RoutedRequestLike): boolean {
  if (request.resourceType() !== "document") return false;
  const frame = safeRequestFrame(request);
  return frame !== null && safeParentFrame(frame) !== null;
}

function safeRequestFrame(request: RoutedRequestLike): RouteFrameLike | null {
  try {
    return request.frame();
  } catch {
    return null;
  }
}

function safeRequestMethod(request: RoutedRequestLike): string {
  try {
    const method = request.method?.().trim().toUpperCase();
    return method || "GET";
  } catch {
    return "GET";
  }
}

function safeServiceWorker(request: RoutedRequestLike): RouteWorkerLike | null {
  try {
    return request.serviceWorker?.() ?? null;
  } catch {
    return null;
  }
}

function safeWorkerUrl(worker: RouteWorkerLike): string | null {
  try {
    return worker.url();
  } catch {
    return null;
  }
}

async function getSharedBrowser(): Promise<Browser> {
  if (sharedBrowser?.isConnected()) {
    return sharedBrowser;
  }

  // The Chromium sandbox stays opt-in per deployment: it needs kernel features
  // (unprivileged user namespaces or a setuid helper) the container platform
  // may not provide, and a launch that fails there would break every scan. Set
  // the env to "1" only after verifying a deployed scan succeeds with it. The
  // container process itself runs as a non-root user either way (Dockerfile).
  browserLaunchPromise ??= withScannerOperationDeadline<Browser>(
    async () => {
      // The DevTools endpoint must exist at launch time (Chromium binds it
      // during startup), so a free loopback port is reserved first and handed
      // to the launch flag. Loopback only: Chromium binds remote debugging on
      // 127.0.0.1 by default.
      const devtoolsPort = await reserveLoopbackPort();
      const browser = await chromium.launch({
        headless: true,
        args: [...SCAN_CHROMIUM_LAUNCH_ARGS, `--remote-debugging-port=${devtoolsPort}`],
        chromiumSandbox: chromiumSandboxEnabled(),
        env: browserProcessEnvironment()
      });
      sharedBrowserStates.set(browser, {
        devtoolsPort,
        sharedWorkerAttacher: null,
        leases: 0,
        retired: false,
        closing: false
      });
      return browser;
    },
    {
      label: "Chromium launch",
      timeoutMs: SCANNER_OPERATION_TIMEOUT_MS,
      createTimeoutError: () =>
        new PublicScanError("The browser runtime could not start in time. Try again shortly.", 503, "scanner-busy"),
      // Playwright launch does not expose an AbortSignal. If it eventually
      // materializes after losing the deadline race, close it immediately so
      // a timed-out launch cannot leak a browser process.
      onLateSuccess: (browser) => browser.close()
    }
  )
    .then(
    (browser) => {
      sharedBrowser = browser;
      browser.on("disconnected", () => {
        if (sharedBrowser === browser) {
          sharedBrowser = null;
          browserLaunchPromise = null;
        }
        closeSharedWorkerAttacher(browser);
      });
      return browser;
    },
    (error: unknown) => {
      // A failed launch must not be cached: leaving the rejected promise in
      // place would fail every later scan until the process restarts, even
      // after the transient cause (memory pressure, missing display) clears.
      browserLaunchPromise = null;
      throw error;
    }
  );

  return browserLaunchPromise;
}

/**
 * Count one visit as holding `browser` until the returned release runs. The
 * release is idempotent, and the last one of a retired browser closes it.
 * Every browser getSharedBrowser returns has its state.
 */
function leaseSharedBrowser(browser: Browser): () => void {
  const state = sharedBrowserStates.get(browser);
  if (!state) return () => undefined;
  state.leases += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.leases -= 1;
    closeRetiredSharedBrowserIfIdle(browser, state);
  };
}

/**
 * Mark a browser that could not open a context as retired, once the caller
 * has taken it out of the cache. It closes when no visit holds it, never
 * sooner, since a sibling visit may still be using it.
 */
function retireSharedBrowser(browser: Browser): void {
  const state = sharedBrowserStates.get(browser);
  if (!state) return;
  state.retired = true;
  closeRetiredSharedBrowserIfIdle(browser, state);
}

function closeRetiredSharedBrowserIfIdle(browser: Browser, state: SharedBrowserState): void {
  if (!state.retired || state.leases > 0 || state.closing) return;
  state.closing = true;
  closeSharedWorkerAttacher(browser);
  // Detached, so no visit's response waits on it, and bounded, because
  // Playwright sends Browser.close with no deadline.
  void runScannerCleanupWithinDeadline([{ label: "retired Chromium close", run: () => browser.close() }]);
}

/**
 * Open the worker realm channel against the measured page, in every arm, with
 * the arm's installers in the order they run inside each worker's pause.
 *
 * The page's target id comes from Playwright's own CDP session, so the
 * DevTools client attaches to exactly this page: any concurrent scan's page
 * is never attached. The same read gives the scan's browser context, whose
 * shared workers the channel witnesses. Throws when any step is unavailable;
 * the caller proceeds without the channel, every witnessed dedicated worker
 * is then an unread fingerprint realm, and the GPC arm records it as full
 * worker-verification loss rather than failing the scan.
 *
 * With the channel up, the visit's context is registered with the browser's
 * shared-worker attacher before the page navigates, so each shared worker of
 * the visit is held at its main script from its creation and the fingerprint
 * installer reads it (fingerprint-observer@10). That part is best effort
 * too: without it, each shared worker counts unread from the channel's
 * discovery, as every one did before.
 */
async function establishWorkerRealmChannel(
  context: BrowserContext,
  page: Page,
  installers: readonly WorkerRealmInstaller[],
  shared: {
    installer: FingerprintWorkerRealmInstaller;
    disabled: boolean;
    attachStepDelayMsForTests?: number;
  }
): Promise<{ session: DedicatedWorkerAttachSession; sharedVisit: SharedWorkerVisitChannel | null }> {
  // The port of the browser this context belongs to, not of whichever browser
  // launched last: a visit finishing on a retired browser dials its own.
  const owner = context.browser();
  const devtoolsPort = owner ? (sharedBrowserStates.get(owner)?.devtoolsPort ?? null) : null;
  if (devtoolsPort === null) {
    throw new Error("The shared browser exposes no DevTools port for the worker realm channel.");
  }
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
      throw new Error("The measured page target id was unavailable.");
    }
    if (typeof contextId !== "string" || contextId.length === 0) {
      throw new Error("The measured page's browser context id was unavailable.");
    }
    pageTargetId = targetId;
    browserContextId = contextId;
  } finally {
    await targetSession.detach().catch(() => undefined);
  }
  const wsUrl = await devtoolsBrowserWebSocketUrl(devtoolsPort);
  const channel = await openDevtoolsBrowserChannel(wsUrl);
  const session = new DedicatedWorkerAttachSession(channel, installers);
  try {
    // Shared workers first: the channel is established only with both, so
    // a visit is never left with a channel that holds its dedicated workers
    // but cannot see a shared one.
    await session.watchSharedWorkers(browserContextId);
    await session.attachToPage(pageTargetId);
  } catch (error) {
    session.close();
    throw error;
  }
  const sharedVisit =
    shared.disabled || owner === null
      ? null
      : await registerSharedWorkerVisit(owner, devtoolsPort, {
          browserContextId,
          pageTargetId,
          installer: shared.installer,
          ...(shared.attachStepDelayMsForTests !== undefined
            ? { attachStepDelayMsForTests: shared.attachStepDelayMsForTests }
            : {})
        });
  return { session, sharedVisit };
}

/** A shared-worker attacher's start and a visit's registration with it each wait this long at most. */
const SHARED_WORKER_ATTACHER_SETUP_TIMEOUT_MS = 3_000;

/**
 * Registers the visit's browser context with the browser's shared-worker
 * attacher and has the fingerprint installer watch its shared workers. Null
 * when no attacher could be started or the registration failed: the visit
 * then counts each of its shared workers unread, from the channel's
 * discovery alone.
 */
async function registerSharedWorkerVisit(
  browser: Browser,
  devtoolsPort: number,
  visit: {
    browserContextId: string;
    pageTargetId: string;
    installer: FingerprintWorkerRealmInstaller;
    attachStepDelayMsForTests?: number;
  }
): Promise<SharedWorkerVisitChannel | null> {
  const attacher = await sharedWorkerAttacherFor(browser, devtoolsPort);
  if (attacher === null) return null;
  try {
    const registered = await attacher.register({
      browserContextId: visit.browserContextId,
      pageTargetId: visit.pageTargetId,
      installCommands: visit.installer.sharedWorkerInstallCommands(),
      ...(visit.attachStepDelayMsForTests !== undefined
        ? { attachStepDelayMsForTests: visit.attachStepDelayMsForTests }
        : {})
    });
    visit.installer.watchSharedWorkers(registered);
    return registered;
  } catch {
    return null;
  }
}

/**
 * The browser's one shared-worker attacher, started by the first visit that
 * asks. Concurrent visits share one start, since the pending start is stored
 * before anything is awaited; a start that failed, or an attacher whose
 * thread or connection was lost, is replaced by the next visit that asks.
 */
function sharedWorkerAttacherFor(browser: Browser, devtoolsPort: number): Promise<SharedWorkerAttacher | null> {
  const state = sharedBrowserStates.get(browser);
  if (!state || state.closing) return Promise.resolve(null);
  const pending = state.sharedWorkerAttacher;
  if (pending === null) return startSharedWorkerAttacher(state, devtoolsPort);
  return pending.then((attacher) => {
    if (attacher !== null && !attacher.isLost()) return attacher;
    if (state.sharedWorkerAttacher === pending) state.sharedWorkerAttacher = null;
    return state.closing ? null : startSharedWorkerAttacher(state, devtoolsPort);
  });
}

function startSharedWorkerAttacher(state: SharedBrowserState, devtoolsPort: number): Promise<SharedWorkerAttacher | null> {
  if (state.sharedWorkerAttacher !== null) {
    return state.sharedWorkerAttacher.then((attacher) => (attacher !== null && !attacher.isLost() ? attacher : null));
  }
  const started = devtoolsBrowserWebSocketUrl(devtoolsPort)
    .then((webSocketUrl) =>
      SharedWorkerAttacher.open(webSocketUrl, {
        readyTimeoutMs: SHARED_WORKER_ATTACHER_SETUP_TIMEOUT_MS,
        registerTimeoutMs: SHARED_WORKER_ATTACHER_SETUP_TIMEOUT_MS
      })
    )
    .catch(() => null);
  state.sharedWorkerAttacher = started;
  return started;
}

/** Stops a browser's shared-worker attacher, when it has one; idempotent. */
function closeSharedWorkerAttacher(browser: Browser): void {
  const state = sharedBrowserStates.get(browser);
  const pending = state?.sharedWorkerAttacher ?? null;
  if (!state || pending === null) return;
  state.sharedWorkerAttacher = null;
  void pending.then((attacher) => attacher?.close());
}

/** Reserve a free loopback TCP port by binding and immediately releasing it. */
async function reserveLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const bound = server.address();
      const port = bound && typeof bound === "object" ? bound.port : null;
      server.close(() => {
        if (port === null) reject(new Error("No loopback port could be reserved."));
        else resolve(port);
      });
    });
  });
}

export async function closeSharedBrowserForTests(): Promise<void> {
  // A scan that failed in setup can leave its launch in flight (the deadline
  // adopts it), and that launch would land after this close and keep the
  // test process alive. The launch has its own deadline, so this is bounded.
  const launching = browserLaunchPromise;
  if (launching) await launching.catch(() => undefined);
  const browser = sharedBrowser;
  sharedBrowser = null;
  browserLaunchPromise = null;
  if (browser) {
    closeSharedWorkerAttacher(browser);
    await runScannerCleanupWithinDeadline([
      { label: "shared Chromium test cleanup", run: () => browser.close() }
    ]);
  }
}

export function createContextOptions(payload: ScanRequestPayload, proxyServer: string): BrowserContextOptions {
  const shared = {
    colorScheme: SCAN_COLOR_SCHEME,
    locale: SCAN_LOCALE,
    proxy: { server: proxyServer, bypass: "<-loopback>" },
    // Fresh scan contexts do not need persisted workers. Blocking registration
    // closes Playwright's documented route-visibility gap and keeps every
    // network path inside the page route plus connect-time proxy controls.
    serviceWorkers: "block" as const,
    timezoneId: SCAN_TIMEZONE
  };

  if (payload.device === "mobile") {
    return {
      ...devices["Pixel 7"],
      ...shared,
      viewport: MOBILE_VIEWPORT
    };
  }

  return {
    ...shared,
    viewport: DESKTOP_VIEWPORT
  };
}

async function installFingerprintObserver(page: Page, firstPartySiteKey: string): Promise<void> {
  // The registrable domain of the scanned site rides along as the init-script
  // argument so the in-page listener-origin classification can recognize
  // same-site sibling subdomains (see fingerprintObserverInitScript).
  await page.addInitScript(fingerprintObserverInitScript, firstPartySiteKey);
}

async function collectCookies(context: BrowserContext, firstPartyDomain: string): Promise<CookieRecord[]> {
  const cookies = await context.cookies();
  return cookies
    .map((cookie) => ({
      name: cookie.name,
      domain: cookie.domain,
      path: cookie.path,
      sameSite: cookie.sameSite,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      session: cookie.expires === -1,
      thirdParty: isThirdParty(firstPartyDomain, cookie.domain.replace(/^\./, ""))
    }))
    .sort((a, b) => Number(b.thirdParty) - Number(a.thirdParty) || a.domain.localeCompare(b.domain));
}

async function capturePassiveBoundary<T>(operation: Promise<T>): Promise<PassiveBoundaryOutcome<T>> {
  try {
    return { ok: true, value: await operation };
  } catch (error) {
    return { ok: false, kind: isScanBudgetError(error) ? "timeout" : "dropped" };
  }
}

/**
 * Click the requested consent-banner choice (Accept all / Reject all) in the
 * first frame that has a recognizable control: known CMP selectors first, then
 * a conservative whole-label text match (see lib/consent-interaction.ts). After
 * a successful click, waits briefly so the post-choice tracker burst lands in
 * the request log before collection. Bounded by the scan budget, first-layer
 * only, and honest on failure: `clicked: false` means the visit stays
 * pre-consent, and the caller discloses exactly that.
 */
async function applyConsentChoice(
  page: Page,
  choice: ConsentChoice,
  started: number,
  shadowRootCapability: string,
  usableDocument: () => boolean,
  beforeSubframeEvaluationForTests?: (frame: Frame) => Promise<void>
): Promise<ConsentChoiceProbeOutcome> {
  const summary: ConsentInteractionSummary = { mode: choice, clicked: false };
  let readableFrames = 0;
  let unreadableFrames = 0;
  let dispatchedControls = 0;
  let limited = false;
  let mainFrameNavigations = 0;
  if (MAX_SCAN_DURATION_MS - (Date.now() - started) < CONSENT_CLICK_MIN_BUDGET_MS) {
    return { summary, readableFrames, unreadableFrames, dispatchedControls, mainFrameNavigations, budgetExhausted: true };
  }

  const onFrameNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) mainFrameNavigations += 1;
  };
  page.on("framenavigated", onFrameNavigated);
  try {

    const args = consentClickArgs(choice, shadowRootCapability);
    search: for (let attempt = 0; attempt < CONSENT_BANNER_RETRIES && !summary.clicked; attempt += 1) {
      // Main frame first; consent iframes (Sourcepoint and similar) after it.
      if (!usableDocument()) break;
      const frames = page.frames();
      // Only the read-only readiness check can run concurrently. Never race
      // two choices or leave a late click queued in an uncommitted document.
      const ready = await readFrameBatch(frames, frame => frame.evaluate(() => document.readyState), 900);
      for (const [index, frame] of frames.entries()) {
        // Keep deterministic lifecycle coordination outside the capture-loss
        // catch: a broken test hook must fail the test, not become site evidence.
        if (beforeSubframeEvaluationForTests && frame !== page.mainFrame()) {
          await beforeSubframeEvaluationForTests(frame);
        }
        if (!usableDocument()) break search;
        if (!ready[index]) { unreadableFrames++; continue; }
        const now = Date.now();
        const expiresAt = Math.min(started + MAX_SCAN_DURATION_MS, now + 5_000);
        if (expiresAt <= now) break search;
        let outcome: ConsentClickOutcome | null;
        try {
          outcome = await withScanDeadline(frame.evaluate(findAndClickConsentControl, { ...args, expiresAt }),
            now, expiresAt - now, scanTimeoutError);
          readableFrames += 1;
        } catch (error) {
          if (isScanBudgetError(error)) {
            unreadableFrames++;
            break search;
          }
          // The in-page result is the ONLY evidence of what happened in this
          // frame, so losing it is not the same as searching and finding nothing.
          // A control that reloads the page on click destroys its own context
          // this way, which means the very outcome the probe exists to record is
          // the one most likely to arrive as an error.
          unreadableFrames += 1;
          outcome = null;
        }
        if (outcome && !outcome.clicked) {
          dispatchedControls += outcome.dispatched;
          limited ||= !!outcome.limited;
        }
        if (!outcome?.clicked) continue;
        summary.clicked = true;
        if (outcome.cmp) summary.cmp = outcome.cmp;
        if (outcome.selector) summary.selector = outcome.selector;
        if (outcome.matchedText) summary.matchedText = outcome.matchedText;
        if (frame !== page.mainFrame()) summary.frameUrl = frame.url();
        break;
      }
      // Banners often render after network idle; retry briefly while budget allows.
      if (!summary.clicked && attempt < CONSENT_BANNER_RETRIES - 1) {
        if (MAX_SCAN_DURATION_MS - (Date.now() - started) < CONSENT_CLICK_MIN_BUDGET_MS) break;
        await page.waitForTimeout(CONSENT_BANNER_RETRY_WAIT_MS);
      }
    }

    let settleInterrupted = false;
    if (summary.clicked) {
      const settleMs = Math.min(CONSENT_SETTLE_WAIT_MS, MAX_SCAN_DURATION_MS - (Date.now() - started) - 1_000);
      // Never throw after a successful click (the caller's failure fallback would
      // misreport it as un-clicked), so budget the idle wait locally instead of
      // via the throwing scanTimeout helper.
      //
      // The settle wait needs the same treatment and did not have it. A closing
      // page or context rejects waitForTimeout, that rejection escaped to the
      // caller, and the caller turned ANY rejection into `clicked: false`. The
      // published report then said nothing was clicked while post-click cookies
      // and requests sat in the log: a false statement about the visit, not a
      // hedged unknown. This comment described the invariant the line below it
      // broke.
      if (settleMs > 0) {
        await page.waitForTimeout(settleMs).catch(() => {
          settleInterrupted = true;
        });
      }
      const idleBudgetMs = MAX_SCAN_DURATION_MS - (Date.now() - started) - 500;
      if (idleBudgetMs > 250) {
        await page
          .waitForLoadState("networkidle", { timeout: Math.min(CONSENT_SETTLE_IDLE_TIMEOUT_MS, idleBudgetMs) })
          .catch(() => undefined);
      }
    }

    // Swallowing the settle failure keeps the click honest, but it must not
    // promote the run to a complete post-choice observation: whatever the site
    // did after the click may never have been recorded. The caller turns this
    // into capture loss rather than a failure, because the click itself is real.
    return {
      summary,
      readableFrames,
      unreadableFrames,
      dispatchedControls,
      limited,
      mainFrameNavigations,
      settleInterrupted
    };
  } finally {
    page.off("framenavigated", onFrameNavigated);
  }
}

/**
 * Type synthetic input into eligible visible fields with native form submission
 * blocked. Focus/input/blur handlers may send requests: this is an active
 * observation. Teardown-only transmissions are outside its coverage.
 */
// Exported for the disclosure regression test: the failure this function must
// survive is typeSentinelIntoFields rejecting after it has already typed into
// fields, which cannot be provoked from scanSiteWithMeasurement without a full
// browser. Same reason typeSentinelIntoFields itself is exported.
export async function probeKeystrokeExfiltration(
  page: Page,
  trustedSubjectUrl: string,
  firstPartyHostname: string,
  started: number,
  warnings: ScanWarningCollector,
  boundedPageCollectorKey: string,
  lifecycle: KeystrokeProbeLifecycle,
  routing?: KeystrokeProbeRouting
): Promise<KeystrokeProbeOutcome> {
  // Every exit that leaves r2's keystroke detector other than complete adds a
  // v1 line its readers censor the keystroke claim for, since v1 has no
  // detector ledger: this one, the request-loss line where the capture closes,
  // and the scan's own lines for a lost subject or a deadline cancel.
  if (MAX_SCAN_DURATION_MS - (Date.now() - started) < KEYSTROKE_PROBE_MIN_BUDGET_MS) {
    warnings.add(KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING);
    return { status: "partial", reason: "budget-unavailable", detection: null };
  }
  if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
    return { status: "skipped", reason: "load-failed", detection: null, subjectLost: true };
  }

  const sentinel = createSentinel(randomBytes(6).toString("hex"));
  const encodings = sentinelEncodings(sentinel);
  const captured = createProbeRequestCaptureState();
  // Each kept entry's request, so the route's decision on it can be read
  // before matching.
  const capturedRequests = new Map<CapturedRequest, Request>();
  const onRequest = (request: Request) => {
    if (lifecycle.cancelled) return;
    // The page route aborts these for as long as this listener lives, and the
    // request event fires before the route runs: a stopped navigation is
    // capture loss, not the test value leaving. One that would have carried
    // the value to a third party is also the case the probe exists to find,
    // so it leaves the probe incomplete rather than a complete negative.
    if (isActiveProbeBlockedRequest(request)) {
      if (blockedNavigationMayCarrySentinel(request, encodings, firstPartyHostname)) {
        addProbeCaptureLoss(captured, "failure");
      }
      return;
    }
    const entry = captureProbeRequest(captured, request, firstPartyHostname);
    if (entry) capturedRequests.set(entry, request);
  };

  page.on("request", onRequest);
  lifecycle.stopCapture = () => page.off("request", onRequest);
  // The capture's loss count when the first keystroke was dispatched, taken in
  // Node before the typing call, so no request the typing provoked can be
  // counted ahead of it. A request the page started earlier whose event lands
  // later counts as after it, which only errs toward the "may have carried"
  // line. Held here rather than on `typed`, which a throw leaves unassigned.
  const keystrokeDispatch = { captureLossBefore: null as number | null };
  let typed: { count: number; types: string[]; subjectLost: boolean; omittedCandidateCount: number; preventedFieldCount: number };
  // Disclosure must survive a mid-probe failure. Typing has already happened by
  // the time anything below can throw, and those requests stay in the retained
  // log, so a scan that reports them without saying the scanner provoked them
  // is publishing its own traffic as the site's.
  //
  // The count therefore has to be read from lifecycle.typedFieldCount, which
  // onTypedField advances after every field that actually took the sentinel.
  // A local mirror assigned from the resolved `typed.count` cannot serve this:
  // when typeSentinelIntoFields is what rejects, the assignment never runs and
  // the mirror is still 0, so the catch below silently skipped the disclosure
  // for fields it had already typed into. The scan-level handler above reads
  // the live counter for exactly this reason.
  try {
    typed = await typeSentinelIntoFields(
      page,
      sentinel,
      trustedSubjectUrl,
      boundedPageCollectorKey,
      started,
      {
        isCancelled: () => lifecycle.cancelled,
        onTypedField: (count) => {
          lifecycle.typedFieldCount = count;
        },
        onKeystrokeDispatch: () => {
          lifecycle.dispatched = true;
          keystrokeDispatch.captureLossBefore ??= captured.captureLossCount;
        }
      }
    );
    if (lifecycle.cancelled) {
      return { status: "partial", reason: "budget-unavailable", detection: null };
    }
    // A field left untested or refusing the value leaves the detector
    // partial on every exit below.
    if (typed.omittedCandidateCount > 0 || typed.preventedFieldCount > 0) {
      warnings.add(KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING);
    }
    if (typed.count === 0 && lifecycle.dispatched) {
      warnings.add(typed.subjectLost ? TYPING_ATTEMPT_OMITTED : TYPING_ATTEMPT_RECORDED);
    }
    if (typed.subjectLost) {
      if (typed.count > 0) addKeystrokeProbeDisclosure(warnings, typed.count, false);
      return typed.count > 0
        ? { status: "partial", reason: "load-failed", detection: null, subjectLost: true }
        : { status: "skipped", reason: "load-failed", detection: null, subjectLost: true };
    }
    if (typed.count === 0) {
      const evidenceCapLossCount = Math.min(
        Number.MAX_SAFE_INTEGER,
        captured.capLossCount + typed.omittedCandidateCount
      );
      const failureLossCount = Math.min(
        Number.MAX_SAFE_INTEGER,
        captured.failureLossCount + typed.preventedFieldCount
      );
      return completedKeystrokeProbeOutcome(null, evidenceCapLossCount, failureLossCount);
    }
    const waitMs = Math.min(KEYSTROKE_EXFIL_WAIT_MS, MAX_SCAN_DURATION_MS - (Date.now() - started) - 250);
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    if (lifecycle.cancelled) {
      return { status: "partial", reason: "budget-unavailable", detection: null };
    }
    if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
      addKeystrokeProbeDisclosure(warnings, typed.count, false);
      return { status: "partial", reason: "load-failed", detection: null, subjectLost: true };
    }
    // The wait is over. Close the capture, then let the route's decision on
    // every captured request land before reading any of them below.
    lifecycle.stopCapture();
    await routing?.settle();
  } catch {
    if (!lifecycle.cancelled) {
      if (lifecycle.typedFieldCount > 0) addKeystrokeProbeDisclosure(warnings, lifecycle.typedFieldCount);
      else if (lifecycle.dispatched) warnings.add(TYPING_ATTEMPT_RECORDED);
      warnings.add(KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING);
    }
    return { status: "failed", reason: "scan-failed", detection: null };
  } finally {
    lifecycle.stopCapture();
    // The capture is closed, so its loss count is final on every exit. A
    // stopped navigation that may have carried the value, a request the
    // capture could not read, and one it cut or skipped at its bounds each
    // withhold the keystroke claim on r2 through the detector status; v1 has
    // no detector ledger, and without a line it published the absence. The
    // unread-request line says such a request may have carried the test
    // value, which holds only for a loss after the first keystroke: the page
    // has not seen the value before then. A loss with no keystroke after it
    // takes the incomplete-test line, which holds with nothing typed. Once
    // cancelled, the scan-level handler has frozen the warnings and the
    // incomplete-probe line already covers the probe.
    if (!lifecycle.cancelled && captured.captureLossCount > 0) {
      const lossBeforeKeystroke = keystrokeDispatch.captureLossBefore;
      warnings.add(
        lossBeforeKeystroke !== null && captured.captureLossCount > lossBeforeKeystroke
          ? KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING
          : KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING
      );
    }
  }

  if (lifecycle.cancelled) {
    return { status: "partial", reason: "budget-unavailable", detection: null };
  }
  addKeystrokeProbeDisclosure(warnings, typed.count);

  const evidenceCapLossCount = Math.min(
    Number.MAX_SAFE_INTEGER,
    captured.capLossCount + typed.omittedCandidateCount
  );
  const failureLossCount = Math.min(
    Number.MAX_SAFE_INTEGER,
    captured.failureLossCount + typed.preventedFieldCount
  );
  // A request the Shields engine aborted in a blocking visit never left the
  // browser, so it names no recipient, and the comparison shows that change.
  // Through synthetic-sentinel@5 it was matched like any other. The route
  // guard's aborts stay: an address that is not public or cannot be verified,
  // a URL that is not HTTP, and a request past the routed-request budget are
  // the scanner's own refusals, and no loss leaves the input claim incomplete
  // for any of them, so dropping one would turn the page sending the value
  // into a complete finding that it did not. A URL over the recorded-URL cap
  // never reaches this list; the capture counted it as loss.
  const matched = routing
    ? captured.requests.filter((entry) => {
        const request = capturedRequests.get(entry);
        return request === undefined || !routing.abortedByShields(request);
      })
    : captured.requests;
  const detection = buildKeystrokeExfiltrationDetection(
    findSentinelLeaks(encodings, matched),
    {
      fieldsTyped: typed.count,
      fieldTypes: typed.types
    }
  );

  return completedKeystrokeProbeOutcome(detection, evidenceCapLossCount, failureLossCount);
}

function addKeystrokeProbeDisclosure(
  warnings: ScanWarningCollector,
  count: number,
  evidenceRetained = true
): void {
  warnings.add(
    `This scan typed a synthetic test value into ${
      count === 1 ? "1 form field" : `${count} form fields`
    } with native form submission blocked. Focus, input and blur handlers may run and send requests. The value is synthetic and is not stored. ${
      evidenceRetained
        ? "Observed requests during typing and the following wait are included in the request log. Teardown-only transmissions are not measured."
        : "Requests from this incomplete probe were omitted from the recorded request log and counts."
    }`
  );
}

export async function typeSentinelIntoFields(
  page: Page,
  sentinel: string,
  trustedSubjectUrl: string,
  boundedPageCollectorKey: string,
  started: number,
  lifecycle?: {
    isCancelled: () => boolean;
    onTypedField: (count: number) => void;
    /** Called just before each typing call, whether or not the field keeps the value. */
    onKeystrokeDispatch?: () => void;
  }
): Promise<{ count: number; types: string[]; subjectLost: boolean; omittedCandidateCount: number; preventedFieldCount: number }> {
  if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
    return { count: 0, types: [], subjectLost: true, omittedCandidateCount: 0, preventedFieldCount: 0 };
  }
  // The two calls below that wait, the candidate lookup and the typing action,
  // are given this bound explicitly: the step ceiling, or whatever is left of
  // the scan budget when that is shorter. focus() and isVisible() take no
  // timeout and never wait; a detached element makes them throw at once.
  const stepTimeout = () => scanTimeout(started, KEYSTROKE_PROBE_STEP_TIMEOUT_MS);
  const locator = page.locator(FILLABLE_FIELD_SELECTOR);
  const rawCandidateCount = await locator.count();
  const totalCandidateCount = Number.isSafeInteger(rawCandidateCount) && rawCandidateCount > 0
    ? rawCandidateCount
    : 0;
  const candidateCount = Math.min(totalCandidateCount, MAX_PROBE_FIELD_CANDIDATES);
  const cappedCandidateCount = Math.max(0, totalCandidateCount - candidateCount);
  const types: string[] = [];
  let count = 0;
  // Fields the probe reached and typed into, where the page refused the input.
  // Tracked separately so a refused field is never reported as a typed one.
  let preventedFieldCount = 0;
  let failedCandidateCount = 0;
  let candidateIndex = 0;
  // Candidates never examined, for ANY reason the loop stops early. The count
  // used to come from the 64-candidate ceiling alone, but the loop also stops
  // at MAX_PROBE_FIELDS typed fields (8) and on cancellation, so a page with
  // more fillable fields than that left the rest unprobed while reporting zero
  // omissions. That zero made the detector `complete`, and the report then
  // published "no keystroke exfiltration" as a complete absence over fields the
  // scanner never touched.
  const omittedCandidates = (): number =>
    cappedCandidateCount + failedCandidateCount + Math.max(0, candidateCount - candidateIndex);

  for (
    ;
    candidateIndex < candidateCount && count < MAX_PROBE_FIELDS && !lifecycle?.isCancelled();
    candidateIndex += 1
  ) {
    const timeout = stepTimeout();
    const handle = await locator.nth(candidateIndex).elementHandle({ timeout }).catch(() => null);
    // Preserve earlier evidence when the candidate set disappears. Remaining
    // fields are omitted, rather than repeatedly waiting for missing elements.
    if (!handle) break;
    if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
      await handle.dispose().catch(() => undefined);
      return { count, types, subjectLost: true, omittedCandidateCount: omittedCandidates(), preventedFieldCount };
    }
    try {
      if (!(await handle.isVisible())) continue;
      const rawFieldType = await callBoundedElementCollector(
        handle,
        boundedPageCollectorKey,
        "fieldType"
      );
      const fieldType = isBoundedFieldType(rawFieldType) ? rawFieldType : "other";
      if (!["text", "search", "email", "tel", "url", "password", "textarea", "contenteditable"].includes(fieldType)) {
        failedCandidateCount += 1;
        continue;
      }
      if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
        return { count, types, subjectLost: true, omittedCandidateCount: omittedCandidates(), preventedFieldCount };
      }
      if (await callBoundedElementCollector(handle, boundedPageCollectorKey, "focusForProbe") !== true) {
        failedCandidateCount += 1;
        continue;
      }
      if (!sameScanSubjectUrl(page.url(), trustedSubjectUrl)) {
        return { count, types, subjectLost: true, omittedCandidateCount: omittedCandidates(), preventedFieldCount };
      }
      // Bind typing to the element handle from the trusted document. If a
      // navigation detaches it after the final origin check, Playwright throws;
      // page.keyboard.type could otherwise deliver the sentinel to whichever
      // element happens to gain focus in the replacement document.
      if (lifecycle?.isCancelled()) {
        return { count, types, subjectLost: false, omittedCandidateCount: omittedCandidates(), preventedFieldCount };
      }
      lifecycle?.onKeystrokeDispatch?.();
      await handle.type(sentinel, { delay: 1, timeout: stepTimeout() });
      // `type()` resolving only means the keystrokes were dispatched. A field
      // that is readonly, disabled mid-type, or that cancels every keydown
      // accepts none of them, and counting it anyway told readers the scan had
      // "typed into 1 field" when nothing was ever entered. Confirm the
      // scanner's own sentinel is actually in the field before claiming it.
      // The check returns a boolean computed in the page; no field contents
      // are read out.
      const sentinelLanded =
        (await callBoundedElementCollector(handle, boundedPageCollectorKey, "sentinelPresent", sentinel)) === true;
      if (!sentinelLanded) {
        preventedFieldCount += 1;
        continue;
      }
      types.push(fieldType);
      count += 1;
      lifecycle?.onTypedField(count);
      if (lifecycle?.isCancelled()) continue;
      // Some recorders only transmit on blur; never press Enter, which could submit.
      if (await callBoundedElementCollector(handle, boundedPageCollectorKey, "blur") !== true) {
        failedCandidateCount += 1;
      }
    } catch {
      failedCandidateCount += 1;
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  }

  return {
    count,
    types,
    subjectLost: !sameScanSubjectUrl(page.url(), trustedSubjectUrl),
    omittedCandidateCount: omittedCandidates(),
    preventedFieldCount
  };
}

function isBoundedFieldType(value: unknown): value is string {
  return typeof value === "string" && [
    "textarea", "contenteditable", "date", "datetime-local", "email", "month",
    "number", "password", "search", "tel", "text", "time", "url", "week", "other"
  ].includes(value);
}

export type PolicyLinkCollection = {
  links: PolicyLinkCandidate[];
  truncated: boolean;
};

/**
 * Links on the loaded page that plausibly point at a privacy policy. With
 * `skipDocument` (a page's own URL without its fragment), links into that
 * document are left out, so a policy page's anchors do not fill the list.
 */
export async function collectPrivacyPolicyLinks(
  page: Page,
  boundedPageCollectorKey: string,
  options: { skipDocument?: string } = {}
): Promise<PolicyLinkCollection> {
  const wire = await callBoundedPageCollector(page, boundedPageCollectorKey, "links", {
    maxCandidates: MAX_POLICY_LINK_CANDIDATES,
    maxHrefChars: MAX_POLICY_LINK_HREF_CHARS,
    maxInspected: MAX_POLICY_LINKS_INSPECTED,
    maxMatchTextChars: MAX_POLICY_LINK_MATCH_TEXT_CHARS,
    maxTextChars: MAX_POLICY_LINK_TEXT_CHARS,
    ...(options.skipDocument === undefined ? {} : { skipDocument: options.skipDocument })
  });
  if (typeof wire !== "string" || wire.length > 256 * 1024) {
    return { links: [], truncated: true };
  }
  let result: unknown;
  try {
    result = JSON.parse(wire);
  } catch {
    return { links: [], truncated: true };
  }

  const candidate = result as Partial<PolicyLinkCollection>;
  if (!result || typeof result !== "object" || !Array.isArray(candidate.links)) {
    return { links: [], truncated: true };
  }
  const links = candidate.links
    .filter(
      (link): link is PolicyLinkCandidate =>
        link !== null &&
        typeof link === "object" &&
        typeof link.href === "string" &&
        link.href.length <= MAX_POLICY_LINK_HREF_CHARS &&
        typeof link.text === "string" &&
        link.text.length <= MAX_POLICY_LINK_TEXT_CHARS
    )
    .slice(0, MAX_POLICY_LINK_CANDIDATES);
  return {
    links,
    truncated: candidate.truncated === true || links.length !== candidate.links.length
  };
}

/**
 * Visit the site's privacy policy (in a fresh page of the same SSRF-proxied
 * context) and build the stored cross-check summary: checkable claims matched in
 * the policy text plus observed tracking companies the policy never names.
 * Best-effort: bounded by the scan budget, swallows its own errors, and returns
 * null when there is no policy link, no time, or the fetch looks like an error
 * page. The extra visit's requests are never recorded into the report.
 */
async function probePrivacyPolicy(input: {
  context: BrowserContext;
  boundedPageCollectorKey: string;
  links: PolicyLinkCandidate[];
  firstPartyHostname: string;
  scannedPageUrl: string;
  requests: NetworkRequestRecord[];
  proxyServer: string;
  /** Requests this scan's proxy has refused or cut short so far, by any page. */
  proxyRefusals: () => number;
  started: number;
  verifyPublicUrl: (url: URL) => Promise<void>;
  warnings: ScanWarningCollector;
}): Promise<PrivacyPolicySummary | null> {
  if (MAX_SCAN_DURATION_MS - (Date.now() - input.started) < PRIVACY_POLICY_MIN_BUDGET_MS) return null;

  // Null here, when the page did offer a policy link, means every candidate
  // led back to the site root or to the scanned page itself.
  const policyUrl = pickPrivacyPolicyLink(input.links, input.firstPartyHostname, input.scannedPageUrl);
  if (!policyUrl) return null;
  const parsed = safeParseUrl(policyUrl);
  if (!parsed) return null;
  // Same SSRF posture as every other navigation: shape + DNS preflight here,
  // with the context's connect-time public-address proxy as the backstop.
  await input.verifyPublicUrl(parsed);

  const trackingEntities = trackerEntitySummaries({ requests: input.requests })
    .filter(isTrackingEntity)
    .map((entity) => entity.entity);

  // Headless Chromium treats a top-level PDF navigation as a download and
  // rejects page.goto("Download is starting"), so the HTML collector never
  // gets a body to inspect. Fetch direct policy PDFs through the exact same
  // connect-time SSRF proxy, retain only a bounded body, and parse them with
  // an all-or-nothing text ceiling: a PDF whose text runs past it is not used.
  // An HTML read the collector cuts at the same ceiling, or at its node bound,
  // is not used either (boundedPolicyTextFromWire).
  if (/\.pdf$/i.test(parsed.pathname)) {
    const fetched = await fetchBoundedPolicyPdf({
      firstPartyHostname: input.firstPartyHostname,
      policyUrl: parsed,
      proxyServer: input.proxyServer,
      started: input.started,
      verifyPublicUrl: input.verifyPublicUrl
    });
    if (!fetched) return null;
    // The race below cannot interrupt the parse; the parse ends its own
    // thread at this deadline, clamped to what remains of the scan budget.
    const policyText = await withScanDeadline(
      extractPolicyTextFromPdf(
        fetched.bytes,
        MAX_POLICY_TEXT_CHARS,
        scanTimeout(input.started, MAX_POLICY_PDF_PARSE_MS)
      ),
      input.started,
      MAX_SCAN_DURATION_MS,
      scanTimeoutError
    );
    if (!policyText || !privacyPolicyDocumentQualifies({
      // PDF redirects already passed the same-site fetch guard. The final
      // filename can differ. Require the actual text to substantiate it.
      selectedUrl: fetched.url,
      landedUrl: fetched.url,
      scannedPageUrl: input.scannedPageUrl,
      // PDF extraction provides no DOM title. Only use the opening as a label.
      title: policyText.slice(0, 120),
      headings: [],
      text: policyText
    })) return null;
    const summary = buildPrivacyPolicySummary({
      url: fetched.url,
      policyText,
      trackingEntities
    });
    if (summary) {
      input.warnings.add(
        `Read the site's privacy policy (${summary.url}) and compared its text against this visit's observed behavior. Policy checks are an automated text match with the matched sentences quoted, not a legal reading.`
      );
    }
    return summary;
  }

  const policyPage = await input.context.newPage();
  let requestCount = 0;
  let omittedRenderRequests = 0;
  // The policy page's document, script and data requests still in flight. A
  // read taken while one is open may be the page before its policy arrived.
  const openRenderRequests = new Set<Request>();
  const refusalsBefore = input.proxyRefusals();
  try {
    policyPage.on("request", (request) => {
      if (POLICY_RENDER_RESOURCE_TYPES.has(request.resourceType())) openRenderRequests.add(request);
    });
    const closeRenderRequest = (request: Request): void => {
      openRenderRequests.delete(request);
    };
    policyPage.on("requestfinished", closeRenderRequest);
    policyPage.on("requestfailed", closeRenderRequest);
    await policyPage.route("**/*", async (route) => {
      const resourceType = route.request().resourceType();
      const isHttp = /^https?:$/.test(safeParseUrl(route.request().url())?.protocol ?? "");
      if (!isHttp || ["image", "media", "font"].includes(resourceType)) {
        await route.abort();
        return;
      }
      if (++requestCount > MAX_POLICY_PAGE_REQUESTS) {
        if (POLICY_RENDER_RESOURCE_TYPES.has(resourceType)) omittedRenderRequests++;
        await route.abort();
        return;
      }
      await route.continue();
    });

    const policyResponse = await policyPage.goto(policyUrl, {
      waitUntil: "domcontentloaded",
      timeout: scanTimeout(input.started, PRIVACY_POLICY_NAV_TIMEOUT_MS)
    });
    // The candidate link is only a guess about where the policy lives. A 404,
    // a 403, or any other error response is an error page, not the site's
    // policy, and reading its body produced claims (and contradictions with
    // the visit's evidence) attributed to a document the site never published.
    // Retain the response and refuse anything that did not actually serve.
    // Reported through the detector ledger and its capture loss rather than a
    // new warning string: the scanner's fixed warning vocabulary is part of the
    // published redaction identity, and adding to it would retire the current
    // r2 normalization for every live report.
    const policyStatus = policyResponse?.status() ?? null;
    if (policyStatus === null || policyStatus < 200 || policyStatus >= 400) return null;
    assertAllowedPrivacyPolicyPage(policyPage.url(), input.firstPartyHostname);
    // CMP-hosted policies render their text client-side after load. The fixed
    // render delay alone read the page shell whenever the policy arrived later:
    // 19 of 82 USA TODAY Network visits in the October news sweep published 688
    // characters of navigation as the policy, and listed every observed
    // tracker as one it does not name, beside a 62,512-character policy that
    // names Google and Facebook. Wait out the delay and, within the budget,
    // for the page's network to go quiet.
    const remainingMs = (): number => MAX_SCAN_DURATION_MS - (Date.now() - input.started) - 500;
    const renderWait = Math.min(PRIVACY_POLICY_RENDER_WAIT_MS, remainingMs());
    const settleWait = Math.min(PRIVACY_POLICY_SETTLE_WAIT_MS, remainingMs());
    let networkQuiet = false;
    await Promise.all([
      renderWait > 0 ? policyPage.waitForTimeout(renderWait) : undefined,
      settleWait > 0
        ? policyPage.waitForLoadState("networkidle", { timeout: settleWait }).then(
            () => {
              networkQuiet = true;
            },
            () => undefined
          )
        : undefined
    ]);
    assertAllowedPrivacyPolicyPage(policyPage.url(), input.firstPartyHostname);
    const stillLoading = !networkQuiet && openRenderRequests.size > 0;

    const policyTextWire = await withScanDeadline(
      callBoundedPageCollector(
        policyPage,
        input.boundedPageCollectorKey,
        "text",
        MAX_POLICY_TEXT_CHARS
      ),
      input.started,
      MAX_SCAN_DURATION_MS,
      scanTimeoutError
    );
    const policyText = boundedPolicyTextFromWire(policyTextWire);
    // The title, top-level headings, the page's own policy links and its text
    // without its closed panels decide below whether this document is a policy
    // at all, or a hub that keeps the policy on another page. Read them before
    // the final URL check so it covers them too.
    const { policyTitle, policyHeadings, policyPageLinks, policyTextWithoutClosedPanels } = await withScanDeadline(
      (async () => ({
        policyTitle: await collectBoundedPageTitle(policyPage, input.boundedPageCollectorKey),
        policyHeadings: await collectBoundedPageHeadings(policyPage, input.boundedPageCollectorKey),
        policyPageLinks: await collectPrivacyPolicyLinks(policyPage, input.boundedPageCollectorKey, {
          skipDocument: policyPage.url().split("#", 1)[0]
        }),
        policyTextWithoutClosedPanels: boundedTextWithoutClosedPanelsFromWire(
          await callBoundedPageCollector(
            policyPage,
            input.boundedPageCollectorKey,
            "textWithoutClosedPanels",
            MAX_POLICY_TEXT_CHARS
          )
        )
      }))(),
      input.started,
      MAX_SCAN_DURATION_MS,
      scanTimeoutError
    );
    // Re-check after DOM extraction as a final race boundary. If the page
    // navigated while text was being read, neither its text nor URL is safe to
    // attribute to the original scan subject.
    const observedPolicyUrl = policyPage.url();
    assertAllowedPrivacyPolicyPage(observedPolicyUrl, input.firstPartyHostname);
    // A short read taken while the page was still fetching, or after this
    // scan's proxy refused or cut short a request during the visit (one that
    // may have carried the policy itself, as a CMP-hosted notice does), may be
    // the shell. Publish nothing rather than what the shell lacks as what the
    // policy does not say. A long read stands: real policy pages keep tracking
    // and chat fetches open long after the policy has rendered, and the
    // refusal may belong to the scanned page's own background traffic.
    if (
      policyText.length < POLICY_SHELL_SUSPECT_MAX_CHARS &&
      (stillLoading || omittedRenderRequests > 0 || input.proxyRefusals() > refusalsBefore)
    ) {
      return null;
    }
    // Same party is not enough: a policy link that redirects to the homepage,
    // or a soft 404 answered with status 200, is the site's own page and still
    // not its policy. Reading either published the homepage as "the site's
    // privacy policy" and every tracker it never mentions as a disclosure gap.
    // Null takes the existing failed-visit path, so no new warning vocabulary.
    if (
      !privacyPolicyDocumentQualifies({
        selectedUrl: policyUrl,
        landedUrl: observedPolicyUrl,
        scannedPageUrl: input.scannedPageUrl,
        title: policyTitle.value,
        headings: policyHeadings.values,
        text: policyText
      })
    ) {
      return null;
    }
    // A privacy hub is the site's own page and passes every check above, yet
    // its policy is on another page it links to; what its link cards never
    // name is not what the policy omits. Withheld like any other page that is
    // not the policy. The linked page is not read in its place: the first one
    // a hub links to can be a summary of the policy rather than the policy.
    if (
      privacyPolicyPageIsHub({
        selectedUrl: policyUrl,
        landedUrl: observedPolicyUrl,
        title: policyTitle.value,
        headings: policyHeadings.values,
        text: policyText,
        textWithoutClosedPanels: policyTextWithoutClosedPanels,
        links: policyPageLinks.links,
        firstPartyHostname: input.firstPartyHostname
      })
    ) {
      return null;
    }

    const summary = buildPrivacyPolicySummary({
      url: observedPolicyUrl,
      policyText,
      trackingEntities
    });
    if (summary) {
      input.warnings.add(
        `Read the site's privacy policy (${summary.url}) and compared its text against this visit's observed behavior. Policy checks are an automated text match with the matched sentences quoted, not a legal reading.`
      );
    }
    return summary;
  } finally {
    await policyPage.close().catch(() => undefined);
  }
}

async function fetchBoundedPolicyPdf(input: {
  firstPartyHostname: string;
  policyUrl: URL;
  proxyServer: string;
  started: number;
  verifyPublicUrl: (url: URL) => Promise<void>;
}): Promise<{ bytes: Uint8Array; url: string } | null> {
  const plainHttpProxy = new Client(input.proxyServer);
  // undici 8 offers h2 in ALPN by default, through the CONNECT tunnel too, so
  // an HTTPS policy PDF would be fetched over HTTP/2 wherever the site offers
  // it. Keep the HTTP/1.1-only offer undici 7 made: a library update must not
  // also change the protocol the policy fetch asks the site for.
  const tunnelProxy = new ProxyAgent({ uri: input.proxyServer, allowH2: false });
  let currentUrl = input.policyUrl;
  try {
    for (let redirectCount = 0; redirectCount <= MAX_POLICY_PDF_REDIRECTS; redirectCount += 1) {
      assertAllowedPrivacyPolicyPage(currentUrl.href, input.firstPartyHostname);
      await input.verifyPublicUrl(currentUrl);
      const timeout = scanTimeout(input.started, PRIVACY_POLICY_NAV_TIMEOUT_MS);
      const requestOptions = {
        bodyTimeout: timeout,
        headers: { accept: "application/pdf" },
        headersTimeout: timeout,
        method: "GET" as const,
        signal: AbortSignal.timeout(timeout)
      };
      const response = currentUrl.protocol === "http:"
        ? await plainHttpProxy.request({ ...requestOptions, path: currentUrl.href })
        : await requestThroughProxy(currentUrl, { ...requestOptions, dispatcher: tunnelProxy });

      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = firstHeaderValue(response.headers.location);
        await discardPolicyPdfBody(response.body);
        if (!location || redirectCount === MAX_POLICY_PDF_REDIRECTS) return null;
        const redirected = safeParseUrl(new URL(location, currentUrl).href);
        if (!redirected) return null;
        currentUrl = redirected;
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        await discardPolicyPdfBody(response.body);
        return null;
      }

      const declaredLength = Number(firstHeaderValue(response.headers["content-length"]));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_POLICY_PDF_BYTES) {
        await discardPolicyPdfBody(response.body);
        return null;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of response.body) {
        const bytes = Buffer.from(chunk);
        totalBytes += bytes.byteLength;
        if (totalBytes > MAX_POLICY_PDF_BYTES) {
          response.body.destroy();
          return null;
        }
        chunks.push(bytes);
      }
      return {
        bytes: new Uint8Array(Buffer.concat(chunks, totalBytes)),
        url: currentUrl.href
      };
    }
    return null;
  } finally {
    await Promise.all([
      plainHttpProxy.close().catch(() => undefined),
      tunnelProxy.close().catch(() => undefined)
    ]);
  }
}

/**
 * Discard a policy-PDF response body nobody is going to read.
 *
 * destroy() on an undici body that was never read synthesizes a
 * RequestAbortedError and emits it as an 'error' event one setImmediate later.
 * Nothing listened, so Node escalated it to an uncaughtException: a policy
 * link that merely answered 302 or 404 exited any plain Node host running the
 * scanner after the scan itself had already finished, and only Next's own
 * catch-all logger kept the container up. dump() reads and drops at most
 * 128 KiB, attaches its own error listener first, and is bounded by the
 * request's body timeout and abort signal. The in-loop destroy in the reader
 * above is different: the async iterator owns that body and consumes its error.
 */
async function discardPolicyPdfBody(body: Dispatcher.ResponseData["body"]): Promise<void> {
  await body.dump().catch(() => undefined);
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Requests this scan's proxy has refused (traffic budget) or cut short (response bytes). */
function proxyRefusalCount(diagnostics: PublicScanProxyDiagnostics): number {
  return (diagnostics.trafficBudget.captureLoss?.count ?? 0) + (diagnostics.responseByteBudget.captureLoss?.count ?? 0);
}

/**
 * Whether the scan's proxy can still carry a policy visit at all: a
 * transaction left and response bytes not spent. A proxy that has refused a
 * new host can still serve a policy from a host the visit contacted; a
 * refusal of the policy page's own requests is caught by comparing
 * proxyRefusalCount around the read.
 */
export function policyProxyCapacityAvailable(diagnostics: PublicScanProxyDiagnostics): boolean {
  return (
    diagnostics.trafficBudget.transactionsSeen < diagnostics.trafficBudget.transactionLimit &&
    diagnostics.responseByteBudget.captureLoss === null
  );
}

/**
 * A policy page's text from the bounded collector's text wire, or "" when it
 * was not read in full: a missing or malformed wire, a collector that could
 * not run, or a read cut short by the character cap or the collector's node
 * bound. Through policy-text-cross-check@11 a cut read was kept and compared
 * as the whole policy, so a company named past the cut was published as one
 * the policy does not name; from @12 it takes the failed-read path, as a
 * policy PDF whose text runs past the cap does.
 */
export function boundedPolicyTextFromWire(wire: string | null): string {
  // JSON escaping can expand one input character to six wire characters, the
  // same accounting collectBoundedPageContentText applies to this wire shape.
  // A flat 128-character allowance left only 99 characters of slack over the
  // envelope's own 29, so a policy long enough to actually reach the character
  // cap outgrew the bound on its own newlines and quotes: a complete 2xx read
  // was discarded here and then published as a policy load failure. The value
  // length checked below, not this one, is what enforces the character cap.
  if (typeof wire !== "string" || wire.length > MAX_POLICY_TEXT_CHARS * 6 + 128) return "";
  try {
    const value = JSON.parse(wire) as { value?: unknown; truncated?: unknown };
    return typeof value?.value === "string" &&
      value.value.length <= MAX_POLICY_TEXT_CHARS &&
      value.truncated === false
      ? value.value
      : "";
  } catch {
    return "";
  }
}

/**
 * A policy page's text without its closed panels, from the bounded
 * collector's textWithoutClosedPanels wire, or null when it was not read in
 * full: a missing or malformed wire, a collector that could not run its
 * rendering check, or a read cut short by the character or node bound.
 * privacyPolicyPageIsHub then measures the page's whole text, as
 * policy-text-cross-check@10 did, rather than a partial read that could
 * undercount a policy's prose.
 */
export function boundedTextWithoutClosedPanelsFromWire(wire: string | null): string | null {
  if (typeof wire !== "string" || wire.length > MAX_POLICY_TEXT_CHARS * 6 + 128) return null;
  try {
    const value = JSON.parse(wire) as { value?: unknown; truncated?: unknown };
    return typeof value?.value === "string" &&
      value.value.length <= MAX_POLICY_TEXT_CHARS &&
      value.truncated === false
      ? value.value
      : null;
  } catch {
    return null;
  }
}

function assertAllowedPrivacyPolicyPage(url: string, firstPartyHostname: string): void {
  if (!isAllowedPrivacyPolicyUrl(url, firstPartyHostname)) {
    // Do not include the attacker-controlled destination in the error: callers
    // deliberately collapse this to the detector's safe load-failed reason.
    throw new Error("Privacy policy navigation left the allowed policy subject.");
  }
}

// Cap captured POST bodies before we retain, parse, or substring-search them.
// The scanned page controls these bodies, so without a bound a single very large
// POST would be copied into scan memory and then JSON-parsed (pixel decoding) or
// scanned for the keystroke sentinel. 64 KB is far above real pixel/beacon
// payloads, so decoding stays lossless in practice while the work stays bounded.
export const MAX_CAPTURED_BODY_CHARS = 64_000;

type BoundedPostData = {
  value: string | null;
  truncated: boolean;
  unreadable: boolean;
};

export type ProbeRequestCaptureState = {
  requests: CapturedRequest[];
  captureLossCount: number;
  capLossCount: number;
  failureLossCount: number;
};

export function createProbeRequestCaptureState(): ProbeRequestCaptureState {
  return { requests: [], captureLossCount: 0, capLossCount: 0, failureLossCount: 0 };
}

function addProbeCaptureLoss(
  state: ProbeRequestCaptureState,
  cause: "cap" | "failure"
): void {
  state.captureLossCount = Math.min(Number.MAX_SAFE_INTEGER, state.captureLossCount + 1);
  const key = cause === "cap" ? "capLossCount" : "failureLossCount";
  state[key] = Math.min(Number.MAX_SAFE_INTEGER, state[key] + 1);
}

/**
 * Retain only bounded request evidence while the active probe listener is
 * live. Returns the entry kept, or null for a request the capture counted as
 * loss instead.
 */
export function captureProbeRequest(
  state: ProbeRequestCaptureState,
  request: Pick<Request, "postData" | "url">,
  firstPartyHostname: string
): CapturedRequest | null {
  if (state.requests.length >= MAX_PROBE_CAPTURED_REQUESTS) {
    addProbeCaptureLoss(state, "cap");
    return null;
  }

  try {
    const url = request.url();
    if (url.length > MAX_RECORDED_REQUEST_URL_CHARS) {
      addProbeCaptureLoss(state, "cap");
      return null;
    }
    const hostname = safeParseUrl(url)?.hostname;
    if (!hostname) {
      addProbeCaptureLoss(state, "failure");
      return null;
    }
    const body = safeRequestPostDataWithCoverage(request);
    if (body.truncated) addProbeCaptureLoss(state, "cap");
    if (body.unreadable) addProbeCaptureLoss(state, "failure");
    const entry: CapturedRequest = {
      domain: hostname,
      thirdParty: isThirdParty(firstPartyHostname, hostname),
      url,
      body: body.value
    };
    state.requests.push(entry);
    return entry;
  } catch {
    addProbeCaptureLoss(state, "failure");
    return null;
  }
}

/**
 * Whether a navigation the probe stopped may have been carrying the test value
 * to a third party. It never loaded, so it names no recipient, but the probe
 * cannot report the value as staying either. The request goes through the
 * probe's own capture rules into a scratch state: a navigation whose URL or
 * body could not be read in full counts, since what it carried is unknown.
 */
export function blockedNavigationMayCarrySentinel(
  request: Pick<Request, "postData" | "url">,
  encodings: SentinelEncoding[],
  firstPartyHostname: string
): boolean {
  const scratch = createProbeRequestCaptureState();
  captureProbeRequest(scratch, request, firstPartyHostname);
  if (scratch.captureLossCount > 0) return true;
  return findSentinelLeaks(encodings, scratch.requests).some((leak) => leak.thirdParty);
}

// Playwright exposes the POST body synchronously, but reading it can throw for
// some request types. Keep unreadable distinct from a legitimately absent body
// so detector coverage cannot turn a read failure into a complete negative.
// Over-long bodies are truncated (see MAX_CAPTURED_BODY_CHARS).
function safeRequestPostDataWithCoverage(request: Pick<Request, "postData">): BoundedPostData {
  try {
    const body = request.postData();
    if (body === null) return { value: null, truncated: false, unreadable: false };
    return body.length > MAX_CAPTURED_BODY_CHARS
      ? { value: body.slice(0, MAX_CAPTURED_BODY_CHARS), truncated: true, unreadable: false }
      : { value: body, truncated: false, unreadable: false };
  } catch {
    return { value: null, truncated: false, unreadable: true };
  }
}

// The declared type tells the pixel decoder how a body is framed (a FormData
// beacon arrives as multipart/form-data with its boundary here), so coverage
// does not rest on sniffing the body alone. The provisional request headers
// are read synchronously; a read that throws leaves the decoder to the body's
// own framing rather than failing the capture.
function safeRequestContentType(request: Pick<Request, "headers">): string | null {
  try {
    return request.headers()["content-type"] ?? null;
  } catch {
    return null;
  }
}

export function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // Match the ERROR CLASS, never a substring of the message. Playwright embeds
  // the full target URL (query string and all) in navigation error text -- the
  // same reason navigationFailureReason below refuses to log the raw message --
  // so a bare `includes("timeout")` turned every refused or failed load of a
  // URL like https://example.com/timeout-test into a fake 504 "did not load
  // before the scan timeout", hiding the real reason from the report.
  if (error.name === "TimeoutError") return true;
  // Playwright's canonical phrasing, kept as a fallback for wrapped errors that
  // lose the class. A normalized URL cannot contain the literal spaces this
  // pattern requires, so it cannot be spoofed by the target.
  return /Timeout \d+ms exceeded/i.test(error.message);
}

export const PAGE_LOAD_FAILED_MESSAGE =
  "The page could not be loaded. The site may be down, unreachable, or blocking automated visits.";

export const UNATTRIBUTED_NAVIGATION_FAILURE_MESSAGE =
  "The page could not be loaded, and the scanner could not tell whether the site or its own network path failed. Try again shortly.";

export const PAGE_CRASHED_MESSAGE =
  "The page's browser process stopped during the visit, so no report was made from its incomplete evidence. The scanner cannot tell whether the page or its own browser caused it. Try again shortly.";

export const PAGE_IS_DOWNLOAD_MESSAGE =
  "The site answered this address with a file to download, such as a PDF, instead of a web page, so there was no page to scan. Scan the web page that links to the file instead.";

/**
 * The route guard's public-host verdicts that name the target, exactly the
 * subject refusals the scan gate files before a visit with these causes.
 * Every other way the guard refuses (a resolver failure, which declares no
 * cause; its request budget; a non-HTTP or oversized URL) stays the
 * scanner's own abort.
 */
const NAVIGATION_GUARD_TARGET_CAUSES: ReadonlySet<ScanFailureCause> = new Set<ScanFailureCause>([
  "private-target",
  "target-unreachable",
  "host-lookup-timeout",
  "address-fanout-target"
]);

/**
 * The error a refused main-frame navigation should end the scan with, when
 * the route guard's re-check of its host refused it with a target cause.
 * The guard re-runs the public-host check at request time, seconds after
 * the gate, and a second lookup can disagree with the first (round-robin
 * answers that include private addresses, inconsistent name servers, a
 * lookup that runs past its deadline). Its verdict is then the gate's own,
 * not a failure nothing attributes.
 */
export function navigationGuardRefusal(error: unknown): PublicScanError | null {
  return error instanceof PublicScanError &&
    error.failureCause !== undefined &&
    NAVIGATION_GUARD_TARGET_CAUSES.has(error.failureCause)
    ? error
    : null;
}

export type NavigationFailureContext = {
  /** The scanner's own page route aborted a main-frame navigation request. */
  scannerAbortedNavigation?: boolean;
  /**
   * The proxy's block record may not hold every refusal of this visit: a
   * traffic or byte budget refused a stream (the byte budgets record no
   * block at all), or the bounded examples list is full.
   */
  proxyRecordIncomplete?: boolean;
};

/**
 * Proxy refusals of a navigation endpoint the scanner reads as the site's
 * answer: its name has no address (the resolver's authoritative answer), the
 * upstream connection failed with an error the scanner's own host did not
 * raise (refused, reset or timed out, which the network between produces
 * too, and which an outage of the scanner's own egress also produces; the
 * sweep's egress probe is what catches that), it sent a response that cannot
 * be reflected, or it redirected to a port the scanner does not open. Every
 * other reason recorded on a navigation endpoint is the scanner's: a
 * resolver failure, a socket error the scanner's own host raised, its own
 * traffic bound, a malformed proxy request, its WebSocket policy.
 */
const TARGET_ATTRIBUTABLE_PROXY_BLOCKS: ReadonlySet<BlockedProxyTarget["reason"]> = new Set([
  "name-not-found",
  "upstream-failed",
  "invalid-upstream-response",
  "blocked-port"
]);

/**
 * Chromium network errors that arise on the scanner's own machine or say
 * nothing about where the failure was, so they never name the site:
 * the machine's network went away or changed, Chromium ran out of resources,
 * something on the client side blocked the load, Chromium resolved a name
 * itself although every request goes through the scan proxy, or the error is
 * Chromium's generic one.
 */
const INSTRUMENT_SIDE_NET_ERRORS: ReadonlySet<string> = new Set([
  "ERR_FAILED",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_NETWORK_IO_SUSPENDED",
  "ERR_NETWORK_ACCESS_DENIED",
  "ERR_INSUFFICIENT_RESOURCES",
  "ERR_OUT_OF_MEMORY",
  "ERR_BLOCKED_BY_CLIENT",
  "ERR_BLOCKED_BY_ADMINISTRATOR",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NAME_RESOLUTION_FAILED"
]);

/** Chromium's errors for its connection to the proxy or the proxy's tunnel. */
const PROXY_NET_ERROR = /^ERR_[A-Z0-9_]*(?:PROXY|TUNNEL)/;

/**
 * Whether the proxy's record of this visit can be read as complete: no budget
 * refused a stream (a byte-budget refusal records no block) and the bounded
 * examples list never filled.
 */
export function proxyRecordIncomplete(
  diagnostics: PublicScanProxyDiagnostics,
  blockedTargets: readonly BlockedProxyTarget[]
): boolean {
  return (
    diagnostics.trafficBudget.captureLoss !== null ||
    diagnostics.responseByteBudget.captureLoss !== null ||
    diagnostics.uploadByteBudget.captureLoss !== null ||
    blockedTargets.length >= MAX_RECORDED_PROXY_BLOCKS
  );
}

/**
 * Why a main-frame navigation failed, for the one error its requester sees.
 *
 * A timeout is classified first. When the navigation itself is refused by the
 * connect-time guard, the proxy refuses at once and the navigation fails fast
 * with a network error, never a timeout; a page that stalls was served from a
 * public address, whatever its scripts then tried to reach.
 *
 * Only an actual guard block ("non-public-address") may be described as one:
 * the proxy also records DNS failures, refused upstream connects, and policy
 * refusals, none of which prove a private-network target. And the block must
 * have hit an endpoint the main-frame navigation requested (the target or a
 * redirect hop). Page scripts open connections routing never sees, such as a
 * WebSocket to ws://127.0.0.1 used as a localhost port probe, and the proxy
 * refusing that says nothing about where the page itself resolved.
 *
 * A navigation whose answer became a download is "page-is-download": the
 * site answered with an attachment, or with a type headless Chromium does
 * not render (a PDF among them), and Playwright rejects the navigation
 * ("Download is starting") with no network error at all. That is the site's
 * own answer, decided before the checks below, which a download still
 * streaming through the proxy (a byte budget it trips) must not override.
 *
 * Any other failure is "page-load-failed" only when the scanner can attribute
 * it to the site, and "load-failed" (no declared cause) otherwise. It is the
 * site's when Chromium names a network error (a closed browser or page names
 * none), that error is not one the scanner's own machine or proxy produces,
 * the scanner's own route did not abort the navigation, the proxy's record is
 * complete, and every proxy refusal of a navigation endpoint is one the
 * scanner reads as the site's answer. A proxy or tunnel error also needs such
 * a refusal on record, since the proxy is what failed. Everything else is a
 * failure nothing established was the site's: a resolver failure on a
 * redirect hop, the proxy's own traffic bound, a socket error the scanner's
 * own host raised, and the browser closing all stay cause-less.
 */
export function classifyNavigationFailure(
  error: unknown,
  blockedTargets: readonly BlockedProxyTarget[],
  navigationEndpoints: ReadonlySet<string>,
  context: NavigationFailureContext = {}
): "page-load-timeout" | "private-target" | "page-is-download" | "page-load-failed" | "load-failed" {
  if (isTimeoutError(error)) return "page-load-timeout";
  const navigationBlocks = blockedTargets.filter((blocked) => {
    const endpoint = proxyEndpointKey(blocked.target);
    return endpoint !== null && navigationEndpoints.has(endpoint);
  });
  if (navigationBlocks.some((blocked) => blocked.reason === "non-public-address")) return "private-target";
  if (isDownloadNavigationError(error)) return "page-is-download";

  const code = chromiumNetErrorCode(error);
  if (
    code === null ||
    INSTRUMENT_SIDE_NET_ERRORS.has(code) ||
    context.scannerAbortedNavigation === true ||
    context.proxyRecordIncomplete === true ||
    navigationBlocks.some((blocked) => !TARGET_ATTRIBUTABLE_PROXY_BLOCKS.has(blocked.reason))
  ) {
    return "load-failed";
  }
  if (PROXY_NET_ERROR.test(code) && navigationBlocks.length === 0) return "load-failed";
  return "page-load-failed";
}

function chromiumNetErrorCode(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  return message.match(/net::(ERR_[A-Z0-9_]+)/)?.[1] ?? null;
}

/**
 * Playwright's rejection of a navigation that became a download. Its words
 * are Playwright's, so a scanner test serves a real attachment and a real
 * PDF to pin them to the installed version.
 */
function isDownloadNavigationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\bDownload is starting\b/.test(message);
}

function isMainFrameNavigationRequest(request: Request, page: Page): boolean {
  try {
    return request.isNavigationRequest() && safeRequestFrame(request) === safeMainFrame(page);
  } catch {
    // Unknowable is treated as the main frame: the flag only withholds blame.
    return true;
  }
}

const DEFAULT_ENDPOINT_PORTS: Readonly<Record<string, string>> = {
  "http:": "80",
  "https:": "443",
  "ws:": "80",
  "wss:": "443"
};

/**
 * Host and port, never protocol: the proxy labels a CONNECT tunnel https://
 * whatever it carries, so each URL supplies its own default port and the
 * protocols are not compared. Null for anything unparseable.
 */
export function proxyEndpointKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    const port = parsed.port || DEFAULT_ENDPOINT_PORTS[parsed.protocol];
    return port && parsed.hostname ? `${parsed.hostname}:${port}` : null;
  } catch {
    return null;
  }
}

// A navigation failure reason safe for operator logs: the Chromium net error
// code if present, otherwise a generic label. Never the raw message, which
// embeds the full target URL (query string and all).
function navigationFailureReason(error: unknown): string {
  if (isDownloadNavigationError(error)) return "download";
  const message = error instanceof Error ? error.message : String(error);
  return message.match(/net::[A-Z0-9_]+/)?.[0] ?? "navigation failed";
}

function isScanBudgetError(error: unknown): boolean {
  return error instanceof PublicScanError && error.status === 504 && error.message.includes("maximum scan duration");
}

export function scanTimeout(started: number, preferredMs: number, now = Date.now()): number {
  return scanTimeoutMs(started, MAX_SCAN_DURATION_MS, preferredMs, now, scanTimeoutError);
}

async function withScanTimeout<T>(operation: Promise<T>, started: number): Promise<T> {
  return withScanDeadline(operation, started, MAX_SCAN_DURATION_MS, scanTimeoutError);
}

function scanTimeoutError(): PublicScanError {
  return new PublicScanError("The scan exceeded the maximum scan duration.", 504, "page-load-timeout");
}

export const SCAN_SETUP_TIMEOUT_MESSAGE =
  "The scan exceeded the maximum scan duration before the page had its full navigation window: the scanner's own browser setup took the time. Try again shortly.";

/**
 * The scan budget ran out in the scanner's own setup: launching or reusing
 * the browser, the Shields engine, the scan proxy, the context, page and
 * DevTools sessions, before the page was requested. A browser that cannot
 * produce a context inside a whole budget is wedged (see the context
 * creation above). None of that touches the site, so the budget expiring
 * there is the scanner's failure, declared service-error, never the
 * page-load-timeout the same budget means once the page has its window.
 * A navigation that timed out inside a window the setup cut below the
 * navigation timeout is declared the same way (navigationTimeoutError).
 */
function scanSetupTimeoutError(): PublicScanError {
  return new PublicScanError(SCAN_SETUP_TIMEOUT_MESSAGE, 503, "service-error");
}

/**
 * The error for a main-frame navigation that timed out inside a window of
 * `navigationTimeoutMs`. The site's only when it had the full navigation
 * timeout every site gets; a window the scanner's own setup cut short is the
 * setup's.
 */
export function navigationTimeoutError(navigationTimeoutMs: number): PublicScanError {
  if (navigationTimeoutMs < NAVIGATION_TIMEOUT_MS) {
    return new PublicScanError(NAVIGATION_WINDOW_CUT_MESSAGE, 503, "service-error");
  }
  return new PublicScanError("The page did not load before the scan timeout.", 504, "page-load-timeout");
}

export const NAVIGATION_WINDOW_CUT_MESSAGE =
  "The page did not load inside a navigation window the scanner's own slow setup had cut short, so the scan exceeded the maximum scan duration without a fair attempt. Try again shortly.";

export function setupScanTimeout(started: number, preferredMs: number, now = Date.now()): number {
  return scanTimeoutMs(started, MAX_SCAN_DURATION_MS, preferredMs, now, scanSetupTimeoutError);
}

async function withSetupTimeout<T>(operation: Promise<T>, started: number): Promise<T> {
  return withScanDeadline(operation, started, MAX_SCAN_DURATION_MS, scanSetupTimeoutError);
}

/** {@link withDeadlineDisposing} bound to the scan deadline during setup. */
async function withSetupTimeoutDisposing<T>(
  start: () => Promise<T>,
  started: number,
  dispose: (value: T) => Promise<unknown> | unknown,
  signal?: AbortSignal
): Promise<T> {
  return withDeadlineDisposing(start, started, MAX_SCAN_DURATION_MS, dispose, scanSetupTimeoutError, signal);
}

function scannerEgressDescription(): string {
  return scannerEgressLabel();
}

async function resolveCnameCloaksForScan(
  requests: NetworkRequestRecord[],
  firstPartyHostname: string,
  started: number,
  options: ScanSiteOptions,
  matchTracker: (host: string, requestedHost: string) => TrackerMatch | null,
  onResolutionFailure?: (host: string) => void
): Promise<CnameCloakResolution> {
  if (MAX_SCAN_DURATION_MS - (Date.now() - started) < CNAME_PROBE_MIN_BUDGET_MS) {
    return { cloaks: [], omittedCandidateCount: 0 };
  }
  // The entry check only proved there was budget to BEGIN. Bind every lookup to
  // the same deadline so the probe cannot outlive the scan it belongs to.
  const deadline = started + MAX_SCAN_DURATION_MS;
  return resolveCnameCloaks(requests, firstPartyHostname, {
    registrableDomain: partyKey,
    matchTracker,
    resolveCnameChain: options.resolveCnameChain ?? ((host: string) => resolveCnameChainViaDns(host, deadline)),
    onResolutionFailure,
    maxHosts: MAX_CNAME_LOOKUPS
  });
}

/**
 * Follow a hostname's CNAME chain via DNS, bounded by hops, a per-lookup
 * timeout, AND the scan's own deadline, and say whether the chain ended.
 *
 * The hop and lookup bounds alone are per-host: ten hosts of ten hops at 1.5 s
 * each is 150 s of DNS that could begin with three seconds of scan budget
 * left, so the advertised scan duration bounded nothing here. The deadline is
 * therefore checked before every lookup and also caps each one, and exhausting
 * it throws so the caller discloses the loss instead of reporting a short chain
 * as if the probe had finished, or as one the hop bound left unfinished, whose
 * tracker found before the cut would stand.
 *
 * Only ENODATA ends a chain. One that reaches the hop bound with a name still
 * to look up, or comes back to a name it has passed, has not ended
 * (`terminated: false`), and resolveCnameCloaks records it as a failed lookup
 * unless it has already reached a tracker. Through dns-cname-chain@5 the
 * bound was three and every chain it cut was returned as a whole one.
 */
export async function resolveCnameChainViaDns(host: string, deadline: number): Promise<CnameChainResolution> {
  const chain: string[] = [];
  const nameKey = (name: string): string => name.trim().toLowerCase().replace(/\.$/, "");
  const passed = new Set<string>([nameKey(host)]);
  let current = host;
  for (let hop = 0; hop < CNAME_MAX_HOPS; hop += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("cname-deadline-exceeded");
    let records: string[];
    try {
      records = await withDnsTimeout(dnsPromises.resolveCname(current), Math.min(CNAME_LOOKUP_TIMEOUT_MS, remaining));
    } catch (error) {
      // ENODATA is the authoritative answer "this name exists and has no
      // CNAME", which ends the chain cleanly. Everything else, NXDOMAIN,
      // SERVFAIL, REFUSED, and this module's own lookup timeout, means the
      // detector could not observe. Collapsing those into an empty chain let a
      // detector that never resolved anything publish as complete evidence,
      // so they propagate and the caller records the loss.
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENODATA") return { chain, terminated: true };
      throw error;
    }
    const next = records[0];
    if (!next) return { chain, terminated: true };
    if (passed.has(nameKey(next))) return { chain, terminated: false };
    passed.add(nameKey(next));
    chain.push(next);
    current = next;
  }
  return { chain, terminated: false };
}

function withDnsTimeout(operation: Promise<string[]>, timeoutMs = CNAME_LOOKUP_TIMEOUT_MS): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<string[]>((_, reject) => {
    timer = setTimeout(() => reject(new Error("dns-lookup-timeout")), Math.max(1, timeoutMs));
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

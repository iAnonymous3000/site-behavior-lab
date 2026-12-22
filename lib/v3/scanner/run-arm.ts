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
import { MAX_CAPTURE_URL_CHARS, publicRequestMethodV3 } from "../capture-limits";
import { shieldsReplacementV3 } from "./shields-replacement";
import { lacksPageContentV3, minimalDocumentIssueV3 } from "../page-subject";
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
import { summarizeBeaconEventsV3 } from "../probes/beacons";
import {
  defaultResolveCnameChainV3,
  runCnameProbeV3,
  type CnameResolverFnV3
} from "../probes/cname-probe";
import {
  buildFingerprintInitScriptV3,
  combineFingerprintDetectionsV3,
  FINGERPRINT_V3_GLOBAL_KEY,
  type ReferenceDetectionRealmsV3
} from "../probes/fingerprint-probe";
import {
  type ArmConditionsV3,
  type ComparisonAxisV3,
  type GpcPageReadbackReasonV3,
  type ScanArmV3,
  type ScanDeviceV3,
  type ScanPhaseRecordV3
} from "../schema";
import { V3_ARM_DEADLINE_MS } from "./arm-deadline";
import { createArmLifecycleV3 } from "./arm-lifecycle";
import { buildMeasuredArmV3, buildUnstartedArmV3, emptyArmEvidenceV3, interruptArmPhasesV3 } from "./arm-result";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS, releaseCdpSessionV3 } from "./cdp-session";
import { emptyConsentApisV3, installConsentApiRuntimeV3, readConsentApisV3 } from "./consent-apis";
import { runConsentChoicePhaseV3, verifyConsentChoiceV3 } from "./consent-phase";
import { sleep, withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";
import { runPolicyPhaseV3, type PolicyCacheV3 } from "./policy-phase";
import {
  finishProbeCoverageV3,
  resolveCnameCoverageV3,
  resolveCookieProbeCoverageV3,
  resolveFingerprintingProbeCoverageV3,
  resolveNetworkCoverageV3,
  resolveStorageProbeCoverageV3
} from "./probe-coverage";
import { BackgroundWorkerNetworkV3 } from "./background-worker-network";
import { runScrollPhaseV3 } from "./scroll-phase";
import { detectTypedTransmissionsV3, runTypingPhaseV3 } from "./typing-phase";
import { waitForScanOperationV3 } from "./wait-for-operation";

export { runConsentPhaseInPage } from "./consent-phase";
export { findPolicyLinkV3 } from "./policy-phase";
export { runBoundedScroll } from "./scroll-phase";
export {
  applyArmDeadlineSweepV3,
  decideTypingTestCoverageV3,
  resolveCookieProbeCoverageV3,
  resolveFingerprintingProbeCoverageV3,
  resolveStorageProbeCoverageV3,
  tallyTypingFrameOutcomeV3,
  type FingerprintingCoverageInputV3,
  type TypingFrameOutcomeV3,
  type TypingFrameTallyV3,
  type TypingTestCoverageInputV3,
  type TypingTestCoverageV3
} from "./probe-coverage";

type AdblockEngineArg = Parameters<typeof checkAdblockDetailed>[0];

export type SharedArmCachesV3 = {
  cnameByHost: Map<string, Promise<{ chain: string[]; terminated: boolean }>>;
  policyByUrl: PolicyCacheV3;
};

// Local CLI instrumentation is a dependency of one controlled visit. It is
// never selected by a URL, a request body or an environment variable.
export type LocalScriptProbeV3 = {
  start(page: Page, signal: AbortSignal): Promise<void>;
  sample(window: "beforeScroll" | "scroll", signal: AbortSignal): Promise<void>;
  match(arm: ScanArmV3): void;
};

export type RunArmOptionsV3 = {
  localScriptProbe?: LocalScriptProbeV3;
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
  typingScenario?: string;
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
  const startTick = performance.now();
  const elapsed = () => Math.round(performance.now() - startTick);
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

  const unstarted = (reason: "arm-deadline-exceeded" | "adblock-engine-unavailable"): RunArmResultV3 => ({
    arm: buildUnstartedArmV3(options, probes, elapsed(), reason),
    sentinelsUsed: []
  });
  if (options.conditions.shieldsMode !== "off" && !options.adblockEngine) {
    return unstarted("adblock-engine-unavailable");
  }
  if (options.armDeadlineSignal?.aborted) return unstarted("arm-deadline-exceeded");

  let collector: CdpSessionCollectorV3 | null = null;
  let workerRealmSession: DedicatedWorkerAttachSession | null = null;
  let serviceWorkerNetworkObserver: BackgroundWorkerNetworkV3 | null = null;
  let deadlineExceeded = false;
  let checkpoint: (() => RunArmResultV3 | undefined) | undefined;
  let interrupted: RunArmResultV3 | undefined;
  const stopped = createArmLifecycleV3(options, armDeadlineMs, () => {
    deadlineExceeded = true;
    interrupted = checkpoint?.();
  });
  const { assertNotAborted, armDeadlineAtMs, waitForSetup, openPage } = stopped;
  let httpStatus: number | null = null;
  let finalUrl = options.targetUrl;
  let pageSignal: PageSignal | null = null;
  let lacksContent = false;
  let loadOutcome: ScanArmV3["loadOutcome"] = "ok";

  const runVisit = async (): Promise<RunArmResultV3> => {
    assertNotAborted();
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
    const context = await stopped.acquireContext(contextPromise);
    // Install the shared reference fingerprint observer first, then the v3
    // stack-attribution and v3-only probe wrapper outside it (plus GPC when enabled).
    await waitForSetup(() => context.addInitScript(fingerprintObserverInitScript, firstPartyReg));
    await waitForSetup(() => context.addInitScript(buildFingerprintInitScriptV3("main")));
    await waitForSetup(() => context.addInitScript(installConsentApiRuntimeV3));
    if (options.conditions.gpcEnabled) {
      await waitForSetup(() => context.addInitScript(() => {
        try {
          Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
            get: () => true,
            configurable: true
          });
        } catch {}
      }));
    }

    const page = await openPage();
    if (!page) return unstarted("arm-deadline-exceeded");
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
    const supplementalWorkers = new WorkerTelemetryInstallerV3();
    const workerRealmInstallers: WorkerRealmInstaller[] = [
      workerNetworkInstaller,
      fingerprintWorkerInstaller,
      supplementalWorkers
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
      await waitForSetup(() => context.route("**/*", async (route) => {
        try {
          const req = route.request();
          const url = req.url();
          if (!url.startsWith("http://") && !url.startsWith("https://")) {
            await route.continue();
            return;
          }
          let isMainNav = false;
          let isSubFrame = false;
          const service = req.serviceWorker();
          // Service Worker traffic is observed by the context's worker
          // session. Its requests have no Frame. Keep policy pages out of
          // the visit even when another frame requests the same URL.
          let fromVisit = Boolean(service);
          let sourceUrl = service?.url() || options.targetUrl;
          let unknownOwner = false;
          if (!service) {
            try {
              const frame = req.frame();
              const ownerPage = frame.page();
              fromVisit = ownerPage === page;
              isMainNav = req.resourceType() === "document" && frame === ownerPage.mainFrame();
              isSubFrame = frame !== ownerPage.mainFrame();
              const source = req.isNavigationRequest() ? frame.parentFrame() ?? frame : frame;
              sourceUrl = [source.url(), ownerPage.url()].find(value => /^https?:\/\//.test(value)) ?? sourceUrl;
            } catch {
              // An early navigation may have no frame yet. Do not turn an
              // ambiguous local response into an apparent network contact.
              const pages = context.pages();
              fromVisit = pages.length === 1 && pages[0] === page;
              unknownOwner = !fromVisit;
            }
          }
          if (url.length > MAX_CAPTURE_URL_CHARS) {
            // CDP records the omission. Do not silently bypass filtering.
            await route.abort("blockedbyclient");
            return;
          }
          if (isMainNav) {
            await route.continue();
            return;
          }
          const adblockType = mapRequestType(req.resourceType(), { subFrame: isSubFrame });
          const method = publicRequestMethodV3(req.method());
          const detailed = checkAdblockDetailed(options.adblockEngine, url, sourceUrl, adblockType, method);
          const block =
            options.conditions.shieldsMode === "standard"
              ? detailed.shouldBlockStandard
              : detailed.shouldBlockAggressive;
          if (block) {
            if (unknownOwner) {
              activeCollector.noteRouteGap();
              await route.abort("blockedbyclient");
              return;
            }
            const local = shieldsReplacementV3(detailed.redirect, method);
            if (local) {
              const marker = fromVisit ? activeCollector.localResponseMarker(url, method, Boolean(service)) : null;
              if (!fromVisit || marker) {
                await route.fulfill({
                  ...local,
                  headers: { ...local.headers, ...(marker ? { "x-sbl-local-response": marker } : {}) }
                });
                return;
              }
            }
            // Fulfillments carry a one-use response marker. A pending abort
            // for the same URL could mislabel an unrelated network failure.
            if (fromVisit) activeCollector.markRouteBlocked(url, method, Boolean(service));
            await route.abort("blockedbyclient");
            return;
          }
          if (detailed.rewrittenUrl && detailed.rewrittenUrl !== url) {
            await route.continue({ url: detailed.rewrittenUrl });
            return;
          }
          await route.continue();
        } catch {
          activeCollector.noteRouteGap();
          // Fail closed on a filter or local response error. The page may
          // already have closed, in which case aborting can also reject.
          await route.abort("failed").catch(() => {});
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

    const evidence = emptyArmEvidenceV3(options.conditions);
    const keystrokes = { countingUnit: "request-or-frame" as const, ...evidence.keystrokes };
    evidence.keystrokes = keystrokes;
    const activeCollector = collector;
    const captureNetwork = () => {
      // Bind the reported destination to the end of the visit's network window.
      // A reload can preserve both the URL and Playwright's main Frame object.
      // A second committed document breaks the link to the first navigation
      // header, even if the page reading itself completed immediately.
      const documents = activeCollector.topLevelDocumentCount();
      if (documents) recordDestination();
      // A commit can precede Playwright's DOMContentLoaded reply. Only the
      // status recorded for the committed loader can stand in for it.
      if (documents !== null && (documents > 1 || (documents === 1 && deadlineExceeded && httpStatus === null))) {
        httpStatus = activeCollector.topLevelDocumentStatus();
        if (httpStatus !== null && httpStatus >= 400 && loadOutcome === "ok") loadOutcome = "http-error";
      }

      // Input can reach the wire before the frame acknowledges the field.
      // Keep candidates transient even if the page cleared every field.
      const includeTyping = keystrokes.fieldsTyped > 0 || probes.keystrokes.reason === "input-readback-failed" ||
        (deadlineExceeded && sentinelsUsed.length > 0);
      const captured = activeCollector.snapshotNetworkEvidence(finalUrl, includeTyping, serviceWorkerNetworkObserver);
      const dedicatedWorkersObserved = Math.max(
        dedicatedWorkerWitness.count(),
        captured.dedicatedWorkersObserved
      );
      const sharedWorkersObserved =
        (workerRealmSession?.discoveredSharedWorkerCount() ?? 0) + captured.sharedWorkersObserved;
      const workerChannelUnavailable = !workerRealmSession || workerRealmSession.isChannelLost();
      const hasUnobservedWorkers = workerNetworkInstaller.hasUnobservedWorkerTraffic({
        dedicatedWitnessCount: dedicatedWorkersObserved,
        sharedWorkerCount: sharedWorkersObserved
      }) || (serviceWorkerNetworkObserver?.hasGap(captured) ?? captured.serviceWorkersObserved > 0);
      const cacheDisableFailed =
        captured.cacheDisableFailed ||
        workerNetworkInstaller.hasCacheDisableFailure() ||
        (serviceWorkerNetworkObserver?.hasCacheDisableFailure() ?? false);
      evidence.network = captured.network;
      evidence.websockets = captured.websockets;
      evidence.serviceWorkers = captured.serviceWorkers;
      let incompleteBeaconPayload = captured.incompleteBeaconPayload;
      evidence.beacons = summarizeBeaconEventsV3(captured.beaconInputs, () => { incompleteBeaconPayload = true; });
      const coverage = {
        omittedRequests: captured.omittedRequests,
        omittedWs: captured.omittedWs,
        omittedSocketTraffic: captured.omittedSocketTraffic,
        omittedActiveInputWsOpenings: captured.omittedActiveInputWsOpenings,
        omittedActiveInputWs: captured.omittedActiveInputWs,
        omittedUntrackedActiveInputWs: captured.omittedUntrackedActiveInputWs,
        omittedRedirectHops: captured.omittedRedirectHops,
        incompleteBeaconPayload,
        beacons: evidence.beacons,
        hasUnobservedWorkers,
        workerChannelUnavailable: workerChannelUnavailable || captured.serviceWorkerDiscoveryFailed || !serviceWorkerNetworkObserver ||
          serviceWorkerNetworkObserver.isChannelLost(),
        unresolvedServiceInterception: captured.unresolvedServiceInterception,
        unresolvedRoute: captured.unresolvedRoute,
        cacheDisableFailed
      };
      return { captured, documents, coverage };
    };
    let networkWindow: ReturnType<typeof captureNetwork> | undefined;
    let documentsAtDeadline: number | null = null;
    const freezeNetwork = () => networkWindow ??= captureNetwork();

    const measuredResult = (
      records: ScanPhaseRecordV3[],
      coverage: ScanArmV3["probes"],
      durationMs: number
    ): RunArmResultV3 => {
      // A later document invalidates the reading without relabeling the
      // requests and destination already frozen at the network cutoff.
      const documents = networkWindow?.documents;
      const atCompletion = deadlineExceeded ? documentsAtDeadline : activeCollector.topLevelDocumentCount();
      let signal = pageSignal;
      if ((documents ?? 0) > 1 || (atCompletion ?? 0) > 1) {
        signal = "document-changed";
      } else if ((documents !== 1 || atCompletion !== 1) && signal !== null) {
        signal = "document-unverified";
      }
      if (networkWindow && evidence.cookies.length) {
        activeCollector.linkCookieAttempts(evidence.cookies, networkWindow.captured.cookieResponses,
          evidence.fingerprinting.find(row => row.kind === "document-cookie-writes")?.count ?? 0);
      }
      const arm = buildMeasuredArmV3(options, {
        ...evidence,
        gpcPageReadback: typeof signal === "boolean" ? signal : null,
        ...(typeof signal === "string" ? { gpcPageReadbackReason: signal } : {}),
        finalUrl, httpStatus, loadOutcome: deadlineExceeded && loadOutcome === "ok" ? "timeout" : loadOutcome,
        durationMs, phases: records, probes: coverage
      }, firstPartyReg);
      return { arm, sentinelsUsed };
    };

    // Freeze before abort detaches CDP. Prefer the normal finalization when
    // interrupted reads settle, but never replace an observed visit with the
    // empty setup result just because a browser command failed to answer.
    let phaseStart: number | null = null;
    checkpoint = () => {
      documentsAtDeadline = activeCollector.topLevelDocumentCount();
      if (!phases.length && httpStatus === null && !activeCollector.getRecordedRequestCount() &&
          !documentsAtDeadline) return;
      const durationMs = elapsed();
      const { phases: records, probes: pending } = interruptArmPhasesV3(phases, probes, phaseStart, durationMs);
      const alreadyCaptured = Boolean(networkWindow);
      const { coverage } = freezeNetwork();
      const partial = finishProbeCoverageV3(
        alreadyCaptured ? pending : resolveNetworkCoverageV3(pending, { ...coverage, fieldsTyped: keystrokes.fieldsTyped }),
        { cacheDisableFailed: coverage.cacheDisableFailed, deadlineExceeded: true, loadOutcome }
      );
      // Only reportable fields and the separate redaction sentinels cross
      // this boundary. Late replies cannot mutate the fallback result.
      return structuredClone(measuredResult(records, partial, durationMs));
    };

    // --- Phase 1: Passive load ---
    if (options.localScriptProbe) await options.localScriptProbe.start(page, stopped.signal);
    stopped.signal.throwIfAborted();
    const passiveStart = elapsed();
    phaseStart = passiveStart;
    collector.setPhase("passive-load");
    try {
      const response = await page.goto(options.targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: navTimeoutMs
      });
      assertNotAborted();
      if (deadlineExceeded) return interrupted ?? unstarted("arm-deadline-exceeded");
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
        } else if (loadOutcome === "ok" && !deadlineExceeded && httpStatus === 200) {
          lacksContent = lacksPageContentV3(pageTextRead.value);
          const issue = collector.minimalDocumentIssue(lacksContent);
          if (issue) {
            loadOutcome = "page-unverified";
            passivePhaseReason = issue;
          }
        }
      }

      phases.push({
        name: "passive-load",
        startedAtMs: passiveStart,
        endedAtMs: elapsed(),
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
      if (interrupted) return interrupted;
      const msg = err instanceof Error ? err.message : String(err);
      loadOutcome = deadlineExceeded || /timeout/i.test(msg) ? "timeout" : "navigation-error";
      phases.push({
        name: "passive-load",
        startedAtMs: passiveStart,
        endedAtMs: elapsed(),
        status: "failed",
        reason: loadOutcome
      });
    }

    assertNotAborted();

    // Start CDP attribution and the deadline checkpoint together. Record
    // completion before the next await, including for a skipped interaction.
    const startPhase = (name: ScanPhaseRecordV3["name"]): InteractionPhaseV3 => {
      const startedAtMs = elapsed();
      phaseStart = startedAtMs;
      activeCollector.setPhase(name);
      return {
        page,
        signal: stopped.signal,
        assertNotAborted,
        get loadOutcome() { return loadOutcome; },
        get deadlineExceeded() { return deadlineExceeded; },
        finish(outcome) {
          phases.push({ name, startedAtMs, endedAtMs: elapsed(), ...outcome });
          phaseStart = null;
        }
      };
    };

    await runConsentChoicePhaseV3(startPhase("consent-choice"), collector, evidence, probes);
    assertNotAborted();
    if (options.localScriptProbe) await options.localScriptProbe.sample("beforeScroll", stopped.signal);
    await runScrollPhaseV3(startPhase("scroll-interaction"), options.conditions.scrollCheck, scrollDwellMs, collector);
    assertNotAborted();
    if (options.localScriptProbe) await options.localScriptProbe.sample("scroll", stopped.signal);
    const typedFrames = await runTypingPhaseV3(startPhase("active-input"), {
      enabled: options.conditions.activeInputProbe, dwellMs: inputDwellMs, scenario: options.typingScenario,
      collector, probes, keystrokes, sentinelsUsed
    });
    assertNotAborted();

    // --- Collect final CDP storage, cookies, fingerprint telemetry, and consent APIs ---
    if (collector.topLevelDocumentCount()) recordDestination();
    const collected = await collector.collectStorageCookiesAndTelemetry(stopped.signal);
    assertNotAborted();
    evidence.cookies = collected.cookies;
    evidence.storage = collected.storage;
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
    const consentApis = loadOutcome === "ok" && !deadlineExceeded
      ? await readConsentApisV3(page)
      : emptyConsentApisV3();
    if (consentApis.incomplete && probes.consent.status === "complete") {
      probes.consent = { status: "partial", reason: "consent-probe-error" };
    }
    assertNotAborted();

    const { captured, coverage } = freezeNetwork();
    const { network, serviceWorkers } = captured;
    // Response metadata can arrive after the passive check. The frozen
    // trace must support the same claim as the live collector.
    if (loadOutcome === "ok" && httpStatus === 200 && !deadlineExceeded && !coverage.omittedRequests) {
      const issue = minimalDocumentIssueV3(network, lacksContent);
      const passive = phases.find(phase => phase.name === "passive-load");
      if (issue && passive) {
        loadOutcome = "page-unverified";
        passive.status = "partial";
        passive.reason = issue;
      }
    }
    const { cacheDisableFailed } = coverage;
    Object.assign(probes, resolveNetworkCoverageV3(probes, { ...coverage, fieldsTyped: keystrokes.fieldsTyped }));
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
    evidence.fingerprinting = combineFingerprintDetectionsV3(
      refFp?.observations.detections ?? [],
      collected.fingerprintEvents,
      realmsByRefKind
    );
    // A reference snapshot can survive termination even when we couldn't
    // collect the additional v3 hooks. Do not double count overlapping gaps.
    const dedicated = Math.max(captured.dedicatedWorkersObserved, dedicatedWorkerWitness.count(), supplementalWorkers.attempted);
    const shared = Math.max(captured.sharedWorkersObserved, workerRealmSession?.discoveredSharedWorkerCount() ?? 0);
    const unreadWorkerRealms = Math.max(
      refFp ? refFp.attemptedWorkerRealms - refFp.readableWorkerRealms : 0,
      shared + Math.max(0, dedicated - Math.min(supplementalWorkers.installed, collected.readableDedicatedWorkers))
    );
    const unobservedServiceWorkers = Math.max(serviceWorkers.length, captured.serviceWorkerTargetIds.size,
      captured.serviceWorkerLaunches, captured.serviceWorkersObserved);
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
      unreadableFrames: Math.max(collected.unreadableFingerprintFrames, refFp ? refFp.attemptedFrames - refFp.readableFrames : 0),
      canvasWithheldFrames,
      workerChannelUnavailable: !workerRealmSession || workerRealmSession.isChannelLost() || captured.serviceWorkerDiscoveryFailed,
      droppedFingerprintEvents: collected.droppedFingerprintEvents,
      deadlineExceeded: deadlineExceededAtObserverRead
    });
    if (fpCoverage.status !== "complete") {
      probes.fingerprinting = fpCoverage;
    }

    // Even at the deadline, identify unresolved hosts without starting DNS.
    assertNotAborted();
    const cnameOutcome = await runCnameProbeV3(network, firstPartyHost, {
      websockets: captured.websockets,
      registrableDomain: partyKey,
      deadlineAtMs: deadlineExceeded ? 0 : armDeadlineAtMs,
      signal: stopped.signal,
      resolveCnameChain: wrapSharedCnameResolver(options.resolveCnameChain, options.sharedCaches),
      shieldsMatchHost: captured.shieldsMatchHost
    });
    assertNotAborted();
    evidence.cnameCloaks = cnameOutcome.cloaks;
    probes.cname = resolveCnameCoverageV3(probes.cname, cnameOutcome, Boolean(options.adblockEngine));

    keystrokes.leaks = detectTypedTransmissionsV3(typedFrames, captured.keystrokeCandidates, cnameOutcome, probes);
    // A confirmed send is positive evidence even when no value remained in
    // the form. Keep the readback gap and withhold comparisons.
    if (keystrokes.leaks.length && probes.keystrokes.status === "skipped" &&
        probes.keystrokes.reason === "input-readback-failed") {
      probes.keystrokes = { ...probes.keystrokes, status: "partial" };
      const typing = phases.find(p => p.name === "active-input");
      if (typing) typing.status = "partial";
    }
    verifyConsentChoiceV3(evidence, consentApis, collected);

    evidence.policy = await runPolicyPhaseV3(startPhase("policy-check"), {
      enabled: options.conditions.policyCheck,
      firstPartyReg, openPage, cache: options.sharedCaches?.policyByUrl, evidence, probes
    });
    assertNotAborted();
    return measuredResult(
      phases,
      finishProbeCoverageV3(probes, { cacheDisableFailed, deadlineExceeded, loadOutcome }),
      elapsed()
    );
  };

  return stopped.run(runVisit, () => interrupted ?? unstarted("arm-deadline-exceeded"), [
    { label: "Worker session close", run: () => workerRealmSession?.close() },
    { label: "Service worker observer close", run: () => serviceWorkerNetworkObserver?.close() },
    { label: "CDP collector detach", run: () => collector?.detach() }
  ]);
}

/** Install the supplemental hooks in the same pause as the reference observer. */
class WorkerTelemetryInstallerV3 implements WorkerRealmInstaller {
  readonly workerKinds = ["dedicated"] as const;
  private readonly ready = new Set<string>();
  attempted = 0;
  installed = 0;

  async install(worker: AttachedWorker, channel: DevtoolsChannel) {
    if (!worker.waitingForDebugger || worker.released) return;
    const expression = buildFingerprintInitScriptV3("dedicated-worker") +
      `\nBoolean(globalThis[${JSON.stringify(FINGERPRINT_V3_GLOBAL_KEY)}])`;
    const reply = await channel.send("Runtime.evaluate", { expression, returnByValue: true }, worker.sessionId);
    if (!worker.released && !reply.exceptionDetails && (reply.result as { value?: unknown })?.value === true) {
      this.ready.add(worker.sessionId);
    }
  }

  concluded(worker: AttachedWorker) {
    if (worker.detachedWhilePaused) return;
    this.attempted++;
    if (this.ready.delete(worker.sessionId)) this.installed++;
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
  }): boolean {
    if (counts.sharedWorkerCount > 0) return true;
    if (this.failedSessions.size > 0 || this.channelLostWithLiveWorker) return true;
    return this.capturedSessions.size < counts.dedicatedWitnessCount;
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
  serviceWorkerObserver: BackgroundWorkerNetworkV3 | null;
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
  let serviceWorkerObserver: BackgroundWorkerNetworkV3 | null = null;
  try {
    signal?.throwIfAborted();
    await waitForScanOperationV3(session.watchSharedWorkers(browserContextId), signal);
    signal?.throwIfAborted();
    await waitForScanOperationV3(session.attachToPage(pageTargetId), signal);
    try {
      const swChannel = await openChannel();
      serviceWorkerObserver = new BackgroundWorkerNetworkV3(channel, swChannel, context, browserContextId, collector);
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

function wrapSharedCnameResolver(
  resolver: CnameResolverFnV3 | undefined,
  sharedCaches: SharedArmCachesV3 | undefined
): CnameResolverFnV3 {
  return (host: string) => {
    const key = host.toLowerCase();
    let promise = sharedCaches?.cnameByHost.get(key);
    if (!promise) {
      promise = (resolver ?? defaultResolveCnameChainV3)(key);
      sharedCaches?.cnameByHost.set(key, promise);
    }
    return promise;
  };
}

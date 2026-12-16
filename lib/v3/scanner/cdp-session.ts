/**
 * Page-level and dedicated-worker CDP telemetry collector for Site Behavior Lab v3.
 *
 * Uses one Playwright page `CDPSession` plus optional flat-protocol DevTools
 * `Network.enable` sessions on paused dedicated worker targets to observe:
 *  - Page and dedicated-worker network requests, redirects, allowlisted headers,
 *    and initiator call stacks
 *  - WebSocket connections, frame counts, byte totals, and transient outgoing
 *    frames for the typing test
 *  - Service Worker registrations (`ServiceWorker.workerRegistrationUpdated` /
 *    `workerVersionUpdated`)
 *  - CDP `Storage.getCookies` (TTL and CHIPS `partitionKey`)
 *  - CDP `IndexedDB` and `CacheStorage` inventories across accessible frame origins
 *  - Document and Playwright-accessible worker telemetry snapshots
 *
 * SharedWorkers, Service Workers, and any dedicated worker whose flat-protocol
 * `Network.enable` attach could not complete before its first statement are
 * reported as unobserved so the scanner marks network coverage partial
 * (`worker-requests-unobserved`).
 */

import type { BrowserContext, CDPSession, Page } from "playwright";
import { checkAdblockDetailed, mapRequestType, shortFilterListName } from "../../adblock-engine";
import { partyKey } from "../../domain-utils";
import { MAX_TRANSIENT_BODY_CHARS } from "../capture-limits";
import { attributeDomainV3 } from "../entity-catalog";
import {
  buildFingerprintInitScriptV3,
  FINGERPRINT_V3_GLOBAL_KEY,
  type RawFingerprintEventV3,
  type RawFingerprintSnapshotV3
} from "../probes/fingerprint-probe";
import type { BeaconInputV3 } from "../probes/beacons";
import { CMP_COOKIE_NAMES_V3, type RawCmpCookieV3 } from "../probes/consent-probe";
import type { KeystrokePayloadCandidateV3 } from "../probes/keystroke-probe";
import { waitForScanOperationV3 } from "./wait-for-operation";
import type {
  AllowlistedRequestHeadersV3,
  AllowlistedResponseHeadersV3,
  CallStackFrameV3,
  CookieRecordV3,
  FingerprintRealmV3,
  NetworkRequestV3,
  RequestInitiatorV3,
  ScanPhaseName,
  ServiceWorkerRecordV3,
  ShieldsModeV3,
  StorageRecordV3,
  WebSocketRecordV3
} from "../schema";

export const MAX_V3_REQUESTS = 1_500;
export const MAX_V3_WEBSOCKETS = 64;
export const MAX_V3_COOKIES = 500;
export const MAX_V3_STORAGE = 1_000;
export { MAX_TRANSIENT_BODY_CHARS };
const MAX_TOTAL_POST_DATA_BYTES = 12 * 1024 * 1024;
/** Redirect hops kept with the hop that received them, for the typing test and beacons. */
const MAX_REDIRECT_HOP_CANDIDATES = 500;
const FRAME_EVAL_TIMEOUT_MS = 5_000;

type AdblockEngineArg = Parameters<typeof checkAdblockDetailed>[0];

const PRECONNECTION_FAILURE_ERRORS_V3 = new Set<string>([
  "net::ERR_NAME_NOT_RESOLVED",
  "net::ERR_NAME_RESOLUTION_FAILED",
  "net::ERR_ADDRESS_UNREACHABLE",
  "net::ERR_ADDRESS_INVALID",
  "net::ERR_INTERNET_DISCONNECTED",
  "net::ERR_CONNECTION_REFUSED",
  "net::ERR_CONNECTION_TIMED_OUT",
  "net::ERR_CONNECTION_FAILED",
  "net::ERR_NETWORK_ACCESS_DENIED",
  "net::ERR_NETWORK_CHANGED",
  "net::ERR_PROXY_CONNECTION_FAILED",
  "net::ERR_TUNNEL_CONNECTION_FAILED",
  "net::ERR_CERT_AUTHORITY_INVALID",
  "net::ERR_CERT_COMMON_NAME_INVALID",
  "net::ERR_CERT_DATE_INVALID",
  "net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH",
  "net::ERR_SSL_PROTOCOL_ERROR",
  "net::ERR_BLOCKED_BY_CSP",
  "net::ERR_BLOCKED_BY_CLIENT",
  "net::ERR_BLOCKED_BY_ADMINISTRATOR",
  "net::ERR_UNSAFE_PORT",
  "net::ERR_UNSAFE_REDIRECT",
  "net::ERR_INVALID_URL",
  "net::ERR_DISALLOWED_URL_SCHEME",
  "net::ERR_UNKNOWN_URL_SCHEME"
]);

/**
 * CDP `Network.BlockedReason` values that Blink/Chromium enforces locally
 * before sending any HTTP request over the network (never CORS/CORP/COEP/ORB
 * response blocks, where the server already received the request).
 */
const PRECONNECTION_BLOCKED_REASONS_V3 = new Set<string>([
  "csp",
  "mixed-content",
  "subresource-filter",
  "inspector",
  "collapsed-by-client"
]);

// Chromium reports the proposed request before checking CORS permission.
// Only a preflight refusal rules out that request. The OPTIONS request has
// its own ID and may itself have carried a typed value in its URL.
const CORS_PREFLIGHT_FAILURES = new Set([
  "PreflightInvalidStatus",
  "PreflightDisallowedRedirect",
  "PreflightWildcardOriginNotAllowed",
  "PreflightMissingAllowOriginHeader",
  "PreflightMultipleAllowOriginValues",
  "PreflightInvalidAllowOriginValue",
  "PreflightAllowOriginMismatch",
  "PreflightInvalidAllowCredentials",
  "PreflightMissingAllowExternal",
  "PreflightInvalidAllowExternal",
  "InvalidAllowMethodsPreflightResponse",
  "InvalidAllowHeadersPreflightResponse",
  "MethodDisallowedByPreflightResponse",
  "HeaderDisallowedByPreflightResponse"
]);

export function isConfirmedPreconnectionFailureV3(
  errorText?: string | null,
  blockedReason?: string | null,
  corsError?: string
): boolean {
  if (corsError && CORS_PREFLIGHT_FAILURES.has(corsError)) return true;
  if (typeof errorText === "string" && errorText.trim() && PRECONNECTION_FAILURE_ERRORS_V3.has(errorText.trim())) {
    return true;
  }
  if (typeof blockedReason === "string" && blockedReason.trim()) {
    return PRECONNECTION_BLOCKED_REASONS_V3.has(blockedReason.trim().toLowerCase());
  }
  return false;
}

export type AttemptedFailedRequestV3 = {
  id: number;
  phase: ScanPhaseName;
  url: string;
  domain: string;
  registrableDomain: string;
  method: string;
  resourceType: string;
  thirdParty: boolean;
  errorText: string;
};

type RedirectedHopSnapshot = {
  rawUrl: string;
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  method: string;
  status: number | null;
  protocol: string | null;
  requestHeaders: AllowlistedRequestHeadersV3;
  responseHeaders: AllowlistedResponseHeadersV3;
  recordedKeystrokeHop: boolean;
  recordedBeaconHop: boolean;
};

type MutableRequest = {
  id: number;
  cdpRequestId: string;
  phase: ScanPhaseName;
  rawUrl: string;
  domain: string;
  registrableDomain: string;
  method: string;
  resourceType: string;
  status: number | null;
  completed: boolean;
  failedReason: string | null;
  preconnectionFailed: boolean;
  lastRedirectedHop: RedirectedHopSnapshot | null;
  rolledBackKeystrokeHop: boolean;
  rolledBackBeaconHop: boolean;
  thirdParty: boolean;
  protocol: string | null;
  encodedBytes: number;
  startedAtMs: number;
  cdpTimestamp: number;
  durationMs: number | null;
  redirectChain: string[];
  responseHeaders: AllowlistedResponseHeadersV3;
  requestHeaders: AllowlistedRequestHeadersV3;
  initiator: RequestInitiatorV3 | null;
  rawPostData: string | null;
  incompleteBody: boolean;
  rawContentType: string | null;
  rawContentEncoding: string | null;
  blockedByRoute: boolean;
  fromServiceWorker: boolean;
  fromPageTarget: boolean;
  requestExtraInfoCount: number;
  responseExtraInfoCount: number;
  priorExtraInfoPairs: number;
};

function hasDispatchEvidence(entry: MutableRequest): boolean {
  return entry.completed || entry.status !== null ||
    entry.requestExtraInfoCount > entry.priorExtraInfoPairs ||
    entry.responseExtraInfoCount > entry.priorExtraInfoPairs;
}

type MutableWebSocket = {
  id: number;
  phase: ScanPhaseName;
  rawUrl: string;
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  framesSent: number;
  framesReceived: number;
  bytesSent: number;
  bytesReceived: number;
  startedAtMs: number;
  closedAtMs: number | null;
};

type AttachedWorkerSession = {
  sessionId: string;
  targetType: string;
  realm: FingerprintRealmV3;
};

export type CdpCollectorOptionsV3 = {
  page: Page;
  context: BrowserContext;
  firstPartyHost: string;
  shieldsMode: ShieldsModeV3;
  adblockEngine: AdblockEngineArg;
  startedAtEpochMs: number;
  /** Optional override for the per-arm request cap (defaults to MAX_V3_REQUESTS). */
  maxRequests?: number;
};

export type StorageFamilyReadStatsV3 = {
  attempted: number;
  succeeded: number;
  failed: number;
};

export type StorageReadCoverageV3 = {
  localStorage: StorageFamilyReadStatsV3;
  sessionStorage: StorageFamilyReadStatsV3;
  indexedDB: StorageFamilyReadStatsV3;
  cacheStorage: StorageFamilyReadStatsV3;
};

export type CollectedStorageAndCookiesV3 = {
  cookies: CookieRecordV3[];
  cookieReadSucceeded: boolean;
  rawCmpCookies: RawCmpCookieV3[];
  /** Hostname of the page URL the CMP cookies' applicability was asked for. */
  cmpCookiePageHostname: string | null;
  storage: StorageRecordV3[];
  storageCoverage: StorageReadCoverageV3;
  fingerprintEvents: RawFingerprintEventV3[];
  droppedFingerprintEvents: number;
  omittedCookies: number;
  omittedStorage: number;
};

/** The browser context also owns the session. A lost detach reply must not hold its close. */
export async function releaseCdpSessionV3(cdp: CDPSession): Promise<void> {
  try {
    await cdp.detach();
  } catch {
    // The target or context may already be gone.
  }
}

export class CdpSessionCollectorV3 {
  private readonly page: Page;
  private readonly context: BrowserContext;
  private firstPartyHost: string;
  private firstPartyReg: string;
  private readonly shieldsMode: ShieldsModeV3;
  private readonly adblockEngine: AdblockEngineArg;
  private readonly startedAtEpochMs: number;
  private readonly maxRequests: number;

  private cdp: CDPSession | null = null;
  private readonly detached = new AbortController();
  private cdpClockOriginSec: number | null = null;
  private attachFailureReason: string | null = null;
  private cacheDisableFailed = false;
  private currentPhase: ScanPhaseName = "passive-load";
  private mainFrameId: string | null = null;
  private documentCommits: number | null = null;
  private committedLoaderId: string | null = null;
  private readonly documentStatuses = new Map<string, number>();
  private nextRequestSeq = 1;
  private nextWsSeq = 1;
  private omittedRequests = 0;
  private omittedWebSockets = 0;
  private omittedActiveInputWsFrames = 0;
  private omittedRedirectKeystrokeHops = 0;
  private retainedPostDataBytes = 0;
  private incompleteRedirectBeacon = false;
  private readonly requestsByCdpId = new Map<string, MutableRequest>();
  private readonly earlyExtraInfo = new Map<string, Pick<MutableRequest, "requestExtraInfoCount" | "responseExtraInfoCount">>();
  private readonly requestsByUrl = new Map<string, MutableRequest[]>();
  private readonly orderedRequests: MutableRequest[] = [];
  private readonly pendingRouteBlocks: Array<{ url: string; method?: string }> = [];
  private readonly websocketsById = new Map<string, MutableWebSocket>();
  private readonly wsKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly wsActiveInputKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly redirectHopKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly redirectHopBeaconInputs: BeaconInputV3[] = [];
  private readonly swScopeByRegistrationId = new Map<string, string>();
  private readonly serviceWorkers = new Map<string, ServiceWorkerRecordV3>();
  private readonly attachedWorkers = new Map<string, AttachedWorkerSession>();
  private observedDedicatedWorkerCount = 0;
  private observedSharedWorkerCount = 0;
  private observedServiceWorkerCount = 0;
  private readonly workerTelemetry: RawFingerprintEventV3[] = [];
  private readonly firstSeenCookiePhase = new Map<string, ScanPhaseName>();
  private readonly firstSeenStoragePhase = new Map<string, ScanPhaseName>();
  private storageSnapshotEpoch = 0;
  private readonly instrumentedWorkers = new WeakSet<object>();

  constructor(options: CdpCollectorOptionsV3) {
    this.page = options.page;
    this.context = options.context;
    this.firstPartyHost = options.firstPartyHost.toLowerCase();
    this.firstPartyReg = partyKey(this.firstPartyHost).toLowerCase();
    this.shieldsMode = options.shieldsMode;
    this.adblockEngine = options.adblockEngine;
    this.startedAtEpochMs = options.startedAtEpochMs;
    this.maxRequests =
      typeof options.maxRequests === "number" && Number.isFinite(options.maxRequests) && options.maxRequests >= 1
        ? Math.floor(options.maxRequests)
        : MAX_V3_REQUESTS;
  }

  /** Recompute first-party classification when initial navigation redirects to a new domain. */
  updateFirstPartyHost(newHost: string): void {
    const normalized = newHost.toLowerCase();
    const newReg = partyKey(normalized).toLowerCase();
    if (!newReg || newReg === this.firstPartyReg) return;
    this.firstPartyHost = normalized;
    this.firstPartyReg = newReg;
    for (const req of this.orderedRequests) {
      req.thirdParty = req.registrableDomain !== this.firstPartyReg;
    }
    for (const ws of this.websocketsById.values()) {
      ws.thirdParty = ws.registrableDomain !== this.firstPartyReg;
    }
    for (const cand of this.wsKeystrokeCandidates) {
      cand.thirdParty = cand.registrableDomain !== this.firstPartyReg;
    }
    for (const cand of this.wsActiveInputKeystrokeCandidates) {
      cand.thirdParty = cand.registrableDomain !== this.firstPartyReg;
    }
    for (const cand of this.redirectHopKeystrokeCandidates) {
      cand.thirdParty = cand.registrableDomain !== this.firstPartyReg;
    }
    for (const hop of this.redirectHopBeaconInputs) {
      const host = safeHostname(hop.url);
      if (host) hop.thirdParty = partyKey(host).toLowerCase() !== this.firstPartyReg;
    }
  }

  setPhase(phase: ScanPhaseName): void {
    if (this.currentPhase !== phase) this.storageSnapshotEpoch++;
    this.currentPhase = phase;
  }

  /** Null means the page session could not verify document identity. */
  topLevelDocumentCount(): number | null {
    return this.documentCommits;
  }

  /** Browser coordinates in CSS pixels. Never persist page geometry in the report. */
  async readScrollMetrics(): Promise<{ height: number; viewport: number; top: number } | null> {
    const cdp = this.cdp;
    if (!cdp || this.documentCommits !== 1) return null;
    try {
      const metrics = await raceTimeout(cdp.send("Page.getLayoutMetrics"), 1_000, null);
      if (!metrics || cdp !== this.cdp || this.documentCommits !== 1) return null;
      const { height } = metrics.cssContentSize;
      const { clientHeight: viewport, pageY: top } = metrics.cssLayoutViewport;
      if (![height, viewport, top].every(Number.isFinite) || height <= 0 || viewport <= 0 ||
          top < 0 || top > Math.ceil(Math.max(0, height - viewport))) return null;
      return { height, viewport, top };
    } catch {
      return null;
    }
  }

  topLevelDocumentStatus(): number | null {
    if (!this.documentCommits || !this.mainFrameId || !this.committedLoaderId) return null;
    return this.documentStatuses.get(JSON.stringify([this.mainFrameId, this.committedLoaderId])) ?? null;
  }

  markRouteBlocked(url: string, method?: string): void {
    if (this.detached.signal.aborted) return;
    const normalizedMethod = typeof method === "string" && method.trim() ? method.trim().toUpperCase() : undefined;
    const matched = this.requestsByUrl.get(url);
    if (matched) {
      // Mark ONLY a single in-flight/uncompleted request matching this URL
      // (preferring matching HTTP method when provided) so completed HTTP 200
      // responses sharing the URL are never retroactively marked blocked.
      for (let i = matched.length - 1; i >= 0; i -= 1) {
        const req = matched[i];
        if (req.completed || req.status !== null || req.blockedByRoute) continue;
        if (normalizedMethod && req.method !== normalizedMethod) continue;
        req.blockedByRoute = true;
        req.preconnectionFailed = false;
        return;
      }
      if (normalizedMethod) {
        for (let i = matched.length - 1; i >= 0; i -= 1) {
          const req = matched[i];
          if (req.completed || req.status !== null || req.blockedByRoute) continue;
          req.blockedByRoute = true;
          req.preconnectionFailed = false;
          return;
        }
      }
    }
    if (this.pendingRouteBlocks.length < 512) {
      this.pendingRouteBlocks.push({ url, ...(normalizedMethod ? { method: normalizedMethod } : {}) });
    }
  }

  /**
   * Snapshot newly observed cookies and frame localStorage/sessionStorage keys
   * at the end of each visit phase. A key's first observation can be later
   * than the site's write.
   */
  async snapshotPhaseState(isArmActive: () => boolean = () => true): Promise<void> {
    if (!isArmActive()) return;
    const phase = this.currentPhase;
    const epoch = this.storageSnapshotEpoch;
    // 1. Cookies via CDP `Storage.getCookies` (or Playwright fallback)
    let rawCookies: Array<{ name?: unknown; domain?: unknown; path?: unknown }> = [];
    if (this.cdp) {
      try {
        const res = await raceTimeout(
          this.cdp.send("Storage.getCookies") as unknown as Promise<{ cookies?: Array<Record<string, unknown>> }>,
          1_500,
          null
        );
        rawCookies = res?.cookies ?? [];
      } catch {
        rawCookies = [];
      }
    }
    if (epoch !== this.storageSnapshotEpoch || !isArmActive()) return;
    if (rawCookies.length === 0) {
      try {
        rawCookies = await raceTimeout(this.context.cookies(), 1_500, []);
      } catch {
        rawCookies = [];
      }
    }
    if (epoch !== this.storageSnapshotEpoch || !isArmActive()) return;
    for (const raw of rawCookies.slice(0, MAX_V3_COOKIES)) {
      const name = String(raw.name ?? "");
      const domain = String(raw.domain ?? "").replace(/^\./, "").toLowerCase();
      const cookiePath = typeof raw.path === "string" ? raw.path : "/";
      if (!name || !domain) continue;
      const key = `${domain}|${cookiePath}|${name}`;
      if (!this.firstSeenCookiePhase.has(key)) {
        this.firstSeenCookiePhase.set(key, phase);
      }
    }

    // 2. Frame localStorage / sessionStorage keys
    for (const frame of this.page.frames().slice(0, 12)) {
      if (epoch !== this.storageSnapshotEpoch || !isArmActive()) return;
      const frameUrl = frame.url();
      if (!frameUrl.startsWith("http://") && !frameUrl.startsWith("https://")) continue;
      let origin: string;
      try {
        origin = new URL(frameUrl).origin;
      } catch {
        continue;
      }
      try {
        const pending = frame.evaluate(() => {
          const local: string[] = [];
          const session: string[] = [];
          try {
            for (let i = 0; i < Math.min(window.localStorage.length, 200); i++) {
              const k = window.localStorage.key(i);
              if (k !== null) local.push(k);
            }
          } catch {}
          try {
            for (let i = 0; i < Math.min(window.sessionStorage.length, 200); i++) {
              const k = window.sessionStorage.key(i);
              if (k !== null) session.push(k);
            }
          } catch {}
          return { local, session };
        });
        const remember = (snap: Awaited<typeof pending>) => {
          if (epoch !== this.storageSnapshotEpoch || !isArmActive() || frame.isDetached() || this.page.isClosed()) return;
          for (const k of snap.local) {
            const sk = `${origin}|localStorage|${k}`;
            if (!this.firstSeenStoragePhase.has(sk)) this.firstSeenStoragePhase.set(sk, phase);
          }
          for (const k of snap.session) {
            const sk = `${origin}|sessionStorage|${k}`;
            if (!this.firstSeenStoragePhase.has(sk)) this.firstSeenStoragePhase.set(sk, phase);
          }
        };
        if (phase === "passive-load" && this.documentCommits && frame === this.page.mainFrame()) {
          // Bound the wait, but accept the original reply while the same
          // document is still in passive load. Never retry the snapshot.
          await raceTimeout(pending.then(remember), 1_200, undefined);
        } else {
          const snap = await raceTimeout(pending, 1_200, null);
          if (snap) remember(snap);
        }
      } catch {
        // Cross-origin frame detached or still loading
      }
    }
  }

  getOmittedRequestCount(): number {
    return this.omittedRequests;
  }

  getRecordedRequestCount(): number {
    return this.orderedRequests.length;
  }

  getAttachFailureReason(): string | null {
    return this.attachFailureReason;
  }

  getCacheDisableFailed(): boolean {
    return this.cacheDisableFailed;
  }

  getOmittedWebSocketCount(): number {
    return this.omittedWebSockets;
  }

  getOmittedActiveInputWsFrameCount(): number {
    return this.omittedActiveInputWsFrames;
  }

  getOmittedRedirectKeystrokeHopCount(): number {
    return this.omittedRedirectKeystrokeHops;
  }

  hasIncompleteBeaconPayload(): boolean {
    return this.incompleteRedirectBeacon || this.orderedRequests.some((entry) =>
      entry.incompleteBody && !entry.rolledBackBeaconHop && this.canInspectPayload(entry)
    );
  }

  getObservedWorkerCount(): number {
    return (
      this.observedDedicatedWorkerCount +
      this.observedSharedWorkerCount +
      this.observedServiceWorkerCount +
      this.serviceWorkers.size
    );
  }

  getObservedDedicatedWorkerCount(): number {
    return this.observedDedicatedWorkerCount;
  }

  getObservedSharedWorkerCount(): number {
    return this.observedSharedWorkerCount;
  }

  getObservedServiceWorkerCount(): number {
    return this.observedServiceWorkerCount + this.serviceWorkers.size;
  }

  /**
   * Ingest a `Network.*` CDP event emitted from an attached worker session on
   * the flat-protocol DevTools worker channel, namespacing `requestId` by
   * `sessionId` so worker requests never collide with page requests.
   */
  handleWorkerNetworkEvent(
    sessionId: string,
    workerType: "dedicated" | "shared" | "service",
    method: string,
    params: Record<string, unknown>
  ): void {
    if (this.detached.signal.aborted) return;
    const rawReqId = params.requestId;
    const scopedParams =
      typeof rawReqId === "string" && rawReqId.length > 0
        ? { ...params, requestId: `${sessionId}:${rawReqId}` }
        : params;

    if (method === "Network.requestWillBeSent") {
      this.onRequestWillBeSent(scopedParams, workerType);
    } else if (method === "Network.requestWillBeSentExtraInfo") {
      this.onRequestExtraInfo(scopedParams);
    } else if (method === "Network.responseReceived") {
      this.onResponseReceived(scopedParams);
    } else if (method === "Network.responseReceivedExtraInfo") {
      this.onResponseExtraInfo(scopedParams);
    } else if (method === "Network.loadingFinished") {
      this.onLoadingFinished(scopedParams);
    } else if (method === "Network.loadingFailed") {
      this.onLoadingFailed(scopedParams);
    } else if (method === "Network.webSocketCreated") {
      this.onWebSocketCreated(scopedParams);
    } else if (method === "Network.webSocketFrameSent") {
      this.onWebSocketFrame(scopedParams, "sent");
    } else if (method === "Network.webSocketFrameReceived") {
      this.onWebSocketFrame(scopedParams, "received");
    } else if (method === "Network.webSocketClosed") {
      const id = String(scopedParams.requestId ?? "");
      const ws = this.websocketsById.get(id);
      if (ws) ws.closedAtMs = Math.max(0, Date.now() - this.startedAtEpochMs);
    }
  }

  async attach(signal?: AbortSignal): Promise<boolean> {
    const active = signal ? AbortSignal.any([signal, this.detached.signal]) : this.detached.signal;
    this.attachFailureReason = null;
    this.cacheDisableFailed = false;
    try {
      active.throwIfAborted();
      signal?.addEventListener("abort", () => { void this.detach(); }, { once: true, signal: this.detached.signal });
      this.bindPlaywrightWorkerHooks();
      const cdp = await waitForScanOperationV3(this.context.newCDPSession(this.page), active, releaseCdpSessionV3);
      this.cdp = cdp;
      active.throwIfAborted();
      this.bindCdpListeners(cdp);

      const setup = Promise.allSettled([
        cdp.send("Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }),
        cdp.send("Network.setCacheDisabled", { cacheDisabled: true }),
        cdp.send("Page.enable"),
        cdp.send("Performance.enable"),
        cdp.send("Runtime.enable"),
        cdp.send("ServiceWorker.enable"),
        cdp.send("Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true
        })
      ]);
      const [networkRes, cacheDisableRes, pageRes] = await waitForScanOperationV3(setup, active);
      active.throwIfAborted();
      if (cacheDisableRes.status === "rejected") {
        this.cacheDisableFailed = true;
      }
      if (networkRes.status === "rejected") {
        this.attachFailureReason = "network-enable-failed";
        await this.detach();
        return false;
      }
      if (pageRes.status === "fulfilled" && this.cdp === cdp) this.documentCommits = 0;
      const originSec = await waitForScanOperationV3(this.readCdpClockSec(), active);
      active.throwIfAborted();
      if (originSec !== null) {
        this.cdpClockOriginSec = originSec;
      }
      return true;
    } catch {
      this.attachFailureReason = "cdp-attach-failed";
      await this.detach();
      return false;
    }
  }

  private async readCdpClockSec(): Promise<number | null> {
    if (!this.cdp) return null;
    try {
      const res = (await raceTimeout(
        this.cdp.send("Performance.getMetrics") as Promise<{ metrics?: Array<{ name?: string; value?: number }> }>,
        1_000,
        null
      )) as { metrics?: Array<{ name?: string; value?: number }> } | null;
      const ts = res?.metrics?.find((m) => m.name === "Timestamp")?.value;
      return typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? ts : null;
    } catch {
      return null;
    }
  }

  /**
   * Sample the Chromium monotonic CDP clock in milliseconds relative to this
   * arm's CDP clock origin (same clock as `Network.requestWillBeSent`
   * `params.timestamp`, immune to page `Date.now()` tampering and IPC lag).
   */
  async nowCdpTimestampMs(): Promise<number | null> {
    const ts = await this.readCdpClockSec();
    if (ts === null) return null;
    if (this.cdpClockOriginSec === null) this.cdpClockOriginSec = ts;
    return Math.max(0, Math.round((ts - this.cdpClockOriginSec) * 1000));
  }

  private bindPlaywrightWorkerHooks(): void {
    const injectWorker = (
      worker: { evaluate<R, A>(fn: string | ((arg: A) => R), arg?: A): Promise<R> },
      realm: FingerprintRealmV3
    ) => {
      if (this.detached.signal.aborted || this.instrumentedWorkers.has(worker)) return;
      this.instrumentedWorkers.add(worker);
      if (realm === "dedicated-worker") this.observedDedicatedWorkerCount += 1;
      else if (realm === "shared-worker") this.observedSharedWorkerCount += 1;
      else if (realm === "service-worker") this.observedServiceWorkerCount += 1;
      void worker.evaluate(buildFingerprintInitScriptV3(realm)).catch(() => {});
    };

    for (const worker of this.page.workers()) {
      injectWorker(worker, "dedicated-worker");
    }
    const onWorker = (worker: Parameters<typeof injectWorker>[0]) => injectWorker(worker, "dedicated-worker");
    this.page.on("worker", onWorker);
    for (const sw of this.context.serviceWorkers()) {
      injectWorker(sw, "service-worker");
    }
    const onServiceWorker = (worker: Parameters<typeof injectWorker>[0]) => injectWorker(worker, "service-worker");
    this.context.on("serviceworker", onServiceWorker);
    this.detached.signal.addEventListener("abort", () => {
      this.page.off?.("worker", onWorker);
      this.context.off?.("serviceworker", onServiceWorker);
    }, { once: true });
  }

  async detach(): Promise<void> {
    const cdp = this.cdp;
    this.cdp = null;
    this.detached.abort();
    this.storageSnapshotEpoch++;
    this.documentCommits = null;
    if (cdp) void releaseCdpSessionV3(cdp);
  }

  private bindCdpListeners(cdp: CDPSession): void {
    cdp.on("close", () => {
      if (this.cdp !== cdp) return;
      this.cdp = null;
      this.detached.abort();
      this.documentCommits = null;
      this.storageSnapshotEpoch++;
    });

    // A reload reuses the same main Frame and URL. Only a document commit,
    // not an iframe navigation or a fragment change, starts a new observation.
    cdp.on("Page.frameNavigated", ({ frame }) => {
      if (frame.parentId !== undefined || this.documentCommits === null || this.cdp !== cdp) return;
      this.mainFrameId = frame.id;
      this.committedLoaderId = frame.loaderId;
      if (++this.documentCommits > 1) {
        this.storageSnapshotEpoch++;
        this.firstSeenStoragePhase.clear();
      }
    });

    // 1. Track auto-attached child targets (OOPIFs + Dedicated / Shared / Service Workers).
    // Note: With `flatten: true`, Chromium rejects legacy `Target.sendMessageToTarget`;
    // worker instrumentation is performed via Playwright's native `page.on("worker")`
    // and `context.on("serviceworker")` hooks in `bindPlaywrightWorkerHooks()`.
    cdp.on("Target.attachedToTarget", (params) => {
      if (this.cdp !== cdp) return;
      const type = String(params.targetInfo?.type ?? "");
      const sessionId = String(params.sessionId ?? "");
      if (!sessionId) return;
      if (type === "worker" || type === "shared_worker" || type === "service_worker") {
        const realm: FingerprintRealmV3 =
          type === "shared_worker"
            ? "shared-worker"
            : type === "service_worker"
              ? "service-worker"
              : "dedicated-worker";
        if (type === "shared_worker") this.observedSharedWorkerCount += 1;
        else if (type === "service_worker") this.observedServiceWorkerCount += 1;
        this.attachedWorkers.set(sessionId, { sessionId, targetType: type, realm });
      }
    });

    cdp.on("Target.detachedFromTarget", (params) => {
      if (this.cdp !== cdp) return;
      const sessionId = String(params.sessionId ?? "");
      if (sessionId) this.attachedWorkers.delete(sessionId);
    });

    // 2. Network events (O(1) Map lookup by requestId)
    cdp.on("Network.requestWillBeSent", (params) => {
      if (this.cdp !== cdp) return;
      if (params.type === "Document" && params.frameId === this.mainFrameId && params.loaderId !== this.committedLoaderId) {
        this.committedLoaderId = null;
      }
      this.onRequestWillBeSent(params as Record<string, unknown>);
    });
    cdp.on("Network.requestWillBeSentExtraInfo", (params) => {
      if (this.cdp !== cdp) return;
      this.onRequestExtraInfo(params as Record<string, unknown>);
    });
    cdp.on("Network.responseReceived", (params) => {
      if (this.cdp !== cdp) return;
      // The response can precede the commit. Never fall back to another
      // loader's status, even if both navigations reached the same URL.
      if (params.type === "Document" && params.frameId && params.loaderId &&
          this.documentStatuses.size < this.maxRequests && Number.isInteger(params.response?.status)) {
        this.documentStatuses.set(JSON.stringify([params.frameId, params.loaderId]), params.response.status);
      }
      this.onResponseReceived(params as Record<string, unknown>);
    });
    cdp.on("Network.responseReceivedExtraInfo", (params) => {
      if (this.cdp !== cdp) return;
      this.onResponseExtraInfo(params as Record<string, unknown>);
    });
    cdp.on("Network.loadingFinished", (params) => {
      if (this.cdp !== cdp) return;
      this.onLoadingFinished(params as Record<string, unknown>);
    });
    cdp.on("Network.loadingFailed", (params) => {
      if (this.cdp !== cdp) return;
      this.onLoadingFailed(params as Record<string, unknown>);
    });

    // 3. WebSockets
    cdp.on("Network.webSocketCreated", (params) => {
      if (this.cdp !== cdp) return;
      this.onWebSocketCreated(params as Record<string, unknown>);
    });
    cdp.on("Network.webSocketFrameSent", (params) => {
      if (this.cdp !== cdp) return;
      this.onWebSocketFrame(params as Record<string, unknown>, "sent");
    });
    cdp.on("Network.webSocketFrameReceived", (params) => {
      if (this.cdp !== cdp) return;
      this.onWebSocketFrame(params as Record<string, unknown>, "received");
    });
    cdp.on("Network.webSocketClosed", (params) => {
      if (this.cdp !== cdp) return;
      const id = String(params.requestId ?? "");
      const ws = this.websocketsById.get(id);
      if (ws) ws.closedAtMs = Math.max(0, Date.now() - this.startedAtEpochMs);
    });

    // 4. Service Workers (capture true scopeURL from registrations)
    cdp.on("ServiceWorker.workerRegistrationUpdated", (params) => {
      if (this.cdp !== cdp) return;
      const regs = Array.isArray(params.registrations) ? params.registrations : [];
      for (const reg of regs) {
        const rec = reg as unknown as Record<string, unknown>;
        if (typeof rec.registrationId === "string" && typeof rec.scopeURL === "string") {
          this.swScopeByRegistrationId.set(rec.registrationId, rec.scopeURL);
        }
      }
    });

    cdp.on("ServiceWorker.workerVersionUpdated", (params) => {
      if (this.cdp !== cdp) return;
      const versions = Array.isArray(params.versions) ? params.versions : [];
      for (const v of versions) {
        const rec = v as unknown as Record<string, unknown>;
        const scriptUrl = typeof rec.scriptURL === "string" ? rec.scriptURL : "";
        if (!scriptUrl) continue;
        const host = safeHostname(scriptUrl);
        if (!host) continue;
        const regId = typeof rec.registrationId === "string" ? rec.registrationId : "";
        const scope = (regId && this.swScopeByRegistrationId.get(regId)) || new URL("./", scriptUrl).toString();
        const existing = this.serviceWorkers.get(scriptUrl);
        this.serviceWorkers.set(scriptUrl, {
          scope,
          scriptUrl,
          domain: host,
          state: typeof rec.status === "string" ? rec.status : "unknown",
          interceptedRequests: existing?.interceptedRequests ?? 0
        });
      }
    });
  }

  private indexRequestByUrl(url: string, record: MutableRequest): void {
    const existing = this.requestsByUrl.get(url);
    if (existing) {
      if (existing.length < 32) existing.push(record);
    } else {
      this.requestsByUrl.set(url, [record]);
    }
  }

  /** A request body clipped for transient inspection, or null once the visit's budget for bodies is spent. */
  private retainPostData(postData: string): string | null {
    if (this.retainedPostDataBytes >= MAX_TOTAL_POST_DATA_BYTES) return null;
    const clipped = postData.slice(0, MAX_TRANSIENT_BODY_CHARS);
    const byteLen = Buffer.byteLength(clipped, "utf8");
    if (this.retainedPostDataBytes + byteLen > MAX_TOTAL_POST_DATA_BYTES) return null;
    this.retainedPostDataBytes += byteLen;
    return clipped;
  }

  private captureBody(req: Record<string, unknown> | undefined) {
    const body = req?.postData;
    if (typeof body !== "string") return { rawPostData: null, incompleteBody: req?.hasPostData === true };
    const rawPostData = this.retainPostData(body);
    return { rawPostData, incompleteBody: rawPostData !== body };
  }

  private replaceRedirectBody(entry: MutableRequest, req: Record<string, unknown> | undefined, headers: Record<string, string>): void {
    // A missing redirected body cannot establish that this new recipient
    // saw any of the bytes retained for the previous hop.
    const body = this.captureBody(req);
    entry.rawPostData = body.rawPostData;
    entry.incompleteBody = body.incompleteBody;
    entry.rawContentType = headers["content-type"] ?? (body.rawPostData !== null ? entry.rawContentType : null);
    entry.rawContentEncoding = headers["content-encoding"] ?? (body.rawPostData !== null ? entry.rawContentEncoding : null);
  }

  private onRequestWillBeSent(
    params: Record<string, unknown>,
    workerType?: "dedicated" | "shared" | "service"
  ): void {
    const requestId = String(params.requestId ?? "");
    const req = params.request as Record<string, unknown> | undefined;
    const rawUrl = typeof req?.url === "string" ? req.url : "";
    if (!requestId || !rawUrl || (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://"))) return;

    const existing = this.requestsByCdpId.get(requestId);
    const redirectResponse = params.redirectResponse as Record<string, unknown> | undefined;
    if (existing && redirectResponse) {
      // ExtraInfo events share the redirect chain's ID and can arrive late.
      // Reserve the previous hop's pair before judging the new destination.
      if (params.redirectHasExtraInfo !== false) existing.priorExtraInfoPairs++;
      const redirectFromSw = redirectResponse.fromServiceWorker === true;
      if (redirectFromSw) {
        // A Service Worker locally synthesized this redirect; the named hop
        // never received an upstream HTTP request on this page session.
        existing.rawUrl = rawUrl;
        this.indexRequestByUrl(rawUrl, existing);
        const host = safeHostname(rawUrl);
        if (host) {
          existing.domain = host;
          existing.registrableDomain = partyKey(host).toLowerCase();
          existing.thirdParty = existing.registrableDomain !== this.firstPartyReg;
        }
        if (typeof req?.method === "string") existing.method = req.method.toUpperCase();
        const hopHeaders = normalizeHeaderMap(req?.headers);
        existing.requestHeaders = extractAllowlistedRequestHeaders(hopHeaders);
        this.replaceRedirectBody(existing, req, hopHeaders);
        return;
      }
      if (existing.redirectChain.length < 16) existing.redirectChain.push(existing.rawUrl);
      const redirectHeaders = normalizeHeaderMap(redirectResponse.headers);
      // Every unblocked redirect hop (both GET query URLs and POST bodies)
      // reached the hop that answered with the redirect, not only the final
      // destination this record is about to name. Keep it with that hop for
      // the typing test and beacon decoding.
      let recordedKeystrokeHop = false;
      let recordedBeaconHop = false;
      if (!(this.shieldsMode !== "off" && existing.blockedByRoute)) {
        if (existing.incompleteBody) this.incompleteRedirectBeacon = true;
        if (this.redirectHopKeystrokeCandidates.length < MAX_REDIRECT_HOP_CANDIDATES) {
          this.redirectHopKeystrokeCandidates.push({
            domain: existing.domain,
            registrableDomain: existing.registrableDomain,
            thirdParty: existing.thirdParty,
            url: existing.rawUrl,
            body: existing.rawPostData,
            incompleteBody: existing.incompleteBody,
            contentEncoding: existing.rawContentEncoding,
            resourceType: existing.resourceType,
            isWebSocketFrame: false,
            phase: existing.phase
          });
          recordedKeystrokeHop = true;
        } else if (existing.phase === "active-input") {
          this.omittedRedirectKeystrokeHops += 1;
        }
        if (this.redirectHopBeaconInputs.length < MAX_REDIRECT_HOP_CANDIDATES) {
          this.redirectHopBeaconInputs.push({
            url: existing.rawUrl,
            method: existing.method,
            postData: existing.rawPostData,
            incompleteBody: existing.incompleteBody,
            contentType: existing.rawContentType,
            thirdParty: existing.thirdParty,
            phase: existing.phase,
            startedAtMs: existing.startedAtMs
          });
          recordedBeaconHop = true;
        }
      }
      existing.lastRedirectedHop = {
        requestHeaders: existing.requestHeaders,
        rawUrl: existing.rawUrl,
        domain: existing.domain,
        registrableDomain: existing.registrableDomain,
        thirdParty: existing.thirdParty,
        method: existing.method,
        status: typeof redirectResponse.status === "number" ? redirectResponse.status : existing.status,
        protocol: typeof redirectResponse.protocol === "string" ? redirectResponse.protocol : existing.protocol,
        responseHeaders: {
          ...existing.responseHeaders,
          ...extractAllowlistedResponseHeaders(redirectHeaders)
        },
        recordedKeystrokeHop,
        recordedBeaconHop
      };
      existing.rolledBackKeystrokeHop = false;
      existing.rolledBackBeaconHop = false;
      existing.rawUrl = rawUrl;
      this.indexRequestByUrl(rawUrl, existing);
      const host = safeHostname(rawUrl);
      if (host) {
        existing.domain = host;
        existing.registrableDomain = partyKey(host).toLowerCase();
        existing.thirdParty = existing.registrableDomain !== this.firstPartyReg;
      }
      // The next hop is a request of its own. After a 301, 302 or 303 the
      // browser sends a POST on as a GET with no body; after a 307 or 308 it
      // sends the method and the body again. Chromium reports which in the
      // redirected request, so the record takes its method and body from there.
      if (typeof req?.method === "string") existing.method = req.method.toUpperCase();
      const hopHeaders = normalizeHeaderMap(req?.headers);
      existing.requestHeaders = extractAllowlistedRequestHeaders(hopHeaders);
      this.replaceRedirectBody(existing, req, hopHeaders);
      return;
    }

    if (this.orderedRequests.length >= this.maxRequests) {
      this.omittedRequests += 1;
      return;
    }

    const host = safeHostname(rawUrl);
    if (!host) return;
    const reg = partyKey(host).toLowerCase();
    const headers = normalizeHeaderMap(req?.headers);
    const frameId = typeof params.frameId === "string" ? params.frameId : undefined;
    const resourceType = normalizeCdpResourceType(typeof params.type === "string" ? params.type : "other");
    if (!this.mainFrameId && resourceType === "document" && frameId) {
      this.mainFrameId = frameId;
    }

    const cdpTimestamp =
      typeof params.timestamp === "number" && Number.isFinite(params.timestamp) && params.timestamp > 0
        ? params.timestamp
        : 0;
    if (cdpTimestamp > 0 && this.cdpClockOriginSec === null) {
      this.cdpClockOriginSec = cdpTimestamp;
    }
    const startedAtMs =
      cdpTimestamp > 0 && this.cdpClockOriginSec !== null
        ? Math.max(0, Math.round((cdpTimestamp - this.cdpClockOriginSec) * 1000))
        : Math.max(0, Date.now() - this.startedAtEpochMs);

    const early = this.earlyExtraInfo.get(requestId);
    this.earlyExtraInfo.delete(requestId);
    const record: MutableRequest = {
      id: this.nextRequestSeq++,
      cdpRequestId: requestId,
      phase: this.currentPhase,
      rawUrl,
      domain: host,
      registrableDomain: reg,
      method: typeof req?.method === "string" ? req.method.toUpperCase() : "GET",
      resourceType,
      status: null,
      completed: false,
      failedReason: null,
      preconnectionFailed: false,
      lastRedirectedHop: null,
      rolledBackKeystrokeHop: false,
      rolledBackBeaconHop: false,
      thirdParty: reg !== this.firstPartyReg,
      protocol: null,
      encodedBytes: 0,
      startedAtMs,
      cdpTimestamp,
      durationMs: null,
      redirectChain: [],
      responseHeaders: {},
      requestHeaders: extractAllowlistedRequestHeaders(headers),
      initiator: (() => {
        const parsed = parseInitiator(params.initiator, frameId);
        if (!workerType) return parsed;
        return parsed ? { ...parsed, workerType } : { type: "other" as const, workerType };
      })(),
      ...this.captureBody(req),
      rawContentType: headers["content-type"] ?? null,
      rawContentEncoding: headers["content-encoding"] ?? null,
      blockedByRoute: false,
      fromServiceWorker: false,
      fromPageTarget: !workerType,
      requestExtraInfoCount: early?.requestExtraInfoCount ?? 0,
      responseExtraInfoCount: early?.responseExtraInfoCount ?? 0,
      priorExtraInfoPairs: 0
    };

    this.requestsByCdpId.set(requestId, record);
    this.indexRequestByUrl(rawUrl, record);
    this.orderedRequests.push(record);
  }

  // On a busy page both ExtraInfo events can precede requestWillBeSent.
  // They may be the only dispatch evidence when CORS hides the response.
  // Keep bounded counts by session-scoped ID, never the early raw headers.
  private countExtraInfo(id: string, key: "requestExtraInfoCount" | "responseExtraInfoCount"): MutableRequest | undefined {
    const entry = this.requestsByCdpId.get(id);
    if (entry) {
      entry[key]++;
      return entry;
    }
    if (!id || this.orderedRequests.length >= this.maxRequests) return;
    let early = this.earlyExtraInfo.get(id);
    if (!early) {
      if (this.earlyExtraInfo.size >= this.maxRequests) return;
      early = { requestExtraInfoCount: 0, responseExtraInfoCount: 0 };
      this.earlyExtraInfo.set(id, early);
    }
    early[key]++;
  }

  private onRequestExtraInfo(params: Record<string, unknown>): void {
    const entry = this.countExtraInfo(String(params.requestId ?? ""), "requestExtraInfoCount");
    if (!entry) return;
    const headers = normalizeHeaderMap(params.headers);
    // Redirects reuse a CDP request ID. ExtraInfo may arrive after the next
    // hop. Never use an unpaired header to prove GPC at the final destination.
    if (!entry.redirectChain.length && !entry.lastRedirectedHop) {
      entry.requestHeaders = {
        ...entry.requestHeaders,
        ...extractAllowlistedRequestHeaders(headers)
      };
    }
    if (headers["content-type"] && !entry.rawContentType) entry.rawContentType = headers["content-type"];
    if (headers["content-encoding"] && !entry.rawContentEncoding) entry.rawContentEncoding = headers["content-encoding"];
  }

  private onResponseReceived(params: Record<string, unknown>): void {
    const entry = this.requestsByCdpId.get(String(params.requestId ?? ""));
    if (!entry) return;
    const resp = params.response as Record<string, unknown> | undefined;
    if (!resp) return;
    if (typeof resp.status === "number") {
      entry.status = resp.status;
      entry.completed = true;
      entry.blockedByRoute = false;
      entry.preconnectionFailed = false;
    }
    if (typeof resp.protocol === "string") entry.protocol = resp.protocol;
    if (resp.fromServiceWorker === true) {
      entry.fromServiceWorker = true;
      let bestSw: ServiceWorkerRecordV3 | null = null;
      for (const sw of this.serviceWorkers.values()) {
        if (entry.rawUrl.startsWith(sw.scope)) {
          if (!bestSw || sw.scope.length > bestSw.scope.length) bestSw = sw;
        }
      }
      if (bestSw) bestSw.interceptedRequests += 1;
    }
    const headers = normalizeHeaderMap(resp.headers);
    entry.responseHeaders = {
      ...entry.responseHeaders,
      ...extractAllowlistedResponseHeaders(headers)
    };
  }

  private onResponseExtraInfo(params: Record<string, unknown>): void {
    const entry = this.countExtraInfo(String(params.requestId ?? ""), "responseExtraInfoCount");
    if (!entry) return;
    const headers = normalizeHeaderMap(params.headers);
    const merged = extractAllowlistedResponseHeaders(headers);
    if (typeof headers["set-cookie"] === "string" && headers["set-cookie"].length > 0) {
      const count = headers["set-cookie"].split("\n").filter((l) => l.trim().length > 0).length;
      merged.setCookieCount = Math.max(merged.setCookieCount ?? 0, count);
    }
    entry.responseHeaders = { ...entry.responseHeaders, ...merged };
  }

  private onLoadingFinished(params: Record<string, unknown>): void {
    const entry = this.requestsByCdpId.get(String(params.requestId ?? ""));
    if (!entry) return;
    entry.completed = true;
    entry.preconnectionFailed = false;
    if (typeof params.encodedDataLength === "number" && Number.isFinite(params.encodedDataLength)) {
      entry.encodedBytes = Math.max(0, Math.round(params.encodedDataLength));
    }
    if (typeof params.timestamp === "number" && entry.cdpTimestamp > 0) {
      entry.durationMs = Math.max(0, Math.round((params.timestamp - entry.cdpTimestamp) * 1000));
    }
  }

  private onLoadingFailed(params: Record<string, unknown>): void {
    // Do NOT blindly attribute CORS/CSP/ORB network failures to Brave Shields;
    // only mark Shields blocks when explicitly aborted by our Shields route handler.
    const id = String(params.requestId ?? "");
    const entry = this.requestsByCdpId.get(id);
    if (!entry) return;
    const errorText = typeof params.errorText === "string" ? params.errorText.trim() : "";
    const blockedReason = typeof params.blockedReason === "string" ? params.blockedReason.trim().toLowerCase() : "";
    if (errorText) entry.failedReason = errorText;
    else if (blockedReason) entry.failedReason = `blocked:${blockedReason}`;
    if (entry.completed || entry.status !== null) return;

    if (this.shieldsMode !== "off" && !entry.blockedByRoute) {
      let idx = this.pendingRouteBlocks.findIndex(
        (pending) => pending.url === entry.rawUrl && (!pending.method || pending.method === entry.method)
      );
      if (idx < 0) {
        idx = this.pendingRouteBlocks.findIndex((pending) => pending.url === entry.rawUrl && !pending.method);
      }
      if (idx >= 0) {
        this.pendingRouteBlocks.splice(idx, 1);
        entry.blockedByRoute = true;
        entry.preconnectionFailed = false;
        return;
      }
    }

    const cors = params.corsErrorStatus as { corsError?: string } | undefined;
    if (!entry.blockedByRoute && isConfirmedPreconnectionFailureV3(errorText, blockedReason, cors?.corsError)) {
      if (entry.redirectChain.length === 0) {
        entry.preconnectionFailed = true;
      } else if (entry.lastRedirectedHop) {
        // The earlier redirect hop(s) already reached their server(s), while
        // the next hop was blocked before connecting. Roll back to the last
        // contacted hop so the never-reached final URL is not attributed as
        // contacted or leaked to, while preserving the earlier hop(s).
        const prev = entry.lastRedirectedHop;
        if (entry.redirectChain[entry.redirectChain.length - 1] === prev.rawUrl) {
          entry.redirectChain.pop();
        }
        entry.rawUrl = prev.rawUrl;
        entry.domain = prev.domain;
        entry.registrableDomain = prev.registrableDomain;
        entry.thirdParty = prev.thirdParty;
        entry.method = prev.method;
        entry.status = prev.status;
        entry.protocol = prev.protocol;
        entry.requestHeaders = prev.requestHeaders;
        entry.responseHeaders = prev.responseHeaders;
        entry.completed = true;
        entry.rawPostData = null;
        entry.incompleteBody = false;
        entry.rawContentType = null;
        entry.rawContentEncoding = null;
        entry.rolledBackKeystrokeHop = prev.recordedKeystrokeHop;
        entry.rolledBackBeaconHop = prev.recordedBeaconHop;
      }
    }
  }

  private onWebSocketCreated(params: Record<string, unknown>): void {
    if (this.websocketsById.size >= MAX_V3_WEBSOCKETS) {
      this.omittedWebSockets += 1;
      return;
    }
    const id = String(params.requestId ?? "");
    const rawUrl = typeof params.url === "string" ? params.url : "";
    const host = safeHostname(rawUrl);
    if (!id || !host) return;
    const reg = partyKey(host).toLowerCase();
    this.websocketsById.set(id, {
      id: this.nextWsSeq++,
      phase: this.currentPhase,
      rawUrl,
      domain: host,
      registrableDomain: reg,
      thirdParty: reg !== this.firstPartyReg,
      framesSent: 0,
      framesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
      startedAtMs: Math.max(0, Date.now() - this.startedAtEpochMs),
      closedAtMs: null
    });
  }

  private onWebSocketFrame(params: Record<string, unknown>, dir: "sent" | "received"): void {
    const id = String(params.requestId ?? "");
    const ws = this.websocketsById.get(id);
    if (!ws) return;
    const resp = params.response as Record<string, unknown> | undefined;
    const payload = typeof resp?.payloadData === "string" ? resp.payloadData : "";
    const bytes = measureWebSocketPayloadBytes(payload, resp?.opcode);
    if (dir === "sent") {
      ws.framesSent += 1;
      ws.bytesSent += bytes;
      if (this.currentPhase === "active-input") {
        const missing = typeof resp?.payloadData !== "string";
        if (payload || missing) {
          if (this.wsActiveInputKeystrokeCandidates.length < 200) {
            this.wsActiveInputKeystrokeCandidates.push({
              domain: ws.domain,
              registrableDomain: ws.registrableDomain,
              thirdParty: ws.thirdParty,
              url: ws.rawUrl,
              body: payload.slice(0, MAX_TRANSIENT_BODY_CHARS),
              incompleteBody: missing || payload.length > MAX_TRANSIENT_BODY_CHARS,
              isWebSocketFrame: true,
              isCdpBinaryFrame: resp?.opcode === 2,
              phase: this.currentPhase
            });
          } else {
            this.omittedActiveInputWsFrames += 1;
          }
        }
      } else if (payload && this.wsKeystrokeCandidates.length < 200) {
        this.wsKeystrokeCandidates.push({
          domain: ws.domain,
          registrableDomain: ws.registrableDomain,
          thirdParty: ws.thirdParty,
          url: ws.rawUrl,
          body: payload.slice(0, MAX_TRANSIENT_BODY_CHARS),
          isWebSocketFrame: true,
          isCdpBinaryFrame: resp?.opcode === 2,
          phase: this.currentPhase
        });
      }
    } else {
      ws.framesReceived += 1;
      ws.bytesReceived += bytes;
    }
  }

  /**
   * True when a page-level request is still unresolved at scan end while a
   * Service Worker is active and Chromium never emitted a wire-dispatch signal
   * (`Network.requestWillBeSentExtraInfo`, non-SW `responseReceived`, or
   * redirect hop). Such a request may be held locally by the Service Worker
   * and must not be reported as a confirmed network contact or typing recipient;
   * any request the Service Worker actually forwards upstream is captured on
   * the Service Worker's own target (`fromPageTarget: false`).
   */
  private isUnconfirmedServiceWorkerInterception(entry: MutableRequest): boolean {
    if (entry.fromServiceWorker) return true;
    // Explicitly Shields-blocked requests were aborted before wire dispatch by
    // our route handler and must remain in the network log marked `blocked`
    // (while staying excluded from beacons, typing leaks, and confirmed contacts).
    if (this.shieldsMode !== "off" && entry.blockedByRoute) return false;
    if (!entry.fromPageTarget) return false;
    if (hasDispatchEvidence(entry)) return false;
    if (entry.redirectChain.length > 0) return false;
    return this.getObservedServiceWorkerCount() > 0;
  }

  /**
   * Read all network evidence in one synchronous turn. CDP stays attached for
   * document changes, but a redirect, dispatch signal or frame arriving during
   * fingerprint readout or DNS must not change just one part of this visit.
   * Payloads are transient inputs to the probes, never part of the report.
   */
  snapshotNetworkEvidence(sourcePageUrl: string, includeTyping: boolean) {
    return {
      network: this.buildNetworkRequests(sourcePageUrl),
      omittedRequests: this.getOmittedRequestCount(),
      beaconInputs: this.buildBeaconInputs(),
      incompleteBeaconPayload: this.hasIncompleteBeaconPayload(),
      websockets: this.buildWebSockets(),
      omittedWs: this.getOmittedWebSocketCount(),
      serviceWorkers: this.buildServiceWorkers(),
      dedicatedWorkersObserved: this.getObservedDedicatedWorkerCount(),
      sharedWorkersObserved: this.getObservedSharedWorkerCount(),
      serviceWorkersObserved: this.getObservedServiceWorkerCount(),
      cacheDisableFailed: this.getCacheDisableFailed(),
      keystrokeCandidates: includeTyping ? this.buildKeystrokeCandidates() : [],
      omittedActiveInputWs: this.getOmittedActiveInputWsFrameCount(),
      omittedRedirectHops: this.getOmittedRedirectKeystrokeHopCount()
    };
  }

  /** Produce finalized NetworkRequestV3[] with Shields BlockerResult + Entity attribution. */
  buildNetworkRequests(sourcePageUrl: string): NetworkRequestV3[] {
    return this.orderedRequests
      .filter((entry) => !entry.preconnectionFailed && (entry.fromServiceWorker || !this.isUnconfirmedServiceWorkerInterception(entry)))
      .map((entry) => {
      const subFrame = Boolean(this.mainFrameId && entry.initiator?.frameId && entry.initiator.frameId !== this.mainFrameId);
      const adblockType = mapRequestType(entry.resourceType, { subFrame });
      const shieldsResult = checkAdblockDetailed(
        this.adblockEngine,
        entry.rawUrl,
        sourcePageUrl,
        adblockType,
        entry.method
      );
      const blocked = Boolean(this.shieldsMode !== "off" && entry.blockedByRoute);
      const entity = attributeDomainV3(entry.domain, {
        shieldsMatched: shieldsResult.shouldBlockAggressive,
        registrableDomain: entry.registrableDomain
      });

      return {
        id: entry.id,
        phase: entry.phase,
        url: entry.rawUrl,
        domain: entry.domain,
        registrableDomain: entry.registrableDomain,
        method: entry.method,
        resourceType: entry.resourceType,
        status: entry.status,
        thirdParty: entry.thirdParty,
        protocol: entry.protocol,
        encodedBytes: entry.encodedBytes,
        startedAtMs: entry.startedAtMs,
        durationMs: entry.durationMs,
        redirectChain: [...entry.redirectChain],
        responseHeaders: { ...entry.responseHeaders },
        requestHeaders: { ...entry.requestHeaders },
        entity,
        shields: {
          matched: shieldsResult.matched,
          shouldBlockStandard: shieldsResult.shouldBlockStandard,
          shouldBlockAggressive: shieldsResult.shouldBlockAggressive,
          blocked,
          rule: shieldsResult.filter,
          list: shortFilterListName(shieldsResult.filterList),
          exception: shieldsResult.exception,
          redirect: shieldsResult.redirect,
          rewrittenUrl: shieldsResult.rewrittenUrl,
          important: shieldsResult.important
        },
        initiator: entry.initiator && structuredClone(entry.initiator),
        ...(entry.fromServiceWorker ? { fromServiceWorker: true } : {})
      };
    });
  }

  /** Separate record of requests that failed before connecting (e.g. DNS failure) and were excluded from contacts. */
  buildAttemptedFailedRequests(): AttemptedFailedRequestV3[] {
    return this.orderedRequests
      .filter((entry) => entry.preconnectionFailed)
      .map((entry) => ({
        id: entry.id,
        phase: entry.phase,
        url: entry.rawUrl,
        domain: entry.domain,
        registrableDomain: entry.registrableDomain,
        method: entry.method,
        resourceType: entry.resourceType,
        thirdParty: entry.thirdParty,
        errorText: entry.failedReason ?? "net::ERR_FAILED"
      }));
  }

  private canInspectPayload(entry: MutableRequest): boolean {
    return !entry.preconnectionFailed && !this.isUnconfirmedServiceWorkerInterception(entry) &&
      !(this.shieldsMode !== "off" && entry.blockedByRoute);
  }

  buildBeaconInputs(): BeaconInputV3[] {
    const finalInputs: BeaconInputV3[] = this.orderedRequests
      .filter((entry) => this.canInspectPayload(entry) && !entry.rolledBackBeaconHop)
      .map((entry) => ({
        url: entry.rawUrl,
        method: entry.method,
        postData: entry.rawPostData,
        incompleteBody: entry.incompleteBody,
        contentType: entry.rawContentType,
        thirdParty: entry.thirdParty,
        phase: entry.phase,
        startedAtMs: entry.startedAtMs
      }));
    return [...finalInputs, ...this.redirectHopBeaconInputs.map(hop => ({ ...hop }))];
  }

  buildKeystrokeCandidates(): KeystrokePayloadCandidateV3[] {
    const httpCandidates: KeystrokePayloadCandidateV3[] = this.orderedRequests
      .filter((entry) => this.canInspectPayload(entry) && !entry.rolledBackKeystrokeHop)
      .map((entry) => ({
        domain: entry.domain,
        registrableDomain: entry.registrableDomain,
        thirdParty: entry.thirdParty,
        url: entry.rawUrl,
        body: entry.rawPostData,
        dispatchUnconfirmed: !hasDispatchEvidence(entry),
        incompleteBody: entry.incompleteBody,
        contentEncoding: entry.rawContentEncoding,
        resourceType: entry.resourceType,
        isWebSocketFrame: false,
        phase: entry.phase
      }));
    return [
      ...httpCandidates,
      ...this.redirectHopKeystrokeCandidates.map(hop => ({ ...hop })),
      ...this.wsKeystrokeCandidates.map(frame => ({ ...frame })),
      ...this.wsActiveInputKeystrokeCandidates.map(frame => ({ ...frame }))
    ];
  }

  buildWebSockets(): WebSocketRecordV3[] {
    return [...this.websocketsById.values()].map((ws) => ({
      id: ws.id,
      phase: ws.phase,
      url: ws.rawUrl,
      domain: ws.domain,
      registrableDomain: ws.registrableDomain,
      thirdParty: ws.thirdParty,
      framesSent: ws.framesSent,
      framesReceived: ws.framesReceived,
      bytesSent: ws.bytesSent,
      bytesReceived: ws.bytesReceived,
      entity: attributeDomainV3(ws.domain, { registrableDomain: ws.registrableDomain }),
      startedAtMs: ws.startedAtMs,
      closedAtMs: ws.closedAtMs
    }));
  }

  buildServiceWorkers(): ServiceWorkerRecordV3[] {
    return [...this.serviceWorkers.values()].map(worker => ({ ...worker }))
      .sort((a, b) => a.scriptUrl.localeCompare(b.scriptUrl));
  }

  /**
   * Collect cookies (via CDP `Storage.getCookies` for exact TTL + CHIPS `partitionKey`),
   * multi-origin storage (`localStorage`, `sessionStorage`, `indexedDB`, `cacheStorage`),
   * and main/iframe/worker fingerprint telemetry snapshots.
   */
  async collectStorageCookiesAndTelemetry(signal?: AbortSignal): Promise<CollectedStorageAndCookiesV3> {
    const fingerprintEvents: RawFingerprintEventV3[] = [...this.workerTelemetry];
    let droppedFingerprintEvents = 0;
    const storage: StorageRecordV3[] = [];
    let omittedStorage = 0;
    const frameOrigins = new Set<string>();
    const seenStorageKeys = new Set<string>();
    const seenOmissionPartitions = new Set<string>();
    const storageCoverage: StorageReadCoverageV3 = {
      localStorage: { attempted: 0, succeeded: 0, failed: 0 },
      sessionStorage: { attempted: 0, succeeded: 0, failed: 0 },
      indexedDB: { attempted: 0, succeeded: 0, failed: 0 },
      cacheStorage: { attempted: 0, succeeded: 0, failed: 0 }
    };

    const pushStorage = (rec: StorageRecordV3, partitionKey: string) => {
      const dedupKey = `${partitionKey}|${rec.area}|${rec.keyOrStore}`;
      if (seenStorageKeys.has(dedupKey)) return;
      seenStorageKeys.add(dedupKey);
      if (storage.length >= MAX_V3_STORAGE) {
        omittedStorage += 1;
        return;
      }
      storage.push(rec);
    };

    const resolveFramePartitionKey = (frame: ReturnType<Page["frames"]>[number], origin: string): string => {
      let hasCrossSiteAncestor = false;
      try {
        let parent = typeof frame.parentFrame === "function" ? frame.parentFrame() : null;
        while (parent) {
          const pHost = safeHostname(parent.url());
          if (pHost && partyKey(pHost).toLowerCase() !== this.firstPartyReg) {
            hasCrossSiteAncestor = true;
            break;
          }
          parent = typeof parent.parentFrame === "function" ? parent.parentFrame() : null;
        }
      } catch {
        // Detached parent frame
      }
      return `${origin}|${hasCrossSiteAncestor ? "cross-site-ancestor" : "same-site"}`;
    };

    // 1. Read frame telemetry + localStorage/sessionStorage across main frame + accessible iframes
    const frames = signal?.aborted ? [] : this.page.frames();
    for (let frameIdx = 0; frameIdx < frames.length; frameIdx += 1) {
      if (signal?.aborted) break;
      const frame = frames[frameIdx];
      const frameUrl = frame.url();
      if (!frameUrl.startsWith("http://") && !frameUrl.startsWith("https://")) continue;
      let origin: string;
      let host: string;
      try {
        const parsed = new URL(frameUrl);
        origin = parsed.origin;
        host = parsed.hostname.toLowerCase();
        frameOrigins.add(origin);
      } catch {
        continue;
      }
      const reg = partyKey(host).toLowerCase();
      const thirdParty = reg !== this.firstPartyReg;
      const entity = attributeDomainV3(host, { registrableDomain: reg });
      const partitionKey = resolveFramePartitionKey(frame, origin);

      storageCoverage.localStorage.attempted += 1;
      storageCoverage.sessionStorage.attempted += 1;
      try {
        const snapshot = await raceTimeout(
          frame.evaluate(
            (key: string) => {
              const fp = (globalThis as Record<string, unknown>)[key] as RawFingerprintSnapshotV3 | undefined;
              // Measure the UTF-8 representation inside the frame. Only the
              // length crosses the boundary, never the stored value.
              const encoder = new TextEncoder();
              const local: { key: string; bytes: number }[] = [];
              const session: { key: string; bytes: number }[] = [];
              let localOmitted = 0;
              let sessionOmitted = 0;
              let localOk = false;
              let sessionOk = false;
              try {
                const totalLocal = window.localStorage.length;
                const localLimit = Math.min(totalLocal, 200);
                for (let i = 0; i < localLimit; i++) {
                  const k = window.localStorage.key(i);
                  if (k !== null) {
                    const v = window.localStorage.getItem(k);
                    if (v === null) throw new Error("Storage changed during enumeration");
                    local.push({ key: k, bytes: encoder.encode(v).byteLength });
                  }
                }
                if (totalLocal > 200) localOmitted = totalLocal - 200;
                localOk = true;
              } catch {}
              try {
                const totalSession = window.sessionStorage.length;
                const sessionLimit = Math.min(totalSession, 200);
                for (let i = 0; i < sessionLimit; i++) {
                  const k = window.sessionStorage.key(i);
                  if (k !== null) {
                    const v = window.sessionStorage.getItem(k);
                    if (v === null) throw new Error("Storage changed during enumeration");
                    session.push({ key: k, bytes: encoder.encode(v).byteLength });
                  }
                }
                if (totalSession > 200) sessionOmitted = totalSession - 200;
                sessionOk = true;
              } catch {}
              return {
                fp: fp ?? { events: [], droppedEvents: 0 },
                local,
                session,
                localOmitted,
                sessionOmitted,
                localOk,
                sessionOk
              };
            },
            FINGERPRINT_V3_GLOBAL_KEY
          ),
          FRAME_EVAL_TIMEOUT_MS,
          null,
          signal
        );
        if (!snapshot) {
          storageCoverage.localStorage.failed += 1;
          storageCoverage.sessionStorage.failed += 1;
          continue;
        }
        if (snapshot.localOk) storageCoverage.localStorage.succeeded += 1;
        else storageCoverage.localStorage.failed += 1;
        if (snapshot.sessionOk) storageCoverage.sessionStorage.succeeded += 1;
        else storageCoverage.sessionStorage.failed += 1;

        for (const ev of snapshot.fp.events) {
          if (ev.detail && ev.detail.cid !== undefined && ev.detail.ctx === undefined) {
            fingerprintEvents.push({ ...ev, detail: { ...ev.detail, ctx: `frame:${frameIdx}` } });
          } else {
            fingerprintEvents.push(ev);
          }
        }
        droppedFingerprintEvents += snapshot.fp.droppedEvents;
        for (const item of snapshot.local) {
          pushStorage(
            {
              origin,
              domain: host,
              thirdParty,
              area: "localStorage",
              keyOrStore: item.key,
              valueBytes: item.bytes,
              phase: this.firstSeenStoragePhase.get(`${origin}|localStorage|${item.key}`) ?? this.currentPhase,
              entity
            },
            partitionKey
          );
        }
        if (typeof snapshot.localOmitted === "number" && snapshot.localOmitted > 0) {
          const omitKey = `${partitionKey}|localStorage`;
          if (!seenOmissionPartitions.has(omitKey)) {
            seenOmissionPartitions.add(omitKey);
            omittedStorage += snapshot.localOmitted;
          }
        }
        for (const item of snapshot.session) {
          pushStorage(
            {
              origin,
              domain: host,
              thirdParty,
              area: "sessionStorage",
              keyOrStore: item.key,
              valueBytes: item.bytes,
              phase: this.firstSeenStoragePhase.get(`${origin}|sessionStorage|${item.key}`) ?? this.currentPhase,
              entity
            },
            partitionKey
          );
        }
        if (typeof snapshot.sessionOmitted === "number" && snapshot.sessionOmitted > 0) {
          const omitKey = `${partitionKey}|sessionStorage`;
          if (!seenOmissionPartitions.has(omitKey)) {
            seenOmissionPartitions.add(omitKey);
            omittedStorage += snapshot.sessionOmitted;
          }
        }
      } catch {
        // Cross-origin frame detached or navigation in progress
        storageCoverage.localStorage.failed += 1;
        storageCoverage.sessionStorage.failed += 1;
      }
    }

    // 1b. Read dedicated worker & service worker fingerprint telemetry via Playwright's worker API
    const allWorkers = signal?.aborted ? [] : [...this.page.workers(), ...this.context.serviceWorkers()];
    for (let workerIdx = 0; workerIdx < allWorkers.length; workerIdx += 1) {
      if (signal?.aborted) break;
      const worker = allWorkers[workerIdx];
      try {
        const wSnap = await raceTimeout(
          worker.evaluate(
            (key: string) => (globalThis as Record<string, unknown>)[key] as RawFingerprintSnapshotV3 | undefined,
            FINGERPRINT_V3_GLOBAL_KEY
          ),
          2_000,
          undefined,
          signal
        );
        if (wSnap?.events?.length) {
          for (const ev of wSnap.events) {
            if (ev.detail && ev.detail.cid !== undefined && ev.detail.ctx === undefined) {
              fingerprintEvents.push({ ...ev, detail: { ...ev.detail, ctx: `worker:${workerIdx}` } });
            } else {
              fingerprintEvents.push(ev);
            }
          }
          droppedFingerprintEvents += wSnap.droppedEvents ?? 0;
        }
      } catch {}
    }

    // 2. Collect IndexedDB + CacheStorage names via CDP across all observed frame origins
    if (this.cdp) {
      for (const origin of frameOrigins) {
        if (signal?.aborted) break;
        const host = safeHostname(origin);
        if (!host) continue;
        const reg = partyKey(host).toLowerCase();
        const thirdParty = reg !== this.firstPartyReg;
        const entity = attributeDomainV3(host, { registrableDomain: reg });

        storageCoverage.indexedDB.attempted += 1;
        try {
          const idb = await raceTimeout(
            this.cdp.send("IndexedDB.requestDatabaseNames", { securityOrigin: origin }) as Promise<{
              databaseNames?: string[];
            }>,
            2_500,
            null,
            signal
          );
          if (!idb) {
            storageCoverage.indexedDB.failed += 1;
          } else {
            storageCoverage.indexedDB.succeeded += 1;
            const dbNames = idb.databaseNames ?? [];
            if (dbNames.length > 50) {
              omittedStorage += dbNames.length - 50;
            }
            for (const dbName of dbNames.slice(0, 50)) {
              pushStorage(
                {
                  origin,
                  domain: host,
                  thirdParty,
                  area: "indexedDB",
                  keyOrStore: dbName,
                  valueBytes: null,
                  phase: this.currentPhase,
                  entity
                },
                origin
              );
            }
          }
        } catch {
          // IndexedDB query unsupported or origin closed
          storageCoverage.indexedDB.failed += 1;
        }

        if (signal?.aborted) break;
        storageCoverage.cacheStorage.attempted += 1;
        try {
          const caches = await raceTimeout(
            this.cdp.send("CacheStorage.requestCacheNames", { securityOrigin: origin }) as Promise<{
              caches?: { cacheName?: string }[];
            }>,
            2_500,
            null,
            signal
          );
          if (!caches) {
            storageCoverage.cacheStorage.failed += 1;
          } else {
            storageCoverage.cacheStorage.succeeded += 1;
            const cacheNames = (caches.caches ?? [])
              .map((c) => c.cacheName)
              .filter((name): name is string => typeof name === "string" && name.length > 0);
            if (cacheNames.length > 50) {
              omittedStorage += cacheNames.length - 50;
            }
            for (const cacheName of cacheNames.slice(0, 50)) {
              pushStorage(
                {
                  origin,
                  domain: host,
                  thirdParty,
                  area: "cacheStorage",
                  keyOrStore: cacheName,
                  valueBytes: null,
                  phase: this.currentPhase,
                  entity
                },
                origin
              );
            }
          }
        } catch {
          // CacheStorage query unsupported
          storageCoverage.cacheStorage.failed += 1;
        }
      }
    } else if (frameOrigins.size > 0) {
      // Without a DevTools session, IndexedDB and CacheStorage were never read.
      storageCoverage.indexedDB.attempted += frameOrigins.size;
      storageCoverage.indexedDB.failed += frameOrigins.size;
      storageCoverage.cacheStorage.attempted += frameOrigins.size;
      storageCoverage.cacheStorage.failed += frameOrigins.size;
    }

    // 3. Collect cookies with TTL & CHIPS partitionKey via CDP `Storage.getCookies` (fallback to context.cookies)
    const nowSec = Date.now() / 1000;
    const rawCmpCookies: RawCmpCookieV3[] = [];
    const cookies: CookieRecordV3[] = [];

    // Ask the browser which CMP cookies apply to the page URL itself, as the
    // older scanner does: host, path, secure and host-only scoping stay the
    // engine's decision. A failed read leaves every CMP cookie inapplicable.
    let cmpCookiePageHostname: string | null = null;
    const applicableCmpCookieKeys = new Set<string>();
    try {
      signal?.throwIfAborted();
      const pageUrl = new URL(this.page.url());
      if (pageUrl.protocol === "http:" || pageUrl.protocol === "https:") {
        const applicable = await waitForScanOperationV3(this.context.cookies(pageUrl.toString()), signal);
        for (const c of applicable) {
          if (CMP_COOKIE_NAMES_V3.has(c.name)) applicableCmpCookieKeys.add(`${c.name}|${c.domain}|${c.path}`);
        }
        cmpCookiePageHostname = pageUrl.hostname;
      }
    } catch {
      cmpCookiePageHostname = null;
      applicableCmpCookieKeys.clear();
    }

    let cdpCookies: Array<Record<string, unknown>> = [];
    let cdpReadOk = false;
    let fallbackReadOk = false;
    if (this.cdp && !signal?.aborted) {
      try {
        const res = (await waitForScanOperationV3(this.cdp.send("Storage.getCookies"), signal)) as unknown as {
          cookies?: Array<Record<string, unknown>>;
        };
        if (res && Array.isArray(res.cookies)) {
          cdpCookies = res.cookies;
          cdpReadOk = true;
        }
      } catch {
        cdpCookies = [];
      }
    }
    if (!signal?.aborted && (!cdpReadOk || cdpCookies.length === 0)) {
      try {
        const fallback = await waitForScanOperationV3(this.context.cookies(), signal);
        fallbackReadOk = true;
        if (fallback.length > 0 || !cdpReadOk) {
          cdpCookies = fallback.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            expires: c.expires,
            httpOnly: c.httpOnly,
            secure: c.secure,
            sameSite: c.sameSite,
            session: c.expires <= 0
          }));
        }
      } catch {
        if (!cdpReadOk) cdpCookies = [];
      }
    }
    const cookieReadSucceeded = cdpReadOk || fallbackReadOk;

    // Consent-platform cookies are read from the whole jar, not from the
    // stored slice below: the cap bounds what a report keeps, and a consent
    // cookie past it would leave the consent check without its evidence.
    // The same cap still bounds how many of them are held.
    for (const raw of cdpCookies) {
      if (rawCmpCookies.length >= MAX_V3_COOKIES) break;
      const name = String(raw.name ?? "");
      const domain = String(raw.domain ?? "").replace(/^\./, "").toLowerCase();
      if (!name || !domain) continue;
      if (CMP_COOKIE_NAMES_V3.has(name) && typeof raw.value === "string") {
        const rawDomain = String(raw.domain ?? "");
        const rawPath = typeof raw.path === "string" ? raw.path : "/";
        rawCmpCookies.push({
          name,
          value: raw.value,
          domain: rawDomain,
          path: rawPath,
          appliesToPage: applicableCmpCookieKeys.has(`${name}|${rawDomain}|${rawPath}`)
        });
      }
    }

    const omittedCookies = Math.max(0, cdpCookies.length - MAX_V3_COOKIES);
    for (const raw of cdpCookies.slice(0, MAX_V3_COOKIES)) {
      const name = String(raw.name ?? "");
      const domain = String(raw.domain ?? "").replace(/^\./, "").toLowerCase();
      if (!name || !domain) continue;
      const reg = partyKey(domain).toLowerCase();
      const thirdParty = reg !== this.firstPartyReg;
      const expires = typeof raw.expires === "number" ? raw.expires : -1;
      const isSession = raw.session === true || expires <= 0;
      const ttlDays = isSession ? null : Math.max(0, Math.round(((expires - nowSec) / 86_400) * 10) / 10);
      const rawPartition = raw.partitionKey;
      const partitionKey =
        typeof rawPartition === "string"
          ? rawPartition
          : rawPartition && typeof rawPartition === "object" && typeof (rawPartition as Record<string, unknown>).topLevelSite === "string"
            ? String((rawPartition as Record<string, unknown>).topLevelSite)
            : null;
      const httpOnly = Boolean(raw.httpOnly);
      // A setter call can fail, delete a cookie or target another domain,
      // path or partition. Only HttpOnly rules out a script setter here.
      const setVia: CookieRecordV3["setVia"] = httpOnly ? "http" : "unknown";

      const cookiePath = typeof raw.path === "string" ? raw.path : "/";
      cookies.push({
        name,
        domain,
        registrableDomain: reg,
        path: cookiePath,
        sameSite:
          typeof raw.sameSite === "string" && raw.sameSite.trim().length > 0 ? raw.sameSite.trim() : "Unspecified",
        secure: Boolean(raw.secure),
        httpOnly,
        session: isSession,
        thirdParty,
        ttlDays,
        partitionKey,
        setVia,
        phase: this.firstSeenCookiePhase.get(`${domain}|${cookiePath}|${name}`) ?? this.currentPhase,
        entity: attributeDomainV3(domain, { registrableDomain: reg })
      });
    }

    return {
      cookies,
      cookieReadSucceeded,
      rawCmpCookies,
      cmpCookiePageHostname,
      storage,
      storageCoverage,
      fingerprintEvents,
      droppedFingerprintEvents,
      omittedCookies,
      omittedStorage
    };
  }
}

async function raceTimeout<T>(promise: Promise<T>, ms: number, fallback: T, signal?: AbortSignal): Promise<T> {
  const timeout = Promise.withResolvers<T>();
  const timer = setTimeout(() => timeout.resolve(fallback), ms);
  try {
    return await waitForScanOperationV3(Promise.race([promise, timeout.promise]), signal);
  } finally {
    clearTimeout(timer);
  }
}

// --- Pure helper utilities --------------------------------------------------

function measureWebSocketPayloadBytes(payload: string, opcode: unknown): number {
  if (!payload) return 0;
  if (opcode === 2) {
    // CDP delivers binary WebSocket frames (opcode 2) base64-encoded.
    const stripped = payload.replace(/\s+/g, "");
    const padding = stripped.endsWith("==") ? 2 : stripped.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((stripped.length * 3) / 4) - padding);
  }
  return Buffer.byteLength(payload, "utf8");
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeHeaderMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k.toLowerCase()] = v;
  }
  return out;
}

function extractAllowlistedRequestHeaders(headers: Record<string, string>): AllowlistedRequestHeadersV3 {
  const out: AllowlistedRequestHeadersV3 = {};
  if (headers["sec-gpc"]) out.secGpc = headers["sec-gpc"].slice(0, 16);
  if (headers["dnt"]) out.dnt = headers["dnt"].slice(0, 16);
  if (headers["origin"]) out.origin = headers["origin"].slice(0, 256);
  if (headers["referer"]) {
    try {
      out.refererOrigin = new URL(headers["referer"]).origin;
    } catch {}
  }
  if (headers["sec-fetch-site"]) out.secFetchSite = headers["sec-fetch-site"].slice(0, 32);
  if (headers["sec-fetch-mode"]) out.secFetchMode = headers["sec-fetch-mode"].slice(0, 32);
  return out;
}

function extractAllowlistedResponseHeaders(headers: Record<string, string>): AllowlistedResponseHeadersV3 {
  const out: AllowlistedResponseHeadersV3 = {};
  if (headers["cache-control"]) out.cacheControl = headers["cache-control"].slice(0, 128);
  if (headers["etag"]) out.etagPresent = true;
  if (headers["access-control-allow-origin"]) {
    out.accessControlAllowOrigin = headers["access-control-allow-origin"].slice(0, 128);
  }
  if (headers["access-control-allow-credentials"]?.toLowerCase() === "true") {
    out.accessControlAllowCredentials = true;
  }
  if (headers["content-security-policy"]) out.contentSecurityPolicyPresent = true;
  if (headers["permissions-policy"] || headers["feature-policy"]) out.permissionsPolicyPresent = true;
  if (headers["strict-transport-security"]) out.strictTransportSecurityPresent = true;
  if (headers["referrer-policy"]) out.referrerPolicy = headers["referrer-policy"].slice(0, 64);
  if (headers["clear-site-data"]) out.clearSiteData = headers["clear-site-data"].slice(0, 128);
  return out;
}

function normalizeCdpResourceType(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "xhr") return "xhr";
  if (lower === "fetch") return "fetch";
  if (lower === "document") return "document";
  if (lower === "stylesheet") return "stylesheet";
  if (lower === "image") return "image";
  if (lower === "media") return "media";
  if (lower === "font") return "font";
  if (lower === "script") return "script";
  if (lower === "ping") return "ping";
  if (lower === "websocket") return "websocket";
  if (lower === "eventsource") return "eventsource";
  if (lower === "manifest") return "manifest";
  return "other";
}

function parseInitiator(raw: unknown, frameId?: string): RequestInitiatorV3 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawType = typeof rec.type === "string" ? rec.type.toLowerCase() : "other";
  const type: RequestInitiatorV3["type"] =
    rawType === "parser" || rawType === "script" || rawType === "preload" || rawType === "preflight"
      ? rawType
      : "other";

  const frames: CallStackFrameV3[] = [];
  let stack = rec.stack as Record<string, unknown> | undefined;
  let depth = 0;
  while (stack && depth < 4 && frames.length < 10) {
    const callFrames = Array.isArray(stack.callFrames) ? stack.callFrames : [];
    for (const f of callFrames) {
      if (frames.length >= 10) break;
      const frame = f as Record<string, unknown>;
      const url = typeof frame.url === "string" ? frame.url : "";
      if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) continue;
      const domain = safeHostname(url);
      if (!domain) continue;
      frames.push({
        url,
        domain,
        ...(typeof frame.lineNumber === "number" ? { line: frame.lineNumber + 1 } : {}),
        ...(typeof frame.columnNumber === "number" ? { column: frame.columnNumber + 1 } : {}),
        ...(typeof frame.functionName === "string" && frame.functionName ? { functionName: frame.functionName.slice(0, 64) } : {})
      });
    }
    stack = stack.parent as Record<string, unknown> | undefined;
    depth += 1;
  }

  const directUrl = typeof rec.url === "string" && rec.url.startsWith("http") ? rec.url : frames[0]?.url;
  const directDomain = directUrl ? safeHostname(directUrl) : frames[0]?.domain;

  return {
    type,
    ...(directUrl ? { scriptUrl: directUrl } : {}),
    ...(directDomain ? { scriptDomain: directDomain } : {}),
    ...(frames.length > 0 ? { callStack: frames } : {}),
    ...(frameId ? { frameId } : {})
  };
}

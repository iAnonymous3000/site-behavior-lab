import { createHash, randomUUID } from "node:crypto";
import type { CDPSession } from "playwright";
import type { DevtoolsChannel } from "../../devtools-worker-channel";
import { checkAdblockDetailed, mapRequestType, shortFilterListName } from "../../adblock-engine";
import { partyKey } from "../../domain-utils";
import { unansweredPlainHttpV3 } from "../typing-evidence";
import { minimalDocumentIssueV3 } from "../page-subject";
import { MAX_ACTIVE_TEXT_BYTES, MAX_CAPTURE_URL_CHARS, MAX_TRANSIENT_BODY_CHARS, publicRequestMethodV3, zeroContentLengthV3 } from "../capture-limits";
import { attributeDomainV3 } from "../entity-catalog";
import type { BeaconInputV3 } from "../probes/beacons";
import { largeTextMatchesV3, plainTextUploadV3, type KeystrokePayloadCandidateV3 } from "../probes/keystroke-probe";
import type {
  AllowlistedRequestHeadersV3,
  AllowlistedResponseHeadersV3,
  CallStackFrameV3,
  CaptureTimingV3,
  NetworkRequestV3,
  RequestInitiatorV3,
  ScanPhaseName,
  ShieldsModeV3,
  WebSocketRecordV3
} from "../schema";
import { redirectStatusV3, type RedirectHopV3 } from "../schema";
import { safeHostname } from "./cdp-read";
import type { CdpWorkersV3 } from "./cdp-workers";

export const MAX_V3_REQUESTS = 1_500;
export const MAX_V3_WEBSOCKETS = 64;
const MAX_TOTAL_POST_DATA_BYTES = 12 * 1024 * 1024;
/** Redirect hops kept with the hop that received them, for the typing test and beacons. */
const MAX_REDIRECT_HOP_CANDIDATES = 500;
const MAX_TOTAL_URL_CHARS = 8 * 1024 * 1024;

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


type RedirectedHopSnapshot = {
  rawUrl: string;
  domain: string;
  registrableDomain: string;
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
  /** The document which issued this request, transient and never exported. */
  sourceUrl?: string;
  subFrame: boolean;
  cdpRequestId: string;
  phase: ScanPhaseName;
  rawUrl: string;
  domain: string;
  registrableDomain: string;
  method: string;
  resourceType: string;
  status: number | null;
  completed: boolean;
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
  redirectHops: RedirectHopV3[];
  reusedForRedirect?: boolean;
  responseHeaders: AllowlistedResponseHeadersV3;
  requestHeaders: AllowlistedRequestHeadersV3;
  initiator: RequestInitiatorV3 | null;
  rawPostData: string | null;
  incompleteBody: boolean;
  rawContentType: string | null;
  rawContentEncoding: string | null;
  blockedByRoute: boolean;
  fromServiceWorker: boolean;
  cacheIndicated?: boolean;
  clientOrigin: string | null;
  requestExtraInfoCount: number;
  responseExtraInfoCount: number;
  extraResponseStatus?: number;
  priorExtraInfoPairs: number;
  bodyBytes?: number;
  bodyReadStarted?: boolean;
  wirePlainText?: boolean;
  largeTextMatches?: string[];
};

type CookieDecision = { names: string[]; blocked: number };
type EarlyExtraInfo = Pick<MutableRequest,
  "requestExtraInfoCount" | "responseExtraInfoCount" | "extraResponseStatus" | "requestHeaders" | "responseHeaders"
> & { cookies?: CookieDecision; bodyBytes?: number; wirePlainText?: boolean };

function httpOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const { origin, protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:" ? origin : null;
}

// Fetch uses the requesting document's controller for subresources.
// https://www.w3.org/TR/service-workers/#handle-fetch
// Never apply this test to navigations or worker-owned requests.
const documentSubresources = new Set(["Fetch", "XHR", "Script", "Image", "Stylesheet", "Font", "Media", "Ping", "EventSource"]);

// CORS can hide responseReceived even when the receiver answered. CDP
// reports the wire status in responseReceivedExtraInfo. Only use a single,
// unambiguous status and never move it between hops sharing a request ID.
function statusAtSnapshot(entry: MutableRequest): number | null {
  if (entry.status !== null) return entry.status;
  if (entry.redirectChain.length || entry.priorExtraInfoPairs || entry.lastRedirectedHop ||
      entry.responseExtraInfoCount !== 1 || entry.preconnectionFailed || entry.fromServiceWorker) return null;
  return entry.extraResponseStatus ?? null;
}

// Do not clear an incomplete flag as ExtraInfo arrives. A reused request
// id or another header event can still disqualify this evidence.
function confirmedEmptyPost(entry: MutableRequest): boolean {
  const status = statusAtSnapshot(entry);
  return entry.method === "POST" && entry.incompleteBody && entry.rawPostData === null &&
    entry.bodyBytes === 0 && entry.requestExtraInfoCount === 1 && !entry.reusedForRedirect &&
    !entry.cacheIndicated && !entry.fromServiceWorker && !entry.blockedByRoute && !entry.preconnectionFailed &&
    status !== null && status >= 100 && status <= 599;
}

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
  handshakeConfirmed?: true;
  framesSent: number;
  framesReceived: number;
  bytesSent: number;
  bytesReceived: number;
  startedAtMs: number;
  closedAtMs: number | null;
};

export type CdpNetworkOptionsV3 = {
  firstPartyHost: string;
  shieldsMode: ShieldsModeV3;
  adblockEngine: AdblockEngineArg;
  startedAtEpochMs: number;
  startedAtTick?: number;
  /** Populated immediately before a synthetic typing attempt. */
  activeCanaries?: readonly string[];
  /** Optional override for the per-arm request cap (defaults to MAX_V3_REQUESTS). */
  maxRequests?: number;
};

/** One ordered request log for page and worker events, including transient payloads. */
export class CdpNetworkV3 {
  private firstPartyReg: string;
  private readonly activeCanaries: readonly string[];
  private readonly shieldsMode: ShieldsModeV3;
  private readonly adblockEngine: AdblockEngineArg;
  private readonly startedAtEpochMs: number;
  private readonly startedAtTick?: number;
  private firstNavigationAgent?: CaptureTimingV3["navigationAgent"];
  private readonly maxRequests: number;
  private cdpClockOriginSec: number | null = null;
  private mainFrameId: string | null = null;
  private readonly documents = new Map<string, { loaderId: string; origin: string; url: string }>();
  private readonly parents = new Map<string, string>();
  private serviceObserved = false;
  private committedLoaderId: string | null = null;
  private readonly documentStatuses = new Map<string, number>();
  private nextRequestSeq = 1;
  private nextWsSeq = 1;
  private omittedRequests = 0;
  private readonly omittedRequestIds = new Set<string>();
  private omittedWebSockets = 0;
  private omittedActiveInputWsOpenings = 0;
  private omittedSocketTraffic = false;
  private omittedActiveInputWsFrames = 0;
  private omittedUntrackedActiveInputWsFrames = 0;
  private omittedRedirectKeystrokeHops = 0;
  private retainedPostDataBytes = 0;
  private pendingPostDataBytes = 0;
  private bodyReads = 0;
  private retainedUrlChars = 0;
  private incompleteRedirectBeacon = false;
  private readonly requestsByCdpId = new Map<string, MutableRequest>();
  private readonly earlyExtraInfo = new Map<string, EarlyExtraInfo>();
  private readonly orderedRequests: MutableRequest[] = [];
  // Temporary, bounded name index. No header line, value or unmatched
  // name survives the visit. Never join by URL or across redirect hops.
  private readonly cookieResponses = new Map<number, CookieDecision>();
  private cookieNameBudget = 1_500;
  private readonly pendingRouteBlocks = new Map<string, number>();
  private readonly localResponses = new Map<string, string>();
  private routeGap = false;
  private readonly websocketsById = new Map<string, MutableWebSocket>();
  private readonly wsKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly wsActiveInputKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly redirectHopKeystrokeCandidates: KeystrokePayloadCandidateV3[] = [];
  private readonly redirectHopBeaconInputs: BeaconInputV3[] = [];

  constructor(
    options: CdpNetworkOptionsV3,
    private readonly workers: Pick<CdpWorkersV3, "recordInterception" | "getObservedServiceWorkerCount">,
    private readonly phase: () => ScanPhaseName,
    private readonly signal: AbortSignal
  ) {
    this.firstPartyReg = partyKey(options.firstPartyHost.toLowerCase()).toLowerCase();
    this.activeCanaries = options.activeCanaries ?? [];
    this.shieldsMode = options.shieldsMode;
    this.adblockEngine = options.adblockEngine;
    this.startedAtEpochMs = options.startedAtEpochMs;
    this.startedAtTick = options.startedAtTick;
    this.maxRequests =
      typeof options.maxRequests === "number" && Number.isFinite(options.maxRequests) && options.maxRequests >= 1
        ? Math.floor(options.maxRequests)
        : MAX_V3_REQUESTS;
  }

  getFirstPartyReg(): string {
    return this.firstPartyReg;
  }

  /** Recompute first-party classification when initial navigation redirects to a new domain. */
  updateFirstPartyHost(newHost: string): void {
    const normalized = newHost.toLowerCase();
    const newReg = partyKey(normalized).toLowerCase();
    if (!newReg || newReg === this.firstPartyReg) return;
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

  commitDocument(frameId: string, loaderId: string): void {
    this.mainFrameId = frameId;
    this.committedLoaderId = loaderId;
  }

  topLevelDocumentStatus(): number | null {
    if (!this.mainFrameId || !this.committedLoaderId) return null;
    return this.documentStatuses.get(JSON.stringify([this.mainFrameId, this.committedLoaderId])) ?? null;
  }

  navigationAgent(): CaptureTimingV3["navigationAgent"] {
    return this.firstNavigationAgent ?? "unknown";
  }

  private elapsedMs() {
    return Math.max(0, this.startedAtTick === undefined ? Date.now() - this.startedAtEpochMs
      : Math.round(performance.now() - this.startedAtTick));
  }

  setClockOrigin(originSec: number): number {
    // Map the browser's monotonic timestamps onto the arm clock used for
    // phase boundaries and socket notifications (including setup time).
    this.cdpClockOriginSec = originSec - this.elapsedMs() / 1000;
    return this.cdpClockOriginSec;
  }

  relativeTimestampMs(ts: number): number {
    const origin = this.cdpClockOriginSec ?? this.setClockOrigin(ts);
    return Math.max(0, Math.round((ts - origin) * 1000));
  }

  // A route may run before CDP observes its request. Keep bounded,
  // visit-local keys instead of retaining copies of arbitrary URLs.
  private routeKey(url: string, method: string, service: boolean) {
    return (service ? "sw:" : "page:") + method + ":" + createHash("sha256").update(url).digest("hex");
  }

  localResponseMarker(url: string, method: string, service: boolean): string | null {
    if (this.localResponses.size >= this.maxRequests || this.signal.aborted) return null;
    const id = randomUUID();
    this.localResponses.set(id, this.routeKey(url, method, service));
    return id;
  }

  // An outstanding same-URL request may be unrelated. Only an actual
  // browser abort can consume a block, even if CDP has only seen one row.
  markRouteBlocked(url: string, method: string, service = false): void {
    if (this.signal.aborted) return;
    if (url.length > MAX_CAPTURE_URL_CHARS || this.pendingRouteBlocks.size >= this.maxRequests) {
      this.routeGap = true;
      return;
    }
    const key = this.routeKey(url, publicRequestMethodV3(method), service);
    this.pendingRouteBlocks.set(key, (this.pendingRouteBlocks.get(key) ?? 0) + 1);
  }

  noteRouteGap() { this.routeGap = true; }

  hasUnresolvedRoute() {
    return this.routeGap || this.pendingRouteBlocks.size > 0 || this.localResponses.size > 0;
  }

  getOmittedRequestCount(): number {
    return this.omittedRequests;
  }

  getRecordedRequestCount(): number {
    return this.orderedRequests.length;
  }

  minimalDocumentIssue(lacksContent: boolean) {
    if (this.omittedRequests || !this.orderedRequests[0]?.completed) return null;
    return minimalDocumentIssueV3(this.orderedRequests, lacksContent);
  }

  getOmittedWebSocketCount(): number {
    return this.omittedWebSockets;
  }

  hasOmittedSocketTraffic(): boolean {
    return this.omittedSocketTraffic;
  }

  getOmittedActiveInputWsOpeningCount(): number {
    return this.omittedActiveInputWsOpenings;
  }

  getOmittedActiveInputWsFrameCount(): number {
    return this.omittedActiveInputWsFrames;
  }

  getOmittedUntrackedActiveInputWsFrameCount(): number {
    return this.omittedUntrackedActiveInputWsFrames;
  }

  getOmittedRedirectKeystrokeHopCount(): number {
    return this.omittedRedirectKeystrokeHops;
  }

  hasIncompleteBeaconPayload(unresolved = this.unresolvedInterceptions()): boolean {
    return this.incompleteRedirectBeacon || this.orderedRequests.some((entry) =>
      entry.incompleteBody && !confirmedEmptyPost(entry) && !entry.rolledBackBeaconHop && this.canInspectPayload(entry, unresolved)
    );
  }

  /**
   * Ingest a `Network.*` CDP event emitted from an attached worker session on
   * the flat-protocol DevTools worker channel, namespacing `requestId` by
   * `sessionId` so worker requests never collide with page requests.
   */
  handleWorkerNetworkEvent(
    sessionId: string,
    workerType: "dedicated" | "shared" | "service" | undefined,
    method: string,
    params: Record<string, unknown>,
    channel?: DevtoolsChannel
  ): void {
    if (this.signal.aborted) return;
    if (workerType === "service") this.serviceObserved = true;
    const rawReqId = params.requestId;
    const scopedParams =
      typeof rawReqId === "string" && rawReqId.length > 0 && (workerType || !this.requestsByCdpId.has(rawReqId))
        ? { ...params, requestId: `${sessionId}:${rawReqId}` }
        : params;

    if (method === "Network.requestWillBeSent") {
      this.onRequestWillBeSent(scopedParams, workerType);
    } else if (method === "Network.requestWillBeSentExtraInfo") {
      this.onRequestExtraInfo(scopedParams);
    } else if (method === "Network.requestServedFromCache") {
      this.onCached(scopedParams.requestId);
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
    } else if (method === "Network.webSocketHandshakeResponseReceived") {
      this.onWebSocketHandshake(scopedParams);
    } else if (method === "Network.webSocketFrameSent") {
      this.onWebSocketFrame(scopedParams, "sent");
    } else if (method === "Network.webSocketFrameReceived") {
      this.onWebSocketFrame(scopedParams, "received");
    } else if (method === "Network.webSocketClosed") {
      const id = String(scopedParams.requestId ?? "");
      const ws = this.websocketsById.get(id);
      if (ws) ws.closedAtMs = this.elapsedMs();
    }
    if (channel && typeof rawReqId === "string" &&
        (method === "Network.requestWillBeSent" || method === "Network.requestWillBeSentExtraInfo")) {
      this.readMissingBody(String(scopedParams.requestId),
        () => channel.send("Network.getRequestPostData", { requestId: rawReqId }, sessionId));
    }
  }

  bindEvents(cdp: CDPSession, isCurrent: () => boolean): void {
    const rememberParent = (id: string, parent?: string) => {
      this.parents.delete(id);
      if (parent && parent !== id && this.parents.size < this.maxRequests) this.parents.set(id, parent);
    };
    cdp.on("Page.frameAttached", ({ frameId, parentFrameId }) => {
      if (isCurrent()) rememberParent(frameId, parentFrameId);
    });
    cdp.on("Page.frameNavigated", ({ frame }) => {
      if (!isCurrent()) return;
      this.documents.delete(frame.id);
      rememberParent(frame.id, frame.parentId);
      const origin = httpOrigin(frame.securityOrigin);
      if (frame.id && frame.loaderId && origin && !frame.unreachableUrl &&
          origin === httpOrigin(frame.url) && this.documents.size < this.maxRequests) {
        this.documents.set(frame.id, { loaderId: frame.loaderId, origin, url: frame.url.length <= 8_192 ? frame.url : origin });
      }
    });
    cdp.on("Page.navigatedWithinDocument", ({ frameId, url }) => {
      if (!isCurrent()) return;
      const doc = this.documents.get(frameId);
      if (doc && httpOrigin(url) === doc.origin) doc.url = url.length <= 8_192 ? url : doc.origin;
    });
    cdp.on("Page.frameDetached", ({ frameId, reason }) => {
      if (!isCurrent()) return;
      this.documents.delete(frameId);
      if (reason !== "swap") this.parents.delete(frameId);
    });
    cdp.on("Network.requestWillBeSent", (params) => {
      if (!isCurrent()) return;
      if (params.type === "Document" && params.frameId === this.mainFrameId && params.loaderId !== this.committedLoaderId) {
        this.committedLoaderId = null;
      }
      this.onRequestWillBeSent(params as Record<string, unknown>);
      this.readMissingBody(params.requestId, () => cdp.send("Network.getRequestPostData", { requestId: params.requestId }));
    });
    cdp.on("Network.requestWillBeSentExtraInfo", (params) => {
      if (!isCurrent()) return;
      this.onRequestExtraInfo(params as Record<string, unknown>);
      this.readMissingBody(params.requestId, () => cdp.send("Network.getRequestPostData", { requestId: params.requestId }));
    });
    cdp.on("Network.requestServedFromCache", ({ requestId }) => {
      if (isCurrent()) this.onCached(requestId);
    });
    cdp.on("Network.responseReceived", (params) => {
      if (!isCurrent()) return;
      // The response can precede the commit. Never fall back to another
      // loader's status, even if both navigations reached the same URL.
      if (params.type === "Document" && params.frameId && params.loaderId &&
          this.documentStatuses.size < this.maxRequests && Number.isInteger(params.response?.status)) {
        this.documentStatuses.set(JSON.stringify([params.frameId, params.loaderId]), params.response.status);
      }
      this.onResponseReceived(params as Record<string, unknown>);
    });
    cdp.on("Network.responseReceivedExtraInfo", (params) => {
      if (!isCurrent()) return;
      this.onResponseExtraInfo(params as Record<string, unknown>);
    });
    cdp.on("Network.loadingFinished", (params) => {
      if (!isCurrent()) return;
      this.onLoadingFinished(params as Record<string, unknown>);
    });
    cdp.on("Network.loadingFailed", (params) => {
      if (!isCurrent()) return;
      this.onLoadingFailed(params as Record<string, unknown>);
    });

    // WebSockets
    cdp.on("Network.webSocketCreated", (params) => {
      if (!isCurrent()) return;
      this.onWebSocketCreated(params as Record<string, unknown>);
    });
    cdp.on("Network.webSocketHandshakeResponseReceived", params => {
      if (!isCurrent()) return;
      this.onWebSocketHandshake(params);
    });
    cdp.on("Network.webSocketFrameSent", (params) => {
      if (!isCurrent()) return;
      this.onWebSocketFrame(params as Record<string, unknown>, "sent");
    });
    cdp.on("Network.webSocketFrameReceived", (params) => {
      if (!isCurrent()) return;
      this.onWebSocketFrame(params as Record<string, unknown>, "received");
    });
    cdp.on("Network.webSocketClosed", (params) => {
      if (!isCurrent()) return;
      const id = String(params.requestId ?? "");
      const ws = this.websocketsById.get(id);
      if (ws) ws.closedAtMs = this.elapsedMs();
    });
  }

  /** A request body clipped for transient inspection, or null once the visit's budget for bodies is spent. */
  private retainPostData(postData: string): string | null {
    if (this.retainedPostDataBytes >= MAX_TOTAL_POST_DATA_BYTES) return null;
    const clipped = postData.slice(0, MAX_TRANSIENT_BODY_CHARS);
    const byteLen = Buffer.byteLength(clipped, "utf8");
    if (this.retainedPostDataBytes + this.pendingPostDataBytes + byteLen > MAX_TOTAL_POST_DATA_BYTES) return null;
    this.retainedPostDataBytes += byteLen;
    return clipped;
  }

  // A Blob can be absent from the initial CDP event. Only Chromium's own
  // send headers can authorize a bounded follow-up. The command has no
  // range parameter. Missing length, files, redirects and late replies
  // therefore leave the payload unresolved. No body goes into the log.
  private readMissingBody(id: string, read: () => Promise<{ postData?: unknown }>): void {
    const entry = this.requestsByCdpId.get(id);
    const bytes = entry?.bodyBytes;
    if (!entry || !entry.incompleteBody || entry.rawPostData !== null || !bytes ||
        bytes > MAX_ACTIVE_TEXT_BYTES || entry.bodyReadStarted || entry.requestExtraInfoCount !== 1 ||
        entry.redirectChain.length || entry.priorExtraInfoPairs || entry.lastRedirectedHop ||
        entry.blockedByRoute || entry.fromServiceWorker || entry.preconnectionFailed ||
        /^multipart\//i.test(entry.rawContentType ?? "") || this.signal.aborted ||
        this.bodyReads >= 64 || this.retainedPostDataBytes + this.pendingPostDataBytes + bytes > MAX_TOTAL_POST_DATA_BYTES) return;
    const large = bytes > MAX_TRANSIENT_BODY_CHARS;
    if (large && (entry.phase !== "active-input" || !this.activeCanaries.length || !entry.wirePlainText ||
        !plainTextUploadV3(entry.rawContentType ?? "text/plain", entry.rawContentEncoding))) return;
    this.bodyReads++;
    entry.bodyReadStarted = true;
    this.pendingPostDataBytes += bytes;
    const url = entry.rawUrl;
    void read().then(({ postData }) => {
      this.pendingPostDataBytes -= bytes;
      if (this.signal.aborted || this.requestsByCdpId.get(id) !== entry || entry.rawUrl !== url ||
          entry.redirectChain.length || entry.requestExtraInfoCount !== 1 || entry.lastRedirectedHop ||
          typeof postData !== "string" || postData.length > bytes || Buffer.byteLength(postData) !== bytes) return;
      if (large) {
        // Charge the whole read even though we only keep known synthetic
        // matches. Leave full decoding, including beacon coverage, partial.
        this.retainedPostDataBytes += bytes;
        entry.largeTextMatches = largeTextMatchesV3(postData, this.activeCanaries);
        return;
      }
      entry.rawPostData = this.retainPostData(postData);
      entry.incompleteBody = entry.rawPostData === null;
    }, () => { this.pendingPostDataBytes -= bytes; });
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
    entry.largeTextMatches = undefined;
    entry.rawPostData = body.rawPostData;
    entry.incompleteBody = body.incompleteBody;
    entry.rawContentType = headers["content-type"] ?? (body.rawPostData !== null ? entry.rawContentType : null);
    entry.rawContentEncoding = headers["content-encoding"] ?? (body.rawPostData !== null ? entry.rawContentEncoding : null);
  }

  private clientOrigin(params: Record<string, unknown>): string | null {
    if (typeof params.frameId !== "string" || typeof params.type !== "string" ||
        !documentSubresources.has(params.type)) return null;
    const document = this.documents.get(params.frameId);
    if (!document || document.loaderId !== params.loaderId || document.origin !== httpOrigin(params.documentURL)) return null;
    return document.origin;
  }

  private retainUrl(url: string): boolean {
    if (url.length > MAX_CAPTURE_URL_CHARS || this.retainedUrlChars + url.length > MAX_TOTAL_URL_CHARS) return false;
    this.retainedUrlChars += url.length;
    return true;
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
    if (this.omittedRequestIds.has(requestId)) return;
    if ((!existing && this.orderedRequests.length >= this.maxRequests) ||
        (existing && redirectResponse && existing.redirectChain.length >= 20) || !this.retainUrl(rawUrl)) {
      // Count omitted rows once across redirects. Bound even the bookkeeping
      // for a page that keeps issuing requests past the visit cap.
      if (this.omittedRequestIds.size < MAX_V3_REQUESTS) this.omittedRequestIds.add(requestId);
      this.omittedRequests++;
      this.earlyExtraInfo.delete(requestId);
      if (existing && redirectResponse) {
        // Keep the last response we can still identify. CDP reuses its ID
        // for later hops, whose headers must never attach to this record.
        this.onResponseReceived({ requestId, response: redirectResponse });
        this.requestsByCdpId.delete(requestId);
      }
      return;
    }
    if (existing && redirectResponse) {
      this.cookieResponses.delete(existing.id);
      existing.reusedForRedirect = true;
      const redirectStatus = existing.status;
      const cached = existing.cacheIndicated === true || redirectResponse.fromDiskCache === true ||
        redirectResponse.fromPrefetchCache === true;
      existing.cacheIndicated = false;
      existing.status = null;
      existing.completed = false;
      delete existing.extraResponseStatus;
      // ExtraInfo events share the redirect chain's ID and can arrive late.
      // Reserve the previous hop's pair before judging the new destination.
      if (params.redirectHasExtraInfo !== false) existing.priorExtraInfoPairs++;
      const redirectFromSw = redirectResponse.fromServiceWorker === true;
      // A redirect can arrive after the document was replaced. Never infer
      // control from a different loader or from the destination URL.
      if (existing.clientOrigin !== this.clientOrigin(params)) existing.clientOrigin = null;
      const redirectHeaders = normalizeHeaderMap(redirectResponse.headers);
      const internal = params.redirectHasExtraInfo === false && !redirectResponse.remoteIPAddress &&
        redirectResponse.status === 307 && Boolean(redirectHeaders["non-authoritative-reason"]);
      if (redirectFromSw || internal) {
        if (redirectFromSw) this.serviceObserved = true;
        existing.clientOrigin = null;
        // A service worker redirect or browser upgrade has no network hop.
        existing.rawUrl = rawUrl;
        const host = safeHostname(rawUrl);
        if (host) {
          existing.domain = host;
          existing.registrableDomain = partyKey(host).toLowerCase();
          existing.thirdParty = existing.registrableDomain !== this.firstPartyReg;
        }
        existing.method = typeof req?.method === "string" ? publicRequestMethodV3(req.method) : "OTHER";
        const hopHeaders = normalizeHeaderMap(req?.headers);
        existing.requestHeaders = extractAllowlistedRequestHeaders(hopHeaders);
        this.replaceRedirectBody(existing, req, hopHeaders);
        return;
      }
      existing.redirectChain.push(existing.rawUrl);
      // The triggering redirectResponse belongs to the prior request.
      // ExtraInfo reuses the chain's id and cannot supply a missing status.
      const sameAddress = typeof redirectResponse.url === "string" &&
        redirectResponse.url.split("#", 1)[0] === existing.rawUrl.split("#", 1)[0];
      existing.redirectHops.push({
        method: publicRequestMethodV3(existing.method),
        status: sameAddress ? redirectStatusV3(redirectResponse.status) : null,
        cached: sameAddress && cached
      });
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
            contentType: existing.rawContentType,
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
        } else this.incompleteRedirectBeacon = true;
      }
      existing.lastRedirectedHop = {
        requestHeaders: existing.requestHeaders,
        rawUrl: existing.rawUrl,
        domain: existing.domain,
        registrableDomain: existing.registrableDomain,
        method: existing.method,
        status: typeof redirectResponse.status === "number" ? redirectResponse.status : redirectStatus,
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
      existing.method = typeof req?.method === "string" ? publicRequestMethodV3(req.method) : "OTHER";
      const hopHeaders = normalizeHeaderMap(req?.headers);
      existing.requestHeaders = extractAllowlistedRequestHeaders(hopHeaders);
      this.replaceRedirectBody(existing, req, hopHeaders);
      return;
    }


    const host = safeHostname(rawUrl);
    if (!host) return;
    const reg = partyKey(host).toLowerCase();
    const headers = normalizeHeaderMap(req?.headers);
    const frameId = typeof params.frameId === "string" ? params.frameId : undefined;
    const resourceType = normalizeCdpResourceType(typeof params.type === "string" ? params.type : "other");
    const parent = frameId && this.parents.get(frameId);
    if (!this.mainFrameId && resourceType === "document" && frameId && !parent && !workerType) {
      this.mainFrameId = frameId;
    }
    if (!this.firstNavigationAgent && resourceType === "document" && frameId && frameId === this.mainFrameId && !workerType) {
      const agent = headers["user-agent"];
      this.firstNavigationAgent = !agent ? "unknown" : /\bHeadlessChrome\/\d/.test(agent) ? "headless-chrome"
        : /\bChrome\/\d/.test(agent) ? "chrome" : "other";
    }
    // For a navigation CDP's documentURL is the destination. Freeze the
    // parent's committed document now, before the frame can redirect,
    // navigate again or detach. A missing initiator stack is immaterial.
    const subFrame = !workerType && Boolean(parent || (frameId && this.mainFrameId && frameId !== this.mainFrameId));
    const sourceUrl = subFrame && resourceType === "document"
      ? (parent && this.documents.get(parent)?.url) || (this.mainFrameId && this.documents.get(this.mainFrameId)?.url) || undefined
      : typeof params.documentURL === "string" && params.documentURL.length <= 8_192 &&
        httpOrigin(params.documentURL) ? params.documentURL : undefined;

    const cdpTimestamp =
      typeof params.timestamp === "number" && Number.isFinite(params.timestamp) && params.timestamp > 0
        ? params.timestamp
        : 0;
    const startedAtMs = cdpTimestamp > 0
      ? this.relativeTimestampMs(cdpTimestamp)
      : this.elapsedMs();

    const early = this.earlyExtraInfo.get(requestId);
    this.earlyExtraInfo.delete(requestId);
    const record: MutableRequest = {
      id: this.nextRequestSeq++,
      sourceUrl, subFrame,
      cdpRequestId: requestId,
      phase: this.phase(),
      rawUrl,
      domain: host,
      registrableDomain: reg,
      method: typeof req?.method === "string" ? publicRequestMethodV3(req.method) : "OTHER",
      resourceType,
      status: null,
      completed: false,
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
      redirectHops: [],
      responseHeaders: early?.responseExtraInfoCount === 1 ? early.responseHeaders : {},
      requestHeaders: {
        ...extractAllowlistedRequestHeaders(headers),
        ...(early?.requestExtraInfoCount === 1 ? early.requestHeaders : {})
      },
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
      clientOrigin: workerType ? null : this.clientOrigin(params),
      bodyBytes: early?.bodyBytes,
      wirePlainText: early?.wirePlainText,
      requestExtraInfoCount: early?.requestExtraInfoCount ?? 0,
      responseExtraInfoCount: early?.responseExtraInfoCount ?? 0,
      extraResponseStatus: early?.extraResponseStatus,
      priorExtraInfoPairs: 0
    };

    if (early?.responseExtraInfoCount === 1 && early.cookies) this.cookieResponses.set(record.id, early.cookies);
    this.requestsByCdpId.set(requestId, record);
    this.orderedRequests.push(record);
  }

  // On a busy page both ExtraInfo events can precede requestWillBeSent.
  // They may be the only dispatch evidence when CORS hides the response.
  // Pair only by session-scoped ID. Keep counts, projected signal headers
  // and bounded cookie decisions, never an early raw header or cookie value.
  private countExtraInfo(id: string, key: "requestExtraInfoCount" | "responseExtraInfoCount"): MutableRequest | EarlyExtraInfo | undefined {
    const entry = this.requestsByCdpId.get(id);
    if (entry) {
      entry[key]++;
      return entry;
    }
    if (!id || this.orderedRequests.length >= this.maxRequests) return;
    let early = this.earlyExtraInfo.get(id);
    if (!early) {
      if (this.earlyExtraInfo.size >= this.maxRequests) return;
      early = { requestExtraInfoCount: 0, responseExtraInfoCount: 0, requestHeaders: {}, responseHeaders: {} };
      this.earlyExtraInfo.set(id, early);
    }
    early[key]++;
    return early;
  }

  private onRequestExtraInfo(params: Record<string, unknown>): void {
    const entry = this.countExtraInfo(String(params.requestId ?? ""), "requestExtraInfoCount");
    if (!entry) return;
    const headers = normalizeHeaderMap(params.headers);
    entry.wirePlainText = plainTextUploadV3(headers["content-type"], headers["content-encoding"]);
    if (zeroContentLengthV3(params.headers)) entry.bodyBytes = 0;
    else if (/^[1-9]\d{0,5}$/.test(headers["content-length"])) entry.bodyBytes = Number(headers["content-length"]);
    if (!("id" in entry)) {
      entry.requestHeaders = extractAllowlistedRequestHeaders(headers);
      return;
    }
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

  private onCached(id: unknown): void {
    const entry = this.requestsByCdpId.get(String(id ?? ""));
    if (entry) entry.cacheIndicated = true;
  }

  private onResponseReceived(params: Record<string, unknown>): void {
    const entry = this.requestsByCdpId.get(String(params.requestId ?? ""));
    if (!entry) return;
    const resp = params.response as Record<string, unknown> | undefined;
    if (!resp) return;
    if (resp.fromDiskCache === true || resp.fromPrefetchCache === true) entry.cacheIndicated = true;
    const headers = normalizeHeaderMap(resp.headers);
    const marker = headers["x-sbl-local-response"];
    const local = this.localResponses.get(marker);
    if (local && local === this.routeKey(entry.rawUrl, entry.method, entry.initiator?.workerType === "service")) {
      this.localResponses.delete(marker);
      entry.blockedByRoute = true;
      entry.completed = true;
      entry.preconnectionFailed = false;
      return;
    }
    if (typeof resp.status === "number") {
      entry.status = resp.status;
      entry.completed = true;
      entry.blockedByRoute = false;
      entry.preconnectionFailed = false;
    }
    if (typeof resp.protocol === "string") entry.protocol = resp.protocol;
    if (resp.fromServiceWorker === true && !entry.fromServiceWorker) {
      this.serviceObserved = true;
      entry.fromServiceWorker = true;
      // A navigation selects a controller for the destination. A subresource
      // uses the requesting client's controller even across origins.
      const client = entry.resourceType === "document" ? entry.rawUrl : entry.sourceUrl;
      if (client) this.workers.recordInterception(client);
    }
    entry.responseHeaders = {
      ...entry.responseHeaders,
      ...extractAllowlistedResponseHeaders(headers)
    };
  }

  private onResponseExtraInfo(params: Record<string, unknown>): void {
    const entry = this.countExtraInfo(String(params.requestId ?? ""), "responseExtraInfoCount");
    if (!entry) return;
    const code = params.statusCode;
    if (typeof code === "number" && Number.isInteger(code) && code >= 100 && code <= 999) {
      entry.extraResponseStatus = code;
      if ("id" in entry && entry.responseExtraInfoCount > entry.priorExtraInfoPairs) entry.preconnectionFailed = false;
    }
    if ("id" in entry) this.cookieResponses.delete(entry.id);
    else delete entry.cookies;
    const headers = normalizeHeaderMap(params.headers);
    const merged = extractAllowlistedResponseHeaders(headers);
    if (typeof headers["set-cookie"] === "string" && headers["set-cookie"].length > 0) {
      const count = headers["set-cookie"].split("\n").filter((l) => l.trim().length > 0).length;
      merged.setCookieCount = Math.max(merged.setCookieCount ?? 0, count);
      if (entry.responseExtraInfoCount === 1 &&
          (!("id" in entry) || (!entry.redirectChain.length && !entry.priorExtraInfoPairs)) &&
          Array.isArray(params.blockedCookies) && params.blockedCookies.length <= count) {
        const blocked = params.blockedCookies.length;
        const names: string[] = [];
        // A blocked line in a batch makes attributing the batch ambiguous.
        if (!blocked && count <= this.cookieNameBudget && headers["set-cookie"].length <= 32_768) {
          this.cookieNameBudget -= count;
          for (const line of headers["set-cookie"].split("\n")) {
            const separator = line.indexOf("=");
            if (separator < 1) continue;
            const name = line.slice(0, separator).trimStart();
            if (/^[a-zA-Z0-9_.-]{1,80}$/.test(name)) names.push(name);
          }
        }
        if (blocked || names.length) {
          if ("id" in entry) this.cookieResponses.set(entry.id, { names, blocked });
          else entry.cookies = { names, blocked };
        }
      }
    }
    entry.responseHeaders = { ...entry.responseHeaders, ...merged };
  }

  /** Match only rows visible in the frozen request log. A repeated name
   * on multiple responses cannot be assigned a single response. */
  cookieResponseIds(rows: readonly NetworkRequestV3[]) {
    const matches = new Map<string, number | null>();
    for (const row of rows) {
      const response = this.cookieResponses.get(row.id);
      if (!response || row.redirectChain.length || row.fromServiceWorker || row.shields.blocked ||
          !row.status || row.status < 100 || row.status > 999 || !Number.isInteger(row.status) ||
          !row.responseHeaders.setCookieCount) continue;
      if (response.blocked) row.responseHeaders.blockedSetCookieCount = response.blocked;
      for (const name of response.names) {
        const key = JSON.stringify([row.domain, name]);
        matches.set(key, matches.has(key) ? null : row.id);
      }
    }
    return matches;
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

    if (entry.completed || entry.status !== null) return;

    const routeAbort = errorText === "net::ERR_BLOCKED_BY_CLIENT" ||
      (errorText === "net::ERR_BLOCKED_BY_CLIENT.Inspector" && blockedReason === "inspector");
    if (this.shieldsMode !== "off" && !entry.blockedByRoute && routeAbort) {
      const key = this.routeKey(entry.rawUrl, entry.method, entry.initiator?.workerType === "service");
      const count = this.pendingRouteBlocks.get(key);
      if (count) {
        if (count === 1) this.pendingRouteBlocks.delete(key);
        else this.pendingRouteBlocks.set(key, count - 1);
        entry.blockedByRoute = true;
        entry.preconnectionFailed = false;
        return;
      }
    }

    const cors = params.corsErrorStatus as { corsError?: string } | undefined;
    // A received response outweighs a later failure to follow a redirect.
    // Request headers alone do not prove that a connection succeeded.
    if (entry.responseExtraInfoCount > entry.priorExtraInfoPairs && entry.extraResponseStatus) return;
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
          entry.redirectHops.pop();
        }
        entry.rawUrl = prev.rawUrl;
        entry.domain = prev.domain;
        entry.registrableDomain = prev.registrableDomain;
        entry.thirdParty = prev.registrableDomain !== this.firstPartyReg;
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
    const rawUrl = typeof params.url === "string" ? params.url : "";
    if (this.websocketsById.size >= MAX_V3_WEBSOCKETS || !this.retainUrl(rawUrl)) {
      this.omittedWebSockets += 1;
      if (this.phase() === "active-input") this.omittedActiveInputWsOpenings += 1;
      return;
    }
    const id = String(params.requestId ?? "");
    const host = safeHostname(rawUrl);
    if (!id || !host) return;
    const reg = partyKey(host).toLowerCase();
    this.websocketsById.set(id, {
      id: this.nextWsSeq++,
      phase: this.phase(),
      rawUrl,
      domain: host,
      registrableDomain: reg,
      thirdParty: reg !== this.firstPartyReg,
      framesSent: 0,
      framesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
      startedAtMs: this.elapsedMs(),
      closedAtMs: null
    });
  }

  private onWebSocketHandshake(params: Record<string, unknown>): void {
    const id = String(params.requestId ?? "");
    const response = params.response as { status?: number } | undefined;
    if (!id || response?.status !== 101) return;
    const ws = this.websocketsById.get(id);
    if (ws) ws.handshakeConfirmed = true;
    else if (this.omittedWebSockets > 0) this.omittedSocketTraffic = true;
  }

  private onWebSocketFrame(params: Record<string, unknown>, dir: "sent" | "received"): void {
    const id = String(params.requestId ?? "");
    const ws = this.websocketsById.get(id);
    const resp = params.response as Record<string, unknown> | undefined;
    if (!ws) {
      if (!id || this.omittedWebSockets === 0) return;
      // Either direction proves activity, but the omitted host is unknown.
      // For typing, a missing payload cannot establish an empty send.
      this.omittedSocketTraffic = true;
      if (dir === "sent" && this.phase() === "active-input" && resp?.payloadData !== "") {
        this.omittedUntrackedActiveInputWsFrames += 1;
      }
      return;
    }
    const payload = typeof resp?.payloadData === "string" ? resp.payloadData : "";
    const bytes = measureWebSocketPayloadBytes(payload, resp?.opcode);
    if (dir === "sent") {
      ws.framesSent += 1;
      ws.bytesSent += bytes;
      if (this.phase() === "active-input") {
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
              phase: this.phase()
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
          phase: this.phase()
        });
      }
    } else {
      ws.framesReceived += 1;
      ws.bytesReceived += bytes;
    }
  }

  sawServiceWorker(): boolean {
    return this.serviceObserved || this.workers.getObservedServiceWorkerCount() > 0;
  }

  /**
   * Compute one decision per request for the entire snapshot. In a fresh
   * context a verified service worker cannot control another origin or a
   * subresource requested before its script started loading. This says
   * nothing about whether the destination received the request.
   */
  unresolvedInterceptions(starts?: ReadonlyMap<string, number>, witnessed = false): Set<number> {
    const unresolved = new Set<number>();
    if (!witnessed && !this.sawServiceWorker()) return unresolved;
    for (const entry of this.orderedRequests) {
      if (entry.preconnectionFailed || entry.fromServiceWorker || entry.initiator?.workerType === "service" ||
          (this.shieldsMode !== "off" && entry.blockedByRoute) || hasDispatchEvidence(entry)) continue;
      if (entry.clientOrigin && starts?.size) {
        const earliest = starts.get(entry.clientOrigin);
        // cdpTimestamp times the original request. A later redirect may have
        // crossed worker startup and cannot borrow the first hop's time.
        if (earliest === undefined ||
            (!entry.lastRedirectedHop && entry.cdpTimestamp > 0 && entry.cdpTimestamp < earliest)) continue;
      }
      unresolved.add(entry.id);
    }
    return unresolved;
  }

  // A prior server redirect is still evidence of that hop. Do not mutate
  // the live row: a later snapshot can have a response for the final URL.
  private visibleRequest(entry: MutableRequest, unresolved: ReadonlySet<number>): MutableRequest[] {
    if (entry.preconnectionFailed) return [];
    if (!unresolved.has(entry.id)) return [entry];
    const prior = entry.lastRedirectedHop;
    if (!prior) return [];
    const chain = entry.redirectChain;
    return [{
      ...entry, ...prior, thirdParty: prior.registrableDomain !== this.firstPartyReg,
      redirectChain: chain.at(-1) === prior.rawUrl ? chain.slice(0, -1) : chain,
      redirectHops: chain.at(-1) === prior.rawUrl ? entry.redirectHops.slice(0, -1) : entry.redirectHops
    }];
  }

  /** Capture exactly the same window used by the report. DNS completes later.
   * Only the transient filter lookup sees the original URL and source. Never
   * visit the alias target or rewrite the browser's actual blocking decision. */
  cnameMatcher(sourcePageUrl: string, unresolved: ReadonlySet<number>) {
    const engine = this.adblockEngine;
    if (!engine) return undefined;
    type Lookup = { url: string; source: string; type: string; method: string };
    const byHost = new Map<string, Lookup[]>();
    const add = (host: string, query: Lookup) => {
      const key = host.toLowerCase().replace(/\.$/, "");
      const group = byHost.get(key);
      if (group) group.push(query);
      else byHost.set(key, [query]);
    };
    for (const request of this.orderedRequests) {
      const [entry] = this.visibleRequest(request, unresolved);
      if (!entry || entry.fromServiceWorker) continue;
      const source = entry.sourceUrl ?? sourcePageUrl;
      if (engine.skipCnameForDocument?.(source)) continue;
      const { subFrame } = entry;
      const type = mapRequestType(entry.resourceType, { subFrame });
      for (const [i, url] of entry.redirectChain.entries()) {
        const host = safeHostname(url);
        if (host) add(host, { url, source, type, method: entry.redirectHops[i].method });
      }
      if (!entry.thirdParty && !entry.blockedByRoute) {
        add(entry.domain, { url: entry.rawUrl, source, type, method: entry.method });
      }
    }
    if (!engine.skipCnameForDocument?.(sourcePageUrl)) {
      for (const ws of this.websocketsById.values()) {
        if (ws.thirdParty || (!ws.handshakeConfirmed && !ws.framesSent && !ws.framesReceived)) continue;
        add(ws.domain, { url: ws.rawUrl, source: sourcePageUrl, type: "websocket", method: "GET" });
      }
    }
    return (target: string, requestedHost: string) => {
      if (target.length > 253 || !/^[a-z0-9._-]+$/.test(target)) return false;
      return byHost.get(requestedHost.toLowerCase().replace(/\.$/, ""))?.some(({ url, source, type, method }) => {
        const alias = URL.parse(url);
        if (!alias) return false;
        alias.hostname = target;
        if (alias.hostname !== target) return false;
        const result = checkAdblockDetailed(engine, alias.href, source, type, method);
        if (!result.shouldBlockAggressive || !result.filter) return false;
        // A rule such as *$ping,third-party can match every hosting provider.
        // Compare the same request to an unrelated hostname inside the filter
        // engine only. A rule independent of the target cannot identify it.
        if (/^\*?\$(?!.*\bto=)/i.test(result.filter)) return false;
        alias.hostname = "alias-control.invalid";
        return checkAdblockDetailed(engine, alias.href, source, type, method).filter !== result.filter;
      }) ?? false;
    };
  }

  /** Produce finalized NetworkRequestV3[] with Shields BlockerResult + Entity attribution. */
  buildNetworkRequests(sourcePageUrl: string, unresolved = this.unresolvedInterceptions()): NetworkRequestV3[] {
    return this.orderedRequests
      .flatMap(entry => this.visibleRequest(entry, unresolved))
      .map((entry) => {
      const { subFrame } = entry;
      const adblockType = mapRequestType(entry.resourceType, { subFrame });
      const shieldsResult = checkAdblockDetailed(
        this.adblockEngine,
        entry.rawUrl,
        entry.sourceUrl ?? sourcePageUrl,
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
        status: blocked ? null : statusAtSnapshot(entry),
        thirdParty: entry.thirdParty,
        protocol: blocked ? null : entry.protocol,
        encodedBytes: blocked ? 0 : entry.encodedBytes,
        startedAtMs: entry.startedAtMs,
        durationMs: entry.durationMs,
        ...(confirmedEmptyPost(entry) && { postBodyKnownEmpty: true as const }),
        redirectChain: [...entry.redirectChain],
        ...(entry.redirectHops.length && { redirectHops: entry.redirectHops.map(hop => ({ ...hop })) }),
        responseHeaders: blocked ? {} : { ...entry.responseHeaders },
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

  preconnectionFailureCount(): number {
    return this.orderedRequests.reduce((n, entry) => n + Number(entry.preconnectionFailed), 0);
  }

  private canInspectPayload(entry: MutableRequest, unresolved: ReadonlySet<number>): boolean {
    return !entry.preconnectionFailed && !entry.fromServiceWorker && !unresolved.has(entry.id) &&
      !(this.shieldsMode !== "off" && entry.blockedByRoute);
  }

  buildBeaconInputs(unresolved = this.unresolvedInterceptions()): BeaconInputV3[] {
    const finalInputs: BeaconInputV3[] = this.orderedRequests
      .filter((entry) => this.canInspectPayload(entry, unresolved) && !entry.rolledBackBeaconHop)
      .map((entry) => {
        // Only this terminal request has an id in the published row.
        // Never join earlier hops or an independent event by host or time.
        const status = statusAtSnapshot(entry);
        return {
          url: entry.rawUrl, method: entry.method, postData: entry.rawPostData,
          incompleteBody: entry.incompleteBody && !confirmedEmptyPost(entry), contentType: entry.rawContentType,
          thirdParty: entry.thirdParty, phase: entry.phase, startedAtMs: entry.startedAtMs,
          ...(!entry.cacheIndicated && status !== null && status >= 200 && status < 300 && entry.method !== "OPTIONS" &&
            { responseRequestId: entry.id })
        };
      });
    return [...finalInputs, ...this.redirectHopBeaconInputs.map(hop => ({ ...hop }))];
  }

  buildKeystrokeCandidates(unresolved = this.unresolvedInterceptions()): KeystrokePayloadCandidateV3[] {
    const httpCandidates: KeystrokePayloadCandidateV3[] = this.orderedRequests
      .filter((entry) => this.canInspectPayload(entry, unresolved) && !entry.rolledBackKeystrokeHop)
      .map((entry) => ({
        domain: entry.domain,
        registrableDomain: entry.registrableDomain,
        thirdParty: entry.thirdParty,
        url: entry.rawUrl,
        body: entry.rawPostData,
        ...(entry.largeTextMatches && entry.requestExtraInfoCount === 1 && !entry.redirectChain.length &&
          !entry.fromServiceWorker ? { largeTextMatches: entry.largeTextMatches } : {}),
        dispatchUnconfirmed: !hasDispatchEvidence(entry) || unansweredPlainHttpV3(entry.rawUrl, statusAtSnapshot(entry)),
        incompleteBody: entry.incompleteBody && !confirmedEmptyPost(entry),
        contentType: entry.rawContentType,
        contentEncoding: entry.rawContentEncoding,
        resourceType: entry.resourceType,
        isWebSocketFrame: false,
        phase: entry.phase
      }));
    // A successful upgrade or observed traffic confirms the opening URL.
    // Keep one candidate per connection, independent of its frame budget.
    const openings: KeystrokePayloadCandidateV3[] = [];
    for (const ws of this.websocketsById.values()) {
      if (ws.phase !== "active-input") continue;
      openings.push({
        domain: ws.domain,
        registrableDomain: ws.registrableDomain,
        thirdParty: ws.thirdParty,
        url: ws.rawUrl,
        phase: ws.phase,
        isWebSocketHandshake: true,
        dispatchUnconfirmed: !ws.handshakeConfirmed && !ws.framesSent && !ws.framesReceived
      });
    }
    return [
      ...httpCandidates,
      ...this.redirectHopKeystrokeCandidates.map(hop => ({ ...hop })),
      ...openings,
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
      ...(ws.handshakeConfirmed && !ws.framesSent && !ws.framesReceived ? { handshakeConfirmed: true as const } : {}),
      framesSent: ws.framesSent,
      framesReceived: ws.framesReceived,
      bytesSent: ws.bytesSent,
      bytesReceived: ws.bytesReceived,
      entity: attributeDomainV3(ws.domain, { registrableDomain: ws.registrableDomain }),
      startedAtMs: ws.startedAtMs,
      closedAtMs: ws.closedAtMs
    }));
  }
}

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
  let truncated = false;
  while (stack && depth < 4) {
    const callFrames = Array.isArray(stack.callFrames) ? stack.callFrames : [];
    for (const f of callFrames) {
      const frame = f as Record<string, unknown>;
      const url = typeof frame.url === "string" ? frame.url : "";
      if (!url || url.length > 8_192 || (!url.startsWith("http://") && !url.startsWith("https://"))) continue;
      const domain = safeHostname(url);
      if (!domain) continue;
      // Preserve both ends of a long stack. Missing intermediate or
      // asynchronous ancestors make a causal root attribution unsafe.
      if (frames.length === 10) {
        frames.pop();
        truncated = true;
      }
      frames.push({
        url,
        domain,
        ...(typeof frame.lineNumber === "number" ? { line: frame.lineNumber + 1 } : {}),
        ...(typeof frame.columnNumber === "number" ? { column: frame.columnNumber + 1 } : {}),
        ...(typeof frame.functionName === "string" && frame.functionName ? { functionName: frame.functionName.slice(0, 64) } : {})
      });
    }
    if (stack.parentId && !stack.parent) truncated = true;
    stack = stack.parent as Record<string, unknown> | undefined;
    depth += 1;
  }

  const directUrl = typeof rec.url === "string" && rec.url.length <= 8_192 && rec.url.startsWith("http") ? rec.url : frames[0]?.url;
  const directDomain = directUrl ? safeHostname(directUrl) : frames[0]?.domain;

  return {
    type,
    ...(directUrl ? { scriptUrl: directUrl } : {}),
    ...(directDomain ? { scriptDomain: directDomain } : {}),
    ...(frames.length > 0 ? { callStack: frames, callStackTruncated: truncated || !!stack } : {}),
    ...(frameId ? { frameId } : {})
  };
}

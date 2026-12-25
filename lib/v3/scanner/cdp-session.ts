/**
 * Page and worker CDP telemetry collector for Site Behavior Lab v3.
 *
 * Uses one Playwright page `CDPSession` plus optional flat-protocol DevTools
 * `Network.enable` sessions on worker targets to observe:
 *  - Page and worker network requests, redirects, allowlisted headers,
 *    and initiator call stacks
 *  - WebSocket connections, frame counts, byte totals, and transient outgoing
 *    frames for the typing test
 *  - Service Worker registrations (`ServiceWorker.workerRegistrationUpdated` /
 *    `workerVersionUpdated`)
 *  - Cookies from the visit's browser context (TTL and CHIPS `partitionKey`)
 *  - CDP `IndexedDB` and `CacheStorage` inventories across accessible frame origins
 *  - Document and Playwright-accessible worker telemetry snapshots
 *
 * BackgroundWorkerNetworkV3 verifies service worker startup and request
 * coverage. Shared worker traffic may be missing before attachment.
 */

import type { BrowserContext, CDPSession, Page } from "playwright";
import { MAX_TRANSIENT_BODY_CHARS } from "../capture-limits";
import type { BeaconInputV3 } from "../probes/beacons";
import type { RawCmpCookieV3 } from "../probes/consent-probe";
import type { RawFingerprintEventV3 } from "../probes/fingerprint-probe";
import type { KeystrokePayloadCandidateV3 } from "../probes/keystroke-probe";
import type {
  CookieRecordV3,
  NetworkRequestV3,
  ScanPhaseName,
  ServiceWorkerRecordV3,
  StorageRecordV3,
  WebSocketRecordV3
} from "../schema";
import { CdpCookiesV3 } from "./cdp-cookies";
import type { BackgroundWorkerNetworkV3 } from "./background-worker-network";
import type { DevtoolsChannel } from "../../devtools-worker-channel";
import { CdpNetworkV3, type CdpNetworkOptionsV3 } from "./cdp-network";
import { raceTimeout, type CdpReadSourceV3 } from "./cdp-read";
import { CdpStorageV3, type StorageReadCoverageV3 } from "./cdp-storage";
import { CdpWorkersV3 } from "./cdp-workers";
import { waitForScanOperationV3 } from "./wait-for-operation";

export { MAX_TRANSIENT_BODY_CHARS };
export { MAX_V3_COOKIES } from "./cdp-cookies";
export {
  MAX_V3_REQUESTS,
  MAX_V3_WEBSOCKETS,
  isConfirmedPreconnectionFailureV3
} from "./cdp-network";
export { MAX_V3_STORAGE, type StorageFamilyReadStatsV3, type StorageReadCoverageV3 } from "./cdp-storage";

export type CdpCollectorOptionsV3 = CdpNetworkOptionsV3 & {
  page: Page;
  context: BrowserContext;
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
  unreadableFingerprintFrames: number;
  readableDedicatedWorkers: number;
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
  private cdp: CDPSession | null = null;
  private readonly detached = new AbortController();
  private attachFailureReason: string | null = null;
  private cacheDisableFailed = false;
  private serviceWorkerDiscoveryFailed = false;
  private currentPhase: ScanPhaseName = "passive-load";
  private documentCommits: number | null = null;
  private lastWebUrl: string | null = null;
  private storageSnapshotEpoch = 0;
  private readonly workers: CdpWorkersV3;
  private readonly network: CdpNetworkV3;
  private readonly cookies: CdpCookiesV3;
  private scriptCookieAttempts: ReadonlySet<string> = new Set();
  private readonly storage: CdpStorageV3;

  constructor(options: CdpCollectorOptionsV3) {
    this.page = options.page;
    this.context = options.context;
    this.workers = new CdpWorkersV3(this.page, this.context, this.detached.signal);
    this.network = new CdpNetworkV3(options, this.workers, () => this.currentPhase, this.detached.signal);
    const session = this;
    const source: CdpReadSourceV3 = {
      page: this.page,
      context: this.context,
      get cdp() { return session.cdp; },
      get firstPartyReg() { return session.network.getFirstPartyReg(); },
      get currentPhase() { return session.currentPhase; }
    };
    this.cookies = new CdpCookiesV3(source);
    this.storage = new CdpStorageV3(source);
  }

  /** Recompute first-party classification when initial navigation redirects to a new domain. */
  updateFirstPartyHost(newHost: string): void {
    this.network.updateFirstPartyHost(newHost);
  }

  setPhase(phase: ScanPhaseName): void {
    if (this.currentPhase !== phase) this.storageSnapshotEpoch++;
    this.currentPhase = phase;
  }

  /** Null means the page session could not verify document identity. */
  navigationAgent() {
    return this.network.navigationAgent();
  }

  topLevelDocumentCount(): number | null {
    return this.documentCommits;
  }

  /** Preserve the last committed HTTP(S) page through a blank or error document. */
  lastWebDestination(): string | null {
    return this.lastWebUrl;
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
    return this.documentCommits ? this.network.topLevelDocumentStatus() : null;
  }

  localResponseMarker(url: string, method: string, service: boolean): string | null {
    return this.network.localResponseMarker(url, method, service);
  }

  noteRouteGap() { this.network.noteRouteGap(); }

  noteChildTarget(kind: "iframe" | "worklet" | "popup" | "crash") {
    this.workers.noteChildTarget(kind);
  }

  markRouteBlocked(url: string, method: string, service = false): void {
    this.network.markRouteBlocked(url, method, service);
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
    const isCurrent = () => epoch === this.storageSnapshotEpoch && isArmActive();
    const sampled = await this.cookies.snapshotPhase(phase, isCurrent);
    if (!sampled || !isCurrent()) return;
    await this.storage.snapshotPhase(phase, isCurrent, () => Boolean(this.documentCommits));
  }

  getOmittedRequestCount(): number {
    return this.network.getOmittedRequestCount();
  }

  getRecordedRequestCount(): number {
    return this.network.getRecordedRequestCount();
  }

  minimalDocumentIssue(lacksContent: boolean) {
    return this.network.minimalDocumentIssue(lacksContent);
  }

  getAttachFailureReason(): string | null {
    return this.attachFailureReason;
  }

  getCacheDisableFailed(): boolean {
    return this.cacheDisableFailed;
  }

  getOmittedWebSocketCount(): number {
    return this.network.getOmittedWebSocketCount();
  }

  getOmittedActiveInputWsFrameCount(): number {
    return this.network.getOmittedActiveInputWsFrameCount();
  }

  getOmittedRedirectKeystrokeHopCount(): number {
    return this.network.getOmittedRedirectKeystrokeHopCount();
  }

  hasIncompleteBeaconPayload(): boolean {
    return this.network.hasIncompleteBeaconPayload();
  }

  getObservedWorkerCount(): number {
    return this.workers.getObservedWorkerCount();
  }

  getObservedDedicatedWorkerCount(): number {
    return this.workers.getObservedDedicatedWorkerCount();
  }

  getObservedSharedWorkerCount(): number {
    return this.workers.getObservedSharedWorkerCount();
  }

  getObservedServiceWorkerCount(): number {
    return this.workers.getObservedServiceWorkerCount();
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
    this.network.handleWorkerNetworkEvent(sessionId, workerType, method, params, channel);
  }

  async attach(signal?: AbortSignal): Promise<boolean> {
    const active = signal ? AbortSignal.any([signal, this.detached.signal]) : this.detached.signal;
    this.attachFailureReason = null;
    this.lastWebUrl = null;
    this.cacheDisableFailed = false;
    try {
      active.throwIfAborted();
      signal?.addEventListener("abort", () => { void this.detach(); }, { once: true, signal: this.detached.signal });
      this.workers.bindPlaywrightWorkerHooks();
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
      const [networkRes, cacheDisableRes, pageRes, , , serviceRes, targetRes] = await waitForScanOperationV3(setup, active);
      this.serviceWorkerDiscoveryFailed = serviceRes.status === "rejected" || targetRes.status === "rejected";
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
        this.network.setClockOrigin(originSec);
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
    return this.network.relativeTimestampMs(ts);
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
      this.network.commitDocument(frame.id, frame.loaderId);
      if (/^https?:\/\//i.test(frame.url) && URL.canParse(frame.url)) this.lastWebUrl = frame.url;
      if (++this.documentCommits > 1) {
        this.storageSnapshotEpoch++;
        this.storage.clearPhases();
      }
    });

    const isCurrent = () => this.cdp === cdp;
    cdp.on("Page.windowOpen", () => {
      if (isCurrent()) this.noteChildTarget("popup");
    });
    this.workers.bindTargetEvents(cdp, isCurrent);
    this.network.bindEvents(cdp, isCurrent);
    this.workers.bindRegistrationEvents(cdp, isCurrent);
  }

  snapshotServiceWorkers() {
    return {
      serviceWorkers: this.buildServiceWorkers(),
      serviceWorkersObserved: Math.max(this.getObservedServiceWorkerCount(), Number(this.network.sawServiceWorker())),
      serviceWorkerTargetIds: new Set(this.workers.serviceWorkerTargetIds),
      serviceWorkerLaunches: this.workers.serviceWorkerLaunches
    };
  }

  /**
   * Read all network evidence in one synchronous turn. CDP stays attached for
   * document changes, but a redirect, dispatch signal or frame arriving during
   * fingerprint readout or DNS must not change just one part of this visit.
   * Payloads are transient inputs to the probes, never part of the report.
   */
  snapshotNetworkEvidence(sourcePageUrl: string, includeTyping: boolean, observer?: BackgroundWorkerNetworkV3 | null) {
    const workers = this.snapshotServiceWorkers();
    const starts = this.documentCommits === 1 ? observer?.verifiedStarts(workers) : undefined;
    const unresolved = this.network.unresolvedInterceptions(starts, observer?.sawServiceWorker());
    const network = this.network.buildNetworkRequests(sourcePageUrl, unresolved);
    const cookieResponses = this.network.cookieResponseIds(network);
    return {
      network,
      shieldsMatchHost: this.network.cnameMatcher(sourcePageUrl, unresolved),
      cookieResponses,
      preconnectionFailures: this.preconnectionFailureCount(),
      omittedRequests: this.getOmittedRequestCount(),
      beaconInputs: this.network.buildBeaconInputs(unresolved),
      incompleteBeaconPayload: this.network.hasIncompleteBeaconPayload(unresolved),
      websockets: this.buildWebSockets(),
      omittedWs: this.getOmittedWebSocketCount(),
      omittedSocketTraffic: this.network.hasOmittedSocketTraffic(),
      omittedActiveInputWsOpenings: this.network.getOmittedActiveInputWsOpeningCount(),
      ...workers,
      serviceWorkerDiscoveryFailed: this.serviceWorkerDiscoveryFailed,
      dedicatedWorkersObserved: this.getObservedDedicatedWorkerCount(),
      sharedWorkersObserved: this.getObservedSharedWorkerCount(),
      unresolvedServiceInterception: unresolved.size > 0,
      childTargetGap: this.workers.childTargetGap,
      unresolvedRoute: this.network.hasUnresolvedRoute(),
      cacheDisableFailed: this.getCacheDisableFailed(),
      keystrokeCandidates: includeTyping ? this.network.buildKeystrokeCandidates(unresolved) : [],
      omittedActiveInputWs: this.getOmittedActiveInputWsFrameCount(),
      omittedUntrackedActiveInputWs: this.network.getOmittedUntrackedActiveInputWsFrameCount(),
      omittedRedirectHops: this.getOmittedRedirectKeystrokeHopCount()
    };
  }

  buildNetworkRequests(sourcePageUrl: string): NetworkRequestV3[] {
    return this.network.buildNetworkRequests(sourcePageUrl);
  }

  preconnectionFailureCount(): number {
    return this.network.preconnectionFailureCount();
  }

  buildBeaconInputs(): BeaconInputV3[] {
    return this.network.buildBeaconInputs();
  }

  buildKeystrokeCandidates(): KeystrokePayloadCandidateV3[] {
    return this.network.buildKeystrokeCandidates();
  }

  buildWebSockets(): WebSocketRecordV3[] {
    return this.network.buildWebSockets();
  }

  buildServiceWorkers(): ServiceWorkerRecordV3[] {
    return this.workers.buildServiceWorkers();
  }

  /**
   * Collect cookies from this visit's browser context,
   * multi-origin storage (`localStorage`, `sessionStorage`, `indexedDB`, `cacheStorage`),
   * and main/iframe/worker fingerprint telemetry snapshots.
   */
  async collectStorageCookiesAndTelemetry(signal?: AbortSignal): Promise<CollectedStorageAndCookiesV3> {
    // Keep the acquisition order. A cancelled read still returns earlier observations.
    const fingerprintEvents: RawFingerprintEventV3[] = [];
    const reading = this.storage.startRead();
    const frameDrops = await reading.readFrames(fingerprintEvents, signal);
    this.scriptCookieAttempts = reading.cookieAttempts;
    const workerDrops = await this.workers.collectTelemetry(fingerprintEvents, signal);
    await reading.readInventories(signal);
    const { cookies, cookieReadSucceeded, rawCmpCookies, cmpCookiePageHostname, omittedCookies } =
      await this.cookies.collect(signal);

    return {
      cookies,
      cookieReadSucceeded,
      rawCmpCookies,
      cmpCookiePageHostname,
      storage: reading.storage,
      storageCoverage: reading.storageCoverage,
      unreadableFingerprintFrames: reading.unreadableFingerprintFrames,
      readableDedicatedWorkers: this.workers.readableDedicatedWorkers,
      fingerprintEvents,
      droppedFingerprintEvents: frameDrops + workerDrops,
      omittedCookies,
      omittedStorage: reading.omittedStorage
    };
  }

  /** One surviving, unpartitioned row for the name and host. Do not
   * infer a setter from a snapshot, even if only one attempt was seen. */
  linkCookieAttempts(cookies: CookieRecordV3[], responses: ReadonlyMap<string, number | null>, writes: number) {
    const supported = this.scriptCookieAttempts.size <= writes;
    const unique = new Map<string, CookieRecordV3 | null>();
    for (const cookie of cookies) {
      const key = JSON.stringify([cookie.domain, cookie.name]);
      unique.set(key, unique.has(key) ? null : cookie);
    }
    for (const [key, cookie] of unique) {
      if (!cookie || cookie.partitionKey !== null) continue;
      const responseId = responses.get(key);
      const scriptAttempt = supported && !cookie.httpOnly && this.scriptCookieAttempts.has(key);
      if (responseId || scriptAttempt) {
        cookie.observations = {
          ...cookie.observations,
          ...(responseId ? { responseId } : {}),
          ...(scriptAttempt ? { scriptAttempt: true } : {})
        };
      }
    }
  }
}

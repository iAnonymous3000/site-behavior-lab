import { createHash } from "node:crypto";
import type { BrowserContext, Request } from "playwright";
import type { DevtoolsChannel, DevtoolsEvent } from "../../devtools-worker-channel";
import { MAX_TRANSIENT_BODY_CHARS, MAX_V3_REQUESTS, type CdpSessionCollectorV3 } from "./cdp-session";

type ServiceTarget = {
  id: string;
  script: string;
  enabled: boolean;
  cacheDisabled: boolean;
  bootstrap: boolean;
  startedAt?: number;
};

type WorkerSnapshot = ReturnType<CdpSessionCollectorV3["snapshotServiceWorkers"]>;

/**
 * The measured page's recursive target channel already holds service workers
 * before the script load. Queue both commands synchronously in the attach
 * event. Chromium may defer their replies until the existing channel resumes
 * the worker. Waiting for a reply before resuming would deadlock startup.
 *
 * A second browser connection witnesses target IDs in this
 * context and attaches to shared workers. A shared worker may already have
 * run by then, so its captured traffic is always a lower bound.
 */
export class BackgroundWorkerNetworkV3 {
  private readonly services = new Map<string, ServiceTarget>();
  private readonly targets = new Set<string>();
  private readonly discovered = new Set<string>();
  private readonly sharedTargets = new Set<string>();
  private readonly sharedSessions = new Set<string>();
  private readonly requests = new Map<string, number>();
  private closed = false;
  private witnessedService = false;
  private channelLost = false;
  private incomplete = false;
  private cacheDisableFailed = false;

  constructor(
    private readonly pageChannel: DevtoolsChannel,
    private readonly discovery: DevtoolsChannel,
    private readonly context: BrowserContext,
    private readonly contextId: string,
    private readonly collector: Pick<CdpSessionCollectorV3, "handleWorkerNetworkEvent">
  ) {
    pageChannel.onEvent(event => this.onPageEvent(event));
    discovery.onEvent(event => this.onDiscoveryEvent(event));
    const lost = () => { this.channelLost = true; };
    pageChannel.onClose(lost);
    discovery.onClose(lost);
  }

  async start(): Promise<void> {
    this.context.on("request", this.onRequest);
    await this.discovery.send("Target.setDiscoverTargets", {
      discover: true, filter: [{ type: "service_worker" }, { type: "shared_worker" }]
    });
  }

  // Playwright witnesses the same browser via a separate session and adds no rows.
  // Compare multiplicities as well as addresses. Retain no additional raw URLs.
  private readonly onRequest = (request: Request) => {
    const worker = request.serviceWorker();
    if (worker) {
      this.witnessedService = true;
      this.count(worker.url(), request.method(), request.url(), -1);
    }
  };

  private count(script: string, method: string, url: string, delta: number): void {
    if (!/^https?:\/\//.test(url) || this.incomplete) return;
    const key = createHash("sha256").update(JSON.stringify([script, method, url])).digest("hex");
    const balance = (this.requests.get(key) ?? 0) + delta;
    if (!balance) this.requests.delete(key);
    else if (this.requests.size >= MAX_V3_REQUESTS) this.incomplete = true;
    else this.requests.set(key, balance);
  }

  private enable(channel: DevtoolsChannel, sessionId: string, target?: ServiceTarget): void {
    void channel.send("Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }, sessionId)
      .then(() => { if (target) target.enabled = true; }, () => { this.incomplete = true; });
    void channel.send("Network.setCacheDisabled", { cacheDisabled: true }, sessionId)
      .then(() => { if (target) target.cacheDisabled = true; }, () => { this.cacheDisableFailed = true; });
  }

  private onPageEvent({ method, params, sessionId }: DevtoolsEvent): void {
    if (this.closed) return;
    if (method === "Target.attachedToTarget") {
      const info = params.targetInfo as Record<string, unknown> | undefined;
      if (info?.type !== "service_worker" || info.browserContextId !== this.contextId) return;
      this.witnessedService = true;
      const id = info.targetId, script = info.url, sid = params.sessionId;
      if (typeof id !== "string" || !id || typeof sid !== "string" || !sid || typeof script !== "string" || !script ||
          this.targets.has(id) || this.services.has(sid)) {
        this.incomplete = true;
        return;
      }
      if (params.waitingForDebugger !== true) this.incomplete = true;
      const target = { id, script, enabled: false, cacheDisabled: false, bootstrap: false };
      this.services.set(sid, target);
      this.targets.add(id);
      this.enable(this.pageChannel, sid, target);
      return;
    }
    if (method === "Target.detachedFromTarget" && this.services.has(String(params.sessionId))) {
      this.incomplete = true;
      this.services.delete(String(params.sessionId));
      return;
    }
    if (!sessionId || !method.startsWith("Network.")) return;
    const target = this.services.get(sessionId);
    if (!target) return;
    if (method === "Network.requestWillBeSent") {
      const request = params.request as Record<string, unknown> | undefined;
      if (typeof request?.url !== "string" || typeof request.method !== "string" ||
          typeof params.requestId !== "string" || !params.requestId) this.incomplete = true;
      else {
        // The service worker's main script uses the target ID as its request ID.
        if (params.requestId === target.id && request.url === target.script && params.type === "Script" && request.method === "GET") {
          if (target.bootstrap) this.incomplete = true;
          target.bootstrap = true;
          const time = params.timestamp;
          if (typeof time === "number" && Number.isFinite(time) && time > 0) target.startedAt = time;
        }
        this.count(target.script, request.method, request.url, 1);
      }
    }
    this.collector.handleWorkerNetworkEvent(sessionId, "service", method, params, this.pageChannel);
  }

  private onDiscoveryEvent({ method, params, sessionId }: DevtoolsEvent): void {
    if (this.closed) return;
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      const info = params.targetInfo as Record<string, unknown> | undefined;
      if (info?.browserContextId !== this.contextId || typeof info.targetId !== "string" || !info.targetId) return;
      const targetId = info.targetId;
      if (info.type === "service_worker") this.discovered.add(targetId);
      if (info.type === "shared_worker" && !this.sharedTargets.has(targetId)) {
        this.sharedTargets.add(targetId);
        void this.discovery.send("Target.attachToTarget", { targetId, flatten: true }).then(reply => {
          const sid = reply.sessionId;
          if (this.closed || typeof sid !== "string" || !sid) return;
          this.sharedSessions.add(sid);
          this.enable(this.discovery, sid);
        }).catch(() => { this.incomplete = true; });
      }
    } else if (method === "Target.detachedFromTarget") {
      this.sharedSessions.delete(String(params.sessionId));
    } else if (sessionId && this.sharedSessions.has(sessionId) && method.startsWith("Network.")) {
      this.collector.handleWorkerNetworkEvent(sessionId, "shared", method, params, this.discovery);
    }
  }

  isChannelLost(): boolean {
    return this.closed || this.channelLost;
  }

  sawServiceWorker(): boolean {
    return this.witnessedService || this.discovered.size > 0;
  }

  // A fresh context has no earlier registrations. Use only CDP's monotonic
  // clock, never the order in which the two DevTools connections delivered events.
  verifiedStarts(snapshot: WorkerSnapshot): ReadonlyMap<string, number> | undefined {
    if (this.isChannelLost() || !this.services.size || this.hasGap(snapshot)) return;
    const starts = new Map<string, number>();
    for (const { script, startedAt } of this.services.values()) {
      if (!startedAt || !URL.canParse(script)) return;
      const { origin, protocol } = new URL(script);
      if (protocol !== "https:" && protocol !== "http:") return;
      starts.set(origin, Math.min(starts.get(origin) ?? Infinity, startedAt));
    }
    return starts;
  }

  hasGap(snapshot: WorkerSnapshot): boolean {
    if (this.closed || this.incomplete || this.sharedTargets.size || this.requests.size ||
        this.discovered.size !== this.targets.size || snapshot.serviceWorkerLaunches !== this.services.size) return true;
    if (snapshot.serviceWorkerTargetIds.size !== this.targets.size) return true;
    if (!this.services.size) return this.sawServiceWorker() || snapshot.serviceWorkersObserved > 0 || snapshot.serviceWorkers.length > 0;
    const scripts = new Set(snapshot.serviceWorkers.map(sw => sw.scriptUrl));
    if (scripts.size !== this.services.size) return true;
    for (const target of this.services.values()) {
      if (!target.enabled || !target.cacheDisabled || !target.bootstrap ||
          !snapshot.serviceWorkerTargetIds.has(target.id) || !this.discovered.has(target.id) ||
          !scripts.delete(target.script)) return true;
    }
    return false;
  }

  hasCacheDisableFailure(): boolean {
    return this.cacheDisableFailed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.context.off("request", this.onRequest);
    this.discovery.close();
  }
}

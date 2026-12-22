import type { BrowserContext, CDPSession, Page } from "playwright";
import {
  buildFingerprintInitScriptV3,
  fingerprintEvidenceV3,
  FINGERPRINT_V3_GLOBAL_KEY,
  type RawFingerprintEventV3,
  type RawFingerprintSnapshotV3
} from "../probes/fingerprint-probe";
import type { FingerprintRealmV3, ServiceWorkerRecordV3 } from "../schema";
import { raceTimeout, safeHostname } from "./cdp-read";

type AttachedWorkerSession = {
  sessionId: string;
  targetType: string;
  realm: FingerprintRealmV3;
};

/** Worker instrumentation, service worker registrations and their interception counts. */
export class CdpWorkersV3 {
  private readonly swScopeByRegistrationId = new Map<string, string>();
  private readonly serviceWorkers = new Map<string, Omit<ServiceWorkerRecordV3, "scope"> & {
    registrationId: string;
    versions: Map<string, string>;
  }>();
  private readonly attachedWorkers = new Map<string, AttachedWorkerSession>();
  private observedDedicatedWorkerCount = 0;
  private observedSharedWorkerCount = 0;
  private observedServiceWorkerCount = 0;
  readonly serviceWorkerTargetIds = new Set<string>();
  serviceWorkerLaunches = 0;
  private readonly instrumentedWorkers = new WeakSet<object>();
  readableDedicatedWorkers = 0;

  constructor(
    private readonly page: Page,
    private readonly context: BrowserContext,
    private readonly signal: AbortSignal
  ) {}

  bindPlaywrightWorkerHooks(): void {
    const injectWorker = (
      worker: { evaluate<R, A>(fn: string | ((arg: A) => R), arg?: A): Promise<R> },
      realm: FingerprintRealmV3
    ) => {
      if (this.signal.aborted || this.instrumentedWorkers.has(worker)) return;
      this.instrumentedWorkers.add(worker);
      if (realm === "dedicated-worker") this.observedDedicatedWorkerCount += 1;
      else if (realm === "shared-worker") this.observedSharedWorkerCount += 1;
      else if (realm === "service-worker") {
        this.observedServiceWorkerCount++;
        this.serviceWorkerLaunches++;
      }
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
    this.signal.addEventListener("abort", () => {
      this.page.off?.("worker", onWorker);
      this.context.off?.("serviceworker", onServiceWorker);
    }, { once: true });
  }

  bindTargetEvents(cdp: CDPSession, isCurrent: () => boolean): void {
    // Track auto-attached child targets (OOPIFs + Dedicated / Shared / Service Workers).
    // Note: With `flatten: true`, Chromium rejects legacy `Target.sendMessageToTarget`;
    // worker instrumentation is performed via Playwright's native `page.on("worker")`
    // and `context.on("serviceworker")` hooks in `bindPlaywrightWorkerHooks()`.
    cdp.on("Target.attachedToTarget", (params) => {
      if (!isCurrent()) return;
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
        else if (type === "service_worker") {
          this.observedServiceWorkerCount++;
          this.serviceWorkerTargetIds.add(String(params.targetInfo.targetId ?? ""));
        }
        this.attachedWorkers.set(sessionId, { sessionId, targetType: type, realm });
      }
    });

    cdp.on("Target.detachedFromTarget", (params) => {
      if (!isCurrent()) return;
      const sessionId = String(params.sessionId ?? "");
      if (sessionId) this.attachedWorkers.delete(sessionId);
    });
  }

  bindRegistrationEvents(cdp: CDPSession, isCurrent: () => boolean): void {
    cdp.on("ServiceWorker.workerRegistrationUpdated", (params) => {
      if (!isCurrent()) return;
      const regs = Array.isArray(params.registrations) ? params.registrations : [];
      for (const reg of regs) {
        const rec = reg as unknown as Record<string, unknown>;
        if (typeof rec.registrationId === "string" && rec.registrationId && typeof rec.scopeURL === "string") {
          this.swScopeByRegistrationId.set(rec.registrationId, rec.scopeURL);
        }
      }
    });

    cdp.on("ServiceWorker.workerVersionUpdated", (params) => {
      if (!isCurrent()) return;
      const versions = Array.isArray(params.versions) ? params.versions : [];
      for (const v of versions) {
        const rec = v as unknown as Record<string, unknown>;
        if (typeof rec.targetId === "string" && rec.targetId) this.serviceWorkerTargetIds.add(rec.targetId);
        const scriptUrl = typeof rec.scriptURL === "string" ? rec.scriptURL : "";
        if (!scriptUrl) continue;
        const host = safeHostname(scriptUrl);
        if (!host) continue;
        const regId = typeof rec.registrationId === "string" ? rec.registrationId : "";
        // The same script can be registered for distinct scopes.
        const key = JSON.stringify([regId, scriptUrl]);
        const existing = this.serviceWorkers.get(key);
        // A waiting update shares the current controller's registration and
        // script URL. Only a change to that version can retire the controller.
        const versions = existing?.versions ?? new Map<string, string>();
        const id = typeof rec.versionId === "string" ? rec.versionId : "";
        const status = typeof rec.status === "string" ? rec.status : "unknown";
        if (status === "redundant") versions.delete(id);
        else versions.set(id, status);
        const states = [...versions.values()];
        this.serviceWorkers.set(key, {
          registrationId: regId,
          scriptUrl,
          domain: host,
          versions,
          state: states.includes("activated") ? "activated" : states.at(-1) ?? status,
          interceptedRequests: existing?.interceptedRequests ?? 0
        });
      }
    });
  }

  recordInterception(client: string): void {
    // The response flag identifies a worker, not its script. A document
    // may already be controlled when a narrower scope registers. Keep
    // ambiguous responses on their network rows without guessing a script.
    if (!client) return;
    let match: { interceptedRequests: number } | undefined;
    for (const sw of this.serviceWorkers.values()) {
      if (sw.state !== "activated") continue;
      // Version and registration events can arrive in either order. A
      // script's directory need not match its registered scope.
      const scope = this.swScopeByRegistrationId.get(sw.registrationId);
      if (!scope) {
        if (sw.domain === safeHostname(client)) return;
        continue;
      }
      if (!client.startsWith(scope)) continue;
      if (match) return;
      match = sw;
    }
    if (match) match.interceptedRequests++;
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
    return Math.max(this.serviceWorkerTargetIds.size, this.observedServiceWorkerCount, this.serviceWorkers.size);
  }

  buildServiceWorkers(): ServiceWorkerRecordV3[] {
    return [...this.serviceWorkers.values()].map(({ registrationId, versions: _versions, ...worker }) => ({
      ...worker, scope: this.swScopeByRegistrationId.get(registrationId) ?? ""
    }))
      .sort((a, b) => a.scriptUrl.localeCompare(b.scriptUrl));
  }

  async collectTelemetry(fingerprintEvents: RawFingerprintEventV3[], signal?: AbortSignal): Promise<number> {
    this.readableDedicatedWorkers = 0;
    let droppedFingerprintEvents = 0;
    const dedicated = signal?.aborted ? [] : this.page.workers();
    const allWorkers = signal?.aborted ? [] : [...dedicated, ...this.context.serviceWorkers()];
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
        if (wSnap && Array.isArray(wSnap.events) && Number.isSafeInteger(wSnap.droppedEvents) && wSnap.droppedEvents >= 0) {
          for (const ev of fingerprintEvidenceV3(wSnap)) {
            if (ev.detail && ev.detail.cid !== undefined && ev.detail.ctx === undefined) {
              fingerprintEvents.push({ ...ev, detail: { ...ev.detail, ctx: `worker:${workerIdx}` } });
            } else {
              fingerprintEvents.push(ev);
            }
          }
          droppedFingerprintEvents += wSnap.droppedEvents;
          if (workerIdx < dedicated.length) this.readableDedicatedWorkers++;
        }
      } catch {}
    }
    return droppedFingerprintEvents;
  }
}

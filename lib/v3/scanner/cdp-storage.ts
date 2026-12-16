import type { Page } from "playwright";
import { partyKey } from "../../domain-utils";
import { attributeDomainV3 } from "../entity-catalog";
import {
  FINGERPRINT_V3_GLOBAL_KEY,
  type RawFingerprintEventV3,
  type RawFingerprintSnapshotV3
} from "../probes/fingerprint-probe";
import type { ScanPhaseName, StorageRecordV3 } from "../schema";
import { raceTimeout, safeHostname, type CdpReadSourceV3 } from "./cdp-read";

export const MAX_V3_STORAGE = 1_000;
const FRAME_EVAL_TIMEOUT_MS = 5_000;
type StorageSource = Pick<CdpReadSourceV3, "page" | "cdp" | "firstPartyReg" | "currentPhase">;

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

/** Each navigation starts a new first-observation history for document storage. */
export class CdpStorageV3 {
  private readonly firstSeenStoragePhase = new Map<string, ScanPhaseName>();

  constructor(private readonly source: StorageSource) {}

  clearPhases(): void {
    this.firstSeenStoragePhase.clear();
  }

  async snapshotPhase(phase: ScanPhaseName, isCurrent: () => boolean, hasDocument: () => boolean): Promise<void> {
    for (const frame of this.source.page.frames().slice(0, 12)) {
      if (!isCurrent()) return;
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
          if (!isCurrent() || frame.isDetached() || this.source.page.isClosed()) return;
          for (const k of snap.local) {
            const sk = `${origin}|localStorage|${k}`;
            if (!this.firstSeenStoragePhase.has(sk)) this.firstSeenStoragePhase.set(sk, phase);
          }
          for (const k of snap.session) {
            const sk = `${origin}|sessionStorage|${k}`;
            if (!this.firstSeenStoragePhase.has(sk)) this.firstSeenStoragePhase.set(sk, phase);
          }
        };
        if (phase === "passive-load" && hasDocument() && frame === this.source.page.mainFrame()) {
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

  startRead(): StorageRead {
    return new StorageRead(this.source, this.firstSeenStoragePhase);
  }
}

/** A single final read. Its inventory and partition counts never carry over to another read. */
class StorageRead {
  readonly storage: StorageRecordV3[] = [];
  omittedStorage = 0;
  private readonly frameOrigins = new Set<string>();
  private readonly seenStorageKeys = new Set<string>();
  readonly storageCoverage: StorageReadCoverageV3 = {
    localStorage: { attempted: 0, succeeded: 0, failed: 0 },
    sessionStorage: { attempted: 0, succeeded: 0, failed: 0 },
    indexedDB: { attempted: 0, succeeded: 0, failed: 0 },
    cacheStorage: { attempted: 0, succeeded: 0, failed: 0 }
  };

  constructor(
    private readonly source: StorageSource,
    private readonly firstSeenStoragePhase: ReadonlyMap<string, ScanPhaseName>
  ) {}

  private pushStorage(rec: StorageRecordV3, partitionKey: string): void {
    const dedupKey = `${partitionKey}|${rec.area}|${rec.keyOrStore}`;
    if (this.seenStorageKeys.has(dedupKey)) return;
    this.seenStorageKeys.add(dedupKey);
    if (this.storage.length >= MAX_V3_STORAGE) {
      this.omittedStorage += 1;
      return;
    }
    this.storage.push(rec);
  }

  private resolveFramePartitionKey(frame: ReturnType<Page["frames"]>[number], origin: string): string {
    let hasCrossSiteAncestor = false;
    try {
      let parent = typeof frame.parentFrame === "function" ? frame.parentFrame() : null;
      while (parent) {
        const pHost = safeHostname(parent.url());
        if (pHost && partyKey(pHost).toLowerCase() !== this.source.firstPartyReg) {
          hasCrossSiteAncestor = true;
          break;
        }
        parent = typeof parent.parentFrame === "function" ? parent.parentFrame() : null;
      }
    } catch {
      // Detached parent frame
    }
    return `${origin}|${hasCrossSiteAncestor ? "cross-site-ancestor" : "same-site"}`;
  }

  async readFrames(fingerprintEvents: RawFingerprintEventV3[], signal?: AbortSignal): Promise<number> {
    const { frameOrigins, storageCoverage } = this;
    const seenOmissionPartitions = new Set<string>();
    let droppedFingerprintEvents = 0;
    const frames = signal?.aborted ? [] : this.source.page.frames();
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
      const thirdParty = reg !== this.source.firstPartyReg;
      const entity = attributeDomainV3(host, { registrableDomain: reg });
      const partitionKey = this.resolveFramePartitionKey(frame, origin);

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
          this.pushStorage(
            {
              origin,
              domain: host,
              thirdParty,
              area: "localStorage",
              keyOrStore: item.key,
              valueBytes: item.bytes,
              phase: this.firstSeenStoragePhase.get(`${origin}|localStorage|${item.key}`) ?? this.source.currentPhase,
              entity
            },
            partitionKey
          );
        }
        if (typeof snapshot.localOmitted === "number" && snapshot.localOmitted > 0) {
          const omitKey = `${partitionKey}|localStorage`;
          if (!seenOmissionPartitions.has(omitKey)) {
            seenOmissionPartitions.add(omitKey);
            this.omittedStorage += snapshot.localOmitted;
          }
        }
        for (const item of snapshot.session) {
          this.pushStorage(
            {
              origin,
              domain: host,
              thirdParty,
              area: "sessionStorage",
              keyOrStore: item.key,
              valueBytes: item.bytes,
              phase: this.firstSeenStoragePhase.get(`${origin}|sessionStorage|${item.key}`) ?? this.source.currentPhase,
              entity
            },
            partitionKey
          );
        }
        if (typeof snapshot.sessionOmitted === "number" && snapshot.sessionOmitted > 0) {
          const omitKey = `${partitionKey}|sessionStorage`;
          if (!seenOmissionPartitions.has(omitKey)) {
            seenOmissionPartitions.add(omitKey);
            this.omittedStorage += snapshot.sessionOmitted;
          }
        }
      } catch {
        // Cross-origin frame detached or navigation in progress
        storageCoverage.localStorage.failed += 1;
        storageCoverage.sessionStorage.failed += 1;
      }
    }
    return droppedFingerprintEvents;
  }

  async readInventories(signal?: AbortSignal): Promise<void> {
    const { frameOrigins, storageCoverage } = this;
    if (this.source.cdp) {
      for (const origin of frameOrigins) {
        if (signal?.aborted) break;
        const host = safeHostname(origin);
        if (!host) continue;
        const reg = partyKey(host).toLowerCase();
        const thirdParty = reg !== this.source.firstPartyReg;
        const entity = attributeDomainV3(host, { registrableDomain: reg });

        storageCoverage.indexedDB.attempted += 1;
        try {
          const idb = await raceTimeout(
            this.source.cdp.send("IndexedDB.requestDatabaseNames", { securityOrigin: origin }) as Promise<{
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
              this.omittedStorage += dbNames.length - 50;
            }
            for (const dbName of dbNames.slice(0, 50)) {
              this.pushStorage(
                {
                  origin,
                  domain: host,
                  thirdParty,
                  area: "indexedDB",
                  keyOrStore: dbName,
                  valueBytes: null,
                  phase: this.source.currentPhase,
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
            this.source.cdp.send("CacheStorage.requestCacheNames", { securityOrigin: origin }) as Promise<{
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
              this.omittedStorage += cacheNames.length - 50;
            }
            for (const cacheName of cacheNames.slice(0, 50)) {
              this.pushStorage(
                {
                  origin,
                  domain: host,
                  thirdParty,
                  area: "cacheStorage",
                  keyOrStore: cacheName,
                  valueBytes: null,
                  phase: this.source.currentPhase,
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
  }
}

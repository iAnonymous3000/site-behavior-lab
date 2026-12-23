import type { Frame } from "playwright";
import { readFrameBatch } from "../../frame-reads";
import { partyKey } from "../../domain-utils";
import { MAX_STORAGE_KEY_CHARS } from "../capture-limits";
import { attributeDomainV3 } from "../entity-catalog";
import {
  fingerprintEvidenceV3,
  FINGERPRINT_V3_GLOBAL_KEY,
  type RawFingerprintEventV3,
  type RawFingerprintSnapshotV3
} from "../probes/fingerprint-probe";
import type { ScanPhaseName, StorageRecordV3 } from "../schema";
import { raceTimeout, safeHostname, type CdpReadSourceV3 } from "./cdp-read";
import { readStoragePartitionsV3, type StorageFrame } from "./cdp-storage-partitions";
import { waitForScanOperationV3 } from "./wait-for-operation";

export const MAX_V3_STORAGE = 1_000;
const FRAME_EVAL_TIMEOUT_MS = 5_000;

async function frameSnapshot({ frame, url }: StorageFrame) {
  if (!/^https?:\/\//.test(url)) {
    // srcdoc and inherited origins can execute scripts without a
    // separately attributable storage partition.
    const fp = await frame.evaluate(
      key => (globalThis as Record<string, unknown>)[key] as RawFingerprintSnapshotV3 | undefined,
      FINGERPRINT_V3_GLOBAL_KEY
    );
    return { fp, storage: null };
  }
  const storage = await frame.evaluate(
    ({ key, limit }: { key: string; limit: number }) => {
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
            if (k.length > limit) { localOmitted++; continue; }
            const v = window.localStorage.getItem(k);
            if (v === null) throw new Error("Storage changed during enumeration");
            local.push({ key: k, bytes: encoder.encode(v).byteLength });
          }
        }
        localOmitted += totalLocal - localLimit;
        localOk = true;
      } catch {}
      try {
        const totalSession = window.sessionStorage.length;
        const sessionLimit = Math.min(totalSession, 200);
        for (let i = 0; i < sessionLimit; i++) {
          const k = window.sessionStorage.key(i);
          if (k !== null) {
            if (k.length > limit) { sessionOmitted++; continue; }
            const v = window.sessionStorage.getItem(k);
            if (v === null) throw new Error("Storage changed during enumeration");
            session.push({ key: k, bytes: encoder.encode(v).byteLength });
          }
        }
        sessionOmitted += totalSession - sessionLimit;
        sessionOk = true;
      } catch {}
      return {
        opaque: self.origin === "null",
        fp,
        local,
        session,
        localOmitted,
        sessionOmitted,
        localOk,
        sessionOk
      };
    },
    { key: FINGERPRINT_V3_GLOBAL_KEY, limit: MAX_STORAGE_KEY_CHARS }
  );
  return { fp: storage?.fp, storage };
}
// Distinguish an A-B-A chain from A-A even for the same key name. This
// history is limited to the document APIs, which supply no CDP storage key.
function documentPartition(frame: Frame, origin: string): string {
  const site = (url: URL) => url.protocol + "//" + partyKey(url.hostname).toLowerCase();
  const ownSite = site(new URL(origin));
  try {
    let parent = frame.parentFrame?.();
    while (parent) {
      if (site(new URL(parent.url())) !== ownSite) return origin + "|cross-site";
      parent = parent.parentFrame?.();
    }
  } catch {
    return origin + "|unknown";
  }
  return origin + "|same-site";
}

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

  constructor(private readonly source: CdpReadSourceV3) {}

  clearPhases(): void {
    this.firstSeenStoragePhase.clear();
  }

  async snapshotPhase(phase: ScanPhaseName, isCurrent: () => boolean, hasDocument: () => boolean): Promise<void> {
    await Promise.all(this.source.page.frames().slice(0, 12).map(async frame => {
      if (!isCurrent()) return;
      const frameUrl = frame.url();
      if (!frameUrl.startsWith("http://") && !frameUrl.startsWith("https://")) return;
      let origin: string;
      try {
        origin = new URL(frameUrl).origin;
      } catch {
        return;
      }
      try {
        const pending = frame.evaluate((limit: number) => {
          const local: string[] = [];
          const session: string[] = [];
          try {
            for (let i = 0; i < Math.min(window.localStorage.length, 200); i++) {
              const k = window.localStorage.key(i);
              if (k !== null && k.length <= limit) local.push(k);
            }
          } catch {}
          try {
            for (let i = 0; i < Math.min(window.sessionStorage.length, 200); i++) {
              const k = window.sessionStorage.key(i);
              if (k !== null && k.length <= limit) session.push(k);
            }
          } catch {}
          return { local, session };
        }, MAX_STORAGE_KEY_CHARS);
        const remember = (snap: Awaited<typeof pending>) => {
          if (!isCurrent() || frame.isDetached() || frame.url() !== frameUrl || this.source.page.isClosed()) return;
          const partition = documentPartition(frame, origin);
          for (const k of snap.local) {
            const sk = `${partition}|localStorage|${k}`;
            if (!this.firstSeenStoragePhase.has(sk)) this.firstSeenStoragePhase.set(sk, phase);
          }
          for (const k of snap.session) {
            const sk = `${partition}|sessionStorage|${k}`;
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
    }));
  }

  startRead(): StorageRead {
    return new StorageRead(this.source, this.firstSeenStoragePhase);
  }
}

/** A single final read. Its inventory and partition counts never carry over to another read. */
class StorageRead {
  /** Only document events have a frame whose host we can check. */
  readonly cookieAttempts = new Set<string>();
  readonly storage: StorageRecordV3[] = [];
  omittedStorage = 0;
  unreadableFingerprintFrames = 0;
  private readonly frames: StorageFrame[] = [];
  private readonly seenStorageKeys = new Set<string>();
  readonly storageCoverage: StorageReadCoverageV3 = {
    localStorage: { attempted: 0, succeeded: 0, failed: 0 },
    sessionStorage: { attempted: 0, succeeded: 0, failed: 0 },
    indexedDB: { attempted: 0, succeeded: 0, failed: 0 },
    cacheStorage: { attempted: 0, succeeded: 0, failed: 0 }
  };

  constructor(
    private readonly source: CdpReadSourceV3,
    private readonly firstSeenStoragePhase: ReadonlyMap<string, ScanPhaseName>
  ) {}

  private pushStorage(rec: StorageRecordV3, partitionKey: string): void {
    if (rec.keyOrStore.length > MAX_STORAGE_KEY_CHARS) {
      this.omittedStorage++;
      return;
    }
    const dedupKey = `${partitionKey}|${rec.area}|${rec.keyOrStore}`;
    if (this.seenStorageKeys.has(dedupKey)) return;
    this.seenStorageKeys.add(dedupKey);
    if (this.storage.length >= MAX_V3_STORAGE) {
      this.omittedStorage += 1;
      return;
    }
    this.storage.push(rec);
  }

  async readFrames(fingerprintEvents: RawFingerprintEventV3[], signal?: AbortSignal): Promise<number> {
    const { storageCoverage } = this;
    const seenOmissionPartitions = new Set<string>();
    let droppedFingerprintEvents = 0;
    const readFingerprint = (fp: RawFingerprintSnapshotV3 | undefined, frameIdx: number, host?: string) => {
      if (!fp || !Array.isArray(fp.events) || !Number.isSafeInteger(fp.droppedEvents) || fp.droppedEvents < 0) {
        this.unreadableFingerprintFrames++;
        return;
      }
      for (const ev of fingerprintEvidenceV3(fp)) {
        if (host && ev.api === "document.cookie.write" && this.cookieAttempts.size < 500 &&
            typeof ev.detail?.cookieName === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(ev.detail.cookieName)) {
          this.cookieAttempts.add(JSON.stringify([host, ev.detail.cookieName]));
        }
        if (ev.detail && ev.detail.cid !== undefined && ev.detail.ctx === undefined) {
          fingerprintEvents.push({ ...ev, detail: { ...ev.detail, ctx: `frame:${frameIdx}` } });
        } else fingerprintEvents.push(ev);
      }
      droppedFingerprintEvents += fp.droppedEvents;
    };
    const frames: StorageFrame[] = (signal?.aborted ? [] : this.source.page.frames()).map(frame => ({ frame, url: frame.url() }));
    const results = await readFrameBatch(frames, frameSnapshot, FRAME_EVAL_TIMEOUT_MS, signal);
    for (const [frameIdx, entry] of frames.entries()) {
      const { frame, url: frameUrl } = entry;
      const result = results[frameIdx];
      if (!/^https?:\/\//.test(frameUrl)) {
        readFingerprint(result?.fp, frameIdx);
        continue;
      }
      let origin: string;
      let host: string;
      try {
        const parsed = new URL(frameUrl);
        origin = parsed.origin;
        host = parsed.hostname.toLowerCase();
        this.frames.push(entry);
      } catch {
        this.unreadableFingerprintFrames++;
        continue;
      }
      const reg = partyKey(host).toLowerCase();
      const thirdParty = reg !== this.source.firstPartyReg;
      const entity = attributeDomainV3(host, { registrableDomain: reg });
      const partitionKey = documentPartition(frame, origin);

      storageCoverage.localStorage.attempted += 1;
      storageCoverage.sessionStorage.attempted += 1;
      try {
        const snapshot = result?.storage;
        if (!snapshot || frame.url() !== frameUrl || frame.isDetached?.()) {
          this.unreadableFingerprintFrames++;
          storageCoverage.localStorage.failed += 1;
          storageCoverage.sessionStorage.failed += 1;
          continue;
        }
        if (snapshot.opaque && !snapshot.localOk && !snapshot.sessionOk) entry.opaque = true;
        if (snapshot.localOk) storageCoverage.localStorage.succeeded += 1;
        else storageCoverage.localStorage.failed += 1;
        if (snapshot.sessionOk) storageCoverage.sessionStorage.succeeded += 1;
        else storageCoverage.sessionStorage.failed += 1;

        readFingerprint(snapshot.fp, frameIdx, frame.url() === frameUrl ? host : undefined);
        for (const item of snapshot.local) {
          this.pushStorage(
            {
              origin,
              domain: host,
              thirdParty,
              area: "localStorage",
              keyOrStore: item.key,
              valueBytes: item.bytes,
              phase: this.firstSeenStoragePhase.get(`${partitionKey}|localStorage|${item.key}`) ?? this.source.currentPhase,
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
              phase: this.firstSeenStoragePhase.get(`${partitionKey}|sessionStorage|${item.key}`) ?? this.source.currentPhase,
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
        this.unreadableFingerprintFrames++;
        storageCoverage.localStorage.failed += 1;
        storageCoverage.sessionStorage.failed += 1;
      }
    }
    return droppedFingerprintEvents;
  }

  async readInventories(caller?: AbortSignal): Promise<void> {
    // One deadline across the whole inventory, even on pages with many frames.
    const deadline = AbortSignal.timeout(5_000);
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
    const missing = await readStoragePartitionsV3(this.source, this.frames, signal, async (session, origin, scope) => {
      const host = safeHostname(origin);
      const reg = partyKey(host).toLowerCase();
      const thirdParty = reg !== this.source.firstPartyReg;
      const entity = attributeDomainV3(host, { registrableDomain: reg });
      const partition = "storageKey" in scope ? scope.storageKey : origin + "/";

      for (const area of ["indexedDB", "cacheStorage"] as const) {
        const stats = this.storageCoverage[area];
        stats.attempted++;
        try {
          signal.throwIfAborted();
          const names = area === "indexedDB"
            ? (await waitForScanOperationV3(session.send("IndexedDB.requestDatabaseNames", scope), signal)).databaseNames
            : (await waitForScanOperationV3(session.send("CacheStorage.requestCacheNames", scope), signal)).caches
                .map(cache => cache.cacheName);
          if (!Array.isArray(names) || !names.every(name => typeof name === "string")) {
            stats.failed++;
            continue;
          }
          stats.succeeded++;
          this.omittedStorage += Math.max(0, names.length - 50);
          for (const keyOrStore of names.slice(0, 50)) {
            this.pushStorage({
              origin, domain: host, thirdParty, area, keyOrStore,
              valueBytes: null, phase: this.source.currentPhase, entity
            }, partition);
          }
        } catch {
          stats.failed++;
        }
      }
    }, () => {
      // An opaque origin has no storage to inspect. Remove the failed DOM
      // reads only when the browser independently confirms that origin.
      for (const stats of [this.storageCoverage.localStorage, this.storageCoverage.sessionStorage]) {
        stats.attempted--;
        stats.failed--;
      }
    });
    for (const family of [this.storageCoverage.indexedDB, this.storageCoverage.cacheStorage]) {
      family.attempted += missing;
      family.failed += missing;
    }
  }
}

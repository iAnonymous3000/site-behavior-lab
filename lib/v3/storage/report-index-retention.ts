import { parseStrictJson } from "../../strict-json";
import { sha256Hex } from "../../sha256";
import { reportV3Digest } from "../redaction";
import { canonicalReportExpiryV3, parseReportExpiryMsV3 } from "../report-expiry";
import type { IndexedReportVisibilityV3, ScanReportV3 } from "../schema";
import {
  deleteCachedReportPdfsV3,
  EXPIRING_RETENTION_BLOB_PREFIX_V3,
  expiringRetentionBlobKeyV3,
  isValidReportBlobKeyForIdV3,
  reportBlobKeyV3,
  SHARE_REPORT_PREFIX_V3,
  type BlobStoreV3
} from "./blob-store";
import {
  EXPIRED_REPORT_SQL,
  EXPIRY_UTC,
  expiryUtcSql,
  type RunSerializedWrite,
  type SqlExecutorV3
} from "./report-index-sql";

const PRUNE_PROGRESS = "retention_sweep_v1";
// Outside the lease prefix. A replacement SQLite index may recover the listing
// position here. Neither this hint nor a continuation token authorizes deletion.
const LEASE_POSITION_KEY = "v3/retention/lease-position-v1.json";
const LEASE_PAGE_SIZE = 200;
const LEASE_PAGES_PER_PASS = 10;
const MAX_CURSOR_CHARS = 8_192;
type LeasePosition = { cursor?: string; resumeAt?: string };
type PruneProgress = {
  indexedAfter?: string;
  tombstoneAfter?: string;
  leases?: LeasePosition;
  start?: "leases" | "tombstones";
};
export type PruneStore = Pick<BlobStoreV3, "delete"> & Partial<Pick<BlobStoreV3, "getJson" | "putJson" | "listKeys">>;

function boundedCursor(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_CURSOR_CHARS ? value : undefined;
}

function leasePosition(value: unknown): LeasePosition | undefined {
  if (!value || typeof value !== "object") return;
  const position = value as LeasePosition;
  const cursor = boundedCursor(position.cursor);
  const resumeAt = typeof position.resumeAt === "string" && /^[a-f0-9]{64}$/.test(position.resumeAt)
    ? position.resumeAt : undefined;
  return cursor || resumeAt ? { cursor, resumeAt } : undefined;
}

function readPruneProgress(raw: string | null): PruneProgress {
  if (!raw) return {};
  try {
    const state = parseStrictJson(raw) as PruneProgress;
    return {
      indexedAfter: boundedCursor(state.indexedAfter),
      tombstoneAfter: boundedCursor(state.tombstoneAfter),
      leases: leasePosition(state.leases),
      start: state.start === "leases" || state.start === "tombstones" ? state.start : undefined
    };
  } catch {
    return {};
  }
}

/** Blob work stays outside the transactions used for row deletion and progress updates. */
export class ReportIndexRetention {
  private readonly db: SqlExecutorV3;
  private readonly runSerializedWrite: RunSerializedWrite;

  constructor(db: SqlExecutorV3, runSerializedWrite: RunSerializedWrite) {
    this.db = db;
    this.runSerializedWrite = runSerializedWrite;
  }

  async deleteExpiredRows(nowIso: string): Promise<number> {
    const nowMs = parseReportExpiryMsV3(nowIso);
    if (!Number.isFinite(nowMs)) return 0;
    const now = new Date(nowMs).toISOString();
    const args = [now, now];
    return this.runSerializedWrite(async () => {
      await this.db.run(
        `INSERT INTO expired_corpus_reports (report_id, expires_at)
         SELECT report_id, ${EXPIRY_UTC} FROM reports
         WHERE visibility = 'corpus' AND ${EXPIRED_REPORT_SQL}
         ON CONFLICT(report_id) DO UPDATE SET expires_at = excluded.expires_at`,
        args
      );
      await this.db.run(
        `DELETE FROM report_entities WHERE report_id IN (SELECT report_id FROM reports WHERE ${EXPIRED_REPORT_SQL})`,
        args
      );
      await this.db.run(
        `DELETE FROM report_beacons WHERE report_id IN (SELECT report_id FROM reports WHERE ${EXPIRED_REPORT_SQL})`,
        args
      );
      const res = await this.db.run(`DELETE FROM reports WHERE ${EXPIRED_REPORT_SQL}`, args);
      return res.changes;
    });
  }

  async deleteReportRows(reportId: string): Promise<number> {
    return this.runSerializedWrite(async () => {
      await this.db.run(`DELETE FROM report_entities WHERE report_id = ?`, [reportId]);
      await this.db.run(`DELETE FROM report_beacons WHERE report_id = ?`, [reportId]);
      const res = await this.db.run(`DELETE FROM reports WHERE report_id = ?`, [reportId]);
      return res.changes;
    });
  }

  private async deleteExpiredReportRows(
    reportId: string,
    visibility: IndexedReportVisibilityV3,
    expiresAt: string | null
  ): Promise<number> {
    return this.runSerializedWrite(async () => {
      if (visibility === "corpus" && expiresAt !== null) {
        await this.db.run(
          `INSERT INTO expired_corpus_reports (report_id, expires_at) VALUES (?, ?)
           ON CONFLICT(report_id) DO UPDATE SET expires_at = excluded.expires_at`,
          [reportId, canonicalReportExpiryV3(expiresAt)]
        );
      }
      await this.db.run(`DELETE FROM report_entities WHERE report_id = ?`, [reportId]);
      await this.db.run(`DELETE FROM report_beacons WHERE report_id = ?`, [reportId]);
      const res = await this.db.run(`DELETE FROM reports WHERE report_id = ?`, [reportId]);
      return res.changes;
    });
  }

  async pruneExpiredReports(
    blobStore: PruneStore,
    nowIso: string,
    limit: number
  ): Promise<number> {
    const nowMs = parseReportExpiryMsV3(nowIso);
    if (!Number.isFinite(nowMs)) return 0;
    const now = new Date(nowMs).toISOString();
    let remaining = Math.max(1, Math.min(500, Math.trunc(limit) || 1));
    let removed = 0;
    const saved = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = ?`, [PRUNE_PROGRESS]
    );
    const progress = readPruneProgress(saved?.value ?? null);
    const canList = Boolean(blobStore.getJson && blobStore.listKeys);
    const backup = canList && this.db.supportsTransactions !== false && Boolean(blobStore.putJson);
    const sharedPosition = async () => {
      const raw = await blobStore.getJson!(LEASE_POSITION_KEY);
      // Allow JSON's six-character escape form without accepting an arbitrary
      // metadata document as a continuation hint.
      if (!raw || raw.length > 6 * MAX_CURSOR_CHARS + 128) return;
      try {
        return leasePosition(parseStrictJson(raw));
      } catch {
        return;
      }
    };
    // D1 already persists this position across containers. For an ephemeral
    // SQLite index, consult shared storage only on the first pass.
    if (backup && !saved) {
      try {
        progress.leases = await sharedPosition();
      } catch {
        // An unreadable hint restarts the listing. Never infer an expiry from it.
      }
    }
    const initialPosition = progress.leases;

    const deleteBlobs = async (reportId: string, key: string, reportDigest?: string) => {
      // A damaged or stale expiry row must never authorize deletion of
      // permanent evidence, another report, or an arbitrary object key.
      if (!key.startsWith(SHARE_REPORT_PREFIX_V3) || !isValidReportBlobKeyForIdV3(reportId, key)) {
        throw new Error("Invalid expiring report key");
      }
      await deleteCachedReportPdfsV3(blobStore, reportId, { reportDigest });
      await blobStore.delete(key);
      const legacyKey = reportBlobKeyV3(reportId);
      if (key !== legacyKey) await blobStore.delete(legacyKey);
      await blobStore.delete(expiringRetentionBlobKeyV3(reportId));
    };

    const indexed = async () => {
      const rows = await this.db.all<{
        report_id: string;
        r2_key: string;
        visibility: IndexedReportVisibilityV3;
        expires_at: string;
        report_digest: string;
      }>(
        `SELECT report_id, r2_key, visibility, expires_at, report_digest FROM reports
         WHERE ${EXPIRED_REPORT_SQL} AND report_id > ?
         ORDER BY report_id LIMIT ?`,
        [now, now, progress.indexedAfter ?? "", remaining + 1]
      );
      progress.indexedAfter = undefined;
      if (rows.length > remaining) {
        rows.pop();
        progress.indexedAfter = rows[rows.length - 1].report_id;
      }
      for (const row of rows) {
        remaining--;
        try {
          await deleteBlobs(row.report_id, row.r2_key, row.report_digest);
          removed += await this.deleteExpiredReportRows(row.report_id, row.visibility, row.expires_at);
        } catch {
          // Advance past a broken object so it cannot hide later expirations.
        }
      }
    };

    const deleteUnindexed = async (reportId: string, requireReport: boolean) => {
      const key = reportBlobKeyV3(reportId);
      // With a verified expired lease, the GET only helps identify PDF keys.
      // An unreadable report (including an oversized one) must still expire.
      // A tombstone, by contrast, outlives the blob and needs a positive read.
      const raw = requireReport
        ? await blobStore.getJson!(key)
        : await blobStore.getJson!(key).catch(() => null);
      if (requireReport && raw === null) return;
      remaining--;
      let digest: string | undefined;
      if (raw !== null) {
        try {
          const report = parseStrictJson(raw) as ScanReportV3;
          if (report?.schemaVersion === 3) digest = reportV3Digest(report);
        } catch {
          // PDF prefix listing also covers reports whose JSON cannot be parsed.
        }
      }
      await deleteBlobs(reportId, key, digest);
      removed++;
    };

    const leases = async () => {
      if (!blobStore.listKeys || !blobStore.getJson) return;
      const seen = new Set<string>();
      for (let page = 0; page < LEASE_PAGES_PER_PASS && remaining; page++) {
        const { cursor, resumeAt } = progress.leases ?? {};
        let listed;
        try {
          listed = await blobStore.listKeys(EXPIRING_RETENTION_BLOB_PREFIX_V3, { limit: LEASE_PAGE_SIZE, cursor });
        } catch {
          // A provider can expire an opaque continuation token between passes.
          // Restart once, within the same page budget. A mid-pass list failure
          // retains the last successful page's continuation for the next pass.
          if (page === 0 && cursor) {
            progress.leases = undefined;
            continue;
          }
          break;
        }
        if (cursor) seen.add(cursor);
        const next = boundedCursor(listed.cursor);
        // Resume an interrupted page with its input cursor and a hash of the
        // first unprocessed key. Replay the page if that key disappeared.
        const keys = listed.keys;
        const start = resumeAt ? Math.max(0, keys.findIndex(key => sha256Hex(key) === resumeAt)) : 0;
        const ids = keys.slice(start).flatMap(key =>
          /^v3\/retention\/expiring\/(\d{8}-[a-f0-9]{16,64})\.json$/.exec(key)?.[1] ?? []
        );
        const indexedIds = new Set((ids.length ? await this.db.all<{ report_id: string }>(
          `SELECT report_id FROM reports WHERE report_id IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(ids)]
        ) : []).map(row => row.report_id));
        for (let i = 0; i < ids.length; i++) {
          const reportId = ids[i];
          if (indexedIds.has(reportId)) continue;
          const leaseKey = expiringRetentionBlobKeyV3(reportId);
          try {
            const raw = await blobStore.getJson(leaseKey);
            if (!raw) continue;
            const lease = parseStrictJson(raw) as { reportId?: unknown; expiresAt?: unknown };
            if (lease?.reportId !== reportId || typeof lease.expiresAt !== "string") continue;
            const deadline = parseReportExpiryMsV3(lease.expiresAt);
            if (!Number.isFinite(deadline) || deadline > nowMs) continue;
            await deleteUnindexed(reportId, false);
          } catch {
            // Never discard the lease before all corresponding blobs are gone.
          }
          if (!remaining && i + 1 < ids.length) {
            progress.leases = { cursor, resumeAt: sha256Hex(expiringRetentionBlobKeyV3(ids[i + 1])) };
            return;
          }
        }
        progress.leases = next && !seen.has(next) ? { cursor: next } : undefined;
        if (!progress.leases) break;
      }
    };

    const tombstones = async () => {
      if (!canList) return;
      const rows = await this.db.all<{ report_id: string }>(
        `SELECT t.report_id FROM expired_corpus_reports t
         WHERE t.report_id > ? AND ${expiryUtcSql("t.expires_at")} <= ?
           AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.report_id = t.report_id)
         ORDER BY t.report_id LIMIT ?`,
        [progress.tombstoneAfter ?? "", now, LEASE_PAGE_SIZE + 1]
      );
      progress.tombstoneAfter = undefined;
      for (let i = 0; i < rows.length; i++) {
        if (!remaining || i === LEASE_PAGE_SIZE) {
          progress.tombstoneAfter = rows[i - 1].report_id;
          break;
        }
        try {
          await deleteUnindexed(rows[i].report_id, true);
        } catch {
          // The permanent tombstone also keeps seed fallback closed.
        }
      }
    };

    const order = ["indexed", "leases", "tombstones"] as const;
    const stages = { indexed, leases, tombstones };
    const first = order.indexOf(progress.start ?? "indexed");
    progress.start = undefined;
    for (let offset = 0; offset < order.length; offset++) {
      const i = (first + offset) % order.length;
      await stages[order[i]]();
      if (!remaining) {
        if (canList && i === 0) progress.start = "leases";
        if (canList && i === 1) progress.start = "tombstones";
        break;
      }
    }

    const value = JSON.stringify(progress);
    if (value !== saved?.value && (saved || value !== "{}" || backup)) {
      // A superseded pass cannot rewind a newer checkpoint on this index.
      const written = await this.runSerializedWrite(async () => saved
        ? this.db.run(`UPDATE index_meta SET value = ? WHERE key = ? AND value = ?`, [value, PRUNE_PROGRESS, saved.value])
        : this.db.run(`INSERT OR IGNORE INTO index_meta (key, value) VALUES (?, ?)`, [PRUNE_PROGRESS, value])
      );
      if (written.changes && backup && progress.leases !== initialPosition) {
        try {
          // Independent SQLite instances do not share the SQL guard above.
          // Avoid replacing a peer's newer hint when visible. This is not a
          // lock: concurrent writers can cause a page to be visited again.
          if (JSON.stringify(await sharedPosition()) !== JSON.stringify(initialPosition)) return removed;
          if (progress.leases) {
            await blobStore.putJson!(LEASE_POSITION_KEY, JSON.stringify(progress.leases));
          } else if (initialPosition) {
            await blobStore.delete(LEASE_POSITION_KEY);
          }
        } catch {
          // Local progress is durable. Another index can always start at the prefix.
        }
      }
    }
    return removed;
  }
}

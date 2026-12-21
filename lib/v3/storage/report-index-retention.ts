import { createPdfCleanupV3, PdfInventoryUnavailable } from "./pdf-cleanup";
import { parseStrictJson } from "../../strict-json";
import { sha256Hex } from "../../sha256";
import { canonicalReportExpiryV3, parseReportExpiryMsV3 } from "../report-expiry";
import type { IndexedReportVisibilityV3 } from "../schema";
import {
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
const STALE_RESERVATION_MS = 60 * 60 * 1_000;
type IndexedLease = {
  report_id: string;
  r2_key: string;
  visibility: string;
  expires_at: string | null;
  report_digest: string;
};

function staleReservation(row: IndexedLease, nowMs: number) {
  // Older tokens have no trustworthy start time. Retain those until normal
  // expiry. A scan's observation time is not the start of an index write.
  const token = /^pending:(\d{13}):[a-f0-9-]{36}(?::retiring)?$/.exec(row.report_digest);
  return token && Number(token[1]) <= nowMs - STALE_RESERVATION_MS &&
    (row.visibility === "public" || row.visibility === "unlisted") &&
    row.expires_at !== null && parseReportExpiryMsV3(row.expires_at) > nowMs &&
    row.r2_key === reportBlobKeyV3(row.report_id);
}
const MAX_CURSOR_CHARS = 8_192;
type LeasePosition = { cursor?: string; resumeAt?: string };
type PruneProgress = {
  indexedAfter?: string;
  tombstoneAfter?: string;
  leases?: LeasePosition;
  start?: "leases" | "tombstones";
};
export type PruneStore = Pick<BlobStoreV3, "delete"> & Partial<Pick<BlobStoreV3, "getJson" | "putJson" | "listKeys">>;

/** One budget shared by all three cleanup sources, including PDF inventory.
 * Reserve two requests to read and advance the cold-start checkpoint. */
export class RetentionPassV3 {
  operations = 0;
  deletion: "unobserved" | "succeeded" | "failed" = "unobserved";
  failed = false;
  limited = false;

  constructor(readonly signal = AbortSignal.timeout(25_000), private readonly limit = 384) {
    if (!Number.isSafeInteger(limit) || limit < 4 || limit > 4096) throw Error("Invalid cleanup budget");
  }

  stop(): boolean {
    if (this.signal.aborted) this.failed = true;
    if (this.operations >= this.limit - 2) this.limited = true;
    return this.limited || this.signal.aborted;
  }

  private charge(key: string) {
    this.signal.throwIfAborted();
    if (this.operations >= this.limit || (key !== LEASE_POSITION_KEY && this.stop())) {
      this.limited = true;
      throw Error("Cleanup budget exhausted");
    }
    this.operations++;
    return this.signal;
  }

  bind(source: PruneStore): PruneStore {
    return {
      delete: async key => {
        const signal = this.charge(key);
        try {
          await source.delete(key, signal);
          if (this.deletion !== "failed") this.deletion = "succeeded";
        } catch (error) {
          this.deletion = "failed";
          throw error;
        }
      },
      getJson: source.getJson && (async key => source.getJson!(key, this.charge(key))),
      putJson: source.putJson && (async (key, body) => source.putJson!(key, body, this.charge(key))),
      listKeys: source.listKeys && (async (prefix, options) =>
        source.listKeys!(prefix, { ...options, signal: this.charge(prefix) }))
    };
  }
}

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

  // Claim the same stalled write before touching its children. A writer
  // that committed in the meantime wins. An interrupted cleanup can resume
  // from the retiring token. Only the lease can later expire the bytes.
  private async releaseReservation(row: IndexedLease) {
    const token = row.report_digest.endsWith(":retiring") ? row.report_digest : `${row.report_digest}:retiring`;
    const claim = await this.db.run(
      `UPDATE reports SET report_digest = ? WHERE report_id = ? AND report_digest = ?
       AND r2_key = ? AND expires_at = ? AND visibility = ?`,
      [token, row.report_id, row.report_digest, row.r2_key, row.expires_at, row.visibility]
    );
    if (!claim.changes) return;
    for (const table of ["report_entities", "report_beacons"]) {
      await this.db.run(
        `DELETE FROM ${table} WHERE report_id = ? AND EXISTS
          (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
        [row.report_id, row.report_id, token]
      );
    }
    await this.db.run("DELETE FROM reports WHERE report_id = ? AND report_digest = ?", [row.report_id, token]);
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
         ON CONFLICT(report_id) DO UPDATE SET expires_at = excluded.expires_at, blob_cleaned_at = NULL`,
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
    expiresAt: string | null,
    cleanedAt: string
  ): Promise<number> {
    return this.runSerializedWrite(async () => {
      if (visibility === "corpus" && expiresAt !== null) {
        await this.db.run(
          `INSERT INTO expired_corpus_reports (report_id, expires_at, blob_cleaned_at) VALUES (?, ?, ?)
           ON CONFLICT(report_id) DO UPDATE SET expires_at = excluded.expires_at, blob_cleaned_at = excluded.blob_cleaned_at`,
          [reportId, canonicalReportExpiryV3(expiresAt), cleanedAt]
        );
      }
      await this.db.run(`DELETE FROM report_entities WHERE report_id = ?`, [reportId]);
      await this.db.run(`DELETE FROM report_beacons WHERE report_id = ?`, [reportId]);
      const res = await this.db.run(`DELETE FROM reports WHERE report_id = ?`, [reportId]);
      return res.changes;
    });
  }

  async pruneExpiredReports(
    source: PruneStore,
    nowIso: string,
    limit: number,
    pass = new RetentionPassV3()
  ): Promise<number> {
    const blobStore = pass.bind(source);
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

    const removePdfs = createPdfCleanupV3(blobStore);
    const deleteBlobs = async (reportId: string, key: string, reportDigest?: string) => {
      // A damaged or stale expiry row must never authorize deletion of
      // permanent evidence, another report, or an arbitrary object key.
      if (!key.startsWith(SHARE_REPORT_PREFIX_V3) || !isValidReportBlobKeyForIdV3(reportId, key)) {
        throw new Error("Invalid expiring report key");
      }
      await removePdfs(reportId, reportDigest);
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
      let lastAttempted = progress.indexedAfter;
      progress.indexedAfter = undefined;
      if (rows.length > remaining) {
        rows.pop();
        progress.indexedAfter = rows[rows.length - 1].report_id;
      }
      for (const row of rows) {
        if (pass.stop()) {
          // Move only past the last attempted row, never past queued work.
          progress.indexedAfter = lastAttempted;
          remaining = 0;
          return;
        }
        remaining--;
        try {
          await deleteBlobs(row.report_id, row.r2_key, row.report_digest);
          removed += await this.deleteExpiredReportRows(row.report_id, row.visibility, row.expires_at, now);
        } catch (error) {
          if (!pass.limited) pass.failed = true;
          if (error instanceof PdfInventoryUnavailable) {
            progress.indexedAfter = lastAttempted;
            remaining = 0;
            return;
          }
          // Advance past a single broken object so it cannot hide later expirations.
        }
        lastAttempted = row.report_id;
      }
    };

    // Row-only expiry retained the ID, not necessarily the original key.
    // A missing legacy object does not rule out a digest-qualified share
    // or a PDF. Never enumerate the permanent corpus namespace.
    const deleteTombstone = async (reportId: string) => {
      const key = reportBlobKeyV3(reportId);
      const legacy = await blobStore.getJson!(key) !== null;
      const prefix = SHARE_REPORT_PREFIX_V3 + reportId + ".";
      const seen = new Set<string>();
      let cursor: string | undefined;
      let found = false;
      do {
        const page = await blobStore.listKeys!(prefix, { cursor, limit: LEASE_PAGE_SIZE });
        if (page.keys.length > LEASE_PAGE_SIZE) throw Error("Oversized report inventory");
        for (const name of page.keys) {
          if (name !== key && name.startsWith(prefix) && isValidReportBlobKeyForIdV3(reportId, name)) {
            await blobStore.delete(name);
            found = true;
          }
        }
        if (!page.cursor) break;
        cursor = boundedCursor(page.cursor);
        if (!cursor || seen.has(cursor) || !page.keys.length) throw Error("Incomplete report inventory");
        seen.add(cursor);
      } while (true);
      const pdfs = await removePdfs(reportId);
      if (legacy) await blobStore.delete(key);
      if (legacy || found || pdfs) {
        await blobStore.delete(expiringRetentionBlobKeyV3(reportId));
        removed++;
      }
      remaining--;
    };

    const leases = async () => {
      if (!blobStore.listKeys || !blobStore.getJson) return;
      const seen = new Set<string>();
      // The shared object budget bounds reads. Limit only database claims,
      // and resume before the next one, even when every earlier claim fails.
      let reservationClaims = 4;
      for (let page = 0; page < LEASE_PAGES_PER_PASS && remaining; page++) {
        if (pass.stop()) { remaining = 0; return; }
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
          if (!pass.limited) pass.failed = true;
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
        const indexed = new Map((ids.length ? await this.db.all<IndexedLease>(
          `SELECT report_id, r2_key, visibility, expires_at, report_digest FROM reports
           WHERE report_id IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(ids)]
        ) : []).map(row => [row.report_id, row]));
        for (let i = 0; i < ids.length; i++) {
          const reportId = ids[i];
          const row = indexed.get(reportId);
          if (row && (this.db.supportsTransactions !== false || !staleReservation(row, nowMs))) continue;
          const leaseKey = expiringRetentionBlobKeyV3(reportId);
          if ((row && !reservationClaims) || pass.stop()) {
            progress.leases = { cursor, resumeAt: sha256Hex(leaseKey) };
            remaining = 0;
            return;
          }
          try {
            const raw = await blobStore.getJson(leaseKey);
            if (!raw) continue;
            const lease = parseStrictJson(raw) as Record<string, unknown>;
            if (lease?.reportId !== reportId || typeof lease.expiresAt !== "string") continue;
            if (row) {
              if (lease.version === 2 && lease.requiresIndex === true && lease.expiresAt === row.expires_at &&
                  (!("pending" in lease) || lease.pending === true) &&
                  Object.keys(lease).length === (lease.pending === true ? 5 : 4)) {
                reservationClaims--;
                await this.releaseReservation(row);
              }
              continue;
            }
            const deadline = parseReportExpiryMsV3(lease.expiresAt);
            if (!Number.isFinite(deadline) || deadline > nowMs) continue;
            remaining--;
            await deleteBlobs(reportId, reportBlobKeyV3(reportId));
            removed++;
          } catch (error) {
            if (error instanceof PdfInventoryUnavailable) {
              if (!pass.limited) pass.failed = true;
              progress.leases = { cursor, resumeAt: sha256Hex(leaseKey) };
              remaining = 0;
              return;
            }
            if (!pass.limited) pass.failed = true;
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
      const rows = await this.db.all<{ report_id: string; expires_at: string }>(
        `SELECT t.report_id, t.expires_at FROM expired_corpus_reports t
         WHERE t.blob_cleaned_at IS NULL AND t.report_id > ? AND ${expiryUtcSql("t.expires_at")} <= ?
           AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.report_id = t.report_id)
         ORDER BY t.report_id LIMIT ?`,
        [progress.tombstoneAfter ?? "", now, LEASE_PAGE_SIZE + 1]
      );
      const cleaned: typeof rows = [];
      let previous = progress.tombstoneAfter;
      progress.tombstoneAfter = undefined;
      for (let i = 0; i < rows.length; i++) {
        if (pass.stop()) remaining = 0;
        if (!remaining || i === LEASE_PAGE_SIZE) {
          progress.tombstoneAfter = previous;
          break;
        }
        try {
          await deleteTombstone(rows[i].report_id);
          cleaned.push(rows[i]);
        } catch (error) {
          if (!pass.limited) pass.failed = true;
          if (error instanceof PdfInventoryUnavailable) {
            progress.tombstoneAfter = previous;
            remaining = 0;
            break;
          }
          // The permanent tombstone also keeps seed fallback closed.
        }
        previous = rows[i].report_id;
      }
      // A missing object or a successful deletion is terminal for this exact
      // expiry. Keep the tombstone itself, which still forbids seed fallback.
      // A failed read or delete never reaches this batch.
      if (cleaned.length) {
        await this.runSerializedWrite(async () => {
          await this.db.run(
            `UPDATE expired_corpus_reports SET blob_cleaned_at = ?
             WHERE blob_cleaned_at IS NULL AND (report_id, expires_at) IN (
               SELECT json_extract(value, '$.report_id'), json_extract(value, '$.expires_at') FROM json_each(?)
             ) AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.report_id = expired_corpus_reports.report_id)`,
            [now, JSON.stringify(cleaned)]
          );
        });
      }
    };

    const order = ["indexed", "leases", "tombstones"] as const;
    const stages = { indexed, leases, tombstones };
    const first = order.indexOf(progress.start ?? "indexed");
    progress.start = undefined;
    for (let offset = 0; offset < order.length; offset++) {
      const i = (first + offset) % order.length;
      await stages[order[i]]();
      if (!remaining || pass.stop()) {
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

/**
 * Public API for the SQLite and Cloudflare D1 report indexes.
 * A connection has one write queue for publication and retention. Delegate
 * methods return their promises directly so callers observe the same timing.
 */

import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type {
  CorpusOverviewStatsV3,
  EntityFootprintResultV3,
  IndexedReportRowV3,
  IndexedReportVisibilityV3,
  ProbeCoverageStatus,
  ScanReportV3
} from "../schema";
import { prepareIndexedReportWrite, type ReportIndexWriteV3 } from "./report-index-projection";
import {
  ReportIndexQueries,
  type CorpusQueryFiltersV3,
  type CorpusQueryResultV3,
  type IndexedReportStateV3
} from "./report-index-queries";
import { ReportIndexRetention, type PruneStore, type RetentionPassV3 } from "./report-index-retention";
import {
  V3_INDEX_ADDITIVE_REPORT_MIGRATIONS,
  V3_INDEX_SCHEMA_STATEMENTS,
  type SqlExecutorV3
} from "./report-index-sql";
import { ReportIndexWrites } from "./report-index-writes";

export type {
  CorpusOverviewStatsV3,
  EntityFootprintResultV3,
  IndexedReportRowV3,
  IndexedReportVisibilityV3,
  CorpusQueryFiltersV3,
  CorpusQueryResultV3,
  IndexedReportStateV3,
  SqlExecutorV3
};
export { entityFootprintRowsV3 } from "./report-index-projection";
export { isLiveReportRowV3 } from "./report-index-queries";
export {
  findUnmigratableV3IndexSchemaItems,
  REQUIRED_V3_INDEX_SCHEMA,
  V3_INDEX_ADDITIVE_REPORT_MIGRATIONS,
  V3_INDEX_SCHEMA_STATEMENTS
} from "./report-index-sql";
export { isPendingReportDigestV3 } from "./report-index-writes";

export type CloudflareD1HttpConfigV3 = {
  accountId: string;
  databaseId: string;
  apiToken: string;
  endpointBase?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export class D1ReportIndexStoreV3 {
  private readonly db: SqlExecutorV3;
  private readonly writes: ReportIndexWrites;
  private readonly queries: ReportIndexQueries;
  private readonly retention: ReportIndexRetention;
  // Settles when the last queued index write has finished; it never rejects.
  private indexWriteTail: Promise<void> = Promise.resolve();

  constructor(db: SqlExecutorV3) {
    this.db = db;
    const runSerializedWrite = this.runSerializedWrite.bind(this);
    this.queries = new ReportIndexQueries(db);
    this.writes = new ReportIndexWrites(db, runSerializedWrite, {
      supportsAtomicSeedBatches: () => this.supportsAtomicSeedBatches,
      getSeedManifestWatermark: () => this.getSeedManifestWatermark(),
      getSeedDerivedCountsVersion: () => this.getSeedDerivedCountsVersion()
    });
    this.retention = new ReportIndexRetention(db, runSerializedWrite);
  }

  async init(): Promise<void> {
    if (this.db.initializeSchema) await this.db.initializeSchema();
    else for (const stmt of V3_INDEX_SCHEMA_STATEMENTS) await this.db.exec(stmt);
    const readColumns = async (table: "reports" | "report_entities" | "expired_corpus_reports"): Promise<Set<string>> => {
      const rows = await this.db.all<{ name?: unknown }>(`PRAGMA table_info(${table})`);
      return new Set(
        rows
          .map((row) => (typeof row.name === "string" ? row.name.toLowerCase() : ""))
          .filter(Boolean)
      );
    };
    for (const [table, migrations] of [
      ["reports", V3_INDEX_ADDITIVE_REPORT_MIGRATIONS],
      ["report_entities", [["request_ids", "TEXT"]]],
      ["expired_corpus_reports", [["blob_cleaned_at", "TEXT"]]]
    ] as const) {
      const existingColumns = await readColumns(table);
      for (const [column, definition] of migrations) {
        if (existingColumns.has(column)) continue;
        try {
          await this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        } catch (err) {
          // Another instance may have applied the migration since our read.
          if (!(await readColumns(table)).has(column)) throw err;
        }
      }
    }
  }

  private async runSerializedWrite<T>(work: () => Promise<T>): Promise<T> {
    if (this.db.supportsTransactions === false) return work();
    // One connection holds one transaction, so every write runs one at a time
    // inside its own transaction: a second write or delete must not execute
    // inside an open write's transaction where a rollback would undo it.
    const previous = this.indexWriteTail;
    let release!: () => void;
    this.indexWriteTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await previous;
      // Only the local executor reaches this; the hosted executor declares no
      // transactions. A failed BEGIN (such as a lock held by another process)
      // rejects here, before any statement runs.
      await this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work();
        await this.db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          await this.db.exec("ROLLBACK");
        } catch {}
        throw err;
      }
    } finally {
      release();
    }
  }

  indexReport(
    report: ScanReportV3,
    meta: ReportIndexWriteV3
  ): Promise<void> {
    return this.writes.indexReport(report, meta);
  }

  /** Publish only the staged row after its required index and lease writes. */
  publishCompletedShare(reportId: string, key: string, digest: string, expires: string): Promise<void> {
    return this.runSerializedWrite(async () => {
      const result = await this.db.run(
        `UPDATE reports SET visibility = 'public'
         WHERE report_id = ? AND r2_key = ? AND report_digest = ?
           AND expires_at = ? AND visibility = 'unlisted'`,
        [reportId, key, digest, expires]
      );
      if (result.changes !== 1) throw new Error("The completed share could not be published.");
    });
  }

  /** Avoid starting an expensive scan when full. The INSERT checks again atomically. */
  hasShareCapacity(maxCount: number): Promise<boolean> {
    return this.writes.hasShareCapacity(maxCount);
  }

  /**
   * Generation-fenced seed index write: atomically refuses to publish a seed
   * row if a newer seed manifest watermark has already been recorded.
   */
  indexSeedReportIfCurrent(
    report: ScanReportV3,
    meta: ReportIndexWriteV3,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    return this.writes.indexSeedReportIfCurrent(report, meta, manifestEffectiveIso);
  }

  get supportsAtomicSeedBatches(): boolean {
    return this.db.supportsTransactions !== false;
  }

  /**
   * Insert new, verified seeds as one local transaction. No remote work may
   * run inside it. A different connection can publish a row or tombstone
   * during the blob reads, so check ownership again under BEGIN IMMEDIATE.
   * Return null when this generation lost its fence.
   */
  insertNewSeedsIfCurrent(
    entries: readonly { report: ScanReportV3; r2Key: string }[],
    manifestEffectiveIso: string
  ): Promise<number | null> {
    return this.writes.insertNewSeedsIfCurrent(entries, manifestEffectiveIso);
  }

  /**
   * Generation-fenced seed retirement: removes an unbacked superseded seed row
   * only while no newer manifest generation has advanced the watermark.
   */
  retireSupersededSeedRowIfCurrent(
    reportId: string,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    return this.writes.retireSupersededSeedRowIfCurrent(reportId, manifestEffectiveIso);
  }

  /** Expected child-table row counts for a report under the current indexing rules. */
  expectedChildRowCounts(report: ScanReportV3): { entityCount: number; beaconCount: number } {
    const prepared = prepareIndexedReportWrite(report, { r2Key: "", visibility: "corpus" });
    return { entityCount: prepared.entityRows.length, beaconCount: prepared.beaconRows.length };
  }

  /** Expected child counts and derived parent-row fields under current indexing rules. */
  expectedDerivedState(report: ScanReportV3): {
    entityCount: number;
    beaconCount: number;
    cnameProbeStatus: ProbeCoverageStatus | null;
    derivedCountsVersion: string | null;
    distinctParentOrgs: number;
  } {
    const prepared = prepareIndexedReportWrite(report, { r2Key: "", visibility: "corpus" });
    return {
      entityCount: prepared.entityRows.length,
      beaconCount: prepared.beaconRows.length,
      cnameProbeStatus: (prepared.parentColumns.cname_probe_status as ProbeCoverageStatus | null) ?? null,
      derivedCountsVersion: (prepared.parentColumns.derived_counts_version as string | null) ?? null,
      distinctParentOrgs: Number(prepared.parentColumns.distinct_parent_orgs ?? 0)
    };
  }

  /**
   * Update only `report_digest` on an existing `corpus` row when every other
   * parent column and every child entity/beacon row already match `report`.
   * Preserves `expires_at` and avoids touching child tables.
   *
   * Also returns `true` if a concurrent instance already upgraded the row to
   * `prepared.digest` and all parent columns and child rows match `report`, so
   * stale boot snapshots do not fall through to a destructive `indexReport`
   * rewrite on an already-current row.
   */
  updateCorpusDigestIfConsistent(
    report: ScanReportV3,
    r2Key: string,
    previousDigest: string,
    manifestEffectiveIso?: string
  ): Promise<boolean> {
    return this.writes.updateCorpusDigestIfConsistent(report, r2Key, previousDigest, manifestEffectiveIso);
  }

  getReportMeta(reportId: string): Promise<IndexedReportRowV3 | null> {
    return this.queries.getReportMeta(reportId);
  }

  /** Lightweight ID listing used for idempotent cold-start seed hydration. */
  listIndexedReportIds(visibility?: IndexedReportVisibilityV3): Promise<Set<string>> {
    return this.queries.listIndexedReportIds(visibility);
  }

  /** Lightweight ID, visibility, scan time, digest, expiry, derived metadata, and child-count map used by seed hydration to refresh or repair corpus rows safely. */
  listIndexedReportStates(): Promise<Map<string, IndexedReportStateV3>> {
    return this.queries.listIndexedReportStates();
  }

  /** Derived-count schema version last verified across the hydrated seed corpus. */
  getSeedDerivedCountsVersion(): Promise<string | null> {
    return this.queries.getSeedDerivedCountsVersion();
  }

  /** Record the derived-count version verified across hydrated seeds (no-op if unchanged). */
  updateSeedDerivedCountsVersion(version: string): Promise<void> {
    return this.writes.updateSeedDerivedCountsVersion(version);
  }

  /** Monotonic ISO timestamp of the newest seed manifest that has hydrated this index. */
  getSeedManifestWatermark(): Promise<string | null> {
    return this.queries.getSeedManifestWatermark();
  }

  /** Atomically advance the seed-manifest watermark; an older timestamp never moves it backward. */
  updateSeedManifestWatermark(generatedAtIso: string): Promise<void> {
    return this.writes.updateSeedManifestWatermark(generatedAtIso);
  }

  /** ISO timestamp of the newest seed manifest whose shared storage watermark was durably published. */
  getSeedSharedWatermarkPublishedAt(): Promise<string | null> {
    return this.queries.getSeedSharedWatermarkPublishedAt();
  }

  /** Record that the shared storage seed watermark for `generatedAtIso` was durably published. */
  updateSeedSharedWatermarkPublishedAt(generatedAtIso: string): Promise<void> {
    return this.writes.updateSeedSharedWatermarkPublishedAt(generatedAtIso);
  }

  /** True when a bundled corpus report was explicitly expired and pruned, so no-row seed fallback stays closed. */
  isCorpusReportExpired(reportId: string, nowIso = new Date().toISOString()): Promise<boolean> {
    return this.queries.isCorpusReportExpired(reportId, nowIso);
  }

  /** Map of explicitly expired bundled corpus report IDs to their recorded expiry timestamps. */
  listExpiredCorpusReports(): Promise<Map<string, string>> {
    return this.queries.listExpiredCorpusReports();
  }

  queryCorpus(
    filters: CorpusQueryFiltersV3 = {},
    nowIso = new Date().toISOString()
  ): Promise<CorpusQueryResultV3> {
    return this.queries.queryCorpus(filters, nowIso);
  }

  getSiteHistory(
    canonicalDomain: string,
    limit = 25,
    nowIso = new Date().toISOString(),
    offset = 0
  ): Promise<IndexedReportRowV3[]> {
    return this.queries.getSiteHistory(canonicalDomain, limit, nowIso, offset);
  }

  countSiteHistory(
    canonicalDomain: string,
    nowIso = new Date().toISOString()
  ): Promise<number> {
    return this.queries.countSiteHistory(canonicalDomain, nowIso);
  }

  /** Reverse vendor lookup: find every site contacting an entity or parent organization. */
  getEntityFootprint(
    name: string,
    limit = 100,
    nowIso = new Date().toISOString()
  ): Promise<EntityFootprintResultV3> {
    return this.queries.getEntityFootprint(name, limit, nowIso);
  }

  /** O(1) SQL aggregate statistics over latest-per-site public/corpus reports. */
  getCorpusOverviewStats(nowIso = new Date().toISOString()): Promise<CorpusOverviewStatsV3> {
    return this.queries.getCorpusOverviewStats(nowIso);
  }

  /** Clean up expired report metadata rows (blobs expire natively via R2 object lifecycle or `pruneExpiredReports`). */
  deleteExpiredRows(nowIso = new Date().toISOString()): Promise<number> {
    return this.retention.deleteExpiredRows(nowIso);
  }

  /** Removes every index row of one report. Returns how many `reports` rows went. */
  deleteReportRows(reportId: string): Promise<number> {
    return this.retention.deleteReportRows(reportId);
  }

  /**
   * Bound deletion attempts, including failures. Rotate between the index,
   * unindexed leases and corpus tombstones when a single source fills a pass.
   * Failed objects keep their row, lease or tombstone for the next sweep.
   */
  pruneExpiredReports(
    blobStore: PruneStore,
    nowIso = new Date().toISOString(),
    limit = 100,
    pass?: RetentionPassV3
  ): Promise<number> {
    return this.retention.pruneExpiredReports(blobStore, nowIso, limit, pass);
  }
}

/**
 * Cloudflare D1 HTTP REST executor for Node containers and CI workers that do
 * not hold an in-isolate Workers D1 binding. Uses the official `/d1/database/:id/query`
 * endpoint so all container instances share one persistent D1 metadata index.
 */
export function createCloudflareD1HttpExecutorV3(config: CloudflareD1HttpConfigV3): SqlExecutorV3 {
  const base = (config.endpointBase?.trim() || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
  const queryUrl = `${base}/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;
  const timeoutMs = Math.max(1_000, Math.min(60_000, config.timeoutMs ?? 15_000));
  const doFetch = config.fetchImpl ?? fetch;

  const schema = V3_INDEX_SCHEMA_STATEMENTS.join(";\n");
  // Only reads and the exact, idempotent CREATE IF NOT EXISTS batch may
  // replay. A failed response can mean a write already committed on D1.
  async function executeQuery<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    read = false
  ): Promise<{ results: T[]; changes: number }> {
    const body = JSON.stringify(params.length ? { sql, params } : { sql });
    const replay = sql === schema || (read && !sql.includes(";") &&
      /^\s*(?:SELECT\b|PRAGMA\s+table_info\([a-z_]+\)\s*$)/i.test(sql));
    const deadline = AbortSignal.timeout(timeoutMs);
    for (let attempt = 0; ; attempt++) {
      let resp: Response;
      let text: string;
      const retry = replay && !attempt && !deadline.aborted;
      try {
        resp = await doFetch(queryUrl, {
          method: "POST",
          headers: { authorization: `Bearer ${config.apiToken}`, "content-type": "application/json" },
          body, signal: deadline, redirect: "error"
        });
        text = await resp.text();
      } catch {
        if (!retry || deadline.aborted) throw new Error("Cloudflare D1 request failed");
        await delay(100, undefined, { signal: deadline });
        continue;
      }
      if (retry && [408, 429, 500, 502, 503, 504].includes(resp.status)) {
        const retryAfter = resp.headers.get("retry-after");
        // Don't turn a long rate-limit hold into retries within the same request.
        const wait = retryAfter === null ? 100 : Number(retryAfter) * 1_000;
        if (Number.isFinite(wait) && wait >= 0 && wait <= 1_000) {
          await delay(Math.max(100, wait), undefined, { signal: deadline });
          continue;
        }
      }
      type D1RestPayload = {
        success?: boolean;
        errors?: Array<{ message?: string }>;
        result?: Array<{ success?: boolean; results?: T[]; meta?: { changes?: number } }>;
      };
      let payload: D1RestPayload | null;
      try {
        payload = JSON.parse(text) as D1RestPayload;
      } catch {
        payload = null;
      }
      if (!resp.ok || payload?.success !== true) {
        const error = payload?.errors?.[0]?.message;
        const detail = typeof error === "string" && !error.includes(config.apiToken)
          ? error.slice(0, 256) : `HTTP ${resp.status}`;
        throw new Error(`Cloudflare D1 query failed: ${detail}`);
      }
      const rows = payload.result;
      if (!Array.isArray(rows) || !rows.length || rows.some(row => row?.success !== true) ||
        (read && !Array.isArray(rows[0].results))) {
        throw new Error("Cloudflare D1 did not confirm all statements.");
      }
      return {
        results: rows[0].results ?? [],
        changes: Number(rows[0].meta?.changes ?? 0)
      };
    }
  }

  return {
    supportsTransactions: false,
    async initializeSchema() {
      await executeQuery(schema);
    },
    async exec(sql: string) {
      await executeQuery(sql);
    },
    async run(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery(sql, params);
      return { changes: res.changes };
    },
    async all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery<T>(sql, params, true);
      return res.results;
    },
    async first<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery<T>(sql, params, true);
      return res.results[0] ?? null;
    }
  };
}

/** Open and initialize a Cloudflare D1 HTTP-backed report index store. */
export async function openCloudflareD1HttpReportIndex(config: CloudflareD1HttpConfigV3): Promise<{
  store: D1ReportIndexStoreV3;
  close: () => void;
}> {
  const executor = createCloudflareD1HttpExecutorV3(config);
  const store = new D1ReportIndexStoreV3(executor);
  await store.init();
  return { store, close: () => {} };
}

/** Local Node `node:sqlite` executor for standalone, CLI, dev, and unit tests. */
export async function openNodeSqliteReportIndex(dbFilePath: string): Promise<{
  store: D1ReportIndexStoreV3;
  close: () => void;
}> {
  if (dbFilePath !== ":memory:") {
    mkdirSync(path.dirname(dbFilePath), { recursive: true });
  }
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(dbFilePath, { timeout: 5000 });
  if (dbFilePath !== ":memory:") {
    try {
      sqlite.exec("PRAGMA journal_mode = WAL;");
    } catch {}
  }
  const executor: SqlExecutorV3 = {
    exec(sql: string) {
      sqlite.exec(sql);
    },
    run(sql: string, params: readonly unknown[] = []) {
      const stmt = sqlite.prepare(sql);
      const res = stmt.run(...(params as (string | number | null | Uint8Array)[]));
      return { changes: Number(res.changes ?? 0) };
    },
    all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const stmt = sqlite.prepare(sql);
      return stmt.all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    first<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...(params as (string | number | null | Uint8Array)[])) as T | undefined;
      return row ?? null;
    }
  };
  const store = new D1ReportIndexStoreV3(executor);
  try {
    sqlite.exec("PRAGMA secure_delete = ON;");
    await store.init();
    return { store, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

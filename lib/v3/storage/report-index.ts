/**
 * Runtime-neutral Cloudflare D1 / Node SQLite metadata & corpus index for
 * Site Behavior Lab v3.
 *
 * Eliminates both:
 *  - R2 `ListObjectsV2` + 1,000-HEAD pruning & the 936-share hard cap
 *  - Cold 12.6s / 450 MB filesystem `loadCorpusOverview()` scans
 *
 * Provides millisecond faceted corpus search, site history timelines,
 * reverse vendor/entity lookups, and O(1) aggregate corpus stats.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { sha256Hex } from "../../sha256";
import {
  CURATED_DOTTED_PARENT_ORGS_LOWER_V3,
  isKnownCuratedParentOrgV3
} from "../entity-catalog";
import { redactUrlV3, reportV3Digest, storedReportV3Digest } from "../redaction";
import { canonicalReportExpiryV3, isReportLiveV3, parseReportExpiryMsV3 } from "../report-expiry";
import { V3ShareCapacityError } from "../share-retention";
import { countProbeStatusV3 } from "../count-format";
import { countThirdPartyTrackingRequestsV3 } from "../scanner/summary";
import {
  extractAllArmEntitiesWithOwnershipV3,
  indexedServiceRowsV3,
  projectedServicesV3,
  type ArmEntityWithOwnershipV3
} from "../entity-evidence";
import {
  countElevatedFingerprintKindsV3,
  DERIVED_COUNTS_VERSION_V3,
  filterTrackingCnameCloaksV3,
  inferFirstPartySiteDomainV3,
  isAdblockListsUnavailableV3,
  isPreV31ScannerVersionV3,
  isPreV34ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
  TYPING_COUNTS_VERSION_V3,
  type CorpusOverviewStatsV3,
  type EntityFootprintResultV3,
  type IndexedReportRowV3,
  type IndexedReportVisibilityV3,
  type ProbeCoverageStatus,
  type ScanReportV3,
  type ServiceCategoryV3
} from "../schema";
import {
  deleteCachedReportPdfsV3,
  EXPIRING_RETENTION_BLOB_PREFIX_V3,
  expiringRetentionBlobKeyV3,
  reportBlobKeyV3,
  type BlobStoreV3
} from "./blob-store";

export type {
  CorpusOverviewStatsV3,
  EntityFootprintResultV3,
  IndexedReportRowV3,
  IndexedReportVisibilityV3
};

/** Minimal subset shared by Cloudflare D1 bindings, D1 HTTP REST, and Node `node:sqlite`. */
export type SqlExecutorV3 = {
  /** Whether the backing SQL engine accepts explicit `BEGIN IMMEDIATE` / `COMMIT` statements. */
  supportsTransactions?: boolean;
  exec(sql: string): Promise<void> | void;
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }> | { changes: number };
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> | T[];
  first<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T | null> | T | null;
};

export type CloudflareD1HttpConfigV3 = {
  accountId: string;
  databaseId: string;
  apiToken: string;
  endpointBase?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type CorpusQueryFiltersV3 = {
  query?: string;
  entity?: string;
  parentOrg?: string;
  category?: ServiceCategoryV3;
  region?: string;
  visibility?: IndexedReportVisibilityV3 | "all-public";
  latestPerSite?: boolean;
  minThirdPartyDomains?: number;
  hasKeystrokeLeaks?: boolean;
  hasCnameCloaks?: boolean;
  hasServerSideTagging?: boolean;
  hasFingerprinting?: boolean;
  sort?: "newest" | "third-parties" | "tracking-requests" | "cookies";
  limit?: number;
  offset?: number;
};

export type CorpusQueryResultV3 = {
  total: number;
  items: IndexedReportRowV3[];
};

export const V3_INDEX_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS reports (
    report_id TEXT PRIMARY KEY,
    canonical_domain TEXT NOT NULL,
    final_url TEXT NOT NULL,
    scanned_at TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'public',
    egress_region TEXT NOT NULL DEFAULT 'local',
    device TEXT NOT NULL DEFAULT 'desktop',
    load_outcome TEXT NOT NULL DEFAULT 'ok',
    http_status INTEGER,
    total_requests INTEGER NOT NULL DEFAULT 0,
    third_party_requests INTEGER NOT NULL DEFAULT 0,
    third_party_domains INTEGER NOT NULL DEFAULT 0,
    tracking_requests INTEGER NOT NULL DEFAULT 0,
    shields_blocked_standard INTEGER NOT NULL DEFAULT 0,
    shields_blocked_aggressive INTEGER NOT NULL DEFAULT 0,
    distinct_entities INTEGER NOT NULL DEFAULT 0,
    distinct_parent_orgs INTEGER NOT NULL DEFAULT 0,
    cookies_total INTEGER NOT NULL DEFAULT 0,
    third_party_cookies INTEGER NOT NULL DEFAULT 0,
    long_lived_cookies INTEGER NOT NULL DEFAULT 0,
    partitioned_cookies INTEGER NOT NULL DEFAULT 0,
    storage_keys_total INTEGER NOT NULL DEFAULT 0,
    websockets_total INTEGER NOT NULL DEFAULT 0,
    service_workers_total INTEGER NOT NULL DEFAULT 0,
    beacon_platforms INTEGER NOT NULL DEFAULT 0,
    server_side_tagging_endpoints INTEGER NOT NULL DEFAULT 0,
    cname_cloaks_count INTEGER NOT NULL DEFAULT 0,
    fingerprint_kinds_count INTEGER NOT NULL DEFAULT 0,
    keystroke_leaks_count INTEGER NOT NULL DEFAULT 0,
    keystroke_fields_typed INTEGER NOT NULL DEFAULT 0,
    network_probe_status TEXT,
    cookies_probe_status TEXT,
    adblock_lists_probe_status TEXT,
    keystroke_probe_status TEXT,
    cname_probe_status TEXT,
    derived_counts_version TEXT,
    typing_counts_version TEXT,
    r2_key TEXT NOT NULL,
    report_digest TEXT NOT NULL,
    expires_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reports_domain_time ON reports(canonical_domain, scanned_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_reports_visibility_time ON reports(visibility, scanned_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_reports_third_party ON reports(visibility, third_party_domains DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_reports_expires_at ON reports(expires_at) WHERE expires_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS report_entities (
    report_id TEXT NOT NULL,
    canonical_domain TEXT NOT NULL,
    scanned_at TEXT NOT NULL,
    entity TEXT NOT NULL,
    parent_org TEXT NOT NULL,
    category TEXT NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 0,
    domain_count INTEGER NOT NULL DEFAULT 0,
    request_ids TEXT,
    PRIMARY KEY (report_id, entity)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_report_entities_entity ON report_entities(entity, scanned_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_report_entities_parent ON report_entities(parent_org, scanned_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_report_entities_category ON report_entities(category, scanned_at DESC)`,
  `CREATE TABLE IF NOT EXISTS report_beacons (
    report_id TEXT NOT NULL,
    canonical_domain TEXT NOT NULL,
    platform TEXT NOT NULL,
    format TEXT NOT NULL,
    endpoint_host TEXT NOT NULL,
    server_side_tagging INTEGER NOT NULL DEFAULT 0,
    has_identifiers INTEGER NOT NULL DEFAULT 0,
    request_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (report_id, platform, endpoint_host)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_report_beacons_platform ON report_beacons(platform)`,
  `CREATE TABLE IF NOT EXISTS index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS expired_corpus_reports (
    report_id TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  )`
];

export const REQUIRED_V3_INDEX_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  reports: [
    "report_id",
    "canonical_domain",
    "final_url",
    "scanned_at",
    "visibility",
    "egress_region",
    "device",
    "load_outcome",
    "http_status",
    "total_requests",
    "third_party_requests",
    "third_party_domains",
    "tracking_requests",
    "shields_blocked_standard",
    "shields_blocked_aggressive",
    "distinct_entities",
    "distinct_parent_orgs",
    "cookies_total",
    "third_party_cookies",
    "long_lived_cookies",
    "partitioned_cookies",
    "storage_keys_total",
    "websockets_total",
    "service_workers_total",
    "beacon_platforms",
    "server_side_tagging_endpoints",
    "cname_cloaks_count",
    "fingerprint_kinds_count",
    "keystroke_leaks_count",
    "keystroke_fields_typed",
    "network_probe_status",
    "cookies_probe_status",
    "adblock_lists_probe_status",
    "keystroke_probe_status",
    "cname_probe_status",
    "derived_counts_version",
    "typing_counts_version",
    "r2_key",
    "report_digest",
    "expires_at"
  ],
  report_entities: [
    "report_id",
    "canonical_domain",
    "scanned_at",
    "entity",
    "parent_org",
    "category",
    "request_count",
    "domain_count",
    "request_ids"
  ],
  report_beacons: [
    "report_id",
    "canonical_domain",
    "platform",
    "format",
    "endpoint_host",
    "server_side_tagging",
    "has_identifiers",
    "request_count"
  ],
  index_meta: ["key", "value"],
  expired_corpus_reports: ["report_id", "expires_at"]
};

/**
 * Additive `reports` columns automatically added by `D1ReportIndexStoreV3.init()`.
 * Shared with health readiness checks so a supported database one migration behind
 * reports ready while missing core non-migrated columns fail closed.
 */
export const V3_INDEX_ADDITIVE_REPORT_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  ["keystroke_fields_typed", "INTEGER NOT NULL DEFAULT 0"],
  ["network_probe_status", "TEXT"],
  ["cookies_probe_status", "TEXT"],
  ["adblock_lists_probe_status", "TEXT"],
  ["keystroke_probe_status", "TEXT"],
  ["cname_probe_status", "TEXT"],
  ["derived_counts_version", "TEXT"],
  // Rows written before this column carry NULL, so their typing test values
  // stay out of every typing test count until the report is indexed again.
  ["typing_counts_version", "TEXT"]
];

const ADDITIVE_REPORT_MIGRATION_COLUMNS: ReadonlySet<string> = new Set(
  V3_INDEX_ADDITIVE_REPORT_MIGRATIONS.map(([column]) => column)
);

/**
 * Return only missing schema items that `D1ReportIndexStoreV3.init()` cannot
 * create or migrate automatically:
 * - Missing tables are created by `CREATE TABLE IF NOT EXISTS ...`.
 * - Missing additive columns in `V3_INDEX_ADDITIVE_REPORT_MIGRATIONS` on
 *   `reports` are added by `ALTER TABLE reports ADD COLUMN ...`.
 * - `report_entities.request_ids` is also an additive migration.
 * - Any other missing column on an existing required table (e.g., `reports.canonical_domain`)
 *   cannot be repaired by `init()`
 *   and must fail closed.
 */
export function findUnmigratableV3IndexSchemaItems(
  presentColumnsByTable: ReadonlyMap<string, ReadonlySet<string>>
): string[] {
  const unmigratable: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_V3_INDEX_SCHEMA)) {
    const presentCols = presentColumnsByTable.get(table);
    if (!presentCols) {
      // Missing table will be created by `CREATE TABLE IF NOT EXISTS` during init().
      continue;
    }
    for (const col of columns) {
      if (presentCols.has(col)) continue;
      if (table === "reports" && ADDITIVE_REPORT_MIGRATION_COLUMNS.has(col)) continue;
      if (table === "report_entities" && col === "request_ids") continue;
      unmigratable.push(`${table}.${col}`);
    }
  }
  return unmigratable;
}

/**
 * SQL predicate matching `report_entities` rows whose `parent_org` represents
 * supported corporate ownership rather than a pre-upgrade filter-list domain
 * placeholder. Rows indexed under `DERIVED_COUNTS_VERSION_V3` already store
 * `parent_org = ''` for unsupported entities; pre-upgrade rows outside the
 * 18-seed manifest (where `derived_counts_version` is older or NULL) suppress
 * raw domain placeholders while keeping curated owners (including curated dotted
 * names such as `Media.net` and spaced names such as `Snap Inc.`).
 */
function supportedParentOrgSql(
  reportAlias: string,
  entityAlias: string
): { sql: string; params: string[] } {
  const dottedAllow = CURATED_DOTTED_PARENT_ORGS_LOWER_V3;
  const dottedClause =
    dottedAllow.length > 0
      ? ` OR lower(${entityAlias}.parent_org) IN (${dottedAllow.map(() => "?").join(",")})`
      : "";
  return {
    sql: `(${entityAlias}.parent_org != '' AND (${reportAlias}.derived_counts_version = ? OR instr(${entityAlias}.parent_org, '.') = 0 OR instr(${entityAlias}.parent_org, ' ') > 0${dottedClause}))`,
    params: [DERIVED_COUNTS_VERSION_V3, ...dottedAllow]
  };
}

// Mirror parseReportExpiryMsV3 for pre-existing rows without rewriting the
// index. SQLite alone accepts relative times and rolls invalid dates forward.
// Return SQL NULL for malformed deadlines so neither comparison matches.
const UTC_FORMAT = "'%Y-%m-%dT%H:%M:%fZ'";
function expiryUtcSql(column: "expires_at" | "t.expires_at"): string {
  const utc = `strftime(${UTC_FORMAT}, ${column}, '+0 seconds')`;
  const local = `substr(${column}, 1, 19)`;
  const suffixes = ["", ".[0-9]", ".[0-9][0-9]", ".[0-9][0-9][0-9]"].flatMap(fraction =>
    ["Z", "[+-][01][0-9]:[0-5][0-9]"].map(zone => `substr(${column}, 20) GLOB '${fraction}${zone}'`)
  );
  return `CASE WHEN ${column} = ${utc} THEN ${column}
    WHEN instr(${column}, char(0)) = 0
      AND ${local} = strftime('%Y-%m-%dT%H:%M:%S', ${local}, '+0 seconds')
      AND (${suffixes.join(" OR ")})
      AND ${utc} GLOB '[0-9]*'
    THEN ${utc} END`;
}
const EXPIRY_UTC = expiryUtcSql("expires_at");

// Keep a raw range on idx_reports_expires_at for cleanup and capacity.
// A zoned timestamp's calendar date can be one day either side of UTC.
const EXPIRED_REPORT_SQL = `expires_at IS NOT NULL AND expires_at < date(?, '+2 days') AND ${EXPIRY_UTC} <= ?`;

// Rows that have not expired and have finished committing all child rows
// (live while expires_at is later than now and report_digest is neither empty
// nor an in-flight `pending:<token>` marker). It filters expiry and write
// completeness only: every read keeps its own visibility clauses. Each
// statement binds its one "now" first.
const LIVE_REPORTS_CTE = `live AS (SELECT * FROM reports
  WHERE (expires_at IS NULL OR ${EXPIRY_UTC} > strftime(${UTC_FORMAT}, ?))
    AND report_digest != '' AND report_digest NOT LIKE 'pending:%')`;

/** True when a row's digest marks an unfinished transactionless write. */
export function isPendingReportDigestV3(reportDigest: string): boolean {
  return reportDigest === "" || reportDigest.startsWith("pending:");
}

export type IndexedReportStateV3 = {
  visibility: IndexedReportVisibilityV3;
  scannedAt: string;
  reportDigest: string;
  expiresAt: string | null;
  entityCount: number;
  beaconCount: number;
  cnameProbeStatus: ProbeCoverageStatus | null;
  derivedCountsVersion: string | null;
  distinctParentOrgs: number;
  r2Key: string;
};

/**
 * The same rule as LIVE_REPORTS_CTE for one row already read: live while it
 * has no expiry or its expiry is later than now.
 */
export function isLiveReportRowV3(expiresAt: string | null, nowIso: string): boolean {
  return isReportLiveV3(expiresAt, parseReportExpiryMsV3(nowIso));
}

type ReportIndexWriteV3 = {
  r2Key: string;
  visibility?: IndexedReportVisibilityV3;
  expiresAt?: string | null;
  maxCount?: number | null;
  /** The verified seed is stored verbatim, including when its redaction rules predate this writer. */
  source?: "verified-seed";
};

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
type PruneStore = Pick<BlobStoreV3, "delete"> & Partial<Pick<BlobStoreV3, "getJson" | "putJson" | "listKeys">>;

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
    const state = JSON.parse(raw) as PruneProgress;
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

// Include pending D1 writes until they finish or expire. Permanent evidence
// has no deadline and neither it nor the corpus consumes a share slot.
function shareCapacityGuard(maxCount: number) {
  const now = new Date().toISOString();
  return {
    sql: `(SELECT COUNT(*) FROM reports
      WHERE expires_at >= date(?, '-1 day') AND ${EXPIRY_UTC} > ?
        AND visibility IN ('unlisted', 'public')) < ?`,
    args: [now, now, maxCount]
  };
}

/** Use identical lead-visit rows in the live index and static catalog. */
export function entityFootprintRowsV3(report: ScanReportV3): ArmEntityWithOwnershipV3[] {
  const { canonicalDomain, leadArm } = report;
  const legacy = isPreV34ScannerVersionV3(report.provenance.scannerVersion);
  if (!legacy) return indexedServiceRowsV3(report);
  if (leadArm.network.length > 0) {
    return extractAllArmEntitiesWithOwnershipV3({
      network: leadArm.network,
      cnameCloaks: leadArm.cnameCloaks,
      firstPartyDomain: inferFirstPartySiteDomainV3({ canonicalDomain, finalUrl: leadArm.finalUrl })
    });
  }
  return leadArm.summary.topEntities.map(ent => ({
    entity: ent.entity, parentOrg: ent.parentOrg, category: ent.category, requests: ent.requests, domains: ent.domains,
    identifiedParentOrg: isKnownCuratedParentOrgV3(ent.parentOrg) ||
      !(ent.parentOrg.trim().toLowerCase() === ent.entity.trim().toLowerCase() &&
        ent.parentOrg.includes(".") && !ent.parentOrg.includes(" "))
  }));
}

export class D1ReportIndexStoreV3 {
  private readonly db: SqlExecutorV3;
  // Settles when the last queued index write has finished; it never rejects.
  private indexWriteTail: Promise<void> = Promise.resolve();

  constructor(db: SqlExecutorV3) {
    this.db = db;
  }

  async init(): Promise<void> {
    for (const stmt of V3_INDEX_SCHEMA_STATEMENTS) {
      await this.db.exec(stmt);
    }
    const readColumns = async (table: "reports" | "report_entities"): Promise<Set<string>> => {
      const rows = await this.db.all<{ name?: unknown }>(`PRAGMA table_info(${table})`);
      return new Set(
        rows
          .map((row) => (typeof row.name === "string" ? row.name.toLowerCase() : ""))
          .filter(Boolean)
      );
    };
    for (const [table, migrations] of [
      ["reports", V3_INDEX_ADDITIVE_REPORT_MIGRATIONS],
      ["report_entities", [["request_ids", "TEXT"]]]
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

  async indexReport(
    report: ScanReportV3,
    meta: ReportIndexWriteV3
  ): Promise<void> {
    await this.runSerializedWrite(() => this.writeReportRows(report, meta));
  }

  /** Avoid starting an expensive scan when full. The INSERT checks again atomically. */
  async hasShareCapacity(maxCount: number): Promise<boolean> {
    const guard = shareCapacityGuard(maxCount);
    const row = await this.db.first<{ available: number }>(`SELECT ${guard.sql} AS available`, guard.args);
    return row?.available === 1;
  }

  /**
   * Generation-fenced seed index write: atomically refuses to publish a seed
   * row if a newer seed manifest watermark has already been recorded.
   */
  async indexSeedReportIfCurrent(
    report: ScanReportV3,
    meta: ReportIndexWriteV3,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs)) return false;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const existingWatermark = await this.getSeedManifestWatermark();
      if (existingWatermark && Date.parse(existingWatermark) > manifestMs) {
        return false;
      }
      return this.writeReportRows(report, { ...meta, source: "verified-seed" }, normalizedIso);
    });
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
  async insertNewSeedsIfCurrent(
    entries: readonly { report: ScanReportV3; r2Key: string }[],
    manifestEffectiveIso: string
  ): Promise<number | null> {
    if (!this.supportsAtomicSeedBatches) throw new Error("Seed batch requires a transactional index.");
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs) || !entries.length) return null;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const current = await this.getSeedManifestWatermark();
      if (current && Date.parse(current) > manifestMs) return null;
      await this.advanceSeedManifestWatermark(normalizedIso);
      let inserted = 0;
      for (const { report, r2Key } of entries) {
        const occupied = await this.db.first(
          `SELECT 1 FROM reports WHERE report_id = ?
           UNION ALL SELECT 1 FROM expired_corpus_reports WHERE report_id = ? LIMIT 1`,
          [report.reportId, report.reportId]
        );
        if (occupied) continue;
        const written = await this.writeReportRows(
          report, { r2Key, visibility: "corpus", source: "verified-seed" }, normalizedIso
        );
        if (!written) throw new Error("Seed batch lost its generation fence.");
        inserted += 1;
      }
      return inserted;
    });
  }

  /**
   * Generation-fenced seed retirement: removes an unbacked superseded seed row
   * only while no newer manifest generation has advanced the watermark.
   */
  async retireSupersededSeedRowIfCurrent(
    reportId: string,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs)) return false;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const existingWatermark = await this.getSeedManifestWatermark();
      if (existingWatermark && Date.parse(existingWatermark) > manifestMs) {
        return false;
      }
      const deleted = await this.db.run(
        `DELETE FROM reports
         WHERE report_id = ?
           AND visibility = 'corpus'
           AND NOT EXISTS (
             SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
           )`,
        [reportId, normalizedIso]
      );
      if (deleted.changes < 1) return false;
      // Fence child-table deletes against both a newer manifest watermark AND a
      // reintroduced parent row so a paused D1 retirement can never wipe child
      // rows written by a newer generation that reintroduced this reportId.
      await this.db.run(
        `DELETE FROM report_entities
         WHERE report_id = ?
           AND NOT EXISTS (SELECT 1 FROM reports WHERE report_id = ?)
           AND NOT EXISTS (
             SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
           )`,
        [reportId, reportId, normalizedIso]
      );
      await this.db.run(
        `DELETE FROM report_beacons
         WHERE report_id = ?
           AND NOT EXISTS (SELECT 1 FROM reports WHERE report_id = ?)
           AND NOT EXISTS (
             SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
           )`,
        [reportId, reportId, normalizedIso]
      );
      return true;
    });
  }

  private prepareIndexedReportWrite(
    report: ScanReportV3,
    meta: ReportIndexWriteV3
  ) {
    const s = report.leadArm.summary;
    const visibility = meta.visibility ?? "public";
    const digest = meta.source === "verified-seed" ? storedReportV3Digest(report) : reportV3Digest(report);
    const canonicalLower = report.canonicalDomain.toLowerCase();
    const siteDomain = inferFirstPartySiteDomainV3({
      canonicalDomain: report.canonicalDomain,
      finalUrl: report.leadArm.finalUrl
    });
    const olderScanner = isPreV31ScannerVersionV3(report.provenance.scannerVersion);
    const indexedFingerprintKindsCount = olderScanner
      ? 0
      : countElevatedFingerprintKindsV3(report.leadArm.fingerprinting);
    // The typing test is withheld before sbl-v3.2.0, when its completeness rule changed.
    const typingWithheld = isTypingTestWithheldV3(report.provenance.scannerVersion);
    const indexedKeystrokeLeaksCount = typingWithheld ? 0 : s.keystrokeLeaksCount;
    const indexedKeystrokeFieldsTyped = typingWithheld ? 0 : report.leadArm.keystrokes.fieldsTyped;
    const indexedKeystrokeProbeStatus: ProbeCoverageStatus | null = typingWithheld
      ? null
      : (report.leadArm.probes.keystrokes?.status ?? null);
    const indexedDerivedCountsVersion = olderScanner ? null : DERIVED_COUNTS_VERSION_V3;
    const indexedTypingCountsVersion = typingWithheld ? null : TYPING_COUNTS_VERSION_V3;
    const trackingCnameCloaks = filterTrackingCnameCloaksV3(report.leadArm.cnameCloaks, siteDomain);
    const sgtmEndpointsCount = report.leadArm.beacons.filter((b) => isServerSideTaggingBeaconV3(b)).length;
    const adblockListsStatus: ProbeCoverageStatus | null = isAdblockListsUnavailableV3(report.leadArm)
      ? "unavailable"
      : (countProbeStatusV3(report.leadArm.probes.adblockLists) ?? null);
    const indexedTrackingRequests =
      adblockListsStatus === "unavailable"
        ? 0
        : report.leadArm.network.length > 0
          ? countThirdPartyTrackingRequestsV3(report.leadArm.network, siteDomain)
          : s.trackingRequests;
    const entitiesToIndex = entityFootprintRowsV3(report);
    const services = projectedServicesV3(report, report.leadArm, entitiesToIndex);

    // Last-wins deduplication matching the PRIMARY KEY constraints so expected
    // child-row counts and comparisons match what INSERT OR REPLACE stores.
    // Entities without an identified corporate owner store `parent_org = ''`
    // so they remain searchable as entities while never appearing in parent-org
    // rankings or parent-org filters.
    const entityByPk = new Map<
      string,
      {
        canonical_domain: string;
        scanned_at: string;
        entity: string;
        parent_org: string;
        category: string;
        request_count: number;
        domain_count: number;
        request_ids: string;
      }
    >();
    for (const ent of entitiesToIndex) {
      entityByPk.set(ent.entity, {
        canonical_domain: canonicalLower,
        scanned_at: report.scannedAt,
        entity: ent.entity,
        parent_org: ent.identifiedParentOrg ? ent.parentOrg : "",
        category: ent.category,
        request_count: ent.requests,
        domain_count: ent.domains,
        request_ids: JSON.stringify(ent.requestIds ?? [])
      });
    }
    const beaconByPk = new Map<
      string,
      {
        canonical_domain: string;
        platform: string;
        format: string;
        endpoint_host: string;
        server_side_tagging: number;
        has_identifiers: number;
        request_count: number;
      }
    >();
    for (const beacon of report.leadArm.beacons) {
      beaconByPk.set(`${beacon.platform}\0${beacon.endpointHost}`, {
        canonical_domain: canonicalLower,
        platform: beacon.platform,
        format: beacon.format,
        endpoint_host: beacon.endpointHost,
        server_side_tagging: isServerSideTaggingBeaconV3(beacon) ? 1 : 0,
        has_identifiers: beacon.identifierCategories.length > 0 ? 1 : 0,
        request_count: beacon.requests
      });
    }

    const parentColumns: Record<string, string | number | null> = {
      report_id: report.reportId,
      canonical_domain: canonicalLower,
      final_url: redactUrlV3(report.finalUrl),
      scanned_at: report.scannedAt,
      visibility,
      egress_region: report.provenance.egressRegion,
      device: report.leadArm.conditions.device,
      load_outcome: report.leadArm.loadOutcome,
      http_status: report.leadArm.httpStatus,
      total_requests: s.totalRequests,
      third_party_requests: s.thirdPartyRequests,
      third_party_domains: s.thirdPartyDomains,
      tracking_requests: indexedTrackingRequests,
      shields_blocked_standard: s.shieldsBlockedStandard,
      shields_blocked_aggressive: s.shieldsBlockedAggressive,
      distinct_entities: services.distinctEntities,
      distinct_parent_orgs: services.distinctParentOrgs,
      cookies_total: s.cookiesTotal,
      third_party_cookies: s.thirdPartyCookies,
      long_lived_cookies: s.longLivedCookies,
      partitioned_cookies: s.partitionedCookies,
      storage_keys_total: s.storageKeysTotal,
      websockets_total: s.websocketsTotal,
      service_workers_total: s.serviceWorkersTotal,
      beacon_platforms: s.beaconPlatforms,
      server_side_tagging_endpoints: sgtmEndpointsCount,
      cname_cloaks_count: trackingCnameCloaks.length,
      fingerprint_kinds_count: indexedFingerprintKindsCount,
      keystroke_leaks_count: indexedKeystrokeLeaksCount,
      keystroke_fields_typed: indexedKeystrokeFieldsTyped,
      network_probe_status: countProbeStatusV3(report.leadArm.probes.network) ?? null,
      cookies_probe_status: countProbeStatusV3(report.leadArm.probes.cookies) ?? null,
      adblock_lists_probe_status: adblockListsStatus,
      keystroke_probe_status: indexedKeystrokeProbeStatus,
      cname_probe_status: report.leadArm.probes.cname.status,
      derived_counts_version: indexedDerivedCountsVersion,
      typing_counts_version: indexedTypingCountsVersion,
      r2_key: meta.r2Key
    };

    return {
      digest,
      canonicalLower,
      entityRows: [...entityByPk.values()].sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0)),
      beaconRows: [...beaconByPk.values()].sort((a, b) =>
        a.platform !== b.platform
          ? a.platform < b.platform
            ? -1
            : 1
          : a.endpoint_host < b.endpoint_host
            ? -1
            : a.endpoint_host > b.endpoint_host
              ? 1
              : 0
      ),
      parentColumns,
      parentValues: [
        parentColumns.report_id,
        parentColumns.canonical_domain,
        parentColumns.final_url,
        parentColumns.scanned_at,
        parentColumns.visibility,
        parentColumns.egress_region,
        parentColumns.device,
        parentColumns.load_outcome,
        parentColumns.http_status,
        parentColumns.total_requests,
        parentColumns.third_party_requests,
        parentColumns.third_party_domains,
        parentColumns.tracking_requests,
        parentColumns.shields_blocked_standard,
        parentColumns.shields_blocked_aggressive,
        parentColumns.distinct_entities,
        parentColumns.distinct_parent_orgs,
        parentColumns.cookies_total,
        parentColumns.third_party_cookies,
        parentColumns.long_lived_cookies,
        parentColumns.partitioned_cookies,
        parentColumns.storage_keys_total,
        parentColumns.websockets_total,
        parentColumns.service_workers_total,
        parentColumns.beacon_platforms,
        parentColumns.server_side_tagging_endpoints,
        parentColumns.cname_cloaks_count,
        parentColumns.fingerprint_kinds_count,
        parentColumns.keystroke_leaks_count,
        parentColumns.keystroke_fields_typed,
        parentColumns.network_probe_status,
        parentColumns.cookies_probe_status,
        parentColumns.adblock_lists_probe_status,
        parentColumns.keystroke_probe_status,
        parentColumns.cname_probe_status,
        parentColumns.derived_counts_version,
        parentColumns.typing_counts_version,
        parentColumns.r2_key
      ]
    };
  }

  /** Expected child-table row counts for a report under the current indexing rules. */
  expectedChildRowCounts(report: ScanReportV3): { entityCount: number; beaconCount: number } {
    const prepared = this.prepareIndexedReportWrite(report, { r2Key: "", visibility: "corpus" });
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
    const prepared = this.prepareIndexedReportWrite(report, { r2Key: "", visibility: "corpus" });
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
  async updateCorpusDigestIfConsistent(
    report: ScanReportV3,
    r2Key: string,
    previousDigest: string,
    manifestEffectiveIso?: string
  ): Promise<boolean> {
    if (isPendingReportDigestV3(previousDigest)) return false;
    const manifestMs = manifestEffectiveIso ? Date.parse(manifestEffectiveIso) : Number.NaN;
    const normalizedManifestIso = Number.isFinite(manifestMs) ? new Date(manifestMs).toISOString() : null;
    const prepared = this.prepareIndexedReportWrite(report, { r2Key, visibility: "corpus", source: "verified-seed" });

    const rowAndChildrenMatch = async (rawRow: Record<string, unknown>): Promise<boolean> => {
      for (const [col, expected] of Object.entries(prepared.parentColumns)) {
        if (col === "r2_key") continue;
        const actual = rawRow[col] === undefined ? null : rawRow[col];
        if (actual !== expected) return false;
      }

      const existingEntities = await this.db.all<Record<string, unknown>>(
        `SELECT canonical_domain, scanned_at, entity, parent_org, category, request_count, domain_count, request_ids
         FROM report_entities
         WHERE report_id = ?
         ORDER BY entity ASC`,
        [report.reportId]
      );
      if (existingEntities.length !== prepared.entityRows.length) return false;
      for (let i = 0; i < prepared.entityRows.length; i += 1) {
        const exp = prepared.entityRows[i];
        const act = existingEntities[i];
        if (
          String(act.canonical_domain) !== exp.canonical_domain ||
          String(act.scanned_at) !== exp.scanned_at ||
          String(act.entity) !== exp.entity ||
          String(act.parent_org) !== exp.parent_org ||
          String(act.category) !== exp.category ||
          Number(act.request_count) !== exp.request_count ||
          Number(act.domain_count) !== exp.domain_count ||
          act.request_ids !== exp.request_ids
        ) {
          return false;
        }
      }

      const existingBeacons = await this.db.all<Record<string, unknown>>(
        `SELECT canonical_domain, platform, format, endpoint_host, server_side_tagging, has_identifiers, request_count
         FROM report_beacons
         WHERE report_id = ?
         ORDER BY platform ASC, endpoint_host ASC`,
        [report.reportId]
      );
      if (existingBeacons.length !== prepared.beaconRows.length) return false;
      for (let i = 0; i < prepared.beaconRows.length; i += 1) {
        const exp = prepared.beaconRows[i];
        const act = existingBeacons[i];
        if (
          String(act.canonical_domain) !== exp.canonical_domain ||
          String(act.platform) !== exp.platform ||
          String(act.format) !== exp.format ||
          String(act.endpoint_host) !== exp.endpoint_host ||
          Number(act.server_side_tagging) !== exp.server_side_tagging ||
          Number(act.has_identifiers) !== exp.has_identifiers ||
          Number(act.request_count) !== exp.request_count
        ) {
          return false;
        }
      }

      return true;
    };

    const runCheckAndUpdate = async (): Promise<boolean> => {
      if (normalizedManifestIso) {
        const currentWatermark = await this.getSeedManifestWatermark();
        if (currentWatermark && Date.parse(currentWatermark) > Date.parse(normalizedManifestIso)) {
          return false;
        }
      }
      const rawRow = await this.db.first<Record<string, unknown>>(
        `SELECT * FROM reports WHERE report_id = ?`,
        [report.reportId]
      );
      if (!rawRow || String(rawRow.visibility) !== "corpus") return false;
      const currentDigest = String(rawRow.report_digest);
      if (currentDigest !== previousDigest && currentDigest !== prepared.digest) {
        return false;
      }
      if (!(await rowAndChildrenMatch(rawRow))) return false;
      if (currentDigest === prepared.digest) {
        if (String(rawRow.r2_key ?? "") === r2Key) return true;
        const updatedKey = normalizedManifestIso
          ? await this.db.run(
              `UPDATE reports SET r2_key = ?
               WHERE report_id = ? AND visibility = 'corpus' AND report_digest = ?
                 AND NOT EXISTS (
                   SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
                 )`,
              [r2Key, report.reportId, prepared.digest, normalizedManifestIso]
            )
          : await this.db.run(
              `UPDATE reports SET r2_key = ? WHERE report_id = ? AND visibility = 'corpus' AND report_digest = ?`,
              [r2Key, report.reportId, prepared.digest]
            );
        return updatedKey.changes === 1;
      }

      const updated = normalizedManifestIso
        ? await this.db.run(
            `UPDATE reports SET report_digest = ?, r2_key = ?
             WHERE report_id = ? AND visibility = 'corpus' AND report_digest = ?
               AND NOT EXISTS (
                 SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
               )`,
            [prepared.digest, r2Key, report.reportId, previousDigest, normalizedManifestIso]
          )
        : await this.db.run(
            `UPDATE reports SET report_digest = ?, r2_key = ? WHERE report_id = ? AND visibility = 'corpus' AND report_digest = ?`,
            [prepared.digest, r2Key, report.reportId, previousDigest]
          );
      if (updated.changes === 1) return true;

      // Another instance may have upgraded `report_digest` between our read and UPDATE.
      const reread = await this.db.first<Record<string, unknown>>(
        `SELECT * FROM reports WHERE report_id = ?`,
        [report.reportId]
      );
      if (!reread || String(reread.visibility) !== "corpus" || String(reread.report_digest) !== prepared.digest) {
        return false;
      }
      return rowAndChildrenMatch(reread);
    };

    return this.runSerializedWrite(runCheckAndUpdate);
  }

  private async writeReportRows(
    report: ScanReportV3,
    meta: ReportIndexWriteV3,
    manifestFenceIso?: string
  ): Promise<boolean> {
    const expiresAt = canonicalReportExpiryV3(meta.expiresAt);
    const prepared = this.prepareIndexedReportWrite(report, meta);
    const { digest, canonicalLower, entityRows, parentValues } = prepared;
    const transactionless = this.db.supportsTransactions === false;
    // On transactionless D1, each write mints a unique fencing token in
    // report_digest so overlapping writers cannot overwrite or commit each
    // other's child rows, and public queries hide uncommitted rows until CAS.
    const pendingToken = transactionless ? `pending:${crypto.randomUUID()}` : null;
    const initialDigest = pendingToken ?? digest;

    // On D1 the count and parent-row reservation must be one statement.
    // A separate read followed by an unconditional INSERT can oversubscribe.
    const maxCount = meta.visibility !== "corpus" && expiresAt !== null ? meta.maxCount : null;
    const guard = manifestFenceIso
      ? {
          sql: "NOT EXISTS (SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?)",
          args: [manifestFenceIso]
        }
      : maxCount != null
        ? shareCapacityGuard(maxCount)
        : null;
    const inserted = guard
      ? await this.db.run(
          `INSERT OR REPLACE INTO reports (
            report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
            load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
            tracking_requests, shields_blocked_standard, shields_blocked_aggressive, distinct_entities,
            distinct_parent_orgs, cookies_total, third_party_cookies, long_lived_cookies,
            partitioned_cookies, storage_keys_total, websockets_total, service_workers_total,
            beacon_platforms, server_side_tagging_endpoints, cname_cloaks_count,
            fingerprint_kinds_count, keystroke_leaks_count, keystroke_fields_typed,
            network_probe_status, cookies_probe_status, adblock_lists_probe_status,
            keystroke_probe_status, cname_probe_status, derived_counts_version, typing_counts_version,
            r2_key, report_digest, expires_at
          )
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
          WHERE ${guard.sql}`,
          [...parentValues, initialDigest, expiresAt, ...guard.args]
        )
      : await this.db.run(
          `INSERT OR REPLACE INTO reports (
            report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
            load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
            tracking_requests, shields_blocked_standard, shields_blocked_aggressive, distinct_entities,
            distinct_parent_orgs, cookies_total, third_party_cookies, long_lived_cookies,
            partitioned_cookies, storage_keys_total, websockets_total, service_workers_total,
            beacon_platforms, server_side_tagging_endpoints, cname_cloaks_count,
            fingerprint_kinds_count, keystroke_leaks_count, keystroke_fields_typed,
            network_probe_status, cookies_probe_status, adblock_lists_probe_status,
            keystroke_probe_status, cname_probe_status, derived_counts_version, typing_counts_version,
            r2_key, report_digest, expires_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [...parentValues, initialDigest, expiresAt]
        );
    if (manifestFenceIso && inserted.changes < 1) {
      return false;
    }
    if (maxCount != null && inserted.changes !== 1) throw new V3ShareCapacityError();

    if (pendingToken) {
      await this.db.run(
        `DELETE FROM report_entities WHERE report_id = ? AND EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
        [report.reportId, report.reportId, pendingToken]
      );
    } else {
      await this.db.run(`DELETE FROM report_entities WHERE report_id = ?`, [report.reportId]);
    }
    // Batch multi-row inserts (10 rows * 9 params = 90 params, plus 2 fence
    // params on D1 = 92, safely under D1's 100-param query limit) to reduce
    // stateless D1 HTTP REST round-trips by ~10x.
    const ENTITY_BATCH_SIZE = 10;
    for (let i = 0; i < entityRows.length; i += ENTITY_BATCH_SIZE) {
      const chunk = entityRows.slice(i, i + ENTITY_BATCH_SIZE);
      const placeholders = chunk.map(() => `(?,?,?,?,?,?,?,?,?)`).join(",");
      const values: unknown[] = [];
      for (const ent of chunk) {
        values.push(
          report.reportId,
          ent.canonical_domain,
          ent.scanned_at,
          ent.entity,
          ent.parent_org,
          ent.category,
          ent.request_count,
          ent.domain_count,
          ent.request_ids
        );
      }
      if (pendingToken) {
        await this.db.run(
          `INSERT OR REPLACE INTO report_entities (
            report_id, canonical_domain, scanned_at, entity, parent_org, category, request_count, domain_count, request_ids
          )
          WITH batch(c1, c2, c3, c4, c5, c6, c7, c8, c9) AS (VALUES ${placeholders})
          SELECT c1, c2, c3, c4, c5, c6, c7, c8, c9 FROM batch
          WHERE EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
          [...values, report.reportId, pendingToken]
        );
      } else {
        await this.db.run(
          `INSERT OR REPLACE INTO report_entities (
            report_id, canonical_domain, scanned_at, entity, parent_org, category, request_count, domain_count, request_ids
          ) VALUES ${placeholders}`,
          values
        );
      }
    }

    if (pendingToken) {
      await this.db.run(
        `DELETE FROM report_beacons WHERE report_id = ? AND EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
        [report.reportId, report.reportId, pendingToken]
      );
    } else {
      await this.db.run(`DELETE FROM report_beacons WHERE report_id = ?`, [report.reportId]);
    }
    const BEACON_BATCH_SIZE = 10;
    for (let i = 0; i < report.leadArm.beacons.length; i += BEACON_BATCH_SIZE) {
      const chunk = report.leadArm.beacons.slice(i, i + BEACON_BATCH_SIZE);
      const placeholders = chunk.map(() => `(?,?,?,?,?,?,?,?)`).join(",");
      const values: unknown[] = [];
      for (const beacon of chunk) {
        values.push(
          report.reportId,
          canonicalLower,
          beacon.platform,
          beacon.format,
          beacon.endpointHost,
          isServerSideTaggingBeaconV3(beacon) ? 1 : 0,
          beacon.identifierCategories.length > 0 ? 1 : 0,
          beacon.requests
        );
      }
      if (pendingToken) {
        await this.db.run(
          `INSERT OR REPLACE INTO report_beacons (
            report_id, canonical_domain, platform, format, endpoint_host,
            server_side_tagging, has_identifiers, request_count
          )
          WITH batch(c1, c2, c3, c4, c5, c6, c7, c8) AS (VALUES ${placeholders})
          SELECT c1, c2, c3, c4, c5, c6, c7, c8 FROM batch
          WHERE EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
          [...values, report.reportId, pendingToken]
        );
      } else {
        await this.db.run(
          `INSERT OR REPLACE INTO report_beacons (
            report_id, canonical_domain, platform, format, endpoint_host,
            server_side_tagging, has_identifiers, request_count
          ) VALUES ${placeholders}`,
          values
        );
      }
    }
    if (pendingToken) {
      const committed = manifestFenceIso
        ? await this.db.run(
            `UPDATE reports SET report_digest = ?
             WHERE report_id = ? AND report_digest = ?
               AND NOT EXISTS (
                 SELECT 1 FROM index_meta WHERE key = 'seed_manifest_generated_at' AND value > ?
               )`,
            [digest, report.reportId, pendingToken, manifestFenceIso]
          )
        : await this.db.run(
            `UPDATE reports SET report_digest = ? WHERE report_id = ? AND report_digest = ?`,
            [digest, report.reportId, pendingToken]
          );
      if (committed.changes !== 1) {
        if (manifestFenceIso) {
          // Clean up only our own pending row if it still exists.
          try {
            await this.db.run(
              `DELETE FROM report_entities WHERE report_id = ? AND EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
              [report.reportId, report.reportId, pendingToken]
            );
          } catch {}
          try {
            await this.db.run(
              `DELETE FROM report_beacons WHERE report_id = ? AND EXISTS (SELECT 1 FROM reports WHERE report_id = ? AND report_digest = ?)`,
              [report.reportId, report.reportId, pendingToken]
            );
          } catch {}
          try {
            await this.db.run(`DELETE FROM reports WHERE report_id = ? AND report_digest = ?`, [
              report.reportId,
              pendingToken
            ]);
          } catch {}
          const latestWatermark = await this.getSeedManifestWatermark();
          if (latestWatermark && Date.parse(latestWatermark) > Date.parse(manifestFenceIso)) {
            return false;
          }
        }
        throw new Error(`Concurrent write superseded index update for ${report.reportId}`);
      }
    }
    return true;
  }

  async getReportMeta(reportId: string): Promise<IndexedReportRowV3 | null> {
    const row = await this.db.first<Record<string, unknown>>(
      `SELECT * FROM reports WHERE report_id = ?`,
      [reportId]
    );
    return row ? mapRow(row) : null;
  }

  /** Lightweight ID listing used for idempotent cold-start seed hydration. */
  async listIndexedReportIds(visibility?: IndexedReportVisibilityV3): Promise<Set<string>> {
    const rows = visibility
      ? await this.db.all<{ report_id: string }>(`SELECT report_id FROM reports WHERE visibility = ?`, [visibility])
      : await this.db.all<{ report_id: string }>(`SELECT report_id FROM reports`);
    return new Set(rows.map((r) => String(r.report_id)));
  }

  /** Lightweight ID, visibility, scan time, digest, expiry, derived metadata, and child-count map used by seed hydration to refresh or repair corpus rows safely. */
  async listIndexedReportStates(): Promise<Map<string, IndexedReportStateV3>> {
    // Count only fully indexed entities so hydration upgrades legacy NULL
    // rows once. Even a summary-only entry writes [] on its first refresh.
    const rows = await this.db.all<{
      report_id: string;
      visibility: string;
      scanned_at: string;
      report_digest: string;
      expires_at: string | null;
      cname_probe_status: string | null;
      derived_counts_version: string | null;
      distinct_parent_orgs: number;
      r2_key: string;
      entity_count: number;
      beacon_count: number;
    }>(
      `SELECT
         r.report_id,
         r.visibility,
         r.scanned_at,
         r.report_digest,
         r.expires_at,
         r.cname_probe_status,
         r.derived_counts_version,
         r.distinct_parent_orgs,
         r.r2_key,
         (SELECT COUNT(e.request_ids) FROM report_entities e WHERE e.report_id = r.report_id) AS entity_count,
         (SELECT COUNT(*) FROM report_beacons b WHERE b.report_id = r.report_id) AS beacon_count
       FROM reports r`
    );
    const states = new Map<string, IndexedReportStateV3>();
    for (const row of rows) {
      const vis = String(row.visibility);
      const visibility: IndexedReportVisibilityV3 =
        vis === "corpus" ? "corpus" : vis === "unlisted" ? "unlisted" : "public";
      const cnameStatus =
        row.cname_probe_status === "complete" ||
        row.cname_probe_status === "partial" ||
        row.cname_probe_status === "unavailable" ||
        row.cname_probe_status === "skipped"
          ? row.cname_probe_status
          : null;
      states.set(String(row.report_id), {
        visibility,
        scannedAt: String(row.scanned_at),
        reportDigest: String(row.report_digest),
        expiresAt: row.expires_at === null || row.expires_at === undefined ? null : String(row.expires_at),
        entityCount: Number(row.entity_count ?? 0),
        beaconCount: Number(row.beacon_count ?? 0),
        cnameProbeStatus: cnameStatus,
        derivedCountsVersion:
          row.derived_counts_version === null || row.derived_counts_version === undefined
            ? null
            : String(row.derived_counts_version),
        distinctParentOrgs: Number(row.distinct_parent_orgs ?? 0),
        r2Key: String(row.r2_key ?? "")
      });
    }
    return states;
  }

  /** Derived-count schema version last verified across the hydrated seed corpus. */
  async getSeedDerivedCountsVersion(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_derived_counts_version'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  /** Record the derived-count version verified across hydrated seeds (no-op if unchanged). */
  async updateSeedDerivedCountsVersion(version: string): Promise<void> {
    if (!version) return;
    const current = await this.getSeedDerivedCountsVersion();
    if (current === version) return;
    await this.runSerializedWrite(async () => {
      await this.db.run(
        `INSERT INTO index_meta (key, value) VALUES ('seed_derived_counts_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [version]
      );
    });
  }

  /** Monotonic ISO timestamp of the newest seed manifest that has hydrated this index. */
  async getSeedManifestWatermark(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_manifest_generated_at'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  /** Atomically advance the seed-manifest watermark; an older timestamp never moves it backward. */
  async updateSeedManifestWatermark(generatedAtIso: string): Promise<void> {
    const parsedMs = Date.parse(generatedAtIso);
    if (!Number.isFinite(parsedMs)) return;
    const normalizedIso = new Date(parsedMs).toISOString();
    await this.runSerializedWrite(() => this.advanceSeedManifestWatermark(normalizedIso));
  }

  private async advanceSeedManifestWatermark(normalizedIso: string): Promise<void> {
    await this.db.run(
      `INSERT INTO index_meta (key, value) VALUES ('seed_manifest_generated_at', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE excluded.value > index_meta.value`,
      [normalizedIso]
    );
  }

  /** ISO timestamp of the newest seed manifest whose shared storage watermark was durably published. */
  async getSeedSharedWatermarkPublishedAt(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_shared_watermark_published_at'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  /** Record that the shared storage seed watermark for `generatedAtIso` was durably published. */
  async updateSeedSharedWatermarkPublishedAt(generatedAtIso: string): Promise<void> {
    const parsedMs = Date.parse(generatedAtIso);
    if (!Number.isFinite(parsedMs)) return;
    const normalizedIso = new Date(parsedMs).toISOString();
    await this.runSerializedWrite(async () => {
      await this.db.run(
        `INSERT INTO index_meta (key, value) VALUES ('seed_shared_watermark_published_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value
         WHERE excluded.value > index_meta.value`,
        [normalizedIso]
      );
    });
  }

  /** True when a bundled corpus report was explicitly expired and pruned, so no-row seed fallback stays closed. */
  async isCorpusReportExpired(reportId: string, nowIso = new Date().toISOString()): Promise<boolean> {
    const row = await this.db.first<{ expires_at: string }>(
      `SELECT expires_at FROM expired_corpus_reports WHERE report_id = ?`,
      [reportId]
    );
    if (!row || typeof row.expires_at !== "string") return false;
    return !isLiveReportRowV3(row.expires_at, nowIso);
  }

  /** Map of explicitly expired bundled corpus report IDs to their recorded expiry timestamps. */
  async listExpiredCorpusReports(): Promise<Map<string, string>> {
    const rows = await this.db.all<{ report_id: string; expires_at: string }>(
      `SELECT report_id, expires_at FROM expired_corpus_reports`
    );
    const out = new Map<string, string>();
    for (const row of rows) {
      out.set(String(row.report_id), String(row.expires_at));
    }
    return out;
  }

  async queryCorpus(
    filters: CorpusQueryFiltersV3 = {},
    nowIso = new Date().toISOString()
  ): Promise<CorpusQueryResultV3> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const vis = filters.visibility ?? "all-public";
    if (vis === "all-public") {
      clauses.push(`r.visibility IN ('public', 'corpus')`);
    } else {
      clauses.push(`r.visibility = ?`);
      params.push(vis);
    }

    if (filters.latestPerSite !== false) {
      if (vis === "all-public") {
        // Curated `corpus` records always take precedence over ad-hoc `public`
        // scans for the same domain so public submissions cannot overwrite
        // curated corpus baselines.
        clauses.push(
          `r.report_id = (SELECT r2.report_id FROM live r2 WHERE r2.canonical_domain = r.canonical_domain AND r2.visibility IN ('public', 'corpus') ORDER BY CASE WHEN r2.visibility = 'corpus' THEN 0 ELSE 1 END, r2.scanned_at DESC, r2.report_id DESC LIMIT 1)`
        );
      } else {
        clauses.push(
          `r.report_id = (SELECT r2.report_id FROM live r2 WHERE r2.canonical_domain = r.canonical_domain AND r2.visibility = ? ORDER BY r2.scanned_at DESC, r2.report_id DESC LIMIT 1)`
        );
        params.push(vis);
      }
    }

    if (filters.query && filters.query.trim()) {
      const normalized = escapeLikePattern(normalizeSearchDomain(filters.query.slice(0, 128)));
      clauses.push(
        `(r.canonical_domain LIKE ? ESCAPE '\\' OR r.final_url LIKE ? ESCAPE '\\')`
      );
      const pat = `%${normalized}%`;
      params.push(pat, pat);
    }
    if (filters.entity) {
      clauses.push(`EXISTS (SELECT 1 FROM report_entities e WHERE e.report_id = r.report_id AND lower(e.entity) = lower(?))`);
      params.push(filters.entity);
    }
    if (filters.parentOrg) {
      const supportedParent = supportedParentOrgSql("r", "e");
      clauses.push(
        `EXISTS (SELECT 1 FROM report_entities e WHERE e.report_id = r.report_id AND ${supportedParent.sql} AND lower(e.parent_org) = lower(?))`
      );
      params.push(...supportedParent.params, filters.parentOrg);
    }
    if (filters.category) {
      clauses.push(`EXISTS (SELECT 1 FROM report_entities e WHERE e.report_id = r.report_id AND e.category = ?)`);
      params.push(filters.category);
    }
    if (filters.region) {
      clauses.push(`r.egress_region = ?`);
      params.push(filters.region);
    }
    if (typeof filters.minThirdPartyDomains === "number") {
      clauses.push(`r.third_party_domains >= ?`);
      params.push(filters.minThirdPartyDomains);
    }
    if (filters.hasKeystrokeLeaks) {
      clauses.push(`r.keystroke_leaks_count > 0 AND r.derived_counts_version = ? AND r.typing_counts_version = ?`);
      params.push(DERIVED_COUNTS_VERSION_V3, TYPING_COUNTS_VERSION_V3);
    }
    if (filters.hasCnameCloaks) {
      clauses.push(`r.cname_cloaks_count > 0 AND r.derived_counts_version = ?`);
      params.push(DERIVED_COUNTS_VERSION_V3);
    }
    if (filters.hasServerSideTagging) {
      clauses.push(`r.server_side_tagging_endpoints > 0 AND r.derived_counts_version = ?`);
      params.push(DERIVED_COUNTS_VERSION_V3);
    }
    if (filters.hasFingerprinting) {
      clauses.push(`r.fingerprint_kinds_count > 0 AND r.derived_counts_version = ?`);
      params.push(DERIVED_COUNTS_VERSION_V3);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const orderParams: unknown[] = [];
    let orderBy: string;
    if (filters.sort === "third-parties") {
      orderBy = `ORDER BY r.third_party_domains DESC, r.scanned_at DESC`;
    } else if (filters.sort === "tracking-requests") {
      orderParams.push(DERIVED_COUNTS_VERSION_V3);
      orderBy = `ORDER BY CASE WHEN r.derived_counts_version = ? THEN r.tracking_requests ELSE -1 END DESC, r.scanned_at DESC`;
    } else if (filters.sort === "cookies") {
      orderBy = `ORDER BY r.cookies_total DESC, r.scanned_at DESC`;
    } else {
      orderBy = `ORDER BY r.scanned_at DESC, r.report_id DESC`;
    }

    const limit = Math.max(1, Math.min(200, Math.floor(filters.limit ?? 50)));
    const offset = Math.max(0, Math.floor(filters.offset ?? 0));

    const countRow = await this.db.first<{ cnt: number }>(
      `WITH ${LIVE_REPORTS_CTE} SELECT COUNT(*) AS cnt FROM live r ${where}`,
      [nowIso, ...params]
    );
    const rows = await this.db.all<Record<string, unknown>>(
      `WITH ${LIVE_REPORTS_CTE} SELECT r.* FROM live r ${where} ${orderBy} LIMIT ? OFFSET ?`,
      [nowIso, ...params, ...orderParams, limit, offset]
    );

    return {
      total: Number(countRow?.cnt ?? 0),
      items: rows.map(mapRow)
    };
  }

  async getSiteHistory(
    canonicalDomain: string,
    limit = 25,
    nowIso = new Date().toISOString(),
    offset = 0
  ): Promise<IndexedReportRowV3[]> {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const safeOffset = Math.max(0, Math.floor(offset));
    const rows = await this.db.all<Record<string, unknown>>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT * FROM live
       WHERE canonical_domain = ? AND visibility IN ('public', 'corpus')
       ORDER BY scanned_at DESC, report_id DESC
       LIMIT ? OFFSET ?`,
      [nowIso, canonicalDomain.toLowerCase(), safeLimit, safeOffset]
    );
    return rows.map(mapRow);
  }

  async countSiteHistory(
    canonicalDomain: string,
    nowIso = new Date().toISOString()
  ): Promise<number> {
    const row = await this.db.first<{ cnt: number }>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT COUNT(*) AS cnt FROM live
       WHERE canonical_domain = ? AND visibility IN ('public', 'corpus')`,
      [nowIso, canonicalDomain.toLowerCase()]
    );
    return Number(row?.cnt ?? 0);
  }

  /** Reverse vendor lookup: find every site contacting an entity or parent organization. */
  async getEntityFootprint(
    name: string,
    limit = 100,
    nowIso = new Date().toISOString()
  ): Promise<EntityFootprintResultV3> {
    const trimmed = name.trim().slice(0, 128);
    const totalSitesRow = await this.db.first<{ cnt: number }>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT COUNT(DISTINCT canonical_domain) AS cnt FROM live WHERE visibility IN ('public', 'corpus')`,
      [nowIso]
    );
    const corpusSites = Number(totalSitesRow?.cnt ?? 0);

    const supportedFootprintParent = supportedParentOrgSql("r", "e");
    const matchedCountRow = await this.db.first<{ cnt: number }>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT COUNT(DISTINCT e.canonical_domain) AS cnt
       FROM report_entities e
       JOIN live r ON r.report_id = e.report_id
       WHERE r.visibility IN ('public', 'corpus')
         AND r.report_id = (
           SELECT r2.report_id FROM live r2
           WHERE r2.canonical_domain = r.canonical_domain AND r2.visibility IN ('public', 'corpus')
           ORDER BY CASE WHEN r2.visibility = 'corpus' THEN 0 ELSE 1 END, r2.scanned_at DESC, r2.report_id DESC LIMIT 1
         )
         AND (lower(e.entity) = lower(?) OR (${supportedFootprintParent.sql} AND lower(e.parent_org) = lower(?)))`,
      [nowIso, trimmed, ...supportedFootprintParent.params, trimmed]
    );
    const totalSites = Number(matchedCountRow?.cnt ?? 0);

    // A redirect chain can match several children of one parent. Union
    // request IDs within each report before ordering or limiting the sites.
    // Keep historical totals for compatibility, explicitly marked inexact.
    const rows = await this.db.all<Record<string, unknown>>(
      `WITH ${LIVE_REPORTS_CTE}, matched AS (
       SELECT e.*
       FROM report_entities e
       JOIN live r ON r.report_id = e.report_id
       WHERE r.visibility IN ('public', 'corpus')
         AND r.report_id = (
           SELECT r2.report_id FROM live r2
           WHERE r2.canonical_domain = r.canonical_domain AND r2.visibility IN ('public', 'corpus')
           ORDER BY CASE WHEN r2.visibility = 'corpus' THEN 0 ELSE 1 END, r2.scanned_at DESC, r2.report_id DESC LIMIT 1
         )
         AND (lower(e.entity) = lower(?) OR (${supportedFootprintParent.sql} AND lower(e.parent_org) = lower(?)))
       ), totals AS (
         SELECT canonical_domain, report_id, scanned_at, MIN(category) AS category,
                SUM(domain_count) AS domain_count, SUM(request_count) AS legacy_count,
                MIN(CASE WHEN json_array_length(request_ids) = request_count THEN 1 ELSE 0 END) AS has_ids
         FROM matched
         GROUP BY canonical_domain, report_id, scanned_at
       ), requests AS (
         SELECT e.report_id, COUNT(DISTINCT j.value) AS distinct_count,
                json_group_array(DISTINCT j.value) AS ids
         FROM matched e, json_each(e.request_ids) j
         GROUP BY e.report_id
       )
       SELECT t.*, CASE WHEN t.has_ids THEN COALESCE(q.distinct_count, 0) ELSE t.legacy_count END AS request_count,
              CASE WHEN t.has_ids THEN COALESCE(q.ids, '[]') END AS request_ids
       FROM totals t LEFT JOIN requests q ON q.report_id = t.report_id
       ORDER BY request_count DESC, t.canonical_domain ASC
       LIMIT ?`,
      [nowIso, trimmed, ...supportedFootprintParent.params, trimmed, Math.max(1, Math.min(500, limit))]
    );

    const sites = rows.map((r) => ({
      canonicalDomain: String(r.canonical_domain),
      reportId: String(r.report_id),
      scannedAt: String(r.scanned_at),
      category: String(r.category),
      requestCount: Number(r.request_count),
      ...(typeof r.request_ids === "string"
        ? { requestIds: (JSON.parse(r.request_ids) as number[]).sort((a, b) => a - b) }
        : { requestCountApproximate: true }),
      domainCount: Number(r.domain_count)
    }));

    return {
      name: trimmed,
      totalSites,
      corpusSites,
      prevalencePct: corpusSites > 0 ? Math.min(100, Math.round((totalSites / corpusSites) * 1000) / 10) : 0,
      sites
    };
  }

  /** O(1) SQL aggregate statistics over latest-per-site public/corpus reports. */
  async getCorpusOverviewStats(nowIso = new Date().toISOString()): Promise<CorpusOverviewStatsV3> {
    // Every statement below starts with this, so each binds nowIso first.
    const latestCte = `
      WITH ${LIVE_REPORTS_CTE},
      latest AS (
        SELECT r.*
        FROM live r
        WHERE r.visibility IN ('public', 'corpus')
          AND r.report_id = (
            SELECT r2.report_id FROM live r2
            WHERE r2.canonical_domain = r.canonical_domain AND r2.visibility IN ('public', 'corpus')
            ORDER BY CASE WHEN r2.visibility = 'corpus' THEN 0 ELSE 1 END, r2.scanned_at DESC, r2.report_id DESC LIMIT 1
          )
      )`;

    const totals = await this.db.first<Record<string, unknown>>(
      `${latestCte}
       SELECT
         (SELECT COUNT(*) FROM live WHERE visibility IN ('public', 'corpus')) AS total_reports,
         COUNT(*) AS distinct_sites,
         SUM(CASE WHEN network_probe_status IS NOT NULL THEN 1 ELSE 0 END) AS known_network_status_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' THEN 1 ELSE 0 END) AS measured_network_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS derived_current_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND cname_probe_status = 'complete' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS measured_cname_sites,
         SUM(CASE WHEN network_probe_status IS NOT NULL AND derived_counts_version = ? AND typing_counts_version = ? THEN 1 ELSE 0 END) AS known_keystroke_status_sites,
         SUM(CASE WHEN network_probe_status IS NOT NULL AND derived_counts_version = ? AND typing_counts_version = ? AND keystroke_fields_typed > 0 AND keystroke_leaks_count > 0 THEN 1 ELSE 0 END) AS ks,
         SUM(CASE WHEN network_probe_status IS NOT NULL AND derived_counts_version = ? AND typing_counts_version = ? AND keystroke_fields_typed > 0 THEN 1 ELSE 0 END) AS ks_tested,
         SUM(CASE WHEN network_probe_status IS NOT NULL AND derived_counts_version = ? AND typing_counts_version = ? AND keystroke_fields_typed > 0 AND (network_probe_status != 'complete' OR load_outcome != 'ok' OR keystroke_probe_status IS NULL OR keystroke_probe_status != 'complete') THEN 1 ELSE 0 END) AS ks_partial,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND cname_probe_status = 'complete' AND derived_counts_version = ? AND cname_cloaks_count > 0 THEN 1 ELSE 0 END) AS cname,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND derived_counts_version = ? AND server_side_tagging_endpoints > 0 THEN 1 ELSE 0 END) AS sgtm,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'partial' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS partial_current_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'partial' AND derived_counts_version = ? AND server_side_tagging_endpoints > 0 THEN 1 ELSE 0 END) AS partial_analytics,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND derived_counts_version = ? AND fingerprint_kinds_count > 0 THEN 1 ELSE 0 END) AS fp
       FROM latest`,
      [
        nowIso,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        TYPING_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        TYPING_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        TYPING_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        TYPING_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3,
        DERIVED_COUNTS_VERSION_V3
      ]
    );

    const knownNetworkStatusSites = Number(totals?.known_network_status_sites ?? 0);
    const measuredNetworkSites = Number(totals?.measured_network_sites ?? 0);
    const knownKeystrokeStatusSites = Number(totals?.known_keystroke_status_sites ?? 0);
    const sitesWithKeystrokePartialCapture = Number(totals?.ks_partial ?? 0);
    const derivedCountsCurrentSites = Number(totals?.derived_current_sites ?? 0);
    const measuredCnameSites = Number(totals?.measured_cname_sites ?? 0);
    // The median of an even count is the mean of its two middle values, as in
    // lib/category-rollups.ts; the card labels this number "Median".
    const medianRows =
      measuredNetworkSites > 0
        ? await this.db.all<{ third_party_domains: number }>(
            `${latestCte} SELECT third_party_domains FROM latest WHERE load_outcome = 'ok' AND network_probe_status = 'complete' ORDER BY third_party_domains ASC LIMIT ? OFFSET ?`,
            measuredNetworkSites % 2 === 0
              ? [nowIso, 2, measuredNetworkSites / 2 - 1]
              : [nowIso, 1, Math.floor(measuredNetworkSites / 2)]
          )
        : [];
    const medianThirdPartyDomains =
      medianRows.length === 0
        ? 0
        : medianRows.reduce((sum, row) => sum + Number(row.third_party_domains ?? 0), 0) / medianRows.length;

    const supportedLatestParent = supportedParentOrgSql("l", "e");
    const topEntitiesRows = await this.db.all<Record<string, unknown>>(
      `${latestCte}
       SELECT
         e.entity,
         CASE WHEN ${supportedLatestParent.sql} THEN e.parent_org ELSE '' END AS parent_org,
         e.category,
         COUNT(DISTINCT e.canonical_domain) AS site_count
       FROM report_entities e
       JOIN latest l ON l.report_id = e.report_id
       GROUP BY e.entity, CASE WHEN ${supportedLatestParent.sql} THEN e.parent_org ELSE '' END, e.category
       ORDER BY site_count DESC, e.entity ASC
       LIMIT 15`,
      [nowIso, ...supportedLatestParent.params, ...supportedLatestParent.params]
    );

    const topParentRows = await this.db.all<Record<string, unknown>>(
      `${latestCte}
       SELECT e.parent_org, COUNT(DISTINCT e.canonical_domain) AS site_count
       FROM report_entities e
       JOIN latest l ON l.report_id = e.report_id
       WHERE ${supportedLatestParent.sql}
       GROUP BY e.parent_org
       ORDER BY site_count DESC, e.parent_org ASC
       LIMIT 12`,
      [nowIso, ...supportedLatestParent.params]
    );

    return {
      totalReports: Number(totals?.total_reports ?? 0),
      distinctSites: Number(totals?.distinct_sites ?? 0),
      knownNetworkStatusSites,
      measuredNetworkSites,
      knownKeystrokeStatusSites,
      sitesWithKeystrokePartialCapture,
      derivedCountsCurrentSites,
      measuredCnameSites,
      medianThirdPartyDomains,
      sitesWithKeystrokeLeaks: Number(totals?.ks ?? 0),
      sitesWithKeystrokeProbeExercised: Number(totals?.ks_tested ?? 0),
      sitesWithCnameCloaks: Number(totals?.cname ?? 0),
      sitesWithServerSideTagging: Number(totals?.sgtm ?? 0),
      partialNetworkSitesWithCurrentCounts: Number(totals?.partial_current_sites ?? 0),
      sitesWithFirstPartyAnalyticsOnPartialVisits: Number(totals?.partial_analytics ?? 0),
      sitesWithFingerprinting: Number(totals?.fp ?? 0),
      topEntities: topEntitiesRows.map((r) => ({
        entity: String(r.entity),
        parentOrg: String(r.parent_org),
        category: String(r.category),
        siteCount: Number(r.site_count)
      })),
      topParentOrgs: topParentRows.map((r) => ({
        parentOrg: String(r.parent_org),
        siteCount: Number(r.site_count)
      }))
    };
  }

  /** Clean up expired report metadata rows (blobs expire natively via R2 object lifecycle or `pruneExpiredReports`). */
  async deleteExpiredRows(nowIso = new Date().toISOString()): Promise<number> {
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

  /** Removes every index row of one report. Returns how many `reports` rows went. */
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

  /**
   * Bound deletion attempts, including failures. Rotate between the index,
   * unindexed leases and corpus tombstones when a single source fills a pass.
   * Failed objects keep their row, lease or tombstone for the next sweep.
   */
  async pruneExpiredReports(
    blobStore: PruneStore,
    nowIso = new Date().toISOString(),
    limit = 100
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
        return leasePosition(JSON.parse(raw));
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
      await deleteCachedReportPdfsV3(blobStore, reportId, { reportDigest });
      await blobStore.delete(key);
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
          const report = JSON.parse(raw) as ScanReportV3;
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
            const lease = JSON.parse(raw) as { reportId?: unknown; expiresAt?: unknown };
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

  async function executeQuery<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = []
  ): Promise<{ results: T[]; changes: number }> {
    const body = params.length > 0 ? JSON.stringify({ sql, params: [...params] }) : JSON.stringify({ sql });
    const resp = await doFetch(queryUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiToken}`,
        "content-type": "application/json"
      },
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });

    const rawText = await resp.text();
    type D1RestPayload = {
      success?: boolean;
      errors?: Array<{ code?: number; message?: string }>;
      result?: Array<{ success?: boolean; results?: T[]; meta?: { changes?: number } }>;
    };
    let payload: D1RestPayload | null = null;
    try {
      payload = JSON.parse(rawText) as D1RestPayload;
    } catch {
      payload = null;
    }

    if (!resp.ok || !payload?.success) {
      const apiErr = payload?.errors?.[0]?.message || `HTTP ${resp.status}`;
      throw new Error(`Cloudflare D1 query failed: ${apiErr}`);
    }

    const first = Array.isArray(payload.result) ? payload.result[0] : undefined;
    if (first && first.success === false) {
      throw new Error("Cloudflare D1 statement returned success=false");
    }

    return {
      results: Array.isArray(first?.results) ? first.results : [],
      changes: Number(first?.meta?.changes ?? 0)
    };
  }

  return {
    supportsTransactions: false,
    async exec(sql: string) {
      await executeQuery(sql);
    },
    async run(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery(sql, params);
      return { changes: res.changes };
    },
    async all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery<T>(sql, params);
      return res.results;
    },
    async first<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const res = await executeQuery<T>(sql, params);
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
  const sqlite = new DatabaseSync(dbFilePath);
  if (dbFilePath !== ":memory:") {
    try {
      sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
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
  await store.init();
  return { store, close: () => sqlite.close() };
}

function escapeLikePattern(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function normalizeSearchDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  try {
    if (/^https?:\/\//i.test(trimmed)) return new URL(trimmed).hostname.replace(/^www\./, "");
  } catch {}
  return trimmed.replace(/^www\./, "");
}

function mapRow(r: Record<string, unknown>): IndexedReportRowV3 {
  return {
    reportId: String(r.report_id),
    canonicalDomain: String(r.canonical_domain),
    // Rows indexed by older writers may predate the URL rules used on insert.
    finalUrl: redactUrlV3(String(r.final_url)),
    scannedAt: String(r.scanned_at),
    visibility: String(r.visibility) as IndexedReportVisibilityV3,
    egressRegion: String(r.egress_region),
    device: String(r.device),
    loadOutcome: String(r.load_outcome),
    httpStatus: r.http_status === null || r.http_status === undefined ? null : Number(r.http_status),
    totalRequests: Number(r.total_requests ?? 0),
    thirdPartyRequests: Number(r.third_party_requests ?? 0),
    thirdPartyDomains: Number(r.third_party_domains ?? 0),
    trackingRequests: Number(r.tracking_requests ?? 0),
    shieldsBlockedStandard: Number(r.shields_blocked_standard ?? 0),
    shieldsBlockedAggressive: Number(r.shields_blocked_aggressive ?? 0),
    distinctEntities: Number(r.distinct_entities ?? 0),
    distinctParentOrgs: Number(r.distinct_parent_orgs ?? 0),
    cookiesTotal: Number(r.cookies_total ?? 0),
    thirdPartyCookies: Number(r.third_party_cookies ?? 0),
    longLivedCookies: Number(r.long_lived_cookies ?? 0),
    partitionedCookies: Number(r.partitioned_cookies ?? 0),
    storageKeysTotal: Number(r.storage_keys_total ?? 0),
    websocketsTotal: Number(r.websockets_total ?? 0),
    serviceWorkersTotal: Number(r.service_workers_total ?? 0),
    beaconPlatforms: Number(r.beacon_platforms ?? 0),
    serverSideTaggingEndpoints: Number(r.server_side_tagging_endpoints ?? 0),
    cnameCloaksCount: Number(r.cname_cloaks_count ?? 0),
    fingerprintKindsCount: Number(r.fingerprint_kinds_count ?? 0),
    keystrokeLeaksCount: Number(r.keystroke_leaks_count ?? 0),
    keystrokeFieldsTyped: Number(r.keystroke_fields_typed ?? 0),
    ...(typeof r.network_probe_status === "string"
      ? { networkProbeStatus: r.network_probe_status as ProbeCoverageStatus }
      : {}),
    ...(typeof r.cookies_probe_status === "string"
      ? { cookiesProbeStatus: r.cookies_probe_status as ProbeCoverageStatus }
      : {}),
    ...(typeof r.adblock_lists_probe_status === "string"
      ? { adblockListsProbeStatus: r.adblock_lists_probe_status as ProbeCoverageStatus }
      : {}),
    ...(typeof r.keystroke_probe_status === "string"
      ? { keystrokeProbeStatus: r.keystroke_probe_status as ProbeCoverageStatus }
      : {}),
    ...(typeof r.cname_probe_status === "string"
      ? { cnameProbeStatus: r.cname_probe_status as ProbeCoverageStatus }
      : {}),
    ...(typeof r.derived_counts_version === "string"
      ? { derivedCountsVersion: r.derived_counts_version }
      : {}),
    ...(typeof r.typing_counts_version === "string"
      ? { typingCountsVersion: r.typing_counts_version }
      : {}),
    r2Key: String(r.r2_key),
    reportDigest: String(r.report_digest),
    expiresAt: r.expires_at === null || r.expires_at === undefined ? null : String(r.expires_at)
  };
}

/** Minimal subset shared by Cloudflare D1 bindings, D1 HTTP REST, and Node `node:sqlite`. */
export type SqlExecutorV3 = {
  /** Whether the backing SQL engine accepts explicit `BEGIN IMMEDIATE` / `COMMIT` statements. */
  supportsTransactions?: boolean;
  /** The HTTP adapter can batch the trusted idempotent schema in one request. */
  initializeSchema?(): Promise<void>;
  exec(sql: string): Promise<void> | void;
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }> | { changes: number };
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> | T[];
  first<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T | null> | T | null;
};

/** SQLite writes and cleanup share the connection's single transaction queue. */
export type RunSerializedWrite = <T>(work: () => Promise<T>) => Promise<T>;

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
    PRIMARY KEY (report_id, entity),
    FOREIGN KEY (report_id) REFERENCES reports(report_id) ON DELETE CASCADE
  )`,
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
    PRIMARY KEY (report_id, platform, endpoint_host),
    FOREIGN KEY (report_id) REFERENCES reports(report_id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS expired_corpus_reports (
    report_id TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    blob_cleaned_at TEXT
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
  expired_corpus_reports: ["report_id", "expires_at", "blob_cleaned_at"]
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
 * - `report_entities.request_ids` and `expired_corpus_reports.blob_cleaned_at` are also additive.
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
      if (table === "expired_corpus_reports" && col === "blob_cleaned_at") continue;
      unmigratable.push(`${table}.${col}`);
    }
  }
  return unmigratable;
}

// Mirror parseReportExpiryMsV3 for pre-existing rows without rewriting the
// index. SQLite alone accepts relative times and rolls invalid dates forward.
// Return SQL NULL for malformed deadlines so neither comparison matches.
const UTC_FORMAT = "'%Y-%m-%dT%H:%M:%fZ'";
export function expiryUtcSql(column: "expires_at" | "t.expires_at"): string {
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
export const EXPIRY_UTC = expiryUtcSql("expires_at");

// Include pending D1 writes until they finish or expire. Permanent evidence
// has no deadline and neither it nor the corpus consumes a share slot.
export function shareCapacityGuard(maxCount: number) {
  const now = new Date().toISOString();
  return {
    sql: `(SELECT COUNT(*) FROM reports
      WHERE expires_at >= date(?, '-1 day') AND ${EXPIRY_UTC} > ?
        AND visibility IN ('unlisted', 'public')) < ?`,
    args: [now, now, maxCount]
  };
}


// Keep a raw range on idx_reports_expires_at for cleanup and capacity.
// A zoned timestamp's calendar date can be one day either side of UTC.
export const EXPIRED_REPORT_SQL = `expires_at IS NOT NULL AND expires_at < date(?, '+2 days') AND ${EXPIRY_UTC} <= ?`;

// Rows that have not expired and have finished committing all child rows
// (live while expires_at is later than now and report_digest is neither empty
// nor an in-flight `pending:<token>` marker). It filters expiry and write
// completeness only: every read keeps its own visibility clauses. Each
// statement binds its one "now" first.
export const LIVE_REPORTS_CTE = `live AS (SELECT * FROM reports
  WHERE (expires_at IS NULL OR ${EXPIRY_UTC} > strftime(${UTC_FORMAT}, ?))
    AND report_digest != '' AND report_digest NOT LIKE 'pending:%')`;

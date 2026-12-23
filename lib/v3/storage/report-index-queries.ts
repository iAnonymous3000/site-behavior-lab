import { corpusVendorNamesV3 } from "../corpus-vendor";
import { CURATED_DOTTED_PARENT_ORGS_LOWER_V3 } from "../entity-catalog";
import { redactUrlV3 } from "../redaction";
import { isReportLiveV3, parseReportExpiryMsV3 } from "../report-expiry";
import {
  DERIVED_COUNTS_VERSION_V3,
  TYPING_COUNTS_VERSION_V3,
  type CorpusOverviewStatsV3,
  type EntityFootprintResultV3,
  type IndexedReportRowV3,
  type IndexedReportVisibilityV3,
  type ProbeCoverageStatus,
  type ServiceCategoryV3
} from "../schema";
import { LIVE_REPORTS_CTE, type SqlExecutorV3 } from "./report-index-sql";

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

/** Direct metadata reads include pending rows. Public listings use LIVE_REPORTS_CTE. */
export class ReportIndexQueries {
  private readonly db: Pick<SqlExecutorV3, "first" | "all">;

  constructor(db: Pick<SqlExecutorV3, "first" | "all">) {
    this.db = db;
  }

  async getReportMeta(reportId: string): Promise<IndexedReportRowV3 | null> {
    const row = await this.db.first<Record<string, unknown>>(
      `SELECT * FROM reports WHERE report_id = ?`,
      [reportId]
    );
    return row ? mapRow(row) : null;
  }

  async listIndexedReportIds(visibility?: IndexedReportVisibilityV3): Promise<Set<string>> {
    const rows = visibility
      ? await this.db.all<{ report_id: string }>(`SELECT report_id FROM reports WHERE visibility = ?`, [visibility])
      : await this.db.all<{ report_id: string }>(`SELECT report_id FROM reports`);
    return new Set(rows.map((r) => String(r.report_id)));
  }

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

  async getSeedDerivedCountsVersion(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_derived_counts_version'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  async getSeedManifestWatermark(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_manifest_generated_at'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  async getSeedSharedWatermarkPublishedAt(): Promise<string | null> {
    const row = await this.db.first<{ value: string }>(
      `SELECT value FROM index_meta WHERE key = 'seed_shared_watermark_published_at'`
    );
    return row && typeof row.value === "string" && row.value.length > 0 ? row.value : null;
  }

  async isCorpusReportExpired(reportId: string, nowIso: string): Promise<boolean> {
    const row = await this.db.first<{ expires_at: string }>(
      `SELECT expires_at FROM expired_corpus_reports WHERE report_id = ?`,
      [reportId]
    );
    if (!row || typeof row.expires_at !== "string") return false;
    return !isLiveReportRowV3(row.expires_at, nowIso);
  }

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
    filters: CorpusQueryFiltersV3,
    nowIso: string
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
    if (filters.entity?.trim()) {
      const names = corpusVendorNamesV3(filters.entity);
      const placeholders = names.map(() => "lower(?)").join(", ");
      clauses.push(`EXISTS (SELECT 1 FROM report_entities e WHERE e.report_id = r.report_id AND lower(e.entity) IN (${placeholders}))`);
      params.push(...names);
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
    limit: number,
    nowIso: string,
    offset: number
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
    nowIso: string
  ): Promise<number> {
    const row = await this.db.first<{ cnt: number }>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT COUNT(*) AS cnt FROM live
       WHERE canonical_domain = ? AND visibility IN ('public', 'corpus')`,
      [nowIso, canonicalDomain.toLowerCase()]
    );
    return Number(row?.cnt ?? 0);
  }

  async getEntityFootprint(
    name: string,
    limit: number,
    nowIso: string
  ): Promise<EntityFootprintResultV3> {
    const trimmed = name.trim().slice(0, 128);
    const totalSitesRow = await this.db.first<{ cnt: number; gaps: number; controls: number }>(
      `WITH ${LIVE_REPORTS_CTE}
       SELECT COUNT(*) AS cnt, COUNT(CASE WHEN network_probe_status IS NOT 'complete' THEN 1 END) AS gaps,
              COUNT(CASE WHEN canonical_domain = 'example.com' THEN 1 END) AS controls
       FROM (
         SELECT canonical_domain, network_probe_status, ROW_NUMBER() OVER (
           PARTITION BY canonical_domain ORDER BY CASE WHEN visibility = 'corpus' THEN 0 ELSE 1 END, scanned_at DESC, report_id DESC
         ) AS position
         FROM live WHERE visibility IN ('public', 'corpus')
       ) WHERE position = 1`,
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
                json_group_array(DISTINCT entity) AS entities,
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
      matchedEntities: (JSON.parse(String(r.entities)) as string[]).sort(),
      ...(typeof r.request_ids === "string"
        ? { requestIds: (JSON.parse(r.request_ids) as number[]).sort((a, b) => a - b) }
        : { requestCountApproximate: true }),
      domainCount: Number(r.domain_count)
    }));

    return {
      name: trimmed,
      totalSites,
      corpusSites,
      ...(Number(totalSitesRow?.controls) > 0 && { includesExampleControl: true }),
      incompleteNetworkSites: Number(totalSitesRow?.gaps ?? 0),
      prevalencePct: corpusSites > 0 ? Math.min(100, Math.round((totalSites / corpusSites) * 1000) / 10) : 0,
      sites
    };
  }

  async getCorpusOverviewStats(nowIso: string): Promise<CorpusOverviewStatsV3> {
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

    const typingKnown = "network_probe_status IS NOT NULL AND derived_counts_version = ? AND typing_counts_version = ?";
    // A page can send a test value and clear the field before readback.
    // Count that partial test without treating a failed readback alone as a test.
    const typingTested = `${typingKnown} AND (keystroke_fields_typed > 0 OR
       (keystroke_fields_typed = 0 AND keystroke_probe_status = 'partial' AND keystroke_leaks_count > 0))`;
    // A DNS gap can affect a complete request log. Count the site once even
    // if both probes were partial, and never infer coverage from a missing status.
    const partialCname = `load_outcome = 'ok' AND derived_counts_version = ?
       AND network_probe_status IN ('complete', 'partial') AND cname_probe_status IN ('complete', 'partial')
       AND (network_probe_status = 'partial' OR cname_probe_status = 'partial')`;
    const totals = await this.db.first<Record<string, unknown>>(
      `${latestCte}
       SELECT
         (SELECT COUNT(*) FROM live WHERE visibility IN ('public', 'corpus')) AS total_reports,
         COUNT(*) AS distinct_sites,
         SUM(CASE WHEN network_probe_status IS NOT NULL THEN 1 ELSE 0 END) AS known_network_status_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' THEN 1 ELSE 0 END) AS measured_network_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS derived_current_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND cname_probe_status = 'complete' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS measured_cname_sites,
         SUM(CASE WHEN ${typingKnown} THEN 1 ELSE 0 END) AS known_keystroke_status_sites,
         SUM(CASE WHEN ${typingTested} AND keystroke_leaks_count > 0 THEN 1 ELSE 0 END) AS ks,
         SUM(CASE WHEN ${typingTested} THEN 1 ELSE 0 END) AS ks_tested,
         SUM(CASE WHEN ${typingTested} AND (network_probe_status != 'complete' OR load_outcome != 'ok' OR keystroke_probe_status IS NULL OR keystroke_probe_status != 'complete') THEN 1 ELSE 0 END) AS ks_partial,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND cname_probe_status = 'complete' AND derived_counts_version = ? AND cname_cloaks_count > 0 THEN 1 ELSE 0 END) AS cname,
         SUM(CASE WHEN ${partialCname} THEN 1 ELSE 0 END) AS partial_cname_sites,
         SUM(CASE WHEN ${partialCname} AND cname_cloaks_count > 0 THEN 1 ELSE 0 END) AS partial_cname_matches,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'complete' AND derived_counts_version = ? AND server_side_tagging_endpoints > 0 THEN 1 ELSE 0 END) AS sgtm,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'partial' AND derived_counts_version = ? THEN 1 ELSE 0 END) AS partial_current_sites,
         SUM(CASE WHEN load_outcome = 'ok' AND network_probe_status = 'partial' AND derived_counts_version = ? AND server_side_tagging_endpoints > 0 THEN 1 ELSE 0 END) AS partial_analytics,
         COUNT(CASE WHEN canonical_domain = 'example.com' THEN 1 END) AS controls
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
      partialCnameSites: Number(totals?.partial_cname_sites ?? 0),
      sitesWithCnameCloaksOnPartialVisits: Number(totals?.partial_cname_matches ?? 0),
      medianThirdPartyDomains,
      sitesWithKeystrokeLeaks: Number(totals?.ks ?? 0),
      sitesWithKeystrokeProbeExercised: Number(totals?.ks_tested ?? 0),
      sitesWithCnameCloaks: Number(totals?.cname ?? 0),
      sitesWithServerSideTagging: Number(totals?.sgtm ?? 0),
      partialNetworkSitesWithCurrentCounts: Number(totals?.partial_current_sites ?? 0),
      sitesWithFirstPartyAnalyticsOnPartialVisits: Number(totals?.partial_analytics ?? 0),
      ...(Number(totals?.controls) > 0 && { includesExampleControl: true }),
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

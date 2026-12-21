import { canonicalReportExpiryV3 } from "../report-expiry";
import { isServerSideTaggingBeaconV3, type ScanReportV3 } from "../schema";
import { V3ShareCapacityError } from "../share-retention";
import { prepareIndexedReportWrite, type ReportIndexWriteV3 } from "./report-index-projection";
import { EXPIRY_UTC, type RunSerializedWrite, type SqlExecutorV3 } from "./report-index-sql";

/** True when a row's digest marks an unfinished transactionless write. */
export function isPendingReportDigestV3(reportDigest: string): boolean {
  return reportDigest === "" || reportDigest.startsWith("pending:");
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

type SeedState = {
  supportsAtomicSeedBatches(): boolean;
  getSeedManifestWatermark(): Promise<string | null>;
  getSeedDerivedCountsVersion(): Promise<string | null>;
};

/** Publish all rows under a local transaction or a unique D1 fencing token. */
export class ReportIndexWrites {
  private readonly db: SqlExecutorV3;
  private readonly runSerializedWrite: RunSerializedWrite;
  private readonly seeds: SeedState;

  constructor(db: SqlExecutorV3, runSerializedWrite: RunSerializedWrite, seeds: SeedState) {
    this.db = db;
    this.runSerializedWrite = runSerializedWrite;
    this.seeds = seeds;
  }

  async indexReport(
    report: ScanReportV3,
    meta: ReportIndexWriteV3
  ): Promise<void> {
    await this.runSerializedWrite(() => this.writeReportRows(report, meta));
  }

  async hasShareCapacity(maxCount: number): Promise<boolean> {
    const guard = shareCapacityGuard(maxCount);
    const row = await this.db.first<{ available: number }>(`SELECT ${guard.sql} AS available`, guard.args);
    return row?.available === 1;
  }

  async indexSeedReportIfCurrent(
    report: ScanReportV3,
    meta: ReportIndexWriteV3,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs)) return false;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const existingWatermark = await this.seeds.getSeedManifestWatermark();
      if (existingWatermark && Date.parse(existingWatermark) > manifestMs) {
        return false;
      }
      return this.writeReportRows(report, { ...meta, source: "verified-seed" }, normalizedIso);
    });
  }

  async insertNewSeedsIfCurrent(
    entries: readonly { report: ScanReportV3; r2Key: string }[],
    manifestEffectiveIso: string
  ): Promise<number | null> {
    if (!this.seeds.supportsAtomicSeedBatches()) throw new Error("Seed batch requires a transactional index.");
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs) || !entries.length) return null;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const current = await this.seeds.getSeedManifestWatermark();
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

  async retireSupersededSeedRowIfCurrent(
    reportId: string,
    manifestEffectiveIso: string
  ): Promise<boolean> {
    const manifestMs = Date.parse(manifestEffectiveIso);
    if (!Number.isFinite(manifestMs)) return false;
    const normalizedIso = new Date(manifestMs).toISOString();
    return this.runSerializedWrite(async () => {
      const existingWatermark = await this.seeds.getSeedManifestWatermark();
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

  async updateCorpusDigestIfConsistent(
    report: ScanReportV3,
    r2Key: string,
    previousDigest: string,
    manifestEffectiveIso?: string
  ): Promise<boolean> {
    if (isPendingReportDigestV3(previousDigest)) return false;
    const manifestMs = manifestEffectiveIso ? Date.parse(manifestEffectiveIso) : Number.NaN;
    const normalizedManifestIso = Number.isFinite(manifestMs) ? new Date(manifestMs).toISOString() : null;
    const prepared = prepareIndexedReportWrite(report, { r2Key, visibility: "corpus", source: "verified-seed" });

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
        const currentWatermark = await this.seeds.getSeedManifestWatermark();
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
    const prepared = prepareIndexedReportWrite(report, meta);
    const { digest, canonicalLower, entityRows, parentValues } = prepared;
    const transactionless = this.db.supportsTransactions === false;
    // On transactionless D1, each write mints a unique fencing token in
    // report_digest so overlapping writers cannot overwrite or commit each
    // other's child rows, and public queries hide uncommitted rows until CAS.
    const pendingToken = transactionless ? `pending:${Date.now()}:${crypto.randomUUID()}` : null;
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
          const latestWatermark = await this.seeds.getSeedManifestWatermark();
          if (latestWatermark && Date.parse(latestWatermark) > Date.parse(manifestFenceIso)) {
            return false;
          }
        }
        throw new Error(`Concurrent write superseded index update for ${report.reportId}`);
      }
    }
    return true;
  }

  async updateSeedDerivedCountsVersion(version: string): Promise<void> {
    if (!version) return;
    const current = await this.seeds.getSeedDerivedCountsVersion();
    if (current === version) return;
    await this.runSerializedWrite(async () => {
      await this.db.run(
        `INSERT INTO index_meta (key, value) VALUES ('seed_derived_counts_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [version]
      );
    });
  }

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
}

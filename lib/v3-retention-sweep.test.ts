import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import {
  maybePruneExpiredV3Reports, resetV3ExpiredPruneForTests, v3MaintenanceStatus, type V3RuntimeContext
} from "./v3/runtime/store-context";
import {
  EXPIRING_RETENTION_BLOB_PREFIX_V3 as leases,
  expiringRetentionBlobKeyV3 as lease,
  legacyPdfBlobKeyV3 as pdf,
  reportBlobKeyV3 as report,
  type BlobStoreV3
} from "./v3/storage/blob-store";
import { createPdfCleanupV3 } from "./v3/storage/pdf-cleanup";
import { PDF_RENDERER_VERSIONS_EVER_USED_V3 } from "./v3/pdf-renderer-version";
import { pdfBlobKeyV3 } from "./v3/storage/blob-store";
import { RetentionPassV3 } from "./v3/storage/report-index-retention";
import { D1ReportIndexStoreV3, openNodeSqliteReportIndex, type SqlExecutorV3 } from "./v3/storage/report-index";

const now = "2026-12-16T00:00:00.000Z";
const later = "2026-12-17T00:00:00.000Z";
const id = (n: number) => `20261210-${String(n).padStart(16, "0")}`;
const position = "v3/retention/lease-position-v1.json";

// Opaque continuation tokens, ordered like ListObjectsV2, independent of any
// preceding keys which were removed after a completed or interrupted page.
function memoryBucket(pageSize = 200) {
  const data = new Map<string, string>();
  const broken = new Set<string>();
  const unreadable = new Set<string>();
  const cursors: Array<string | undefined> = [];
  const reads: string[] = [];
  function share(n: number, expiresAt = now) {
    const reportId = id(n);
    data.set(lease(reportId), JSON.stringify({ reportId, expiresAt }));
    data.set(report(reportId), "{}");
    data.set(pdf(reportId), "%PDF");
  }
  const blobs = {
    async getJson(key) {
      reads.push(key);
      if (unreadable.has(key)) throw new Error("read failed");
      return data.get(key) ?? null;
    },
    async putJson(key, value) {
      if (broken.has(key)) throw new Error("write failed");
      data.set(key, value);
    },
    async delete(key) {
      if (broken.has(key)) throw new Error("delete failed");
      data.delete(key);
    },
    async listKeys(prefix, { cursor, limit = 200 } = {}): Promise<{ keys: string[]; cursor?: string }> {
      if (prefix === leases) cursors.push(cursor);
      if (cursor && broken.delete(cursor)) throw new Error("stale continuation token");
      const after = cursor ? Buffer.from(cursor, "base64url").toString() : "";
      const listed = [...data.keys()].filter(k => k.startsWith(prefix) && k > after).sort();
      const keys = listed.slice(0, Math.min(pageSize, limit));
      return {
        keys,
        cursor: keys.length < listed.length ? Buffer.from(keys[keys.length - 1]).toString("base64url") : undefined
      };
    }
  } satisfies Pick<BlobStoreV3, "getJson" | "putJson" | "delete" | "listKeys">;
  return { data, share, blobs, broken, unreadable, cursors, reads };
}

async function coldPass(bucket: ReturnType<typeof memoryBucket>, limit = 100) {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  const pass = new RetentionPassV3();
  try {
    const result = await store.pruneExpiredReports(bucket.blobs, now, limit, pass);
    assert.ok(pass.operations <= 384);
    return result;
  } finally {
    close();
  }
}

test("one sweep lists the PDF cache once, deletes only actual files and never touches another report", async () => {
  const bucket = memoryBucket();
  const { share, data, blobs } = bucket;
  for (let i = 1; i <= 100; i++) {
    share(i);
    if (i > 1) data.delete(pdf(id(i)));
  }
  share(101, later);
  const old = "v3/pdfs/v2/" + id(2) + "-" + "a".repeat(64) + ".pdf";
  data.set(old, "%PDF");
  const list = blobs.listKeys, remove = blobs.delete;
  let lists = 0, deletes = 0;
  blobs.listKeys = async (prefix, opts) => {
    if (prefix.startsWith("v3/pdfs/")) lists++;
    return list(prefix, opts);
  };
  blobs.delete = async key => {
    deletes++;
    return remove(key);
  };
  assert.equal(await coldPass(bucket), 100);
  assert.ok(!data.has(pdf(id(1))) && !data.has(old));
  assert.ok(data.has(pdf(id(101))) && data.has(lease(id(101))));
  assert.equal(lists, 1);
  assert.equal(deletes, 202);
});

test("after replacing SQLite, lease 2,001 expires behind ten full pages of live shares", async () => {
  const bucket = memoryBucket();
  const { data, share, cursors } = bucket;
  for (let i = 1; i <= 2000; i++) share(i, later);
  share(2001);
  data.set(report(id(0)), "{}"); // Another index owns this permanent report.
  assert.equal(await coldPass(bucket), 0);
  assert.ok(cursors.length < 10, "the operation budget interrupts a full ten-page pass");
  assert.ok(data.has(position));
  let total = 0;
  for (let i = 0; i < 8 && !total; i++) total += await coldPass(bucket);
  assert.equal(total, 1);
  assert.ok(cursors.length >= 11 && cursors.at(-1));
  const next = cursors.length;
  assert.ok(!data.has(position));
  for (const key of [report, pdf, lease]) {
    assert.ok(!data.has(key(id(2001))));
    assert.ok(data.has(key(id(1))));
  }
  assert.ok(data.has(report(id(0))));
  share(1);
  assert.equal(await coldPass(bucket), 1, "wrap back to leases that expired behind the cursor");
  assert.equal(cursors[next], undefined);
});

test("an interrupted sweep keeps the lease and stops scheduling object calls", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const { blobs, data, share } = memoryBucket();
  share(1);
  share(2);
  const controller = new AbortController();
  const pass = new RetentionPassV3(controller.signal);
  let calls = 0;
  const bucket = { ...blobs, async delete(key: string, signal?: AbortSignal) {
    assert.equal(signal, controller.signal);
    calls++;
    controller.abort();
    signal.throwIfAborted();
    await blobs.delete(key);
  } };
  assert.equal(await store.pruneExpiredReports(bucket, now, 100, pass), 0);
  assert.equal(calls, 1);
  assert.equal(pass.failed, true);
  assert.ok(data.has(lease(id(1))) && data.has(lease(id(2))));
  // Resume at the next key, then wrap and retry the interrupted deletion.
  assert.equal(await store.pruneExpiredReports(blobs, now), 1);
  assert.equal(await store.pruneExpiredReports(blobs, now), 1);
  assert.equal(data.has(lease(id(1))) || data.has(lease(id(2))), false);
});

test("partial sweeps expose only aggregate failures and clear them on recovery", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  resetV3ExpiredPruneForTests();
  t.after(resetV3ExpiredPruneForTests);
  t.after(close);
  const { blobs, broken, share } = memoryBucket();
  share(1);
  broken.add(pdf(id(1)));
  const ctx = { reportIndex: store, blobStore: blobs } as V3RuntimeContext;
  assert.equal(v3MaintenanceStatus().cleanup.lastDelete, "unobserved");
  for (let i = 0; i < 2; i++) {
    await maybePruneExpiredV3Reports(ctx, Date.parse(now) + i * 60_000);
    const status = v3MaintenanceStatus().cleanup;
    assert.equal(status.consecutiveFailures, i + 1);
    assert.equal(status.lastDelete, "failed");
    assert.equal(status.lastResult, "failed");
    assert.ok(!JSON.stringify(status).includes(id(1)));
  }
  broken.clear();
  // An idle pass can establish that listing works, but says nothing about
  // the previous failed deletion. Only a real successful retry clears it.
  const idle = { ...ctx, blobStore: memoryBucket().blobs } as V3RuntimeContext;
  await maybePruneExpiredV3Reports(idle, Date.parse(now) + 120_000);
  assert.equal(v3MaintenanceStatus().cleanup.lastDelete, "failed");
  assert.equal(await maybePruneExpiredV3Reports(ctx, Date.parse(now) + 720_000), 1);
  assert.equal(v3MaintenanceStatus().cleanup.consecutiveFailures, 0);
  assert.equal(v3MaintenanceStatus().cleanup.lastDelete, "succeeded");
});

test("scheduled prune resumes from the reopened SQLite file if shared checkpoint writing fails", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-prune-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  resetV3ExpiredPruneForTests();
  t.after(resetV3ExpiredPruneForTests);
  const { blobs, share, broken, cursors, reads } = memoryBucket(1);
  for (let i = 1; i <= 10; i++) share(i, later);
  share(11);
  broken.add(position);
  async function tick(minutes: number) {
    const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "index.sqlite"));
    try {
      return await maybePruneExpiredV3Reports(
        { reportIndex: store, blobStore: blobs } as V3RuntimeContext,
        Date.parse(now) + minutes * 60_000
      );
    } finally {
      close();
    }
  }
  assert.equal(await tick(0), 0);
  assert.equal(await tick(9), 0);
  assert.equal(cursors.length, 10);
  assert.equal(await tick(10), 1);
  assert.equal(cursors.length, 11);
  const checks = reads.filter(key => key === position).length;
  assert.equal(await tick(20), 0);
  assert.equal(reads.filter(key => key === position).length, checks, "routine passes use SQLite alone");
});

test("a mid-page PDF failure and a one-report limit leave the next lease reachable across cold passes", async () => {
  const bucket = memoryBucket(3);
  const { data, share, broken } = bucket;
  for (let i = 1; i <= 4; i++) share(i);
  broken.add(pdf(id(1)));
  assert.equal(await coldPass(bucket, 1), 0);
  assert.ok(data.has(lease(id(1))) && data.has(report(id(1))));
  assert.ok(!data.get(position)?.includes(id(2)));
  for (const i of [2, 3, 4]) {
    assert.equal(await coldPass(bucket, 1), 1);
    assert.ok(!data.has(lease(id(i))));
  }
  broken.clear();
  assert.equal(await coldPass(bucket, 1), 1);
  assert.ok(!data.has(lease(id(1))));
});

test("a failed list retries its page, and an expired saved cursor restarts within the ten-call bound", async () => {
  const bucket = memoryBucket(1);
  const { share, broken, data, cursors } = bucket;
  for (let i = 1; i <= 10; i++) share(i, later);
  share(11);
  broken.add(Buffer.from(lease(id(4))).toString("base64url"));
  assert.equal(await coldPass(bucket), 0);
  assert.equal(cursors.length, 5);
  assert.equal(await coldPass(bucket), 1);
  assert.equal(cursors[5], cursors[4]);
  share(11);
  assert.equal(await coldPass(bucket), 0);
  broken.add(JSON.parse(data.get(position)!).cursor);
  const before = cursors.length;
  assert.equal(await coldPass(bucket), 0);
  assert.equal(cursors.length - before, 10);
  assert.equal(cursors[before + 1], undefined);
  assert.equal(await coldPass(bucket), 1);
  assert.ok(!data.has(position));
});

// Older indexes can contain a tombstone with no cleanup timestamp. Build
// that state directly without exposing a metadata-only purge to callers.
function uncleanedTombstone(db: DatabaseSync, reportId: string) {
  db.prepare("INSERT INTO expired_corpus_reports (report_id, expires_at) VALUES (?, ?)").run(reportId, now);
}

async function sweepIndex(t: import("node:test").TestContext) {
  const { db, sqlite } = transactionless(t);
  const store = new D1ReportIndexStoreV3({ ...db, supportsTransactions: true });
  await store.init();
  return { store, sqlite };
}

test("failed indexed deletions rotate past other rows, leases and corpus tombstones without touching permanent reports", async t => {
  const { store, sqlite } = await sweepIndex(t);
  const { data, share, blobs, broken } = memoryBucket();
  async function index(n: number, expiresAt: string | null) {
    await store.indexReport(makeSyntheticReportV3({ reportId: id(n) }), {
      r2Key: report(id(n)), visibility: "corpus", expiresAt
    });
    data.set(report(id(n)), "{}");
  }
  data.set(report(id(3)), "{}");
  uncleanedTombstone(sqlite, id(3));
  await index(1, now);
  await index(2, now);
  share(4);
  share(5);
  await index(5, null);
  share(6);
  data.set(lease(id(6)), JSON.stringify({ reportId: id(4), expiresAt: now }));
  share(7, "2026-12-15T20:00:00-08:00"); // Four hours after now, despite the earlier date.
  share(8, "not-a-date");
  data.set(pdf(id(1)), "%PDF");
  broken.add(pdf(id(1)));
  assert.equal(await store.pruneExpiredReports(blobs, now, 1), 0);
  for (const n of [4, 3, 2]) {
    assert.equal(await store.pruneExpiredReports(blobs, now, 1), 1);
    assert.equal(data.has(report(id(n))), false, String(n));
  }
  assert.ok(await store.isCorpusReportExpired(id(3), now));
  broken.clear();
  assert.equal(await store.pruneExpiredReports(blobs, now, 1), 1);
  assert.ok(await store.isCorpusReportExpired(id(1), now));
  assert.equal(await store.pruneExpiredReports(blobs, now), 0);
  for (const n of [5, 6, 7, 8]) assert.ok(data.has(report(id(n))));
});

test("an expired lease can reclaim an oversized report, but an unreadable lease or tombstoned report is retried", async t => {
  const { store, sqlite } = await sweepIndex(t);
  const { share, blobs, unreadable, data } = memoryBucket();
  share(1);
  share(2);
  data.set(report(id(3)), "{}");
  uncleanedTombstone(sqlite, id(3));
  unreadable.add(report(id(1)));
  unreadable.add(lease(id(2)));
  unreadable.add(report(id(3)));
  assert.equal(await store.pruneExpiredReports(blobs, now), 1);
  for (const key of [report, lease, pdf]) {
    assert.ok(!data.has(key(id(1))));
    assert.ok(data.has(key(id(2))));
  }
  assert.ok(data.has(report(id(3))));
  unreadable.clear();
  assert.equal(await store.pruneExpiredReports(blobs, now), 2);
});

test("a late SQLite writer does not replace a peer's visible continuation token", async () => {
  const bucket = memoryBucket(1);
  const { data, share, blobs } = bucket;
  for (let i = 1; i <= 20; i++) share(i, later);
  share(21);
  const get = blobs.getJson;
  let advanced: string | undefined;
  blobs.getJson = async key => {
    if (key === lease(id(10)) && !advanced) {
      blobs.getJson = get;
      assert.equal(await coldPass(bucket), 0);
      assert.equal(await coldPass(bucket), 0);
      advanced = data.get(position);
    }
    return get(key);
  };
  assert.equal(await coldPass(bucket), 0);
  assert.ok(advanced);
  assert.equal(data.get(position), advanced);
  assert.equal(await coldPass(bucket), 1);
  assert.ok(!data.has(position));
});

test("an expired corpus record remains authoritative after cleanup without re-reading R2", async t => {
  const { store, sqlite } = await sweepIndex(t);
  const { data, blobs, reads, broken } = memoryBucket();
  for (const n of [1, 2, 3]) uncleanedTombstone(sqlite, id(n));
  data.set(report(id(1)), "{}");
  data.set(report(id(2)), "{}");
  broken.add(report(id(2)));
  assert.equal(await store.pruneExpiredReports(blobs, now), 1);
  broken.clear();
  reads.length = 0;
  assert.equal(await store.pruneExpiredReports(blobs, later), 1);
  assert.deepEqual(reads.filter(k => k.includes("/reports/")), [report(id(2))]);
  reads.length = 0;
  assert.equal(await store.pruneExpiredReports(blobs, later), 0);
  assert.deepEqual(reads.filter(k => k.includes("/reports/")), []);
  for (const n of [1, 2, 3]) assert.ok(await store.isCorpusReportExpired(id(n), later));
});

function transactionless(t: import("node:test").TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const db: SqlExecutorV3 = {
    supportsTransactions: false,
    exec: sql => sqlite.exec(sql),
    run(sql, params = []) {
      return { changes: Number(sqlite.prepare(sql).run(...params as SQLInputValue[]).changes) };
    },
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      sqlite.prepare(sql).all(...params as SQLInputValue[]) as T[],
    first: <T>(sql: string, params: readonly unknown[] = []) =>
      (sqlite.prepare(sql).get(...params as SQLInputValue[]) ?? null) as T | null
  };
  return { sqlite, db };
}

test("an abandoned D1 reservation releases capacity only with its original unfinished lease", async t => {
  const { db, sqlite } = transactionless(t);
  const { data, share, blobs } = memoryBucket();
  const store = new D1ReportIndexStoreV3(db);
  await store.init();
  const pending = (n: number) => `pending:${Date.parse(now) - (n === 2 ? 1_000 : 7_200_000)}:${crypto.randomUUID()}`;
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const reportId = id(n);
    share(n, later);
    await store.indexReport(makeSyntheticReportV3({ reportId }), {
      visibility: "unlisted", r2Key: report(reportId), expiresAt: later
    });
    sqlite.prepare("UPDATE reports SET report_digest = ? WHERE report_id = ?").run(pending(n), reportId);
    if (n !== 4) data.set(lease(reportId), JSON.stringify({
      reportId, version: 2, requiresIndex: true, expiresAt: n === 3 ? now : later,
      ...(n === 5 && { commit: "a".repeat(64) })
    }));
  }
  // Another writer wins the race after the sweep read the index.
  const read = blobs.getJson;
  blobs.getJson = async key => {
    if (key === lease(id(6))) sqlite.prepare("UPDATE reports SET report_digest = ? WHERE report_id = ?").run("a".repeat(64), id(6));
    return read(key);
  };
  assert.equal(await store.pruneExpiredReports(blobs, now), 0);
  assert.equal(await store.getReportMeta(id(1)), null);
  for (const n of [2, 3, 4, 5, 6]) assert.ok(await store.getReportMeta(id(n)), String(n));
  assert.equal((await store.getReportMeta(id(6)))?.reportDigest, "a".repeat(64));
  assert.ok(data.has(report(id(1))) && data.has(lease(id(1))));
  await store.pruneExpiredReports(blobs, later);
  assert.ok(!data.has(report(id(1))) && !data.has(lease(id(1))));
});

test("D1 resumes after the claim budget even when earlier reservations are still stuck", async t => {
  const { db, sqlite } = transactionless(t);
  const { data, share, reads, blobs } = memoryBucket();
  const store = new D1ReportIndexStoreV3(db);
  await store.init();
  for (let n = 1; n <= 6; n++) {
    const reportId = id(n);
    share(n, later);
    await store.indexReport(makeSyntheticReportV3({ reportId }), {
      visibility: "unlisted", r2Key: report(reportId), expiresAt: later
    });
    sqlite.prepare("UPDATE reports SET report_digest = ? WHERE report_id = ?").run(
      `pending:${Date.parse(now) - 7_200_000}:${crypto.randomUUID()}`, reportId
    );
    data.set(lease(reportId), JSON.stringify({ reportId, version: 2, requiresIndex: true, expiresAt: later }));
  }
  sqlite.exec(`CREATE TRIGGER keep_four BEFORE UPDATE ON reports WHEN OLD.report_id <= '${id(4)}'
    BEGIN SELECT RAISE(IGNORE); END`);
  assert.equal(await store.pruneExpiredReports(blobs, now), 0);
  assert.ok(await store.getReportMeta(id(5)));
  assert.ok(!reads.includes(lease(id(5))));
  assert.equal(await new D1ReportIndexStoreV3(db).pruneExpiredReports(blobs, now), 0);
  assert.ok(await store.getReportMeta(id(4)));
  assert.equal(await store.getReportMeta(id(5)), null);
  assert.equal(await store.getReportMeta(id(6)), null);
  assert.ok(data.has(report(id(6))) && data.has(lease(id(6))));
});

test("transactionless D1 resumes on a new instance without using provider checkpoint objects", async t => {
  const { db } = transactionless(t);
  const { data, share, reads, blobs } = memoryBucket(1);
  for (let i = 1; i <= 10; i++) share(i, later);
  share(11);
  const writer = new D1ReportIndexStoreV3(db);
  await writer.init();
  assert.equal(await writer.pruneExpiredReports(blobs, now), 0);
  assert.ok(!data.has(position));
  assert.equal(await new D1ReportIndexStoreV3(db).pruneExpiredReports(blobs, now), 1);
  assert.ok(!reads.includes(position));
});

test("an invalid hint has no authority, empty pages advance, and repeated cursors terminate", async () => {
  const bucket = memoryBucket();
  const { data, share, blobs } = bucket;
  share(1);
  data.set(report(id(2)), "{}");
  data.set(position, JSON.stringify({ cursor: "a".repeat(8193), reportId: id(2), expiresAt: now }));
  const seen: (string | undefined)[] = [];
  blobs.listKeys = async (prefix, { cursor } = {}) => {
    if (prefix !== leases) return { keys: [] };
    seen.push(cursor);
    return { keys: cursor ? [lease(id(1)), report(id(2))] : [], cursor: "same" };
  };
  assert.equal(await coldPass(bucket), 1);
  assert.deepEqual(seen, [undefined, "same"]);
  assert.ok(data.has(report(id(2))));
});

test("a failed PDF inventory recovers within the pass without skipping healthy reports", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const { data, share, blobs } = memoryBucket();
  for (let n = 1; n <= 8; n++) {
    share(n);
    await store.indexReport(makeSyntheticReportV3({ reportId: id(n) }), {
      r2Key: report(id(n)), visibility: "unlisted", expiresAt: now
    });
  }
  const list = blobs.listKeys;
  let scans = 0;
  blobs.listKeys = async (prefix, options) => {
    if (prefix === "v3/pdfs/" && ++scans === 1) throw new Error("temporary listing failure");
    return list(prefix, options);
  };
  assert.equal(await store.pruneExpiredReports(blobs, now, 5), 5);
  assert.equal(scans, 2);
  assert.ok(data.has(report(id(6))) && !data.has(pdf(id(1))));
  assert.equal(await store.pruneExpiredReports(blobs, now), 3);
});

test("repeated PDF inventory errors leave the indexed cursor before the first unprocessed row", async t => {
  const { db, sqlite } = transactionless(t);
  const store = new D1ReportIndexStoreV3(db);
  await store.init();
  const { blobs, share } = memoryBucket();
  for (const n of [1, 2, 3]) {
    share(n);
    await store.indexReport(makeSyntheticReportV3({ reportId: id(n) }), {
      r2Key: report(id(n)), visibility: "unlisted", expiresAt: now
    });
  }
  const list = blobs.listKeys;
  blobs.listKeys = async () => { throw Error("outage"); };
  const pass = new RetentionPassV3();
  assert.equal(await store.pruneExpiredReports(blobs, now, 2, pass), 0);
  assert.equal(pass.failed, true);
  assert.equal(pass.operations, 2);
  const row = sqlite.prepare("SELECT value FROM index_meta WHERE key = 'retention_sweep_v1'").get();
  assert.equal(JSON.parse(String(row?.value ?? "{}")).indexedAfter, undefined);
  blobs.listKeys = list;
  assert.equal(await store.pruneExpiredReports(blobs, now, 2), 2);
  assert.equal(await store.getReportMeta(id(1)), null);
});

test("a tombstone removes digest-only expiring bytes and PDFs before it is marked clean", async t => {
  const { db, sqlite } = transactionless(t);
  const store = new D1ReportIndexStoreV3(db);
  await store.init();
  const { blobs, data, broken } = memoryBucket(1);
  const reportId = id(1);
  const stem = "v3/reports/" + reportId + ".";
  const exact = stem + "a".repeat(64) + ".json";
  const permanent = "v3/corpus/reports/" + reportId + "." + "b".repeat(64) + ".json";
  const sibling = report(reportId + "a");
  const foreign = stem + "unexpected.json";
  for (const key of [exact, permanent, sibling, foreign, pdf(reportId)]) data.set(key, "fixture");
  uncleanedTombstone(sqlite, reportId);
  const stamp = () => sqlite.prepare("SELECT blob_cleaned_at FROM expired_corpus_reports WHERE report_id=?").get(reportId)?.blob_cleaned_at;
  broken.add(exact);
  assert.equal(await store.pruneExpiredReports(blobs, now), 0);
  assert.equal(stamp(), null);
  broken.clear();
  assert.equal(await store.pruneExpiredReports(blobs, later), 1);
  assert.equal(stamp(), later);
  assert.ok(!data.has(exact) && !data.has(pdf(reportId)));
  for (const key of [permanent, sibling, foreign]) assert.ok(data.has(key));
});

test("a pass stopped before its first tombstone cannot rewind the stored cursor", async t => {
  const { db, sqlite } = transactionless(t);
  const store = new D1ReportIndexStoreV3(db);
  await store.init();
  const { blobs } = memoryBucket();
  sqlite.prepare("INSERT INTO index_meta(key,value) VALUES(?,?)").run("retention_sweep_v1",
    JSON.stringify({ start: "tombstones", tombstoneAfter: id(8) }));
  sqlite.prepare("INSERT INTO expired_corpus_reports(report_id,expires_at) VALUES(?,?)").run(id(9), now);
  const pass = new RetentionPassV3(AbortSignal.abort());
  assert.equal(await store.pruneExpiredReports(blobs, now, 1, pass), 0);
  const row = sqlite.prepare("SELECT value FROM index_meta WHERE key = 'retention_sweep_v1'").get();
  assert.equal(JSON.parse(String(row?.value)).tombstoneAfter, id(8));
});

test("a seed pass recovers from an unavailable inventory and sees a newly cached PDF for a later seed", async () => {
  const { blobs, data } = memoryBucket();
  const list = blobs.listKeys;
  let failures = 2;
  blobs.listKeys = async (prefix, options) => {
    if (prefix === "v3/pdfs/" && failures-- > 0) throw Error("unavailable");
    return list(prefix, options);
  };
  const clean = createPdfCleanupV3(blobs, "seed");
  await assert.rejects(clean(id(1)), /inventory unavailable/);
  data.set(pdf(id(2)), "old");
  await clean(id(2));
  const added = pdfBlobKeyV3(id(3), undefined, undefined, "a".repeat(64));
  const other = pdfBlobKeyV3(id(3) + "b", undefined, undefined, "a".repeat(64));
  data.set(added, "late");
  const previous = PDF_RENDERER_VERSIONS_EVER_USED_V3.at(-2);
  assert.ok(previous);
  data.set(pdfBlobKeyV3(id(3), undefined, previous, "c".repeat(64)), "late from previous renderer");
  data.set(other, "sibling");
  await clean(id(3));
  assert.deepEqual([...data.keys()], [other]);
});

test("a malformed orphan lease fails maintenance without deleting uncertain evidence or blocking other expiries", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  resetV3ExpiredPruneForTests();
  t.after(resetV3ExpiredPruneForTests);
  t.after(close);
  const { blobs, data, share } = memoryBucket();
  const ctx = { reportIndex: store, blobStore: blobs } as V3RuntimeContext;
  share(1);
  const invalid = [
    JSON.stringify({ reportId: id(2), expiresAt: now }),
    JSON.stringify({ reportId: id(1), expiresAt: "not-a-date" }),
    JSON.stringify({ reportId: id(1), expiresAt: now, version: 2, requiresIndex: false }),
    JSON.stringify({ reportId: id(1), expiresAt: now, version: 2, commit: "invalid" }),
    JSON.stringify({ reportId: id(1), expiresAt: now, version: 2, requiresIndex: true, pending: false }),
    JSON.stringify({ reportId: id(1), expiresAt: now, version: 3, requiresIndex: true }),
    "null", ""
  ];
  const pass = (i: number) => maybePruneExpiredV3Reports(ctx, Date.parse(now) + i * 60_000);
  for (const [i, raw] of invalid.entries()) {
    share(i + 2);
    data.set(lease(id(1)), raw);
    assert.equal(await pass(i), 1);
    assert.ok(!data.has(report(id(i + 2))));
    for (const key of [report, pdf, lease]) assert.ok(data.has(key(id(1))));
    const status = v3MaintenanceStatus().cleanup;
    assert.equal(status.lastResult, "failed");
    assert.equal(status.consecutiveFailures, i + 1);
    assert.ok(!JSON.stringify(status).includes(id(1)));
  }
  data.set(lease(id(1)), JSON.stringify({ reportId: id(1), expiresAt: now, version: 2, requiresIndex: true, pending: true }));
  assert.equal(await pass(invalid.length), 1);
  assert.equal(v3MaintenanceStatus().cleanup.consecutiveFailures, 0);
  for (const key of [report, pdf, lease]) assert.ok(!data.has(key(id(1))));
});

test("a backward wall-clock correction cannot defer cleanup beyond one interval", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  resetV3ExpiredPruneForTests();
  t.after(resetV3ExpiredPruneForTests);
  t.after(close);
  const { blobs, share } = memoryBucket();
  const ctx = { reportIndex: store, blobStore: blobs } as V3RuntimeContext;
  await maybePruneExpiredV3Reports(ctx, Date.parse(later));
  share(1);
  assert.equal(await maybePruneExpiredV3Reports(ctx, Date.parse(later) + 1), 0);
  assert.equal(await maybePruneExpiredV3Reports(ctx, Date.parse(now)), 1);
});

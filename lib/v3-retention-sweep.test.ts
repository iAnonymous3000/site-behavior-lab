import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import {
  maybePruneExpiredV3Reports, resetV3ExpiredPruneForTests, type V3RuntimeContext
} from "./v3/runtime/store-context";
import {
  EXPIRING_RETENTION_BLOB_PREFIX_V3 as leases,
  expiringRetentionBlobKeyV3 as lease,
  legacyPdfBlobKeyV3 as pdf,
  reportBlobKeyV3 as report,
  type BlobStoreV3
} from "./v3/storage/blob-store";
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
    async listKeys(prefix, { cursor, limit = 200 } = {}) {
      if (prefix !== leases) return { keys: [] };
      cursors.push(cursor);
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
  try {
    return await store.pruneExpiredReports(bucket.blobs, now, limit);
  } finally {
    close();
  }
}

test("after replacing SQLite, lease 2,001 expires behind ten full pages of live shares", async () => {
  const bucket = memoryBucket();
  const { data, share, cursors } = bucket;
  for (let i = 1; i <= 2000; i++) share(i, later);
  share(2001);
  data.set(report(id(0)), "{}"); // Another index owns this permanent report.
  assert.equal(await coldPass(bucket), 0);
  assert.equal(cursors.length, 10);
  assert.ok(data.has(position));
  assert.equal(await coldPass(bucket), 1);
  assert.ok(cursors[10]);
  assert.equal(cursors.length, 11);
  assert.ok(!data.has(position));
  for (const key of [report, pdf, lease]) {
    assert.ok(!data.has(key(id(2001))));
    assert.ok(data.has(key(id(1))));
  }
  assert.ok(data.has(report(id(0))));
  share(1);
  assert.equal(await coldPass(bucket), 1, "wrap back to leases that expired behind the cursor");
  assert.equal(cursors[11], undefined);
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

test("failed indexed deletions rotate past other rows, leases and corpus tombstones without touching permanent reports", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const { data, share, blobs, broken } = memoryBucket();
  async function index(n: number, expiresAt: string | null) {
    await store.indexReport(makeSyntheticReportV3({ reportId: id(n) }), {
      r2Key: report(id(n)), visibility: "corpus", expiresAt
    });
    data.set(report(id(n)), "{}");
  }
  await index(3, now);
  await store.deleteExpiredRows(now);
  await index(1, now);
  await index(2, now);
  share(4);
  share(5);
  await index(5, null);
  share(6);
  data.set(lease(id(6)), JSON.stringify({ reportId: id(4), expiresAt: now }));
  share(7, "2026-12-15T20:00:00-08:00"); // Four hours after now, despite the earlier date.
  share(8, "not-a-date");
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
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const { share, blobs, unreadable, data } = memoryBucket();
  share(1);
  share(2);
  data.set(report(id(3)), "{}");
  await store.indexReport(makeSyntheticReportV3({ reportId: id(3) }), {
    r2Key: report(id(3)), visibility: "corpus", expiresAt: now
  });
  await store.deleteExpiredRows(now);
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

test("transactionless D1 resumes on a new instance without using provider checkpoint objects", async t => {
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

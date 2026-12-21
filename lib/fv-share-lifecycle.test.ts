import { test } from "node:test";
import assert from "node:assert/strict";
import { assertCaughtBy, holds, loadVariant } from "./finite-check";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { persistFreshReportV3, loadServableReportV3 } from "./v3/runtime/store-context";
import { expiringRetentionBlobKeyV3, reportBlobKeyV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { D1ReportIndexStoreV3, openNodeSqliteReportIndex, type SqlExecutorV3 } from "./v3/storage/report-index";
import { ReportIndexRetention, RetentionPassV3 } from "./v3/storage/report-index-retention";

const visibilityRule = "SH1: only a published, readable share can appear in public listings";
const expiryRule = "SH2: a link stops working exactly at expiry, even before object deletion";
const recoveryRule = "SH3: a healthy sweep removes every expired object in this one-report store";
type Write = "lease" | "body" | "index" | "completion" | "publish";
type Trace = {
  visibility: "public" | "unlisted";
  capped: boolean;
  fault?: Write;
  after?: boolean;
  rollback?: number;
};

function* traces(): Generator<Trace> {
  for (const visibility of ["public", "unlisted"] as const) for (const capped of [false, true]) {
    const steps: Write[] = ["lease", "body", "index"];
    if (!capped) steps.push("completion");
    if (visibility === "public") steps.push("publish");
    yield { visibility, capped };
    for (const fault of steps) for (const after of [false, true]) for (let rollback = 0; rollback < 4; rollback++) {
      yield { visibility, capped, fault, after, rollback };
    }
  }
}

// At each durable write boundary, stop before the write or lose its reply
// after the real effect. Check intermediate prefixes as well as the state
// after compensation. Bit 0 refuses an index rollback, bit 1 all object
// deletes. No other writer, no delayed effects and no torn single writes.
async function replay(input: Trace, save = persistFreshReportV3) {
  const { visibility, capped, fault, after, rollback = 0 } = input;
  const start = Date.parse("2026-12-16T00:00:00.000Z");
  const deadline = start + 86_400_000;
  const expiresAt = new Date(deadline).toISOString();
  const reportId = "20261216-0123456789abcdef";
  const item = makeSyntheticReportV3({ reportId, scannedAt: new Date(start).toISOString() });
  const lease = expiringRetentionBlobKeyV3(reportId);
  const json = reportBlobKeyV3(reportId);
  const objects = new Map<string, string>();
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  const empty = await openNodeSqliteReportIndex(":memory:");
  try {
    const error = new Error("Refused write or lost acknowledgement");
    let hit = false;
    const steps: Write[] = [];
    const snapshots: { listed: number; readable: boolean; promoted: boolean; when: string }[] = [];
    async function observe(when: string) {
      const before = new Date(deadline - 1).toISOString();
      const listed = (await store.queryCorpus({}, before)).total;
      const readable = !!(await loadServableReportV3(context, reportId, deadline - 1));
      snapshots.push({ listed, readable, promoted: steps.includes("publish"), when });
    }
    async function perform(tag: Write, work: () => Promise<void>) {
      if (tag === fault) {
        hit = true;
        if (!after) throw error;
      }
      await work();
      steps.push(tag);
      await observe(tag);
      if (tag === fault) throw error;
    }
    const blobStore: BlobStoreV3 = {
      putJson: async (key, value) => perform(key === json ? "body" : JSON.parse(value).commit ? "completion" : "lease",
        async () => { objects.set(key, value); }),
      getJson: async key => objects.get(key) ?? null,
      putBinary: async () => assert.fail("No PDF writer in this trace"),
      getBinary: async () => null,
      delete: async key => {
        if (rollback & 2) throw error;
        objects.delete(key);
      },
      listKeys: async prefix => ({ keys: [...objects.keys()].filter(k => k.startsWith(prefix)).sort() })
    };
    const context = { reportIndex: store, blobStore, seedDir: null };
    const index = store.indexReport.bind(store);
    const publish = store.publishCompletedShare.bind(store);
    const remove = store.deleteReportRows.bind(store);
    store.indexReport = (...args) => perform("index", () => index(...args));
    store.publishCompletedShare = (...args) => perform("publish", () => publish(...args));
    store.deleteReportRows = async id => {
      if (rollback & 1) throw error;
      return remove(id);
    };
    let returned = false;
    try {
      await save(context, item, { visibility, expiresAt, maxCount: capped ? 1 : null });
      returned = true;
    } catch (e) {
      if (e !== error) throw e;
    }
    await observe("return");
    const end = snapshots.at(-1)!;
    holds(visibilityRule, !end.listed || end.readable, () => ({ input, end, steps }));
    for (const state of snapshots) {
      holds(visibilityRule, !state.listed || visibility === "public" && state.promoted && state.readable,
        () => ({ input, state, steps }));
      if (state.when === "lease" || state.when === "body" || !capped && state.when === "index") {
        holds(visibilityRule, !state.readable, () => ({ input, state, steps }));
      }
    }
    assert.equal(hit, !!fault, JSON.stringify(input));
    assert.equal(returned, !fault || fault === "completion" && after === true);
    if (returned) {
      assert.ok(snapshots.at(-1)!.readable);
      assert.equal(snapshots.at(-1)!.listed, Number(visibility === "public"));
    }
    const cold = { ...context, reportIndex: empty.store };
    const fallback = await loadServableReportV3(cold, reportId, deadline - 1);
    holds(visibilityRule, !!fallback === steps.includes("completion"), () => ({ input, steps }));
    for (const reader of [context, cold]) {
      for (const now of [deadline, deadline + 1]) {
        holds(expiryRule, !(await loadServableReportV3(reader, reportId, now)), () => ({ input, now }));
      }
    }
    assert.equal((await store.queryCorpus({}, expiresAt)).total, 0);
    store.deleteReportRows = remove;
    const pass = new RetentionPassV3();
    await store.pruneExpiredReports({ ...blobStore, delete: async key => { objects.delete(key); } }, expiresAt, 100, pass);
    holds(recoveryRule, !objects.has(lease) && !objects.has(json) && !(await store.getReportMeta(reportId)) &&
      !pass.failed && pass.operations <= 384, () => ({ input, steps, keys: [...objects.keys()] }));
  } finally {
    empty.close();
    close();
  }
}

test("SH1 to SH3: 132 save, acknowledgement, rollback, index loss and expiry traces", async () => {
  let count = 0;
  for (const input of traces()) {
    await replay(input);
    count++;
  }
  assert.equal(count, 132);
});

test("SH1 catches publication before completion", async () => {
  const { persistFreshReportV3: broken } = loadVariant<typeof import("./v3/runtime/store-context")>(
    require.resolve("./v3/runtime/store-context"), [{
      find: 'visibility: publish ? "unlisted" : meta.visibility', replace: "visibility: meta.visibility"
    }]);
  await assertCaughtBy("index the unfinished share as public", visibilityRule,
    () => replay({ capped: false, visibility: "public", fault: "completion" }, broken));
});

const fenceRule = "SH4: a live reservation and a winning commit survive cleanup";
const leaseRule = "SH5: a stalled writer remains discoverable until capacity is reclaimed";
const races = ["writer", "retire", "interrupted", "lost-insert", "lost-insert-and-body-delete"] as const;

// Two clients share real SQLite statements without multi-statement
// transactions. Stop at the actual reservation, then interleave the writer
// and retention pass immediately before the conditional retirement.
async function reservation(race: typeof races[number], visibility: Trace["visibility"], capped: boolean,
  save = persistFreshReportV3, Retention = ReportIndexRetention) {
  const start = Date.now();
  const grace = start + 3_600_000;
  const expiry = start + 86_400_000;
  const expiresAt = new Date(expiry).toISOString();
  const id = "20261216-0123456789abcdef";
  const report = makeSyntheticReportV3({ reportId: id, scannedAt: new Date(start).toISOString() });
  const lease = expiringRetentionBlobKeyV3(id);
  const body = reportBlobKeyV3(id);
  const objects = new Map<string, string>();
  const lost = race.startsWith("lost");
  const diagnosis = () => ({ race, visibility, capped, lease: objects.has(lease), body: objects.has(body) });
  const blobStore: BlobStoreV3 = {
    putJson: async (key, value) => { objects.set(key, value); },
    getJson: async key => objects.get(key) ?? null,
    putBinary: async () => assert.fail("No PDF writer in this trace"),
    getBinary: async () => null,
    delete: async key => { objects.delete(key); },
    listKeys: async prefix => ({ keys: [...objects.keys()].filter(k => k.startsWith(prefix)).sort() })
  };
  const sqlite = new DatabaseSync(":memory:");
  const reserved = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const failure = new Error("lost insert acknowledgement");
  let claims = 0;
  const db: SqlExecutorV3 = {
    supportsTransactions: false,
    exec(statement) { sqlite.exec(statement); },
    async run(statement, args = []) {
      const claim = statement.startsWith("UPDATE reports SET report_digest") && String(args[0]).endsWith(":retiring");
      if (claim && ++claims === 1 && race === "writer") {
        proceed.resolve();
        await saved;
      }
      const result = sqlite.prepare(statement).run(...args as SQLInputValue[]);
      if (statement.startsWith("INSERT OR REPLACE INTO reports") && result.changes === 1) {
        reserved.resolve();
        await proceed.promise;
        if (lost) throw failure;
      }
      if (claim && claims === 1 && race === "interrupted") throw new Error("lost retirement acknowledgement");
      return { changes: Number(result.changes) };
    },
    all<T>(statement: string, args: readonly unknown[] = []) {
      return sqlite.prepare(statement).all(...args as SQLInputValue[]) as T[];
    },
    first<T>(statement: string, args: readonly unknown[] = []) {
      return (sqlite.prepare(statement).get(...args as SQLInputValue[]) ?? null) as T | null;
    }
  };
  const writer = new D1ReportIndexStoreV3(db);
  const peer = new D1ReportIndexStoreV3(db);
  const retention = new Retention(db, work => work());
  const ctx = { reportIndex: peer, blobStore, seedDir: null };
  const sweep = async (now: number) => {
    const pass = new RetentionPassV3();
    await retention.pruneExpiredReports(blobStore, new Date(now).toISOString(), 100, pass);
    assert.ok(pass.operations <= 384);
    return pass;
  };
  await writer.init();
  // A stale writer cannot complete or rely on successful compensation.
  writer.deleteReportRows = async () => { throw new Error("index unavailable"); };
  const saving = race !== "lost-insert-and-body-delete" ? blobStore :
    { ...blobStore, delete: async () => { throw new Error("body unavailable"); } };
  const saved = save({ reportIndex: writer, blobStore: saving }, report,
    { visibility, expiresAt, maxCount: capped ? 1 : null }).then(() => null, (e: unknown) => e);
  try {
    await Promise.race([reserved.promise, saved.then(() => assert.fail("reservation not reached"))]);
    assert.equal(await peer.hasShareCapacity(1), false);
    assert.equal(await loadServableReportV3(ctx, id, start), null);
    if (lost) {
      proceed.resolve();
      assert.equal(await saved, failure);
      assert.equal(objects.has(body), race === "lost-insert-and-body-delete");
      holds(leaseRule, objects.has(lease), diagnosis);
    }
    await sweep(grace - 1);
    holds(fenceRule, claims === 0 && !await peer.hasShareCapacity(1), diagnosis);
    const pass = await sweep(grace);
    assert.equal(pass.failed, race === "interrupted");
    proceed.resolve();
    const outcome = await saved;
    if (race === "writer") {
      holds(fenceRule, outcome === null && !await peer.hasShareCapacity(1) &&
        !!await loadServableReportV3(ctx, id, grace), diagnosis);
      assert.equal((await peer.queryCorpus({}, new Date(grace).toISOString())).total, Number(visibility === "public"));
    } else {
      if (race === "interrupted") {
        assert.equal(await peer.hasShareCapacity(1), false);
        assert.equal((await sweep(grace + 1)).failed, false);
      }
      holds(leaseRule, outcome instanceof Error && await peer.hasShareCapacity(1) &&
        !await loadServableReportV3(ctx, id, grace), diagnosis);
      if (!lost) assert.match(String(outcome), /superseded/);
    }
    assert.equal(claims, race === "interrupted" ? 2 : 1);
    assert.equal(await loadServableReportV3(ctx, id, expiry), null);
    assert.equal((await sweep(expiry)).failed, false);
    holds(recoveryRule, !objects.has(lease) && !objects.has(body) && await peer.hasShareCapacity(1), diagnosis);
  } finally {
    proceed.resolve();
    await saved;
    sqlite.close();
  }
}

test("SH4 and SH5: 20 transactionless save, commit, retirement and lost acknowledgement schedules", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-16T00:00:00.000Z") });
  let count = 0;
  for (const race of races) for (const visibility of ["public", "unlisted"] as const) for (const cap of [true, false]) {
    await reservation(race, visibility, cap);
    count++;
  }
  assert.equal(count, 20);
});

test("SH5 catches deletion of a recovery lease when index compensation failed", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-16T00:00:00.000Z") });
  const { persistFreshReportV3: broken } = loadVariant<typeof import("./v3/runtime/store-context")>(
    require.resolve("./v3/runtime/store-context"), [{
      find: "wroteLease && reportDeleted && rowsDeleted", replace: "wroteLease && reportDeleted"
    }]);
  await assertCaughtBy("lose the reservation after deleting only the body", leaseRule,
    () => reservation("lost-insert", "public", true, broken));
});

test("SH4 catches a cleanup that retires a winning commit", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-16T00:00:00.000Z") });
  const { ReportIndexRetention: broken } = loadVariant<typeof import("./v3/storage/report-index-retention")>(
    require.resolve("./v3/storage/report-index-retention"), [{
      find: "AND report_digest = ?\n       AND r2_key = ?", replace: "AND ? IS NOT NULL\n       AND r2_key = ?"
    }]);
  await assertCaughtBy("retire a row after losing the reservation fence", fenceRule,
    () => reservation("writer", "unlisted", true, persistFreshReportV3, broken));
});

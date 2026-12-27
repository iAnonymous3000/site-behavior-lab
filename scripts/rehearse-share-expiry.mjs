// A short, synthetic exercise. The real report writer, reader and cleanup
// run locally. Only a fresh private prefix in the chosen blob store is used.
import { strict as assert } from "node:assert";
import { randomBytes, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const require = createRequire(import.meta.url);
const load = file => require(resolve(".unit-test-dist/lib", file + ".js"));
const { makeSyntheticReportV3 } = load("v3-test-fixtures");
const { createFsBlobStoreV3, reportBlobKeyV3, expiringRetentionBlobKeyV3, reportPdfBlobKeyV3 } = load("v3/storage/blob-store");
const { openNodeSqliteReportIndex } = load("v3/storage/report-index");
const { reportResponseCacheControlV3, persistFreshReportV3, loadServableReportV3, resolveBlobStoreFromEnv } = load("v3/runtime/store-context");
const nonce = () => randomBytes(16).toString("hex");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const iso = () => new Date().toISOString();

function isolatedStore(store, prefix, allowed) {
  const created = new Set();
  const key = name => {
    assert.ok(allowed.has(name));
    return prefix + name;
  };
  const scope = {
    binaryBackend: store.binaryBackend,
    async putJson(name, body) {
      const target = key(name);
      assert.ok(!body.includes("sample-person"));
      created.add(name);
      await store.putJson(target, body);
    },
    async putBinary(name, body, type) {
      const target = key(name);
      created.add(name);
      await store.putBinary(target, body, type);
    },
    getJson: name => store.getJson(key(name)),
    getBinary: name => store.getBinary(key(name)),
    async listKeys(sub, opts = {}) {
      assert.ok(!opts.cursor && !opts.startAfter && !sub.includes("..") && !sub.startsWith("/"));
      const result = await store.listKeys(prefix + sub, { limit: 10 });
      assert.ok(!result.cursor && result.keys.length <= (opts.limit ?? 10));
      return { keys: result.keys.map(full => {
        const name = full.slice(prefix.length);
        assert.ok(full.startsWith(prefix + sub) && allowed.has(name));
        return name;
      }) };
    },
    async delete(name) {
      // Never turn a listing into deletion authority. Even a matching name
      // must have been written by this invocation.
      if (created.has(name)) {
        await store.delete(key(name));
        created.delete(name);
      }
    }
  };
  return { scope, created };
}

export async function rehearseShareExpiry(store, windowMs) {
  assert.ok(Number.isSafeInteger(windowMs) && windowMs >= 1000 && windowMs <= 300000);
  const prefix = "health/retention-test/" + nonce() + "/";
  const allowed = new Set(["v3/retention/lease-position-v1.json"]);
  const { scope, created } = isolatedStore(store, prefix, allowed);
  assert.deepEqual((await scope.listKeys("")).keys, []);
  const index = await openNodeSqliteReportIndex(":memory:");
  const replacement = await openNodeSqliteReportIndex(":memory:");
  const ctx = { reportIndex: index.store, blobStore: scope, seedDir: null };
  const restart = { ...ctx, reportIndex: replacement.store };
  const started = iso();
  const id = started.slice(0,10).replaceAll("-", "") + "-" + nonce();
  const expiresAt = new Date(Date.parse(started) + windowMs).toISOString();
  const report = makeSyntheticReportV3({ reportId: id, scannedAt: started });
  report.targetUrl = report.finalUrl = report.leadArm.finalUrl = report.leadArm.network[0].url =
    "https://shop.example/people/sample-person";
  const lease = expiringRetentionBlobKeyV3(id), blob = reportBlobKeyV3(id);
  allowed.add(lease);
  allowed.add(blob);
  try {
    const saved = await persistFreshReportV3(ctx, report, { visibility: "unlisted", expiresAt });
    const pdfs = [reportPdfBlobKeyV3(saved.report), reportPdfBlobKeyV3(saved.report, "v33")];
    assert.equal(new Set(pdfs).size, 2);
    const marker = Buffer.from("%PDF-synthetic-marker\n");
    for (const name of pdfs) {
      allowed.add(name);
      await scope.putBinary(name, marker, "application/pdf");
    }
    const payload = await scope.getJson(blob);
    assert.ok(payload.includes("[redacted-token]") && !payload.includes("sample-person"));
    const retention = await scope.getJson(lease);
    assert.equal(JSON.parse(retention).expiresAt, expiresAt);
    assert.equal((await index.store.getReportMeta(id)).expiresAt, expiresAt);
    assert.equal(reportResponseCacheControlV3("unlisted", expiresAt, 60), "private, no-store");
    for (const reader of [ctx, restart]) {
      const live = await loadServableReportV3(reader, id);
      assert.equal(live?.report.reportId, id);
      assert.equal(live.expiresAt, expiresAt);
      assert.ok(!JSON.stringify(live).includes("sample-person"));
    }
    const liveRead = iso();
    assert.ok(liveRead < expiresAt);
    while (iso() < expiresAt) await wait(Math.max(1, Date.parse(expiresAt) - Date.now()));
    const withheldAt = iso();
    for (const reader of [ctx, restart]) assert.equal(await loadServableReportV3(reader, id), null);
    // Serving must stop even while every object is still present.
    assert.equal(await scope.getJson(blob), payload);
    assert.equal(await scope.getJson(lease), retention);
    for (const name of pdfs) assert.deepEqual(Buffer.from(await scope.getBinary(name)), marker);
    assert.equal((await scope.listKeys("")).keys.length, 4);
    const beforePrune = iso();
    assert.equal(await index.store.pruneExpiredReports(scope, beforePrune), 1);
    assert.equal(await index.store.getReportMeta(id), null);
    for (const name of [blob, lease]) assert.equal(await scope.getJson(name), null);
    for (const name of pdfs) assert.equal(await scope.getBinary(name), null);
    assert.deepEqual((await scope.listKeys("")).keys, []);
    assert.equal(created.size, 0);
    return {
      schema: "sbl-share-exercise/1", storage: store.binaryBackend, index: "local in-memory SQLite",
      scope: "Synthetic object prefix. Short real-time deadline. Local reader and explicit cleanup. Two PDF markers.",
      prefixSha256: hash(prefix), reportSha256: hash(payload), leaseSha256: hash(retention),
      started, expiresAt, liveRead, withheldAt, beforePrune, verifiedEmpty: iso(),
      liveReaders: 2, expiredReadersWithheld: 2, objectsBeforeCleanup: 4, objectsAfterCleanup: 0,
      redacted: true, cacheControl: "private, no-store"
    };
  } finally {
    index.close();
    replacement.close();
    for (const name of [...created]) await scope.delete(name).catch(() => {});
    if (created.size) throw Error("Check removal under the isolated exercise prefix " + prefix);
  }
}

if (import.meta.main) {
  assert.ok(process.argv.length === 3 && ["--local", "--r2"].includes(process.argv[2]),
    "Choose --local or --r2 explicitly.");
  const local = process.argv[2] === "--local";
  const dir = local && await mkdtemp(join(tmpdir(), "sbl-expiry-"));
  try {
    const store = local ? createFsBlobStoreV3(dir) : resolveBlobStoreFromEnv();
    assert.equal(store.binaryBackend, local ? "filesystem" : "r2");
    console.log(JSON.stringify(await rehearseShareExpiry(store, local ? 2500 : 120000), null, 2));
  } catch (e) {
    const safe = /^Check removal under the isolated exercise prefix health\/retention-test\/[a-f0-9]{32}\/$/.test(e?.message);
    console.error(safe ? e.message : "Could not verify the full private storage exercise.");
    process.exitCode = 1;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

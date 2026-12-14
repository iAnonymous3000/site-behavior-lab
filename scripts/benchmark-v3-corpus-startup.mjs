#!/usr/bin/env node
// Exercise the corpus GET handler with fresh SQLite files and in-memory R2.
// No live requests, provider credentials or existing build are needed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readResponseJsonWithinLimit, readResponseTextWithinLimit } from "./http-response.mjs";

const delayMs = Number(process.argv[2] ?? 100);
if (process.argv.length > 3 || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 1000) {
  throw new Error("Usage: node scripts/benchmark-v3-corpus-startup.mjs [0-1000 ms per object request]");
}
const root = path.resolve(import.meta.dirname, "..");
const seedDir = path.join(root, "public/v3");
const manifestBytes = readFileSync(path.join(seedDir, "manifest.json"));
const manifest = JSON.parse(manifestBytes);
const snapshot = JSON.parse(readFileSync(path.join(seedDir, "corpus-snapshot.json")));
const ids = manifest.reports.map(({ reportId }) => reportId).sort();
assert.ok(ids.length > 0);
const work = mkdtempSync(path.join(tmpdir(), "sbl-v3-startup-"));
const dist = path.join(work, ".unit-test-dist");
const load = (name) => createRequire(import.meta.url)(path.join(dist, "lib", name));
const originalFetch = globalThis.fetch;
try {
  for (const dir of ["app", "lib", "node_modules"]) symlinkSync(path.join(root, dir), path.join(work, dir), "dir");
  const config = path.join(work, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: path.join(root, "tsconfig.test.json"),
    compilerOptions: { outDir: dist, typeRoots: [path.join(root, "node_modules/@types")] },
    include: ["lib/v3/runtime/store-context.ts", "lib/v3/corpus-snapshot-client.ts", "lib/v3-test-render.ts", "lib/public-errors.ts"].map(f => path.join(root, f))
  }));
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", config], { cwd: root, stdio: "inherit" });
  const samples = [await sample("published"), await sample("empty")];
  console.log(JSON.stringify({
    node: process.version, delayMs, reports: ids.length,
    manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"), samples
  }, null, 2));
} finally {
  globalThis.fetch = originalFetch;
  rmSync(work, { recursive: true, force: true });
}

async function sample(initialStore) {
  const runtime = load("v3/runtime/store-context.js");
  const objects = new Map();
  if (initialStore === "published") {
    const digests = Object.fromEntries(manifest.reports.map(r => [r.reportId, r.reportDigest]));
    const timestamp = Math.max(...[manifest.generatedAt, ...manifest.reports.map(r => r.scannedAt)].map(Date.parse));
    assert.ok(await load("v3/storage/blob-store.js").writeSharedSeedWatermarkV3({
      getJson: async key => objects.get(key) ?? null,
      putJson: async (key, body) => objects.set(key, body)
    }, new Date(timestamp).toISOString(), ids, digests));
  }
  const endpoint = "https://r2.invalid";
  const env = {
    SITE_BEHAVIOR_LAB_V3_DATA_DIR: path.join(work, initialStore),
    SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir,
    SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "r2",
    SITE_BEHAVIOR_LAB_R2_ENDPOINT: endpoint,
    SITE_BEHAVIOR_LAB_R2_BUCKET: "test",
    SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: "local-fixture",
    SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY: "local-fixture"
  };
  const operations = { LIST: 0, GET: 0, PUT: 0 };
  let active = 0, peak = 0;
  globalThis.fetch = async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, endpoint);
    const prefix = url.searchParams.get("prefix");
    const method = prefix ? "LIST" : request.method;
    assert.ok(Object.hasOwn(operations, method));
    operations[method]++;
    peak = Math.max(peak, ++active);
    if (delayMs) await delay(delayMs);
    active--;
    if (prefix) {
      const keys = [...objects.keys()].filter(k => k.startsWith(prefix));
      const entries = keys.map(k => `<Contents><Key>${k}</Key></Contents>`).join("");
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${entries}</ListBucketResult>`);
    }
    const key = url.pathname.slice("/test/".length);
    if (method === "PUT") {
      const body = new Response(request.body, { headers: request.headers });
      objects.set(key, await readResponseTextWithinLimit(body, {
        label: "simulated object upload", maxBytes: 16 * 1024 * 1024
      }));
      return new Response("");
    }
    return objects.has(key) ? new Response(objects.get(key)) : new Response("", { status: 404 });
  };

  const route = load("v3-test-render.js").loadTsxModule("app/api/v3/corpus/route.ts", {
    "@/lib/v3/runtime/store-context": { getV3RuntimeContext: () => runtime.getV3RuntimeContext(env) },
    "@/lib/scan-limits": { assertReportReadRateLimit() {}, clientKeyFromRequest: () => "local" },
    "../../cors": { withScanCors: (_request, response) => response }
  });
  async function read(query) {
    const response = await route.GET(new Request("https://scanner.invalid/api/v3/corpus?" + query));
    assert.equal(response.status, 200);
    return readResponseJsonWithinLimit(response, {
      label: "corpus response", maxBytes: 4 * 1024 * 1024
    });
  }
  async function stats() {
    const start = performance.now();
    const result = await read("view=stats");
    const ms = performance.now() - start;
    assert.deepEqual(result.stats, load("v3/corpus-snapshot-client.js").staticCorpusStatsV3(snapshot));
    return Number(ms.toFixed(2));
  }
  try {
    const coldMs = await stats();
    const coldOperations = { ...operations };
    const peakInFlight = peak;
    const warmMs = await stats();
    const listed = [];
    do {
      const { items } = await read(`limit=200&allHistory=1&offset=${listed.length}`);
      assert.ok(items.length > 0);
      listed.push(...items.map(row => row.reportId));
    } while (listed.length < ids.length);
    assert.deepEqual(listed.sort(), ids);
    return { initialStore, coldMs, warmMs, coldOperations, peakInFlight };
  } finally {
    await runtime.resetV3RuntimeContextForTests();
    runtime.resetV3ExpiredPruneForTests();
  }
}

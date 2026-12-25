import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Log, LogLevel } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";
import { spawnSyncBounded } from "./bounded-spawn";
import { buildReportShare } from "./report-locator";
import { makeScanReportV1 } from "./scan-report-v2-fixtures";

test("the remediation Worker authorizes, previews and verifies a legacy rewrite exactly once", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-r2-remediation-"));
  const token = "synthetic-only-remediation-token-1234";
  // Bundle from the entry point without loading the operator's remote R2 binding.
  const bundle = spawnSyncBounded(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "deploy", "cloudflare/r2-remediation-worker.ts",
    "--dry-run", "--outdir", dir, "--name", "sbl-remediation-test",
    "--compatibility-date", "2026-06-19", "--compatibility-flags", "nodejs_compat"
  ], { encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(bundle.status, 0, bundle.stderr);
  const worker = startTestWorker({
    modulesRoot: dir,
    modules: [
      {
        type: "ESModule", path: path.join(dir, "fixture.js"),
        // Miniflare leaves storageClass empty on get and head. Supply just that
        // field at the binding boundary. All reads, conditions and writes use R2.
        contents: `
          import worker from "./r2-remediation-worker.js";
          export default {
            fetch(request, env) {
              const bucket = env.REPORTS;
              const read = method => async (...args) => {
                const object = await bucket[method](...args);
                if (object && !object.storageClass) {
                  Object.defineProperty(object, "storageClass", {value: "Standard"});
                }
                return object;
              };
              const REPORTS = {
                get: read("get"), head: read("head"),
                list: bucket.list.bind(bucket), put: bucket.put.bind(bucket)
              };
              return worker.fetch(request, { ...env, REPORTS });
            }
          };`
      },
      { type: "ESModule", path: path.join(dir, "r2-remediation-worker.js") }
    ],
    compatibilityDate: "2026-06-19", compatibilityFlags: ["nodejs_compat"],
    bindings: { SITE_BEHAVIOR_LAB_R2_REMEDIATION_APPLY_TOKEN: token },
    r2Buckets: ["REPORTS"], r2Persist: false, log: new Log(LogLevel.ERROR)
  });
  try {
    const bucket = await worker.getR2Bucket("REPORTS");
    const id = "20260712-" + "a".repeat(32);
    const key = `reports/${id}.json`;
    const report = makeScanReportV1();
    assert.equal(report.reportType, "single");
    report.share = buildReportShare(id);
    report.conditions.requestedUrl = report.conditions.finalUrl = "https://example.com/account/redaction-test?token=private-canary";
    const original = JSON.stringify(report);
    const initial = await bucket.put(key, original);
    assert.ok(initial, "the initial report must be stored before exercising remediation");
    const apply = (value: string) => worker.dispatchFetch("https://test.invalid/apply", {
      method: "POST", headers: { authorization: "Bearer " + value }
    });
    const preview = () => worker.dispatchFetch("https://test.invalid/dry-run");
    const check = async (response: Awaited<ReturnType<typeof preview>>, expected: Record<string, unknown>) => {
      const body = await response.text();
      assert.doesNotMatch(body, /private-canary|synthetic-only-remediation-token/);
      assert.equal(response.status, 200, body);
      const receipt = JSON.parse(body);
      for (const [field, value] of Object.entries(expected)) assert.equal(receipt[field], value, field);
    };
    assert.equal((await apply("x".repeat(36))).status, 401);
    assert.equal((await bucket.head(key))?.version, initial.version);
    assert.equal(await (await bucket.get(key))?.text(), original);
    await check(await preview(), { mode: "dry-run", ready: true, reports: 1, rewrites: 1, legacy: 1 });
    assert.equal((await bucket.list()).objects.length, 1);
    assert.equal((await bucket.head(key))?.version, initial.version);
    assert.equal(await (await bucket.get(key))?.text(), original);
    await check(await apply(token), { mode: "apply", ready: true, applied: 1, readbacks: 1 });
    const rewritten = await bucket.get(key);
    assert.ok(rewritten);
    assert.doesNotMatch(await rewritten.text(), /private-canary/);
    assert.ok(await bucket.head(key + ".provenance.json"));
    await check(await preview(), { mode: "dry-run", ready: true, current: 1, rewrites: 0 });
    assert.equal((await bucket.head(key))?.version, rewritten.version);
  } finally {
    await worker.dispose();
  }
});

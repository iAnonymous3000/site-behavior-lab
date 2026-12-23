import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Log, LogLevel } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";
import { spawnSyncBounded } from "./bounded-spawn";
import { asCurrent, base } from "./v3-online-fixtures";
import { seal } from "./v3/online/evidence";
import { makeClaim, verifySignature, type Proof } from "./v3/online/signature";

type Snapshot = { key: string; allowed: boolean; watch: number };

test("a fresh container namespace cannot replace the issuer, quota or withdrawal store", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-continuity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const build = spawnSyncBounded(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "deploy", "test-fixtures/container-continuity.test.ts",
    "--dry-run", "--outdir", dir, "--name", "container-continuity", "--compatibility-date", "2026-06-19",
    "--compatibility-flags", "nodejs_compat"
  ], { encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  assert.equal(build.status, 0, build.stderr);
  const deployment = "1".repeat(40);
  const runtime = startTestWorker({
    modules: true, scriptPath: path.join(dir, "container-continuity.test.js"), modulesRoot: dir,
    compatibilityDate: "2026-06-19", compatibilityFlags: ["nodejs_compat"],
    bindings: { SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT: deployment },
    durableObjects: {
      OLD: { className: "ExistingState", useSQLite: true },
      NEW: { className: "ReplacementState", useSQLite: true }
    },
    durableObjectsPersist: false, log: new Log(LogLevel.ERROR),
    outboundService: () => { throw Error("Unexpected external request"); }
  });
  try {
    const study = asCurrent(base());
    study.stop = "time";
    study.startedAt = new Date().toISOString();
    const claim = makeClaim(seal(study), deployment);
    const result = await runtime.dispatchFetch("https://migration.invalid/", { method: "POST", body: JSON.stringify(claim) });
    assert.equal(result.status, 200);
    const data = await result.json() as {
      original: Snapshot; fresh: Snapshot; retained: Snapshot; rollback: Snapshot;
      wrongDelete: number; rightDelete: number; charged: boolean; proof: Proof;
    };
    assert.equal(data.charged, true);
    const key = await verifySignature({ claim, proof: data.proof });
    assert.deepEqual(data.original, { key, allowed: false, watch: 200 });
    assert.notEqual(data.fresh.key, key);
    assert.equal(data.fresh.allowed, true);
    assert.equal(data.fresh.watch, 404);
    assert.equal(data.wrongDelete, 200);
    assert.deepEqual(data.retained, data.original);
    assert.equal(data.rightDelete, 200);
    assert.deepEqual(data.rollback, { key, allowed: false, watch: 404 });
  } finally {
    await runtime.dispose();
  }
});

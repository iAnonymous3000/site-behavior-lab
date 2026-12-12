import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";
import { gitFixtureEnv, initFixtureRepo, removeFixtureTree, runFixtureGit } from "./git-fixture";
import { serializePublicSeedReportV3, storedReportV3Digest } from "./v3/redaction";
import { hydrateV3SeedCorpus } from "./v3/runtime/store-context";
import type { ScanReportV3 } from "./v3/schema";
import { createFsBlobStoreV3, reportBlobKeyV3 } from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

const script = path.resolve("scripts/check-v3-seed-history.mjs");
const manifest = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
const original: ScanReportV3 = JSON.parse(readFileSync(path.join("public/v3", manifest.reports[0].file), "utf8"));
const other = { ...original, reportId: original.reportId.slice(0, 9) + "0123456789abcdef0123456789abcdef" };
const changed = { ...original, finalUrl: new URL("/changed", original.finalUrl).href };

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "v3-seed-history-"));
  t.after(() => removeFixtureTree(root));
  initFixtureRepo(root);
  const seed = path.join(root, "public/v3");
  const reports = path.join(seed, "reports");
  mkdirSync(reports, { recursive: true });

  // Use the production serializer. Even the changed report has a coherent
  // manifest and passes schema validation in isolation.
  function publish(input: ScanReportV3) {
    const { report, serialized } = serializePublicSeedReportV3(input);
    const { reportId, canonicalDomain, scannedAt } = report;
    for (const file of readdirSync(reports)) unlinkSync(path.join(reports, file));
    const entry = {
      reportId, canonicalDomain, scannedAt,
      file: `reports/${reportId}.json`,
      bytes: Buffer.byteLength(serialized),
      sha256: createHash("sha256").update(serialized).digest("hex"),
      reportDigest: storedReportV3Digest(report)
    };
    writeFileSync(path.join(seed, entry.file), serialized);
    writeFileSync(path.join(seed, "manifest.json"), JSON.stringify({ schemaVersion: 1, generatedAt: scannedAt, reports: [entry] }));
    runFixtureGit(root, ["add", "--", "public/v3"]);
    runFixtureGit(root, ["commit", "-qm", "Publish seed snapshot"]);
    return runFixtureGit(root, ["rev-parse", "HEAD"]).trim();
  }

  function check(base: string) {
    return spawnSyncBounded(process.execPath, [script, base], { cwd: root, encoding: "utf8", env: gitFixtureEnv() });
  }
  return { root, seed, publish, check };
}

test("recomputing both manifest digests cannot change a published report under its ID", (t) => {
  const { publish, check } = fixture(t);
  const production = publish(original);
  const failedTip = publish(changed);
  for (const base of [production, failedTip]) {
    const result = check(base);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${original.reportId} changed .*new report ID`));
  }
  publish(original);
  assert.equal(check(failedTip).status, 0, "restoring the exact bytes after a rejected push must pass");
});

test("one push cannot introduce and then replace an ID before the baseline advances", (t) => {
  const { publish, check } = fixture(t);
  const base = publish(other);
  publish(original);
  publish(changed);
  assert.match(check(base).stderr, /changed from its published bytes/);
});

test("the candidate checkout must still match the seed bytes checked in Git", (t) => {
  const { seed, publish, check } = fixture(t);
  const base = publish(original);
  writeFileSync(path.join(seed, `reports/${original.reportId}.json`), JSON.stringify(changed));
  assert.match(check(base).stderr, /differ from the candidate commit/);
});

test("a stray file in a failed push can be removed without losing the protected identities", (t) => {
  const { root, seed, publish, check } = fixture(t);
  const base = publish(original);
  writeFileSync(path.join(seed, "reports/notes.txt"), "accidental file");
  runFixtureGit(root, ["add", "--", "public/v3"]);
  runFixtureGit(root, ["commit", "-qm", "Include an unrelated file"]);
  const bad = runFixtureGit(root, ["rev-parse", "HEAD"]).trim();
  assert.match(check(base).stderr, /Unexpected v3 seed tree entry/);
  publish(original);
  assert.equal(check(bad).status, 0);
  publish(changed);
  assert.match(check(bad).stderr, /changed from its published bytes/);
});

test("fresh IDs and exact restorations pass while removal never frees an ID for changed evidence", (t) => {
  const { publish, check } = fixture(t);
  const initial = publish(original);
  const rotated = publish(other);
  assert.equal(check(initial).status, 0);
  publish(changed);
  assert.match(check(rotated).stderr, /changed from its published bytes/);
  const afterFailure = publish(other);
  publish(changed);
  assert.match(check(afterFailure).stderr, /changed from its published bytes/);
  publish(original);
  assert.equal(check(afterFailure).status, 0);
});

test("a candidate requires an exact ancestor and complete history", (t) => {
  const { root, publish, check } = fixture(t);
  const base = publish(original);
  assert.equal(check("HEAD").status, 1);
  assert.equal(check("a".repeat(40)).status, 1);
  runFixtureGit(root, ["checkout", "-q", "--orphan", "unrelated"]);
  publish(other);
  assert.equal(check(base).status, 1);
  const tip = runFixtureGit(root, ["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(root, ".git/shallow"), `${tip}\n`);
  assert.match(check(tip).stderr, /Full v3 seed history is required/);
});

test("repairing a damaged local copy from the immutable seed retains the original ID and bytes", async (t) => {
  const { root, seed, publish, check } = fixture(t);
  const base = publish(original);
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const primary = createFsBlobStoreV3(path.join(root, "local"));
  const key = reportBlobKeyV3(original.reportId);
  await primary.putJson(key, JSON.stringify(changed));
  await store.indexReport(changed, { r2Key: key, visibility: "corpus" });
  assert.deepEqual(await hydrateV3SeedCorpus(store, seed, primary), { hydrated: 1, skipped: 0, rejected: 0 });
  const meta = await store.getReportMeta(original.reportId);
  assert.ok(meta);
  assert.equal(meta.finalUrl, original.finalUrl);
  assert.equal(await primary.getJson(meta.r2Key), readFileSync(path.join(seed, `reports/${original.reportId}.json`), "utf8"));
  assert.equal(check(base).status, 0);
});

test("the required history job checks v3 seed IDs against each resolved baseline", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\n  typecheck:\n"), ci.indexOf("\n  tests:\n"));
  assert.match(job, /\n {10}fetch-depth: 0\n/);
  const steps = job.split(/\n {6}- name: /).filter((block) => block.includes("check-v3-seed-history.mjs"));
  assert.deepEqual(steps.map((block) => block.slice(block.indexOf("\n")).trimEnd()), [
    '\n        run: node scripts/check-v3-seed-history.mjs "${{ steps.corrections_baseline.outputs.baseline }}"',
    "\n        if: ${{ github.event_name != 'pull_request' }}" +
      '\n        run: node scripts/check-v3-seed-history.mjs "${{ steps.corrections_baseline.outputs.production_baseline }}"'
  ]);
});

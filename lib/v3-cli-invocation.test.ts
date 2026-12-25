import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { runSblCli, type SblCliDeps } from "./v3/cli";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";

async function temp(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function run(argv: string[], deps: SblCliDeps = {}) {
  let stdout = "", stderr = "", visits = 0;
  const code = await runSblCli(argv, {
    scanImpl: async () => { visits++; return makeSyntheticReportV3(); },
    closeBrowserImpl: async () => {}, stdout: s => stdout += s, stderr: s => stderr += s, ...deps
  });
  return { stdout, stderr, visits, code };
}
const scan = ["scan", "https://shop.example/"];

test("incomplete gate, output and visit options stop before any visit or input read", async () => {
  for (const [command, flags] of [
    [scan, ["--output", "--save-report", "--device", "--region", "--format", "--compare", "--fail-on", "--scope", "--diff", "--scenario", "--typing-scenario", "--map-pages"]],
    [["diff", "before", "after"], ["--format", "--output", "--map-pages"]],
    [["verify", "report"], ["--expected-sha256", "--manifest"]]
  ]) {
    for (const flag of flags) {
      for (const value of ["", "--json"]) {
        const r = await run([...command, flag, value]);
        assert.equal(r.code, 1);
        assert.equal(r.visits, 0);
        assert.ok(r.stderr.includes(flag + " requires"), r.stderr);
      }
    }
  }
  for (const flags of [["--fail-on", ","], ["--fail-on", "  "], ["--fail-on", "cname", "--fail-on", ", ,"],
    ["--compare", ","], ["--fail-on", "New-Entities"], ["--fail-on", "cname,regressions"]]) {
    const r = await run([...scan, ...flags]);
    assert.equal(r.visits, 0, flags.join(" "));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /requires/);
  }
});

test("catalog handles categories and full names, summary never ignores surplus arguments", async t => {
  const result = await run(["catalog", "--json"]);
  const entries = (JSON.parse(result.stdout) as { entries: { entity: string; category: string }[] }).entries;
  const categories = new Set(entries.map(e => e.category));
  assert.ok(categories.size > 1);
  for (const category of categories) {
    const filtered = JSON.parse((await run(["catalog", category, "--json"])).stdout).entries;
    for (const item of entries.filter(e => e.category === category)) {
      assert.ok(filtered.some((e: { entity: string }) => e.entity === item.entity), category);
    }
  }
  assert.equal((await run(["catalog", "Google", "Analytics", "--json"])).stdout,
    (await run(["catalog", "Google Analytics", "--json"])).stdout);
  const file = path.join(await temp(t), "report.json");
  await writeFile(file, JSON.stringify(makeSyntheticReportV3()));
  for (const args of [["catalog", "--jsn"], ["summary", file, "--output", "x"], ["summary", file, "two"]]) {
    const r = await run(args);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
  }
});

test("verify distinguishes a historical file from failed v3 checks and confines fields to one line", async t => {
  const file = path.join(await temp(t), "report.json");
  for (const schemaVersion of [1, 2]) {
    await writeFile(file, JSON.stringify({ schemaVersion }));
    const r = await run(["verify", file]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /historical.*npm run verify:report/i);
    assert.doesNotMatch(r.stderr, /INVALID/);
    const json = await run(["verify", file, "--json"]);
    assert.equal(json.code, 1);
    assert.equal(JSON.parse(json.stdout).ok, false);
  }
  const altered = makeSyntheticReportV3();
  altered.reportId = "line\nsecond\x1b\x9b";
  await writeFile(file, JSON.stringify(altered));
  for (const extra of [[], ["--manifest", file]]) {
    const r = await run(["verify", file, ...extra]);
    assert.doesNotMatch(r.stdout + r.stderr, /\nsecond|\x1b|\x9b/);
    assert.equal(r.code, extra.length ? 2 : 0);
  }
});

test("unusable output paths are rejected before visiting, nested output files are written atomically", async t => {
  const dir = await temp(t);
  const target = path.join(dir, "nested", "scan.json");
  await writeFile(path.join(dir, "file"), "sentinel");
  for (const flag of ["--output", "--save-report"]) {
    for (const bad of [dir, path.join(dir, "file", "scan.json")]) {
      const r = await run([...scan, flag, bad]);
      assert.equal(r.code, 1);
      assert.equal(r.visits, 0);
      assert.match(r.stderr, /output|write|directory/i);
    }
  }
  const r = await run([...scan, "--format", "json", "--output", target]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(await readFile(target, "utf8")).schemaVersion, 3);
  assert.deepEqual(await readdir(path.dirname(target)), ["scan.json"]);
  assert.equal(await readFile(path.join(dir, "file"), "utf8"), "sentinel");
});

test("findings distinguishes malformed options, mismatched digests and unreadable files without disclosing arguments", async t => {
  const file = path.join(await temp(t), "private-name.json");
  await writeFile(file, JSON.stringify(makeSyntheticReportV3()));
  for (const [args, expected] of [
    [[file, "--expected-sha256", "0".repeat(64)], /SHA-256.*match/],
    [[file, "--private-switch", "private-value"], /options?/],
    [[file+"-missing"], /file/]
  ] as const) {
    const r = await run(["findings", ...args]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, expected);
    assert.doesNotMatch(r.stderr, /private-/);
  }
});

test("a late save error or index failure cannot suppress the other requested output", async t => {
  const dir = await temp(t);
  const dest = path.join(dir, "blocked");
  await writeFile(dest, "ordinary file");
  const previous = process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = dest;
  try {
    const r = await run([...scan, "--format", "json", "--index"]);
    assert.equal(r.code, 1);
    assert.equal(JSON.parse(r.stdout).schemaVersion, 3);
  } finally {
    if (previous === undefined) delete process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
    else process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = previous;
  }
  const late = path.join(dir, "late.json");
  const r = await run([...scan, "--save-report", late, "--format", "json"], {
    scanImpl: async () => {
      await mkdir(late);
      return makeSyntheticReportV3();
    }
  });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).schemaVersion, 3);
  assert.deepEqual((await readdir(dir)).sort(), ["blocked", "late.json"]);
});

test("a failed lead visit is visible on stderr, with confirmed findings counted separately from evidence gaps", async () => {
  const report = makeSyntheticReportV3();
  report.leadArm.loadOutcome = "bot-wall";
  const deps = { scanImpl: async () => report };
  const plain = await run([...scan, "--format", "json"], deps);
  assert.equal(plain.code, 0);
  assert.equal(JSON.parse(plain.stdout).reportId, report.reportId);
  assert.match(plain.stderr, /Lead visit: blocked by a challenge/);
  const mixed = await run([...scan, "--fail-on", "third-parties>0,cname"], deps);
  assert.equal(mixed.code, 2);
  assert.match(mixed.stderr, /1 finding, 1 check unevaluable/);
  assert.match(mixed.stderr, /third-parties>0.*blocked by a challenge/);
});

test("a passing new-entities check names its narrower scope without changing the exit status", async t => {
  const before = path.join(await temp(t), "before.json");
  const report = makeSyntheticReportV3();
  await writeFile(before, JSON.stringify(report));
  report.reportId = "20261216-10101010101010101010101010101010";
  report.scannedAt = "2026-12-16T17:00:00.000Z";
  report.provenance.engineVersions.filterListsDigest = "b".repeat(64);
  const r = await run([...scan, "--diff", before, "--fail-on", "new-entities", "--format", "sarif"], { scanImpl: async () => report });
  assert.equal(r.code, 0, r.stderr);
  const [note] = JSON.parse(r.stdout).runs[0].properties.policy.notes;
  assert.match(note, /filter lists changed/);
  assert.ok(r.stderr.includes(note));
});

test("interrupted scans and recordings stop the visit and release signal listeners and staging files", async t => {
  const dir = await temp(t);
  const target = path.join(dir, "case.json");
  for (const command of ["scan", "record"]) {
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const listeners = process.listenerCount(name);
      let closed = 0;
      let aborted = false;
      const r = await run([command, scan[1], command === "scan" ? "--save-report" : "--output", target], {
        scanImpl: async (_, deps) => {
          process.emit(name, name);
          aborted = deps?.signal?.aborted === true;
          throw new Error("Interrupted");
        },
        closeBrowserImpl: async () => { closed++; }
      });
      assert.equal(r.code, 1);
      assert.equal(aborted, true);
      assert.equal(closed, 1);
      assert.match(r.stderr, /interrupt/i);
      assert.equal(process.listenerCount(name), listeners);
      assert.deepEqual(await readdir(dir), []);
    }
  }
});

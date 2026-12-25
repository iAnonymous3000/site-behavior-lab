import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";
import { runSblCli } from "./v3/cli/index";

const root = process.cwd();
const LAUNCHER = readFileSync(path.join(root, "bin", "sbl.mjs"), "utf8");
test("offline CLI commands leave the browser, regional worker and store unloaded", async () => {
  // This test file runs in its own process, just like the compiled CLI.
  // Check module loading directly so machine speed cannot affect the result.
  const manifest = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
  const report = path.join("public/v3", manifest.reports[0].file);
  for (const args of [
    ["--help"],
    ["--version"],
    ["catalog", "Alphabet"],
    ["summary", report],
    ["verify", report, "--manifest", "public/v3/manifest.json"],
    ["diff", report, report, "--format", "sarif"]
  ]) {
    let output = "";
    let error = "";
    const code = await runSblCli(args, {
      stdout: chunk => { output += chunk; },
      stderr: chunk => { error += chunk; }
    });
    assert.equal(code, 0, error);
    assert.ok(output.length > 0, args[0]);
    for (const module of ["./v3/scanner", "./v3/runtime/worker-dispatch", "./v3/runtime/store-context", "playwright", "aws4fetch"]) {
      assert.ok(!require.cache[require.resolve(module)], `${args[0]} loaded ${module}`);
    }
  }
});

const STAND_IN_TSC = `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (!args.includes("--noEmitOnError") || !args.includes("--outDir")) process.exit(2);
const out = path.join(args[args.indexOf("--outDir") + 1], "lib", "v3", "cli");
fs.appendFileSync("builds", "compiled\\n");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "index.js"), 'exports.runSblCli = require("./sibling");');
if (fs.existsSync("fail")) {
  console.log("fixture compiler diagnostic");
  process.exit(1);
}
if (fs.existsSync("delay")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180);
fs.writeFileSync(path.join(out, "sibling.js"), 'module.exports = async args => { console.log(["scan","record"].includes(args[0]) ? process.env.SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX : args[0]); return 0; };');
`;

function launcherCopy(t: import("node:test").TestContext) {
  const project = realpathSync(mkdtempSync(path.join(tmpdir(), "sbl-launcher-")));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  for (const dir of ["bin", "lib", "tools/adblock-wasm", "node_modules/typescript/bin"]) mkdirSync(path.join(project, dir), { recursive: true });
  const script = path.join(project, "bin/sbl.mjs");
  writeFileSync(script, LAUNCHER);
  writeFileSync(path.join(project, "node_modules/typescript/bin/tsc"), STAND_IN_TSC);
  for (const name of ["tsconfig.json", "tsconfig.test.json", "tsconfig.cli.json", "package.json", "package-lock.json",
    "node_modules/typescript/package.json", "lib/config.json", "lib/entry.ts", "tools/adblock-wasm/reproducibility-contract.json"]) {
    writeFileSync(path.join(project, name), "{}");
  }
  const launch = () => spawnSyncBounded(process.execPath, [script, "--help"], {
    cwd: project, encoding: "utf8"
  }, 20_000);
  const builds = () => readFileSync(path.join(project, "builds"), "utf8").trim().split("\n").length;
  return { project, script, launch, builds };
}

test("the CLI requires Chromium sandboxing even with a conflicting inherited setting", t => {
  const { project, script } = launcherCopy(t);
  for (const command of ["scan", "record"]) {
    for (const value of [undefined, "0", "1"]) {
      const result = spawnSyncBounded(process.execPath, [script, command], {
        cwd: project, encoding: "utf8", env: { ...process.env, SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX: value }
      }, 20_000);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "1\n");
    }
  }
});

test("the documented read-only grants let a prepared CLI start without a compiler or write access", t => {
  const { project, script, launch, builds } = launcherCopy(t);
  assert.equal(launch().status, 0);
  const instructions = readFileSync("docs/private-evidence.md", "utf8");
  const command = instructions.split("node --permission ")[1].split('  "$root/bin/sbl.mjs"')[0];
  const grants = Array.from(command.matchAll(/--allow-fs-read="\$root\/([^"]+)"/g), ([, file]) =>
    "--allow-fs-read=" + path.join(project, file));
  const run = (options: string[]) => spawnSyncBounded(process.execPath, ["--permission", ...options, script, "--help"],
    { cwd: project, encoding: "utf8" });
  const result = run(grants);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "--help\n");
  assert.notEqual(run(grants.filter(option => !option.endsWith("reproducibility-contract.json"))).status, 0);
  assert.equal(builds(), 1);
});

test("the launcher follows checkout contents including JSON, config and older timestamps", t => {
  const { project, launch, builds } = launcherCopy(t);
  assert.equal(launch().stdout, "--help\n");
  assert.equal(launch().stdout, "--help\n");
  assert.equal(builds(), 1);
  for (const name of ["lib/config.json", "lib/entry.ts", "tsconfig.json", "tsconfig.cli.json", "tools/adblock-wasm/reproducibility-contract.json"]) {
    const file = path.join(project, name);
    writeFileSync(file, "[]");
    utimesSync(file, 1, 1);
    assert.equal(launch().stdout, "--help\n");
  }
  assert.equal(builds(), 6);
  assert.equal(existsSync(path.join(project, ".unit-test-dist")), false);
});

test("a failed compiler cannot publish partial files or mix its diagnostics into stdout", t => {
  const { project, launch, builds } = launcherCopy(t);
  writeFileSync(path.join(project, "fail"), "");
  const failed = launch();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /fixture compiler diagnostic/);
  rmSync(path.join(project, "fail"));
  assert.equal(launch().stdout, "--help\n");
  assert.equal(builds(), 2);
});

test("concurrent commands see a whole build, and a damaged sibling is rebuilt", async t => {
  const { project, script, launch, builds } = launcherCopy(t);
  writeFileSync(path.join(project, "delay"), "");
  const results = await Promise.all(["a", "b", "c"].map(arg =>
    promisify(execFile)(process.execPath, [script, arg], { cwd: project, timeout: 20_000 })
  ));
  assert.deepEqual(results.map(r => r.stdout), ["a\n", "b\n", "c\n"]);
  const cache = path.join(project, ".sbl-cli");
  const directory = path.join(cache, readdirSync(cache)[0]);
  const published = readdirSync(directory);
  assert.equal(published.length, 1);
  const sibling = path.join(directory, published[0], "lib/v3/cli/sibling.js");
  writeFileSync(sibling, "throw new Error('partial build')");
  const before = builds();
  assert.equal(launch().stdout, "--help\n");
  assert.equal(builds(), before + 1);
  assert.equal(launch().stdout, "--help\n");
  assert.equal(builds(), before + 1);
});

test("a non-directory cache root fails immediately without running a compiler", t => {
  const { project, launch } = launcherCopy(t);
  writeFileSync(path.join(project, ".sbl-cli"), "a file");
  const failed = launch();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /ENOTDIR/);
  assert.equal(existsSync(path.join(project, "builds")), false);
});

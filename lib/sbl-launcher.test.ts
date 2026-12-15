import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";
import { runSblCli } from "./v3/cli/index";

// bin/sbl.mjs compiles the CLI under a lock folder before it runs it. Each case
// runs a copy of the launcher beside a stand-in compiler, which records that it
// ran and whether the lock was held, then writes a stand-in CLI. Where a case
// needs a lock path that cannot be created, or a wait shorter than a minute,
// it rewrites that one constant in the copy and asserts the rewrite took.

const root = process.cwd();
const LAUNCHER = readFileSync(path.join(root, "bin", "sbl.mjs"), "utf8");
const LOCK_LINE = 'const COMPILE_LOCK = path.join(ROOT, ".unit-test-dist.sbl-lock");';
const WAIT_EXPRESSION = "Date.now() + 60_000";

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
const lock = path.join(process.cwd(), ".unit-test-dist.sbl-lock");
fs.appendFileSync(process.env.SBL_STAND_IN_LOG, "compiled, lock held: " + fs.existsSync(lock) + "\\n");
const out = path.join(process.cwd(), ".unit-test-dist", "lib", "v3", "cli");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, "index.js"),
  'exports.runSblCli = async (argv) => { process.stdout.write("cli ran: " + argv.join(" ") + "\\\\n"); return 0; };\\n'
);
`;

function replaceOnce(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length - 1, 1, `bin/sbl.mjs no longer has exactly one ${from}`);
  return text.replace(from, () => to);
}

function launcherCopy(edit: (source: string) => string = (source) => source) {
  // The launcher names its lock by its own resolved path (/private/var on macOS).
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "sbl-launcher-")));
  const log = path.join(directory, "stand-in.log");
  const project = path.join(directory, "project");
  mkdirSync(path.join(project, "bin"), { recursive: true });
  mkdirSync(path.join(project, "node_modules", "typescript", "bin"), { recursive: true });
  writeFileSync(path.join(project, "bin", "sbl.mjs"), edit(LAUNCHER));
  writeFileSync(path.join(project, "node_modules", "typescript", "bin", "tsc"), STAND_IN_TSC);
  const lock = path.join(project, ".unit-test-dist.sbl-lock");
  const launch = (boundMs: number) =>
    spawnSyncBounded(process.execPath, [path.join(project, "bin", "sbl.mjs"), "--help"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, SBL_STAND_IN_LOG: log }
    }, boundMs);
  const compiles = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { directory, project, lock, launch, compiles };
}

test("the launcher compiles under its lock, runs the CLI and releases the lock", () => {
  const copy = launcherCopy();
  try {
    const result = copy.launch(30_000);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "cli ran: --help\n");
    assert.equal(copy.compiles(), "compiled, lock held: true\n");
    assert.equal(existsSync(copy.lock), false, "the lock is released after the compile");
  } finally {
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

test("the launcher reclaims a lock left more than two minutes ago", () => {
  const copy = launcherCopy();
  try {
    mkdirSync(copy.lock);
    const old = new Date(Date.now() - 180_000);
    utimesSync(copy.lock, old, old);
    const result = copy.launch(30_000);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(copy.compiles(), "compiled, lock held: true\n");
    assert.equal(existsSync(copy.lock), false);
  } finally {
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

test("a lock error other than an existing lock stops the launcher at once", () => {
  // A lock path under a regular file fails with ENOTDIR whoever runs the test,
  // where a read-only folder would not stop root. The launcher used to treat
  // every error as a held lock, wait out its full minute, then compile anyway;
  // the 20 s bound fails this test long before that minute ends.
  const copy = launcherCopy((source) =>
    replaceOnce(source, LOCK_LINE, 'const COMPILE_LOCK = path.join(ROOT, "not-a-folder", "lock");')
  );
  try {
    writeFileSync(path.join(copy.project, "not-a-folder"), "a file\n");
    const result = copy.launch(20_000);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOTDIR/);
    assert.equal(result.stdout, "");
    assert.equal(copy.compiles(), "", "nothing compiles when the lock cannot be taken");
  } finally {
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

test("a lock still held when the wait runs out stops the launcher, which never compiles without it", () => {
  const copy = launcherCopy((source) => replaceOnce(source, WAIT_EXPRESSION, "Date.now() + 1_000"));
  try {
    mkdirSync(copy.lock);
    const result = copy.launch(30_000);
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(`Timed out waiting for the sbl compile lock: ${copy.lock} (remove it if no other sbl is compiling)`),
      result.stderr
    );
    assert.equal(result.stdout, "");
    assert.equal(copy.compiles(), "", "nothing compiles without the lock");
    assert.equal(existsSync(copy.lock), true, "the holder's lock is left in place");
  } finally {
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

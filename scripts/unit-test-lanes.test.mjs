import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fileSummaries, {
  BLOCKING_STDOUT_PRELOAD,
  SERIAL_LANE_FILE,
  TEST_BOUND_FLAGS,
  TEST_TIMEOUT_MS,
  blocksStdoutIn,
  filesWithoutRealTests,
  filesWithoutSummary,
  parseLaneArguments,
  partitionCompiledTests,
  readSerialLane,
  serialShardOf,
  shardFilesFromOutput
} from "./unit-test-lanes.mjs";
import { LANES_COMMAND, LEGS, SERIAL_SHARDS, planLeg, testUnitParts } from "./unit-test-plan.mjs";
import { HSTS_TEST, checkWithoutUnit } from "./check-without-unit.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "scripts", "unit-test-lanes.mjs");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const explicitTests = JSON.parse(readFileSync(path.join(root, "tsconfig.test.json"), "utf8")).files ?? [];
const libTests = readdirSync(path.join(root, "lib"))
  .filter((name) => name.endsWith(".test.ts") && (!name.startsWith("investigation-") || explicitTests.includes(`lib/${name}`)))
  .map((name) => `lib/${name}`)
  .sort();
// A fixture run of the lanes takes well under a second. A lane that never
// finishes must fail its test instead of hanging this file, and spawnSync
// blocks this process, so no node --test timeout could interrupt it.
const FIXTURE_TIMEOUT_MS = 60_000;

// Each fixture test loads this module to report whether its process was
// started with the lanes' preload and whether its stdout blocks. Node has no
// call that reads a descriptor's flags. On Linux the kernel shows them in
// /proc/self/fdinfo, in octal, where O_NONBLOCK is 04000; elsewhere WASI's
// fd_fdstat_get reads them: node's WASI reports the descriptor's O_NONBLOCK
// as FDFLAGS_NONBLOCK, bit 2. On Linux, CI's runners and the container
// build, the WASI reading never showed the bit (2026-10-21). Turning blocking
// off for a moment must show it, or the reading proves nothing.
const STDOUT_PROBE = `
function stdoutNonBlocking() {
  if (process.platform === "linux") {
    const fdinfo = require("node:fs").readFileSync("/proc/self/fdinfo/1", "utf8");
    const flags = /^flags:[ \\t]+([0-7]+)$/m.exec(fdinfo);
    if (!flags) throw new Error("/proc/self/fdinfo/1 has no flags line");
    return (parseInt(flags[1], 8) & 0o4000) !== 0;
  }
  // node:wasi warns, once, as it loads, that it is experimental.
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {};
  let WASI;
  try {
    ({ WASI } = require("node:wasi"));
  } finally {
    process.emitWarning = emitWarning;
  }
  // WASI writes its answers into an instance's memory, and needs nothing else
  // from the instance, so a bare memory stands in for one.
  const wasi = new WASI({ version: "preview1" });
  const memory = new WebAssembly.Memory({ initial: 1 });
  wasi.initialize({ exports: { memory } });
  const errno = wasi.wasiImport.fd_fdstat_get(1, 0);
  if (errno !== 0) throw new Error("fd_fdstat_get(1) returned errno " + errno);
  // The fdstat record keeps its 16-bit flags at byte 2.
  return (new DataView(memory.buffer).getUint16(2, true) & 4) !== 0;
}
module.exports = () => {
  const blocking = !stdoutNonBlocking();
  process.stdout._handle.setBlocking(false);
  const flagVisible = stdoutNonBlocking();
  process.stdout._handle.setBlocking(blocking);
  return { preloaded: process.execArgv.includes(${JSON.stringify(BLOCKING_STDOUT_PRELOAD)}), flagVisible, blocking };
};
`;

// Every `&&` step test:unit executes, following `npm run` hops, including the
// alongside command the lanes start.
function testUnitSteps() {
  const visited = new Set();
  const steps = [];
  const visit = (name) => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const step of packageJson.scripts[name].split(" && ")) {
      if (!/^npm run [\w:-]+$/.test(step)) steps.push(step);
      for (const hop of step.matchAll(/npm run ([\w:-]+)/g)) visit(hop[1]);
    }
  };
  visit("test:unit");
  return steps;
}

// A lib test matching any of these can pass or fail depending on machine load
// or on a resource other processes share, so it must run in the serial lane,
// alone, exactly as every lib test did before the lanes existed. The patterns
// are deliberately broad: a false match costs a few seconds of serial time; a
// miss exposes a timing assertion to parallel load.
const SERIAL_ONLY_PATTERNS = [
  ["launches Chromium or imports the scanner's shared browser", /chromium\.launch\(|getSharedBrowser\(|\bscanSiteV3\s*\(|from "\.\/scanner"/],
  ["measures wall-clock or CPU time", /performance\.now\(|cpuUsage\(|threadCpuUsage|resourceUsage\(|hrtime|Date\.now\(\)\s*-\s*[A-Za-z_(]/],
  ["waits on timers or settle watchdogs", /setTimeout\(|setInterval\(|timers\/promises|AbortSignal\.timeout\(|settleWithin|watchdog/],
  [
    "sets a literal timeout, deadline or delay",
    /\b\w*(?:[Tt]imeout|TIMEOUT|[Dd]eadline|DEADLINE|[Dd]elay|DELAY)(?:Ms|MS|_MS|Seconds|_SECONDS)?\s*[:=]\s*["']?[\d_]+/
  ],
  ["boots a wrangler bundle in Miniflare", /\bMiniflare\b|from "miniflare"|wrangler\/bin\/wrangler\.js|wrangler-dist/],
  // lib/git-fixture.ts disables the detached auto maintenance that can still be
  // writing into a fixture repo when its teardown removes it, which fails only
  // under load. A test that spawns git itself does not get that protection.
  ["runs git directly instead of through lib/git-fixture.ts", /\b(?:spawnSync|execFileSync|execSync|spawn|execFile)\(\s*"git"/]
];

test("the serial lane names existing top-level lib tests, sorted, each with its reason", () => {
  const lane = readSerialLane(root);
  const names = Object.keys(lane);
  assert.ok(names.length > 0);
  assert.deepEqual(names, [...names].sort(), `${SERIAL_LANE_FILE} must stay sorted`);
  for (const [name, reason] of Object.entries(lane)) {
    assert.ok(libTests.includes(name), `${SERIAL_LANE_FILE} names ${name}, which is not a top-level lib test`);
    assert.equal(typeof reason, "string");
    assert.ok(reason.trim().length > 10, `${name} needs a reason to run alone`);
  }
});

test("every lib test that is sensitive to load runs in the serial lane", () => {
  const lane = readSerialLane(root);
  const exposed = [];
  for (const name of libTests) {
    if (Object.hasOwn(lane, name)) continue;
    const source = readFileSync(path.join(root, name), "utf8");
    for (const [why, pattern] of SERIAL_ONLY_PATTERNS) {
      if (pattern.test(source)) exposed.push(`${name} ${why} (${source.match(pattern)[0]})`);
    }
  }
  assert.deepEqual(exposed, [], `move these into ${SERIAL_LANE_FILE}:\n${exposed.join("\n")}`);
});

test("test:unit runs every compiled lib test exactly once, through the lanes, before the producer suites", () => {
  const testUnit = packageJson.scripts["test:unit"];
  const lanes = "node scripts/unit-test-lanes.mjs --alongside 'npm run test:corpus-overview' .unit-test-dist/lib/*.test.js";
  assert.equal(testUnit.split(".unit-test-dist/lib/*.test.js").length - 1, 1, "the lib glob must run exactly once");
  assert.equal(testUnit.split("npm run test:corpus-overview").length - 1, 1, "corpus-overview must run exactly once");
  const compile = testUnit.indexOf("rm -rf .unit-test-dist && node node_modules/typescript/bin/tsc -p tsconfig.test.json && ");
  const run = testUnit.indexOf(lanes);
  assert.equal(compile, 0, "test:unit must start from a clean compile");
  assert.ok(run > compile, "the lanes must run the freshly compiled tests");
  assert.ok(run < testUnit.indexOf("npm run test:pdf-reader"), "the lanes must finish before tail script suites");
  // test:calibration-producer builds dist/schema, which the calibration
  // suites after it read; the lanes check dist/ and must run before that.
  const schema = testUnit.indexOf("npm run test:calibration-producer");
  assert.ok(schema > 0, "test:unit no longer runs test:calibration-producer");
  assert.ok(run < schema, "the lanes must finish before dist/schema is built");
  for (const reader of ["npm run test:calibration-v4-ceremony", "npm run test:calibration-tools"]) {
    assert.ok(testUnit.indexOf(reader) > schema, `${reader} reads dist/schema and must run after test:calibration-producer builds it`);
  }
});

test("every stage of test:unit that runs tests bounds each test at TEST_TIMEOUT_MS", async (t) => {
  const launcher = readFileSync(path.join(root, "scripts", "run-schema-cli.mjs"), "utf8");
  let lanes = 0;
  let guarded = 0;
  let nodeTest = 0;
  for (const step of testUnitSteps()) {
    const [command, ...args] = step.split(" ");
    if (command !== "node") continue;
    const script = args.find((arg) => !arg.startsWith("-"));
    if (args.includes("--test")) {
      nodeTest += 1;
      assert.deepEqual(
        args.filter((arg) => /^--test-(?:timeout|force-exit)/.test(arg)),
        TEST_BOUND_FLAGS,
        `${step}\nmust carry ${TEST_BOUND_FLAGS.join(" ")}, each exactly once`
      );
    } else if (script === "scripts/unit-test-lanes.mjs") {
      // The lanes add TEST_BOUND_FLAGS to both lanes; the fixtures below prove it.
      lanes += 1;
    } else if (
      script === "scripts/guarded-test-stage.mjs" ||
      script === "scripts/investigation-test-stage.mjs" ||
      script === "scripts/single-process-test-stage.mjs"
    ) {
      // All three run their suites with TEST_BOUND_FLAGS and summary checks.
      guarded += 1;
    } else {
      // The dist/schema launcher names the file it runs in its own table.
      const name = args[args.indexOf(script) + 1];
      const target =
        script === "scripts/run-schema-cli.mjs"
          ? [...(launcher.match(new RegExp(`"${name}": \\[([^\\]]*)\\]`))?.[1] ?? "").matchAll(/"([^"]+)"/g)]
              .map((part) => part[1])
              .join("/")
          : script;
      if (!/\.test\.m?js$/.test(target)) continue;
      if (script === "scripts/run-schema-cli.mjs") {
        // Observe the launcher's actual choice of runner and suite. A caller
        // cannot swap in an extra file, and a failed stage must fail the job.
        const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-schema-stage-"));
        t.after(() => rm(dir, { recursive: true, force: true }));
        await mkdir(path.join(dir, "scripts"));
        await writeFile(path.join(dir, script), launcher);
        const freeze = "scripts/measurement-freeze-retention-lib.mjs";
        await writeFile(path.join(dir, freeze), await readFile(path.join(root, freeze)));
        await writeFile(path.join(dir, "scripts/guarded-test-stage.mjs"),
          "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 7;");
        const run = (...extra) => spawnSync(process.execPath, [script, name, ...extra], {
          cwd: dir, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS,
          env: { ...process.env, SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY: "1" }
        });
        const launched = run();
        assert.equal(launched.status, 7, launched.stderr);
        assert.deepEqual(JSON.parse(launched.stdout), [name, target]);
        const refused = run("another-suite.test.mjs");
        assert.equal(refused.status, 1);
        assert.equal(refused.stdout, "");
        guarded += 1;
        continue;
      }
      // A suite run as a plain script gets none of the flags. That is safe only
      // while every test in it is synchronous: only an asynchronous test can
      // wait forever on a promise.
      assert.doesNotMatch(
        readFileSync(path.join(root, target), "utf8"),
        /\basync\b|\bawait\b|\bPromise\b|\.then\(/,
        `${target} runs outside node --test, so an asynchronous test there has no bound; run it with ${TEST_BOUND_FLAGS.join(" ")} first`
      );
    }
  }
  assert.equal(lanes, 1, "test:unit must run the lib tests through the lanes exactly once");
  assert.ok(guarded > 0, "no guarded stage was found in test:unit");
  assert.ok(nodeTest > 0, "no node --test stage was found in test:unit");
});

// node --test alone passes a run with a named file missing and a file whose
// process exits 0 on whatever results reached it. Only the stage holding this
// file, which starts lanes of its own, may still run bare; the corpus-overview
// group runs through single-process-test-stage.mjs so missing compiled files or
// an unexpanded glob fail closed while keeping one process by design.
test("every suite a test:unit stage names runs through a lane, and every committed one exists", () => {
  const bare = [];
  for (const step of testUnitSteps()) {
    const [command, ...args] = step.split(" ");
    if (command !== "node") continue;
    const script = args.find((arg) => !arg.startsWith("-"));
    const named = args.filter((arg) => /\.test\.m?js$/.test(arg) && !arg.includes("*"));
    for (const file of named) {
      // A compiled suite (under a dot directory) exists only after its compile.
      if (file.startsWith(".")) continue;
      assert.ok(existsSync(path.join(root, file)), `${file} is named by "${step.slice(0, 60)}..." and does not exist`);
    }
    if (args.includes("--test") && named.length > 0) bare.push(named.join(" "));
    if (script === "scripts/guarded-test-stage.mjs" || script === "scripts/single-process-test-stage.mjs") {
      assert.doesNotMatch(args[args.indexOf(script) + 1], /\.m?js$/, `${step}\nmust name its stage before its suites`);
    }
  }
  assert.deepEqual(bare, ["scripts/unit-test-lanes.test.mjs"]);
});

test("the single-process stage fails on an unexpanded glob or missing file and runs real suites in one process", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "single-process-stage-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = path.join(directory, "first.test.mjs");
  const second = path.join(directory, "second.test.mjs");
  await writeFile(
    first,
    'import { test } from "node:test";\nglobalThis.__sharedStagePid = process.pid;\ntest("first", () => {});\n'
  );
  await writeFile(
    second,
    `import assert from "node:assert/strict";
import { describe, test } from "node:test";
describe("nested", () => {
  test.skip("optional case", () => {});
  test("shares process", () => { assert.equal(globalThis.__sharedStagePid, process.pid); });
});
`
  );
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
  const run = (args) => {
    const result = spawnSync(process.execPath, args, { cwd: directory, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS, env });
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.error, undefined, `the single-process stage did not finish within ${FIXTURE_TIMEOUT_MS} ms:\n${output}`);
    return { status: result.status, output };
  };
  const stage = (...files) => run([path.join(root, "scripts", "single-process-test-stage.mjs"), "corpus-overview", ...files]);

  const unexpanded = stage(".unit-test-dist/lib/corpus-overview-suite/*.test.js");
  assert.notEqual(unexpanded.status, 0, unexpanded.output);
  assert.match(unexpanded.output, /missing compiled test file/);

  const missing = stage(first, path.join(directory, "absent.test.mjs"));
  assert.notEqual(missing.status, 0, missing.output);
  assert.match(missing.output, /absent\.test\.mjs/);

  const passed = stage(first, second);
  assert.equal(passed.status, 0, passed.output);
  assert.match(passed.output, /corpus-overview \(2 files, single process\) passed/);

  // A passing neighbour makes the run's aggregate passed count positive.
  // Each of these files also emits test:pass, but runs no real test.
  const hollow = {
    empty: 'describe("empty", () => {})',
    skipped: 'test.skip("skipped", () => {})',
    deferred: 'test.todo("later")',
    expectedFailure: 'test("known failure", { expectFailure: true }, () => { throw new Error("expected") })'
  };
  const files = [];
  for (const [name, body] of Object.entries(hollow)) {
    const file = path.join(directory, `${name}.test.mjs`);
    await writeFile(file, `import { describe, test } from "node:test";\n${body};\n`);
    files.push(file);
  }
  const link = path.join(directory, "linked");
  await symlink(directory, link, "dir");
  const names = files.map(file => path.join(link, path.basename(file)));
  const guarded = run([path.join(root, "scripts", "guarded-test-stage.mjs"), "producer", ...names]);
  assert.equal(guarded.status, 1, guarded.output);
  for (const file of names) assert.ok(guarded.output.includes(file), guarded.output);

  const masked = stage(first, ...files);
  assert.equal(masked.status, 1, masked.output);
  assert.ok(masked.output.includes(`ran zero tests in ${files.join(", ")}`), masked.output);
});

test("single-process stage catches a failing file hook even when the test counts and exit code look good", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-stage-hook-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "case.test.mjs");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const hook of ["", "after(() => { throw Error('cleanup'); });", "after(async () => { throw Error('cleanup'); });"]) {
    await writeFile(file, `import { after, test } from "node:test";
      test("passes", () => {});
      test.todo("later", () => {throw Error("later")});
      ${hook}\n`);
    const result = spawnSync(process.execPath, [path.join(root, "scripts/single-process-test-stage.mjs"), "hook", file], {
      cwd: dir, encoding: "utf8", env, timeout: FIXTURE_TIMEOUT_MS
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, hook ? 1 : 0, output);
    if (hook) assert.doesNotMatch(output, /single process\) passed/);
  }
});

test("the promotion check and four test commands run from a linked checkout", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-stage-linked-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const link = path.join(dir, "checkout");
  await symlink(root, link, "dir");
  await writeFile(path.join(dir, "jobs.json"), JSON.stringify({ jobs: [], total_count: 0 }));
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts: { check: "false" } }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const [command, ...args] of [
    ["verify-required-ci-jobs", "jobs.json"], ["unit-test-plan", "invalid"], ["check-without-unit"],
    ["unit-test-lanes", "--invalid"], ["single-process-test-stage", "invalid", "missing.test.mjs"]
  ]) {
    const run = base => spawnSync(process.execPath, [path.join(base, "scripts", command + ".mjs"), ...args],
      { cwd: dir, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS, env });
    const direct = run(root);
    const linked = run(link);
    assert.equal(direct.status, 1, command + " " + direct.stderr);
    assert.equal(linked.status, direct.status, command + " " + linked.stderr);
    assert.ok(linked.stderr.trim().length > 0, command);
  }
});

test("the guarded stage fails when one named suite is missing or stops early, though node --test exits 0", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "guarded-stage-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const passing = path.join(directory, "passing.test.mjs");
  const early = path.join(directory, "early.test.mjs");
  const missing = path.join(directory, "missing.test.mjs");
  await writeFile(passing, 'import { test } from "node:test";\ntest("passes", () => {});\n');
  await writeFile(
    early,
    'import { test } from "node:test";\ntest("first", () => { process.exit(0); });\ntest("never reported", () => {});\n'
  );
  // A child must not inherit this test's context, or node --test skips its files.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
  const run = (args) => {
    const result = spawnSync(process.execPath, args, { cwd: directory, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS, env });
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.error, undefined, `the stage did not finish within ${FIXTURE_TIMEOUT_MS} ms:\n${output}`);
    return { status: result.status, output };
  };
  const stage = (...files) => run([path.join(root, "scripts", "guarded-test-stage.mjs"), "fixture-stage", ...files]);
  const bare = (...files) => run(["--test", ...TEST_BOUND_FLAGS, ...files]);

  const complete = stage(passing);
  assert.equal(complete.status, 0, complete.output);
  assert.match(complete.output, /fixture-stage \(1 file\) passed/);

  assert.equal(bare(passing, missing).status, 0, "node --test alone passes with a named suite missing");
  const withMissing = stage(passing, missing);
  assert.notEqual(withMissing.status, 0, withMissing.output);
  assert.match(withMissing.output, /One of its files ended without the summary .*missing\.test\.mjs/);

  assert.equal(bare(passing, early).status, 0, "node --test alone passes a suite that exited early");
  const withEarly = stage(passing, early);
  assert.notEqual(withEarly.status, 0, withEarly.output);
  assert.match(withEarly.output, /One of its files ended without the summary .*early\.test\.mjs/);

  // A forgotten label would hand the first suite's name to the stage as its label.
  const unlabeled = run([path.join(root, "scripts", "guarded-test-stage.mjs"), passing]);
  assert.notEqual(unlabeled.status, 0);
  assert.match(unlabeled.output, /Usage: guarded-test-stage\.mjs/);
});

test("TEST_TIMEOUT_MS lets two stuck tests fail by name inside CI's budget for the tests job", () => {
  const ci = readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
  const testsJob = ci.slice(ci.indexOf("\n  tests:"), ci.indexOf("\n  pages:"));
  assert.match(testsJob, /\n\s+run: npm run test:unit:leg -- \$\{\{ matrix\.leg \}\}\n/, "the tests job no longer runs a leg of test:unit");
  const budget = Number(/\n {4}timeout-minutes: (\d+)\n/.exec(testsJob)?.[1]) * 60_000;
  assert.ok(budget > 0, "the tests job pins no timeout-minutes");
  assert.ok(Number.isInteger(TEST_TIMEOUT_MS) && TEST_TIMEOUT_MS > 0);
  // Two stuck tests in a row must still print node's "test timed out" before
  // Actions cancels the job, and the job's other work is not free. Each leg
  // now does a part of that work, so the figure below is an upper bound. On
  // 2026-11-10 that work took about 30 minutes on a CI runner, and the formal
  // verification report step adds about 5. The figure is measured, not
  // derived, so this bound is only as current as the figure.
  const otherWorkMs = 35 * 60_000;
  assert.ok(
    otherWorkMs + 2 * TEST_TIMEOUT_MS <= budget,
    `two stuck tests (${2 * TEST_TIMEOUT_MS} ms) and the job's other work (${otherWorkMs} ms) must fit the tests job's ${budget} ms`
  );
});

test("the partition keeps glob order, refuses stale or foreign entries, and never drops a file", () => {
  const files = ["a", "b", "c", "d"].map((name) => `.unit-test-dist/lib/${name}.test.js`);
  const lane = { "lib/b.test.ts": "launches a browser", "lib/d.test.ts": "asserts elapsed time" };
  assert.deepEqual(partitionCompiledTests(files, lane), {
    parallel: [files[0], files[2]],
    serial: [files[1], files[3]]
  });
  assert.throws(() => partitionCompiledTests(files, { "lib/gone.test.ts": "was deleted" }), /was not compiled/);
  assert.throws(() => partitionCompiledTests(files, { "lib/sub/x.test.ts": "nested" }), /not a top-level lib test/);
  assert.throws(() => partitionCompiledTests(files, { "lib/b.test.ts": " " }), /must state why/);
  assert.throws(() => partitionCompiledTests([...files, files[0]], lane), /given twice/);
  assert.throws(() => partitionCompiledTests([".unit-test-dist/lib/sub/x.test.js"], {}), /unexpected test path/);
  assert.throws(() => partitionCompiledTests([], {}), /matched nothing/);
  assert.throws(() => parseLaneArguments(["--alongside", "rm -rf /", files[0]]), /Usage/);
  assert.deepEqual(parseLaneArguments(["--alongside", "npm run side", files[0]]), {
    only: "all",
    alongsideScript: "side",
    files: [files[0]]
  });
});

test("the lane reporter records each file's summary and never the run's cumulative one", async () => {
  async function* events() {
    yield { type: "test:pass", data: { name: "a test", nesting: 0, file: "/repo/.unit-test-dist/lib/a.test.js" } };
    // A skipped test is in the counts already, and a skipped suite in none of them.
    yield { type: "test:pass", data: { name: "skipped test", skip: true, details: { type: "test" }, file: "/repo/.unit-test-dist/lib/a.test.js" } };
    yield { type: "test:pass", data: { name: "skipped suite", skip: true, details: { type: "suite" }, file: "/repo/.unit-test-dist/lib/a.test.js" } };
    yield { type: "test:pass", data: { name: "todo suite", todo: true, details: { type: "suite" }, file: "/repo/.unit-test-dist/lib/a.test.js" } };
    yield { type: "test:pass", data: { name: "expected failure", expectFailure: true, details: { type: "test" }, file: "/repo/.unit-test-dist/lib/a.test.js" } };
    yield { type: "test:pass", data: { name: "elsewhere", skip: true, details: { type: "suite" }, file: "/repo/.unit-test-dist/lib/b.test.js" } };
    yield { type: "test:summary", data: { file: "/repo/.unit-test-dist/lib/a.test.js", success: true, counts: {} } };
    yield { type: "test:summary", data: { file: undefined, success: true, counts: {} } };
  }
  const lines = [];
  for await (const line of fileSummaries(events())) lines.push(line);
  assert.deepEqual(lines, [`${JSON.stringify({ file: "/repo/.unit-test-dist/lib/a.test.js", counts: {}, skippedSuites: 2, invalidPass: true })}\n`]);
});

test("a file counts as finished only through its own summary, under any spelling of its path", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-lanes-summary-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const real = path.join(dir, "real");
  await mkdir(path.join(real, ".unit-test-dist", "lib"), { recursive: true });
  const files = ["a", "b"].map((name) => `.unit-test-dist/lib/${name}.test.js`);
  for (const file of files) await writeFile(path.join(real, file), "");
  await symlink(real, path.join(dir, "link"));
  // a's process names itself through a symlink to the lane's directory; b's
  // summary never arrived.
  const log = path.join(dir, "summaries");
  await writeFile(log, `${JSON.stringify({ file: path.join(dir, "link", files[0]) })}\n`);
  assert.deepEqual(filesWithoutSummary(files, log, real), [files[1]]);
  assert.deepEqual(filesWithoutSummary(files, path.join(dir, "never-written"), real), files);
});

test("formal records cannot replace the lane's own summary or override a strict refusal", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-lanes-events-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "events");
  const file = path.join(dir, "test.mjs");
  const counts = { passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0 };
  const formal = [
    { kind: "test", file, name: "example", outcome: "passed" },
    { kind: "summary", file, counts }
  ].map((event) => JSON.stringify(event)).join("\n");
  await writeFile(log, formal);
  assert.deepEqual(filesWithoutSummary([file], log), [file]);
  await writeFile(log, JSON.stringify({ file, counts, invalidPass: true }) + "\n" + formal);
  assert.deepEqual(filesWithoutSummary([file], log), []);
  assert.deepEqual(filesWithoutRealTests([file], log), [file]);
});

test("the stdout preload acts only in a lane test file's own process, and only where it was named", () => {
  // A test file's process as node --test starts it in a lane.
  const testFile = {
    env: { NODE_TEST_CONTEXT: "child-v8" },
    argv: [process.execPath, "/repo/.unit-test-dist/lib/a.test.js"],
    execArgv: [BLOCKING_STDOUT_PRELOAD, ...TEST_BOUND_FLAGS],
    mainThread: true
  };
  assert.equal(blocksStdoutIn(testFile), true);
  // node --test itself loads the preload too. Its argv[1] is its first test
  // file, and its stdout is the gate's own.
  assert.equal(
    blocksStdoutIn({ ...testFile, env: {}, argv: [process.execPath, ".unit-test-dist/lib/a.test.js"] }),
    false,
    "node --test itself"
  );
  // A worker thread loads --require preloads as well, and is handed any argv.
  assert.equal(blocksStdoutIn({ ...testFile, mainThread: false }), false, "a worker thread");
  // A program a test forks inherits NODE_TEST_CONTEXT and the preload.
  assert.equal(
    blocksStdoutIn({ ...testFile, argv: [process.execPath, "/repo/.unit-test-dist/lib/fixture-server.js"] }),
    false,
    "a forked program"
  );
  // A test file that imports the runner, as this one does, without the preload.
  assert.equal(
    blocksStdoutIn({ ...testFile, argv: [process.execPath, fileURLToPath(import.meta.url)], execArgv: [...TEST_BOUND_FLAGS] }),
    false,
    "a test file that only imports the runner"
  );
});

test("a test file's process says so on stderr when its stdout cannot be made blocking", async (t) => {
  // A file is not a stream libuv can switch, so setBlocking is unavailable
  // there, as it would be if a future node dropped the method.
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-lanes-preload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const testFile = path.join(dir, "a.test.js");
  await writeFile(testFile, "");
  const stdout = openSync(path.join(dir, "stdout"), "w");
  let result;
  try {
    result = spawnSync(process.execPath, [BLOCKING_STDOUT_PRELOAD, testFile], {
      encoding: "utf8",
      timeout: FIXTURE_TIMEOUT_MS,
      stdio: ["ignore", stdout, "pipe"],
      env: { ...process.env, NODE_TEST_CONTEXT: "child-v8" }
    });
  } finally {
    closeSync(stdout);
  }
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /setBlocking on this test file's stdout returned undefined, so --test-force-exit can still drop/);
});

// Runs the real CLI over a throwaway package: three parallel tests, an
// alongside script and two serial tests, each appending its name to one log
// when it runs, and each test recording the bound flags its process was given
// and what STDOUT_PROBE found there. `fail` names the one piece that should
// fail; `writeDist` names a parallel test that also writes into dist/; `leak`
// names tests that pass but leave a server listening; `cut` names test files
// whose process exits 0 in a second test, before writing the summary that ends
// its results; `serialLane` replaces the lane; `laneArgs` go before --alongside.
async function runFixture(
  t,
  {
    fail = "none",
    writeDist = "none",
    leak = [],
    cut = [],
    hollow = "",
    serialLane = { "lib/s1.test.ts": "fixture serial test", "lib/s2.test.ts": "fixture serial test" },
    laneArgs = []
  } = {}
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-lanes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "finished.log");
  const boundLog = path.join(dir, "bound.log");
  const stdoutLog = path.join(dir, "stdout.log");
  const stdoutProbe = path.join(dir, "stdout-probe.js");
  await mkdir(path.join(dir, ".unit-test-dist", "lib"), { recursive: true });
  await mkdir(path.join(dir, "scripts"));
  await writeFile(stdoutProbe, STDOUT_PROBE);
  const body = (name) =>
    `const { appendFileSync, mkdirSync, writeFileSync } = require("node:fs");\n` +
    `require("node:test")(${JSON.stringify(name)}, async () => {\n` +
    `  appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${name}\n`)});\n` +
    `  const bound = new Set(process.execArgv.filter((arg) => /^--test-(?:timeout|force-exit)/.test(arg)));\n` +
    `  appendFileSync(${JSON.stringify(boundLog)}, JSON.stringify([${JSON.stringify(name)}, ...bound]) + "\\n");\n` +
    `  const stdout = require(${JSON.stringify(stdoutProbe)})();\n` +
    `  appendFileSync(${JSON.stringify(stdoutLog)}, JSON.stringify([${JSON.stringify(name)}, stdout]) + "\\n");\n` +
    `  if (${JSON.stringify(leak)}.includes(${JSON.stringify(name)})) {\n` +
    `    const server = require("node:net").createServer();\n` +
    `    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));\n` +
    `  }\n` +
    `  if (${JSON.stringify(writeDist)} === ${JSON.stringify(name)}) {\n` +
    `    mkdirSync(${JSON.stringify(path.join(dir, "dist", "schema"))}, { recursive: true });\n` +
    `    writeFileSync(${JSON.stringify(path.join(dir, "dist", "schema", "rebuilt.js"))}, "");\n` +
    `  }\n` +
    `  if (${JSON.stringify(fail)} === ${JSON.stringify(name)}) throw new Error("deliberate failure");\n` +
    `});\n` +
    `if (${JSON.stringify(cut)}.includes(${JSON.stringify(name)})) {\n` +
    `  require("node:test")(${JSON.stringify(`${name} after the cut`)}, () => process.exit(0));\n` +
    `}\n`;
  const names = ["p1", "p2", "p3", "s1", "s2"];
  for (const name of names) {
    const text = name === hollow ? 'require("node:test").skip("no real check", () => {});' : body(name);
    await writeFile(path.join(dir, ".unit-test-dist", "lib", `${name}.test.js`), text);
  }
  await writeFile(
    path.join(dir, "side.js"),
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, "side\\n");\n` +
      `process.exit(${JSON.stringify(fail)} === "side" ? 3 : 0);\n`
  );
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ private: true, scripts: { side: "node side.js" } }));
  await writeFile(path.join(dir, SERIAL_LANE_FILE), JSON.stringify(serialLane));
  const files = names.map((name) => `.unit-test-dist/lib/${name}.test.js`);
  const result = spawnSync(process.execPath, [runner, ...laneArgs, "--alongside", "npm run side", ...files], {
    cwd: dir,
    encoding: "utf8",
    timeout: FIXTURE_TIMEOUT_MS,
    // node:test marks its own children through NODE_TEST_CONTEXT, and a nested
    // `node --test` that inherits it skips its files instead of running them.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT")),
      npm_config_update_notifier: "false"
    }
  });
  const output = `${result.stdout}${result.stderr}`;
  // A killed run has no exit status, which the failure cases' notEqual(status,
  // 0) would read as a failing lane, so a run that never finished fails here.
  assert.equal(result.error, undefined, `the lanes did not finish within ${FIXTURE_TIMEOUT_MS} ms:\n${output}`);
  assert.equal(result.signal, null, `the lanes were killed by ${result.signal}:\n${output}`);
  const finished = (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const bound = new Map(
    (await readFile(boundLog, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, ...flags] = JSON.parse(line);
        return [name, flags.sort()];
      })
  );
  const stdout = new Map(
    (await readFile(stdoutLog, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  );
  return { status: result.status, output, finished, bound, stdout };
}

test("the serial lane starts only after the parallel lane and the alongside command both pass", async (t) => {
  const { status, output, finished } = await runFixture(t);
  assert.equal(status, 0, output);
  assert.deepEqual([...finished].sort(), ["p1", "p2", "p3", "s1", "s2", "side"]);
  const firstSerial = Math.min(finished.indexOf("s1"), finished.indexOf("s2"));
  for (const earlier of ["p1", "p2", "p3", "side"]) assert.ok(finished.indexOf(earlier) < firstSerial, earlier);
  assert.ok(finished.indexOf("s1") < finished.indexOf("s2"), "the serial lane keeps glob order");
  // The lanes name a reporter of their own, which replaces node's default, so
  // spec's lines on stdout must still be there. FORCE_COLOR would colour them.
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  for (const name of ["p1", "p2", "p3", "s1", "s2"]) assert.match(plain, new RegExp(`^✔ ${name} \\(`, "m"), name);
});

test("both lanes run every lib test file under TEST_BOUND_FLAGS", async (t) => {
  const { status, output, bound } = await runFixture(t);
  assert.equal(status, 0, output);
  for (const name of ["p1", "p2", "p3", "s1", "s2"]) {
    assert.deepEqual(bound.get(name), [...TEST_BOUND_FLAGS].sort(), `${name} ran without ${TEST_BOUND_FLAGS.join(" ")}`);
  }
});

test("both lanes give every lib test file's process a blocking stdout, so force-exit finds no results queued", async (t) => {
  // On 2026-10-21 --test-force-exit dropped the last 45 of a file's results
  // while they waited in its process for node --test to read them. A blocking
  // stdout cannot hold any back.
  const { status, output, stdout } = await runFixture(t);
  assert.equal(status, 0, output);
  for (const name of ["p1", "p2", "p3", "s1", "s2"]) {
    const found = stdout.get(name);
    assert.equal(found?.preloaded, true, `${name}'s process was started without ${BLOCKING_STDOUT_PRELOAD}`);
    assert.equal(found.flagVisible, true, `${name} could not see O_NONBLOCK on its stdout, so its reading proves nothing`);
    assert.equal(found.blocking, true, `${name}'s stdout does not block`);
  }
  assert.doesNotMatch(output, /setBlocking on this test file's stdout/);
});

test("a lib test that passes but leaves a server listening does not hold its lane open", async (t) => {
  // The server keeps that file's process alive after its last test and node
  // --test waits for the process, so without --test-force-exit neither lane ends.
  const { status, output, finished } = await runFixture(t, { leak: ["p2", "s1"] });
  assert.equal(status, 0, output);
  assert.deepEqual([...finished].sort(), ["p1", "p2", "p3", "s1", "s2", "side"]);
});

for (const [failing, where] of [
  ["p2", "a parallel lib test"],
  ["side", "the alongside command"],
  ["s2", "a serial lib test"]
]) {
  test(`the lanes fail when ${where} fails`, async (t) => {
    const { status, output, finished } = await runFixture(t, { fail: failing });
    assert.notEqual(status, 0, output);
    assert.ok(finished.includes(failing), `${failing} must have run`);
    if (failing !== "s2") {
      assert.ok(!finished.includes("s1") && !finished.includes("s2"), "no serial test may start after a failure");
      assert.match(output, /stopped before the serial lane/);
    }
  });
}

// node --test passes a file whose process exits 0 on whatever results reached
// it. A process that exits before its tests end is the plain case. On
// 2026-10-21 a gate passed a file that had delivered 51 of its 96 results, and
// --test-force-exit ending a process while its results are still queued
// reproduces that.
for (const [cut, lane] of [
  ["p2", "Parallel lib lane (3 files)"],
  ["s1", "Serial lib lane (2 files)"]
]) {
  test(`the lanes fail when ${cut}'s results stop short, though its process exits 0`, async (t) => {
    const { status, output, finished } = await runFixture(t, { cut: [cut] });
    assert.notEqual(status, 0, output);
    assert.ok(finished.includes(cut), `${cut} must have run`);
    assert.match(output, new RegExp(`${RegExp.escape(lane)} exited 0 but did not pass`));
    assert.match(output, new RegExp(`One of its files ended without the summary .*: \\.unit-test-dist/lib/${cut}\\.test\\.js\\.`));
    if (cut === "p2") {
      assert.ok(!finished.includes("s1") && !finished.includes("s2"), "no serial test may start after a cut");
      assert.match(output, /stopped before the serial lane/);
    }
  });
}

test("a file whose results stop short is named even when another file has failed its lane", async (t) => {
  // A failure the lost results held would show only as node's bare "test
  // failed" for the file, so the cut must be named beside it.
  const { status, output } = await runFixture(t, { fail: "p1", cut: ["p2"] });
  assert.notEqual(status, 0, output);
  assert.match(output, /Parallel lib lane \(3 files\) failed with exit code 1/);
  assert.match(output, /One of its files ended without the summary .*: \.unit-test-dist\/lib\/p2\.test\.js\./);
});

test("an empty lane is skipped, never handed to node --test with no files", async (t) => {
  // With no file arguments node --test falls back to discovering every test
  // file under the working directory, which would run unrelated suites.
  const { status, output, finished } = await runFixture(t, { serialLane: {} });
  assert.equal(status, 0, output);
  assert.deepEqual([...finished].sort(), ["p1", "p2", "p3", "s1", "s2", "side"]);
  assert.match(output, /Serial lib lane \(0 files\) skipped: no files/);
});

test("the lanes fail when the parallel phase rewrites dist/, even if every test passes", async (t) => {
  const { status, output, finished } = await runFixture(t, { writeDist: "p3" });
  assert.notEqual(status, 0, output);
  assert.match(output, /changed dist\/ while other tests could read it: dist\/schema/);
  assert.ok(!finished.includes("s1") && !finished.includes("s2"), "no serial test may start after a dist/ rewrite");
});

// The investigation workspace's stage names its suites one by one, and node --test
// passes such a run with a named file missing as long as another exists.
const REAL_TEST = `require("node:test")("real", () => {});\n`;
const EMPTY_DESCRIBE = `require("node:test").describe("nothing inside", () => {});\n`;
const ONLY_SKIPPED = `require("node:test")("skipped", { skip: true }, () => {});\n`;
const ONLY_TODO = `require("node:test")("todo", { todo: true }, () => {});\n`;
const NO_TESTS_AT_ALL = `// Compiled from a file with nothing left in it.\n`;

async function runInvestigationStage(t, { deleted = [], cut = [], fail = [], leave = ["one", "two", "three"], bodies = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "investigation-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const compiled = path.join(".investigation-test-dist", "investigation", "test");
  await mkdir(path.join(dir, compiled), { recursive: true });
  const files = leave.map((name) => path.join(compiled, `${name}.test.js`));
  for (const name of leave) {
    if (deleted.includes(name)) continue;
    await writeFile(
      path.join(dir, compiled, `${name}.test.js`),
      bodies[name] ??
      `const test = require("node:test");\n` +
        `test(${JSON.stringify(name)}, () => {\n` +
        `  if (${JSON.stringify(fail)}.includes(${JSON.stringify(name)})) throw new Error("deliberate failure");\n` +
        `  const bound = process.execArgv.filter((arg) => /^--test-(?:timeout|force-exit)/.test(arg));\n` +
        `  console.log("bound " + JSON.stringify(bound));\n` +
        `});\n` +
        `if (${JSON.stringify(cut)}.includes(${JSON.stringify(name)})) test(${JSON.stringify(`${name} after the cut`)}, () => process.exit(0));\n`
    );
  }
  const result = spawnSync(process.execPath, [path.join(root, "scripts", "investigation-test-stage.mjs"), ...files], {
    cwd: dir,
    encoding: "utf8",
    timeout: FIXTURE_TIMEOUT_MS,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"))
  });
  const output = `${result.stdout}${result.stderr}`;
  assert.equal(result.error, undefined, `the stage did not finish within ${FIXTURE_TIMEOUT_MS} ms:\n${output}`);
  assert.equal(result.signal, null, `the stage was killed by ${result.signal}:\n${output}`);
  return { status: result.status, output };
}

test("the investigation stage passes when every named suite reports, under the lanes' bounds", async (t) => {
  const { status, output } = await runInvestigationStage(t);
  assert.equal(status, 0, output);
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  for (const name of ["one", "two", "three"]) assert.match(plain, new RegExp(`^✔ ${name} \\(`, "m"), name);
  assert.match(plain, /Investigation lane \(3 files\) passed/);
  assert.match(plain, new RegExp(TEST_BOUND_FLAGS.map((flag) => RegExp.escape(flag)).join('","')), "the suites ran without the lanes' bounds");
});

test("the investigation stage fails when one named suite is missing, though node --test exits 0", async (t) => {
  // What this guards against: a compile that stopped emitting one suite, or a tsconfig exclude.
  const { status, output } = await runInvestigationStage(t, { deleted: ["two"] });
  assert.notEqual(status, 0, output);
  assert.match(output, /Investigation lane \(3 files\) exited 0 but did not pass/);
  assert.match(output, /One of its files ended without the summary .*two\.test\.js/);
});

test("the investigation stage fails when a suite's results stop short, though its process exits 0", async (t) => {
  const { status, output } = await runInvestigationStage(t, { cut: ["two"] });
  assert.notEqual(status, 0, output);
  assert.match(output, /One of its files ended without the summary .*two\.test\.js/);
});

test("the investigation stage fails when a test fails", async (t) => {
  const { status, output } = await runInvestigationStage(t, { fail: ["three"] });
  assert.notEqual(status, 0, output);
  assert.match(output, /Investigation lane \(3 files\) failed with exit code 1/);
});

test("the investigation stage refuses to run with no suites named, rather than discover every test", async (t) => {
  const { status, output } = await runInvestigationStage(t, { leave: [] });
  assert.notEqual(status, 0, output);
  assert.match(output, /Usage: investigation-test-stage\.mjs/);
});

for (const [name, body] of [
  ["an empty describe", EMPTY_DESCRIBE],
  ["only a skipped test", ONLY_SKIPPED],
  ["only a todo test", ONLY_TODO],
  ["a real test beside a skipped one", `${REAL_TEST}${ONLY_SKIPPED}`],
  ["a real test beside a todo one", `${REAL_TEST}${ONLY_TODO}`],
  ["a real test beside a skipped describe", `${REAL_TEST}require("node:test").describe.skip("skipped suite", () => {});\n`]
]) {
  test(`the investigation stage fails a suite holding ${name}, though node --test exits 0`, async (t) => {
    const { status, output } = await runInvestigationStage(t, { bodies: { two: body } });
    assert.notEqual(status, 0, output);
    assert.match(output, /Investigation lane \(3 files\) exited 0 but did not pass/);
    assert.match(output, /These ran no real test, or skipped or left one todo, which this lane does not allow: .*two\.test\.js\./);
  });
}

test("the investigation stage fails a suite with no test in it at all, since it leaves no summary", async (t) => {
  const { status, output } = await runInvestigationStage(t, { bodies: { two: NO_TESTS_AT_ALL } });
  assert.notEqual(status, 0, output);
  assert.match(output, /One of its files ended without the summary .*two\.test\.js/);
});

test("the stage's rule on real tests reads each file's counts", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-lanes-real-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "summaries");
  const counts = (over) => ({ tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 1, ...over });
  const summaries = [
    ["real", counts({})],
    ["failing", counts({ passed: 0, failed: 1 })],
    ["empty", counts({ tests: 0, passed: 0 })],
    ["skip", counts({ passed: 0, skipped: 1 })],
    ["todo", counts({ passed: 0, todo: 1 })],
    ["mixed", counts({ tests: 2, skipped: 1 })]
  ];
  await writeFile(log, summaries.map(([name, count]) => `${JSON.stringify({ file: path.join(dir, `${name}.test.js`), counts: count })}\n`).join(""));
  const files = [...summaries.map(([name]) => `${name}.test.js`), "absent.test.js"];
  // A failing file has already failed its lane, and one with no summary is named by filesWithoutSummary.
  assert.deepEqual(filesWithoutRealTests(files, log, dir), ["empty.test.js", "skip.test.js", "todo.test.js", "mixed.test.js"]);
  assert.deepEqual(filesWithoutRealTests(files, log, dir, false), ["empty.test.js", "skip.test.js", "todo.test.js"]);
});

test("a signal to the investigation stage reaches node --test, and the stage exits by it", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "investigation-stage-signal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pids = path.join(dir, "pids");
  const compiled = path.join(".investigation-test-dist", "investigation", "test");
  await mkdir(path.join(dir, compiled), { recursive: true });
  await writeFile(
    path.join(dir, compiled, "hang.test.js"),
    `const { writeFileSync } = require("node:fs");\n` +
      `require("node:test")("hangs", async () => {\n` +
      `  writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ runner: process.ppid, file: process.pid }));\n` +
      `  await new Promise(() => {});\n` +
      `});\n`
  );
  const stage = spawn(process.execPath, [path.join(root, "scripts", "investigation-test-stage.mjs"), path.join(compiled, "hang.test.js")], {
    cwd: dir,
    stdio: "ignore",
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"))
  });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (condition, what) => {
    const deadline = Date.now() + FIXTURE_TIMEOUT_MS;
    while (!condition()) {
      assert.ok(Date.now() < deadline, what);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const exited = new Promise((resolve) => stage.on("close", (code, signal) => resolve({ code, signal })));
  let started = { runner: 0, file: 0 };
  t.after(() => {
    stage.kill("SIGKILL");
    for (const pid of [started.runner, started.file]) if (pid !== 0 && alive(pid)) process.kill(pid, "SIGKILL");
  });
  await until(() => existsSync(pids) && readFileSync(pids, "utf8").length > 0, "the suite never started");
  started = JSON.parse(readFileSync(pids, "utf8"));
  assert.ok(alive(started.runner));
  stage.kill("SIGTERM");
  assert.deepEqual(await exited, { code: 143, signal: null });
  await until(() => !alive(started.runner), "node --test outlived the stage");
});

// Hosted CI runs test:unit as legs on separate machines (scripts/unit-test-plan.mjs).
// The legs together must run exactly what test:unit runs: each step of it
// once, apart from the compile every leg needs first, and every lib test
// file once, in exactly one leg.
test("the legs of test:unit together run each of its steps once, apart from the compile every leg repeats", () => {
  const parts = testUnitParts(packageJson.scripts);
  const lanesAt = parts.findIndex((part) => part.startsWith(LANES_COMMAND));
  assert.ok(lanesAt > 0, "test:unit must compile, then run its lanes step");
  const compile = parts.slice(0, lanesAt);
  const tail = parts.slice(lanesAt + 1);
  assert.ok(compile.length > 0 && tail.length > 0);
  assert.equal(LEGS.length, SERIAL_SHARDS + 2);
  assert.equal(new Set(LEGS).size, LEGS.length);
  const ran = new Map(parts.map((part) => [part, 0]));
  const selectors = [];
  for (const leg of LEGS) {
    const steps = planLeg(leg, packageJson.scripts);
    assert.deepEqual(steps.slice(0, compile.length), compile, `${leg} must start with test:unit's compile`);
    for (const step of steps.slice(compile.length)) {
      if (step.startsWith(LANES_COMMAND)) {
        // The lanes step, with one selector put in front of its own arguments.
        const rest = step.slice(LANES_COMMAND.length);
        const selector = /^(--only parallel|--only serial --shard \d+\/\d+) /.exec(rest)?.[1];
        assert.ok(selector, `${leg} runs the lanes step with no selector: ${step}`);
        assert.equal(`${LANES_COMMAND}${rest.slice(selector.length + 1)}`, parts[lanesAt], `${leg} changed the lanes step`);
        selectors.push(`${leg}: ${selector}`);
      } else {
        assert.ok(ran.has(step), `${leg} runs a step test:unit does not: ${step}`);
        ran.set(step, ran.get(step) + 1);
      }
    }
  }
  for (const step of tail) assert.equal(ran.get(step), 1, `${step} must run in exactly one leg`);
  assert.deepEqual(planLeg("tail", packageJson.scripts).slice(compile.length), tail, "the tail runs every later step, in order");
  assert.deepEqual(selectors, [
    "parallel: --only parallel",
    ...Array.from({ length: SERIAL_SHARDS }, (_, index) => `serial-${index + 1}: --only serial --shard ${index + 1}/${SERIAL_SHARDS}`)
  ]);
  assert.throws(() => planLeg("serial-0", packageJson.scripts), /Usage: unit-test-plan\.mjs/);
  assert.throws(() => planLeg(`serial-${SERIAL_SHARDS + 1}`, packageJson.scripts), /Usage: unit-test-plan\.mjs/);
  assert.throws(() => planLeg("everything", packageJson.scripts), /Usage: unit-test-plan\.mjs/);
});

test("the serial shards together hold every serial-lane file once, and none is empty", () => {
  const lane = readSerialLane(root);
  const compiled = Object.keys(lane).map((name) => `.unit-test-dist/${name.replace(/\.ts$/, ".js")}`);
  assert.ok(compiled.length >= SERIAL_SHARDS, "the serial lane must have a file for every shard");
  const seen = new Map();
  for (let index = 1; index <= SERIAL_SHARDS; index += 1) {
    const shard = serialShardOf(lane, { index, count: SERIAL_SHARDS });
    assert.ok(shard.size > 0, `shard ${index}/${SERIAL_SHARDS} is empty`);
    for (const file of shard) {
      assert.ok(!seen.has(file), `${file} is in shards ${seen.get(file)} and ${index}`);
      seen.set(file, index);
    }
  }
  assert.deepEqual([...seen.keys()].sort(), [...compiled].sort());
  // The rule is a position modulo the count, so a name added later is placed
  // without any list to update.
  const grown = { ...lane, "lib/zz-added-later.test.ts": "fixture" };
  const placed = [];
  for (let index = 1; index <= SERIAL_SHARDS; index += 1) {
    if (serialShardOf(grown, { index, count: SERIAL_SHARDS }).has(".unit-test-dist/lib/zz-added-later.test.js")) placed.push(index);
  }
  assert.equal(placed.length, 1, `a new serial name must land in exactly one shard, not ${placed.length}`);
  // Positions follow the names' byte order, never the lane file's key order.
  const reversed = Object.fromEntries(Object.entries(lane).reverse());
  for (let index = 1; index <= SERIAL_SHARDS; index += 1) {
    assert.deepEqual(serialShardOf(reversed, { index, count: SERIAL_SHARDS }), serialShardOf(lane, { index, count: SERIAL_SHARDS }));
  }
  for (const bad of [{ index: 0, count: 4 }, { index: 5, count: 4 }, { index: 1, count: 0 }, { index: 1.5, count: 4 }]) {
    assert.throws(() => serialShardOf(lane, bad), /Refusing serial shard/);
  }
});

test("the lanes runner reads a selector only in front of --alongside, and refuses a malformed one", () => {
  const files = [".unit-test-dist/lib/a.test.js"];
  assert.deepEqual(parseLaneArguments(["--alongside", "npm run side", ...files]), { only: "all", alongsideScript: "side", files });
  assert.deepEqual(parseLaneArguments(["--only", "parallel", "--alongside", "npm run side", ...files]), {
    only: "parallel",
    alongsideScript: "side",
    files
  });
  assert.deepEqual(parseLaneArguments(["--only", "serial", "--shard", "2/4", "--alongside", "npm run side", ...files]), {
    only: "serial",
    shard: { index: 2, count: 4 },
    alongsideScript: "side",
    files
  });
  for (const bad of [
    ["--only", "serial", "--alongside", "npm run side", ...files],
    ["--only", "serial", "--shard", "5/4", "--alongside", "npm run side", ...files],
    ["--only", "serial", "--shard", "0/4", "--alongside", "npm run side", ...files],
    ["--only", "serial", "--shard", "1/4/2", "--alongside", "npm run side", ...files],
    ["--only", "tail", "--alongside", "npm run side", ...files],
    ["--shard", "1/4", "--alongside", "npm run side", ...files]
  ]) {
    assert.throws(() => parseLaneArguments(bad), /Usage: unit-test-lanes\.mjs/, bad.join(" "));
  }
});

test("the parallel selector runs the parallel lane and the alongside command, and no serial file", async (t) => {
  const { status, output, finished } = await runFixture(t, { laneArgs: ["--only", "parallel"] });
  assert.equal(status, 0, output);
  assert.deepEqual([...finished].sort(), ["p1", "p2", "p3", "side"]);
  assert.match(output, /and no serial file: its 2 run in their shards elsewhere/);
});

test("the parallel selector still fails on a dist/ rewrite and on a failing alongside command", async (t) => {
  const rewrite = await runFixture(t, { laneArgs: ["--only", "parallel"], writeDist: "p3" });
  assert.notEqual(rewrite.status, 0, rewrite.output);
  assert.match(rewrite.output, /changed dist\/ while other tests could read it: dist\/schema/);
  const side = await runFixture(t, { laneArgs: ["--only", "parallel"], fail: "side" });
  assert.notEqual(side.status, 0, side.output);
});

test("each serial shard runs only its own serial files, with no parallel file and no alongside command", async (t) => {
  const lane = { "lib/s1.test.ts": "fixture serial test", "lib/s2.test.ts": "fixture serial test" };
  const ranBy = [];
  for (const shard of ["1/2", "2/2"]) {
    const { status, output, finished } = await runFixture(t, { laneArgs: ["--only", "serial", "--shard", shard] });
    assert.equal(status, 0, output);
    assert.match(output, new RegExp(`Serial lib lane shard ${shard} \\(1 of 2 files\\) passed`));
    ranBy.push(...finished);
  }
  assert.deepEqual(ranBy, ["s1", "s2"], `the two shards must run s1 and s2 once each: ${ranBy.join(", ")}`);
  assert.deepEqual([...serialShardOf(lane, { index: 1, count: 2 })], [".unit-test-dist/lib/s1.test.js"]);
});

test("a serial shard fails on a failing file, on results that stop short, and when it holds no file", async (t) => {
  const failing = await runFixture(t, { laneArgs: ["--only", "serial", "--shard", "2/2"], fail: "s2" });
  assert.notEqual(failing.status, 0, failing.output);
  assert.ok(failing.finished.includes("s2"));
  const cut = await runFixture(t, { laneArgs: ["--only", "serial", "--shard", "1/2"], cut: ["s1"] });
  assert.notEqual(cut.status, 0, cut.output);
  assert.match(cut.output, /One of its files ended without the summary .*s1\.test\.js/);
  const empty = await runFixture(t, { laneArgs: ["--only", "serial", "--shard", "3/3"] });
  assert.notEqual(empty.status, 0, empty.output);
  assert.match(empty.output, /Serial lib lane shard 3\/3 \(0 of 2 files\) holds no file/);
  assert.deepEqual(empty.finished, [], "an empty shard must run nothing");
});

test("a test:unit leg runs its steps in order and stops at the first that fails, naming it", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unit-test-plan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "steps.log");
  const step = (name, code = 0) => `node -e "require('node:fs').appendFileSync('${log}', '${name}\\\\n'); process.exit(${code})"`;
  const scripts = {
    "test:unit": [step("compile"), `${LANES_COMMAND}--alongside 'npm run side' x.test.js`, step("tail-1"), step("tail-2", 7), step("tail-3")].join(" && ")
  };
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ private: true, scripts }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
  const run = (...args) => spawnSync(process.execPath, [path.join(root, "scripts", "unit-test-plan.mjs"), ...args], { cwd: dir, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS, env });
  const tail = run("tail");
  assert.equal(tail.error, undefined);
  assert.equal(tail.status, 1, `${tail.stdout}${tail.stderr}`);
  assert.deepEqual((await readFile(log, "utf8")).split("\n").filter(Boolean), ["compile", "tail-1", "tail-2"]);
  assert.match(tail.stderr, /test:unit leg tail: step 3 of 4 failed with exit code 7/);
  for (const args of [[], ["serial-9"], ["tail", "extra"]]) {
    const refused = run(...args);
    assert.notEqual(refused.status, 0, args.join(" "));
    assert.match(refused.stderr, /Usage: unit-test-plan\.mjs/, args.join(" "));
  }
});

test("CI's tests job, image-Node legs and attest each hold exactly the planner's legs, each once", () => {
  const ci = readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
  const jobText = (name) => {
    const start = ci.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `ci.yml has no ${name} job`);
    const next = ci.slice(start + 1).search(/\n  [\w-]+:\n/);
    return next < 0 ? ci.slice(start) : ci.slice(start, start + 1 + next);
  };
  for (const [name, run] of [
    ["tests", "        run: npm run test:unit:leg -- ${{ matrix.leg }}\n"],
    ["image-tests", '        run: docker run --rm --init "$SOURCE_IMAGE_ID" npm run test:unit:leg -- "$LEG"\n']
  ]) {
    const job = jobText(name);
    const legs = /\n {6}matrix:\n {8}leg: \[([^\]\n]*)\]\n/.exec(job)?.[1]?.split(",").map((leg) => leg.trim());
    assert.ok(legs && legs.length > 0, `${name} must list its legs in one matrix.leg line`);
    assert.deepEqual(legs, [...LEGS], `${name}'s legs must equal scripts/unit-test-plan.mjs's LEGS, in order`);
    assert.match(job, /\n {6}fail-fast: false\n/, `${name}: one failing leg must not cancel the others`);
    // Each leg runs the suite through the planner alone, so ci.yml restates nothing of test:unit.
    assert.equal(job.split(run).length - 1, 1, `${name} must run its leg exactly once, as ${run.trim()}`);
    assert.equal(job.split("npm run test:unit").length - 1, 1, `${name} names test:unit once`);
    for (const restated of [".unit-test-dist", "unit-test-lanes.mjs", "--only", "--shard"]) {
      assert.ok(!job.includes(restated), `${name} restates ${restated}`);
    }
  }
  // attest expects one verdict per leg and cannot read the planner, so it
  // names the legs itself; that list must be the planner's too.
  const attestLegs = /\n {10}EXPECTED_LEGS: ([^\n]+)\n/.exec(jobText("attest"))?.[1]?.split(" ");
  assert.ok(attestLegs && attestLegs.length > 0 && attestLegs.every((leg) => leg.length > 0), "attest must name the legs it expects");
  assert.deepEqual(attestLegs, [...LEGS], "attest's expected legs must equal scripts/unit-test-plan.mjs's LEGS, in order");
  assert.equal(ci.split("EXPECTED_LEGS:").length - 1, 1);
  // No other job runs a leg, and no matrix leg may become a required job.
  assert.equal(ci.split("npm run test:unit:leg").length - 1, 2);
  const required = JSON.parse(readFileSync(path.join(root, ".github", "required-ci-jobs.json"), "utf8")).jobs;
  for (const leg of ["Unit Tests", "Typecheck and Unit Tests", "Image-Node Unit Tests"]) {
    assert.ok(!required.some((name) => name.startsWith(leg)), `a matrix leg of ${leg} cannot be a required job`);
  }
});

// The Dockerfile's compiled stage, which only hosted CI builds, runs check
// without test:unit (CI runs that in its legs) and the HSTS test in its place.
test("check without test:unit runs every other part of check in order, and the HSTS test in test:unit's place", async (t) => {
  const { parts, compile } = checkWithoutUnit(packageJson.scripts);
  assert.deepEqual(parts, packageJson.scripts.check.split(" && "));
  assert.equal(parts.filter((part) => part === "npm run test:unit").length, 1);
  const unitParts = testUnitParts(packageJson.scripts);
  assert.ok(compile.length > 0);
  assert.deepEqual(compile, unitParts.slice(0, unitParts.findIndex((part) => part.startsWith(LANES_COMMAND))));
  assert.equal(HSTS_TEST, ".unit-test-dist/lib/scan-browser-hsts-preload.test.js");
  assert.ok(existsSync(path.join(root, "lib", "scan-browser-hsts-preload.test.ts")), "the HSTS test must exist");
  for (const check of ["npm run typecheck && npm run build", "npm run test:unit && npm run test:unit"]) {
    assert.throws(() => checkWithoutUnit({ ...packageJson.scripts, check }), /exactly once/, check);
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), "check-without-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "steps.log");
  const step = (name) => `node -e "require('node:fs').appendFileSync('${log}', '${name}\\n')"`;
  await mkdir(path.join(dir, ".unit-test-dist", "lib"), { recursive: true });
  const scripts = {
    check: [step("before"), "npm run test:unit", step("after")].join(" && "),
    "test:unit": [step("compile"), `${LANES_COMMAND}--alongside 'npm run side' x.test.js`, step("unit-tail")].join(" && ")
  };
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ private: true, scripts }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
  const run = async (hsts) => {
    await writeFile(path.join(dir, HSTS_TEST), hsts);
    await rm(log, { force: true });
    const result = spawnSync(process.execPath, [path.join(root, "scripts", "check-without-unit.mjs")], { cwd: dir, encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS, env });
    assert.equal(result.error, undefined);
    return { status: result.status, output: `${result.stdout}${result.stderr}`, steps: (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean) };
  };
  const passing = await run(`require("node:test")("hsts", () => require("node:fs").appendFileSync(${JSON.stringify(log)}, "hsts\\n"));\n`);
  assert.equal(passing.status, 0, passing.output);
  assert.deepEqual(passing.steps, ["before", "compile", "hsts", "after"]);
  const failing = await run(`require("node:test")("hsts", () => { require("node:fs").appendFileSync(${JSON.stringify(log)}, "hsts\\n"); throw new Error("list not applied"); });\n`);
  assert.notEqual(failing.status, 0, failing.output);
  assert.deepEqual(failing.steps, ["before", "compile", "hsts"], "nothing after a failed HSTS test may run");
  // A file with no real test leaves no summary, so the stage refuses it.
  const empty = await run("// nothing here\n");
  assert.notEqual(empty.status, 0, empty.output);
  assert.deepEqual(empty.steps, ["before", "compile"]);
});

test("each serial shard prints the files it runs, so a split run's logs name every serial file once", async (t) => {
  // Three serial files, so shard 1/2 holds two (p1 and s2) and run order shows.
  const lane = { "lib/p1.test.ts": "fixture serial test", "lib/s1.test.ts": "fixture serial test", "lib/s2.test.ts": "fixture serial test" };
  const printed = [];
  for (const shard of ["1/2", "2/2"]) {
    const { status, output, finished } = await runFixture(t, { serialLane: lane, laneArgs: ["--only", "serial", "--shard", shard] });
    assert.equal(status, 0, output);
    const files = shardFilesFromOutput(output);
    assert.ok(files.length > 0, `shard ${shard} printed no file`);
    assert.ok(files.every(([label]) => label === shard), `shard ${shard} printed another shard's label`);
    // Printed in run order: the order the files' tests reported in.
    assert.deepEqual(files.map(([, file]) => path.basename(file, ".test.js")), finished);
    printed.push(...files.map(([, file]) => file));
  }
  const expected = Object.keys(lane).map((name) => `.unit-test-dist/${name.replace(/\.ts$/, ".js")}`);
  assert.equal(new Set(printed).size, printed.length, `a serial file was printed twice: ${printed.join(", ")}`);
  assert.deepEqual([...printed].sort(), [...expected].sort());
  assert.deepEqual(printed, [".unit-test-dist/lib/p1.test.js", ".unit-test-dist/lib/s2.test.js", ".unit-test-dist/lib/s1.test.js"]);
  // The full run and the parallel phase print no shard line.
  for (const laneArgs of [[], ["--only", "parallel"]]) {
    const { status, output } = await runFixture(t, { laneArgs });
    assert.equal(status, 0, output);
    assert.deepEqual(shardFilesFromOutput(output), [], `"${laneArgs.join(" ")}" printed shard files`);
  }
  assert.deepEqual(shardFilesFromOutput("Serial shard file: 3/4 .unit-test-dist/lib/a.test.js\nother\nSerial shard file: 3/4 .unit-test-dist/lib/b.test.js\n"), [
    ["3/4", ".unit-test-dist/lib/a.test.js"],
    ["3/4", ".unit-test-dist/lib/b.test.js"]
  ]);
});

test("a file with only skipped tests stops both ordinary library lanes", async t => {
  for (const hollow of ["p1", "s2"]) {
    const { status, output } = await runFixture(t, { hollow });
    assert.equal(status, 1, output);
    assert.ok(output.split("\n").some(line => line.includes("ran no real test") && line.includes(hollow + ".test.js")), output);
  }
});

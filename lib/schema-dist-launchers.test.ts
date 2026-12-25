import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

/**
 * Every consumer of the dist/schema production artifact must be able to skip
 * its own compile when an orchestrator has already built it for the whole run.
 *
 * Running a series of checks against one schema build avoids compiling
 * the same inputs for each check.
 */
const SCHEMA_DIST_READY = "SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY";

test("no npm script compiles the schema artifact where an orchestrator cannot skip it", () => {
  const inline = Object.entries(packageJson.scripts).filter(
    ([, command]) => /tsc\s+-p\s+tsconfig\.schema\.json\s*&&/.test(command)
  );
  assert.deepEqual(
    inline.map(([name]) => name),
    [],
    "route these through a scripts/*.mjs launcher that honors the schema-dist flag"
  );
});

test("every schema-artifact launcher honors the orchestrator's build flag", () => {
  const launchers = [
    ...new Set(
      Object.values(packageJson.scripts)
        .map((command) => command.match(/^node (scripts\/[\w-]+\.mjs)/)?.[1])
        .filter((file): file is string => file !== undefined)
    )
  ]
    // Consumers RUN something out of dist/schema. scripts/build-schema.mjs
    // produces that artifact and must always compile, so it is not one.
    .filter((file) => {
      if (file === "scripts/build-schema.mjs") return false;
      const source = readFileSync(path.join(root, file), "utf8");
      return source.includes("tsconfig.schema.json") && /"dist", "schema"/.test(source);
    });

  assert.ok(launchers.length > 0, "the schema launchers could not be located");
  assert.ok(launchers.includes("scripts/run-schema-cli.mjs"));
  for (const file of launchers) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.match(
      source,
      new RegExp(`if \\(process\\.env\\.${SCHEMA_DIST_READY} !== "1"\\) \\{`),
      `${file} must skip its compile when the artifact is already built`
    );
  }
});

test("the shared schema launcher forwards arguments and refuses unknown targets", () => {
  // `npm run reports:remediate -- --check` is the fail-closed corpus gate; a
  // launcher that dropped the flag would silently REWRITE every report in CI.
  const launcher = path.join(root, "scripts", "run-schema-cli.mjs");
  const source = readFileSync(launcher, "utf8");
  assert.match(source, /\.\.\.forwarded/);

  for (const [name, command] of Object.entries(packageJson.scripts)) {
    const target = command.match(/^node scripts\/run-schema-cli\.mjs ([\w-]+)$/)?.[1];
    if (!target) continue;
    assert.match(source, new RegExp(`"${target}": \\[`), `${name} names a target the launcher does not define`);
  }

  const refused = spawnSync(process.execPath, [launcher, "../../etc/passwd"], { cwd: root, encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Unknown schema CLI/);
});

test("the release governance selection check reaches its verifier through the schema launcher", () => {
  // The verifier's canonical-JSON check loads dist/schema/lib/canonical-json.js
  // and falls back to any older tree, so `npm run
  // release:governance:verify-selection` must build it first. The flag skips
  // only the compile here; the target must still resolve to the verifier and
  // surface its own usage refusal and exit code. Sibling operator
  // commands reach the same lazy canonicalizers, so they build first too.
  for (const [name, target] of [
    ["ops:r2-lifecycle", "r2-lifecycle-readback"],
    ["release:governance:verify-selection", "release-governance-verify-selection"],
    ["release:attestation-scaffold", "release-attestation-scaffold"],
    ["runner:expected-environment", "runner-expected-environment"],
    ["staging:teardown-targets", "staging-teardown-targets"]
  ]) {
    assert.equal(packageJson.scripts[name], `node scripts/run-schema-cli.mjs ${target}`, name);
  }
  const refused = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "run-schema-cli.mjs"), "release-governance-verify-selection"],
    { cwd: root, encoding: "utf8", env: { ...process.env, [SCHEMA_DIST_READY]: "1" } }
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Usage: node scripts\/verify-release-governance-selection\.mjs/);
});

test("the schema launcher surfaces a target's own exit status, and exits 1 for a failed compile whatever status tsc gave", () => {
  // The toolchain canary's compare exits 2 for an inconclusive comparison,
  // which is neither a pass nor a failure, and an operator reads that status
  // through this launcher. tsc exits 2 as well, when it reports diagnostics
  // and still writes its output, so a launcher that surfaced the compile's
  // status would let a type error read as an inconclusive canary. The launcher
  // is run from a copy beside a stand-in compiler and a stand-in target, so
  // each status is the one the stand-in was told to give.
  const directory = mkdtempSync(path.join(tmpdir(), "sbl-schema-launcher-"));
  try {
    mkdirSync(path.join(directory, "scripts"));
    mkdirSync(path.join(directory, "node_modules", "typescript", "bin"), { recursive: true });
    for (const file of ["run-schema-cli.mjs", "measurement-freeze-retention-lib.mjs"]) {
      copyFileSync(path.join(root, "scripts", file), path.join(directory, "scripts", file));
    }
    writeFileSync(
      path.join(directory, "node_modules", "typescript", "bin", "tsc"),
      "console.log(`compiled: ${process.argv.slice(2).join(\" \")}`);\nprocess.exit(Number(process.env.STAND_IN_TSC_STATUS));\n"
    );
    writeFileSync(
      path.join(directory, "scripts", "toolchain-canary.mjs"),
      "console.log(`target ran: ${process.argv.slice(2).join(\" \")}`);\nprocess.exitCode = Number(process.env.STAND_IN_TARGET_STATUS);\n"
    );
    const launch = (distReady: string, tscStatus: number, targetStatus: number) =>
      spawnSync(process.execPath, [path.join(directory, "scripts", "run-schema-cli.mjs"), "toolchain-canary", "compare"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, [SCHEMA_DIST_READY]: distReady, STAND_IN_TSC_STATUS: String(tscStatus), STAND_IN_TARGET_STATUS: String(targetStatus) }
      });

    for (const tscStatus of [1, 2]) {
      const failedCompile = launch("", tscStatus, 0);
      assert.equal(failedCompile.status, 1, `tsc exit ${tscStatus}`);
      assert.equal(failedCompile.stdout, "compiled: -p tsconfig.schema.json\n", `tsc exit ${tscStatus}`);
    }
    for (const targetStatus of [0, 1, 2]) {
      const compiled = launch("", 0, targetStatus);
      assert.equal(compiled.status, targetStatus, `target exit ${targetStatus}`);
      assert.equal(compiled.stdout, "compiled: -p tsconfig.schema.json\ntarget ran: compare\n", `target exit ${targetStatus}`);
      // With the artifact already built the compile is skipped, so its status
      // cannot reach the caller at all.
      const skipped = launch("1", 2, targetStatus);
      assert.equal(skipped.status, targetStatus, `target exit ${targetStatus}, compile skipped`);
      assert.equal(skipped.stdout, "target ran: compare\n", `target exit ${targetStatus}, compile skipped`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  // The real launcher and the real command, on committed receipts whose
  // guardian repetitions spread beyond the tolerance within one build. They
  // are read with the replay command, on the committed panel they carry, so
  // this holds whichever panel is current.
  const inconclusive = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "run-schema-cli.mjs"),
      "toolchain-canary",
      "replay",
      "--baseline",
      path.join("docs", "toolchain-epoch-2026-10", "round-1-baseline-receipt.json"),
      "--candidate",
      path.join("docs", "toolchain-epoch-2026-10", "round-1-candidate-receipt.json")
    ],
    { cwd: root, encoding: "utf8", env: { ...process.env, [SCHEMA_DIST_READY]: "1" } }
  );
  assert.equal(inconclusive.status, 2, inconclusive.stderr);
  assert.match(inconclusive.stderr, /^REPLAY INCONCLUSIVE f9d6c46e744c60a3485eba3951f0b168b9170941 -> 34d6847b54d804c449bed160a53129ca2e1f16ef: not a pass\./m);
});

test("governance capture isolates credentials and refuses invalid inputs before resolving the CLI", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "sbl-governance-launch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of [".github", "scripts", "lib", "node_modules/typescript/bin"]) mkdirSync(path.join(dir, folder), { recursive: true });
  for (const name of [
    "run-schema-cli", "measurement-freeze-retention-lib", "capture-release-tag-governance",
    "release-tag-governance-receipt-lib", "operator-evidence-common", "verify-required-ci-jobs", "http-response"
  ]) {
    const file = `scripts/${name}.mjs`;
    copyFileSync(path.join(root, file), path.join(dir, file));
  }
  copyFileSync(path.join(root, "lib/strict-json.ts"), path.join(dir, "lib/strict-json.ts"));
  copyFileSync(path.join(root, ".github/required-ci-jobs.json"), path.join(dir, ".github/required-ci-jobs.json"));

  const sentinels = {
    GH_TOKEN: "fixture-maintainer", RELEASE_APP_JWT: "fixture-release", PROMOTION_APP_JWT: "fixture-promotion",
    GITHUB_TOKEN: "fixture-alias", GH_ENTERPRISE_TOKEN: "fixture-enterprise", GITHUB_ENTERPRISE_TOKEN: "fixture-enterprise-alias"
  };
  const record = `import { appendFileSync } from "node:fs";
    const present = ${JSON.stringify(Object.keys(sentinels))}.filter(name => name in process.env);
    appendFileSync("steps", JSON.stringify(present) + "\\n");`;
  writeFileSync(path.join(dir, "node_modules/typescript/bin/tsc"), record);
  const cli = path.join(dir, "fake-gh.mjs");
  writeFileSync(path.join(dir, "scripts/ensure-gh-attestation-verifier.mjs"), record + `\nconsole.log(${JSON.stringify(cli)});`);
  // Stop at the first metadata lookup. The synthetic response has no owner.
  writeFileSync(cli, `#!/usr/bin/env node\n${record}\nif (process.env.GH_TOKEN === "fixture-maintainer") console.log("{}");`, { mode: 0o700 });
  const args = ["--repository", "iAnonymous3000/site-behavior-lab", "--creation-ruleset-id", "1",
    ...["release", "promotion"].flatMap(name => [`--${name}-app-client-id`, name, `--${name}-app-integration-id`, "2", `--${name}-app-slug`, name])];
  function run(argv: string[], reason: RegExp, extra = {}) {
    writeFileSync(path.join(dir, "steps"), "");
    const result = spawnSync(process.execPath, ["scripts/run-schema-cli.mjs", "release-tag-governance-capture", ...argv],
      { cwd: dir, env: { PATH: process.env.PATH, ...sentinels, ...extra }, timeout: 15_000, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    for (const value of Object.values(sentinels)) assert.ok(!(result.stdout + result.stderr).includes(value));
    return readFileSync(path.join(dir, "steps"), "utf8").trim().split("\n").map(row => JSON.parse(row));
  }
  assert.deepEqual(run(args, /refusing to send/, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }), [[]]);
  assert.deepEqual(run([], /--repository is required/), [[]]);
  assert.deepEqual(run(args, /Requires a maintainer/, { RELEASE_APP_JWT: "" }), [[]]);
  assert.deepEqual(run(args, /repository owner identity is malformed/), [[], [], ["GH_TOKEN"]]);
});

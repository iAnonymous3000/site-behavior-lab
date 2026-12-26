import assert from "node:assert/strict";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { initFixtureRepo, runFixtureGit } from "./git-fixture";
import ts from "@typescript/typescript6";

const ROOT = process.cwd();
const SANDBOX = mkdtempSync(path.join(tmpdir(), "site-behavior-lab-container-deploy-"));
const FIXTURE_ROOT = path.join(SANDBOX, "checkout");
const SCRIPT = path.join(FIXTURE_ROOT, "scripts/deploy-container.mjs");
const MEASUREMENT_PROOF_SCRIPT = path.join(
  FIXTURE_ROOT,
  "scripts/measurement-candidate-build-proof.mjs"
);

after(() => rmSync(SANDBOX, { recursive: true, force: true }));
mkdirSync(path.dirname(SCRIPT), { recursive: true });
mkdirSync(path.join(FIXTURE_ROOT, "lib"));
copyFileSync(path.join(ROOT, "lib/strict-json.ts"), path.join(FIXTURE_ROOT, "lib/strict-json.ts"));
copyFileSync(path.join(ROOT, "scripts/deploy-container.mjs"), SCRIPT);
for (const file of [
  "published-container-lib.mjs", "production-ci-lib.mjs", "verify-required-ci-jobs.mjs", "staging-scanner-secrets.mjs"
]) {
  copyFileSync(path.join(ROOT, "scripts", file), path.join(FIXTURE_ROOT, "scripts", file));
}
copyFileSync(
  path.join(ROOT, "scripts/measurement-candidate-build-proof.mjs"),
  MEASUREMENT_PROOF_SCRIPT
);
for (const config of [
  "wrangler.container.jsonc",
  "wrangler.container.staging.jsonc",
  "wrangler.container.watch-staging.jsonc"
]) {
  copyFileSync(path.join(ROOT, config), path.join(FIXTURE_ROOT, config));
}
copyFileSync(path.join(FIXTURE_ROOT, "wrangler.container.staging.jsonc"), path.join(FIXTURE_ROOT, "other.jsonc"));
// Commit a fake client in the fixture so even the live deploy path stays offline.
const fakeWrangler = path.join(FIXTURE_ROOT, "node_modules/wrangler/bin/wrangler.js");
mkdirSync(path.dirname(fakeWrangler), { recursive: true });
symlinkSync(path.join(ROOT, "node_modules/@typescript"), path.join(FIXTURE_ROOT, "node_modules/@typescript"), "dir");
writeFileSync(fakeWrangler, `
const fs = require("node:fs");
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const option = (...names) => args[args.findIndex(arg => names.includes(arg)) + 1];
const config = option("-c", "--config");
fs.appendFileSync("../calls", JSON.stringify(args) + "\\n");
const source = fs.readFileSync(config, "utf8");
const secrets = JSON.parse(fs.readFileSync("../scanner.json", "utf8"));
const { failure, bindings } = JSON.parse(fs.readFileSync("../response.json", "utf8"));
assert.equal(JSON.parse(source).account_id, process.env.CLOUDFLARE_ACCOUNT_ID);
assert.equal(fs.readFileSync(option("--env-file"), "utf8"), "");
assert.equal(process.env.WRANGLER_CI_OVERRIDE_NAME, undefined);
assert.equal(process.env.CLOUDFLARE_API_BASE_URL, undefined);
assert.equal(process.env.STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN, undefined);
assert.equal(secrets.SITE_BEHAVIOR_LAB_R2_ENDPOINT, "https://" + process.env.CLOUDFLARE_ACCOUNT_ID + ".r2.cloudflarestorage.com");
for (const value of Object.values(secrets)) assert.ok(!source.includes(value));
if (failure.startsWith(args[0] + ":")) {
  const [, signal, target] = failure.split(":");
  process.kill(target === "self" ? process.pid : process.ppid, signal);
  if (target === "both") process.kill(process.pid, signal);
}
if (args[0] === failure) {
  console.error(secrets.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN);
  process.exit(1);
}
if (args[0] === "deploy") {
  assert.equal(fs.statSync(option("--secrets-file")).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(option("--secrets-file"), "utf8")), secrets);
} else {
  assert.deepEqual(args.slice(0, 2), ["secret", "list"]);
  assert.equal(option("--format"), "json");
  console.log(JSON.stringify(bindings));
}
`);
initFixtureRepo(FIXTURE_ROOT, {
  name: "Container deploy test",
  email: "container-deploy-test@sitebehavior.invalid"
});
runFixtureGit(FIXTURE_ROOT, ["add", "."]);
runFixtureGit(FIXTURE_ROOT, ["commit", "--quiet", "-m", "fixture"]);
const COMMIT = runFixtureGit(FIXTURE_ROOT, ["rev-parse", "HEAD"]).trim();

function run(args: string[], workersCommit = COMMIT) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: FIXTURE_ROOT,
    encoding: "utf8",
    env: {
      ...process.env, TMPDIR: SANDBOX, WORKERS_CI_COMMIT_SHA: workersCommit, WRANGLER_CI_OVERRIDE_NAME: "wrong-worker",
      CLOUDFLARE_API_TOKEN: "fixture-deployer", CLOUDFLARE_API_BASE_URL: "https://wrong.invalid",
      STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN: "fixture"
    }
  });
}

function generatedConfigs() {
  return readdirSync(FIXTURE_ROOT).filter((entry) =>
    /^wrangler\.container(?:\.[A-Za-z0-9._-]+)?\.generated\.\d+\.jsonc$/.test(entry)
  );
}

test("container deploy check preserves the production default", () => {
  const result = run(["--check"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `Container deploy config pins ${COMMIT}.`);
  assert.deepEqual(generatedConfigs(), []);
});

test("an empty Workers CI hint still pins the checked-out Git commit", () => {
  for (const hint of ["", "   "]) {
    const result = run(["--check"], hint);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `Container deploy config pins ${COMMIT}.`);
  }
});

test("container deploy check accepts a safe repo-root staging config", () => {
  const result = run(["--config", "wrangler.container.staging.jsonc", "--check"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`wrangler\\.container\\.staging\\.jsonc pins ${COMMIT}`));
  assert.deepEqual(generatedConfigs(), []);
});

const scanner = ["--config", "wrangler.container.staging.jsonc"];
const privateFile = path.join(SANDBOX, "scanner.json");
const secretArgs = ["--secrets-file", privateFile];
const secrets = {
  SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: "scan".repeat(10),
  SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY: Buffer.alloc(32, 7).toString("base64url"),
  SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN: "internal".repeat(5),
  SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN: "fault".repeat(8),
  SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://dea2502fea1fef952043925374196ae9.r2.cloudflarestorage.com",
  SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: "ab".repeat(16),
  SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY: "cd".repeat(32)
};
const bindings = Object.keys(secrets).reverse().map(name => ({ name, type: "secret_text" }));
const calls = path.join(SANDBOX, "calls");
writeFileSync(privateFile, JSON.stringify(secrets), { mode: 0o600 });

function runScanner(args: string[], success: boolean, response = { bindings, failure: "" }, diagnostic?: RegExp) {
  writeFileSync(calls, "", { mode: 0o600 });
  writeFileSync(path.join(SANDBOX, "response.json"), JSON.stringify(response));
  const result = run(args);
  const log = readFileSync(calls, "utf8");
  for (const value of Object.values(secrets)) {
    assert.ok(!(result.stdout + result.stderr + log).includes(value), "credential in output or arguments");
  }
  assert.equal(result.status === 0, success, result.stderr);
  if (diagnostic) assert.match(result.stderr, diagnostic);
  assert.deepEqual(generatedConfigs(), []);
  const commands = log.trim() ? log.trim().split("\n").map(line => JSON.parse(line) as string[]) : [];
  for (const command of commands) {
    if (command.includes("--secrets-file")) {
      const snapshot = command[command.indexOf("--secrets-file") + 1];
      assert.notEqual(snapshot, privateFile);
      assert.equal(existsSync(path.dirname(snapshot)), false, "private snapshot directory left behind");
    }
  }
  return commands;
}

test("only scanner staging accepts a secrets file and its check never contacts Wrangler", () => {
  assert.deepEqual(runScanner([...scanner, "--check", ...secretArgs], true), []);
  for (const args of [
    scanner, [...scanner, ...secretArgs, ...secretArgs], ["--check", ...secretArgs],
    ["--config", "other.jsonc", "--check", ...secretArgs],
    ["--config", "wrangler.container.watch-staging.jsonc", "--check", ...secretArgs]
  ]) assert.deepEqual(runScanner(args, false), []);
  const selected = path.join(FIXTURE_ROOT, scanner[1]);
  const original = readFileSync(selected);
  try {
    copyFileSync(path.join(FIXTURE_ROOT, "wrangler.container.jsonc"), selected);
    assert.deepEqual(runScanner([...scanner, "--check", ...secretArgs], false), []);
  } finally {
    writeFileSync(selected, original);
  }
});

test("scanner refuses unsafe files and ambiguous or invalid secrets before deployment", () => {
  const alias = path.join(SANDBOX, "alias.json");
  symlinkSync(privateFile, alias);
  const invalid = (file: string) => assert.deepEqual(runScanner([...scanner, "--check", "--secrets-file", file], false), []);
  invalid(alias);
  invalid(path.relative(FIXTURE_ROOT, privateFile));
  chmodSync(privateFile, 0o644);
  invalid(privateFile);
  chmodSync(privateFile, 0o600);
  const inside = path.join(FIXTURE_ROOT, "private.json");
  copyFileSync(privateFile, inside);
  try {
    invalid(inside);
    for (const data of [
      JSON.stringify({ ...secrets, EXTRA: "unexpected" }),
      JSON.stringify({ ...secrets, SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: undefined }),
      JSON.stringify({ ...secrets, SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://wrong.invalid" }),
      JSON.stringify({ ...secrets, SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY: "not-base64url" }),
      JSON.stringify({ ...secrets, SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: secrets.SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN }),
      JSON.stringify({ ...secrets, SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: "x".repeat(31) }),
      '{"SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN":"ignored",' + JSON.stringify(secrets).slice(1)
    ]) {
      writeFileSync(privateFile, data);
      invalid(privateFile);
    }
  } finally {
    rmSync(inside);
    writeFileSync(privateFile, JSON.stringify(secrets));
  }
});

test("interrupting deployment or readback removes the private copy and reports a safe diagnostic", () => {
  const args = [...scanner, ...secretArgs];
  for (const command of ["deploy", "secret"]) {
    const count = command === "deploy" ? 1 : 2;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const failure = command + ":" + signal + ":both";
      assert.equal(runScanner(args, false, { bindings, failure }, new RegExp(signal)).length, count);
    }
    for (const target of ["self", "parent"]) {
      const failure = command + ":SIGTERM:" + target;
      assert.equal(runScanner(args, false, { bindings, failure }, /SIGTERM/).length, count);
    }
    assert.equal(runScanner(args, false, { bindings, failure: command }, /exit 1/).length, count);
  }
});

test("scanner deploys with all seven secrets and reads back the same generated configuration", () => {
  const args = [...scanner, ...secretArgs];
  const commands = runScanner(args, true);
  assert.deepEqual(commands.map(command => command[0]), ["deploy", "secret"]);
  const configs = commands.map(command => command.find(arg => arg.endsWith(".jsonc")));
  assert.match(configs[0] ?? "", /wrangler\.container\.generated\.\d+\.jsonc$/);
  assert.equal(configs[1], configs[0]);
  assert.equal(runScanner(args, false, { bindings, failure: "deploy" }).length, 1);
  assert.equal(runScanner(args, false, { bindings, failure: "secret" }).length, 2);
  for (const bad of [
    bindings.slice(1), [...bindings, bindings[0]], [...bindings, { name: "EXTRA", type: "secret_text" }],
    [{ ...bindings[0], type: "plain_text" }, ...bindings.slice(1)]
  ]) assert.equal(runScanner(args, false, { bindings: bad, failure: "" }).length, 2);
});

test("container deploy check accepts the isolated watch-staging config", () => {
  const result = run(["--config", "wrangler.container.watch-staging.jsonc", "--check"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`wrangler\\.container\\.watch-staging\\.jsonc pins ${COMMIT}`));
  assert.deepEqual(generatedConfigs(), []);
});

test("the production config closes the same second ingress both staging configs close", () => {
  // workers_dev and preview_urls are two separate switches and preview_urls
  // defaults to enabled, so pinning only workers_dev still leaves every
  // deployed version answering on a preview alias outside the zone, where the
  // WAF rules and zone analytics the single-hostname comment relies on do not
  // apply. Both staging configs already pinned both; production, the surface
  // that actually serves the public, was the one this was never asserted for.
  const configPath = path.join(ROOT, "wrangler.container.jsonc");
  const source = readFileSync(configPath, "utf8");
  const parsed = ts.parseConfigFileTextToJson(configPath, source);

  assert.equal(parsed.error, undefined);
  const config = parsed.config;
  assert.equal(config.name, "site-behavior-lab-scanner");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});

test("Worker diagnostics do not enable container output or automatic invocation logs", () => {
  for (const suffix of ["", ".staging", ".watch-staging"]) {
    const file = path.join(ROOT, "wrangler.container" + suffix + ".jsonc");
    const { config, error } = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
    assert.equal(error, undefined);
    assert.equal(config.observability.logs.enabled, true);
    assert.equal(config.observability.logs.invocation_logs, false);
    assert.equal(config.observability.redact_query_string, true);
    assert.deepEqual(config.containers.map((c: { observability: unknown }) => c.observability),
      [{ logs: { enabled: false } }]);
  }
});

test("staging config is isolated, gated, and pinned to its exact coordinator origin", () => {
  const configPath = path.join(ROOT, "wrangler.container.staging.jsonc");
  const source = readFileSync(configPath, "utf8");
  const parsed = ts.parseConfigFileTextToJson(configPath, source);

  assert.equal(parsed.error, undefined);
  const config = parsed.config;
  assert.equal(config.name, "site-behavior-lab-scanner-staging");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.route, undefined);
  assert.deepEqual(config.routes, [
    {
      pattern: "scan-staging.sitebehavior.org/*",
      zone_name: "sitebehavior.org"
    }
  ]);
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN, "https://sitebehavior.org");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS, "0");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_DEPLOYMENT_ENVIRONMENT, "staging");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULTS, "1");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS, "1");
  assert.equal(
    config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL,
    "https://scan-staging.sitebehavior.org"
  );
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_R2_BUCKET, "site-behavior-lab-reports-staging");
  assert.equal(config.containers[0].name, "site-behavior-lab-scanner-staging-container");
  assert.equal(config.containers[0].class_name, "ScannerContainer");
  assert.equal(config.containers[0].max_instances, 1);
  assert.deepEqual(config.durable_objects.bindings, [{ name: "SCANNER", class_name: "ScannerContainer" }]);
  assert.equal(source.split("__SITE_BEHAVIOR_LAB_BUILD_COMMIT__").length - 1, 1);
  assert.equal(
    source.split("__SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF__").length - 1,
    1
  );
  const requiredSecrets = [
    "SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN",
    "SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY",
    "SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN",
    "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN",
    "SITE_BEHAVIOR_LAB_R2_ENDPOINT",
    "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID",
    "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY"
  ];
  assert.deepEqual(config.secrets.required, requiredSecrets);
  for (const secret of requiredSecrets) {
    assert.equal(Object.hasOwn(config.vars, secret), false, `${secret} must remain an operator-set secret`);
  }

  const packageJson = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(
    packageJson.scripts["cf:container:staging:deploy"],
    "node scripts/deploy-container.mjs --config wrangler.container.staging.jsonc"
  );
  assert.equal(
    packageJson.scripts["cf:container:staging:verify"],
    "node scripts/deploy-container.mjs --check --config wrangler.container.staging.jsonc"
  );
});

test("watch staging is open behind Turnstile, separately authorized, and isolated from production", () => {
  const configPath = path.join(ROOT, "wrangler.container.watch-staging.jsonc");
  const source = readFileSync(configPath, "utf8");
  const parsed = ts.parseConfigFileTextToJson(configPath, source);

  assert.equal(parsed.error, undefined);
  const config = parsed.config;
  assert.equal(config.name, "site-behavior-lab-watch-staging");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, [
    {
      pattern: "scan-watch-staging.sitebehavior.org",
      custom_domain: true,
      previews_enabled: false
    }
  ]);
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS, "1");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS, "1");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES, "1");
  assert.equal(config.vars.SITE_BEHAVIOR_LAB_CONTAINER_SHARDING, "0");
  assert.equal(
    config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL,
    "https://scan-watch-staging.sitebehavior.org"
  );
  assert.equal(
    config.vars.SITE_BEHAVIOR_LAB_R2_BUCKET,
    "site-behavior-lab-reports-watch-staging"
  );
  assert.equal(config.containers[0].name, "site-behavior-lab-watch-staging-container");
  assert.equal(config.containers[0].max_instances, 1);
  assert.equal(source.split("__SITE_BEHAVIOR_LAB_BUILD_COMMIT__").length - 1, 1);
  assert.equal(
    source.split("__SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF__").length - 1,
    1
  );
  const requiredSecrets = [
    "TURNSTILE_SECRET_KEY",
    "SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY",
    "SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN",
    "SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_KEY",
    "SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES_ACCESS_TOKEN",
    "SITE_BEHAVIOR_LAB_R2_ENDPOINT",
    "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID",
    "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY"
  ];
  assert.deepEqual(config.secrets.required, requiredSecrets);
  assert.equal(Object.hasOwn(config.vars, "SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN"), false);
  assert.equal(Object.hasOwn(config.vars, "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULTS"), false);
  for (const secret of requiredSecrets) {
    assert.equal(Object.hasOwn(config.vars, secret), false, `${secret} must remain an operator-set secret`);
  }

  const packageJson = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(
    packageJson.scripts["cf:container:watch-staging:deploy"],
    "node scripts/deploy-container.mjs --config wrangler.container.watch-staging.jsonc"
  );
  assert.equal(
    packageJson.scripts["cf:container:watch-staging:verify"],
    "node scripts/deploy-container.mjs --check --config wrangler.container.watch-staging.jsonc"
  );
});

test("container deploy rejects config paths and unknown arguments", () => {
  const escaped = run(["--check", "--config", "../wrangler.container.jsonc"]);
  assert.notEqual(escaped.status, 0);
  assert.match(escaped.stderr, /safe \.jsonc filename located directly in the repository root/);

  const unknown = run(["--check", "--dry-run"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown argument: --dry-run/);
  assert.deepEqual(generatedConfigs(), []);
});

test("container deployment refuses untracked inputs and a CI revision different from HEAD", () => {
  const untracked = path.join(FIXTURE_ROOT, "unexpected-input.txt");
  writeFileSync(calls, "");
  writeFileSync(untracked, "fixture");
  try {
    const dirty = run([...scanner, ...secretArgs]);
    assert.notEqual(dirty.status, 0);
    assert.match(dirty.stderr, /requires a clean Git worktree/);
  } finally {
    rmSync(untracked);
  }
  const other = (COMMIT.startsWith("0") ? "1" : "0") + COMMIT.slice(1);
  const mismatch = run([...scanner, "--check", ...secretArgs], other);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /WORKERS_CI_COMMIT_SHA does not match the checked-out Git HEAD/);
  assert.equal(readFileSync(calls, "utf8"), "");
  assert.deepEqual(generatedConfigs(), []);
});

test("container deployment retains the candidate proof placeholder", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.match(source, /measurement-candidate-build-proof\.mjs/);
  assert.match(source, /MEASUREMENT_PROOF_PLACEHOLDER/);
});

test("container images exclude transient configs, local secrets, and Rust build output", () => {
  const dockerignore = readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  const gitignore = readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(dockerignore, /^wrangler\.container\.generated\.\*\.jsonc$/m);
  const patterns = dockerignore.split(/\r?\n/);
  for (const file of [".env", ".env.*", ".dev.vars", ".dev.vars.*", "*.pem", "*.key", "*.crt", "*.p12", "*.har", "*.trace.zip", "*.log"]) {
    assert.ok(patterns.includes("**/" + file), `exclude nested ${file}`);
  }
  for (const file of [".env", ".dev.vars"]) {
    assert.ok(patterns.indexOf("!" + file + ".example") > patterns.indexOf("**/" + file + ".*"));
  }
  assert.ok(patterns.indexOf("!calibration/*/label-sealing-public-key.pem") > patterns.indexOf("**/*.pem"));
  assert.match(dockerignore, /^tools\/adblock-wasm\/target$/m);
  assert.match(dockerignore, /^tools\/trust-kernel\/target$/m);
  assert.match(gitignore, /^\.dev\.vars$/m);
  assert.match(gitignore, /^\.dev\.vars\.\*$/m);
});

test("local reports and the default scan outputs stay out of Git and Docker", () => {
  const git = readFileSync(path.join(ROOT, ".gitignore"), "utf8").split(/\r?\n/);
  const docker = readFileSync(path.join(ROOT, ".dockerignore"), "utf8").split(/\r?\n/);
  assert.ok(git.includes(".sbl-v3-data/"));
  assert.ok(docker.includes(".sbl-v3-data"));
  const action = readFileSync(path.join(ROOT, "action.yml"), "utf8");
  for (const input of ["report-output", "sarif-output"]) {
    const block = action.split(`\n  ${input}:\n`)[1]?.split(/\n  \S/)[0];
    const file = block?.match(/^    default: "([^"]+)"$/m)?.[1];
    assert.ok(file, input);
    assert.ok(git.includes(`/${file}`), file);
    assert.ok(docker.includes(file), file);
  }
});

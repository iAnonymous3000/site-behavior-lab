import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { initFixtureRepo, runFixtureGit } from "./git-fixture";
import ts from "@typescript/typescript6";

const ROOT = process.cwd();
const FIXTURE_ROOT = mkdtempSync(path.join(tmpdir(), "site-behavior-lab-container-deploy-"));
const SCRIPT = path.join(FIXTURE_ROOT, "scripts/deploy-container.mjs");
const MEASUREMENT_PROOF_SCRIPT = path.join(
  FIXTURE_ROOT,
  "scripts/measurement-candidate-build-proof.mjs"
);

after(() => rmSync(FIXTURE_ROOT, { recursive: true, force: true }));
mkdirSync(path.dirname(SCRIPT), { recursive: true });
copyFileSync(path.join(ROOT, "scripts/deploy-container.mjs"), SCRIPT);
copyFileSync(path.join(ROOT, "scripts/published-container-lib.mjs"), path.join(FIXTURE_ROOT, "scripts/published-container-lib.mjs"));
for (const file of ["production-ci-lib.mjs", "verify-required-ci-jobs.mjs"]) {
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
initFixtureRepo(FIXTURE_ROOT, {
  name: "Container deploy test",
  email: "container-deploy-test@sitebehavior.invalid"
});
runFixtureGit(FIXTURE_ROOT, ["add", "."]);
runFixtureGit(FIXTURE_ROOT, ["commit", "--quiet", "-m", "fixture"]);
const COMMIT = runFixtureGit(FIXTURE_ROOT, ["rev-parse", "HEAD"]).trim();

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: FIXTURE_ROOT,
    encoding: "utf8",
    env: { ...process.env, WORKERS_CI_COMMIT_SHA: COMMIT }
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

test("container deploy check accepts a safe repo-root staging config", () => {
  const result = run(["--config", "wrangler.container.staging.jsonc", "--check"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`wrangler\\.container\\.staging\\.jsonc pins ${COMMIT}`));
  assert.deepEqual(generatedConfigs(), []);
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
  assert.equal(config.observability.logs.enabled, true);
  assert.equal(config.observability.logs.invocation_logs, false);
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

test("local container deployment rejects dirty provenance while CI pins an explicit commit", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.match(source, /git", \["status", "--porcelain", "--untracked-files=all"\]/);
  assert.match(source, /Container deployment provenance requires a clean Git worktree/);
  assert.match(source, /workersCommit !== localCommit/);
  assert.match(source, /resolveBuildCommit\(\{ requireClean: !check \}\)/);
  assert.match(source, /measurement-candidate-build-proof\.mjs/);
  assert.match(source, /MEASUREMENT_PROOF_PLACEHOLDER/);
});

test("container images exclude transient configs, local secrets, and Rust build output", () => {
  const dockerignore = readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  const gitignore = readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(dockerignore, /^wrangler\.container\.generated\.\*\.jsonc$/m);
  assert.match(dockerignore, /^\.dev\.vars$/m);
  assert.match(dockerignore, /^\.dev\.vars\.\*$/m);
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

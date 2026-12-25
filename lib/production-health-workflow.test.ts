import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";
import { gitFixtureEnv, initFixtureRepo, removeFixtureTree, runFixtureGit } from "./git-fixture";
import { requireIndex, sliceBetween, sliceToNext } from "./source-markers";
import { storedReportV3Digest } from "./v3/redaction";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { makeTestPdfV3 } from "./v3-test-pdf";
import {
  PRODUCTION_SYNTHETIC_TARGET,
  PRODUCTION_SYNTHETIC_TARGETS,
  isProductionSyntheticMonitorToken,
  isProductionSyntheticScanPayload
} from "./production-synthetic";

const root = process.cwd();

/**
 * The fixed harmless synthetic body that `scripts/smoke-production-v3-synthetic.mjs`
 * submits to `POST /api/v3/scan`, matching the Worker's synthetic allowlist.
 */
function productionSyntheticPayload(url: string): Record<string, unknown> {
  return {
    url,
    device: "desktop",
    gpcEnabled: true,
    compareGpc: false,
    compareShields: false,
    compareConsent: false,
    consentMode: "observe"
  };
}
const WORKFLOW = ".github/workflows/production-health.yml";
const WORKER = "cloudflare/container-worker.ts";
const workflow = readFileSync(path.join(root, ".github", "workflows", "production-health.yml"), "utf8");
const containerConfig = readFileSync(path.join(root, "wrangler.container.jsonc"), "utf8");
const containerWorker = readFileSync(path.join(root, "cloudflare", "container-worker.ts"), "utf8");
const synthetic = readFileSync(path.join(root, "scripts", "smoke-production-v3-synthetic.mjs"), "utf8");

test("production health accepts only reviewed scanner-egress configurations", () => {
  assert.match(
    workflow,
    /\["configured", "aliased"\]\.includes\(health\?\.checks\?\.scannerEgress\)/
  );
  assert.doesNotMatch(
    workflow,
    /health\?\.checks\?\.scannerEgress === "configured"/
  );
});

test("production health derives the durable-jobs expectation from the checked-out production config", () => {
  assert.match(workflow, /with:\n\s+ref: production/);
  assert.match(
    workflow,
    /uses: actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce[\s\S]*?node-version: 26\.15\.1/
  );
  assert.match(workflow, /test "\$\(node --version\)" = "v26\.15\.1"/);
  assert.match(workflow, /test "\$\(npm --version\)" = "11\.21\.3"/);
  assert.match(
    workflow,
    /PRODUCTION_CONFIG_FILE: \$\{\{ github\.workspace \}\}\/wrangler\.container\.jsonc/
  );
  assert.equal(
    workflow.includes(
      'source.matchAll(/"SITE_BEHAVIOR_LAB_DURABLE_JOBS"\\s*:\\s*"([^\"]*)"/g)'
    ),
    true
  );
  assert.match(workflow, /EXPECTED_DURABLE_JOBS=\$\{matches\[0\]\[1\]\}/);

  const declarations = [
    ...containerConfig.matchAll(/"SITE_BEHAVIOR_LAB_DURABLE_JOBS"\s*:\s*"([^"]*)"/g)
  ];
  assert.equal(declarations.length, 1);
  assert.match(declarations[0][1], /^[01]$/);
});

test("production health derives the encrypted-watch expectation from the reviewed production config", () => {
  assert.equal(
    workflow.includes(
      'source.matchAll(/"SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES"\\s*:\\s*"([^\"]*)"/g)'
    ),
    true
  );
  assert.match(workflow, /EXPECTED_ENCRYPTED_WATCHES=\$\{watchMatches\[0\]\[1\]\}/);

  const declarations = [
    ...containerConfig.matchAll(/"SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES"\s*:\s*"([^"]*)"/g)
  ];
  assert.equal(declarations.length, 1);
  assert.match(declarations[0][1], /^[01]$/);
});

test("production health derives the exact container-sharding topology from the reviewed config", () => {
  assert.equal(
    workflow.includes(
      'source.matchAll(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"\\s*:\\s*"([^\"]*)"/g)'
    ),
    true
  );
  assert.equal(
    workflow.includes(
      'source.matchAll(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARD_COUNT"\\s*:\\s*"([^\"]*)"/g)'
    ),
    true
  );
  assert.match(workflow, /EXPECTED_CONTAINER_SHARDING=\$\{shardingFlag\}/);
  assert.match(workflow, /EXPECTED_CONTAINER_SHARD_COUNT=\$\{shardCountWire\}/);
  assert.match(workflow, /shardingFlag === "1" && \(matches\[0\]\[1\] !== "1" \|\| shardCount < 2\)/);

  const flagDeclarations = [
    ...containerConfig.matchAll(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"\s*:\s*"([^"]*)"/g)
  ];
  const countDeclarations = [
    ...containerConfig.matchAll(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARD_COUNT"\s*:\s*"([^"]*)"/g)
  ];
  assert.equal(flagDeclarations.length, 1);
  assert.match(flagDeclarations[0][1], /^[01]$/);
  assert.equal(countDeclarations.length, 1);
  assert.match(countDeclarations[0][1], /^[1-3]$/);
});

/**
 * Run the workflow's OWN config controller, the way the release validator
 * tests run theirs. Asserting that the invariant's text appears in the YAML
 * cannot tell a gate that always passes from one that never does, and it
 * cannot tell whether the committed config actually satisfies it.
 */
function runProductionConfigController(config: string): { status: number; stderr: string; env: string } {
  const block = workflow.match(/node <<'NODE'\n([\s\S]*?)\n *NODE\n/);
  if (!block) throw new Error("the production-health config controller could not be located");
  const controller = block[1]
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  const configFile = path.join(mkdtempSync(path.join(tmpdir(), "production-config-")), "wrangler.container.jsonc");
  const envFile = path.join(path.dirname(configFile), "github-env");
  try {
    writeFileSync(configFile, config);
    writeFileSync(envFile, "");
    const run = spawnSyncBounded(process.execPath, ["--input-type=commonjs", "-e", controller], {
      encoding: "utf8",
      env: { ...process.env, PRODUCTION_CONFIG_FILE: configFile, GITHUB_ENV: envFile }
    });
    return { status: run.status ?? -1, stderr: run.stderr, env: readFileSync(envFile, "utf8") };
  } finally {
    removeFixtureTree(path.dirname(configFile));
  }
}

test("the committed production config satisfies the monitor's own activation invariants", () => {
  // Sharding without durable jobs passes every CI job and then hard-fails the
  // hourly monitor with "Invalid production config", where it also folds into
  // the durable readiness check and takes durable jobs down with it. An
  // ordering violation belongs in a red build, not in production.
  const accepted = runProductionConfigController(containerConfig);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.env, /EXPECTED_DURABLE_JOBS=[01]\n/);
  assert.match(accepted.env, /EXPECTED_CONTAINER_SHARDING=[01]\n/);

  const shardWithoutDurable = containerConfig
    .replace(/"SITE_BEHAVIOR_LAB_DURABLE_JOBS"(\s*:\s*)"[01]"/, '"SITE_BEHAVIOR_LAB_DURABLE_JOBS"$1"0"')
    .replace(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"(\s*:\s*)"[01]"/, '"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"$1"1"');
  assert.notEqual(shardWithoutDurable, containerConfig, "the sharding fixture must actually differ");
  const refused = runProductionConfigController(shardWithoutDurable);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Invalid production container-sharding expectation/);

  const oneShard = containerConfig
    .replace(/"SITE_BEHAVIOR_LAB_DURABLE_JOBS"(\s*:\s*)"[01]"/, '"SITE_BEHAVIOR_LAB_DURABLE_JOBS"$1"1"')
    .replace(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"(\s*:\s*)"[01]"/, '"SITE_BEHAVIOR_LAB_CONTAINER_SHARDING"$1"1"')
    .replace(/"SITE_BEHAVIOR_LAB_CONTAINER_SHARD_COUNT"(\s*:\s*)"[1-3]"/, '"SITE_BEHAVIOR_LAB_CONTAINER_SHARD_COUNT"$1"1"');
  assert.equal(runProductionConfigController(oneShard).status, 1);
});

test("production health requires the exact durable-jobs posture for both reviewed flag states", () => {
  const enabledStart = requireIndex(workflow, 'if (expectedDurableJobs === "1") {', WORKFLOW);
  const disabledStart = requireIndex(workflow, '} else if (expectedDurableJobs === "0") {', WORKFLOW, enabledStart);
  const postureEnd = requireIndex(workflow, 'assertPosture(schema?.$id', WORKFLOW, disabledStart);

  const enabledBranch = workflow.slice(enabledStart, disabledStart);
  assert.match(enabledBranch, /durableJobs\?\.requested === true/);
  assert.match(enabledBranch, /durableJobs\?\.enabled === true/);
  assert.match(enabledBranch, /durableJobs\?\.readiness === "ready"/);
  assert.match(enabledBranch, /durableJobs\?\.coordinatorOrigin === "https:\/\/scan\.sitebehavior\.org"/);

  const disabledBranch = workflow.slice(disabledStart, postureEnd);
  assert.match(disabledBranch, /durableJobs\?\.requested === false/);
  assert.match(disabledBranch, /durableJobs\?\.enabled === false/);
  assert.match(disabledBranch, /durableJobs\?\.readiness === "disabled"/);

  const unconditionalPosture = sliceBetween(
    workflow,
    'assertPosture(health?.checks?.v2ShadowEmission',
    'if (expectedDurableJobs === "1") {',
    WORKFLOW
  );
  assert.match(unconditionalPosture, /durableJobs\?\.faultInjection === undefined/);
});

test("production health requires exact encrypted-watch readiness and capability posture", () => {
  const enabledStart = requireIndex(workflow, 'if (expectedEncryptedWatches === "1") {', WORKFLOW);
  const disabledStart = requireIndex(workflow, '} else if (expectedEncryptedWatches === "0") {', WORKFLOW, enabledStart);
  const postureEnd = requireIndex(workflow, 'assertPosture(schema?.$id', WORKFLOW, disabledStart);

  const enabledBranch = workflow.slice(enabledStart, disabledStart);
  assert.match(enabledBranch, /encryptedWatches\?\.requested === true/);
  assert.match(enabledBranch, /encryptedWatches\?\.enabled === true/);
  assert.match(enabledBranch, /encryptedWatches\?\.readiness === "ready"/);
  assert.match(enabledBranch, /encryptedWatches\?\.creationAuthorization === "public"/);
  assert.match(enabledBranch, /scheduledRescans === true/);

  const disabledBranch = workflow.slice(disabledStart, postureEnd);
  assert.match(disabledBranch, /encryptedWatches\?\.requested === false/);
  assert.match(disabledBranch, /encryptedWatches\?\.enabled === false/);
  assert.match(disabledBranch, /encryptedWatches\?\.readiness === "disabled"/);
  assert.match(disabledBranch, /scheduledRescans === false/);
});

test("production health requires the exact effective container-sharding topology", () => {
  const enabledStart = requireIndex(workflow, 'if (expectedContainerSharding === "1") {', WORKFLOW);
  const disabledStart = requireIndex(workflow, '} else if (expectedContainerSharding === "0") {', WORKFLOW, enabledStart);
  const postureEnd = requireIndex(workflow, 'if (expectedEncryptedWatches === "1") {', WORKFLOW, disabledStart);

  const enabledBranch = workflow.slice(enabledStart, disabledStart);
  assert.match(enabledBranch, /expectedDurableJobs === "1"/);
  assert.match(enabledBranch, /containerSharding\?\.requested === true/);
  assert.match(enabledBranch, /containerSharding\?\.enabled === true/);
  assert.match(enabledBranch, /containerSharding\?\.readiness === "ready"/);
  assert.match(enabledBranch, /containerSharding\?\.shardCount === expectedContainerShardCount/);

  const disabledBranch = workflow.slice(disabledStart, postureEnd);
  assert.match(disabledBranch, /containerSharding\?\.requested === false/);
  assert.match(disabledBranch, /containerSharding\?\.enabled === false/);
  assert.match(disabledBranch, /containerSharding\?\.readiness === "disabled"/);
  assert.match(disabledBranch, /containerSharding\?\.shardCount === 1/);
});

test("production health supports independent dispatch and reconciles failures into a canonical issue", () => {
  assert.match(workflow, /- cron: "7 \* \* \* \*"/);
  assert.match(workflow, /- cron: "22,37,52 \* \* \* \*"/);
  assert.match(workflow, /repository_dispatch:[\s\S]*?- production-health/);
  assert.match(workflow, /issues: write/);
  assert.match(workflow, /site-behavior-lab:production-health/);
  assert.match(workflow, /MANAGED_ISSUE_LABEL: site-behavior-lab-production-health/);
  assert.match(workflow, /issue\.user\?\.login === "github-actions\[bot\]"/);
  assert.match(workflow, /issue\.user\?\.type === "Bot"/);
  assert.match(workflow, /labels\.includes\(managedLabel\)/);
  assert.match(workflow, /issue\.title === process\.env\.ISSUE_TITLE/);
  assert.match(workflow, /issue_needs_label/);
  assert.match(workflow, /--add-label "\$MANAGED_ISSUE_LABEL"/);
  assert.match(workflow, /gh api --silent --method POST "repos\/\$\{GITHUB_REPOSITORY\}\/labels"/);
  assert.match(workflow, /gh issue create[^\n]*--label "\$MANAGED_ISSUE_LABEL"/);
  assert.match(workflow, /gh issue create/);
  assert.match(workflow, /gh issue reopen/);
  assert.match(workflow, /gh issue close/);
  assert.match(workflow, /- name: Preserve production-health failure[\s\S]*?exit 1/);
});

test("backup checks require main and cannot supply deployment evidence", () => {
  const input = sliceBetween(workflow, "      backup:\n", "  repository_dispatch:", WORKFLOW);
  assert.match(input, /required: false\s+type: choice\s+default: none\s+options: \[none, posture, deep\]/);
  const guard = sliceBetween(workflow, "- name: Mark hourly deep-health sample", "- name: Resolve expected production revision", WORKFLOW);
  assert.match(guard, /if: github.event_name == 'schedule' && github.event.schedule == '7 \* \* \* \*'/);
  assert.match(guard, /id: backup_dispatch\s+if: github.event_name == 'workflow_dispatch' && inputs.backup != '' && inputs.backup != 'none'/);
  assert.match(guard, /BACKUP: \$\{\{ inputs.backup \}\}\s+REQUESTED_SHA: \$\{\{ inputs.expected_sha \}\}\s+DEPLOY_RUN: \$\{\{ inputs.deploy_run \}\}/);
  const shell = workflowStepShell("Validate backup dispatch");
  for (const [backup, ref, sha, deploy, expected] of [
    ["posture", "refs/heads/main", "", "", 0],
    ["deep", "refs/heads/main", "", "", 0],
    ["other", "refs/heads/main", "", "", 1],
    ["posture", "refs/heads/production", "", "", 1],
    ["deep", "refs/tags/main", "", "", 1],
    ["posture", "refs/heads/main", "a".repeat(40), "", 1],
    ["deep", "refs/heads/main", "", "123", 1]
  ] as const) {
    const result = spawnSyncBounded("bash", ["--noprofile", "--norc", "-c", shell], {
      encoding: "utf8", env: { BACKUP: backup, GITHUB_REF: ref, REQUESTED_SHA: sha, DEPLOY_RUN: deploy }
    });
    assert.equal(result.status, expected, `${backup} on ${ref} with ${sha}/${deploy}: ${result.stderr}`);
  }
  const marker = sliceBetween(workflow, "- name: Confirm production deployment", "- name: Wait for exact scanner", WORKFLOW);
  assert.match(marker, /\(inputs.backup == '' \|\| inputs.backup == 'none'\) && inputs.deploy_run != '' && inputs.expected_sha == github.sha/);
  assert.match(workflow, /if: always\(\) && steps.backup_dispatch.outcome != 'failure'/);
});

test("backup checks keep distinct titles and only deep backups request both privileged probes", () => {
  const names = sliceBetween(workflow, "run-name: >-", "\non:", WORKFLOW).replace(/\s+/g, " ");
  for (const mode of ["posture", "deep"]) {
    assert.ok(names.includes(`github.event_name == 'workflow_dispatch' && inputs.backup == '${mode}' && 'production-health/backup-${mode}-v1'`));
  }
  assert.ok(names.includes("github.event_name == 'schedule' && github.event.schedule == '7 * * * *' && 'production-health/deep-hourly-v1'"));
  assert.ok(names.includes("github.event_name == 'schedule' && 'production-health/shallow-quarter-hour-v1'"));
  assert.ok(names.includes("|| 'production-health/manual-or-dispatch-v1' }}"));
  for (const id of ["synthetic_monitor", "r2_delete_canary"]) {
    const gate = sliceToNext(workflow, `id: ${id}\n`, "        env:", WORKFLOW).trim().replace(/\s+/g, " ");
    assert.equal(gate, `id: ${id} if: >- steps.rollout.outputs.pending != 'true' && ` +
      (id === "r2_delete_canary" ? "steps.synthetic_probe.outputs.deferred != 'true' && " : "") +
      "((github.event_name == 'workflow_dispatch' && inputs.backup != 'posture') || " +
      "github.event.schedule == '7 * * * *' || github.event.client_payload.synthetic == true)");
  }
});

test("the production synthetic loads from a checkout without installed packages", () => {
  // The workflow does no npm install. Deny all package resolution before
  // reaching the ordinary missing-configuration guard. No network is used.
  const run = spawnSyncBounded(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks, isBuiltin } from "node:module";
    registerHooks({
      resolve(specifier, context, next) {
        if (!isBuiltin(specifier) && !specifier.startsWith(".") && !specifier.startsWith("file:")) {
          throw new Error("Production health requires a package: " + specifier);
        }
        return next(specifier, context);
      }
    });
    await import("./scripts/smoke-production-v3-synthetic.mjs");
  `], { cwd: root, env: {}, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /FAIL Set SCAN_BASE_URL to the deployed scanner origin/, run.stderr);
});

test("the activated production synthetic proves v3 scan execution plus remote report readback", () => {
  assert.match(workflow, /secrets\.PRODUCTION_SYNTHETIC_MONITOR_TOKEN/);
  assert.match(workflow, /vars\.PRODUCTION_SYNTHETIC_MONITOR_REQUIRED/);
  assert.match(workflow, /npm run test:smoke:production-v3-synthetic/);
  assert.doesNotMatch(workflow, /npm run test:smoke:production-synthetic\b/);
  assert.match(synthetic, /OPTIONS \/api\/v3\/scan/);
  assert.match(synthetic, /POST/);
  assert.match(synthetic, /\/api\/v3\/scan/);
  assert.match(synthetic, /function assertFreshV3ReportContract/);
  assert.match(synthetic, /report\.schemaVersion !== 3/);
  assert.match(synthetic, /class TargetScanFailure extends Error/);
  assert.match(synthetic, /import \{ PRODUCTION_SYNTHETIC_TARGETS \} from "\.\.\/lib\/production-synthetic\.ts"/);
  assert.match(synthetic, /failed on every candidate target/);
  assert.match(synthetic, /scannedAtMs < submissionStartedAt - clockSkewMs/);
  assert.match(synthetic, /scannedAtMs > Date\.now\(\) \+ clockSkewMs/);
  assert.match(synthetic, /readSaved\(`\/api\/v3\/reports\/\$\{reportId\}`/);
  assert.match(synthetic, /readSaved\(`\/v3\/reports\/\$\{reportId\}`/);
  assert.match(synthetic, /readSaved\(`\/api\/v3\/reports\/\$\{reportId\}\/pdf`/);
  assert.doesNotMatch(synthetic, /(?:label:|fail\()[^\n]*\$\{reportId\}/);
  assert.match(synthetic, /assertReportPdfV3\(pdfBytes, readback\)/);
  assert.match(synthetic, /isDeepStrictEqual\(readback, body\.report\)/);
  assert.match(synthetic, /redirect: "manual"/);
  assert.match(synthetic, /withHttpOperationDeadline\(/);
  assert.match(synthetic, /PRODUCTION_SYNTHETIC_REQUEST_TIMEOUT_MS/);
  assert.match(synthetic, /PRODUCTION_V3_SYNTHETIC_SCAN_TIMEOUT_MS/);
  assert.match(workflow, /timeout-minutes: 20/);

  assert.match(containerWorker, /SITE_BEHAVIOR_LAB_SYNTHETIC_MONITOR_TOKEN/);
  assert.match(containerWorker, /constantTimeEqual\(suppliedMonitorToken, expectedMonitorToken\)/);
  assert.match(containerWorker, /isProductionSyntheticMonitorToken\(expectedMonitorToken\)/);
  assert.match(containerWorker, /isProductionSyntheticScanPayload\(payload\)/);
  const centralForwarder = sliceBetween(containerWorker, "function forwardToContainer(", "function frontDoorOrigin(", WORKER);
  assert.match(centralForwarder, /headers\.delete\(SYNTHETIC_MONITOR_TOKEN_HEADER\)/);

  const exactPayload = productionSyntheticPayload(PRODUCTION_SYNTHETIC_TARGET);
  assert.deepEqual(Object.keys(exactPayload).sort(), [
    "compareConsent",
    "compareGpc",
    "compareShields",
    "consentMode",
    "device",
    "gpcEnabled",
    "url"
  ]);
  assert.equal(isProductionSyntheticScanPayload(exactPayload), true);
  assert.equal(PRODUCTION_SYNTHETIC_TARGETS[0], PRODUCTION_SYNTHETIC_TARGET);
  assert.equal(PRODUCTION_SYNTHETIC_TARGETS.length >= 2, true);
  for (const url of PRODUCTION_SYNTHETIC_TARGETS) {
    assert.equal(isProductionSyntheticScanPayload(productionSyntheticPayload(url)), true);
  }
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, url: "https://example.com/" }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, url: "https://www.w3.org/" }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, compareShields: true }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, compareGpc: true }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, compareConsent: true }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, device: "mobile" }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, gpcEnabled: false }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, consentMode: "accept-all" }), false);
  assert.equal(isProductionSyntheticScanPayload({ ...exactPayload, turnstileToken: "t" }), false);
  for (const key of Object.keys(exactPayload)) {
    const missing = { ...exactPayload };
    delete (missing as Record<string, unknown>)[key];
    assert.equal(isProductionSyntheticScanPayload(missing), false, `dropping ${key} must not pass`);
  }
  assert.equal(isProductionSyntheticMonitorToken("x".repeat(31)), false);
  assert.equal(isProductionSyntheticMonitorToken("x".repeat(32)), true);
});

test("production health keeps the public ingress preflight separate from the operator bypass", () => {
  assert.match(workflow, /https:\/\/scan\.sitebehavior\.org\/api\/health\/public-ingress/);
  assert.match(workflow, /publicIngress\?\.scope === "public-ingress-preflight"/);
  assert.match(workflow, /turnstile\?\.configuration === "verified"/);
  assert.match(workflow, /turnstile\?\.challengeSolved === false/);
  assert.match(workflow, /quota\?\.readiness === "ready"/);
  assert.match(workflow, /quota\?\.consumed === false/);
  assert.match(workflow, /monitorBypassUsed === false/);
  assert.match(workflow, /scanSubmitted === false/);

  assert.match(containerWorker, /decodedPathname === "\/api\/health\/public-ingress"/);
  const preflight = sliceBetween(
    containerWorker,
    "async function publicIngressPreflightResponse(",
    "/** Overlay the front Worker's gate decision",
    WORKER
  );
  assert.match(preflight, /scope: "public"/);
  assert.match(preflight, /\.publicIngressStatus\(/);
  assert.match(preflight, /consumed: false/);
  assert.match(preflight, /monitorBypassUsed: false/);
  assert.match(preflight, /scanSubmitted: false/);
  assert.doesNotMatch(preflight, /SYNTHETIC_MONITOR_TOKEN_HEADER|SITE_BEHAVIOR_LAB_SYNTHETIC_MONITOR_TOKEN/);
  assert.doesNotMatch(preflight, /chargePublicScanRateLimit/);
  // The Turnstile probe is read through the settled-answer cache
  // (lib/turnstile-probe-cache.ts, tested there), never a pending promise
  // shared across requests.
  assert.match(preflight, /await turnstileConfigurationProbes\.get\(/, "the preflight must read the settled-answer cache");
  assert.match(containerWorker, /const turnstileConfigurationProbes = createTurnstileProbeCache\(/);
  assert.doesNotMatch(containerWorker, /turnstileConfigurationProbeCache|result: Promise<"verified"/, "no module-level pending probe may remain");
});

test("production health only closes its canonical issue when it re-ran every lane the issue is waiting on", () => {
  // Three of the four hourly schedules never execute the synthetic or the R2
  // canary. Without lane scoping, one of those shallow runs retracts a deep
  // alarm fifteen minutes after it was raised and reports a recovery nothing
  // measured. Issue #13 accumulated twelve open/close comments this way.
  assert.match(workflow, /id: synthetic_run/);
  assert.match(workflow, /id: r2_delete_canary_run/);
  assert.match(workflow, /SYNTHETIC_OUTCOME: \$\{\{ steps\.synthetic_run\.outcome \}\}/);
  assert.match(workflow, /SYNTHETIC_DEFERRED: \$\{\{ steps\.synthetic_probe\.outputs\.deferred \}\}/);
  assert.match(workflow, /steps\.synthetic_probe\.outcome != 'success' \|\| steps\.synthetic_probe\.outputs\.deferred != 'true'/);
  assert.match(workflow, /"\$VERIFIED_COMMIT" == "\$EXPECTED_PRODUCTION_SHA"/);
  assert.match(workflow, /R2_DELETE_CANARY_OUTCOME: \$\{\{ steps\.r2_delete_canary_run\.outcome \}\}/);
  assert.match(workflow, /POSTURE_OUTCOME: \$\{\{ steps\.posture\.outcome \}\}/);
  // The activation steps' own outcomes feed the lanes too: the issue replay
  // below executes the lane logic, and these pins hold its inputs to the steps.
  assert.match(workflow, /SYNTHETIC_ACTIVATION_OUTCOME: \$\{\{ steps\.synthetic_monitor\.outcome \}\}/);
  assert.match(workflow, /R2_DELETE_CANARY_ACTIVATION_OUTCOME: \$\{\{ steps\.r2_delete_canary\.outcome \}\}/);
  assert.match(workflow, /echo "coverage=\$\{coverage\}" >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /COVERAGE_MARKER_PREFIX: "<!-- site-behavior-lab:production-health-required-lanes: "/);
  assert.match(workflow, /covers_required_lanes\(\)/);
  assert.match(workflow, /if covers_required_lanes "\$issue_required_lanes" "\$HEALTH_COVERAGE"; then/);
  assert.match(workflow, /Production health issue kept open/);
  // A failing shallow run must not shrink an open issue's requirement set.
  assert.match(workflow, /required_lanes=\$\(printf/);
  // `grep -v` exits 1 when every lane filters out, which under `set -euo
  // pipefail` killed the step before it could file the issue. Absorbing that
  // status is what keeps a coverage-less failure reportable at all.
  assert.match(workflow, /\{ grep -v -e '\^\$' -e '\^none\$' \|\| true; \}/);
  assert.match(workflow, /\$\{required_lanes:-none\}/);
});

test("production health treats an in-flight rollout as pending, not as a production failure", () => {
  // A promoted commit takes minutes of Cloudflare build time. Failing the
  // monitor during that window files a public incident for an ordinary
  // deploy, which is what happened on every promotion in the 2026-07-24 wave.
  assert.match(workflow, /id: rollout/);
  assert.match(workflow, /fetch-depth: 0/);
  // Pages and the scanner are independent builds and cross over one at a time,
  // so a staggered rollout must be tolerated; each side is checked for
  // ancestry separately rather than requiring the two to agree.
  assert.match(workflow, /git merge-base --is-ancestor "\$scanner" HEAD/);
  assert.match(workflow, /git merge-base --is-ancestor "\$pages" HEAD/);
  assert.match(workflow, /\[\[ -n "\$scanner" && -n "\$pages" \]\]/);
  assert.match(workflow, /\(\( age_minutes >= 0 && age_minutes < ROLLOUT_BUDGET_MINUTES \)\)/);
  assert.match(workflow, /ROLLOUT_BUDGET_MINUTES: \$\{\{ vars\.PRODUCTION_ROLLOUT_BUDGET_MINUTES \|\| '45' \}\}/);
  // Holds and reruns can move CI completion to either side of the actual push.
  assert.doesNotMatch(workflow, /actions\/workflows\/ci\.yml\/runs/);
  assert.match(workflow, /promoted_at=\$\(git log -1 --format=%ct HEAD\)/);
  // A surface older than the pin also waits from the first promotion past its
  // own revision, read from the push-event deploy runs' created_at.
  assert.match(workflow, /actions\/workflows\/deploy-pages\.yml\/runs\?branch=production&event=push&per_page=100/);
  assert.match(workflow, /::notice title=Rollout clock fallback::/);
  assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(workflow, /^\s{2}actions: read$/m);
  assert.match(workflow, /Production rollout in progress/);
  // Past the budget, or on an unknown revision, it is still a hard failure.
  assert.match(workflow, /::error title=Production rollout stale::/);
  // Contract assertions describe the promoted revision, so they must not be
  // evaluated against the one still being replaced.
  const deferred = workflow.match(/if: steps\.rollout\.outputs\.pending != 'true'/g) ?? [];
  assert.equal(deferred.length >= 3, true);
});

/**
 * PATH stand-ins for everything the rollout step reaches outside git: the two
 * live receipts, the promotion-record lookup and the
 * 15-second waits. jq is one
 * too, because the Docker build stage that also runs this suite installs none.
 * Each refuses any call the step does not make. The comma lists are split
 * without a here-string, which bash 5 feeds through a pipe.
 */
const ROLLOUT_SHIMS: Readonly<Record<string, string>> = {
  curl: [
    'url="${!#}"',
    'if [[ "$url" == "$HEALTH_URL" ]]; then kind=scanner; list="$SHIM_SCANNER"',
    'elif [[ "$url" == "$PAGES_DEPLOYMENT_URL?"* ]]; then kind=pages; list="$SHIM_PAGES"',
    'else echo "unexpected curl $*" >&2; exit 2; fi',
    'count=$(( $(cat "$SHIM_STATE/$kind.count" 2>/dev/null || echo 0) + 1 ))',
    'echo "$count" > "$SHIM_STATE/$kind.count"',
    "values=(${list//,/ })",
    "index=$(( count < ${#values[@]} ? count - 1 : ${#values[@]} - 1 ))",
    'if [[ "${values[$index]}" == - ]]; then echo "curl: (22) The requested URL returned error: 503" >&2; exit 22; fi',
    `printf '{"deployment":"%s"}\\n' "\${values[$index]}"`
  ].join("\n"),
  jq: [
    `[[ "$#" == 3 && "$1" == -r && "$2" == '.deployment // empty' ]] || { echo "unexpected jq $*" >&2; exit 2; }`,
    `sed -n 's/^{"deployment":"\\([^"]*\\)"}$/\\1/p' "$3"`
  ].join("\n"),
  // Return the unfiltered payload so the workflow itself verifies each run.
  gh: [
    '[[ "${SHIM_GH_FAIL:-}" != 1 ]] || { echo "gh: the API did not answer" >&2; exit 1; }',
    'records="repos/${GITHUB_REPOSITORY}/actions/workflows/deploy-pages.yml/runs?branch=production&event=push&per_page=100"',
    '[[ "$#" == 2 && "$1" == api && "$2" == "$records" ]] || { echo "unexpected gh $*" >&2; exit 2; }',
    'cat "$SHIM_STATE/promotions.json"'
  ].join("\n"),
  sleep: "exit 0"
};

type RolloutCase = {
  name: string;
  /** Live revision per poll, by commit label; the last repeats. "-" is an unreachable endpoint. */
  scanner: string;
  pages: string;
  /** Default age in minutes of the pinned revision's push. */
  age: number;
  /**
   * The push-event deploy-pages records, newest first: minutes since each was
   * created, and since a rerun last updated it. The default is A promoted
   * `age` minutes ago, Z 30 minutes before that, and B one minute ago when
   * production holds B.
   */
  promotions?: ReadonlyArray<{ label: string; created: number; updated?: number; overrides?: Record<string, unknown> }>;
  /** Every gh call fails, so both clocks fall back to committer dates. */
  apiDown?: boolean;
  /** A line the step must print, for the cases that pin its wording. */
  prints?: RegExp;
  /** A line the step must write to the step summary. */
  summarizes?: RegExp;
  /** The checkout already holds B, A's child on main, and G, A's child off it (else both landed after it). */
  bKnown?: boolean;
  /** Where origin's production branch points while the step polls. */
  production?: "A" | "B" | "F";
  expected: { status: 0 | 1; pending: "true" | "false"; title: string | null };
};

/** A record the checkout does not hold: promoted after it was cloned. */
const UNKNOWN_PROMOTION = "0123456789abcdef0123456789abcdef01234567";

/**
 * A throwaway origin and two checkouts of its production branch, both pinned
 * at A, whose parent is Y, whose parent is Z: one cloned before B landed on
 * main and one after. F is a fork from Z that production never held. Z, Y and
 * A carry fixed committer dates (3 hours, 2 hours and 1 hour ago), the only
 * clock left when the API does not answer. Built once; each case runs in its
 * own copy of a checkout, which still fetches from this origin.
 */
function rolloutFixture(dir: string) {
  const origin = path.join(dir, "origin");
  const shims = path.join(dir, "bin");
  for (const directory of [origin, shims]) mkdirSync(directory);
  initFixtureRepo(origin);
  let commits = 0;
  const now = Math.floor(Date.now() / 1000);
  const commit = (label: string, minutesAgo?: number): string => {
    commits += 1;
    writeFileSync(path.join(origin, "revision.txt"), `${label} ${commits}\n`);
    runFixtureGit(origin, ["add", "revision.txt"]);
    const when = minutesAgo === undefined ? undefined : `@${now - minutesAgo * 60} +0000`;
    runFixtureGit(origin, ["commit", "-q", "-m", label], when ? { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } : {});
    return runFixtureGit(origin, ["rev-parse", "HEAD"]).trim();
  };
  const shas: Record<string, string> = {};
  shas.Z = commit("Z", 180);
  shas.Y = commit("Y", 120);
  shas.A = commit("A", 60);
  runFixtureGit(origin, ["branch", "production", shas.A]);
  runFixtureGit(origin, ["checkout", "-q", "-b", "fork", shas.Z]);
  shas.F = commit("F");
  runFixtureGit(origin, ["checkout", "-q", "main"]);
  const checkouts = { withoutB: path.join(dir, "checkout-without-b"), withB: path.join(dir, "checkout-with-b") };
  runFixtureGit(dir, ["clone", "-q", "--no-local", "--branch", "production", origin, checkouts.withoutB]);
  shas.B = commit("B");
  // G descends from the pin but sits off B's line: promoted by nothing.
  runFixtureGit(origin, ["checkout", "-q", "-b", "side", shas.A]);
  shas.G = commit("G");
  runFixtureGit(origin, ["checkout", "-q", "main"]);
  runFixtureGit(dir, ["clone", "-q", "--no-local", "--branch", "production", origin, checkouts.withB]);
  for (const [name, body] of Object.entries(ROLLOUT_SHIMS)) {
    writeFileSync(path.join(shims, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
    chmodSync(path.join(shims, name), 0o755);
  }
  return { dir, origin, shims, shas, checkouts };
}

/**
 * Run the rollout step's own shell, the way release-evidence.test.ts runs
 * release.yml's: real git and bash in a checkout of the fixture origin, every
 * other command a shim. A text match cannot tell an ancestry gate that passes
 * from one that never does.
 */
function runRolloutStep(
  step: string,
  fixture: ReturnType<typeof rolloutFixture>,
  rolloutCase: RolloutCase,
  index: number
): { status: number | null; pending: string | undefined; titles: string[]; fetchedProduction: string; output: string; summary: string } {
  const { shas } = fixture;
  const runner = path.join(fixture.dir, `case-${index}`);
  const state = path.join(fixture.dir, `case-${index}-state`);
  cpSync(rolloutCase.bKnown ? fixture.checkouts.withB : fixture.checkouts.withoutB, runner, { recursive: true });
  mkdirSync(state);
  runFixtureGit(fixture.origin, ["branch", "-f", "production", shas[rolloutCase.production ?? "A"]]);
  const output = path.join(state, "github-output");
  writeFileSync(output, "");
  const revisions = (labels: string) => labels.split(",").map((label) => shas[label] ?? label).join(",");
  const now = Math.floor(Date.now() / 1000);
  const promotions =
    rolloutCase.promotions ??
    [
      ...(rolloutCase.production === "B" ? [{ label: "B", created: 1 }] : []),
      { label: "A", created: rolloutCase.age },
      { label: "Z", created: rolloutCase.age + 30 }
    ];
  const at = (minutes: number) => new Date((now - minutes * 60) * 1000).toISOString().replace(".000Z", "Z");
  const repository = { full_name: "fixture/site-behavior-lab" };
  const runs = promotions.map(({ label, created, updated, overrides }) => ({
    repository, head_repository: repository, head_branch: "production", event: "push",
    path: ".github/workflows/deploy-pages.yml",
    head_sha: label === "unknown" ? UNKNOWN_PROMOTION : shas[label],
    created_at: at(created), updated_at: at(updated ?? created), run_started_at: at(updated ?? created),
    ...overrides
  }));
  writeFileSync(path.join(state, "promotions.json"), JSON.stringify({ workflow_runs: runs }));
  const run = spawnSyncBounded("bash", ["--noprofile", "--norc", "-e", "-c", step], {
    cwd: runner,
    encoding: "utf8",
    env: gitFixtureEnv({
      PATH: `${fixture.shims}:${process.env.PATH ?? ""}`,
      SHIM_STATE: state,
      SHIM_SCANNER: revisions(rolloutCase.scanner),
      SHIM_PAGES: revisions(rolloutCase.pages),
      SHIM_GH_FAIL: rolloutCase.apiDown ? "1" : "",
      EXPECTED_PRODUCTION_SHA: shas.A,
      HEALTH_URL: "https://scan.sitebehavior.org/api/health",
      PAGES_DEPLOYMENT_URL: "https://sitebehavior.org/deployment.json",
      ROLLOUT_BUDGET_MINUTES: "45",
      GH_TOKEN: "fixture",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: path.join(state, "step-summary"),
      RUNNER_TEMP: state,
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_REPOSITORY: repository.full_name
    })
  });
  return {
    status: run.status,
    pending: [...readFileSync(output, "utf8").matchAll(/^pending=(\w+)$/gm)].at(-1)?.[1],
    titles: [...`${run.stdout}${run.stderr}`.matchAll(/^::(?:warning|error) title=([^:]+)::/gm)].map((match) => match[1]),
    fetchedProduction: runFixtureGit(runner, ["rev-parse", "refs/remotes/origin/production"]).trim(),
    output: `${run.stdout}${run.stderr}`,
    summary: readFileSync(path.join(state, "step-summary"), { encoding: "utf8", flag: "a+" })
  };
}

test("production health defers to a production revision that advanced during its probe, and to nothing else", () => {
  // A promotion that lands after this run pinned production deploys Pages in
  // one to two minutes, inside the six polls. Its revision is newer than the
  // pin, so it is not an ancestor, and the step used to call it stale: the run
  // failed and reopened the canonical issue for an ordinary deploy.
  const stepStart = requireIndex(workflow, "- name: Wait for exact scanner and Pages revisions", WORKFLOW);
  const stepEnd = requireIndex(workflow, "- name: Fetch live Pages report contract", WORKFLOW, stepStart);
  const run = requireIndex(workflow, "run: |\n", WORKFLOW, stepStart);
  assert.ok(run < stepEnd, "the rollout step must carry a literal shell block");
  const step = workflow
    .slice(run + "run: |\n".length, stepEnd)
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  assert.ok(step.startsWith("set -euo pipefail\n"), "the extracted block must be the whole step");
  assert.match(step, /::error title=Production rollout stale::/);

  const pending = { status: 0, pending: "true" } as const;
  const advanced = { ...pending, title: "Production advanced during the probe" };
  const stale = { status: 1, pending: "false", title: "Production rollout stale" } as const;
  const cases: RolloutCase[] = [
    { name: "both serve the pin", scanner: "A", pages: "A", age: 3, expected: { status: 0, pending: "false", title: null } },
    { name: "an earlier revision in budget", scanner: "Z", pages: "A", age: 3, expected: { ...pending, title: "Production rollout in progress" } },
    { name: "an earlier revision past budget", scanner: "Z", pages: "A", age: 60, expected: stale },
    { name: "a fork the pin never contained", scanner: "F", pages: "A", age: 3, expected: stale },
    { name: "an unreachable scanner", scanner: "-", pages: "A", age: 3, expected: stale },
    { name: "Pages reaches the advance at the last poll", scanner: "Z", pages: "A,A,A,A,A,B", age: 3, bKnown: true, production: "B", expected: advanced },
    { name: "the advance was never fetched by the checkout", scanner: "Z", pages: "A,A,A,A,A,B", age: 3, production: "B", expected: advanced },
    { name: "the pin and the advance", scanner: "A", pages: "Z,Z,Z,Z,Z,B", age: 3, bKnown: true, production: "B", expected: advanced },
    { name: "both serve the advance", scanner: "B", pages: "B", age: 3, production: "B", expected: advanced },
    { name: "a descendant production never held", scanner: "Z", pages: "B", age: 3, bKnown: true, expected: stale },
    { name: "Pages on a fork while production advanced", scanner: "Z", pages: "F", age: 3, bKnown: true, production: "B", expected: stale },
    { name: "the scanner on a fork while production advanced", scanner: "F", pages: "B", age: 3, bKnown: true, production: "B", expected: stale },
    { name: "an advance past the pin's budget", scanner: "Z", pages: "B", age: 60, bKnown: true, production: "B", expected: stale },
    // Past the budget only a surface OLDER than the pin is stale. A scheduled
    // run pins a revision hours old, and a healthy successor deploy must not
    // fail it.
    { name: "the pin and the advance past the pin's budget", scanner: "A", pages: "B", age: 60, bKnown: true, production: "B", expected: advanced },
    { name: "both serve the advance past the pin's budget", scanner: "B", pages: "B", age: 60, bKnown: true, production: "B", expected: advanced },
    { name: "the advance reached after an unreadable first poll, past the budget", scanner: "-,B", pages: "A,B", age: 60, bKnown: true, production: "B", expected: advanced },
    { name: "Pages older than the pin while production advanced, past the budget", scanner: "B", pages: "Z", age: 60, bKnown: true, production: "B", expected: stale },
    { name: "Pages on the pin's child that production never held, past the budget", scanner: "A", pages: "G", age: 60, bKnown: true, production: "B", expected: stale },
    { name: "the scanner on the pin's child that production never held, past the budget", scanner: "G", pages: "B", age: 60, bKnown: true, production: "B", expected: stale },
    { name: "production force-moved onto a fork", scanner: "Z", pages: "F", age: 3, production: "F", expected: stale },
    // A surface older than the pin is measured from the first promotion that
    // moved production past ITS revision, never from a later one: promotions
    // that keep arriving inside the budget used to restart the clock of a
    // surface stuck on an old revision.
    {
      name: "a surface stuck since an earlier promotion, under a fresh pin",
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3 }, { label: "Y", created: 60 }, { label: "Z", created: 120 }],
      expected: stale
    },
    {
      name: "a surface stuck since an earlier promotion, while production advanced",
      scanner: "Z", pages: "B", age: 3, bKnown: true, production: "B",
      promotions: [{ label: "B", created: 1 }, { label: "A", created: 3 }, { label: "Y", created: 60 }, { label: "Z", created: 120 }],
      expected: stale
    },
    {
      name: "a surface older than every promotion record read",
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3 }],
      expected: stale
    },
    {
      name: "a surface stuck since an earlier promotion, measured by committer dates when the API does not answer",
      scanner: "Z", pages: "A", age: 3, apiDown: true,
      expected: stale
    },
    {
      name: "a rerun of an earlier promotion's deploy does not restart its surface's clock",
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3 }, { label: "Y", created: 60, updated: 1 }, { label: "Z", created: 120 }],
      expected: stale
    },
    {
      name: "a delayed promotion starts the clock at the exact push even when the commit predates the budget",
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3 }, { label: "Z", created: 180 }],
      expected: { ...pending, title: "Production rollout in progress" },
      prints: /was promoted 3m ago/
    },
    {
      name: "rerunning the pin's deployment at the budget boundary cannot renew it",
      scanner: "Z", pages: "A", age: 45,
      promotions: [{ label: "A", created: 45, updated: 1 }, { label: "Z", created: 180 }],
      expected: stale
    },
    {
      name: "a newer push past the pin cannot stand in for a missing pin record",
      scanner: "Z", pages: "B", bKnown: true, production: "B", age: 3,
      promotions: [{ label: "B", created: 1 }, { label: "Z", created: 180 }],
      expected: stale
    },
    {
      name: "a future push timestamp cannot start a rollout",
      scanner: "Z", pages: "A", age: -5, expected: stale
    },
    ...[
      { repository: { full_name: "other/repo" } }, { head_repository: { full_name: "fork/repo" } },
      { head_branch: "main" }, { event: "workflow_dispatch" }, { path: ".github/workflows/ci.yml" },
      { head_sha: "HEAD" }, { created_at: "yesterday" }
    ].map((overrides) => ({
      name: `an unrelated or malformed push cannot start a rollout (${Object.keys(overrides)[0]})`,
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3, overrides }, { label: "Z", created: 180 }],
      expected: stale
    })),
    { name: "a git expression in a scanner receipt", scanner: "HEAD~2", pages: "A", age: 3, expected: stale },
    { name: "a local ref in a Pages receipt", scanner: "A", pages: "HEAD", age: 3, expected: stale },
    { name: "a commit skipped by the promotion", scanner: "Y", pages: "A", age: 3, expected: stale },
    {
      name: "a surface on the pin's parent waits only since the pin's promotion",
      scanner: "Y", pages: "A", age: 3,
      promotions: [{ label: "A", created: 3 }, { label: "Y", created: 60 }],
      expected: { ...pending, title: "Production rollout in progress" },
      prints: /^::warning title=Production rollout in progress::scanner serves [0-9a-f]{40}, Pages serves [0-9a-f]{40}; [0-9a-f]{40} was promoted 3m ago and is still deploying \(budget 45m\); waited since production first moved past each live revision: scanner 3m, Pages the pin or later\.$/m,
      summarizes: /^- Rollout: \*\*in progress\*\* \(scanner `[0-9a-f]{40}`, Pages `[0-9a-f]{40}`, promoted `[0-9a-f]{40}` is 3m old; waited since production first moved past each live revision: scanner 3m, Pages the pin or later\)$/m
    },
    {
      name: "a promotion record the checkout does not hold is skipped",
      scanner: "Z", pages: "A", age: 3,
      promotions: [{ label: "unknown", created: 0 }, { label: "A", created: 3 }, { label: "Z", created: 33 }],
      expected: { ...pending, title: "Production rollout in progress" }
    },
    {
      name: "each surface is measured by its own wait",
      scanner: "Z", pages: "Y", age: 3,
      promotions: [{ label: "A", created: 3 }, { label: "Y", created: 60 }, { label: "Z", created: 120 }],
      expected: stale
    },
    {
      name: "a surface on the pin's grandparent while production advanced, inside its own wait",
      scanner: "Z", pages: "B", age: 3, bKnown: true, production: "B",
      promotions: [{ label: "B", created: 1 }, { label: "A", created: 3 }, { label: "Z", created: 50 }],
      expected: advanced
    }
  ];
  const fixture = rolloutFixture(mkdtempSync(path.join(tmpdir(), "production-rollout-")));
  try {
    for (const [index, rolloutCase] of cases.entries()) {
      const result = runRolloutStep(step, fixture, rolloutCase, index);
      const { expected } = rolloutCase;
      assert.equal(result.status, expected.status, `${rolloutCase.name}: exit status`);
      assert.equal(result.pending, expected.pending, `${rolloutCase.name}: pending output`);
      assert.deepEqual(result.titles, expected.title ? [expected.title] : [], `${rolloutCase.name}: annotations`);
      if (rolloutCase.prints) assert.match(result.output, rolloutCase.prints, `${rolloutCase.name}: printed line`);
      if (rolloutCase.summarizes) assert.match(result.summary, rolloutCase.summarizes, `${rolloutCase.name}: summary line`);
      if (rolloutCase.apiDown) {
        assert.match(
          result.output,
          /^::notice title=Rollout clock fallback::Could not read the promotion records; measuring each surface from the oldest commit after its revision instead\.$/m,
          `${rolloutCase.name}: fallback notice`
        );
      }
      if (rolloutCase.name === "the advance was never fetched by the checkout") {
        // The checkout's own ref still held the pin, so the verdict came from
        // the step's fresh read of production.
        assert.equal(result.fetchedProduction, fixture.shas.B);
      }
    }
  } finally {
    removeFixtureTree(fixture.dir);
  }
});

test("an unactivated operator canary is a disclosed gap, never a production incident", () => {
  // The runbook requires a direct write/read/delete readback BEFORE
  // PRODUCTION_R2_DELETE_CANARY_REQUIRED is set, so the un-set state is the
  // documented starting position. Hard-failing on it made the :07 lane red
  // every hour while production itself was healthy.
  const activation = sliceBetween(
    workflow,
    "- name: Resolve R2 delete-canary activation",
    "- name: Run isolated production R2 write/read/delete canary",
    WORKFLOW
  );
  assert.match(activation, /if \[\[ "\$PRODUCTION_R2_DELETE_CANARY_REQUIRED" != "1" \]\]; then\n\s+echo "configured=false"/);
  assert.match(activation, /::warning title=Operator R2 delete canary not activated::/);
  assert.match(activation, /exit 0/);
  // Once required, a missing credential is still a hard failure.
  assert.match(activation, /::error title=Production R2 delete canary missing::/);
});

test("production health never cancels a delivered probe and never alerts on a cancelled run", () => {
  assert.match(workflow, /group: production-health\n(?:\s*#[^\n]*\n)*\s+cancel-in-progress: false/);
  assert.match(workflow, /if \[\[ "\$HEALTH_JOB_STATUS" == "cancelled" \]\]; then/);
  assert.match(workflow, /echo "failed=cancelled" >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /if \[\[ "\$HEALTH_FAILED" == "cancelled" \]\]; then\n\s+echo "The run was cancelled; leaving the canonical issue untouched\."/);
});

/** The literal shell of one named workflow step, as the runner executes it. */
function literalWorkflowStep(name: string): string {
  const start = requireIndex(workflow, `- name: ${name}\n`, WORKFLOW);
  const next = workflow.indexOf("\n      - name: ", start + 1);
  const end = next === -1 ? workflow.length : next;
  const run = requireIndex(workflow, "run: |\n", WORKFLOW, start);
  assert.ok(run < end, `${name} must carry a literal shell block`);
  const shell = workflow
    .slice(run + "run: |\n".length, end)
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  return shell;
}

function workflowStepShell(name: string): string {
  const shell = literalWorkflowStep(name);
  assert.ok(shell.startsWith("set -euo pipefail\n"), `${name}: the extracted block must be the whole step`);
  return shell;
}

/**
 * A stand-in for `gh` that keeps the canonical issue in a JSON file, so a
 * sequence of monitor runs can be replayed against one issue. It answers only
 * the calls the reconcile step makes and refuses anything else.
 */
const ISSUE_GH_SHIM = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const state = path.join(process.env.SHIM_STATE, "issues.json");
const log = path.join(process.env.SHIM_STATE, "gh.log");
const args = process.argv.slice(2);
const issues = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : [];
const save = () => fs.writeFileSync(state, JSON.stringify(issues));
const option = (name) => { const index = args.indexOf(name); return index === -1 ? undefined : args[index + 1]; };
fs.appendFileSync(log, args.slice(0, 2).join(" ") + "\\n");
if (args[0] === "api" && args.includes("--silent") && /\\/labels\\//.test(args.join(" "))) process.exit(0);
if (args[0] === "api" && args.some((arg) => arg.includes("/issues?state=all"))) {
  process.stdout.write(JSON.stringify([issues]));
  process.exit(0);
}
if (args[0] === "issue") {
  const number = Number(args[2]);
  const issue = issues.find((candidate) => candidate.number === number);
  if (args[1] === "create") {
    issues.push({
      number: issues.length + 1,
      state: "open",
      title: option("--title"),
      labels: [{ name: option("--label") }],
      user: { login: "github-actions[bot]", type: "Bot" },
      body: fs.readFileSync(option("--body-file"), "utf8")
    });
  } else if (issue && args[1] === "edit") {
    if (option("--body-file")) issue.body = fs.readFileSync(option("--body-file"), "utf8");
  } else if (issue && args[1] === "close") {
    issue.state = "closed";
  } else if (issue && args[1] === "reopen") {
    issue.state = "open";
  } else {
    process.stderr.write("unexpected gh " + args.join(" ") + "\\n");
    process.exit(2);
  }
  save();
  process.exit(0);
}
process.stderr.write("unexpected gh " + args.join(" ") + "\\n");
process.exit(2);
`;

/** Step outcomes of one monitor run, as GitHub reports them ("" for a step that never ran). */
type MonitorRun = {
  jobStatus: "success" | "failure";
  pending?: "true";
  posture?: string;
  syntheticActivation?: string;
  synthetic?: string;
  deferred?: "true";
  canaryActivation?: string;
  canary?: string;
};

/**
 * Run the alert preparer and the issue reconciler, the two real step shells,
 * for each run in order against one issue store. Returns the issue's state and
 * the lanes its body says it waits on after each run.
 */
function replayMonitorRuns(runs: MonitorRun[]): Array<{ state: string; waitingOn: string }> {
  const prepare = workflowStepShell("Prepare public-safe production-health alert");
  const reconcile = workflowStepShell("Reconcile the production-health issue");
  const dir = mkdtempSync(path.join(tmpdir(), "production-health-issue-"));
  try {
    const shims = path.join(dir, "bin");
    mkdirSync(shims);
    writeFileSync(path.join(shims, "gh"), ISSUE_GH_SHIM);
    chmodSync(path.join(shims, "gh"), 0o755);
    const prefix = "<!-- site-behavior-lab:production-health-required-lanes: ";
    return runs.map((run, index) => {
      const output = path.join(dir, `run-${index}-output`);
      const report = path.join(dir, `run-${index}-report.md`);
      writeFileSync(output, "");
      const common = {
        PATH: `${shims}:${process.env.PATH ?? ""}`,
        SHIM_STATE: dir,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "fixture/site-behavior-lab",
        GITHUB_RUN_ID: String(100 + index),
        GITHUB_RUN_ATTEMPT: "1",
        HEALTH_REPORT_FILE: report
      };
      const prepared = spawnSyncBounded("bash", ["--noprofile", "--norc", "-e", "-c", prepare], {
        encoding: "utf8",
        env: {
          ...common,
          HEALTH_JOB_STATUS: run.jobStatus,
          ROLLOUT_PENDING: run.pending ?? "",
          POSTURE_OUTCOME: run.posture ?? "",
          SYNTHETIC_ACTIVATION_OUTCOME: run.syntheticActivation ?? "",
          SYNTHETIC_OUTCOME: run.synthetic ?? "",
          SYNTHETIC_DEFERRED: run.deferred ?? "",
          R2_DELETE_CANARY_ACTIVATION_OUTCOME: run.canaryActivation ?? "",
          R2_DELETE_CANARY_OUTCOME: run.canary ?? ""
        }
      });
      assert.equal(prepared.status, 0, `run ${index}: the alert preparer must succeed\n${prepared.stderr}`);
      const outputs = Object.fromEntries(
        readFileSync(output, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("=", 2) as [string, string])
      );
      const reconciled = spawnSyncBounded("bash", ["--noprofile", "--norc", "-e", "-c", reconcile], {
        encoding: "utf8",
        env: {
          ...common,
          GH_TOKEN: "fixture",
          ISSUE_TITLE: "Repair the production health monitor",
          MANAGED_ISSUE_LABEL: "site-behavior-lab-production-health",
          HEALTH_FAILED: outputs.failed ?? "",
          HEALTH_COVERAGE: outputs.coverage ?? "",
          COVERAGE_MARKER_PREFIX: prefix
        }
      });
      assert.equal(reconciled.status, 0, `run ${index}: the issue reconciler must succeed\n${reconciled.stderr}`);
      const issues = JSON.parse(readFileSync(path.join(dir, "issues.json"), "utf8")) as Array<{ state: string; body: string }>;
      assert.equal(issues.length, 1, `run ${index}: one canonical issue`);
      const marker = issues[0].body.split("\n").find((line) => line.startsWith(prefix)) ?? "";
      return { state: issues[0].state, waitingOn: marker.slice(prefix.length).replace(/ -->$/, "") };
    });
  } finally {
    removeFixtureTree(dir);
  }
}

const SHALLOW_PASS: MonitorRun = { jobStatus: "success", posture: "success", syntheticActivation: "skipped", synthetic: "skipped", canaryActivation: "skipped", canary: "skipped" };
const ROLLOUT_PENDING_PASS: MonitorRun = { jobStatus: "success", pending: "true", posture: "skipped", syntheticActivation: "skipped", synthetic: "skipped", canaryActivation: "skipped", canary: "skipped" };
const DEEP_PASS: MonitorRun = { jobStatus: "success", posture: "success", syntheticActivation: "success", synthetic: "success", canaryActivation: "success", canary: "success" };

test("a run that executed no production check never closes the production-health issue", () => {
  // A failure before the posture step (a stale rollout, the contract fetch,
  // the ingress probe) records no lane. The next run that only found a rollout
  // in progress skipped every check and still succeeded; it used to close the
  // issue as recovered, re-running nothing.
  const runs = replayMonitorRuns([
    { jobStatus: "failure", posture: "skipped", syntheticActivation: "skipped", synthetic: "skipped", canaryActivation: "skipped", canary: "skipped" },
    ROLLOUT_PENDING_PASS,
    SHALLOW_PASS
  ]);
  assert.equal(runs[0].state, "open", "the pre-posture failure files the issue");
  assert.equal(runs[1].state, "open", "a rollout-pending pass executed no check and must not close the issue");
  assert.equal(runs[2].state, "closed", "a posture pass re-ran every step the failure stopped in");
});

test("a synthetic or canary activation failure is a lane the issue waits on", () => {
  // The resolve step fails when the monitor is required and its credential is
  // missing; the synthetic itself is then skipped. That lane used to go
  // unrecorded, so the next shallow run, which never resolves the synthetic,
  // closed the issue.
  const synthetic = replayMonitorRuns([
    { jobStatus: "failure", posture: "success", syntheticActivation: "failure", synthetic: "skipped", canaryActivation: "skipped", canary: "skipped" },
    SHALLOW_PASS,
    DEEP_PASS
  ]);
  assert.equal(synthetic[0].state, "open");
  assert.equal(synthetic[0].waitingOn, "posture,synthetic", "the failed synthetic activation is recorded as the synthetic lane");
  assert.equal(synthetic[1].state, "open", "a shallow pass never re-checked the synthetic activation");
  assert.equal(synthetic[2].state, "closed", "a deep pass re-ran it");

  const canary = replayMonitorRuns([
    { jobStatus: "failure", posture: "success", syntheticActivation: "success", synthetic: "success", canaryActivation: "failure", canary: "skipped" },
    SHALLOW_PASS,
    DEEP_PASS
  ]);
  assert.equal(canary[0].waitingOn, "posture,synthetic,r2-delete", "the failed canary activation is recorded as the r2-delete lane");
  assert.equal(canary[1].state, "open", "a shallow pass never re-checked the canary activation");
  assert.equal(canary[2].state, "closed", "a deep pass re-ran it");
});

test("the issue replay keeps the existing lane rules: a shallow pass closes a posture failure, not a deep one", () => {
  const posture = replayMonitorRuns([
    { jobStatus: "failure", posture: "failure", syntheticActivation: "skipped", synthetic: "skipped", canaryActivation: "skipped", canary: "skipped" },
    SHALLOW_PASS
  ]);
  assert.deepEqual(posture.map((run) => run.state), ["open", "closed"]);
  const deep = replayMonitorRuns([
    { jobStatus: "failure", posture: "success", syntheticActivation: "success", synthetic: "failure", canaryActivation: "success", canary: "success" },
    SHALLOW_PASS,
    DEEP_PASS
  ]);
  assert.deepEqual(deep.map((run) => run.state), ["open", "open", "closed"]);
});

test("an advance during the synthetic cannot retract an existing issue", () => {
  const deferred: MonitorRun = { jobStatus: "success", posture: "success", synthetic: "skipped", deferred: "true", canary: "skipped" };
  for (const synthetic of ["failure", "skipped"]) {
    const runs = replayMonitorRuns([
      { jobStatus: "failure", posture: synthetic === "failure" ? "success" : "failure", synthetic },
      deferred,
      DEEP_PASS
    ]);
    assert.deepEqual(runs.map(run => run.state), ["open", "open", "closed"]);
  }
});

test("posture is skipped only while a rollout is pending, which is what the issue close rule relies on", () => {
  // The close rule treats "posture executed" as "this passing run executed a
  // check". That holds only while a rollout in progress is the one way a
  // passing run can skip posture. A second exit that skips it must fail here,
  // so whoever adds one also revisits the close rule.
  const start = requireIndex(workflow, "- name: Validate availability and production posture\n", WORKFLOW);
  const step = workflow.slice(start, workflow.indexOf("\n      - name: ", start + 1));
  assert.match(step, /\n {8}id: posture\n/);
  const gates = step.match(/^ {8}if: .*$/gm) ?? [];
  assert.deepEqual(
    gates,
    ["        if: steps.rollout.outputs.pending != 'true'"],
    "posture must be gated only by the rollout-pending output"
  );
});

test("only the exact pre-rollout production revision can lack Worker, kernel and browser identity evidence", () => {
  const legacy = "fb8164fade7375722615aab55b410220032347b6";
  const current = "a".repeat(40);
  const checks = sliceBetween(workflow, 'assertPosture(health?.scansAvailable === true', 'assertPosture(health?.authenticated', WORKFLOW)
    + sliceBetween(workflow, 'assertPosture(health?.deployment === expectedDeployment', 'assertPosture(typeof pagesDeployment', WORKFLOW);
  const run = new Function("expectedDeployment", "health", "pagesDeployment", "assertPosture", "require", "continuationOnly", checks);
  function evaluate(revision: string, fields: Record<string, unknown>) {
    const failures: string[] = [];
    run(revision, { deployment: revision, scansAvailable: true, warnings: [], ...fields }, { schemaVersion: 1 },
      (ok: boolean, message: string) => { if (!ok) failures.push(message); },
      (name: string) => require(path.resolve(root, name)), false);
    return failures.join("\n");
  }
  const now = Date.now();
  const present = {
    timestamp: new Date(now).toISOString(), workerDeployment: current, workerBundleSha256: "ab".repeat(32),
    checks: { addressKernel: "ready", chromiumPreload: {
      version: "159.0.8154.6", estimatedCutoff: new Date(now + 30 * 86_400_000).toISOString(), estimatedDaysRemaining: 30
    } }
  };
  assert.equal(evaluate(legacy, {}), "");
  assert.match(evaluate(current, {}), /Scanner Worker/);
  assert.match(evaluate(current, {}), /address verification/);
  assert.match(evaluate(current, {}), /browser preload/);
  assert.match(evaluate(current, { deployment: legacy }), /scanner deployment/);
  assert.equal(evaluate(current, present), "");
  assert.match(evaluate(current, { ...present, workerDeployment: legacy }), /Scanner Worker/);
  assert.match(evaluate(current, { ...present, workerBundleSha256: "" }), /Scanner Worker/);
});

test("the accepted posture summary preserves degradation and separate browser guidance", () => {
  const summary = sliceBetween(workflow, 'const summary = [\n            "## Production scanner health"',
    "fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY", WORKFLOW);
  const render = new Function("health", "pagesDeployment", "preloadWarning", "expectedDurableJobs",
    "expectedContainerSharding", "expectedEncryptedWatches", summary + "\nreturn summary;");
  const result = render({ status: "degraded", warnings: ["private marker"] }, {}, "Qualify the next browser.");
  assert.match(result, /Status: \*\*degraded\*\*/);
  assert.match(result, /Scanner warnings: \*\*1\*\*/);
  assert.match(result, /Browser upgrade: Qualify the next browser/);
  assert.doesNotMatch(result, /private marker/);
  assert.doesNotMatch(render({ status: "ok", warnings: [] }, {}), /Browser upgrade/);
});


test("the production posture check verifies active v3 shares independently of the legacy store", () => {
  const checks = sliceBetween(workflow, 'assertPosture(health?.storage ===', '// This endpoint intentionally proves', WORKFLOW);
  const run = new Function("health", "assertPosture", "require", checks);
  const active = { healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "sqlite", maxAgeDays: 7, maxCount: null };
  function evaluate(v3ReportStore: unknown) {
    const failures: string[] = [];
    run({
      storage: "r2", capabilities: { savedReports: true },
      checks: {
        scanAccess: "open", adblock: { active: true, engine: "loaded" }, chromiumSandbox: "enabled",
        reportStore: { kind: "r2", configuredPath: true, maxAgeDays: 7 }, v3ReportStore
      }
    }, (ok: boolean, reason: string) => { if (!ok) failures.push(reason); },
    (specifier: string) => require(path.resolve(root, specifier)));
    return failures;
  }
  assert.deepEqual(evaluate(active), []);
  assert.deepEqual(evaluate({ ...active, indexBackend: "d1-http" }), []);
  for (const store of [undefined, { ...active, healthy: false }, { ...active, schemaReady: false },
    { ...active, maxAgeDays: 1 }, { ...active, maxCount: 15 }, { ...active, blobBackend: "fs" }]) {
    assert.match(evaluate(store).join(), /active v3 store/);
  }
});

test("public health probes use matching imports while the production checkout lags the workflow", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "health-revisions-"));
  t.after(() => removeFixtureTree(dir));
  initFixtureRepo(dir);
  runFixtureGit(dir, ["commit", "--allow-empty", "-qm", "production"]);
  const sources = [
    "lib/report-pdf-limits.ts", "lib/strict-json.ts", "lib/v3/canonical-json.ts", "lib/v3/production-investigation-key.json",
    "scripts/http-response.mjs", "scripts/pdf-text-lib.mjs", "scripts/production-v3-posture.mjs",
    "scripts/monitor-investigation.mjs", "scripts/verify-report-pdf-v3.mjs"
  ];
  for (const file of sources) cpSync(path.join(root, file), path.join(dir, file));
  runFixtureGit(dir, ["add", "--", ...sources]);
  runFixtureGit(dir, ["commit", "-qm", "workflow"]);
  const revision = runFixtureGit(dir, ["rev-parse", "HEAD"]).trim();
  runFixtureGit(dir, ["checkout", "-q", "--detach", "HEAD^"]);
  const step = sliceBetween(workflow, "- name: Prepare public checks", "- name: Validate availability", WORKFLOW);
  assert.ok(step.includes("PROBE_REVISION: ${{ github.workflow_sha }}"));
  assert.equal(workflow.split("working-directory: ${{ runner.temp }}/public-checks").length - 1, 2);
  const script = step.slice(requireIndex(step, "set -euo pipefail", WORKFLOW));
  const prepared = spawnSyncBounded("bash", ["-c", script], {
    cwd: dir, encoding: "utf8", env: gitFixtureEnv({ PROBE_REVISION: revision, RUNNER_TEMP: dir })
  });
  assert.equal(prepared.status, 0, prepared.stderr);
  for (const file of sources) {
    assert.deepEqual(readFileSync(path.join(dir, "public-checks", file)), readFileSync(path.join(root, file)));
  }
  assert.equal(runFixtureGit(dir, ["rev-parse", "HEAD"]).trim(), runFixtureGit(dir, ["rev-parse", revision + "^"]).trim());
});

test("v3 corpus health probe requires a positive safe integer distinctSites and measures full-body read latency", () => {
  const stepStart = requireIndex(workflow, "- name: Verify live v3 corpus, report read latency, and PDF export\n", WORKFLOW);
  const stepEnd = workflow.indexOf("\n      - name: ", stepStart + 1);
  const step = workflow.slice(stepStart, stepEnd > stepStart ? stepEnd : undefined);
  const block = step.match(/node <<'NODE'\n([\s\S]*?)\n *NODE/);
  assert.ok(block, "v3 corpus health node script could not be located");
  const probeScript = block[1]
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");

  type ProbeFault = { request: number; mode: "headers" | "body" | "http" | "json" | "network" | "changed" | "prefix" | "wrong-id" | "truncated"; stage?: string };
  const report = makeSyntheticReportV3({ reportId: "20261204-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
  const { reportId, canonicalDomain, scannedAt } = report;
  const row = {
    reportId, canonicalDomain, scannedAt, totalRequests: report.leadArm.summary.totalRequests,
    reportDigest: storedReportV3Digest(report)
  };
  const runProbe = (statsPayload: unknown, streamAdvanceMs = 0, fault?: ProbeFault) => {
    const pdf = makeTestPdfV3(fault?.mode === "wrong-id" ? reportId + "a" : reportId, canonicalDomain);
    const harness = `
      const statsPayload = ${JSON.stringify(statsPayload)};
      const streamAdvanceMs = ${streamAdvanceMs};
      const reportId = ${JSON.stringify(reportId)};
      const report = ${JSON.stringify(report)};
      const row = ${JSON.stringify(row)};
      const pdf = Buffer.from("${pdf.toString("base64")}", "base64");
      const fault = ${JSON.stringify(fault)};
      let virtualClockMs = 1_000;
      Date.now = () => virtualClockMs;
      // Simulate the actual deadline signal without sleeping or accessing a server.
      const timers = new Map();
      AbortSignal.timeout = (limit) => {
        const controller = new AbortController();
        timers.set(controller.signal, { controller, deadline: Date.now() + limit });
        return controller.signal;
      };
      let requests = 0;
      process.on("exit", () => { if (fault) console.log("requests=" + requests); });
      function streamedResponse(bodyBytes, contentType) {
        let sent = false;
        const stream = new ReadableStream({
          pull(controller) {
            if (sent) {
              controller.close();
              return;
            }
            sent = true;
            virtualClockMs += streamAdvanceMs;
            controller.enqueue(bodyBytes);
            controller.close();
          }
        });
        return new Response(stream, { status: 200, headers: { "content-type": contentType } });
      }
      globalThis.fetch = async (url, { signal, headers }) => {
        const u = String(url);
        requests++;
        if (requests === fault?.request) {
          const { controller, deadline } = timers.get(signal);
          const detail = "private-canary " + u + " " + reportId;
          const timeout = () => {
            virtualClockMs = deadline;
            controller.abort(new DOMException(detail, "TimeoutError"));
            throw signal.reason;
          };
          if (fault.mode === "headers") return timeout();
          virtualClockMs += 51;
          if (fault.mode === "body") return new Response(new ReadableStream({ pull: timeout }, { highWaterMark: 0 }), {
            headers: { "content-type": "application/pdf" }
          });
          if (fault.mode === "changed") {
            // Keep all indexed summary fields intact. Only the digest catches this change.
            report.leadArm.network[0].encodedBytes++;
            return Response.json(report);
          }
          if (fault.mode === "prefix") return streamedResponse(Buffer.from("%PDF-"), "application/pdf");
          if (fault.mode === "truncated") return streamedResponse(pdf.subarray(0, -15), "application/pdf");
          if (fault.mode === "wrong-id") return streamedResponse(pdf, "application/pdf");
          if (fault.mode === "http") return new Response(detail, {
            status: 503, headers: fault.stage ? { "x-sbl-pdf-failure-stage": fault.stage } : {}
          });
          if (fault.mode === "json") return new Response(detail);
          throw new Error(detail);
        }
        if (u.endsWith("/api/v3/corpus?view=stats")) {
          return streamedResponse(new TextEncoder().encode(JSON.stringify(statsPayload)), "application/json");
        }
        if (u.endsWith("/api/v3/corpus?limit=1")) {
          return streamedResponse(
            new TextEncoder().encode(JSON.stringify({ ok: true, items: [row] })),
            "application/json"
          );
        }
        if (u.endsWith("/api/v3/reports/" + reportId)) {
          return streamedResponse(
            new TextEncoder().encode(JSON.stringify(report)),
            "application/json"
          );
        }
        if (u.endsWith("/api/v3/reports/" + reportId + "/pdf")) {
          if (headers?.accept !== "application/pdf") throw new Error("missing PDF Accept header");
          return streamedResponse(pdf, "application/pdf");
        }
        return new Response("not found", { status: 404 });
      };
      ${probeScript}
    `;
    // Use stdin as the workflow does. In Linux containers Node's eval startup
    // can try to resolve /proc/.reset before any probe code runs.
    const sources = [
      "package.json", "public/v3/manifest.json", "lib/report-pdf-limits.ts", "lib/strict-json.ts", "lib/v3/canonical-json.ts",
      "scripts/http-response.mjs", "scripts/pdf-text-lib.mjs", "scripts/verify-report-pdf-v3.mjs"
    ];
    const run = spawnSyncBounded(process.execPath, [
      "--permission", ...sources.map(source => `--allow-fs-read=${path.resolve(root, source)}`),
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=commonjs", "-"
    ], {
      encoding: "utf8",
      input: harness,
      env: { ...process.env, SEED_MANIFEST: path.resolve(root, "public/v3/manifest.json"), SCAN_BASE_URL: "https://probe.invalid", GITHUB_STEP_SUMMARY: "" }
    });
    return { status: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
  };

  for (const invalidStats of [
    { ok: true, stats: {} },
    { ok: true, stats: { distinctSites: "unknown" } },
    { ok: true, stats: { distinctSites: 1.5 } },
    { ok: true, stats: { distinctSites: 0 } },
    { ok: true, stats: { distinctSites: -2 } }
  ]) {
    const failed = runProbe({ ...invalidStats, diagnostic: "private-canary" });
    assert.doesNotMatch(failed.stderr, /private-canary/);
    assert.equal(failed.status, 1);
    assert.equal(
      failed.stderr.trim(),
      "::error title=v3 production health regression::corpus stats did not confirm a positive site count"
    );
  }

  const below = runProbe({ ok: true, stats: { distinctSites: 1 } }, 0);
  assert.equal(below.status, 1);
  assert.match(below.stderr, /fell below the deployed seed site count/);
  const streamed = runProbe({ ok: true, stats: { distinctSites: 117 } }, 120);
  assert.equal(streamed.status, 0, streamed.stderr);
  const match = streamed.stdout.match(/stats (\d+)ms, report (\d+)ms, pdf (\d+)ms/);
  assert.ok(match, `unexpected probe stdout: ${streamed.stdout}`);
  assert.equal(Number(match[1]), 120, `stats read latency must include body stream time, got ${match[1]}ms`);
  assert.equal(Number(match[2]), 120, `report read latency must include body stream time, got ${match[2]}ms`);
  assert.equal(Number(match[3]), 120, `pdf read latency must include body stream time, got ${match[3]}ms`);
  assert.match(streamed.stdout, /list 120ms/);

  const expectFailure = (fault: ProbeFault, detail: string) => {
    const result = runProbe({ ok: true, stats: { distinctSites: 117 } }, 0, fault);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), `requests=${fault.request}`, "failed reads must stop the probe without retry");
    assert.equal(result.stderr.trim(), `::error title=v3 production health regression::${detail}`);
  };
  for (const [index, label] of ["corpus stats", "corpus list", "report JSON", "report PDF"].entries()) {
    const request = index + 1;
    const limit = request === 4 ? 45_000 : 10_000;
    expectFailure({ request, mode: "headers" },
      `${label} timeout while waiting for headers, elapsed ${limit}ms, limit ${limit}ms`);
    expectFailure({ request, mode: "body" },
      `${label} timeout while reading body (headers 51ms), elapsed ${limit}ms, limit ${limit}ms`);
  }
  expectFailure({ request: 3, mode: "http" }, "report JSON returned HTTP 503 after 51ms");
  for (const stage of ["read-quota", "container-forward", "report-load", "renderer", "renderer-busy"]) {
    expectFailure({ request: 4, mode: "http", stage }, `report PDF returned HTTP 503 after 51ms (stage=${stage})`);
  }
  for (const stage of [undefined, "renderer, report-load", "private-canary " + reportId]) {
    expectFailure({ request: 4, mode: "http", stage }, "report PDF returned HTTP 503 after 51ms (stage=unclassified)");
  }
  expectFailure({ request: 3, mode: "json" }, "report JSON parse failure while reading body (headers 51ms), elapsed 51ms, limit 10000ms");
  expectFailure({ request: 4, mode: "network" }, "report PDF read failed while waiting for headers, elapsed 51ms, limit 45000ms");
  expectFailure({ request: 3, mode: "changed" }, "report JSON did not match the indexed evidence");
  for (const mode of ["wrong-id", "prefix", "truncated"] as const) {
    expectFailure({ request: 4, mode }, "report PDF was unreadable or did not identify the requested report");
  }
});

test("the complete posture step accepts a healthy deployment and fails on one bad check", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "health-posture-"));
  t.after(() => removeFixtureTree(dir));
  function write(name: string, value: unknown) {
    const file = path.join(dir, name);
    writeFileSync(file, JSON.stringify(value));
    return file;
  }
  const script = literalWorkflowStep("Validate availability and production posture");
  assert.ok(script.startsWith("node <<'NODE'\n") && script.trimEnd().endsWith("\nNODE"));
  const deployment = "a".repeat(40);
  const off = { requested: false, enabled: false, readiness: "disabled" };
  const now = Date.now();
  const health = {
    timestamp: new Date(now).toISOString(), deployment, workerDeployment: deployment, workerBundleSha256: "b".repeat(64),
    ok: true, status: "ok", warnings: [], scansAvailable: true, openAccess: true, authenticated: false,
    turnstile: true, storage: "r2", capabilities: { scheduledRescans: false, savedReports: true },
    limits: { publicScanRateLimitPerMinute: 6, publicScanRateLimitPerDay: 120 },
    checks: {
      addressKernel: "ready", scannerEgress: "configured", scannerEgressRegion: "configured",
      scanAccess: "open", adblock: { active: true, engine: "loaded" }, chromiumSandbox: "enabled",
      chromiumPreload: {
        version: "159.0.8154.6", estimatedDaysRemaining: 30, estimatedCutoff: new Date(now + 30 * 86_400_000).toISOString()
      },
      reportStore: { kind: "r2", configuredPath: true, maxAgeDays: 7 },
      v3ReportStore: { healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "sqlite", maxAgeDays: 7, maxCount: null },
      consentVerification: "enabled", publicR2Reports: { status: "enabled" }, v2ShadowEmission: { status: "disabled" },
      durableJobs: { ...off, containerSharding: { ...off, shardCount: 1 } }, encryptedWatches: off
    }
  };
  const env = {
    PATH: process.env.PATH, EXPECTED_PRODUCTION_SHA: deployment, EXPECTED_DURABLE_JOBS: "0",
    EXPECTED_CONTAINER_SHARDING: "0", EXPECTED_CONTAINER_SHARD_COUNT: "1", EXPECTED_ENCRYPTED_WATCHES: "0",
    PAGES_DEPLOYMENT_FILE: write("pages", { deployment, schemaVersion: 1 }),
    SCHEMA_FILE: write("schema", { $id: "https://sitebehavior.org/schemas/scan-report.v2.r2.schema.json" }),
    PUBLIC_INGRESS_FILE: write("ingress", {
      ok: true, status: "ready", scope: "public-ingress-preflight",
      checks: {
        openAccess: true, turnstile: { configuration: "verified", challengeSolved: false },
        quota: { readiness: "ready", consumed: false }, monitorBypassUsed: false, scanSubmitted: false
      }
    })
  };
  const run = (turnstile: boolean) => spawnSyncBounded("bash", ["--noprofile", "--norc", "-e", "-c", script], {
    encoding: "utf8", cwd: root, env: {
      ...env, HEALTH_FILE: write("health", { ...health, turnstile }), GITHUB_STEP_SUMMARY: path.join(dir, "summary")
    }
  });
  const good = run(true);
  assert.equal(good.status, 0, good.stderr);
  const summary = readFileSync(path.join(dir, "summary"), "utf8");
  assert.match(summary, /Production scanner health/);
  const failed = run(false);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Production health regression::Turnstile must be enabled/);
  assert.equal(readFileSync(path.join(dir, "summary"), "utf8"), summary);
});

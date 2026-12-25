#!/usr/bin/env node
// Read-only proof for one revision, including a source commit already followed by
// an evidence commit. The release workflow separately verifies CI signatures and
// current refs. Never check out or execute the revision under examination.
// node scripts/verify-release-production.mjs --sha <commit> --ci-run <id> \
//   --static-manifest <CI static receipt> --container-manifest <CI published receipt>
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseStrictJson } from "../lib/strict-json.ts";
import { recordArtifacts, recordAttestationArgs } from "./archive-deployment-records.mjs";
import { extractHostedEvidenceArtifactZipMembers } from "./hosted-evidence-provenance-lib.mjs";
import { attestationArgs, REPOSITORY, validMainRun } from "./production-ci-lib.mjs";
import { DEPLOYMENT_RECORD_FILE, deploymentRecordProblems, positiveInteger } from "./production-deployment-record.mjs";
import { PUBLISHED_EVIDENCE, sha256, validatePublishedContainer } from "./published-container-lib.mjs";
import { STATIC_EVIDENCE, validatePagesReceipt } from "./published-pages-lib.mjs";
import { requiredCiJobs, unmetRequiredJobs } from "./verify-required-ci-jobs.mjs";

const LIMIT = 8 * 1024 * 1024;
const WORKER_FILE = "container-worker.js";
const PAGES_FILE = "production-pages-readback.json";
const HEALTH_FILES = [
  "production-health.json",
  "production-pages-deployment.json",
  "production-public-ingress.json",
  "production-scan-report-schema.json"
];
// Only this previously deployed workflow predates the deployment marker.
// Its dispatch inputs are available in the authenticated job log until expiry.
const HISTORICAL_HEALTH_WORKFLOW = "f417ce856db0f9fd17e50f1164a710db035e6b3595bf7a44d723c9203347a406";

class Refusal extends Error {}
function check(condition, message) {
  if (!condition) throw new Refusal(message);
}
function one(items, label) {
  check(items.length === 1, `Expected exactly one ${label}`);
  return items[0];
}
const id = (value) => Number.isSafeInteger(value) && value > 0;
const success = (item) => item.status === "completed" && item.conclusion === "success";
const text = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const json = (bytes) => parseStrictJson(text(bytes), LIMIT);

function command(bin, args) {
  return execFileSync(bin, args, { timeout: 120_000, maxBuffer: LIMIT, stdio: ["ignore", "pipe", "pipe"] });
}

export function readers() {
  const verifier = fileURLToPath(new URL("./ensure-gh-attestation-verifier.mjs", import.meta.url));
  const gh = text(command(process.execPath, [verifier])).trim();
  return {
    git: (args) => command("git", args),
    api: (endpoint) => command(gh, ["api", "--hostname", "github.com", "--method", "GET",
      `repos/${REPOSITORY}/actions/${endpoint}`]),
    attest(bytes, commit, filename = DEPLOYMENT_RECORD_FILE) {
      const dir = mkdtempSync(join(tmpdir(), "release-production-"));
      try {
        const file = join(dir, filename);
        writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
        const args = [DEPLOYMENT_RECORD_FILE, PAGES_FILE].includes(filename)
          ? recordAttestationArgs(file, commit, filename === PAGES_FILE)
          : attestationArgs(file, commit);
        return json(command(gh, args));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  };
}

// The bounded queries are specific to one SHA or run. A truncated response is
// never sufficient to establish uniqueness or to select an attempt.
function list(api, endpoint, key) {
  const data = json(api(`${endpoint}${endpoint.includes("?") ? "&" : "?"}per_page=100`));
  check(Array.isArray(data[key]) && data.total_count === data[key].length && data.total_count <= 100,
    `Incomplete ${key} response`);
  return data[key];
}

function productionRun(api, commit, workflow, event = "push") {
  const runs = list(api, `workflows/${workflow}.yml/runs?head_sha=${commit}&branch=production&event=${event}`,
    "workflow_runs");
  // Both deploys dispatch health. The first may legitimately defer during
  // rollout. Require the latest automated dispatch, including its latest retry.
  const run = event === "push" ? one(runs, `${workflow} push`) :
    runs.filter((item) => item.actor?.login === "github-actions[bot]").sort((a, b) => b.id - a.id)[0];
  check(id(run?.id) && id(run.run_attempt) && success(run) && run.head_sha === commit &&
    run.repository?.full_name === REPOSITORY && run.head_repository?.full_name === REPOSITORY &&
    run.path === `.github/workflows/${workflow}.yml` && run.event === event && run.head_branch === "production",
    `No successful exact production ${workflow} ${event}`);
  return run;
}

function jobs(api, run, attempt = run.run_attempt) {
  const items = list(api, `runs/${run.id}/attempts/${attempt}/jobs`, "jobs");
  check(items.every((job) => id(job.id) && job.run_id === run.id && job.run_attempt === attempt &&
    job.head_sha === run.head_sha), "Unexpected job identity or attempt");
  return items;
}

function requireJob(items, name, steps) {
  const job = one(items.filter((item) => item.name === name), name);
  check(success(job), `Unsuccessful ${name}`);
  for (const step of steps) {
    check(success(one(job.steps.filter((item) => item.name === step), step)), `Unsuccessful ${step}`);
  }
  return job;
}

function artifacts(api, run) {
  return list(api, `runs/${run.id}/artifacts`, "artifacts");
}

function download(api, run, entries, name, files) {
  const matches = entries.filter(item => item.name === name);
  // A full CI rerun reuses the artifact names. Choose one candidate and
  // require its bytes to verify against this attempt. Never fall back to
  // older bytes. Deployment and health artifacts already name an attempt.
  if (run.head_branch === "main" && matches.length > 1) {
    const ids = matches.map(item => item.id);
    check(matches.length <= run.run_attempt && ids.every(id) && new Set(ids).size === ids.length,
      `Ambiguous CI artifacts for ${name}`);
    matches.sort((a, b) => b.id - a.id);
  }
  const entry = run.head_branch === "main" && matches.length ? matches[0] : one(matches, name);
  check(id(entry.id) && entry.expired === false && id(entry.size_in_bytes) && entry.size_in_bytes <= LIMIT &&
    entry.workflow_run?.id === run.id && entry.workflow_run.head_sha === run.head_sha &&
    entry.workflow_run.head_branch === run.head_branch, `Invalid or expired artifact ${name}`);
  const bytes = api(`artifacts/${entry.id}/zip`);
  check(bytes.length === entry.size_in_bytes && entry.digest === `sha256:${sha256(bytes)}`,
    `Artifact digest mismatch for ${name}`);
  const members = extractHostedEvidenceArtifactZipMembers(bytes, files, "exact");
  return Object.fromEntries(members.map((member) => [member.path, member.bytes]));
}

function verifyCi(api, { commit, ciRun, staticManifest, containerManifest }) {
  const run = json(api(`runs/${ciRun}`));
  check(validMainRun(run, commit) && run.id === ciRun && success(run), "Main CI run mismatch");
  const items = jobs(api, run);
  check(unmetRequiredJobs({ jobs: items }, requiredCiJobs()).length === 0, "Incomplete main CI gates");
  const entries = artifacts(api, run);
  const receipts = {};
  for (const [kind, file, bytes] of [
    ["static", STATIC_EVIDENCE, staticManifest],
    ["published-container", PUBLISHED_EVIDENCE, containerManifest]
  ]) {
    const manifest = download(api, run, entries, `exact-sha-${kind}-evidence-${commit}`, [file]);
    if (bytes !== undefined) check(bytes.equals(manifest[file]), `Different ${kind} manifest from exact main CI`);
    receipts[file] = manifest[file];
  }
  receipts[WORKER_FILE] = download(api, run, entries, `tested-worker-${commit}`, [WORKER_FILE])[WORKER_FILE];
  check(receipts[WORKER_FILE].length > 0, "Missing Worker module");
  return { run, items, receipts };
}

function observedAt(value, job) {
  const time = Date.parse(value);
  check(Number.isFinite(time) && new Date(time).toISOString() === value &&
    time >= Date.parse(job.started_at) && time < Date.parse(job.completed_at) + 1000,
    "Readback timestamp outside the producing job");
  return time;
}

function signedByRun(signed, bytes, run) {
  const invocation = `https://github.com/${REPOSITORY}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
  check(Array.isArray(signed) && signed.some((entry) => {
    const statement = entry.verificationResult?.statement;
    return statement?.predicate?.runDetails?.metadata?.invocationId === invocation &&
      statement.subject?.some((subject) => subject.digest?.sha256 === sha256(bytes));
  }), "No verified attestation for this artifact and signing attempt");
}

function verifiedDeployment({ api, attest }, run, file, deploy, steps) {
  const entries = artifacts(api, run);
  // A signing-only retry reuses the successful deployment attempt's bytes.
  const { kept, expired } = recordArtifacts(run, entries, file === PAGES_FILE);
  check(kept.length > 0 && !expired.length, "Missing or expired deployment record");
  const { name, attempt } = kept.at(-1);
  const latest = jobs(api, run);
  requireJob(latest, "Attest the deployment record", [
    "Download the deployment record",
    "Hold the deployment record to this commit and run",
    "Attest the deployment record"
  ]);
  check(attempt === run.run_attempt || !latest.some((job) => job.name === deploy),
    "Missing current deployment record");
  const job = requireJob(attempt === run.run_attempt ? latest : jobs(api, run, attempt), deploy, steps);
  const bytes = download(api, run, entries, name, [file])[file];
  const record = json(bytes);
  signedByRun(attest(bytes, run.head_sha, file), bytes, run);
  return { job, record, attempt };
}

function verifyPages(io, run, ciRun, artifact) {
  const { job, record, attempt } = verifiedDeployment(io, run, PAGES_FILE, "Deploy the attested production Pages export", [
    "Verify and deploy the tested static artifact",
    "Preserve provider and live artifact readback",
    "Request independent production verification"
  ]);
  const script = artifact.files.find(({ path }) => path.startsWith("_next/static/") && path.endsWith(".js"));
  const paths = ["deployment.json", "reports/index.json", "scan-report.schema.json", script?.path];
  check(record.schemaVersion === 1 && record.kind === "site-behavior-lab-pages-deployment-record" &&
    record.deployRun?.id === run.id && record.deployRun?.attempt === attempt &&
    record.sourceCommit === run.head_sha && record.ciRunId === ciRun &&
    record.manifestSha256 === artifact.manifestSha256 && /^[0-9a-f-]{36}$/.test(record.deploymentId) &&
    script && JSON.stringify(record.verifiedLivePaths) === JSON.stringify(paths),
    "Pages readback differs from the tested CI export");
  return observedAt(record.observedAt, job);
}

function verifyContainer(io, run, ciRun, image, workerBundleSha256) {
  const { job, record, attempt } = verifiedDeployment(io, run, DEPLOYMENT_RECORD_FILE, "Deploy the attested production image", [
    "Resolve the gated main image",
    "Verify attestation and deploy the immutable image",
    "Verify provider image and live scanner revision",
    "Preserve deployment readback",
    "Request independent production scan and R2 verification"
  ]);
  check(!deploymentRecordProblems(record, {
    commit: run.head_sha, deployRunId: run.id, deployRunAttempt: attempt
  }).length && record.ciRun.id === ciRun && record.image === image && record.schemaVersion === 2 &&
    record.workerBundleSha256 === workerBundleSha256,
  "Container readback differs from the tested CI image or deployment");
  return observedAt(record.observedAt, job);
}

function verifyDispatch({ api, git }, job, commit, deployIds) {
  const workflow = git(["show", `${commit}:.github/workflows/production-health.yml`]);
  if (sha256(workflow) === HISTORICAL_HEALTH_WORKFLOW) {
    // Never emit or persist the log. Require the unique adjacent pair of
    // runner-rendered environment fields, not strings echoed by the script.
    const lines = text(api(`jobs/${job.id}/logs`)).split(/\r?\n/);
    const fields = [];
    for (const [index, raw] of lines.entries()) {
      const match = /^\d{4}-\d\d-\d\dT[\d:.]+Z +(REQUESTED_(?:SHA|BY_RUN):.*)$/.exec(raw);
      if (match) fields.push({ line: match[1], index });
    }
    check(fields.length === 2 && fields[0].line === `REQUESTED_SHA: ${commit}` &&
      fields[0].index + 1 === fields[1].index &&
      deployIds.some((run) => fields[1].line === `REQUESTED_BY_RUN: ${run}`),
      "Historical health dispatch does not identify this deployment");
    return;
  }
  const prefix = "Confirm production deployment ";
  const marker = one(job.steps.filter((step) => step.name.startsWith(prefix)), "deployment marker");
  check(success(marker) && deployIds.some((run) => marker.name === `${prefix}${run} at ${commit}`),
    "Health dispatch does not identify this deployment");
}

function verifyHealth(io, run, artifact, deployIds, deployedAt, workerBundleSha256) {
  const { api } = io;
  const job = requireJob(jobs(api, run), "Verify scanner health and posture", [
    "Resolve expected production revision",
    "Set up Node",
    "Verify exact Node and npm runtime",
    "Record expected production revision and gated feature states",
    "Record which deploy requested this run",
    "Wait for exact scanner and Pages revisions",
    "Fetch live Pages report contract",
    "Probe visitor-facing ingress dependencies without submitting a scan",
    "Validate availability and production posture",
    "Preserve exact production-health evidence",
    "Verify live v3 corpus, report read latency, and PDF export",
    "Resolve synthetic-monitor activation",
    "Run production scan, R2 readback, and report-page synthetic",
    "Resolve R2 delete-canary activation",
    "Run isolated production R2 write/read/delete canary",
    "Prepare public-safe production-health alert",
    "Reconcile the production-health issue"
  ]);
  verifyDispatch(io, job, run.head_sha, deployIds);
  const name = `site-behavior-production-health-evidence-${run.id}-${run.run_attempt}`;
  const files = download(api, run, artifacts(api, run), name, HEALTH_FILES);
  for (const [live, path] of [
    ["production-pages-deployment.json", "deployment.json"],
    ["production-scan-report-schema.json", "scan-report.schema.json"]
  ]) {
    const tested = artifact.files.find((entry) => entry.path === path);
    check(tested.bytes === files[live].length && tested.sha256 === sha256(files[live]),
      `Live ${path} differs from the tested export`);
  }
  const health = json(files["production-health.json"]);
  const ingress = json(files["production-public-ingress.json"]);
  check(json(files["production-pages-deployment.json"]).deployment === run.head_sha &&
    health.deployment === run.head_sha && health.workerDeployment === run.head_sha &&
    health.workerBundleSha256 === workerBundleSha256 && health.ok === true && health.scansAvailable === true &&
    health.storage === "r2" && health.turnstile === true && health.openAccess === true &&
    observedAt(health.timestamp, job) >= deployedAt, "Health does not confirm the deployed revision");
  check(ingress.ok === true && ingress.status === "ready" && ingress.scope === "public-ingress-preflight" &&
    ingress.checks?.openAccess === true && ingress.checks.turnstile?.configuration === "verified" &&
    ingress.checks.turnstile.challengeSolved === false && ingress.checks.quota?.readiness === "ready" &&
    ingress.checks.quota.consumed === false && ingress.checks.monitorBypassUsed === false &&
    ingress.checks.scanSubmitted === false, "Missing public ingress readiness evidence");
}

export function verifyReleaseProduction(input, io, authenticateCi) {
  const { commit, ciRun } = input;
  check(typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit) && id(ciRun), "Invalid revision or CI run");
  const { api, git } = io;
  const ci = verifyCi(api, input);
  if (authenticateCi) authenticateCi(ci);
  else {
    check(Buffer.isBuffer(input.staticManifest) && Buffer.isBuffer(input.containerManifest), "Expected both pinned manifests");
    for (const [name, bytes] of Object.entries(ci.receipts)) {
      signedByRun(io.attest(bytes, commit, name), bytes, ci.run);
    }
  }
  const workerBundleSha256 = sha256(ci.receipts[WORKER_FILE]);
  const tree = text(git(["rev-parse", `${commit}^{tree}`])).trim();
  const configBytes = git(["show", `${commit}:wrangler.container.jsonc`]);
  const artifact = validatePagesReceipt(json(ci.receipts[STATIC_EVIDENCE]), { commit, tree });
  const image = validatePublishedContainer(json(ci.receipts[PUBLISHED_EVIDENCE]), { commit, tree, configBytes });
  const pages = productionRun(api, commit, "deploy-pages");
  const container = productionRun(api, commit, "deploy-container");
  const pagesAt = verifyPages(io, pages, ciRun, artifact);
  const containerAt = verifyContainer(io, container, ciRun, image, workerBundleSha256);
  const health = productionRun(api, commit, "production-health", "workflow_dispatch");
  verifyHealth(io, health, artifact, [pages.id, container.id], Math.max(pagesAt, containerAt), workerBundleSha256);
  return { commit, ciRun, image, workerBundleSha256, pages: pages.id, container: container.id, health: health.id, attempt: health.run_attempt };
}

function manifest(file) {
  const info = lstatSync(file);
  check(info.isFile() && info.size <= LIMIT, "Expected a bounded regular manifest file");
  return readFileSync(file);
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      sha: { type: "string" },
      "ci-run": { type: "string" },
      "static-manifest": { type: "string" },
      "container-manifest": { type: "string" }
    } });
    const result = verifyReleaseProduction({
      commit: values.sha,
      ciRun: positiveInteger(values["ci-run"], "CI run"),
      staticManifest: manifest(values["static-manifest"]),
      containerManifest: manifest(values["container-manifest"])
    }, readers());
    console.log(JSON.stringify(result));
  } catch (error) {
    // gh errors, log contents, artifact bytes and assertion diffs are never public.
    console.error("Production verification failed:", error instanceof Refusal ? error.message :
      "Could not read or authenticate the required evidence.");
    process.exitCode = 1;
  }
}

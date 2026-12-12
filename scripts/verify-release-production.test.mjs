import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evidenceZip } from "../lib/report-export-bundle.ts";
import { REPOSITORY } from "./production-ci-lib.mjs";
import { deploymentRecord, DEPLOYMENT_RECORD_FILE } from "./production-deployment-record.mjs";
import { IMAGE_REPOSITORY, PUBLISHED_EVIDENCE, sha256 } from "./published-container-lib.mjs";
import { STATIC_EVIDENCE } from "./published-pages-lib.mjs";
import { requiredCiJobs } from "./verify-required-ci-jobs.mjs";
import { verifyReleaseProduction } from "./verify-release-production.mjs";

const commit = "a".repeat(40);
const tree = "b".repeat(40);
const image = `${IMAGE_REPOSITORY}@sha256:${"ab".repeat(32)}`;
const bytes = (value) => Buffer.from(JSON.stringify(value));
const ok = { status: "completed", conclusion: "success" };
const repository = { full_name: REPOSITORY };
const observedAt = "2026-12-11T16:30:00.500Z";
const invocation = `https://github.com/${REPOSITORY}/actions/runs/30/attempts/1`;
const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");

// Build step names from the actual workflows. A rename without a corresponding
// verifier change must fail here, before it can make real proofs unusable.
function workflowJobs(name, run) {
  return workflow(name).split(/^    name: /m).slice(1).map((block, index) => ({
    id: run.id * 10 + index, run_id: run.id, run_attempt: run.run_attempt, head_sha: commit,
    name: block.split("\n")[0], ...ok,
    started_at: "2026-12-11T16:29:59Z", completed_at: "2026-12-11T16:31:00Z",
    steps: [...block.matchAll(/^      - name: (.+)$/gm)].map(([, step]) => ({
      ...ok,
      name: step.replace("${{ inputs.deploy_run }}", "30").replace("${{ inputs.expected_sha }}", commit)
    }))
  }));
}

function fixture() {
  const config = Buffer.from("{}");
  const deployment = { deployment: commit };
  const schema = { type: "object" };
  const script = "_next/static/chunks/1.js";
  const files = ["_headers", script, "deployment.json", "index.html", "reports/index.json", "scan-report.schema.json"]
    .map((path) => {
      const body = bytes(path === "deployment.json" ? deployment : path === "scan-report.schema.json" ? schema : {});
      return { path, bytes: body.length, sha256: sha256(body) };
    });
  const manifestSha256 = sha256(JSON.stringify(files));
  const base = { schemaVersion: 1, evidenceKind: "exact-source-and-tested-artifact-manifest",
    source: { commit, tree, repository: `https://github.com/${REPOSITORY}` } };
  const staticManifest = bytes({ ...base, artifacts: [{
    name: "static-pages", kind: "directory-manifest", path: "out", digestAlgorithm: "sha256",
    bytes: files.reduce((sum, entry) => sum + entry.bytes, 0), fileCount: files.length,
    files, deployment, manifestSha256
  }] });
  const containerManifest = bytes({ ...base, inputs: { productionContainerConfig: {
    path: "wrangler.container.jsonc", bytes: config.length, sha256: sha256(config)
  } }, artifacts: [{
    sourceCommit: commit, name: "container-image", kind: "docker-image-inspection", os: "linux",
    architecture: "amd64", imageId: `sha256:${"cd".repeat(32)}`, repoDigests: [image]
  }] });
  const input = { commit, ciRun: 10, staticManifest, containerManifest };
  const endpoints = new Map();
  const set = (path, data) => endpoints.set(path, data);
  function run(id, name, event = "push", attempt = 1) {
    const branch = id === 10 ? "main" : "production";
    const result = { ...ok, id, repository, head_repository: repository, head_sha: commit,
      run_attempt: attempt, head_branch: branch, path: `.github/workflows/${name}.yml`,
      actor: { login: "github-actions[bot]" }, event };
    const jobs = id === 10 ? requiredCiJobs().map((job, index) =>
      ({ ...ok, id: index + 1, name: job, head_sha: commit, run_id: id, run_attempt: attempt })) :
      workflowJobs(name, result);
    set(`runs/${id}`, result);
    set(`runs/${id}/attempts/${attempt}/jobs?per_page=100`, { total_count: jobs.length, jobs });
    const earlier = id === 50 ? [{ ...result, id: 40, run_attempt: 1 }] : [];
    set(`workflows/${name}.yml/runs?head_sha=${commit}&branch=${branch}&event=${event}&per_page=100`,
      { total_count: earlier.length + 1, workflow_runs: [...earlier, result] });
    const listing = { total_count: 0, artifacts: [] };
    set(`runs/${id}/artifacts?per_page=100`, listing);
    function upload(label, bundle) {
      const zip = Buffer.from(evidenceZip(Object.entries(bundle)));
      const entry = { id: id * 100 + ++listing.total_count, name: label, size_in_bytes: zip.length,
        expired: false, digest: `sha256:${sha256(zip)}`, workflow_run: { id, head_branch: branch, head_sha: commit } };
      set(`artifacts/${entry.id}/zip`, zip);
      listing.artifacts.push(entry);
      return entry;
    }
    return { result, jobs, listing, upload };
  }
  const ci = run(10, "ci");
  ci.upload(`exact-sha-static-evidence-${commit}`, { [STATIC_EVIDENCE]: staticManifest });
  ci.upload(`exact-sha-published-container-evidence-${commit}`, { [PUBLISHED_EVIDENCE]: containerManifest });
  const pages = run(20, "deploy-pages");
  const container = run(30, "deploy-container");
  const health = run(50, "production-health", "workflow_dispatch", 2);
  const pagesRecord = {
    observedAt, sourceCommit: commit, ciRunId: 10, deploymentId: "01234567-89ab-cdef-0123-456789abcdef",
    verifiedLivePaths: ["deployment.json", "reports/index.json", "scan-report.schema.json", script], manifestSha256
  };
  const record = deploymentRecord({ observedAt, sourceCommit: commit, image, applicationId: "app" },
    { ciRunId: 10, deployRunId: 30, deployRunAttempt: 1 });
  const scanner = { ok: true, deployment: commit, status: "ok", scansAvailable: true, storage: "r2",
    turnstile: true, openAccess: true, timestamp: "2026-12-11T16:30:03.250Z" };
  const ingress = { ok: true, status: "ready", scope: "public-ingress-preflight", checks: {
    openAccess: true, turnstile: { configuration: "verified", challengeSolved: false },
    quota: { readiness: "ready", consumed: false }, monitorBypassUsed: false, scanSubmitted: false
  } };
  const proof = { invocation, step: health.jobs[0].steps.find((item) => item.name.startsWith("Confirm production")) };
  function verify() {
    pages.upload(`production-pages-readback-${commit}-1`, { "production-pages-readback.json": bytes(pagesRecord) });
    container.upload(`production-container-readback-${commit}-1`, { [DEPLOYMENT_RECORD_FILE]: bytes(record) });
    health.upload("site-behavior-production-health-evidence-50-2", {
      "production-health.json": bytes(scanner),
      "production-pages-deployment.json": bytes(deployment),
      "production-public-ingress.json": bytes(ingress),
      "production-scan-report-schema.json": bytes(schema)
    });
    return verifyReleaseProduction(input, {
      api(path) {
        assert.ok(endpoints.has(path), `Unexpected API request ${path}`);
        const payload = endpoints.get(path);
        return Buffer.isBuffer(payload) ? payload : bytes(payload);
      },
      git(args) {
        if (args[1] === `${commit}^{tree}`) return Buffer.from(tree);
        if (args[1] === `${commit}:wrangler.container.jsonc`) return config;
        assert.equal(args[1], `${commit}:.github/workflows/production-health.yml`);
        return Buffer.from(workflow("production-health"));
      },
      attest(body, sha) {
        assert.equal(sha, commit);
        assert.deepEqual(body, bytes(record));
        return [{ verificationResult: { statement: {
          subject: [{ digest: { sha256: sha256(body) } }],
          predicate: { runDetails: { metadata: { invocationId: proof.invocation } } }
        } } }];
      }
    });
  }
  return { verify, input, ci, pages, container, health, pagesRecord, record, scanner, proof, schema, ingress };
}

test("the last automated deployment dispatch and its successful retry qualify the exact revision", () => {
  assert.deepEqual(fixture().verify(), { commit, ciRun: 10, pages: 20, container: 30, health: 50, attempt: 2 });
});

for (const [scenario, mutate, reason] of [
  ["wrong workflow", ({ pages }) => { pages.result.path = ".github/workflows/other.yml"; }, /deploy-pages push/],
  ["wrong branch", ({ container }) => { container.result.head_branch = "main"; }, /deploy-container push/],
  ["wrong origin", ({ health }) => { health.result.head_repository = {}; }, /production-health/],
  ["wrong attempt", ({ health }) => { health.jobs[0].run_attempt = 1; }, /job identity/],
  ["failed latest dispatch", ({ health }) => { health.result.conclusion = "failure"; }, /production-health/],
  ["deferred deep check", ({ health }) => {
    health.jobs[0].steps.find((step) => step.name.includes("R2 readback")).conclusion = "skipped";
  }, /Unsuccessful Run production scan/],
  ["missing canary", ({ health }) => {
    health.jobs[0].steps = health.jobs[0].steps.filter((step) => !step.name.includes("write/read/delete"));
  }, /exactly one Run isolated/],
  ["skipped deploy", ({ container }) => {
    container.jobs[0].steps.find((step) => step.name.includes("immutable image")).conclusion = "skipped";
  }, /immutable image/],
  ["forged deployment title", ({ proof, health }) => {
    health.result.display_title = proof.step.name;
    proof.step.name = proof.step.name.replace("30 at", "99 at");
  }, /does not identify/],
  ["superseded deploy", ({ proof }) => { proof.step.conclusion = "skipped"; }, /does not identify/],
  ["duplicate marker", ({ health, proof }) => { health.jobs[0].steps.push(proof.step); }, /one deployment marker/],
  ["CI bytes changed", ({ input }) => { input.staticManifest = Buffer.concat([input.staticManifest, Buffer.from("\n")]); },
    /Different static manifest/],
  ["partial list", ({ pages }) => { pages.listing.total_count++; }, /Incomplete artifacts/],
  ["wrong ZIP digest", ({ ci }) => { ci.listing.artifacts[0].digest = ""; }, /digest mismatch/],
  ["expired ZIP", ({ ci }) => { ci.listing.artifacts[1].expired = true; }, /expired artifact/],
  ["wrong Pages manifest", ({ pagesRecord }) => { pagesRecord.manifestSha256 = sha256("other"); }, /Pages readback/],
  ["wrong CI run", ({ record }) => { record.ciRun.id++; }, /Container readback/],
  ["wrong registry image", ({ record }) => { record.image = image.replaceAll("ab".repeat(32), "bc".repeat(32)); },
    /Container readback/],
  ["different signing invocation", ({ proof }) => { proof.invocation += "1"; }, /attestation/],
  ["stale scanner", ({ scanner }) => { scanner.timestamp = "2026-12-11T16:30:00.000Z"; }, /Health does not/],
  ["different scanner revision", ({ scanner }) => { scanner.deployment = tree; }, /Health does not/],
  ["changed live schema", ({ schema }) => { schema.type = "array"; }, /differs from the tested export/],
  ["monitor bypass", ({ ingress }) => { ingress.checks.monitorBypassUsed = true; }, /public ingress/]
]) {
  test(`refuses ${scenario}`, () => {
    const sample = fixture();
    mutate(sample);
    assert.throws(sample.verify, reason);
  });
}

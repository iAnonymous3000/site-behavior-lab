#!/usr/bin/env node
// The release commit is also the dispatch revision. A separate read-only
// job runs this copy with no installed packages or preparation outputs
// loaded as executable code. All Git paths below are verifier constants.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { REPOSITORY, run } from "./production-ci-lib.mjs";
import { sha256 } from "./published-container-lib.mjs";
import { STATIC_EVIDENCE } from "./published-pages-lib.mjs";
import { readers, verifyReleaseProduction } from "./verify-release-production.mjs";
import { v1ReleaseTarget } from "./release-versions.mjs";
import { V1_BINDING_PATH, V1_FORMAL_VERIFICATION_REPORT_PATH, V1_FORMAL_VERIFICATION_BUNDLE_PATH,
  parseV1CiInvocation } from "./v1-release-contract.mjs";

const git = (...args) => run("git", args);
const api = endpoint => JSON.parse(run("gh", ["api", `repos/${REPOSITORY}/${endpoint}`]));
const fullSha = /^[0-9a-f]{40}$/;
const positive = /^[1-9]\d*$/;
const digest = /^[0-9a-f]{64}$/;

export function requireSignedInvocation(results, id, attempt, hash) {
  const expected = `https://github.com/${REPOSITORY}/actions/runs/${id}/attempts/${attempt}`;
  assert.ok(Array.isArray(results) && results.some(result =>
    result?.verificationResult?.statement?.predicate?.runDetails?.metadata?.invocationId === expected &&
    result.verificationResult.statement.subject?.some(subject => subject.digest?.sha256 === hash)),
  "No matching signature from the selected CI attempt");
}

// The detached, unprivileged readiness check also verifies all three signed
// bundles. Here we select C independently from immutable, externally pinned
// bytes and bind its CI success to the same formal report and invocation.
export function candidateFromBinding(release, selection, version, read = file => git("show", `${release}:${file}`)) {
  const target = v1ReleaseTarget(version);
  assert.ok(target, "Unsupported investigative-v1 version");
  assert.match(selection, digest);
  const bytes = read(V1_BINDING_PATH);
  assert.equal(sha256(bytes), selection, "Changed release binding");
  const binding = JSON.parse(bytes);
  assert.equal(binding.repository, REPOSITORY);
  assert.equal(binding.artifactKind, "site-behavior-v1-release-binding");
  assert.equal(binding.targetRelease, target, "Candidate binding targets a different release");
  assert.match(binding.candidateCommit, fullSha);
  assert.notEqual(release, binding.candidateCommit);
  assert.match(binding.candidateTree, fullSha);
  const checked = file => {
    const rows = binding.evidence.filter(row => row.path === file);
    assert.equal(rows.length, 1);
    const body = read(file);
    assert.equal(sha256(body), rows[0].sha256, "Changed candidate evidence");
    return body;
  };
  const invocation = parseV1CiInvocation(checked(V1_FORMAL_VERIFICATION_BUNDLE_PATH), {
    artifactPath: V1_FORMAL_VERIFICATION_REPORT_PATH,
    artifactSha256: sha256(checked(V1_FORMAL_VERIFICATION_REPORT_PATH)),
    candidateCommit: binding.candidateCommit
  });
  return { ...invocation, commit: binding.candidateCommit, tree: binding.candidateTree };
}

export function authenticateCi({ run, items, receipts }, attest, expectedAttempt) {
  if (expectedAttempt) assert.equal(String(run.run_attempt), expectedAttempt, "Wrong signed CI attempt");
  // This is a release requirement beyond the historical deployment readback.
  // In particular a nominally green browser job that skipped either step fails.
  for (const name of ["Rehearse v1 qualification without release authority", "Smoke test"]) {
    const matches = items.filter(job => job.name === "Chromium Smoke Test")
      .flatMap(job => job.steps.filter(step => step.name === name));
    assert.ok(matches.length === 1 && matches[0].status === "completed" && matches[0].conclusion === "success",
      "Missing release rehearsal or Chromium acceptance step");
  }
  for (const [filename, bytes] of Object.entries(receipts)) {
    requireSignedInvocation(attest(bytes, run.head_sha, filename), run.id, run.run_attempt, sha256(bytes));
  }
}

function checkDeployment({ commit, tree, runId, runAttempt }) {
  assert.match(commit, fullSha);
  assert.match(runId, positive);
  if (tree) assert.equal(git("rev-parse", `${commit}^{tree}`).trim(), tree);
  console.log("Checking signed CI artifacts and production evidence for", commit, "CI run", runId);
  const io = readers();
  let manifest;
  const result = verifyReleaseProduction({ commit, ciRun: Number(runId) }, io, ci => {
    authenticateCi(ci, io.attest, runAttempt);
    manifest = JSON.parse(ci.receipts[STATIC_EVIDENCE]).artifacts[0].manifestSha256;
  });
  assert.match(manifest, digest);
  console.log("Verified CI, deployment and health", result);
  return { manifest, image: result.image, worker: result.workerBundleSha256 };
}

// Match prepare and attest while keeping the dispatch inputs independent
// of all prepare outputs. The selected SHA must still match exactly.
export function requestedRelease(env) {
  const commit = (env.REQUESTED_SHA ?? "").replace(/\s/g, "");
  const version = (env.REQUESTED_VERSION ?? "").replace(/\s/g, "");
  assert.match(commit, fullSha);
  assert.equal(commit, env.RELEASE_SHA);
  if (!v1ReleaseTarget(version)) assert.match(version, /^0\.\d+\.\d+(-[-0-9A-Za-z.]+)?$/);
  return version;
}

function main(env) {
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY);
  const release = env.RELEASE_SHA;
  const runId = env.CI_RUN_ID;
  const version = requestedRelease(env);
  assert.match(runId, positive);
  if (v1ReleaseTarget(version)) {
    console.log("Checking the source selected by the external binding digest");
    const candidate = candidateFromBinding(release, env.BINDING_DIGEST, version);
    git("merge-base", "--is-ancestor", candidate.commit, release);
    checkDeployment(candidate);
  }
  const { manifest, image, worker } = checkDeployment({ commit: release, runId });
  console.log("Confirming the current production revision");
  assert.equal(api("git/ref/heads/production").object.sha, release, "Production has moved");
  appendFileSync(env.GITHUB_OUTPUT, `manifest=${manifest}\nimage=${image}\nworker_sha256=${worker}\nci_run_id=${runId}\n`);
}

if (import.meta.main) {
  try {
    main(process.env);
  } catch {
    // Do not print GitHub response bodies, logs, or assertion diffs.
    console.error("Release refused. Could not verify the selected CI, deployment and health evidence.");
    process.exitCode = 1;
  }
}

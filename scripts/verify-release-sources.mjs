#!/usr/bin/env node
// The release commit is also the dispatch revision. A separate read-only
// job runs this copy with no installed packages or preparation outputs
// loaded as executable code. All Git paths below are verifier constants.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { REPOSITORY, run } from "./production-ci-lib.mjs";
import { sha256 } from "./published-container-lib.mjs";
import { STATIC_EVIDENCE } from "./published-pages-lib.mjs";
import { readers, Refusal, verifyReleaseProduction } from "./verify-release-production.mjs";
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
  new Refusal("No matching signature from the selected CI attempt"));
}

// The detached, unprivileged readiness check also verifies all three signed
// bundles. Here we select C independently from immutable, externally pinned
// bytes and bind its CI success to the same formal report and invocation.
export function candidateFromBinding(release, selection, version, read = file => git("show", `${release}:${file}`)) {
  const target = v1ReleaseTarget(version);
  assert.ok(target, new Refusal("Unsupported investigative-v1 version"));
  assert.match(selection, digest, new Refusal("Invalid release binding digest"));
  const bytes = read(V1_BINDING_PATH);
  assert.equal(sha256(bytes), selection, new Refusal("Changed release binding"));
  const binding = JSON.parse(bytes);
  assert.equal(binding.repository, REPOSITORY, new Refusal("Wrong release binding repository"));
  assert.equal(binding.artifactKind, "site-behavior-v1-release-binding", new Refusal("Wrong release binding type"));
  assert.equal(binding.targetRelease, target, new Refusal("Candidate binding targets a different release"));
  assert.match(binding.candidateCommit, fullSha, new Refusal("Invalid candidate revision"));
  assert.notEqual(release, binding.candidateCommit, new Refusal("Candidate and release revisions must be distinct"));
  assert.match(binding.candidateTree, fullSha, new Refusal("Invalid candidate tree"));
  const checked = file => {
    const rows = binding.evidence.filter(row => row.path === file);
    assert.equal(rows.length, 1, new Refusal("Missing or duplicate candidate evidence"));
    const body = read(file);
    assert.equal(sha256(body), rows[0].sha256, new Refusal("Changed candidate evidence"));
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
  if (expectedAttempt) assert.equal(String(run.run_attempt), expectedAttempt, new Refusal("Wrong signed CI attempt"));
  // This is a release requirement beyond the historical deployment readback.
  // In particular a nominally green browser job that skipped either step fails.
  for (const name of ["Rehearse v1 qualification without release authority", "Smoke test"]) {
    const matches = items.filter(job => job.name === "Chromium Smoke Test")
      .flatMap(job => job.steps.filter(step => step.name === name));
    assert.ok(matches.length === 1 && matches[0].status === "completed" && matches[0].conclusion === "success",
      new Refusal("Missing release rehearsal or Chromium acceptance step"));
  }
  for (const [filename, bytes] of Object.entries(receipts)) {
    requireSignedInvocation(attest(bytes, run.head_sha, filename), run.id, run.run_attempt, sha256(bytes));
  }
}

function checkDeployment({ commit, tree, runId, runAttempt }) {
  assert.match(commit, fullSha, new Refusal("Invalid CI revision"));
  assert.match(runId, positive, new Refusal("Invalid CI run ID"));
  if (tree) assert.equal(git("rev-parse", `${commit}^{tree}`).trim(), tree, new Refusal("Candidate tree does not match the binding"));
  console.log("Checking signed CI artifacts and production evidence for", commit, "CI run", runId);
  const io = readers();
  let manifest;
  const result = verifyReleaseProduction({ commit, ciRun: Number(runId) }, io, ci => {
    authenticateCi(ci, io.attest, runAttempt);
    manifest = JSON.parse(ci.receipts[STATIC_EVIDENCE]).artifacts[0].manifestSha256;
  });
  assert.match(manifest, digest, new Refusal("Invalid static manifest digest"));
  console.log("Verified CI, deployment and health", result);
  return { manifest, image: result.image, worker: result.workerBundleSha256 };
}

// Match prepare and attest while keeping the dispatch inputs independent
// of all prepare outputs. The selected SHA must still match exactly.
export function requestedRelease(env) {
  const commit = (env.REQUESTED_SHA ?? "").replace(/\s/g, "");
  const version = (env.REQUESTED_VERSION ?? "").replace(/\s/g, "");
  assert.match(commit, fullSha, new Refusal("Invalid requested revision"));
  assert.equal(commit, env.RELEASE_SHA, new Refusal("Requested revision differs from release revision"));
  if (!v1ReleaseTarget(version)) assert.match(version, /^0\.\d+\.\d+(-[-0-9A-Za-z.]+)?$/, new Refusal("Invalid requested version"));
  return version;
}

function main(env) {
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY, new Refusal("Wrong repository"));
  const release = env.RELEASE_SHA;
  const runId = env.CI_RUN_ID;
  const version = requestedRelease(env);
  assert.match(runId, positive, new Refusal("Invalid CI run ID"));
  if (v1ReleaseTarget(version)) {
    console.log("Checking the source selected by the external binding digest");
    const candidate = candidateFromBinding(release, env.BINDING_DIGEST, version);
    git("merge-base", "--is-ancestor", candidate.commit, release);
    checkDeployment(candidate);
  }
  const { manifest, image, worker } = checkDeployment({ commit: release, runId });
  console.log("Confirming the current production revision");
  assert.equal(api("git/ref/heads/production").object.sha, release, new Refusal("Production has moved"));
  appendFileSync(env.GITHUB_OUTPUT, `manifest=${manifest}\nimage=${image}\nworker_sha256=${worker}\nci_run_id=${runId}\n`);
}

export function sourceRefusalMessage(error) {
  // Arbitrary errors can include GitHub responses, command lines and assertion diffs.
  return error instanceof Refusal
    ? error.message.split(/[\r\n]/, 1)[0]
    : "Could not verify the selected CI, deployment and health evidence.";
}

if (import.meta.main) {
  try {
    main(process.env);
  } catch (error) {
    console.error("Release refused.", sourceRefusalMessage(error));
    process.exitCode = 1;
  }
}

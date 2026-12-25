import assert from "node:assert/strict";
import test from "node:test";
import { authenticateCi, candidateFromBinding, requestedRelease, sourceRefusalMessage } from "./verify-release-sources.mjs";
import { v1CiBundleFixture } from "../lib/v1-ci-bundle-fixture.ts";
import { REPOSITORY } from "./production-ci-lib.mjs";
import { sha256 } from "./published-container-lib.mjs";
import { V1_BINDING_PATH, V1_FORMAL_VERIFICATION_BUNDLE_PATH as bundle,
  V1_FORMAL_VERIFICATION_REPORT_PATH as subject } from "./v1-release-contract.mjs";
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

test("only the verifier's refusal labels reach release logs", () => {
  const privateValue = "private-response-canary";
  for (const error of [new Error(privateValue), new assert.AssertionError({ actual: privateValue, expected: "ok" })]) {
    assert.doesNotMatch(sourceRefusalMessage(error), /private-response-canary/);
  }
  assert.throws(() => requestedRelease({ REQUESTED_SHA: privateValue }), error =>
    sourceRefusalMessage(error) === "Invalid requested revision");
});

test("release source validation normalizes the original dispatch inputs and rejects different revisions", () => {
  const sha = "a".repeat(40);
  const env = { RELEASE_SHA: sha, REQUESTED_SHA: sha + " ", REQUESTED_VERSION: "\t1.0.1\n" };
  assert.equal(requestedRelease(env), "1.0.1");
  assert.equal(requestedRelease({ ...env, REQUESTED_VERSION: " 0.1.0-beta " }), "0.1.0-beta");
  for (const change of [{ REQUESTED_SHA: "b".repeat(40) }, { REQUESTED_VERSION: "1.0.1x" },
    { REQUESTED_SHA: "" }, { REQUESTED_VERSION: "" }]) {
    assert.throws(() => requestedRelease({ ...env, ...change }));
  }
});

const commit = "a".repeat(40);
const release = "b".repeat(40);
const tree = "c".repeat(40);

test("read candidate CI only from the externally selected binding and its exact evidence", t => {
  const root = mkdtempSync(path.join(tmpdir(), "release-ci-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.dirname(path.join(root, subject)), { recursive: true });
  writeFileSync(path.join(root, subject), "{}");
  const contents = { [subject]: "{}", [bundle]: v1CiBundleFixture(root, commit, subject) };
  const makeBinding = targetRelease => JSON.stringify({
    repository: REPOSITORY, artifactKind: "site-behavior-v1-release-binding", targetRelease,
    candidateCommit: commit, candidateTree: tree,
    evidence: Object.entries(contents).map(([path, value]) => ({ path, sha256: sha256(value) }))
  });
  const binding = makeBinding("1.0.1");
  const read = file => file === V1_BINDING_PATH ? binding : contents[file];
  const parse = () => candidateFromBinding(release, sha256(binding), "1.0.1", read);
  assert.deepEqual(parse(), { commit, tree, runId: "12345", runAttempt: "2" });
  assert.throws(() => candidateFromBinding(release, sha256(binding + " "), "1.0.1", read), /Changed release binding/);
  assert.throws(() => candidateFromBinding(commit, sha256(binding), "1.0.1", read));
  assert.throws(() => candidateFromBinding(release, sha256(binding), "1.0.0", read), /different release/);
  assert.throws(() => candidateFromBinding(release, sha256(binding), "1.1.0", read), /Unsupported/);
  const initial = makeBinding("1.0.0");
  for (const version of ["1.0.0", "1.0.0-rc.1"]) {
    assert.deepEqual(candidateFromBinding(release, sha256(initial), version,
      file => file === V1_BINDING_PATH ? initial : contents[file]), parse());
  }
  for (const key of [subject, bundle]) {
    const original = contents[key];
    contents[key] += " ";
    assert.throws(parse, /Changed candidate evidence/);
    contents[key] = original;
  }
});

test("require the actual rehearsal and browser steps plus both signatures from this attempt", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const smoke = workflow.slice(workflow.indexOf("\n  smoke:"), workflow.indexOf("\n  action-smoke:"));
  const steps = [...smoke.matchAll(/^      - name: (.*)$/gm)].map(([, name]) =>
    ({ name, status: "completed", conclusion: "success" }));
  assert.match(smoke, /run: npm run release:rehearse/);
  assert.match(smoke, /npm run test:smoke\b/);
  const ci = { run: { id: 123, run_attempt: 2, head_sha: commit },
    items: [{ name: "Chromium Smoke Test", steps }], receipts: { pages: Buffer.from("site"), scanner: Buffer.from("scanner") } };
  const calls = [];
  const sign = (bytes, sha, file) => {
    assert.equal(sha, commit);
    calls.push(file);
    return [{ verificationResult: { statement: {
      subject: [{ digest: { sha256: sha256(bytes) } }],
      predicate: { runDetails: { metadata: { invocationId: `https://github.com/${REPOSITORY}/actions/runs/123/attempts/2` } } }
    } } }];
  };
  authenticateCi(ci, sign, "2");
  assert.deepEqual(calls, ["pages", "scanner"]);
  assert.throws(() => authenticateCi(ci, sign, "1"), /Wrong signed CI attempt/);
  assert.throws(() => authenticateCi(ci, () => []), /matching signature/);
  assert.throws(() => authenticateCi(ci, () => sign(Buffer.from("other"), commit, "other")), /matching signature/);
  ci.run.run_attempt = 3;
  assert.throws(() => authenticateCi(ci, sign), /matching signature/);
  ci.run.run_attempt = 2;
  for (const step of steps.filter(s => s.name.startsWith("Rehearse") || s.name === "Smoke test")) {
    step.conclusion = "skipped";
    assert.throws(() => authenticateCi(ci, sign), /rehearsal or Chromium/);
    step.conclusion = "success";
  }
});

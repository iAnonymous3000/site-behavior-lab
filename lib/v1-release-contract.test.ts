import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { removeFixtureTree, runFixtureGit } from "./git-fixture";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { pathToFileURL } from "node:url";
import * as canonical from "./measurement-candidate-binding";
import { v1CiBundleFixture } from "./v1-ci-bundle-fixture";
import { buildCorpusStats } from "./corpus-stats-builder";
import * as corpusSchema from "./corpus-stats";

// Test seams replace only external authentication; Git and bytes remain real.
type Any = any;
const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<Any>;
const contract = () => nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/v1-release-contract.mjs")).href);
const hash = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const serialize = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const manifest = () => JSON.parse(readFileSync(path.join(process.cwd(), "RELEASE_READINESS.json"), "utf8"));
// The two gates this contract defers: the research programmes. The research
// programme's own binding reads these records, so they stay exactly as they are.
const DEFERRALS: [string, string][] = [["detector-calibration", "calibration"], ["aa-repeatability", "aa-study"]];
// The two operator gates 1.0 deferred until 2026-11-11 and then removed.
const REMOVED_OPERATOR_DEFERRALS = ["egress-backstop", "log-retention"];
const FV_REPORT = "research/measurement-candidate/site-behavior-lab-formal-verification-report.json";
const FV_BUNDLE = "research/measurement-candidate/formal-verification-report.bundle.json";
const CI_SUBJECTS = [
  [canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH, canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH],
  [canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH, canonical.MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH],
  [FV_REPORT, FV_BUNDLE]
] as const;
const FV_UNVERIFIED = "the formal verification report's Sigstore bundle was not verified for this subject at the candidate commit";

// The report's own module, loaded once: the fixture below builds a report with
// the builder the producer uses, so the two cannot drift.
let fv: Any;
before(async () => {
  fv = await nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/formal-verification-report-lib.mjs")).href);
});

/** The records of a run that meets every required suite exactly at its pinned minimums. */
function requiredSuiteRecords(): Any[] {
  return manifest().gates["formal-verification"].requiredSuites.map((suite: Any) => ({
    id: suite.id,
    counts: { tests: suite.minimumTests, passed: suite.minimumTests, failed: 0, cancelled: 0, skipped: 0, todo: 0, expectedFailures: 0, skippedSuites: 0, todoSuites: 0, failedSuites: 0 },
    tests: Array.from({ length: suite.minimumTests }, (_, index) => ({ name: `test ${String(index).padStart(4, "0")}`, outcome: "passed" })),
    variants: Array.from({ length: suite.minimumVariants }, (_, index) => ({ variant: `variant ${String(index).padStart(4, "0")}`, property: "the property", caughtBy: "the property" }))
  }));
}

function fixture(t: { after: (callback: () => void) => void }, atCandidate: Record<string, unknown> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-v1-contract-"));
  t.after(() => removeFixtureTree(root));
  let gitMoment = "2026-09-06T10:07:00Z";
  const git = (...args: string[]) => runFixtureGit(root, args, {
    GIT_AUTHOR_DATE: gitMoment, GIT_COMMITTER_DATE: gitMoment
  }).trim();
  const write = (relative: string, value: unknown) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), typeof value === "string" ? value : serialize(value));
  };
  const commit = (message: string) => { git("add", "."); git("commit", "-m", message); return git("rev-parse", "HEAD"); };
  git("init", "-b", "main"); git("config", "user.name", "Fixture Maintainer"); git("config", "user.email", "fixture@example.test");
  write("RELEASE_READINESS.json", { ...manifest(), targetRelease: "1.0.0" });
  write("release-policy.json", { status: "released", version: "1.0.0", releaseTag: "v1.0.0" });
  write("app.js", "source version one\n");
  write("research/ops-receipts/r2-lifecycle-readback.json", { historical: true });
  // A test may place a file in the candidate itself, to bind it later.
  for (const [relative, value] of Object.entries(atCandidate)) write(relative, value);
  const candidate = commit("Candidate");
  const candidateTree = git("rev-parse", "HEAD^{tree}");
  gitMoment = "2026-09-06T10:10:00Z";
  const evidence: Any[] = [];
  const add = (relative: string, category: string, value: unknown) => {
    write(relative, value);
    evidence.push({ category, path: relative, change: "added", sha256: hash(readFileSync(path.join(root, relative))) });
  };
  add(canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH, "container-evidence", { fixture: "source" });
  add(canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH, "container-attestation",
    v1CiBundleFixture(root, candidate, canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH));
  add(canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH, "container-package-inventory", { fixture: "inventory" });
  add(canonical.MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH, "container-package-attestation",
    v1CiBundleFixture(root, candidate, canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH));
  // No operator gate is live. The two deferred to 1.1 are bound by the tests
  // that exercise a carrier presenting their evidence anyway.
  add(`research/ops-receipts/release-tag-governance/${"a".repeat(64)}.json`, "release-tag-governance-receipt", { fixture: "governance" });
  // The execution report CI would have signed at the candidate, and its bundle.
  const report: Any = fv.buildFormalVerificationReport({ commit: candidate, tree: candidateTree, suites: requiredSuiteRecords() });
  add(FV_REPORT, "formal-verification-report", report);
  add(FV_BUNDLE, "formal-verification-attestation", v1CiBundleFixture(root, candidate, FV_REPORT));
  const replaceBundle = (bundle: string, value: string) => {
    write(bundle, value);
    evidence.find((e) => e.path === bundle).sha256 = hash(readFileSync(path.join(root, bundle)));
  };
  /** Replace the bound report's bytes, keeping its binding entry true to them. */
  const rewriteReport = (value: unknown) => {
    write(FV_REPORT, value);
    evidence.find((e) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(root, FV_REPORT)));
  };
  const bind = () => {
    const value = { schemaVersion: 1, artifactKind: "site-behavior-v1-release-binding", repository: "iAnonymous3000/site-behavior-lab", targetRelease: "1.0.0", candidateCommit: candidate, candidateTree, evidence };
    write("research/v1-release-binding.json", value);
    commit("Retain release evidence");
    return value;
  };
  const calls: Any[] = [];
  const instruments = { ...canonical,
    verifySourceEvidenceManifest: (value: unknown, c: string, tree: string, repo: string) => {
      assert.deepEqual(value, { fixture: "source" }); assert.equal(c, candidate); assert.equal(tree, candidateTree); assert.equal(repo, "iAnonymous3000/site-behavior-lab"); return { fixture: "container" };
    },
    verifyContainerPackageInventory: (value: unknown, c: string, container: unknown) => {
      assert.deepEqual(value, { fixture: "inventory" }); assert.equal(c, candidate); assert.deepEqual(container, { fixture: "container" });
    }
  };
  return { root, candidate, candidateTree, git, write, commit, add, bind, evidence, instruments, calls, report, rewriteReport, replaceBundle,
    options: { attestationVerifier: (request: Any) => { calls.push(request); } } };
}

test("v1 scope cannot silently lose gates or claim the deferred capability", async () => {
  const c = await contract();
  assert.deepEqual(c.v1ProfileProblems(manifest()), []);
  for (const id of Object.keys(manifest().gates)) {
    const m = manifest(); delete m.gates[id];
    assert.ok(c.v1ProfileProblems(m).length, id);
  }
  const m = manifest(); m.releaseProfile = "anything-goes";
  assert.ok(c.v1ProfileProblems(m).length);
  m.releaseProfile = "investigative-v1"; delete m.deferredGates["aa-repeatability"];
  assert.ok(c.v1ProfileProblems(m).length);
  for (const targetRelease of ["1.0.0", "1.0.1", "1.0.11"]) {
    assert.deepEqual(c.v1ProfileProblems({ ...manifest(), targetRelease }), []);
  }
  for (const targetRelease of ["1.1.0", "1.0.0-rc.1", "1.0.01", "1.0.1-rc.1", "0.6.0", ["1.0.1"], null]) {
    assert.ok(c.v1ProfileProblems({ ...manifest(), targetRelease }).length);
  }
});

test("the live readiness CLI cannot qualify a shortened gate list as a historical manifest", async (t) => {
  const { evaluateReleaseReadiness } = await releaseLib();
  const root = mkdtempSync(path.join(tmpdir(), "sbl-readiness-profile-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "RELEASE_READINESS.json");
  const cli = path.resolve("scripts/release-readiness.mjs");
  const m = manifest();
  delete m.releaseProfile;
  m.decisions = { v1EvidenceScope: m.decisions.v1EvidenceScope };
  m.gates = { "decisions-approved": { kind: "decisions", requiredDecisions: ["v1EvidenceScope"] } };
  writeFileSync(file, serialize(m));
  // Historical callers can still evaluate a self-contained set of gates.
  assert.equal(evaluateReleaseReadiness(root).ready, true);
  for (const mode of ["--report", "--check"]) {
    const run = spawnSync(process.execPath, [cli, mode], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, mode === "--check" ? 1 : 0, run.stderr);
    assert.match(run.stdout, /must declare releaseProfile "investigative-v1"/);
    assert.match(run.stdout, /NOT READY \(invalid manifest, no gates evaluated\)/);
  }
  // Naming the profile restores the full contract, even on the same input.
  m.releaseProfile = "investigative-v1";
  writeFileSync(file, serialize(m));
  const result = evaluateReleaseReadiness(root, Date.now(), { requireV1Profile: true });
  assert.equal(result.ready, false);
  assert.ok(result.manifestProblems.some((p: string) => p.includes("complete gate set")));
});

test("each governed decision must remain in both the v1 manifest and the gate's list", async () => {
  const { v1ProfileProblems } = await contract();
  const original = manifest();
  const names = original.gates["decisions-approved"].requiredDecisions;
  assert.deepEqual(v1ProfileProblems(original), []);
  for (const name of names) {
    const m = structuredClone(original);
    m.gates["decisions-approved"].requiredDecisions = names.filter((other: string) => other !== name);
    const missing = (value: Any) => assert.ok(v1ProfileProblems(value).some((p: string) => p.includes(name)), name);
    missing(m);
    delete m.decisions[name];
    missing(m);
    m.gates["decisions-approved"].requiredDecisions = names;
    missing(m);
  }
  const duplicate = structuredClone(original);
  duplicate.gates["decisions-approved"].requiredDecisions.push(names[0]);
  assert.ok(v1ProfileProblems(duplicate).length);
});

test("the decision gate preserves the exact historical calibration approval, including who and when", async (t) => {
  const { evaluateReleaseReadiness } = await releaseLib();
  const original = manifest();
  const history = JSON.parse(readFileSync("docs/release-gate-history/research-program-2026-09-05.json", "utf8"));
  const policy = original.decisions.calibrationCensoringPolicy;
  assert.deepEqual(policy.superseded, history.decisions.calibrationCensoringPolicy.superseded);

  // Run the real decision evaluator alone, with both pinned artifacts.
  const root = mkdtempSync(path.join(tmpdir(), "sbl-decisions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const { policyArtifactPath } of [policy, policy.superseded]) {
    const target = path.join(root, policyArtifactPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(policyArtifactPath));
  }
  const check = (change: { decidedBy?: string; decidedAt?: string }) => {
    const m = structuredClone(original);
    delete m.releaseProfile;
    m.gates = { "decisions-approved": m.gates["decisions-approved"] };
    Object.assign(m.decisions.calibrationCensoringPolicy.superseded, change);
    writeFileSync(path.join(root, "RELEASE_READINESS.json"), serialize(m));
    return evaluateReleaseReadiness(root).gates[0];
  };
  const control = check({});
  assert.equal(control.status, "pass", control.reasons.join(" "));
  for (const change of [{ decidedBy: "Another Reviewer" }, { decidedAt: "2026-08-02T22:10:01.000Z" }]) {
    const gate = check(change);
    assert.equal(gate.status, "fail");
    assert.match(gate.reasons.join(" "), /exact historical approval tuple/);
  }
});

test("each deferral is held by name: a dropped, retargeted, hollow or doubled record is refused", async () => {
  const c = await contract();
  const refusal = (mutate: (m: Any) => void): string[] => { const m = manifest(); mutate(m); return c.v1ProfileProblems(m); };
  const GATE_SET = "investigative-v1 must retain its complete gate set and kinds";
  assert.deepEqual(c.v1ProfileProblems(manifest()), [], "the committed manifest with both deferrals is the accepted contract");
  assert.deepEqual(Object.keys(manifest().deferredGates), DEFERRALS.map(([id]) => id), "the two research programmes are deferred, and nothing else");
  for (const [id, kind] of DEFERRALS) {
    assert.equal(Object.hasOwn(manifest().gates, id), false, id);
    const retain = `${id} must retain its explicit 1.1 deferral`;
    const doubled = `${id} is deferred to 1.1 and must not also be a live gate`;
    assert.equal(manifest().deferredGates[id].kind, kind);
    // Absent from both places: the gate would simply vanish from 1.0 and 1.1.
    assert.deepEqual(refusal((m) => { delete m.deferredGates[id]; }), [retain]);
    assert.deepEqual(refusal((m) => { delete m.deferredGates; }).filter((p) => p.startsWith(`${id} `)), [retain]);
    for (const deferredTo of ["1.0.0", "1.2.0", "", undefined, null]) {
      assert.deepEqual(refusal((m) => { m.deferredGates[id].deferredTo = deferredTo; }), [retain], `deferredTo ${String(deferredTo)}`);
    }
    for (const reason of ["", " ", undefined, null, 7]) {
      assert.deepEqual(refusal((m) => { m.deferredGates[id].reason = reason; }), [retain], `reason ${JSON.stringify(reason)}`);
    }
    assert.deepEqual(refusal((m) => { m.deferredGates[id].kind = "review-ledger"; }), [retain]);
    // Put back without removing its deferral: one gate cannot be both.
    assert.deepEqual(refusal((m) => { m.gates[id] = { ...m.deferredGates[id] }; }), [GATE_SET, doubled]);
    // Put back and the record dropped: restoring the gate takes the reviewed
    // edit to the contract itself, never a manifest edit alone.
    assert.deepEqual(refusal((m) => { m.gates[id] = { ...m.deferredGates[id] }; delete m.deferredGates[id]; }), [GATE_SET, retain, doubled]);
  }
});

// The gates this contract no longer has. Each row is a gate's id, its kind, and
// the evidence a carrier bound for it, as [path, category]. None is a 1.0 gate
// now and none is deferred: the row is here so that putting one back takes the
// reviewed edit to scripts/v1-release-contract.mjs, never a manifest edit or a
// carrier that binds its old evidence.
const REMOVED_GATES: [string, string, [string, string][]][] = [
  // A ledger of human license determinations for the third-party inventory.
  // No row of it was ever reviewed. The inventory and its own check remain.
  ["legal-review", "review-ledger", [["THIRD_PARTY_REVIEWS.json", "review-ledger"]]],
  // A ledger of human license determinations for the container image's OS
  // packages. No row of it was ever reviewed. The signed package inventory
  // and its attestation remain bound.
  ["container-package-review", "container-package-review", [["CONTAINER_IMAGE_PACKAGE_REVIEWS.json", "container-package-review"]]],
  // An operator's attestation that the license review of the image was
  // complete and its distribution obligations met.
  ["container-image-licensing", "operator-attestation", [
    ["research/ops-evidence/container-image-licensing.json", "operator-evidence"],
    ["research/ops-receipts/container-image-licensing-attestation.json", "operator-attestation"]
  ]],
  // A named human's review of five reports against that human's own
  // references, with the reports and references it cited. The contract no
  // longer admits any path under research/v1-qualification.
  ["mode-qualification", "mode-qualification", [
    ["research/v1-qualification/review.json", "mode-qualification"],
    ["research/v1-qualification/single-observation/report.json", "qualification-report"],
    ["research/v1-qualification/single-observation/reference.txt", "qualification-reference"],
    ["research/v1-qualification/single-observation/review-evidence.json", "qualification-reference"]
  ]],
  // A receipt of the storage provider's lifecycle rules, read back before the
  // release. The application's own retention is held by its own tests.
  ["r2-lifecycle", "lifecycle-receipt", [["research/ops-receipts/v1-r2-lifecycle-readback.json", "lifecycle-receipt"]]],
  // An operator's attestation of the provider's rate rules on the two
  // admission routes, over a captured receipt. The scanner's own admission
  // limits are in code and held by their own tests.
  ["waf-ceilings", "operator-attestation", [
    ["research/ops-evidence/waf-ceilings.json", "operator-evidence"],
    ["research/ops-receipts/waf-ceilings-attestation.json", "operator-attestation"]
  ]],
  // The two operator gates that were deferred to 1.1 because neither could
  // pass as written on this platform. Their records are gone too: 1.0 neither
  // requires nor defers them, and says what it does not verify in its
  // documents instead.
  ...REMOVED_OPERATOR_DEFERRALS.map((id): [string, string, [string, string][]] => [id, "operator-attestation", [
    [`research/ops-evidence/${id}.json`, "operator-evidence"],
    [`research/ops-receipts/${id}-attestation.json`, "operator-attestation"]
  ]])
];

test("a removed gate cannot return by a manifest edit, live or deferred, and the binding admits none of its evidence", async (t) => {
  const c = await contract();
  const refusal = (mutate: (m: Any) => void): string[] => { const m = manifest(); mutate(m); return c.v1ProfileProblems(m); };
  const GATE_SET = "investigative-v1 must retain its complete gate set and kinds";
  const UNSUPPORTED = "v1 binding has an unsupported or duplicate evidence entry";
  // The fixture's own carrier verifies, so each refusal below is the added entry's.
  const control = fixture(t); control.bind();
  assert.equal(c.verifyV1ReleaseBinding(control.root, control.instruments, control.options).candidateCommit, control.candidate);
  assert.ok(REMOVED_GATES.length > 0);
  for (const [id, kind, evidence] of REMOVED_GATES) {
    const notDeferred = `${id} is not a gate this contract defers`;
    assert.equal(Object.hasOwn(c.V1_GATES, id), false, `${id} is pinned by the contract`);
    assert.equal(Object.hasOwn(manifest().gates, id), false, `${id} is a live gate of the committed manifest`);
    assert.equal(Object.hasOwn(manifest().deferredGates ?? {}, id), false, `${id} is deferred by the committed manifest`);
    const gate = { kind, title: "Put back by a manifest edit" };
    const record = { ...gate, deferredTo: "1.1.0", deferredBy: "Fixture Maintainer", deferredAt: "2026-09-06T10:00:00.000Z", reason: "Put back as a deferral." };
    assert.deepEqual(refusal((m) => { m.gates[id] = gate; }), [GATE_SET], `${id} live`);
    assert.deepEqual(refusal((m) => { m.deferredGates = { ...m.deferredGates, [id]: record }; }), [notDeferred], `${id} deferred`);
    assert.deepEqual(refusal((m) => { m.gates[id] = gate; m.deferredGates = { ...m.deferredGates, [id]: record }; }), [GATE_SET, notDeferred], `${id} live and deferred`);
    assert.ok(evidence.length > 0, `${id} names no evidence, so its binding refusal shows nothing`);
    for (const [relative, category] of evidence) {
      const f = fixture(t);
      f.add(relative, category, { fixture: id }); f.bind();
      assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), (error: Error) => error.message === UNSUPPORTED, `${relative} as ${category}`);
      assert.equal(f.calls.length, 0, "nothing is sent for authentication from a carrier that binds it");
    }
  }
});

test("the binding admits no hosted evidence archive, because no gate of this contract reads one", async (t) => {
  const c = await contract();
  const UNSUPPORTED = "v1 binding has an unsupported or duplicate evidence entry";
  // The archives authenticated the lifecycle receipt and the WAF capture, and
  // the soak of a durable activation that this profile keeps off. An admitted
  // archive would be post-candidate bytes that nothing examines.
  for (const profile of ["lifecycle", "waf-ceilings", "durable-soak", "staging-teardown"]) {
    for (const file of ["context.json", "attestation.bundle.json", "artifacts/receipt.json"]) {
      const relative = `research/hosted-evidence/${profile}/${"c".repeat(64)}/${file}`;
      const f = fixture(t);
      f.add(relative, "hosted-evidence-archive", { fixture: profile }); f.bind();
      assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), (error: Error) => error.message === UNSUPPORTED, relative);
      assert.equal(f.calls.length, 0);
    }
  }
  // What a carrier does bind is each fixed file and a governance receipt, and
  // every one of them is required or read by a gate that remains.
  const control = fixture(t); control.bind();
  const binding = c.verifyV1ReleaseBinding(control.root, control.instruments, control.options);
  assert.deepEqual(binding.evidence.map((e: Any) => e.category).sort(), [
    "container-attestation", "container-evidence", "container-package-attestation", "container-package-inventory",
    "formal-verification-attestation", "formal-verification-report", "release-tag-governance-receipt"
  ]);
});

test("a carrier may only add evidence, and the candidate verifier must read the files the binding holds", async (t) => {
  const c = await contract();
  const UNSUPPORTED = "v1 binding has an unsupported or duplicate evidence entry";
  // The container review ledger was the one file a carrier could modify after
  // C. With it gone, no entry is anything but added, whatever its path.
  for (const relative of [FV_REPORT, canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH]) {
    for (const change of ["refreshed", "modified", "release-finalization", ""]) {
      const f = fixture(t);
      f.evidence.find((e: Any) => e.path === relative).change = change; f.bind();
      assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), (error: Error) => error.message === UNSUPPORTED, `${relative} as ${JSON.stringify(change)}`);
      assert.equal(f.calls.length, 0);
    }
  }
  const ledger = fixture(t);
  ledger.add("CONTAINER_IMAGE_PACKAGE_REVIEWS.json", "container-package-review", { fixture: "review" });
  ledger.evidence.at(-1).change = "refreshed"; ledger.bind();
  assert.throws(() => c.verifyV1ReleaseBinding(ledger.root, ledger.instruments, ledger.options), (error: Error) => error.message === UNSUPPORTED);

  // A file the candidate already holds cannot be bound: the carrier's commit
  // would modify it, and every bound file must be added after C. The entry
  // itself is well formed (an admitted path, "added", the right digest), so
  // only the commit's own status refuses it.
  for (const relative of [FV_BUNDLE, canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH]) {
    const f = fixture(t, { [relative]: { fixture: "held by the candidate" } }); f.bind();
    assert.equal(f.git("diff", "--name-status", `${f.candidate}..HEAD`, "--", relative), `M\t${relative}`);
    assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options),
      (error: Error) => error.message === `post-candidate change is not single-introduction evidence: ${relative}`, relative);
    assert.equal(f.calls.length, 0);
  }

  // The verifier's four container paths are the contract's. The removed
  // container-package-review gate was what compared them, so the binding does.
  const DISAGREE = "the candidate verifier and this contract disagree on the container evidence paths";
  for (const name of ["MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH", "MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH",
    "MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH", "MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH"] as const) {
    const f = fixture(t); f.bind();
    assert.equal(typeof canonical[name], "string", name);
    // Another verifier build that reads a file the carrier also holds: here, the report.
    for (const elsewhere of [FV_REPORT, "research/measurement-candidate/elsewhere.json"]) {
      assert.throws(() => c.verifyV1ReleaseBinding(f.root, { ...f.instruments, [name]: elsewhere }, f.options), (error: Error) => error.message === DISAGREE, `${name} -> ${elsewhere}`);
    }
    assert.equal(f.calls.length, 0, "nothing is authenticated once the paths disagree");
    assert.equal(c.verifyV1ReleaseBinding(f.root, f.instruments, f.options).candidateCommit, f.candidate);
  }
});

test("readiness lists the two research deferrals with no verdict, and still judges in full an operator deferral that a manifest of another contract carries", async (t) => {
  const c = await contract();
  const release = await nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/release-readiness-lib.mjs")).href);
  const now = Date.parse("2026-09-06T11:00:00Z");
  // The context release readiness builds around a verified v1 binding.
  const context = (binding: Any) => ({ configured: true, profile: "investigative-v1", binding, problems: [],
    module: { measurementCandidateAcceptsProducerCommit: canonical.measurementCandidateAcceptsProducerCommit } });
  const pair = (id: string) => [`research/ops-evidence/${id}.json`, `research/ops-receipts/${id}-attestation.json`];
  // Stands for the live gates, all satisfied, so only a deferred gate can
  // decide the verdict below.
  const live = [{ id: "live-gate", title: "live", kind: "decisions", status: "pass", reasons: [] }];

  // The committed contract: both research deferrals are listed by name and
  // neither contributes a verdict.
  const lean = fixture(t); lean.bind();
  const leanBinding = c.verifyV1ReleaseBinding(lean.root, lean.instruments, lean.options);
  const leanResult = release.concludeReleaseReadiness(live, manifest(), lean.root, now, context(leanBinding), null);
  assert.deepEqual(leanResult.gates, live);
  assert.equal(leanResult.ready, true);
  assert.deepEqual(leanResult.manifestProblems, []);
  assert.deepEqual(leanResult.deferredGates.map((g: Any) => [g.id, g.deferredTo]), [["detector-calibration", "1.1.0"], ["aa-repeatability", "1.1.0"]]);

  // The library rule that remains for a manifest of another contract: an
  // operator gate's deferral record whose evidence a binding enumerates is
  // evaluated in full against its retained definition, never reported as
  // deferred. The records are the research contract's own definitions of the
  // two gates, with a deferral added. The v1 binding admits none of these
  // paths (see the removed-gate test), so the entries are added to an already
  // verified binding by hand: what is under test is the evaluation, not the
  // admission. The evidence bytes are not canonical evidence, and the operator
  // left the first required claim unaffirmed, so the evaluation must fail on
  // each of those, not merely on the gate's standing refusal.
  const research = JSON.parse(readFileSync(path.join(process.cwd(), "docs/release-gate-history/research-program-2026-09-05.json"), "utf8"));
  for (const id of REMOVED_OPERATOR_DEFERRALS) {
    const [evidencePath, attestationPath] = pair(id);
    const record = { ...research.gates[id], deferredTo: "1.1.0", deferredBy: "Fixture Maintainer", deferredAt: "2026-09-06T10:00:00.000Z", reason: "Deferred by a manifest of another contract." };
    assert.equal(record.kind, "operator-attestation", id);
    const other = { ...manifest(), deferredGates: { ...manifest().deferredGates, [id]: record } };
    delete other.releaseProfile;
    const claims: { id: string }[] = record.requiredClaims;
    const attestation = release.buildReleaseAttestationScaffold(other, id, {});
    attestation.attestedBy = "Fixture operator";
    attestation.attestedAt = "2026-09-06T10:09:30.000Z";
    attestation.evidenceCapturedAt = "2026-09-06T10:09:00.000Z";
    for (const statement of attestation.statements) statement.true = statement.claimId !== claims[0].id;
    for (const bound of [[evidencePath, attestationPath], [evidencePath], [attestationPath]]) {
      const f = fixture(t); f.bind();
      const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
      const present = (relative: string, category: string, value: unknown) => {
        f.write(relative, value);
        binding.evidence.push({ category, path: relative, change: "added", sha256: hash(readFileSync(path.join(f.root, relative))) });
      };
      if (bound.includes(evidencePath)) present(evidencePath, "operator-evidence", { fixture: id });
      if (bound.includes(attestationPath)) present(attestationPath, "operator-attestation", attestation);
      const result = release.concludeReleaseReadiness(live, other, f.root, now, context(binding), null);
      assert.equal(result.ready, false, bound.join(" + "));
      assert.deepEqual(result.gates.map((g: Any) => [g.id, g.kind, g.status]),
        [["live-gate", "decisions", "pass"], [id, "operator-attestation", "fail"]], bound.join(" + "));
      assert.deepEqual(result.deferredGates.map((g: Any) => g.id), ["detector-calibration", "aa-repeatability"],
        "an evaluated gate is not also reported as deferred");
      const reasons: string[] = result.gates[1].reasons;
      // The gate's own refusal still stands: no hand attestation can pass it.
      assert.ok(reasons.includes(`trusted GitHub-hosted ${id} provider capture is unavailable; caller-supplied source digests and a hand attestation cannot satisfy this gate`), reasons.join("\n"));
      assert.equal(reasons.some((reason) => reason.startsWith(`${evidencePath} failed canonical parsing`)), bound.includes(evidencePath), reasons.join("\n"));
      assert.equal(reasons.includes(`${evidencePath} does not exist`), !bound.includes(evidencePath), reasons.join("\n"));
      assert.equal(reasons.includes(`${attestationPath} does not exist`), !bound.includes(attestationPath), reasons.join("\n"));
      // The bound attestation's content is judged claim by claim.
      assert.equal(reasons.includes(`required claim ${claims[0].id} is missing`), bound.includes(attestationPath), reasons.join("\n"));
      assert.equal(reasons.includes(`required claim ${claims[1].id} is missing`), false, reasons.join("\n"));
    }
    // Unbound, the same record is only listed.
    const f = fixture(t); f.bind();
    const unbound = release.concludeReleaseReadiness(live, other, f.root, now, context(c.verifyV1ReleaseBinding(f.root, f.instruments, f.options)), null);
    assert.equal(unbound.ready, true);
    assert.deepEqual(unbound.deferredGates.map((g: Any) => g.id), ["detector-calibration", "aa-repeatability", id]);
  }
});

test("v1 accepts an authenticated evidence-only carrier without a research freeze, cycles, or durable enablement", async (t) => {
  const c = await contract(); const f = fixture(t); f.bind();
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  assert.equal(binding.candidateCommit, f.candidate);
  assert.deepEqual(binding.candidateCi, { runId: "12345", runAttempt: "2" });
  assert.deepEqual(JSON.parse(readFileSync(path.join(f.root, "research/ops-receipts/r2-lifecycle-readback.json"), "utf8")), { historical: true });
  // The two container subjects and the formal verification report, each with its own bundle.
  assert.deepEqual(f.calls.map((call: Any) => [call.subject, path.relative(f.root, call.artifactPath), path.relative(f.root, call.bundlePath)]), [
    ["container-evidence", canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH, canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH],
    ["container-package-inventory", canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH, canonical.MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH],
    ["formal-verification-report", FV_REPORT, FV_BUNDLE]
  ]);
  for (const call of f.calls) {
    assert.equal(call.sourceDigest, f.candidate); assert.equal(call.signerDigest, f.candidate);
    assert.equal(call.sourceRef, "refs/heads/main"); assert.equal(call.denySelfHostedRunners, true);
    assert.equal(call.certIdentity, "https://github.com/iAnonymous3000/site-behavior-lab/.github/workflows/ci.yml@refs/heads/main");
  }
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, { attestationVerifier: () => { throw new Error("invalid signature"); } }), /invalid signature/);
});

test("all three authenticated subjects must identify the same CI run and attempt at C", async (t) => {
  const c = await contract();
  const prefix = "https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/";
  for (const [artifact, bundle] of CI_SUBJECTS) {
    for (const invocation of ["12346/attempts/2", "12345/attempts/3"]) {
      const f = fixture(t);
      f.replaceBundle(bundle, v1CiBundleFixture(f.root, f.candidate, artifact, prefix + invocation));
      f.bind();
      assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options),
        /same CI run and attempt/, `${artifact}: ${invocation}`);
      assert.ok(f.calls.some((request) => request.bundlePath === path.join(f.root, bundle)));
    }
  }
});

test("the CI invocation parser reads only an unambiguous statement for the bound subject and source", async (t) => {
  const c = await contract();
  const f = fixture(t);
  const raw = readFileSync(path.join(f.root, FV_BUNDLE), "utf8");
  const facts = { candidateCommit: f.candidate, artifactPath: FV_REPORT, artifactSha256: hash(readFileSync(path.join(f.root, FV_REPORT))) };
  const parse = (bytes: string) => c.parseV1CiInvocation(bytes, facts);
  const change = (edit: (statement: Any) => void) => {
    const bundle = JSON.parse(raw);
    const statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString());
    edit(statement);
    bundle.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString("base64");
    return JSON.stringify(bundle);
  };
  assert.deepEqual(parse(raw), { runId: "12345", runAttempt: "2" });
  assert.throws(() => parse(raw + raw));
  assert.throws(() => parse(raw.replace('"payload":', '"payload":"another","payload":')), /unambiguous/);
  const unsigned = JSON.parse(raw);
  unsigned.dsseEnvelope.signatures = [];
  assert.throws(() => parse(JSON.stringify(unsigned)), /unambiguous/);
  assert.throws(() => parse(change((s) => { s.subject[0].digest.sha256 = "f".repeat(64); })), /bound subject/);
  assert.throws(() => parse(change((s) => { s.subject[0].name = "other.json"; })), /bound subject/);
  assert.throws(() => parse(change((s) => { s.predicate.buildDefinition.externalParameters.workflow.ref = "refs/heads/feature"; })), /main CI/);
  assert.throws(() => parse(change((s) => { s.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = "b".repeat(40); })), /candidate commit/);
  const prefix = "https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/";
  for (const invocationId of [undefined, "https://github.com/other/repo/actions/runs/12345/attempts/2",
    ...["12345", "0/attempts/2", "12345/attempts/0", "012345/attempts/2", "12345/attempts/02",
      "12345/attempts/2?other", "9007199254740992/attempts/2"].map((suffix) => prefix + suffix)]) {
    const forged = JSON.parse(change((s) => { s.predicate.runDetails.metadata.invocationId = invocationId; }));
    forged.verificationMaterial.invocationId = prefix + "12345/attempts/2";
    assert.throws(() => parse(JSON.stringify(forged)), /invocationId/, String(invocationId));
  }
});

test("v1 rejects hidden source changes even when they are reverted before the final carrier", async (t) => {
  const c = await contract(); const f = fixture(t);
  f.write("app.js", "altered instrument\n"); f.commit("Intervening source change");
  f.write("app.js", "source version one\n"); f.bind();
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), /post-candidate change/);
});

// The carrier rules of verifyV1ReleaseBinding, each held to its exact message.
// RELEASE.md rests three statements on them: a final 1.0.0 after an rc must
// first delete the rc's evidence and binding, the binding is committed with
// its evidence in one carrier, and readiness fails on any later commit.
//
// Stubbed, as everywhere in this file: the two content verifiers
// (verifySourceEvidenceManifest and verifyContainerPackageInventory) and the
// attestation verifier that would call `gh attestation verify`. Git, the
// commit walk, the bytes, the digests and the canonical JSON reads are real.
const BINDING = "research/v1-release-binding.json";
const BINDING_ONCE = "v1 binding must be added once in the final carrier commit";
const notSingleIntroduction = (relative: string) => `post-candidate change is not single-introduction evidence: ${relative}`;
const receiptPath = (digit: string) => `research/ops-receipts/release-tag-governance/${digit.repeat(64)}.json`;
const refusedWith = (message: string) => (error: Error) => error.message === message;

/**
 * A later candidate on a fixture that already holds a carrier, as a final
 * 1.0.0 is after an rc. `prepare` makes the candidate's own change. Returns
 * the candidate, a binding for it, and instruments whose content verifiers
 * expect this candidate and not the fixture's first.
 */
function laterCandidate(f: ReturnType<typeof fixture>, prepare: () => void) {
  prepare();
  const candidate = f.commit("Second candidate");
  const candidateTree = f.git("rev-parse", "HEAD^{tree}");
  const calls: Any[] = [];
  const instruments = { ...canonical,
    verifySourceEvidenceManifest: (value: unknown, c: string, tree: string) => {
      assert.deepEqual(value, { fixture: "source" }); assert.equal(c, candidate); assert.equal(tree, candidateTree); return { fixture: "container" };
    },
    verifyContainerPackageInventory: (value: unknown, c: string, container: unknown) => {
      assert.deepEqual(value, { fixture: "inventory" }); assert.equal(c, candidate); assert.deepEqual(container, { fixture: "container" });
    }
  };
  const rows = (paths: [string, string][]) => paths.map(([relative, category]) =>
    ({ category, path: relative, change: "added", sha256: hash(readFileSync(path.join(f.root, relative))) }));
  const binding = (evidence: Any[]) => ({ schemaVersion: 1, artifactKind: "site-behavior-v1-release-binding",
    repository: "iAnonymous3000/site-behavior-lab", targetRelease: "1.0.0", candidateCommit: candidate, candidateTree, evidence });
  return { candidate, candidateTree, instruments, calls, rows, binding, options: { attestationVerifier: (request: Any) => { calls.push(request); } } };
}

// Two of the rule's three conditions refuse this history: the binding's own
// commit is not the final one, and the later commit modifies the path. The
// third (the binding was not introduced before) is reached only behind the
// other two: any earlier commit that touches the path is refused for not
// being the carrier. Removing it alone changes no verdict, so no test can
// fail on that edit alone. This test is the one that fails when all three go.
test("the binding rewritten in a later commit after its carrier is refused", async (t) => {
  const c = await contract(); const f = fixture(t); const binding = f.bind();
  assert.equal(c.verifyV1ReleaseBinding(f.root, f.instruments, f.options).carrierCommit, f.git("rev-parse", "HEAD"), "the carrier itself verifies");
  f.calls.length = 0;
  // The same rows in another order: a valid binding for the same candidate, in other bytes.
  f.write(BINDING, { ...binding, evidence: [...binding.evidence].reverse() });
  f.commit("Rewrite the binding");
  assert.equal(f.git("diff", "--name-status", "HEAD~1", "HEAD"), `M\t${BINDING}`);
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), refusedWith(BINDING_ONCE));
  assert.equal(f.calls.length, 0, "nothing is sent for authentication");
});

test("the binding added in a commit that is not the carrier is refused, whatever the later commit holds", async (t) => {
  const c = await contract();
  const binding = (f: ReturnType<typeof fixture>) => ({ schemaVersion: 1, artifactKind: "site-behavior-v1-release-binding",
    repository: "iAnonymous3000/site-behavior-lab", targetRelease: "1.0.0", candidateCommit: f.candidate, candidateTree: f.candidateTree, evidence: f.evidence });

  // HEAD is one commit after the binding's and adds bound evidence: the
  // governance receipt. Every other rule is met (each bound file is added
  // once after the candidate, and the binding is added once), so only the
  // rule that the binding's commit is the carrier refuses this history.
  const split = fixture(t); const receipt = receiptPath("a");
  split.write(BINDING, binding(split));
  split.git("add", "."); split.git("reset", "-q", "--", receipt); split.git("commit", "-m", "Binding and six files");
  assert.equal(split.git("status", "--porcelain", "--untracked-files=all"), `?? ${receipt}`);
  split.commit("Receipt, one commit later");
  assert.equal(split.git("diff", "--name-status", "HEAD~1", "HEAD"), `A\t${receipt}`);
  assert.equal(split.git("log", "--format=%H", "--diff-filter=A", "--", BINDING), split.git("rev-parse", "HEAD~1"));
  assert.throws(() => c.verifyV1ReleaseBinding(split.root, split.instruments, split.options), refusedWith(BINDING_ONCE));
  assert.equal(split.calls.length, 0);

  // HEAD is one commit after a complete carrier and changes nothing.
  const empty = fixture(t); empty.bind();
  assert.equal(c.verifyV1ReleaseBinding(empty.root, empty.instruments, empty.options).candidateCommit, empty.candidate);
  empty.calls.length = 0;
  empty.git("commit", "--allow-empty", "-m", "An empty commit after the carrier");
  assert.equal(empty.git("diff", "--name-status", "HEAD~1", "HEAD"), "");
  assert.throws(() => c.verifyV1ReleaseBinding(empty.root, empty.instruments, empty.options), refusedWith(BINDING_ONCE));
  assert.equal(empty.calls.length, 0);
});

test("a carrier that rewrites a binding its candidate already holds is refused", async (t) => {
  const c = await contract();
  // The candidate holds a binding file, as a second candidate does when it
  // keeps the rc's. The carrier's commit is the final one and the only one
  // that touches the path, so only the commit's status refuses it.
  const f = fixture(t, { [BINDING]: { fixture: "the binding of an earlier carrier" } }); f.bind();
  assert.equal(f.git("diff", "--name-status", "HEAD~1", "HEAD", "--", BINDING), `M\t${BINDING}`);
  assert.equal(f.git("rev-list", "--count", `${f.candidate}..HEAD`), "1");
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), refusedWith(BINDING_ONCE));
  assert.equal(f.calls.length, 0);
});

test("a carrier after an rc that rewrites one of the six fixed evidence files is refused", async (t) => {
  const c = await contract();
  const fixed = fixture(t).evidence.filter((e: Any) => e.category !== "release-tag-governance-receipt").map((e: Any) => [e.path, e.category] as [string, string]);
  assert.equal(fixed.length, 6);
  for (const [rewritten] of fixed) {
    const f = fixture(t); f.bind();
    assert.equal(c.verifyV1ReleaseBinding(f.root, f.instruments, f.options).candidateCommit, f.candidate, "the rc's carrier verifies");
    // The second candidate keeps the rc's six files and its binding.
    const next = laterCandidate(f, () => f.write("app.js", "source version two\n"));
    f.write(rewritten, { fixture: "rewritten for the second candidate" });
    f.write(receiptPath("b"), { fixture: "governance, second capture" });
    f.write(BINDING, next.binding(next.rows([...fixed, [receiptPath("b"), "release-tag-governance-receipt"]])));
    f.commit("Second carrier");
    assert.equal(f.git("diff", "--name-status", "HEAD~1", "HEAD", "--", rewritten), `M\t${rewritten}`);
    assert.throws(() => c.verifyV1ReleaseBinding(f.root, next.instruments, next.options), refusedWith(notSingleIntroduction(rewritten)), rewritten);
    assert.equal(next.calls.length, 0);
  }
});

test("a second candidate that deletes the six files and the binding, then a carrier that adds them, is accepted", async (t) => {
  const c = await contract(); const f = fixture(t); f.bind();
  const rc = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  const fixed = f.evidence.filter((e: Any) => e.category !== "release-tag-governance-receipt").map((e: Any) => [e.path, e.category] as [string, string]);
  assert.equal(fixed.length, 6);
  const kept = new Map(fixed.map(([relative]) => [relative, readFileSync(path.join(f.root, relative))]));
  const next = laterCandidate(f, () => {
    for (const [relative] of fixed) unlinkSync(path.join(f.root, relative));
    unlinkSync(path.join(f.root, BINDING));
  });
  assert.deepEqual(f.git("diff", "--name-status", "HEAD~1", "HEAD").split("\n").sort(), [...fixed.map(([relative]) => `D\t${relative}`), `D\t${BINDING}`].sort());
  // The rc's receipt stays in the second candidate. It is not bound again.
  assert.equal(f.git("ls-tree", "--name-only", next.candidate, "--", receiptPath("a")), receiptPath("a"));
  for (const [relative, bytes] of kept) writeFileSync(path.join(f.root, relative), bytes);
  for (const [artifact, bundle] of CI_SUBJECTS) f.write(bundle, v1CiBundleFixture(f.root, next.candidate, artifact));
  f.write(receiptPath("b"), { fixture: "governance, second capture" });
  f.write(BINDING, next.binding(next.rows([...fixed, [receiptPath("b"), "release-tag-governance-receipt"]])));
  const carrier = f.commit("Second carrier");
  const accepted = c.verifyV1ReleaseBinding(f.root, next.instruments, next.options);
  assert.equal(accepted.candidateCommit, next.candidate);
  assert.notEqual(accepted.candidateCommit, rc.candidateCommit);
  assert.equal(accepted.carrierCommit, carrier);
  assert.deepEqual(accepted.acceptedProducerCommits, [next.candidate, carrier]);
  assert.deepEqual(Object.keys(accepted.evidenceIntroducedAt).sort(), [...fixed.map(([relative]) => relative), receiptPath("b")].sort());
  assert.equal(next.calls.length, 3);
  for (const call of next.calls) { assert.equal(call.signerDigest, next.candidate); assert.equal(call.sourceDigest, next.candidate); }
  // The first candidate's instruments refuse this carrier: the content
  // verifiers are asked about the second candidate, never the rc's.
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options));
});

test("v1 rejects unbound bytes, duplicate evidence and missing build evidence", async (t) => {
  const c = await contract();
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.evidence[0].sha256 = "f".repeat(64); },
    (f: ReturnType<typeof fixture>) => { f.evidence.push(f.evidence[0]); },
    (f: ReturnType<typeof fixture>) => { f.evidence.splice(0, 1); }
  ]) {
    const f = fixture(t); mutate(f); f.bind();
    assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options));
    assert.equal(f.calls.length, 0);
  }
});

test("candidate-tree substitution fails before external authentication", async (t) => {
  const c = await contract(); const f = fixture(t); const binding = f.bind();
  binding.candidateTree = "f".repeat(40);
  f.write("research/v1-release-binding.json", binding);
  f.git("add", "."); f.git("commit", "--amend", "--no-edit");
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), /candidate tree differs/);
  assert.equal(f.calls.length, 0);
});

test("the verifier independently refuses an old target even when the binding and readiness manifest agree", async (t) => {
  const c = await contract();
  const f = fixture(t, { "release-policy.json": { status: "released", version: "1.0.1", releaseTag: "v1.0.1" } });
  f.bind();
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), /must declare the exact investigative-v1 target/);
  assert.equal(f.calls.length, 0);
});

test("preparation does not require its own final binding and archives use the released profile", async (t) => {
  const release = await nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/release-readiness-lib.mjs")).href);
  const f = fixture(t);
  // A draft must reach canonical-evidence validation before a binding exists.
  // Deliberately invalid provider bytes still cannot generate an attestation.
  // A removed operator gate has no definition in this manifest, live or
  // deferred, so there is nothing to prepare an attestation of.
  for (const id of ["waf-ceilings", "container-image-licensing", ...REMOVED_OPERATOR_DEFERRALS]) {
    assert.throws(() => release.releaseAttestationScaffold(id, f.root),
      { message: `This release contract does not define the ${id} gate.` }, id);
  }
  assert.throws(() => release.releaseAttestationScaffold("unknown", f.root), /^Error: --gate must name one of /);
  f.bind(); const released = f.git("rev-parse", "HEAD");
  const historicalProfile = manifest(); delete historicalProfile.releaseProfile;
  f.write("RELEASE_READINESS.json", historicalProfile); f.commit("Later profile");
  const old = release.archivedReleaseGovernanceProblems(f.root, released, "a".repeat(64));
  assert.ok(!old.some((p: string) => /binding\.json is unavailable/.test(p)), old.join("; "));
  const wrongPatch = release.archivedReleaseGovernanceProblems(f.root, released, "a".repeat(64), { targetRelease: "1.0.1" });
  assert.ok(wrongPatch.some((p: string) => /archived readiness manifest does not match/.test(p)));
  assert.ok(wrongPatch.some((p: string) => /archived candidate binding does not match/.test(p)));
  f.write("RELEASE_READINESS.json", manifest());
  unlinkSync(path.join(f.root, "research/v1-release-binding.json")); f.commit("Missing current binding");
  const missing = release.archivedReleaseGovernanceProblems(f.root, f.git("rev-parse", "HEAD"), "a".repeat(64));
  assert.ok(missing.some((p: string) => /research\/v1-release-binding\.json is unavailable/.test(p)), missing.join("; "));
});

test("a small truthful corpus is release-valid while its benchmarks stay unavailable", async (t) => {
  const c = await contract();
  const root = mkdtempSync(path.join(tmpdir(), "sbl-small-corpus-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "public/reports"), { recursive: true });
  const { stats } = await buildCorpusStats(path.join(root, "public/reports"), new Date("2026-09-06T10:00:00Z"));
  const write = (value: unknown) => writeFileSync(path.join(root, "public/corpus-stats.json"), serialize(value));
  write(stats);
  const check = () => c.publishedCorpusProblems(root, path.join(__dirname, "corpus-stats-builder.js"), corpusSchema, Date.parse("2026-09-06T11:00:00Z"));
  assert.deepEqual(check(), []);
  const failingBuilder = path.join(root, "failed-builder.cjs");
  writeFileSync(failingBuilder, 'exports.buildCorpusStats = async () => { throw new Error("managed report missing its sidecar") };');
  assert.deepEqual(c.publishedCorpusProblems(root, failingBuilder, corpusSchema, Date.parse("2026-09-06T11:00:00Z")),
    ["managed report missing its sidecar"]);
  assert.equal(corpusSchema.CORPUS_MIN_SAMPLE, 50);
  assert.equal(corpusSchema.corpusIsUsable(stats), false);
  write({ ...stats, sampleSize: 50 });
  assert.ok(check().length, "inventing eligibility must fail");
  write({ ...stats, generatedAt: "2099-01-01T00:00:00.000Z" });
  assert.ok(check().length, "future evidence must fail");
});

// ---------------------------------------------------------------------------
// The formal-verification gate: its contract, its binding and its verdict.
// ---------------------------------------------------------------------------

const releaseLib = () => nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/release-readiness-lib.mjs")).href);
/** The context release readiness builds around a verified v1 binding, or around its failure. */
const verifiedContext = (binding: Any) => ({ configured: true, profile: "investigative-v1", binding, problems: [],
  module: { measurementCandidateAcceptsProducerCommit: canonical.measurementCandidateAcceptsProducerCommit } });
const failedContext = (problem: string) => ({ configured: true, profile: "investigative-v1", binding: null, module: null,
  problems: [`v1 release candidate verification failed: ${problem}`] });
const fvGate = () => manifest().gates["formal-verification"];

test("the profile holds the formal-verification gate, its kind, its paths and every required suite with its minimums", async () => {
  const c = await contract();
  const refusal = (mutate: (m: Any) => void): string[] => { const m = manifest(); mutate(m); return c.v1ProfileProblems(m); };
  const GATE_SET = "investigative-v1 must retain its complete gate set and kinds";
  const PATHS = "v1 evidence paths must remain fixed";
  const suites: Any[] = fvGate().requiredSuites;
  assert.deepEqual(suites, c.V1_REQUIRED_SUITES, "the committed manifest lists exactly the contract's suites");
  assert.ok(suites.length > 0);
  assert.deepEqual(c.v1ProfileProblems(manifest()), []);

  // The gate removed, or its kind changed.
  assert.deepEqual(refusal((m) => { delete m.gates["formal-verification"]; }),
    [GATE_SET, "formal-verification must retain the reviewed execution scopes", ...suites.map((suite) => `formal-verification must retain required suite ${suite.id}`), PATHS]);
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].kind = "review-ledger"; }), [GATE_SET]);
  assert.deepEqual(refusal((m) => { m.deferredGates["formal-verification"] = { ...m.gates["formal-verification"], deferredTo: "1.1.0", reason: "later" }; delete m.gates["formal-verification"]; }).slice(0, 1),
    [GATE_SET], "moving the gate to the deferred list is not a deferral this contract knows");

  // Each entry is held by name: dropped, or made to ask for less, or for more.
  for (const [index, suite] of suites.entries()) {
    assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.splice(index, 1); }),
      [`formal-verification must retain required suite ${suite.id}`]);
    for (const field of ["minimumTests", "minimumVariants"]) {
      for (const change of [-1, 1]) {
        if (suite[field] + change < 0) continue;
        assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites[index][field] += change; }),
          [`formal-verification must keep the pinned minimums of ${suite.id}`], `${suite.id} ${field} ${change}`);
      }
    }
    assert.deepEqual(refusal((m) => { delete m.gates["formal-verification"].requiredSuites[index].minimumVariants; }),
      [`formal-verification must keep the pinned minimums of ${suite.id}`]);
    assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites[index].note = "reviewed"; }),
      [`formal-verification must keep the pinned minimums of ${suite.id}`]);
    // The same values with the fields in another order. The report's rule and the gate read
    // the list as written, so the profile must refuse what they would, and say what to fix.
    for (const order of [["minimumTests", "id", "minimumVariants"], ["id", "minimumVariants", "minimumTests"], ["minimumVariants", "minimumTests", "id"]]) {
      const reordered = refusal((m) => { m.gates["formal-verification"].requiredSuites[index] = Object.fromEntries(order.map((field) => [field, suite[field]])); });
      assert.deepEqual(reordered, [`formal-verification must write the entry for ${suite.id} with its fields in the order id, minimumTests, minimumVariants`], order.join(", "));
    }
  }
  // A minimum of zero written as minus zero reads the same once written out, and is another value: refused here by value.
  const zero = suites.find((suite) => suite.minimumVariants === 0);
  assert.ok(zero, "the contract no longer pins a minimum of zero, so this case shows nothing");
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.find((suite: Any) => suite.id === zero.id).minimumVariants = -0; }),
    [`formal-verification must keep the pinned minimums of ${zero.id}`]);
  // What the profile accepts is, as written, the list the gate and the report's rule accept.
  assert.equal(JSON.stringify(suites), JSON.stringify(c.V1_REQUIRED_SUITES));
  assert.deepEqual(fv.formalVerificationRequiredSuitesProblems(suites), []);
  const swapped = manifest();
  swapped.gates["formal-verification"].requiredSuites[0] = { id: suites[0].id, minimumVariants: suites[0].minimumVariants, minimumTests: suites[0].minimumTests };
  assert.deepEqual(swapped.gates["formal-verification"].requiredSuites, c.V1_REQUIRED_SUITES, "equal field by field, which is all a deep comparison sees");
  assert.notDeepEqual(fv.formalVerificationRequiredSuitesProblems(swapped.gates["formal-verification"].requiredSuites), [], "and refused by the report's rule");
  assert.equal(c.v1ProfileProblems(swapped).length, 1);
  // The whole list gone, emptied, or no list at all.
  for (const value of [undefined, [], null, "all", {}]) {
    assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites = value; }),
      suites.map((suite) => `formal-verification must retain required suite ${suite.id}`), JSON.stringify(value));
  }
  // A suite the contract does not pin, a repeated entry, another order.
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.push({ id: "lib/fv-unreviewed.test.ts", minimumTests: 1, minimumVariants: 0 }); }),
    ["formal-verification names a suite this contract does not pin: lib/fv-unreviewed.test.ts"]);
  const EXACT = "formal-verification must list its required suites exactly as this contract does";
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.push(m.gates["formal-verification"].requiredSuites[0]); }), [EXACT]);
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.reverse(); }), [EXACT]);
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].requiredSuites.push("lib/fv-coverage-loss.test.ts"); }), [EXACT]);
  // The evidence paths.
  assert.deepEqual(refusal((m) => { m.gates["formal-verification"].report = "research/elsewhere/report.json"; }), [PATHS]);
  assert.deepEqual(refusal((m) => { delete m.gates["formal-verification"].bundle; }), [PATHS]);
});

test("the formal-verification gate passes on a carrier that binds a report CI signed at the candidate", async (t) => {
  const c = await contract(); const release = await releaseLib(); const f = fixture(t); f.bind();
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  const verified = binding.attestationVerifications.formalVerificationReport;
  assert.equal(verified.status, "verified-by-gh-attestation");
  assert.equal(verified.subject, "formal-verification-report");
  assert.equal(verified.signerDigest, f.candidate);
  assert.equal(verified.sourceDigest, f.candidate);
  assert.equal(verified.certIdentity, "https://github.com/iAnonymous3000/site-behavior-lab/.github/workflows/ci.yml@refs/heads/main");

  const result = release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(binding));
  const suites: Any[] = fvGate().requiredSuites;
  const tests = suites.reduce((sum, suite) => sum + suite.minimumTests, 0);
  const variants = suites.reduce((sum, suite) => sum + suite.minimumVariants, 0);
  assert.deepEqual(result, {
    id: "formal-verification", title: fvGate().title, kind: "formal-verification", status: "pass",
    reasons: [
      `${suites.length} required suite files ran at the candidate: ${tests} tests passed, none skipped, and ${variants} catches were recorded, each for the property its suite named.`,
      "This shows the suites ran and passed at the candidate. The catches are a count the suites' own runs recorded. It adds nothing to what each test claims over its own domain."
    ]
  });
});

// What a report can say that the gate must refuse, each with the reason it gives.
const FIRST = "investigation/test/case-exploration.test.ts";
const REFUSED_REPORTS = [
  ["a report for another commit", (r: Any) => { r.source.commit = "c".repeat(40); },
    (f: Any) => [`the report is for commit ${"c".repeat(40)}, not ${f.candidate}`]],
  ["a report for another tree", (r: Any) => { r.source.tree = "d".repeat(40); },
    (f: Any) => [`the report is for tree ${"d".repeat(40)}, not ${f.candidateTree}`]],
  ["a required suite absent from the report", (r: Any) => { r.suites.shift(); },
    () => [`required suite ${FIRST} is absent from the report`]],
  ["a suite the manifest does not require", (r: Any) => { r.suites.push({ ...r.suites.at(-1), id: "scripts/zz-unrequired.test.mjs" }); },
    () => ["the report names scripts/zz-unrequired.test.mjs, which is not a required suite"]],
  ["a suite with a skipped test", (r: Any) => { r.suites[0].tests.push({ name: "zz left out", outcome: "skipped" }); r.suites[0].counts.tests += 1; r.suites[0].counts.skipped = 1; },
    () => [`${FIRST}: 1 test skipped, the first by name "zz left out"`]],
  ["a suite with a skipped describe block", (r: Any) => { r.suites[0].counts.skippedSuites = 2; },
    () => [`${FIRST}: 2 describe blocks skipped`]],
  ["a suite with a describe block left todo", (r: Any) => { r.suites[0].counts.todoSuites = 1; },
    () => [`${FIRST}: 1 describe block left todo`]],
  // node counts no failure for a block that fails as a block, and 24.14.1 (pinned before 26.14.0) exits 0 on one: this count is what holds it.
  ["a suite with a describe block that failed as a block", (r: Any) => { r.suites[0].counts.failedSuites = 1; },
    () => [`${FIRST}: 1 describe block failed as a block`]],
  // node counts a test that failed as expected among its passes: it is no pass, and counts toward no minimum.
  ["a suite with a test that failed as expected", (r: Any) => { r.suites[0].tests.at(-1).outcome = "expected-failure"; r.suites[0].counts.expectedFailures = 1; },
    (_f: Any, suite: Any) => [`${FIRST}: 1 test failed as expected, which is no pass, the first by name "test ${String(suite.minimumTests - 1).padStart(4, "0")}"`,
      `${FIRST}: ${suite.minimumTests - 1} tests passed, below its pinned minimum of ${suite.minimumTests}`]],
  ["a suite with a test left todo", (r: Any) => { r.suites[0].tests.push({ name: "zz to be written", outcome: "todo" }); r.suites[0].counts.tests += 1; r.suites[0].counts.todo = 1; },
    () => [`${FIRST}: 1 test left todo, the first by name "zz to be written"`]],
  ["a suite with a failed test", (r: Any) => { r.suites[0].tests.at(-1).outcome = "failed"; r.suites[0].counts.passed -= 1; r.suites[0].counts.failed = 1; },
    (_f: Any, suite: Any) => [`${FIRST}: 1 test failed or cancelled, the first by name "test ${String(suite.minimumTests - 1).padStart(4, "0")}"`,
      `${FIRST}: ${suite.minimumTests - 1} tests passed, below its pinned minimum of ${suite.minimumTests}`]],
  ["a cardinality below its pin", (r: Any) => { r.suites[0].tests.pop(); r.suites[0].counts.tests -= 1; r.suites[0].counts.passed -= 1; },
    (_f: Any, suite: Any) => [`${FIRST}: ${suite.minimumTests - 1} tests passed, below its pinned minimum of ${suite.minimumTests}`]],
  ["a variant that was not caught", (r: Any) => { r.suites[0].variants.pop(); },
    (_f: Any, suite: Any) => [`${FIRST}: ${suite.minimumVariants - 1} catches recorded for the property its suite named, below its pinned minimum of ${suite.minimumVariants}`]],
  ["a variant caught without its reason", (r: Any) => { r.suites[0].variants[0].caughtBy = "another property"; },
    (_f: Any, suite: Any) => [`${FIRST}: variant "variant 0000" is recorded as caught by "another property", not by the property its suite named, "the property"`,
      `${FIRST}: ${suite.minimumVariants - 1} catches recorded for the property its suite named, below its pinned minimum of ${suite.minimumVariants}`]],
  ["an unknown field in the report", (r: Any) => { r.reviewedBy = "someone"; },
    () => [`${FV_REPORT}: malformed report: the report must hold exactly schemaVersion, artifactKind, source and suites, in that order`]],
  ["an unknown field in a suite", (r: Any) => { r.suites[0].method = "exhaustive"; },
    () => [`${FV_REPORT}: malformed report: ${FIRST} must hold exactly id, counts, tests and variants, in that order`]],
  ["another artifact's kind", (r: Any) => { r.artifactKind = "exact-source-and-tested-artifact-manifest"; },
    () => [`${FV_REPORT}: malformed report: artifactKind must be site-behavior-formal-verification-execution-report`]]
] as const;

test(`the formal-verification gate refuses each report that does not meet its rule: ${REFUSED_REPORTS.map(([name]) => name).join("; ")}`, async (t) => {
  const c = await contract(); const release = await releaseLib(); const f = fixture(t); f.bind();
  assert.equal(f.report.suites[0].id, FIRST);
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  for (const [name, change, reasons] of REFUSED_REPORTS) {
    const report = structuredClone(f.report);
    (change as (r: Any) => void)(report);
    // Each report is held by the binding like the good one, so only the
    // gate's reading of its content stands in its way.
    f.write(FV_REPORT, report);
    const bound = structuredClone(binding);
    bound.evidence.find((e: Any) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(f.root, FV_REPORT)));
    const result = release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(bound));
    assert.equal(result.status, "fail", name);
    assert.deepEqual(result.reasons, (reasons as (f: Any, suite: Any) => string[])(f, fvGate().requiredSuites[0]), name);
  }
  // The good report, put back, passes again: each refusal above was the report's.
  f.write(FV_REPORT, f.report);
  assert.equal(release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(binding)).status, "pass");
});

test("a report that cannot be read as one fails the formal-verification gate and no other", async (t) => {
  const c = await contract(); const release = await releaseLib(); const f = fixture(t);
  // Bound and signed as it is: the carrier authenticates bytes, and does not read them.
  writeFileSync(path.join(f.root, FV_REPORT), "{ not json\n");
  f.evidence.find((e) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(f.root, FV_REPORT)));
  f.replaceBundle(FV_BUNDLE, v1CiBundleFixture(f.root, f.candidate, FV_REPORT));
  f.bind();
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  assert.deepEqual(release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(binding)).reasons,
    [`${FV_REPORT}: the report is not JSON`]);

  for (const [bytes, reason] of [
    [Buffer.from([0xff, 0xfe, 0x00, 0x7b]), `${FV_REPORT}: the report is not UTF-8`],
    ["[]\n", `${FV_REPORT}: malformed report: the report must hold exactly schemaVersion, artifactKind, source and suites, in that order`],
    // Valid JSON of a good report, in another serialization.
    [JSON.stringify(f.report), `${FV_REPORT}: the report is not in its canonical serialization`],
    [`${serialize(f.report)}\n`, `${FV_REPORT}: the report is not in its canonical serialization`],
    // The canonical text behind a byte order mark, which a decoder drops: other bytes, so another file.
    [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(serialize(f.report))]), `${FV_REPORT}: the report is not in its canonical serialization`]
  ] as const) {
    writeFileSync(path.join(f.root, FV_REPORT), bytes);
    const bound = structuredClone(binding);
    bound.evidence.find((e: Any) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(f.root, FV_REPORT)));
    assert.deepEqual(release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(bound)).reasons, [reason]);
  }
});

test("a carrier with no report, or no bundle for it, is refused, and the gate says which is missing", async (t) => {
  const c = await contract(); const release = await releaseLib();
  for (const relative of [FV_REPORT, FV_BUNDLE]) {
    const f = fixture(t);
    f.evidence.splice(f.evidence.findIndex((e: Any) => e.path === relative), 1);
    unlinkSync(path.join(f.root, relative)); f.bind();
    let problem = "";
    assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, f.options), (error: Error) => { problem = error.message; return true; });
    assert.equal(problem, `v1 binding omits required evidence ${relative}`);
    assert.equal(f.calls.length, 0, "nothing is sent for authentication from an incomplete carrier");
    const result = release.evaluateFormalVerification("formal-verification", fvGate(), f.root, failedContext(problem));
    assert.equal(result.status, "fail");
    assert.deepEqual(result.reasons, [
      `v1 release candidate verification failed: v1 binding omits required evidence ${relative}`,
      FV_UNVERIFIED,
      ...(relative === FV_REPORT ? [`${FV_REPORT} does not exist`] : [])
    ]);
  }
});

test("a bundle that does not verify, or that was signed for another subject, fails the carrier by the report's name", async (t) => {
  const c = await contract(); const release = await releaseLib();
  // Stands for the host verifier, which holds a bundle to the digest of the
  // one file it was made for.
  const subjectBound = (request: Any) => {
    const bundle = JSON.parse(readFileSync(request.bundlePath, "utf8"));
    const statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString());
    if (statement.subject[0].digest.sha256 !== hash(readFileSync(request.artifactPath))) throw new Error("the bundle's subject digest is not this artifact's");
  };
  const withBundles = (rewire: (f: ReturnType<typeof fixture>) => void) => {
    const f = fixture(t);
    rewire(f); f.bind();
    return f;
  };

  // Each bundle signed for its own artifact: the carrier verifies.
  const good = withBundles(() => {});
  const binding = c.verifyV1ReleaseBinding(good.root, good.instruments, { attestationVerifier: subjectBound });
  assert.equal(release.evaluateFormalVerification("formal-verification", fvGate(), good.root, verifiedContext(binding)).status, "pass");

  // The container evidence's bundle, a real signature of another subject, put in the report's place.
  const swapped = withBundles((f) => {
    f.replaceBundle(FV_BUNDLE, v1CiBundleFixture(f.root, f.candidate, canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH));
  });
  const OTHER_SUBJECT = "formal-verification-report attestation did not verify: the bundle's subject digest is not this artifact's";
  assert.throws(() => c.verifyV1ReleaseBinding(swapped.root, swapped.instruments, { attestationVerifier: subjectBound }), (error: Error) => error.message === OTHER_SUBJECT);
  assert.deepEqual(release.evaluateFormalVerification("formal-verification", fvGate(), swapped.root, failedContext(OTHER_SUBJECT)).reasons,
    [`v1 release candidate verification failed: ${OTHER_SUBJECT}`, FV_UNVERIFIED]);

  // A report edited after it was signed: the bundle no longer covers its bytes.
  const edited = withBundles((f) => {
    const report = structuredClone(f.report);
    report.suites[0].variants.pop();
    f.rewriteReport(report);
  });
  assert.throws(() => c.verifyV1ReleaseBinding(edited.root, edited.instruments, { attestationVerifier: subjectBound }), (error: Error) => error.message === OTHER_SUBJECT);

  // A verifier that refuses only this subject, as a bad signature would.
  const f = fixture(t); f.bind();
  const calls: string[] = [];
  const refusing = (request: Any) => { calls.push(request.subject); if (request.subject === "formal-verification-report") throw new Error("invalid signature"); };
  assert.throws(() => c.verifyV1ReleaseBinding(f.root, f.instruments, { attestationVerifier: refusing }),
    (error: Error) => error.message === "formal-verification-report attestation did not verify: invalid signature");
  assert.deepEqual(calls, ["container-evidence", "container-package-inventory", "formal-verification-report"]);
});

test("the formal-verification gate trusts no verdict but a verified one for this subject, this file and this candidate", async (t) => {
  const c = await contract(); const release = await releaseLib(); const f = fixture(t); f.bind();
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  const evaluate = (change: (b: Any) => void) => {
    const copy = structuredClone(binding);
    change(copy);
    return release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(copy));
  };
  assert.equal(evaluate(() => {}).status, "pass");
  for (const [name, change] of [
    ["no verdict", (b: Any) => { delete b.attestationVerifications.formalVerificationReport; }],
    ["no verdicts at all", (b: Any) => { delete b.attestationVerifications; }],
    ["an unverified status", (b: Any) => { b.attestationVerifications.formalVerificationReport.status = "skipped"; }],
    ["another subject's verdict", (b: Any) => { b.attestationVerifications.formalVerificationReport = b.attestationVerifications.containerEvidence; }],
    ["another subject's name", (b: Any) => { b.attestationVerifications.formalVerificationReport.subject = "container-evidence"; }],
    ["another file", (b: Any) => { b.attestationVerifications.formalVerificationReport.artifactPath = path.join(f.root, canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH); }],
    ["another bundle", (b: Any) => { b.attestationVerifications.formalVerificationReport.bundlePath = path.join(f.root, canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH); }],
    ["a signer at another commit", (b: Any) => { b.attestationVerifications.formalVerificationReport.signerDigest = "e".repeat(40); }],
    ["a source at another commit", (b: Any) => { b.attestationVerifications.formalVerificationReport.sourceDigest = "e".repeat(40); }]
  ] as const) {
    const result = evaluate(change as (b: Any) => void);
    assert.equal(result.status, "fail", name);
    assert.deepEqual(result.reasons, [FV_UNVERIFIED], name);
  }
  // A binding that does not name a full commit and a full tree: the report would be held to
  // nothing on that side, so there is no pass, whatever the report says of itself.
  const NO_CANDIDATE = "the binding does not name a full candidate commit and tree, so no report can be held to them";
  assert.deepEqual(evaluate((b) => { delete b.candidateTree; }).reasons, [NO_CANDIDATE]);
  assert.deepEqual(evaluate((b) => { b.candidateTree = null; }).reasons, [NO_CANDIDATE, `the report is for tree ${f.candidateTree}, not null`]);
  assert.deepEqual(evaluate((b) => { b.candidateTree = f.candidateTree.slice(0, 12); }).reasons,
    [NO_CANDIDATE, `the report is for tree ${f.candidateTree}, not ${f.candidateTree.slice(0, 12)}`]);
  assert.deepEqual(evaluate((b) => { delete b.candidateCommit; }).reasons,
    ["no verified measurement candidate is available", NO_CANDIDATE, FV_UNVERIFIED]);
  // With no tree to hold it to, a report for another tree would otherwise stand.
  const elsewhere = structuredClone(f.report);
  elsewhere.source.tree = "d".repeat(40);
  f.write(FV_REPORT, elsewhere);
  const treeless = evaluate((b) => { delete b.candidateTree; b.evidence.find((e: Any) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(f.root, FV_REPORT))); });
  assert.equal(treeless.status, "fail");
  assert.deepEqual(treeless.reasons, [NO_CANDIDATE]);
  f.write(FV_REPORT, f.report);
  assert.equal(evaluate(() => {}).status, "pass");

  // The report on disk is no longer the bytes the binding holds.
  const later = structuredClone(f.report);
  later.suites[0].variants.push({ variant: "zz added later", property: "the property", caughtBy: "the property" });
  f.write(FV_REPORT, later);
  assert.deepEqual(evaluate(() => {}).reasons, [`${FV_REPORT} is not the report the binding holds by digest`]);
  // The binding names the report under another category.
  f.write(FV_REPORT, f.report);
  assert.equal(evaluate(() => {}).status, "pass");
  assert.deepEqual(evaluate((b) => { b.evidence.find((e: Any) => e.path === FV_REPORT).category = "formal-verification-attestation"; }).reasons,
    [`${FV_REPORT} is not the report the binding holds by digest`]);
});

test("the gate's own configuration is held, and a report source that cannot be read fails this gate alone", async (t) => {
  const release = await releaseLib();
  const c = await contract(); const f = fixture(t); f.bind();
  const binding = c.verifyV1ReleaseBinding(f.root, f.instruments, f.options);
  const withGate = (change: (gate: Any) => void) => { const gate = fvGate(); change(gate); return release.evaluateFormalVerification("formal-verification", gate, f.root, verifiedContext(binding)).reasons; };
  assert.deepEqual(withGate((gate) => { gate.report = "research/elsewhere.json"; }), [`gate config: report must be ${FV_REPORT}`]);
  assert.deepEqual(withGate((gate) => { gate.bundle = "research/elsewhere.bundle.json"; }), [`gate config: bundle must be ${FV_BUNDLE}`]);
  // The list is the contract's or the gate is refused: this function can be handed any gate,
  // and a manifest of another profile reaches it with no profile check before it. Each list
  // below is judged against a report that meets the contract's own list.
  const NOT_THE_CONTRACT = "gate config: requiredSuites must be exactly the release contract's list";
  for (const [name, change] of [
    ["no list", (gate: Any) => { delete gate.requiredSuites; }],
    ["an empty list", (gate: Any) => { gate.requiredSuites = []; }],
    ["a minimum lowered", (gate: Any) => { gate.requiredSuites[0].minimumTests -= 1; }],
    ["a minimum raised", (gate: Any) => { gate.requiredSuites[0].minimumVariants += 1; }],
    ["a suite dropped", (gate: Any) => { gate.requiredSuites.pop(); }],
    ["a suite added", (gate: Any) => { gate.requiredSuites.push({ id: "lib/zz-more.test.ts", minimumTests: 1, minimumVariants: 0 }); }],
    ["another order", (gate: Any) => { gate.requiredSuites.reverse(); }],
    ["an entry's fields in another order", (gate: Any) => { const { id, minimumTests, minimumVariants } = gate.requiredSuites[0]; gate.requiredSuites[0] = { id, minimumVariants, minimumTests }; }],
    // Written out, -0 is 0, so the list reads the same as the contract's. The profile check refuses it by value, and so does this.
    ["a minimum of zero written as minus zero", (gate: Any) => { const entry = gate.requiredSuites.find((suite: Any) => suite.minimumVariants === 0); assert.ok(entry); entry.minimumVariants = -0; assert.equal(JSON.stringify(gate.requiredSuites), JSON.stringify(c.V1_REQUIRED_SUITES)); }]
  ] as const) {
    assert.deepEqual(withGate(change as (gate: Any) => void), [NOT_THE_CONTRACT], name);
  }
  assert.deepEqual(fvGate().requiredSuites, c.V1_REQUIRED_SUITES);
  assert.deepEqual(withGate(() => {}), release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(binding)).reasons);

  // A short list of the gate's own, with a signed and bound report that meets that list
  // exactly: the report is judged by the contract's list, so every other suite is absent.
  const [first, second] = c.V1_REQUIRED_SUITES;
  const short = fv.buildFormalVerificationReport({ commit: f.candidate, tree: f.candidateTree, suites: requiredSuiteRecords().slice(0, 1) });
  f.write(FV_REPORT, short);
  const bound = structuredClone(binding);
  bound.evidence.find((e: Any) => e.path === FV_REPORT).sha256 = hash(readFileSync(path.join(f.root, FV_REPORT)));
  assert.deepEqual(fv.formalVerificationReportProblems(short, [first], { commit: f.candidate, tree: f.candidateTree }), [], "the report does meet the short list");
  const weak = release.evaluateFormalVerification("formal-verification", { ...fvGate(), requiredSuites: [first] }, f.root, verifiedContext(bound));
  assert.equal(weak.status, "fail");
  assert.deepEqual(weak.reasons.slice(0, 2), [NOT_THE_CONTRACT, `required suite ${second.id} is absent from the report`]);
  assert.equal(weak.reasons.length, c.V1_REQUIRED_SUITES.length);
  // The same report under the contract's own list fails on the absent suites alone.
  assert.deepEqual(release.evaluateFormalVerification("formal-verification", fvGate(), f.root, verifiedContext(bound)).reasons, weak.reasons.slice(1));
  f.write(FV_REPORT, f.report);

  // Through the whole evaluator, on a manifest of two gates: a directory where
  // the report should be cannot be read, and only this gate says so.
  const root = mkdtempSync(path.join(tmpdir(), "sbl-fv-crash-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const decided = { status: "approved", decidedBy: "Fixture Maintainer", decidedAt: "2026-09-06T10:00:00.000Z" };
  const two = (gates: Any) => ({ schemaVersion: 1, artifactKind: "site-behavior-release-readiness-manifest", targetRelease: "1.0.0", decisions: { scope: decided }, gates });
  const decisions = { kind: "decisions", title: "Decisions", requiredDecisions: ["scope"] };
  const now = Date.parse("2026-09-06T11:00:00Z");
  writeFileSync(path.join(root, "RELEASE_READINESS.json"), serialize(two({ "decisions-approved": decisions })));
  const alone = release.evaluateReleaseReadiness(root, now);
  assert.deepEqual(alone.gates.map((gate: Any) => [gate.id, gate.status]), [["decisions-approved", "pass"]]);
  writeFileSync(path.join(root, "RELEASE_READINESS.json"), serialize(two({ "decisions-approved": decisions, "formal-verification": fvGate() })));
  mkdirSync(path.join(root, FV_REPORT), { recursive: true });
  const both = release.evaluateReleaseReadiness(root, now);
  assert.equal(both.ready, false);
  assert.deepEqual(both.gates[0], alone.gates[0], "the other gate's verdict and reasons are the ones it has alone");
  assert.deepEqual([both.gates[1].id, both.gates[1].kind, both.gates[1].status], ["formal-verification", "formal-verification", "fail"]);
  assert.ok(both.gates[1].reasons.includes(`${FV_REPORT} could not be read: EISDIR`), both.gates[1].reasons.join("\n"));
  assert.ok(both.gates[1].reasons.includes(FV_UNVERIFIED));
});

async function oneGate(f: ReturnType<typeof fixture>, id: string, m: Any = manifest()) {
  // Isolate an evaluator using the historical contract seam. The live CLI
  // separately requires the complete investigative-v1 contract.
  const { evaluateReleaseReadiness } = await nativeImport(
    pathToFileURL(path.resolve("scripts/release-readiness-lib.mjs")).href
  );
  const input = structuredClone(m);
  delete input.releaseProfile;
  input.gates = { [id]: input.gates[id] };
  f.write("RELEASE_READINESS.json", input);
  const result = evaluateReleaseReadiness(f.root);
  assert.deepEqual(result.manifestProblems, []);
  assert.equal(result.gates.length, 1);
  return result.gates[0];
}

test("the archive gate refuses an absent annotated release or damaged receipt", async t => {
  const f = fixture(t);
  const dir = "docs/release-receipts";
  const check = async () => {
    const gate = await oneGate(f, "release-receipt-archive");
    assert.equal(gate.status, "fail");
    return gate.reasons.join("\n");
  };
  mkdirSync(path.join(f.root, dir), { recursive: true });
  f.git("tag", "-a", "v1.0.0-rc.1", "-m", "Local candidate");
  f.git("tag", "v0.3.0"); // A lightweight local pointer is not an annotated release.
  const missing = await check();
  assert.match(missing, /v1\.0\.0-rc\.1 has no archive directory/);
  assert.doesNotMatch(missing, /v0\.3\.0/);
  const record = dir + "/1.0.0-rc.1/release-receipt.json";
  f.write(record, "{");
  assert.match(await check(), /release-receipt\.json is not valid JSON/);
  const receipt = JSON.parse(readFileSync(record, "utf8"));
  receipt.release.version = "1.0.0";
  f.write(record, receipt);
  assert.match(await check(), /release\.version must match archive directory/);
});

test("archived governance follows the tagged job list and rejects shifted rules or bytes", async t => {
  const f = fixture(t);
  const script = (file: string) => nativeImport(pathToFileURL(path.resolve("scripts", file)).href);
  const { archivedReleaseGovernanceProblems } = await script("release-readiness-lib.mjs");
  const { serializeCanonicalEvidence } = await script("operator-evidence-common.mjs");
  const { releaseTagGovernanceReceiptProblems, releaseTagGovernanceReceiptPath } =
    await script("release-tag-governance-receipt-lib.mjs");
  const archived = JSON.parse(readFileSync("docs/release-receipts/1.0.0/release-receipt.json", "utf8"));
  const receipt = JSON.parse(readFileSync(releaseTagGovernanceReceiptPath(archived.releaseTagGovernanceReceiptSha256), "utf8"));
  const checks = receipt.rulesets.productionEvidence.rules[3].parameters.required_status_checks;
  checks[0].context = "Earlier test job";
  const jobs = checks.map((check: { context: string }) => check.context);
  const bytes = serializeCanonicalEvidence(receipt);
  const digest = hash(bytes);
  const file = releaseTagGovernanceReceiptPath(digest);
  const list = ".github/required-ci-jobs.json";
  f.write(file, bytes);
  f.write(list, { schemaVersion: 1, jobs });
  const source = f.commit("Earlier release");
  const problems = (commit: string) => archivedReleaseGovernanceProblems(f.root, commit, digest, {
    requiresMeasurementBinding: false
  });
  assert.match(releaseTagGovernanceReceiptProblems(receipt).join(" "), /productionEvidence/);
  f.write(list, { schemaVersion: 1, jobs: [...jobs].reverse() });
  assert.match(problems(f.commit("Different order")).join(" "), /productionEvidence/);
  assert.deepEqual(problems(source), []);
  f.write(list, { schemaVersion: 1, jobs: jobs.concat(jobs[0]) });
  assert.match(problems(f.commit("Duplicate job")).join(" "), /must not repeat/);
  unlinkSync(path.join(f.root, list));
  assert.match(problems(f.commit("Missing list")).join(" "), /required-ci-jobs\.json unavailable/);
  f.write(file, bytes + " ");
  assert.match(problems(f.commit("Tampered receipt")).join(" "), /content-addressed sha256/);
  assert.deepEqual(problems(source), []);
});

test("the compatibility promise pin rejects a changed or missing document", async t => {
  const f = fixture(t);
  const file = manifest().decisions.compatibilitySurface.document;
  const check = () => oneGate(f, "compatibility-surface-pinned");
  f.write(file, readFileSync(file, "utf8"));
  assert.equal((await check()).status, "pass");
  f.write(file, "Different promise\n");
  assert.equal((await check()).status, "fail");
  unlinkSync(path.join(f.root, file));
  assert.equal((await check()).status, "fail");
});

test("errata require the approved disposition, pinned RFC and the page linked by the frozen schemas", async t => {
  const f = fixture(t);
  const id = "errata-resolution";
  const m = manifest();
  const gate = m.gates[id];
  const page = "app/methodology/page.tsx";
  const published = readFileSync(page, "utf8");
  const rfc = readFileSync(gate.document, "utf8");
  assert.match(readFileSync("public/_headers", "utf8"), /Link: <\/methodology\/#schema-errata>; rel="describedby"/);
  f.write(page, published);
  f.write(gate.document, rfc);
  const check = () => oneGate(f, id, m);
  assert.equal((await check()).status, "pass");
  for (const code of gate.requiredErrata) {
    f.write(page, published.replaceAll(code, "missing"));
    assert.equal((await check()).status, "fail", code);
  }
  f.write(page, published);
  f.write(gate.document, rfc + "\n");
  assert.equal((await check()).status, "fail");
  f.write(gate.document, rfc);
  m.decisions[gate.resolvedBy].dispositionSha256 = "0".repeat(64);
  assert.equal((await check()).status, "fail");
});

test("explicit failure recovery scope requires each disabled production flag and a human decision", async t => {
  const f = fixture(t);
  const m = manifest();
  const flags = ["SITE_BEHAVIOR_LAB_DURABLE_JOBS", "SITE_BEHAVIOR_LAB_CONTAINER_SHARDING", "SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES"];
  const vars = Object.fromEntries(flags.map(flag => [flag, "0"]));
  const check = () => {
    f.write("wrangler.container.jsonc", { vars });
    return oneGate(f, "durable-soak", m);
  };
  assert.equal((await check()).status, "pass");
  for (const name of flags) {
    vars[name] = "1";
    assert.equal((await check()).status, "fail", name);
    delete vars[name];
    assert.equal((await check()).status, "fail", name);
    vars[name] = "0";
  }
  for (const [key, value] of [["status", "pending"], ["decidedBy", "  "], ["decidedAt", "not a date"]]) {
    m.decisions.jobRecovery = { ...manifest().decisions.jobRecovery, [key]: value };
    assert.equal((await check()).status, "fail", key);
  }
});

test("release governance refuses missing selection, bypasses and changed check identities", async t => {
  const f = fixture(t);
  const gate = await oneGate(f, "release-tag-governance");
  assert.equal(gate.status, "fail");
  assert.match(gate.reasons.join(" "), /must select one maintainer-reviewed/);
  const { releaseTagGovernanceReceiptProblems, releaseTagGovernanceReceiptPath } =
    await nativeImport(pathToFileURL(path.resolve("scripts/release-tag-governance-receipt-lib.mjs")).href);
  const archived = JSON.parse(readFileSync("docs/release-receipts/1.0.0/release-receipt.json", "utf8"));
  const receipt = JSON.parse(readFileSync(releaseTagGovernanceReceiptPath(archived.releaseTagGovernanceReceiptSha256), "utf8"));
  const checks = receipt.rulesets.productionEvidence.rules[3].parameters.required_status_checks;
  const contexts = checks.map((check: { context: string }) => check.context);
  assert.deepEqual(releaseTagGovernanceReceiptProblems(receipt, contexts), []);
  for (const alter of [
    (r: Any) => r.bypassActors.push({ actorType: "Integration", actorId: 1111, bypassMode: "always" }),
    (r: Any) => r.rules[3].parameters.required_status_checks.pop(),
    (r: Any) => { r.rules[3].parameters.required_status_checks[0].integration_id = 0; },
    (r: Any) => { r.enforcement = "disabled"; }
  ]) {
    const changed = structuredClone(receipt);
    alter(changed.rulesets.productionEvidence);
    assert.ok(releaseTagGovernanceReceiptProblems(changed, contexts).length);
  }
});

test("investigative readiness rejects unused research inputs before evaluating gates", () => {
  const cli = path.resolve("scripts/release-readiness.mjs");
  for (const mode of ["--report", "--check"]) {
    const run = spawnSync(process.execPath, [cli, mode, "--live-artifact-context", "/unused",
      "--live-artifact-context-sha256", "a".repeat(64)], { encoding: "utf8", timeout: 15_000 });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /investigative-v1 does not read live artifact context/);
    assert.equal(run.stdout, "");
  }
});

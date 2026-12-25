// Lean v1 qualification is separate from the research measurement programme.
// This module authenticates a source snapshot and retained evidence. It never
// turns a review, a fixture, or a healthy deployment into an error-rate claim.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { v1ReleaseTarget } from "./release-versions.mjs";

export const V1_PROFILE = "investigative-v1";
export const V1_BINDING_PATH = "research/v1-release-binding.json";
export const V1_BINDING_KIND = "site-behavior-v1-release-binding";
export const V1_GATES = Object.freeze({
  "decisions-approved": "decisions",
  "release-tag-governance": "release-tag-governance",
  "release-candidate-binding": "release-candidate-binding",
  "compatibility-surface-pinned": "document-digest",
  "errata-resolution": "errata",
  "published-corpus-consistency": "published-corpus-consistency",
  "release-receipt-archive": "receipt-archive",
  "durable-soak": "durable-soak",
  "formal-verification": "formal-verification"
});
// Keep the minimum scope independent of the two editable manifest lists.
// Additional decisions still go through the ordinary approval checks.
const V1_REQUIRED_DECISIONS = Object.freeze([
  "claimBoundary", "stableApiClaim", "compatibilitySurface", "reportRevisionR3",
  "calibrationCensoringPolicy", "wasmReproducibility", "jobRecovery", "v1EvidenceScope"
]);
export const V1_FORMAL_VERIFICATION_REPORT_PATH = "research/measurement-candidate/site-behavior-lab-formal-verification-report.json";
export const V1_FORMAL_VERIFICATION_BUNDLE_PATH = "research/measurement-candidate/formal-verification-report.bundle.json";
// Every active test file a row of docs/formal-verification.md cites, with the least
// its run must show: tests that passed, and catches the harness recorded.
// minimumVariants counts catches, and a variant caught for two properties is
// two of them. The manifest's requiredSuites must equal this list (see
// v1ProfileProblems). These floors detect counts below the last reviewed
// run. New tests above a floor can disappear until that pin is raised. Even
// at the floor, counts alone say nothing about the strength of the tests.
// The address kernel and the TLA+ conformance suite under scripts record no
// catch: their seeded faults do not go through the harness's catch log.
export const V1_REQUIRED_SUITES = Object.freeze([
  { id: "investigation/test/case-exploration.test.ts", minimumTests: 131, minimumVariants: 123 },
  { id: "investigation/test/evidence-model.test.ts", minimumTests: 24, minimumVariants: 148 },
  { id: "investigation/test/purge.test.ts", minimumTests: 22, minimumVariants: 21 },
  { id: "investigation/test/readings.test.ts", minimumTests: 134, minimumVariants: 129 },
  { id: "lib/address-kernel.test.ts", minimumTests: 10, minimumVariants: 0 },
  { id: "lib/finite-check.test.ts", minimumTests: 9, minimumVariants: 1 },
  { id: "lib/fv-coverage-loss.test.ts", minimumTests: 26, minimumVariants: 19 },
  { id: "lib/fv-ipv4-classifier.test.ts", minimumTests: 125, minimumVariants: 113 },
  { id: "lib/fv-online.test.ts", minimumTests: 17, minimumVariants: 9 },
  { id: "lib/fv-producer-identity.test.ts", minimumTests: 38, minimumVariants: 29 },
  { id: "lib/fv-report-consistency.test.ts", minimumTests: 26, minimumVariants: 15 },
  { id: "lib/fv-share-lifecycle.test.ts", minimumTests: 5, minimumVariants: 3 },
  { id: "lib/fv-v3-comparisons.test.ts", minimumTests: 17, minimumVariants: 10 },
  { id: "lib/fv-warning-fragments.test.ts", minimumTests: 22, minimumVariants: 15 },
  { id: "lib/turnstile-probe-cache-walk.test.ts", minimumTests: 4, minimumVariants: 0 },
  { id: "lib/turnstile-probe-cache.test.ts", minimumTests: 11, minimumVariants: 0 },
  { id: "scripts/tla-case-machine-conformance.test.mjs", minimumTests: 31, minimumVariants: 0 }
].map((entry) => Object.freeze(entry)));
// A new file needs an explicit classification. Historical and workspace
// checks still block a release, but cannot inflate the live scanner counts.
export const V1_EXECUTION_SCOPES = Object.freeze({
  production: Object.freeze([
    "lib/address-kernel.test.ts",
    "lib/fv-ipv4-classifier.test.ts",
    "lib/fv-online.test.ts",
    "lib/fv-share-lifecycle.test.ts",
    "lib/fv-v3-comparisons.test.ts",
    "lib/turnstile-probe-cache-walk.test.ts",
    "lib/turnstile-probe-cache.test.ts"
  ]),
  workspace: Object.freeze([
    "investigation/test/case-exploration.test.ts",
    "investigation/test/evidence-model.test.ts",
    "investigation/test/purge.test.ts",
    "investigation/test/readings.test.ts",
    "scripts/tla-case-machine-conformance.test.mjs"
  ]),
  legacy: Object.freeze([
    "lib/fv-coverage-loss.test.ts",
    "lib/fv-producer-identity.test.ts",
    "lib/fv-report-consistency.test.ts",
    "lib/fv-warning-fragments.test.ts"
  ]),
  harness: Object.freeze([
    "lib/finite-check.test.ts"
  ])
});
// Every gate this contract defers, with its kind: the two research
// programmes, and nothing else. v1ProfileProblems holds each record by id and
// refuses any other id in deferredGates.
const V1_DEFERRALS = Object.freeze([["detector-calibration", "calibration"], ["aa-repeatability", "aa-study"]]);
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REPOSITORY = "iAnonymous3000/site-behavior-lab";
const FIXED_EVIDENCE = Object.freeze({
  "research/measurement-candidate/site-behavior-lab-container-release-evidence.json": "container-evidence",
  "research/measurement-candidate/container-evidence-manifest.bundle.json": "container-attestation",
  "research/measurement-candidate/site-behavior-lab-container-package-inventory.json": "container-package-inventory",
  "research/measurement-candidate/container-package-inventory.bundle.json": "container-package-attestation",
  [V1_FORMAL_VERIFICATION_REPORT_PATH]: "formal-verification-report",
  [V1_FORMAL_VERIFICATION_BUNDLE_PATH]: "formal-verification-attestation"
});
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (v, expected) => record(v) && isDeepStrictEqual(Object.keys(v).sort(), [...expected].sort());
const text = (v) => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 4096;
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const instant = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

function git(rootDir, args) {
  return execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}
function bytes(rootDir, relative) {
  requireValue(typeof relative === "string" && relative.length <= 512 && !relative.includes("\\") &&
    !path.isAbsolute(relative) && relative.split("/").every((s) => s && s !== "." && s !== ".."), "unsafe evidence path");
  const absolute = path.join(rootDir, relative);
  requireValue(realpathSync(absolute) === path.join(realpathSync(rootDir), relative), `${relative} traverses a symbolic link`);
  const stat = lstatSync(absolute);
  requireValue(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= 16 * 1024 * 1024, `${relative} is not a bounded regular evidence file`);
  return readFileSync(absolute);
}
function json(rootDir, relative) {
  const raw = bytes(rootDir, relative);
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  requireValue(Buffer.from(`${JSON.stringify(value, null, 2)}\n`).equals(raw), `${relative} must be canonical JSON`);
  return value;
}

export function v1ProfileProblems(manifest) {
  if (manifest.releaseProfile === undefined) return []; // Historical research contract.
  const problems = [];
  if (manifest.releaseProfile !== V1_PROFILE) return ["unknown releaseProfile"];
  if (!manifest.targetRelease || v1ReleaseTarget(manifest.targetRelease) !== manifest.targetRelease) {
    problems.push("investigative-v1 requires an exact 1.0.x target release");
  }
  const actual = Object.fromEntries(Object.entries(manifest.gates ?? {}).map(([id, gate]) => [id, gate?.kind]));
  if (!isDeepStrictEqual(actual, V1_GATES)) problems.push("investigative-v1 must retain its complete gate set and kinds");
  const required = manifest.gates?.["decisions-approved"]?.requiredDecisions;
  if (!Array.isArray(required) || !required.every(text) || new Set(required).size !== required.length) {
    problems.push("decisions-approved must list unique decision names");
  } else {
    for (const name of V1_REQUIRED_DECISIONS) {
      if (!required.includes(name) || !record(manifest.decisions?.[name])) {
        problems.push(`investigative-v1 must retain decision ${name} in decisions and requiredDecisions`);
      }
    }
  }
  const scope = manifest.decisions?.v1EvidenceScope;
  if (scope?.selected !== V1_PROFILE || scope?.status !== "approved" || !text(scope.decidedBy) || !instant(scope.decidedAt)) {
    problems.push("investigative-v1 requires the approved v1EvidenceScope decision");
  }
  if (manifest.decisions?.jobRecovery?.selected !== "explicit-failure-safe-retry" ||
      manifest.decisions?.stableApiClaim?.recommended !== false) problems.push("investigative-v1 must preserve its lean recovery and API scope");
  // The two research programmes are deferred to 1.1, and the research
  // programme's own binding reads their records. Every deferral is held by
  // id: a removed, retargeted or reasonless record, and a gate that is live
  // while its record stands, are refusals that name the gate. A manifest edit
  // alone can therefore neither drop a deferred gate from both releases nor
  // put one back; restoring a gate takes the reviewed edit to this contract.
  for (const [id, kind] of V1_DEFERRALS) {
    const deferred = manifest.deferredGates?.[id];
    if (deferred?.kind !== kind || deferred.deferredTo !== "1.1.0" || !text(deferred.reason)) problems.push(`${id} must retain its explicit 1.1 deferral`);
    if (Object.hasOwn(manifest.gates ?? {}, id)) problems.push(`${id} is deferred to 1.1 and must not also be a live gate`);
  }
  // The deferral list is closed, as the live gate set is. A gate that was
  // removed from this contract has no place in either, so a manifest edit
  // alone cannot bring one back as a record that readiness would then list by
  // name beside the real deferrals.
  for (const id of Object.keys(manifest.deferredGates ?? {})) {
    if (!V1_DEFERRALS.some(([known]) => known === id)) problems.push(`${id} is not a gate this contract defers`);
  }
  // The formal-verification gate's list is held entry by entry, as each
  // deferral is by id. A manifest edit alone can neither drop a required suite
  // nor lower what one must show: each is a refusal that names the suite, and
  // so is a suite this contract does not pin. Adding a suite or moving a
  // minimum takes the reviewed edit to V1_REQUIRED_SUITES.
  //
  // An entry's fields are held to their order too. The report's rule and the
  // gate read the list as written, so an entry with the same values in
  // another order would pass here and be refused there as a broken gate
  // configuration, which says nothing of what to fix.
  if (!isDeepStrictEqual(manifest.gates?.["formal-verification"]?.executionScopes, V1_EXECUTION_SCOPES)) {
    problems.push("formal-verification must retain the reviewed execution scopes");
  }
  const suites = manifest.gates?.["formal-verification"]?.requiredSuites;
  const listed = new Map((Array.isArray(suites) ? suites : []).filter(record).map((entry) => [entry.id, entry]));
  let suiteProblems = 0;
  for (const required of V1_REQUIRED_SUITES) {
    const entry = listed.get(required.id);
    if (entry === undefined) problems.push(`formal-verification must retain required suite ${required.id}`);
    else if (!isDeepStrictEqual(entry, required)) problems.push(`formal-verification must keep the pinned minimums of ${required.id}`);
    else if (!isDeepStrictEqual(Object.keys(entry), Object.keys(required))) {
      problems.push(`formal-verification must write the entry for ${required.id} with its fields in the order ${Object.keys(required).join(", ")}`);
    } else continue;
    suiteProblems += 1;
  }
  for (const id of listed.keys()) {
    if (V1_REQUIRED_SUITES.some((required) => required.id === id)) continue;
    problems.push(`formal-verification names a suite this contract does not pin: ${String(id)}`);
    suiteProblems += 1;
  }
  // What is left once every entry is in order: a repeated entry, an entry
  // that is no record, or another order. Compared as written, which is how
  // the gate compares the list, so the two accept the same manifests.
  if (suiteProblems === 0 && JSON.stringify(suites) !== JSON.stringify(V1_REQUIRED_SUITES)) problems.push("formal-verification must list its required suites exactly as this contract does");
  if (manifest.gates?.["release-candidate-binding"]?.artifact !== V1_BINDING_PATH ||
      manifest.gates?.["published-corpus-consistency"]?.artifact !== "public/corpus-stats.json" ||
      manifest.gates?.["formal-verification"]?.report !== V1_FORMAL_VERIFICATION_REPORT_PATH ||
      manifest.gates?.["formal-verification"]?.bundle !== V1_FORMAL_VERIFICATION_BUNDLE_PATH) problems.push("v1 evidence paths must remain fixed");
  return problems;
}

// Everything a carrier may bind: the fixed files below and one or more
// release governance receipts. A gate of this contract reads each fixed file
// and the one governance receipt the operator selects; a second receipt is
// admitted and held by digest, and nothing reads it. A
// hosted evidence archive is not admitted: the gates that authenticated one
// (the lifecycle receipt and the WAF ceilings) are gone, and the durable-soak
// gate reads none under the recovery scope this profile requires, so an
// admitted archive would be bytes that no gate examines.
function allowedEvidence(entry) {
  if (FIXED_EVIDENCE[entry.path]) return entry.category === FIXED_EVIDENCE[entry.path];
  if (/^research\/ops-receipts\/release-tag-governance\/[0-9a-f]{64}\.json$/.test(entry.path)) return entry.category === "release-tag-governance-receipt";
  return false;
}
// What the binding's producer (scripts/v1-release-binding.mjs) takes from this
// contract: the fixed files with their categories, the repository, the rule
// that admits an evidence row and the bounded read of an evidence file. The
// producer writes from these and holds no second copy, so the file it writes
// and the file verifyV1ReleaseBinding accepts cannot name different paths.
export { FIXED_EVIDENCE as V1_FIXED_EVIDENCE, REPOSITORY as V1_REPOSITORY, allowedEvidence as v1AllowedEvidence, bytes as v1EvidenceBytes };

/** Read the invocation from the one signed statement in a CI bundle. This is
 * a parser, never a signature or CI-success check. Callers must authenticate
 * these exact bytes and check the run's result independently.
 */
export function parseV1CiInvocation(bundleBytes, { candidateCommit, artifactPath, artifactSha256 }) {
  requireValue((Buffer.isBuffer(bundleBytes) || typeof bundleBytes === "string") &&
    bundleBytes.length > 0 && bundleBytes.length <= 16 * 1024 * 1024, "expected a bounded CI bundle");
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const raw = typeof bundleBytes === "string" ? bundleBytes : utf8.decode(bundleBytes);
  const bundle = JSON.parse(raw);
  const envelope = bundle?.dsseEnvelope;
  // The pinned producer emits a single compact JSON object. Refuse duplicate
  // keys, competing payload fields and JSONL with another statement that
  // could have satisfied the signature verifier instead.
  requireValue(JSON.stringify(bundle) === (raw.endsWith("\n") ? raw.slice(0, -1) : raw) &&
    keys(bundle, ["mediaType", "verificationMaterial", "dsseEnvelope"]) &&
    keys(envelope, ["payload", "payloadType", "signatures"]) &&
    Array.isArray(envelope.signatures) && envelope.signatures.length === 1 && text(envelope.signatures[0]?.sig) &&
    envelope.payloadType === "application/vnd.in-toto+json" &&
    typeof envelope.payload === "string" && envelope.payload.length > 0,
    "expected one unambiguous CI attestation envelope");
  const payload = Buffer.from(envelope.payload, "base64");
  const decoded = utf8.decode(payload);
  const statement = JSON.parse(decoded);
  requireValue(payload.toString("base64") === envelope.payload && JSON.stringify(statement) === decoded &&
    statement?._type === "https://in-toto.io/Statement/v1" && statement.predicateType === "https://slsa.dev/provenance/v1" &&
    Array.isArray(statement.subject) && statement.subject.length === 1 &&
    statement.subject[0]?.name === path.posix.basename(artifactPath) &&
    DIGEST.test(artifactSha256) && statement.subject[0]?.digest?.sha256 === artifactSha256,
    "CI statement must name the bound subject and its exact digest");
  const repository = `https://github.com/${REPOSITORY}`;
  const definition = statement.predicate?.buildDefinition;
  const workflow = definition?.externalParameters?.workflow;
  const sources = definition?.resolvedDependencies;
  requireValue(workflow?.repository === repository && workflow.ref === "refs/heads/main" &&
    workflow.path === ".github/workflows/ci.yml" && Array.isArray(sources) && sources.length === 1 &&
    sources[0]?.uri === `git+${repository}@refs/heads/main` && SHA.test(candidateCommit) &&
    sources[0]?.digest?.gitCommit === candidateCommit,
    "CI statement must name the candidate commit and main CI workflow");
  const invocationId = statement.predicate?.runDetails?.metadata?.invocationId;
  const prefix = `${repository}/actions/runs/`;
  const match = text(invocationId) && invocationId.startsWith(prefix) &&
    /^([1-9][0-9]{0,15})\/attempts\/([1-9][0-9]{0,3})$/.exec(invocationId.slice(prefix.length));
  requireValue(match && Number.isSafeInteger(Number(match[1])), "expected an exact repository CI run and attempt in the signed invocationId");
  return { runId: match[1], runAttempt: match[2] };
}

// The readiness target is also part of the signed candidate's source tree.
// A valid target for a different patch must never satisfy this declaration.
export function requireV1Declaration(rootDir, targetRelease) {
  const policy = json(rootDir, "release-policy.json");
  requireValue(typeof targetRelease === "string" && policy?.status === "released" && policy.releaseTag === "v" + policy.version &&
    v1ReleaseTarget(policy.version) === targetRelease,
    "release-policy.json must declare the exact investigative-v1 target in RELEASE_READINESS.json");
}

/** Authenticate C and every C..S edit. Only evidence may be added after C;
 * existing reports, source, configuration, policies and workflows stay pinned.
 * Every bound file is added once; none may be modified after C.
 * No calendar, corpus size, calibration or durable-enable prerequisite exists.
 */
export function verifyV1ReleaseBinding(rootDir, canonical, { attestationVerifier } = {}) {
  if (!existsSync(path.join(rootDir, V1_BINDING_PATH))) return null;
  const binding = json(rootDir, V1_BINDING_PATH);
  requireValue(keys(binding, ["schemaVersion", "artifactKind", "repository", "targetRelease", "candidateCommit", "candidateTree", "evidence"]) &&
    binding.schemaVersion === 1 && binding.artifactKind === V1_BINDING_KIND && binding.repository === REPOSITORY &&
    SHA.test(binding.candidateCommit) && SHA.test(binding.candidateTree), "v1 release binding has an invalid identity or shape");
  const manifest = json(rootDir, "RELEASE_READINESS.json");
  requireValue(manifest.releaseProfile === V1_PROFILE && v1ProfileProblems(manifest).length === 0, "v1 binding requires the complete approved investigative-v1 contract");
  requireValue(binding.targetRelease === manifest.targetRelease, "v1 binding target differs from RELEASE_READINESS.json");
  requireV1Declaration(rootDir, manifest.targetRelease);
  requireValue(git(rootDir, ["status", "--porcelain", "--untracked-files=normal"]) === "", "v1 binding verification requires a clean worktree");
  const carrierCommit = git(rootDir, ["rev-parse", "HEAD"]);
  requireValue(git(rootDir, ["rev-parse", `${binding.candidateCommit}^{tree}`]) === binding.candidateTree, "candidate tree differs from Git");
  git(rootDir, ["merge-base", "--is-ancestor", binding.candidateCommit, carrierCommit]);
  requireValue(Array.isArray(binding.evidence) && binding.evidence.length > 0 && binding.evidence.length <= 10000, "v1 binding needs a bounded evidence set");
  const entries = new Map();
  for (const entry of binding.evidence) {
    requireValue(keys(entry, ["category", "path", "change", "sha256"]) && DIGEST.test(entry.sha256) &&
      allowedEvidence(entry) && !entries.has(entry.path) && entry.change === "added", "v1 binding has an unsupported or duplicate evidence entry");
    requireValue(sha256(bytes(rootDir, entry.path)) === entry.sha256, `${entry.path} digest differs from the binding`);
    entries.set(entry.path, entry);
  }
  // This contract has no operator gate, live or deferred, so a carrier binds
  // no operator evidence or attestation: allowedEvidence admits neither.
  for (const relative of Object.keys(FIXED_EVIDENCE)) requireValue(entries.has(relative), `v1 binding omits required evidence ${relative}`);
  requireValue(binding.evidence.some((e) => e.category === "release-tag-governance-receipt"), "v1 binding omits release governance evidence");
  const range = `${binding.candidateCommit}..${carrierCommit}`;
  requireValue(git(rootDir, ["rev-list", "--merges", range]) === "", "v1 evidence carrier history must be linear");
  const commits = git(rootDir, ["rev-list", "--reverse", range]).split("\n").filter(Boolean);
  const introduced = {};
  const introducedTime = {};
  let bindingIntroduced = false;
  for (const commit of commits) {
    const changes = git(rootDir, ["diff-tree", "--no-commit-id", "--name-status", "--no-renames", "-r", commit]).split("\n").filter(Boolean);
    for (const change of changes) {
      const [status, relative, extra] = change.split("\t");
      requireValue(extra === undefined, "unsupported evidence path in Git diff");
      if (relative === V1_BINDING_PATH) {
        requireValue(status === "A" && !bindingIntroduced && commit === carrierCommit, "v1 binding must be added once in the final carrier commit");
        bindingIntroduced = true;
        continue;
      }
      const entry = entries.get(relative);
      requireValue(entry && !introduced[relative] && status === "A", `post-candidate change is not single-introduction evidence: ${relative}`);
      introduced[relative] = commit;
      introducedTime[relative] = new Date(git(rootDir, ["show", "-s", "--format=%cI", commit])).toISOString();
    }
  }
  requireValue(bindingIntroduced && entries.size === Object.keys(introduced).length, "every bound artifact must be introduced after C, and the binding added at S");
  const sourcePath = canonical.MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH;
  const inventoryPath = canonical.MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH;
  // The candidate verifier names the files it reads, and this contract names
  // the files a carrier must bind. They are one set written in two places, so
  // hold them equal here: a verifier that read another path would authenticate
  // a file the binding does not hold by digest.
  requireValue(FIXED_EVIDENCE[sourcePath] === "container-evidence" &&
    FIXED_EVIDENCE[canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH] === "container-attestation" &&
    FIXED_EVIDENCE[inventoryPath] === "container-package-inventory" &&
    FIXED_EVIDENCE[canonical.MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH] === "container-package-attestation",
    "the candidate verifier and this contract disagree on the container evidence paths");
  const container = canonical.verifySourceEvidenceManifest(json(rootDir, sourcePath), binding.candidateCommit, binding.candidateTree, REPOSITORY);
  canonical.verifyContainerPackageInventory(json(rootDir, inventoryPath), binding.candidateCommit, container);
  const signerWorkflow = `${REPOSITORY}/.github/workflows/ci.yml`;
  const attestations = {};
  let candidateCi;
  // The formal verification report is authenticated here like the container
  // evidence: its bundle must verify for its exact bytes, signed by CI on main
  // at the candidate commit. Only its bytes are read here. Its content is the
  // formal-verification gate's to judge, so a report that cannot be parsed
  // fails that gate and not this binding.
  for (const [name, subject, artifactPath, bundlePath] of [
    ["containerEvidence", "container-evidence", sourcePath, canonical.MEASUREMENT_CANDIDATE_ATTESTATION_BUNDLE_PATH],
    ["containerPackageInventory", "container-package-inventory", inventoryPath, canonical.MEASUREMENT_CANDIDATE_PACKAGE_ATTESTATION_BUNDLE_PATH],
    ["formalVerificationReport", "formal-verification-report", V1_FORMAL_VERIFICATION_REPORT_PATH, V1_FORMAL_VERIFICATION_BUNDLE_PATH]
  ]) {
    const request = { subject, artifactPath: path.join(rootDir, artifactPath), bundlePath: path.join(rootDir, bundlePath),
      repository: REPOSITORY, signerWorkflow, certIdentity: `https://github.com/${signerWorkflow}@refs/heads/main`,
      signerDigest: binding.candidateCommit, sourceDigest: binding.candidateCommit, sourceRef: "refs/heads/main",
      denySelfHostedRunners: true, predicateType: "https://slsa.dev/provenance/v1", oidcIssuer: "https://token.actions.githubusercontent.com" };
    try {
      (attestationVerifier ?? ((r) => canonical.verifyAttestationWithGh(r, rootDir)))(request);
      const bundleBytes = bytes(rootDir, bundlePath);
      requireValue(sha256(bundleBytes) === entries.get(bundlePath).sha256, "bundle changed during verification");
      const invocation = parseV1CiInvocation(bundleBytes, {
        candidateCommit: binding.candidateCommit, artifactPath, artifactSha256: entries.get(artifactPath).sha256
      });
      requireValue(!candidateCi || isDeepStrictEqual(candidateCi, invocation),
        "all three candidate attestations must come from the same CI run and attempt");
      candidateCi = invocation;
    } catch (error) {
      // Three subjects share one verifier, and its own message names none.
      throw new Error(`${subject} attestation did not verify: ${String(error?.message ?? error)}`);
    }
    attestations[name] = { ...request, status: "verified-by-gh-attestation" };
  }
  return { ...binding, carrierCommit, candidateCi, acceptedProducerCommits: [binding.candidateCommit, ...commits],
    evidenceIntroducedAt: introduced, evidenceIntroducedAtTime: introducedTime,
    bindingSha256: sha256(bytes(rootDir, V1_BINDING_PATH)), evidenceSetDigest: sha256(JSON.stringify(binding.evidence)),
    attestationVerifications: attestations };
}

/** Run the existing managed-corpus builder in an isolated process so the sync
 * release evaluator shares its full admission/correction/aggregation contract.
 * Fix generatedAt to the published timestamp; do not rewrite any report.
 */
export function publishedCorpusProblems(rootDir, builderModulePath, schema, now = Date.now()) {
  try {
    const corpus = JSON.parse(bytes(rootDir, "public/corpus-stats.json"));
    requireValue(corpus.version === schema.CORPUS_STATS_ARTIFACT_VERSION && schema.isCorpusStats(corpus), "published corpus fails the canonical current-version reader");
    requireValue(instant(corpus.generatedAt) && Date.parse(corpus.generatedAt) <= now, "published corpus timestamp is invalid or future-dated");
    const raw = execFileSync(process.execPath, ["-e",
      'require(process.argv[1]).buildCorpusStats(process.argv[2], new Date(process.argv[3])).then(({stats}) => process.stdout.write(JSON.stringify(stats))).catch(e => { console.error(e.message); process.exitCode = 1; });',
      builderModulePath, path.join(rootDir, "public/reports"), corpus.generatedAt
    ], { cwd: rootDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
    requireValue(isDeepStrictEqual(corpus, JSON.parse(raw)), "published corpus does not equal the managed-report aggregation across every cohort");
    return [];
  } catch (error) {
    // execFileSync's message starts with the entire inline program and paths.
    const diagnostic = error.stderr?.trim() || (error.cmd ? "Corpus builder did not complete" : error.message);
    return [String(diagnostic ?? "Corpus validation failed").slice(0, 500)];
  }
}

#!/usr/bin/env node
// Derive the public round-one ceiling from private files offline. The hosted
// workflow can check the aggregate and its bindings, but cannot authenticate
// private observations. Keep the originals for independent reproduction.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { CANDIDATE_UNIVERSE_KIND, CANDIDATE_UNIVERSE_VERSION } from "./calibration-candidate-universe-lib.mjs";
import { deriveDevelopmentExclusions, developmentDomainsOf } from "./calibration-development-exclusions-lib.mjs";
import { PREREGISTERED_PILOT_MINIMUM, tryDeriveFrameSizeFromPilotEnvelope } from "./calibration-pilot-sizing-lib.mjs";
import { parseCandidateSet, summarizeSweepOutcomes, validatePassArtifact } from "./calibration-reliability-sweep-run-lib.mjs";
import { canonicalPrettyJson, sha256Hex } from "./calibration-study-lib.mjs";
import { requireApprovedCensoringPolicyAssignments } from "./calibration-v4-ceremony-lib.mjs";

// This is a narrow allowlist for the destination definition in the runbook.
// Pinning the proposal here does not constitute human approval.
export const DESTINATION_POLICY = "b9ca22a3276d13f9b1843ad16e47bcf77ac2fd1248f1c9f3604e12cff207fef3";
export const DESTINATION_DISPOSITION = "5a1cfc73456126be3d815c517f15b3aff2fb52e582bc1eaa64ed73b335e869c0";
const pilotSize = PREREGISTERED_PILOT_MINIMUM;
const digest = /^[0-9a-f]{64}$/;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function checkSites(sites, excluded) {
  for (const row of sites) {
    const names = developmentDomainsOf(row.caseId);
    check(names.length > 0 && !names.some(name => excluded.has(name)) &&
      row.url === "https://" + row.caseId + "/" && new URL(row.url).hostname === row.caseId,
      "Overlapping or noncanonical frame domains");
    for (const name of names) excluded.add(name);
  }
}

function studyInputs(studyId, universe, pilotBytes) {
  check(/^cname-uncloaking-[a-z0-9._-]+-prevalence-pilot$/.test(studyId) && studyId.length <= 100 &&
    !["2026-08", "2026-10"].includes(universe.studyId) && studyId === universe.studyId + "-prevalence-pilot",
    "A new CNAME study identity is required");
  const pilot = parseCandidateSet(pilotBytes);
  check(universe.kind === CANDIDATE_UNIVERSE_KIND && universe.version === CANDIDATE_UNIVERSE_VERSION &&
    universe.pilotDisjointFromPool === true && universe.pilotSize === pilotSize &&
    Number.isSafeInteger(universe.poolSize) && universe.poolSize > 0 &&
    universe.partition?.frameSize === universe.poolSize + pilotSize &&
    typeof universe.candidateSetSha256 === "string" && digest.test(universe.candidateSetSha256) &&
    typeof universe.exclusionListSha256 === "string" && digest.test(universe.exclusionListSha256) &&
    Array.isArray(universe.excludedDomains) &&
    pilot.studyId === studyId && pilot.candidates.length === pilotSize &&
    pilot.candidateSetDigest === universe.pilotSetSha256, "Pilot and universe do not match");
  return pilot;
}

function ceilingRecord(studyId, universe, { collectionCommit, roundSha256, ceiling, lost }) {
  check(typeof collectionCommit === "string" && /^[0-9a-f]{40}$/.test(collectionCommit) &&
    typeof roundSha256 === "string" && digest.test(roundSha256) &&
    Number.isSafeInteger(ceiling) && ceiling >= 0 && Number.isSafeInteger(lost) && lost >= 0 &&
    ceiling + lost <= universe.poolSize, "Invalid round-one counts or identity");
  const feasiblePresentCounts = [];
  for (let present = 0; present <= pilotSize; present++) {
    const size = tryDeriveFrameSizeFromPilotEnvelope({
      present, absent: pilotSize - present, uncertain: 0, minimumPerClass: 100
    });
    if (size.sized && size.derivedN <= ceiling) feasiblePresentCounts.push(present);
  }
  return {
    kind: "cname-pilot-round-one", version: 1, studyId,
    candidateSetSha256: universe.candidateSetSha256, pilotSetSha256: universe.pilotSetSha256,
    exclusionListSha256: universe.exclusionListSha256, policySha256: DESTINATION_POLICY,
    collectionCommit, roundSha256, observed: universe.poolSize, lost, ceiling, feasiblePresentCounts
  };
}

export function derivePilotCeiling({ studyId, universe, pilotBytes, candidateBytes, roundBytes }) {
  const pilot = studyInputs(studyId, universe, pilotBytes);
  const pool = parseCandidateSet(candidateBytes);
  const round = validatePassArtifact(JSON.parse(roundBytes), 1);
  check(roundBytes === JSON.stringify(round, null, 2) + "\n", "Expected the original round file");
  check(pool.studyId === universe.studyId && round.studyId === pool.studyId &&
    pool.candidateSetDigest === universe.candidateSetSha256 && round.candidateSetDigest === pool.candidateSetDigest &&
    pool.candidates.length === universe.poolSize && round.outcomes.length === universe.poolSize,
    "Wrong study, candidate set or incomplete round one");
  check(isDeepStrictEqual(round.measurementCondition, { device: "desktop", consentMode: "observe", gpcEnabled: false }),
    "Unexpected round-one condition");
  const cases = new Set(pool.candidates.map(row => row.caseId));
  check(round.outcomes.every(row => cases.has(row.caseId)), "Round one includes a case outside the pool");
  checkSites([...pilot.candidates, ...pool.candidates], new Set(universe.excludedDomains));
  const { valid, lost } = summarizeSweepOutcomes(round.outcomes);
  return ceilingRecord(studyId, universe, {
    collectionCommit: round.identity.buildCommit, roundSha256: sha256Hex(roundBytes), ceiling: valid, lost
  });
}

export function checkPilotCeiling({ studyId, universe, pilotBytes, receiptBytes }) {
  studyInputs(studyId, universe, pilotBytes);
  const record = ceilingRecord(studyId, universe, JSON.parse(receiptBytes));
  check(canonicalPrettyJson(record) === receiptBytes, "The published ceiling or its bindings changed");
  check(record.feasiblePresentCounts.length > 0, "No feasible pilot sizes at this ceiling");
  return record;
}

function main([mode, studyId, ...files]) {
  check((mode === "--check" && files.length === 0 || mode === "--prepare" && files.length === 2) &&
    /^[a-z0-9][a-z0-9._-]{0,99}-prevalence-pilot$/.test(studyId),
    "Use --check PILOT_ID or --prepare PILOT_ID CANDIDATE_FILE ROUND_ONE_FILE");
  const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = file => readFileSync(file, "utf8");
  const { policyArtifactSha256 } = requireApprovedCensoringPolicyAssignments({ rootDir, detector: "cname-uncloaking" });
  const decision = JSON.parse(read(path.join(rootDir, "RELEASE_READINESS.json"))).decisions.calibrationCensoringPolicy;
  check(policyArtifactSha256 === DESTINATION_POLICY && decision.dispositionSha256 === DESTINATION_DISPOSITION,
    "The destination policy and disposition still require exact named approval");
  const dir = path.join(rootDir, "calibration", studyId);
  const inputs = {
    studyId, universe: JSON.parse(read(path.join(dir, "universe-provenance.json"))),
    pilotBytes: read(path.join(dir, "pilot-set.json")),
    candidateBytes: mode === "--prepare" ? read(files[0]) : undefined
  };
  const { domains } = deriveDevelopmentExclusions({ rootDir, studyId: inputs.universe.studyId });
  check(sha256Hex(JSON.stringify(domains)) === inputs.universe.exclusionListSha256,
    "The development exclusion set differs from the frozen one. Reconcile before proceeding");
  const excluded = new Set(domains);
  checkSites(parseCandidateSet(inputs.pilotBytes).candidates, excluded);
  if (mode === "--check") {
    const frame = JSON.parse(read(path.join(dir, "frame-tasks.json")));
    check(frame.studyId === studyId && frame.detector === "cname-uncloaking" &&
      !existsSync(path.join(dir, "pilot-labeling-authorization.json")), "Wrong frame or commitments already closed");
  } else {
    checkSites(parseCandidateSet(inputs.candidateBytes).candidates, excluded);
  }
  const record = mode === "--prepare"
    ? derivePilotCeiling({ ...inputs, roundBytes: read(files[1]) })
    : checkPilotCeiling({ ...inputs, receiptBytes: read(path.join(dir, "round-one-ceiling.json")) });
  const git = (...args) => execFileSync("git", args, { cwd: rootDir, stdio: ["ignore", "pipe", "ignore"] });
  git("merge-base", "--is-ancestor", record.collectionCommit, "HEAD");
  const original = JSON.parse(git("show", record.collectionCommit + ":RELEASE_READINESS.json"))
    .decisions.calibrationCensoringPolicy;
  check(original.status === "approved" && original.decidedBy?.trim() && original.decidedAt &&
    original.policyArtifactSha256 === DESTINATION_POLICY && original.dispositionSha256 === DESTINATION_DISPOSITION &&
    original.policyArtifactPath === decision.policyArtifactPath && original.selected === decision.selected &&
    sha256Hex(git("show", record.collectionCommit + ":" + decision.policyArtifactPath)) === DESTINATION_POLICY,
    "Collection build predates the approved destination definition");
  if (mode === "--prepare") process.stdout.write(canonicalPrettyJson(record));
  else console.log("Pilot aggregate and eligibility band checked. Private round not independently verified.");
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    // Private candidate and round parser diagnostics can contain site names.
    console.error(process.argv[2] === "--prepare" ? "Cannot prepare this pilot. Check the approved inputs and complete round privately." : error.message);
    process.exitCode = 1;
  }
}

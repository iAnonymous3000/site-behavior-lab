#!/usr/bin/env node
// Copies signed production deployment records out of their 90-day Actions
// artifacts into research/production-deployments/, for a reviewed proposal.
//
//   collect --runs <id,id,...> --into <repository root>
//
// For each named run of .github/workflows/deploy-container.yml it refuses
// anything but a completed, successful run on the production branch; takes
// each of the run's record artifacts, one per attempt whose deploy job kept
// one, named for the run's commit and that attempt; holds each record to the
// run's commit and id and to its attempt
// (scripts/production-deployment-record.mjs); requires GitHub's attestation
// of each record to verify as signed by that workflow at that commit on
// refs/heads/production; and writes each record and its attestation bundle
// beside each other, as <run>-<attempt>. Never overwrite a file. Name
// expired records and earlier attempts with no listed attestation. Such an
// attempt can only be omitted if a later record from that run verifies.
// Collect by hand locally or with the read-only workflow in docs/operations.md.
//
// A record says what the provider reported the application runs and what
// the live scanner reported as its commit. Keeping it here keeps those two
// readings and their signature after the artifact expires. It does not make
// them say more: a report whose build commit matches a record is consistent
// with the record's image, and nothing shows that a scan ran in it.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPOSITORY } from "./production-ci-lib.mjs";
import { DEPLOYMENT_RECORD_FILE, deploymentRecordProblems } from "./production-deployment-record.mjs";

export const ARCHIVE_DIRECTORY = "research/production-deployments";
export const DEPLOY_WORKFLOW = ".github/workflows/deploy-container.yml";
export const MAX_RUNS = 20;
const SHA = /^[0-9a-f]{40}$/;

/** The run ids of a dispatch, in order: 1 to MAX_RUNS distinct positive integers, comma separated. */
export function parseRunIds(text) {
  const parts = String(text ?? "").split(",").map((part) => part.trim());
  if (parts.length === 0 || parts.length > MAX_RUNS) throw new Error(`name 1 to ${MAX_RUNS} deployment runs`);
  const ids = parts.map((part) => {
    if (!/^[1-9][0-9]{0,15}$/.test(part)) throw new Error(`${JSON.stringify(part)} is not a run id`);
    const id = Number(part);
    if (!Number.isSafeInteger(id)) throw new Error(`${part} is not a run id`);
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error("a run is named twice");
  return ids;
}

/** Every way an Actions run is not a finished, successful production deployment run of this repository; empty when it is. */
export function deploymentRunProblems(run, runId) {
  const problems = [];
  if (run?.id !== runId) problems.push(`the API answered for run ${run?.id}, not ${runId}`);
  if (run?.repository?.full_name !== REPOSITORY || run?.head_repository?.full_name !== REPOSITORY) problems.push("the run is not of this repository");
  if (run?.path !== DEPLOY_WORKFLOW) problems.push(`the run is of ${run?.path}, not ${DEPLOY_WORKFLOW}`);
  if (run?.head_branch !== "production") problems.push(`the run is on ${run?.head_branch}, not production`);
  if (!["push", "workflow_dispatch"].includes(run?.event)) problems.push(`the run was started by ${run?.event}`);
  if (run?.status !== "completed" || run?.conclusion !== "success") problems.push("the run did not complete successfully");
  if (!SHA.test(run?.head_sha ?? "")) problems.push("the run names no full commit");
  if (!Number.isSafeInteger(run?.run_attempt) || run.run_attempt < 1) problems.push("the run names no attempt");
  return problems;
}

export const RECORD_ARTIFACT_PREFIX = "production-container-readback-";

/**
 * The run's record artifacts, one per attempt whose deploy job kept one, in
 * attempt order: those still to be had in `kept`, and a sentence naming each
 * expired one in `expired`. Each full attempt deployed and kept its own
 * record, and a rerun of the failed signing job alone runs as a later
 * attempt that keeps none, so each attempt is read from its artifact's name,
 * never from the run's latest attempt. Throws when the run lists no record
 * artifact, two of one attempt, one named for another commit or no attempt,
 * or one of an attempt the run has not had.
 */
export function recordArtifacts(run, artifacts, pages = false) {
  const prefix = pages ? "production-pages-readback-" : RECORD_ARTIFACT_PREFIX;
  const own = new RegExp(`^${prefix}${run.head_sha}-([1-9][0-9]{0,3})$`);
  const named = artifacts.filter((artifact) => typeof artifact?.name === "string" && artifact.name.startsWith(prefix));
  const foreign = named.find((artifact) => !own.test(artifact.name));
  if (foreign !== undefined) throw new Error(`run ${run.id} lists ${foreign.name}, which is not a record artifact of commit ${run.head_sha}`);
  if (named.length === 0) throw new Error(`run ${run.id} has no record artifact`);
  const byAttempt = new Map();
  for (const artifact of named) {
    const attempt = Number(own.exec(artifact.name)[1]);
    if (attempt > run.run_attempt) throw new Error(`run ${run.id}'s record artifact ${artifact.name} is of attempt ${attempt}, after the run's latest attempt ${run.run_attempt}`);
    if (byAttempt.has(attempt)) throw new Error(`run ${run.id} lists two record artifacts of attempt ${attempt}`);
    byAttempt.set(attempt, artifact);
  }
  const ordered = [...byAttempt].sort(([a], [b]) => a - b);
  return {
    kept: ordered.filter(([, artifact]) => artifact.expired === false).map(([attempt, artifact]) => ({ name: artifact.name, attempt })),
    expired: ordered.filter(([, artifact]) => artifact.expired !== false).map(([, artifact]) => `run ${run.id}'s record artifact ${artifact.name} has expired and is not kept`)
  };
}

/** Where the record a run's deploy job kept at `attempt`, and its bundle, are kept, relative to the repository root. */
export function archivePaths(run, attempt) {
  const stem = `${ARCHIVE_DIRECTORY}/${run.id}-${attempt}`;
  return { record: `${stem}.json`, bundle: `${stem}.bundle.jsonl` };
}

export const PROVENANCE_PREDICATE = "https://slsa.dev/provenance/v1";
const KEPT_RECORD = /^([1-9][0-9]{0,15})-([1-9][0-9]{0,3})\.json$/;

function decodedStatement(line) {
  try {
    const bundle = JSON.parse(line);
    const envelope = bundle?.dsseEnvelope;
    if (envelope?.payloadType !== "application/vnd.in-toto+json" || typeof envelope.payload !== "string") return null;
    return JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Every way a kept bundle fails to name a kept record, offline: no line of
 * the bundle is a provenance statement whose subject is the record's exact
 * bytes, made by the deploy workflow of this repository on the production
 * branch at the record's commit. The signature itself is checked when the
 * record is proposed (recordAttestationArgs), online and then against this
 * downloaded bundle before it is kept; this reads what it signed.
 */
export function recordBundleProblems(recordBytes, bundleText) {
  const digest = createHash("sha256").update(recordBytes).digest("hex");
  let record;
  try {
    record = JSON.parse(recordBytes.toString("utf8"));
  } catch {
    return ["the record is not JSON"];
  }
  const statements = String(bundleText).split("\n").filter((line) => line.trim() !== "").map(decodedStatement);
  if (statements.length === 0 || statements.some((statement) => statement === null)) return ["the bundle holds a line that is no in-toto statement"];
  const binds = (statement) => {
    const workflow = statement?.predicate?.buildDefinition?.externalParameters?.workflow;
    const dependencies = statement?.predicate?.buildDefinition?.resolvedDependencies;
    return statement?.predicateType === PROVENANCE_PREDICATE &&
      Array.isArray(statement.subject) && statement.subject.some((subject) => subject?.digest?.sha256 === digest) &&
      workflow?.path === DEPLOY_WORKFLOW && workflow?.ref === "refs/heads/production" &&
      workflow?.repository === `https://github.com/${REPOSITORY}` &&
      Array.isArray(dependencies) && dependencies.some((dependency) => dependency?.digest?.gitCommit === record?.sourceCommit);
  };
  if (!statements.some(binds)) {
    return [`no statement in the bundle names this record (sha256 ${digest}) as made by ${DEPLOY_WORKFLOW} on refs/heads/production at ${record?.sourceCommit}`];
  }
  return [];
}

/** Every way the kept records under `root` fall short, and how many there are. */
export function keptRecordProblems(root) {
  const directory = path.join(root, ARCHIVE_DIRECTORY);
  const names = existsSync(directory) ? readdirSync(directory).sort() : [];
  const problems = [];
  let records = 0;
  for (const name of names) {
    if (name === ".gitkeep" || name.endsWith(".bundle.jsonl")) continue;
    const kept = KEPT_RECORD.exec(name);
    if (kept === null) {
      problems.push(`${name} is neither a record, a bundle nor .gitkeep`);
      continue;
    }
    records += 1;
    const bundleName = name.replace(/\.json$/, ".bundle.jsonl");
    if (!names.includes(bundleName)) {
      problems.push(`${name} has no bundle beside it`);
      continue;
    }
    const bytes = readFileSync(path.join(directory, name));
    let record = null;
    try {
      record = JSON.parse(bytes.toString("utf8"));
    } catch {
      problems.push(`${name} is not JSON`);
      continue;
    }
    for (const problem of deploymentRecordProblems(record, { commit: record?.sourceCommit, deployRunId: Number(kept[1]), deployRunAttempt: Number(kept[2]) })) {
      problems.push(`${name}: ${problem}`);
    }
    for (const problem of recordBundleProblems(bytes, readFileSync(path.join(directory, bundleName), "utf8"))) {
      problems.push(`${name}: ${problem}`);
    }
  }
  for (const name of names.filter((entry) => entry.endsWith(".bundle.jsonl"))) {
    if (!names.includes(name.replace(/\.bundle\.jsonl$/, ".json"))) problems.push(`${name} has no record beside it`);
  }
  return { records, names, problems };
}

/** The arguments that verify a record as signed by the deploy workflow at its commit on the production branch. */
export function recordAttestationArgs(file, commit, pages = false) {
  const workflow = pages ? ".github/workflows/deploy-pages.yml" : DEPLOY_WORKFLOW;
  return [
    "attestation", "verify", file, "--repo", REPOSITORY,
    "--signer-workflow", `${REPOSITORY}/${workflow}`,
    "--source-ref", "refs/heads/production", "--source-digest", commit,
    "--signer-digest", commit, "--deny-self-hosted-runners", "--format", "json"
  ];
}

/**
 * Collects and checks the records of the named runs, then writes them under
 * `root`. Nothing is written unless every run passes. The command uses
 * the pinned GitHub CLI for both collection and signature verification.
 * Tests supply offline readers for each.
 */
export function collectDeploymentRecords({ runIds, root, gh, verifier = gh }) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "sbl-deployment-records-"));
  const unattested = [];
  try {
    const expired = [];
    const collected = runIds.flatMap((runId) => {
      const run = JSON.parse(gh(["api", `repos/${REPOSITORY}/actions/runs/${runId}`]));
      const runProblems = deploymentRunProblems(run, runId);
      if (runProblems.length > 0) throw new Error(`run ${runId} is refused:\n- ${runProblems.join("\n- ")}`);
      const page = JSON.parse(gh(["api", `repos/${REPOSITORY}/actions/runs/${runId}/artifacts?per_page=100`]));
      const artifacts = page.artifacts;
      if (!Array.isArray(artifacts) || page.total_count !== artifacts.length) {
        throw new Error(`run ${runId} returned an incomplete artifact list`);
      }
      const found = recordArtifacts(run, artifacts);
      expired.push(...found.expired);
      return found.kept.flatMap(({ name, attempt }, index) => {
        const label = `run ${runId} attempt ${attempt}`;
        const directory = path.join(scratch, `${runId}-${attempt}`);
        mkdirSync(directory);
        gh(["run", "download", String(runId), "--repo", REPOSITORY, "--name", name, "--dir", directory]);
        const recordFile = path.join(directory, DEPLOYMENT_RECORD_FILE);
        if (!existsSync(recordFile) || readdirSync(directory).length !== 1) throw new Error(`${label}'s artifact is not the one record file`);
        const bytes = readFileSync(recordFile);
        const problems = deploymentRecordProblems(JSON.parse(bytes.toString("utf8")), {
          commit: run.head_sha, deployRunId: run.id, deployRunAttempt: attempt
        });
        if (problems.length > 0) throw new Error(`${label}'s record is refused:\n- ${problems.join("\n- ")}`);
        // A successful, explicitly empty digest inventory permits omission
        // only before a later attempt. The last available record must verify
        // before this batch writes anything, even when that inventory is empty.
        if (index < found.kept.length - 1) {
          const digest = createHash("sha256").update(bytes).digest("hex");
          let listing;
          try {
            listing = JSON.parse(gh(["api", `repos/${REPOSITORY}/attestations/sha256:${digest}?per_page=1`]));
          } catch {
            throw new Error(`${label}'s attestation inventory could not be read`);
          }
          if (!Array.isArray(listing?.attestations)) throw new Error(`${label}'s attestation inventory is malformed`);
          if (listing.attestations.length === 0) {
            unattested.push(`${label} has no listed attestation for sha256:${digest} and is not kept`);
            return [];
          }
        }
        let results;
        try {
          results = JSON.parse(verifier(recordAttestationArgs(recordFile, run.head_sha)));
        } catch {
          throw new Error(`${label}'s record could not be verified`);
        }
        if (!Array.isArray(results) || results.length === 0) throw new Error(`${label}'s record has no verified attestation`);
        const bundles = path.join(scratch, `${runId}-${attempt}-bundle`);
        mkdirSync(bundles);
        verifier(["attestation", "download", recordFile, "--repo", REPOSITORY], { cwd: bundles });
        const downloaded = readdirSync(bundles).filter((file) => file.endsWith(".jsonl"));
        if (downloaded.length !== 1) throw new Error(`${label}'s record has ${downloaded.length} attestation bundle files, not one`);
        const bundle = path.join(bundles, downloaded[0]);
        // The online check proves the record was signed. The bundle kept beside
        // it is a separate download, and the offline check reads only what it
        // states, so its own signature is checked here, against the same
        // signer, ref and digest, before it can be archived.
        let bundleResults;
        try {
          bundleResults = JSON.parse(verifier([...recordAttestationArgs(recordFile, run.head_sha), "--bundle", bundle]));
        } catch {
          throw new Error(`${label}'s downloaded attestation bundle does not verify`);
        }
        if (!Array.isArray(bundleResults) || bundleResults.length === 0) {
          throw new Error(`${label}'s downloaded attestation bundle has no verified attestation`);
        }
        const bundleProblems = recordBundleProblems(bytes, readFileSync(bundle, "utf8"));
        if (bundleProblems.length) throw new Error(`${label}'s archived bundle does not bind the record`);
        return [{ run, attempt, bytes, bundle }];
      });
    });
    const written = [];
    for (const { run, attempt } of collected) {
      for (const relative of Object.values(archivePaths(run, attempt))) {
        if (existsSync(path.join(root, relative))) throw new Error(`${relative} is already kept; nothing is overwritten`);
      }
    }
    mkdirSync(path.join(root, ARCHIVE_DIRECTORY), { recursive: true });
    for (const { run, attempt, bytes, bundle } of collected) {
      const paths = archivePaths(run, attempt);
      writeFileSync(path.join(root, paths.record), bytes, { flag: "wx" });
      // A copy, not a rename: the scratch directory may be on another file system.
      copyFileSync(bundle, path.join(root, paths.bundle), fsConstants.COPYFILE_EXCL);
      written.push(paths.record, paths.bundle);
    }
    return { written, expired, unattested };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function option(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1 || argv[at + 1] === undefined) throw new Error(`missing ${name} <value>`);
  return argv[at + 1];
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command !== "collect" || rest.length !== 4 || ![rest[0], rest[2]].includes("--runs") ||
        ![rest[0], rest[2]].includes("--into") || !rest[1] || !rest[3]) {
      throw new Error("Usage: archive-deployment-records.mjs collect --runs <id,id,...> --into <output root>");
    }
    const root = path.resolve(option(rest, "--into"));
    const runIds = parseRunIds(option(rest, "--runs"));
    const resolver = fileURLToPath(new URL("./ensure-gh-attestation-verifier.mjs", import.meta.url));
    // The CLI version probe writes local state if HOME is missing. Keep it
    // out of the checkout and keep the API credential out of the resolver.
    const home = mkdtempSync(path.join(os.tmpdir(), "sbl-gh-bootstrap-"));
    let pinnedGh;
    try {
      pinnedGh = execFileSync(process.execPath, [resolver], {
        cwd: path.dirname(path.dirname(resolver)), encoding: "utf8", timeout: 120_000,
        env: { HOME: home, PATH: process.env.PATH, SITE_BEHAVIOR_LAB_GH_BOOTSTRAP_OFFLINE: process.env.SITE_BEHAVIOR_LAB_GH_BOOTSTRAP_OFFLINE }
      }).trim();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    if (!path.isAbsolute(pinnedGh)) throw new Error("Expected the pinned GitHub CLI");
    process.umask(0o077);
    const gh = (args, options = {}) => execFileSync(pinnedGh, args, {
      encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...options
    });
    const { written, expired, unattested } = collectDeploymentRecords({ root, runIds, gh });
    for (const line of [...expired, ...unattested]) console.error(line);
    console.log(written.join("\n"));
  } catch (error) {
    console.error(error?.cmd ? "GitHub command failed during deployment record collection" : error.message);
    process.exitCode = 1;
  }
}

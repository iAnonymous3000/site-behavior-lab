#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { ACCOUNT_ID, attestationArgs, validatePublishedContainer, workerModule } from "./published-container-lib.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;
const WORKER_PLACEHOLDER = "__SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT__";
const PLACEHOLDER = "__SITE_BEHAVIOR_LAB_BUILD_COMMIT__";
const MEASUREMENT_PROOF_PLACEHOLDER =
  "__SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF__";
const DEFAULT_CONFIG_FILENAME = "wrangler.container.jsonc";
const SCANNER_STAGING_CONFIG = "wrangler.container.staging.jsonc";
const SAFE_CONFIG_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,239}\.jsonc$/;
const root = process.cwd();

function parseArgs(argv) {
  let check = false;
  let configFilename = DEFAULT_CONFIG_FILENAME;
  let sawConfig = false;
  let publishedEvidence;
  let secretsFile;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--secrets-file") {
      if (secretsFile || !path.isAbsolute(argv[index + 1] ?? "")) {
        throw new Error("--secrets-file requires one absolute path to a private staging JSON file.");
      }
      secretsFile = argv[++index];
      continue;
    }
    if (arg === "--published-evidence") {
      if (publishedEvidence || !argv[index + 1] || argv[index + 1].startsWith("--")) {
        throw new Error("--published-evidence requires exactly one receipt path");
      }
      publishedEvidence = path.resolve(argv[++index]);
      continue;
    }
    if (arg === "--check") {
      if (check) throw new Error("--check may only be provided once.");
      check = true;
      continue;
    }
    if (arg === "--config") {
      if (sawConfig) throw new Error("--config may only be provided once.");
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--config requires a repo-root .jsonc filename.");
      }
      configFilename = validateConfigFilename(value);
      sawConfig = true;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (publishedEvidence && configFilename !== DEFAULT_CONFIG_FILENAME) {
    throw new Error("Published production image evidence cannot deploy a staging configuration");
  }
  if (secretsFile && configFilename !== SCANNER_STAGING_CONFIG) {
    throw new Error("Only the staging scanner accepts --secrets-file.");
  }
  if (!check && configFilename === SCANNER_STAGING_CONFIG && !secretsFile) {
    throw new Error("The staging scanner requires --secrets-file on every deployment.");
  }
  return { check, configFilename, publishedEvidence, secretsFile };
}

function validateConfigFilename(filename) {
  if (
    !SAFE_CONFIG_FILENAME.test(filename) ||
    path.isAbsolute(filename) ||
    path.posix.basename(filename) !== filename ||
    path.win32.basename(filename) !== filename
  ) {
    throw new Error("--config must be a safe .jsonc filename located directly in the repository root.");
  }
  return filename;
}

function resolveBuildCommit({ requireClean }) {
  const localCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"]
  })
    .trim()
    .toLowerCase();
  if (!FULL_SHA.test(localCommit)) {
    throw new Error("Could not derive a full lowercase Git SHA for the container build.");
  }

  const workersCommit = process.env.WORKERS_CI_COMMIT_SHA?.trim().toLowerCase();
  if (workersCommit) {
    if (!FULL_SHA.test(workersCommit)) {
      throw new Error("WORKERS_CI_COMMIT_SHA is present but is not a full lowercase Git SHA.");
    }
    if (workersCommit !== localCommit) {
      throw new Error("WORKERS_CI_COMMIT_SHA does not match the checked-out Git HEAD.");
    }
  }

  if (requireClean) {
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"]
    }).trim();
    if (dirty) {
      throw new Error(
        "Container deployment provenance requires a clean Git worktree; commit the exact inputs before deploying."
      );
    }
  }
  return workersCommit ?? localCommit;
}

async function main() {
  const { check, configFilename, publishedEvidence, secretsFile } = parseArgs(process.argv.slice(2));
  const sourcePath = path.join(root, configFilename);
  const generatedPath = path.join(root, `wrangler.container.generated.${process.pid}.jsonc`);
  const sourceInfo = await lstat(sourcePath);
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) {
    throw new Error(`Container config must be a regular repo-root file: ${configFilename}`);
  }

  const commit = resolveBuildCommit({ requireClean: !check });
  const measurementCandidateProof = execFileSync(
    process.execPath,
    [path.join(root, "scripts", "measurement-candidate-build-proof.mjs")],
    {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"]
    }
  ).trim();
  const source = await readFile(sourcePath, "utf8");
  let publishedImage, worker;
  if (!check && configFilename === DEFAULT_CONFIG_FILENAME && !publishedEvidence) {
    throw new Error("Production requires --published-evidence and its attested Worker module");
  }
  if (publishedEvidence) {
    const info = await lstat(publishedEvidence);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) {
      throw new Error("Published image receipt must be a bounded regular file");
    }
    const receiptBytes = await readFile(publishedEvidence);
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
    publishedImage = validatePublishedContainer(JSON.parse(receiptBytes), { commit, tree, configBytes: source });
    worker = workerModule(publishedEvidence);
    if (process.env.EXPECTED_WORKER_SHA256 && process.env.EXPECTED_WORKER_SHA256 !== worker.digest) {
      throw new Error("The Worker does not match the resolved CI artifact");
    }
    if (!check) {
      const gh = execFileSync(process.execPath, ["scripts/ensure-gh-attestation-verifier.mjs"], {
        encoding: "utf8", timeout: 120_000
      }).trim();
      for (const file of [publishedEvidence, worker.file]) {
        const results = JSON.parse(execFileSync(gh, attestationArgs(file, commit), {
          encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024
        }));
        if (!Array.isArray(results) || results.length === 0) throw new Error("No verified main-CI attestation");
      }
      if (!(await readFile(publishedEvidence)).equals(receiptBytes)) throw new Error("Receipt changed during verification");
    }
  }
  const occurrences = source.split(PLACEHOLDER).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected exactly one ${PLACEHOLDER} placeholder, found ${occurrences}.`);
  }
  const measurementProofOccurrences =
    source.split(MEASUREMENT_PROOF_PLACEHOLDER).length - 1;
  if (measurementProofOccurrences !== 1) {
    throw new Error(
      `Expected exactly one ${MEASUREMENT_PROOF_PLACEHOLDER} placeholder, found ${measurementProofOccurrences}.`
    );
  }

  let created = false;
  try {
    if (source.split(WORKER_PLACEHOLDER).length !== 2) throw new Error("Missing or duplicate Worker build binding.");
    let generatedSource = source.replace(PLACEHOLDER, commit)
      .replace(WORKER_PLACEHOLDER, commit)
      .replace(MEASUREMENT_PROOF_PLACEHOLDER, measurementCandidateProof);
    if (publishedImage) {
      const { parseConfigFileTextToJson } = await import("@typescript/typescript6");
      const parsed = parseConfigFileTextToJson(sourcePath, generatedSource);
      if (parsed.error || parsed.config?.name !== "site-behavior-lab-scanner" ||
          parsed.config?.main !== "cloudflare/container-worker.ts" || parsed.config?.containers?.length !== 1 || parsed.config.containers[0].image !== "./Dockerfile") {
        throw new Error("Unexpected production container configuration");
      }
      parsed.config.account_id = ACCOUNT_ID;
      parsed.config.main = worker.file;
      parsed.config.vars.SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256 = worker.digest;
      parsed.config.containers[0].image = publishedImage;
      delete parsed.config.containers[0].image_vars;
      generatedSource = `${JSON.stringify(parsed.config, null, 2)}\n`;
    }
    // Pin the receiving Worker and account before loading any staging secrets.
    let staging;
    if (secretsFile) {
      const { parseConfigFileTextToJson } = await import("@typescript/typescript6");
      const { prepareStagingScanner } = await import("./staging-scanner-secrets.mjs");
      const parsed = parseConfigFileTextToJson(sourcePath, generatedSource);
      if (parsed.error) throw new Error("Invalid scanner staging configuration.");
      staging = await prepareStagingScanner(parsed.config, secretsFile);
      generatedSource = JSON.stringify({ ...parsed.config, account_id: ACCOUNT_ID }, null, 2);
    }
    await writeFile(
      generatedPath,
      generatedSource,
      { encoding: "utf8", mode: 0o600, flag: "wx" }
    );
    created = true;
    if (check) {
      const generated = await readFile(generatedPath, "utf8");
      if (publishedImage) {
        if (JSON.parse(generated).containers[0].image !== publishedImage) throw new Error("Image reference changed");
        const config = JSON.parse(generated);
        if (config.main !== worker.file || config.vars.SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT !== commit ||
            config.vars.SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256 !== worker.digest) throw new Error("Worker identity changed");
        console.log(`Published container config pins ${commit} and ${publishedImage}; structural check only.`);
        return;
      }
      if (
        !generated.includes(`"SITE_BEHAVIOR_LAB_BUILD_COMMIT": "${commit}"`) ||
        !generated.includes(
          `"SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF": "${measurementCandidateProof}"`
        ) ||
        generated.includes(PLACEHOLDER) ||
        generated.includes(MEASUREMENT_PROOF_PLACEHOLDER)
      ) {
        throw new Error("Generated container config did not pin the selected build revision.");
      }
      console.log(
        configFilename === DEFAULT_CONFIG_FILENAME
          ? `Container deploy config pins ${commit}.`
          : `Container deploy config ${configFilename} pins ${commit}.`
      );
      return;
    }
    console.log(
      configFilename === DEFAULT_CONFIG_FILENAME
        ? `Deploying container build for ${commit}.`
        : `Deploying ${configFilename} for container build ${commit}.`
    );
    const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
    if (staging) {
      await staging.deployAndVerify(wrangler, generatedPath);
      return;
    }
    if (worker && workerModule(publishedEvidence).digest !== worker.digest) {
      throw new Error("Worker changed during verification");
    }
    const result = spawnSync(process.execPath, [wrangler, "deploy", ...(worker ? ["--no-bundle"] : []), "-c", generatedPath], {
      cwd: root,
      env: process.env,
      stdio: "inherit"
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } finally {
    if (created) await rm(generatedPath, { force: true });
  }
}

await main();

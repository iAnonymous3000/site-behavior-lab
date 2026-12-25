import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSyncBounded } from "./bounded-spawn";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gitFixtureEnv, initFixtureRepo, removeFixtureTree, runFixtureGit } from "./git-fixture";
import { evidenceZip } from "./report-export-bundle";

const WORKFLOW_PATH = path.join(process.cwd(), ".github", "workflows", "archive-release-receipt.yml");
const DOWNLOAD_STEP = "- name: Download and validate the release receipt artifact";
const PUBLISH_STEP = "- name: Publish reviewed archive proposal";

function extractStepScript(workflow: string, stepHeader: string): string {
  const start = workflow.indexOf(stepHeader);
  assert.ok(start !== -1, `missing step: ${stepHeader}`);
  const run = workflow.indexOf("run: |\n", start);
  const next = workflow.indexOf("\n      - name:", start + stepHeader.length);
  const end = next === -1 ? workflow.length : next;
  assert.ok(run !== -1 && run < end, `step has no literal shell block: ${stepHeader}`);
  return workflow
    .slice(run + "run: |\n".length, end)
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
}

function writeGhShim(binDir: string): void {
  const shim = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const args = process.argv.slice(2);
const logFile = process.env.SHIM_GH_LOG;
if (logFile) fs.appendFileSync(logFile, JSON.stringify(args) + "\\n");
function filter(data) {
  const index = args.indexOf("--jq");
  if (index < 0 || !args[index + 1]) throw new Error("missing --jq filter");
  const result = require("node:child_process").spawnSync("jq", ["-r", args[index + 1]], {
    input: JSON.stringify(data), stdio: ["pipe", "inherit", "inherit"]
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

if (args[0] === "api") {
  const endpoint = args[1] || "";
  if (endpoint.endsWith("/artifacts?per_page=100") && args.includes("--slurp") && args.includes("--paginate")) {
    const artifacts = JSON.parse(process.env.SHIM_ARTIFACTS_JSON);
    const total_count = artifacts.length;
    console.log(JSON.stringify(artifacts.map(item => ({ total_count, artifacts: [item] }))));
    process.exit(0);
  }
  if (endpoint.endsWith("/zip")) {
    process.stdout.write(fs.readFileSync(path.join(process.env.RUNNER_TEMP, "mock-" + endpoint.split("/").at(-2))));
    return;
  }
  filter(JSON.parse(process.env.SHIM_RUN_JSON));
}

if (args[0] === "pr" && args[1] === "list") {
  const pulls = [{ isCrossRepository: true }];
  if (process.env.SHIM_OPEN === "1") pulls.push({ isCrossRepository: false });
  filter(pulls);
}

if (args[0] === "pr" && args[1] === "create") {
  process.stdout.write("https://github.com/iAnonymous3000/site-behavior-lab/pull/999\\n");
  process.exit(0);
}

if (args[0] === "workflow" && args[1] === "run") {
  process.exit(0);
}

console.error("unexpected gh invocation: " + args.join(" "));
process.exit(2);
`;
  const ghPath = path.join(binDir, "gh");
  writeFileSync(ghPath, shim, "utf8");
  chmodSync(ghPath, 0o755);
}

type FixtureScenario = {
  runId: string;
  run?: { conclusion: string; path: string };
  artifacts?: Array<{ name: string; id?: number; expired?: boolean; old?: boolean }>;
  wrongDigest?: boolean;
  resume?: "existing" | "missing-pr" | "conflict";
  receiptBody?: string;
  runPublish?: boolean;
};

function runArchiveWorkflow(scenario: FixtureScenario) {
  const workflow = readFileSync(WORKFLOW_PATH, "utf8");
  const downloadScript = extractStepScript(workflow, DOWNLOAD_STEP);
  const publishScript = extractStepScript(workflow, PUBLISH_STEP);

  const root = mkdtempSync(path.join(tmpdir(), "sbl-archive-receipt-"));
  const origin = path.join(root, "origin.git");
  const work = path.join(root, "work");
  const bin = path.join(root, "bin");
  const runnerTemp = path.join(root, "temp");
  const githubOutput = path.join(root, "github-output.txt");
  const ghLog = path.join(root, "gh-calls.jsonl");
  mkdirSync(origin);
  mkdirSync(work);
  mkdirSync(bin);
  mkdirSync(runnerTemp);
  writeFileSync(githubOutput, "", "utf8");
  writeFileSync(ghLog, "", "utf8");
  writeGhShim(bin);

  const git = (cwd: string, ...args: string[]) => runFixtureGit(cwd, args).trim();
  git(origin, "init", "--quiet", "--bare");
  initFixtureRepo(work);
  git(work, "checkout", "--quiet", "-b", "main");
  writeFileSync(path.join(work, "README.md"), "# Fixture\n", "utf8");
  git(work, "add", "README.md");
  git(work, "commit", "--quiet", "-m", "Initial commit");
  const mainBefore = git(work, "rev-parse", "HEAD");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "--quiet", "origin", "main");

  const body = scenario.receiptBody ??
    JSON.stringify({ schemaVersion: 2, release: { version: "1.0.0-rc.1", tag: "v1.0.0-rc.1" } }, null, 2) + "\n";
  const digest = createHash("sha256").update(scenario.wrongDigest ? "wrong" : body).digest("hex");
  const entries = scenario.artifacts ?? [
    { name: "site-behavior-lab-release-987654-1.json" },
    { name: "site-behavior-lab-release-1.0.0-rc.1" }
  ];
  const artifacts = entries.map(({ name, id, expired, old }, index) => {
    const number = id ?? index + 1;
    const zip = evidenceZip([["site-behavior-lab-release-" + scenario.runId + "-1.json", old ? "old" : body]]);
    writeFileSync(path.join(runnerTemp, "mock-" + number), zip);
    return { name, id: number, expired: expired === true, size_in_bytes: zip.length,
      digest: "sha256:" + createHash("sha256").update(zip).digest("hex") };
  });
  for (const tag of ["v1.0.0-rc.1", "v1.0.1"]) {
    git(work, "tag", "-a", tag, "-m", "Release receipt sha256: " + digest);
    git(work, "push", "--quiet", "origin", "refs/tags/" + tag);
    git(work, "tag", "-d", tag);
  }

  const baseEnv = gitFixtureEnv({
    PATH: `${bin}:${process.env.PATH}`,
    GITHUB_REPOSITORY: "iAnonymous3000/site-behavior-lab",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_OUTPUT: githubOutput,
    RUNNER_TEMP: runnerTemp,
    RELEASE_RUN_ID: scenario.runId,
    SHIM_GH_LOG: ghLog,
    SHIM_RUN_JSON: JSON.stringify(
      scenario.run ?? { conclusion: "success", path: ".github/workflows/release.yml" }
    ),
    SHIM_ARTIFACTS_JSON: JSON.stringify(artifacts)
  });

  const download = spawnSyncBounded("bash", ["-c", downloadScript], {
    cwd: work,
    encoding: "utf8",
    env: baseEnv
  });
  const outputs = Object.fromEntries(
    readFileSync(githubOutput, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      })
  );

  let publish: ReturnType<typeof spawnSyncBounded> | null = null;
  let secondPublish: ReturnType<typeof spawnSyncBounded> | null = null;
  let proposalBranchExists = false;
  let mainAfter = mainBefore;
  if (scenario.runPublish && download.status === 0) {
    const publishEnv = {
      ...baseEnv,
      BASE_BRANCH: "main",
      PROPOSAL_BRANCH: `automation/release-receipt-${outputs.version}`,
      RECEIPT_VERSION: outputs.version ?? "",
      RECEIPT_DIGEST: outputs.digest ?? ""
    };
    publish = spawnSyncBounded("bash", ["-c", publishScript], {
      cwd: work,
      encoding: "utf8",
      env: publishEnv
    });
    let tip: string | undefined;
    if (scenario.resume && publish.status === 0) {
      const file = "docs/release-receipts/" + outputs.version + "/release-receipt.json";
      const metadata = scenario.resume === "conflict" ? file : "CITATION.cff";
      writeFileSync(path.join(work, metadata), "maintainer edit\n");
      git(work, "add", metadata);
      git(work, "commit", "-qm", "Maintainer edits");
      git(work, "push", "--quiet", "origin", "HEAD:refs/heads/" + publishEnv.PROPOSAL_BRANCH);
      tip = git(work, "rev-parse", "HEAD");
      git(work, "checkout", "-q", "main");
      mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      writeFileSync(path.join(work, file), body);
    }
    secondPublish = spawnSyncBounded("bash", ["-c", publishScript], {
      cwd: work,
      encoding: "utf8",
      env: { ...publishEnv, SHIM_OPEN: scenario.resume === "existing" ? "1" : "0" }
    });
    if (tip) assert.equal(git(origin, "rev-parse", "refs/heads/" + publishEnv.PROPOSAL_BRANCH), tip);
    const refs = git(origin, "for-each-ref", "--format=%(refname) %(objectname)");
    proposalBranchExists = refs.includes(`refs/heads/automation/release-receipt-${outputs.version}`);
    mainAfter = git(origin, "rev-parse", "refs/heads/main");
  }

  const archivedPath = outputs.version
    ? path.join(work, "docs", "release-receipts", outputs.version, "release-receipt.json")
    : null;
  const archivedBytes = archivedPath && existsSync(archivedPath) ? readFileSync(archivedPath, "utf8") : null;
  const ghCalls = readFileSync(ghLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);

  removeFixtureTree(root);
  return {
    download,
    publish,
    secondPublish,
    outputs,
    archivedBytes,
    ghCalls,
    mainBefore,
    mainAfter,
    proposalBranchExists
  };
}

test("archive-release-receipt workflow validates, archives, and proposes a PR without pushing to main", () => {
  const receiptBody = `${JSON.stringify({ schemaVersion: 2, release: { version: "1.0.0-rc.1", tag: "v1.0.0-rc.1" } }, null, 2)}\n`;
  const expectedDigest = createHash("sha256").update(receiptBody).digest("hex");

  const result = runArchiveWorkflow({
    runId: "987654",
    receiptBody,
    runPublish: true
  });

  assert.equal(result.download.status, 0, `${result.download.stdout}${result.download.stderr}`);
  assert.equal(result.outputs.version, "1.0.0-rc.1");
  assert.equal(result.outputs.digest, expectedDigest);
  assert.equal(result.archivedBytes, receiptBody);

  assert.equal(result.publish?.status, 0, `${result.publish?.stdout}${result.publish?.stderr}`);
  assert.equal(result.proposalBranchExists, true, "proposal branch must be pushed to origin");
  assert.equal(result.mainAfter, result.mainBefore, "main must never be pushed directly");
  assert.ok(
    result.ghCalls.some((args) => args[0] === "pr" && args[1] === "create"),
    "workflow must propose a reviewed pull request"
  );
  assert.ok(
    result.ghCalls.some(
      (args) =>
        args[0] === "workflow" &&
        args[1] === "run" &&
        args[2] === "ci.yml" &&
        args.includes("automation/release-receipt-1.0.0-rc.1")
    ),
    "workflow must trigger non-promoting CI validation on the proposal branch"
  );

  assert.equal(result.secondPublish?.status, 0);
  assert.match(String(result.secondPublish?.stdout ?? ""), /Receipt already archived; nothing to propose\./);
});

test("a patch archive keeps the original bytes and refuses a different version or tag", () => {
  const artifacts = [{ name: "site-behavior-lab-release-1.0.1" }];
  const archive = (version: string, tag: string) => {
    const receiptBody = JSON.stringify({ schemaVersion: 2, release: { version, tag } }, null, 2) + "\n";
    const result = runArchiveWorkflow({ runId: "987654", artifacts, receiptBody });
    return { ...result, receiptBody };
  };
  const patch = archive("1.0.1", "v1.0.1");
  assert.equal(patch.download.status, 0, patch.download.stderr);
  assert.equal(patch.outputs.version, "1.0.1");
  assert.equal(patch.archivedBytes, patch.receiptBody);
  for (const mismatched of [archive("1.0.0", "v1.0.1"), archive("1.0.1", "v1.0.0")]) {
    assert.notEqual(mismatched.download.status, 0);
    assert.equal(mismatched.archivedBytes, null);
  }
});

test("archive-release-receipt refuses non-numeric run ids before calling gh", () => {
  for (const badId of ["", "abc", "123;id", "../99"]) {
    const result = runArchiveWorkflow({ runId: badId });
    assert.notEqual(result.download.status, 0, `expected refusal for ${JSON.stringify(badId)}`);
    assert.match(`${result.download.stdout}${result.download.stderr}`, /release_run_id must be numeric/);
    assert.equal(result.ghCalls.length, 0, `gh must not be called for ${JSON.stringify(badId)}`);
  }
});

test("archive-release-receipt refuses failed runs, non-release workflows, ambiguous artifacts, and invalid receipt JSON", () => {
  const failedRun = runArchiveWorkflow({
    runId: "111",
    run: { conclusion: "failure", path: ".github/workflows/release.yml" }
  });
  assert.notEqual(failedRun.download.status, 0);
  assert.equal(failedRun.archivedBytes, null);
  assert.match(failedRun.download.stderr, /release run did not conclude successfully/);

  const wrongWorkflow = runArchiveWorkflow({
    runId: "222",
    run: { conclusion: "success", path: ".github/workflows/ci.yml" }
  });
  assert.notEqual(wrongWorkflow.download.status, 0);
  assert.match(
    `${wrongWorkflow.download.stdout}${wrongWorkflow.download.stderr}`,
    /not \.github\/workflows\/release\.yml/
  );
  assert.equal(wrongWorkflow.archivedBytes, null);

  const missingVersionArtifact = runArchiveWorkflow({
    runId: "333",
    artifacts: [{ name: "site-behavior-lab-release-333-1.json" }]
  });
  assert.notEqual(missingVersionArtifact.download.status, 0);
  assert.equal(missingVersionArtifact.archivedBytes, null);

  const ambiguousArtifacts = runArchiveWorkflow({
    runId: "444",
    artifacts: [
      { name: "site-behavior-lab-release-1.0.0-rc.1" },
      { name: "site-behavior-lab-release-1.0.0" }
    ]
  });
  assert.notEqual(ambiguousArtifacts.download.status, 0);
  assert.equal(ambiguousArtifacts.archivedBytes, null);

  const invalidJson = runArchiveWorkflow({
    runId: "555",
    receiptBody: "not-json\n"
  });
  assert.notEqual(invalidJson.download.status, 0);
  assert.equal(invalidJson.archivedBytes, null);

  const nonObjectJson = runArchiveWorkflow({
    runId: "666",
    receiptBody: "null\n"
  });
  assert.notEqual(nonObjectJson.download.status, 0);
  assert.equal(nonObjectJson.archivedBytes, null);
});

test("archive-release-receipt pins actions/checkout and never pushes directly to main", () => {
  const workflow = readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(workflow, /if: github\.ref_type == 'branch' && github\.ref_name == github\.event\.repository\.default_branch/);
  assert.match(workflow, /#after-a-successful-tag/);
  assert.match(workflow, /permissions:\n  contents: read\n/);
  assert.match(workflow, /uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.doesNotMatch(workflow, /git push[^\n]*(?:refs\/heads\/main|\bmain\b)/);
});

test("archive selects the highest artifact ID across pages and requires the tag's digest", () => {
  const name = "site-behavior-lab-release-1.0.0-rc.1";
  const artifacts = [{ name, id: 13 }, { name, id: 9, old: true }];
  const result = runArchiveWorkflow({ runId: "987654", artifacts });
  assert.equal(result.download.status, 0, result.download.stderr);
  assert.ok(result.ghCalls.some(args => args[1]?.endsWith("/artifacts/13/zip")));
  for (const scenario of [{ wrongDigest: true }, { artifacts: [{ name, id: 13, expired: true }, artifacts[1]] }]) {
    const bad = runArchiveWorkflow({ runId: "987654", ...scenario });
    assert.notEqual(bad.download.status, 0);
    assert.equal(bad.archivedBytes, null);
  }
});

test("archive recovery preserves maintainer commits and retries only missing proposals", () => {
  for (const resume of ["existing", "missing-pr", "conflict"] as const) {
    const r = runArchiveWorkflow({ runId: "987654", runPublish: true, resume });
    assert.equal(r.publish?.status, 0, r.publish?.stderr);
    const retry = r.secondPublish!;
    if (resume === "conflict") {
      assert.notEqual(retry.status, 0);
      assert.match(retry.stdout, /Receipt conflict/);
    } else {
      assert.equal(retry.status, 0, retry.stderr);
      assert.match(retry.stdout, /Reusing/);
    }
    assert.equal(r.ghCalls.filter(args => args[0] === "pr" && args[1] === "create").length, resume === "missing-pr" ? 2 : 1);
    assert.equal(r.ghCalls.filter(args => args[0] === "workflow" && args[1] === "run").length, resume === "conflict" ? 1 : 2);
    assert.equal(r.mainBefore, r.mainAfter);
  }
});

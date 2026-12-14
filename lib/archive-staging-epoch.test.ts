import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { initFixtureRepo, removeFixtureTree, runFixtureGit } from "./git-fixture";

const repository = "iAnonymous3000/site-behavior-lab";
const archive = path.resolve("scripts/archive-hosted-evidence.mjs");
const captureWorkflow = ".github/workflows/staging-teardown-evidence.yml";
const archiveWorkflow = ".github/workflows/archive-hosted-evidence.yml";
const staged = "a".repeat(40);
const targets = "b".repeat(64);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("only an isolated, reviewed signer may attest the fixed epoch context", () => {
  const workflow = readFileSync(archiveWorkflow, "utf8");
  assert.match(workflow, /^on:\n  workflow_dispatch:\n/m);
  assert.match(workflow, /github\.repository == 'iAnonymous3000\/site-behavior-lab'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.ref_protected/);
  assert.doesNotMatch(workflow, /\bsecrets\.|contents: write|actions: write|pull-requests:|git push|gh pr|\bprofile:|subject_path:|sources_json:/);
  assert.equal(workflow.match(/ref: \$\{\{ github\.sha \}\}/g)?.length, 2);
  assert.equal(workflow.match(/persist-credentials: false/g)?.length, 2);
  const [collect, rest] = workflow.split("\n  attest:");
  const [sign, verify] = rest.split("\n  verify:");
  assert.match(collect, /--collect-staging-epoch/);
  assert.doesNotMatch(collect + verify, /: write/);
  assert.match(sign, /environment: release-evidence/);
  assert.match(sign, /test "\$GITHUB_RUN_ATTEMPT" = 1/);
  assert.match(sign, /environments\/release-evidence[\s\S]*"required_reviewers"[\s\S]*\.reviewer\.id/);
  assert.match(sign, /runs\/\$GITHUB_RUN_ID\/approvals[\s\S]*"approved"[\s\S]*index\(\$reviewer\)[\s\S]*\.id == \$gate.id[\s\S]*actions\/attest@/);
  const gate = sign.match(/          set -euo pipefail\n          test "\$GITHUB_RUN_ATTEMPT"[\s\S]+?>\/dev\/null/)?.[0];
  assert.ok(gate && readFileSync(captureWorkflow, "utf8").includes(gate),
    "the capture and signing jobs must enforce the same environment approval");
  assert.match(sign, /needs: collect/);
  assert.match(sign, /artifact-ids: \$\{\{ needs\.collect\.outputs\.archive_id \}\}/);
  assert.match(sign, /digest-mismatch: error/);
  assert.match(sign, /sha256sum.*context\.json[\s\S]*actions\/attest@[a-f0-9]{40}/);
  assert.doesNotMatch(sign, /actions\/checkout|npm |node |\.mjs/);
  assert.match(verify, /--verify-staging-epoch[\s\S]*name: staging-teardown-epoch-/);
  assert.match(verify, /ARCHIVE_RUN_ID: \$\{\{ github\.run_id \}\}[\s\S]*test "\$GITHUB_RUN_ATTEMPT" = 1[\s\S]*--verify-staging-epoch/);
  assert.match(verify, /--archiver-commit "\$GITHUB_SHA"/);
  for (const action of workflow.matchAll(/uses: (\S+)/g)) assert.match(action[1], /^actions\/[a-z-]+@[a-f0-9]{40}$/);
});

// Small stored ZIP without shell dependencies, extra members or timestamps.
function zip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(entries)) {
    const header = Buffer.alloc(30 + name.length);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.write(name, 30);
    const record = Buffer.alloc(46 + name.length);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    record.write(name, 46);
    locals.push(header, bytes);
    directory.push(record);
    offset += header.length + bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

async function sanitizedCapture(root: string) {
  const evidence = require(path.resolve("scripts/staging-teardown-evidence-lib.mjs"));
  const hosted = require(path.resolve("scripts/staging-teardown-hosted-capture-lib.mjs"));
  const { runStagingTeardown } = require(path.resolve("scripts/staging-teardown-provider-adapter.mjs"));
  const { serializeCanonicalEvidence } = require(path.resolve("scripts/operator-evidence-common.mjs"));
  const resources: { logicalName: string }[] = evidence.STAGING_RESOURCE_CONTRACT;
  const session = { id: "6f1d9c2a-7b3e-4d5f-8a1b-2c3d4e5f6a7b" };
  const artifact = (kind: string) => ({ kind, sessionId: session.id, bytes: "{}\n" });
  let present = true;
  let tick = Date.parse("2026-12-01T12:00:01Z");
  const transcript = await runStagingTeardown({
    resources, session, stagingSourceCommit: staged, now: () => new Date(tick++).toISOString(),
    adapter: {
      kind: "fake-exact",
      removalOrder: resources.map(({ logicalName }) => logicalName),
      async observe(name: string) {
        const found = present && name === resources[0].logicalName;
        return {
          state: found ? "present" : "absent",
          externalIds: found ? ["fixture"] : [],
          evidence: artifact("provider-inventory-response")
        };
      },
      async remove() {
        present = false;
        return { evidence: artifact("provider-removal-response") };
      }
    }
  });
  const serialize = (value: unknown) => Buffer.from(serializeCanonicalEvidence(value));
  const receipt = evidence.buildStagingTeardownEvidence({
    sourceBytes: serialize({ ...transcript, targetManifestSha256: targets })
  });
  const closure = hosted.buildStagingTeardownHostedProducerClosure((file: string) => {
    const output = path.join(root, file);
    mkdirSync(path.dirname(output), { recursive: true });
    const bytes = Buffer.from(file === "package.json" ? "{}" : file);
    writeFileSync(output, bytes);
    return bytes;
  });
  return {
    "receipt.json": serialize(receipt),
    "sanitized-provider-manifest.json": serialize(hosted.buildStagingTeardownHostedManifest(receipt, closure))
  };
}

test("a local staged SHA is evidence data and cannot replace a trusted Git capture or a release subject", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "archive-epoch-")));
  t.after(() => removeFixtureTree(root));
  const members = await sanitizedCapture(root);
  const bytes = zip(members);
  const digest = sha256(members["receipt.json"]);
  initFixtureRepo(root);
  const git = (...args: string[]) => runFixtureGit(root, args).trim();
  git("add", ".");
  const tree = git("write-tree");
  const producer = git("commit-tree", tree, "-m", "capture");
  const archiver = git("commit-tree", tree, "-p", producer, "-m", "archive");
  const unrelated = git("commit-tree", tree, "-m", "unrelated");
  writeFileSync(path.join(root, captureWorkflow), "different workflow");
  git("add", captureWorkflow);
  const drift = git("commit-tree", git("write-tree"), "-p", producer, "-m", "changed producer");

  const run = {
    id: 17, run_attempt: 1, event: "workflow_dispatch", repository: { full_name: repository },
    path: captureWorkflow, head_branch: "main", head_sha: producer, status: "completed", conclusion: "success"
  };
  const job = {
    id: 23, name: "Capture sanitized staging teardown evidence", status: "completed", conclusion: "success",
    started_at: "2026-12-01T12:00:00Z", completed_at: "2026-12-01T12:00:05Z"
  };
  const metadata = {
    id: 29, name: "site-behavior-staging-teardown-evidence-17-1", expired: false,
    digest: "sha256:" + sha256(bytes), size_in_bytes: bytes.length, workflow_run: { id: run.id, head_sha: producer }
  };
  const responses = {
    "/runs/17": run,
    "/runs/17/jobs": { total_count: 1, jobs: [job] },
    "/runs/17/artifacts": { total_count: 1, artifacts: [metadata] },
    "/artifacts/29": metadata
  };
  writeFileSync(path.join(root, "artifact.zip"), bytes);
  writeFileSync(path.join(root, "offline.mjs"), `
    import {readFileSync} from "node:fs";
    const data = ${JSON.stringify(responses)};
    const download = "https://example.blob.core.windows.net/container/artifact.zip";
    globalThis.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      if (init.redirect !== "manual") throw Error("expected manual redirects");
      if (String(url) === download) {
        if (headers.has("Authorization") || headers.get("Accept") !== "application/octet-stream") {
          throw Error("unexpected headers on signed download");
        }
        return new Response(readFileSync("artifact.zip"));
      }
      const key = String(url).split("?")[0].replace("https://api.github.com/repos/${repository}/actions", "");
      if (key === "/artifacts/29/zip") {
        if (headers.get("Authorization") !== "Bearer fixture") throw Error("missing GitHub authorization");
        if (headers.get("Accept") !== "application/vnd.github+json") return new Response(null, { status: 415 });
        return Response.redirect(download, 302);
      }
      if (!Object.hasOwn(data, key)) throw Error("unexpected URL: " + url);
      return Response.json(data[key]);
    };
  `);
  const gh = path.join(root, "fixture-gh");
  writeFileSync(path.join(root, "scripts/ensure-gh-attestation-verifier.mjs"), `console.log(${JSON.stringify(gh)});`);
  writeFileSync(gh, `#!/usr/bin/env node
    const args = process.argv.slice(2);
    if (process.env.BAD_SIGNATURE ||
        args[args.indexOf("--source-digest")+1] !== "${archiver}" ||
        args[args.indexOf("--signer-digest")+1] !== "${archiver}" ||
        args[args.indexOf("--cert-identity")+1] !== "https://github.com/${repository}/${archiveWorkflow}@refs/heads/main" ||
        !args.includes("--deny-self-hosted-runners")) process.exit(2);
    const hash = require("node:crypto").createHash("sha256")
      .update(require("node:fs").readFileSync(args[2])).digest("hex");
    const proof = (runId, attempt, sha256) => ({verificationResult: {statement: {
      _type: "https://in-toto.io/Statement/v1",
      subject: [{name: "context.json", digest: {sha256}}],
      predicateType: "https://slsa.dev/provenance/v1",
      predicate: {runDetails: {metadata: {
        invocationId: "https://github.com/${repository}/actions/runs/" + runId + "/attempts/" + attempt
      }}}
    }}});
    const result = process.env.SPLIT_PROOFS
      ? [proof("32", "1", hash), proof("31", "1", "f".repeat(64))]
      : [proof(process.env.SIGNED_RUN || "31", process.env.SIGNED_ATTEMPT || "1", process.env.SIGNED_DIGEST || hash)];
    console.log(JSON.stringify(result));
  `, { mode: 0o700 });
  const invoke = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath,
    ["--import", "./offline.mjs", archive, ...args], {
      cwd: root, encoding: "utf8",
      env: {
        PATH: process.env.PATH, GH_TOKEN: "fixture", RUNNER_ENVIRONMENT: "github-hosted",
        GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_WORKFLOW_REF: repository + "/" + archiveWorkflow + "@refs/heads/main",
        GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true", GITHUB_RUN_ID: "31", GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: archiver, CAPTURE_RUN_ID: "17", CAPTURE_RUN_ATTEMPT: "1", CAPTURE_SHA: producer, ARTIFACT_ID: "29",
        RECEIPT_SHA256: digest, TARGET_MANIFEST_SHA256: targets, STAGING_SOURCE_COMMIT: staged, ...env
      }
    });
  const prepare = (env: Record<string, string> = {}) => {
    const temp = mkdtempSync(path.join(root, "runner-"));
    const result = invoke(["--collect-staging-epoch"], { RUNNER_TEMP: temp, ...env });
    return { ...result, output: path.join(temp, "staging-epoch") };
  };
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const directory = path.join(prepared.output, "research/hosted-evidence/staging-teardown-epoch", digest);
  const context = JSON.parse(readFileSync(path.join(directory, "context.json"), "utf8"));
  assert.equal(context.profile, "staging-teardown-epoch");
  assert.equal(context.subject.stagingSourceCommit, staged);
  assert.equal(context.subject.artifactMember, "receipt.json");
  assert.equal(context.subject.repositoryPath, undefined);
  assert.equal(context.subject.commit, undefined);
  assert.equal(context.sources[0].headSha, producer);
  assert.equal(context.archiver.sourceCommit, archiver);
  writeFileSync(path.join(directory, "context.sigstore.json"), "{}\n");
  const verify = (env: Record<string, string> = {}, output = prepared.output) => invoke([
    "--verify-staging-epoch", "--root", output, "--archiver-commit", archiver
  ], { ARCHIVE_RUN_ID: "31", ...env });
  const verified = verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).receiptSha256, digest);
  assert.equal(JSON.parse(verified.stdout).archiveRunId, 31);

  for (const [name, value, error] of [
    ["GITHUB_REF_PROTECTED", "false", /protected main/],
    ["GITHUB_RUN_ATTEMPT", "2", /protected main/],
    ["GITHUB_WORKFLOW_REF", "untrusted", /protected main/],
    ["CAPTURE_RUN_ATTEMPT", "2", /CAPTURE_RUN_ATTEMPT/],
    ["CAPTURE_RUN_ID", "17;false", /CAPTURE_RUN_ID/],
    ["STAGING_SOURCE_COMMIT", producer, /original capture/],
    ["TARGET_MANIFEST_SHA256", "d".repeat(64), /original capture/],
    ["RECEIPT_SHA256", "d".repeat(64), /reviewed digest/],
    ["CAPTURE_SHA", staged, /outside the reviewed staging capture/],
    ["GITHUB_SHA", drift, /producer closure/],
    ["GITHUB_SHA", unrelated, /producer closure/]
  ] as const) {
    const failed = prepare({ [name]: value });
    assert.notEqual(failed.status, 0, name);
    assert.match(failed.stderr, error);
  }
  assert.notEqual(verify({ BAD_SIGNATURE: "1" }).status, 0);
  for (const id of ["", "0", "031", "31.0", "9007199254740992"]) {
    assert.match(verify({ ARCHIVE_RUN_ID: id }).stderr, /ARCHIVE_RUN_ID must be a positive safe integer/);
  }
  for (const [key, value] of [
    ["SIGNED_RUN", "32"], ["SIGNED_ATTEMPT", "2"], ["SIGNED_DIGEST", "f".repeat(64)], ["SPLIT_PROOFS", "1"]
  ] as const) {
    assert.match(verify({ [key]: value }).stderr, /signature must bind the selected archive run/);
  }
  // The second archive is valid for its own dispatch, with identical main,
  // capture and staging inputs. It cannot be replayed as the first archive.
  const other = prepare({ GITHUB_RUN_ID: "32" });
  assert.equal(other.status, 0, other.stderr);
  const otherDirectory = path.join(other.output, path.relative(prepared.output, directory));
  writeFileSync(path.join(otherDirectory, "context.sigstore.json"), "{}\n");
  const otherVerified = verify({ ARCHIVE_RUN_ID: "32", SIGNED_RUN: "32" }, other.output);
  assert.equal(otherVerified.status, 0, otherVerified.stderr);
  assert.match(verify({ SIGNED_RUN: "32" }, other.output).stderr, /context must identify the selected archive run/);
  const { canonicalHostedEvidenceJson, hostedEvidenceContextDigest } =
    require(path.resolve("scripts/hosted-evidence-provenance-lib.mjs"));
  context.archiver.runAttempt = 2;
  context.contextDigest = hostedEvidenceContextDigest(context);
  writeFileSync(path.join(otherDirectory, "context.json"), canonicalHostedEvidenceJson(context) + "\n");
  assert.match(verify({}, other.output).stderr, /context must identify the selected archive run and attempt 1/);
  assert.match(verify({ ARTIFACT_ID: "30" }).stderr, /artifact id/);
  assert.match(verify({ STAGING_SOURCE_COMMIT: producer }).stderr, /reviewed source and targets/);
  writeFileSync(path.join(directory, "private-input.json"), "{}");
  assert.match(verify().stderr, /unenumerated files/);
});

#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ACCOUNT_ID, IMAGE_REPOSITORY, REPOSITORY, assertPublishedImageIdentity, assertRegistryManifest } from "./published-container-lib.mjs";

const [testedFile, publishedFile] = process.argv.slice(2);
assert.ok(testedFile && publishedFile && process.argv.length === 4, "Pass tested and published evidence paths");
assert.equal(process.env.GITHUB_REPOSITORY, REPOSITORY);
assert.equal(process.env.GITHUB_REF, "refs/heads/main");
assert.ok(["push", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME));
assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT_ID);
assert.ok(process.env.CLOUDFLARE_API_TOKEN, "Configure CLOUDFLARE_CONTAINER_PUBLISH_TOKEN before enabling publication");
const run = (bin, args, capture = true, encoding = "utf8") => execFileSync(bin, args, {
  encoding, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  timeout: 600_000, maxBuffer: 4 * 1024 * 1024
});
const commit = run("git", ["rev-parse", "HEAD"]).trim();
assert.equal(commit, process.env.GITHUB_SHA);
assert.match(commit, /^[0-9a-f]{40}$/);
assert.match(process.env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/);
assert.match(process.env.GITHUB_RUN_ATTEMPT ?? "", /^[1-9][0-9]*$/);
const tested = JSON.parse(readFileSync(testedFile, "utf8"));
assert.equal(tested.source?.commit, commit);
assert.equal(tested.artifacts?.length, 1);
const imageId = tested.artifacts[0].imageId;
assert.match(imageId, /^sha256:[0-9a-f]{64}$/);
assert.equal(tested.source.tree, run("git", ["rev-parse", "HEAD^{tree}"]).trim());
const artifact = tested.artifacts[0];
assert.equal(artifact.sourceCommit, commit);
assert.equal(artifact.os, "linux");
assert.equal(artifact.architecture, "amd64");
assert.deepEqual(artifact.repoDigests, []);
function inspect(name) {
  const [image] = JSON.parse(run("docker", ["image", "inspect", name]));
  assert.equal(image.Id, imageId);
  assert.equal(image.Os, artifact.os);
  assert.equal(image.Architecture, artifact.architecture);
  assert.equal(image.Config.Labels["org.opencontainers.image.revision"], commit);
  assert.ok(artifact.rootfsLayers.length > 0);
  assert.deepEqual(image.RootFS.Layers, artifact.rootfsLayers);
  return image;
}
inspect("site-behavior-lab:smoke");
const tag = `site-behavior-lab-scanner:${commit}-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
run("docker", ["tag", imageId, tag], false);
try {
  // Push the already exercised image. There is deliberately no build command.
  run(process.execPath, [path.resolve("node_modules/wrangler/bin/wrangler.js"), "containers", "push", tag,
    "--config", "wrangler.container.jsonc"], false);
  // Runtime probes ran in the unprivileged job. The configuration digest
  // covers both the image metadata and the ordered uncompressed layers.
  const published = structuredClone(tested);
  published.artifacts[0].repoDigests = (inspect(imageId).RepoDigests ?? [])
    .filter((digest) => digest.startsWith(IMAGE_REPOSITORY + "@"));
  const reference = assertPublishedImageIdentity(published, tested);
  // docker manifest inspect --verbose rejects some valid OCI images and
  // reserializes the output. Verify the actual registry bytes by digest.
  const manifest = run("docker", ["buildx", "imagetools", "inspect", "--raw", reference], true, null);
  assertRegistryManifest(manifest, reference, imageId);
  writeFileSync(publishedFile, JSON.stringify(published, null, 2) + "\n", { flag: "wx" });
  console.log(`Published tested image ${reference}; registry manifest addresses tested configuration ${imageId}.`);
} finally {
  // The ephemeral registry credential must not outlive this step.
  try { run("docker", ["logout", "registry.cloudflare.com"], false); } catch { /* preserve original failure */ }
}

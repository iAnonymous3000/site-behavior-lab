import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import binding from "../research/v1-release-binding.json";
import {
  MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH,
  MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH,
  verifyContainerPackageInventory,
  verifySourceEvidenceManifest
} from "./measurement-candidate-binding";

const { candidateCommit, candidateTree, repository } = binding;
const manifest = JSON.parse(readFileSync(MEASUREMENT_CANDIDATE_SOURCE_EVIDENCE_PATH, "utf8"));
const inventory = JSON.parse(readFileSync(MEASUREMENT_CANDIDATE_PACKAGE_INVENTORY_PATH, "utf8"));

function verifyManifest(value: Record<string, unknown>) {
  return verifySourceEvidenceManifest(value, candidateCommit, candidateTree, repository);
}

test("the canonical carrier checks accept the recorded v1 container and package inventory together", () => {
  const image = verifyManifest(manifest);
  assert.equal(image.imageId, inventory.image.id);
  verifyContainerPackageInventory(inventory, candidateCommit, image);
});

test("container evidence must describe exactly one image from the bound source", () => {
  const [image] = manifest.artifacts;
  for (const [patch, expected] of [
    [{ evidenceKind: "unknown" }, /evidenceKind/],
    [{ source: { ...manifest.source, commit: candidateTree } }, /commit/],
    [{ source: { ...manifest.source, tree: candidateCommit } }, /tree/],
    [{ release: { repository: "https:\/\/example.com" } }, /repository/],
    [{ artifacts: null }, /array/],
    [{ artifacts: [] }, /exactly one/],
    [{ artifacts: [image, image] }, /exactly one/],
    [{ artifacts: [{ ...image, name: "other" }] }, /exactly one/],
    [{ artifacts: [{ ...image, kind: "other" }] }, /exactly one/],
    [{ artifacts: [{ ...image, sourceCommit: candidateTree }] }, /sourceCommit/],
    [{ artifacts: [{ ...image, imageId: "invalid" }] }, /imageId/],
    [{ artifacts: [{ ...image, os: "" }] }, /os is missing/],
    [{ artifacts: [{ ...image, architecture: "" }] }, /architecture/],
    [{ artifacts: [{ ...image, rootfsLayers: [] }] }, /rootfsLayers/],
    [{ artifacts: [{ ...image, rootfsLayers: ["invalid"] }] }, /rootfsLayers/]
  ] as const) assert.throws(() => verifyManifest({ ...manifest, ...patch }), expected);
});

test("inventory fields and package contents must match the exact image and source", () => {
  const container = verifyManifest(manifest);
  const { image } = inventory;
  const other = "1".repeat(64);
  for (const [patch, expected] of [
    [{ extra: null }, /canonical ordered fields/],
    [{ schemaVersion: 0 }, /schema/],
    [{ artifactKind: "" }, /artifact kind/],
    [{ source: { commit: candidateTree } }, /source.commit/],
    [{ source: { ...inventory.source, extra: null } }, /canonical ordered fields/],
    [{ image: { ...image, extra: null } }, /canonical ordered fields/],
    [{ image: { ...image, id: "bad" } }, /image.id/],
    [{ image: { ...image, digest: other } }, /image.digest/],
    [{ image: { ...image, id: "sha256:" + other, digest: other } }, /image identity/],
    [{ image: { ...image, architecture: "other" } }, /image identity/],
    [{ image: { ...image, os: "other" } }, /image identity/],
    [{ image: { ...image, rootfsLayers: [] } }, /image identity/],
    [{ packages: [] }, /contain packages/],
    [{ packageSetDigest: "" }, /packageSetDigest/],
    [{ packageSetDigest: other }, /packageSetDigest/],
    [{ packages: inventory.packages.slice(1) }, /packageSetDigest/]
  ] as const) {
    assert.throws(() => verifyContainerPackageInventory({ ...inventory, ...patch }, candidateCommit, container), expected);
  }
});

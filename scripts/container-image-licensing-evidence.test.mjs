import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitFixtureEnv, initFixtureRepo, removeFixtureTree, runFixtureGit } from "../lib/git-fixture.ts";
import * as inventoryLibrary from "./container-image-package-inventory-lib.mjs";
import * as reviewsLibrary from "./container-image-package-reviews-lib.mjs";
import { serializeCanonicalEvidence, sha256Bytes } from "./operator-evidence-common.mjs";
import {
  buildContainerImageLicensingEvidence as build, validateContainerImageLicensingEvidence as verify,
  CONTAINER_PACKAGE_INVENTORY_PATH, CONTAINER_PACKAGE_REVIEW_LEDGER_PATH
} from "./container-image-licensing-evidence-lib.mjs";

function makeContainerEvidence(repositoryRoot, candidateCommit, refs) {
  const packages = [
    {
      key: "os:ubuntu:adduser@3.137ubuntu1#all",
      packageType: "ubuntu",
      name: "adduser",
      version: "3.137ubuntu1",
      architecture: "all",
      sourceName: "adduser",
      sourceVersion: "3.137ubuntu1",
      detectedLicenses: ["GPL-2.0-only"]
    }
  ].map((pkg) => ({
    ...pkg,
    evidenceDigest: inventoryLibrary.packageEvidenceDigest(pkg)
  }));
  const inventory = {
    schemaVersion: 1,
    artifactKind: "site-behavior-container-image-package-inventory",
    source: { commit: candidateCommit },
    image: {
      id: `sha256:${"b".repeat(64)}`,
      digest: "b".repeat(64),
      os: "linux",
      architecture: "amd64",
      rootfsLayers: [`sha256:${"c".repeat(64)}`]
    },
    scanner: {
      name: "trivy",
      version: inventoryLibrary.REQUIRED_TRIVY_VERSION,
      reportSchemaVersion: 2,
      scope: "os-packages",
      licenseMode: "standard"
    },
    summary: {
      packageCount: 1,
      packagesWithDetectedLicenses: 1,
      packagesWithoutDetectedLicenses: 0,
      classifiedLicenseFindingCount: 1
    },
    packageSetDigest: inventoryLibrary.packageSetDigest(packages),
    packages
  };
  const { ledger } = reviewsLibrary.syncContainerPackageReviewLedger(inventory, null);
  Object.assign(ledger.reviews[0], {
    status: "reviewed",
    determinedLicense: "GPL-2.0-only",
    licenseEvidenceRefs: [refs[0]],
    obligations: [
      {
        requirement: "Preserve the packaged copyright and license notices.",
        disposition: "satisfied",
        evidenceRefs: [refs.at(-1)]
      }
    ],
    reviewer: "Fixture reviewer",
    reviewedAt: "2026-08-01",
    notes: null
  });
  const inventoryBytes =
    inventoryLibrary.serializeContainerImagePackageInventory(inventory);
  const ledgerBytes = `${JSON.stringify(ledger, null, 2)}\n`;
  return {
    inventory,
    ledger,
    inventoryBytes,
    ledgerBytes,
    repositoryRoot
  };
}



function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-package-notice-"));
  t.after(() => removeFixtureTree(root));
  initFixtureRepo(root);
  const refs = ["Zlib.txt", "Tcl.txt"].map(name => {
    const bytes = "Fixture for " + name + "\n";
    writeFileSync(path.join(root, name), bytes);
    return `repo:${name}#sha256=${sha256Bytes(bytes)}`;
  });
  runFixtureGit(root, ["add", "."]);
  runFixtureGit(root, ["commit", "-qm", "fixture"]);
  const commit = runFixtureGit(root, ["rev-parse", "HEAD"]).trim();
  const evidence = makeContainerEvidence(root, commit, refs);
  const capturedAt = "2026-08-02T00:00:00.000Z";
  return { ...evidence, capturedAt, now: capturedAt };
}

test("container receipt CLI checks both references in a language-independent order against the candidate", t => {
  const inputs = fixture(t);
  const receipt = build(inputs);
  const verdict = verify(receipt, inputs);
  assert.equal(verdict.ok, true, verdict.problems.join("\n"));
  assert.match(verdict.bindings.legalEvidenceDigest, /^[a-f0-9]{64}$/);
  assert.equal(receipt.candidateCommit, inputs.inventory.source.commit);
  assert.equal(receipt.containerImageDigest, "b".repeat(64));
  assert.equal(receipt.packageInventoryDigest, sha256Bytes(inputs.inventoryBytes));
  assert.deepEqual(receipt.legalEvidence.map(item => item.repositoryPath), ["Tcl.txt", "Zlib.txt"]);
  const cwd = inputs.repositoryRoot;
  mkdirSync(path.dirname(path.join(cwd, CONTAINER_PACKAGE_INVENTORY_PATH)), { recursive: true });
  writeFileSync(path.join(cwd, CONTAINER_PACKAGE_INVENTORY_PATH), inputs.inventoryBytes);
  writeFileSync(path.join(cwd, CONTAINER_PACKAGE_REVIEW_LEDGER_PATH), inputs.ledgerBytes);
  const bytes = serializeCanonicalEvidence(receipt);
  writeFileSync(path.join(cwd, "receipt.json"), bytes);
  const script = fileURLToPath(new URL("./verify-operator-evidence.mjs", import.meta.url));
  const check = locale => spawnSync(process.execPath, [script, "--evidence", "receipt.json"], {
    cwd, env: { ...gitFixtureEnv(), LANG: locale, LC_ALL: locale }, encoding: "utf8"
  });
  for (const locale of ["et_EE.UTF-8", "en_US.UTF-8"]) {
    const result = check(locale);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(sha256Bytes(bytes)));
  }
  writeFileSync(path.join(cwd, "Zlib.txt"), "changed\n");
  assert.match(check("en_US.UTF-8").stderr, /digest does not match/);
});

test("no subset, reshuffle or substitution certifies a package review", t => {
  const inputs = fixture(t);
  const receipt = build(inputs);
  for (const legalEvidence of [[], receipt.legalEvidence.slice(0, 1), receipt.legalEvidence.toReversed()]) {
    const verdict = verify({ ...receipt, legalEvidence }, inputs);
    assert.equal(verdict.ok, false);
    assert.match(verdict.problems.join("\n"), /legalEvidence must enumerate/);
  }
  assert.match(verify({ ...receipt, packageInventoryDigest: "a".repeat(64) }, inputs).problems.join("\n"),
    /must be derived from the exact container evidence/);
  assert.throws(() => build({ ...inputs, inventoryBytes: " " + inputs.inventoryBytes }), /canonical inventory serialization/);
  assert.throws(() => build({ ...inputs, repositoryRoot: undefined }), /repositoryRoot is required/);
  const other = path.join(inputs.repositoryRoot, "other");
  mkdirSync(other);
  assert.match(verify(receipt, { ...inputs, repositoryRoot: other }).problems.join("\n"), /Git repository root/);
  const substitute = reference => {
    const ledger = structuredClone(inputs.ledger);
    ledger.reviews[0].licenseEvidenceRefs = [reference];
    return build({ ...inputs, ledger, ledgerBytes: JSON.stringify(ledger, null, 2) + "\n" });
  };
  assert.throws(() => substitute("x"), /repo:.*canonical HTTPS/);
  assert.throws(() => substitute("repo:Zlib.txt#sha256=" + "0".repeat(64)), /digest does not match/);
  writeFileSync(path.join(inputs.repositoryRoot, "extra.txt"), "extra");
  assert.throws(() => substitute("repo:extra.txt#sha256=" + sha256Bytes("extra")), /Git-tracked blob/);
  const notice = path.join(inputs.repositoryRoot, "Tcl.txt");
  renameSync(notice, notice + ".moved");
  assert.throws(() => build(inputs), /Tcl\.txt/);
  symlinkSync(notice + ".moved", notice);
  assert.throws(() => build(inputs), /Tcl\.txt/);
});

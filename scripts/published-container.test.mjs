import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { gitFixtureEnv, removeFixtureTree, runFixtureGit } from "../lib/git-fixture.ts";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { waitForDeployment } from "./verify-deployed-container.mjs";
import {
  ACCOUNT_ID, REPOSITORY, IMAGE_REPOSITORY, assertPublishedImageIdentity, receiptDifferences,
  validatePublishedContainer, validMainRun, attestationArgs, sha256, assertRegistryManifest
} from "./published-container-lib.mjs";

const commit = "1".repeat(40);
const tree = "2".repeat(40);
const imageId = `sha256:${"3".repeat(64)}`;
const reference = `${IMAGE_REPOSITORY}@sha256:${"4".repeat(64)}`;
const configBytes = Buffer.from('{"name":"example"}\n');

const workerBundleSha256 = sha256("export default {};");
const liveHealth = { deployment: commit, workerDeployment: commit, workerBundleSha256 };
function rolloutClock() {
  let elapsed = 0;
  return {
    expectedImage: reference, expectedCommit: commit, expectedWorkerSha256: workerBundleSha256, timeoutMs: 100, pollMs: 10,
    now: () => elapsed, sleep: async (ms) => { elapsed += ms; }, onPending: () => {},
    advance: (ms) => { elapsed += ms; }
  };
}

test("rollout readback waits for delayed provider visibility and then the live revision", async () => {
  const clock = rolloutClock();
  let providerReads = 0, healthReads = 0;
  const receipt = await waitForDeployment({ ...clock,
    application: async () => ({ id: "production-app", image: ++providerReads < 3 ? "old-image" : reference }),
    health: async () => ({ ...liveHealth, deployment: ++healthReads < 2 ? "old-revision" : commit })
  });
  assert.equal(clock.now(), 30);
  assert.equal(providerReads, 4);
  assert.equal(healthReads, 2);
  assert.deepEqual({ ...receipt, observedAt: undefined }, {
    observedAt: undefined, sourceCommit: commit, workerBundleSha256, applicationId: "production-app", image: reference
  });
  assert.ok(Number.isFinite(Date.parse(receipt.observedAt)));
});

test("an already matching deployment returns without sleeping", async () => {
  const receipt = await waitForDeployment({ ...rolloutClock(),
    application: async () => ({ id: "production-app", image: reference }),
    health: async () => ({ ...liveHealth }),
    sleep: async () => assert.fail("A converged rollout must not wait")
  });
  assert.equal(receipt.sourceCommit, commit);
});

test("matching observations from different attempts cannot establish convergence", async () => {
  let providerReads = 0, healthReads = 0;
  const clock = rolloutClock();
  await assert.rejects(waitForDeployment({ ...clock,
    application: async () => ({ id: "production-app", image: ++providerReads === 1 ? reference : "old-image" }),
    health: async () => ({ ...liveHealth, deployment: ++healthReads === 1 ? "old-revision" : commit })
  }), /did not converge.*old-image/);
  assert.equal(healthReads, 1);
  assert.equal(clock.now(), 100);
});

test("permanent identity mismatches and failed reads fail at the bounded deadline", async () => {
  for (const overrides of [
    { application: async () => ({ image: "wrong-image" }) },
    { health: async () => ({ deployment: commit }) },
    { health: async () => ({ ...liveHealth, workerDeployment: "2".repeat(40) }) },
    { health: async () => ({ ...liveHealth, workerBundleSha256: "2".repeat(64) }) },
    { health: async () => ({ deployment: "wrong-revision" }) },
    { application: async () => { throw new Error("provider unavailable"); } },
    { health: async () => { throw new Error("health unavailable"); } }
  ]) {
    const clock = rolloutClock();
    await assert.rejects(waitForDeployment({ ...clock,
      application: async () => ({ id: "production-app", image: reference }),
      health: async () => ({ ...liveHealth }), ...overrides
    }), /did not converge within 100ms/);
    assert.equal(clock.now(), 100);
  }
});

test("transient read errors do not prevent a later matching observation", async () => {
  let reads = 0;
  const receipt = await waitForDeployment({ ...rolloutClock(),
    application: async () => {
      if (++reads === 1) throw new Error("provider unavailable");
      return { id: "production-app", image: reference };
    },
    health: async () => ({ ...liveHealth })
  });
  assert.equal(reads, 2);
  assert.equal(receipt.image, reference);
});

test("read time consumes the overall budget and late matching responses are refused", async () => {
  const clock = rolloutClock();
  const budgets = [];
  await assert.rejects(waitForDeployment({ ...clock,
    application: async (budget) => {
      budgets.push(budget); clock.advance(70);
      return { id: "production-app", image: reference };
    },
    health: async (budget) => { budgets.push(budget); clock.advance(30); return { ...liveHealth }; }
  }), /did not converge/);
  assert.deepEqual(budgets, [100, 30]);
  assert.equal(clock.now(), 100);
});

test("a deadline crossed before subprocess launch cannot disable its timeout", async () => {
  const ticks = [0, 0, 100];
  const budgets = [];
  await assert.rejects(waitForDeployment({ ...rolloutClock(),
    now: () => ticks.shift() ?? 100,
    application: async (budget) => { budgets.push(budget); return { image: reference }; }
  }), /did not converge/);
  assert.deepEqual(budgets, [], "Expired work must not launch with Node's unlimited timeout: 0");
});

test("live readback rejects failed HTTP status, oversized bodies and duplicate JSON keys", async (t) => {
  const cases = [
    () => new Response(JSON.stringify({ ...liveHealth }), { status: 503 }),
    () => new Response(' '.repeat(256 * 1024 + 1)),
    () => new Response(`{"deployment":"old","deployment":"${commit}"}`)
  ];
  for (const response of cases) {
    t.mock.method(globalThis, "fetch", async () => response());
    await assert.rejects(waitForDeployment({ ...rolloutClock(),
      application: async () => ({ id: "production-app", image: reference })
    }), /did not converge/);
    t.mock.restoreAll();
  }
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(JSON.stringify({ ...liveHealth }));
  });
  assert.equal((await waitForDeployment({ ...rolloutClock(),
    application: async () => ({ id: "production-app", image: reference })
  })).sourceCommit, commit);
});

test("invalid expected deployment identities are refused before provider or network access", async () => {
  for (const patch of [{ expectedImage: IMAGE_REPOSITORY + ":latest" }, { expectedCommit: "main" }, { expectedWorkerSha256: undefined }]) {
    await assert.rejects(waitForDeployment({ ...rolloutClock(), ...patch,
      application: async () => assert.fail("Must not read provider state")
    }), { name: "AssertionError" });
  }
});

function receipts() {
  const tested = {
    schemaVersion: 1, evidenceKind: "exact-source-and-tested-artifact-manifest",
    source: { repository: `https://github.com/${REPOSITORY}`, commit, tree },
    inputs: { productionContainerConfig: { path: "wrangler.container.jsonc", bytes: configBytes.length, sha256: sha256(configBytes) } },
    artifacts: [{ name: "container-image", kind: "docker-image-inspection", image: "site-behavior-lab:smoke",
      imageId, repoDigests: [], os: "linux", architecture: "amd64", sourceCommit: commit,
      rootfsLayers: [`sha256:${"5".repeat(64)}`], bytes: 12345, runtime: { node: "26.15.0" } }]
  };
  const published = structuredClone(tested);
  published.artifacts[0].repoDigests = [reference];
  return { tested, published };
}

test("registry publication preserves every original observation and adds only one immutable reference", () => {
  const { tested, published } = receipts();
  assert.equal(assertPublishedImageIdentity(published, tested), reference);
  assert.equal(validatePublishedContainer(published, { commit, tree, configBytes }), reference);
  assert.deepEqual(tested.artifacts[0].repoDigests, []);
});

test("registry readback requires the original bytes and tested configuration for both manifest formats", () => {
  for (const mediaType of ["application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"]) {
    const body = { schemaVersion: 2, mediaType, config: { digest: imageId },
      layers: [{ digest: `sha256:${"a".repeat(64)}`, size: 7 }] };
    const ref = bytes => `${IMAGE_REPOSITORY}@sha256:${sha256(bytes)}`;
    const bytes = Buffer.from(JSON.stringify(body));
    assertRegistryManifest(bytes, ref(bytes), imageId);
    assert.throws(() => assertRegistryManifest(bytes, ref(bytes), `sha256:${"b".repeat(64)}`));
    assert.throws(() => assertRegistryManifest(Buffer.concat([bytes, Buffer.from("\n")]), ref(bytes), imageId));
    for (const change of [{ manifests: [body] }, { mediaType: "unknown" }, { layers: [] }, { layers: [{}] }]) {
      const other = Buffer.from(JSON.stringify({ ...body, ...change }));
      assert.throws(() => assertRegistryManifest(other, ref(other), imageId));
    }
  }
});

test("a substituted image, source, layer, runtime, config or extra observation cannot inherit passed checks", () => {
  const mutations = [
    (p) => p.artifacts[0].imageId = `sha256:${"6".repeat(64)}`,
    (p) => p.artifacts[0].rootfsLayers.push(`sha256:${"6".repeat(64)}`),
    (p) => p.artifacts[0].runtime.node = "99.0.0",
    (p) => p.artifacts[0].bytes++,
    (p) => p.source.commit = "7".repeat(40),
    (p) => p.inputs.productionContainerConfig.sha256 = "8".repeat(64),
    (p) => p.artifacts.push(structuredClone(p.artifacts[0])),
    (p) => p.extraClaim = true
  ];
  for (const mutate of mutations) {
    const { tested, published } = receipts(); mutate(published);
    assert.throws(() => assertPublishedImageIdentity(published, tested));
  }
});

test("a refused publication names each differing receipt path with both values", () => {
  const { tested, published } = receipts();
  assert.deepEqual(receiptDifferences(published, tested), [], "an equal receipt, repoDigests aside, has no differences");
  published.artifacts[0].bytes = 12346;
  assert.deepEqual(receiptDifferences(published, tested), ["artifacts[0].bytes: published 12346, tested 12345"],
    "a refused publication names each differing receipt path with both values");
  published.source.commit = "7".repeat(40);
  delete published.artifacts[0].runtime;
  published.extraClaim = true;
  assert.deepEqual(receiptDifferences(published, tested).sort(), [
    "artifacts[0].bytes: published 12346, tested 12345",
    'artifacts[0].runtime: published absent, tested {"node":"26.15.0"}',
    "extraClaim: published true, tested absent",
    `source.commit: published "${"7".repeat(40)}", tested "${commit}"`
  ], "a refused publication names each differing receipt path with both values");
  const reordered = receipts();
  const { tree: sourceTree, ...rest } = reordered.published.source;
  reordered.published.source = { tree: sourceTree, ...rest };
  assert.throws(() => assertPublishedImageIdentity(reordered.published, reordered.tested));
  assert.equal(receiptDifferences(reordered.published, reordered.tested).length, 1,
    "a refused publication names each differing receipt path with both values (key order)");
  assert.deepEqual(published.artifacts[0].repoDigests, [reference], "the helper changes neither receipt");
});

test("a different local image aborts publication before tagging or pushing", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-publish-image-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { tested } = receipts();
  const image = { Id: `sha256:${"6".repeat(64)}`, Os: "linux", Architecture: "amd64",
    Config: { Labels: { "org.opencontainers.image.revision": commit } },
    RootFS: { Layers: tested.artifacts[0].rootfsLayers } };
  writeFileSync(path.join(root, "tested.json"), JSON.stringify(tested));
  // Only the fixture executables are on PATH and this directory has no Wrangler.
  symlinkSync(process.execPath, path.join(root, "node"));
  writeFileSync(path.join(root, "git"), `#!/usr/bin/env node
    console.log(process.argv.at(-1) === "HEAD" ? "${commit}" : "${tree}");
  `, { mode: 0o755 });
  writeFileSync(path.join(root, "docker"), `#!/usr/bin/env node
    const args = process.argv.slice(2).join(" ");
    require("node:fs").appendFileSync("calls", args + "\\n");
    console.log(${JSON.stringify(JSON.stringify([image]))});
  `, { mode: 0o755 });
  const result = spawnSync(process.execPath, [path.resolve("scripts/publish-tested-container.mjs"), "tested.json", "published.json"], {
    cwd: root, encoding: "utf8", env: { PATH: root, GITHUB_REPOSITORY: REPOSITORY, GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "push", GITHUB_SHA: commit, GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1",
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CLOUDFLARE_API_TOKEN: "fixture-only" }
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes(image.Id) && result.stderr.includes(imageId), result.stderr);
  assert.equal(readFileSync(path.join(root, "calls"), "utf8").trim(), "image inspect site-behavior-lab:smoke");
  assert.ok(!readdirSync(root).includes("published.json"));
});

test("publication inspects the trusted image without running it on the publisher", () => {
  const script = readFileSync("scripts/publish-tested-container.mjs", "utf8");
  assert.doesNotMatch(script, /release-evidence\.mjs|"docker", \["(?:run|build|start|exec)"/);
  for (const identity of ["image.Id", "image.RootFS.Layers", "org.opencontainers.image.revision", "tested.source.tree"]) {
    assert.ok(script.indexOf(identity) > 0 && script.indexOf(identity) < script.indexOf('"containers", "push"'));
  }
  assert.match(script, /"buildx", "imagetools", "inspect", "--raw", reference/);
  assert.match(script, /assertPublishedImageIdentity\(published, tested\)[\s\S]*assertRegistryManifest\(manifest, reference, imageId\)[\s\S]*writeFileSync\(publishedFile/);
});

test("mutable tags, wrong account/repository, malformed digests and another platform are refused", () => {
  for (const value of [IMAGE_REPOSITORY + ":latest", reference.replace("dea2502", "aaa2502"),
    reference.replace("site-behavior-lab-scanner@", "other@"), reference.slice(0, -1), reference + "\n", "https://" + reference]) {
    const { tested, published } = receipts(); published.artifacts[0].repoDigests = [value];
    assert.throws(() => assertPublishedImageIdentity(published, tested), value);
  }
  const { tested, published } = receipts(); published.artifacts[0].architecture = "arm64";
  assert.throws(() => assertPublishedImageIdentity(published, tested));
});

test("an authentic receipt is still unusable for another source tree or deployment configuration", () => {
  const { published } = receipts();
  for (const expected of [{ commit: "a".repeat(40), tree, configBytes },
    { commit, tree: "b".repeat(40), configBytes }, { commit, tree, configBytes: Buffer.from("changed") }]) {
    assert.throws(() => validatePublishedContainer(published, expected));
  }
});

test("run selection excludes PRs, forks, other workflows and different revisions", () => {
  const run = { id: 123, run_attempt: 1, repository: { full_name: REPOSITORY },
    head_repository: { full_name: REPOSITORY }, head_sha: commit, head_branch: "main",
    path: ".github/workflows/ci.yml", event: "push" };
  assert.equal(validMainRun(run, commit), true);
  for (const patch of [{ event: "pull_request" }, { event: "pull_request_target" },
    { head_repository: { full_name: "attacker/fork" } }, { repository: { full_name: "attacker/fork" } },
    { head_sha: "a".repeat(40) }, { head_branch: "feature" }, { path: ".github/workflows/other.yml" },
    { id: 0 }, { run_attempt: 0 }]) assert.equal(validMainRun({ ...run, ...patch }, commit), false);
});

test("attestation policy binds hosted main CI and its exact source and signer revision", () => {
  const args = attestationArgs("/tmp/evidence.json", commit);
  for (const [flag, value] of [["--repo", REPOSITORY], ["--source-ref", "refs/heads/main"],
    ["--source-digest", commit], ["--signer-digest", commit],
    ["--signer-workflow", `${REPOSITORY}/.github/workflows/ci.yml`]]) {
    assert.equal(args[args.indexOf(flag) + 1], value);
  }
  assert.ok(args.includes("--deny-self-hosted-runners"));
});

test("isolated attestation independently executes the exact publication identity validator", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const embedded = ci.split("          function assertPublishedImageIdentity")[1]
    .split("\n          const tested =")[0].replace(/^ {10}/gm, "");
  assert.equal("function assertPublishedImageIdentity" + embedded, assertPublishedImageIdentity.toString());
  const start = ci.indexOf("      - name: Publish the tested production image");
  assert.ok(start > ci.indexOf("      - name: Enforce container security and package-evidence gates"));
  const publish = ci.slice(ci.indexOf("\n  publish:"), ci.indexOf("  # This job never", start));
  assert.match(publish, /github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(publish, /continue-on-error/);
  const attest = ci.slice(ci.indexOf("\n  attest:"), ci.indexOf("\n  promote:"));
  assert.doesNotMatch(attest, /actions\/checkout|CLOUDFLARE_API_TOKEN|npm ci/);
  assert.match(attest, /Attest published container evidence/);
});

test("deployment verifies signatures before invoking Wrangler and generates only a digest deployment", () => {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-published-deploy-"));
  const directory = mkdtempSync(path.join(tmpdir(), "sbl-published-artifacts-"));
  const evidenceFile = path.join(directory, "evidence.json");
  mkdirSync(path.join(directory, "worker"));
  const bundle = path.join(directory, "worker", "container-worker.js");
  writeFileSync(bundle, "export default {};");
  try {
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "node_modules/wrangler/bin"), { recursive: true });
    symlinkSync(path.resolve("node_modules/typescript"), path.join(root, "node_modules/typescript"));
    // The compiler API deploy-container.mjs parses the config with (TypeScript 7 has none).
    mkdirSync(path.join(root, "node_modules/@typescript"));
    symlinkSync(path.resolve("node_modules/@typescript/typescript6"), path.join(root, "node_modules/@typescript/typescript6"));
    for (const script of ["deploy-container.mjs", "published-container-lib.mjs", "production-ci-lib.mjs", "verify-required-ci-jobs.mjs", "measurement-candidate-build-proof.mjs"]) {
      copyFileSync(path.join("scripts", script), path.join(root, "scripts", script));
    }
    const actualConfig = readFileSync("wrangler.container.jsonc");
    writeFileSync(path.join(root, "wrangler.container.jsonc"), actualConfig);
    writeFileSync(path.join(root, ".gitignore"), "node_modules/\n*.marker\nwrangler.container.generated.*.jsonc\n");
    const fakeGh = path.join(root, "node_modules/gh");
    writeFileSync(fakeGh, `#!/usr/bin/env node\nif(process.env.FAIL_ATTESTATION && process.argv[4].endsWith(process.env.FAIL_ATTESTATION))process.exit(1);
if(process.env.CHANGE_BUNDLE && process.argv[4].endsWith(".js"))require("node:fs").appendFileSync(process.argv[4]," ");
console.log('[{}]');\n`, { mode: 0o755 });
    writeFileSync(path.join(root, "scripts/ensure-gh-attestation-verifier.mjs"), `console.log(${JSON.stringify(fakeGh)});\n`);
    writeFileSync(path.join(root, "node_modules/wrangler/bin/wrangler.js"),
      `const fs=require('node:fs');if(!process.argv.includes('--no-bundle'))process.exit(1);const config=JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('-c')+1]));fs.writeFileSync('deployed.marker',JSON.stringify(config));\n`);
    const git = (...args) => runFixtureGit(root, args).trim();
    git("init", "-q"); git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    const { published } = receipts();
    published.source.commit = git("rev-parse", "HEAD"); published.source.tree = git("rev-parse", "HEAD^{tree}");
    published.artifacts[0].sourceCommit = published.source.commit;
    published.inputs.productionContainerConfig = { path: "wrangler.container.jsonc", bytes: actualConfig.length, sha256: sha256(actualConfig) };
    writeFileSync(evidenceFile, JSON.stringify(published));
    const execute = (failure, change = "") => spawnSync(process.execPath, ["scripts/deploy-container.mjs", "--published-evidence", evidenceFile], {
      cwd: root, encoding: "utf8", env: { ...gitFixtureEnv(), WORKERS_CI_COMMIT_SHA: published.source.commit, FAIL_ATTESTATION: failure, CHANGE_BUNDLE: change, EXPECTED_WORKER_SHA256: workerBundleSha256 }
    });
    const failed = execute(".json");
    assert.notEqual(failed.status, 0);
    assert.ok(!readdirSync(root).includes("deployed.marker"));
    assert.notEqual(execute(".js").status, 0);
    assert.notEqual(execute("", "1").status, 0);
    assert.ok(!readdirSync(root).includes("deployed.marker"));
    writeFileSync(bundle, "export default {};");
    const passed = execute("");
    assert.equal(passed.status, 0, passed.stderr);
    const config = JSON.parse(readFileSync(path.join(root, "deployed.marker")));
    assert.equal(config.main, bundle);
    assert.equal(config.vars.SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT, published.source.commit);
    assert.equal(config.vars.SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256, workerBundleSha256);
    assert.equal(config.containers[0].image, reference);
    assert.equal(config.containers[0].image_vars, undefined);
    assert.equal(config.containers[0].instance_type, "standard-2");
    assert.equal(config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS, "0");
    assert.ok(!readdirSync(root).some((name) => name.startsWith("wrangler.container.generated.")));
  } finally { removeFixtureTree(root); rmSync(directory, { recursive: true, force: true }); }
});

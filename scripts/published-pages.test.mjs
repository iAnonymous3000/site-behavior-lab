import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { annotationText, challengeRequired, correctionSummaries, staticHeaders, watchStaticContext } from "./static-smoke-checks.mjs";
import { gitFixtureEnv, removeFixtureTree, runFixtureGit } from "../lib/git-fixture.ts";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { validatePagesReceipt, verifyPagesArtifact, assertPagesProject,
  assertPagesDeployment, waitForPagesDeployment } from "./published-pages-lib.mjs";
import { buildDeploymentReceipt } from "./static-deployment-provenance.mjs";
import { assertPublicAssets, publishStaticExport } from "./build-github-pages.mjs";
import { STATIC_EXPORT_MAX_BYTES, STATIC_EXPORT_MAX_FILES, STATIC_EXPORT_MAX_FILE_BYTES,
  measureStaticExport, reportPageHtmlSizes, staticExportBoundViolation } from "./static-export-bounds.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Docker deliberately omits the checkout's .git directory. The provenance
// contract needs real Git history, so own that history instead of borrowing it.
const sourceFixture = await mkdtemp(path.join(tmpdir(), "sbl-pages-source-"));
after(() => removeFixtureTree(sourceFixture));
const sourceGit = (...args) => runFixtureGit(sourceFixture, args).trim();
sourceGit("init", "-q");
sourceGit("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
  "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture");
const commit = sourceGit("rev-parse", "HEAD");
const tree = sourceGit("rev-parse", "HEAD^{tree}");
const deployment = buildDeploymentReceipt(commit, { cwd: sourceFixture });
const contents = {
  ".nojekyll": "", "_headers": "/*\n  X-Content-Type-Options: nosniff\n",
  "_next/static/fixture.js": "console.log(1);", "deployment.json": JSON.stringify(deployment),
  "index.html": "<!doctype html><title>Test</title>", "reports/index.json": "{}",
  "scan-report.schema.json": "{}"
};
function receipt() {
  // Independently enumerate expected bytes, without the production walker.
  const files = Object.keys(contents).sort().map((file) => ({
    path: file, bytes: Buffer.byteLength(contents[file]), sha256: digest(contents[file])
  }));
  return { schemaVersion: 1, evidenceKind: "exact-source-and-tested-artifact-manifest",
    source: { repository: "https://github.com/iAnonymous3000/site-behavior-lab", commit, tree },
    artifacts: [{ name: "static-pages", kind: "directory-manifest", path: "out", deployment,
      digestAlgorithm: "sha256", manifestSha256: digest(JSON.stringify(files)),
      fileCount: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0), files }]
  };
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "sbl-pages-artifact-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(contents)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), bytes);
  }
  return directory;
}
function project() {
  return { name: "site-behavior-lab", production_branch: "production", domains: ["sitebehavior.org"],
    source: { config: { production_deployments_enabled: false, preview_deployment_setting: "none" } },
    canonical_deployment: { id: "12345678-1234-1234-1234-123456789abc", environment: "production",
      latest_stage: { status: "success" }, deployment_trigger: { metadata: { commit_hash: commit } } }
  };
}

test("the complete static artifact, including dotfiles, matches independent byte expectations", async (t) => {
  const directory = await fixture(t);
  const artifact = validatePagesReceipt(receipt(), { commit, tree });
  await verifyPagesArtifact(directory, artifact, { commit, cwd: sourceFixture });
});

test("extra, missing, changed and symlinked files cannot accompany a genuine receipt", async (t) => {
  for (const mutate of [
    (dir) => writeFile(path.join(dir, "extra.txt"), "unexpected"),
    (dir) => rm(path.join(dir, ".nojekyll")),
    (dir) => writeFile(path.join(dir, "index.html"), "changed"),
    async (dir) => { await rm(path.join(dir, "index.html")); await symlink("deployment.json", path.join(dir, "index.html")); }
  ]) {
    const directory = await fixture(t);
    await mutate(directory);
    await assert.rejects(verifyPagesArtifact(directory, receipt().artifacts[0], { commit, cwd: sourceFixture }));
  }
});

test("another source, malformed manifest, traversal or executable Pages content is refused", () => {
  for (const mutate of [
    (r) => r.source.commit = "a".repeat(40), (r) => r.source.tree = "b".repeat(40),
    (r) => r.source.repository = "https://github.com/attacker/fork",
    (r) => r.artifacts[0].path = "elsewhere", (r) => r.artifacts[0].fileCount++,
    (r) => r.artifacts[0].bytes++, (r) => r.artifacts[0].manifestSha256 = "f".repeat(64),
    (r) => r.artifacts[0].deployment = { deployment: "c".repeat(40) },
    ...["../outside", "/absolute", "a//b", "a/./b", "_worker.js", "functions/handler.js"].map((name) => (r) => {
      r.artifacts[0].files[0].path = name;
      r.artifacts[0].files.sort((a,b) => a.path < b.path ? -1 : 1);
      r.artifacts[0].manifestSha256 = digest(JSON.stringify(r.artifacts[0].files));
    })
  ]) {
    const r = receipt(); mutate(r);
    assert.throws(() => validatePagesReceipt(r, { commit, tree }));
  }
});

test("each export bound accepts its own value and refuses one more", () => {
  const within = { fileCount: 10, bytes: 1_000, largestFileBytes: 500 };
  assert.equal(staticExportBoundViolation(within), null);
  for (const [field, limit, sentence] of [
    ["fileCount", STATIC_EXPORT_MAX_FILES, /files; the host accepts/],
    ["largestFileBytes", STATIC_EXPORT_MAX_FILE_BYTES, /largest file is/],
    ["bytes", STATIC_EXPORT_MAX_BYTES, /MiB; ceiling is/]
  ]) {
    assert.equal(staticExportBoundViolation({ ...within, [field]: limit }), null, `${field} at its limit`);
    assert.match(staticExportBoundViolation({ ...within, [field]: limit + 1 }), sentence, `${field} past its limit`);
    for (const bad of [undefined, null, -1, 1.5, Number.NaN, "10"]) {
      assert.match(staticExportBoundViolation({ ...within, [field]: bad }), /is not a count/, `${field} as ${String(bad)}`);
    }
  }
  assert.match(staticExportBoundViolation({ ...within, fileCount: 0 }), /is empty/);
  assert.match(staticExportBoundViolation({ ...within, bytes: 0 }), /is empty/);
  // The host's limits are the host's: a change to either number is a claim
  // about Cloudflare Pages and has to be read from its page, not from a build.
  assert.equal(STATIC_EXPORT_MAX_FILES, 20_000);
  assert.equal(STATIC_EXPORT_MAX_FILE_BYTES, 25 * 1024 * 1024);
});

test("the export measure counts every file, dotfiles and nested ones, and names the largest", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "sbl-export-measure-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "reports/deep"), { recursive: true });
  await mkdir(path.join(directory, "empty"));
  await writeFile(path.join(directory, ".nojekyll"), "");
  await writeFile(path.join(directory, "index.html"), "x".repeat(7));
  await writeFile(path.join(directory, "reports/a.json"), "x".repeat(11));
  await writeFile(path.join(directory, "reports/deep/b.png"), "x".repeat(40));
  await symlink(path.join(directory, "reports/deep/b.png"), path.join(directory, "linked.png"));
  assert.deepEqual(await measureStaticExport(directory), {
    fileCount: 5, bytes: 98, largestFileBytes: 40, largestFile: "linked.png",
    entries: [
      { name: "reports", fileCount: 2, bytes: 51 },
      { name: "linked.png", fileCount: 1, bytes: 40 },
      { name: "index.html", fileCount: 1, bytes: 7 },
      { name: ".nojekyll", fileCount: 1, bytes: 0 },
      { name: "empty", fileCount: 0, bytes: 0 }
    ]
  });
  await symlink("reports", path.join(directory, "linked-reports"));
  await assert.rejects(measureStaticExport(directory), /directory symlink: linked-reports/);
});

test("every report page is sized, largest first, and a missing page is not read as a small one", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "sbl-report-pages-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [id, bytes] of [["a", 5], ["b", 900], ["c", 30], ["d", null]]) {
    await mkdir(path.join(directory, "reports", id), { recursive: true });
    if (bytes !== null) await writeFile(path.join(directory, "reports", id, "index.html"), "x".repeat(bytes));
    await writeFile(path.join(directory, "reports", id, "index.txt"), "x".repeat(5_000));
  }
  await writeFile(path.join(directory, "reports/index.json"), "x".repeat(9_000));
  await writeFile(path.join(directory, "reports/a.json"), "x".repeat(9_000));
  assert.deepEqual(await reportPageHtmlSizes(directory), [
    { id: "d", bytes: null }, { id: "b", bytes: 900 }, { id: "c", bytes: 30 }, { id: "a", bytes: 5 }
  ]);
});

test("a receipt that agrees with itself is still refused past each export bound", () => {
  // Every receipt here is well formed: its sums agree and its digest matches
  // its file list. Only the bound can refuse it, so a bound that stopped being
  // read would let all three through.
  const reseal = (r) => {
    const a = r.artifacts[0];
    a.files.sort((x, y) => x.path < y.path ? -1 : 1);
    a.fileCount = a.files.length;
    a.bytes = a.files.reduce((sum, f) => sum + f.bytes, 0);
    a.manifestSha256 = digest(JSON.stringify(a.files));
    return r;
  };
  const padded = (count, bytes) => {
    const r = receipt();
    for (let index = 0; index < count; index++) {
      r.artifacts[0].files.push({ path: `pad/${String(index).padStart(6, "0")}`, bytes, sha256: digest("") });
    }
    return reseal(r);
  };
  const base = receipt().artifacts[0];
  const atFileLimit = padded(STATIC_EXPORT_MAX_FILES - base.fileCount, 1);
  assert.equal(atFileLimit.artifacts[0].fileCount, STATIC_EXPORT_MAX_FILES);
  validatePagesReceipt(atFileLimit, { commit, tree });
  assert.throws(() => validatePagesReceipt(padded(STATIC_EXPORT_MAX_FILES - base.fileCount + 1, 1), { commit, tree }),
    /files; the host accepts/);

  validatePagesReceipt(padded(1, STATIC_EXPORT_MAX_FILE_BYTES), { commit, tree });
  assert.throws(() => validatePagesReceipt(padded(1, STATIC_EXPORT_MAX_FILE_BYTES + 1), { commit, tree }),
    /largest file is/);

  // Total bytes, with every file inside the one-file limit.
  const whole = Math.floor((STATIC_EXPORT_MAX_BYTES - base.bytes) / STATIC_EXPORT_MAX_FILE_BYTES);
  const rest = STATIC_EXPORT_MAX_BYTES - base.bytes - whole * STATIC_EXPORT_MAX_FILE_BYTES;
  const atByteLimit = (extra) => {
    const r = padded(whole, STATIC_EXPORT_MAX_FILE_BYTES);
    r.artifacts[0].files.push({ path: "pad/rest", bytes: rest + extra, sha256: digest("") });
    return reseal(r);
  };
  assert.equal(atByteLimit(0).artifacts[0].bytes, STATIC_EXPORT_MAX_BYTES);
  validatePagesReceipt(atByteLimit(0), { commit, tree });
  assert.throws(() => validatePagesReceipt(atByteLimit(1), { commit, tree }), /MiB; ceiling is/);
});

test("the provider must identify the right project, source and production branch with one writer", () => {
  assert.equal(assertPagesDeployment(project(), commit), project().canonical_deployment.id);
  for (const mutate of [
    (p) => p.name = "another-project", (p) => p.production_branch = "main", (p) => p.domains = [],
    (p) => p.source.config.production_deployments_enabled = true,
    (p) => p.source.config.preview_deployment_setting = "all"
  ]) { const p = project(); mutate(p); assert.throws(() => assertPagesProject(p)); }
  for (const mutate of [
    (p) => p.canonical_deployment.environment = "preview",
    (p) => p.canonical_deployment.latest_stage.status = "active",
    (p) => p.canonical_deployment.deployment_trigger.metadata.commit_hash = "d".repeat(40)
  ]) { const p = project(); mutate(p); assert.throws(() => assertPagesDeployment(p, commit)); }
});

test("rollout requires provider and all sampled live bytes to match during one attempt", async () => {
  let reads = 0;
  const result = await waitForPagesDeployment({ artifact: receipt().artifacts[0], commit, timeoutMs: 1000, pollMs: 1,
    project: async () => { const p = project(); if (++reads === 1) p.canonical_deployment.latest_stage.status = "active"; return p; },
    readLiveFile: async (file) => Buffer.from(contents[file.path]), onPending: () => {}
  });
  assert.equal(reads, 2);
  assert.equal(result.verifiedLivePaths.length, 4);
  assert.equal(result.deploymentId, project().canonical_deployment.id);
});

test("wrong bytes, stale provider state and late responses never produce a success receipt", async () => {
  const pending = [];
  for (const overrides of [
    {
      readLiveFile: async file => {
        const bytes = Buffer.from(contents[file.path]);
        bytes[0] ^= 1;
        return bytes;
      },
      onPending: message => pending.push(message)
    },
    { project: async () => { const p = project(); p.canonical_deployment.latest_stage.status = "active"; return p; } },
    { project: async () => { await delay(50); return project(); } }
  ]) {
    await assert.rejects(waitForPagesDeployment({ artifact: receipt().artifacts[0], commit, timeoutMs: 20, pollMs: 1,
      project: async () => project(), readLiveFile: async (file) => Buffer.from(contents[file.path]),
      onPending: () => {}, ...overrides
    }));
  }
  assert.match(pending[0] ?? "", /deployment\.json differs from the tested file/);
});

test("the deployment CLI refuses failed signatures and substituted artifacts before any provider request", async (t) => {
  const { copyFile, chmod } = await import("node:fs/promises");
  const { spawnSync } = await import("node:child_process");
  const root = await mkdtemp(path.join(tmpdir(), "sbl-pages-cli-"));
  t.after(() => removeFixtureTree(root));
  await mkdir(path.join(root, "scripts"));
  await mkdir(path.join(root, ".github"));
  await mkdir(path.join(root, "lib"));
  await copyFile("lib/strict-json.ts", path.join(root, "lib/strict-json.ts"));
  await mkdir(path.join(root, "ignored"));
  for (const file of ["deploy-pages.mjs", "production-ci-lib.mjs", "verify-required-ci-jobs.mjs",
    "published-pages-lib.mjs", "published-container-lib.mjs", "release-evidence.mjs", "release-versions.mjs",
    "static-deployment-provenance.mjs", "http-response.mjs", "static-export-bounds.mjs"]) {
    await copyFile(path.join("scripts", file), path.join(root, "scripts", file));
  }
  await copyFile(".github/required-ci-jobs.json", path.join(root, ".github/required-ci-jobs.json"));
  await writeFile(path.join(root, ".gitignore"), "ignored/\n");
  const fakeGh = path.join(root, "ignored/gh");
  await writeFile(path.join(root, "scripts/ensure-gh-attestation-verifier.mjs"), `console.log(${JSON.stringify(fakeGh)});\n`);
  await writeFile(fakeGh, `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2), base=process.env.FIXTURE_ROOT;
fs.appendFileSync(path.join(base,'ignored/calls'), JSON.stringify(args)+'\\n');
if(args[0]==='attestation') { if(process.env.FAIL_SIGNATURE==='1')process.exit(1); console.log('[{}]'); }
else if(args[0]==='api') {
 const endpoint=args.at(-1),commit=process.env.GITHUB_SHA;
 if(endpoint.includes('/git/ref/')) console.log(JSON.stringify({object:{sha:process.env.GATE==='superseded'?'f'.repeat(40):commit}}));
 else if(endpoint.includes('/attempts/')) {
   const jobs=JSON.parse(fs.readFileSync(path.join(base,'.github/required-ci-jobs.json'))).jobs.map(name=>({name,conclusion:'success'}));
   if(process.env.GATE==='failed') jobs[0].conclusion='failure';
   const extra=process.env.DUPLICATE_GATE==='1'?[{name:'Docker Runtime and Public R2 Smoke',conclusion:null}]:[];
   console.log(JSON.stringify([{jobs},{jobs:extra}]));
 }
 else console.log(JSON.stringify({workflow_runs:[{id:123,run_attempt:1,repository:{full_name:process.env.GITHUB_REPOSITORY},head_repository:{full_name:process.env.GITHUB_REPOSITORY},head_sha:process.env.GATE==='other-head'?'f'.repeat(40):commit,head_branch:'main',path:'.github/workflows/ci.yml',event:'push'}]}));
} else if(args[0]==='run' && args[1]==='download') {
 const dir=args[args.indexOf('--dir')+1],name=args[args.indexOf('--name')+1];fs.mkdirSync(dir,{recursive:true});
 if(name.startsWith('exact-sha-'))fs.copyFileSync(path.join(base,'ignored/receipt.json'),path.join(dir,'site-behavior-lab-static-release-evidence.json'));
 else if(process.env.MISSING_EXPORT==='1')process.exit(1);
 else {fs.cpSync(path.join(base,'ignored/out'),dir,{recursive:true});if(process.env.SUBSTITUTE==='1')fs.writeFileSync(path.join(dir,'index.html'),'substituted');}
} else process.exit(2);
`);
  await chmod(fakeGh, 0o755);
  await writeFile(path.join(root, "ignored/no-provider.cjs"), "global.fetch=async()=>{throw new Error('PROVIDER_BOUNDARY_REACHED')};\n");
  const git = (...args) => runFixtureGit(root, args).trim();
  git("init", "-q"); git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  const localCommit = git("rev-parse", "HEAD"), localTree = git("rev-parse", "HEAD^{tree}");
  const localContents = { ...contents, "deployment.json": JSON.stringify(buildDeploymentReceipt(localCommit, { cwd: root })) };
  for (const [file, bytes] of Object.entries(localContents)) {
    await mkdir(path.dirname(path.join(root, "ignored/out", file)), { recursive: true });
    await writeFile(path.join(root, "ignored/out", file), bytes);
  }
  const r = receipt(); r.source.commit = localCommit; r.source.tree = localTree;
  const a = r.artifacts[0]; a.deployment = JSON.parse(localContents["deployment.json"]);
  a.files = Object.keys(localContents).sort().map(file => ({path:file,bytes:Buffer.byteLength(localContents[file]),sha256:digest(localContents[file])}));
  a.bytes = a.files.reduce((sum,f)=>sum+f.bytes,0); a.manifestSha256=digest(JSON.stringify(a.files));
  await writeFile(path.join(root, "ignored/receipt.json"), JSON.stringify(r));
  for (const mode of ["other-head", "failed", "superseded", "duplicate", "signature", "missing", "bytes", "valid"]) {
    await writeFile(path.join(root, "ignored/calls"), "");
    const result = spawnSync(process.execPath, ["scripts/deploy-pages.mjs"], { cwd: root, encoding: "utf8", env: {
      ...gitFixtureEnv(), PATH: `${path.join(root,"ignored")}${path.delimiter}${process.env.PATH}`,
      NODE_OPTIONS: `--require=${path.join(root,"ignored/no-provider.cjs")}`,
      FIXTURE_ROOT:root, GITHUB_REPOSITORY:"iAnonymous3000/site-behavior-lab", GITHUB_REF:"refs/heads/production",
      GITHUB_EVENT_NAME:"push", GITHUB_SHA:localCommit, RUNNER_TEMP:path.join(root,"ignored"),
      GITHUB_OUTPUT:path.join(root,"ignored/output"), CLOUDFLARE_API_TOKEN:"fixture-only",
      GATE:mode, DUPLICATE_GATE:mode==="duplicate"?"1":"",
      MISSING_EXPORT:mode==="missing"?"1":"",
      FAIL_SIGNATURE:mode==="signature"?"1":"", SUBSTITUTE:mode==="bytes"?"1":"",
      SITE_BEHAVIOR_LAB_BUILD_COMMIT:"", CF_PAGES_COMMIT_SHA:""
    }});
    if (mode === "superseded") {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Skipping superseded production deployment/);
    } else assert.notEqual(result.status, 0);
    const calls=await readFile(path.join(root,"ignored/calls"),"utf8");
    if (["other-head", "failed", "superseded"].includes(mode)) {
      assert.doesNotMatch(calls, /attestation|download/);
      assert.doesNotMatch(result.stderr, /PROVIDER_BOUNDARY_REACHED/);
      if (mode !== "superseded") assert.match(result.stderr, /No main CI run has passed every required gate/);
      if (mode === "failed") assert.match(result.stderr, /run 123 attempt 1: .*failure/);
      if (mode === "other-head") assert.doesNotMatch(calls, /attempts/);
      continue;
    }
    if (mode === "duplicate") {
      assert.match(result.stderr, /run 123 attempt 1: Docker Runtime and Public R2 Smoke: expected exactly one job, found 2/);
      assert.doesNotMatch(calls, /attestation|download/);
      continue;
    }
    assert.match(calls,/attestation/, result.stderr);
    if(mode==="signature") assert.doesNotMatch(calls,/"--name","tested-pages-/);
    if(mode==="valid") assert.match(result.stderr,/PROVIDER_BOUNDARY_REACHED/);
    else assert.doesNotMatch(result.stderr,/PROVIDER_BOUNDARY_REACHED/);
    if(mode==="bytes") assert.match(result.stderr,/AssertionError/);
    if(mode==="missing") assert.match(result.stderr,/CI run 123.*one-day export.*full main CI/);
  }
});

for (const keep of [false, true]) {
  test(`export retains all output paths and verifies public bytes (keep workdir: ${keep})`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "sbl-pages-export-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, "work");
    const out = path.join(root, "out");
    const assets = path.join(root, "public");
    for (const base of [source, assets]) {
      await mkdir(path.join(base, "build/dist/coverage"), { recursive: true });
      await mkdir(path.join(base, "reports"));
      await writeFile(path.join(base, "build/dist/coverage/index.json"), "unchanged");
      await writeFile(path.join(base, "reports/index.json"), base === source ? "new" : "old");
      await writeFile(path.join(base, "corpus-stats.json"), base === source ? "new" : "old");
    }
    await writeFile(path.join(source, "dist.html"), "generated");
    await publishStaticExport(source, out, keep);
    if (keep) assert.equal(await readFile(path.join(source, "dist.html"), "utf8"), "generated");
    else await assert.rejects(readFile(path.join(source, "dist.html")), { code: "ENOENT" });
    assert.equal(await readFile(path.join(out, ".nojekyll"), "utf8"), "");
    assert.equal(await readFile(path.join(out, "dist.html"), "utf8"), "generated");
    await assertPublicAssets(assets, out);
    const asset = path.join(out, "build/dist/coverage/index.json");
    await writeFile(asset, "changed!!");
    await assert.rejects(assertPublicAssets(assets, out), /Public asset changed/);
    await rm(asset);
    await assert.rejects(assertPublicAssets(assets, out), { code: "ENOENT" });
    await writeFile(asset, "unchanged");
    await rm(path.join(out, "reports/index.json"));
    await assert.rejects(assertPublicAssets(assets, out), { code: "ENOENT" });
  });
}

test("the production scanner needs a challenge even if its build key disappeared", () => {
  assert.equal(challengeRequired("https://scan.sitebehavior.org/", ""), true);
  assert.equal(challengeRequired("https://scanner.example", ""), false);
  assert.equal(challengeRequired("https://scanner.example", "configured"), true);
  assert.equal(challengeRequired("", "configured"), false);
  assert.equal(annotationText("bad%0A\r\n::error"), "bad%250A%0D%0A::error");
});

test("the loopback server uses the exported global policy and only substitutes the scanner origin", async () => {
  const source = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
  const headers = staticHeaders(source, "https://scanner.example:8443/api");
  assert.equal(headers["strict-transport-security"], undefined);
  assert.equal(headers["cache-control"], undefined);
  assert.equal(headers["referrer-policy"], "no-referrer");
  const csp = headers["content-security-policy"];
  assert.match(csp, /connect-src 'self' https:\/\/scanner\.example:8443;/);
  assert.match(csp, /script-src [^;]*https:\/\/challenges\.cloudflare\.com(?:[ ;]|$)/);
  assert.match(csp, /frame-src [^;]*https:\/\/challenges\.cloudflare\.com(?:[ ;]|$)/);
  assert.equal(csp, staticHeaders(source, "")["content-security-policy"].replaceAll("https://scan.sitebehavior.org", "https://scanner.example:8443"));
  assert.throws(() => staticHeaders("/other\n  Content-Security-Policy: default-src 'self'"), /Missing global/);
});

test("browser failures are counted without publishing page text or private URLs", async () => {
  const ctx = new EventEmitter();
  let blocked;
  ctx.exposeBinding = async (_, fn) => { blocked = fn; };
  ctx.addInitScript = async () => {};
  const check = await watchStaticContext(ctx, "http://localhost:8080/base");
  const response = (status, origin) => ctx.emit("response", {
    status: () => status, url: () => origin + "/private?private",
    request: () => ({ resourceType: () => "script" })
  });
  response(200, "http://localhost:8080");
  response(404, "http://localhost:8081");
  check();
  response(404, "http://localhost:8080");
  ctx.emit("weberror", new Error("private"));
  blocked(null, "script-src");
  assert.throws(check, error => {
    assert.match(error.message, /HTTP 404 for script.*uncaught browser error.*blocked by script-src/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});

test("a correction on another CSV row cannot cover a missing correction", () => {
  const csv = 'id,note,correction_summary\r\na,"quoted, ""line""\r\nb,x,event-2",event-1\r\nb,,\r\n';
  const rows = correctionSummaries(csv);
  assert.equal(rows.get("a"), "event-1");
  assert.equal(rows.get("b"), "");
  assert.throws(() => correctionSummaries(csv + "b,,event-2\n"), /duplicate/);
  assert.throws(() => correctionSummaries(csv + 'c,"x'), /Incomplete/);
});

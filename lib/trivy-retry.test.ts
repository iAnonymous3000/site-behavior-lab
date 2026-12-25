import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const script = import(path.resolve("scripts/trivy-retry.mjs"));
const now = Date.parse("2026-12-17T14:00:00Z");
const key = "org.opencontainers.image.created";

function fixture() {
  const repository = { full_name: "iAnonymous3000/site-behavior-lab" };
  const env = { GITHUB_REPOSITORY: repository.full_name, GITHUB_REF: "refs/heads/main", GITHUB_SHA: "a".repeat(40) };
  const run = {
    id: 123, run_attempt: 2, repository, head_repository: repository, head_sha: env.GITHUB_SHA,
    head_branch: "main", path: ".github/workflows/ci.yml", event: "push", status: "completed",
    conclusion: "failure", created_at: "2026-12-17T08:00:00Z"
  };
  const proof = { name: "Confirm Ubuntu fix pending fresh Trivy data", status: "completed", conclusion: "success" };
  const docker = {
    run_id: run.id, run_attempt: 2, head_sha: run.head_sha, name: "Docker Runtime and Public R2 Smoke",
    status: "completed", conclusion: "failure", completed_at: "2026-12-17T12:00:00Z", steps: [proof]
  };
  const other = { ...docker, name: "Supply-chain Security", conclusion: "success", steps: [] };
  const jobs = { total_count: 7, jobs: [
    docker, other, { ...other, name: "Typecheck, Unit Tests, Build" }, { ...other, name: "Chromium Smoke Test" },
    { ...other, name: "Attest exact-SHA evidence manifests", conclusion: "skipped" },
    { ...other, name: "Advance production to the tested SHA", conclusion: "skipped" },
    { ...other, name: "Publish tested scanner image", conclusion: "skipped" }
  ] };
  const layer = {
    mediaType: "application/vnd.aquasec.trivy.db.layer.v1.tar+gzip", digest: "sha256:" + "b".repeat(64),
    size: 155583908, annotations: { "org.opencontainers.image.title": "db.tar.gz" }
  };
  const manifest = {
    schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
    artifactType: "application/vnd.aquasec.trivy.config.v1+json", layers: [layer],
    annotations: { [key]: "2026-12-17T13:38:27Z" }
  };
  const get = (endpoint: string) => {
    if (endpoint === "workflows/ci.yml/runs?event=push&branch=main&per_page=1") return { workflow_runs: [run] };
    assert.equal(endpoint, "runs/123/jobs?filter=latest&per_page=100");
    return jobs;
  };
  const request = async (url: string, options: RequestInit) => {
    assert.equal(url, "https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    assert.deepEqual(Object.keys(options.headers ?? {}), ["Accept"]);
    return Response.json(manifest);
  };
  return { env, run, docker, proof, other, jobs, manifest, layer, get, request };
}

test("only the first two attempts can receive a retry after a fresh DB publication", async () => {
  const { selectRetry } = await script;
  for (const attempt of [1, 2]) {
    const f = fixture();
    f.run.run_attempt = attempt;
    for (const job of f.jobs.jobs) job.run_attempt = attempt;
    assert.deepEqual(await selectRetry(f.env, f.get, f.request, now), { run_id: 123, attempt });
  }
});

type Change = (f: ReturnType<typeof fixture>) => void;

test("wrong revision, stale proof, incomplete or unrelated failures stop before the mirror", async () => {
  const { selectRetry } = await script;
  const changes: Change[] = [
    f => { f.env.GITHUB_REPOSITORY = "fork/repo"; },
    f => { f.env.GITHUB_REF = "refs/heads/feature"; },
    f => { f.run.head_repository = { full_name: "fork/repo" }; },
    f => { f.run.head_sha = "b".repeat(40); },
    f => { f.run.event = "workflow_dispatch"; },
    f => { f.run.id = f.docker.run_id = -1; },
    f => { f.run.run_attempt = f.docker.run_attempt = 3; },
    f => { f.run.status = "in_progress"; },
    f => { f.run.conclusion = "success"; },
    f => { f.run.created_at = "2026-12-16T18:00:00Z"; },
    f => { f.jobs.total_count++; },
    f => { f.jobs.jobs[4].name = "Unrelated check"; },
    f => { f.jobs.jobs[6].conclusion = "failure"; },
    f => { f.jobs.jobs[3].name = "Missing Chromium check"; },
    f => { f.other.run_attempt = 1; },
    f => { f.other.conclusion = "skipped"; },
    f => { f.other.conclusion = "failure"; },
    f => { f.other.conclusion = "cancelled"; },
    f => { f.docker.head_sha = "b".repeat(40); },
    f => { f.docker.run_attempt = 1; },
    f => { f.docker.completed_at = "2026-12-17T07:59:59Z"; },
    f => { f.proof.name += " (mock)"; },
    f => { f.proof.conclusion = "skipped"; },
    f => { f.docker.steps.push(f.proof); },
    f => { f.docker.steps.length = 0; }
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    assert.equal(await selectRetry(f.env, f.get, assert.fail, now), null, String(change));
  }
});

test("the mirror must identify one Trivy DB layer created after failure and no later than now", async () => {
  const { selectRetry } = await script;
  const changes: Change[] = [
    f => { f.manifest.annotations[key] = f.docker.completed_at; },
    f => { f.manifest.annotations[key] = "2026-12-17T14:00:01Z"; },
    f => { f.manifest.annotations[key] = "invalid"; },
    f => { f.manifest.layers.push(f.layer); },
    f => { f.layer.digest = "sha256:bad"; },
    f => { f.layer.mediaType = "other"; },
    f => { f.layer.size = 0; }
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    assert.equal(await selectRetry(f.env, f.get, f.request, now), null, String(change));
  }
  const f = fixture();
  for (const response of [new Response(null, { status: 503 }), new Response(" ".repeat(65537))]) {
    assert.equal(await selectRetry(f.env, f.get, async () => response, now), null);
  }
});

test("the real Docker downstream jobs can all be skipped on the eligible failure", async () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const names = ci.split(/^  [\w-]+:\n/gm).slice(1)
    .filter(job => /^      - docker$/m.test(job) && !/^    if:.*always\(\)/m.test(job))
    .map(job => job.match(/^    name: (.*)$/m)?.[1]).sort();
  const f = fixture();
  assert.deepEqual(names, f.jobs.jobs.filter(j => j.conclusion === "skipped").map(j => j.name).sort());
  assert.deepEqual(await (await script).selectRetry(f.env, f.get, f.request, now), { run_id: 123, attempt: 2 });
});

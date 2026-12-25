// Read-only scheduling decision. A new DB publication warrants another scan,
// never a change to a failed scan's verdict or any promotion gate.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { REPOSITORY, validMainRun } from "./production-ci-lib.mjs";
import { requiredCiJobs, unmetRequiredJobs } from "./verify-required-ci-jobs.mjs";

const dockerJob = "Docker Runtime and Public R2 Smoke";
const attest = "Attest exact-SHA evidence manifests";
const downstream = ["Publish tested scanner image", attest, "Advance production to the tested SHA"];
const proof = "Confirm Ubuntu fix pending fresh Trivy data";
const manifestType = "application/vnd.oci.image.manifest.v1+json";
const mirror = "https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2";

function api(path) {
  if (!process.env.GH_TOKEN) throw new Error("Missing workflow token");
  return JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", "--method", "GET",
    "repos/" + REPOSITORY + "/actions/" + path], {
    encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"]
  }));
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value.slice(0, -1) + ".000Z" ? time : NaN;
}

async function publishedAt(request) {
  const response = await request(mirror, {
    headers: { Accept: manifestType + ", application/vnd.docker.distribution.manifest.v2+json" },
    redirect: "error", signal: AbortSignal.timeout(10_000)
  });
  if (response.status !== 200) return NaN;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 64 * 1024) return NaN;
    chunks.push(chunk);
  }
  const manifest = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const layer = manifest.layers?.[0];
  if (manifest.schemaVersion !== 2 || manifest.mediaType !== manifestType ||
      manifest.artifactType !== "application/vnd.aquasec.trivy.config.v1+json" ||
      !Array.isArray(manifest.layers) || manifest.layers.length !== 1 ||
      layer?.mediaType !== "application/vnd.aquasec.trivy.db.layer.v1.tar+gzip" ||
      layer.annotations?.["org.opencontainers.image.title"] !== "db.tar.gz" ||
      !Number.isSafeInteger(layer.size) || layer.size <= 0 ||
      typeof layer.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(layer.digest)) return NaN;
  return timestamp(manifest.annotations?.["org.opencontainers.image.created"]);
}

export async function selectRetry(env, get = api, request = fetch, now = Date.now()) {
  const sha = env.GITHUB_SHA;
  if (env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_REF !== "refs/heads/main" ||
      typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)) return null;

  // Never search past a newer push for an older eligible failure.
  const runs = get("workflows/ci.yml/runs?event=push&branch=main&per_page=1").workflow_runs;
  const run = runs?.[0];
  if (!Array.isArray(runs) || runs.length !== 1 || !validMainRun(run, sha) ||
      run.event !== "push" || run.status !== "completed" || run.conclusion !== "failure" ||
      ![1, 2].includes(run.run_attempt)) return null;
  const created = timestamp(run.created_at);
  if (!(created <= now && now - created < 20 * 60 * 60 * 1000)) return null;

  // Require a complete attempt. Only downstream gates can have been skipped.
  const { jobs, total_count } = get("runs/" + run.id + "/jobs?filter=latest&per_page=100");
  const required = requiredCiJobs().filter(name => name !== dockerJob && name !== attest);
  if (!Array.isArray(jobs) || jobs.length !== total_count ||
      unmetRequiredJobs({ jobs }, required).length ||
      !jobs.every(job => job.run_id === run.id && job.head_sha === sha && job.status === "completed" &&
        job.run_attempt === run.run_attempt &&
        (job.name === dockerJob ? job.conclusion === "failure" :
          job.conclusion === "success" || (downstream.includes(job.name) && job.conclusion === "skipped")))) return null;
  const docker = jobs.filter(job => job.name === dockerJob);
  if (docker.length !== 1 || !Array.isArray(docker[0].steps)) return null;
  const steps = docker[0].steps.filter(step => step.name === proof);
  if (steps.length !== 1 || steps[0].status !== "completed" || steps[0].conclusion !== "success") return null;
  const completed = timestamp(docker[0].completed_at);
  if (!(created <= completed && completed < now)) return null;
  const published = await publishedAt(request);
  return completed < published && published <= now ? { run_id: run.id, attempt: run.run_attempt } : null;
}

if (import.meta.main) selectRetry(process.env).then(candidate => {
  if (candidate) appendFileSync(process.env.GITHUB_OUTPUT, "run_id=" + candidate.run_id + "\nattempt=" + candidate.attempt + "\n");
}).catch(() => {
  console.error("Unable to verify the CI failure and Trivy publication. No retry requested.");
  process.exitCode = 1;
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const { coverageSteps, measureCoverage } = require(path.resolve("scripts/production-health-coverage.mjs"));
const listing = "/actions/workflows/production-health.yml/runs?per_page=24";
const repo = { full_name: "iAnonymous3000/site-behavior-lab" };
const now = Date.parse("2026-12-17T20:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString().replace(".000Z", "Z");
const titles = {
  schedule: "deep-hourly-v1", shallow: "shallow-quarter-hour-v1",
  backup: "backup-deep-v1", posture: "backup-posture-v1",
  deployment: "manual-or-dispatch-v1", manual: "manual-or-dispatch-v1"
};

function attempt(id: number, age: number, lane: keyof typeof titles = "schedule") {
  const run = {
    id, run_attempt: 2, created_at: ago(age), run_started_at: ago(age), status: "completed", conclusion: "success",
    repository: repo, head_repository: repo, path: ".github/workflows/production-health.yml",
    head_branch: lane === "deployment" ? "production" : "main", head_sha: "a".repeat(40),
    event: lane === "schedule" || lane === "shallow" ? "schedule" : "workflow_dispatch",
    display_title: "production-health/" + titles[lane],
    actor: { login: lane === "deployment" ? "github-actions[bot]" : "iAnonymous3000" }
  };
  const steps = Object.entries<string>(coverageSteps).map(([key, name]) => {
    const skipped = (key === "marker" && lane !== "schedule") ||
      (["posture", "shallow"].includes(lane) && ["synthetic", "canary"].includes(key));
    return { name, status: "completed", conclusion: skipped ? "skipped" : "success",
      started_at: skipped ? null : ago(age), completed_at: skipped ? null : ago(age - 1) };
  });
  const job = {
    id: id + 100, run_id: id, run_attempt: 2, head_sha: run.head_sha, name: "Verify scanner health and posture",
    status: "completed", conclusion: "success", started_at: ago(age), completed_at: ago(age - 1), steps
  };
  const step = (key: string) => steps.find(item => item.name === coverageSteps[key])!;
  return { run, job, step };
}
type Attempt = ReturnType<typeof attempt>;

function fixture(items: Attempt[], total = items.length) {
  const reads: string[] = [];
  const measure = () => measureCoverage({ now, read: async (url: string) => {
    reads.push(url);
    if (url === listing) return { total_count: total, workflow_runs: items.map(a => a.run) };
    const sample = items.find(a => url === `/actions/runs/${a.run.id}/attempts/2/jobs?per_page=5`);
    if (!sample) throw new Error("Unexpected Jobs query");
    return { total_count: 1, jobs: [sample.job] };
  } });
  return { measure, reads };
}

test("the coverage checks name existing workflow steps exactly once", () => {
  const workflow = readFileSync(".github/workflows/production-health.yml", "utf8");
  const names = workflow.split("\n").map(line => line.trim().slice("- name: ".length));
  for (const name of Object.values(coverageSteps)) assert.equal(names.filter(n => n === name).length, 1);
});

test("only verified probes count, with scheduled, backup, manual and deployment work kept distinct", async () => {
  for (const source of ["schedule", "backup", "manual", "deployment"] as const) {
    const a = attempt(8, 15, source);
    const f = fixture([attempt(1, 35), a]);
    const sample = { runId: 8, attempt: 2, source, completedAt: new Date(ago(14)).toISOString() };
    assert.deepEqual(await f.measure(), { active: false, recent: true, recentDeepRequest: true, deepRecent: true, posture: sample, deep: sample });
    assert.deepEqual(f.reads, [listing, "/actions/runs/8/attempts/2/jobs?per_page=5"]);
  }
});

test("a deferred deployment cannot refresh coverage or reset the deep cooldown", async () => {
  const deploy = attempt(3, 4, "deployment");
  for (const step of deploy.job.steps) {
    if (step.name !== coverageSteps.rollout) step.conclusion = "skipped";
  }
  const result = await fixture([deploy, attempt(1, 70), attempt(2, 25, "posture")]).measure();
  assert.equal(result.recent, true);
  assert.equal(result.deepRecent, false);
  assert.equal(result.posture.runId, 2);
  assert.equal(result.deep.runId, 1);
  const only = await fixture([deploy]).measure();
  assert.deepEqual([only.posture, only.deep], [null, null]);
});

test("a visit interrupted by promotion cools down without certifying the deep lane", async () => {
  const recent = attempt(5, 4);
  const name = "Exercise the scanner and verify the saved JSON, HTML and PDF";
  assert.ok(readFileSync(".github/workflows/production-health.yml", "utf8").includes("- name: " + name + "\n"));
  recent.job.steps.push({ ...recent.step("synthetic"), name });
  recent.step("synthetic").conclusion = recent.step("canary").conclusion = "skipped";
  const result = await fixture([recent, attempt(1, 70)]).measure();
  assert.equal(result.deepRecent, true);
  assert.equal(result.deep.runId, 1);
});

test("a failed probe cools down without hiding earlier evidence, skipped probes do not", async () => {
  const failed = attempt(3, 20, "backup");
  failed.run.conclusion = failed.job.conclusion = failed.step("synthetic").conclusion = "failure";
  failed.step("canary").conclusion = "skipped";
  const skipped = attempt(4, 20, "manual");
  skipped.step("synthetic").conclusion = skipped.step("canary").conclusion = "skipped";
  const result = await fixture([failed, skipped, attempt(1, 75)]).measure();
  assert.equal(result.recent, false);
  assert.equal(result.deepRecent, true);
  assert.equal(result.posture.runId, 4);
  assert.equal(result.deep.runId, 1);
  assert.equal((await fixture([skipped]).measure()).deepRecent, false);
  skipped.step("synthetic").conclusion = "success";
  const partial = await fixture([skipped]).measure();
  assert.equal(partial.deepRecent, true);
  assert.equal(partial.deep, null);
});

test("pending runs and recent retries inhibit dispatch without reviving stale evidence", async () => {
  for (const status of ["queued", "in_progress", "pending", "requested", "waiting"]) {
    const a = attempt(1, 7);
    Object.assign(a.run, { status, conclusion: null });
    const f = fixture([a]);
    const report = await f.measure();
    assert.equal(report.active, true);
    assert.equal(report.recent, true);
    assert.equal(report.deep, null);
    assert.deepEqual(f.reads, [listing]);
  }
  const invalid = attempt(4, 91, "backup");
  invalid.run.head_branch = "production";
  invalid.run.conclusion = "failure";
  assert.equal((await fixture([invalid]).measure()).deep, null);
  const retry = attempt(1, 91);
  retry.run.run_started_at = ago(1);
  const f = fixture([retry]);
  assert.deepEqual(await f.measure(), { active: false, recent: true, recentDeepRequest: true, deepRecent: false, posture: null, deep: null });
  assert.deepEqual(f.reads, [listing]);
  assert.equal((await fixture([attempt(1, 55)]).measure()).deepRecent, false);
  assert.equal((await fixture([attempt(1, 90)]).measure()).deep.runId, 1);
});

test("posture requires the live PDF and ingress probes, deep also requires synthetic and delete", async () => {
  for (const key of ["corpus", "ingress", "synthetic", "canary"]) {
    const sample = attempt(1, 30);
    sample.step(key).conclusion = "skipped";
    const result = await fixture([sample]).measure();
    assert.equal(Boolean(result.posture), ["synthetic", "canary"].includes(key));
    assert.equal(result.deep, null);
  }
  const f = fixture([attempt(3, 18, "shallow"), attempt(2, 34, "posture"), attempt(1, 55)]);
  assert.equal((await f.measure()).deep.runId, 1);
  assert.equal(f.reads.length, 3);
});

test("foreign, malformed and contradictory delivery evidence fails closed", async () => {
  for (const edit of [
    { id: 0 }, { run_attempt: -1 }, { event: "schedule" }, { actor: { login: "unknown" } },
    { display_title: "unknown" }, { path: "other.yml" }, { head_sha: "bad" },
    { head_branch: "production" }, { repository: {} }, { head_repository: {} },
    { created_at: "2026-11-31T10:00:00Z" }, { created_at: ago(-1) },
    { status: "in_progress" }, { run_started_at: ago(99) }
  ]) {
    const a = attempt(2, 20, "backup");
    Object.assign(a.run, edit);
    const f = fixture([a]);
    await assert.rejects(f.measure(), /evidence/);
    assert.deepEqual(f.reads, [listing]);
  }
});

test("a conclusion cannot replace the exact job, marker, current attempt and bounded timestamps", async () => {
  for (const edit of [
    { run_id: 3 }, { run_attempt: 1 }, { name: "Other job" }, { head_sha: "b".repeat(40) },
    { status: "in_progress" }, { started_at: ago(24) }, { completed_at: ago(-1) }
  ]) {
    const a = attempt(1, 20);
    Object.assign(a.job, edit);
    await assert.rejects(fixture([a]).measure(), /evidence/);
  }
  for (const alter of [
    (a: Attempt) => a.job.steps.push(a.step("marker")),
    (a: Attempt) => a.job.steps.pop(),
    (a: Attempt) => a.step("marker").conclusion = "skipped",
    (a: Attempt) => a.step("canary").started_at = ago(45),
    (a: Attempt) => a.step("synthetic").completed_at = ago(2)
  ]) {
    const a = attempt(1, 20);
    alter(a);
    await assert.rejects(fixture([a]).measure(), /evidence/);
  }
});

test("bounded listings and job reads never turn unknown coverage into a new request", async () => {
  const a = attempt(1, 30);
  await assert.rejects(fixture([a], 5).measure(), /evidence/);
  await assert.rejects(fixture([a, a]).measure(), /evidence/);
  await assert.rejects(fixture(Array.from({ length: 24 }, (_, i) => attempt(i + 1, i + 1, "shallow")), 80).measure(), /evidence/);
  const f = fixture(Array.from({ length: 10 }, (_, i) => {
    const sample = attempt(i + 1, i + 15);
    sample.step("canary").conclusion = "skipped";
    return sample;
  }));
  await assert.rejects(f.measure(), /evidence/);
  assert.equal(f.reads.length, 9);
});

const { planBackup, runBackup, default: backupWorker } = require(path.resolve("cloudflare/production-health-backup.mjs"));

test("backups prioritize missing deep work and wait through a split or recent failed rollout", async () => {
  const plan = (items: Attempt[], scanner = "a", state = "success", age = 10, started = age) => planBackup({
    now, read: async (url: string) => {
      if (url === "/actions/workflows/production-health.yml") {
        return { id: 311973258, path: ".github/workflows/production-health.yml", state: "active" };
      }
      if (url === listing) return { total_count: items.length, workflow_runs: items.map(a => a.run) };
      if (url.startsWith("/actions/runs/")) {
        const sample = items.find(a => url === `/actions/runs/${a.run.id}/attempts/2/jobs?per_page=5`)!;
        return { total_count: 1, jobs: [sample.job] };
      }
      const name = url.match(/^\/actions\/workflows\/(deploy-(pages|container))\.yml\/runs\?branch=production&event=push&per_page=1$/)![1];
      return { workflow_runs: [{
        path: `.github/workflows/${name}.yml`, repository: repo, head_branch: "production", event: "push",
        id: 501, head_sha: (name === "deploy-pages" ? "a" : scanner).repeat(40), status: "completed", conclusion: state,
        created_at: ago(age), run_started_at: ago(started)
      }] };
    }
  });
  const due = await plan([attempt(1, 4, "shallow"), attempt(2, 75)]);
  assert.deepEqual([due.action, due.missing], ["deep", []]);
  assert.equal((await plan([attempt(1, 4, "shallow"), attempt(2, 20)])).action, "recent");
  assert.equal((await plan([attempt(1, 35, "deployment")])).action, "posture");
  assert.equal((await plan([attempt(1, 80)])).action, "deep");
  assert.deepEqual((await plan([attempt(1, 80)])).missing, ["posture"]);
  assert.equal((await plan([], "b")).action, "rollout");
  assert.equal((await plan([], "a", "failure")).action, "rollout");
  assert.equal((await plan([], "a", "failure", 80, 8)).action, "rollout");
  assert.equal((await plan([], "b", "failure", 80)).action, "rollout");
  assert.equal((await plan([], "a", "unknown", 80)).action, "rollout");
  for (const conclusion of ["failure", "timed_out", "cancelled"]) {
    const retry = await plan([], "a", conclusion, 45);
    assert.deepEqual([retry.action, retry.missing], ["deep", ["posture", "deep"]]);
  }
  assert.equal((await plan([attempt(1, 55)])).action, "deep");
});

test("the backup scheduler has no ingress, retries, stale dispatch or unscoped credential fallback", async () => {
  assert.deepEqual(Object.keys(backupWorker), ["scheduled"]);
  const config = JSON.parse(readFileSync("wrangler.production-backup.jsonc", "utf8"));
  assert.deepEqual([config.name, config.workers_dev, config.preview_urls, config.observability.enabled],
    ["site-behavior-lab-health-backup", false, false, false]);
  assert.equal(config.routes ?? config.route, undefined);
  const id = "12345678-1234-1234-1234-123456789abc";
  const env = { HC_BACKUP: id, GITHUB_HEALTH_TOKEN: "github_pat_" + "x".repeat(82) };
  const called: string[] = [];
  const options = { clock: () => now, fetcher: (url: string) => {
    called.push(url);
    return new Response("OK");
  } };
  for (const time of [now + 1, now - 300_001, NaN]) await assert.rejects(runBackup(time, env, options));
  assert.deepEqual(called, []);
  await runBackup(now, { ...env, GITHUB_HEALTH_TOKEN: "ghp_" + "x".repeat(82) }, options);
  assert.deepEqual(called, [`https://hc-ping.com/${id}/fail`]);
});

test("a cancelled deep probe cools down only when attempted and never counts as a pass", async () => {
  const interrupted = attempt(2, 30);
  interrupted.run.conclusion = interrupted.job.conclusion = interrupted.step("synthetic").conclusion = "cancelled";
  interrupted.step("canary").conclusion = "skipped";
  const result = await fixture([interrupted, attempt(1, 70)]).measure();
  assert.equal(result.deepRecent, true);
  assert.equal(result.deep.runId, 1);
  assert.equal(result.posture.runId, 1);
  interrupted.step("synthetic").conclusion = "skipped";
  assert.equal((await fixture([interrupted]).measure()).deepRecent, false);
});

test("coverage allows bounded clock lead during collection but rejects impossible ordering", async () => {
  const active = attempt(1, -0.5);
  Object.assign(active.run, { status: "in_progress", conclusion: null });
  assert.equal((await fixture([active]).measure()).active, true);
  active.run.run_started_at = ago(-0.51);
  await assert.rejects(fixture([active]).measure(), /evidence/);
  const justFinished = attempt(2, 0.5);
  assert.equal((await fixture([justFinished]).measure()).deep.runId, 2);
  justFinished.job.completed_at = ago(-0.51);
  await assert.rejects(fixture([justFinished]).measure(), /evidence/);
  justFinished.job.completed_at = ago(1);
  await assert.rejects(fixture([justFinished]).measure(), /evidence/);
});

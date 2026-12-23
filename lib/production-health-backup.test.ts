import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Log, LogLevel, type Miniflare, Response as WorkerResponse, type Request as WorkerRequest } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";

const configPath = "wrangler.production-backup.jsonc";
const config = JSON.parse(readFileSync(configPath, "utf8"));
const { coverageSteps } = require(path.resolve("scripts/production-health-coverage.mjs"));
const repository = { full_name: "iAnonymous3000/site-behavior-lab" };
const api = `https://api.github.com/repos/${repository.full_name}/actions`;
const workflow = api + "/workflows/production-health.yml";
const workflowPath = ".github/workflows/production-health.yml";
const listing = workflow + "/runs?per_page=24";
const dispatch = workflow + "/dispatches";
const jobs = api + "/runs/123/attempts/1/jobs?per_page=5";
const head_sha = "b".repeat(40);
const marker = "private upstream diagnostic";

function fixtures() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const run = {
    id: 123, run_attempt: 1, path: workflowPath, head_sha, repository, head_repository: repository,
    status: "completed", conclusion: "success", event: "workflow_dispatch", head_branch: "main",
    display_title: "production-health/backup-deep-v1", actor: { login: "iAnonymous3000" }, created_at: ago(4)
  };
  const job = {
    id: 456, name: "Verify scanner health and posture", run_id: 123, run_attempt: 1, head_sha,
    started_at: ago(4), completed_at: ago(1), status: "completed", conclusion: "success",
    steps: Object.entries<string>(coverageSteps).map(([key, name]) => ({
      name, status: "completed", conclusion: key === "marker" ? "skipped" : "success",
      started_at: ago(3), completed_at: ago(2)
    }))
  };
  const replies = new Map<string, unknown>([
    [workflow, { id: 311973258, path: workflowPath, state: "active" }],
    [listing, { total_count: 0, workflow_runs: [] }],
    [jobs, { total_count: 1, jobs: [job] }],
    [dispatch, { workflow_run_id: run.id, run_url: api + "/runs/123" }]
  ]);
  for (const [i, surface] of ["pages", "container"].entries()) {
    const name = `deploy-${surface}.yml`;
    replies.set(`${api}/workflows/${name}/runs?branch=production&event=push&per_page=1`, {
      total_count: 1, workflow_runs: [{
        id: 800 + i, path: ".github/workflows/" + name, repository, head_sha,
        status: "completed", conclusion: "success", event: "push", head_branch: "production"
      }]
    });
  }
  return { replies, run, job };
}

test("workerd requests a missing deep check once and waits for verified coverage before recovery", { timeout: 60_000 }, async () => {
  assert.deepEqual(config.triggers.crons, ["12,27,42,57 * * * *"]);
  assert.deepEqual(config.secrets.required, ["GITHUB_HEALTH_TOKEN", "HC_BACKUP"]);
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-backup-"));
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "--config", configPath, "--dry-run", "--outdir", dir
    ], { env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: dir }, stdio: "pipe" });
    const bindings = { GITHUB_HEALTH_TOKEN: "github_pat_" + "A".repeat(82), HC_BACKUP: randomUUID() };
    const ping = "https://hc-ping.com/" + bindings.HC_BACKUP;
    const { replies, run, job } = fixtures();
    const reads: string[] = [];
    const posts: string[] = [];
    const signals: { suffix: string; data: Record<string, unknown> }[] = [];
    const violations: string[] = [];
    const failures = new Map<string, number>();
    let receipt = "OK";
    mf = startTestWorker({
      modules: true, scriptPath: path.join(dir, "production-health-backup.js"), modulesRoot: dir,
      compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
      bindings, log: new Log(LogLevel.ERROR),
      outboundService: async (request: WorkerRequest) => {
        const { url, method, headers } = request;
        const body = await request.text();
        const github = replies.has(url);
        const bearer = github ? "Bearer " + bindings.GITHUB_HEALTH_TOKEN : null;
        if (headers.get("authorization") !== bearer || headers.has("cookie")) violations.push("credentials");
        if (method === "POST" && headers.get("content-type") !== "application/json") violations.push("content type");
        const other = [...headers].filter(([key]) => key !== "authorization");
        const publicData = body + JSON.stringify(other);
        if ([...Object.values(bindings), marker].some(value => publicData.includes(value))) violations.push("leak");
        if (github) {
          if (headers.get("user-agent") !== "Site-Behavior-Lab-Health-Backup" ||
              headers.get("accept") !== "application/vnd.github+json" ||
              headers.get("x-github-api-version") !== "2026-03-10") violations.push("GitHub headers");
          if (method === "POST" && url === dispatch) posts.push(body);
          else if (method === "GET" && url !== dispatch && !body) reads.push(url);
          else violations.push("unexpected GitHub method");
          const status = failures.get(url);
          if (status) return new WorkerResponse(marker, {
            status, headers: { location: "https://elsewhere.invalid/" }
          });
          return new WorkerResponse(JSON.stringify(replies.get(url)));
        }
        if (method === "POST" && [ping, ping + "/fail", ping + "/log"].includes(url)) {
          signals.push({ suffix: url.slice(ping.length), data: JSON.parse(body) });
          return new WorkerResponse(receipt);
        }
        violations.push("unexpected destination");
        return new WorkerResponse(marker, { status: 500 });
      }
    });
    const cron = await mf.getWorker();
    const tick = async (suffix: string, requestDeep = false) => {
      reads.length = posts.length = signals.length = 0;
      const result = await cron.scheduled({ scheduledTime: new Date(), cron: config.triggers.crons[0] });
      assert.deepEqual(violations, []);
      assert.deepEqual(result, { outcome: receipt === "OK" ? "ok" : "exception", noRetry: true });
      assert.deepEqual(signals.map(signal => signal.suffix), [suffix]);
      assert.deepEqual(posts.map(value => JSON.parse(value)), requestDeep ? [{ ref: "main", inputs: { backup: "deep" } }] : []);
      return signals[0].data;
    };
    const accepted = await tick("/fail", true);
    assert.equal(accepted.requestedRunId, run.id);
    assert.deepEqual(accepted.missing, ["posture", "deep"]);
    assert.deepEqual(reads.sort(), [...replies.keys()].filter(url => url !== jobs && url !== dispatch).sort());
    failures.set(dispatch, 307);
    assert.equal((await tick("/fail", true)).reason, "dispatch-unverified");
    failures.clear();

    const active = { ...run, created_at: new Date(Date.now() - 20 * 60_000).toISOString(), status: "in_progress", conclusion: null };
    replies.set(listing, { total_count: 1, workflow_runs: [active] });
    assert.equal((await tick("/fail")).action, "active");
    assert.ok(!reads.includes(jobs));
    replies.set(listing, { total_count: 1, workflow_runs: [run] });
    const canary = job.steps.find(step => step.name === coverageSteps.canary)!;
    canary.conclusion = "skipped";
    const recent = await tick("/fail");
    assert.equal(recent.action, "recent");
    assert.deepEqual(recent.missing, ["deep"]);
    assert.ok(reads.includes(jobs));
    canary.conclusion = "success";
    assert.deepEqual((await tick("")).missing, []);
    for (const status of [403, 429, 302, 500]) {
      failures.set(listing, status);
      const refused = status === 403 || status === 429;
      assert.equal((await tick(refused ? "/log" : "/fail")).reason, refused ? "read-refused" : "unverified");
    }
    failures.clear();
    receipt = "OK (not found)";
    await tick("");
  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

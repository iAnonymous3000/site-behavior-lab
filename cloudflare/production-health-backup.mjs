// Separate cron-only Worker. It can request a check, never run a scan itself.
// The original observer still measures GitHub's native schedule independently.
import { readResponseJsonWithinLimit, withHttpOperationDeadline } from "../scripts/http-response.mjs";
import { instant, measureCoverage } from "../scripts/production-health-coverage.mjs";
import { checkTime, ping, uuid } from "../scripts/production-health-signal.mjs";

const repository = "iAnonymous3000/site-behavior-lab";
const api = `https://api.github.com/repos/${repository}`;
const workflow = "/actions/workflows/production-health.yml";
const positive = value => Number.isSafeInteger(value) && value > 0;
const minute = 60_000;

class RefusedRead extends Error {}

// Only GETs to this repository and one fixed dispatch endpoint. No redirect
// may carry the token elsewhere. Never include remote bodies/errors in pings.
function github(token, fetcher) {
  return (path, backup) => withHttpOperationDeadline(
    { label: "GitHub health request", timeoutMs: 10_000 }, async signal => {
      const headers = {
        accept: "application/vnd.github+json", "user-agent": "Site-Behavior-Lab-Health-Backup",
        "x-github-api-version": "2026-03-10", authorization: `Bearer ${token}`
      };
      const init = { method: "GET", headers, credentials: "omit", cache: "no-store", redirect: "manual", signal };
      if (backup) {
        if (path !== workflow + "/dispatches" || !["posture", "deep"].includes(backup)) throw new Error();
        init.method = "POST";
        headers["content-type"] = "application/json";
        init.body = JSON.stringify({ ref: "main", inputs: { backup } });
      }
      const response = await fetcher(api + path, init);
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        if (!backup && [403, 429].includes(response.status)) throw new RefusedRead();
        throw new Error();
      }
      return readResponseJsonWithinLimit(response, { label: "GitHub health response", maxBytes: 1024 * 1024 });
    }
  );
}

async function probeRevision(read, name, now) {
  const path = `/actions/workflows/${name}.yml`;
  const data = await read(path + "/runs?branch=production&event=push&per_page=1");
  const run = data?.workflow_runs?.[0];
  if (data?.workflow_runs?.length !== 1 || !positive(run?.id) ||
      run.repository?.full_name !== repository || run.path !== `.github/workflows/${name}.yml` ||
      run.event !== "push" || run.head_branch !== "production" || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
    throw new Error();
  }
  if (run.status !== "completed") return null;
  if (run.conclusion === "success") return run.head_sha;
  if (!["failure", "timed_out", "cancelled", "startup_failure", "action_required", "stale"].includes(run.conclusion)) return null;
  // A terminal deployment failure is no proof of what is live. Give a
  // recent attempt time for recovery, then let the health workflow check
  // both surfaces itself. This grants no deployment or release authority.
  const created = instant(run.created_at, 0, now + 30_000);
  const started = run.run_started_at == null ? created : instant(run.run_started_at, created, now + 30_000);
  return now - started >= 45 * minute ? run.head_sha : null;
}

// A request cooldown limits cost even when a probe fails. Only successful
// steps can satisfy the separate evidence thresholds used by the receiver.
export async function planBackup({ read, now }) {
  const info = await read(workflow);
  if (info?.id !== 311973258 || info.path !== ".github/workflows/production-health.yml" ||
      info.state !== "active") throw new Error("Production Health unavailable");
  const coverage = await measureCoverage({ read, now });
  const { posture, deep } = coverage;
  const missing = [];
  if (!posture || now - Date.parse(posture.completedAt) > 45 * minute) missing.push("posture");
  if (!deep || now - Date.parse(deep.completedAt) > 90 * minute) missing.push("deep");
  const result = { posture, deep, missing };
  if (coverage.active) return { ...result, action: "active" };
  // An on-time shallow schedule must not starve a missing hourly lane.
  if (coverage.recentDeepRequest || (coverage.recent && coverage.deepRecent)) {
    return { ...result, action: "recent" };
  }
  const [pages, scanner] = await Promise.all([
    probeRevision(read, "deploy-pages", now), probeRevision(read, "deploy-container", now)
  ]);
  if (!pages || pages !== scanner) return { ...result, action: "rollout" };
  return { ...result, action: coverage.deepRecent ? "posture" : "deep" };
}

export async function runBackup(scheduledTime, env, { fetcher = fetch, clock = Date.now } = {}) {
  if (typeof env.HC_BACKUP !== "string" || !uuid.test(env.HC_BACKUP)) throw new Error("Invalid backup receiver");
  const now = clock();
  checkTime(scheduledTime, now);
  const report = { scheduledAt: new Date(scheduledTime).toISOString(), observedAt: new Date(now).toISOString() };
  let suffix = "/fail";
  try {
    if (!/^github_pat_[A-Za-z0-9_]{60,200}$/.test(env.GITHUB_HEALTH_TOKEN)) throw new Error();
    const request = github(env.GITHUB_HEALTH_TOKEN, fetcher);
    const plan = await planBackup({ read: request, now });
    Object.assign(report, plan);
    if (plan.action === "posture" || plan.action === "deep") {
      checkTime(scheduledTime, clock());
      const receipt = await request(workflow + "/dispatches", plan.action);
      if (!positive(receipt?.workflow_run_id) ||
          receipt.run_url !== `${api}/actions/runs/${receipt.workflow_run_id}`) throw new Error();
      report.requestedRunId = receipt.workflow_run_id;
    }
    // An accepted request isn't evidence. Check for completion on the next tick.
    if (!plan.missing.length) suffix = "";
  } catch (error) {
    if (error instanceof RefusedRead) {
      report.reason = "read-refused";
      suffix = "/log";
    } else {
      report.reason = report.action ? "dispatch-unverified" : "unverified";
    }
  }
  checkTime(scheduledTime, clock());
  if (!await ping(fetcher, env.HC_BACKUP, suffix, report)) throw new Error("Backup heartbeat not acknowledged");
  return report;
}

export default {
  async scheduled(controller, env) {
    controller.noRetry();
    await runBackup(controller.scheduledTime, env);
  }
};

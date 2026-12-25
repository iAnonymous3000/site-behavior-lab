// The run list proves delivery. Only the current attempt's Jobs API response
// can distinguish a completed probe from a rollout deferral or disabled step.
const minute = 60_000;
// Match the production-health job budget. GitHub can record starts and
// completions while the observer is fetching the run list and its jobs.
const settlement = 20 * minute;
const observationLead = 30_000;
const repository = "iAnonymous3000/site-behavior-lab";
const workflow = ".github/workflows/production-health.yml";
const pending = new Set(["queued", "in_progress", "requested", "waiting", "pending"]);
const outcomes = new Set(["success", "failure", "timed_out", "cancelled", "skipped", "neutral",
  "action_required", "stale", "startup_failure"]);

export const coverageSteps = Object.freeze({
  marker: "Mark hourly deep-health sample",
  rollout: "Wait for exact scanner and Pages revisions",
  pages: "Fetch live Pages report contract",
  ingress: "Probe visitor-facing ingress dependencies without submitting a scan",
  posture: "Validate availability and production posture",
  evidence: "Preserve exact production-health evidence",
  corpus: "Verify live v3 corpus, report read latency, and PDF export",
  synthetic: "Run production scan, R2 readback, and report-page synthetic",
  canary: "Run isolated production R2 write/read/delete canary"
});

function requireEvidence(condition) {
  if (!condition) throw new Error("Incomplete or inconsistent production health evidence");
}

const positive = value => Number.isSafeInteger(value) && value > 0;
export function instant(value, earliest, latest) {
  requireEvidence(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value));
  const time = Date.parse(value);
  requireEvidence(time >= earliest && time <= latest &&
    new Date(time).toISOString() === (value.length === 20 ? value.slice(0, -1) + ".000Z" : value));
  return time;
}

function identify(run, now) {
  requireEvidence(positive(run?.id) && positive(run.run_attempt) &&
    run.repository?.full_name === repository && run.head_repository?.full_name === repository &&
    run.path === workflow && typeof run.head_sha === "string" && /^[0-9a-f]{40}$/.test(run.head_sha) &&
    typeof run.head_branch === "string");
  const created = instant(run.created_at, 0, now + observationLead);
  const started = run.run_started_at == null ? created : instant(run.run_started_at, created, now + observationLead);
  const active = pending.has(run.status);
  requireEvidence(active ? run.conclusion === null : run.status === "completed" && outcomes.has(run.conclusion));
  // A rejected dispatch on the wrong ref must age out even when native
  // delivery has stopped and the 24-run page no longer turns over.
  if (!active && now - created > 90 * minute && now - started >= settlement) {
    return { run, created, started, active, deep: false };
  }
  requireEvidence(run.head_branch === "main" || run.head_branch === "production");
  const title = run.display_title;
  let source, deep;
  if (run.event === "schedule") {
    source = "schedule";
    deep = title === "production-health/deep-hourly-v1";
    requireEvidence(run.head_branch === "main" && (deep || title === "production-health/shallow-quarter-hour-v1"));
  } else if (title === "production-health/manual-or-dispatch-v1") {
    requireEvidence(run.event === "workflow_dispatch" || (run.event === "repository_dispatch" && run.head_branch === "main"));
    source = run.head_branch === "production" && run.actor?.login === "github-actions[bot]" ? "deployment" : "manual";
    deep = true;
  } else {
    source = "backup";
    deep = title === "production-health/backup-deep-v1";
    requireEvidence(run.head_branch === "main" && run.event === "workflow_dispatch" &&
      run.actor?.login === "iAnonymous3000" && (deep || title === "production-health/backup-posture-v1"));
  }
  return { run, created, started, active, source, deep };
}

function verifyAttempt(data, { run, created, source, deep }, now) {
  requireEvidence(data?.total_count === 1 && Array.isArray(data.jobs) && data.jobs.length === 1);
  const job = data.jobs[0];
  requireEvidence(positive(job?.id) && job.run_id === run.id && job.run_attempt === run.run_attempt &&
    job.head_sha === run.head_sha && job.name === "Verify scanner health and posture" &&
    job.status === "completed" && job.conclusion === run.conclusion && Array.isArray(job.steps));
  const start = instant(job.started_at, created, now + observationLead);
  const end = instant(job.completed_at, start, now + observationLead);
  const steps = {};
  // Earlier runs performed the visit in the named verification step.
  // A split probe can finish a visit but defer verification during rollout.
  const names = { ...coverageSteps, probe: "Exercise the scanner and verify the saved JSON, HTML and PDF" };
  for (const [key, name] of Object.entries(names)) {
    const matches = job.steps.filter(step => step?.name === name);
    if (key === "probe" && matches.length === 0) continue;
    requireEvidence(matches.length === 1 && matches[0].status === "completed" && outcomes.has(matches[0].conclusion));
    const step = matches[0];
    if (step.conclusion !== "skipped") {
      const began = instant(step.started_at, start, end);
      instant(step.completed_at, began, end);
    }
    steps[key] = step;
  }
  const passed = key => steps[key].conclusion === "success";
  if (steps.probe && passed("synthetic")) requireEvidence(passed("probe"));
  const attempted = [steps.probe, steps.synthetic, steps.canary].some(step => step && step.conclusion !== "skipped");
  if (run.conclusion !== "success") return { attempted };
  requireEvidence(steps.marker.conclusion === (source === "schedule" && deep ? "success" : "skipped"));
  const sample = step => ({
    runId: run.id, attempt: run.run_attempt, source,
    completedAt: new Date(step.completed_at).toISOString()
  });
  const posture = ["rollout", "pages", "ingress", "posture", "evidence", "corpus"].every(passed);
  return {
    attempted,
    posture: posture ? sample(steps.corpus) : null,
    deep: posture && deep && passed("synthetic") && passed("canary") ? sample(steps.canary) : null
  };
}

export async function measureCoverage({ read, now }) {
  requireEvidence(positive(now));
  const data = await read("/actions/workflows/production-health.yml/runs?per_page=24");
  const items = data?.workflow_runs;
  requireEvidence(Array.isArray(items) && Number.isSafeInteger(data.total_count) &&
    items.length === Math.min(data.total_count, 24) && new Set(items.map(r => r?.id)).size === items.length);
  const runs = items.map(run => identify(run, now)).sort((a, b) => b.created - a.created || b.run.id - a.run.id);
  const result = {
    active: runs.some(r => r.active),
    recent: runs.some(r => now - r.started < settlement),
    recentDeepRequest: runs.some(r => r.deep && now - r.started < settlement),
    deepRecent: false, posture: null, deep: null
  };
  let reads = 0;
  for (const entry of runs) {
    const { run, created, active, deep } = entry;
    // A retry may be busy, but cannot refresh an old delivery.
    if (now - created > 90 * minute || (result.posture && result.deep)) break;
    if (active || (result.posture && !deep)) continue;
    const cooldown = deep && now - created < 55 * minute;
    if (run.conclusion !== "success" && !(cooldown && ["failure", "timed_out", "cancelled"].includes(run.conclusion))) continue;
    requireEvidence(++reads <= 8);
    const jobs = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=5`);
    const proof = verifyAttempt(jobs, entry, now);
    if (cooldown && proof.attempted) result.deepRecent = true;
    result.posture ??= proof.posture ?? null;
    result.deep ??= proof.deep ?? null;
  }
  // A burst can hide recent work from a single bounded listing. Never
  // interpret incomplete history as permission to request another probe.
  requireEvidence(data.total_count === items.length || now - runs.at(-1).created > 90 * minute ||
    (result.posture && result.deep));
  return result;
}

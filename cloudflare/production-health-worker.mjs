// Cron only. No request handler, storage bindings, GitHub token or scanner
// credentials. Healthchecks owns the incident transitions and absence timers.
import { checkProductionHealth, githubDenied } from "../scripts/check-production-health.mjs";
import { checkTime, ping, uuid } from "../scripts/production-health-signal.mjs";

const groups = {
  HC_SERVICE: ["pages", "scanner", "ingress", "corpus"],
  HC_PUBLICATION: ["production", "deployment", "publication", "brave", "historical", "v3Corpus", "reportSample"],
  HC_SCHEDULE: ["workflow", "scheduled"],
  HC_HOURLY: ["hourly"]
};
const channels = [...Object.keys(groups), "HC_OBSERVER"];
function checkConfiguration(env) {
  const ids = channels.map(key => env[key]);
  if (ids.some(id => typeof id !== "string" || !uuid.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("Expected distinct Healthchecks UUIDs for all five channels");
  }
}

// A refused GitHub read says nothing about site availability. Never
// extend grace by sending a success for an unverified observation.
function waitForNextObservation(name, checks) {
  const check = checks[name];
  if (check?.status === "pending") return true;
  if (name === "deployment") {
    // Only the GitHub revision may be missing. An actual mismatch or a
    // missing site receipt must still alert, even during a GitHub denial.
    return check?.status === "unverified" && check.reason === "missing-revision" &&
      githubDenied(checks.production) && Boolean(checks.pages?.commit) &&
      checks.pages.commit === checks.scanner?.commit;
  }
  return ["production", "workflow", "scheduled", "hourly"].includes(name) && githubDenied(check);
}

function summarize(names, checks) {
  const issues = {};
  let failed = false;
  for (const name of names) {
    const check = checks[name];
    if (check?.status === "ok") continue;
    if (!waitForNextObservation(name, checks)) failed = true;
    // A failed snapshot can leave the publication-dependent checks absent.
    // Send only classifications produced by the checker and bounded timings.
    issues[name] = check
      ? { status: check.status, reason: check.reason, phase: check.phase, elapsedMs: check.elapsedMs,
          gitReason: check.gitReason, quotaExhausted: check.quotaExhausted,
          httpStatus: check.httpStatus, createdAt: check.createdAt, maxAgeMinutes: check.maxAgeMinutes }
      : { status: "unverified", reason: "missing-evidence" };
  }
  // A failure takes precedence over pending work and isolated GitHub denials.
  // A log ping neither closes an incident nor resets the missing-success timer.
  return { issues, suffix: failed ? "/fail" : Object.keys(issues).length ? "/log" : "" };
}

export async function observe(scheduledTime, env, { fetcher = fetch, clock = Date.now } = {}) {
  checkConfiguration(env);
  checkTime(scheduledTime, clock());
  // Eight quarter-hour deliveries normally cover both alert thresholds.
  // The checker reports an inconclusive short window on a delivery burst.
  const { observedAt, checks } = await checkProductionHealth({ fetcher, clock, runPageSize: 8, sampleReport: true });
  checkTime(scheduledTime, clock());
  const delivered = await Promise.all(Object.entries(groups).map(async ([channel, names]) => {
    const { issues, suffix } = summarize(names, checks);
    const received = await ping(fetcher, env[channel], suffix, { observedAt, issues });
    return [channel, {
      signal: suffix === "/log" ? "pending" : suffix === "/fail" ? "failure" : "success",
      acknowledgedAt: received ? new Date(clock()).toISOString() : null
    }];
  }));
  const receipts = Object.fromEntries(delivered);
  const missing = Object.keys(groups).filter(channel => !receipts[channel].acknowledgedAt);
  checkTime(scheduledTime, clock());
  const acknowledged = await ping(fetcher, env.HC_OBSERVER, missing.length ? "/fail" : "", {
    observedAt, scheduledAt: new Date(scheduledTime).toISOString(), missing, receipts,
    productionRef: {
      source: checks.production.source ?? null,
      restStatus: checks.production.restStatus ?? checks.production.httpStatus,
      quotaExhausted: checks.production.quotaExhausted,
      gitReason: checks.production.gitReason
    },
    // Delivery, public readback and receiver acknowledgement answer different
    // questions. Neither a heartbeat nor a deep delivery proves a scan ran.
    nativeDelivery: {
      any: checks.scheduled?.createdAt ?? null,
      deep: checks.hourly?.createdAt ?? null
    },
    reportSample: {
      status: checks.reportSample.status,
      checkedAt: checks.reportSample.checkedAt ?? null,
      index: checks.reportSample.index ?? null
    }
  });
  if (!acknowledged || missing.length) throw new Error("Independent health signals were not all acknowledged");
}

export default {
  async scheduled(controller, env) {
    controller.noRetry();
    await observe(controller.scheduledTime, env);
  }
};

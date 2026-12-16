// Cron only. No request handler, storage bindings, GitHub token or scanner
// credentials. Healthchecks owns the incident transitions and absence timers.
import { checkProductionHealth } from "../scripts/check-production-health.mjs";
import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "../scripts/http-response.mjs";

const groups = {
  HC_SERVICE: ["pages", "scanner", "ingress", "corpus"],
  HC_PUBLICATION: ["production", "deployment", "publication", "brave", "historical", "v3Corpus"],
  HC_SCHEDULE: ["workflow", "scheduled"],
  HC_HOURLY: ["hourly"]
};
const channels = [...Object.keys(groups), "HC_OBSERVER"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function checkConfiguration(env) {
  const ids = channels.map(key => env[key]);
  if (ids.some(id => typeof id !== "string" || !uuid.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("Expected distinct Healthchecks UUIDs for all five channels");
  }
}

// Discard late events instead of letting an old observation clear a newer
// incident. A missing ping must be visible at the independent receiver.
function checkTime(scheduledTime, now) {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime > now || now - scheduledTime > 5 * 60_000) {
    throw new Error("Health observation outside the scheduled window");
  }
}

async function ping(fetcher, id, suffix, body) {
  try {
    return await withHttpOperationDeadline({ label: "health signal", timeoutMs: 5_000 }, async signal => {
      const response = await fetcher(`https://hc-ping.com/${id}${suffix}`, {
        method: "POST", redirect: "manual", cache: "no-store", credentials: "omit", signal,
        headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      });
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        return false;
      }
      // The receiver also returns HTTP 200 for unknown or rate-limited IDs.
      const bytes = await readResponseBytesWithinLimit(response, { label: "ping receipt", maxBytes: 32 });
      return bytes.length === 2 && bytes[0] === 79 && bytes[1] === 75; // "OK"
    });
  } catch {
    // A transport error can contain the secret URL. Never log or rethrow it.
    return false;
  }
}

// A refused GitHub read says nothing about site availability. Let the next
// quarter-hour observation resolve it within the receiver's 20-minute grace.
// Never extend grace by sending a success for an unverified observation.
function githubDenied(check) {
  return check?.status === "unverified" && check.reason === "http-error" &&
    (check.httpStatus === 403 || check.httpStatus === 429);
}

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
  const { observedAt, checks } = await checkProductionHealth({ fetcher, clock, runPageSize: 8 });
  checkTime(scheduledTime, clock());
  const delivered = await Promise.all(Object.entries(groups).map(async ([channel, names]) => {
    const { issues, suffix } = summarize(names, checks);
    return ping(fetcher, env[channel], suffix, { observedAt, issues });
  }));
  const missing = Object.keys(groups).filter((_, index) => !delivered[index]);
  checkTime(scheduledTime, clock());
  const acknowledged = await ping(fetcher, env.HC_OBSERVER, missing.length ? "/fail" : "", {
    observedAt, scheduledAt: new Date(scheduledTime).toISOString(), missing
  });
  if (!acknowledged || missing.length) throw new Error("Independent health signals were not all acknowledged");
}

export default {
  async scheduled(controller, env) {
    controller.noRetry();
    await observe(controller.scheduledTime, env);
  }
};

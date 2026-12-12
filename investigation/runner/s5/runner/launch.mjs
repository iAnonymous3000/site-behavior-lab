// A start is bound to the supervisor's registered handler. A plan is supplied separately,
// never taken from a URL, command-line option or the page. No visit is possible without both.
const exact = (object, fields) => object !== null && typeof object === "object" &&
  !Array.isArray(object) && Object.keys(object).length === fields.length &&
  fields.every((field) => Object.hasOwn(object, field));
const id = (value) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value) && value !== "0".repeat(32);

export function boundLaunch(env, plan, build) {
  if (!exact(plan, ["caseId", "attemptId", "slot", "arm", "identity", "origin", "payload", "observeMs", "visitDeadlineMs"])) return null;
  if (env.SBL_HANDLER_ORIGIN !== "http://case-handler.internal" ||
      !id(plan.caseId) || plan.caseId !== env.SBL_CASE_ID ||
      !id(plan.attemptId) || plan.attemptId !== env.SBL_ATTEMPT_ID ||
      typeof plan.slot !== "string" || !/^[BI][123]$/.test(plan.slot) || plan.slot !== env.SBL_SLOT ||
      plan.arm !== (plan.slot.startsWith("B") ? "baseline" : "instrumented")) return null;
  if (typeof plan.identity !== "string" || !/^[a-f0-9]{64}$/.test(plan.identity) ||
      plan.identity !== build.identityDigest || !/^[a-f0-9]{40}$/.test(build.buildCommit) ||
      build.recorderRelease !== "6.8.0") return null;
  if (!Number.isSafeInteger(plan.observeMs) || plan.observeMs <= 0 ||
      !Number.isSafeInteger(plan.visitDeadlineMs) || plan.observeMs >= plan.visitDeadlineMs ||
      plan.visitDeadlineMs >= 15 * 60_000) return null;
  const payload = plan.payload;
  if (!exact(payload, ["url", "device", "gpcEnabled", "consentMode"]) ||
      typeof payload.gpcEnabled !== "boolean" || !["desktop", "mobile"].includes(payload.device) ||
      !["observe", "accept-all", "reject-all"].includes(payload.consentMode) ||
      typeof payload.url !== "string" || !URL.canParse(payload.url)) return null;
  const target = new URL(payload.url);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password ||
      target.origin !== plan.origin || target.hostname === "case-handler.internal") return null;
  // The public scanner still performs its own URL, address and egress checks.
  return { handlerOrigin: env.SBL_HANDLER_ORIGIN, plan };
}

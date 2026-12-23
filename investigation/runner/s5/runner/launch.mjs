// A start is bound to the supervisor's registered handler. A plan is supplied separately,
// never taken from a URL, command-line option or the page. No visit is possible without both.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { MAX_OBSERVE_MS } from "./recorder.mjs";

export const MAX_LAUNCH_BYTES = 16 * 1024;
const exact = (object, fields) => object !== null && typeof object === "object" &&
  !Array.isArray(object) && Object.keys(object).length === fields.length &&
  fields.every((field) => Object.hasOwn(object, field));
const id = (value) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value) && value !== "0".repeat(32);

export function boundLaunch(env, plan, build) {
  if (!env || !build || typeof build.buildCommit !== "string") return null;
  if (!exact(plan, ["caseId", "attemptId", "slot", "arm", "identity", "origin", "payload", "observeMs", "visitDeadlineMs"])) return null;
  if (env.SBL_HANDLER_ORIGIN !== "http://case-handler.internal" ||
      !id(plan.caseId) || plan.caseId !== env.SBL_CASE_ID ||
      !id(plan.attemptId) || plan.attemptId !== env.SBL_ATTEMPT_ID ||
      typeof plan.slot !== "string" || !/^[BI][123]$/.test(plan.slot) || plan.slot !== env.SBL_SLOT ||
      plan.arm !== (plan.slot.startsWith("B") ? "baseline" : "instrumented")) return null;
  if (typeof plan.identity !== "string" || !/^[a-f0-9]{64}$/.test(plan.identity) ||
      plan.identity !== build.identityDigest || !/^[a-f0-9]{40}$/.test(build.buildCommit) ||
      build.recorderRelease !== "6.8.0") return null;
  if (!Number.isSafeInteger(plan.observeMs) || plan.observeMs <= 0 || plan.observeMs > MAX_OBSERVE_MS ||
      !Number.isSafeInteger(plan.visitDeadlineMs) || plan.observeMs >= plan.visitDeadlineMs ||
      plan.visitDeadlineMs >= 15 * 60_000) return null;
  const payload = plan.payload;
  if (!exact(payload, ["url", "device", "gpcEnabled", "consentMode"]) ||
      typeof payload.gpcEnabled !== "boolean" || !["desktop", "mobile"].includes(payload.device) ||
      !["observe", "accept-all", "reject-all"].includes(payload.consentMode) ||
      typeof payload.url !== "string" || !URL.canParse(payload.url)) return null;
  const target = new URL(payload.url);
  if (target.protocol !== "https:" || target.href !== payload.url || target.origin !== plan.origin ||
      target.username || target.password || target.port || /[?#]/.test(payload.url) ||
      target.hostname.endsWith(".") || target.hostname === "case-handler.internal" ||
      target.hostname.endsWith(".case-handler.internal")) return null;
  // The public scanner still performs its own URL, address and egress checks.
  return { handlerOrigin: env.SBL_HANDLER_ORIGIN, plan };
}

// Open without following links or waiting for a writer. A fixed buffer also bounds a file
// that grows after inspection. Check that the same unchanged inode still names the plan.
function readPlanBytes(file) {
  if (typeof file !== "string" || realpathSync(file) !== file) return null;
  const before = lstatSync(file, { bigint: true });
  const mode = before.mode & 0o7777n;
  if (!before.isFile() || before.nlink !== 1n || (mode !== 0o400n && mode !== 0o444n) ||
      before.size < 1n || before.size > MAX_LAUNCH_BYTES) return null;
  const same = (stat) => stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size &&
    stat.ctimeNs === before.ctimeNs && stat.mtimeNs === before.mtimeNs && stat.mode === before.mode && stat.nlink === 1n;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(fstatSync(fd, { bigint: true }))) return null;
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size);
      if (!count) break;
      size += count;
    }
    if (size !== Number(before.size) || !same(fstatSync(fd, { bigint: true })) ||
        realpathSync(file) !== file || !same(lstatSync(file, { bigint: true }))) return null;
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

/** Check the file format and start identity. Authenticity still depends on
 * the supervisor verifying the exact bytes and retaining custody of the mount. */
export function readLaunchFile(file, env, build) {
  try {
    const bytes = readPlanBytes(file);
    if (!bytes) return null;
    const wrapper = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!exact(wrapper, ["buildCommit", "plan"]) || wrapper.buildCommit !== build.buildCommit) return null;
    const launch = boundLaunch(env, wrapper.plan, build);
    if (!launch) return null;
    // All three records now have exact fields and only scalar leaves.
    const keys = [...Object.keys(wrapper), ...Object.keys(launch.plan), ...Object.keys(launch.plan.payload)].sort();
    return bytes.equals(Buffer.from(JSON.stringify(wrapper, keys))) ? launch : null;
  } catch {
    return null;
  }
}

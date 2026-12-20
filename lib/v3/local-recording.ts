import type { NetworkRequestV3, ScanReportV3 } from "./schema";

/** Deliberately separate from the public report contract. The activity
 * section can reference existing request IDs, never carry additional URLs. */
export const LOCAL_RECORDING = "sbl-local-visit/1";
export type ActivityWindow = "beforeScroll" | "scroll";
type Sample = { state: "sampled" | "limited" | "unavailable"; requestIds: number[] };
export type ScriptActivity = Record<ActivityWindow, Sample>;

export function scriptResponse(r: NetworkRequestV3) {
  return r.resourceType.toLowerCase() === "script" && !r.shields.blocked && !r.fromServiceWorker &&
    r.status !== null && r.status >= 200 && r.status < 300 && /^https?:\/\//.test(r.url);
}

function fields(value: unknown, allowed: string[]) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== allowed.length || !allowed.every(k => Object.hasOwn(value, k))) {
    throw new Error("Invalid local recording.");
  }
}

/** Keep the recorder's more intrusive environment out of ordinary reports.
 * A linked URL is circumstantial evidence, even for a well-formed file. */
export function recordedVisit(input: unknown, report: ScanReportV3): ScriptActivity {
  fields(input, ["schema", "report", "activity"]);
  const recording = input as { schema: string; activity: ScriptActivity };
  const { conditions, network } = report.leadArm;
  if (recording.schema !== LOCAL_RECORDING || report.provenance.acquisition !== "cli" ||
      report.comparisonArms.length || conditions.activeInputProbe || conditions.policyCheck ||
      conditions.consentMode !== "observe" || !conditions.scrollCheck || conditions.gpcEnabled ||
      conditions.shieldsMode !== "off" || conditions.device !== "desktop") throw new Error("Unexpected recording settings.");
  const activity = recording.activity;
  if (network.some(r => r.initiator?.callStack?.some(f => f.functionName !== undefined))) {
    throw new Error("Unexpected function name in local recording.");
  }
  fields(activity, ["beforeScroll", "scroll"]);
  if (activity.beforeScroll?.state === "unavailable" && activity.scroll?.state !== "unavailable") {
    throw new Error("The scroll window has no prior sample boundary.");
  }
  const requests = new Map(network.map(r => [r.id, r]));
  for (const segment of [activity.beforeScroll, activity.scroll]) {
    fields(segment, ["state", "requestIds"]);
    const ids = segment.requestIds;
    if (!["sampled", "limited", "unavailable"].includes(segment.state) ||
        !Array.isArray(ids) || ids.length > 1_500 || new Set(ids).size !== ids.length ||
        (segment.state === "unavailable" && ids.length)) throw new Error("Unexpected script sample.");
    for (const id of ids) {
      const request = requests.get(id);
      if (!request || !scriptResponse(request) ||
          (request.phase !== "passive-load" && request.phase !== "consent-choice" &&
            !(segment === activity.scroll && request.phase === "scroll-interaction"))) {
        throw new Error("Missing script response.");
      }
    }
  }
  return activity;
}

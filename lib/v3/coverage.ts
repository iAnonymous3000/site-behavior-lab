import { completedPhaseV3, visitEvidenceGapsV3, type ScanArmV3 } from "./schema";

export const families = ["network", "keystrokes", "beacons", "consent", "fingerprinting", "cname", "policy"] as const;
export type Family = typeof families[number];

/** Apply the same eligibility rules to each qualified visit, in browser
 * findings, paired analysis and the public study denominators. */
export function coverageGaps(arm: ScanArmV3, family: Family) {
  const reasons = visitEvidenceGapsV3(arm);
  const requireProbe = (name: keyof ScanArmV3["probes"]) => {
    const probe = arm.probes[name];
    if (probe?.status !== "complete" || probe.reason !== undefined ||
        (probe.omittedCount !== undefined && probe.omittedCount !== 0)) {
      reasons.push(name);
    }
  };
  requireProbe(family);
  if (family === "beacons" || family === "keystrokes" || family === "cname" || family === "policy") {
    requireProbe("network");
  }
  if (family === "cname" || family === "policy") requireProbe("adblockLists");
  if (family === "keystrokes") {
    requireProbe("websockets");
    if (!arm.conditions.activeInputProbe || !completedPhaseV3(arm, "active-input") ||
        !Number.isSafeInteger(arm.keystrokes.fieldsTyped) || arm.keystrokes.fieldsTyped < 1) reasons.push("input");
  }
  if (family === "consent" && !completedPhaseV3(arm, "consent-choice")) reasons.push("consent-phase");
  if (family === "policy") {
    requireProbe("cname");
    if (!arm.conditions.policyCheck || !completedPhaseV3(arm, "policy-check") || !arm.policy ||
        arm.policy.truncated || !Number.isSafeInteger(arm.policy.textLength) || arm.policy.textLength < 1) {
      reasons.push("policy-text");
    }
  }
  return reasons;
}

/** The text of a completed document can still be read when the visit
 * missed traffic. A claim-to-service comparison has additional requirements. */
export function hasPolicyText(arm: ScanArmV3) {
  const p = arm.probes.policy;
  return Boolean(arm.conditions.policyCheck && completedPhaseV3(arm, "policy-check") &&
    arm.policy && !arm.policy.truncated && arm.policy.textLength > 0 &&
    p.status === "complete" && !p.omittedCount && !p.reason);
}

/** A lexical check of recorded catalog names doesn't require a filter list.
 * Joint eligibility for the validation study still does. */
export function canCheckPolicyNames(arm: ScanArmV3) {
  return coverageGaps(arm, "policy").every(gap => gap === "adblockLists");
}

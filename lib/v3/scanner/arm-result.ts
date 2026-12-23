import { emptyConsentSummaryV3 } from "../probes/consent-probe";
import {
  formatLoadOutcomeV3,
  type ArmConditionsV3,
  type ComparisonAxisV3,
  type ScanArmV3,
  type ScanPhaseRecordV3
} from "../schema";
import { buildArmSummaryV3 } from "./summary";

type ArmIdentity = {
  armId: string;
  axis?: ComparisonAxisV3;
  label: string;
  targetUrl: string;
  conditions: ArmConditionsV3;
};

type Visit = Omit<ScanArmV3, "armId" | "label" | "conditions" | "summary">;
type ArmEvidence = Pick<Visit,
  "network" | "websockets" | "serviceWorkers" | "cookies" | "storage" | "beacons" |
  "cnameCloaks" | "fingerprinting" | "keystrokes" | "consent" | "policy"
>;

export function emptyArmEvidenceV3(conditions: ArmConditionsV3): ArmEvidence {
  return {
    network: [], websockets: [], serviceWorkers: [], cookies: [], storage: [], beacons: [],
    cnameCloaks: [], fingerprinting: [],
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: emptyConsentSummaryV3(conditions.consentMode),
    policy: null
  };
}

/** No visit evidence exists before setup finishes. Keep the original setup
 * diagnostics distinct from an interruption in a measured phase. */
export function buildUnstartedArmV3(
  options: ArmIdentity,
  probes: ScanArmV3["probes"],
  durationMs: number,
  reason: "arm-deadline-exceeded" | "adblock-engine-unavailable" | "shields-filter-unavailable"
): ScanArmV3 {
  const timeout = reason === "arm-deadline-exceeded";
  const unavailable = { ...probes };
  for (const key of Object.keys(unavailable) as (keyof typeof unavailable)[]) {
    if (key === "adblockLists" && reason === "shields-filter-unavailable") continue;
    if (timeout || probes[key]?.status !== "skipped") unavailable[key] = { status: "unavailable", reason };
  }
  const evidence = emptyArmEvidenceV3(options.conditions);
  return {
    armId: options.armId,
    label: options.label,
    conditions: options.conditions,
    finalUrl: options.targetUrl,
    httpStatus: null,
    loadOutcome: timeout ? "timeout" : "unavailable",
    durationMs,
    phases: [{
      name: "passive-load", startedAtMs: 0, endedAtMs: durationMs,
      status: timeout ? "partial" : "skipped", reason
    }],
    probes: unavailable,
    ...evidence,
    summary: buildArmSummaryV3(evidence)
  };
}

const phaseNames = ["passive-load", "consent-choice", "scroll-interaction", "active-input", "policy-check"] as const;

/** Preserve completed records. A timeout between input and policy occurs in
 * telemetry collection, so policy never started and must read as skipped. */
export function interruptArmPhasesV3(
  phases: readonly ScanPhaseRecordV3[],
  probes: ScanArmV3["probes"],
  startedAtMs: number | null,
  endedAtMs: number
) {
  const records = [...phases];
  const coverage = { ...probes };
  for (const name of phaseNames.slice(records.length)) {
    const active = startedAtMs !== null;
    const status = active ? "partial" : "skipped";
    const key = name === "active-input" ? "keystrokes"
      : name === "consent-choice" ? "consent"
      : name === "policy-check" ? "policy" : null;
    const prior = key && coverage[key];
    const reason = prior && (prior.status === "skipped" || prior.status === "unavailable")
      ? prior.reason : "arm-deadline-exceeded";
    if (key && coverage[key].status === "complete") coverage[key] = { status, reason };
    records.push({ name, startedAtMs: startedAtMs ?? endedAtMs, endedAtMs, status, reason });
    startedAtMs = null;
  }
  return { phases: records, probes: coverage };
}

export function buildMeasuredArmV3(options: ArmIdentity, visit: Visit, firstPartyDomain: string): ScanArmV3 {
  const { loadOutcome, consent } = visit;
  const isConsentLabelArm = options.axis !== undefined
    ? options.axis === "consent-accept" || options.axis === "consent-reject"
    : options.armId === "baseline" || options.armId === "consent-accept" || options.armId === "consent-reject";
  let label = options.label;
  if (isConsentLabelArm && options.conditions.consentMode !== "observe") {
    const accept = options.conditions.consentMode === "accept-all";
    const action = accept ? "Accept All" : "Reject All";
    label = loadOutcome !== "ok"
      ? `Consent: ${action} requested (${formatLoadOutcomeV3(loadOutcome)})`
      : consent.interaction.clicked
        ? `Consent: ${action} clicked`
        : `Consent: ${action} requested (no ${accept ? "accept" : "reject"} control clicked)`;
  }
  return {
    armId: options.armId, label, conditions: options.conditions,
    ...visit,
    summary: buildArmSummaryV3({ ...visit, firstPartyDomain })
  };
}

import { countProbeStatusV3 } from "./count-format";
import { formatProbeReasonV3, hasIncompleteScrollV3, hasUnverifiedDocumentV3, type ScanArmV3 } from "./schema";

/** Raw events remain usable as lower bounds when a negative statement is unavailable. */
export function typingEvidenceV3(arm: ScanArmV3) {
  const { fieldsTyped, discovery, leaks } = arm.keystrokes;
  const phase = arm.phases.filter(p => p.name === "active-input");
  const exercised = Number.isSafeInteger(fieldsTyped) && fieldsTyped > 0 && arm.conditions.activeInputProbe;
  const completed = exercised && phase.length === 1 && phase[0].status === "completed" && !phase[0].reason;
  const covered = completed && !discovery?.limits.length && arm.loadOutcome === "ok" &&
    !hasUnverifiedDocumentV3(arm) && !hasIncompleteScrollV3(arm) &&
    [arm.probes.keystrokes, arm.probes.network, arm.probes.websockets].every(p => countProbeStatusV3(p) === "complete");
  return { exercised, covered, discovery, observed: leaks.length || (covered ? 0 : null) };
}

/** Explain discovery separately from what was observed in the fields that were reached. */
export function typingScopeV3(arm: ScanArmV3): string {
  const { discovery, exercised } = typingEvidenceV3(arm);
  if (arm.probes.keystrokes.reason === "recorded-by-older-scanner") return "";
  if (!arm.conditions.activeInputProbe) return "Typing was disabled for this visit.";
  const lines: string[] = [];
  if (discovery) {
    if (discovery.scenarioSha256) lines.push("Only controls marked for the requested scenario were eligible.");
    if (discovery.limits.length) lines.push("Discovery was incomplete because " + discovery.limits.map(formatProbeReasonV3).join(" and ") + ".");
    if (discovery.searchExcluded) lines.push(`Search or suggestion controls excluded: ${discovery.searchExcluded}.`);
  } else if (exercised) {
    lines.push("This report did not record where field discovery stopped.");
  }
  if (exercised || arm.keystrokes.leaks.length) lines.push("Only qualifying third-party or aliased sends are counted.");
  return lines.join(" ");
}

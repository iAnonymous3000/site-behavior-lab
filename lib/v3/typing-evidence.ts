import { countProbeStatusV3 } from "./count-format";
import { completedPhaseV3, formatProbeReasonV3, visitEvidenceGapsV3, type KeystrokeTransportV3, type ScanArmV3 } from "./schema";

/** The original wire label does not identify the compression format. */
export function typingTransportLabelV3(transport: KeystrokeTransportV3): string {
  return transport === "http-body-gzip" ? "compressed HTTP body" : transport;
}

/** Chromium can emit request headers before the proxy has even resolved
 * the target. On plain HTTP it speaks to that proxy directly. Require a
 * recorded response for the final hop, including an HTTP error response. */
export function unansweredPlainHttpV3(url: string, status: number | null): boolean {
  return /^http:/i.test(url) && !(status !== null && status >= 100 && status <= 999);
}

/** Older reports do not bind a typing finding to one particular request.
 * When an unanswered HTTP attempt could explain a match, retain the attempt
 * but withhold that recipient's HTTP matches. Other hosts and sockets stand. */
export function qualifyLegacyTypingV3(arm: ScanArmV3): ScanArmV3 {
  if (!arm.keystrokes.leaks.length) return arm;
  const uncertain = new Set(arm.network.filter(r => r.phase === "active-input" &&
    !r.shields.blocked && !r.fromServiceWorker && unansweredPlainHttpV3(r.url, r.status)).map(r => r.domain));
  if (!uncertain.size) return arm;
  const leaks = arm.keystrokes.leaks.filter(l => l.transport === "websocket" ||
    l.transport === "websocket-url" || !uncertain.has(l.domain));
  if (leaks.length === arm.keystrokes.leaks.length) return arm;
  const probe = arm.probes.keystrokes;
  return {
    ...arm, keystrokes: { ...arm.keystrokes, leaks },
    summary: { ...arm.summary, keystrokeLeaksCount: leaks.length },
    probes: { ...arm.probes, keystrokes: probe.status === "complete"
      ? { status: "partial", reason: "typing-dispatch-unconfirmed" } : probe }
  };
}

/** Raw events remain usable as lower bounds when a negative statement is unavailable. */
export function typingEvidenceV3(arm: ScanArmV3) {
  const { fieldsTyped, discovery, leaks } = arm.keystrokes;
  const visitGaps = visitEvidenceGapsV3(arm);
  const exercised = Number.isSafeInteger(fieldsTyped) && fieldsTyped > 0 && arm.conditions.activeInputProbe;
  const covered = exercised && completedPhaseV3(arm, "active-input") && !discovery?.limits.length && !visitGaps.length &&
    [arm.probes.keystrokes, arm.probes.network, arm.probes.websockets].every(p => countProbeStatusV3(p) === "complete");
  return { exercised, covered, discovery, visitGaps, observed: leaks.length || (covered ? 0 : null) };
}

/** Only for a visit with fields exercised, no observed sends and incomplete coverage. */
export function incompleteTypingNoticeV3(arm: ScanArmV3): string {
  const { fieldsTyped } = arm.keystrokes;
  const { status, reason } = arm.probes.keystrokes;
  const state = status === "complete" ? "incomplete" : status;
  const detail = reason ? ` (${formatProbeReasonV3(reason)})` : "";
  return `The typing test was ${state}${detail}. The scanner tested ${fieldsTyped} ${fieldsTyped === 1 ? "field" : "fields"}. The transmission count is unknown.`;
}

/** The scope already explains a requested skip. Keep other reasons and observed sends. */
export function typingSummaryV3(arm: ScanArmV3, detail: string): string {
  const scope = typingScopeV3(arm);
  const probe = arm.probes.keystrokes;
  if (!arm.conditions.activeInputProbe && probe.status === "skipped" && probe.reason === "probe-disabled" &&
      arm.keystrokes.fieldsTyped === 0 && !arm.keystrokes.leaks.length) return scope;
  return [detail, scope].filter(Boolean).join(" ");
}

/** Explain discovery separately from what was observed in the fields that were reached. */
export function typingScopeV3(arm: ScanArmV3): string {
  const { discovery, exercised, visitGaps } = typingEvidenceV3(arm);
  if (arm.probes.keystrokes.reason === "recorded-by-older-scanner") return "";
  if (!arm.conditions.activeInputProbe) return "Typing was disabled for this visit.";
  const lines: string[] = [];
  if (visitGaps.includes("load")) {
    const unverified = arm.httpStatus === 200 && ["bot-wall", "consent-wall", "page-unverified"].includes(arm.loadOutcome);
    lines.push(unverified ? "The requested page was not confirmed." : "The initial load did not complete with HTTP 200.");
  }
  if (visitGaps.includes("no-requests")) lines.push("The network trace was empty.");
  if (visitGaps.includes("cache")) lines.push("The scanner could not disable caching.");
  if (discovery) {
    if (discovery.scenarioSha256) lines.push("Only controls marked for the requested scenario were eligible.");
    if (discovery.limits.length) lines.push("Discovery was incomplete because " + discovery.limits.map(formatProbeReasonV3).join(" and ") + ".");
    if (discovery.searchExcluded) lines.push(`The scanner excluded ${discovery.searchExcluded} possible search, suggestion or location ${discovery.searchExcluded === 1 ? "control" : "controls"}.`);
    if (discovery.excludedSearchSends) lines.push(`Excluded ${discovery.excludedSearchSends} matching request ${discovery.excludedSearchSends === 1 ? "address" : "addresses"} at search or location services.`);
  } else if (exercised) {
    lines.push("This report did not record where field discovery stopped.");
  }
  if (exercised) lines.push("The scanner set the value by script and sent input, keyup and change events. It can miss handlers that require keydown, keypress or trusted events.");
  if (exercised || arm.keystrokes.leaks.length) lines.push("Only qualifying third-party or aliased sends are counted.");
  return lines.join(" ");
}

import { canvasTextCounts } from "../canvas-evidence";
import { sha256Hex } from "../sha256";
import { canCheckPolicyNames, hasPolicyText } from "./coverage";
import { checkedConsentSignalsV3 } from "./probes/consent-probe";
import {
  isConsentClickTimeUnavailableV3,
  isPreV36ScannerVersionV3,
  isPreV327ScannerVersionV3,
  isPreV333ScannerVersionV3,
  type ConsentSummaryV3,
  type FingerprintDetectionV3,
  type PolicySummaryV3,
  type ScanArmV3
} from "./schema";

export const SCRIPT_NAME_LIMIT_V3 =
  "A script can choose the name shown in a browser stack. A recorded name alone cannot identify its author or operator.";

export const FINGERPRINT_COUNT_SCOPE_V3 =
  "Counts are grouped by signal for this visit. A listed script domain may account for only part of the activity.";

// The reference observer counts matching canvases or contexts. Only the
// individual method counters describe calls. Older reports can lack them.
function fingerprintActivity({ kind, count, evidence }: FingerprintDetectionV3, earlier: boolean): string[] {
  const matches = `${count} ${count === 1 ? "match" : "matches"}`;
  function calls(value: number, method: string): string {
    return `${value} ${method} call${value === 1 ? "" : "s"}`;
  }
  function withCounters(...methods: [string, unknown][]): string[] {
    const activity = [matches];
    for (const [method, value] of methods) {
      if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) activity.push(calls(value, method));
    }
    return activity;
  }
  switch (kind) {
    case "canvas":
      return [`${count} matching ${count === 1 ? "canvas" : "canvases"}`,
        ...canvasTextCounts(evidence.maxDistinctTextCharacters, evidence.maxTextWriteCalls, earlier)];
    case "canvas-font":
      return withCounters(["measureText", evidence.measureTextCalls]);
    case "webgl":
      return withCounters(
        ["getParameter", evidence.getParameterCalls],
        ["readPixels", evidence.readPixelsCalls]
      );
    case "audio":
      return withCounters(
        ["startRendering", evidence.offlineRenderCalls],
        ["createOscillator", evidence.oscillatorCalls],
        ["createDynamicsCompressor", evidence.compressorCalls],
        ["createAnalyser", evidence.analyserCalls]
      );
    case "webrtc":
      return withCounters(
        ["RTCPeerConnection constructor", evidence.constructorCalls],
        ["createDataChannel", evidence.createDataChannelCalls],
        ["createOffer", evidence.createOfferCalls],
        ["setLocalDescription", evidence.setLocalDescriptionCalls]
      );
    case "webgpu": return [calls(count, "requestAdapter")];
    case "dom-font-enumeration": return [calls(count, "fonts.check")];
    case "mutation-observer-replay": return [calls(count, "observe")];
    case "document-cookie-writes": return [`${count} write attempt${count === 1 ? "" : "s"}`];
    case "client-hints-high-entropy": return [`${count} call${count === 1 ? "" : "s"} requesting high-entropy hints`];
    case "screen-hardware": return [matches];
  }
}

/** The UI and SARIF must make the same claim without changing stored evidence. */
export function describeFingerprintEvidenceV3(fp: FingerprintDetectionV3, scannerVersion: string) {
  if (fp.kind === "client-hints-high-entropy" && isPreV327ScannerVersionV3(scannerVersion)) {
    return {
      activity: [`${fp.count} total Client Hints call${fp.count === 1 ? "" : "s"}`],
      limitation: "This scanner grouped all calls. It did not separate counts, scripts or realms for high-entropy requests.",
      realms: [],
      scriptDomains: []
    };
  }
  return { activity: fingerprintActivity(fp, isPreV333ScannerVersionV3(scannerVersion)), realms: fp.realms, scriptDomains: fp.scriptDomains };
}

/** The location of a control does not establish activation or consent. */
export function rejectControlLabelV3(banner: ConsentSummaryV3["banner"], missing: string): string {
  if (banner.hasFirstLayerReject) return "Found";
  return banner.secondLayerRejectDetected === true ? "Found in settings" : missing;
}

/** Use the public view. A click and the signals read afterward are separate observations. */
export function describeConsentEvidenceV3(consent: ConsentSummaryV3): string {
  const { mode, interaction, verification } = consent;
  if (mode === "observe") return "The scanner requested no consent choice.";
  const control = mode === "accept-all" ? "Accept All" : "Reject All";
  if (verification.reason === "recorded-by-older-scanner" && !interaction.clicked) {
    return "The result of the consent check is withheld for this scanner version.";
  }
  if (!interaction.clicked) return `The scanner recorded no activation of the ${control} control.`;
  if (!interaction.attempted || !(interaction.layer === 1 || (interaction.layer === 2 && mode === "reject-all"))) {
    return `The recorded details cannot confirm whether the scanner activated the ${control} control.`;
  }
  const activated = `The scanner activated the ${control} control.`;
  if (isConsentClickTimeUnavailableV3(consent)) {
    return `${activated} The choice could not be verified because the click time could not be read.`;
  }
  if (verification.reason === "recorded-by-older-scanner") {
    return `${activated} Consent verification is withheld for this scanner version.`;
  }
  const verdict = verification.consistency;
  if ((verdict === "verified" || verdict === "contradicted") && typeof interaction.clickedAtMs === "number" &&
      checkedConsentSignalsV3(mode, verification, interaction.clickedAtMs, verdict)) {
    return verdict === "verified"
      ? `${activated} The observed signals matched the choice. Whether the site registered it is unknown.`
      : `${activated} The scanner flagged a conflict between the choice and the observed signals.`;
  }
  return `${activated} The scanner could not establish whether the site registered the choice.`;
}

/** Older captures counted string units or assigned zero to names without values. */
export function describeUnknownStorageSizesV3(arm: ScanArmV3, scannerVersion: string): string {
  const legacy = isPreV36ScannerVersionV3(scannerVersion);
  const unknown = arm.storage.filter((entry) => legacy || entry.valueBytes == null ||
    entry.area === "indexedDB" || entry.area === "cacheStorage").length;
  return unknown
    ? `The UTF-8 value size is unknown for ${unknown} of ${arm.storage.length} recorded storage entries.`
    : "";
}

/** Keep the question about a document separate from comparing it with the visit. */
export function policyReading(arm: ScanArmV3) {
  const policy = arm.policy;
  const readable = policy && hasPolicyText(arm);
  const passages = readable ? policy.claims : [];
  const review = readable ? policy.passagesForReview ?? [] : [];
  const comparable = canCheckPolicyNames(arm);
  const summary = !readable ? "This visit cannot support a complete policy check."
    : [
        passages.length ? "The scanner matched wording on one page. Check its scope and exceptions."
          : "No unqualified wording matched the narrow checks for cookies, selling or sharing data, and GPC. The notice may discuss them in other words.",
        review.length ? "Other wording may qualify or contradict the passages marked for review." : "",
        comparable ? "" : "The visit lacks the coverage needed to compare the notice with observed services."
      ].filter(Boolean).join(" ");
  return { comparable, summary, passages, review };
}

/** For human-readable exports of a redacted visit only. */
export function policyEvidenceLines(arm: ScanArmV3) {
  const reading = policyReading(arm);
  return [
    ...reading.passages.map(p => "“" + p.quote + "”" + (p.offset === undefined ? "" : " · offset " + p.offset)),
    ...reading.review.map(p => "For review only · “" + p.quote + "” · offset " + p.offset)
  ];
}

export function printPolicyEvidence(arm: ScanArmV3, escape: (s: string) => string) {
  if (!arm.policy) return "";
  const entries = policyEvidenceLines(arm);
  return `<h2>${entries.length ? "Policy excerpts" : "Policy check"}</h2>
    <p>${escape(policyReading(arm).summary)} This visit cannot establish compliance.</p>
    ${entries.length ? "<ul>" + entries.map(item => "<li>" + escape(item) + "</li>").join("") + "</ul>" : ""}
    ${arm.policy.textSha256 ? "<p>Captured text SHA-256 · " + escape(arm.policy.textSha256) + "</p>" : ""}`;
}

/** Compare visible text independently obtained by the reader. Never fetch the
 * policy, serialize its body, accept a matching substring or infer authorship. */
export function verifyPolicyText(policy: PolicySummaryV3, text: string) {
  if (!policy.textSha256 || policy.truncated) return "unavailable";
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length !== policy.textLength || sha256Hex(normalized) !== policy.textSha256) return "different";
  return [...policy.claims, ...(policy.passagesForReview ?? [])].every(p =>
    p.offset !== undefined && normalized.slice(p.offset, p.offset + p.quote.length) === p.quote)
    ? "match" : "passage-mismatch";
}

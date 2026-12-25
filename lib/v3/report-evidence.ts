import { canvasTextCounts } from "../canvas-evidence";
import { checkedConsentSignalsV3 } from "./probes/consent-probe";
import {
  isConsentClickTimeUnavailableV3,
  isPreV36ScannerVersionV3,
  isPreV327ScannerVersionV3,
  isPreV333ScannerVersionV3,
  type ConsentSummaryV3,
  type FingerprintDetectionV3,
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

/** Print complete excerpts from the redacted source without promoting a classification to a promise. */
export function policyExcerptsV3(arm: ScanArmV3): string[] {
  if (!arm.policy || arm.policy.truncated || arm.probes.policy.status !== "complete") return [];
  return arm.policy.claims.flatMap(({ quote }) =>
    typeof quote === "string" && quote.trim() ? [quote.trim()] : []);
}

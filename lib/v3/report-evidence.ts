import { checkedConsentSignalsV3 } from "./probes/consent-probe";
import {
  isConsentClickTimeUnavailableV3,
  isPreV36ScannerVersionV3,
  type ConsentSummaryV3,
  type ScanArmV3
} from "./schema";

/** Use the public view. A click and the signals read afterward are separate observations. */
export function describeConsentEvidenceV3(consent: ConsentSummaryV3): string {
  const { mode, interaction, verification } = consent;
  if (mode === "observe") return "The scanner requested no consent choice.";
  const control = mode === "accept-all" ? "Accept All" : "Reject All";
  if (verification.reason === "recorded-by-older-scanner" && !interaction.clicked) {
    return "The result of the consent check is withheld for this scanner version.";
  }
  if (!interaction.clicked) return `The scanner recorded no activation of the ${control} control.`;
  const activated = `The scanner activated the ${control} control.`;
  if (isConsentClickTimeUnavailableV3(consent)) {
    return `${activated} The choice could not be verified because the click time could not be read.`;
  }
  if (verification.reason === "recorded-by-older-scanner") {
    return `${activated} Consent verification is withheld for this scanner version.`;
  }
  if (interaction.attempted && typeof interaction.clickedAtMs === "number" &&
      checkedConsentSignalsV3(mode, verification, interaction.clickedAtMs)) {
    return `${activated} The observed signals matched the choice. Whether the site registered it is unknown.`;
  }
  if (verification.consistency === "contradicted") {
    return `${activated} The scanner flagged a conflict between the choice and the observed signals.`;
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

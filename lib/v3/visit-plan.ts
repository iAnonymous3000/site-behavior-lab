/** The effective visit settings are shared by the collector and response readers. */
import { distinctV3ComparisonAxes } from "./comparison-limits";
import type {
  ArmConditionsV3, ComparisonAxisV3, ConsentModeV3, ScanDeviceV3, ScanRegionIdV3, ShieldsModeV3
} from "./schema";

export type ScanRequestV3 = {
  url: string;
  device?: ScanDeviceV3;
  gpcEnabled?: boolean;
  shieldsMode?: ShieldsModeV3;
  consentMode?: ConsentModeV3;
  scrollCheck?: boolean;
  activeInputProbe?: boolean;
  policyCheck?: boolean;
  /** Optional comparison arms executed concurrently alongside the lead arm. */
  comparisons?: readonly ComparisonAxisV3[];
  locale?: string;
  timezone?: string;
  egressRegion?: string;
  acquisition?: "live-api" | "cli" | "ci-corpus" | "watch";
};

export type RegionalEgressProfileV3 = {
  region: Exclude<ScanRegionIdV3, "auto">;
  label: string;
  locale: string;
  timezone: string;
  regulatoryContext: string;
};

export const REGIONAL_EGRESS_PROFILES_V3: Readonly<Record<Exclude<ScanRegionIdV3, "auto">, RegionalEgressProfileV3>> = {
  "us-east": {
    region: "us-east",
    label: "United States (East)",
    locale: "en-US",
    timezone: "America/New_York",
    regulatoryContext: "US / CCPA / GPC"
  },
  "eu-central": {
    region: "eu-central",
    label: "European Union (Frankfurt)",
    locale: "de-DE",
    timezone: "Europe/Berlin",
    regulatoryContext: "EU / GDPR / ePrivacy"
  },
  "ap-northeast": {
    region: "ap-northeast",
    label: "Asia-Pacific (Tokyo)",
    locale: "ja-JP",
    timezone: "Asia/Tokyo",
    regulatoryContext: "APAC / APPI"
  }
};

/**
 * Resolve matching locale & timezone for a regional profile request.
 *
 * Security / provenance invariant: `egressRegion` is ONLY set when
 * `verifiedEgress: true` (i.e. dispatched to an authenticated regional worker
 * physically located in that region) — client locale/timezone emulation MUST
 * NEVER fabricate physical egress geography in SHA-256-digested reports.
 */
export function applyRegionalProfileV3(
  request: ScanRequestV3,
  region: ScanRegionIdV3 = "auto",
  options?: { verifiedEgress?: boolean }
): ScanRequestV3 {
  if (region === "auto") return request;
  const profile = REGIONAL_EGRESS_PROFILES_V3[region];
  return {
    ...request,
    ...(options?.verifiedEgress ? { egressRegion: profile.region } : { egressRegion: undefined }),
    locale: request.locale ?? profile.locale,
    timezone: request.timezone ?? profile.timezone
  };
}

export function planVisitArmsV3(request: ScanRequestV3) {
  const leadConditions: ArmConditionsV3 = {
    device: request.device ?? "desktop",
    gpcEnabled: request.gpcEnabled ?? false,
    shieldsMode: request.shieldsMode ?? "off",
    consentMode: request.consentMode ?? "observe",
    scrollCheck: request.scrollCheck ?? true,
    activeInputProbe: request.activeInputProbe ?? true,
    policyCheck: request.policyCheck ?? true
  };

  const leadLabel =
    leadConditions.consentMode === "accept-all"
      ? "Consent: Accept All"
      : leadConditions.consentMode === "reject-all"
        ? "Consent: Reject All"
        : "Baseline visit";
  const armSpecs: { armId: string; label: string; axis?: ComparisonAxisV3; conditions: ArmConditionsV3 }[] = [
    { armId: "baseline", label: leadLabel, conditions: leadConditions }
  ];

  for (const axis of distinctV3ComparisonAxes(request.comparisons, leadConditions)) {
    if (axis === "shields-standard") {
      armSpecs.push({
        armId: "shields-standard",
        label: "Brave Shields (Standard)",
        axis,
        conditions: { ...leadConditions, shieldsMode: "standard", policyCheck: false }
      });
    } else if (axis === "shields-aggressive") {
      armSpecs.push({
        armId: "shields-aggressive",
        label: "Brave Shields (Aggressive)",
        axis,
        conditions: { ...leadConditions, shieldsMode: "aggressive", policyCheck: false }
      });
    } else if (axis === "gpc") {
      armSpecs.push({
        armId: "gpc-enabled",
        label: "Global Privacy Control (Sec-GPC: 1)",
        axis,
        conditions: { ...leadConditions, gpcEnabled: true, policyCheck: false }
      });
    } else if (axis === "consent-accept") {
      armSpecs.push({
        armId: "consent-accept",
        label: "Consent: Accept All",
        axis,
        conditions: { ...leadConditions, consentMode: "accept-all", policyCheck: false }
      });
    } else if (axis === "consent-reject") {
      armSpecs.push({
        armId: "consent-reject",
        label: "Consent: Reject All",
        axis,
        conditions: { ...leadConditions, consentMode: "reject-all", policyCheck: false }
      });
    }
  }
  return armSpecs;
}

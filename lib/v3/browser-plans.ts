import type { ComparisonAxisV3, ScanRegionIdV3 } from "./schema";

// All entry points start with the same signal-free baseline. Changing a
// synthetic visit never changes a visitor's own browser preference.
const common = { device: "desktop", region: "auto", activeInputProbe: false, gpcEnabled: false } as const;
export const SINGLE_VISIT_DEFAULTS = {
  ...common, compareGpc: false, compareShields: false, shieldsStrength: "standard"
} as const;
export const COMPARISON_DEFAULTS = {
  ...common, comparisons: ["shields-standard", "gpc"] as const satisfies readonly ComparisonAxisV3[]
} as const;

/** A language and time zone describe the browser profile. The scanner
 * records physical egress separately when it can verify the region. */
export const BROWSER_PROFILE_LABELS: Record<ScanRegionIdV3, string> = {
  auto: "English (US), New York time",
  "us-east": "English (US), New York time",
  "eu-central": "German, Berlin time",
  "ap-northeast": "Japanese, Tokyo time"
};

import type { ComparisonAxisV3, ScanRegionIdV3 } from "./schema";

// Both forms start with passive typing settings. The single visit requests
// GPC by default. Comparisons need an untreated baseline to vary that signal.
const common = { device: "desktop", region: "auto", activeInputProbe: false } as const;
export const SINGLE_VISIT_DEFAULTS = {
  ...common, gpcEnabled: true, compareGpc: false, compareShields: false, shieldsStrength: "standard"
} as const;
export const COMPARISON_DEFAULTS = {
  ...common, gpcEnabled: false, comparisons: ["shields-standard", "gpc"] as const satisfies readonly ComparisonAxisV3[]
} as const;

/** A language and time zone describe the browser profile. The scanner
 * records physical egress separately when it can verify the region. */
export const BROWSER_PROFILE_LABELS: Record<ScanRegionIdV3, string> = {
  auto: "English (US), New York time",
  "us-east": "English (US), New York time",
  "eu-central": "German, Berlin time",
  "ap-northeast": "Japanese, Tokyo time"
};

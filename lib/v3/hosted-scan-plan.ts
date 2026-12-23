import { parseStrictJson, StrictJsonError } from "../strict-json";
import { LIVE_SCAN_CONTRACT_V3, LIVE_UPDATE_MESSAGE } from "./live-contract";
import { normalizeHttpUrlInput, supportsReportHostname } from "../url-normalization";
import { distinctV3ComparisonAxes, isV3ComparisonAxis, tooManyV3ComparisonsMessage, v3MaxComparisons } from "./comparison-limits";

// Both hosted admission points use the same parser. Keep historical evidence
// and controlled research protocols readable even when a new visit is refused.
const options = new Set([
  "url", "device", "region", "visibility", "shieldsMode", "consentMode", "comparisons", "turnstileToken", "requestId",
  "gpcEnabled", "scrollCheck", "activeInputProbe", "policyCheck", "receiptVersion", "expectedScannerVersion",
  // The fixed synthetic monitor sends the three legacy flags, all false.
  "compareGpc", "compareShields", "compareConsent"
]);

export const OBSERVE_ONLY = "Hosted scans observe consent controls only. Automatic consent actions are unavailable.";

function rejected(message: string, status = 400, cause: "invalid-url" | "request-rejected" = "request-rejected") {
  return { ok: false, message, status, cause } as const;
}

export function parseHostedScanPlan(body: string, operator: boolean) {
  let input: unknown;
  try {
    input = parseStrictJson(body);
  } catch (error) {
    if (error instanceof StrictJsonError && error.reason === "duplicate-key") {
      return rejected("Request body must use unique field names.");
    }
    return rejected("Request body must be valid JSON.");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return rejected("Expected a scan request object.");
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some(key => !options.has(key))) return rejected("Unrecognized scan option.");
  if (typeof raw.url !== "string") return rejected("A valid http(s) URL is required.", 400, "invalid-url");
  const address = normalizeHttpUrlInput(raw.url);
  if (!address.ok) return rejected(address.message, 400, "invalid-url");
  if (!supportsReportHostname(address.url.hostname)) {
    return rejected("Use a DNS hostname or a public IPv4 address for this report.", 400, "invalid-url");
  }
  for (const key of ["gpcEnabled", "scrollCheck", "activeInputProbe", "policyCheck"]) {
    if (key in raw && typeof raw[key] !== "boolean") return rejected(`${key} must be a boolean.`);
  }
  for (const key of ["compareGpc", "compareShields", "compareConsent"]) {
    if (key in raw && raw[key] !== false) return rejected(key === "compareConsent" ? OBSERVE_ONLY : "Use comparisons to request a comparison.");
  }
  if ("requestId" in raw && (typeof raw.requestId !== "string" || !/^[a-f0-9]{32}$/.test(raw.requestId))) {
    return rejected("Invalid request identifier.");
  }
  // A browser that needs a receipt must be able to use it before we
  // authorize a visit. Plain API and monitor calls do not request one.
  if ("requestId" in raw || "receiptVersion" in raw || "expectedScannerVersion" in raw) {
    if (!("requestId" in raw) || raw.receiptVersion !== LIVE_SCAN_CONTRACT_V3.receiptVersion ||
        raw.expectedScannerVersion !== LIVE_SCAN_CONTRACT_V3.scannerVersion) {
      return rejected(LIVE_UPDATE_MESSAGE, 409);
    }
  }
  if ("turnstileToken" in raw && typeof raw.turnstileToken !== "string") return rejected("Invalid Turnstile token.");
  const { device = "desktop", region = "auto", visibility = "unlisted", shieldsMode = "off", comparisons = [] } = raw;
  if (device !== "desktop" && device !== "mobile") return rejected("Invalid device.");
  if (region !== "auto" && region !== "us-east" && region !== "eu-central" && region !== "ap-northeast") return rejected("Invalid region.");
  if (visibility !== "public" && visibility !== "corpus" && visibility !== "unlisted") return rejected("Invalid visibility.");
  if (visibility !== "unlisted" && !operator) return rejected("Public and curated corpus indexing require operator authorization; unauthenticated scans are unlisted.", 403);
  if (shieldsMode !== "off" && shieldsMode !== "standard" && shieldsMode !== "aggressive") return rejected("Invalid shieldsMode.");
  if (!Array.isArray(comparisons) || !comparisons.every(isV3ComparisonAxis)) return rejected("Invalid comparisons. Choose supported comparison axes.");
  const axes = distinctV3ComparisonAxes(comparisons, raw);
  const limit = v3MaxComparisons(operator);
  if (axes.length > limit) return rejected(tooManyV3ComparisonsMessage(limit));
  if (("consentMode" in raw && raw.consentMode !== "observe") ||
      comparisons.some(axis => axis === "consent-accept" || axis === "consent-reject")) return rejected(OBSERVE_ONLY);

  return {
    ok: true, raw, region, visibility,
    request: {
      url: raw.url.trim(), device, gpcEnabled: raw.gpcEnabled === true, shieldsMode,
      consentMode: "observe", scrollCheck: raw.scrollCheck !== false,
      activeInputProbe: raw.activeInputProbe === true, policyCheck: raw.policyCheck !== false,
      comparisons: axes, acquisition: "live-api"
    }
  } as const;
}

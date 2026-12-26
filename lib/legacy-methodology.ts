/**
 * Dependency-free v1 methodology identity.
 *
 * Frozen v1 has no dedicated methodologyVersion field. New Node reports put a
 * stable token in scannerDisclosure, while older reports are one explicit
 * unspecified cohort. This is a compatibility label, not authentication: v1
 * remains legacy-derived and self-reported.
 */

// The v3 scanner also records these two versions in provenance.engineVersions.
export const NODE_ADBLOCK_ENGINE_VERSION = "adblock-rust-0.13.11";
export const NODE_PLAYWRIGHT_VERSION = "1.66.1";
export const NODE_SHIELDS_REQUEST_CONTEXT_VERSION = `shields-request-context-v2-${NODE_ADBLOCK_ENGINE_VERSION}-request-method-v1`;
// fingerprint-surface-v2 (node-detectors-v11) names the surface the
// fingerprint observer reads: OffscreenCanvas 2D work in the page, and canvas,
// font and WebGL work inside every dedicated worker the page starts. Reaching
// the workers changes the visit in every arm, baseline included: the scanner's
// DevTools channel holds each dedicated worker paused before its first
// statement while the observer is installed, which delays each worker start
// by a few milliseconds. A worker whose evidence cannot be read in full, and
// any shared worker the scanner's DevTools channel sees the page start, now
// carry a fixed v1 line that censors the run's fingerprinting evidence; a
// visit without that channel cannot see a shared worker start and carries no
// line for one. The earlier surface, page canvases only,
// was unnamed, so only the revision carries a component, as with
// gpc-worker-application-v2. r2 names the worker realm separately, as
// worker-fingerprint-v1.
export const NODE_SCANNER_METHODOLOGY_VERSION =
  `${NODE_SHIELDS_REQUEST_CONTEXT_VERSION}-playwright-${NODE_PLAYWRIGHT_VERSION}+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2`;
export const LEGACY_V1_METHODOLOGY_UNSPECIFIED = "legacy-v1-methodology-unspecified";

const METHODOLOGY_TOKEN = /\bmethodology\s+([a-z0-9]+(?:[._+-][a-z0-9]+)*)\b/gi;
const RAW_METHODOLOGY_TOKEN = /^[a-z0-9]+(?:[._+-][a-z0-9]+)*$/i;
const PLAYWRIGHT_VERSION_COMPONENT = /(?:^|-)playwright-(\d+\.\d+\.\d+)(?=$|\+)/g;
// The leading component NODE_SHIELDS_REQUEST_CONTEXT_VERSION writes. Anchored,
// because the producer only ever puts it first, and bounded after
// `request-method-v1` so a later `-v10` revision cannot pass for it.
const ADBLOCK_ENGINE_COMPONENT = /^shields-request-context-v2-(adblock-rust-\d+\.\d+\.\d+)-request-method-v1(?=$|[-+])/;

export function legacyV1MethodologyIdentity(scannerDisclosure: string | undefined): string {
  // The public-redaction sentinel contains the English words "Methodology
  // metadata" but carries no methodology identity. It must join the explicit
  // unspecified cohort, never create a misleading cohort named "metadata".
  if (/^Methodology metadata was invalid and was removed at the public boundary\.$/i.test(scannerDisclosure ?? "")) {
    return LEGACY_V1_METHODOLOGY_UNSPECIFIED;
  }
  const match = [...(scannerDisclosure ?? "").matchAll(METHODOLOGY_TOKEN)];
  return match.length === 1
    ? match[0]?.[1]?.toLowerCase() ?? LEGACY_V1_METHODOLOGY_UNSPECIFIED
    : LEGACY_V1_METHODOLOGY_UNSPECIFIED;
}

/** Exact Playwright identity only when the report's own provenance records it. */
export function recordedPlaywrightVersion(provenance: string | undefined): string | null {
  const methodology = recordedMethodology(provenance);
  if (!methodology) return null;
  const versions = [...methodology.matchAll(PLAYWRIGHT_VERSION_COMPONENT)];
  return versions.length === 1 ? versions[0]?.[1] ?? null : null;
}

/**
 * Exact adblock engine identity only when the report's own provenance records
 * it. Frozen v1 has no engine field; its methodology token is the only place a
 * v1 report names the engine its Brave-list matches ran on.
 */
export function recordedAdblockEngineVersion(provenance: string | undefined): string | null {
  const methodology = recordedMethodology(provenance);
  if (!methodology) return null;
  return ADBLOCK_ENGINE_COMPONENT.exec(methodology)?.[1] ?? null;
}

/** A raw methodology, or the single methodology token a disclosure carries. */
function recordedMethodology(provenance: string | undefined): string | null {
  if (!provenance) return null;
  const methodologyTokens = [...provenance.matchAll(METHODOLOGY_TOKEN)];
  const methodology = RAW_METHODOLOGY_TOKEN.test(provenance)
    ? provenance
    : methodologyTokens.length === 1
      ? methodologyTokens[0]?.[1]
      : null;
  return methodology || null;
}

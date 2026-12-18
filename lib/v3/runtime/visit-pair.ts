import { parseReportExpiryMsV3 } from "../report-expiry";
import type { ScanReportV3 } from "../schema";

/** A caller must name both complete, public origin/path pairs. No wildcards. */
export type PageMappingV3 = Readonly<{ baseline: string; current: string }>;

function page(raw: string): string | null {
  try {
    const u = new URL(raw);
    return /^(http|https):$/.test(u.protocol) && !u.username && !u.password && !u.search && !u.hash
      ? u.origin + u.pathname : null;
  } catch {
    return null;
  }
}

export function pageMappingV3(baseline: string, current: string): PageMappingV3 {
  const from = page(baseline);
  const to = page(current);
  if (!from || !to || new URL(from).origin === new URL(to).origin) {
    throw new Error("Use two explicit HTTP(S) pages on different origins without credentials, queries or fragments.");
  }
  return { baseline: from, current: to };
}

// The order of arguments alone cannot establish identity or chronology.
// Keep the measurements available even when all directional claims are withheld.
export function visitPairIssuesV3(previous: ScanReportV3, current: ScanReportV3, mapping?: PageMappingV3) {
  const reasons: string[] = [];
  const from = page(previous.targetUrl);
  const to = page(current.targetUrl);
  const left = page(previous.leadArm.finalUrl);
  const right = page(current.leadArm.finalUrl);
  if (!(parseReportExpiryMsV3(previous.scannedAt) < parseReportExpiryMsV3(current.scannedAt))) {
    reasons.push("The current visit must be strictly later than the baseline. Check the capture times and file order.");
  }
  if (mapping) {
    if (!from || !to || from !== mapping.baseline || to !== mapping.current ||
        new URL(from).origin === new URL(to).origin || left !== from || right !== to) {
      reasons.push("The requested pages and final pages must exactly match both sides of the declared environment mapping.");
    }
  } else {
    if (!from || from !== to || previous.canonicalDomain.toLowerCase() !== current.canonicalDomain.toLowerCase()) {
      reasons.push("The visits targeted different pages or different domains. An environment comparison requires an explicit page mapping.");
    }
    if (!left || left !== right) reasons.push("The visits ended on different or unknown final pages.");
  }
  if (!left || !right || left !== page(previous.finalUrl) || right !== page(current.finalUrl)) {
    reasons.push("The reported final pages are unavailable or disagree with the recorded lead visits.");
  }
  const a = previous.provenance, b = current.provenance;
  if (a.acquisition !== b.acquisition) reasons.push("The reports came from different acquisition methods.");
  if (a.egressRegion !== b.egressRegion) reasons.push("The visits used different egress regions.");
  if (a.engineVersions.chromium !== b.engineVersions.chromium || a.engineVersions.playwright !== b.engineVersions.playwright ||
      a.engineVersions.adblockRust !== b.engineVersions.adblockRust) {
    reasons.push("The browser, automation or blocking engine changed between visits.");
  }
  if (previous.leadArm.keystrokes.discovery?.scenarioSha256 !== current.leadArm.keystrokes.discovery?.scenarioSha256) {
    reasons.push("The visits used different typing scenarios.");
  }
  const hidden = a.pageIdentityReduced || b.pageIdentityReduced || [left, right, from, to].some(v =>
    v && /\[(?:redacted|truncated)[^\]]*\]/i.test(v));
  if (a.scenarioSha256 !== b.scenarioSha256 || (hidden && (!a.scenarioSha256 || !b.scenarioSha256))) {
    reasons.push("The two visits need the same declared scenario to compare a reduced or differently labelled page identity.");
  }
  return reasons;
}

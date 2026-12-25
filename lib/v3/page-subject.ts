import { googleCollectionRouteV3 } from "./google-beacon";
import { POLICY_SHELL_SUSPECT_MAX_CHARS } from "../privacy-policy";
import { isPrivacyTopicPathV3 } from "./probes/policy-probe";
import { ambiguous, TAG_MANAGER, tagManagerResponse } from "./policy-names";
import { entityPolicyAliasesV3 } from "./entity-catalog";
import { qualifyLegacyTypingV3 } from "./typing-evidence";
import { fingerprintCoverageV3, resolveBeaconCoverageV3 } from "./count-format";
import { extractAllArmEntitiesWithOwnershipV3, summarizeArmEntitiesV3, visitFirstPartyV3 } from "./entity-evidence";
import { countThirdPartyTrackingRequestsV3, recomputeContactedNetworkCountsV3, recordedShieldsCountsV3 } from "./visit-evidence";
import { proxyInterruptionV3, hasSimulatedPreflightsV3, isPreV37ScannerVersionV3, isPreV321ScannerVersionV3, isPreV323ScannerVersionV3, isPreV331ScannerVersionV3, isPreV332ScannerVersionV3, isPreV329ScannerVersionV3, isPreV333ScannerVersionV3, isTrackingServiceCategoryV3, type ScanArmV3 } from "./schema";

const legacyPixelDefaults = new Map([
  ["google-ads", "Remarketing"], ["x-adsct", "Conversion tracking"],
  ["linkedin-insight", "PageView"], ["snap-pixel", "PAGE_VIEW"],
  ["pinterest-tag", "pagevisit"], ["bing-uet", "PageLoad"], ["reddit-pixel", "PageVisit"]
]);

// Older summaries retain no body shape. Positive fields remain usable,
// but we cannot establish that every event and identity was readable.
const legacyPayloadFormats = new Set(["adobe-web-sdk", "snap-pixel", "tiktok-pixel"]);
const legacyEvent = (format: string, name: string) =>
  name === legacyPixelDefaults.get(format) || (format === "x-adsct" && name === "Purchase");

type DocumentRow = {
  resourceType: string;
  status: number | null;
  responseHeaders: { setCookieCount?: number };
  encodedBytes: number;
  redirectChain: readonly string[];
};

/** A small transfer is a reason to check the rendered subject, never
 * evidence by itself that a site blocked the browser. */
function singleSmallDocumentV3(rows: readonly DocumentRow[]): boolean {
  if (rows.length !== 1) return false;
  const [row] = rows;
  return row.resourceType === "document" && row.status === 200 &&
    Number.isSafeInteger(row.encodedBytes) && row.encodedBytes > 0 && row.encodedBytes <= 2_048;
}

export function lacksPageContentV3(text: string): boolean {
  const visible = text.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").trim().replace(/\s+/g, " ");
  return !visible || /^(?:loading|redirecting|please wait|(?:please )?enable javascript(?: to continue)?)[.!… ]*$/i.test(visible);
}

/** Even a legible message can be a step that sets state before the
 * destination loads. Without a further request we cannot distinguish that
 * from a small, working page that also sets cookies. Never infer a block. */
export function minimalDocumentIssueV3(rows: readonly DocumentRow[], lacksContent: boolean) {
  if (!singleSmallDocumentV3(rows)) return null;
  if (lacksContent) return "minimal-document-shell";
  return (rows[0].responseHeaders?.setCookieCount ?? 0) > 0 ? "minimal-document-state" : null;
}

/** Earlier than 3.23 the browser did not check for visible content.
 * The response header count also lets us qualify 3.23 captures without
 * retaining page text or changing the original JSON. */
export function qualifyPageSubjectV3(arm: ScanArmV3, scannerVersion: string): ScanArmV3 {
  if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200 || arm.probes.network.status !== "complete") return arm;
  const reason = isPreV323ScannerVersionV3(scannerVersion)
    ? singleSmallDocumentV3(arm.network) ? "minimal-document-unverified" : null
    : minimalDocumentIssueV3(arm.network, false);
  if (!reason) return arm;
  return {
    ...arm, loadOutcome: "page-unverified",
    phases: arm.phases.map(phase => phase.name === "passive-load"
      ? { ...phase, status: "partial", reason } : phase)
  };
}

// 3.29–3.32 kept no alias rule text. A generic ping match could have
// generated the label, so retain the request but withhold that inference.
function qualifyAliasPings(arm: ScanArmV3, version: string, catalogDigest?: string): ScanArmV3 {
  if (!arm.cnameCloaks.length || isPreV329ScannerVersionV3(version) || !isPreV333ScannerVersionV3(version)) return arm;
  const pings = new Set<string>();
  for (const row of arm.network) {
    if (row.resourceType !== "ping" || row.fromServiceWorker) continue;
    if (!row.shields.blocked) pings.add(row.domain.replace(/\.$/, ""));
    for (const hop of row.redirectChain) {
      const url = URL.parse(hop);
      if (url) pings.add(url.hostname.replace(/\.$/, ""));
    }
  }
  const uncertain = new Set(arm.cnameCloaks.filter(c => c.shieldsMatched &&
    !isTrackingServiceCategoryV3(c.entity.category) && pings.has(c.host)).map(c => c.host));
  if (!uncertain.size) return arm;
  const cnameCloaks = arm.cnameCloaks.filter(c => !uncertain.has(c.host));
  const leaks = arm.keystrokes.leaks.filter(l => !l.cnameTarget || !uncertain.has(l.domain));
  const probes = { ...arm.probes };
  for (const key of ["cname", "keystrokes"] as const) {
    if (probes[key].status === "complete") probes[key] = { status: "partial", reason: "alias-filter-unverified" };
  }
  const entities = extractAllArmEntitiesWithOwnershipV3({
    network: arm.network, firstPartyDomain: visitFirstPartyV3(arm, ""), cnameCloaks, catalogDigest
  });
  return {
    ...arm, probes, cnameCloaks, keystrokes: { ...arm.keystrokes, leaks },
    summary: { ...arm.summary, ...summarizeArmEntitiesV3(entities),
      cnameCloaksCount: cnameCloaks.length, keystrokeLeaksCount: leaks.length }
  };
}

// Playwright answered these locally. Any later sends remain observations,
// but the server might have denied permission in an ordinary browser.
function qualifyPermissionChecks(arm: ScanArmV3, version: string, catalogDigest?: string): ScanArmV3 {
  if (!hasSimulatedPreflightsV3(arm, version)) return arm;
  // Keep row positions stable for evidence pointers and local inspection.
  const network = arm.network.map(r => r.method === "OPTIONS" && r.initiator?.type === "preflight"
    ? { ...r, preflightAnsweredLocally: true as const, entity: null } : r);
  const simulatedPreflights = network.filter(row => row.preflightAnsweredLocally).length;
  if (!simulatedPreflights) return arm;
  // Stored typing matches lack request IDs. A preflight repeats the URL,
  // including its query, but never transmits the POST body.
  const uncertain = new Set(arm.network.filter(r => r.method === "OPTIONS" && r.initiator?.type === "preflight" &&
    r.phase === "active-input").map(r => r.domain));
  const leaks = arm.keystrokes.leaks.filter(l => l.transport !== "http-url" || !uncertain.has(l.domain));
  const firstPartyDomain = visitFirstPartyV3(arm, "");
  const entities = extractAllArmEntitiesWithOwnershipV3({ ...arm, network, firstPartyDomain, catalogDigest });
  const probes = { ...arm.probes };
  for (const key of ["network", "beacons", "keystrokes", "cname"] as const) {
    if (probes[key].status === "complete") probes[key] = { status: "partial", reason: "simulated-preflight" };
  }
  probes.network = { ...probes.network, simulatedPreflights };
  return {
    ...arm, network, probes, keystrokes: { ...arm.keystrokes, leaks },
    summary: {
      ...arm.summary, keystrokeLeaksCount: leaks.length,
      ...recomputeContactedNetworkCountsV3(network, firstPartyDomain),
      ...summarizeArmEntitiesV3(entities), ...recordedShieldsCountsV3({ network }),
      trackingRequests: countThirdPartyTrackingRequestsV3(network, firstPartyDomain, catalogDigest)
    }
  };
}

// The previous search retained neither the matched token nor the full text.
const expandedPolicyNames = new Set([
  "Meta Pixel / Facebook", "Microsoft Advertising", "Amazon Ads", "X (Twitter)", "Snap",
  "Awin affiliate network", "AppLovin / Adjust", "Twilio Segment", "Plausible"
]);
function qualifyPolicyNames(arm: ScanArmV3, earlier: boolean): ScanArmV3 {
  const p = arm.policy;
  if (!p) return arm;
  const unknown = earlier && p.nameMatching !== "service-specific-v2" ? [
    ...p.mentionedEntities.filter(n => entityPolicyAliasesV3(n).some(ambiguous)),
    ...p.unmentionedEntities.filter(n => expandedPolicyNames.has(n))
  ] : [];
  if ((p.mentionedEntities.includes(TAG_MANAGER) || p.unmentionedEntities.includes(TAG_MANAGER)) &&
      !arm.network.some(tagManagerResponse)) unknown.push(TAG_MANAGER);
  if (!unknown.length) return arm;
  const withheld = new Set([...(p.uncertainEntities ?? []), ...unknown]);
  return {
    ...arm,
    policy: {
      ...p,
      mentionedEntities: p.mentionedEntities.filter(n => !withheld.has(n)),
      unmentionedEntities: p.unmentionedEntities.filter(n => !withheld.has(n)),
      uncertainEntities: [...withheld]
    }
  };
}

function qualifyEarlierSearches(arm: ScanArmV3, version: string): ScanArmV3 {
  // Some 3.6 builds fixed link timeouts without a version change. The
  // stored reason alone cannot distinguish those builds. Control searches
  // could still hit an unreported limit through 3.20. Preserve positives,
  // explicit failures, and the existing withholding for unsuccessful loads.
  const { policy, consent } = arm.probes;
  const uncertainPolicy = isPreV37ScannerVersionV3(version) &&
    policy.status === "unavailable" && policy.reason === "no-policy-link-found";
  const uncertainConsent = isPreV321ScannerVersionV3(version) &&
    arm.loadOutcome === "ok" && consent.status === "complete";
  if (!uncertainPolicy && !uncertainConsent) return arm;
  return {
    ...arm,
    probes: {
      ...arm.probes,
      policy: uncertainPolicy ? { ...policy, reason: "legacy-policy-search" } : policy,
      consent: uncertainConsent ? { ...consent, status: "partial", reason: "legacy-consent-search" } : consent
    }
  };
}

/** Reinterpret evidence that older captures cannot establish. Keep the
 * recorded JSON, provenance and direct observations available for replay. */
export function qualifyRecordedVisitV3(input: ScanArmV3, version: string, catalogDigest?: string): ScanArmV3 {
  const old = isPreV331ScannerVersionV3(version);
  const subject = qualifyEarlierSearches(qualifyPageSubjectV3(input, version), version);
  let arm = qualifyPermissionChecks(old ? qualifyLegacyTypingV3(subject) : subject, version, catalogDigest);
  arm = qualifyAliasPings(arm, version, catalogDigest);
  arm = qualifyPolicyNames(arm, isPreV333ScannerVersionV3(version));
  const fingerprinting = fingerprintCoverageV3(arm);
  if (fingerprinting !== arm.probes.fingerprinting) arm = { ...arm, probes: { ...arm.probes, fingerprinting } };
  const reason = proxyInterruptionV3(arm);
  if (reason && arm.probes.websockets.status === "complete") {
    arm = { ...arm, probes: { ...arm.probes, websockets: { status: "partial", reason } } };
  }
  const topic = arm.policy && URL.canParse(arm.policy.url) && isPrivacyTopicPathV3(new URL(arm.policy.url).pathname);
  const policyGap = topic ? "policy-destination-unverified" :
    isPreV332ScannerVersionV3(version) && arm.policy && arm.policy.textLength < POLICY_SHELL_SUSPECT_MAX_CHARS
      ? "policy-coverage-unverified" : null;
  const earlierDecoder = isPreV333ScannerVersionV3(version);
  const unread = (b: ScanArmV3["beacons"][number]) =>
    b.complete && (b.format === "clarity-collect" || (old && b.format === "cloudflare-zaraz") ||
      (earlierDecoder && legacyPayloadFormats.has(b.format)));
  // The old decoder could drop a Zaraz client object with no event. Its
  // request row can establish a possible blind spot, never a field or value.
  const ungrouped = earlierDecoder && arm.probes.beacons.status === "complete" && arm.network.some(r => {
    if (r.method === "OPTIONS" || r.shields.blocked || r.fromServiceWorker) return false;
    const url = URL.parse(r.url);
    if (!url) return false;
    return googleCollectionRouteV3(url.hostname.replace(/\.$/, ""), url.pathname) !== null ||
      (old && r.method === "POST" && /^\/cdn-cgi\/zaraz\/t\/?$/i.test(url.pathname));
  });
  // The original em value was discarded. Even a bare envelope was counted
  // as email, so its contents cannot be recovered from the group.
  const ambiguous = (b: ScanArmV3["beacons"][number]) => earlierDecoder &&
    b.format === "google-ads" && b.identifierCategories?.includes("email");
  // Earlier groups do not say which names were inferred from a bare
  // endpoint. Withhold those names without losing request or field evidence.
  const inferred = (b: ScanArmV3["beacons"][number]) => earlierDecoder && b.events.some(e => legacyEvent(b.format, e));
  if (!policyGap && !ungrouped && !arm.beacons.some(b => unread(b) || ambiguous(b) || inferred(b))) return arm;
  const beacons = arm.beacons.map(b => {
    const row = inferred(b) ? { ...b, events: b.events.filter(e => !legacyEvent(b.format, e)) } : b;
    if (ambiguous(row)) return { ...row, complete: false, identifierCategories: row.identifierCategories.filter(c => c !== "email") };
    return unread(row) ? { ...row, complete: false } : row;
  });
  const coverage = resolveBeaconCoverageV3(arm.probes.beacons, beacons);
  return {
    ...arm, beacons,
    policy: policyGap ? null : arm.policy,
    probes: {
      ...arm.probes,
      beacons: ungrouped && coverage.status === "complete"
        ? { status: "partial", reason: "payload-inspection-incomplete" } : coverage,
      policy: policyGap && arm.probes.policy.status === "complete"
        ? { status: "unavailable", reason: policyGap } : arm.probes.policy
    }
  };
}

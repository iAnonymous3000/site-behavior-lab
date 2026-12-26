/**
 * Clean-slate ScanReportV3 schema (Site Behavior Lab 2.0).
 *
 * Designed from first principles with self-describing provenance, typed
 * per-probe coverage/status, persisted multi-phase capture (passive load,
 * consent choice, scroll interaction, active keystroke probe, privacy policy),
 * CDP-native network/WebSocket/ServiceWorker/cookie/storage/call-stack
 * evidence, full adblock-rust BlockerResult metadata, unified host-agnostic
 * beacon/pixel/server-side-tagging events, consent control observations, and
 * multi-arm comparisons.
 *
 * Security invariant: no raw visitor PII, no cookie values, no storage values,
 * no raw query strings/fragments, and no raw form values are representable in
 * this schema.
 */


export const SCAN_REPORT_V3_SCHEMA_VERSION = 3 as const;

export type ScanDeviceV3 = "desktop" | "mobile";
export type ConsentModeV3 = "observe" | "accept-all" | "reject-all";
export type ShieldsModeV3 = "off" | "standard" | "aggressive";

export type ScanPhaseName =
  | "passive-load"
  | "consent-choice"
  | "scroll-interaction"
  | "active-input"
  | "policy-check";

export type ProbeName =
  | "network"
  | "websockets"
  | "serviceWorkers"
  | "cookies"
  | "storage"
  | "beacons"
  | "cname"
  | "fingerprinting"
  | "keystrokes"
  | "consent"
  | "policy";

export type ProbeCoverageStatus = "complete" | "partial" | "unavailable" | "skipped";

export type ProbeCoverageV3 = {
  status: ProbeCoverageStatus;
  reason?: string;
  omittedCount?: number;
  /** Network only. Excluded before contact. No failed URLs are retained. */
  preconnectionFailures?: number;
  /** Display projection only. Original JSON retains the browser rows. */
  simulatedPreflights?: number;
};

const SCROLL_TIMEOUT_POINTS_V3 = [
  "height", "step-35", "pause-35", "step-70", "pause-70", "step-100", "pause-100", "final-ack"
] as const;
export type ScrollTimeoutPointV3 = (typeof SCROLL_TIMEOUT_POINTS_V3)[number];

export type ScanPhaseRecordV3 = {
  name: ScanPhaseName;
  startedAtMs: number;
  endedAtMs: number;
  status: "completed" | "partial" | "skipped" | "failed";
  reason?: string;
  /** Last wait observed by the scanner. This cannot establish what the renderer executed. */
  scrollTimeoutAt?: ScrollTimeoutPointV3;
};

export const SERVICE_CATEGORIES_V3 = [
  "advertising",
  "analytics",
  "session-replay",
  "cdp",
  "consent-platform",
  "anti-bot",
  "tag-manager",
  "social-widget",
  "cdn-infra",
  "error-monitoring",
  "marketing-automation",
  "identity-broker",
  "server-side-tagging",
  "other"
] as const;
export type ServiceCategoryV3 = (typeof SERVICE_CATEGORIES_V3)[number];

export const TRACKING_SERVICE_CATEGORIES_V3: ReadonlySet<ServiceCategoryV3> = new Set([
  "advertising",
  "analytics",
  "session-replay",
  "cdp",
  "identity-broker",
  "marketing-automation",
  "server-side-tagging",
  "tag-manager"
]);

/** True when a catalog service category represents tracking, analytics, or ad tech. */
export function isTrackingServiceCategoryV3(category: ServiceCategoryV3): boolean {
  return TRACKING_SERVICE_CATEGORIES_V3.has(category);
}

export type EntityRegionV3 = "US" | "EU" | "UK" | "APAC" | "CN" | "RU" | "LATAM" | "GLOBAL";

export type EntityAttributionV3 = {
  entity: string;
  parentOrg: string;
  category: ServiceCategoryV3;
  region: EntityRegionV3;
  confidence: "curated" | "shields-list" | "cname-uncloaked" | "server-side-signature";
  matchedDomain: string;
};

export type ShieldsMatchV3 = {
  matched: boolean;
  shouldBlockStandard: boolean;
  shouldBlockAggressive: boolean;
  /** Whether the request was actually blocked in this scan arm. */
  blocked: boolean;
  rule: string | null;
  list: string | null;
  exception: string | null;
  redirect: string | null;
  rewrittenUrl: string | null;
  important: boolean;
};

export type CallStackFrameV3 = {
  url: string;
  domain: string;
  line?: number;
  column?: number;
  functionName?: string;
};

export type RequestInitiatorV3 = {
  type: "parser" | "script" | "preload" | "redirect" | "preflight" | "other";
  scriptUrl?: string;
  scriptDomain?: string;
  callStack?: CallStackFrameV3[];
  /** Absent on earlier captures, including those cut off at ten frames. */
  callStackTruncated?: boolean;
  workerType?: "dedicated" | "shared" | "service";
  frameId?: string;
};

export function incompleteStackV3(initiator: RequestInitiatorV3 | null): boolean {
  return initiator?.callStackTruncated ?? (initiator?.callStack?.length ?? 0) >= 10;
}

export const AFTER_CHECKS_V3 = "After the last check (typing disabled)";

export type AllowlistedResponseHeadersV3 = {
  setCookieCount?: number;
  /** Chromium explicitly rejected this many lines on a direct response. */
  blockedSetCookieCount?: number;
  cacheControl?: string;
  etagPresent?: boolean;
  accessControlAllowOrigin?: string;
  accessControlAllowCredentials?: boolean;
  contentSecurityPolicyPresent?: boolean;
  permissionsPolicyPresent?: boolean;
  strictTransportSecurityPresent?: boolean;
  referrerPolicy?: string;
  clearSiteData?: string;
};

export type AllowlistedRequestHeadersV3 = {
  secGpc?: string;
  dnt?: string;
  origin?: string;
  refererOrigin?: string;
  secFetchSite?: string;
  secFetchMode?: string;
};

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"] as const;

/** A custom method can be an arbitrary visitor identifier. */
export function publicRequestMethodV3(value: string) {
  const method = value.length <= 7 ? value.toUpperCase() : "";
  return methods.find(m => m === method) ?? "OTHER";
}

export type RedirectHopV3 = {
  method: typeof methods[number] | "OTHER";
  status: 301 | 302 | 303 | 307 | 308 | null;
  cached: boolean;
};

export function redirectStatusV3(value: unknown): RedirectHopV3["status"] {
  return value === 301 || value === 302 || value === 303 || value === 307 || value === 308 ? value : null;
}

export function redirectLabelV3(hop?: RedirectHopV3) {
  if (!hop) return "Method, status and body unknown";
  return (hop.method === "OTHER" ? "Other or unknown method" : hop.method) +
    (hop.status === null ? " · status unknown" : " · HTTP " + hop.status) +
    (hop.cached ? " · cache indicated" : "");
}

export type NetworkRequestV3 = {
  id: number;
  phase: ScanPhaseName;
  url: string;
  domain: string;
  registrableDomain: string;
  method: string;
  resourceType: string;
  status: number | null;
  thirdParty: boolean;
  protocol: string | null;
  encodedBytes: number;
  /** Since arm start in v3.33+. Earlier visits used the CDP attachment clock. */
  startedAtMs: number;
  durationMs: number | null;
  redirectChain: string[];
  /** From scanner 3.38. One entry per earlier address, in order. The final response stays on the row. */
  redirectHops?: RedirectHopV3[];
  /** An otherwise missing POST body resolved from the unique outgoing Content-Length of zero. */
  postBodyKnownEmpty?: true;
  responseHeaders: AllowlistedResponseHeadersV3;
  requestHeaders: AllowlistedRequestHeadersV3;
  entity: EntityAttributionV3 | null;
  shields: ShieldsMatchV3;
  initiator: RequestInitiatorV3 | null;
  /** True when Chromium reported the response was fulfilled by a local Service Worker rather than directly over the network. */
  fromServiceWorker?: boolean;
  /** Historical display only. The original local status remains inspectable. */
  preflightAnsweredLocally?: true;
};

export type WebSocketRecordV3 = {
  id: number;
  phase: ScanPhaseName;
  url: string;
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  /** Chromium confirmed the upgrade even though no frames were observed. */
  handshakeConfirmed?: true;
  framesSent: number;
  framesReceived: number;
  bytesSent: number;
  bytesReceived: number;
  entity: EntityAttributionV3 | null;
  /** Socket notifications use arm-relative arrival time, including setup. */
  startedAtMs: number;
  closedAtMs: number | null;
};

/** Creation alone is not evidence that a socket reached this recipient. */
export function confirmedWebSocketHostV3(socket: WebSocketRecordV3): string | null {
  if (!Number.isSafeInteger(socket.framesSent) || socket.framesSent < 0 ||
      !Number.isSafeInteger(socket.framesReceived) || socket.framesReceived < 0 ||
      !(socket.handshakeConfirmed === true || socket.framesSent || socket.framesReceived) ||
      !URL.canParse(socket.url)) return null;
  const url = new URL(socket.url);
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return host && host === socket.domain.toLowerCase().replace(/\.$/, "") ? host : null;
}

export type ServiceWorkerRecordV3 = {
  scope: string;
  scriptUrl: string;
  domain: string;
  state: string;
  interceptedRequests: number;
};

export type CookieRecordV3 = {
  name: string;
  domain: string;
  registrableDomain: string;
  path: string;
  sameSite: string;
  secure: boolean;
  httpOnly: boolean;
  session: boolean;
  thirdParty: boolean;
  /** Rounded lifetime in days (null for session cookies). */
  ttlDays: number | null;
  /** CHIPS top-level site partition key when partitioned, null otherwise. */
  partitionKey: string | null;
  setVia: "http" | "js" | "unknown";
  /** Positive observations only. Matching a name and host does not identify the successful setter. */
  observations?: {
    responseId?: number;
    scriptAttempt?: true;
    changedIn?: ScanPhaseName;
  };
  phase: ScanPhaseName;
  entity: EntityAttributionV3 | null;
};

export type StorageAreaV3 = "localStorage" | "sessionStorage" | "indexedDB" | "cacheStorage";

export type StorageRecordV3 = {
  origin: string;
  domain: string;
  thirdParty: boolean;
  area: StorageAreaV3;
  keyOrStore: string;
  entryCount?: number;
  /** UTF-8 bytes for measured values since v3.6. Names alone supply no size. */
  valueBytes: number | null;
  /** Observation phase. Database and cache names are sampled at the final read. */
  phase: ScanPhaseName;
  entity: EntityAttributionV3 | null;
};

/** Wire vocabulary in the order emitted by the beacon decoder. */
export const IDENTIFIER_CATEGORIES_V3 = [
  "email", "phone", "name", "address", "date_of_birth", "gender", "external_id"
] as const;
export type IdentifierCategoryV3 = (typeof IDENTIFIER_CATEGORIES_V3)[number];

/** Only direct contact-data categories are labeled as personal-identifier fields. */
export const CONTACT_IDENTIFIER_CATEGORIES: ReadonlySet<IdentifierCategoryV3> = new Set([
  "email",
  "phone",
  "name",
  "address"
]);

/** Filter identifier categories to contact data only (handles both new and stored reports). */
export function getContactIdentifierCategoriesV3(
  categories: readonly IdentifierCategoryV3[]
): IdentifierCategoryV3[] {
  return categories.filter((c) => CONTACT_IDENTIFIER_CATEGORIES.has(c));
}

/**
 * One-sentence reader notice shown on reports recorded by a scanner version
 * older than `sbl-v3.1.0` (or one that cannot be parsed), whose consent
 * verification, typing test, and fingerprinting rules were replaced and cannot
 * be recomputed from stored evidence.
 */
export const OLDER_SCANNER_WITHHELD_NOTICE_V3 =
  "This visit was recorded by an older or unrecognized scanner version whose consent verification, typing test and fingerprinting rules have since changed, so results from those checks are not shown.";

/**
 * Reader notice for a report recorded from `sbl-v3.1.0` up to (not including)
 * `sbl-v3.2.0`, whose consent verification rule (the scanned site's applicable
 * consent cookie and the settled TCF status) and typing test completeness rule
 * were replaced; its fingerprinting results are still shown.
 */
export const OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3 =
  "This visit was recorded by an older or unrecognized scanner version whose consent verification and typing test rules have since changed, so consent verification and typing test results are not shown.";

/** Reason token marking a check or verification result withheld from an older or unrecognized scanner version. */
export const WITHHELD_OLDER_SCANNER_REASON_V3 = "recorded-by-older-scanner";

/** True when a probe or verification reason marks a result withheld for an older or unrecognized scanner version. */
export function isWithheldOlderScannerReasonV3(reason?: string | null): boolean {
  return reason === WITHHELD_OLDER_SCANNER_REASON_V3;
}

/** True when a probe coverage record represents a result withheld for an older or unrecognized scanner version. */
export function isWithheldOlderScannerProbeV3(
  probe?: Pick<ProbeCoverageV3, "status" | "reason"> | null
): boolean {
  return probe?.status === "unavailable" && isWithheldOlderScannerReasonV3(probe.reason);
}

/**
 * True when a report was recorded by a scanner version older than
 * `sbl-v3.<minor>.0` (or when the scanner version cannot be parsed). A
 * pre-release of `sbl-v3.<minor>.0` is older than its release.
 */
function isScannerVersionBeforeV3(scannerVersion: string | undefined | null, releaseMinor: number): boolean {
  if (typeof scannerVersion !== "string") return true;
  const match = /^sbl-v(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/i.exec(scannerVersion.trim());
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4];
  if (major !== 3) return major < 3;
  if (minor !== releaseMinor) return minor < releaseMinor;
  return patch === 0 && prerelease !== undefined;
}

/**
 * True when a report was recorded by a scanner version older than `sbl-v3.1.0`
 * (or when the scanner version cannot be parsed). The typing test,
 * fingerprinting and consent click rules changed in `sbl-v3.1.0`.
 */
export function isPreV31ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 1);
}

/**
 * True when a report was recorded by a scanner version older than `sbl-v3.2.0`
 * (or when the scanner version cannot be parsed). The consent verification rule
 * changed in `sbl-v3.2.0`, so such a report's consent verification is withheld.
 */
export function isPreV32ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 2);
}

/**
 * True when a report was recorded by a scanner version older than `sbl-v3.4.0`
 * (or when the scanner version cannot be parsed). Redirect-hop domain/request
 * counting rules changed before `sbl-v3.4.0`.
 */
export function isPreV34ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 4);
}

/** Earlier scanners could add shared proxy losses even to an existing visit-local count. */
export function isPreV36ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 6);
}

/** Earlier writers could count a redirect and an alias for one service twice. */
export function isPreV37ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 7);
}

/** Earlier scanners only checked aliases discovered in HTTP traffic. */
export function isPreV311ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 11);
}

/** Earlier control searches could stop at a limit without recording it. */
export function isPreV321ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 21);
}

export function withholdConsentVerdictV3(version: string, observed: ConsentVerificationV3): boolean {
  if (isPreV32ScannerVersionV3(version) ||
      !validModeSignalsV3(observed.googleConsentMode) || !validCmpCookiesV3(observed.cmpCookies)) return true;
  if (isPreV329ScannerVersionV3(version) && observed.googleConsentMode.some(signal =>
    (signal.adUserData !== undefined || signal.adPersonalization !== undefined) &&
    (signal.adStorage !== signal.analyticsStorage || signal.adStorage !== signal.adUserData ||
      signal.adStorage !== signal.adPersonalization))) return true;
  const verdict = (state: string) => state !== "unknown" && state !== "unavailable";
  // Prior writers did not establish a corresponding choice for these
  // cookies. Their saved state alone cannot establish it retrospectively.
  if (isScannerVersionBeforeV3(version, 30) && observed.cmpCookies.some(c =>
      (c.cmp === "OneTrust" || c.cmp === "Cookiebot") && verdict(c.state))) return true;
  return isPreV323ScannerVersionV3(version) && observed.tcf.present && verdict(observed.tcf.state);
}

export function isPreV323ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 23);
}

/** Earlier scanners pooled all Client Hints calls before attributing a high-entropy finding. */
export function isPreV327ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 27);
}

export function isPreV328ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 28);
}

/** 3.29 added the two GCM v2 permissions to consent decisions and
 * required full typing coverage for a transmission difference. */
export function isPreV329ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 29);
}

/** 3.31 checks policy settling, opaque analytics payloads and plain HTTP typing attempts. */
export function isPreV331ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 31);
}

/** 3.32 observes short policies for the full sampling window and handles worker updates. */
export function isPreV332ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 32);
}

/** 3.33 distinguishes network gaps and locally generated responses. */
export function isPreV333ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 33);
}

/** 3.34 records network cutoffs and treats policy matches as review leads. */
export function isPreV334ScannerVersionV3(scannerVersion: string | undefined | null): boolean {
  return isScannerVersionBeforeV3(scannerVersion, 34);
}

export function hasSimulatedPreflightsV3(arm: ScanArmV3, version: string): boolean {
  return isPreV333ScannerVersionV3(version) && arm.conditions.shieldsMode !== "off" &&
    (!!arm.probes.network.simulatedPreflights ||
     arm.network.some(r => r.method === "OPTIONS" && r.initiator?.type === "preflight"));
}

export function completedPhaseV3(arm: Pick<ScanArmV3, "phases">, name: ScanPhaseName): boolean {
  const phases = arm.phases.filter(phase => phase.name === name);
  return phases.length === 1 && phases[0].status === "completed" && phases[0].reason === undefined;
}

/** A proxy refusal can change which scripts execute, even with a complete
 * browser observer. A request log cap alone does not change the page. */
export function proxyInterruptionV3(arm: Pick<ScanArmV3, "probes">): string | null {
  const reason = arm.probes.network.reason;
  return typeof reason === "string" && reason.startsWith("proxy-") ? reason : null;
}

// Public evidence retains origin and path. Query values and fragments are not comparable.
function destination(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return /^(https|http):$/.test(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

/** Within a visit, a different origin or route is a different page. */
export function sameFinalPageV3(left: string, right: string): boolean {
  const a = destination(left);
  const b = destination(right);
  return !!a && !!b && a.pathname === b.pathname && a.origin === b.origin;
}

/** A clean network trace alone does not establish that the planned interaction ran. */
export function hasIncompleteScrollV3(arm: Pick<ScanArmV3, "conditions" | "phases">): boolean {
  return arm.conditions.scrollCheck && !completedPhaseV3(arm, "scroll-interaction");
}

/** Shared prerequisites for public baseline coverage and a negative typing result. */
export function visitEvidenceGapsV3(arm: ScanArmV3): string[] {
  const gaps: string[] = [];
  if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200 || !completedPhaseV3(arm, "passive-load")) gaps.push("load");
  if (arm.gpcPageReadbackReason && hasUnverifiedDocumentV3(arm)) gaps.push(arm.gpcPageReadbackReason);
  if (!arm.network.length) gaps.push("no-requests");
  if (hasIncompleteScrollV3(arm)) gaps.push("scroll");
  if (Object.values(arm.probes).some(probe => probe?.reason === "cache-disable-failed")) gaps.push("cache");
  return gaps;
}

/**
 * True when the typing test (its coverage, results and phase record) is
 * withheld for a report from this scanner version. The rule for when the
 * typing test counts as complete changed in `sbl-v3.2.0`: a frame that typed
 * and also refused a value, or a frame whose check timed out or threw, now
 * makes it partial. Reports recorded before that may overstate its coverage.
 */
export function isTypingTestWithheldV3(scannerVersion: string | undefined | null): boolean {
  return isPreV32ScannerVersionV3(scannerVersion);
}

/** True when the ad-block filter engine was unavailable for this visit arm. */
export function isAdblockListsUnavailableV3(arm: Pick<ScanArmV3, "probes">): boolean {
  return (
    arm.probes.adblockLists?.status === "unavailable" ||
    arm.probes.network.reason === "adblock-engine-unavailable"
  );
}

const LOAD_OUTCOME_LABELS_V3: Record<string, string> = {
  ok: "page loaded",
  "bot-wall": "blocked by a challenge or anti-bot page",
  "consent-wall": "blocked by a consent interstitial",
  "http-error": "returned an HTTP error response",
  "navigation-error": "page failed to load",
  timeout: "visit timed out before finishing",
  unavailable: "visit did not run because a required check was unavailable",
  "page-unverified": "the requested page could not be verified"
};

/** Map an internal `loadOutcome` token to a plain reader-facing phrase. */
export function formatLoadOutcomeV3(outcome: string): string {
  return LOAD_OUTCOME_LABELS_V3[outcome] ?? "visit did not complete";
}

// A navigation can finish without a response. Preserve nonstandard three-digit
// status codes as evidence, but an error response cannot prove a clean load.
function isHttpStatusV3(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 999);
}

export function hasInconsistentLoadV3({ httpStatus, loadOutcome }: Pick<ScanArmV3, "httpStatus" | "loadOutcome">): boolean {
  return !isHttpStatusV3(httpStatus) || (loadOutcome === "ok" && httpStatus !== null && httpStatus >= 400);
}

// Keep page values and exception messages out of diagnostic fields and reader copy.
const GPC_PAGE_READBACK_REASONS_V3 = {
  "read-timeout": "The page GPC check timed out.",
  "evaluation-failed": "The browser could not complete the page GPC check.",
  "missing-property": "The page did not expose a GPC signal.",
  "non-boolean": "The page returned an invalid GPC value.",
  "property-error": "Reading the page GPC signal raised an error.",
  "document-changed": "The page changed during the visit, so its GPC signal could not be verified.",
  "document-unverified": "The scanner could not verify which page the GPC signal belonged to."
};

export type GpcPageReadbackReasonV3 = keyof typeof GPC_PAGE_READBACK_REASONS_V3;

/** A mixed visit cannot support a comparison, even with GPC off on both sides. */
export function hasUnverifiedDocumentV3(arm: Pick<ScanArmV3, "gpcPageReadbackReason">): boolean {
  return arm.gpcPageReadbackReason === "document-changed" || arm.gpcPageReadbackReason === "document-unverified";
}

export function isGpcPageReadbackReasonV3(value: unknown): value is GpcPageReadbackReasonV3 {
  return typeof value === "string" && Object.hasOwn(GPC_PAGE_READBACK_REASONS_V3, value);
}

export function formatGpcPageReadbackReasonV3(reason?: GpcPageReadbackReasonV3): string {
  return isGpcPageReadbackReasonV3(reason)
    ? GPC_PAGE_READBACK_REASONS_V3[reason]
    : "The page signal was not recorded.";
}

const PROBE_REASON_LABELS_V3: Record<string, string> = {
  "cdp-attach-failed": "browser network observer could not attach",
  "network-enable-failed": "the browser's network recorder could not start",
  "cache-disable-failed": "browser HTTP cache parity could not be enforced",
  "page-subject-unverified": "page text could not be read to verify the page",
  "minimal-document-shell": "a lone small response had no identifiable page content",
  "minimal-document-state": "one small response sent cookie headers and the requested page could not be verified",
  "minimal-document-unverified": "the archived visit cannot confirm the content of a lone small response",
  "adblock-engine-unavailable": "the Brave Shields filter lists did not load",
  "observer-read-timeout": "the fingerprinting check ran out of time before its results could be read",
  "probe-disabled": "this check was disabled for this visit",
  "request-cap-reached": "the per-visit request recording limit was reached",
  "simulated-preflight": "this older Shields simulation answered cross-origin permission checks locally",
  "alias-filter-unverified": "a generic ping rule may have produced this older alias classification",
  "shields-filter-unavailable": "the browser could not start the requested Shields simulation",
  "page-content-unverified": "the scanner could not confirm working content on two checks",
  "page-crashed": "the page crashed during observation",
  "iframe-outside-page": "an isolated frame ran separately and some of its traffic may be missing",
  "worklet-outside-page": "a worklet ran separately and some of its traffic may be missing",
  "popup-outside-page": "the page requested a separate window outside capture",
  "worker-requests-unobserved": "one or more background workers ran outside network capture",
  "route-outcome-unresolved": "the browser could not confirm a filtering decision against the recorded request",
  "service-worker-response-unresolved": "the browser could not confirm whether a service worker handled a page request locally",
  "worker-fingerprinting-unobserved": "one or more background workers could not be inspected for fingerprinting",
  "worker-channel-unavailable": "the scanner could not watch background workers for the whole visit, so worker activity may be missing",
  "arm-deadline-exceeded": "the visit reached its time limit before finishing",
  "scroll-timeout": "the scroll check timed out",
  "scroll-depth-unverified": "the browser could not confirm the final scroll position",
  "scroll-error": "the scroll check stopped with an error",
  "input-readback-failed": "typed test values did not remain in the form field",
  "input-element-limit": "the search for fields in open shadow roots reached its element limit",
  "input-field-limit": "the typing test reached its field limit before checking all candidates",
  "input-label-unresolved": "a field referenced a label the scanner could not resolve",
  "input-field-changed": "a field changed or could not be focused during the typing test",
  "input-scenario-missing": "no eligible input matched the requested test scenario",
  "input-search-excluded": "possible search, suggestion or location controls were excluded from typing",
  "input-frame-unchecked": "one or more frames of the page could not be checked for input fields",
  "no-eligible-input-fields": "no eligible input fields were found on this page",
  "observer-summary-withheld": "a frame produced more fingerprinting events than the check can record",
  "font-caller-unverified": "the scripts checking multiple font families could not all be identified",
  "unreadable-frame": "one or more frames could not be read",
  "event-cap-reached": "a document or worker reached its fingerprinting event limit",
  "dns-lookup-failures": "one or more DNS CNAME lookups failed",
  "host-cap-reached": "the per-visit CNAME host lookup limit was reached",
  "websocket-cap-reached": "the per-visit WebSocket recording limit was reached",
  "websocket-frame-cap-reached": "the per-visit WebSocket frame capture limit was reached",
  "typing-search-send-excluded": "a request address to a search or location service contained the test value and was excluded from the transmission count",
  "payload-inspection-incomplete": "the scanner could not inspect the full contents of some outgoing messages",
  "beacon-decoding-incomplete": "the scanner could not decode all recorded analytics messages",
  "beacon-evidence-invalid": "a beacon has an invalid request count or identifier category",
  "typing-dispatch-unconfirmed": "the scanner could not confirm whether the browser sent a request containing the test value",
  "typing-cname-unresolved": "the scanner could not determine whether a request carrying the test value went to a tracking alias",
  "cookie-cap-reached": "the per-visit cookie recording limit was reached",
  "cookie-read-failed": "the browser cookie jar could not be read",
  "storage-cap-reached": "a storage recording limit was reached",
  "storage-read-failed": "one or more browser storage families could not be read",
  "proxy-capture-limit-reached": "the network proxy reached its capture limit",
  "proxy-invalid-upstream-response": "the network proxy could not forward a malformed response",
  "proxy-upstream-failure": "the network proxy hit an upstream connection failure",
  "proxy-non-public-target-blocked": "a non-public address target was blocked",
  "proxy-header-limit": "the scanner could not accept the request headers",
  "proxy-dns-lookup-failed": "the scanner could not complete a DNS lookup",
  "proxy-port-blocked": "the scanner refused a connection on a restricted port",
  "proxy-upgrade-blocked": "the scanner refused a protocol upgrade",
  "consent-probe-error": "the consent check stopped with an error",
  "consent-probe-timeout": "the consent check timed out",
  "consent-frame-limit": "the scanner reached its frame limit before checking all frames for consent controls",
  "consent-control-limit": "the scanner reached its search limit before checking all consent controls",
  "consent-frame-unchecked": "the scanner could not confirm the origin of an inline consent frame",
  "input-probe-error": "the typing test stopped with an error",
  "policy-link-timeout": "the search for a privacy policy link timed out",
  "policy-fetch-failed": "fetching the privacy policy page failed",
  "policy-destination-unverified": "the scanner could not confirm that the page it reached was the site's privacy policy",
  "policy-coverage-unverified": "the scanner could not establish that the complete policy had loaded",
  "policy-text-unreadable": "readable text could not be extracted from the privacy policy page",
  "policy-text-truncated": "the privacy policy page exceeded the text inspection limit",
  "legacy-consent-search": "this older recording cannot confirm consent search coverage",
  "legacy-policy-search": "this older recording cannot confirm the policy link search finished",
  "no-policy-link-found": "no eligible privacy policy link was found among the links checked",
  "policy-link-off-site": "a privacy policy link led to another domain outside the scope of this check, so it was not read",
  "policy-probe-error": "the privacy policy check stopped with an error",
  "redirect-catalog-unavailable": "the original service catalog is unavailable for one or more redirects",
  "recorded-by-older-scanner": "withheld because this visit was recorded by an older or unrecognized scanner version"
};

/** Map an internal probe reason token to a plain reader-facing phrase. */
export function formatProbeReasonV3(reason?: string | null): string | null {
  if (!reason) return null;
  if (Object.hasOwn(PROBE_REASON_LABELS_V3, reason)) return PROBE_REASON_LABELS_V3[reason];
  if (Object.hasOwn(LOAD_OUTCOME_LABELS_V3, reason)) return LOAD_OUTCOME_LABELS_V3[reason];
  return "check was incomplete";
}

const PROBE_NAME_LABELS_V3: Record<string, string> = {
  network: "Network capture",
  websockets: "WebSockets",
  serviceWorkers: "Service workers",
  cookies: "Cookies",
  storage: "Browser storage",
  beacons: "Beacons",
  cname: "CNAME uncloaking",
  fingerprinting: "Fingerprinting",
  keystrokes: "The typing test",
  consent: "Consent controls",
  policy: "Privacy policy",
  adblockLists: "Brave Shields filter lists"
};

/** Map an internal probe key (such as `adblockLists` or `serviceWorkers`) to a reader-facing name. */
export function formatProbeNameV3(name: string): string {
  return PROBE_NAME_LABELS_V3[name] ?? "Check";
}

const DIFF_FAMILY_LABELS_V3: Record<string, string> = {
  keystrokes: "The typing test",
  cname: "CNAME uncloaking",
  beacons: "Beacons",
  fingerprinting: "Fingerprinting",
  consent: "Consent controls",
  network: "Network capture",
  cookies: "Cookies",
  entities: "Third-party entities",
  policy: "Privacy policy"
};

/** Map an internal watch-diff family identifier to a reader-facing label. */
export function formatDiffFamilyNameV3(family: string): string {
  return DIFF_FAMILY_LABELS_V3[family] ?? "Comparison check";
}

export type GoogleConsentModeSignalV3 = {
  /** Raw `gcs` flag (e.g. "G111", "G100") when observed on GA4/Ads beacons. */
  gcs?: string;
  /** Decoded ad_storage / analytics_storage summary from `gcs`/`gcd`. */
  adStorage: "granted" | "denied" | "unknown";
  analyticsStorage: "granted" | "denied" | "unknown";
  adUserData?: "granted" | "denied" | "unknown";
  adPersonalization?: "granted" | "denied" | "unknown";
  /** Visit phase in which the request carrying this consent signal was sent. */
  phase?: ScanPhaseName;
  /** Milliseconds from arm start when the request carrying this consent signal started. */
  startedAtMs?: number;
};

export type BeaconEventSummaryV3 = {
  platform: string;
  product: string;
  format: string;
  endpointHost: string;
  firstPartyEndpoint: boolean;
  serverSideTagging: boolean;
  phases: ScanPhaseName[];
  events: string[];
  scrollDepths: number[];
  consentModeSignals: GoogleConsentModeSignalV3[];
  identifierCategories: IdentifierCategoryV3[];
  requests: number;
  complete: boolean;
  /** One final request in this group with a recorded 2xx response. Does not attribute all group events to that request. */
  responseRequestId?: number;
};

export function isBeaconResponseV3(beacon: BeaconEventSummaryV3, row: NetworkRequestV3) {
  return row.id === beacon.responseRequestId && row.domain === beacon.endpointHost &&
    row.thirdParty === !beacon.firstPartyEndpoint && Array.isArray(beacon.phases) && beacon.phases.includes(row.phase) &&
    row.shields?.blocked === false && !row.fromServiceWorker && !row.preflightAnsweredLocally &&
    row.method !== "OPTIONS" && row.status !== null && row.status >= 200 && row.status < 300;
}

/** Each group starts with one decoded request. Redirects can contribute
 * additional requests even when the stored network row is a single chain. */
export function beaconEvidenceIssueV3(beacon: BeaconEventSummaryV3): string | null {
  if (!Number.isSafeInteger(beacon.requests) || beacon.requests < 1) {
    return "requests must be a positive safe integer";
  }
  if (!Array.isArray(beacon.identifierCategories) ||
      !beacon.identifierCategories.every(category => IDENTIFIER_CATEGORIES_V3.includes(category))) {
    return "identifierCategories must be an array of known identifier categories";
  }
  return null;
}

/** Wire names are retained for compatibility. Request shape cannot establish server behavior. */
export const SERVER_SIDE_TAGGING_FORMATS_V3: ReadonlySet<string> = new Set([
  "ga4",
  "meta-pixel",
  "tiktok-pixel",
  "cloudflare-zaraz"
]);
export const SAME_SITE_FORMATS_LABEL_V3 = "Same-site GA4, Meta, TikTok or Zaraz";

/**
 * Recognize selected analytics formats on a first-party host. The browser
 * cannot establish which backend is running or what it forwards.
 */
export function isServerSideTaggingBeaconV3(
  beacon: Pick<BeaconEventSummaryV3, "firstPartyEndpoint" | "format" | "endpointHost">
): boolean {
  if (!beacon.firstPartyEndpoint) return false;
  if (!SERVER_SIDE_TAGGING_FORMATS_V3.has(beacon.format)) return false;
  if (beacon.format === "cloudflare-zaraz") return true;
  const host = (beacon.endpointHost ?? "").toLowerCase();
  const matches = (suffix: string) => host === suffix || host.endsWith(`.${suffix}`);
  if (beacon.format === "ga4") {
    return !(matches("google-analytics.com") || matches("analytics.google.com") || matches("doubleclick.net"));
  }
  if (beacon.format === "meta-pixel") {
    return !matches("facebook.com");
  }
  if (beacon.format === "tiktok-pixel") {
    return !(matches("analytics.tiktok.com") || matches("business-api.tiktok.com"));
  }
  return true;
}

/** Reader-facing endpoint mode derived from `firstPartyEndpoint` and `format`. */
export function beaconEndpointModeLabelV3(
  beacon: Pick<BeaconEventSummaryV3, "firstPartyEndpoint" | "format" | "endpointHost">
): "First-party analytics pattern" | "First-party" | "Third-party" {
  if (isServerSideTaggingBeaconV3(beacon)) return "First-party analytics pattern";
  if (beacon.firstPartyEndpoint) return "First-party";
  return "Third-party";
}

/** Avoid repeating inferred backend names even when reading earlier snapshots. */
export function beaconDisplayNamesV3(
  beacon: Pick<BeaconEventSummaryV3, "platform" | "product" | "format" | "firstPartyEndpoint" | "endpointHost">
): { platform: string; product: string } {
  const host = beacon.endpointHost?.toLowerCase().replace(/\.$/, "") ?? "";
  let pattern: string | undefined;
  if (beacon.format === "segment" && !/(?:^|\.)segment\.(?:io|com)$/.test(host)) pattern = "Segment request pattern";
  if (beacon.format === "amplitude" && !/(?:^|\.)amplitude\.com$/.test(host)) pattern = "Amplitude request pattern";
  if (beacon.format === "posthog" && !/(?:^|\.)posthog\.com$/.test(host)) pattern = "PostHog request pattern";
  if (pattern) return { platform: pattern, product: pattern };
  if (beacon.format === "cloudflare-zaraz") {
    return { platform: "Cloudflare Zaraz", product: "Zaraz request pattern" };
  }
  if (isServerSideTaggingBeaconV3(beacon)) {
    switch (beacon.format) {
      case "ga4": return { platform: "Google Analytics (first-party pattern)", product: "GA4 request pattern" };
      case "meta-pixel": return { platform: "Meta (first-party pattern)", product: "Meta Pixel request pattern" };
      case "tiktok-pixel": return { platform: "TikTok", product: "TikTok Pixel request pattern" };
    }
  }
  return { platform: beacon.platform, product: beacon.product.replace(/ \(First-Party Proxy\)$/i, " request pattern") };
}

export type CnameCloakV3 = {
  host: string;
  cnameChain: string[];
  targetDomain: string;
  entity: EntityAttributionV3;
  shieldsMatched: boolean;
  requestCount: number;
};

const FINGERPRINT_SIGNAL_KINDS_V3 = [
  "canvas",
  "canvas-font",
  "webgl",
  "audio",
  "webgpu",
  "client-hints-high-entropy",
  "dom-font-enumeration",
  "mutation-observer-replay",
  "webrtc",
  "screen-hardware",
  "document-cookie-writes"
] as const;
export type FingerprintSignalKindV3 = (typeof FINGERPRINT_SIGNAL_KINDS_V3)[number];

const FINGERPRINT_REALMS_V3 = [
  "main",
  "iframe",
  "dedicated-worker",
  "shared-worker",
  "service-worker",
  "unknown"
] as const;
export type FingerprintRealmV3 = (typeof FINGERPRINT_REALMS_V3)[number];

export type FingerprintDetectionV3 = {
  kind: FingerprintSignalKindV3;
  count: number;
  realms: FingerprintRealmV3[];
  apis: string[];
  scriptDomains: string[];
  evidence: Record<string, string | number | boolean | string[]>;
};

/**
 * True when a WebGPU telemetry record reflects only a single capability check
 * (a lone `navigator.gpu.requestAdapter()` call).
 */
export function isSingleWebgpuProbeOnlyV3(
  fp: Pick<FingerprintDetectionV3, "kind" | "count">
): boolean {
  return fp.kind === "webgpu" && fp.count <= 1;
}

/** Whether a fingerprinting / DOM-replay detection counts as an elevated signal kind. */
export function isElevatedFingerprintDetectionV3(f: FingerprintDetectionV3): boolean {
  return (
    f.kind !== "document-cookie-writes" &&
    f.kind !== "client-hints-high-entropy" &&
    !isSingleWebgpuProbeOnlyV3(f)
  );
}

/** Count elevated fingerprinting / DOM-replay signal kinds excluding telemetry-only signals. */
export function countElevatedFingerprintKindsV3(detections: readonly FingerprintDetectionV3[]): number {
  return detections.filter(isElevatedFingerprintDetectionV3).length;
}

export type KeystrokeTransportV3 =
  | "http-url"
  | "http-body"
  // Historical wire label for any supported compressed HTTP body (gzip, Brotli or deflate).
  | "http-body-gzip"
  | "websocket"
  | "websocket-url"
  | "beacon";

export type KeystrokeMatchV3 = {
  transport: KeystrokeTransportV3;
  encoding: string;
};

export type KeystrokeLeakV3 = KeystrokeMatchV3 & {
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  cnameTarget?: string;
  /** Other representations in the same request, opening URL or outgoing WebSocket frame. */
  additionalMatches?: KeystrokeMatchV3[];
  phase: ScanPhaseName;
};

export const INPUT_DISCOVERY_LIMITS = ["input-element-limit", "input-field-limit", "input-frame-unchecked", "input-field-changed", "input-label-unresolved"] as const;
export type InputDiscoveryLimitV3 = typeof INPUT_DISCOVERY_LIMITS[number];

export type KeystrokeSummaryV3 = {
  /** Absent on older reports and when the discovery phase did not run. */
  discovery?: {
    limits: InputDiscoveryLimitV3[];
    searchExcluded: number;
    excludedSearchSends?: number;
    /** Only an explicitly named local test. Never retain DOM text or field identifiers. */
    scenarioSha256?: string;
  };
  /** Older reports grouped findings by host, transport, encoding and phase. */
  countingUnit?: "request-or-frame";
  fieldsTyped: number;
  iframeFieldsTyped: number;
  shadowDomFieldsTyped: number;
  fieldTypes: string[];
  leaks: KeystrokeLeakV3[];
};

/** A field can send a test value and clear it before the scanner reads it back. */
export function hasTransmissionWithoutReadbackV3(arm: ScanArmV3): boolean {
  return arm.probes.keystrokes.status === "partial" &&
    arm.keystrokes.fieldsTyped === 0 && arm.keystrokes.leaks.length > 0;
}

export function haveComparableTypingCountsV3(a: KeystrokeSummaryV3, b: KeystrokeSummaryV3): boolean {
  if (a.countingUnit === b.countingUnit) return true;
  // A historical zero is unambiguous. Positive rows lack the request
  // identities needed to distinguish repeated sends from overlapping matches.
  const older = a.countingUnit === undefined ? a : b;
  return older.leaks.length === 0;
}

export type ConsentBannerAuditV3 = {
  detected: boolean;
  cmp: string | null;
  hasFirstLayerAccept: boolean;
  hasFirstLayerReject: boolean;
  hasSettingsEntry: boolean;
  secondLayerRejectDetected?: boolean;
};

export type ConsentSignalStateV3 = "granted" | "denied" | "mixed" | "unknown" | "unavailable";

export type ConsentVerificationV3 = {
  tcf: {
    present: boolean;
    gdprApplies: boolean | null;
    eventStatus: string | null;
    state: ConsentSignalStateV3;
  };
  gpp: {
    present: boolean;
    applicableSections: number[];
    state: ConsentSignalStateV3;
  };
  usp: {
    present: boolean;
    optOutSale: boolean | null;
  };
  googleConsentMode: GoogleConsentModeSignalV3[];
  cmpCookies: {
    cmp: string;
    cookieName: string;
    state: ConsentSignalStateV3;
  }[];
  consistency: "verified" | "contradicted" | "inconclusive" | "unavailable";
  reason?: string;
};

/** The only stored consent verification reasons: the probe's missing click time and the public view's older-scanner withholding. */
const CONSENT_VERIFICATION_REASONS_V3: ReadonlySet<unknown> = new Set([
  "consent-click-time-unavailable",
  "recorded-by-older-scanner"
]);

/** Whether a clicked consent choice could not be verified because its CDP click time was unavailable. */
export function isConsentClickTimeUnavailableV3(consent: ConsentSummaryV3): boolean {
  return (
    consent.mode !== "observe" &&
    consent.interaction.clicked &&
    consent.verification.consistency === "unavailable" &&
    consent.verification.reason === "consent-click-time-unavailable"
  );
}

export type ConsentSummaryV3 = {
  mode: ConsentModeV3;
  banner: ConsentBannerAuditV3;
  interaction: {
    attempted: boolean;
    clicked: boolean;
    layer: 1 | 2 | null;
    clickedAtMs?: number;
    selector?: string;
    matchedText?: string;
    frameUrl?: string;
  };
  verification: ConsentVerificationV3;
};

export type PolicyClaimKindV3 =
  | "no-cookies"
  | "no-third-party-cookies"
  | "no-selling-or-sharing"
  | "honors-gpc";

export type PolicySummaryV3 = {
  /** Digest of normalized, visible text (only the inspected prefix when truncated). */
  textSha256?: string;
  /** Exact, allowlisted statements whose surrounding text requires manual review. */
  passagesForReview?: { kind: PolicyClaimKindV3; quote: string; offset: number }[];
  /** Prior scans accepted shared brand names and retained at most 30 missing names. */
  nameMatching?: "service-specific" | "service-specific-v2";
  /** Ambiguous words or incomplete historical alias coverage. */
  uncertainEntities?: string[];
  url: string;
  language: string | null;
  textLength: number;
  fromIframe: boolean;
  truncated?: boolean;
  claims: { kind: PolicyClaimKindV3; quote: string; offset?: number }[];
  mentionedEntities: string[];
  unmentionedEntities: string[];
};

export function policyNamesMayBeCappedV3(policy: PolicySummaryV3): boolean {
  return !policy.nameMatching && policy.unmentionedEntities.length + (policy.uncertainEntities?.length ?? 0) >= 30;
}

export type ArmConditionsV3 = {
  device: ScanDeviceV3;
  gpcEnabled: boolean;
  shieldsMode: ShieldsModeV3;
  consentMode: ConsentModeV3;
  scrollCheck: boolean;
  activeInputProbe: boolean;
  policyCheck: boolean;
};

export type ArmSummaryV3 = {
  totalRequests: number;
  thirdPartyRequests: number;
  thirdPartyDomains: number;
  trackingRequests: number;
  shieldsMatchedRequests: number;
  shieldsBlockedStandard: number;
  shieldsBlockedAggressive: number;
  distinctEntities: number;
  distinctParentOrgs: number;
  cookiesTotal: number;
  thirdPartyCookies: number;
  longLivedCookies: number;
  partitionedCookies: number;
  storageKeysTotal: number;
  websocketsTotal: number;
  serviceWorkersTotal: number;
  beaconPlatforms: number;
  serverSideTaggingEndpoints: number;
  cnameCloaksCount: number;
  fingerprintKindsCount: number;
  keystrokeLeaksCount: number;
  topEntities: {
    entity: string;
    parentOrg: string;
    category: ServiceCategoryV3;
    requests: number;
    domains: number;
  }[];
};

export const LOAD_OUTCOMES_V3 = [
  "ok",
  "bot-wall",
  "consent-wall",
  "http-error",
  "navigation-error",
  "timeout",
  "unavailable",
  "page-unverified"
] as const;

export type LoadOutcomeV3 = (typeof LOAD_OUTCOMES_V3)[number];

const VALID_LOAD_OUTCOMES = new Set<string>(LOAD_OUTCOMES_V3);

/** Elapsed milliseconds on the scanner's monotonic clock. Network capture
 * stops independently of the last interaction and the separate notice read. */
export type CaptureTimingV3 = {
  startOffsetMs: number | null;
  networkCutoffMs: number;
  /** One-based scheduling order, independent of display order and network delivery. */
  launchOrder: number | null;
  attempt: 1 | 2;
  initialIdle: "observed" | "not-observed" | "not-checked";
  browser: "headless-chromium" | "supplied";
  /** Reduced from the first top-level navigation event. Never save a raw header. */
  navigationAgent: "headless-chrome" | "chrome" | "other" | "unknown";
};

export type ScanArmV3 = {
  armId: string;
  label: string;
  conditions: ArmConditionsV3;
  /** Settled top-level page observation. Null means unavailable, omitted on older reports. */
  gpcPageReadback?: boolean | null;
  /** Optional diagnostic for an unavailable reading. */
  gpcPageReadbackReason?: GpcPageReadbackReasonV3;
  finalUrl: string;
  httpStatus: number | null;
  loadOutcome: LoadOutcomeV3;
  durationMs: number;
  capture?: CaptureTimingV3;
  phases: ScanPhaseRecordV3[];
  probes: Record<ProbeName, ProbeCoverageV3> & { adblockLists?: ProbeCoverageV3 };
  network: NetworkRequestV3[];
  websockets: WebSocketRecordV3[];
  serviceWorkers: ServiceWorkerRecordV3[];
  cookies: CookieRecordV3[];
  storage: StorageRecordV3[];
  beacons: BeaconEventSummaryV3[];
  cnameCloaks: CnameCloakV3[];
  fingerprinting: FingerprintDetectionV3[];
  keystrokes: KeystrokeSummaryV3;
  consent: ConsentSummaryV3;
  policy: PolicySummaryV3 | null;
  summary: ArmSummaryV3;
};

export type ComparisonAxisV3 = "shields-standard" | "shields-aggressive" | "gpc" | "consent-accept" | "consent-reject" | "temporal" | "custom";

export type ComparisonDeltaV3 = {
  baselineArmId: string;
  variantArmId: string;
  axis: ComparisonAxisV3;
  requestsDelta: number;
  thirdPartyRequestsDelta: number;
  thirdPartyDomainsDelta: number;
  cookiesDelta: number | null;
  /** `null` when either arm lacked complete beacon capture. */
  beaconsDelta: number | null;
  /** `null` when either arm lacked complete fingerprinting capture or fingerprinting was withheld. */
  fingerprintKindsDelta: number | null;
  /** `null` when either arm lacked a complete exercised typing test (`fieldsTyped > 0`) or typing was withheld. */
  keystrokeLeaksDelta: number | null;
  /** Incomplete alias discovery prevents a comparison of service names. */
  entitiesWithheld?: true;
  entitiesRemoved: string[];
  entitiesAdded: string[];
  shieldsBlockedCount: number;
};

export type ReportHighlightSeverityV3 = "critical" | "high" | "medium" | "info";

export type ReportHighlightV3 = {
  id: string;
  severity: ReportHighlightSeverityV3;
  category:
    | "keystrokes"
    | "fingerprinting"
    | "beacons"
    | "cname-cloaking"
    | "server-side-tagging"
    | "consent"
    | "cookies"
    | "third-parties"
    | "policy";
  title: string;
  detail: string;
};

export type ReportProvenanceV3 = {
  /** The public route omitted part of the requested or final address. */
  pageIdentityReduced?: true;
  /** Optional local scenario label commitment, independent of input-field selection. */
  scenarioSha256?: string;
  schemaVersion: typeof SCAN_REPORT_V3_SCHEMA_VERSION;
  scannerVersion: string;
  buildCommit: string;
  engineVersions: {
    chromium: string;
    playwright: string;
    adblockRust: string;
    filterListsDigest: string;
    entityCatalogDigest: string;
  };
  egressRegion: string;
  locale: string;
  timezone: string;
  acquisition: "live-api" | "cli" | "ci-corpus" | "watch";
};

export type ScanReportV3 = {
  schemaVersion: typeof SCAN_REPORT_V3_SCHEMA_VERSION;
  reportId: string;
  scannedAt: string;
  targetUrl: string;
  finalUrl: string;
  canonicalDomain: string;
  provenance: ReportProvenanceV3;
  leadArm: ScanArmV3;
  comparisonArms: ScanArmV3[];
  comparisons: ComparisonDeltaV3[];
  highlights: ReportHighlightV3[];
};

export const REQUIRED_PROBES: readonly ProbeName[] = [
  "network",
  "websockets",
  "serviceWorkers",
  "cookies",
  "storage",
  "beacons",
  "cname",
  "fingerprinting",
  "keystrokes",
  "consent",
  "policy"
];

function isPlainObjectV3(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const REQUIRED_PROVENANCE_ENGINE_FIELDS_V3 = [
  "chromium",
  "playwright",
  "adblockRust",
  "filterListsDigest",
  "entityCatalogDigest"
] as const;

const VALID_PHASE_NAMES_V3 = new Set<string>([
  "passive-load",
  "consent-choice",
  "scroll-interaction",
  "active-input",
  "policy-check"
]);

const VALID_PHASE_STATUSES_V3 = new Set<string>(["completed", "skipped", "partial", "failed"]);
const VALID_TYPING_TRANSPORTS = new Set<string>([
  "http-url", "http-body", "http-body-gzip", "beacon", "websocket", "websocket-url"
] satisfies KeystrokeTransportV3[]);

function validCookiePartitionKey(value: unknown): boolean {
  // Redaction can withhold the site. Never reconstruct it from a later URL.
  if (value === null || value === "[invalid-origin]" || value === "[redacted-origin]") return true;
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const parsed = new URL(value);
  return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin === value;
}

const VALID_STORAGE_AREAS_V3 = new Set<string>([
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "cacheStorage"
]);

const VALID_CONSENT_SIGNAL_STATES_V3 = new Set<string>([
  "granted",
  "denied",
  "mixed",
  "unknown",
  "unavailable"
]);

function validModeSignalsV3(value: unknown): boolean {
  const allowed = (s: unknown) => s === "granted" || s === "denied" || s === "unknown";
  return Array.isArray(value) && value.every(s => isPlainObjectV3(s) &&
    allowed(s.adStorage) && allowed(s.analyticsStorage) &&
    (s.adUserData === undefined || allowed(s.adUserData)) &&
    (s.adPersonalization === undefined || allowed(s.adPersonalization)) &&
    (s.gcs === undefined || typeof s.gcs === "string") &&
    (s.phase === undefined || (typeof s.phase === "string" && VALID_PHASE_NAMES_V3.has(s.phase))) &&
    (s.startedAtMs === undefined || Number.isFinite(s.startedAtMs)));
}

function validCmpCookiesV3(value: unknown): boolean {
  return Array.isArray(value) && value.every(c => isPlainObjectV3(c) &&
    typeof c.cmp === "string" && c.cmp.length > 0 && typeof c.cookieName === "string" && c.cookieName.length > 0 &&
    typeof c.state === "string" && VALID_CONSENT_SIGNAL_STATES_V3.has(c.state));
}

const VALID_CONSENT_CONSISTENCY_V3 = new Set<string>([
  "verified",
  "contradicted",
  "inconclusive",
  "unavailable"
]);

/** Keep the structural site key check compatible with stored reports. */
export function isSiteDomainV3(value: string): boolean {
  return /^[a-z0-9][a-z0-9.-]{0,251}[a-z0-9]$/i.test(value) && value.includes(".");
}

/** Public site history uses DNS labels, including ASCII-encoded international names. */
export function isSiteHistoryDomainV3(value: string): boolean {
  return isSiteDomainV3(value) && value.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Structural validator for ScanReportV3; returns an empty list on valid reports. */
export function validateScanReportV3(value: unknown, options: { verifyProvenance?: boolean } = {}): string[] {
  const issues: string[] = [];
  if (!isPlainObjectV3(value)) {
    return ["report must be an object"];
  }
  const report = value as Partial<ScanReportV3>;
  if (report.schemaVersion !== SCAN_REPORT_V3_SCHEMA_VERSION) {
    issues.push(`schemaVersion must be ${SCAN_REPORT_V3_SCHEMA_VERSION}`);
  }
  if (typeof report.reportId !== "string" || report.reportId.length < 8) {
    issues.push("reportId must be a non-empty string");
  }
  if (typeof report.scannedAt !== "string" || Number.isNaN(Date.parse(report.scannedAt))) {
    issues.push("scannedAt must be a valid ISO timestamp");
  }
  if (typeof report.targetUrl !== "string" || !report.targetUrl) {
    issues.push("targetUrl must be a non-empty string");
  }
  if (typeof report.finalUrl !== "string" || !report.finalUrl) {
    issues.push("finalUrl must be a non-empty string");
  }
  const isLoopbackCanonicalDomain =
    report.canonicalDomain === "localhost" ||
    report.canonicalDomain === "[::1]" ||
    report.canonicalDomain === "::1";
  if (
    typeof report.canonicalDomain !== "string" ||
    (!isLoopbackCanonicalDomain && !isSiteDomainV3(report.canonicalDomain))
  ) {
    issues.push("canonicalDomain must be a valid domain");
  }
  if (!isPlainObjectV3(report.provenance)) {
    issues.push("provenance is required");
  } else {
    const prov = report.provenance as Partial<ReportProvenanceV3>;
    if (prov.pageIdentityReduced !== undefined && prov.pageIdentityReduced !== true) issues.push("Invalid page identity reduction flag");
    if (prov.scenarioSha256 !== undefined && (typeof prov.scenarioSha256 !== "string" || !/^[a-f0-9]{64}$/.test(prov.scenarioSha256))) {
      issues.push("Invalid comparison scenario digest");
    }
    if (prov.schemaVersion !== SCAN_REPORT_V3_SCHEMA_VERSION) {
      issues.push("provenance.schemaVersion must be 3");
    }
    if (typeof prov.scannerVersion !== "string" || !prov.scannerVersion) {
      issues.push("provenance.scannerVersion must be a non-empty string");
    }
    // Original local readers accepted free-form build labels. Keep those
    // archives readable, but never verify a malformed provenance claim.
    const strictIds = options.verifyProvenance || !isPreV333ScannerVersionV3(prov.scannerVersion);
    if (typeof prov.buildCommit !== "string" || (strictIds && !/^(?:[a-f0-9]{40}|local-dev)$/.test(prov.buildCommit))) {
      issues.push("provenance.buildCommit must be a full Git commit or local-dev");
    }
    if (typeof prov.egressRegion !== "string") {
      issues.push("provenance.egressRegion must be a string");
    }
    if (typeof prov.locale !== "string") {
      issues.push("provenance.locale must be a string");
    }
    if (typeof prov.timezone !== "string") {
      issues.push("provenance.timezone must be a string");
    }
    if (!isPlainObjectV3(prov.engineVersions)) {
      issues.push("provenance.engineVersions is required");
    } else {
      const ev = prov.engineVersions as Record<string, unknown>;
      for (const field of REQUIRED_PROVENANCE_ENGINE_FIELDS_V3) {
        if (typeof ev[field] !== "string") {
          issues.push(`provenance.engineVersions.${field} must be a string`);
        }
      }
      if (strictIds && typeof ev.filterListsDigest === "string" && !/^(?:[a-f0-9]{64}|unknown|unavailable)$/.test(ev.filterListsDigest)) {
        issues.push("provenance.engineVersions.filterListsDigest must be a SHA-256 digest or an explicit missing value");
      }
    }
  }
  const scannerVersion = report.provenance?.scannerVersion;
  if (!isPlainObjectV3(report.leadArm)) {
    issues.push("leadArm is required");
  } else {
    issues.push(...validateArm(report.leadArm, "leadArm", scannerVersion));
  }
  if (!Array.isArray(report.comparisonArms)) {
    issues.push("comparisonArms must be an array");
  } else {
    for (const [idx, arm] of report.comparisonArms.entries()) {
      issues.push(...validateArm(arm, `comparisonArms[${idx}]`, scannerVersion));
    }
    const arms = [report.leadArm, ...report.comparisonArms];
    const seen = new Set<number>();
    const attempts = new Set<number>();
    for (const arm of arms) {
      const order = arm?.capture?.launchOrder;
      if (arm?.capture) attempts.add(arm.capture.attempt);
      if (typeof order !== "number") continue;
      if (order > arms.length || seen.has(order)) issues.push("capture.launchOrder must be unique within the visit plan");
      seen.add(order);
    }
    if (attempts.size > 1) issues.push("capture must describe the same attempt for every visit");
  }
  if (!Array.isArray(report.comparisons)) {
    issues.push("comparisons must be an array");
  } else {
    for (const [idx, delta] of report.comparisons.entries()) {
      const p = `comparisons[${idx}]`;
      if (!isPlainObjectV3(delta)) {
        issues.push(`${p} must be an object`);
        continue;
      }
      if (typeof delta.baselineArmId !== "string" || !delta.baselineArmId) {
        issues.push(`${p}.baselineArmId is required`);
      }
      if (typeof delta.variantArmId !== "string" || !delta.variantArmId) {
        issues.push(`${p}.variantArmId is required`);
      }
      if (typeof delta.axis !== "string" || !delta.axis) {
        issues.push(`${p}.axis is required`);
      }
      for (const numField of [
        "requestsDelta",
        "thirdPartyRequestsDelta",
        "thirdPartyDomainsDelta",
        "shieldsBlockedCount"
      ] as const) {
        const v = delta[numField];
        if (typeof v !== "number" || !Number.isFinite(v)) {
          issues.push(`${p}.${numField} must be a finite number`);
        }
      }
      for (const nullableNumField of [
        "cookiesDelta",
        "beaconsDelta",
        "fingerprintKindsDelta",
        "keystrokeLeaksDelta"
      ] as const) {
        const v = delta[nullableNumField];
        if (v !== null && (typeof v !== "number" || !Number.isFinite(v))) {
          issues.push(`${p}.${nullableNumField} must be a finite number or null`);
        }
      }
      if (!Array.isArray(delta.entitiesRemoved)) issues.push(`${p}.entitiesRemoved must be an array`);
      if (!Array.isArray(delta.entitiesAdded)) issues.push(`${p}.entitiesAdded must be an array`);
      if (delta.entitiesWithheld !== undefined &&
          (delta.entitiesWithheld !== true || delta.entitiesAdded?.length || delta.entitiesRemoved?.length)) {
        issues.push(`${p} cannot claim entity changes when they are withheld`);
      }
    }
  }
  if (!Array.isArray(report.highlights)) {
    issues.push("highlights must be an array");
  } else {
    for (const [idx, highlight] of report.highlights.entries()) {
      const p = `highlights[${idx}]`;
      if (!isPlainObjectV3(highlight)) {
        issues.push(`${p} must be an object`);
        continue;
      }
      for (const strField of ["id", "severity", "category", "title", "detail"] as const) {
        if (typeof highlight[strField] !== "string") {
          issues.push(`${p}.${strField} must be a string`);
        }
      }
    }
  }
  return issues;
}

const VALID_DEVICES_V3 = new Set<string>(["desktop", "mobile"]);
const VALID_SHIELDS_MODES_V3 = new Set<string>(["off", "standard", "aggressive"]);
const VALID_CONSENT_MODES_V3 = new Set<string>(["observe", "accept-all", "reject-all"]);
const REQUIRED_SUMMARY_NUMBER_FIELDS_V3 = [
  "totalRequests",
  "thirdPartyRequests",
  "thirdPartyDomains",
  "trackingRequests",
  "shieldsMatchedRequests",
  "shieldsBlockedStandard",
  "shieldsBlockedAggressive",
  "distinctEntities",
  "distinctParentOrgs",
  "cookiesTotal",
  "thirdPartyCookies",
  "longLivedCookies",
  "partitionedCookies",
  "storageKeysTotal",
  "websocketsTotal",
  "serviceWorkersTotal",
  "beaconPlatforms",
  "serverSideTaggingEndpoints",
  "cnameCloaksCount",
  "fingerprintKindsCount",
  "keystrokeLeaksCount"
] as const;

function isStringArrayV3(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function validateArm(
  value: unknown,
  prefix: string,
  scannerVersion: string | undefined
): string[] {
  if (!isPlainObjectV3(value)) {
    return [`${prefix} must be an object`];
  }
  const arm = value as Partial<ScanArmV3>;
  const olderScanner = isPreV31ScannerVersionV3(scannerVersion);
  const olderConsentVerification = isPreV32ScannerVersionV3(scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(scannerVersion);
  // Earlier scanners took the socket snapshot before collecting typing evidence.
  const sharedSocketCutoff = !isPreV37ScannerVersionV3(scannerVersion);
  const recordedOpenings = !isScannerVersionBeforeV3(scannerVersion, 15);
  const issues: string[] = [];
  if (typeof arm.armId !== "string" || !arm.armId) issues.push(`${prefix}.armId is required`);
  if (typeof arm.label !== "string") issues.push(`${prefix}.label must be a string`);
  if (typeof arm.finalUrl !== "string") issues.push(`${prefix}.finalUrl must be a string`);
  if (arm.gpcPageReadback !== undefined && arm.gpcPageReadback !== null &&
      typeof arm.gpcPageReadback !== "boolean") {
    issues.push(`${prefix}.gpcPageReadback must be boolean or null`);
  }
  if (arm.gpcPageReadbackReason !== undefined &&
      (arm.gpcPageReadback !== null || !isGpcPageReadbackReasonV3(arm.gpcPageReadbackReason))) {
    issues.push(`${prefix}.gpcPageReadbackReason requires a known reason and a null gpcPageReadback`);
  }
  if (typeof arm.durationMs !== "number" || !Number.isFinite(arm.durationMs) || arm.durationMs < 0) {
    issues.push(`${prefix}.durationMs must be a non-negative finite number`);
  }
  if (arm.capture !== undefined) {
    const c = arm.capture;
    if (!isPlainObjectV3(c) || !Number.isSafeInteger(c.networkCutoffMs) ||
        c.networkCutoffMs < 0 || c.networkCutoffMs > (arm.durationMs ?? 0) ||
        (c.launchOrder === null) !== (c.startOffsetMs === null) ||
        (c.launchOrder !== null && (!Number.isSafeInteger(c.launchOrder) || c.launchOrder < 1 || c.launchOrder > 9)) ||
        (c.attempt !== 1 && c.attempt !== 2) ||
        !["headless-chrome", "chrome", "other", "unknown"].includes(c.navigationAgent) ||
        Object.keys(c).some(k => !["networkCutoffMs", "startOffsetMs", "launchOrder", "attempt", "initialIdle", "browser", "navigationAgent"].includes(k)) ||
        (c.startOffsetMs !== null && (!Number.isSafeInteger(c.startOffsetMs) || c.startOffsetMs < 0 ||
          !Number.isSafeInteger(c.startOffsetMs + c.networkCutoffMs))) ||
        !["observed", "not-observed", "not-checked"].includes(c.initialIdle) ||
        !["headless-chromium", "supplied"].includes(c.browser)) {
      issues.push(`${prefix}.capture must identify a valid network cutoff and browser profile`);
    }
  }
  if (!isPlainObjectV3(arm.conditions)) {
    issues.push(`${prefix}.conditions is required`);
  } else {
    const cond = arm.conditions as Partial<ArmConditionsV3>;
    if (typeof cond.device !== "string" || !VALID_DEVICES_V3.has(cond.device)) {
      issues.push(`${prefix}.conditions.device must be "desktop" or "mobile"`);
    }
    if (typeof cond.gpcEnabled !== "boolean") {
      issues.push(`${prefix}.conditions.gpcEnabled must be a boolean`);
    }
    if (typeof cond.shieldsMode !== "string" || !VALID_SHIELDS_MODES_V3.has(cond.shieldsMode)) {
      issues.push(`${prefix}.conditions.shieldsMode must be "off", "standard", or "aggressive"`);
    }
    if (typeof cond.consentMode !== "string" || !VALID_CONSENT_MODES_V3.has(cond.consentMode)) {
      issues.push(`${prefix}.conditions.consentMode must be "observe", "accept-all", or "reject-all"`);
    }
    for (const flag of ["scrollCheck", "activeInputProbe", "policyCheck"] as const) {
      if (typeof cond[flag] !== "boolean") {
        issues.push(`${prefix}.conditions.${flag} must be a boolean`);
      }
    }
  }
  if (typeof arm.loadOutcome !== "string" || !VALID_LOAD_OUTCOMES.has(arm.loadOutcome)) {
    issues.push(`${prefix}.loadOutcome must be one of: ${LOAD_OUTCOMES_V3.join(", ")}`);
  }
  if (!isHttpStatusV3(arm.httpStatus)) {
    issues.push(`${prefix}.httpStatus must be a three-digit HTTP status or null`);
  }
  if (!isPlainObjectV3(arm.probes)) {
    issues.push(`${prefix}.probes is required`);
  } else {
    for (const probe of REQUIRED_PROBES) {
      const entry = arm.probes[probe];
      if (!entry || !["complete", "partial", "unavailable", "skipped"].includes(entry.status)) {
        issues.push(`${prefix}.probes.${probe} must have a valid status`);
      } else if (
        !(probe === "keystrokes" ? typingWithheld : olderScanner) &&
        isWithheldOlderScannerReasonV3(entry.reason)
      ) {
        issues.push(
          `${prefix}.probes.${probe}.reason "${WITHHELD_OLDER_SCANNER_REASON_V3}" is only allowed on reports from an older or unrecognized scanner version`
        );
      }
    }
    if (arm.probes.adblockLists !== undefined) {
      if (
        !arm.probes.adblockLists ||
        !["complete", "partial", "unavailable", "skipped"].includes(arm.probes.adblockLists.status)
      ) {
        issues.push(`${prefix}.probes.adblockLists must have a valid status when present`);
      } else if (!olderScanner && isWithheldOlderScannerReasonV3(arm.probes.adblockLists.reason)) {
        issues.push(
          `${prefix}.probes.adblockLists.reason "${WITHHELD_OLDER_SCANNER_REASON_V3}" is only allowed on reports from an older or unrecognized scanner version`
        );
      }
    }
  }
  if (!Array.isArray(arm.network)) {
    issues.push(`${prefix}.network must be an array`);
  } else {
    const ids = new Set<number>();
    for (const [i, req] of arm.network.entries()) {
      if (!isPlainObjectV3(req)) {
        issues.push(`${prefix}.network[${i}] must be an object`);
        continue;
      }
      if (
        typeof req.url !== "string" ||
        typeof req.domain !== "string" ||
        typeof req.registrableDomain !== "string" ||
        typeof req.method !== "string" ||
        typeof req.resourceType !== "string" ||
        typeof req.phase !== "string" ||
        typeof req.thirdParty !== "boolean"
      ) {
        issues.push(`${prefix}.network[${i}] must include url, domain, registrableDomain, method, resourceType, phase, and thirdParty`);
      }
      if (req.postBodyKnownEmpty !== undefined && (req.postBodyKnownEmpty !== true ||
          isScannerVersionBeforeV3(scannerVersion, 38) || req.method !== "POST" || req.fromServiceWorker ||
          req.shields?.blocked !== false || !Array.isArray(req.redirectChain) || req.redirectChain.length ||
          req.status === null || req.status > 599)) {
        issues.push(`${prefix}.network[${i}].postBodyKnownEmpty requires an unblocked direct POST response`);
      }
      if (req.preflightAnsweredLocally !== undefined && (req.preflightAnsweredLocally !== true ||
          !isPreV333ScannerVersionV3(scannerVersion) || arm.conditions?.shieldsMode === "off" ||
          req.method !== "OPTIONS" || !isPlainObjectV3(req.initiator) || req.initiator.type !== "preflight")) {
        issues.push(`${prefix}.network[${i}] has an inconsistent local permission check`);
      }
      if (req.status !== null &&
          (!Number.isInteger(req.status) || Number(req.status) < 100 || Number(req.status) > 999)) {
        issues.push(`${prefix}.network[${i}].status must be a three-digit HTTP status or null`);
      }
      if (!isPlainObjectV3(req.shields) || typeof req.shields.blocked !== "boolean" || typeof req.shields.matched !== "boolean") {
        issues.push(`${prefix}.network[${i}].shields must be an object with boolean matched and blocked`);
      }
      if (!Array.isArray(req.redirectChain) || req.redirectChain.some(hop => typeof hop !== "string")) {
        issues.push(`${prefix}.network[${i}].redirectChain must be an array of strings`);
      } else if (req.redirectHops !== undefined) {
        if (isScannerVersionBeforeV3(scannerVersion, 38) || !Array.isArray(req.redirectHops) ||
            req.redirectHops.length === 0 || req.redirectHops.length > 20 || req.redirectHops.length !== req.redirectChain.length ||
            req.redirectHops.some(h => !isPlainObjectV3(h) || Object.keys(h).length !== 3 ||
              typeof h.method !== "string" || h.method !== publicRequestMethodV3(h.method) ||
              h.status !== redirectStatusV3(h.status) || typeof h.cached !== "boolean")) {
          issues.push(`${prefix}.network[${i}].redirectHops must match the earlier addresses in order`);
        }
      } else if (req.redirectChain.length && !isScannerVersionBeforeV3(scannerVersion, 38)) {
        issues.push(`${prefix}.network[${i}] is missing redirect hop evidence`);
      }
      if (!Number.isSafeInteger(req.id) || Number(req.id) < 1 ||
          !Number.isSafeInteger(req.encodedBytes) || Number(req.encodedBytes) < 0) {
        issues.push(`${prefix}.network[${i}] requires a positive integer id and a nonnegative byte count`);
      }
      if (typeof req.id === "number") {
        if (ids.has(req.id)) issues.push(`${prefix}.network[${i}] has a duplicate id`);
        ids.add(req.id);
      }
      const headers = req.responseHeaders;
      if (isPlainObjectV3(headers) && headers.blockedSetCookieCount !== undefined) {
        const count = headers.blockedSetCookieCount;
        if (isPreV328ScannerVersionV3(scannerVersion) || !Number.isSafeInteger(count) || Number(count) < 1 ||
            !Number.isSafeInteger(headers.setCookieCount) || Number(count) > Number(headers.setCookieCount) ||
            !Number.isInteger(req.status) || Number(req.status) < 100 || Number(req.status) > 999 ||
            !Array.isArray(req.redirectChain) || req.redirectChain.length || req.fromServiceWorker || req.shields?.blocked) {
          issues.push(`${prefix}.network[${i}] has an unsupported blocked Set-Cookie count`);
        }
      }
    }
  }
  // The opening and each outbound frame are separate sends. A socket
  // opened before typing can carry typed input later in the visit.
  const openings = new Map<string, number>();
  const sentFrames = new Map<string, number>();
  if (!Array.isArray(arm.websockets)) {
    issues.push(`${prefix}.websockets must be an array`);
  } else {
    for (const [i, ws] of arm.websockets.entries()) {
      if (
        !isPlainObjectV3(ws) ||
        typeof ws.url !== "string" ||
        typeof ws.domain !== "string" ||
        typeof ws.phase !== "string"
      ) {
        issues.push(`${prefix}.websockets[${i}] must include url, domain, and phase`);
        continue;
      }
      const host = sharedSocketCutoff ? confirmedWebSocketHostV3(ws) : null;
      if (ws.handshakeConfirmed !== undefined && (!recordedOpenings || ws.handshakeConfirmed !== true || !host)) {
        issues.push(`${prefix}.websockets[${i}].handshakeConfirmed requires true and a matching WebSocket endpoint`);
      }
      if (host && typeof ws.thirdParty === "boolean") {
        const key = `${ws.thirdParty}:${host}`;
        if (recordedOpenings && ws.phase === "active-input") openings.set(key, (openings.get(key) ?? 0) + 1);
        if (ws.framesSent > 0 && VALID_PHASE_NAMES_V3.has(ws.phase) && ws.phase !== "policy-check") {
          sentFrames.set(key, (sentFrames.get(key) ?? 0) + ws.framesSent);
        }
      }
    }
  }
  if (!Array.isArray(arm.serviceWorkers)) {
    issues.push(`${prefix}.serviceWorkers must be an array`);
  } else {
    for (const [i, sw] of arm.serviceWorkers.entries()) {
      if (
        !isPlainObjectV3(sw) ||
        typeof sw.scope !== "string" ||
        typeof sw.scriptUrl !== "string" ||
        typeof sw.domain !== "string" ||
        typeof sw.state !== "string"
      ) {
        issues.push(`${prefix}.serviceWorkers[${i}] must include scope, scriptUrl, domain, and state`);
      }
    }
  }
  if (!Array.isArray(arm.cookies)) issues.push(`${prefix}.cookies must be an array`);
  else {
    for (const [i, cookie] of arm.cookies.entries()) {
      const field = `${prefix}.cookies[${i}]`;
      if (!isPlainObjectV3(cookie)) {
        issues.push(`${field} must be an object`);
        continue;
      }
      if ("value" in cookie) issues.push(`${field} must never persist cookie values`);
      for (const key of ["name", "domain", "registrableDomain", "path", "sameSite"] as const) {
        if (typeof cookie[key] !== "string" || !cookie[key]) issues.push(`${field}.${key} must be a nonempty string`);
      }
      for (const key of ["secure", "httpOnly", "session", "thirdParty"] as const) {
        if (typeof cookie[key] !== "boolean") issues.push(`${field}.${key} must be a boolean`);
      }
      if (!VALID_PHASE_NAMES_V3.has(cookie.phase)) issues.push(`${field}.phase must be a known visit phase`);
      if (cookie.setVia !== "http" && cookie.setVia !== "js" && cookie.setVia !== "unknown") {
        issues.push(`${field}.setVia must be http, js, or unknown`);
      }
      const obs = cookie.observations;
      if (obs !== undefined && (isPreV328ScannerVersionV3(scannerVersion) || !isPlainObjectV3(obs) ||
          !Object.keys(obs).length || Object.keys(obs).some(k => !["responseId", "scriptAttempt", "changedIn"].includes(k)) ||
          ("responseId" in obs && (!Number.isSafeInteger(obs.responseId) || Number(obs.responseId) < 1)) ||
          ("scriptAttempt" in obs && obs.scriptAttempt !== true) ||
          ("changedIn" in obs && (typeof obs.changedIn !== "string" || !VALID_PHASE_NAMES_V3.has(obs.changedIn) || obs.changedIn === "policy-check")))) {
        issues.push(`${field}.observations must contain only supported cookie observations`);
      }
      if (cookie.ttlDays !== null && (!Number.isFinite(cookie.ttlDays) || cookie.ttlDays < 0)) {
        issues.push(`${field}.ttlDays must be a non-negative finite number or null`);
      }
      if (!validCookiePartitionKey(cookie.partitionKey)) {
        issues.push(`${field}.partitionKey must be an HTTP(S) origin, redaction marker, or null`);
      }
    }
  }
  if (!Array.isArray(arm.storage)) issues.push(`${prefix}.storage must be an array`);
  else {
    for (const [i, entry] of arm.storage.entries()) {
      if (!isPlainObjectV3(entry)) {
        issues.push(`${prefix}.storage[${i}] must be an object`);
        continue;
      }
      if ("value" in entry) {
        issues.push(`${prefix}.storage[${i}] must never persist storage values`);
      }
      if (entry.valueBytes !== null && (!Number.isSafeInteger(entry.valueBytes) ||
          typeof entry.valueBytes !== "number" || entry.valueBytes < 0)) {
        issues.push(`${prefix}.storage[${i}].valueBytes must be a non-negative integer or null`);
      }
      if (
        typeof entry.origin !== "string" ||
        typeof entry.domain !== "string" ||
        typeof entry.area !== "string" ||
        !VALID_STORAGE_AREAS_V3.has(entry.area) ||
        typeof entry.keyOrStore !== "string" ||
        typeof entry.phase !== "string"
      ) {
        issues.push(`${prefix}.storage[${i}] must include origin, domain, valid area, keyOrStore, and phase`);
      }
    }
  }
  if (!Array.isArray(arm.beacons)) {
    issues.push(`${prefix}.beacons must be an array`);
  } else {
    const responses = new Map<number, NetworkRequestV3 | null>();
    if (Array.isArray(arm.network)) for (const row of arm.network) {
      if (row) responses.set(row.id, responses.has(row.id) ? null : row);
    }
    const cited = new Set<number>();
    for (const [i, beacon] of arm.beacons.entries()) {
      if (
        !isPlainObjectV3(beacon) ||
        typeof beacon.platform !== "string" ||
        typeof beacon.endpointHost !== "string" ||
        typeof beacon.firstPartyEndpoint !== "boolean" ||
        typeof beacon.format !== "string" ||
        typeof beacon.complete !== "boolean"
      ) {
        issues.push(`${prefix}.beacons[${i}] must include platform, endpointHost, firstPartyEndpoint, format, and complete`);
        continue;
      }
      if (!Array.isArray(beacon.events) || beacon.events.some(event => typeof event !== "string")) {
        issues.push(`${prefix}.beacons[${i}].events must be an array of strings`);
        continue;
      }
      const id = beacon.responseRequestId;
      if (id !== undefined) {
        const r = responses.get(id);
        if (isScannerVersionBeforeV3(scannerVersion, 38) || !Number.isSafeInteger(id) || id < 1 || cited.has(id) ||
            !r || !isBeaconResponseV3(beacon, r)) {
          issues.push(`${prefix}.beacons[${i}].responseRequestId must identify a distinct matching response in this visit`);
        }
        cited.add(id);
      }
      const issue = beaconEvidenceIssueV3(beacon);
      if (issue) issues.push(`${prefix}.beacons[${i}].${issue}`);
    }
  }
  if (!Array.isArray(arm.cnameCloaks)) {
    issues.push(`${prefix}.cnameCloaks must be an array`);
  } else {
    for (const [i, cloak] of arm.cnameCloaks.entries()) {
      if (
        !isPlainObjectV3(cloak) ||
        typeof cloak.host !== "string" ||
        typeof cloak.targetDomain !== "string" ||
        !isPlainObjectV3(cloak.entity) ||
        typeof cloak.entity.entity !== "string"
      ) {
        issues.push(`${prefix}.cnameCloaks[${i}] must include host, targetDomain, and entity`);
      }
    }
  }
  if (!Array.isArray(arm.fingerprinting)) {
    issues.push(`${prefix}.fingerprinting must be an array`);
  } else {
    for (const [i, fp] of arm.fingerprinting.entries()) {
      const path = `${prefix}.fingerprinting[${i}]`;
      if (!isPlainObjectV3(fp) || typeof fp.kind !== "string" || !Number.isFinite(fp.count)) {
        issues.push(`${path} must include kind and finite count`);
        continue;
      }
      // Redaction visits evidence even when the public reader withholds an
      // older scanner's detections. The remaining fields feed current readers.
      if (!isPlainObjectV3(fp.evidence) || Object.values(fp.evidence).some(value =>
        typeof value !== "string" && typeof value !== "boolean" && !Number.isFinite(value) && !isStringArrayV3(value)
      )) {
        issues.push(`${path}.evidence must contain only strings, finite numbers, booleans or string arrays`);
      }
      if (olderScanner) continue;
      if (!FINGERPRINT_SIGNAL_KINDS_V3.includes(fp.kind)) issues.push(`${path}.kind is unrecognized`);
      if (!Number.isSafeInteger(fp.count) || fp.count <= 0) issues.push(`${path}.count must be a positive integer`);
      if (!Array.isArray(fp.realms) || !fp.realms.length || fp.realms.some(realm => !FINGERPRINT_REALMS_V3.includes(realm))) {
        issues.push(`${path}.realms must be a non-empty array of known realms`);
      }
      for (const field of ["apis", "scriptDomains"] as const) {
        if (!isStringArrayV3(fp[field])) issues.push(`${path}.${field} must be an array of strings`);
      }
    }
  }
  if (!isPlainObjectV3(arm.keystrokes)) {
    issues.push(`${prefix}.keystrokes is required`);
  } else {
    const ks = arm.keystrokes as Partial<KeystrokeSummaryV3>;
    if (ks.countingUnit !== undefined && ks.countingUnit !== "request-or-frame") {
      issues.push(`${prefix}.keystrokes.countingUnit is unrecognized`);
    }
    for (const field of ["fieldsTyped", "iframeFieldsTyped", "shadowDomFieldsTyped"] as const) {
      const n = ks[field];
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
        issues.push(`${prefix}.keystrokes.${field} must be a non-negative finite number`);
      }
    }
    // Earlier reports predate the discovery record. Since 3.22 a completed
    // search (including a genuine no-field outcome) must carry its bounds.
    if (!isScannerVersionBeforeV3(scannerVersion, 22)) {
      const probe = arm.probes?.keystrokes;
      if (ks.discovery === undefined && (probe?.status === "complete" || probe?.reason === "no-eligible-input-fields" ||
          probe?.reason === "input-search-excluded" || probe?.reason === "input-scenario-missing")) {
        issues.push(`${prefix}.keystrokes.discovery is required for this typing result`);
      }
      for (const field of ["fieldsTyped", "iframeFieldsTyped", "shadowDomFieldsTyped"] as const) {
        const n = ks[field];
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n > Math.min(ks.fieldsTyped ?? 0, 6)) {
          issues.push(`${prefix}.keystrokes.${field} must be a whole count within the recorded fields and the six-attempt limit`);
        }
      }
    }
    if (ks.discovery !== undefined) {
      const d = ks.discovery;
      if (!isPlainObjectV3(d) || Object.keys(d).some(k => k !== "excludedSearchSends" && k !== "limits" && k !== "searchExcluded" && k !== "scenarioSha256") ||
          (d.excludedSearchSends !== undefined && (!Number.isSafeInteger(d.excludedSearchSends) ||
            d.excludedSearchSends <= 0 || arm.probes?.keystrokes?.status === "complete")) ||
          (d.scenarioSha256 !== undefined && (typeof d.scenarioSha256 !== "string" || !/^[a-f0-9]{64}$/.test(d.scenarioSha256))) ||
          !Number.isSafeInteger(d.searchExcluded) || d.searchExcluded < 0 || !Array.isArray(d.limits) ||
          d.limits.some(x => !INPUT_DISCOVERY_LIMITS.includes(x)) || new Set(d.limits).size !== d.limits.length) {
        issues.push(`${prefix}.keystrokes.discovery must record valid search exclusions and discovery limits`);
      } else if (d.limits.length && arm.probes?.keystrokes?.status === "complete") {
        issues.push(`${prefix}.keystrokes.discovery cannot be bounded on a complete typing test`);
      }
    }
    if (!Array.isArray(ks.fieldTypes)) issues.push(`${prefix}.keystrokes.fieldTypes must be an array`);
    if (!Array.isArray(ks.leaks)) {
      issues.push(`${prefix}.keystrokes.leaks must be an array`);
    } else {
      // Both counting rules store one row per counted finding. Additional
      // representations in the same request or frame never add another row.
      if (!typingWithheld && arm.summary?.keystrokeLeaksCount !== ks.leaks.length) {
        issues.push(`${prefix}.summary.keystrokeLeaksCount must match ${prefix}.keystrokes.leaks.length`);
      }
      for (const [i, leak] of ks.leaks.entries()) {
        if (
          !isPlainObjectV3(leak) ||
          typeof leak.domain !== "string" ||
          !VALID_TYPING_TRANSPORTS.has(leak.transport) ||
          typeof leak.encoding !== "string" ||
          !VALID_PHASE_NAMES_V3.has(leak.phase)
        ) {
          issues.push(`${prefix}.keystrokes.leaks[${i}] must include domain, transport, encoding, and phase`);
        } else if (leak.additionalMatches !== undefined && (
          !Array.isArray(leak.additionalMatches) || leak.additionalMatches.some(match =>
            !isPlainObjectV3(match) || typeof match.transport !== "string" || !VALID_TYPING_TRANSPORTS.has(match.transport) ||
            typeof match.encoding !== "string"
          )
        )) {
          issues.push(`${prefix}.keystrokes.leaks[${i}].additionalMatches must contain transport and encoding pairs`);
        } else if (leak.additionalMatches?.some(m => (m.transport === "websocket-url") !== (leak.transport === "websocket-url"))) {
          issues.push(`${prefix}.keystrokes.leaks[${i}] cannot combine a WebSocket opening with other transports`);
        } else if (sharedSocketCutoff && leak.additionalMatches?.some(m => (m.transport === "websocket") !== (leak.transport === "websocket"))) {
          issues.push(`${prefix}.keystrokes.leaks[${i}] cannot combine a WebSocket frame with other transports`);
        } else if (leak.transport === "websocket-url" || (sharedSocketCutoff && leak.transport === "websocket")) {
          const opening = leak.transport === "websocket-url";
          const evidence = opening ? openings : sentFrames;
          const key = `${leak.thirdParty === true}:${leak.domain}`;
          const remaining = evidence.get(key) ?? 0;
          const recipient = leak.thirdParty === true ? !leak.cnameTarget :
            leak.thirdParty === false && !!leak.cnameTarget && Array.isArray(arm.cnameCloaks) &&
            arm.cnameCloaks.some(c => c?.host === leak.domain && c.targetDomain === leak.cnameTarget);
          if (!remaining || leak.phase !== "active-input" || !recipient) {
            const required = opening ? "confirmed WebSocket opening" : "sent WebSocket frame";
            issues.push(`${prefix}.keystrokes.leaks[${i}] requires a matching ${required}`);
          } else {
            evidence.set(key, remaining - 1);
          }
        }
      }
    }
  }
  if (!isPlainObjectV3(arm.consent)) {
    issues.push(`${prefix}.consent is required`);
  } else {
    const consent = arm.consent as Partial<ConsentSummaryV3>;
    if (typeof consent.mode !== "string" || !VALID_CONSENT_MODES_V3.has(consent.mode)) {
      issues.push(`${prefix}.consent.mode must be "observe", "accept-all", or "reject-all"`);
    }
    if (!isPlainObjectV3(consent.banner)) {
      issues.push(`${prefix}.consent.banner is required`);
    } else {
      const banner = consent.banner as Partial<ConsentBannerAuditV3>;
      for (const flag of ["detected", "hasFirstLayerAccept", "hasFirstLayerReject", "hasSettingsEntry"] as const) {
        if (typeof banner[flag] !== "boolean") {
          issues.push(`${prefix}.consent.banner.${flag} must be a boolean`);
        }
      }
      if (banner.secondLayerRejectDetected !== undefined && typeof banner.secondLayerRejectDetected !== "boolean") {
        issues.push(`${prefix}.consent.banner.secondLayerRejectDetected must be a boolean`);
      }
      if (banner.cmp !== null && typeof banner.cmp !== "string") {
        issues.push(`${prefix}.consent.banner.cmp must be a string or null`);
      }
    }
    if (!isPlainObjectV3(consent.interaction)) {
      issues.push(`${prefix}.consent.interaction is required`);
    } else {
      const inter = consent.interaction as Partial<ConsentSummaryV3["interaction"]>;
      if (typeof inter.attempted !== "boolean") {
        issues.push(`${prefix}.consent.interaction.attempted must be a boolean`);
      }
      if (typeof inter.clicked !== "boolean") {
        issues.push(`${prefix}.consent.interaction.clicked must be a boolean`);
      }
      if (inter.layer !== null && inter.layer !== 1 && inter.layer !== 2) {
        issues.push(`${prefix}.consent.interaction.layer must be 1, 2, or null`);
      }
    }
    if (!isPlainObjectV3(consent.verification)) {
      issues.push(`${prefix}.consent.verification is required`);
    } else {
      const ver = consent.verification as Partial<ConsentVerificationV3>;
      if (!isPlainObjectV3(ver.tcf) || typeof ver.tcf.present !== "boolean" || !VALID_CONSENT_SIGNAL_STATES_V3.has(String(ver.tcf.state))) {
        issues.push(`${prefix}.consent.verification.tcf must be an object with boolean present and valid state`);
      }
      if (
        !isPlainObjectV3(ver.gpp) ||
        typeof ver.gpp.present !== "boolean" ||
        !Array.isArray(ver.gpp.applicableSections) ||
        !VALID_CONSENT_SIGNAL_STATES_V3.has(String(ver.gpp.state))
      ) {
        issues.push(`${prefix}.consent.verification.gpp must be an object with boolean present, applicableSections array, and valid state`);
      }
      if (!isPlainObjectV3(ver.usp) || typeof ver.usp.present !== "boolean") {
        issues.push(`${prefix}.consent.verification.usp must be an object with boolean present`);
      }
      if (!validModeSignalsV3(ver.googleConsentMode)) {
        issues.push(`${prefix}.consent.verification.googleConsentMode must be an array of valid signals`);
      }
      if (!validCmpCookiesV3(ver.cmpCookies)) {
        issues.push(`${prefix}.consent.verification.cmpCookies must be an array of valid cookie states`);
      }
      if (typeof ver.consistency !== "string" || !VALID_CONSENT_CONSISTENCY_V3.has(ver.consistency)) {
        issues.push(`${prefix}.consent.verification.consistency must be verified, contradicted, inconclusive, or unavailable`);
      }
      if (ver.reason !== undefined && !CONSENT_VERIFICATION_REASONS_V3.has(ver.reason)) {
        issues.push(
          `${prefix}.consent.verification.reason must be "consent-click-time-unavailable" or "recorded-by-older-scanner" when present`
        );
      } else if (!olderConsentVerification && isWithheldOlderScannerReasonV3(ver.reason)) {
        issues.push(
          `${prefix}.consent.verification.reason "${WITHHELD_OLDER_SCANNER_REASON_V3}" is only allowed on reports from an older or unrecognized scanner version`
        );
      }
    }
  }
  if (arm.policy !== null) {
    if (!isPlainObjectV3(arm.policy)) {
      issues.push(`${prefix}.policy must be an object or null`);
    } else {
      const policy = arm.policy as Partial<PolicySummaryV3>;
      if (policy.nameMatching !== undefined && policy.nameMatching !== "service-specific" && policy.nameMatching !== "service-specific-v2") {
        issues.push(`${prefix}.policy.nameMatching is unrecognized`);
      }
      if (typeof policy.url !== "string") issues.push(`${prefix}.policy.url must be a string`);
      if (typeof policy.textLength !== "number" || !Number.isFinite(policy.textLength) || policy.textLength < 0) {
        issues.push(`${prefix}.policy.textLength must be a non-negative finite number`);
      }
      if (!Array.isArray(policy.claims)) issues.push(`${prefix}.policy.claims must be an array`);
      if (policy.textSha256 !== undefined && (typeof policy.textSha256 !== "string" || !/^[0-9a-f]{64}$/.test(policy.textSha256))) {
        issues.push(`${prefix}.policy.textSha256 must be a SHA-256 digest`);
      }
      for (const field of ["claims", "passagesForReview"] as const) {
        const passages = policy[field];
        if (field === "passagesForReview" && passages !== undefined && (!Array.isArray(passages) || passages.length > 4)) {
          issues.push(`${prefix}.policy.passagesForReview must contain at most four passages`);
        }
        if (!Array.isArray(passages)) continue;
        for (const p of passages) {
          if (!isPlainObjectV3(p) || typeof p.quote !== "string" || !p.quote || p.quote.length > 220 ||
              !["no-cookies", "no-third-party-cookies", "no-selling-or-sharing", "honors-gpc"].includes(p.kind) ||
              ((field === "passagesForReview" || p.offset !== undefined) &&
                (!policy.textSha256 || p.offset === undefined || !Number.isSafeInteger(p.offset) ||
                  p.offset < 0 || p.offset + p.quote.length > (policy.textLength ?? 0)))) {
            issues.push(`${prefix}.policy.${field} contains an invalid passage`);
            break;
          }
        }
      }
      for (const key of ["mentionedEntities", "unmentionedEntities", "uncertainEntities"] as const) {
        const names = policy[key];
        if (key === "uncertainEntities" && names === undefined) continue;
        if (!Array.isArray(names) || names.some(n => typeof n !== "string")) {
          issues.push(`${prefix}.policy.${key} must be an array of names`);
        }
      }
    }
  }
  if (!Array.isArray(arm.phases)) {
    issues.push(`${prefix}.phases must be an array`);
  } else {
    for (const [i, phase] of arm.phases.entries()) {
      if (
        !isPlainObjectV3(phase) ||
        typeof phase.name !== "string" ||
        !VALID_PHASE_NAMES_V3.has(phase.name) ||
        typeof phase.startedAtMs !== "number" ||
        !Number.isFinite(phase.startedAtMs) ||
        phase.startedAtMs < 0 ||
        typeof phase.endedAtMs !== "number" ||
        !Number.isFinite(phase.endedAtMs) ||
        phase.endedAtMs < 0 ||
        typeof phase.status !== "string" ||
        !VALID_PHASE_STATUSES_V3.has(phase.status) ||
        (phase.reason !== undefined && typeof phase.reason !== "string")
      ) {
        issues.push(`${prefix}.phases[${i}] must include valid name, finite startedAtMs/endedAtMs, and valid status`);
      } else if (phase.scrollTimeoutAt !== undefined && (
        arm.conditions?.scrollCheck !== true || phase.name !== "scroll-interaction" ||
        phase.status !== "partial" || phase.reason !== "scroll-timeout" ||
        !SCROLL_TIMEOUT_POINTS_V3.some((point) => point === phase.scrollTimeoutAt)
      )) {
        issues.push(`${prefix}.phases[${i}].scrollTimeoutAt must identify a wait on a requested, timed-out scroll`);
      }
    }
  }
  if (!isPlainObjectV3(arm.summary)) {
    issues.push(`${prefix}.summary is required`);
  } else {
    const summary = arm.summary as Partial<ArmSummaryV3>;
    for (const field of REQUIRED_SUMMARY_NUMBER_FIELDS_V3) {
      const value = summary[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        issues.push(`${prefix}.summary.${field} must be a non-negative finite number`);
      }
    }
    if (!Array.isArray(summary.topEntities)) {
      issues.push(`${prefix}.summary.topEntities must be an array`);
    } else {
      for (const [i, ent] of summary.topEntities.entries()) {
        if (
          !isPlainObjectV3(ent) ||
          typeof ent.entity !== "string" ||
          typeof ent.parentOrg !== "string" ||
          typeof ent.category !== "string" ||
          typeof ent.requests !== "number" ||
          !Number.isFinite(ent.requests) ||
          typeof ent.domains !== "number" ||
          !Number.isFinite(ent.domains)
        ) {
          issues.push(`${prefix}.summary.topEntities[${i}] must include entity, parentOrg, category, requests, and domains`);
        }
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Pure client-safe read-model & regional types (shared by UI and server)
// ---------------------------------------------------------------------------

export type ScanRegionIdV3 = "auto" | "us-east" | "eu-central" | "ap-northeast";

export type IndexedReportVisibilityV3 = "public" | "unlisted" | "corpus";

/** Version tag recorded on index rows whose derived counts (CNAME, sGTM, FP, tracking) used current rules. */
export const DERIVED_COUNTS_VERSION_V3 = "v3.5";

/** True when an indexed row's derived counts were written under the current rule set. */
export function hasCurrentDerivedCountsV3(
  row: Pick<IndexedReportRowV3, "derivedCountsVersion">
): boolean {
  return row.derivedCountsVersion === DERIVED_COUNTS_VERSION_V3;
}

/**
 * Version tag recorded on index rows whose typing test values (transmissions,
 * fields typed and coverage status) come from a report whose typing test is
 * not withheld (`isTypingTestWithheldV3`). Rows written before the tag, or from
 * a report recorded before `sbl-v3.2.0`, carry none.
 */
export const TYPING_COUNTS_VERSION_V3 = "v3.2";

/** True when an indexed row's typing test values were written under the current typing test rule. */
export function hasCurrentTypingCountsV3(
  row: Pick<IndexedReportRowV3, "derivedCountsVersion" | "typingCountsVersion">
): boolean {
  return hasCurrentDerivedCountsV3(row) && row.typingCountsVersion === TYPING_COUNTS_VERSION_V3;
}

export type IndexedReportRowV3 = {
  reportId: string;
  canonicalDomain: string;
  finalUrl: string;
  scannedAt: string;
  visibility: IndexedReportVisibilityV3;
  egressRegion: string;
  device: string;
  loadOutcome: string;
  httpStatus: number | null;
  totalRequests: number;
  thirdPartyRequests: number;
  thirdPartyDomains: number;
  trackingRequests: number;
  shieldsBlockedStandard: number;
  shieldsBlockedAggressive: number;
  distinctEntities: number;
  distinctParentOrgs: number;
  cookiesTotal: number;
  thirdPartyCookies: number;
  longLivedCookies: number;
  partitionedCookies: number;
  storageKeysTotal: number;
  websocketsTotal: number;
  serviceWorkersTotal: number;
  beaconPlatforms: number;
  serverSideTaggingEndpoints: number;
  cnameCloaksCount: number;
  fingerprintKindsCount: number;
  keystrokeLeaksCount: number;
  keystrokeFieldsTyped?: number;
  networkProbeStatus?: ProbeCoverageStatus;
  cookiesProbeStatus?: ProbeCoverageStatus;
  adblockListsProbeStatus?: ProbeCoverageStatus;
  keystrokeProbeStatus?: ProbeCoverageStatus;
  cnameProbeStatus?: ProbeCoverageStatus;
  derivedCountsVersion?: string;
  /** Typing test rule version of this row's typing values; see `TYPING_COUNTS_VERSION_V3`. */
  typingCountsVersion?: string;
  r2Key: string;
  reportDigest: string;
  expiresAt: string | null;
};

export type EntityFootprintResultV3 = {
  name: string;
  totalSites: number;
  corpusSites: number;
  includesExampleControl?: boolean;
  incompleteNetworkSites?: number;
  prevalencePct: number;
  sites: {
    canonicalDomain: string;
    reportId: string;
    scannedAt: string;
    matchedEntities?: string[];
    requestCount: number;
    /** Distinct request rows within this report, when available. */
    requestIds?: number[];
    requestCountApproximate?: boolean;
  }[];
};

export type CorpusOverviewStatsV3 = {
  totalReports: number;
  distinctSites: number;
  includesExampleControl?: boolean;
  knownNetworkStatusSites?: number;
  measuredNetworkSites?: number;
  knownKeystrokeStatusSites?: number;
  sitesWithKeystrokePartialCapture?: number;
  derivedCountsCurrentSites?: number;
  measuredCnameSites?: number;
  /** Loaded sites with measured network and CNAME probes, at least one partial. */
  partialCnameSites?: number;
  sitesWithCnameCloaksOnPartialVisits?: number;
  medianThirdPartyDomains: number;
  sitesWithKeystrokeLeaks: number;
  sitesWithKeystrokeProbeExercised?: number;
  /** Sites with a tracking alias among the complete network and CNAME checks. */
  sitesWithCnameCloaks: number;
  /** Legacy API name. First-party request patterns on complete network captures only. */
  sitesWithServerSideTagging: number;
  /** Successful loads with partial network capture, counted under the same rules. */
  partialNetworkSitesWithCurrentCounts?: number;
  sitesWithFirstPartyAnalyticsOnPartialVisits?: number;
  topEntities: { entity: string; parentOrg: string; category: string; siteCount: number }[];
  topParentOrgs: { parentOrg: string; siteCount: number }[];
};

export type WatchRegressionKindV3 =
  | "new-keystroke-leak"
  | "new-cname-cloak"
  | "new-server-side-tagging"
  | "new-beacon-identifiers"
  | "new-fingerprint-signal"
  | "new-tracking-entities"
  | "third-party-domain-spike"
  | "policy-disclosure-regression";

export type WatchRegressionAlertV3 = {
  kind: WatchRegressionKindV3;
  severity: "critical" | "high" | "medium";
  title: string;
  detail: string;
};

export type DiffComparabilityStatusV3 = "comparable" | "insufficient-evidence";

export type DiffFamilyNameV3 =
  | "keystrokes"
  | "cname"
  | "beacons"
  | "fingerprinting"
  | "consent"
  | "network"
  | "cookies"
  | "entities"
  | "policy";

export type DiffFamilyComparabilityV3 = {
  status: DiffComparabilityStatusV3;
  reasons: string[];
};

export type DiffInsufficientEvidenceItemV3 = {
  family: DiffFamilyNameV3;
  status: "insufficient-evidence";
  reason: string;
};

export type DiffComparabilityV3 = {
  /**
   * Overall comparability verdict:
   *  - `"comparable"`: shared visit conditions and load outcomes match, and every evaluated probe family had complete comparable evidence.
   *  - `"partial"`: shared visit conditions and load outcomes match, while one or more probe families lacked sufficient evidence for judgment.
   *  - `"insufficient-evidence"`: visit conditions, load outcomes, or duplicate report identity prevent judging regressions or improvements across all families.
   */
  status: "comparable" | "partial" | "insufficient-evidence";
  /** Global blockers preventing judgment across all families. */
  reasons: string[];
  /** Explicitly mapped environments use the same evidence checks as repeated visits. */
  basis?: "same-page" | "mapped-pages";
  /** Non-blocking context about what the comparison can establish. */
  notes: string[];
  /** Per-family comparability decisions gating every regression alert and improvement claim. */
  families: Record<DiffFamilyNameV3, DiffFamilyComparabilityV3>;
  /** Explicit per-family insufficient-evidence notices for UI, API, CLI, SARIF, and CI consumers. */
  insufficientEvidence: DiffInsufficientEvidenceItemV3[];
};

export type TemporalReportDiffV3 = {
  previousReportId: string;
  currentReportId: string;
  previousScannedAt: string;
  currentScannedAt: string;
  canonicalDomain: string;
  comparability: DiffComparabilityV3;
  metrics: {
    totalRequestsDelta: number;
    thirdPartyRequestsDelta: number;
    thirdPartyDomainsDelta: number;
    cookiesDelta: number;
    longLivedCookiesDelta: number;
    keystrokeLeaksDelta: number;
    cnameCloaksDelta: number;
    fingerprintKindsDelta: number;
  };
  entitiesAdded: string[];
  entitiesRemoved: string[];
  beaconsAdded: string[];
  beaconsRemoved: string[];
  fingerprintsAdded: string[];
  fingerprintsRemoved: string[];
  regressions: WatchRegressionAlertV3[];
  improvements: string[];
};

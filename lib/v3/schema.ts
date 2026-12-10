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
};

export type ScanPhaseRecordV3 = {
  name: ScanPhaseName;
  startedAtMs: number;
  endedAtMs: number;
  status: "completed" | "partial" | "skipped" | "failed";
  reason?: string;
};

export type ServiceCategoryV3 =
  | "advertising"
  | "analytics"
  | "session-replay"
  | "cdp"
  | "consent-platform"
  | "anti-bot"
  | "tag-manager"
  | "social-widget"
  | "cdn-infra"
  | "error-monitoring"
  | "marketing-automation"
  | "identity-broker"
  | "server-side-tagging"
  | "other";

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
  workerType?: "dedicated" | "shared" | "service";
  frameId?: string;
};

export type AllowlistedResponseHeadersV3 = {
  setCookieCount?: number;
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
  startedAtMs: number;
  durationMs: number | null;
  redirectChain: string[];
  responseHeaders: AllowlistedResponseHeadersV3;
  requestHeaders: AllowlistedRequestHeadersV3;
  entity: EntityAttributionV3 | null;
  shields: ShieldsMatchV3;
  initiator: RequestInitiatorV3 | null;
};

export type WebSocketRecordV3 = {
  id: number;
  phase: ScanPhaseName;
  url: string;
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  framesSent: number;
  framesReceived: number;
  bytesSent: number;
  bytesReceived: number;
  entity: EntityAttributionV3 | null;
  startedAtMs: number;
  closedAtMs: number | null;
};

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
  valueBytes: number;
  phase: ScanPhaseName;
  entity: EntityAttributionV3 | null;
};

export type IdentifierCategoryV3 =
  | "email"
  | "phone"
  | "name"
  | "address"
  | "date_of_birth"
  | "gender"
  | "external_id";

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
  "page-unverified": "page text could not be read to verify the page"
};

/** Map an internal `loadOutcome` token to a plain reader-facing phrase. */
export function formatLoadOutcomeV3(outcome: string): string {
  return LOAD_OUTCOME_LABELS_V3[outcome] ?? "visit did not complete";
}

const PROBE_REASON_LABELS_V3: Record<string, string> = {
  "cdp-attach-failed": "browser network observer could not attach",
  "network-enable-failed": "the browser's network recorder could not start",
  "page-subject-unverified": "page text could not be read to verify the page",
  "adblock-engine-unavailable": "the Brave Shields filter lists did not load",
  "observer-read-timeout": "the fingerprinting check ran out of time before its results could be read",
  "probe-disabled": "this check was disabled for this visit",
  "request-cap-reached": "the per-visit request recording limit was reached",
  "worker-requests-unobserved": "one or more background workers ran outside network capture",
  "worker-fingerprinting-unobserved": "one or more background workers could not be inspected for fingerprinting",
  "worker-channel-unavailable": "the scanner could not watch background workers for the whole visit, so worker activity may be missing",
  "arm-deadline-exceeded": "the visit reached its time limit before finishing",
  "input-readback-failed": "typed test values did not remain in the form field",
  "input-frame-unchecked": "one or more frames of the page could not be checked for input fields",
  "no-eligible-input-fields": "no eligible input fields were found on this page",
  "observer-summary-withheld": "a frame produced more fingerprinting events than the check can record",
  "unreadable-frame": "one or more frames could not be read",
  "event-cap-reached": "the per-visit fingerprinting event limit was reached",
  "dns-lookup-failures": "one or more DNS CNAME lookups failed",
  "host-cap-reached": "the per-visit CNAME host lookup limit was reached",
  "websocket-cap-reached": "the per-visit WebSocket recording limit was reached",
  "websocket-frame-cap-reached": "the per-visit WebSocket frame capture limit was reached",
  "cookie-cap-reached": "the per-visit cookie recording limit was reached",
  "cookie-read-failed": "the browser cookie jar could not be read",
  "storage-cap-reached": "the per-visit storage recording limit was reached",
  "proxy-capture-limit-reached": "the network proxy reached its capture limit",
  "proxy-upstream-failure": "the network proxy hit an upstream connection failure",
  "proxy-non-public-target-blocked": "a non-public address target was blocked",
  "consent-probe-error": "the consent check stopped with an error",
  "input-probe-error": "the typing test stopped with an error",
  "policy-fetch-failed": "fetching the privacy policy page failed",
  "policy-text-unreadable": "readable text could not be extracted from the privacy policy page",
  "policy-text-truncated": "the privacy policy page exceeded the text inspection limit",
  "no-policy-link-found": "no privacy policy link was found on the page",
  "policy-probe-error": "the privacy policy check stopped with an error",
  "recorded-by-older-scanner": "withheld because this visit was recorded by an older or unrecognized scanner version"
};

/** Map an internal probe reason token to a plain reader-facing phrase. */
export function formatProbeReasonV3(reason?: string | null): string | null {
  if (!reason) return null;
  if (PROBE_REASON_LABELS_V3[reason]) return PROBE_REASON_LABELS_V3[reason];
  if (LOAD_OUTCOME_LABELS_V3[reason]) return LOAD_OUTCOME_LABELS_V3[reason];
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
};

/** Decoder formats whose first-party endpoints represent an identified server-side tagging product. */
export const SERVER_SIDE_TAGGING_FORMATS_V3: ReadonlySet<string> = new Set([
  "ga4",
  "meta-pixel",
  "tiktok-pixel",
  "cloudflare-zaraz"
]);

/**
 * Derive whether a beacon row represents an identified server-side tagging
 * product from `firstPartyEndpoint` and `format` (so stored reports created
 * before the proxy relabel never call a generic first-party proxy sGTM).
 */
export function isServerSideTaggingBeaconV3(
  beacon: Pick<BeaconEventSummaryV3, "firstPartyEndpoint" | "format" | "endpointHost">
): boolean {
  if (beacon.format === "cloudflare-zaraz") return true;
  if (!beacon.firstPartyEndpoint) return false;
  if (!SERVER_SIDE_TAGGING_FORMATS_V3.has(beacon.format)) return false;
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
): "Server-side tagging" | "First-party proxy" | "Third-party" {
  if (isServerSideTaggingBeaconV3(beacon)) return "Server-side tagging";
  if (beacon.firstPartyEndpoint) return "First-party proxy";
  return "Third-party";
}

export type CnameCloakV3 = {
  host: string;
  cnameChain: string[];
  targetDomain: string;
  entity: EntityAttributionV3;
  shieldsMatched: boolean;
  requestCount: number;
};

function normalizeCnameHostV3(host: string): string {
  return host.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

/**
 * Derive the first-party site domain (without leading `www.`) for apex/`www.`
 * CNAME exclusion from a report's canonical domain or final URL.
 */
export function inferFirstPartySiteDomainV3(input: {
  canonicalDomain?: string | null;
  finalUrl?: string | null;
}): string | null {
  if (input.canonicalDomain) {
    const d = normalizeCnameHostV3(input.canonicalDomain);
    if (d) return d.startsWith("www.") ? d.slice(4) : d;
  }
  if (input.finalUrl) {
    try {
      const host = normalizeCnameHostV3(new URL(input.finalUrl).hostname);
      if (host) return host.startsWith("www.") ? host.slice(4) : host;
    } catch {}
  }
  return null;
}

/**
 * Shared apex and exact `www.<site>` host exclusion rule used by both the CNAME
 * probe and all summary/render/export consumers.
 */
export function isExcludedCnameHostV3(host: string, firstPartyDomain?: string | null): boolean {
  const normalized = normalizeCnameHostV3(host);
  if (!normalized) return true;
  if (!firstPartyDomain) return false;
  const site = normalizeCnameHostV3(firstPartyDomain);
  if (!site) return false;
  const bareSite = site.startsWith("www.") ? site.slice(4) : site;
  return normalized === bareSite || normalized === `www.${bareSite}`;
}

/**
 * Shared CNAME tracking classification: exclude the site apex and exact
 * `www.<site>`, and keep only rows whose target is a tracking category or
 * matched Brave Shields filter lists.
 */
export function isTrackingCnameCloakV3(
  cloak: Pick<CnameCloakV3, "host" | "entity" | "shieldsMatched">,
  firstPartyDomain?: string | null
): boolean {
  if (isExcludedCnameHostV3(cloak.host, firstPartyDomain)) return false;
  return isTrackingServiceCategoryV3(cloak.entity.category) || Boolean(cloak.shieldsMatched);
}

/** Filter CNAME rows through the single shared tracking and apex/`www.` rule. */
export function filterTrackingCnameCloaksV3(
  cloaks: readonly CnameCloakV3[],
  firstPartyDomain?: string | null
): CnameCloakV3[] {
  return cloaks.filter((cloak) => isTrackingCnameCloakV3(cloak, firstPartyDomain));
}

export type FingerprintSignalKindV3 =
  | "canvas"
  | "canvas-font"
  | "webgl"
  | "audio"
  | "webgpu"
  | "client-hints-high-entropy"
  | "dom-font-enumeration"
  | "mutation-observer-replay"
  | "webrtc"
  | "screen-hardware"
  | "document-cookie-writes";

export type FingerprintRealmV3 =
  | "main"
  | "iframe"
  | "dedicated-worker"
  | "shared-worker"
  | "service-worker"
  | "unknown";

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
  | "http-body-gzip"
  | "websocket"
  | "beacon";

export type KeystrokeLeakV3 = {
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  cnameTarget?: string;
  transport: KeystrokeTransportV3;
  encoding: string;
  phase: ScanPhaseName;
};

export type KeystrokeSummaryV3 = {
  fieldsTyped: number;
  iframeFieldsTyped: number;
  shadowDomFieldsTyped: number;
  fieldTypes: string[];
  leaks: KeystrokeLeakV3[];
};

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
  url: string;
  language: string | null;
  textLength: number;
  fromIframe: boolean;
  truncated?: boolean;
  claims: { kind: PolicyClaimKindV3; quote: string }[];
  mentionedEntities: string[];
  unmentionedEntities: string[];
};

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

export type ScanArmV3 = {
  armId: string;
  label: string;
  conditions: ArmConditionsV3;
  finalUrl: string;
  httpStatus: number | null;
  loadOutcome: LoadOutcomeV3;
  durationMs: number;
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
  beaconsDelta: number;
  fingerprintKindsDelta: number;
  keystrokeLeaksDelta: number;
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

const REQUIRED_PROBES: readonly ProbeName[] = [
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

/** Structural validator for ScanReportV3; returns an empty list on valid reports. */
export function validateScanReportV3(value: unknown): string[] {
  const issues: string[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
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
  const isLoopbackCanonicalDomain =
    report.canonicalDomain === "localhost" ||
    report.canonicalDomain === "[::1]" ||
    report.canonicalDomain === "::1";
  if (
    typeof report.canonicalDomain !== "string" ||
    (!isLoopbackCanonicalDomain &&
      (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])$/i.test(report.canonicalDomain) ||
        !report.canonicalDomain.includes(".")))
  ) {
    issues.push("canonicalDomain must be a valid domain");
  }
  if (!report.provenance || report.provenance.schemaVersion !== SCAN_REPORT_V3_SCHEMA_VERSION) {
    issues.push("provenance.schemaVersion must be 3");
  }
  const olderScanner = isPreV31ScannerVersionV3(report.provenance?.scannerVersion);
  const olderConsentVerification = isPreV32ScannerVersionV3(report.provenance?.scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(report.provenance?.scannerVersion);
  if (!report.leadArm || typeof report.leadArm !== "object") {
    issues.push("leadArm is required");
  } else {
    issues.push(...validateArm(report.leadArm, "leadArm", olderScanner, olderConsentVerification, typingWithheld));
  }
  if (!Array.isArray(report.comparisonArms)) {
    issues.push("comparisonArms must be an array");
  } else {
    for (const [idx, arm] of report.comparisonArms.entries()) {
      issues.push(
        ...validateArm(arm, `comparisonArms[${idx}]`, olderScanner, olderConsentVerification, typingWithheld)
      );
    }
  }
  if (!Array.isArray(report.comparisons)) {
    issues.push("comparisons must be an array");
  }
  if (!Array.isArray(report.highlights)) {
    issues.push("highlights must be an array");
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

function validateArm(
  value: unknown,
  prefix: string,
  olderScanner: boolean,
  olderConsentVerification: boolean,
  typingWithheld: boolean
): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`${prefix} must be an object`];
  }
  const arm = value as Partial<ScanArmV3>;
  const issues: string[] = [];
  if (typeof arm.armId !== "string" || !arm.armId) issues.push(`${prefix}.armId is required`);
  if (!arm.conditions || typeof arm.conditions !== "object" || Array.isArray(arm.conditions)) {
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
  if (!arm.probes || typeof arm.probes !== "object") {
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
  if (!Array.isArray(arm.network)) issues.push(`${prefix}.network must be an array`);
  if (!Array.isArray(arm.cookies)) issues.push(`${prefix}.cookies must be an array`);
  else {
    for (const [i, cookie] of arm.cookies.entries()) {
      if (cookie && typeof cookie === "object" && "value" in cookie) {
        issues.push(`${prefix}.cookies[${i}] must never persist cookie values`);
      }
    }
  }
  if (!Array.isArray(arm.storage)) issues.push(`${prefix}.storage must be an array`);
  else {
    for (const [i, entry] of arm.storage.entries()) {
      if (entry && typeof entry === "object" && "value" in entry) {
        issues.push(`${prefix}.storage[${i}] must never persist storage values`);
      }
    }
  }
  if (
    arm.consent?.verification?.reason !== undefined &&
    !CONSENT_VERIFICATION_REASONS_V3.has(arm.consent.verification.reason)
  ) {
    issues.push(
      `${prefix}.consent.verification.reason must be "consent-click-time-unavailable" or "recorded-by-older-scanner" when present`
    );
  } else if (!olderConsentVerification && isWithheldOlderScannerReasonV3(arm.consent?.verification?.reason)) {
    issues.push(
      `${prefix}.consent.verification.reason "${WITHHELD_OLDER_SCANNER_REASON_V3}" is only allowed on reports from an older or unrecognized scanner version`
    );
  }
  if (!Array.isArray(arm.phases)) issues.push(`${prefix}.phases must be an array`);
  if (!arm.summary || typeof arm.summary !== "object" || Array.isArray(arm.summary)) {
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
export const DERIVED_COUNTS_VERSION_V3 = "v3.1";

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
  prevalencePct: number;
  sites: {
    canonicalDomain: string;
    reportId: string;
    scannedAt: string;
    category: string;
    requestCount: number;
    domainCount: number;
  }[];
};

export type CorpusOverviewStatsV3 = {
  totalReports: number;
  distinctSites: number;
  knownNetworkStatusSites?: number;
  measuredNetworkSites?: number;
  knownKeystrokeStatusSites?: number;
  sitesWithKeystrokePartialCapture?: number;
  derivedCountsCurrentSites?: number;
  medianThirdPartyDomains: number;
  sitesWithKeystrokeLeaks: number;
  sitesWithKeystrokeProbeExercised?: number;
  sitesWithCnameCloaks: number;
  sitesWithServerSideTagging: number;
  sitesWithFingerprinting: number;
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
  /** Non-blocking context advisories (e.g. staging vs. production domain or differing egress region). */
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
